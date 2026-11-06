import { defineConfig, devices } from '@playwright/test';

import { WEB_ORIGIN } from './harness/ports.js';
import { webServers } from './harness/servers.js';

/**
 * The homeowner browser suites (FIX-HO-001 D14). One worker: the specs share one API composition
 * and one database. Chromium only in Wave 1 (Client Standard section 34 lists the wider matrix for
 * the release gates). Traces and screenshots on failure stay local or in the CI artefact, never a
 * credential: the fixture token is test material.
 */
export default defineConfig({
  testDir: './specs',
  fullyParallel: false,
  workers: 1,
  forbidOnly: process.env.CI !== undefined,
  retries: 0,
  reporter: process.env.CI === undefined ? 'list' : [['list'], ['github']],
  timeout: 30_000,
  use: {
    baseURL: WEB_ORIGIN,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        // FIX-HO-005: a fake camera and microphone stream, with the permission prompt answered
        launchOptions: {
          args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
        },
      },
    },
  ],
  webServer: webServers(),
});
