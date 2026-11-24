import { defineFixoraTestConfig } from '@fixora/test-utils/vitest';

/**
 * `pnpm test:contract`: the public contract surface (FIX-ENG-001): the runtime export list and
 * the rule that no repository or persistence type is exported. The same files also run under
 * `pnpm test`.
 */
const base = defineFixoraTestConfig();

export default {
  ...base,
  test: { ...base.test, include: ['src/**/*.contract.test.ts'] },
};
