import { defineFixoraTestConfig } from '@fixora/test-utils/vitest';

/**
 * The API smoke test: starts the real bootstrap against the PostgreSQL named by `DATABASE_URL` on an
 * ephemeral port, probes it over HTTP, stops it with the abort signal and checks everything closed.
 * Fails closed without the variable. Shares the test database with the other suites, so it runs one
 * task at a time (CI uses `--concurrency=1`). The rate-limit suite (FIX-SEC-002) needs `REDIS_URL`
 * as well, fails closed without it and touches only its own run-specific keys.
 */
const base = defineFixoraTestConfig({ test: { testTimeout: 60_000 } });

export default {
  ...base,
  test: { ...base.test, include: ['src/**/*.integration.test.ts'], fileParallelism: false },
};
