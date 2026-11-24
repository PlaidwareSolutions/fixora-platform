import { defineFixoraTestConfig } from '@fixora/test-utils/vitest';

// Unit tests only; the smoke test against real services runs through vitest.integration.config.ts.
const base = defineFixoraTestConfig();

export default {
  ...base,
  test: {
    ...base.test,
    setupFiles: ['./test/no-network.setup.ts'],
    // The toolkit and start-up tests spawn processes (stand-in and real FFmpeg binaries, the
    // worker itself); the default 5 s timed out on loaded CI runners (PR runs 45439817485 and
    // the #408 head af72a3df), and one timeout cascades into the tests after it.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    exclude: ['**/node_modules/**', '**/dist/**', 'src/**/*.integration.test.ts'],
  },
};
