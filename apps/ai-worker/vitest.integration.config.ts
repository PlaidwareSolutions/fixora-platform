import { defineFixoraTestConfig } from '@fixora/test-utils/vitest';

/**
 * The AI-worker smoke test: starts the placeholder bootstrap against the PostgreSQL named by
 * `DATABASE_URL` and the Redis named by `REDIS_URL`, stops it with the abort signal and checks
 * everything closed. Fails closed without either variable. Shares the test database with the other
 * suites, so it runs one task at a time (CI uses `--concurrency=1`).
 */
const base = defineFixoraTestConfig({ test: { testTimeout: 60_000, hookTimeout: 60_000 } });

export default {
  ...base,
  test: {
    ...base.test,
    include: ['src/**/*.integration.test.ts'],
    setupFiles: ['./src/test-support/no-network.setup.ts'],
    fileParallelism: false,
  },
};
