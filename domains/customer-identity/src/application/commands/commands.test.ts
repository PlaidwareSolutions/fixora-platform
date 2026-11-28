import { VERSION_CONFLICT } from '@fixora/platform-database';
import { AppError, isAppError } from '@fixora/platform-errors';
import { SYSTEM_ACTORS, systemActorId } from '@fixora/platform-events';
import { runWithContext } from '@fixora/platform-observability';
import { describe, expect, test } from 'vitest';

import { acceptTerms } from './accept-terms.js';
import {
  closeOwnAccount,
  closeUserAccount,
  reinstateUser,
  suspendUser,
  verifyUser,
} from './account-status.js';
import {
  AUDIT_ID,
  CONTEXT,
  GRANT_ID,
  HOUSEHOLD_ID,
  OTHER_USER_ID,
  PROPERTY_ID,
  ROLE_ID,
  TEST_SYSTEM_ACTORS,
  TEST_SYSTEM_ACTOR_ID,
  USER_ID,
  commandLines,
  fakeStore,
  fakeTransaction,
  summary,
  testRuntime,
  userAt,
} from './application.test-support.js';
import { COMMUNICATION_TOPICS, updateCommunicationPreference } from './communication-preference.js';
import { grantConsent, withdrawConsent } from './consents.js';
import { createHousehold } from './create-household.js';
import { acceptHouseholdInvitation, inviteHouseholdMember } from './invitations.js';
import {
  grantPropertyAccess,
  grantPropertyAccessAsSystem,
  revokePropertyAccess,
} from './property-access.js';
import {
  REGISTRATION_ASSIGNMENT_REASON,
  REGISTRATION_ROLE_KEY,
  REGISTRATION_SYSTEM_ACTOR_KEY,
  registerUser,
} from './register-user.js';
import { assignRole, revokeRole } from './roles.js';
import {
  IDENTITY_ACCOUNT_RESTRICTED,
  IDENTITY_HOUSEHOLD_VERSION_CONFLICT,
  IDENTITY_TRANSITION_NOT_ALLOWED,
  IDENTITY_USER_VERSION_CONFLICT,
} from '../../domain/errors/identity-errors.js';
import { changed, notAllowed, refusal } from '../../domain/state-machines/transition.js';

/**
 * FIX-ID-002 command handlers over a fake store (decisions D6 to D11, D14): body validation, the
 * runner each calls and with what, refusal and version-conflict mapping, the narrow no-op rule, the
 * one audit row, the DTO and event facts, and the domain log line and counter. AC-02, AC-05, AC-07,
 * AC-08, AC-09, AC-13, AC-14 and AC-18 at the unit level; the integration suites prove the same
 * against PostgreSQL.
 */

const ACTOR = Object.freeze({ type: 'user' as const, userId: USER_ID });
const IDENTITY = Object.freeze({ provider: 'test-provider', subject: 'subject-a1' });

async function appError(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    if (isAppError(error)) return error;
    throw error;
  }
  throw new Error('expected an AppError');
}

const inContext = <T>(fn: () => Promise<T>): Promise<T> => runWithContext(CONTEXT, fn);

describe('RegisterUser (D7; AC-02, AC-14)', () => {
  const registrationRole = {
    id: ROLE_ID,
    key: REGISTRATION_ROLE_KEY,
    kind: 'customer' as const,
    scopeType: 'platform' as const,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  test('a new principal: user, identity reference, the automatic homeowner assignment (FIX-ID-005 D8) and one audit row per change; no household, no policy', async () => {
    const created = userAt('PENDING_VERIFICATION', 1);
    const { store, members, calls } = fakeStore({
      findRoleByKey: () => Promise.resolve(registrationRole),
      runAssignRole: () =>
        Promise.resolve(
          changed(
            { id: GRANT_ID },
            { id: GRANT_ID, state: 'none' },
            { id: GRANT_ID, state: 'active' },
          ),
        ),
      lockRegistration: () => Promise.resolve(),
      findUserIdByIdentity: () => Promise.resolve({ mapped: false }),
      createAccount: () =>
        Promise.resolve({
          user: created,
          profile: null,
          identities: [],
          communicationPreferences: [],
        }),
      addIdentityReference: () => Promise.resolve({ outcome: 'linked', id: GRANT_ID }),
    });
    const { runtime, sink, metrics } = testRuntime(store);
    const { tx, audits } = fakeTransaction();
    const result = await inContext(() => registerUser(runtime, tx, { identity: IDENTITY }));
    expect(members()).toEqual([
      'lockRegistration',
      'findUserIdByIdentity',
      'createAccount',
      'addIdentityReference',
      'findRoleByKey',
      'runAssignRole',
    ]);
    expect(calls[2]?.args[1]).toEqual({ status: 'PENDING_VERIFICATION' });
    expect(calls[4]?.args[1]).toBe(REGISTRATION_ROLE_KEY);
    expect(calls[5]?.args[1]).toEqual({
      actor: { type: 'system' },
      userId: USER_ID,
      roleId: ROLE_ID,
      scope: { type: 'platform' },
    });
    expect(result).toEqual({
      outcome: 'created',
      aggregateId: USER_ID,
      data: { user_id: USER_ID, account_status: 'PENDING_VERIFICATION', version: 1 },
      event: {
        eventType: 'USER_REGISTERED',
        aggregateType: 'user',
        aggregateId: USER_ID,
        facts: { user_id: USER_ID, account_status: 'PENDING_VERIFICATION' },
      },
      additionalEvents: [
        {
          eventType: 'ROLE_ASSIGNED',
          aggregateType: 'role_assignment',
          aggregateId: GRANT_ID,
          facts: {
            role_assignment_id: GRANT_ID,
            user_id: USER_ID,
            role_key: REGISTRATION_ROLE_KEY,
            scope_type: 'platform',
            scope_id: null,
          },
        },
      ],
    });
    const [row, assignment] = audits();
    expect(audits()).toHaveLength(2);
    expect(row?.slice(0, 5)).toEqual(['user', USER_ID, 'identity.user.register', 'user', USER_ID]);
    expect(summary(row?.[6])).toEqual({ user_id: USER_ID, status: 'PENDING_VERIFICATION' });
    expect(assignment?.slice(0, 5)).toEqual([
      'system',
      systemActorId(REGISTRATION_SYSTEM_ACTOR_KEY, SYSTEM_ACTORS),
      'identity.role_assignment.assign',
      'role_assignment',
      GRANT_ID,
    ]);
    expect(assignment).toContain(REGISTRATION_ASSIGNMENT_REASON);
    // AC-03: the provider subject reaches no audit column and no log line
    expect(JSON.stringify(audits())).not.toContain(IDENTITY.subject);
    expect(JSON.stringify(sink.records)).not.toContain(IDENTITY.subject);
    expect(commandLines(sink)).toEqual([
      expect.objectContaining({
        domain: 'customer-identity',
        operation: 'RegisterUser',
        aggregate_type: 'user',
        aggregate_id: USER_ID,
        result: 'created',
      }),
    ]);
    expect(metrics).toEqual([
      expect.objectContaining({
        name: 'identity.commands',
        value: 1,
        labels: { operation: 'RegisterUser', result: 'created' },
      }),
    ]);
  });

  test('FIX-ID-005 AC-07: a registry without the registration actor fails closed before any write', async () => {
    const { store, members } = fakeStore({
      lockRegistration: () => Promise.resolve(),
      findUserIdByIdentity: () => Promise.resolve({ mapped: false }),
    });
    const { runtime } = testRuntime(store, {
      ...TEST_SYSTEM_ACTORS,
      registry: Object.freeze({
        version: 1,
        entries: TEST_SYSTEM_ACTORS.registry.entries.filter(
          (entry) => entry.key !== REGISTRATION_SYSTEM_ACTOR_KEY,
        ),
      }),
    });
    const { tx, calls } = fakeTransaction();
    await expect(
      inContext(() => registerUser(runtime, tx, { identity: IDENTITY })),
    ).rejects.toThrow();
    expect(members()).toEqual(['lockRegistration', 'findUserIdByIdentity']);
    expect(calls).toEqual([]);
  });

  test('a mapped principal gets its existing user and nothing is written', async () => {
    const existing = userAt('ACTIVE', 4);
    const { store, members } = fakeStore({
      lockRegistration: () => Promise.resolve(),
      findUserIdByIdentity: () => Promise.resolve({ mapped: true, userId: USER_ID }),
      loadAccount: () =>
        Promise.resolve({
          user: existing,
          profile: null,
          identities: [],
          communicationPreferences: [],
        }),
    });
    const { tx, calls } = fakeTransaction();
    const result = await inContext(() =>
      registerUser(testRuntime(store).runtime, tx, { identity: IDENTITY, body: {} }),
    );
    expect(result).toMatchObject({
      outcome: 'unchanged',
      data: { user_id: USER_ID, account_status: 'ACTIVE', version: 4 },
      event: null,
    });
    expect(members()).toEqual(['lockRegistration', 'findUserIdByIdentity', 'loadAccount']);
    expect(calls).toHaveLength(0);
  });

  test('a body field is refused before the lock; a malformed identity is a programming error', async () => {
    const { store, members } = fakeStore({});
    const { runtime } = testRuntime(store);
    const { tx } = fakeTransaction();
    const error = await appError(
      registerUser(runtime, tx, { identity: IDENTITY, body: { household_name: 'x' } }),
    );
    expect([error.code, error.details]).toEqual(['IDENTITY_REQUEST_INVALID', { fields: ['body'] }]);
    await expect(
      registerUser(runtime, tx, { identity: { provider: '', subject: '' } }),
    ).rejects.toThrow(TypeError);
    expect(members()).toEqual([]);
  });
});

describe('Account commands (D6, D10; AC-05, AC-07, AC-18, AC-19)', () => {
  test('VerifyUser: a listed test system actor verifies, with its audit row; production lists none', async () => {
    const { store, calls } = fakeStore({
      runVerifyUser: () =>
        Promise.resolve(
          changed(
            userAt('ACTIVE', 2),
            { user_id: USER_ID, status: 'PENDING_VERIFICATION' },
            { user_id: USER_ID, status: 'ACTIVE' },
          ),
        ),
    });
    const { tx, audits } = fakeTransaction();
    const input = {
      actor: { type: 'system' as const, id: TEST_SYSTEM_ACTOR_ID },
      userId: USER_ID,
      expectedVersion: 1,
    };
    const result = await inContext(() =>
      verifyUser(testRuntime(store, TEST_SYSTEM_ACTORS).runtime, tx, input),
    );
    expect(calls[0]?.args[1]).toEqual({
      actor: { type: 'system' },
      userId: USER_ID,
      expectedVersion: 1,
      reason: '',
    });
    expect(result.event?.eventType).toBe('USER_VERIFIED');
    expect(audits()[0]?.slice(0, 3)).toEqual([
      'system',
      TEST_SYSTEM_ACTOR_ID,
      'identity.user.verify',
    ]);
    const production = fakeStore({});
    await expect(verifyUser(testRuntime(production.store).runtime, tx, input)).rejects.toThrow(
      TypeError,
    );
    expect(production.members()).toEqual([]);
  });

  test('SuspendUser: reason and expected_version required; the runner gets both; one audit row with the reason', async () => {
    const { store, calls } = fakeStore({
      runSuspendUser: () =>
        Promise.resolve(
          changed(
            userAt('SUSPENDED', 4),
            { user_id: OTHER_USER_ID, status: 'ACTIVE' },
            { user_id: OTHER_USER_ID, status: 'SUSPENDED' },
          ),
        ),
    });
    const { runtime } = testRuntime(store);
    const { tx, audits } = fakeTransaction();
    const missingReason = await appError(
      suspendUser(runtime, tx, {
        actor: ACTOR,
        userId: OTHER_USER_ID,
        body: { expected_version: 3 },
      }),
    );
    expect(missingReason.code).toBe('IDENTITY_REASON_REQUIRED');
    const badId = await appError(
      suspendUser(runtime, tx, { actor: ACTOR, userId: 'x', body: { expected_version: 3 } }),
    );
    expect(badId.details).toEqual({ fields: ['user_id'] });
    expect(calls).toHaveLength(0);
    const result = await inContext(() =>
      suspendUser(runtime, tx, {
        actor: ACTOR,
        userId: OTHER_USER_ID,
        body: { expected_version: 3, reason: 'Chargeback review' },
      }),
    );
    expect(calls[0]?.args[1]).toEqual({
      actor: ACTOR,
      userId: OTHER_USER_ID,
      expectedVersion: 3,
      reason: 'Chargeback review',
    });
    expect(result.data).toEqual({ user_id: USER_ID, account_status: 'SUSPENDED', version: 4 });
    const [row] = audits();
    expect(row?.slice(0, 5)).toEqual([
      'user',
      USER_ID,
      'identity.user.suspend',
      'user',
      OTHER_USER_ID,
    ]);
    expect(row?.[7]).toBe('Chargeback review');
  });

  test('D6: a repeat answers its FIX-ID-003 code, never a no-op, and writes no audit row (AC-18)', async () => {
    const { store } = fakeStore({
      runReinstateUser: () =>
        Promise.resolve(notAllowed('account', 'ReinstateUser', 'ACTIVE', 'ACTIVE')),
    });
    const { runtime, sink } = testRuntime(store);
    const { tx, audits } = fakeTransaction();
    const error = await appError(
      reinstateUser(runtime, tx, {
        actor: ACTOR,
        userId: OTHER_USER_ID,
        body: { expected_version: 2, reason: 'Review cleared' },
      }),
    );
    expect(error.code).toBe(IDENTITY_TRANSITION_NOT_ALLOWED.code);
    expect(audits()).toHaveLength(0);
    expect(commandLines(sink)).toEqual([
      expect.objectContaining({
        operation: 'ReinstateUser',
        aggregate_id: OTHER_USER_ID,
        result: 'refused',
        error_code: 'IDENTITY_TRANSITION_NOT_ALLOWED',
      }),
    ]);
  });

  test('AC-05: a stale version is VERSION_CONFLICT with the current version', async () => {
    const { store } = fakeStore({
      runSuspendUser: () =>
        Promise.reject(
          new AppError(IDENTITY_USER_VERSION_CONFLICT, { details: { current_version: 6 } }),
        ),
    });
    const { runtime, metrics } = testRuntime(store);
    const error = await appError(
      suspendUser(runtime, fakeTransaction().tx, {
        actor: ACTOR,
        userId: OTHER_USER_ID,
        body: { expected_version: 5, reason: 'r' },
      }),
    );
    expect([error.code, error.status, error.details]).toEqual([
      VERSION_CONFLICT.code,
      409,
      { current_version: 6 },
    ]);
    expect(metrics[0]).toMatchObject({
      labels: { operation: 'SuspendUser', result: 'refused', error_code: 'VERSION_CONFLICT' },
    });
  });

  test('CloseAccount (self): the promotion and ended memberships reach the audit summary and the DTO (AC-19)', async () => {
    const plan = {
      user: userAt('CLOSED', 5),
      promotions: [{ householdId: HOUSEHOLD_ID, memberId: GRANT_ID, userId: OTHER_USER_ID }],
      endedMemberships: [{ householdId: HOUSEHOLD_ID, memberId: PROPERTY_ID }],
      organizations: { endedMemberships: [], revokedRoles: [], revokedInvitationIds: [] },
    };
    const { store, calls } = fakeStore({
      runCloseAccount: () =>
        Promise.resolve(
          changed(
            plan,
            { user_id: USER_ID, status: 'ACTIVE' },
            { user_id: USER_ID, status: 'CLOSED' },
          ),
        ),
      // counsel round 14: closing opens a deletion request
      recordDeletionRequest: () =>
        Promise.resolve({
          created: true,
          request: {
            id: HOUSEHOLD_ID,
            origin: 'CLOSURE',
            userId: USER_ID,
            state: 'REQUESTED',
            requestedAt: new Date('2026-11-12T00:00:00Z'),
            cancelledAt: null,
            dueAt: null,
            completedAt: null,
            version: 1,
          },
        }),
    });
    const { tx, audits } = fakeTransaction();
    const result = await inContext(() =>
      closeOwnAccount(testRuntime(store).runtime, tx, {
        actor: ACTOR,
        body: { expected_version: 4 },
      }),
    );
    expect(calls[0]?.args[1]).toMatchObject({ actor: ACTOR, userId: USER_ID, expectedVersion: 4 });
    const promotions = [
      { household_id: HOUSEHOLD_ID, household_member_id: GRANT_ID, user_id: OTHER_USER_ID },
    ];
    const ended = [{ household_id: HOUSEHOLD_ID, household_member_id: PROPERTY_ID }];
    expect(result.data).toEqual({
      user_id: USER_ID,
      account_status: 'CLOSED',
      version: 5,
      ended_memberships: ended,
      promotions,
      ended_organization_memberships: [],
    });
    const [row] = audits();
    expect(row?.[2]).toBe('identity.user.close');
    expect(row?.[7]).toBeNull();
    expect(summary(row?.[6])).toEqual({
      user_id: USER_ID,
      status: 'CLOSED',
      ended_memberships: ended,
      promotions,
      ended_organization_memberships: [],
      revoked_organization_roles: 0,
      revoked_organization_invitations: 0,
    });
    expect(result.event?.eventType).toBe('USER_CLOSED');
  });

  test('CloseAccount: a household conflict answers VERSION_CONFLICT with the version the client sent', async () => {
    const { store } = fakeStore({
      runCloseAccount: () =>
        Promise.reject(
          new AppError(IDENTITY_HOUSEHOLD_VERSION_CONFLICT, { details: { current_version: 12 } }),
        ),
    });
    const error = await appError(
      closeOwnAccount(testRuntime(store).runtime, fakeTransaction().tx, {
        actor: ACTOR,
        body: { expected_version: 4 },
      }),
    );
    expect([error.code, error.details]).toEqual([VERSION_CONFLICT.code, { current_version: 4 }]);
  });

  test('CloseAccount (privileged): reason required; the self route refuses a reason field', async () => {
    const { store, members } = fakeStore({});
    const { runtime } = testRuntime(store);
    const { tx } = fakeTransaction();
    expect(
      (
        await appError(
          closeUserAccount(runtime, tx, {
            actor: ACTOR,
            userId: OTHER_USER_ID,
            body: { expected_version: 2 },
          }),
        )
      ).code,
    ).toBe('IDENTITY_REASON_REQUIRED');
    expect(
      (
        await appError(
          closeOwnAccount(runtime, tx, {
            actor: ACTOR,
            body: { expected_version: 2, reason: 'x' },
          }),
        )
      ).details,
    ).toEqual({ fields: ['body'] });
    expect(members()).toEqual([]);
  });
});

describe('Household commands (D7, D9; AC-08, AC-13)', () => {
  test('CreateHousehold: the runner, one audit row, the owner role in the DTO', async () => {
    const household = {
      id: HOUSEHOLD_ID,
      version: 1,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const { store, calls } = fakeStore({
      runCreateHousehold: () =>
        Promise.resolve(
          changed(
            { household, membershipId: GRANT_ID, householdRole: 'owner' as const },
            { household_id: null },
            { household_id: HOUSEHOLD_ID },
          ),
        ),
    });
    const { tx, audits } = fakeTransaction();
    const result = await inContext(() =>
      createHousehold(testRuntime(store).runtime, tx, { actor: ACTOR, body: {} }),
    );
    expect(calls[0]?.args[1]).toEqual({ actor: ACTOR });
    expect(result).toMatchObject({
      outcome: 'created',
      data: {
        household_id: HOUSEHOLD_ID,
        version: 1,
        household_member_id: GRANT_ID,
        household_role: 'owner',
      },
      event: { eventType: 'HOUSEHOLD_CREATED' },
    });
    expect(audits()[0]?.slice(2, 5)).toEqual([
      'identity.household.create',
      'household',
      HOUSEHOLD_ID,
    ]);
  });

  test('CreateHousehold: a pending account is refused with the FIX-ID-003 code and nothing audited', async () => {
    const { store } = fakeStore({
      runCreateHousehold: () =>
        Promise.resolve(
          refusal(IDENTITY_ACCOUNT_RESTRICTED, {
            operation: 'CreateHousehold',
            account_status: 'PENDING_VERIFICATION',
          }),
        ),
    });
    const { tx, audits } = fakeTransaction();
    const error = await appError(createHousehold(testRuntime(store).runtime, tx, { actor: ACTOR }));
    expect(error.code).toBe('IDENTITY_ACCOUNT_RESTRICTED');
    expect(audits()).toHaveLength(0);
  });

  test('AC-13: invitations fail closed before any store call', async () => {
    const { store, members } = fakeStore({});
    const { runtime, sink } = testRuntime(store);
    for (const command of [inviteHouseholdMember, acceptHouseholdInvitation]) {
      const error = await appError(command(runtime));
      expect([error.code, error.status, error.details]).toEqual([
        'IDENTITY_INVITATIONS_UNAVAILABLE',
        422,
        undefined,
      ]);
    }
    expect(members()).toEqual([]);
    expect(commandLines(sink).map((line) => [line.operation, line.result])).toEqual([
      ['InviteHouseholdMember', 'refused'],
      ['AcceptHouseholdInvitation', 'refused'],
    ]);
  });
});

describe('Consent, terms and preference commands (D6, D11; AC-06, AC-08)', () => {
  const record = {
    id: GRANT_ID,
    seq: '7',
    userId: USER_ID,
    consentType: 'marketing' as const,
    scope: 'homeowner_account',
    householdId: null,
    status: 'WITHDRAWN' as const,
    policyOrTermsVersion: 'privacy-2026-11',
    effectiveAt: new Date('2026-11-02T10:00:00.000Z'),
    recordedAt: new Date('2026-11-02T10:00:00.000Z'),
  };

  test('a consent type outside the five is refused; the account scope and the version reach the runner', async () => {
    const { store, calls } = fakeStore({
      runGrantConsent: () =>
        Promise.resolve(
          changed(
            { record: { ...record, status: 'GRANTED' as const }, disabledPreferences: [] },
            { status: 'NOT_GRANTED' },
            { status: 'GRANTED' },
          ),
        ),
    });
    const { runtime, metrics } = testRuntime(store);
    const { tx, audits } = fakeTransaction();
    const error = await appError(
      grantConsent(runtime, tx, { actor: ACTOR, consentType: 'newsletter' }),
    );
    expect(error.details).toEqual({ fields: ['consent_type'] });
    expect(calls).toHaveLength(0);
    const result = await inContext(() =>
      grantConsent(runtime, tx, {
        actor: ACTOR,
        consentType: 'marketing',
        body: { policy_or_terms_version: 'privacy-2026-11' },
      }),
    );
    expect(calls[0]?.args[1]).toEqual({
      actor: ACTOR,
      key: {
        userId: USER_ID,
        consentType: 'marketing',
        scope: 'homeowner_account',
        householdId: null,
      },
      policyOrTermsVersion: 'privacy-2026-11',
    });
    expect(result.data).toEqual({
      consent_type: 'marketing',
      scope: 'homeowner_account',
      status: 'GRANTED',
    });
    expect(audits()[0]?.slice(2, 5)).toEqual(['identity.consent.grant', 'consent', GRANT_ID]);
    expect(metrics.at(-1)).toMatchObject({
      labels: { operation: 'GrantConsent', result: 'changed', consent_type: 'marketing' },
    });
  });

  test('a marketing withdrawal lists the preferences it disabled in the audit summary', async () => {
    const preference = {
      id: PROPERTY_ID,
      userId: USER_ID,
      channel: 'email',
      topic: 'marketing',
      enabled: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const { store } = fakeStore({
      runWithdrawConsent: () =>
        Promise.resolve(
          changed(
            { record, disabledPreferences: [preference] },
            { status: 'GRANTED' },
            { status: 'WITHDRAWN' },
          ),
        ),
    });
    const { tx, audits } = fakeTransaction();
    const result = await inContext(() =>
      withdrawConsent(testRuntime(store).runtime, tx, { actor: ACTOR, consentType: 'marketing' }),
    );
    expect(summary(audits()[0]?.[6])).toEqual({
      status: 'WITHDRAWN',
      disabled_preferences: [{ channel: 'email', topic: 'marketing' }],
    });
    expect(result.event?.eventType).toBe('CONSENT_WITHDRAWN');
  });

  test('D6: a repeat grant re-checks the account rules, then returns the state with no audit row', async () => {
    const repeat = notAllowed('consent', 'GrantConsent', 'GRANTED', 'GRANTED');
    const locked = [{ id: USER_ID, status: 'ACTIVE' as const, erased: false, version: 3 }];
    const { store, members } = fakeStore({
      runGrantConsent: () => Promise.resolve(repeat),
      lockUsersForShare: () => Promise.resolve(locked),
      actorRefusal: () => undefined,
      subjectRefusal: () => undefined,
    });
    const { runtime, metrics } = testRuntime(store);
    const { tx, audits } = fakeTransaction();
    const result = await grantConsent(runtime, tx, { actor: ACTOR, consentType: 'waitlist' });
    expect(result).toEqual({
      outcome: 'unchanged',
      aggregateId: USER_ID,
      data: { consent_type: 'waitlist', scope: 'homeowner_account', status: 'GRANTED' },
      event: null,
    });
    expect(members()).toEqual([
      'runGrantConsent',
      'lockUsersForShare',
      'actorRefusal',
      'subjectRefusal',
    ]);
    expect(audits()).toHaveLength(0);
    expect(metrics[0]).toMatchObject({ labels: { result: 'unchanged', consent_type: 'waitlist' } });
  });

  test('D6, AC-07: a repeat by a closed account is refused like the first request', async () => {
    const { store } = fakeStore({
      runGrantConsent: () =>
        Promise.resolve(notAllowed('consent', 'GrantConsent', 'GRANTED', 'GRANTED')),
      lockUsersForShare: () =>
        Promise.resolve([{ id: USER_ID, status: 'CLOSED' as const, erased: false, version: 3 }]),
      actorRefusal: () =>
        refusal(IDENTITY_ACCOUNT_RESTRICTED, {
          operation: 'GrantConsent',
          account_status: 'CLOSED',
        }),
      subjectRefusal: () => undefined,
    });
    const error = await appError(
      grantConsent(testRuntime(store).runtime, fakeTransaction().tx, {
        actor: ACTOR,
        consentType: 'media_capture',
      }),
    );
    expect(error.code).toBe('IDENTITY_ACCOUNT_RESTRICTED');
  });

  test('a refusal that is not a repeat is answered as is', async () => {
    const { store, members } = fakeStore({
      runWithdrawConsent: () =>
        Promise.resolve(notAllowed('consent', 'WithdrawConsent', 'NOT_GRANTED', 'WITHDRAWN')),
    });
    const error = await appError(
      withdrawConsent(testRuntime(store).runtime, fakeTransaction().tx, {
        actor: ACTOR,
        consentType: 'audio_narration',
      }),
    );
    expect(error.code).toBe('IDENTITY_TRANSITION_NOT_ALLOWED');
    expect(members()).toEqual(['runWithdrawConsent']);
  });

  test('AcceptTerms: document type and version are identifiers; the runner stores both', async () => {
    const acceptance = {
      id: GRANT_ID,
      seq: '1',
      userId: USER_ID,
      documentType: 'privacy_policy',
      termsVersion: '2026-11-01',
      acceptedAt: new Date('2026-11-02T10:00:00.000Z'),
      recordedAt: new Date('2026-11-02T10:00:00.000Z'),
    };
    const { store, calls } = fakeStore({
      runAcceptTerms: () =>
        Promise.resolve(changed(acceptance, {}, { document_type: 'privacy_policy' })),
    });
    const { runtime } = testRuntime(store);
    const { tx } = fakeTransaction();
    const invalid = await appError(
      acceptTerms(runtime, tx, {
        actor: ACTOR,
        body: { document_type: 'Privacy Policy', version: '' },
      }),
    );
    expect(invalid.details).toEqual({ fields: ['document_type', 'version'] });
    const result = await inContext(() =>
      acceptTerms(runtime, tx, {
        actor: ACTOR,
        body: { document_type: 'privacy_policy', version: '2026-11-01' },
      }),
    );
    expect(calls[0]?.args[1]).toEqual({
      actor: ACTOR,
      userId: USER_ID,
      documentType: 'privacy_policy',
      termsVersion: '2026-11-01',
    });
    expect(result.data).toEqual({
      terms_acceptance_id: GRANT_ID,
      document_type: 'privacy_policy',
      version: '2026-11-01',
      accepted_at: '2026-11-02T10:00:00.000Z',
    });
  });

  test('UpdateCommunicationPreference: the topic vocabulary is exactly marketing, service_updates and account_notices (D11; IDN2-F2, FIX-ENG-002 D-19)', async () => {
    expect(COMMUNICATION_TOPICS).toEqual(['marketing', 'service_updates', 'account_notices']);
    const { store, members } = fakeStore({
      runSetCommunicationPreference: () =>
        Promise.resolve(
          changed(
            {
              id: PROPERTY_ID,
              userId: USER_ID,
              channel: 'sms',
              topic: 'marketing',
              enabled: true,
              createdAt: new Date(),
              updatedAt: new Date(),
            },
            {},
            {},
          ),
        ),
    });
    const { runtime } = testRuntime(store);
    const { tx, audits } = fakeTransaction();
    const refused = await appError(
      updateCommunicationPreference(runtime, tx, {
        actor: ACTOR,
        channel: 'Email',
        topic: 'promotions',
        body: { enabled: 'yes' },
      }),
    );
    expect(refused.details).toEqual({ fields: ['channel', 'enabled', 'topic'] });
    expect(members()).toEqual([]);
    const result = await inContext(() =>
      updateCommunicationPreference(runtime, tx, {
        actor: ACTOR,
        channel: 'sms',
        topic: 'marketing',
        body: { enabled: true },
      }),
    );
    expect(result.data).toEqual({ channel: 'sms', topic: 'marketing', enabled: true });
    expect(audits()[0]?.[2]).toBe('identity.communication_preference.update');
  });
});

describe('Role and property access commands (D2, D10; AC-09)', () => {
  const homeownerRole = {
    id: ROLE_ID,
    key: 'homeowner',
    kind: 'customer' as const,
    scopeType: 'platform' as const,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const platformRole = {
    id: ROLE_ID,
    key: 'platform_admin',
    kind: 'staff' as const,
    scopeType: 'platform' as const,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  test('AssignRole: an unknown key, a scope of another type and a malformed scope are refused', async () => {
    const { store } = fakeStore({
      findRoleByKey: (_tx: never, key: never) =>
        Promise.resolve((key as string) === 'platform_admin' ? platformRole : undefined),
    });
    const { runtime } = testRuntime(store);
    const { tx } = fakeTransaction();
    const input = (body: unknown) => ({ actor: ACTOR, userId: OTHER_USER_ID, body });
    expect(
      (
        await appError(
          assignRole(
            runtime,
            tx,
            input({ role_key: 'ghost', scope: { type: 'platform' }, reason: 'r' }),
          ),
        )
      ).code,
    ).toBe('IDENTITY_ROLE_NOT_FOUND');
    for (const scope of [
      { type: 'organization', id: PROPERTY_ID },
      { type: 'market', id: PROPERTY_ID },
    ]) {
      expect(
        (
          await appError(
            assignRole(runtime, tx, input({ role_key: 'platform_admin', scope, reason: 'r' })),
          )
        ).code,
      ).toBe('IDENTITY_ROLE_SCOPE_NOT_ALLOWED');
    }
    expect(
      (
        await appError(
          assignRole(
            runtime,
            tx,
            input({
              role_key: 'platform_admin',
              scope: { type: 'platform', extra: 1 },
              reason: 'r',
            }),
          ),
        )
      ).details,
    ).toEqual({ fields: ['scope'] });
    expect(
      (
        await appError(
          assignRole(
            runtime,
            tx,
            input({ role_key: 'platform_admin', scope: { type: 'platform' } }),
          ),
        )
      ).code,
    ).toBe('IDENTITY_REASON_REQUIRED');
  });

  test('AssignRole and RevokeRole: the runner, the reason and the role key in the audit row', async () => {
    const { store, calls } = fakeStore({
      findRoleByKey: () => Promise.resolve(homeownerRole),
      runAssignRole: () =>
        Promise.resolve(
          changed(
            { id: GRANT_ID },
            { id: GRANT_ID, state: 'none' },
            { id: GRANT_ID, state: 'active' },
          ),
        ),
      runRevokeRole: () =>
        Promise.resolve(
          changed(
            { id: GRANT_ID },
            { id: GRANT_ID, state: 'active' },
            { id: GRANT_ID, state: 'ended' },
          ),
        ),
      // FIX-ID-004 D3: the revocation event names the assignment's user, role and scope
      loadAssignmentFacts: () =>
        Promise.resolve({
          userId: OTHER_USER_ID,
          roleKey: 'homeowner',
          scopeType: 'platform',
          scopeId: null,
        }),
    });
    const { runtime } = testRuntime(store);
    const { tx, audits } = fakeTransaction();
    const assigned = await inContext(() =>
      assignRole(runtime, tx, {
        actor: ACTOR,
        userId: OTHER_USER_ID,
        body: { role_key: 'homeowner', scope: { type: 'platform' }, reason: 'On-call admin' },
      }),
    );
    expect(calls[1]?.args[1]).toEqual({
      actor: ACTOR,
      userId: OTHER_USER_ID,
      roleId: ROLE_ID,
      scope: { type: 'platform' },
    });
    expect(assigned.data).toEqual({
      role_assignment_id: GRANT_ID,
      user_id: OTHER_USER_ID,
      role_key: 'homeowner',
      scope: { type: 'platform' },
    });
    const revoked = await inContext(() =>
      revokeRole(runtime, tx, {
        actor: ACTOR,
        assignmentId: GRANT_ID,
        body: { reason: 'Rotation' },
      }),
    );
    expect(revoked.data).toEqual({ role_assignment_id: GRANT_ID, state: 'revoked' });
    expect(audits().map((row) => [row[2], row[7]])).toEqual([
      ['identity.role_assignment.assign', 'On-call admin'],
      ['identity.role_assignment.revoke', 'Rotation'],
    ]);
    expect(summary(audits()[0]?.[6])).toMatchObject({
      role_key: 'homeowner',
      scope_type: 'platform',
    });
  });

  // FIX-ID-009 D-14 (OD-W8-04 B): a staff role is changed only by ApproveRoleChange
  test('AssignRole and RevokeRole refuse a staff role before any write: IDENTITY_SECOND_PERSON_REQUIRED', async () => {
    const { store, calls } = fakeStore({
      findRoleByKey: () => Promise.resolve(platformRole),
      loadAssignmentFacts: () =>
        Promise.resolve({
          userId: OTHER_USER_ID,
          roleKey: 'platform_admin',
          scopeType: 'platform',
          scopeId: null,
        }),
    });
    const { runtime } = testRuntime(store);
    const { tx, audits } = fakeTransaction();
    const assign = await appError(
      assignRole(runtime, tx, {
        actor: ACTOR,
        userId: OTHER_USER_ID,
        body: { role_key: 'platform_admin', scope: { type: 'platform' }, reason: 'r' },
      }),
    );
    const revoke = await appError(
      revokeRole(runtime, tx, { actor: ACTOR, assignmentId: GRANT_ID, body: { reason: 'r' } }),
    );
    expect([assign.code, revoke.code]).toEqual([
      'IDENTITY_SECOND_PERSON_REQUIRED',
      'IDENTITY_SECOND_PERSON_REQUIRED',
    ]);
    expect(calls.map((call) => call.member)).not.toContain('runAssignRole');
    expect(calls.map((call) => call.member)).not.toContain('runRevokeRole');
    expect(audits()).toEqual([]);
  });

  test('GrantPropertyAccess: privileged by body, system by a listed actor; an unknown household is a 404', async () => {
    const household = { household: { id: HOUSEHOLD_ID, version: 1 }, members: [], invitations: [] };
    const { store, calls } = fakeStore({
      loadHousehold: (_tx: never, id: never) =>
        Promise.resolve((id as string) === HOUSEHOLD_ID ? household : undefined),
      runGrantPropertyAccess: () =>
        Promise.resolve(changed({ id: GRANT_ID }, { state: 'none' }, { state: 'active' })),
    });
    const { tx, audits } = fakeTransaction();
    const { runtime } = testRuntime(store, TEST_SYSTEM_ACTORS);
    const body = { property_id: PROPERTY_ID, grantee_type: 'household', grantee_id: HOUSEHOLD_ID };
    const granted = await inContext(() => grantPropertyAccess(runtime, tx, { actor: ACTOR, body }));
    expect(granted.data).toEqual({
      property_access_grant_id: GRANT_ID,
      property_id: PROPERTY_ID,
      grantee_type: 'household',
      grantee_id: HOUSEHOLD_ID,
    });
    expect(calls[1]?.args[1]).toEqual({
      actor: ACTOR,
      propertyId: PROPERTY_ID,
      grantee: { type: 'household', householdId: HOUSEHOLD_ID },
    });
    const unknown = await appError(
      grantPropertyAccess(runtime, tx, {
        actor: ACTOR,
        body: { ...body, grantee_id: OTHER_USER_ID },
      }),
    );
    expect(unknown.code).toBe('IDENTITY_HOUSEHOLD_NOT_FOUND');
    await inContext(() =>
      grantPropertyAccessAsSystem(runtime, tx, {
        actor: { type: 'system', id: TEST_SYSTEM_ACTOR_ID },
        propertyId: PROPERTY_ID,
        grantee: { type: 'household', householdId: HOUSEHOLD_ID },
      }),
    );
    expect(audits().map((row) => [row[0], row[1], row[2]])).toEqual([
      ['user', USER_ID, 'identity.property_access_grant.grant'],
      ['system', TEST_SYSTEM_ACTOR_ID, 'identity.property_access_grant.grant'],
    ]);
    const production = fakeStore({});
    await expect(
      grantPropertyAccessAsSystem(testRuntime(production.store).runtime, tx, {
        actor: { type: 'system', id: TEST_SYSTEM_ACTOR_ID },
        propertyId: PROPERTY_ID,
        grantee: { type: 'household', householdId: HOUSEHOLD_ID },
      }),
    ).rejects.toThrow(TypeError);
    expect(production.members()).toEqual([]);
  });

  test('RevokePropertyAccess: an unknown grant is a 404; a revocation is audited with its property', async () => {
    const grant = {
      id: GRANT_ID,
      propertyId: PROPERTY_ID,
      grantee: { type: 'household' as const, householdId: HOUSEHOLD_ID },
      grantedAt: new Date(),
      revokedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const { store } = fakeStore({
      loadGrant: (_tx: never, id: never) =>
        Promise.resolve((id as string) === GRANT_ID ? grant : undefined),
      runRevokePropertyAccess: () =>
        Promise.resolve(changed({ id: GRANT_ID }, { state: 'active' }, { state: 'ended' })),
    });
    const { runtime } = testRuntime(store);
    const { tx, audits } = fakeTransaction();
    expect(
      (await appError(revokePropertyAccess(runtime, tx, { actor: ACTOR, grantId: PROPERTY_ID })))
        .code,
    ).toBe('IDENTITY_PROPERTY_ACCESS_GRANT_NOT_FOUND');
    const result = await inContext(() =>
      revokePropertyAccess(runtime, tx, { actor: ACTOR, grantId: GRANT_ID }),
    );
    expect(result.data).toEqual({
      property_access_grant_id: GRANT_ID,
      property_id: PROPERTY_ID,
      state: 'revoked',
    });
    expect(summary(audits()[0]?.[6])).toEqual({
      state: 'ended',
      property_id: PROPERTY_ID,
      grantee_type: 'household',
      grantee_id: HOUSEHOLD_ID,
    });
    expect(audits()[0]?.slice(0, 2)).toEqual(['user', USER_ID]);
    expect(AUDIT_ID).toMatch(/^[0-9a-f-]{36}$/);
  });
});
