// @ts-check
import { defineConfig } from 'vitest/config';

/**
 * The fixture tests run the real ESLint engine with typescript-eslint's type-checked project
 * service. The first lint in a process pays that cold start, which on a shared CI runner under
 * Turborepo's parallel tasks exceeded Vitest's five-second default (FIX-DEP-006, CI run
 * 41179041687: 6.7 seconds). Linting a fixture legitimately takes seconds, not milliseconds.
 */
export default defineConfig({
  test: { testTimeout: 60_000, hookTimeout: 60_000 },
});
