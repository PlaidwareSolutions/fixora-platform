import { isRecord } from '@fixora/shared-types';

import type { PermissionDefinition } from './permission.js';
import type { AuthenticatedPrincipal } from './principal.js';

/**
 * Implementation safety bounds for a resource reference, not policy: no source fixes a grammar
 * for a resource type or identifier.
 */
export const MAX_RESOURCE_TYPE_LENGTH = 64;
export const MAX_RESOURCE_ID_LENGTH = 256;

/** A resource type: lowercase letters, digits, `_` and `-`, starting with a letter. */
const RESOURCE_TYPE = /^[a-z][a-z0-9_-]*$/;

const CONTROL_CHARACTER = /\p{Cc}/u;

/**
 * What an action targets, so that an `Authorizer` implementation can check the actor's
 * relationship to it (Day-4 Target Architecture section 34.2). Possession of an identifier grants
 * nothing (Customer & Identity specification section 6): the primitive passes the reference on and
 * never infers access from it.
 */
export interface AuthorizationResource {
  readonly type: string;
  readonly id: string;
}

/**
 * Reads a resource reference into a frozen copy carrying the two fields only, or `undefined` when
 * the value is not one. Never throws.
 */
export function readResource(value: unknown): AuthorizationResource | undefined {
  try {
    if (!isRecord(value)) return undefined;
    const type: unknown = value.type;
    const id: unknown = value.id;
    if (
      typeof type !== 'string' ||
      type.length > MAX_RESOURCE_TYPE_LENGTH ||
      !RESOURCE_TYPE.test(type) ||
      typeof id !== 'string' ||
      id.trim() === '' ||
      id.length > MAX_RESOURCE_ID_LENGTH ||
      CONTROL_CHARACTER.test(id)
    ) {
      return undefined;
    }
    return Object.freeze({ type, id });
  } catch {
    return undefined;
  }
}

/**
 * Why a caller asks, when it is not the route's own decision (FIX-ID-005 review R2): `visibility`
 * marks a probe of the 404 rule (may the caller see this resource at all?). It is an
 * observability hint only: an implementation decides exactly as it would without it and may only
 * record the probe apart from the real decisions, so probes never mask a matrix regression.
 */
export type AuthorizationPurpose = 'visibility';

export function isAuthorizationPurpose(value: unknown): value is AuthorizationPurpose {
  return value === 'visibility';
}

/** What an `Authorizer` is asked: may this authenticated principal use this permission, on this resource if given? */
export interface AuthorizationRequest {
  readonly principal: AuthenticatedPrincipal;
  readonly permission: PermissionDefinition;
  readonly resource?: AuthorizationResource;
  /** Present only for a probe (`visibility`); never changes the decision. */
  readonly purpose?: AuthorizationPurpose;
}

/**
 * The closed answer of an `Authorizer`: allow or deny, nothing else. Operational failure is not a
 * decision: an implementation that cannot reach or trust its data throws, and `authorize` fails
 * closed.
 */
export type AuthorizationDecision = { readonly kind: 'allow' } | { readonly kind: 'deny' };

const ALLOW: AuthorizationDecision = Object.freeze({ kind: 'allow' });
const DENY: AuthorizationDecision = Object.freeze({ kind: 'deny' });

/**
 * Reads a value an `Authorizer` returned as a decision, or `undefined` when it is not exactly one:
 * a plain object whose only own key is `kind`, with the value `allow` or `deny`, read once. A
 * fresh frozen decision is returned, so nothing else the implementation attached survives. Never
 * throws: a hostile value counts as "not a decision".
 */
export function readDecision(value: unknown): AuthorizationDecision | undefined {
  try {
    if (!isRecord(value)) return undefined;
    const keys = Object.keys(value);
    if (keys.length !== 1 || keys[0] !== 'kind') return undefined;
    const kind: unknown = value.kind;
    if (kind === 'allow') return ALLOW;
    if (kind === 'deny') return DENY;
    return undefined;
  } catch {
    return undefined;
  }
}

/** True when `value` is exactly one of the two decisions (see `readDecision`). */
export function isAuthorizationDecision(value: unknown): value is AuthorizationDecision {
  return readDecision(value) !== undefined;
}

/**
 * The authorisation port (FIX-PLAT-005). Fixora owns business authorisation (Architecture
 * Constitution section 20.1) and its data, roles, permissions, memberships and access grants,
 * belongs to the Customer & Identity domain, which implements this port with its foundation work
 * (FIX-ID-001); a platform package never imports a domain, so the data arrives only through an
 * implementation the process bootstrap composes and injects. There is no registry, default
 * instance or discovery here.
 *
 * Contract for an implementation: `name` labels it in diagnostics; `decide` answers from current,
 * authoritative, server-side data only, never from anything the client sent, and **throws** on any
 * operational failure. It must never allow by default.
 */
export interface Authorizer {
  readonly name: string;
  decide(request: AuthorizationRequest): Promise<AuthorizationDecision>;
}

/**
 * The deny-by-default authoriser: denies every request. The safe composition for a deployable
 * before an `Authorizer` implementation exists, so a process that has none denies rather than
 * allows.
 */
export const DENY_ALL_AUTHORIZER: Authorizer = Object.freeze({
  name: 'deny-all',
  decide: () => Promise.resolve(DENY),
});
