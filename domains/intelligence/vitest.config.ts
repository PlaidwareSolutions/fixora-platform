import { defineFixoraTestConfig } from '@fixora/test-utils/vitest';
import { configDefaults } from 'vitest/config';

/**
 * Unit tests: hermetic, no PostgreSQL. The repository suites (`*.integration.test.ts`) need a real
 * database and run through `vitest.integration.config.ts` (`pnpm test:integration`).
 */
export default defineFixoraTestConfig({
  test: { exclude: [...configDefaults.exclude, 'src/**/*.integration.test.ts'] },
});
