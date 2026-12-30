import { IDENTITY_PERMISSIONS } from '@fixora/domain-customer-identity/application';
import { type Authorizer, authenticatedPrincipal } from '@fixora/platform-auth';
import { describe, expect, test } from 'vitest';

import type { ApiRequest, RouteDefinition } from '../http/router.js';
import { stubApiDomains } from '../test-support/domains.js';
import { identityRoutes } from './identity.js';
import { organizationRoutes } from './organization.js';

/**
 * FIX-ID-002 AC-01 (decision D1; the plan's section 1.2.1): the composed identity routes are exactly
 * the route table, each with its permission, idempotency on every mutation and the expected version
 * on the four account routes only; every route declares `access` and its domain codes.
 */
const ROUTES = identityRoutes(stubApiDomains().customerIdentity);
// FIX-ID-007: the organization routes declare the other six Customer & Identity permissions
const ORGANIZATION_ROUTES = organizationRoutes(stubApiDomains().organization);

type Row = readonly [
  method: string,
  path: string,
  operationId: string,
  permission: string,
  idempotent: boolean,
  versioned: boolean,
  allowUnregistered: boolean,
];

const TABLE: readonly Row[] = [
  ['POST', '/api/v1/registrations', 'registerUser', 'account.register', true, false, true],
  ['GET', '/api/v1/me', 'getCurrentUserContext', 'account.read', false, false, true],
  ['GET', '/api/v1/me/recent-sign-in', 'confirmRecentSignIn', 'account.read', false, false, false],
  ['GET', '/api/v1/me/permissions', 'getPermissions', 'permission.list', false, false, false],
  [
    'GET',
    '/api/v1/me/property-access',
    'getPropertyAccess',
    'property-access.list',
    false,
    false,
    false,
  ],
  ['GET', '/api/v1/me/consents', 'getEffectiveConsent', 'consent.read', false, false, false],
  ['GET', '/api/v1/me/consents/history', 'getConsentHistory', 'consent.read', false, false, false],
  // FIX-ID-010 D-8
  [
    'GET',
    '/api/v1/me/voice-input-consent',
    'getVoiceInputConsent',
    'consent.read',
    false,
    false,
    false,
  ],
  [
    'POST',
    '/api/v1/me/consents/:consentType/grant',
    'grantConsent',
    'consent.grant',
    true,
    false,
    false,
  ],
  [
    'POST',
    '/api/v1/me/consents/:consentType/withdraw',
    'withdrawConsent',
    'consent.withdraw',
    true,
    false,
    false,
  ],
  ['POST', '/api/v1/me/terms-acceptances', 'acceptTerms', 'terms.accept', true, false, false],
  [
    'GET',
    '/api/v1/me/communication-preferences',
    'getCommunicationPreferences',
    'communication-preference.read',
    false,
    false,
    false,
  ],
  [
    'PUT',
    '/api/v1/me/communication-preferences/:channel/:topic',
    'updateCommunicationPreference',
    'communication-preference.update',
    true,
    false,
    false,
  ],
  // FIX-ID-008 (plan D-6)
  [
    'GET',
    '/api/v1/me/contact-addresses',
    'getContactAddresses',
    'contact-address.read',
    false,
    false,
    false,
  ],
  [
    'PUT',
    '/api/v1/me/contact-addresses/:channel',
    'setContactAddress',
    'contact-address.set',
    true,
    false,
    false,
  ],
  ['POST', '/api/v1/me/close', 'closeOwnAccount', 'account.close', true, true, false],
  [
    'GET',
    '/api/v1/me/deletion-request',
    'getAccountDeletionStatus',
    'account.deletion.read',
    false,
    false,
    false,
  ],
  [
    'POST',
    '/api/v1/me/deletion-request',
    'requestAccountDeletion',
    'account.deletion.request',
    true,
    false,
    false,
  ],
  [
    'POST',
    '/api/v1/me/deletion-request/cancel',
    'cancelAccountDeletion',
    'account.deletion.cancel',
    true,
    false,
    false,
  ],
  [
    'GET',
    '/api/v1/me/data-export',
    'getPrivacyExportStatus',
    'data-export.read',
    false,
    false,
    false,
  ],
  [
    'POST',
    '/api/v1/me/data-export',
    'requestDataExport',
    'data-export.request',
    true,
    false,
    false,
  ],
  // not idempotent on purpose: a stored idempotent response would keep the bearer link for 30 days
  [
    'POST',
    '/api/v1/me/data-export/download-link',
    'issueExportDownloadLink',
    'data-export.download',
    false,
    false,
    false,
  ],
  ['POST', '/api/v1/households', 'createHousehold', 'household.create', true, false, false],
  ['GET', '/api/v1/households/:householdId', 'getHousehold', 'household.read', false, false, false],
  [
    'GET',
    '/api/v1/households/:householdId/members',
    'listHouseholdMembers',
    'household-member.list',
    false,
    false,
    false,
  ],
  [
    'POST',
    '/api/v1/households/:householdId/members/invitations',
    'inviteHouseholdMember',
    'household.invite',
    true,
    false,
    false,
  ],
  [
    'POST',
    '/api/v1/household-invitations/:invitationId/accept',
    'acceptHouseholdInvitation',
    'household-invitation.accept',
    true,
    false,
    false,
  ],
  [
    'POST',
    '/api/v1/property-access-grants/:grantId/revoke',
    'revokePropertyAccess',
    'property-access.revoke',
    true,
    false,
    false,
  ],
  [
    'POST',
    '/api/v1/manage/property-access-grants',
    'grantPropertyAccess',
    'property-access.grant',
    true,
    false,
    false,
  ],
  [
    'POST',
    '/api/v1/manage/users/:userId/suspend',
    'suspendUser',
    'user.suspend',
    true,
    true,
    false,
  ],
  [
    'POST',
    '/api/v1/manage/users/:userId/reinstate',
    'reinstateUser',
    'user.reinstate',
    true,
    true,
    false,
  ],
  [
    'POST',
    '/api/v1/manage/users/:userId/close',
    'closeUserAccount',
    'user.close',
    true,
    true,
    false,
  ],
  [
    'POST',
    '/api/v1/manage/users/:userId/role-assignments',
    'assignRole',
    'role.assign',
    true,
    false,
    false,
  ],
  [
    'POST',
    '/api/v1/manage/role-assignments/:assignmentId/revoke',
    'revokeRole',
    'role.revoke',
    true,
    false,
    false,
  ],
  // FIX-ID-009 (plan D-6 to D-12): the staff administration reads and the staff role change
  ['GET', '/api/v1/manage/users', 'listUsers', 'user.read', false, false, false],
  ['GET', '/api/v1/manage/users/:userId', 'getUser', 'user.read', false, false, false],
  [
    'POST',
    '/api/v1/manage/user-lookups/email',
    'findUsersByEmail',
    'user.find-by-email',
    false,
    false,
    false,
  ],
  [
    'POST',
    '/api/v1/manage/users/:userId/contact-details/reveal',
    'revealUserContactDetails',
    'user.contact.reveal',
    false,
    false,
    false,
  ],
  [
    'GET',
    '/api/v1/manage/role-assignments',
    'listRoleAssignments',
    'role-assignment.read',
    false,
    false,
    false,
  ],
  ['GET', '/api/v1/manage/roles', 'listRoles', 'role-assignment.read', false, false, false],
  [
    'GET',
    '/api/v1/manage/role-change-requests',
    'listRoleChangeRequests',
    'role-assignment.read',
    false,
    false,
    false,
  ],
  [
    'POST',
    '/api/v1/manage/role-change-requests',
    'proposeRoleChange',
    'role-change.propose',
    true,
    false,
    false,
  ],
  [
    'POST',
    '/api/v1/manage/role-change-requests/:requestId/approve',
    'approveRoleChange',
    'role-change.decide',
    true,
    false,
    false,
  ],
  [
    'POST',
    '/api/v1/manage/role-change-requests/:requestId/decline',
    'declineRoleChange',
    'role-change.decide',
    true,
    false,
    false,
  ],
];

const USER = '1b4e28ba-2fa1-41d2-883f-0016d3cca427';
const OTHER = '6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b';

/** An authoriser allowing exactly the listed keys on any resource; every decision is recorded. */
function allowing(keys: readonly string[]): Authorizer & { readonly asked: string[] } {
  const asked: string[] = [];
  return {
    name: 'fixture',
    asked,
    decide: (decision) => {
      asked.push(decision.permission.key);
      return Promise.resolve({ kind: keys.includes(decision.permission.key) ? 'allow' : 'deny' });
    },
  };
}

let currentAuthorizer: Authorizer = allowing(['household.read']);

function request(params: Record<string, string>, body?: unknown, registered = true): ApiRequest {
  return {
    params,
    body,
    principal: authenticatedPrincipal({ provider: 'fake', subject: 'subject-r1' }),
    authorizer: currentAuthorizer,
    ...(registered
      ? { actor: { kind: 'user', id: USER, status: 'ACTIVE' } }
      : { actor: { kind: 'unregistered' } }),
  } as unknown as ApiRequest;
}

function find(operationId: string): RouteDefinition {
  const found = ROUTES.find((route) => route.operationId === operationId);
  if (found === undefined) throw new Error(`no route ${operationId}`);
  return found;
}

async function resourceOf(
  operationId: string,
  params: Record<string, string>,
  body?: unknown,
  registered = true,
): Promise<unknown> {
  return find(operationId).access?.resource?.(request(params, body, registered));
}

describe('the Customer & Identity route table (AC-01)', () => {
  test('equals the plan section 1.2.1 table: method, path, operation, permission, idempotency and expected version', () => {
    expect(
      ROUTES.map((route): Row => [
        route.method,
        route.path,
        route.operationId,
        route.access?.permission.key ?? '',
        route.idempotency === 'required',
        route.concurrency === 'expected-version',
        route.access?.allowUnregistered === true,
      ]),
    ).toEqual(TABLE);
  });

  test('every route is authenticated with an access declaration; every mutation is idempotent; only the account routes are versioned', () => {
    for (const route of ROUTES) {
      expect(route.auth, route.operationId).toBe('authenticated');
      expect(route.access, route.operationId).toBeDefined();
      // the download link, the email lookup and the reveal are POSTs that must not be idempotent
      // (the stored response would hold the link or the address; FIX-ID-009 D-7, D-8)
      expect(route.idempotency === 'required', route.operationId).toBe(
        route.method !== 'GET' &&
          !['issueExportDownloadLink', 'findUsersByEmail', 'revealUserContactDetails'].includes(
            route.operationId,
          ),
      );
      expect(route.errors.length > 0 || route.method === 'GET', route.operationId).toBe(true);
    }
    expect(
      ROUTES.filter((route) => route.concurrency === 'expected-version')
        .map((route) => route.operationId)
        .sort(),
    ).toEqual(['closeOwnAccount', 'closeUserAccount', 'reinstateUser', 'suspendUser']);
  });

  test('every read route whose query maps stored rows declares IDENTITY_STATE_INVALID (review finding: two GETs left it out of their catalog)', () => {
    const reads = ROUTES.filter(
      (route) =>
        route.method === 'GET' &&
        route.operationId !== 'getPermissions' &&
        route.operationId !== 'confirmRecentSignIn',
    );
    expect(reads.map((route) => route.operationId).sort()).toEqual([
      'getAccountDeletionStatus',
      'getCommunicationPreferences',
      'getConsentHistory',
      'getContactAddresses',
      'getCurrentUserContext',
      'getEffectiveConsent',
      'getHousehold',
      'getPrivacyExportStatus',
      'getPropertyAccess',
      // FIX-ID-009
      'getUser',
      'getVoiceInputConsent', // FIX-ID-010
      'listHouseholdMembers',
      'listRoleAssignments',
      'listRoleChangeRequests',
      // FIX-MGMT-012
      'listRoles',
      'listUsers',
    ]);
    for (const route of reads) {
      expect(
        route.errors.map((definition) => definition.code),
        route.operationId,
      ).toContain('IDENTITY_STATE_INVALID');
    }
  });

  test('each route names a permission the domain declares, with the same definition; every declaration has exactly one route', () => {
    const declared = new Map(IDENTITY_PERMISSIONS.map((entry) => [entry.permission.key, entry]));
    for (const route of [...ROUTES, ...ORGANIZATION_ROUTES]) {
      const entry = declared.get(route.access?.permission.key ?? '');
      expect(entry, route.operationId).toBeDefined();
      expect(route.access?.permission).toBe(entry?.permission);
    }
    expect(
      new Set([...ROUTES, ...ORGANIZATION_ROUTES].map((route) => route.access?.permission.key))
        .size,
    ).toBe(44); // FIX-ID-009: + user.read, user.find-by-email, user.contact.reveal, role-assignment.read, role-change.propose, role-change.decide
    expect(declared.size).toBe(44);
  });

  test('self-service routes pass the acting user; an unregistered principal has none', async () => {
    for (const operationId of [
      'registerUser',
      'getCurrentUserContext',
      'getPermissions',
      'getPropertyAccess',
      'getEffectiveConsent',
      'grantConsent',
      'withdrawConsent',
      'acceptTerms',
      'getCommunicationPreferences',
      'updateCommunicationPreference',
      'getContactAddresses',
      'setContactAddress',
      'closeOwnAccount',
      'getConsentHistory',
      'getVoiceInputConsent',
      'getAccountDeletionStatus',
      'requestAccountDeletion',
      'cancelAccountDeletion',
      'getPrivacyExportStatus',
      'requestDataExport',
      'issueExportDownloadLink',
      'createHousehold',
    ]) {
      expect(await resourceOf(operationId, {}), operationId).toEqual({ type: 'user', id: USER });
    }
    expect(await resourceOf('registerUser', {}, undefined, false)).toBeUndefined();
    expect(await resourceOf('getCurrentUserContext', {}, undefined, false)).toBeUndefined();
    expect(await resourceOf('acceptHouseholdInvitation', { invitationId: OTHER })).toEqual({
      type: 'user',
      id: USER,
    });
  });

  test('household, user and property routes pass their resource; a malformed id is refused before authorisation', async () => {
    for (const operationId of ['getHousehold', 'listHouseholdMembers', 'inviteHouseholdMember']) {
      currentAuthorizer = allowing(['household.read']);
      expect(await resourceOf(operationId, { householdId: OTHER })).toEqual({
        type: 'household',
        id: OTHER,
      });
      const silent = allowing([]);
      currentAuthorizer = silent;
      await expect(resourceOf(operationId, { householdId: 'nope' })).rejects.toMatchObject({
        code: 'IDENTITY_REQUEST_INVALID',
        details: { fields: ['household_id'] },
      });
      expect(silent.asked).toEqual([]);
      // FIX-ID-005 D7: a household the actor may not see answers as unknown, never 403
      await expect(resourceOf(operationId, { householdId: OTHER })).rejects.toMatchObject({
        code: 'IDENTITY_HOUSEHOLD_NOT_FOUND',
      });
    }
    // the route's own key also makes the household visible (R17 (b))
    currentAuthorizer = allowing(['household.invite']);
    expect(await resourceOf('inviteHouseholdMember', { householdId: OTHER })).toEqual({
      type: 'household',
      id: OTHER,
    });
    // an authoriser outage is never a 404
    currentAuthorizer = {
      name: 'outage',
      decide: () => Promise.reject(new Error('fixture outage')),
    };
    await expect(resourceOf('getHousehold', { householdId: OTHER })).rejects.toMatchObject({
      code: 'AUTH_AUTHORIZER_UNAVAILABLE',
    });
    currentAuthorizer = allowing(['household.read']);
    for (const operationId of ['suspendUser', 'reinstateUser', 'closeUserAccount']) {
      expect(await resourceOf(operationId, { userId: OTHER })).toEqual({ type: 'user', id: OTHER });
    }
    expect(
      await resourceOf('grantPropertyAccess', {}, { property_id: OTHER, grantee_type: 'user' }),
    ).toEqual({ type: 'property', id: OTHER });
    await expect(resourceOf('grantPropertyAccess', {}, {})).rejects.toMatchObject({
      code: 'IDENTITY_REQUEST_INVALID',
    });
    expect(
      await resourceOf('assignRole', { userId: OTHER }, { scope: { type: 'market', id: OTHER } }),
    ).toEqual({ type: 'market', id: OTHER });
    expect(
      await resourceOf('assignRole', { userId: OTHER }, { scope: { type: 'platform' } }),
    ).toBeUndefined();
    expect(await resourceOf('revokeRole', { assignmentId: OTHER })).toBeUndefined();
    await expect(resourceOf('revokeRole', { assignmentId: 'x' })).rejects.toMatchObject({
      code: 'IDENTITY_REQUEST_INVALID',
    });
  });

  test('the revoke route resolves the grant holder through the application, failing closed', async () => {
    // the stub application's database refuses every transaction: the lookup rejects, never allows
    await expect(resourceOf('revokePropertyAccess', { grantId: OTHER })).rejects.toThrow();
    await expect(resourceOf('revokePropertyAccess', { grantId: 'x' })).rejects.toMatchObject({
      code: 'IDENTITY_REQUEST_INVALID',
    });
  });
});

describe('the recent sign-in check (FIX-HO-021 D7)', () => {
  const route = ROUTES.find((candidate) => candidate.operationId === 'confirmRecentSignIn');

  test('is a GET that reads nothing and declares the 15-minute rule and its refusal code', () => {
    expect(route?.method).toBe('GET');
    expect(route?.access?.recentAuthentication).toBe(true);
    expect(route?.access?.permission.key).toBe('account.read');
    expect(route?.access?.allowUnregistered).toBe(false);
    expect(route?.idempotency).toBe('none');
  });
});

describe('the recent sign-in check refuses an account whose address is not proven (FIX-HO-021 B1)', () => {
  const route = ROUTES.find((candidate) => candidate.operationId === 'confirmRecentSignIn');
  const call = async (status: string | undefined) =>
    route?.handle({
      actor: status === undefined ? { kind: 'unregistered' } : { kind: 'user', id: 'u', status },
    } as never);

  test('answers only for an ACTIVE account', async () => {
    await expect(call('ACTIVE')).resolves.toMatchObject({ status: 200 });
  });

  test.each(['PENDING_VERIFICATION', 'SUSPENDED', 'CLOSED'])('refuses %s', async (status) => {
    await expect(call(status)).rejects.toMatchObject({ code: 'IDENTITY_ACCOUNT_RESTRICTED' });
  });

  test('refuses a caller with no account', async () => {
    await expect(call(undefined)).rejects.toMatchObject({ code: 'IDENTITY_ACCOUNT_RESTRICTED' });
  });
});
