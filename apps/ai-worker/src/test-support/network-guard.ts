/**
 * The mechanical no-live-call rule (FIX-DIAG-007 Part 2, review M-1). A guard replaces the ambient
 * `fetch` before every test: a loopback URL is passed to the real `fetch` (a local test server is not
 * the internet), anything else is refused and recorded, and `src/test-support/no-network.setup.ts`
 * fails the test that made the attempt. It is a factory so its own behaviour can be tested without
 * tripping the global instance.
 */
export interface NetworkGuard {
  readonly fetch: typeof fetch;
  /** The non-loopback URLs (origin and path only, never a query) that were attempted. */
  hits(): readonly string[];
  reset(): void;
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

export function isLoopback(input: string): boolean {
  try {
    return LOOPBACK.has(new URL(input).hostname);
  } catch {
    return false;
  }
}

export function createNetworkGuard(real: typeof fetch): NetworkGuard {
  let attempted: string[] = [];
  const guarded: typeof fetch = (input, init) => {
    const text = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (isLoopback(text)) return real(input, init);
    try {
      const url = new URL(text);
      attempted.push(`${url.origin}${url.pathname}`);
    } catch {
      attempted.push('(unparseable url)');
    }
    return Promise.reject(new Error('the network must not be reached by a test'));
  };
  return {
    fetch: guarded,
    hits: () => [...attempted],
    reset: () => {
      attempted = [];
    },
  };
}
