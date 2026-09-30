import { defineFixoraTestConfig } from '@fixora/test-utils/vitest';
import { configDefaults } from 'vitest/config';

/**
 * Unit tests: hermetic, no PostgreSQL. The integration suite (`*.integration.test.ts`) needs a real
 * database and runs through `vitest.integration.config.ts` (`pnpm test:integration`).
 */
export default defineFixoraTestConfig({
  test: { exclude: [...configDefaults.exclude, 'src/**/*.integration.test.ts'] },
});
