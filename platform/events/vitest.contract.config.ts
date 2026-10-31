import { defineFixoraTestConfig } from '@fixora/test-utils/vitest';

/**
 * `pnpm test:contract`: only the suite that validates the repository's real `contracts/events` tree
 * (registry, envelope schema, every registered payload schema and example). The same file also runs
 * under `pnpm test`, so the CI gate covers it without a separate step.
 */
const base = defineFixoraTestConfig({ test: { testTimeout: 60_000 } });

export default {
  ...base,
  test: { ...base.test, include: ['src/**/*.contract.test.ts'] },
};
