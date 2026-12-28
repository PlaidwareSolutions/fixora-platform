/**
 * Failures of an API call and the client states they map to (FIX-HO-001 D2; Client & Experience
 * Standard section 21). The mapping reads the stable `code` (and the HTTP status as the fallback for
 * a code the client does not know), **never** the `message`, which is presentation text the server
 * may change (AC-11).
 */

export type ApiFailure = (
  | {
      readonly kind: 'api';
      readonly status: number;
      readonly code: string;
      readonly message: string;
      readonly retryable: boolean;
      readonly details: Readonly<Record<string, unknown>>;
      /** From `Retry-After` in seconds, when the server sent one. */
      readonly retryAfterMs?: number;
      readonly requestId?: string;
      readonly correlationId: string;
    }
  | { readonly kind: 'network'; readonly correlationId: string }
  | { readonly kind: 'timeout'; readonly correlationId: string }
  | {
      readonly kind: 'aborted';
      readonly correlationId: string;
      /** The caller gave up before anything was sent. Absent: the request may have reached the server. */
      readonly notSent?: true;
    }
  | { readonly kind: 'malformed'; readonly status: number; readonly correlationId: string }
) & {
  /**
   * The contract says no client repeats this operation by itself (`x-fixora-single-attempt`,
   * FIX-DIAG-013: each attempt is paid for). `runCommand` ends after one attempt, whatever it was asked.
   */
  readonly singleAttempt?: true;
};

/** The client states every screen renders (the shared state view of the homeowner app). */
export const CLIENT_STATES = Object.freeze([
  'session_expired',
  'not_registered',
  'provider_unavailable',
  'forbidden',
  'not_found',
  'account_restricted',
  'validation',
  'conflict',
  'key_reused',
  'in_progress',
  'rate_limited',
  'unavailable',
  'offline',
  'timeout',
  'aborted',
  'unexpected',
] as const);

export type ClientState = (typeof CLIENT_STATES)[number];

const BY_CODE: Readonly<Record<string, ClientState>> = Object.freeze({
  AUTH_REQUIRED: 'session_expired',
  AUTH_CREDENTIAL_INVALID: 'session_expired',
  AUTH_CREDENTIAL_EXPIRED: 'session_expired',
  // ADR-0014: the person must sign in again (or add a factor); not a validation problem. Both end in
  // `_REQUIRED`, which the family rule below would otherwise read as validation.
  AUTH_RECENT_SIGN_IN_REQUIRED: 'session_expired',
  AUTH_MULTI_FACTOR_REQUIRED: 'session_expired',
  // ADR-0014 amendment of 2026-11-07 (FIX-SEC-004): the staff session reached its limit; sign in again
  AUTH_SESSION_TOO_OLD: 'session_expired',
  AUTH_PROVIDER_UNAVAILABLE: 'provider_unavailable',
  AUTH_FORBIDDEN: 'forbidden',
  AUTH_AUTHORIZER_UNAVAILABLE: 'unavailable',
  API_ACTOR_NOT_REGISTERED: 'not_registered',
  IDENTITY_ACCOUNT_RESTRICTED: 'account_restricted',
  IDENTITY_USER_ERASED: 'account_restricted',
  VERSION_CONFLICT: 'conflict',
  IDEMPOTENCY_KEY_REUSED: 'key_reused',
  IDEMPOTENCY_REQUEST_IN_PROGRESS: 'in_progress',
  API_REQUEST_TIMEOUT: 'timeout',
  DATABASE_UNAVAILABLE: 'unavailable',
  DATABASE_COMMIT_UNKNOWN: 'unavailable',
  DATABASE_SERIALIZATION_FAILURE: 'unavailable',
});

const BY_STATUS: Readonly<Record<number, ClientState>> = Object.freeze({
  400: 'validation',
  401: 'session_expired',
  403: 'forbidden',
  404: 'not_found',
  409: 'conflict',
  422: 'validation',
  429: 'rate_limited',
  503: 'unavailable',
});

/** The client state of a failure: by code, then by the code's family, then by status. */
export function classifyFailure(failure: ApiFailure): ClientState {
  switch (failure.kind) {
    case 'network':
      return 'offline';
    case 'timeout':
      return 'timeout';
    case 'aborted':
      return 'aborted';
    case 'malformed':
      return 'unexpected';
    case 'api': {
      if (failure.status === 429) return 'rate_limited';
      const known = BY_CODE[failure.code];
      if (known !== undefined) return known;
      if (failure.code.endsWith('_NOT_FOUND')) return 'not_found';
      if (/^(VALIDATION_|API_BODY_|EXPECTED_VERSION_|IDEMPOTENCY_KEY_)/.test(failure.code)) {
        return 'validation';
      }
      if (/_REQUEST_INVALID$|_REQUIRED$/.test(failure.code)) return 'validation';
      return BY_STATUS[failure.status] ?? 'unexpected';
    }
  }
}

/** Whether retrying the same submission (same key) may succeed without the person changing anything. */
export function isRetryable(failure: ApiFailure): boolean {
  if (failure.kind === 'network' || failure.kind === 'timeout') return true;
  if (failure.kind !== 'api') return false;
  const state = classifyFailure(failure);
  return (
    state === 'in_progress' ||
    state === 'rate_limited' ||
    state === 'unavailable' ||
    failure.retryable
  );
}

/**
 * Whether a write that ended this way may still have been carried out: no answer arrived, the answer
 * could not be read, the server failed, or the same request is being worked on. A screen never calls
 * such a write refused or failed, and keeps its key. Any other 4xx was refused. A request that never
 * left (`notSent`) was not carried out; it says nothing of an earlier try with the same key.
 */
export function isOutcomeUnknown(failure: ApiFailure): boolean {
  if (failure.kind === 'aborted' && failure.notSent === true) return false;
  if (failure.kind !== 'api' || failure.status < 400 || failure.status >= 500) return true;
  const state = classifyFailure(failure);
  return state === 'in_progress' || state === 'timeout' || state === 'unavailable';
}

/** The support reference shown with an unexpected failure: the correlation identifier only. */
export function supportReference(failure: ApiFailure): string {
  return failure.correlationId;
}
