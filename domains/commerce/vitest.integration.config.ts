import { defineFixoraIntegrationConfig } from '@fixora/test-utils/vitest';

/**
 * The repository and schema suites against a real PostgreSQL named by `DATABASE_URL` (FIX-COM-001,
 * the repository test pattern of FIX-ID-001 D14, FIX-FUL-001 and FIX-SVC-001): the dedicated test
 * database every integration suite shares under the marker guard of
 * `@fixora/platform-database/testing`. Each suite applies the bundled migration set itself.
 * Fails closed without the variable.
 *
 * Isolation (CI run time): `defineFixoraIntegrationConfig` gives this package its own databases on
 * the test server, one per Vitest worker (`<base>__<package>_w<n>`), so packages may run at the same
 * time and the files of this package run on three workers. Each worker still runs one file at a time,
 * so no two files ever share a database. A test that reads a server-wide view (`pg_stat_activity`)
 * must filter on `current_database()`. See docs/implementation/ci-run-time-2026-11.md.
 */
export default defineFixoraIntegrationConfig({
  configUrl: import.meta.url,
  database: true,
  redis: false,
  workers: 3,
  overrides: { test: { testTimeout: 30_000, hookTimeout: 60_000 } },
});
