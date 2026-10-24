import { defineFixoraTestConfig } from '@fixora/test-utils/vitest';
import { configDefaults } from 'vitest/config';

/**
 * Unit tests: hermetic, no PostgreSQL, fixture contract trees. The real-tree contract test
 * (`src/contract/*.contract.test.ts`) runs through `vitest.contract.config.ts` (`pnpm test:contract`)
 * and the integration suite (`*.integration.test.ts`) through `vitest.integration.config.ts`
 * (`pnpm test:integration`).
 */
export default defineFixoraTestConfig({
  test: {
    exclude: [...configDefaults.exclude, 'src/**/*.integration.test.ts', 'src/contract/**'],
  },
});
