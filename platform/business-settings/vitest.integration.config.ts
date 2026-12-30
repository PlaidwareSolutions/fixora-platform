import { defineFixoraIntegrationConfig } from '@fixora/test-utils/vitest';

/**
 * The FIX-MGMT-008 store suite against a real PostgreSQL named by `DATABASE_URL` (a dedicated test
 * database under the shared marker guard). It fails closed when the variable is absent or the
 * server is unreachable, and cleans up every object it creates:
 * `pnpm --filter @fixora/platform-business-settings test:integration`. `defineFixoraIntegrationConfig`
 * gives this package its own database (`<base>__<package>`) on the test server.
 */
export default defineFixoraIntegrationConfig({
  configUrl: import.meta.url,
  database: true,
  redis: false,
});
