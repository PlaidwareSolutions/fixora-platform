import { defineFixoraTestConfig } from '@fixora/test-utils/vitest';

// component tests render to static markup in Node (no DOM library, plan D15): `.test.tsx` joins the
// shared `.test.ts` pattern, and JSX is compiled with the automatic runtime (Vite 8 reads `oxc`, not `esbuild`)
export default defineFixoraTestConfig({
  oxc: { jsx: { runtime: 'automatic' } },
  test: { include: ['src/**/*.test.{ts,tsx}'] },
});
