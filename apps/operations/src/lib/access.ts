import { type ApiResult, classifyFailure } from '@fixora/api-client';

/**
 * Who may enter the Operations shell (FIX-OPSW-001 D3 to D5). The server decides: the client reads
 * `GET /api/v1/me` (current data, no cache) and shows or withholds the shell. This module holds no
 * role name and grants nothing; every Operations call made by a later requirement is authorised
 * again by the server (ADR-0012 R19: the permission list is for navigation, never authority).
 */

/**
 * The permission whose presence in the server's list admits a person to the shell. Operations has
 * no key of its own yet; the reviewer key of the permission seed (migration 0024, FIX-DIAG-002;
 * ADR-0012 R12: a reviewer is a staff role in Wave 2) is the only Operations-facing key that exists
 * and the one the first Operations screen will itself require. Widening this is one edit here when
 * an owning requirement seeds a broader key. A contract test ties it to the seed.
 */
export const OPERATIONS_ENTRY_PERMISSION = 'diagnostic.review.read';

/** Why access is not granted, each with its own screen. */
export type DenialState =
  | 'forbidden'
  | 'not_registered'
  | 'account_restricted'
  | 'second_factor_required'
  | 'session_expired'
  | 'unavailable'
  | 'offline'
  | 'timeout'
  | 'rate_limited'
  | 'unexpected';

/**
 * The failures of the access re-ask that leave the last grant in place (FIX-OPSW-005 D8, hand-off
 * M-2): the server or the network could not answer, which says nothing about the person. Every other
 * denial replaces the grant.
 */
export type KeptDenial = 'unavailable' | 'timeout' | 'offline';
export const KEPT_DENIALS: ReadonlySet<DenialState> = new Set<DenialState>([
  'unavailable',
  'timeout',
  'offline',
]);

export type AccessState =
  | { readonly phase: 'checking' }
  | {
      readonly phase: 'granted';
      readonly permissions: readonly string[];
      /** The server's id of the signed-in user, for knowing which review is "mine" (presentation). */
      readonly userId?: string;
      /** Set when the last re-ask could not be answered and the previous grant was kept. */
      readonly degraded?: KeptDenial;
    }
  | { readonly phase: 'denied'; readonly state: DenialState; readonly reference?: string };

/**
 * The access state after a new answer. Pure: the previous grant is kept, marked degraded, when the
 * new answer is a failure of the server or network (and only then); every other answer replaces it,
 * so a revoked permission or a refused account removes the shell at once.
 */
export function nextAccess(previous: AccessState | undefined, answer: AccessState): AccessState {
  if (
    previous?.phase === 'granted' &&
    answer.phase === 'denied' &&
    KEPT_DENIALS.has(answer.state)
  ) {
    return Object.freeze({ ...previous, degraded: answer.state as KeptDenial });
  }
  return answer;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The decision from the server's answer. Deny by default: only a registered, `ACTIVE` account that
 * holds the entry permission is granted; a malformed answer is `unexpected`, never a grant.
 */
export function decideContext(data: unknown): AccessState {
  if (!isRecord(data) || typeof data.registered !== 'boolean') {
    return { phase: 'denied', state: 'unexpected' };
  }
  if (!data.registered) return { phase: 'denied', state: 'not_registered' };
  if (data.account_status !== 'ACTIVE') {
    return {
      phase: 'denied',
      state: typeof data.account_status === 'string' ? 'account_restricted' : 'unexpected',
    };
  }
  const permissions = data.permissions;
  if (!Array.isArray(permissions) || !permissions.every((p) => typeof p === 'string')) {
    return { phase: 'denied', state: 'unexpected' };
  }
  if (!permissions.includes(OPERATIONS_ENTRY_PERMISSION)) {
    return { phase: 'denied', state: 'forbidden' };
  }
  return {
    phase: 'granted',
    permissions: Object.freeze([...permissions]),
    ...(typeof data.user_id === 'string' ? { userId: data.user_id } : {}),
  };
}

const DENIAL_BY_CLIENT_STATE: Readonly<Record<string, DenialState>> = Object.freeze({
  session_expired: 'session_expired',
  forbidden: 'forbidden',
  not_registered: 'not_registered',
  account_restricted: 'account_restricted',
  unavailable: 'unavailable',
  provider_unavailable: 'unavailable',
  offline: 'offline',
  timeout: 'timeout',
  rate_limited: 'rate_limited',
});

/** The server code for a missing second factor (ADR-0014 decision 3). */
export const MULTI_FACTOR_CODE = 'AUTH_MULTI_FACTOR_REQUIRED';

/**
 * The server code for a staff session past its 8 hours (ADR-0014 amendment of 2026-11-07,
 * FIX-SEC-004). Signing in again cures it only with a new session, so the app signs out first
 * (`session-limit.ts`); renewing the same session would not.
 */
export const SESSION_TOO_OLD_CODE = 'AUTH_SESSION_TOO_OLD';

/**
 * The access state of one API answer. The shared classification maps the missing-second-factor code
 * to "session expired", which would send the person round a sign-in loop; here it is its own state
 * (D5). A client state this app does not map is `unexpected`.
 */
export function accessFromResult(result: ApiResult<unknown>): AccessState {
  if (result.ok) return decideContext(result.data);
  const { failure } = result;
  if (failure.kind === 'api' && failure.code === MULTI_FACTOR_CODE) {
    return { phase: 'denied', state: 'second_factor_required', reference: failure.correlationId };
  }
  if (failure.kind === 'api' && failure.code === SESSION_TOO_OLD_CODE) {
    // the app signs out on this code (session-limit.ts); until it has, the session has ended
    return { phase: 'denied', state: 'session_expired', reference: failure.correlationId };
  }
  const state = DENIAL_BY_CLIENT_STATE[classifyFailure(failure)] ?? 'unexpected';
  return { phase: 'denied', state, reference: failure.correlationId };
}

/** One navigation entry and the permission that shows it. Wave 2 has the home and the AI review queue. */
export interface NavEntry {
  readonly label: string;
  readonly path: string;
  readonly permission: string;
}

export const NAVIGATION: readonly NavEntry[] = Object.freeze([
  Object.freeze({
    label: 'Operations home',
    path: '/ops',
    permission: OPERATIONS_ENTRY_PERMISSION,
  }),
  Object.freeze({
    label: 'AI review',
    path: '/ops/ai-review',
    permission: OPERATIONS_ENTRY_PERMISSION,
  }),
]);

/** The entries the server's permission list shows. Presentation only. */
export function navigationFor(permissions: readonly string[]): readonly NavEntry[] {
  return NAVIGATION.filter((entry) => permissions.includes(entry.permission));
}
