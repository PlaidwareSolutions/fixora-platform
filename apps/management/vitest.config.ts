import { defineFixoraTestConfig } from '@fixora/test-utils/vitest';

// component tests render to static markup in Node (no DOM library, plan D15): `.test.tsx` joins the
// shared `.test.ts` pattern, and JSX is compiled with the automatic runtime (Vite 8 reads `oxc`, not `esbuild`)
// times are shown in the zone of the computer: the tests run in US Central time, whatever this machine has
process.env.TZ = 'America/Winnipeg';

export default defineFixoraTestConfig({
  oxc: { jsx: { runtime: 'automatic' } },
  test: { include: ['src/**/*.test.{ts,tsx}'] },
});
