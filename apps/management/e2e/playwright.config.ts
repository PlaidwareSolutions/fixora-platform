import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { defineConfig, devices } from '@playwright/test';

/**
 * The management browser suite (FIX-MGMT-001 D15; the FIX-OPSW-001 review M2 form). Playwright
 * starts `next start` of the built app and drives it in Chromium. With the backend-for-frontend
 * (FIX-SEC-005 Part 2) the app's server calls the identity provider's backend API and the API, so both
 * are stubbed by the shared HTTP stubs inside the test worker (`fixtures.ts`,
 * `@fixora/test-utils/staff-session-stubs`): no shared E2E harness, no database, no network.
 *
 * Three consecutive ports from `MANAGEMENT_E2E_PORT_BASE` (5850 by default): the app, the API stub
 * and the provider stub.
 */
const BASE = Number(process.env.MANAGEMENT_E2E_PORT_BASE ?? '5850');
const PORT = BASE;
export const API_PORT = BASE + 1;
export const PROVIDER_PORT = BASE + 2;
export const WEB_ORIGIN = `http://127.0.0.1:${String(PORT)}`;
/** Served by the API stub; only the app's server calls it. */
export const API_ORIGIN = `http://127.0.0.1:${String(API_PORT)}`;
/** Served by the provider stub; only the app's server calls it. */
export const PROVIDER_ORIGIN = `http://127.0.0.1:${String(PROVIDER_PORT)}`;

const here = dirname(fileURLToPath(import.meta.url));
const appDir = resolve(here, '..');
const nextBin = createRequire(resolve(appDir, 'package.json')).resolve('next/dist/bin/next');

export default defineConfig({
  testDir: './specs',
  fullyParallel: false,
  workers: 1,
  forbidOnly: process.env.CI !== undefined,
  retries: 0,
  reporter: process.env.CI === undefined ? 'list' : [['list'], ['github']],
  timeout: 30_000,
  use: {
    // US Central time, as in vitest.config.ts
    timezoneId: 'America/Indiana/Knox',
    baseURL: WEB_ORIGIN,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    // the second desktop browser of OD-W8-26 A: the tests with this in their title
    { name: 'firefox', use: { ...devices['Desktop Firefox'] }, grep: /@second-browser/ },
  ],
  webServer: {
    command: `node ${nextBin} start --port ${String(PORT)} --hostname 127.0.0.1`,
    cwd: appDir,
    url: `${WEB_ORIGIN}/health`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      PATH: process.env.PATH ?? '',
      APP_ENV: 'development',
      SERVICE_NAME: 'management-web',
      SERVICE_VERSION: 'e2e',
      PUBLIC_APP_ENV: 'development',
      PUBLIC_API_BASE_URL: API_ORIGIN,
      PUBLIC_AUTH_PROVIDER: 'stytch',
      // the server half of the backend-for-frontend (FIX-SEC-005); fixture values, none real
      STAFF_APP_ORIGIN: WEB_ORIGIN,
      STAFF_PROVIDER_API_ORIGIN: PROVIDER_ORIGIN,
      STYTCH_PROJECT_ID: 'fixture-project-0000',
      STYTCH_SECRET: 'fixture-stytch-secret-0000',
      STYTCH_ENV: 'test',
      NEXT_TELEMETRY_DISABLED: '1',
    },
  },
});
