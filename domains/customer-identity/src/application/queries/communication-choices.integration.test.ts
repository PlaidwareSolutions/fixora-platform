import type { Database } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  type RecordingDatabase,
  createDatabaseTestAdmin,
  recordTransactionWrites,
} from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { decideInTransaction } from './authorizer.js';
import { SWITCHED_ON_CHANNELS } from './contact-facts.js';
import {
  type Harness,
  type ReachableStatus,
  codeOf,
  createHarness,
  userAt,
  valueOf,
} from '../commands/application-integration.test-support.js';
import {
  COMMUNICATION_PREFERENCE_UPDATE,
  COMMUNICATION_TOPICS,
} from '../commands/communication-preference.js';
import { createCustomerIdentityFacade } from '../../contracts/public.js';
import { connectTestDatabase } from '../../infrastructure/repositories/identity.test-support.js';
import { userAccountRepository } from '../../infrastructure/repositories/user-account-repository.js';

/**
 * FIX-HO-017 Part 2 against a real PostgreSQL (plan D-13 to D-16; G-HO-017-1 option A): the
 * preference read states one choice per switched-on channel and vocabulary topic, the same channels
 * `GetContactFacts` answers a basis on (acceptance criterion 3); `enabled` is the stored value or
 * false; `can_enable` is true exactly when `UpdateCommunicationPreference` accepts switching that
 * choice on, compared here with the real command for each account status and for marketing with and
 * without the marketing consent (invariant 4). The route's permission step is proved through the
 * real pipeline in `apps/api/src/communication-preference-choices.integration.test.ts`.
 */

/** Channels a choice could wrongly name: the switched-on one and every channel token in use elsewhere. */
const CANDIDATE_CHANNELS = ['email', 'in_app', 'push', 'sms'] as const;
const TRANSACTIONAL = 'service_updates';

describe('FIX-HO-017 Part 2: the communication-preference choices against a real PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  let recording: RecordingDatabase | undefined;
  let harness: Harness | undefined;
  const h = (): Harness => {
    if (harness === undefined) throw new Error('harness not initialised');
    return harness;
  };
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const as = (userId: string) => ({ type: 'user' as const, userId });
  const read = (userId: string) => h().app.queries.getCommunicationPreferences(userId);
  const set = (userId: string, channel: string, topic: string, enabled: boolean) =>
    h().run((tx) =>
      h().app.commands.updateCommunicationPreference(tx, {
        actor: as(userId),
        channel,
        topic,
        body: { enabled },
      }),
    );
  const grantMarketing = async (userId: string) =>
    valueOf(
      await h().run((tx) =>
        h().app.commands.grantConsent(tx, { actor: as(userId), consentType: 'marketing' }),
      ),
    );
  const preferenceRows = async (userId: string): Promise<number> =>
    Number(
      (
        await db().transaction((tx) =>
          tx.query<{ n: string }>(
            'SELECT count(*)::text AS n FROM identity.communication_preferences WHERE user_id = $1',
            [userId],
          ),
        )
      ).rows[0]?.n ?? '0',
    );

  /**
   * For every choice of the read: `can_enable` equals whether the real command accepts switching it
   * on. Each choice is tried once, so the comparison is against the command, not a copy of its rule.
   */
  async function expectCanEnableIsTheCommand(userId: string): Promise<boolean[]> {
    const { choices } = await read(userId);
    const stated: boolean[] = [];
    for (const choice of choices) {
      const ran = await set(userId, choice.channel, choice.topic, true);
      expect(ran.ok, `${choice.channel}/${choice.topic}: ${String(codeOf(ran))}`).toBe(
        choice.can_enable,
      );
      stated.push(choice.can_enable);
    }
    return stated;
  }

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
    recording = recordTransactionWrites(database);
    harness = createHarness(recording);
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('AC-3: the choices name exactly the channels GetContactFacts answers on, each vocabulary topic once, in order', async () => {
    const user = await userAt(h(), 'ACTIVE');
    const facade = createCustomerIdentityFacade({ database: db() });
    const answered: string[] = [];
    for (const channel of CANDIDATE_CHANNELS) {
      const facts = await facade.getContactFacts(user.userId, { channel, topic: TRANSACTIONAL });
      if (facts.consent !== 'UNDECIDED') answered.push(channel);
    }
    const { choices } = await read(user.userId);
    const channels = [...new Set(choices.map((choice) => choice.channel))];
    expect(channels).toEqual(answered);
    expect(channels).toEqual(['in_app']);
    expect(channels).toEqual([...SWITCHED_ON_CHANNELS]);
    // OD-W7-03, OD-W7-15: email is off, so no email choice
    expect(choices.some((choice) => choice.channel === 'email')).toBe(false);
    // OD-W7-18 option A: the command's vocabulary, bytewise, on the channel
    expect(choices.map((choice) => choice.topic)).toEqual(
      [...COMMUNICATION_TOPICS].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
    );
    expect(choices.map((choice) => choice.topic)).toEqual([
      'account_notices',
      'marketing',
      'service_updates',
    ]);
    // OD-W7-12: nothing stored is off
    expect(choices.every((choice) => !choice.enabled)).toBe(true);
    expect(await preferenceRows(user.userId)).toBe(0);
  });

  test('AC-3: a row stored on a channel that is not switched on is a preference, never a choice', async () => {
    const user = await userAt(h(), 'ACTIVE');
    // the command takes any channel token (FIX-ID-002 D11): an email row can exist
    valueOf(await set(user.userId, 'email', TRANSACTIONAL, true));
    const answer = await read(user.userId);
    expect(answer.preferences).toEqual([{ channel: 'email', topic: TRANSACTIONAL, enabled: true }]);
    expect(answer.choices.map((choice) => choice.channel)).toEqual(['in_app', 'in_app', 'in_app']);
    expect(answer.choices.every((choice) => !choice.enabled)).toBe(true);
  });

  test('D-16: enabled is the stored value; a change is read back at once', async () => {
    const user = await userAt(h(), 'ACTIVE');
    valueOf(await set(user.userId, 'in_app', TRANSACTIONAL, true));
    valueOf(await set(user.userId, 'in_app', 'account_notices', false));
    const after = (await read(user.userId)).choices;
    expect(after.map((c) => [c.topic, c.enabled])).toEqual([
      ['account_notices', false],
      ['marketing', false],
      [TRANSACTIONAL, true],
    ]);
    valueOf(await set(user.userId, 'in_app', TRANSACTIONAL, false));
    expect((await read(user.userId)).choices.find((c) => c.topic === TRANSACTIONAL)).toEqual({
      channel: 'in_app',
      topic: TRANSACTIONAL,
      enabled: false,
      can_enable: true,
    });
  });

  test('D-16: an ACTIVE account without the marketing consent may switch on the transactional topics only, as the command says', async () => {
    const user = await userAt(h(), 'ACTIVE');
    const { choices } = await read(user.userId);
    expect(choices.map((c) => [c.topic, c.can_enable])).toEqual([
      ['account_notices', true],
      ['marketing', false],
      [TRANSACTIONAL, true],
    ]);
    expect(await expectCanEnableIsTheCommand(user.userId)).toEqual([true, false, true]);
    // the refused marketing switch-on wrote nothing
    expect(await preferenceRows(user.userId)).toBe(2);
  });

  test('D-16, invariant 4: with the marketing consent, marketing may be switched on; withdrawing it switches it off and it cannot be switched on again', async () => {
    const user = await userAt(h(), 'ACTIVE');
    await grantMarketing(user.userId);
    expect((await read(user.userId)).choices.map((c) => c.can_enable)).toEqual([true, true, true]);
    expect(await expectCanEnableIsTheCommand(user.userId)).toEqual([true, true, true]);
    expect((await read(user.userId)).choices.find((c) => c.topic === 'marketing')?.enabled).toBe(
      true,
    );
    valueOf(
      await h().run((tx) =>
        h().app.commands.withdrawConsent(tx, { actor: as(user.userId), consentType: 'marketing' }),
      ),
    );
    const after = (await read(user.userId)).choices.find((c) => c.topic === 'marketing');
    // FD-14 statement 1: withdrawal switched marketing off; a preference never broadens consent
    expect(after).toEqual({
      channel: 'in_app',
      topic: 'marketing',
      enabled: false,
      can_enable: false,
    });
    expect(codeOf(await set(user.userId, 'in_app', 'marketing', true))).toBe(
      'IDENTITY_MARKETING_CONSENT_REQUIRED',
    );
  });

  test('D-16: an account the actor or subject rule refuses can switch nothing on, as the command says', async () => {
    const operator = await userAt(h(), 'ACTIVE');
    const statuses: ReachableStatus[] = ['PENDING_VERIFICATION', 'SUSPENDED', 'CLOSED'];
    for (const status of statuses) {
      const user = await userAt(h(), status, operator.userId);
      const { choices } = await read(user.userId);
      expect(choices.length, status).toBe(3);
      expect(
        choices.every((c) => !c.can_enable),
        status,
      ).toBe(true);
      expect(await expectCanEnableIsTheCommand(user.userId), status).toEqual([false, false, false]);
      expect(await preferenceRows(user.userId), status).toBe(0);
    }
  });

  test('D-16 step 1: without communication-preference.update (the homeowner role revoked) nothing can be switched on', async () => {
    const user = await userAt(h(), 'ACTIVE');
    expect((await read(user.userId)).choices.filter((c) => c.can_enable)).toHaveLength(2);
    await db().transaction((tx) =>
      tx.query('UPDATE identity.role_assignments SET revoked_at = now() WHERE user_id = $1', [
        user.userId,
      ]),
    );
    expect((await read(user.userId)).choices.map((c) => c.can_enable)).toEqual([
      false,
      false,
      false,
    ]);
  });

  test('review MINOR-1: a household-role link to the update key grants nothing, as the Authorizer says', async () => {
    const user = await userAt(h(), 'ACTIVE');
    valueOf(
      await h().run((tx) =>
        h().app.commands.createHousehold(tx, { actor: as(user.userId), body: {} }),
      ),
    );
    const sql = (text: string, params: readonly string[]) =>
      db().transaction((tx) => tx.query(text, [...params]));
    // no migration links a household role to this key: seeded here only, and removed below
    const link =
      "INSERT INTO identity.household_role_permissions (household_role, permission_id) SELECT 'owner', id FROM identity.permissions WHERE key = $1 ON CONFLICT DO NOTHING";
    const unlink =
      "DELETE FROM identity.household_role_permissions WHERE household_role = 'owner' AND permission_id = (SELECT id FROM identity.permissions WHERE key = $1)";
    const key = COMMUNICATION_PREFERENCE_UPDATE.permission.key;
    await sql('UPDATE identity.role_assignments SET revoked_at = now() WHERE user_id = $1', [
      user.userId,
    ]);
    await sql(link, [key]);
    try {
      const decision = await db().transaction((tx) =>
        decideInTransaction(tx, {
          principal: { kind: 'authenticated', identity: user.identity },
          permission: COMMUNICATION_PREFERENCE_UPDATE.permission,
          resource: { type: 'user', id: user.userId },
        }),
      );
      expect(decision.kind).toBe('deny');
      expect((await read(user.userId)).choices.map((c) => c.can_enable)).toEqual([
        false,
        false,
        false,
      ]);
    } finally {
      await sql(unlink, [key]);
    }
  });

  test('review MINOR-2: an erased account can switch nothing on, as the command says (IDENTITY_USER_ERASED)', async () => {
    const user = await userAt(h(), 'ACTIVE');
    // erased while ACTIVE and still holding its role: only the erasure step refuses
    expect(
      await db().transaction((tx) => userAccountRepository.erasePersonalData(tx, user.userId)),
    ).toBe('erased');
    const { choices } = await read(user.userId);
    expect(choices.map((c) => [c.enabled, c.can_enable])).toEqual([
      [false, false],
      [false, false],
      [false, false],
    ]);
    for (const choice of choices) {
      expect(codeOf(await set(user.userId, choice.channel, choice.topic, true))).toBe(
        'IDENTITY_USER_ERASED',
      );
    }
  });

  test('the read writes nothing', async () => {
    const user = await userAt(h(), 'ACTIVE');
    recording?.clearWrites();
    await read(user.userId);
    expect(recording?.writes.flatMap((w) => w.tables) ?? []).toEqual([]);
  });
});
