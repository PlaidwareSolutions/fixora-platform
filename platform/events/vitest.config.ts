import { defineFixoraTestConfig } from '@fixora/test-utils/vitest';
import { configDefaults } from 'vitest/config';

/**
 * Unit tests: fixture contract trees plus the real envelope schema. The real-tree contract test
 * (`src/contract/*.contract.test.ts`) runs through `vitest.contract.config.ts` (`pnpm test:contract`).
 */
export default defineFixoraTestConfig({
  test: { exclude: [...configDefaults.exclude, 'src/contract/**'] },
});
