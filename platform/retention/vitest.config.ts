import { defineFixoraTestConfig } from '@fixora/test-utils/vitest';

// Unit and contract tests; real-database suites (part of a later delivery) run through
// vitest.integration.config.ts.
const base = defineFixoraTestConfig();

export default {
  ...base,
  test: {
    ...base.test,
    exclude: ['**/node_modules/**', '**/dist/**', 'src/**/*.integration.test.ts'],
  },
};
