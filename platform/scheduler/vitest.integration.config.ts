import { defineFixoraIntegrationConfig } from '@fixora/test-utils/vitest';

/**
 * Integration tests against a real PostgreSQL named by `DATABASE_URL` (a dedicated test database,
 * shared with the database and audit suites under the same marker guard). The suite fails closed
 * when the variable is absent or the server is unreachable, and removes every object it creates.
 * Run it on its own, never concurrently with the other database suites (FIX-SEC-003 D-11; CI uses
 * `--concurrency=1`): `pnpm --filter @fixora/platform-scheduler test:integration`.
 *
 * Isolation (CI run time): since 2026-11 any note above about one shared database or running alone
 * holds within this package only: `defineFixoraIntegrationConfig` gives this package its own
 * database (`<base>__<package>`) on the test server, so packages may run at the same time; files
 * still run one at a time within the package. See docs/implementation/ci-run-time-2026-11.md.
 */
export default defineFixoraIntegrationConfig({
  configUrl: import.meta.url,
  database: true,
  redis: false,
  overrides: { test: { testTimeout: 60_000 } },
});
