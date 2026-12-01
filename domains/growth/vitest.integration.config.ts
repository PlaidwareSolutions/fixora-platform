import { defineFixoraIntegrationConfig } from '@fixora/test-utils/vitest';

/**
 * The repository and schema suites against a real PostgreSQL (FIX-GROW-001, the repository test pattern of
 * FIX-ID-001 D14, FIX-FUL-001 and FIX-COM-001). Each suite applies the bundled migration set itself,
 * so files run one at a time within the package; `defineFixoraIntegrationConfig` gives the package
 * its own database (`<base>__<package>`) on the test server, so packages may run at the same time
 * (see docs/implementation/ci-run-time-2026-11.md). This package does not use Redis. Fails closed
 * without the variable.
 */
export default defineFixoraIntegrationConfig({
  configUrl: import.meta.url,
  database: true,
  redis: false,
});
