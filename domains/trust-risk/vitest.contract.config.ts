import { defineFixoraTestConfig } from '@fixora/test-utils/vitest';

/**
 * `pnpm test:contract`: the error contract of the domain (FIX-RISK-003 D16), the literal code,
 * category, status and retryability a route maps. The same file also runs under `pnpm test`.
 */
const base = defineFixoraTestConfig();

export default {
  ...base,
  test: { ...base.test, include: ['src/**/*.contract.test.ts'] },
};
