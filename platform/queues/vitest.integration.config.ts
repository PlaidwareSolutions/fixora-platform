import { defineFixoraTestConfig } from '@fixora/test-utils/vitest';

/**
 * Integration tests against a real Redis named by `REDIS_URL`. The suite fails closed when the
 * variable is absent or the server is unreachable, writes only keys under its own run-specific
 * entity and deletes exactly those (never `FLUSHDB`). Run it on its own:
 * `REDIS_URL=redis://... pnpm --filter @fixora/platform-queues test:integration`.
 */
const base = defineFixoraTestConfig({ test: { testTimeout: 60_000 } });

export default {
  ...base,
  test: { ...base.test, include: ['src/**/*.integration.test.ts'], fileParallelism: false },
};
