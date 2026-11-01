import { defineFixoraTestConfig } from '@fixora/test-utils/vitest';

/**
 * The rate limiter against a real Redis named by `REDIS_URL`. The suite fails closed when the
 * variable is absent or the server is unreachable, counts only under its own run-specific bucket and
 * deletes exactly those keys (never `FLUSHDB`). Run it on its own:
 * `REDIS_URL=redis://... pnpm --filter @fixora/platform-security test:integration`.
 */
const base = defineFixoraTestConfig({ test: { testTimeout: 60_000 } });

export default {
  ...base,
  test: { ...base.test, include: ['src/**/*.integration.test.ts'], fileParallelism: false },
};
