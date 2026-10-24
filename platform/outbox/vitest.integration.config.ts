import { defineFixoraTestConfig } from '@fixora/test-utils/vitest';

/**
 * Integration tests against a real PostgreSQL named by `DATABASE_URL` (a dedicated test database,
 * shared with the `@fixora/platform-database` and `@fixora/platform-audit` suites under the same
 * marker guard). The suite fails closed when the variable is absent or the server is unreachable,
 * and cleans up every object it creates. Run it on its own, not concurrently with the other suites:
 * `pnpm --filter @fixora/platform-outbox test:integration`.
 */
const base = defineFixoraTestConfig();

export default {
  ...base,
  test: { ...base.test, include: ['src/**/*.integration.test.ts'], fileParallelism: false },
};
