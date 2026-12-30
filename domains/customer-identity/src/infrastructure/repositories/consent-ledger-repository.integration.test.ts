import type { Database, Transaction } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { CONSENT_TYPES, type ConsentKey } from '../../domain/aggregates/consent-ledger.js';
import { consentLedgerRepository as repository } from './consent-ledger-repository.js';
import { householdRepository } from './household-repository.js';
import {
  appRejection,
  connectTestDatabase,
  constraintOf,
  createActiveAccount,
  newId,
} from './identity.test-support.js';

/**
 * The Consent ledger repository against a real PostgreSQL (FIX-ID-001 AC-04 and AC-05, D8): the
 * database keeps both tables append-only, and effective consent is derived from the latest record
 * per key. Every test writes under its own fresh user and asserts only over that user's rows.
 */

describe('FIX-ID-001 ConsentLedgerRepository against a real PostgreSQL', () => {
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
  const createUser = async (): Promise<string> =>
    (await inTx((tx) => createActiveAccount(tx))).user.id;
  const keyFor = (userId: string, overrides: Partial<ConsentKey> = {}): ConsentKey => ({
    userId,
    consentType: 'media_capture',
    scope: 'homeowner_account',
    householdId: null,
    ...overrides,
  });
  const append = (key: ConsentKey, status: 'GRANTED' | 'WITHDRAWN', effectiveAt?: Date) =>
    inTx((tx) =>
      repository.appendConsent(tx, {
        ...key,
        status,
        ...(effectiveAt === undefined ? {} : { effectiveAt }),
      }),
    );
  const effective = (key: ConsentKey) => inTx((tx) => repository.readEffectiveConsent(tx, key));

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

  test('AC-04: the database refuses UPDATE, DELETE and TRUNCATE on consent and terms records', async () => {
    const userId = await createUser();
    await append(keyFor(userId), 'GRANTED');
    await inTx((tx) =>
      repository.appendTermsAcceptance(tx, {
        userId,
        documentType: 'terms_of_service',
        termsVersion: 'fixture-1',
      }),
    );
    const snapshot = () =>
      adm().rows(
        "SELECT 'consent' AS kind, id, status AS value FROM identity.consents WHERE user_id = $1 UNION ALL SELECT 'terms', id, terms_version FROM identity.terms_acceptances WHERE user_id = $1 ORDER BY kind",
        [userId],
      );
    const before = await snapshot();
    expect(before).toHaveLength(2);
    for (const sql of [
      "UPDATE identity.consents SET status = 'WITHDRAWN' WHERE user_id = $1",
      'DELETE FROM identity.consents WHERE user_id = $1',
      "UPDATE identity.terms_acceptances SET terms_version = 'tampered' WHERE user_id = $1",
      'DELETE FROM identity.terms_acceptances WHERE user_id = $1',
    ]) {
      const error = await appRejection(inTx((tx) => tx.query(sql, [userId])));
      expect(error.code).toBe('DATABASE_STATEMENT_FAILED');
    }
    for (const sql of ['TRUNCATE identity.consents', 'TRUNCATE identity.terms_acceptances']) {
      const error = await appRejection(inTx((tx) => tx.query(sql)));
      expect(error.code).toBe('DATABASE_STATEMENT_FAILED');
    }
    expect(await snapshot()).toEqual(before);
  });

  test('AC-04: grant, withdraw, grant reads GRANTED; a final withdrawal reads WITHDRAWN; no record reads NOT_GRANTED', async () => {
    const key = keyFor(await createUser());
    expect(await effective(key)).toBe('NOT_GRANTED');
    await append(key, 'GRANTED');
    await append(key, 'WITHDRAWN');
    await append(key, 'GRANTED');
    expect(await effective(key)).toBe('GRANTED');
    await append(key, 'WITHDRAWN');
    expect(await effective(key)).toBe('WITHDRAWN');
    const history = await inTx((tx) => repository.listConsents(tx, key.userId));
    expect(history.map((record) => record.status)).toEqual([
      'GRANTED',
      'WITHDRAWN',
      'GRANTED',
      'WITHDRAWN',
    ]);
    const seqs = history.map((record) => BigInt(record.seq));
    expect(seqs).toEqual([...seqs].sort((a, b) => (a < b ? -1 : 1)));
  });

  test('AC-04: a grant on one scope or household never counts for another', async () => {
    const userId = await createUser();
    const [householdA, householdB] = await inTx(async (tx) => [
      (await householdRepository.createHousehold(tx)).id,
      (await householdRepository.createHousehold(tx)).id,
    ]);
    const scopeA = keyFor(userId, { scope: `property:${newId()}` });
    const scopeB = keyFor(userId, { scope: `property:${newId()}` });
    await append(scopeA, 'GRANTED');
    await append(scopeB, 'WITHDRAWN');
    expect([await effective(scopeA), await effective(scopeB)]).toEqual(['GRANTED', 'WITHDRAWN']);
    const inA = keyFor(userId, { householdId: householdA });
    const inB = keyFor(userId, { householdId: householdB });
    await append(inA, 'GRANTED');
    await append(inB, 'WITHDRAWN');
    expect([await effective(inA), await effective(inB)]).toEqual(['GRANTED', 'WITHDRAWN']);
    // a null household matches only a null household
    expect(await effective(keyFor(userId))).toBe('NOT_GRANTED');
  });

  test('AC-04: a withdrawal recorded after a grant but stating an earlier business time reads WITHDRAWN', async () => {
    const key = keyFor(await createUser());
    await append(key, 'GRANTED');
    await append(key, 'WITHDRAWN', new Date(Date.now() - 86_400_000));
    expect(await effective(key)).toBe('WITHDRAWN');
  });

  test('AC-04: a future-dated record is refused by consents_effective_at_check, and so is future-dated terms acceptance', async () => {
    const userId = await createUser();
    const future = new Date(Date.now() + 3_600_000);
    const consent = await appRejection(append(keyFor(userId), 'GRANTED', future));
    expect(consent.code).toBe('IDENTITY_WRITE_REJECTED');
    expect(constraintOf(consent)).toBe('consents_effective_at_check');
    const terms = await appRejection(
      inTx((tx) =>
        repository.appendTermsAcceptance(tx, {
          userId,
          documentType: 'terms_of_service',
          termsVersion: 'v1',
          acceptedAt: future,
        }),
      ),
    );
    expect(constraintOf(terms)).toBe('terms_acceptances_accepted_at_check');
    expect(await inTx((tx) => repository.listConsents(tx, userId))).toEqual([]);
  });

  test('AC-05: each of the six consent types is stored and read on its own', async () => {
    const userId = await createUser();
    for (const [index, consentType] of CONSENT_TYPES.entries()) {
      const key = keyFor(userId, { consentType });
      expect(await effective(key)).toBe('NOT_GRANTED');
      await append(key, 'GRANTED');
      // granting this type changed no other type's effective state
      for (const [other, otherType] of CONSENT_TYPES.entries()) {
        expect(await effective(keyFor(userId, { consentType: otherType }))).toBe(
          other <= index ? 'GRANTED' : 'NOT_GRANTED',
        );
      }
    }
    await append(keyFor(userId, { consentType: 'marketing' }), 'WITHDRAWN');
    const states = await Promise.all(
      CONSENT_TYPES.map(async (consentType) => [
        consentType,
        await effective(keyFor(userId, { consentType })),
      ]),
    );
    expect(Object.fromEntries(states)).toEqual({
      media_capture: 'GRANTED',
      audio_narration: 'GRANTED',
      ai_training_evaluation: 'GRANTED',
      marketing: 'WITHDRAWN',
      waitlist: 'GRANTED',
      voice_input: 'GRANTED',
    });
  });

  test('a consent record round-trips its version identifier and business time; terms acceptances append in order', async () => {
    const userId = await createUser();
    const effectiveAt = new Date(Date.now() - 60_000);
    const record = await inTx((tx) =>
      repository.appendConsent(tx, {
        ...keyFor(userId, { consentType: 'waitlist', scope: 'waitlist' }),
        status: 'GRANTED',
        policyOrTermsVersion: 'privacy-2026-11',
        effectiveAt,
      }),
    );
    expect(record).toMatchObject({
      consentType: 'waitlist',
      scope: 'waitlist',
      householdId: null,
      status: 'GRANTED',
      policyOrTermsVersion: 'privacy-2026-11',
      effectiveAt,
    });
    expect(record.recordedAt.getTime()).toBeGreaterThanOrEqual(effectiveAt.getTime());
    expect(await inTx((tx) => repository.listConsents(tx, userId))).toEqual([record]);
    const first = await inTx((tx) =>
      repository.appendTermsAcceptance(tx, {
        userId,
        documentType: 'terms_of_service',
        termsVersion: 'terms-1',
      }),
    );
    const second = await inTx((tx) =>
      repository.appendTermsAcceptance(tx, {
        userId,
        documentType: 'terms_of_service',
        termsVersion: 'terms-2',
      }),
    );
    expect(await inTx((tx) => repository.listTermsAcceptances(tx, userId))).toEqual([
      first,
      second,
    ]);
    expect([first.documentType, second.documentType]).toEqual([
      'terms_of_service',
      'terms_of_service',
    ]);
  });

  test('FIX-ID-002 D12: a terms acceptance stores the document type it names; a malformed one is refused before any statement', async () => {
    const userId = await createUser();
    const privacy = await inTx((tx) =>
      repository.appendTermsAcceptance(tx, {
        userId,
        documentType: 'privacy_policy',
        termsVersion: 'privacy-1',
      }),
    );
    expect(privacy.documentType).toBe('privacy_policy');
    for (const documentType of ['', 'Privacy', 'privacy-policy', undefined]) {
      await expect(
        inTx((tx) =>
          repository.appendTermsAcceptance(tx, {
            userId,
            documentType: documentType as never,
            termsVersion: 'privacy-2',
          }),
        ),
      ).rejects.toThrow(/input\.documentType must be a snake_case key/);
    }
    expect(await inTx((tx) => repository.listTermsAcceptances(tx, userId))).toEqual([privacy]);
  });
});
