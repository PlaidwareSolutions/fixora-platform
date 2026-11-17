import { defineConfig, devices } from '@playwright/test';

import { readStagingGate } from './staging/staging-gate.js';

/**
 * The Staging browser proofs (FIX-VS-002 Part 2). Run by hand only (`pnpm --filter
 * @fixora/e2e-tests test:e2e:staging`), never by `pnpm test:e2e` and never by CI: this config is
 * not the default one and nothing in CI names it. There is no web server to start (the target is
 * Staging itself). Without the opt-in (see `staging/staging-gate.ts`) every spec skips cleanly.
 * Mobile only: a Pixel 7 profile on Chromium with the fake camera and microphone stream, so the
 * recording runs without a device. **Trace, screenshot and video are OFF, and must stay off**: a
 * Playwright trace records every typed value, so a failing run with `retain-on-failure` would write
 * the synthetic account's password into `test-results trace.zip` (proved with a canary fill, and
 * it holds for a hand-made `browser.newContext()` too). The failure evidence of a Staging run is the
 * list reporter's output and the annotations (case id, correlation id). The test
 * `scripts/staging-e2e-config.test.mjs` fails if any of the three is ever not 'off'.
 */
const gate = readStagingGate();

export default defineConfig({
  testDir: './staging',
  testMatch: /.*\.staging\.spec\.ts$/,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'list',
  timeout: 180_000,
  use: {
    baseURL: gate?.origin,
    trace: 'off',
    screenshot: 'off',
    video: 'off',
  },
  projects: [
    {
      name: 'staging-mobile',
      use: {
        ...devices['Pixel 7'],
        launchOptions: {
          args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
        },
      },
    },
  ],
});
