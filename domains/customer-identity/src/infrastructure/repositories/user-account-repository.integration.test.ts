import type { AuthIdentity } from '@fixora/platform-auth';
import type { Database, Transaction } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { isAppError } from '@fixora/platform-errors';
import { createMemorySink } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  appRejection,
  connectTestDatabase,
  contend,
  newId,
  recordingTransaction,
  rejection,
} from './identity.test-support.js';
import { LOCK_USER_FOR_PERSONAL_DATA_SQL } from './sql.js';
import {
  INSERT_IDENTITY_SQL,
  UPDATE_USER_SQL,
  userAccountRepository as repository,
} from './user-account-repository.js';

/**
 * The User account repository against a real PostgreSQL (FIX-ID-001 AC-03, AC-08 for the user
 * account, D9 to D11, and the observability rule that repositories log nothing sensitive). Every
 * test creates its own users under fresh ids and asserts only over them.
 */

/** A provider subject shaped like a real one; it must never reach a log line, an error or another table. */
const subjectFor = (label: string): string => `fixture|${label}|${newId()}`;
const identity = (subject: string, provider = 'fake'): AuthIdentity => ({ provider, subject });

describe('FIX-ID-001 UserAccountRepository against a real PostgreSQL', () => {
  const sink = createMemorySink();
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const subjects: string[] = [];
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const adm = (): DatabaseTestAdmin => {
    if (admin === undefined) throw new Error('admin not initialised');
    return admin;
  };
  const inTx = <T>(fn: (tx: Transaction) => Promise<T>): Promise<T> => db().transaction(fn);
  const newSubject = (label: string): string => {
    const subject = subjectFor(label);
    subjects.push(subject);
    return subject;
  };
  const createUser = async (): Promise<string> =>
    (await inTx((tx) => repository.createAccount(tx, { status: 'PENDING_VERIFICATION' }))).user.id;
  const usersWithId = async (...ids: string[]): Promise<number> =>
    (
      await adm().rows<{ n: number }>(
        'SELECT count(*)::int AS n FROM identity.users WHERE id = ANY($1::uuid[])',
        [ids],
      )
    )[0]?.n ?? -1;

  beforeAll(async () => {
    database = connectTestDatabase(sink);
    admin = createDatabaseTestAdmin(database, {
      applyBundledMigrations: true,
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
    sink.clear();
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('createAccount and loadAccount round-trip the root, its empty profile and no identity', async () => {
    const id = newId();
    // an account is created as PENDING_VERIFICATION (users_status_transition_check, FIX-ID-003)
    const created = await inTx((tx) =>
      repository.createAccount(tx, { id, status: 'PENDING_VERIFICATION' }),
    );
    const loaded = await inTx((tx) => repository.loadAccount(tx, id));
    expect(loaded).toEqual(created);
    expect(loaded?.user).toMatchObject({
      id,
      status: 'PENDING_VERIFICATION',
      version: 1,
      erasedAt: null,
    });
    expect(loaded?.user.statusChangedAt).toBeInstanceOf(Date);
    expect(loaded?.profile).toMatchObject({ userId: id });
    expect(loaded?.identities).toEqual([]);
    expect(loaded?.communicationPreferences).toEqual([]);
    expect(await inTx((tx) => repository.loadAccount(tx, newId()))).toBeUndefined();
  });

  test('AC-03: a lookup of an unmapped pair returns "not mapped" and writes nothing', async () => {
    const counts = () =>
      adm().rows(
        'SELECT (SELECT count(*) FROM identity.users)::int AS users, (SELECT count(*) FROM identity.auth_identity_references)::int AS refs',
      );
    const before = await counts();
    const statements: string[] = [];
    const lookup = await inTx((tx) =>
      repository.findUserIdByIdentity(
        recordingTransaction(tx, statements),
        identity(newSubject('unmapped')),
      ),
    );
    expect(lookup).toEqual({ mapped: false });
    expect(statements).toHaveLength(1);
    expect(statements[0]).toMatch(/^SELECT\b/);
    expect(await counts()).toEqual(before);
  });

  test('AC-03: one user can hold two mappings; a repeated link is already-linked; lookups find the user', async () => {
    const userId = await createUser();
    const first = identity(newSubject('first'));
    const second = identity(newSubject('second'), 'fake-secondary');
    const linked = await inTx((tx) => repository.addIdentityReference(tx, userId, first));
    expect(linked.outcome).toBe('linked');
    expect((await inTx((tx) => repository.addIdentityReference(tx, userId, second))).outcome).toBe(
      'linked',
    );
    expect(await inTx((tx) => repository.addIdentityReference(tx, userId, first))).toEqual({
      outcome: 'already-linked',
      id: linked.id,
    });
    for (const pair of [first, second]) {
      expect(await inTx((tx) => repository.findUserIdByIdentity(tx, pair))).toEqual({
        mapped: true,
        userId,
      });
    }
    const account = await inTx((tx) => repository.loadAccount(tx, userId));
    expect(account?.identities.map((reference) => reference.subject).sort()).toEqual(
      [first.subject, second.subject].sort(),
    );
  });

  test('AC-03: one pair cannot map to two users; the refusal names nobody and rolls the registration back', async () => {
    const owner = await createUser();
    const pair = identity(newSubject('taken'));
    await inTx((tx) => repository.addIdentityReference(tx, owner, pair));
    const intruder = newId();
    const error = await appRejection(
      inTx(async (tx) => {
        await repository.createAccount(tx, { id: intruder, status: 'PENDING_VERIFICATION' });
        return repository.addIdentityReference(tx, intruder, pair);
      }),
    );
    expect(error.code).toBe('IDENTITY_ALREADY_MAPPED');
    expect(error.details).toBeUndefined();
    const serialised = JSON.stringify({ error, cause: String(error.cause) });
    for (const secret of [owner, intruder, pair.subject, pair.provider]) {
      expect(serialised).not.toContain(secret);
    }
    expect(await usersWithId(intruder)).toBe(0);
    expect(await inTx((tx) => repository.findUserIdByIdentity(tx, pair))).toEqual({
      mapped: true,
      userId: owner,
    });
  });

  test('failure test: two registrations racing for one pair; one commits, the other is refused, one user exists', async () => {
    const pair = identity(newSubject('race'));
    const [winner, loser] = [newId(), newId()];
    const register = (id: string) => async (tx: Transaction) => {
      await repository.createAccount(tx, { id, status: 'PENDING_VERIFICATION' });
      return repository.addIdentityReference(tx, id, pair);
    };
    const [first, second] = await contend(
      db(),
      register(winner),
      register(loser),
      (sql) => sql === INSERT_IDENTITY_SQL,
    );
    expect(first.ok && first.value.outcome).toBe('linked');
    expect(second.ok).toBe(false);
    expect(!second.ok && isAppError(second.error) && second.error.code).toBe(
      'IDENTITY_ALREADY_MAPPED',
    );
    expect(await usersWithId(winner)).toBe(1);
    expect(await usersWithId(loser)).toBe(0);
    expect(await inTx((tx) => repository.findUserIdByIdentity(tx, pair))).toEqual({
      mapped: true,
      userId: winner,
    });
  });

  test('a link for an absent user is IDENTITY_USER_NOT_FOUND; a malformed identity is a TypeError before any statement', async () => {
    const missing = await appRejection(
      inTx((tx) => repository.addIdentityReference(tx, newId(), identity(newSubject('absent')))),
    );
    expect(missing.code).toBe('IDENTITY_USER_NOT_FOUND');
    const userId = await createUser();
    const secret = newSubject('malformed');
    for (const malformed of [
      { provider: 'fake', subject: `${secret}\u0000` },
      { provider: 'not a label', subject: secret },
      { provider: 'fake', subject: '' },
    ]) {
      const statements: string[] = [];
      const thrown = await rejection(
        inTx((tx) =>
          repository.addIdentityReference(recordingTransaction(tx, statements), userId, malformed),
        ),
      );
      expect(thrown).toBeInstanceOf(TypeError);
      expect(String(thrown)).not.toContain(secret);
      expect(statements).toEqual([]);
    }
  });

  test('AC-08: saveAccount is a versioned save: a stale version conflicts, an absent user is not found', async () => {
    const userId = await createUser();
    const loaded = await inTx((tx) => repository.loadAccount(tx, userId));
    if (loaded === undefined) throw new Error('fixture user missing');
    const version = await inTx((tx) =>
      repository.saveAccount(tx, { ...loaded.user, status: 'ACTIVE' }),
    );
    expect(version).toBe(2);
    const saved = await inTx((tx) => repository.loadAccount(tx, userId));
    expect(saved?.user).toMatchObject({ status: 'ACTIVE', version: 2 });
    expect(saved?.user.statusChangedAt.getTime()).toBeGreaterThan(
      loaded.user.statusChangedAt.getTime(),
    );
    const stale = await appRejection(
      inTx((tx) => repository.saveAccount(tx, { ...loaded.user, status: 'SUSPENDED' })),
    );
    expect(stale.code).toBe('IDENTITY_USER_VERSION_CONFLICT');
    expect(stale.details).toEqual({ current_version: 2 });
    const absent = await appRejection(
      inTx((tx) => repository.saveAccount(tx, { ...loaded.user, id: newId() })),
    );
    expect(absent.code).toBe('IDENTITY_USER_NOT_FOUND');
    // an unchanged status keeps its status_changed_at
    if (saved === undefined) throw new Error('saved user missing');
    await inTx((tx) => repository.saveAccount(tx, saved.user));
    const resaved = await inTx((tx) => repository.loadAccount(tx, userId));
    expect(resaved?.user.version).toBe(3);
    expect(resaved?.user.statusChangedAt).toEqual(saved.user.statusChangedAt);
  });

  test('AC-08: two concurrent saves of one user at the same version: exactly one commits', async () => {
    const userId = await createUser();
    const loaded = await inTx((tx) => repository.loadAccount(tx, userId));
    if (loaded === undefined) throw new Error('fixture user missing');
    const [first, second] = await contend(
      db(),
      (tx) => repository.saveAccount(tx, { ...loaded.user, status: 'ACTIVE' }),
      (tx) => repository.saveAccount(tx, { ...loaded.user, status: 'SUSPENDED' }),
      (sql) => sql === UPDATE_USER_SQL,
    );
    expect(first).toEqual({ ok: true, value: 2 });
    expect(!second.ok && isAppError(second.error) && second.error.code).toBe(
      'IDENTITY_USER_VERSION_CONFLICT',
    );
    const account = await inTx((tx) => repository.loadAccount(tx, userId));
    expect(account?.user).toMatchObject({ status: 'ACTIVE', version: 2 });
  });

  test('communication preferences: one row per channel and topic, updated in place', async () => {
    const userId = await createUser();
    const choice = { channel: 'email', topic: 'service_updates' };
    const created = await inTx((tx) =>
      repository.setCommunicationPreference(tx, userId, { ...choice, enabled: true }),
    );
    const updated = await inTx((tx) =>
      repository.setCommunicationPreference(tx, userId, { ...choice, enabled: false }),
    );
    expect(updated).toMatchObject({ id: created.id, ...choice, enabled: false });
    await inTx((tx) =>
      repository.setCommunicationPreference(tx, userId, {
        channel: 'sms',
        topic: 'service_updates',
        enabled: true,
      }),
    );
    const account = await inTx((tx) => repository.loadAccount(tx, userId));
    expect(account?.communicationPreferences.map((p) => [p.channel, p.topic, p.enabled])).toEqual([
      ['email', 'service_updates', false],
      ['sms', 'service_updates', true],
    ]);
    const thrown = await rejection(
      inTx((tx) =>
        repository.setCommunicationPreference(tx, userId, {
          channel: 'E-Mail',
          topic: 'x',
          enabled: true,
        }),
      ),
    );
    expect(thrown).toBeInstanceOf(TypeError);
  });

  test('AC-03 and D10: after an erase every personal-data write is refused with IDENTITY_USER_ERASED', async () => {
    const userId = await createUser();
    const loaded = await inTx((tx) => repository.loadAccount(tx, userId));
    if (loaded === undefined) throw new Error('fixture user missing');
    expect(await inTx((tx) => repository.erasePersonalData(tx, userId))).toBe('erased');
    const erased = await inTx((tx) => repository.loadAccount(tx, userId));
    if (erased === undefined) throw new Error('erased user missing');
    const attempts: readonly (() => Promise<unknown>)[] = [
      () => inTx((tx) => repository.addIdentityReference(tx, userId, identity(newSubject('late')))),
      () => inTx((tx) => repository.ensureProfile(tx, userId)),
      () =>
        inTx((tx) =>
          repository.setCommunicationPreference(tx, userId, {
            channel: 'email',
            topic: 'marketing',
            enabled: true,
          }),
        ),
      // the aggregate loaded after the erase carries erased_at
      () => inTx((tx) => repository.saveAccount(tx, { ...erased.user, status: 'ACTIVE' })),
    ];
    for (const attempt of attempts) {
      const error = await appRejection(attempt());
      expect(error.code).toBe('IDENTITY_USER_ERASED');
      expect(error.details).toBeUndefined();
    }
    // the aggregate loaded before the erase is stale: the erase incremented the version
    const stale = await appRejection(
      inTx((tx) => repository.saveAccount(tx, { ...loaded.user, status: 'ACTIVE' })),
    );
    expect(stale.code).toBe('IDENTITY_USER_VERSION_CONFLICT');
    const after = await inTx((tx) => repository.loadAccount(tx, userId));
    expect(after).toMatchObject({ profile: null, identities: [], communicationPreferences: [] });
  });

  test('ensureProfile restores a missing profile row for a live user and is idempotent', async () => {
    const userId = await createUser();
    const statements: string[] = [];
    const profile = await inTx((tx) =>
      repository.ensureProfile(recordingTransaction(tx, statements), userId),
    );
    expect(profile.userId).toBe(userId);
    expect(statements[0]).toBe(LOCK_USER_FOR_PERSONAL_DATA_SQL);
    expect(await inTx((tx) => repository.ensureProfile(tx, userId))).toEqual(profile);
  });

  test('observability: the repositories log nothing of their own, and no log line holds a subject, SQL or parameter', () => {
    const lines = sink.records.map((record) => JSON.stringify(record));
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(JSON.parse(line)).toMatchObject({ operation: 'database.transaction' });
      for (const subject of subjects) expect(line).not.toContain(subject);
      expect(line).not.toMatch(/\b(?:SELECT|INSERT|UPDATE|DELETE)\b|identity\./);
    }
  });
});
