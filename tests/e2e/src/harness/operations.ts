import { randomUUID } from 'node:crypto';
import { type IncomingMessage, createServer } from 'node:http';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { TestPrincipal } from './control.js';
import { API_ORIGIN, E2E_PORTS, STORAGE_ORIGIN } from './ports.js';

/**
 * The Operations app of the E2E harness (FIX-VS-009, completion box 3), in its own file so the
 * homeowner servers stay as they are. The built app runs against the REAL E2E API: every screen
 * answer comes from the real routes and PostgreSQL.
 *
 * The staff app signs in through its own server, which calls the identity provider's backend API, so
 * the vendor alone is replaced: `startStaffProvider` answers the few provider calls on a loopback
 * port and hands out the session of a principal the control server minted, as the fixture sign-in
 * adapter does for the other apps. It answers no Fixora API request.
 */
export const OPERATIONS_ORIGIN = `http://127.0.0.1:${String(E2E_PORTS.operations)}`;
/** FIX-VS-012 Part 2a: the Management app of the harness, composed the same way. */
export const MANAGEMENT_ORIGIN = `http://127.0.0.1:${String(E2E_PORTS.management)}`;
const STAFF_PROVIDER_ORIGIN = `http://127.0.0.1:${String(E2E_PORTS.staffProvider)}`;
const CODE = '123456';

const STAFF_ENV: Readonly<Record<string, string>> = Object.freeze({
  APP_ENV: 'development',
  SERVICE_VERSION: 'e2e',
  PUBLIC_APP_ENV: 'development',
  PUBLIC_API_BASE_URL: API_ORIGIN,
  PUBLIC_AUTH_PROVIDER: 'stytch',
  STAFF_PROVIDER_API_ORIGIN: STAFF_PROVIDER_ORIGIN,
  // fixture values, none real
  STYTCH_PROJECT_ID: 'fixture-project-0000',
  STYTCH_SECRET: 'fixture-stytch-secret-0000',
  STYTCH_ENV: 'test',
  NEXT_TELEMETRY_DISABLED: '1',
});

const OPERATIONS_ENV: Readonly<Record<string, string>> = Object.freeze({
  ...STAFF_ENV,
  SERVICE_NAME: 'operations-web',
  STAFF_APP_ORIGIN: OPERATIONS_ORIGIN,
  PUBLIC_EVIDENCE_ORIGIN: STORAGE_ORIGIN,
  PUBLIC_CONTRACTOR_APP_ORIGIN: 'https://contractor.example.test',
});

const MANAGEMENT_ENV: Readonly<Record<string, string>> = Object.freeze({
  ...STAFF_ENV,
  SERVICE_NAME: 'management-web',
  STAFF_APP_ORIGIN: MANAGEMENT_ORIGIN,
});

const root = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..', '..', '..');

/** The `next start` entry of a built staff app, as a Playwright `webServer`. */
function staffServer(
  app: 'operations' | 'management',
  env: Readonly<Record<string, string>>,
  path: string,
  log: string,
) {
  return {
    command: `node ${resolve(root, `apps/${app}/node_modules/next/dist/bin/next`)} start --port ${String(E2E_PORTS[app])} --hostname 127.0.0.1 ${log}`,
    cwd: resolve(root, `apps/${app}`),
    url: `http://127.0.0.1:${String(E2E_PORTS[app])}/health`,
    env: { PATH: path, ...env },
    reuseExistingServer: false,
    timeout: 120_000,
    stdout: 'ignore' as const,
    stderr: 'pipe' as const,
  };
}

export const operationsServer = (path: string, log: string) =>
  staffServer('operations', OPERATIONS_ENV, path, log);
export const managementServer = (path: string, log: string) =>
  staffServer('management', MANAGEMENT_ENV, path, log);

export interface StaffProvider {
  /** A work address and code that sign in as `principal`. */
  accountOf(principal: TestPrincipal): { readonly email: string; readonly code: string };
  close(): Promise<void>;
}

async function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString('utf8');
  return text === '' ? {} : (JSON.parse(text) as Record<string, unknown>);
}

/** Starts the identity provider stand-in (the answers' shapes: `@fixora/test-utils/staff-session-stubs`). */
export async function startStaffProvider(): Promise<StaffProvider> {
  const accounts = new Map<string, TestPrincipal>();
  const startedAt = new Date().toISOString();
  const userOf = (principal: TestPrincipal) => ({
    user_id: principal.subject,
    status: 'active',
    totps: [{ totp_id: `totp-${principal.subject}`, verified: true }],
  });
  const sessionOf = (id: string, principal: TestPrincipal) => ({
    status_code: 200,
    user_id: principal.subject,
    session_token: id,
    // the form the E2E API takes the same principal by (`createMintingProvider`)
    session_jwt: `e2e.${principal.token}.session`,
    session: { session_id: id, user_id: principal.subject, started_at: startedAt },
    user: userOf(principal),
  });
  const server = createServer((request, response) => {
    void (async () => {
      const path = new URL(request.url ?? '/', STAFF_PROVIDER_ORIGIN).pathname;
      const sent = await readJson(request);
      const send = (status: number, body: unknown): void => {
        response.writeHead(status, { 'content-type': 'application/json' });
        response.end(JSON.stringify(body));
      };
      const refuse = (type: string): void => {
        send(type.endsWith('not_found') ? 404 : 401, { status_code: 401, error_type: type });
      };
      if (path === '/v1/otps/email/send') {
        const id = String(sent.email).split('@')[0] ?? '';
        if (accounts.has(id)) send(200, { status_code: 200, email_id: id });
        else refuse('email_not_found');
        return;
      }
      if (path === '/v1/otps/authenticate') {
        const id = String(sent.method_id);
        const principal = accounts.get(id);
        if (principal === undefined || sent.code !== CODE) refuse('otp_code_not_found');
        else send(200, sessionOf(id, principal));
        return;
      }
      if (path === '/v1/sessions/authenticate') {
        const id = String(sent.session_token);
        const principal = accounts.get(id);
        if (principal === undefined) refuse('session_not_found');
        else send(200, sessionOf(id, principal));
        return;
      }
      if (path === '/v1/sessions/revoke') {
        send(200, { status_code: 200 });
        return;
      }
      const user = [...accounts.values()].find(
        (p) => path === `/v1/users/${encodeURIComponent(p.subject)}`,
      );
      if (user === undefined) refuse('user_not_found');
      else send(200, { status_code: 200, ...userOf(user) });
    })().catch(() => {
      response.destroy();
    });
  });
  await new Promise<void>((done, failed) => {
    server.once('error', failed);
    server.listen(E2E_PORTS.staffProvider, '127.0.0.1', done);
  });
  return Object.freeze({
    accountOf(principal: TestPrincipal) {
      const id = `staff-${randomUUID()}`;
      accounts.set(id, principal);
      return { email: `${id}@example.test`, code: CODE };
    },
    close: () =>
      new Promise<void>((done) => {
        server.close(() => {
          done();
        });
        server.closeAllConnections();
      }),
  });
}
