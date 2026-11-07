import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { defineConfig, devices } from '@playwright/test';

/**
 * The operations browser suite (FIX-OPSW-001 review M2). Playwright starts `next start` of the built
 * app and drives it in Chromium. The identity provider and the API are stubbed in the browser with
 * `route()` (see `fixtures.ts`): no shared E2E harness, no database, no network. The stubs prove the
 * app's behaviour against the contract's envelopes; they do not prove the provider or the API.
 */
const PORT = 3121;
export const WEB_ORIGIN = `http://127.0.0.1:${String(PORT)}`;
/** Never served: every request to it is answered by `route()`. */
export const API_ORIGIN = 'http://127.0.0.1:3922';
/** Never served: the evidence links point here and `route()` answers them (FIX-OPSW-005). */
export const STORAGE_ORIGIN = 'http://127.0.0.1:3923';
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
      SERVICE_NAME: 'operations-web',
      SERVICE_VERSION: 'e2e',
      PUBLIC_APP_ENV: 'development',
      PUBLIC_API_BASE_URL: API_ORIGIN,
      PUBLIC_EVIDENCE_ORIGIN: STORAGE_ORIGIN,
      PUBLIC_AUTH_PROVIDER: 'stytch',
      PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN: PUBLIC_TOKEN,
      NEXT_TELEMETRY_DISABLED: '1',
    },
  },
});
