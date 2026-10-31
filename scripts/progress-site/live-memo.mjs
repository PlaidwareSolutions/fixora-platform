/**
 * A single-entry memo with a time-to-live for the live-activity snapshot (Worker only; see
 * README.md). One isolate refreshes GitHub at most once per TTL, concurrent cold requests share
 * one in-flight load, and a failed load is remembered for the same TTL so an outage cannot turn
 * into a request storm. The clock is injected; nothing here reads the real time.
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
    get(key, loader) {
      if (entry && entry.key === key) {
        if (entry.promise) return entry.promise;
        if (entry.expiresAt > now()) return Promise.resolve(entry.value);
      }
      const promise = Promise.resolve()
        .then(loader)
        .then(
          (value) => {
            entry = { key, expiresAt: now() + ttlMs, value };
            return value;
          },
          (error) => {
            const value = { error: typeof error?.code === 'string' ? error.code : 'LIVE_INTERNAL' };
            entry = { key, expiresAt: now() + ttlMs, value };
            return value;
          },
        );
      entry = { key, promise };
      return promise;
    },
    /** Test and diagnostics helper. */
    peek() {
      return entry && !entry.promise ? { key: entry.key, expiresAt: entry.expiresAt } : null;
    },
  };
}
