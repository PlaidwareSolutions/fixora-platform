import { defineFixoraTestConfig } from '@fixora/test-utils/vitest';
import { configDefaults } from 'vitest/config';

/**
 * Unit tests: hermetic, no PostgreSQL. The store suite (`*.integration.test.ts`, FIX-PLAT-010)
 * needs a real database and runs through `vitest.integration.config.ts` (`pnpm test:integration`).
 */
export default defineFixoraTestConfig({
  test: { exclude: [...configDefaults.exclude, 'src/**/*.integration.test.ts'] },
});
