import { defineFixoraTestConfig } from '@fixora/test-utils/vitest';

// Unit tests only; the smoke test against real services runs through vitest.integration.config.ts.
const base = defineFixoraTestConfig();

export default {
  ...base,
  test: {
    ...base.test,
    exclude: ['**/node_modules/**', '**/dist/**', 'src/**/*.integration.test.ts'],
  },
};
