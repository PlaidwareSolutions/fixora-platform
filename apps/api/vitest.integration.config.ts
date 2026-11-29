import { defineFixoraIntegrationConfig } from '@fixora/test-utils/vitest';

/**
 * The API smoke test: starts the real bootstrap against the PostgreSQL named by `DATABASE_URL` on an
 * ephemeral port, probes it over HTTP, stops it with the abort signal and checks everything closed.
 * Fails closed without the variable. Shares the test database with the other suites, so it runs one
 * task at a time (CI uses `--concurrency=1`). The rate-limit suite (FIX-SEC-002) needs `REDIS_URL`
 * as well, fails closed without it and touches only its own run-specific keys.
 *
 * Isolation (CI run time): since 2026-11 any note above about one shared database or running alone
 * holds within this package only: `defineFixoraIntegrationConfig` gives this package its own
 * database (`<base>__<package>`) and, under `FIXORA_INTEGRATION_REDIS_ISOLATION=1`, its own
 * logical Redis database, so packages may run at the same time; files still run one at a time
 * within the package. See docs/implementation/ci-run-time-2026-11.md.
 */
export default defineFixoraIntegrationConfig({
  configUrl: import.meta.url,
  database: true,
  redis: true,
  // the longest package (89 files): two workers, each with its own database and Redis database
  workers: 2,
  overrides: { test: { testTimeout: 60_000 } },
});
