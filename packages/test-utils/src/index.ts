/**
 * @fixora/test-utils - framework-neutral test helpers (FIX-REPO-003).
 *
 * Test-time only: this package must appear in `devDependencies`, never in a package's runtime
 * dependencies. The shared Vitest preset is exposed separately as `@fixora/test-utils/vitest`.
 */
export { createDeferred, type Deferred } from './deferred.js';
export { FakeClock } from './fake-clock.js';
