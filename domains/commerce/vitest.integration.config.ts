import { defineFixoraTestConfig } from '@fixora/test-utils/vitest';

/**
 * The repository and schema suites against a real PostgreSQL named by `DATABASE_URL` (FIX-COM-001,
 * the repository test pattern of FIX-ID-001 D14, FIX-FUL-001 and FIX-SVC-001): the dedicated test
 * database every integration suite shares under the marker guard of
 * `@fixora/platform-database/testing`. Each suite applies the bundled migration set itself, so files
 * run one at a time, and the package runs alone (CI uses `pnpm test:integration --concurrency=1`).
 * Fails closed without the variable.
 */
const base = defineFixoraTestConfig({ test: { testTimeout: 30_000, hookTimeout: 60_000 } });

export default {
  ...base,
  test: { ...base.test, include: ['src/**/*.integration.test.ts'], fileParallelism: false },
};
