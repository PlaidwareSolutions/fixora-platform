import { defineFixoraTestConfig } from '@fixora/test-utils/vitest';

/**
 * `pnpm test:contract`: the suite that holds the real retention registry to FD-14 statement 8 and
 * the D2 rules (FIX-DATA-007 AC-01). The same file also runs under `pnpm test`.
 */
const base = defineFixoraTestConfig();

export default {
  ...base,
  test: { ...base.test, include: ['src/**/*.contract.test.ts'] },
};
