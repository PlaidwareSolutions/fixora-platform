/**
 * Readiness evaluation (FIX-OBS-001, decision D1; Initial Deployment Specification section 49): the
 * critical dependencies a deployable needs to serve traffic, each checked concurrently under one bound.
 * A check passes by resolving and fails by rejecting; a rejection's stable `code` (an `AppError` or a
 * driver failure translated to one) is reported, its message never is. Ready only when every check
 * passes. No I/O of its own: each deployable supplies its checks.
 */
export interface HealthCheck {
  /** A stable label, lower-case letters, digits and `_`: what the response and the log name. */
  readonly name: string;
  /** Resolves when the dependency is usable; observes `signal`, which aborts at the bound. */
  readonly run: (signal: AbortSignal) => Promise<void>;
}

export const HEALTH_CHECK_STATUSES = Object.freeze(['pass', 'fail', 'timeout'] as const);
export type HealthCheckStatus = (typeof HEALTH_CHECK_STATUSES)[number];

export interface HealthCheckResult {
  readonly name: string;
  readonly status: HealthCheckStatus;
  /** On `fail`, the rejection's stable code when it carried one. */
  readonly error_code?: string;
}

export interface ReadinessReport {
  readonly ready: boolean;
  readonly checks: readonly HealthCheckResult[];
}

const CHECK_NAME = /^[a-z][a-z0-9_]{0,63}$/;
const ERROR_CODE = /^[A-Z][A-Z0-9_]{0,99}$/;

function codeOf(error: unknown): string | undefined {
  const code: unknown =
    typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
  return typeof code === 'string' && ERROR_CODE.test(code) ? code : undefined;
}

/**
 * Runs every check concurrently and resolves, never rejects, within `timeoutMs` (plus the event
 * loop's latency): a check still pending then is `timeout` and its signal aborts. The order of
 * `checks` is kept. A `TypeError` for a programming error (no checks, a bad name, a duplicate name,
 * a bound that is not a positive integer).
 */
export async function evaluateReadiness(
  checks: readonly HealthCheck[],
  options: { readonly timeoutMs: number },
): Promise<ReadinessReport> {
  const list: unknown = checks; // a JavaScript caller is not type-checked
  if (!Array.isArray(list) || checks.length === 0) {
    throw new TypeError('evaluateReadiness: checks must be a non-empty array');
  }
  const names = new Set<string>();
  for (const check of checks) {
    if (typeof check.run !== 'function' || !CHECK_NAME.test(check.name) || names.has(check.name)) {
      throw new TypeError(
        'evaluateReadiness: each check needs a unique lower-case name and a run function',
      );
    }
    names.add(check.name);
  }
  const { timeoutMs } = options;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) {
    throw new TypeError('evaluateReadiness: timeoutMs must be a positive integer');
  }
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => {
      controller.abort(new Error('readiness check timed out'));
      resolve('timeout');
    }, timeoutMs);
  });
  try {
    const results = await Promise.all(
      checks.map(async (check): Promise<HealthCheckResult> => {
        const outcome = await Promise.race([
          Promise.resolve()
            .then(() => check.run(controller.signal))
            .then(
              () => ({ status: 'pass' as const }),
              (error: unknown) => ({ status: 'fail' as const, code: codeOf(error) }),
            ),
          expired,
        ]);
        if (outcome === 'timeout') return Object.freeze({ name: check.name, status: 'timeout' });
        if (outcome.status === 'pass') return Object.freeze({ name: check.name, status: 'pass' });
        return Object.freeze(
          outcome.code === undefined
            ? { name: check.name, status: 'fail' as const }
            : { name: check.name, status: 'fail' as const, error_code: outcome.code },
        );
      }),
    );
    return Object.freeze({
      ready: results.every((result) => result.status === 'pass'),
      checks: Object.freeze(results),
    });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Wraps a check so at most one run is in flight (FIX-OBS-001, amended in review): a check that does
 * not observe its abort signal (a pool acquisition, a queued Redis command) keeps running after the
 * bound, and without this every probe during an outage would queue another. While a run is pending a
 * new evaluation waits on that same run, so it reports `timeout` without adding work, and the next
 * run starts only once the previous one has settled.
 */
export function singleFlight(check: HealthCheck): HealthCheck {
  let pending: Promise<void> | undefined;
  return Object.freeze({
    name: check.name,
    run: (signal: AbortSignal): Promise<void> => {
      pending ??= Promise.resolve()
        .then(() => check.run(signal))
        .finally(() => {
          pending = undefined;
        });
      return pending;
    },
  });
}
