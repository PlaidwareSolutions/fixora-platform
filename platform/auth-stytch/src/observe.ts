import {
  type Counter,
  type Logger,
  NOOP_TELEMETRY,
  type Telemetry,
  defineCounter,
} from '@fixora/platform-observability';

/**
 * What this package reports about its own calls to the identity provider (G-PROD-006-4): one count per
 * call, and one log line per call that failed for an operational reason. A refusal of what a person
 * presented (a wrong code, an ended session) is ordinary: it is counted and not logged. Both carry the
 * closed sets below, the HTTP status number and the duration, and nothing else: never the credential,
 * an address, a subject, the request path or anything the provider wrote. No threshold is set here
 * (OD-W11-22). Reporting never fails the call it describes: a logger or a meter that throws is ignored.
 */
const PROVIDER = 'stytch';

export type AuthProviderOperation =
  | 'session_check'
  | 'session_refresh'
  | 'session_revoke'
  | 'email_code_send'
  | 'email_code_confirm'
  | 'authenticator_read'
  | 'authenticator_enrol'
  | 'authenticator_confirm';

/**
 * `refused`: the provider refused what the person presented, by a name that operation lists; any other
 * refusal is `unreadable`, so an unknown one is seen. The others are operational: `throttled`
 * (429), `provider_error` (5xx), `timeout`, `unreachable` (no answer), `credentials_rejected` (this
 * deployment's own project credentials) and `unreadable` (an answer this adapter cannot use).
 */
export type AuthProviderOutcome =
  | 'ok'
  | 'refused'
  | 'throttled'
  | 'provider_error'
  | 'timeout'
  | 'unreachable'
  | 'credentials_rejected'
  | 'unreadable';

const AUTH_PROVIDER_CALLS = defineCounter({
  name: 'auth.provider.calls',
  unit: '1',
  description: 'Calls to the identity provider, by operation and outcome',
  labels: ['operation', 'outcome'],
});

export interface AuthProviderObservers {
  readonly logger?: Logger;
  readonly telemetry?: Telemetry;
}

/** Reports how one call ended; called once per call. Never throws. */
export type ReportCall = (outcome: AuthProviderOutcome, httpStatus?: number) => void;

function quietly(report: () => void): void {
  try {
    report();
  } catch {
    // telemetry never fails the work it observes
  }
}

/** `watch(operation)` starts one call's clock and returns its report. */
export function createCallWatch(
  observers: AuthProviderObservers,
): (operation: AuthProviderOperation) => ReportCall {
  let calls: Counter | undefined;
  quietly(() => {
    calls = (observers.telemetry ?? NOOP_TELEMETRY).counter(AUTH_PROVIDER_CALLS);
  });
  return (operation) => {
    const startedAt = performance.now();
    return (outcome, httpStatus) => {
      quietly(() => calls?.add(1, { operation, outcome }));
      if (outcome === 'ok' || outcome === 'refused') return;
      const level = outcome === 'credentials_rejected' ? 'error' : 'warn';
      quietly(() =>
        observers.logger?.[level]('authentication provider call failed', {
          provider: PROVIDER,
          operation,
          outcome,
          ...(httpStatus === undefined ? {} : { http_status: httpStatus }),
          duration_ms: Math.round(performance.now() - startedAt),
        }),
      );
    };
  };
}
