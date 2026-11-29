import { defineFixoraIntegrationConfig } from '@fixora/test-utils/vitest';

/**
 * The AI-worker smoke test: starts the placeholder bootstrap against the PostgreSQL named by
 * `DATABASE_URL` and the Redis named by `REDIS_URL`, stops it with the abort signal and checks
 * everything closed. Fails closed without either variable. Shares the test database with the other
 * suites, so it runs one task at a time (CI uses `--concurrency=1`).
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
  overrides: {
    test: { testTimeout: 60_000, hookTimeout: 60_000, setupFiles: ['./test/no-network.setup.ts'] },
  },
});
