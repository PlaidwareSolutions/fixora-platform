import { defineFixoraTestConfig } from '@fixora/test-utils/vitest';

/**
 * `pnpm test:contract`: only the suite that validates the repository's real `contracts/api` tree
 * (the document, its generated artefacts and the comparison with the last accepted contract). The
 * same file also runs under `pnpm test`, so the CI gate covers it without a separate step.
 */
const base = defineFixoraTestConfig({ test: { testTimeout: 60_000 } });

export default {
  ...base,
  test: { ...base.test, include: ['src/**/*.contract.test.ts'] },
};
