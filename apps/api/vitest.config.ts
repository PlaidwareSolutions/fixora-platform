import { defineFixoraTestConfig } from '@fixora/test-utils/vitest';

// Unit tests only (they start in-process servers on ephemeral ports and need no external service);
// the smoke test against the real database runs through vitest.integration.config.ts.
const base = defineFixoraTestConfig();

export default {
  ...base,
  test: {
    ...base.test,
    exclude: ['**/node_modules/**', '**/dist/**', 'src/**/*.integration.test.ts'],
  },
};
