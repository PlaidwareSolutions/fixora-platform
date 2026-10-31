// @ts-check
import { defineConfig } from 'vitest/config';

/**
 * The preset tests compile real fixtures with the pinned TypeScript compiler, the Next.js preset
 * with DOM libraries included. On a shared CI runner under Turborepo's parallel tasks one such
 * compile exceeded Vitest's five-second default (FIX-DEP-006, CI run 41179423762: 5.5 seconds).
 * Compiling a fixture legitimately takes seconds, not milliseconds.
 */
export default defineConfig({
  test: { testTimeout: 60_000, hookTimeout: 60_000 },
});
