import AxeBuilder from '@axe-core/playwright';
import { type Page, type Route, expect, test as base } from '@playwright/test';

import { API_ORIGIN } from './playwright.config';

/**
 * Browser-side stubs of the identity provider and the API (FIX-MGMT-001 D15; copied from the
 * Operations suite, FIX-OPSW-001 review M2). The provider's
 * answers follow the shapes its public reference documents for the calls the adapter makes; they are
 * unverified against a live project, like the adapter itself.
 */

const ENTRY = 'policy-version.read';

export interface MeAnswer {
  readonly status: number;
  readonly body: unknown;
}

export const STAFF_ME: MeAnswer = {
  status: 200,
  body: {
    data: {
      registered: true,
      user_id: '11111111-1111-4111-8111-111111111111',
      account_status: 'ACTIVE',
      version: 1,
      households: [],
      permissions: [ENTRY],
    },
    meta: {},
  },
};

export const HOMEOWNER_ME: MeAnswer = {
  status: 200,
  body: {
    data: {
      registered: true,
      user_id: '22222222-2222-4222-8222-222222222222',
      account_status: 'ACTIVE',
      version: 1,
      households: [
        { household_id: '33333333-3333-4333-8333-333333333333', household_role: 'owner' },
      ],
      permissions: ['account.read'],
    },
    meta: {},
  },
};

export const FORBIDDEN_ME: MeAnswer = {
  status: 403,
  body: { error: { code: 'AUTH_FORBIDDEN', message: 'x', retryable: false, details: {} } },
};

/**
 * `test` fails a test that logs a browser console error or throws a page error, unless the test
 * declares it expected (`expectConsoleErrors(pattern)`): a provider or API shape the stubs get wrong
 * shows up as a console error, not as a silent pass.
 */
export const test = base.extend<{ consoleErrors: string[] }>({
  consoleErrors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on('console', (message) => {
        if (message.type() === 'error') errors.push(message.text());
      });
      page.on('pageerror', (error) => {
        errors.push(error.message);
      });
      await use(errors);
      const allowed = test
        .info()
        .annotations.filter((note) => note.type === 'expect-console-errors')
        .map((note) => new RegExp(note.description ?? '$^'));
      const unexpected = errors.filter((text) => !allowed.some((pattern) => pattern.test(text)));
      expect(unexpected, 'unexpected browser console errors').toEqual([]);
    },
    { auto: true },
  ],
});

/** Declares the console errors a test expects (the browser's own report of a 4xx or 5xx it was sent). */
export function expectConsoleErrors(pattern: RegExp): void {
  test.info().annotations.push({ type: 'expect-console-errors', description: pattern.source });
}

/** A custom answer of the API stub for a request that is not `GET /api/v1/me` (FIX-OPSW-005). */
export interface ApiAnswer {
  readonly status: number;
  readonly body: unknown;
  readonly headers?: Record<string, string>;
  /** Hold the answer for this many milliseconds (a slow server). */
  readonly delayMs?: number;
}

export interface ApiRequestView {
  readonly method: string;
  readonly path: string;
  readonly headers: Record<string, string>;
  readonly body: unknown;
}

export interface Stubs {
  /** Requests that reached the API origin, as `METHOD path`. */
  readonly apiRequests: string[];
  /** Requests that reached the provider. */
  readonly providerRequests: string[];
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

const json = (route: Route, status: number, body: unknown, headers: Record<string, string> = {}) =>
  route.fulfill({
    status,
    contentType: 'application/json',
    headers: { 'cache-control': 'no-store', ...headers },
    body: JSON.stringify(body),
  });

export async function stub(page: Page, me: MeAnswer): Promise<Stubs> {
  const stubs: Stubs = {
    apiRequests: [],
    providerRequests: [],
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
  /** Whether the provider session holds a TOTP factor (reset at sign-out). */
  let sessionHasTotp = false;

  await page.route(`${API_ORIGIN}/**`, async (route) => {
    const request = route.request();
    const cors = {
      'access-control-allow-origin': new URL(page.url()).origin,
      'access-control-allow-headers': request.headers()['access-control-request-headers'] ?? '*',
      'access-control-allow-methods': 'GET, POST, OPTIONS',
    };
    if (request.method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: cors });
      return;
    }
    const path = new URL(request.url()).pathname;
    stubs.apiRequests.push(`${request.method()} ${path}`);
    if (request.method() === 'GET' && path === '/api/v1/me') {
      stubs.meAuthorizations.push(request.headers().authorization ?? '');
      await json(route, stubs.me.status, stubs.me.body, cors);
      return;
    }
    if (path.startsWith('/api/v1/manage/')) {
      const bearer = (request.headers().authorization ?? '').replace(/^Bearer /, '');
      const refusal = stubs.sessionTooOld
        ? 'AUTH_SESSION_TOO_OLD'
        : stubs.requireSecondFactor && !stubs.secondFactorJwts.includes(bearer)
          ? 'AUTH_MULTI_FACTOR_REQUIRED'
          : undefined;
      if (refusal !== undefined) {
        await json(
          route,
          401,
          { error: { code: refusal, message: 'x', retryable: false, details: {} } },
          cors,
        );
        return;
      }
    }
    let parsed: unknown;
    try {
      parsed = request.postData() === null ? undefined : JSON.parse(request.postData() ?? '');
    } catch {
      parsed = undefined;
    }
    const answer = stubs.handler?.({
      method: request.method(),
      path,
      headers: request.headers(),
      body: parsed,
    });
    if (answer !== undefined) {
      if (answer.delayMs !== undefined) await new Promise((r) => setTimeout(r, answer.delayMs));
      await json(route, answer.status, answer.body, {
        ...cors,
        'access-control-expose-headers': 'idempotency-replayed, retry-after',
        ...answer.headers,
      });
      return;
    }
    if (request.method() === 'GET' && path === '/api/v1/manage/policies') {
      // FIX-MGMT-001 D4: the admission check reads the policy list after /me; empty by default
      await json(route, 200, { data: { policies: [] }, meta: {} }, cors);
      return;
    }
    await json(route, 404, { error: { code: 'NOT_FOUND', message: 'x', retryable: false } }, cors);
  });

  await page.route(/https:\/\/[a-z]+\.stytch\.com\/.*/, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const cors = {
      'access-control-allow-origin': new URL(page.url()).origin,
      'access-control-allow-credentials': 'true',
    };
    if (request.method() === 'OPTIONS') {
      await route.fulfill({
        status: 204,
        headers: {
          ...cors,
          'access-control-allow-headers':
            request.headers()['access-control-request-headers'] ?? '*',
          'access-control-allow-methods': 'GET, POST, PUT, OPTIONS',
        },
      });
      return;
    }
    stubs.providerRequests.push(`${request.method()} ${url.pathname.replace(/^\/sdk\/v1/, '')}`);
    const wrap = (data: unknown): unknown => ({ status_code: 200, request_id: 'r', data });
    if (url.pathname.includes('/projects/bootstrap/')) {
      await json(
        route,
        200,
        wrap({
          project_name: 'test',
          password_config: { luds_complexity: 0, luds_minimum_count: 0 },
          captcha_settings: { enabled: false },
          email_domains: [],
          rbac_policy: { roles: [], resources: [] },
        }),
        cors,
      );
    } else if (
      stubs.sendFails &&
      /\/otps\/email\/(login_or_create|send\/primary|send\/secondary)$/.test(url.pathname)
    ) {
      await json(route, 500, failure(500, 'internal_server_error'), cors);
    } else if (stubs.codeFails && url.pathname.endsWith('/otps/authenticate')) {
      await json(route, 401, failure(401, 'otp_code_not_found'), cors);
    } else if (url.pathname.endsWith('/otps/email/login_or_create')) {
      await json(route, 200, wrap({ method_id: 'email-test-1', user_id: 'user-test-1' }), cors);
    } else if (/\/otps\/email\/send\/(primary|secondary)$/.test(url.pathname)) {
      // the login-only send (FIX-SEC-004 D14): an unknown address is refused by the provider; the
      // SDK sends to `secondary` while it still holds a session (a re-sign-in over an ended one)
      if (stubs.unknownAddress) await json(route, 404, failure(404, 'email_not_found'), cors);
      else
        await json(route, 200, wrap({ method_id: 'email-test-1', user_id: 'user-test-1' }), cors);
    } else if (url.pathname.endsWith('/users/me')) {
      await json(route, 200, wrap(userBody(stubs.totpEnrolled)), cors);
    } else if (url.pathname.endsWith('/totps') && request.method() === 'POST') {
      if (stubs.enrolElsewhereOnCreate) {
        stubs.totpEnrolled = true;
        await json(route, 400, failure(400, 'totp_already_exists'), cors);
      } else if (!stubs.totpEnabled) {
        await json(route, 400, failure(400, 'totp_not_enabled'), cors);
      } else {
        await json(
          route,
          200,
          wrap({
            totp_id: 'totp-test-1',
            secret: TOTP_SECRET,
            qr_code: QR_PNG,
            recovery_codes: TOTP_RECOVERY,
            user_id: 'user-test-1',
            user: userBody(false),
          }),
          cors,
        );
      }
    } else if (url.pathname.endsWith('/totps/authenticate')) {
      const sent = request.postDataJSON() as { totp_code?: unknown } | null;
      if (sent?.totp_code !== TOTP_CODE) {
        await json(route, 401, failure(401, 'otp_code_not_found'), cors);
      } else {
        sessionHasTotp = true;
        stubs.totpEnrolled = true;
        const body: Record<string, unknown> = {
          ...sessionBody(true, true),
          totp_id: 'totp-test-1',
        };
        stubs.issuedJwts.push(String(body.session_jwt));
        stubs.secondFactorJwts.push(String(body.session_jwt));
        await json(route, 200, wrap(body), cors);
      }
    } else if (url.pathname.endsWith('/sessions/revoke')) {
      sessionHasTotp = false;
      await json(route, 200, wrap({}), cors);
    } else if (
      url.pathname.endsWith('/otps/authenticate') ||
      url.pathname.endsWith('/sessions/authenticate')
    ) {
      const body = sessionBody(sessionHasTotp, stubs.totpEnrolled);
      stubs.issuedJwts.push(String(body.session_jwt));
      if (sessionHasTotp) stubs.secondFactorJwts.push(String(body.session_jwt));
      await json(route, 200, wrap(body), cors);
    } else {
      await json(route, 200, wrap({}), cors);
    }
  });
  return stubs;
}

/** Signs in through the real form: email, then the code. */
export async function signInWithEmailCode(page: Page): Promise<void> {
  await page.getByLabel('Work email').fill('staff@example.test');
  await page.getByRole('button', { name: 'Email me a code' }).click();
  await page.getByLabel('The code we emailed you').fill('123456');
  await page.getByRole('button', { name: 'Continue' }).click();
}

/** axe with the WCAG 2.2 AA rule tags (OD-W8-26 A), on the page as it is now. */
export async function axe(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(
    results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`),
    'axe violations',
  ).toEqual([]);
}
