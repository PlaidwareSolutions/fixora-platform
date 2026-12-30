import { createCustomerIdentityFacade } from '@fixora/domain-customer-identity';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { FakeAuthorizationGrant } from '@fixora/platform-auth/testing';
import { assertSingleDomainWrites } from '@fixora/platform-database/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import {
  type CallResult,
  type IdentityApi,
  type Principal,
  SELF_SERVICE_KEYS,
  activeUser,
  grant,
  register,
  rowCounts,
  selfGrants,
  startIdentityApi,
} from './test-support/identity-api.js';

/**
 * FIX-ID-002 account, consent, terms and preference commands through the real pipeline and the
 * real PostgreSQL: the version check (AC-05), closure that deletes nothing and the closed account's
 * refusals (AC-07), the suspended and pending limits and the household-creation race (AC-08),
 * reinstatement (AC-18), the R20 promotion (AC-19), the five consents through the API and the
 * facade (AC-06), and ADR-0011 T1 on every committed command (AC-10). The fake authoriser allows
 * exactly the grants each test names.
 */
interface Account {
  readonly principal: Principal;
  readonly userId: string;
  readonly version: number;
}

const PRIVILEGED = ['user.suspend', 'user.reinstate', 'user.close'] as const;
const OPERATION = {
  suspend: 'suspendUser',
  reinstate: 'reinstateUser',
  close: 'closeUserAccount',
} as const;
const CONSENT_TYPES = [
  'media_capture',
  'audio_narration',
  'ai_training_evaluation',
  'marketing',
  'waitlist',
] as const;

describe('FIX-ID-002 account and self-service commands through the API', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };

  beforeAll(async () => {
    api = await startIdentityApi();
  });

  afterAll(async () => {
    await api?.close();
  });

  beforeEach(() => {
    a().authorizer.allow([]);
    a().recording.clearWrites();
  });

  const allow = (...lists: FakeAuthorizationGrant[][]): void => {
    a().authorizer.allow(lists.flat());
  };
  const self = (account: Account): FakeAuthorizationGrant[] =>
    selfGrants(account.principal, account.userId, SELF_SERVICE_KEYS);
  const privileged = (admin: Account, targets: readonly string[]): FakeAuthorizationGrant[] =>
    targets.flatMap((id) =>
      PRIVILEGED.map((key) => grant(admin.principal, key, { type: 'user', id })),
    );

  /** ADR-0011 T1 on the last committed transaction: `identity` plus the audit and idempotency rows. */
  const committedOneDomain = (): void => {
    const writes = a().recording.writes.at(-1);
    expect(writes?.tables).toContain('platform.audit_events');
    expect(writes?.tables).toContain('platform.idempotency_records');
    if (writes !== undefined) assertSingleDomainWrites(writes, { domain: 'identity' });
  };

  const manage = (
    verb: keyof typeof OPERATION,
    admin: Account,
    userId: string,
    body: unknown,
  ): Promise<CallResult> =>
    a().call({
      operationId: OPERATION[verb],
      method: 'POST',
      path: `/api/v1/manage/users/${userId}/${verb}`,
      principal: admin.principal,
      body,
    });
  const closeOwn = (account: Account, version: number): Promise<CallResult> =>
    a().call({
      operationId: 'closeOwnAccount',
      method: 'POST',
      path: '/api/v1/me/close',
      principal: account.principal,
      body: { expected_version: version },
    });
  const consent = (
    account: Account,
    verb: 'grant' | 'withdraw',
    type: string,
    body: unknown = {},
  ): Promise<CallResult> =>
    a().call({
      operationId: verb === 'grant' ? 'grantConsent' : 'withdrawConsent',
      method: 'POST',
      path: `/api/v1/me/consents/${type}/${verb}`,
      principal: account.principal,
      body,
    });
  const acceptTerms = (account: Account): Promise<CallResult> =>
    a().call({
      operationId: 'acceptTerms',
      method: 'POST',
      path: '/api/v1/me/terms-acceptances',
      principal: account.principal,
      body: { document_type: 'privacy_policy', version: '2026-11-01' },
    });
  const createHousehold = (account: Account): Promise<CallResult> =>
    a().call({
      operationId: 'createHousehold',
      method: 'POST',
      path: '/api/v1/households',
      principal: account.principal,
    });
  const setPreference = (account: Account, topic: string, enabled: boolean): Promise<CallResult> =>
    a().call({
      operationId: 'updateCommunicationPreference',
      method: 'PUT',
      path: `/api/v1/me/communication-preferences/email/${topic}`,
      principal: account.principal,
      body: { enabled },
    });
  const userRow = async (userId: string) =>
    (
      await a().admin.rows<{ status: string; version: number }>(
        'SELECT status, version FROM identity.users WHERE id = $1',
        [userId],
      )
    )[0];
  const count = async (sql: string, params: readonly string[]): Promise<number> =>
    Number((await a().admin.rows<{ n: string }>(sql, params))[0]?.n ?? '0');

  test('AC-05: a stale expected_version on suspend, reinstate and both closes answers 409 VERSION_CONFLICT with the current version, and the user is unchanged', async () => {
    const admin = await activeUser(a());
    const target = await activeUser(a());
    const own = await activeUser(a());
    allow(privileged(admin, [target.userId]), self(own));
    const conflict = (answer: CallResult, current: number): void => {
      expect([answer.status, answer.code]).toEqual([409, 'VERSION_CONFLICT']);
      expect((answer.body.error as { details: unknown }).details).toEqual({
        current_version: current,
      });
    };
    conflict(
      await manage('suspend', admin, target.userId, { expected_version: 1, reason: 'Stale' }),
      2,
    );
    expect(await userRow(target.userId)).toEqual({ status: 'ACTIVE', version: 2 });
    const suspended = await manage('suspend', admin, target.userId, {
      expected_version: 2,
      reason: 'Fraud review',
    });
    expect(suspended.data).toMatchObject({ account_status: 'SUSPENDED', version: 3 });
    committedOneDomain();
    conflict(
      await manage('reinstate', admin, target.userId, { expected_version: 2, reason: 'Stale' }),
      3,
    );
    conflict(
      await manage('close', admin, target.userId, { expected_version: 2, reason: 'Stale' }),
      3,
    );
    expect(await userRow(target.userId)).toEqual({ status: 'SUSPENDED', version: 3 });
    conflict(await closeOwn(own, 1), 2);
    expect(await userRow(own.userId)).toEqual({ status: 'ACTIVE', version: 2 });
    // a missing or malformed version is the pipeline's FIX-API-004 refusal
    const missing = await manage('suspend', admin, target.userId, { reason: 'No version' });
    expect([missing.status, missing.code]).toEqual([400, 'EXPECTED_VERSION_REQUIRED']);
  });

  test('AC-18: reinstate returns SUSPENDED to ACTIVE with a reason and one audit row; 403 without the permission; any other start refused', async () => {
    const admin = await activeUser(a());
    const target = await activeUser(a());
    const pending = await register(a());
    const outsider = await activeUser(a());
    allow(privileged(admin, [target.userId, pending.userId]));
    await manage('suspend', admin, target.userId, { expected_version: 2, reason: 'Review' });
    const noReason = await manage('reinstate', admin, target.userId, { expected_version: 3 });
    expect([noReason.status, noReason.code]).toEqual([422, 'IDENTITY_REASON_REQUIRED']);
    const denied = await a().call({
      operationId: 'reinstateUser',
      method: 'POST',
      path: `/api/v1/manage/users/${target.userId}/reinstate`,
      principal: outsider.principal,
      body: { expected_version: 3, reason: 'Not mine to do' },
    });
    expect([denied.status, denied.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    const reinstated = await manage('reinstate', admin, target.userId, {
      expected_version: 3,
      reason: 'Review cleared',
    });
    expect([reinstated.status, reinstated.data]).toEqual([
      200,
      { user_id: target.userId, account_status: 'ACTIVE', version: 4 },
    ]);
    committedOneDomain();
    const audit = (await readAuditEvents(a().database, { actorId: admin.userId })).filter(
      (row) => row.action === 'identity.user.reinstate',
    );
    expect(audit.map((row) => [row.resource_id, row.reason])).toEqual([
      [target.userId, 'Review cleared'],
    ]);
    const again = await manage('reinstate', admin, target.userId, {
      expected_version: 4,
      reason: 'Again',
    });
    expect([again.status, again.code]).toEqual([409, 'IDENTITY_TRANSITION_NOT_ALLOWED']);
    const fromPending = await manage('reinstate', admin, pending.userId, {
      expected_version: 1,
      reason: 'Pending',
    });
    expect([fromPending.status, fromPending.code]).toEqual([
      409,
      'IDENTITY_TRANSITION_NOT_ALLOWED',
    ]);
    await manage('close', admin, pending.userId, { expected_version: 1, reason: 'Closing' });
    const fromClosed = await manage('reinstate', admin, pending.userId, {
      expected_version: 2,
      reason: 'Closed',
    });
    expect([fromClosed.status, fromClosed.code]).toEqual([409, 'IDENTITY_TRANSITION_NOT_ALLOWED']);
  });

  test('AC-07: closure sets CLOSED and deletes nothing; the closed account is refused every protected mutation, repeats included', async () => {
    const account = await activeUser(a());
    allow(self(account));
    expect((await consent(account, 'grant', 'marketing')).status).toBe(200);
    expect((await acceptTerms(account)).status).toBe(201);
    const kept = async () => ({
      profiles: await count(
        'SELECT count(*)::text AS n FROM identity.user_profiles WHERE user_id = $1',
        [account.userId],
      ),
      references: await count(
        'SELECT count(*)::text AS n FROM identity.auth_identity_references WHERE user_id = $1',
        [account.userId],
      ),
      consents: await count(
        'SELECT count(*)::text AS n FROM identity.consents WHERE user_id = $1',
        [account.userId],
      ),
      terms: await count(
        'SELECT count(*)::text AS n FROM identity.terms_acceptances WHERE user_id = $1',
        [account.userId],
      ),
      audit: (await readAuditEvents(a().database, { actorId: account.userId })).length,
    });
    const before = await kept();
    const closed = await closeOwn(account, 2);
    expect([closed.status, closed.data]).toEqual([
      200,
      {
        user_id: account.userId,
        account_status: 'CLOSED',
        version: 3,
        ended_memberships: [],
        promotions: [],
        ended_organization_memberships: [],
      },
    ]);
    committedOneDomain();
    // closing audits itself and the deletion request it opens (counsel round 14)
    expect(await kept()).toEqual({ ...before, audit: before.audit + 2 });
    const counts = await rowCounts(a().admin);
    const refusals = [
      await consent(account, 'grant', 'marketing'), // a repeat of a state it is already in
      await consent(account, 'grant', 'waitlist'),
      await consent(account, 'withdraw', 'marketing'),
      await acceptTerms(account),
      await createHousehold(account),
      await setPreference(account, 'marketing', false),
      await closeOwn(account, 3), // a repeat with the current version
    ];
    for (const refused of refusals) {
      expect(refused.status, refused.code).toBeGreaterThanOrEqual(409);
      expect(['IDENTITY_ACCOUNT_RESTRICTED', 'IDENTITY_TRANSITION_NOT_ALLOWED']).toContain(
        refused.code,
      );
    }
    const after = await rowCounts(a().admin);
    expect(after.identity).toBe(counts.identity);
    expect(after.audit).toBe(counts.audit);
    // reads stay open to a closed account (D8)
    const me = await a().call({
      operationId: 'getCurrentUserContext',
      method: 'GET',
      path: '/api/v1/me',
      principal: account.principal,
    });
    expect(me.data).toMatchObject({ registered: true, account_status: 'CLOSED' });
  });

  test('AC-08: a SUSPENDED account may withdraw a consent and close, and is refused every other mutation, repeats included', async () => {
    const admin = await activeUser(a());
    const account = await activeUser(a());
    allow(self(account), privileged(admin, [account.userId]));
    expect((await consent(account, 'grant', 'marketing')).status).toBe(200);
    expect((await consent(account, 'grant', 'waitlist')).status).toBe(200);
    const suspended = await manage('suspend', admin, account.userId, {
      expected_version: 2,
      reason: 'Review',
    });
    expect(suspended.data.account_status).toBe('SUSPENDED');
    const before = await rowCounts(a().admin);
    for (const refused of [
      await consent(account, 'grant', 'marketing'), // repeat of a granted consent
      await consent(account, 'grant', 'media_capture'),
      await acceptTerms(account),
      await createHousehold(account),
      await setPreference(account, 'marketing', true),
    ]) {
      expect([refused.status, refused.code]).toEqual([422, 'IDENTITY_ACCOUNT_RESTRICTED']);
    }
    expect(await rowCounts(a().admin)).toMatchObject({
      identity: before.identity,
      audit: before.audit,
    });
    const withdrawn = await consent(account, 'withdraw', 'marketing');
    expect([withdrawn.status, withdrawn.data.status]).toEqual([200, 'WITHDRAWN']);
    committedOneDomain();
    const repeat = await consent(account, 'withdraw', 'marketing');
    expect([repeat.status, repeat.data.status]).toEqual([200, 'WITHDRAWN']);
    const closed = await closeOwn(account, 3);
    expect(closed.data.account_status).toBe('CLOSED');
  });

  test('AC-08: a PENDING_VERIFICATION account may accept terms, grant and withdraw consents and close, and is refused CreateHousehold and preferences', async () => {
    const account = await register(a());
    allow(self(account));
    expect((await acceptTerms(account)).status).toBe(201);
    committedOneDomain();
    expect((await consent(account, 'grant', 'waitlist')).status).toBe(200);
    expect((await consent(account, 'withdraw', 'waitlist')).status).toBe(200);
    const household = await createHousehold(account);
    expect([household.status, household.code]).toEqual([422, 'IDENTITY_ACCOUNT_RESTRICTED']);
    const preference = await setPreference(account, 'marketing', false);
    expect([preference.status, preference.code]).toEqual([422, 'IDENTITY_ACCOUNT_RESTRICTED']);
    expect((await closeOwn(account, 1)).data.account_status).toBe('CLOSED');
  });

  test("AC-08 race: CreateHousehold racing the creator's CloseAccount never leaves a CLOSED user as an active owner", async () => {
    for (let round = 0; round < 4; round += 1) {
      const account = await activeUser(a());
      allow(self(account));
      const [created, closed] = await Promise.all([
        createHousehold(account),
        closeOwn(account, account.version),
      ]);
      expect(closed.status).toBe(200);
      expect([201, 422]).toContain(created.status);
      expect(
        await count(
          'SELECT count(*)::text AS n FROM identity.household_members WHERE user_id = $1 AND ended_at IS NULL',
          [account.userId],
        ),
      ).toBe(0);
    }
  });

  test("AC-19: the last owner's closure ends the membership and promotes the earliest member in the same transaction; with two owners nobody is promoted", async () => {
    const owner = await activeUser(a());
    const member = await activeUser(a());
    const later = await activeUser(a());
    allow(self(owner));
    const created = await createHousehold(owner);
    expect(created.status).toBe(201);
    committedOneDomain();
    const householdId = created.data.household_id as string;
    // no route adds a member while invitations are refused (D9): fixture memberships, in order
    for (const user of [member, later]) {
      await a().admin.rows(
        "INSERT INTO identity.household_members (household_id, user_id, household_role) VALUES ($1, $2, 'member') RETURNING id",
        [householdId, user.userId],
      );
    }
    const closed = await closeOwn(owner, owner.version);
    expect(closed.status).toBe(200);
    committedOneDomain();
    const promotions = closed.data.promotions as { household_id: string; user_id: string }[];
    expect(promotions.map((p) => [p.household_id, p.user_id])).toEqual([
      [householdId, member.userId],
    ]);
    expect(
      (closed.data.ended_memberships as { household_id: string }[]).map((e) => e.household_id),
    ).toEqual([householdId]);
    const roles = await a().admin.rows<{ user_id: string; household_role: string }>(
      'SELECT user_id::text, household_role FROM identity.household_members WHERE household_id = $1 AND ended_at IS NULL ORDER BY started_at, id',
      [householdId],
    );
    expect(roles).toEqual([
      { user_id: member.userId, household_role: 'owner' },
      { user_id: later.userId, household_role: 'member' },
    ]);
    const [audit] = (await readAuditEvents(a().database, { actorId: owner.userId })).filter(
      (row) => row.action === 'identity.user.close',
    );
    expect(JSON.stringify(audit?.after_summary)).toContain(member.userId);

    const first = await activeUser(a());
    const second = await activeUser(a());
    allow(self(first));
    const shared = (await createHousehold(first)).data.household_id as string;
    await a().admin.rows(
      "INSERT INTO identity.household_members (household_id, user_id, household_role) VALUES ($1, $2, 'owner') RETURNING id",
      [shared, second.userId],
    );
    const firstClosed = await closeOwn(first, first.version);
    expect(firstClosed.data.promotions).toEqual([]);
    expect(
      await count(
        "SELECT count(*)::text AS n FROM identity.household_members WHERE household_id = $1 AND ended_at IS NULL AND household_role = 'owner'",
        [shared],
      ),
    ).toBe(1);
  });

  test('AC-06: each of the five first consents is granted and withdrawn on its own; GET /me/consents and the facade reflect each change at once; a repeat grant adds no record', async () => {
    const account = await activeUser(a());
    allow(self(account));
    const facade = createCustomerIdentityFacade({ database: a().database });
    const readApi = async (): Promise<Record<string, string>> => {
      const read = await a().call({
        operationId: 'getEffectiveConsent',
        method: 'GET',
        path: '/api/v1/me/consents',
        principal: account.principal,
      });
      return Object.fromEntries(
        (read.data.consents as { consent_type: string; status: string }[]).map((c) => [
          c.consent_type,
          c.status,
        ]),
      );
    };
    const readFacade = async (): Promise<Record<string, string>> =>
      Object.fromEntries(
        (await facade.getEffectiveConsent(account.userId)).consents.map((c) => [
          c.consentType,
          c.status,
        ]),
      );
    const expected: Record<string, string> = Object.fromEntries(
      // voice_input is not offered here (FIX-ID-010); `voice-input-consent.integration.test.ts`
      [...CONSENT_TYPES, 'voice_input'].map((type) => [type, 'NOT_GRANTED']),
    );
    expect(await readApi()).toEqual(expected);
    for (const type of CONSENT_TYPES) {
      const granted = await consent(account, 'grant', type, { policy_or_terms_version: 'v1' });
      expect([granted.status, granted.data]).toEqual([
        200,
        { consent_type: type, scope: 'homeowner_account', status: 'GRANTED' },
      ]);
      committedOneDomain();
      expected[type] = 'GRANTED';
      expect(await readApi()).toEqual(expected);
      expect(await readFacade()).toEqual(expected);
      const records = await count(
        'SELECT count(*)::text AS n FROM identity.consents WHERE user_id = $1',
        [account.userId],
      );
      const repeat = await consent(account, 'grant', type);
      expect([repeat.status, repeat.data.status]).toEqual([200, 'GRANTED']);
      expect(
        await count('SELECT count(*)::text AS n FROM identity.consents WHERE user_id = $1', [
          account.userId,
        ]),
      ).toBe(records);
      const withdrawn = await consent(account, 'withdraw', type);
      expect(withdrawn.data.status).toBe('WITHDRAWN');
      expected[type] = 'WITHDRAWN';
      expect(await readApi()).toEqual(expected);
      expect(await readFacade()).toEqual(expected);
    }
    const unknown = await consent(account, 'grant', 'newsletter');
    expect([unknown.status, unknown.code]).toEqual([400, 'IDENTITY_REQUEST_INVALID']);
  });

  test('terms and preferences: the document type is stored; marketing needs consent, other topics are refused, and withdrawal disables the preference', async () => {
    const account = await activeUser(a());
    allow(self(account));
    const accepted = await acceptTerms(account);
    expect(accepted.data).toMatchObject({ document_type: 'privacy_policy', version: '2026-11-01' });
    const stored = await a().admin.rows<{ document_type: string }>(
      'SELECT document_type FROM identity.terms_acceptances WHERE user_id = $1',
      [account.userId],
    );
    expect(stored).toEqual([{ document_type: 'privacy_policy' }]);
    const withoutConsent = await setPreference(account, 'marketing', true);
    expect([withoutConsent.status, withoutConsent.code]).toEqual([
      422,
      'IDENTITY_MARKETING_CONSENT_REQUIRED',
    ]);
    const otherTopic = await setPreference(account, 'news', false);
    expect([otherTopic.status, otherTopic.code]).toEqual([400, 'IDENTITY_REQUEST_INVALID']);
    await consent(account, 'grant', 'marketing');
    const enabled = await setPreference(account, 'marketing', true);
    expect([enabled.status, enabled.data]).toEqual([
      200,
      { channel: 'email', topic: 'marketing', enabled: true },
    ]);
    committedOneDomain();
    await consent(account, 'withdraw', 'marketing');
    const preferences = await a().call({
      operationId: 'getCommunicationPreferences',
      method: 'GET',
      path: '/api/v1/me/communication-preferences',
      principal: account.principal,
    });
    expect(preferences.data).toEqual({
      preferences: [{ channel: 'email', topic: 'marketing', enabled: false }],
      // FIX-HO-017 Part 2: the email row is no choice (email is off); marketing needs the consent
      choices: [
        { channel: 'in_app', topic: 'account_notices', enabled: false, can_enable: true },
        { channel: 'in_app', topic: 'marketing', enabled: false, can_enable: false },
        { channel: 'in_app', topic: 'service_updates', enabled: false, can_enable: true },
      ],
    });
  });
});
