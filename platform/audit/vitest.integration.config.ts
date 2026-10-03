import { defineFixoraTestConfig } from '@fixora/test-utils/vitest';

/**
 * Integration tests against a real PostgreSQL named by `DATABASE_URL` (a dedicated test database,
 * shared with the `@fixora/platform-database` suites under the same marker guard). The suite fails
 * closed when the variable is absent or the server is unreachable, and cleans up every object it
 * creates. Run it on its own, not concurrently with the database package's suites (FIX-SEC-003
 * D-11): `pnpm --filter @fixora/platform-audit test:integration`.
 */
const base = defineFixoraTestConfig();

export default {
  ...base,
  test: { ...base.test, include: ['src/**/*.integration.test.ts'], fileParallelism: false },
};
