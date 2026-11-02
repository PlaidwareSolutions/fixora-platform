import { defineFixoraTestConfig } from '@fixora/test-utils/vitest';

/**
 * The repository suites against a real PostgreSQL named by `DATABASE_URL`, in the FIX-ID-001
 * repository test pattern (FIX-RISK-001 decision D13): the dedicated test database every
 * integration suite shares under the marker guard of `@fixora/platform-database/testing`. Each
 * suite applies the bundled migration set itself, so files run one at a time, and the package runs
 * alone (CI uses `pnpm test:integration --concurrency=1`). Fails closed without the variable.
 */
const base = defineFixoraTestConfig({ test: { testTimeout: 30_000, hookTimeout: 60_000 } });

export default {
  ...base,
  test: {
    ...base.test,
    include: ['src/**/*.integration.test.ts'],
    fileParallelism: false,
  },
};
