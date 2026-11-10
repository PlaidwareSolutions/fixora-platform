import { afterEach, beforeEach, vi } from 'vitest';

import { createNetworkGuard } from '../src/test-support/network-guard.js';

/**
 * Registered for every test of `apps/ai-worker` (both Vitest configs; it lives outside `src/` because the test runner is a third-party module `ARCH_APP_EXTERNAL_IMPORT` rightly refuses in deployable source): before each test the ambient
 * `fetch` is the guard, so it survives the shared `unstubGlobals: true`; after each test, one that
 * tried a non-loopback URL fails, whatever it asserted and however the attempt was caught.
 */
const guard = createNetworkGuard(globalThis.fetch);

beforeEach(() => {
  guard.reset();
  vi.stubGlobal('fetch', guard.fetch);
});

afterEach(() => {
  const hits = guard.hits();
  guard.reset();
  if (hits.length > 0) {
    throw new Error(`a test reached the network (${hits.join(', ')}); inject a fetch`);
  }
});
