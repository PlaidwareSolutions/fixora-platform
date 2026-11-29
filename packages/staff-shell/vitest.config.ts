import { defineFixoraTestConfig } from '@fixora/test-utils/vitest';

// component tests render to static markup in Node (no DOM library), as in the two staff apps
export default defineFixoraTestConfig({
  oxc: { jsx: { runtime: 'automatic' } },
  test: { include: ['src/**/*.test.{ts,tsx}'] },
});
