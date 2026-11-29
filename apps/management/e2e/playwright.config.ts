import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { defineConfig, devices } from '@playwright/test';

/**
 * The management browser suite (FIX-MGMT-001 D15; the FIX-OPSW-001 review M2 form). Ports 5850
 * (the app) and 5851 (the API origin, never served) are this lane's range. Playwright starts `next start` of the built
 * app and drives it in Chromium. The identity provider and the API are stubbed in the browser with
 * `route()` (see `fixtures.ts`): no shared E2E harness, no database, no network. The stubs prove the
 * app's behaviour against the contract's envelopes; they do not prove the provider or the API.
 */
const PORT = 5850;
export const WEB_ORIGIN = `http://127.0.0.1:${String(PORT)}`;
/** Never served: every request to it is answered by `route()`. */
export const API_ORIGIN = 'http://127.0.0.1:5851';
export const PUBLIC_TOKEN = 'public-token-test-0123456789abcdef';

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
  use: { baseURL: WEB_ORIGIN, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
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
      PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN: PUBLIC_TOKEN,
      NEXT_TELEMETRY_DISABLED: '1',
    },
  },
});
