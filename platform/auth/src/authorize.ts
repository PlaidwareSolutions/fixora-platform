import { AppError, isAppError } from '@fixora/platform-errors';
import { isRecord } from '@fixora/shared-types';

import { AUTH_AUTHORIZER_UNAVAILABLE, AUTH_FORBIDDEN } from './authorization-errors.js';
import {
  type AllowingGrant,
  type AuthorizationPurpose,
  type AuthorizationRequest,
  type AuthorizationResource,
  type Authorizer,
  isAuthorizationPurpose,
  readDecision,
  readOrganizationId,
  readResource,
} from './authorizer.js';
import { AUTH_REQUIRED } from './errors.js';
import { readAuthenticationFacts } from './provider.js';
import { type PermissionDefinition, isPermissionDefinition } from './permission.js';
import {
  type AuthenticatedPrincipal,
  type Principal,
  authenticatedPrincipal,
  isPrincipal,
  isProviderName,
} from './principal.js';

export interface AuthorizeInput {
  /** The authentication context `authenticate` produced for the request. */
  readonly principal: Principal;
  /** The declared permission the action needs. */
  readonly permission: PermissionDefinition;
  /** What the action targets, when it targets something specific. */
  readonly resource?: AuthorizationResource;
  /**
   * The organization the route resolved from the owning domain's facade (ADR-0012 R9 amendment of
   * 2026-11-07); omit it when the route has none or the owner did not confirm it. Never taken from
   * a client value that was not confirmed.
   */
  readonly organizationId?: string;
  /** `visibility` for a 404-rule probe (FIX-ID-005 review R2); omitted for the route's own decision. */
  readonly purpose?: AuthorizationPurpose;
}

export interface AuthorizeDependencies {
  /** The one authoriser the process bootstrap composed; `DENY_ALL_AUTHORIZER` until one exists. */
  readonly authorizer: Authorizer;
}

/**
 * The result of a successful authorisation: who was allowed which permission, on which resource.
 * Frozen. It is the "authority" an audit record of the action can name (Architecture Constitution
 * sections 12.5 and 21; persisted by FIX-SEC-003, not here). It is not a durable grant: it holds
 * for the call that produced it, and a replay or a later request authorises again.
 */
export interface AuthorizedAction {
  readonly principal: AuthenticatedPrincipal;
  readonly permission: PermissionDefinition;
  readonly resource?: AuthorizationResource;
  readonly organizationId?: string;
  /** The grant that allowed it, when the authoriser named one (ADR-0012 note of 2026-11-09). */
  readonly allowedBy?: AllowingGrant;
}

/** A JavaScript identifier-like class name, or the plain type; never a message or a value. */
const SAFE_NAME = /^[A-Za-z_$][\w$]{0,63}$/;

function describeThrown(value: unknown): string {
  try {
    if (value instanceof Error && SAFE_NAME.test(value.name)) return value.name;
  } catch {
    // a hostile value whose prototype inspection throws is described by its type alone
  }
  return typeof value;
}

/**
 * The controlled failure path for an authoriser fault. What the authoriser threw or returned is
 * deliberately not carried on the error; what remains is the authoriser's label and the class
 * name of what was thrown.
 */
function authorizerUnavailable(authorizer: Authorizer, reason: string): AppError {
  return new AppError(AUTH_AUTHORIZER_UNAVAILABLE, {
    cause: new Error(`authorizer "${authorizer.name}" ${reason}`),
  });
}

/** Runtime guard for a JavaScript caller or an unsafe cast; a TypeScript caller is checked by the type. */
function isAuthorizer(value: unknown): value is Authorizer {
  return isRecord(value) && isProviderName(value.name) && typeof value.decide === 'function';
}

/**
 * Deny-by-default, server-side authorisation (FIX-PLAT-005). Resolves **only** when the composed
 * authoriser explicitly allows; every other path throws before the caller receives an
 * `AuthorizedAction`:
 *
 * - an invalid principal, an undeclared permission, an invalid resource or an invalid authoriser
 *   -> `TypeError` (a programming error), before anything is consulted;
 * - an anonymous principal -> `AUTH_REQUIRED` (401), without consulting the authoriser; public
 *   routes do not call this function;
 * - the authoriser throws an `AppError` -> that error unchanged (already a classified failure,
 *   never success);
 * - the authoriser throws anything else, or returns anything that is not exactly a decision ->
 *   `AUTH_AUTHORIZER_UNAVAILABLE` (503, retryable);
 * - `deny` -> `AUTH_FORBIDDEN` (403);
 * - `allow` -> a frozen `AuthorizedAction`.
 *
 * The caller awaits this before loading an aggregate, opening a transaction or performing any
 * effect (Customer & Identity specification section 7: authenticate, authorise, load, ...,
 * evaluate policy). The function itself performs and controls no mutation, and nothing here can
 * guarantee that a handler calls it: that is the handler composition of FIX-API-001. Stateless:
 * nothing is cached, so a revocation applies on the next call. Nothing is logged; no error carries
 * the permission, the resource or the principal.
 */
export async function authorize(
  input: AuthorizeInput,
  deps: AuthorizeDependencies,
): Promise<AuthorizedAction> {
  if (!isRecord(input)) throw new TypeError('authorize: input must be an object');
  if (!isRecord(deps)) throw new TypeError('authorize: deps must be an object');
  const authorizer: unknown = deps.authorizer;
  if (!isAuthorizer(authorizer)) {
    throw new TypeError(
      'authorize: deps.authorizer must be an Authorizer with a valid name and a decide function',
    );
  }
  const principal: unknown = input.principal;
  if (!isPrincipal(principal))
    throw new TypeError('authorize: input.principal must be a Principal');
  const permission: unknown = input.permission;
  if (!isPermissionDefinition(permission)) {
    throw new TypeError(
      'authorize: input.permission must be a permission declared with definePermission',
    );
  }
  const rawResource: unknown = input.resource;
  let resource: AuthorizationResource | undefined;
  if (rawResource !== undefined) {
    resource = readResource(rawResource);
    if (resource === undefined) {
      throw new TypeError(
        'authorize: input.resource must be { type, id } with a lowercase type and a non-blank id within the bounds',
      );
    }
  }

  const rawOrganization: unknown = input.organizationId;
  let organizationId: string | undefined;
  if (rawOrganization !== undefined) {
    organizationId = readOrganizationId(rawOrganization);
    if (organizationId === undefined) {
      throw new TypeError(
        'authorize: input.organizationId must be a non-blank string within the bounds, or omitted',
      );
    }
  }

  const purpose: unknown = input.purpose;
  if (purpose !== undefined && !isAuthorizationPurpose(purpose)) {
    throw new TypeError('authorize: input.purpose must be omitted or "visibility"');
  }

  if (principal.kind === 'anonymous') throw new AppError(AUTH_REQUIRED);
  // the provider's authentication facts travel with the request (ADR-0014 note of 2026-11-09): the
  // staff strength rule reads them from the request an authoriser decided, whoever called `authorize`
  const authenticated = authenticatedPrincipal(
    principal.identity,
    readAuthenticationFacts(principal.authentication),
  );
  const request: AuthorizationRequest = Object.freeze({
    principal: authenticated,
    permission,
    ...(resource === undefined ? {} : { resource }),
    ...(organizationId === undefined ? {} : { organizationId }),
    ...(purpose === undefined ? {} : { purpose }),
  });

  let returned: unknown;
  try {
    returned = await authorizer.decide(request);
  } catch (thrown) {
    if (isAppError(thrown)) throw thrown;
    throw authorizerUnavailable(
      authorizer,
      `threw ${describeThrown(thrown)} while deciding a request`,
    );
  }
  const decision = readDecision(returned);
  if (decision === undefined) {
    throw authorizerUnavailable(
      authorizer,
      'returned a value that is not an authorization decision',
    );
  }
  if (decision.kind === 'deny') throw new AppError(AUTH_FORBIDDEN);
  const allowedBy = decision.allowedBy;
  if (purpose === undefined && allowedBy === undefined) return request;
  // the purpose hint is not part of the authority an audit record names; the grant is
  return Object.freeze({
    principal: authenticated,
    permission,
    ...(resource === undefined ? {} : { resource }),
    ...(organizationId === undefined ? {} : { organizationId }),
    ...(allowedBy === undefined ? {} : { allowedBy }),
  });
}
