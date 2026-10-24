import { defineFixoraTestConfig } from '@fixora/test-utils/vitest';

/**
 * The real-tree contract test behind `pnpm test:contract`: every canonical example of every
 * REGISTERED event in `contracts/events` is appended through the outbox, and PENDING and unknown
 * versions are refused. Runs in CI through the existing `pnpm test:contract` step.
 */
const base = defineFixoraTestConfig();

export default {
  ...base,
  test: { ...base.test, include: ['src/contract/**/*.contract.test.ts'] },
};
