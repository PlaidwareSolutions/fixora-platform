/**
 * A single-entry memo with a time-to-live for the live-activity snapshot (Worker only; see
 * README.md). One isolate refreshes GitHub at most once per TTL after a load settles, and a failed
 * load is remembered for the same TTL so an outage cannot turn into a request storm. Only settled
 * values are kept: a pending load is never shared between requests, because a Worker request that
 * awaits I/O started by another request can wait forever once that request is cancelled, which
 * left every later request of the isolate spinning. Concurrent cold requests each load. The clock
 * is injected; nothing here reads the real time.
 */

export const DEFAULT_TTL_MS = 60_000;

export function createMemo({ ttlMs = DEFAULT_TTL_MS, now } = {}) {
  if (typeof now !== 'function') throw new TypeError('a clock is required');
  let entry = null;
  return {
    /**
     * Returns the memoised value for `key`, loading it with `loader()` when absent or expired.
     * A loader that throws yields `{ error: code }` with `error.code` or LIVE_INTERNAL.
     */
    async get(key, loader) {
      if (entry && entry.key === key && entry.expiresAt > now()) return entry.value;
      let value;
      try {
        value = await loader();
      } catch (error) {
        value = { error: typeof error?.code === 'string' ? error.code : 'LIVE_INTERNAL' };
      }
      entry = { key, expiresAt: now() + ttlMs, value };
      return value;
    },
    /** Test and diagnostics helper. */
    peek() {
      return entry ? { key: entry.key, expiresAt: entry.expiresAt } : null;
    },
  };
}
