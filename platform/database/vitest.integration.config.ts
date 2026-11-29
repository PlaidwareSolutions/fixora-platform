import { defineFixoraIntegrationConfig } from '@fixora/test-utils/vitest';

/**
 * Integration tests against a real PostgreSQL named by `DATABASE_URL` (a dedicated test
 * database). The suites fail closed when the variable is absent or the server is unreachable; they
 * never pass silently. Run with `pnpm test:integration`. The FIX-DATA-001 and FIX-DATA-002 suites
 * share that one guarded database, so test files run one at a time (FIX-DATA-002 S-17).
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
  // the package's own source: its test:integration task does not build the package itself
  globalSetup: './src/testing-isolation.ts',
});
