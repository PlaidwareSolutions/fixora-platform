import { defineFixoraIntegrationConfig } from '@fixora/test-utils/vitest';

/**
 * The rate limiter against a real Redis named by `REDIS_URL`. The suite fails closed when the
 * variable is absent or the server is unreachable, counts only under its own run-specific bucket and
 * deletes exactly those keys (never `FLUSHDB`). Run it on its own:
 * `REDIS_URL=redis://... pnpm --filter @fixora/platform-security test:integration`.
 *
 * Isolation (CI run time): since 2026-11 any note above about one shared database or running alone
 * holds within this package only: `defineFixoraIntegrationConfig` gives this package its own
 * logical Redis database (under `FIXORA_INTEGRATION_REDIS_ISOLATION=1`), so packages may run at
 * the same time; files still run one at a time within the package. See
 * docs/implementation/ci-run-time-2026-11.md.
 */
export default defineFixoraIntegrationConfig({
  configUrl: import.meta.url,
  database: false,
  redis: true,
  overrides: { test: { testTimeout: 60_000 } },
});
