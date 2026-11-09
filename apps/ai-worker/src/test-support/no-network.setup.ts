import { afterEach, beforeEach, vi } from 'vitest';

import { createNetworkGuard } from './network-guard.js';

/**
 * Registered for every test of `apps/ai-worker` (both Vitest configs): before each test the ambient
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
