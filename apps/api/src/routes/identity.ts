import {
  AUTH_FORBIDDEN,
  type AuthorizationResource,
  type PermissionDefinition,
  authorize,
} from '@fixora/platform-auth';
import { type Transaction, VERSION_CONFLICT } from '@fixora/platform-database';
import { AppError, type ErrorDefinition, isAppError } from '@fixora/platform-errors';
import type { JsonValue } from '@fixora/shared-types';

import {
  ACCOUNT_CLOSE,
  ACCOUNT_DELETION_CANCEL,
  ACCOUNT_DELETION_READ,
  ACCOUNT_DELETION_REQUEST,
  ACCOUNT_READ,
  ACCOUNT_REGISTER,
  COMMUNICATION_PREFERENCE_READ,
  COMMUNICATION_PREFERENCE_UPDATE,
  CONSENT_GRANT,
  CONSENT_READ,
  CONSENT_WITHDRAW,
  CONTACT_ADDRESS_READ,
  CONTACT_ADDRESS_SET,
  DATA_EXPORT_DOWNLOAD,
  DATA_EXPORT_READ,
  DATA_EXPORT_REQUEST,
  type CommandResult,
  type CustomerIdentityApplication,
  HOUSEHOLD_CREATE,
  HOUSEHOLD_INVITATION_ACCEPT,
  HOUSEHOLD_INVITE,
  HOUSEHOLD_MEMBER_LIST,
  HOUSEHOLD_READ,
  IDENTITY_ERRORS,
  type IdentityPermission,
  PERMISSION_LIST,
  PROPERTY_ACCESS_GRANT,
  PROPERTY_ACCESS_LIST,
  PROPERTY_ACCESS_REVOKE,
  ROLE_ASSIGN,
  ROLE_ASSIGNMENT_READ,
  ROLE_CHANGE_DECIDE,
  ROLE_CHANGE_PROPOSE,
  ROLE_REVOKE,
  TERMS_ACCEPT,
  USER_CLOSE,
  USER_CONTACT_REVEAL,
  USER_FIND_BY_EMAIL,
  USER_READ,
  USER_REINSTATE,
  USER_SUSPEND,
  type UserActor,
} from '@fixora/domain-customer-identity/application';

import {
  API_PREFIX,
  type ApiRequest,
  type ApiResponse,
  type RouteAccess,
  type RouteDefinition,
  type RouteHandler,
  type RouteInput,
  defineRoute,
} from '../http/router.js';
import { staffAccess } from '../http/staff-access.js';

/**
 * The Customer & Identity routes (FIX-ID-002 decisions D1 to D4, D9, D11 and D13; the plan's
 * section 1.2.1 route table). Self-service operations live under `/api/v1/me` and act only on the
 * resolved actor (no user id in the path); household operations under `/api/v1/households`;
 * privileged commands on the management surface `/api/v1/manage` (API & Contract Specification
 * section 18). Every route declares `access` (ADR-0011 S5): the permission and the resource the
 * pipeline authorises before any transaction opens; the handler never authorises again. Every
 * mutation is idempotent (FIX-API-003: keys are honoured for 30 days, FIX-DATA-007) and runs its
 * one command in the request transaction, so one transaction writes the `identity` schema plus the
 * platform audit and idempotency rows only (ADR-0011 T1). The four account routes are
 * version-checked (FIX-API-004); the preference route is not (reading R-1). Each route declares the
 * domain codes its handler can answer (`errors`), which the contract test holds equal to the
 * operation's `x-fixora-error-codes` together with the pipeline's codes. Commands answer 201 when
 * they created something and 200 otherwise, so a second registration of a mapped principal answers
 * 200 with its existing user.
 */

const IDENTITY_ERROR_BY_CODE = new Map(
  IDENTITY_ERRORS.map((definition) => [definition.code, definition]),
);

function identityError(code: string): ErrorDefinition {
  const definition = IDENTITY_ERROR_BY_CODE.get(code);
  if (definition === undefined) {
    throw new TypeError(`identityRoutes: the domain declares no error ${code}`);
  }
  return definition;
}

const REQUEST_INVALID = identityError('IDENTITY_REQUEST_INVALID');
const ACCOUNT_RESTRICTED = identityError('IDENTITY_ACCOUNT_RESTRICTED');
const USER_NOT_FOUND = identityError('IDENTITY_USER_NOT_FOUND');
const USER_ERASED = identityError('IDENTITY_USER_ERASED');
const STATE_INVALID = identityError('IDENTITY_STATE_INVALID');
const WRITE_REJECTED = identityError('IDENTITY_WRITE_REJECTED');
const TRANSITION_NOT_ALLOWED = identityError('IDENTITY_TRANSITION_NOT_ALLOWED');
const REASON_REQUIRED = identityError('IDENTITY_REASON_REQUIRED');
const HOUSEHOLD_NOT_FOUND = identityError('IDENTITY_HOUSEHOLD_NOT_FOUND');
const HOUSEHOLD_OWNER_REQUIRED = identityError('IDENTITY_HOUSEHOLD_OWNER_REQUIRED');
const ALREADY_MAPPED = identityError('IDENTITY_ALREADY_MAPPED');
const MARKETING_CONSENT_REQUIRED = identityError('IDENTITY_MARKETING_CONSENT_REQUIRED');
// FIX-ID-010 D-9: the consent is not offered, or was given for another wording than the current
const CONSENT_NOT_OFFERED = identityError('IDENTITY_CONSENT_NOT_OFFERED');
const CONSENT_WORDING_NOT_CURRENT = identityError('IDENTITY_CONSENT_WORDING_NOT_CURRENT');
const INVITATIONS_UNAVAILABLE = identityError('IDENTITY_INVITATIONS_UNAVAILABLE');
const ROLE_NOT_FOUND = identityError('IDENTITY_ROLE_NOT_FOUND');
const ROLE_SCOPE_NOT_ALLOWED = identityError('IDENTITY_ROLE_SCOPE_NOT_ALLOWED');
const GRANT_NOT_FOUND = identityError('IDENTITY_PROPERTY_ACCESS_GRANT_NOT_FOUND');
const EXPORT_UNAVAILABLE = identityError('IDENTITY_EXPORT_UNAVAILABLE');
const EXPORT_NOT_FOUND = identityError('IDENTITY_EXPORT_NOT_FOUND');
const DELETION_REQUEST_NOT_FOUND = identityError('IDENTITY_DELETION_REQUEST_NOT_FOUND');
const DELETION_REQUEST_NOT_CANCELLABLE = identityError('IDENTITY_DELETION_REQUEST_NOT_CANCELLABLE');
// FIX-ID-009 (OD-W8-04 B): a staff role change takes two people
const SECOND_PERSON_REQUIRED = identityError('IDENTITY_SECOND_PERSON_REQUIRED');
const ROLE_CHANGE_REQUEST_NOT_FOUND = identityError('IDENTITY_ROLE_CHANGE_REQUEST_NOT_FOUND');
const ROLE_CHANGE_ALREADY_PROPOSED = identityError('IDENTITY_ROLE_CHANGE_ALREADY_PROPOSED');
const ROLE_CHANGE_PROPOSER_INELIGIBLE = identityError('IDENTITY_ROLE_CHANGE_PROPOSER_INELIGIBLE');
const LAST_ROLE_CHANGE_DECIDER = identityError('IDENTITY_LAST_ROLE_CHANGE_DECIDER');

/** The errors of a staff read (FIX-ID-009 D-6 to D-9): a bad filter, or an unknown user. */
const STAFF_READ_ERRORS: readonly ErrorDefinition[] = Object.freeze([
  REQUEST_INVALID,
  USER_NOT_FOUND,
  STATE_INVALID,
]);

/** The role catalog read (FIX-MGMT-012 D-2): no input and no user, so only a bad catalog row. */
const ROLE_CATALOG_ERRORS: readonly ErrorDefinition[] = Object.freeze([STATE_INVALID]);

/** What every command of an account can answer: its body, the FIX-ID-003 guards and its writes. */
const COMMAND_ERRORS: readonly ErrorDefinition[] = Object.freeze([
  REQUEST_INVALID,
  ACCOUNT_RESTRICTED,
  USER_NOT_FOUND,
  USER_ERASED,
  STATE_INVALID,
  WRITE_REJECTED,
]);

/** The account transitions at a client-read version, with a reason where privileged. */
const ACCOUNT_ERRORS: readonly ErrorDefinition[] = Object.freeze([
  ...COMMAND_ERRORS,
  TRANSITION_NOT_ALLOWED,
  VERSION_CONFLICT,
  HOUSEHOLD_OWNER_REQUIRED,
]);

/** A lower-case canonical UUID: the grammar of every Customer & Identity id (FIX-ID-001). */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** `IDENTITY_REQUEST_INVALID` naming the fields at fault, never their values (D6). */
function requestInvalid(fields: readonly string[]): AppError {
  return new AppError(REQUEST_INVALID, { details: { fields: [...fields] } });
}

/** A path id, or `IDENTITY_REQUEST_INVALID` naming its field, before anything is authorised. */
function pathId(request: ApiRequest, param: string, field: string): string {
  const value = request.params[param];
  if (value === undefined || !UUID.test(value)) throw requestInvalid([field]);
  return value;
}

/** The acting User; the pipeline refused an unregistered principal on every route that calls this. */
function actingUser(request: ApiRequest): UserActor {
  const actor = request.actor;
  if (actor?.kind !== 'user') {
    // createRequestListener makes this unreachable on a route without allowUnregistered
    throw new Error('an identity route was reached without a registered actor');
  }
  return Object.freeze({ type: 'user', userId: actor.id });
}

/** The request transaction of an idempotent route (FIX-API-003). */
function transactionOf(request: ApiRequest): Transaction {
  if (request.transaction === undefined) {
    // defineRoute and the pipeline make this unreachable on an idempotent route
    throw new Error('an identity command was reached without its request transaction');
  }
  return request.transaction;
}

/** The DTO in the standard envelope: 201 when the command created something, 200 otherwise. */
function answer<D>(result: CommandResult<D>): ApiResponse {
  return {
    status: result.outcome === 'created' ? 201 : 200,
    data: result.data as unknown as JsonValue,
  };
}

function ok(data: unknown): ApiResponse {
  return { status: 200, data: data as JsonValue };
}

/** The resource of a self-service route (D2): the acting user, none for an unregistered principal. */
function self(request: ApiRequest): AuthorizationResource | undefined {
  return request.actor?.kind === 'user' ? { type: 'user', id: request.actor.id } : undefined;
}

function pathResource(
  type: string,
  param: string,
  field: string,
): (request: ApiRequest) => AuthorizationResource {
  return (request) => ({ type, id: pathId(request, param, field) });
}

/**
 * Whether the authoriser allows `permission` on `resource` for the 404 rule; a denial is `false`,
 * anything else throws. The probe carries `purpose: 'visibility'`, so the authoriser keeps it out
 * of its decision count (review R2); the route's own decision is the pipeline's.
 */
async function allows(
  request: ApiRequest,
  permission: PermissionDefinition,
  resource: AuthorizationResource,
): Promise<boolean> {
  try {
    await authorize(
      { principal: request.principal, permission, resource, purpose: 'visibility' },
      { authorizer: request.authorizer },
    );
    return true;
  } catch (error) {
    if (isAppError(error) && error.code === AUTH_FORBIDDEN.code) return false;
    throw error;
  }
}

/**
 * The 404 rule of the household routes (FIX-ID-005 decision D7; specification invariant 2, the
 * ADR-0011 rule that a denied resource answers as unknown): the household is visible when the
 * actor may read it (`household.read`) or may perform the route's own permission on it (today
 * a household role, or a `platform`-scope staff role through R17 (b), which the staff factor rule then
 * holds to the staff factors and session, FIX-SEC-004 H-S1). Otherwise `notFound`, the body of an unknown id,
 * so possessing an id reveals nothing; the pipeline then authorises the route's own key, so a
 * member who may see the household but not invite gets 403. An authoriser outage throws through
 * unchanged (503).
 */
async function visibleHousehold(
  request: ApiRequest,
  householdId: string,
  routePermission: PermissionDefinition,
  notFound: ErrorDefinition,
): Promise<AuthorizationResource> {
  const resource: AuthorizationResource = Object.freeze({ type: 'household', id: householdId });
  if (await allows(request, HOUSEHOLD_READ.permission, resource)) return resource;
  if (
    routePermission !== HOUSEHOLD_READ.permission &&
    (await allows(request, routePermission, resource))
  ) {
    return resource;
  }
  throw new AppError(notFound);
}

/** A household route's resource: the path's household, visible to the actor or 404 (D7). */
function householdPath(
  routePermission: IdentityPermission,
): (request: ApiRequest) => Promise<AuthorizationResource> {
  return (request) =>
    visibleHousehold(
      request,
      pathId(request, 'householdId', 'household_id'),
      routePermission.permission,
      HOUSEHOLD_NOT_FOUND,
    );
}

function access(
  declared: IdentityPermission,
  resource?: RouteAccess['resource'],
  allowUnregistered = false,
  recentAuthentication = false,
): RouteAccess {
  return Object.freeze({
    permission: declared.permission,
    ...(resource === undefined ? {} : { resource }),
    ...(allowUnregistered ? { allowUnregistered: true } : {}),
    ...(recentAuthentication ? { recentAuthentication: true } : {}),
  });
}

type IdentityRouteInput = Omit<RouteInput, 'auth' | 'path' | 'handle'> & {
  readonly path: string;
  readonly handle: RouteHandler;
};

function route(input: IdentityRouteInput): RouteDefinition {
  return defineRoute({ ...input, auth: 'authenticated', path: `${API_PREFIX}${input.path}` });
}

/** The privileged role-assignment scope (D2): a market scope is the resource, platform scope none. */
function roleScopeResource(request: ApiRequest): AuthorizationResource | undefined {
  const body = request.body;
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return undefined;
  const scope = (body as Record<string, unknown>).scope;
  if (typeof scope !== 'object' || scope === null || Array.isArray(scope)) return undefined;
  const { type, id } = scope as Record<string, unknown>;
  return type === 'market' && typeof id === 'string' && UUID.test(id)
    ? { type: 'market', id }
    : undefined;
}

/** The privileged grant's property (D2: `property-access.grant` is bound to `property`). */
function grantedProperty(request: ApiRequest): AuthorizationResource {
  const body = request.body;
  const id =
    typeof body === 'object' && body !== null && !Array.isArray(body)
      ? (body as Record<string, unknown>).property_id
      : undefined;
  if (typeof id !== 'string' || !UUID.test(id)) throw requestInvalid(['property_id']);
  return { type: 'property', id };
}

/**
 * The routes of the plan's section 1.2.1, in its order. `application` is the composition-root
 * entry the bootstrap composed (D5); its commands run in `request.transaction`, its queries and
 * resource lookups on their own read transactions.
 */
export function identityRoutes(application: CustomerIdentityApplication): RouteDefinition[] {
  const { commands, queries, resources } = application;

  /**
   * The revoke route's resource (FIX-ID-002 D2, reading R-2): the household holding the grant.
   * Since FIX-ID-005 (D7) an unknown grant and a grant of a household the actor cannot see both
   * answer `IDENTITY_PROPERTY_ACCESS_GRANT_NOT_FOUND`, one body, so an unauthorised caller cannot
   * tell whether the grant exists (requirement, Failure Flows); a member who may see the household
   * but not revoke gets 403 from the pipeline.
   */
  const grantHolder = async (request: ApiRequest): Promise<AuthorizationResource> => {
    const holder = await resources.propertyAccessGrantHolder(
      pathId(request, 'grantId', 'property_access_grant_id'),
    );
    if (holder?.type !== 'household') throw new AppError(GRANT_NOT_FOUND);
    return visibleHousehold(request, holder.id, PROPERTY_ACCESS_REVOKE.permission, GRANT_NOT_FOUND);
  };

  return [
    route({
      method: 'POST',
      path: '/registrations',
      operationId: 'registerUser',
      idempotency: 'required',
      access: access(ACCOUNT_REGISTER, self, true),
      errors: [REQUEST_INVALID, ALREADY_MAPPED, USER_ERASED, STATE_INVALID, WRITE_REJECTED],
      handle: async (request) => {
        if (request.principal.kind !== 'authenticated') {
          throw new Error('registration was reached without a verified identity');
        }
        return answer(
          await commands.registerUser(transactionOf(request), {
            identity: request.principal.identity,
            // FIX-ENG-008 Part B (D-6): optional and opaque, a query parameter so that no client
            // has to send a body; a value of the wrong shape changes nothing about the sign-up
            referralReference: request.query.get('referral_reference') ?? undefined,
          }),
        );
      },
    }),
    route({
      method: 'GET',
      path: '/me',
      operationId: 'getCurrentUserContext',
      access: access(ACCOUNT_READ, self, true),
      errors: [STATE_INVALID],
      handle: async (request) => {
        if (request.principal.kind !== 'authenticated') {
          throw new Error('GET /me was reached without a verified identity');
        }
        return ok(await queries.getCurrentUserContext(request.principal.identity));
      },
    }),
    // FIX-HO-021 D7: the recent sign-in check a client passes before it changes a passkey. Passkeys
    // live at the identity provider, so this is the server's verdict on ADR-0014's 15-minute rule,
    // not an enforcement point; it changes nothing and reads nothing.
    route({
      method: 'GET',
      path: '/me/recent-sign-in',
      operationId: 'confirmRecentSignIn',
      access: access(ACCOUNT_READ, self, false, true),
      errors: [ACCOUNT_RESTRICTED],
      // an account whose address is not proven (or is suspended or closed) may not change a passkey:
      // a passkey added before verification would outlive it and let the one who added it in
      handle: (request) => {
        if (request.actor?.kind !== 'user' || request.actor.status !== 'ACTIVE') {
          throw new AppError(ACCOUNT_RESTRICTED);
        }
        return Promise.resolve(ok({ confirmed: true }));
      },
    }),
    route({
      method: 'GET',
      path: '/me/permissions',
      operationId: 'getPermissions',
      access: access(PERMISSION_LIST, self),
      handle: async (request) => ok(await queries.getPermissions(actingUser(request).userId)),
    }),
    route({
      method: 'GET',
      path: '/me/property-access',
      operationId: 'getPropertyAccess',
      access: access(PROPERTY_ACCESS_LIST, self),
      errors: [STATE_INVALID],
      handle: async (request) => ok(await queries.getPropertyAccess(actingUser(request).userId)),
    }),
    route({
      method: 'GET',
      path: '/me/consents',
      operationId: 'getEffectiveConsent',
      access: access(CONSENT_READ, self),
      errors: [STATE_INVALID],
      handle: async (request) => ok(await queries.getEffectiveConsent(actingUser(request).userId)),
    }),
    route({
      method: 'GET',
      path: '/me/consents/history',
      operationId: 'getConsentHistory',
      access: access(CONSENT_READ, self),
      errors: [STATE_INVALID],
      handle: async (request) => ok(await queries.getConsentHistory(actingUser(request).userId)),
    }),
    route({
      method: 'GET',
      path: '/me/voice-input-consent',
      operationId: 'getVoiceInputConsent',
      access: access(CONSENT_READ, self),
      errors: [STATE_INVALID],
      handle: async (request) => ok(await queries.getVoiceInputConsent(actingUser(request).userId)),
    }),
    route({
      method: 'POST',
      path: '/me/consents/:consentType/grant',
      operationId: 'grantConsent',
      body: 'json',
      idempotency: 'required',
      access: access(CONSENT_GRANT, self),
      errors: [
        ...COMMAND_ERRORS,
        TRANSITION_NOT_ALLOWED,
        CONSENT_NOT_OFFERED,
        CONSENT_WORDING_NOT_CURRENT,
      ],
      handle: async (request) =>
        answer(
          await commands.grantConsent(transactionOf(request), {
            actor: actingUser(request),
            consentType: request.params.consentType ?? '',
            body: request.body,
          }),
        ),
    }),
    route({
      method: 'POST',
      path: '/me/consents/:consentType/withdraw',
      operationId: 'withdrawConsent',
      body: 'json',
      idempotency: 'required',
      access: access(CONSENT_WITHDRAW, self),
      errors: [...COMMAND_ERRORS, TRANSITION_NOT_ALLOWED],
      handle: async (request) =>
        answer(
          await commands.withdrawConsent(transactionOf(request), {
            actor: actingUser(request),
            consentType: request.params.consentType ?? '',
            body: request.body,
          }),
        ),
    }),
    route({
      method: 'POST',
      path: '/me/terms-acceptances',
      operationId: 'acceptTerms',
      body: 'json',
      idempotency: 'required',
      access: access(TERMS_ACCEPT, self),
      errors: COMMAND_ERRORS,
      handle: async (request) =>
        answer(
          await commands.acceptTerms(transactionOf(request), {
            actor: actingUser(request),
            body: request.body,
          }),
        ),
    }),
    route({
      method: 'GET',
      path: '/me/communication-preferences',
      operationId: 'getCommunicationPreferences',
      access: access(COMMUNICATION_PREFERENCE_READ, self),
      errors: [USER_NOT_FOUND, STATE_INVALID],
      handle: async (request) =>
        ok(await queries.getCommunicationPreferences(actingUser(request).userId)),
    }),
    route({
      method: 'PUT',
      path: '/me/communication-preferences/:channel/:topic',
      operationId: 'updateCommunicationPreference',
      body: 'json',
      idempotency: 'required',
      access: access(COMMUNICATION_PREFERENCE_UPDATE, self),
      errors: [...COMMAND_ERRORS, MARKETING_CONSENT_REQUIRED],
      handle: async (request) =>
        answer(
          await commands.updateCommunicationPreference(transactionOf(request), {
            actor: actingUser(request),
            channel: request.params.channel ?? '',
            topic: request.params.topic ?? '',
            body: request.body,
          }),
        ),
    }),
    // FIX-ID-008 (plan D-6): the caller's own contact addresses. The read is the only answer that
    // carries an address; the set answers the state only, because its response is stored as the
    // idempotency record and must hold no copy of the address.
    route({
      method: 'GET',
      path: '/me/contact-addresses',
      operationId: 'getContactAddresses',
      access: access(CONTACT_ADDRESS_READ, self),
      errors: [STATE_INVALID],
      handle: async (request) => ok(await queries.getContactAddresses(actingUser(request).userId)),
    }),
    route({
      method: 'PUT',
      path: '/me/contact-addresses/:channel',
      operationId: 'setContactAddress',
      body: 'json',
      idempotency: 'required',
      access: access(CONTACT_ADDRESS_SET, self),
      errors: COMMAND_ERRORS,
      handle: async (request) =>
        answer(
          await commands.setContactAddress(transactionOf(request), {
            actor: actingUser(request),
            channel: request.params.channel ?? '',
            body: request.body,
          }),
        ),
    }),
    route({
      method: 'POST',
      path: '/me/close',
      operationId: 'closeOwnAccount',
      body: 'json',
      idempotency: 'required',
      concurrency: 'expected-version',
      // FIX-ID-006 AC-02 (ADR-0014 decision 2): closing one's own account needs a sign-in within 15 minutes
      access: access(ACCOUNT_CLOSE, self, false, true),
      errors: ACCOUNT_ERRORS,
      handle: async (request) =>
        answer(
          await commands.closeOwnAccount(transactionOf(request), {
            actor: actingUser(request),
            body: request.body,
          }),
        ),
    }),
    route({
      method: 'GET',
      path: '/me/deletion-request',
      operationId: 'getAccountDeletionStatus',
      access: access(ACCOUNT_DELETION_READ, self),
      errors: [STATE_INVALID],
      handle: async (request) =>
        ok(await queries.getAccountDeletionStatus(actingUser(request).userId)),
    }),
    // FIX-ID-006 Part A: asking for deletion needs a sign-in within 15 minutes (ADR-0014); cancelling
    // does not (it only withdraws the request)
    route({
      method: 'POST',
      path: '/me/deletion-request',
      operationId: 'requestAccountDeletion',
      idempotency: 'required',
      access: access(ACCOUNT_DELETION_REQUEST, self, false, true),
      errors: COMMAND_ERRORS,
      handle: async (request) =>
        answer(
          await commands.requestAccountDeletion(transactionOf(request), {
            actor: actingUser(request),
          }),
        ),
    }),
    route({
      method: 'POST',
      path: '/me/deletion-request/cancel',
      operationId: 'cancelAccountDeletion',
      idempotency: 'required',
      access: access(ACCOUNT_DELETION_CANCEL, self),
      errors: [...COMMAND_ERRORS, DELETION_REQUEST_NOT_FOUND, DELETION_REQUEST_NOT_CANCELLABLE],
      handle: async (request) =>
        answer(
          await commands.cancelAccountDeletion(transactionOf(request), {
            actor: actingUser(request),
          }),
        ),
    }),
    // FIX-ID-006 Part C (founder round 15): the privacy export. Asking for it and downloading it need a
    // sign-in within 15 minutes (ADR-0014, plan C5); the status read does not. The three keys are
    // own-context: a closed account holder may still ask for a copy of their data.
    route({
      method: 'GET',
      path: '/me/data-export',
      operationId: 'getPrivacyExportStatus',
      access: access(DATA_EXPORT_READ, self),
      errors: [STATE_INVALID],
      handle: async (request) =>
        ok(await queries.getPrivacyExportStatus(actingUser(request).userId)),
    }),
    route({
      method: 'POST',
      path: '/me/data-export',
      operationId: 'requestDataExport',
      idempotency: 'required',
      access: access(DATA_EXPORT_REQUEST, self, false, true),
      errors: [...COMMAND_ERRORS, EXPORT_UNAVAILABLE],
      handle: async (request) =>
        answer(
          await commands.requestDataExport(transactionOf(request), {
            actor: actingUser(request),
          }),
        ),
    }),
    // not idempotent on purpose: a stored idempotent response would keep the bearer link for 30 days
    route({
      method: 'POST',
      path: '/me/data-export/download-link',
      operationId: 'issueExportDownloadLink',
      access: access(DATA_EXPORT_DOWNLOAD, self, false, true),
      errors: [...COMMAND_ERRORS, EXPORT_UNAVAILABLE, EXPORT_NOT_FOUND],
      handle: async (request) =>
        ok(await queries.issueExportDownloadLink(actingUser(request).userId)),
    }),
    route({
      method: 'POST',
      path: '/households',
      operationId: 'createHousehold',
      idempotency: 'required',
      access: access(HOUSEHOLD_CREATE, self),
      errors: COMMAND_ERRORS,
      handle: async (request) =>
        answer(
          await commands.createHousehold(transactionOf(request), { actor: actingUser(request) }),
        ),
    }),
    route({
      method: 'GET',
      path: '/households/:householdId',
      operationId: 'getHousehold',
      access: access(HOUSEHOLD_READ, householdPath(HOUSEHOLD_READ)),
      errors: [REQUEST_INVALID, HOUSEHOLD_NOT_FOUND, STATE_INVALID],
      handle: async (request) =>
        ok(await queries.getHousehold(pathId(request, 'householdId', 'household_id'))),
    }),
    route({
      method: 'GET',
      path: '/households/:householdId/members',
      operationId: 'listHouseholdMembers',
      access: access(HOUSEHOLD_MEMBER_LIST, householdPath(HOUSEHOLD_MEMBER_LIST)),
      errors: [REQUEST_INVALID, HOUSEHOLD_NOT_FOUND, STATE_INVALID],
      handle: async (request) =>
        ok(await queries.listHouseholdMembers(pathId(request, 'householdId', 'household_id'))),
    }),
    route({
      method: 'POST',
      path: '/households/:householdId/members/invitations',
      operationId: 'inviteHouseholdMember',
      body: 'json',
      idempotency: 'required',
      access: access(HOUSEHOLD_INVITE, householdPath(HOUSEHOLD_INVITE)),
      errors: [REQUEST_INVALID, HOUSEHOLD_NOT_FOUND, INVITATIONS_UNAVAILABLE],
      handle: async (request) =>
        answer(
          await commands.inviteHouseholdMember(transactionOf(request), {
            actor: actingUser(request),
            householdId: pathId(request, 'householdId', 'household_id'),
            body: request.body,
          }),
        ),
    }),
    route({
      method: 'POST',
      path: '/household-invitations/:invitationId/accept',
      operationId: 'acceptHouseholdInvitation',
      idempotency: 'required',
      access: access(HOUSEHOLD_INVITATION_ACCEPT, (request) => {
        pathId(request, 'invitationId', 'household_invitation_id');
        return self(request);
      }),
      errors: [REQUEST_INVALID, INVITATIONS_UNAVAILABLE],
      handle: async (request) =>
        answer(
          await commands.acceptHouseholdInvitation(transactionOf(request), {
            actor: actingUser(request),
            invitationId: pathId(request, 'invitationId', 'household_invitation_id'),
          }),
        ),
    }),
    route({
      method: 'POST',
      path: '/property-access-grants/:grantId/revoke',
      operationId: 'revokePropertyAccess',
      idempotency: 'required',
      access: access(PROPERTY_ACCESS_REVOKE, grantHolder),
      errors: [...COMMAND_ERRORS, GRANT_NOT_FOUND, TRANSITION_NOT_ALLOWED],
      handle: async (request) =>
        answer(
          await commands.revokePropertyAccess(transactionOf(request), {
            actor: actingUser(request),
            grantId: pathId(request, 'grantId', 'property_access_grant_id'),
          }),
        ),
    }),
    route({
      method: 'POST',
      path: '/manage/property-access-grants',
      operationId: 'grantPropertyAccess',
      body: 'json',
      idempotency: 'required',
      access: staffAccess(access(PROPERTY_ACCESS_GRANT, grantedProperty)),
      errors: [...COMMAND_ERRORS, HOUSEHOLD_NOT_FOUND, TRANSITION_NOT_ALLOWED],
      handle: async (request) =>
        answer(
          await commands.grantPropertyAccess(transactionOf(request), {
            actor: actingUser(request),
            body: request.body,
          }),
        ),
    }),
    ...(
      [
        // the founder's power actions need a recent sign-in (OD-HO-001-04 item 6: reinstating
        // users, account closure; round 8 of 2026-11-08 added suspension and role revocation, H-S2)
        ['suspend', 'suspendUser', USER_SUSPEND, commands.suspendUser, true],
        ['reinstate', 'reinstateUser', USER_REINSTATE, commands.reinstateUser, true],
        ['close', 'closeUserAccount', USER_CLOSE, commands.closeUserAccount, true],
      ] as const
    ).map(([verb, operationId, permission, command, powerAction]) =>
      route({
        method: 'POST',
        path: `/manage/users/:userId/${verb}`,
        operationId,
        body: 'json',
        idempotency: 'required',
        concurrency: 'expected-version',
        access: staffAccess(access(permission, pathResource('user', 'userId', 'user_id')), {
          powerAction,
        }),
        errors: [...ACCOUNT_ERRORS, REASON_REQUIRED],
        handle: async (request: ApiRequest) =>
          answer(
            await command(transactionOf(request), {
              actor: actingUser(request),
              userId: pathId(request, 'userId', 'user_id'),
              body: request.body,
            }),
          ),
      }),
    ),
    route({
      method: 'POST',
      path: '/manage/users/:userId/role-assignments',
      operationId: 'assignRole',
      body: 'json',
      idempotency: 'required',
      access: staffAccess(
        access(ROLE_ASSIGN, (request) => {
          pathId(request, 'userId', 'user_id');
          return roleScopeResource(request);
        }),
        { powerAction: true }, // OD-HO-001-04 item 6: assigning roles
      ),
      errors: [
        ...COMMAND_ERRORS,
        REASON_REQUIRED,
        ROLE_NOT_FOUND,
        ROLE_SCOPE_NOT_ALLOWED,
        TRANSITION_NOT_ALLOWED,
        SECOND_PERSON_REQUIRED,
      ],
      handle: async (request) =>
        answer(
          await commands.assignRole(transactionOf(request), {
            actor: actingUser(request),
            userId: pathId(request, 'userId', 'user_id'),
            body: request.body,
          }),
        ),
    }),
    route({
      method: 'POST',
      path: '/manage/role-assignments/:assignmentId/revoke',
      operationId: 'revokeRole',
      body: 'json',
      idempotency: 'required',
      access: staffAccess(
        access(ROLE_REVOKE, (request) => {
          pathId(request, 'assignmentId', 'role_assignment_id');
          return undefined;
        }),
        // founder round 8 (2026-11-08): revoking a role is a power action (H-S2)
        { powerAction: true },
      ),
      errors: [...COMMAND_ERRORS, REASON_REQUIRED, TRANSITION_NOT_ALLOWED, SECOND_PERSON_REQUIRED],
      handle: async (request) =>
        answer(
          await commands.revokeRole(transactionOf(request), {
            actor: actingUser(request),
            assignmentId: pathId(request, 'assignmentId', 'role_assignment_id'),
            body: request.body,
          }),
        ),
    }),
    // FIX-ID-009 D-6 to D-9 (OD-W8-06 A): the staff administration reads, each audited in its own
    // transaction; identifiers, status and assignments only, an address only through the reveal.
    // None is idempotent: a stored response would keep what it read for 30 days
    route({
      method: 'GET',
      path: '/manage/users',
      operationId: 'listUsers',
      access: staffAccess(access(USER_READ)),
      errors: STAFF_READ_ERRORS,
      handle: async (request) =>
        ok(
          await queries.listUsers({
            actor: actingUser(request),
            status: request.query.get('status'),
            role_key: request.query.get('role_key'),
            after: request.query.get('after'),
            limit: request.query.get('limit'),
          }),
        ),
    }),
    route({
      method: 'GET',
      path: '/manage/users/:userId',
      operationId: 'getUser',
      access: staffAccess(
        access(USER_READ, (request) => {
          pathId(request, 'userId', 'user_id');
          return undefined;
        }),
      ),
      errors: STAFF_READ_ERRORS,
      handle: async (request) =>
        ok(
          await queries.getUser({
            actor: actingUser(request),
            userId: pathId(request, 'userId', 'user_id'),
          }),
        ),
    }),
    // POST so the address is never in a URL or a request log line
    route({
      method: 'POST',
      path: '/manage/user-lookups/email',
      operationId: 'findUsersByEmail',
      body: 'json',
      access: staffAccess(access(USER_FIND_BY_EMAIL)),
      errors: STAFF_READ_ERRORS,
      handle: async (request) =>
        ok(await queries.findUsersByEmail({ actor: actingUser(request), body: request.body })),
    }),
    route({
      method: 'POST',
      path: '/manage/users/:userId/contact-details/reveal',
      operationId: 'revealUserContactDetails',
      body: 'json',
      // founder round 33 (OD-ID-009-02 point 2): the reveal is a power action (a sign-in within 15
      // minutes, the same rule and error as the others) and takes a reason, kept in the audit row only
      access: staffAccess(
        access(USER_CONTACT_REVEAL, (request) => {
          pathId(request, 'userId', 'user_id');
          return undefined;
        }),
        { powerAction: true },
      ),
      errors: [...STAFF_READ_ERRORS, REASON_REQUIRED],
      handle: async (request) =>
        ok(
          await queries.revealUserContactDetails({
            actor: actingUser(request),
            userId: pathId(request, 'userId', 'user_id'),
            body: request.body,
          }),
        ),
    }),
    route({
      method: 'GET',
      path: '/manage/role-assignments',
      operationId: 'listRoleAssignments',
      access: staffAccess(access(ROLE_ASSIGNMENT_READ)),
      errors: STAFF_READ_ERRORS,
      handle: async (request) =>
        ok(
          await queries.listRoleAssignments({
            actor: actingUser(request),
            user_id: request.query.get('user_id'),
            role_key: request.query.get('role_key'),
            include_revoked: request.query.get('include_revoked'),
            after: request.query.get('after'),
            limit: request.query.get('limit'),
          }),
        ),
    }),
    // FIX-MGMT-012 D-2: the role catalog, so that a screen offers only the roles the server lists
    route({
      method: 'GET',
      path: '/manage/roles',
      operationId: 'listRoles',
      access: staffAccess(access(ROLE_ASSIGNMENT_READ)),
      errors: ROLE_CATALOG_ERRORS,
      handle: async (request) => ok(await queries.listRoles({ actor: actingUser(request) })),
    }),
    route({
      method: 'GET',
      path: '/manage/role-change-requests',
      operationId: 'listRoleChangeRequests',
      access: staffAccess(access(ROLE_ASSIGNMENT_READ)),
      errors: STAFF_READ_ERRORS,
      handle: async (request) =>
        ok(
          await queries.listRoleChangeRequests({
            actor: actingUser(request),
            status: request.query.get('status'),
            after: request.query.get('after'),
            limit: request.query.get('limit'),
          }),
        ),
    }),
    // FIX-ID-009 D-10 to D-14 (OD-W8-04 B): a staff role change is proposed by one person and applied
    // by another; proposing and approving change who holds staff authority, so both are power
    // actions (OD-W8-24 A; OD-HO-001-04 item 6, assigning roles); a decline changes nothing
    route({
      method: 'POST',
      path: '/manage/role-change-requests',
      operationId: 'proposeRoleChange',
      body: 'json',
      idempotency: 'required',
      access: staffAccess(access(ROLE_CHANGE_PROPOSE), { powerAction: true }),
      errors: [
        ...COMMAND_ERRORS,
        REASON_REQUIRED,
        ROLE_NOT_FOUND,
        TRANSITION_NOT_ALLOWED,
        ROLE_CHANGE_ALREADY_PROPOSED,
      ],
      handle: async (request) =>
        answer(
          await commands.proposeRoleChange(transactionOf(request), {
            actor: actingUser(request),
            body: request.body,
          }),
        ),
    }),
    route({
      method: 'POST',
      path: '/manage/role-change-requests/:requestId/approve',
      operationId: 'approveRoleChange',
      body: 'json',
      idempotency: 'required',
      access: staffAccess(
        access(ROLE_CHANGE_DECIDE, (request) => {
          pathId(request, 'requestId', 'role_change_request_id');
          return undefined;
        }),
        { powerAction: true },
      ),
      errors: [
        ...COMMAND_ERRORS,
        REASON_REQUIRED,
        TRANSITION_NOT_ALLOWED,
        ROLE_SCOPE_NOT_ALLOWED,
        SECOND_PERSON_REQUIRED,
        ROLE_CHANGE_REQUEST_NOT_FOUND,
        ROLE_CHANGE_PROPOSER_INELIGIBLE,
        LAST_ROLE_CHANGE_DECIDER,
      ],
      handle: async (request) =>
        answer(
          await commands.approveRoleChange(transactionOf(request), {
            actor: actingUser(request),
            requestId: pathId(request, 'requestId', 'role_change_request_id'),
            body: request.body,
          }),
        ),
    }),
    route({
      method: 'POST',
      path: '/manage/role-change-requests/:requestId/decline',
      operationId: 'declineRoleChange',
      body: 'json',
      idempotency: 'required',
      access: staffAccess(
        access(ROLE_CHANGE_DECIDE, (request) => {
          pathId(request, 'requestId', 'role_change_request_id');
          return undefined;
        }),
      ),
      errors: [
        ...COMMAND_ERRORS,
        REASON_REQUIRED,
        TRANSITION_NOT_ALLOWED,
        ROLE_CHANGE_REQUEST_NOT_FOUND,
        SECOND_PERSON_REQUIRED,
      ],
      handle: async (request) =>
        answer(
          await commands.declineRoleChange(transactionOf(request), {
            actor: actingUser(request),
            requestId: pathId(request, 'requestId', 'role_change_request_id'),
            body: request.body,
          }),
        ),
    }),
  ];
}
