import { defineFixoraTestConfig } from '@fixora/test-utils/vitest';

/**
 * The real-tree contract test behind `pnpm test:contract` (FIX-EVT-001 AC-01): the repository's own
 * documentation catalog, contracts registry, envelope schema and registered payload schemas and
 * canonical examples, plus negatives derived from those real examples. Runs in CI on every pull
 * request through the existing `pnpm test:contract` step.
 */
const base = defineFixoraTestConfig();

export default {
  ...base,
  test: { ...base.test, include: ['src/contract/**/*.contract.test.ts'] },
};
