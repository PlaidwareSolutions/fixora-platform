import { defineFixoraTestConfig } from '@fixora/test-utils/vitest';

/**
 * `pnpm test:contract` for the API: only the suite that keeps the running router and
 * `contracts/api/openapi.yaml` equal (FIX-API-002). The same file also runs under `pnpm test`.
 */
const base = defineFixoraTestConfig();

export default {
  ...base,
  test: { ...base.test, include: ['src/**/*.contract.test.ts'] },
};
