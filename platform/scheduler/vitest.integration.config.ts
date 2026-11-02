import { defineFixoraTestConfig } from '@fixora/test-utils/vitest';

/**
 * Integration tests against a real PostgreSQL named by `DATABASE_URL` (a dedicated test database,
 * shared with the database and audit suites under the same marker guard). The suite fails closed
 * when the variable is absent or the server is unreachable, and removes every object it creates.
 * Run it on its own, never concurrently with the other database suites (FIX-SEC-003 D-11; CI uses
 * `--concurrency=1`): `pnpm --filter @fixora/platform-scheduler test:integration`.
 */
const base = defineFixoraTestConfig({ test: { testTimeout: 60_000 } });

export default {
  ...base,
  test: { ...base.test, include: ['src/**/*.integration.test.ts'], fileParallelism: false },
};
