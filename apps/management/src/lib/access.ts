import { type ApiResult, classifyFailure } from '@fixora/api-client';

/**
 * Who may enter the Management shell (FIX-MGMT-001 D2, D3; the FIX-OPSW-001 pattern, copied under
 * OD-W8-28 until FIX-SEC-005 extracts the shared staff shell). The server decides: the client reads
 * `GET /api/v1/me` (current data, no cache) and shows or withholds the shell. This module holds no
 * role name and grants nothing; every Management call made by a later requirement is authorised
 * again by the server (ADR-0012 R19: the permission list is for navigation, never authority).
 */

/**
 * The permission whose presence in the server's list admits a person to the shell (FIX-MGMT-001
 * D2). Management has no key of its own (gap G-MGMT-001-1), and the gate must admit
 * `platform_admin` only (OD-0012-3 answered "not now", founder round 23). This key is held by that
 * role alone, by no household role, and is not among the operations agent's powers (OD-W8-03 B: no
 * policy action). A contract test ties all three to the seed, so a seed change that widens it fails
 * there. Changing this is one edit here when an owning requirement seeds a Management key.
 */
export const MANAGEMENT_ENTRY_PERMISSION = 'policy-version.read';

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
 * M-2; FIX-MGMT-001 D8): the server or the network could not answer, which says nothing about the person. Every other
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
      /** The server's id of the signed-in user (presentation only; the server decides). */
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
  if (!permissions.includes(MANAGEMENT_ENTRY_PERMISSION)) {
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
 * The server code for a sign-in older than the recent-sign-in window of a power action (ADR-0014
 * decision 2; `confirmRecentSignIn`). FIX-MGMT-001 D10: the person signs in again in place.
 */
export const RECENT_SIGN_IN_CODE = 'AUTH_RECENT_SIGN_IN_REQUIRED';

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

/** One navigation entry and the permission that shows it. Each later Management row adds its own. */
export interface NavEntry {
  readonly label: string;
  readonly path: string;
  readonly permission: string;
}

export const NAVIGATION: readonly NavEntry[] = Object.freeze([
  Object.freeze({
    label: 'Management home',
    path: '/manage',
    permission: MANAGEMENT_ENTRY_PERMISSION,
  }),
]);

/** The entries the server's permission list shows. Presentation only. */
export function navigationFor(permissions: readonly string[]): readonly NavEntry[] {
  return NAVIGATION.filter((entry) => permissions.includes(entry.permission));
}
