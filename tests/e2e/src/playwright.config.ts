import { defineConfig, devices } from '@playwright/test';

import { TECHNICIAN_WEB_ORIGIN, WEB_ORIGIN } from './harness/ports.js';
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
      // FIX-TECH-001: the technician specs run in their own project against the technician app
      // (FIX-FUL-008: and the Fulfillment specs whose screens are the technician's)
      testIgnore: /(tech|ful)-\d+-.*\.spec\.ts$/,
      use: {
        ...devices['Desktop Chrome'],
        // FIX-HO-005: a fake camera and microphone stream, with the permission prompt answered
        launchOptions: {
          args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
        },
      },
    },
    {
      name: 'technician',
      testMatch: /(tech|ful)-\d+-.*\.spec\.ts$/,
      // tech-003 activates the technician-compliance fixture policy, which vs-003's fail-closed
      // no-policy assertion needs to be ABSENT: chromium (vs-003) always runs first
      dependencies: ['chromium'],
      use: { ...devices['Desktop Chrome'], baseURL: TECHNICIAN_WEB_ORIGIN },
    },
  ],
  webServer: webServers(),
});
