import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { CONTRACTOR_ORIGIN, contractorServer } from './contractor.js';
import { managementServer, operationsServer } from './operations.js';
import {
  API_ORIGIN,
  CONTROL_ORIGIN,
  E2E_PORTS,
  IDP_WEB_ORIGIN,
  IDP_WEB_READY_URL,
  STORAGE_ORIGIN,
  TECHNICIAN_WEB_ORIGIN,
  WEB_ORIGIN,
} from './ports.js';

/**
 * The two servers of the harness (FIX-HO-001 D14), as Playwright `webServer` entries: Playwright
 * starts each by path, waits for its readiness URL and stops it after the run. Nothing here imports
 * an application (`REPO_APP_AS_DEPENDENCY`); both are built first by `turbo run test:e2e`
 * (`@fixora/api#build:e2e`, `@fixora/homeowner-web#build`).
 *
 * - the E2E API composition `apps/api/dist/e2e/test-support/e2e-server.js` over `DATABASE_URL`;
 * - `next start` of the built homeowner app with the fixture sign-in provider (development only).
 */

/**
 * The servers' output goes to files so the browser specs can search it for secrets (FIX-HO-021
 * AC-08: no password, code or token in any server log). One directory per run.
 */
// the run id is set once by the first process that loads this module (the runner) and inherited by
// its workers, so one run has one directory and an old run's files are never read
process.env.E2E_LOG_RUN ??= String(Date.now());
export const SERVER_LOG_DIR = resolve(
  tmpdir(),
  `fixora-e2e-logs-${String(E2E_PORTS.api)}-${process.env.E2E_LOG_RUN}`,
);

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');

function databaseUrl(): string {
  const value = process.env.DATABASE_URL;
  if (value === undefined || value === '') {
    throw new Error(
      'DATABASE_URL must name a dedicated test database; the E2E harness fails closed without it',
    );
  }
  return value;
}

export interface WebServerEntry {
  readonly command: string;
  readonly cwd: string;
  readonly url: string;
  readonly env: Record<string, string>;
  readonly reuseExistingServer: boolean;
  readonly timeout: number;
  readonly stdout: 'pipe' | 'ignore';
  readonly stderr: 'pipe' | 'ignore';
}

/** The homeowner app's runtime configuration under test: public keys only reach the browser. */
export const HOMEOWNER_ENV: Readonly<Record<string, string>> = Object.freeze({
  APP_ENV: 'development',
  SERVICE_NAME: 'homeowner-web',
  SERVICE_VERSION: 'e2e',
  PUBLIC_APP_ENV: 'development',
  PUBLIC_API_BASE_URL: API_ORIGIN,
  PUBLIC_AUTH_PROVIDER: 'fixture',
  PUBLIC_STORAGE_ORIGIN: STORAGE_ORIGIN,
  // FIX-HO-023: the label photo is offered; the E2E API has no reader, so its specs script the answer
  PUBLIC_LABEL_PHOTO: 'on',
  NEXT_TELEMETRY_DISABLED: '1',
});

/**
 * FIX-HO-021 D10: the same build composed with the identity provider adapter (`stytch`); the browser
 * specs inject a stand-in for the vendor's SDK, so no network call leaves the machine. The token is
 * a well-formed test token, not a project.
 */
export const HOMEOWNER_IDP_ENV: Readonly<Record<string, string>> = Object.freeze({
  ...HOMEOWNER_ENV,
  PUBLIC_AUTH_PROVIDER: 'stytch',
  PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN: 'public-token-test-e2e-standin-0001',
});

/** FIX-TECH-001: the technician app's runtime configuration under test (fixture provider, development only). */
export const TECHNICIAN_ENV: Readonly<Record<string, string>> = Object.freeze({
  APP_ENV: 'development',
  SERVICE_NAME: 'technician-web',
  SERVICE_VERSION: 'e2e',
  PUBLIC_APP_ENV: 'development',
  PUBLIC_API_BASE_URL: API_ORIGIN,
  PUBLIC_AUTH_PROVIDER: 'fixture',
  // FIX-TECH-010 D-6: the loopback storage the evidence photos go to (test-only, like the homeowner's)
  PUBLIC_STORAGE_ORIGIN: STORAGE_ORIGIN,
  // FIX-TECH-023: the label photo is offered; the E2E API has no reader, so its specs script the answer
  PUBLIC_LABEL_PHOTO: 'on',
  NEXT_TELEMETRY_DISABLED: '1',
});

export function webServers(): WebServerEntry[] {
  const path = process.env.PATH ?? '';
  mkdirSync(SERVER_LOG_DIR, { recursive: true });
  const log = (name: string): string => `>> '${resolve(SERVER_LOG_DIR, name)}' 2>&1`;
  return [
    {
      command: `node dist/e2e/test-support/e2e-server.js ${log('api.log')}`,
      cwd: resolve(root, 'apps/api'),
      url: `${CONTROL_ORIGIN}/ready`,
      env: {
        PATH: path,
        DATABASE_URL: databaseUrl(),
        E2E_API_PORT: String(E2E_PORTS.api),
        E2E_CONTROL_PORT: String(E2E_PORTS.control),
        E2E_WEB_ORIGIN: `${WEB_ORIGIN},${IDP_WEB_ORIGIN},${CONTRACTOR_ORIGIN},${TECHNICIAN_WEB_ORIGIN}`,
        E2E_STORAGE_PORT: String(E2E_PORTS.storage),
      },
      reuseExistingServer: false,
      timeout: 120_000,
      stdout: 'ignore',
      stderr: 'pipe',
    },
    {
      command: `node ${resolve(root, 'apps/homeowner/node_modules/next/dist/bin/next')} start --port ${String(E2E_PORTS.web)} --hostname 127.0.0.1 ${log('web.log')}`,
      cwd: resolve(root, 'apps/homeowner'),
      url: `${WEB_ORIGIN}/health`,
      env: { PATH: path, ...HOMEOWNER_ENV },
      reuseExistingServer: false,
      timeout: 120_000,
      stdout: 'ignore',
      stderr: 'pipe',
    },
    {
      command: `node ${resolve(root, 'apps/homeowner/node_modules/next/dist/bin/next')} start --port ${String(E2E_PORTS.webIdp)} --hostname 127.0.0.1 ${log('web-idp.log')}`,
      cwd: resolve(root, 'apps/homeowner'),
      url: IDP_WEB_READY_URL,
      env: { PATH: path, ...HOMEOWNER_IDP_ENV },
      reuseExistingServer: false,
      timeout: 120_000,
      stdout: 'ignore',
      stderr: 'pipe',
    },
    {
      command: `node ${resolve(root, 'apps/technician/node_modules/next/dist/bin/next')} start --port ${String(E2E_PORTS.webTechnician)} --hostname 127.0.0.1 ${log('web-technician.log')}`,
      cwd: resolve(root, 'apps/technician'),
      url: `${TECHNICIAN_WEB_ORIGIN}/health`,
      env: { PATH: path, ...TECHNICIAN_ENV },
      reuseExistingServer: false,
      timeout: 120_000,
      stdout: 'ignore',
      stderr: 'pipe',
    },
    contractorServer(path, log('web-contractor.log')),
    operationsServer(path, log('web-operations.log')),
    managementServer(path, log('web-management.log')),
  ];
}
