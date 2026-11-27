import type { AuthIdentity } from '@fixora/platform-auth';
import { recordAuditEvent } from '@fixora/platform-audit';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Database, Transaction } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { isAppError } from '@fixora/platform-errors';
import { runWithContext } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { consentLedgerRepository } from './consent-ledger-repository.js';
import { householdRepository } from './household-repository.js';
import {
  connectTestDatabase,
  contend,
  createActiveAccount,
  newId,
  recordingTransaction,
} from './identity.test-support.js';
import { roleCatalogRepository } from './role-catalog-repository.js';
import { LOCK_USER_FOR_PERSONAL_DATA_SQL } from './sql.js';
import {
  LOCK_USER_FOR_ERASE_SQL,
  userAccountRepository as repository,
} from './user-account-repository.js';

/**
 * AC-11 against a real PostgreSQL (FIX-ID-001 decision D10; FD-14 statements 2 and 3): the erase
 * removes the profile, the contact choices and every identity reference, keeps the User row as an
 * anonymous id, issues no statement outside `identity` and leaves the audit rows that name the id
 * unchanged. The audit rows are written and read through `@fixora/platform-audit`, so this suite
 * names no `platform` table. Erasure is final under the user-row lock, whichever of an erase and a
 * racing link commits first.
 */

const identityFor = (label: string): AuthIdentity => ({
  provider: 'fake',
  subject: `fixture|erase-${label}|${newId()}`,
});

describe('FIX-ID-001 erasePersonalData against a real PostgreSQL', () => {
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
  const references = async (userId: string): Promise<number> =>
    (
      await adm().rows<{ n: number }>(
        'SELECT count(*)::int AS n FROM identity.auth_identity_references WHERE user_id = $1',
        [userId],
      )
    )[0]?.n ?? -1;
  const createUser = async (): Promise<string> =>
    (await inTx((tx) => createActiveAccount(tx))).user.id;

  beforeAll(async () => {
    database = connectTestDatabase();
    admin = createDatabaseTestAdmin(database, {
      applyBundledMigrations: true,
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('AC-11: the erase removes personal data, keeps the anonymous User row and history, and leaves audit rows untouched', async () => {
    const pair = identityFor('main');
    const second = identityFor('second');
    const userId = await createUser();
    const householdId = newId();
    await inTx(async (tx) => {
      await repository.addIdentityReference(tx, userId, pair);
      await repository.addIdentityReference(tx, userId, second);
      await repository.setCommunicationPreference(tx, userId, {
        channel: 'email',
        topic: 'service_updates',
        enabled: true,
      });
      await consentLedgerRepository.appendConsent(tx, {
        userId,
        consentType: 'media_capture',
        scope: 'homeowner_account',
        householdId: null,
        status: 'GRANTED',
      });
      await consentLedgerRepository.appendTermsAcceptance(tx, {
        userId,
        documentType: 'terms_of_service',
        termsVersion: 'terms-1',
      });
      await householdRepository.createHousehold(tx, { id: householdId });
      await householdRepository.addMember(tx, { householdId, userId, householdRole: 'owner' });
      const homeowner = await roleCatalogRepository.findRoleByKey(tx, 'homeowner');
      if (homeowner === undefined) throw new Error('the seeded homeowner role is missing');
      await roleCatalogRepository.assignRole(tx, {
        userId,
        roleId: homeowner.id,
        scope: { type: 'platform' },
      });
    });
    // the mapped internal User id is the audit actor; the provider subject never is (ADR-0012 R3)
    const lookup = await inTx((tx) => repository.findUserIdByIdentity(tx, pair));
    expect(lookup).toEqual({ mapped: true, userId });
    await runWithContext({ correlation_id: 'fixture-erase-correlation' }, () =>
      inTx((tx) =>
        recordAuditEvent(tx, {
          actor: { type: 'user', id: userId },
          action: 'fixture.account.touch',
          resource: { type: 'user', id: userId },
          after: { status: 'ACTIVE' },
        }),
      ),
    );
    const auditBefore = await readAuditEvents(db(), { actorId: userId });
    expect(auditBefore).toHaveLength(1);
    const before = await inTx((tx) => repository.loadAccount(tx, userId));
    if (before === undefined) throw new Error('fixture user missing');

    const statements: string[] = [];
    const outcome = await inTx((tx) =>
      repository.erasePersonalData(recordingTransaction(tx, statements), userId),
    );
    expect(outcome).toBe('erased');
    // only identity tables, and no statement names the audit table or any other schema
    expect(statements.length).toBeGreaterThan(0);
    for (const sql of statements) {
      expect(sql).toMatch(
        /\bidentity\.(?:users|user_profiles|auth_identity_references|communication_preferences|contact_addresses)\b/,
      );
      expect(sql).not.toMatch(/\bplatform\.|audit_events/);
    }

    const after = await inTx((tx) => repository.loadAccount(tx, userId));
    expect(after).toMatchObject({ profile: null, identities: [], communicationPreferences: [] });
    expect(after?.user).toMatchObject({
      id: userId,
      status: before.user.status,
      version: before.user.version + 1,
    });
    expect(after?.user.erasedAt).toBeInstanceOf(Date);
    for (const reference of [pair, second]) {
      expect(await inTx((tx) => repository.findUserIdByIdentity(tx, reference))).toEqual({
        mapped: false,
      });
    }
    // consent and terms history, membership and assignment stay as references to the anonymous id
    expect(await inTx((tx) => consentLedgerRepository.listConsents(tx, userId))).toHaveLength(1);
    expect(
      await inTx((tx) => consentLedgerRepository.listTermsAcceptances(tx, userId)),
    ).toHaveLength(1);
    const household = await inTx((tx) => householdRepository.loadHousehold(tx, householdId));
    expect(household?.members.map((member) => member.userId)).toEqual([userId]);
    expect(
      await inTx((tx) => roleCatalogRepository.listActiveAssignments(tx, userId)),
    ).toHaveLength(1);
    // the audit rows naming the id are unchanged, and no column holds a provider subject
    const auditAfter = await readAuditEvents(db(), { actorId: userId });
    expect(auditAfter).toEqual(auditBefore);
    for (const reference of [pair, second]) {
      expect(JSON.stringify(auditAfter)).not.toContain(reference.subject);
    }

    expect(await inTx((tx) => repository.erasePersonalData(tx, userId))).toBe('already-erased');
    expect(await inTx((tx) => repository.erasePersonalData(tx, newId()))).toBe('not-found');
  });

  test('D10: an erase racing a link that holds the user lock first ends with zero references', async () => {
    const userId = await createUser();
    const [link, erase] = await contend(
      db(),
      (tx) => repository.addIdentityReference(tx, userId, identityFor('link-first')),
      (tx) => repository.erasePersonalData(tx, userId),
      (sql) => sql === LOCK_USER_FOR_ERASE_SQL,
    );
    expect(link.ok && link.value.outcome).toBe('linked');
    expect(erase).toEqual({ ok: true, value: 'erased' });
    expect(await references(userId)).toBe(0);
  });

  test('D10: a link racing an erase that holds the user lock first is refused and leaves zero references', async () => {
    const userId = await createUser();
    const [erase, link] = await contend(
      db(),
      (tx) => repository.erasePersonalData(tx, userId),
      (tx) => repository.addIdentityReference(tx, userId, identityFor('erase-first')),
      (sql) => sql === LOCK_USER_FOR_PERSONAL_DATA_SQL,
    );
    expect(erase).toEqual({ ok: true, value: 'erased' });
    expect(!link.ok && isAppError(link.error) && link.error.code).toBe('IDENTITY_USER_ERASED');
    expect(await references(userId)).toBe(0);
  });
});
