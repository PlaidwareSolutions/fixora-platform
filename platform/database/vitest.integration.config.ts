import { defineFixoraTestConfig } from '@fixora/test-utils/vitest';

/**
 * Integration tests against a real PostgreSQL named by `DATABASE_URL` (a dedicated test
 * database). The suites fail closed when the variable is absent or the server is unreachable; they
 * never pass silently. Run with `pnpm test:integration`. The FIX-DATA-001 and FIX-DATA-002 suites
 * share that one guarded database, so test files run one at a time (FIX-DATA-002 S-17).
 */
const base = defineFixoraTestConfig();

export default {
  ...base,
  test: { ...base.test, include: ['src/**/*.integration.test.ts'], fileParallelism: false },
};
