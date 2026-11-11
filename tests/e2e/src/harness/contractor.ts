import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { API_ORIGIN, STORAGE_ORIGIN, TECHNICIAN_WEB_ORIGIN } from './ports.js';

/**
 * The contractor app's server of the E2E harness (FIX-CON-001 D-11): kept in its own file so the
 * frozen homeowner ports and servers stay as they are. Fixture sign-in provider, development only.
 */
const raw = process.env.E2E_CONTRACTOR_PORT;
export const CONTRACTOR_PORT = raw === undefined || raw === '' ? 3104 : Number(raw);
if (!Number.isInteger(CONTRACTOR_PORT) || CONTRACTOR_PORT < 1 || CONTRACTOR_PORT > 65_535) {
  throw new Error('E2E_CONTRACTOR_PORT must be a port');
}

export const CONTRACTOR_ORIGIN = `http://127.0.0.1:${String(CONTRACTOR_PORT)}`;

export const CONTRACTOR_ENV: Readonly<Record<string, string>> = Object.freeze({
  APP_ENV: 'development',
  SERVICE_NAME: 'contractor-web',
  SERVICE_VERSION: 'e2e',
  PUBLIC_APP_ENV: 'development',
  PUBLIC_API_BASE_URL: API_ORIGIN,
  PUBLIC_AUTH_PROVIDER: 'fixture',
  // FIX-CON-005: the one origin a credential document is sent to (a mocked store in the specs)
  PUBLIC_STORAGE_ORIGIN: STORAGE_ORIGIN,
  // Invitation acceptance D7: the contractor app hands an invitation link to the technician app
  PUBLIC_TECHNICIAN_APP_ORIGIN: TECHNICIAN_WEB_ORIGIN,
  NEXT_TELEMETRY_DISABLED: '1',
});

const root = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..', '..', '..');

/** The `next start` entry of the built contractor app, as a Playwright `webServer`. */
export function contractorServer(path: string, log: string) {
  return {
    command: `node ${resolve(root, 'apps/contractor/node_modules/next/dist/bin/next')} start --port ${String(CONTRACTOR_PORT)} --hostname 127.0.0.1 ${log}`,
    cwd: resolve(root, 'apps/contractor'),
    url: `${CONTRACTOR_ORIGIN}/health`,
    env: { PATH: path, ...CONTRACTOR_ENV },
    reuseExistingServer: false,
    timeout: 120_000,
    stdout: 'ignore' as const,
    stderr: 'pipe' as const,
  };
}
