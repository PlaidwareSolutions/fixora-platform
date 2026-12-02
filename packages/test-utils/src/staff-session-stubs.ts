import { type IncomingMessage, type Server, type ServerResponse, createServer } from 'node:http';

/**
 * `@fixora/test-utils/staff-session-stubs` (FIX-SEC-005 Part 2, P2-D5): the browser suites' stubs of
 * the identity provider's backend API and of the API for the staff applications' backend-for-frontend,
 * shared by `apps/operations` and `apps/management` so neither keeps a copy. Both are HTTP servers on
 * loopback ports inside the Playwright worker process, which the app's Next.js server is configured
 * with; each test gets a fresh state object it reads and sets. The provider's answers follow the
 * shapes its public reference documents for the calls the server adapter makes; they are unverified
 * against a live project, like the adapter itself (G-SEC-005-1). Test-time only.
 */

export interface MeAnswer {
  readonly status: number;
  readonly body: unknown;
}

/** A custom answer of the API stub for a request that is not `GET /api/v1/me` (FIX-OPSW-005). */
export interface ApiAnswer {
  readonly status: number;
  readonly body: unknown;
  readonly headers?: Record<string, string>;
  /** Hold the answer for this many milliseconds (a slow server). */
  readonly delayMs?: number;
  /**
   * FIX-OPSW-014: answer 200 `text/event-stream` and hand the open connection to the stub, which
   * writes events to it. `body` is not sent. Every open connection is ended when the next test starts.
   */
  readonly stream?: (connection: StubStreamConnection) => void;
}

/** One open event stream of the API stub. */
export interface StubStreamConnection {
  /** Writes text as it is (an event, a comment). */
  write(text: string): void;
  /** Ends the stream as a server does at its lifetime. */
  end(): void;
  /** Breaks the connection (a network fault). */
  destroy(): void;
  /** The client left, or the stub ended or broke the stream. */
  readonly closed: boolean;
}

export interface ApiRequestView {
  readonly method: string;
  readonly path: string;
  /** The query string's parameters (FIX-OPSW-007: the block and history reads name their subject there). */
  readonly query: Readonly<Record<string, string>>;
  readonly headers: Record<string, string>;
  readonly body: unknown;
}

export interface Stubs {
  /** Requests that reached the API, as `METHOD path` (sent by the app's server). */
  readonly apiRequests: string[];
  /** Requests that reached the provider's backend API, as `METHOD path` without `/v1`. */
  readonly providerRequests: string[];
  /** The `authorization` header of every request that reached the API. */
  readonly apiAuthorizations: string[];
  /** The `authorization` header of each `GET /api/v1/me`. */
  readonly meAuthorizations: string[];
  /** Session JWTs the provider stub has issued. */
  readonly issuedJwts: string[];
  /** What `GET /api/v1/me` answers next. */
  me: MeAnswer;
  /** The provider refuses the one-time code. */
  codeFails: boolean;
  /** The provider cannot send the code. */
  sendFails: boolean;
  /** Answers every API request but `GET /api/v1/me`; unset: 404 as before. */
  handler: ((request: ApiRequestView) => ApiAnswer | undefined) | undefined;
  /**
   * FIX-SEC-004: the API refuses every `/manage` call with `AUTH_MULTI_FACTOR_REQUIRED` unless its
   * bearer is a session JWT the provider issued after a TOTP code (as the real pipeline does from
   * the verdict's factors).
   */
  requireSecondFactor: boolean;
  /** FIX-SEC-004: the API refuses every `/manage` call with `AUTH_SESSION_TOO_OLD`. */
  sessionTooOld: boolean;
  /** Session JWTs whose session holds a TOTP factor. */
  readonly secondFactorJwts: string[];
  /** The person already has a verified authenticator (the provider's `user.totps`). */
  totpEnrolled: boolean;
  /** The provider project offers TOTP (the owner's Part 2 setting). */
  totpEnabled: boolean;
  /** Another tab enrols while this one starts (a conflict): the create is refused, the user enrolled. */
  enrolElsewhereOnCreate: boolean;
  /** The login-only send knows no user for the address. */
  unknownAddress: boolean;
}

/** The TOTP fixture of the provider stub; none is real key material. */
export const TOTP_SECRET = 'JBSWY3DPEHPK3PXPFIXTURE';
export const TOTP_RECOVERY = ['rcv1-aaaa-bbbb', 'rcv2-cccc-dddd'];
export const TOTP_CODE = '246810';
const QR_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

let jwtCount = 0;
function jwt(): string {
  const part = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url');
  // a fresh id each time, so a JWT issued before the second factor never equals one issued after it
  jwtCount += 1;
  return `${part({ alg: 'none' })}.${part({ exp: Math.floor(Date.now() / 1000) + 3600, jti: jwtCount })}.sig`;
}

function sessionBody(withTotp = false, totpEnrolled = false): Record<string, unknown> {
  const now = new Date().toISOString();
  return {
    status_code: 200,
    request_id: 'request-test-1',
    user_id: 'user-test-1',
    method_id: 'email-test-1',
    session_token: 'session-token-test-0123456789',
    session_jwt: jwt(),
    session: {
      session_id: 'session-test-1',
      user_id: 'user-test-1',
      started_at: now,
      last_accessed_at: now,
      expires_at: new Date(Date.now() + 8 * 3_600_000).toISOString(),
      attributes: {},
      authentication_factors: [
        { type: 'email_otp', delivery_method: 'email', last_authenticated_at: now },
        ...(withTotp
          ? [{ type: 'totp', delivery_method: 'authenticator_app', last_authenticated_at: now }]
          : []),
      ],
    },
    user: userBody(totpEnrolled),
  };
}

function userBody(totpEnrolled: boolean): Record<string, unknown> {
  return {
    user_id: 'user-test-1',
    status: 'active',
    emails: [{ email_id: 'email-1', email: 'staff@example.test', verified: true }],
    totps: totpEnrolled ? [{ totp_id: 'totp-test-1', verified: true }] : [],
  };
}

const failure = (status: number, type: string): unknown => ({
  status_code: status,
  request_id: 'r',
  error_type: type,
  error_message: 'x',
  error_url: 'https://example.test/x',
});

function send(
  response: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): void {
  response.writeHead(status, {
    'content-type': 'application/json',
    'cache-control': 'no-store',
    ...headers,
  });
  response.end(JSON.stringify(body));
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString('utf8');
  if (text === '') return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function headersOf(request: IncomingMessage): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(request.headers)) {
    if (typeof value === 'string') out[name] = value;
  }
  return out;
}

/** The state of the test that is running; the servers answer from it. */
let current: Stubs | undefined;
/** Whether the provider session holds a TOTP factor (reset by every `stub()` and at sign-out). */
let sessionHasTotp = false;
let servers: Promise<Server[]> | undefined;
/** The event streams still open, ended when the next test starts. */
const openStreams = new Set<ServerResponse>();
let options: StaffSessionStubOptions | undefined;

async function apiHandler(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const stubs = current;
  const method = request.method ?? 'GET';
  const url = new URL(request.url ?? '/', 'http://stub');
  const path = url.pathname;
  const query = Object.fromEntries(url.searchParams);
  const body = await readJson(request);
  if (stubs === undefined) {
    send(response, 503, { error: { code: 'API_NOT_READY', message: 'x', retryable: true } });
    return;
  }
  stubs.apiRequests.push(`${method} ${path}`);
  const authorization = request.headers.authorization ?? '';
  stubs.apiAuthorizations.push(authorization);
  if (method === 'GET' && path === '/api/v1/me') {
    stubs.meAuthorizations.push(authorization);
    send(response, stubs.me.status, stubs.me.body);
    return;
  }
  if (path.startsWith('/api/v1/manage/')) {
    const bearer = authorization.replace(/^Bearer /, '');
    const refusal = stubs.sessionTooOld
      ? 'AUTH_SESSION_TOO_OLD'
      : stubs.requireSecondFactor && !stubs.secondFactorJwts.includes(bearer)
        ? 'AUTH_MULTI_FACTOR_REQUIRED'
        : undefined;
    if (refusal !== undefined) {
      send(response, 401, {
        error: { code: refusal, message: 'x', retryable: false, details: {} },
      });
      return;
    }
  }
  const answer = stubs.handler?.({ method, path, query, headers: headersOf(request), body });
  if (answer !== undefined) {
    if (answer.delayMs !== undefined) await new Promise((r) => setTimeout(r, answer.delayMs));
    if (answer.stream !== undefined) {
      response.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-store',
      });
      response.flushHeaders();
      openStreams.add(response);
      response.on('close', () => {
        openStreams.delete(response);
      });
      answer.stream({
        write: (text) => {
          if (!response.writableEnded && !response.destroyed) response.write(text);
        },
        end: () => {
          response.end();
        },
        destroy: () => {
          response.destroy();
        },
        get closed() {
          return response.writableEnded || response.destroyed;
        },
      });
      return;
    }
    send(response, answer.status, answer.body, answer.headers);
    return;
  }
  if (options !== undefined && method === 'GET' && path === options.admission.path) {
    // the app's second admission read (FIX-SEC-004 D7): its empty answer by default
    send(response, 200, options.admission.body);
    return;
  }
  send(response, 404, { error: { code: 'NOT_FOUND', message: 'x', retryable: false } });
}

async function providerHandler(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const stubs = current;
  const method = request.method ?? 'GET';
  const path = new URL(request.url ?? '/', 'http://stub').pathname;
  const sent = (await readJson(request)) as Record<string, unknown> | undefined;
  if (stubs === undefined) {
    send(response, 503, failure(503, 'unavailable'));
    return;
  }
  stubs.providerRequests.push(`${method} ${path.replace(/^\/v1/, '')}`);
  // the server adapter authenticates with the project id and secret (basic), never a public token
  if (!/^Basic [A-Za-z0-9+/=]+$/.test(request.headers.authorization ?? '')) {
    send(response, 401, failure(401, 'unauthorized_credentials'));
    return;
  }
  if (path === '/v1/otps/email/send') {
    // the login-only send (FIX-SEC-004 D14): an unknown address is refused by the provider
    if (stubs.sendFails) send(response, 500, failure(500, 'internal_server_error'));
    else if (stubs.unknownAddress) send(response, 404, failure(404, 'email_not_found'));
    else
      send(response, 200, { status_code: 200, email_id: 'email-test-1', user_id: 'user-test-1' });
  } else if (path === '/v1/otps/authenticate') {
    if (stubs.codeFails || sent?.method_id !== 'email-test-1') {
      send(response, 401, failure(401, 'otp_code_not_found'));
    } else {
      const body = sessionBody(sessionHasTotp, stubs.totpEnrolled);
      stubs.issuedJwts.push(String(body.session_jwt));
      if (sessionHasTotp) stubs.secondFactorJwts.push(String(body.session_jwt));
      send(response, 200, body);
    }
  } else if (path === '/v1/sessions/authenticate') {
    const body = sessionBody(sessionHasTotp, stubs.totpEnrolled);
    stubs.issuedJwts.push(String(body.session_jwt));
    if (sessionHasTotp) stubs.secondFactorJwts.push(String(body.session_jwt));
    send(response, 200, body);
  } else if (path === '/v1/sessions/revoke') {
    sessionHasTotp = false;
    send(response, 200, { status_code: 200 });
  } else if (path === '/v1/users/user-test-1' && method === 'GET') {
    send(response, 200, { status_code: 200, ...userBody(stubs.totpEnrolled) });
  } else if (path === '/v1/totps' && method === 'POST') {
    if (stubs.enrolElsewhereOnCreate) {
      stubs.totpEnrolled = true;
      send(response, 400, failure(400, 'totp_already_exists'));
    } else if (!stubs.totpEnabled) {
      send(response, 400, failure(400, 'totp_not_enabled'));
    } else {
      send(response, 200, {
        status_code: 200,
        totp_id: 'totp-test-1',
        secret: TOTP_SECRET,
        qr_code: QR_PNG,
        recovery_codes: TOTP_RECOVERY,
        user_id: 'user-test-1',
      });
    }
  } else if (path === '/v1/totps/authenticate') {
    if (sent?.totp_code !== TOTP_CODE || sent.session_token !== 'session-token-test-0123456789') {
      send(response, 401, failure(401, 'otp_code_not_found'));
    } else {
      sessionHasTotp = true;
      stubs.totpEnrolled = true;
      const body: Record<string, unknown> = { ...sessionBody(true, true), totp_id: 'totp-test-1' };
      stubs.issuedJwts.push(String(body.session_jwt));
      stubs.secondFactorJwts.push(String(body.session_jwt));
      send(response, 200, body);
    }
  } else {
    send(response, 404, failure(404, 'not_found'));
  }
}

function listen(port: number, handler: typeof apiHandler): Promise<Server> {
  const server = createServer((request, response) => {
    handler(request, response).catch(() => {
      if (!response.headersSent) send(response, 500, failure(500, 'stub_error'));
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.unref();
      resolve(server);
    });
  });
}

/**
 * Starts the two stub servers once per worker process, on the app's ports. One app per worker: a
 * second call with other options is refused.
 */
function ensureServers(given: StaffSessionStubOptions): Promise<Server[]> {
  if (
    options !== undefined &&
    (options.apiPort !== given.apiPort || options.providerPort !== given.providerPort)
  ) {
    throw new Error('staff session stubs: one set of ports per worker process');
  }
  options = given;
  servers ??= Promise.all([
    listen(given.apiPort, apiHandler),
    listen(given.providerPort, providerHandler),
  ]);
  return servers;
}

export interface StaffSessionStubOptions {
  readonly apiPort: number;
  readonly providerPort: number;
  /** The app's second admission read (a staff-only read) and its answer when nothing else is set. */
  readonly admission: { readonly path: string; readonly body: unknown };
}

/**
 * Starts the stubs if needed and gives them a fresh state for one test; the caller clears the
 * browser's cookies. The returned object is the test's view and control of both stubs.
 */
export async function resetStaffSessionStubs(
  given: StaffSessionStubOptions,
  me: MeAnswer,
): Promise<Stubs> {
  await ensureServers(given);
  const stubs: Stubs = {
    apiRequests: [],
    providerRequests: [],
    apiAuthorizations: [],
    meAuthorizations: [],
    issuedJwts: [],
    me,
    codeFails: false,
    sendFails: false,
    handler: undefined,
    requireSecondFactor: false,
    sessionTooOld: false,
    secondFactorJwts: [],
    totpEnrolled: false,
    totpEnabled: true,
    enrolElsewhereOnCreate: false,
    unknownAddress: false,
  };
  sessionHasTotp = false;
  for (const stream of openStreams) stream.destroy();
  openStreams.clear();
  current = stubs;
  return stubs;
}
