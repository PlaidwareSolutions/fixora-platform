import { defineFixoraIntegrationConfig } from '@fixora/test-utils/vitest';

/**
 * The repository and schema suites against a real PostgreSQL named by `DATABASE_URL` (FIX-COM-001,
 * the repository test pattern of FIX-ID-001 D14, FIX-FUL-001 and FIX-SVC-001): the dedicated test
 * database every integration suite shares under the marker guard of
 * `@fixora/platform-database/testing`. Each suite applies the bundled migration set itself, so files
 * run one at a time, and the package runs alone (CI uses `pnpm test:integration --concurrency=1`).
 * Fails closed without the variable.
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
  overrides: { test: { testTimeout: 30_000, hookTimeout: 60_000 } },
});
