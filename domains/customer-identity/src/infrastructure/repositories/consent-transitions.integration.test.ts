import type { Database, Transaction } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { CONSENT_TYPES, type ConsentType } from '../../domain/aggregates/consent-ledger.js';
import { consentLedgerRepository as ledger } from './consent-ledger-repository.js';
import {
  runAcceptTerms,
  runGrantConsent,
  runSetCommunicationPreference,
  runWithdrawConsent,
} from './consent-transitions.js';
import { runCloseAccount } from './account-transitions.js';
import {
  SYSTEM_ACTOR,
  appRejection,
  connectTestDatabase,
  constraintOf,
  contend,
  createActiveAccount,
  userActor,
} from './identity.test-support.js';
import { LOCK_USER_FOR_PERSONAL_DATA_SQL } from './sql.js';
import {
  LOCK_USERS_FOR_CHANGE_SQL,
  userAccountRepository as users,
} from './user-account-repository.js';

/**
 * FIX-ID-003 Consent and preference runners against a real PostgreSQL (decisions D7, D8): AC-03,
 * AC-04, AC-05 and AC-11. Every test creates its own user and asserts only over its rows.
 */

const keyOf = (userId: string, consentType: ConsentType, scope = 'homeowner_account') => ({
  userId,
  consentType,
  scope,
  householdId: null,
});

describe('FIX-ID-003 Consent and preference runners against a real PostgreSQL', () => {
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
  const newUser = async (): Promise<string> =>
    (await inTx((tx) => createActiveAccount(tx))).user.id;
  const effective = (userId: string, type: ConsentType) =>
    inTx((tx) => ledger.readEffectiveConsent(tx, keyOf(userId, type)));
  const preferences = (userId: string) =>
    adm().rows<{ channel: string; topic: string; enabled: boolean }>(
      'SELECT channel, topic, enabled FROM identity.communication_preferences WHERE user_id = $1 ORDER BY channel COLLATE "C", topic COLLATE "C"',
      [userId],
    );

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

  test('AC-03: each consent, waitlist and voice input included, is granted and withdrawn on its own', async () => {
    expect(CONSENT_TYPES).toHaveLength(6);
    for (const changedType of CONSENT_TYPES) {
      const userId = await newUser();
      const actor = userActor(userId);
      for (const type of CONSENT_TYPES) {
        const granted = await inTx((tx) =>
          runGrantConsent(tx, { actor, key: keyOf(userId, type) }),
        );
        expect(granted.outcome).toBe('changed');
      }
      const withdrawn = await inTx((tx) =>
        runWithdrawConsent(tx, { actor, key: keyOf(userId, changedType) }),
      );
      expect(withdrawn.outcome).toBe('changed');
      for (const type of CONSENT_TYPES) {
        expect(await effective(userId, type)).toBe(type === changedType ? 'WITHDRAWN' : 'GRANTED');
      }
    }
  });

  test('AC-03: accepting terms appends a terms acceptance and grants no consent', async () => {
    const userId = await newUser();
    const result = await inTx((tx) =>
      runAcceptTerms(tx, {
        actor: userActor(userId),
        userId,
        documentType: 'terms_of_service',
        termsVersion: 'terms-2026-11',
      }),
    );
    expect(result.outcome === 'changed' && result.state.termsVersion).toBe('terms-2026-11');
    expect(await inTx((tx) => ledger.listConsents(tx, userId))).toEqual([]);
    for (const type of CONSENT_TYPES) expect(await effective(userId, type)).toBe('NOT_GRANTED');
  });

  test('AC-04: grant, withdraw, grant appends three records and the history is unchanged', async () => {
    const userId = await newUser();
    const actor = userActor(userId);
    const key = keyOf(userId, 'media_capture');
    await inTx((tx) => runGrantConsent(tx, { actor, key }));
    await inTx((tx) => runWithdrawConsent(tx, { actor, key }));
    const firstTwo = await inTx((tx) => ledger.listConsents(tx, userId));
    expect(firstTwo.map((record) => record.status)).toEqual(['GRANTED', 'WITHDRAWN']);
    const regrant = await inTx((tx) => runGrantConsent(tx, { actor, key }));
    expect(regrant.outcome === 'changed' && regrant.state.record.status).toBe('GRANTED');
    const history = await inTx((tx) => ledger.listConsents(tx, userId));
    expect(history.map((record) => record.status)).toEqual(['GRANTED', 'WITHDRAWN', 'GRANTED']);
    expect(history.slice(0, 2)).toEqual(firstTwo);
    expect(new Set(history.map((record) => record.id)).size).toBe(3);
    // a repeat is recognisable and writes nothing (requirement "Idempotency")
    const repeat = await inTx((tx) => runGrantConsent(tx, { actor, key }));
    expect(repeat.outcome === 'refused' && repeat.alreadyInState).toBe(true);
    expect(await inTx((tx) => ledger.listConsents(tx, userId))).toHaveLength(3);
  });

  test('effective consent and history follow the numeric append order past seq 9 (regression)', async () => {
    const userId = await newUser();
    const actor = userActor(userId);
    const key = keyOf(userId, 'waitlist');
    // move the identity sequence just below the next power of ten, so the rounds cross a digit boundary
    const next = await adm().rows<{ value: string }>(
      'SELECT (power(10, length((COALESCE(max(seq), 0) + 4)::text)) - 3)::bigint::text AS value FROM identity.consents',
    );
    await adm().rows(
      "SELECT setval(pg_get_serial_sequence('identity.consents', 'seq'), $1::bigint)",
      [next[0]?.value ?? '7'],
    );
    for (let round = 0; round < 6; round += 1) {
      await inTx((tx) => runGrantConsent(tx, { actor, key }));
      await inTx((tx) => runWithdrawConsent(tx, { actor, key }));
      expect(await effective(userId, 'waitlist')).toBe('WITHDRAWN');
    }
    const history = await inTx((tx) => ledger.listConsents(tx, userId));
    const seqs = history.map((record) => BigInt(record.seq));
    expect(seqs).toEqual([...seqs].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
    expect(history.at(-1)?.status).toBe('WITHDRAWN');
  });

  test('AC-05: enabling a marketing channel without effective marketing consent is refused', async () => {
    const userId = await newUser();
    const actor = userActor(userId);
    const enable = () =>
      inTx((tx) =>
        runSetCommunicationPreference(tx, {
          actor,
          userId,
          channel: 'email',
          topic: 'marketing',
          enabled: true,
        }),
      );
    const refused = await enable();
    expect(refused.outcome === 'refused' && refused.error.code).toBe(
      'IDENTITY_MARKETING_CONSENT_REQUIRED',
    );
    expect(await preferences(userId)).toEqual([]);
    // a non-marketing topic needs no marketing consent
    const service = await inTx((tx) =>
      runSetCommunicationPreference(tx, {
        actor,
        userId,
        channel: 'email',
        topic: 'service_updates',
        enabled: true,
      }),
    );
    expect(service.outcome).toBe('changed');
    await inTx((tx) => runGrantConsent(tx, { actor, key: keyOf(userId, 'marketing') }));
    expect((await enable()).outcome).toBe('changed');
    // the backstop translates a direct enable without consent to the same code
    const other = await newUser();
    const error = await appRejection(
      inTx((tx) =>
        users.setCommunicationPreference(tx, other, {
          channel: 'sms',
          topic: 'marketing',
          enabled: true,
        }),
      ),
    );
    expect([error.code, constraintOf(error)]).toEqual([
      'IDENTITY_MARKETING_CONSENT_REQUIRED',
      'communication_preferences_marketing_consent_check',
    ]);
  });

  test('AC-05: withdrawing marketing consent disables every marketing channel in the same transaction', async () => {
    const userId = await newUser();
    const actor = userActor(userId);
    await inTx((tx) => runGrantConsent(tx, { actor, key: keyOf(userId, 'marketing') }));
    for (const channel of ['email', 'sms', 'push']) {
      await inTx((tx) =>
        runSetCommunicationPreference(tx, {
          actor,
          userId,
          channel,
          topic: 'marketing',
          enabled: true,
        }),
      );
    }
    await inTx((tx) =>
      runSetCommunicationPreference(tx, {
        actor,
        userId,
        channel: 'email',
        topic: 'service_updates',
        enabled: true,
      }),
    );
    const { result, inside } = await inTx(async (tx) => {
      const withdrawal = await runWithdrawConsent(tx, { actor, key: keyOf(userId, 'marketing') });
      // read inside the same transaction, before commit
      const rows = await tx.query<{ channel: string; enabled: boolean }>(
        'SELECT channel, enabled FROM identity.communication_preferences WHERE user_id = $1 AND topic = \'marketing\' ORDER BY channel COLLATE "C"',
        [userId],
      );
      return { result: withdrawal, inside: rows.rows };
    });
    expect(result.outcome).toBe('changed');
    if (result.outcome !== 'changed') return;
    expect(result.state.disabledPreferences.map((p) => [p.channel, p.enabled])).toEqual([
      ['email', false],
      ['push', false],
      ['sms', false],
    ]);
    expect(inside.every((row) => !row.enabled)).toBe(true);
    expect(await preferences(userId)).toEqual([
      { channel: 'email', topic: 'marketing', enabled: false },
      { channel: 'email', topic: 'service_updates', enabled: true },
      { channel: 'push', topic: 'marketing', enabled: false },
      { channel: 'sms', topic: 'marketing', enabled: false },
    ]);
  });

  test('AC-11: two concurrent identical grants give one record; the other is alreadyInState', async () => {
    const userId = await newUser();
    const actor = userActor(userId);
    const key = keyOf(userId, 'ai_training_evaluation');
    const [first, second] = await contend(
      db(),
      (tx) => runGrantConsent(tx, { actor, key }),
      (tx) => runGrantConsent(tx, { actor, key }),
      (sql) => sql === LOCK_USERS_FOR_CHANGE_SQL,
    );
    expect(first.ok && first.value.outcome).toBe('changed');
    expect(second.ok && second.value.outcome === 'refused' && second.value.alreadyInState).toBe(
      true,
    );
    const records = await inTx((tx) => ledger.listConsents(tx, userId));
    expect(records.map((record) => [record.consentType, record.status])).toEqual([
      ['ai_training_evaluation', 'GRANTED'],
    ]);
  });

  describe('review fixes', () => {
    const marketingPreference = (userId: string, enabled: boolean) =>
      inTx((tx) =>
        runSetCommunicationPreference(tx, {
          actor: userActor(userId),
          userId,
          channel: 'email',
          topic: 'marketing',
          enabled,
        }),
      );

    test('invariant 4: a WITHDRAWN marketing record appended outside the runner while the runner enables a channel leaves it disabled', async () => {
      const userId = await newUser();
      await inTx((tx) =>
        runGrantConsent(tx, { actor: userActor(userId), key: keyOf(userId, 'marketing') }),
      );
      await marketingPreference(userId, false);
      const [first, second] = await contend(
        db(),
        (tx) =>
          runSetCommunicationPreference(tx, {
            actor: userActor(userId),
            userId,
            channel: 'email',
            topic: 'marketing',
            enabled: true,
          }),
        (tx) => ledger.appendConsent(tx, { ...keyOf(userId, 'marketing'), status: 'WITHDRAWN' }),
        (sql) => sql.startsWith('INSERT INTO identity.consents'),
      );
      expect(first.ok && first.value.outcome).toBe('changed');
      expect(second.ok).toBe(true);
      expect(await effective(userId, 'marketing')).toBe('WITHDRAWN');
      expect(await preferences(userId)).toEqual([
        { channel: 'email', topic: 'marketing', enabled: false },
      ]);
    });

    test('invariant 4: a marketing channel enabled outside the runner while a WITHDRAWN record is pending is refused', async () => {
      const userId = await newUser();
      await inTx((tx) =>
        runGrantConsent(tx, { actor: userActor(userId), key: keyOf(userId, 'marketing') }),
      );
      const [first, second] = await contend(
        db(),
        (tx) => ledger.appendConsent(tx, { ...keyOf(userId, 'marketing'), status: 'WITHDRAWN' }),
        (tx) =>
          users.setCommunicationPreference(tx, userId, {
            channel: 'email',
            topic: 'marketing',
            enabled: true,
          }),
        (sql) =>
          sql === LOCK_USER_FOR_PERSONAL_DATA_SQL ||
          sql.startsWith('INSERT INTO identity.communication_preferences'),
      );
      expect(first.ok).toBe(true);
      expect(second.ok).toBe(false);
      if (!second.ok) {
        expect(constraintOf(second.error)).toBe(
          'communication_preferences_marketing_consent_check',
        );
      }
      expect(await preferences(userId)).toEqual([]);
    });

    test('AC-02: a CLOSED subject is refused a grant, a terms acceptance and an enabled channel by any actor; withdrawing and disabling pass', async () => {
      const userId = await newUser();
      const other = await newUser();
      await inTx((tx) =>
        runGrantConsent(tx, { actor: userActor(userId), key: keyOf(userId, 'marketing') }),
      );
      await marketingPreference(userId, true);
      const closed = await inTx(async (tx) =>
        runCloseAccount(tx, {
          actor: userActor(userId),
          userId,
          expectedVersion: (await users.loadAccount(tx, userId))?.user.version ?? 0,
        }),
      );
      expect(closed.outcome).toBe('changed');
      for (const actor of [SYSTEM_ACTOR, userActor(other)]) {
        const grant = await inTx((tx) =>
          runGrantConsent(tx, { actor, key: keyOf(userId, 'waitlist') }),
        );
        const terms = await inTx((tx) =>
          runAcceptTerms(tx, {
            actor,
            userId,
            documentType: 'terms_of_service',
            termsVersion: 'terms-2026-11',
          }),
        );
        const enable = await inTx((tx) =>
          runSetCommunicationPreference(tx, {
            actor,
            userId,
            channel: 'sms',
            topic: 'marketing',
            enabled: true,
          }),
        );
        for (const [result, operation] of [
          [grant, 'GrantConsent'],
          [terms, 'AcceptTerms'],
          [enable, 'EnableCommunicationPreference'],
        ] as const) {
          expect(result.outcome === 'refused' && [result.error.code, result.error.details]).toEqual(
            ['IDENTITY_ACCOUNT_RESTRICTED', { operation, account_status: 'CLOSED' }],
          );
        }
      }
      const disable = await inTx((tx) =>
        runSetCommunicationPreference(tx, {
          actor: SYSTEM_ACTOR,
          userId,
          channel: 'email',
          topic: 'marketing',
          enabled: false,
        }),
      );
      expect(disable.outcome).toBe('changed');
      const withdraw = await inTx((tx) =>
        runWithdrawConsent(tx, { actor: SYSTEM_ACTOR, key: keyOf(userId, 'marketing') }),
      );
      expect(withdraw.outcome).toBe('changed');
      expect(await preferences(userId)).toEqual([
        { channel: 'email', topic: 'marketing', enabled: false },
      ]);
      const records = await inTx((tx) => ledger.listConsents(tx, userId));
      expect(records.map((record) => [record.consentType, record.status])).toEqual([
        ['marketing', 'GRANTED'],
        ['marketing', 'WITHDRAWN'],
      ]);
      expect(await inTx((tx) => ledger.listTermsAcceptances(tx, userId))).toEqual([]);
    });
  });
});
