import type { ApiResult } from '@fixora/api-client';

/**
 * The bounded wait for property access after creation (FIX-HO-002 D3, ADR-0011 option P-a; shared
 * kernel K1, reused by FIX-HO-003 D7). Customer & Identity grants the household access when it
 * consumes PROPERTY_CREATED, so a read naming the property answers 404 until then.
 *
 * ENGINEERING VALUE, not a founder, legal or commercial one: FIX-VS-001 AC-16 measured it (CI max
 * 245 ms, Staging about 485 ms in one sample, see apps/homeowner/README.md). First read after 500 ms,
 * doubling to a 4 s ceiling, 30 s in all.
 */
export const ACCESS_GRANT_WAIT = Object.freeze({
  firstDelayMs: 500,
  maxDelayMs: 4_000,
  totalMs: 30_000,
});

export type GrantWaitOutcome<T> =
  | { readonly kind: 'ready'; readonly data: T }
  /** The bound is spent and the answer is still 404 for an id this tab created: show the pending state. */
  | { readonly kind: 'pending' }
  /** 404 for an id this tab did not create: final, never waits. */
  | { readonly kind: 'not_found'; readonly result: ApiResult<T> }
  /** Any other failure (403 included): shown as that failure's state, never retried here. */
  | { readonly kind: 'failed'; readonly result: ApiResult<T> }
  | { readonly kind: 'aborted' };

export interface GrantWaitOptions {
  /** True only when the id is in this tab's recent-creation store; false makes a 404 final at once. */
  readonly expectGrant: boolean;
  readonly signal?: AbortSignal;
  /** Resolves after `ms`; rejects or resolves early on abort. Injected by tests (scripted clock). */
  readonly schedule?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

/** The stable code `getProperty` and `getPropertyTwin` answer for a property the caller cannot see yet. */
export const PROPERTY_NOT_FOUND_CODE = 'HOME_PROPERTY_NOT_FOUND';

function isNotFoundStatus(result: ApiResult<unknown>): boolean {
  return !result.ok && result.failure.kind === 'api' && result.failure.status === 404;
}

/** The expected window is that code on a 404; any other 404 (a missing route, say) is final. */
function isNotYet(result: ApiResult<unknown>): boolean {
  return (
    !result.ok &&
    result.failure.kind === 'api' &&
    result.failure.status === 404 &&
    result.failure.code === PROPERTY_NOT_FOUND_CODE
  );
}

function isAborted(signal?: AbortSignal): boolean {
  return signal?.aborted === true;
}

function defaultSchedule(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted === true) {
      resolve();
      return;
    }
    const finish = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal?.addEventListener('abort', finish, { once: true });
  });
}

/**
 * Reads until access arrives. Treats 404 (and only 404) as "not yet", and only when `expectGrant`.
 * Stops on success, on any other failure, on abort, or when the 30 s bound is spent (then `pending`).
 */
export async function waitForPropertyAccess<T>(
  read: () => Promise<ApiResult<T>>,
  options: GrantWaitOptions,
): Promise<GrantWaitOutcome<T>> {
  const schedule = options.schedule ?? defaultSchedule;
  const { signal } = options;
  let waited = 0;
  let delay: number = ACCESS_GRANT_WAIT.firstDelayMs;
  for (;;) {
    if (isAborted(signal)) return { kind: 'aborted' };
    const result = await read();
    if (isAborted(signal)) return { kind: 'aborted' };
    if (result.ok) return { kind: 'ready', data: result.data };
    if (!isNotYet(result)) {
      return isNotFoundStatus(result) ? { kind: 'not_found', result } : { kind: 'failed', result };
    }
    if (!options.expectGrant) return { kind: 'not_found', result };
    if (waited >= ACCESS_GRANT_WAIT.totalMs) return { kind: 'pending' };
    const step = Math.min(delay, ACCESS_GRANT_WAIT.totalMs - waited);
    await schedule(step, signal);
    waited += step;
    delay = Math.min(delay * 2, ACCESS_GRANT_WAIT.maxDelayMs);
  }
}
