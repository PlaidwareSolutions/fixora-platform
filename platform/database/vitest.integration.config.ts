import { defineFixoraTestConfig } from '@fixora/test-utils/vitest';

/**
 * Integration tests against a real PostgreSQL named by `DATABASE_URL` (a dedicated test
 * database). The suite fails closed when the variable is absent or the server is unreachable; it
 * never passes silently. Run with `pnpm test:integration`.
 */
const base = defineFixoraTestConfig();

export default {
  ...base,
  test: { ...base.test, include: ['src/**/*.integration.test.ts'] },
};
