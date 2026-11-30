import { type ApiResult, classifyFailure } from '@fixora/api-client';

/**
 * Who may enter a staff shell (FIX-OPSW-001 D3 to D5; FIX-MGMT-001 D2, D3; shared by both staff apps
 * since FIX-SEC-005 Part 2b). The server decides: the client reads the server's own answer
 * (`getCurrentUserContext`) and admits only a registered, `ACTIVE` account whose permission list holds
 * the application's entry permission, which each application passes in. It holds no role name and
 * grants nothing; every later call is authorised by the server again.
 */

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

/**
 * The key or keys whose presence admits a person or shows an entry: one key, or a list of which any
 * one is enough (the Operations entry rule of founder round 32). An empty list admits nobody.
 */
export type EntryPermission = string | readonly string[];

/** Whether the server's permission list holds the key, or any key of the list. Presentation only. */
export function holdsAny(permissions: readonly string[], required: EntryPermission): boolean {
  if (typeof required === 'string') return permissions.includes(required);
  return required.some((key) => permissions.includes(key));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The decision from the server's answer. Deny by default: only a registered, `ACTIVE` account that
 * holds the entry permission (or one key of the entry list) is granted; a malformed answer is
 * `unexpected`, never a grant.
 */
export function decideContext(data: unknown, entryPermission: EntryPermission): AccessState {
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
  if (!holdsAny(permissions, entryPermission)) {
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
export function accessFromResult(
  result: ApiResult<unknown>,
  entryPermission: EntryPermission,
): AccessState {
  if (result.ok) return decideContext(result.data, entryPermission);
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

/**
 * One navigation entry and the permission that shows it (one key, or a list of which any one shows
 * it); each application declares its own list.
 */
export interface NavEntry {
  readonly label: string;
  readonly path: string;
  readonly permission: EntryPermission;
}

/** The entries of a navigation list the server's permission list shows. Presentation only. */
export function navigationFor(
  navigation: readonly NavEntry[],
  permissions: readonly string[],
): readonly NavEntry[] {
  return navigation.filter((entry) => holdsAny(permissions, entry.permission));
}
