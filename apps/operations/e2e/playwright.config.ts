import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { defineConfig, devices } from '@playwright/test';

/**
 * The operations browser suite (FIX-OPSW-001 review M2). Playwright starts `next start` of the built
 * app and drives it in Chromium. With the backend-for-frontend (FIX-SEC-005) the app's server calls
 * the identity provider's backend API and the API, so both are stubbed by HTTP servers on loopback
 * ports inside the test worker (see `fixtures.ts`): no shared E2E harness, no database, no network.
 * The stubs prove the app's behaviour against the contract's envelopes; they do not prove the
 * provider or the API.
 *
 * Four consecutive ports from `OPERATIONS_E2E_PORT_BASE` (3121 by default): the app, the API stub,
 * the provider stub and the storage origin (never served; `route()` answers it in the browser).
 */
const BASE = Number(process.env.OPERATIONS_E2E_PORT_BASE ?? '3121');
const PORT = BASE;
export const API_PORT = BASE + 1;
export const PROVIDER_PORT = BASE + 2;
export const WEB_ORIGIN = `http://127.0.0.1:${String(PORT)}`;
/** Served by the API stub; only the app's server calls it. */
export const API_ORIGIN = `http://127.0.0.1:${String(API_PORT)}`;
/** Served by the provider stub; only the app's server calls it. */
export const PROVIDER_ORIGIN = `http://127.0.0.1:${String(PROVIDER_PORT)}`;
/** Never served: the evidence links point here and `route()` answers them (FIX-OPSW-005). */
export const STORAGE_ORIGIN = `http://127.0.0.1:${String(BASE + 3)}`;

/** Never served: the contractor app's address, in the invitation link staff copy (FIX-OPSW-007). */
export const CONTRACTOR_APP_ORIGIN = 'https://contractor.example.test';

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
      SERVICE_NAME: 'operations-web',
      SERVICE_VERSION: 'e2e',
      PUBLIC_APP_ENV: 'development',
      PUBLIC_API_BASE_URL: API_ORIGIN,
      PUBLIC_EVIDENCE_ORIGIN: STORAGE_ORIGIN,
      // the invitation link is only shown, never opened (FIX-OPSW-007 Part 2)
      PUBLIC_CONTRACTOR_APP_ORIGIN: CONTRACTOR_APP_ORIGIN,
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
