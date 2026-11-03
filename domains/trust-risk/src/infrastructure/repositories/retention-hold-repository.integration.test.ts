import type { Database, Transaction } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { createMemorySink } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type NewRetentionHoldInput,
  type RetentionHoldAggregate,
  newRetentionHold,
  retentionHoldRelease,
} from '../../domain/aggregates/retention-hold.js';
import { ANONYMOUS_ID } from '../../domain/value-objects/fixtures.test-support.js';
import type { SubjectReference } from '../../domain/value-objects/identifiers.js';
import {
  SYSTEM_ACTOR,
  SYSTEM_ID,
  TEST_REGISTRY,
  newUser,
  retentionHoldRepository as repository,
} from './policy-fixtures.test-support.js';
import { retentionHoldRepository as defaultHoldRepository } from './retention-hold-repository.js';
import {
  appRejection,
  connectTestDatabase,
  constraintOf,
  newId,
  rejection,
} from './risk.test-support.js';
import { write } from './sql.js';

/**
 * The Retention hold repository against a real PostgreSQL (FIX-RISK-001 AC-03 and AC-10; decision
 * D9; FD-14 statement 5 and F-6): a hold round-trips; a subject is held while at least one ACTIVE
 * hold names it and not once only RELEASED holds remain; another subject is unaffected; a stale
 * save is the platform `VERSION_CONFLICT`; a refused save rolls the whole unit of work back; the
 * placement is fixed; the repository logs nothing of its own, and no log line holds a subject, a
 * reason or SQL (the requirement's Observability section). Every test uses fresh subjects.
 */

describe('FIX-RISK-001 RetentionHoldRepository against a real PostgreSQL', () => {
  const sink = createMemorySink();
  const subjectIds: string[] = [];
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const adm = (): DatabaseTestAdmin => {
    if (admin === undefined) throw new Error('admin not initialised');
    return admin;
  };
  const inTx = <T>(fn: (tx: Transaction) => Promise<T>): Promise<T> => db().transaction(fn);
  const newSubject = (type = 'work-order'): SubjectReference => {
    const id = newId();
    subjectIds.push(id);
    return { type, id };
  };
  const place = (subject: SubjectReference, overrides: Partial<NewRetentionHoldInput> = {}) =>
    inTx((tx) =>
      repository.place(
        tx,
        newRetentionHold(
          { subject, kind: 'legal', reason: 'claim reference', placedBy: newUser(), ...overrides },
          TEST_REGISTRY,
        ),
      ),
    );
  const release = (hold: RetentionHoldAggregate) =>
    inTx((tx) =>
      repository.save(tx, {
        id: hold.id,
        version: hold.version,
        state: 'RELEASED',
        release: retentionHoldRelease({
          releasedBy: newUser(),
          releasedAt: new Date(Date.now() + 1000),
          reason: 'claim closed',
        }),
      }),
    );
  const isHeld = (subject: SubjectReference) => inTx((tx) => repository.isHeld(tx, subject));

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

  test('AC-03: a hold placed by a system actor round-trips, field by field', async () => {
    const id = newId();
    const subject = newSubject();
    const placedAt = new Date(Math.floor(Date.now() / 1000) * 1000 - 60_000);
    const placed = await place(subject, {
      id,
      kind: 'claim',
      reason: 'claim reference',
      placedBy: SYSTEM_ACTOR,
      placedAt,
    });
    expect(placed).toMatchObject({
      id,
      subject,
      kind: 'claim',
      state: 'ACTIVE',
      reason: 'claim reference',
      placedBy: SYSTEM_ACTOR,
      placedAt,
      release: null,
      version: 1,
    });
    expect(Object.isFrozen(placed)).toBe(true);
    expect(await inTx((tx) => repository.load(tx, id))).toEqual(placed);
  });

  test('AC-10: a subject is held while one ACTIVE hold names it; another subject is not', async () => {
    const subject = newSubject();
    const other = newSubject();
    const sameIdOtherType = { type: 'property', id: subject.id };
    const hold = await place(subject);
    expect(await isHeld(subject)).toBe(true);
    expect(await isHeld(other)).toBe(false);
    expect(await isHeld(sameIdOtherType)).toBe(false);
    expect(await inTx((tx) => repository.listActiveBySubject(tx, subject))).toEqual([hold]);

    const released = await release(hold);
    expect(released).toMatchObject({ state: 'RELEASED', version: 2 });
    expect(released.release).toMatchObject({ reason: 'claim closed' });
    expect(await inTx((tx) => repository.load(tx, hold.id))).toEqual(released);
    expect(await isHeld(subject)).toBe(false);
    expect(await inTx((tx) => repository.listActiveBySubject(tx, subject))).toEqual([]);
  });

  test('AC-10: with two holds the subject stays held until both are released', async () => {
    const subject = newSubject();
    // The contract is "held while any ACTIVE hold names the subject"; holds placed at the same
    // millisecond have no promised order. Both share one placement time and the first-placed
    // hold takes the larger id, so the listing's tie order is the reverse of insertion every run.
    const placedAt = new Date(Date.now() - 1000);
    const a = newId();
    const b = newId();
    const [low, high] = a < b ? [a, b] : [b, a];
    const first = await place(subject, { id: high, placedAt });
    const second = await place(subject, { kind: 'claim', id: low, placedAt });
    expect(
      (await inTx((tx) => repository.listActiveBySubject(tx, subject)))
        .map((hold) => hold.id)
        .sort(),
    ).toEqual([first.id, second.id].sort());
    await release(first);
    expect(await isHeld(subject)).toBe(true);
    await release(second);
    expect(await isHeld(subject)).toBe(false);
  });

  test('a stale save is VERSION_CONFLICT and writes nothing', async () => {
    const hold = await place(newSubject());
    const released = await release(hold);
    const error = await appRejection(release(hold));
    expect(error.code).toBe('VERSION_CONFLICT');
    expect(error.details).toEqual({ current_version: 2 });
    expect(await inTx((tx) => repository.load(tx, hold.id))).toEqual(released);
  });

  test('a refused save rolls the whole unit of work back as RISK_WRITE_REJECTED', async () => {
    const subject = newSubject();
    const error = await appRejection(
      inTx(async (tx) => {
        const hold = await repository.place(
          tx,
          newRetentionHold({
            subject,
            kind: 'legal',
            reason: 'claim reference',
            placedBy: newUser(),
          }),
        );
        // RELEASED without its release fields: retention_holds_release_check
        return repository.save(tx, {
          id: hold.id,
          version: hold.version,
          state: 'RELEASED',
          release: null,
        });
      }),
    );
    expect(error.code).toBe('RISK_WRITE_REJECTED');
    expect(error.details).toBeUndefined();
    expect(constraintOf(error)).toBe('retention_holds_release_check');
    // the hold placed earlier in the same transaction is gone with it
    expect(await isHeld(subject)).toBe(false);
    const rows = await adm().rows<{ n: number }>(
      'SELECT count(*)::int AS n FROM risk.retention_holds WHERE subject_type = $1 AND subject_id = $2',
      [subject.type, subject.id],
    );
    expect(rows[0]?.n).toBe(0);
  });

  test.each([
    ['subject_id', "'another-subject'"],
    ['kind', "'claim'"],
    ['reason', "'another reason'"],
    ['placed_by_actor_id', 'gen_random_uuid()'],
  ])('the %s of a hold is fixed (retention_holds_immutable)', async (column, value) => {
    const hold = await place(newSubject());
    const error = await appRejection(
      inTx((tx) =>
        write(tx, `UPDATE risk.retention_holds SET ${column} = ${value} WHERE id = $1`, [hold.id]),
      ),
    );
    expect(error.code).toBe('RISK_WRITE_REJECTED');
    expect(constraintOf(error)).toBe('retention_holds_immutable');
    expect(await inTx((tx) => repository.load(tx, hold.id))).toEqual(hold);
  });

  test('a hold placed at the database time can be released at its placement instant', async () => {
    // placed_at is stored at the millisecond the driver reads back, so released_at >= placed_at
    // holds for a release at hold.placedAt (review finding of FIX-RISK-001)
    const hold = await place(newSubject());
    const released = await inTx((tx) =>
      repository.save(tx, {
        id: hold.id,
        version: hold.version,
        state: 'RELEASED',
        release: retentionHoldRelease({
          releasedBy: newUser(),
          releasedAt: hold.placedAt,
          reason: 'placed in error',
        }),
      }),
    );
    expect(released.release?.releasedAt).toEqual(hold.placedAt);
    expect(await inTx((tx) => repository.load(tx, hold.id))).toEqual(released);
  });

  test.each([
    ['another releaser', 'released_by_actor_id = gen_random_uuid()'],
    ['another release time', "released_at = released_at + interval '1 hour'"],
    ['another release reason', "release_reason = 'another reason'"],
  ])('the release record of a RELEASED hold is fixed: %s', async (_case, assignment) => {
    const released = await release(await place(newSubject()));
    const viaSave = await appRejection(
      inTx((tx) =>
        repository.save(tx, {
          id: released.id,
          version: released.version,
          state: 'RELEASED',
          release: retentionHoldRelease({
            releasedBy: newUser(),
            releasedAt: new Date(Date.now() + 5000),
            reason: 'another reason',
          }),
        }),
      ),
    );
    expect(viaSave.code).toBe('RISK_WRITE_REJECTED');
    expect(constraintOf(viaSave)).toBe('retention_holds_release_immutable');
    const viaRaw = await appRejection(
      inTx((tx) =>
        write(tx, `UPDATE risk.retention_holds SET ${assignment} WHERE id = $1`, [released.id]),
      ),
    );
    expect(constraintOf(viaRaw)).toBe('retention_holds_release_immutable');
    expect(await inTx((tx) => repository.load(tx, released.id))).toEqual(released);
  });

  test.each([
    ['a registry id stored as a user', { type: 'user', id: ANONYMOUS_ID }, 'ACTOR_USER_REGISTERED'],
    ['an unregistered system id', { type: 'system', id: SYSTEM_ID }, 'ACTOR_SYSTEM_UNREGISTERED'],
  ] as const)(
    'the default repository refuses %s on place and on a release (D10)',
    async (_case, actor, code) => {
      const subject = newSubject();
      const placed = await rejection(
        inTx((tx) =>
          defaultHoldRepository.place(tx, {
            subject,
            kind: 'legal',
            reason: 'claim reference',
            placedBy: actor,
          }),
        ),
      );
      expect(placed).toBeInstanceOf(TypeError);
      expect(String(placed)).toContain(code);
      expect(String(placed)).not.toContain(actor.id);
      expect(await isHeld(subject)).toBe(false);
      const hold = await place(subject);
      const released = await rejection(
        inTx((tx) =>
          defaultHoldRepository.save(tx, {
            id: hold.id,
            version: hold.version,
            state: 'RELEASED',
            release: { releasedBy: actor, releasedAt: new Date(), reason: 'claim closed' },
          }),
        ),
      );
      expect(released).toBeInstanceOf(TypeError);
      expect(String(released)).toContain(code);
      expect(await inTx((tx) => repository.load(tx, hold.id))).toEqual(hold);
    },
  );

  test('a malformed subject or reason is a TypeError that names the field, never the value', async () => {
    const reason = await rejection(
      inTx((tx) =>
        repository.place(tx, {
          subject: newSubject(),
          kind: 'legal',
          reason: 'line one\nconfidential detail',
          placedBy: newUser(),
        }),
      ),
    );
    expect(reason).toBeInstanceOf(TypeError);
    expect(String(reason)).not.toContain('confidential');
    const subject = await rejection(
      inTx((tx) => repository.isHeld(tx, { type: 'Not A Type', id: 'x' })),
    );
    expect(subject).toBeInstanceOf(TypeError);
  });

  test('load is undefined for an unknown hold', async () => {
    expect(await inTx((tx) => repository.load(tx, newId()))).toBeUndefined();
  });

  test('observability: the repository logs nothing of its own, and no log line holds a subject, a reason or SQL', () => {
    const lines = sink.records.map((record) => JSON.stringify(record));
    expect(lines.length).toBeGreaterThan(0);
    expect(subjectIds.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(JSON.parse(line)).toMatchObject({ operation: 'database.transaction' });
      for (const id of subjectIds) expect(line).not.toContain(id);
      expect(line).not.toMatch(/claim reference|claim closed|placed in error|confidential/);
      expect(line).not.toMatch(/\b(?:SELECT|INSERT|UPDATE|DELETE)\b|risk\./);
    }
  });
});
