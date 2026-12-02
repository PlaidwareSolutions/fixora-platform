import { type Page, expect } from '@playwright/test';

import {
  APP_ORIGIN,
  STAFF_ME,
  TOTP_CODE,
  expectConsoleErrors,
  recordBrowserRequests,
  signInWithEmailCode,
  stub,
  test,
} from '../fixtures';
import { API_ORIGIN, PROVIDER_ORIGIN } from '../playwright.config';
import { FORWARDED_OPERATIONS } from '../../src/lib/server/forwarded-operations';

/**
 * FIX-SEC-005 Part 2 (AC-11 and AC-12 for `management-web`) in a real browser over `next start`: the session
 * transport of the backend-for-frontend. The provider's backend API and the API are real-shaped
 * stubs called by the app's server (`fixtures.ts`), so these tests see what the browser holds and
 * sends, and what the server sends on. AC-11: an HttpOnly first-party cookie and nothing
 * script-readable; the bearer from the server only. AC-12: the origin check on every state-changing
 * route, the cookie removed at sign-out and on the refusal for age.
 */

const COOKIE = '__Host-fixora-mgmt';
const HOME = { name: 'Management', exact: true } as const;

/** Signs in with the email code and the authenticator code, up to the shell. */
async function signInFully(page: Page) {
  const stubs = await stub(page, STAFF_ME);
  stubs.requireSecondFactor = true;
  stubs.totpEnrolled = true;
  const browser = recordBrowserRequests(page);
  await page.goto('/manage');
  await signInWithEmailCode(page);
  const code = page.getByLabel('Six-digit code from your authenticator app');
  await code.fill(TOTP_CODE);
  await code.press('Enter');
  await expect(page.getByRole('heading', HOME)).toBeVisible();
  return { stubs, browser };
}

test('AC-11: the browser holds only the HttpOnly cookie; the API gets the bearer from the server only', async ({
  page,
}) => {
  expectConsoleErrors(/Failed to load resource/); // the queue read's refusal before the code
  const { stubs, browser } = await signInFully(page);

  // nothing a page script can read: no cookie, no storage entry
  expect(await page.evaluate(() => document.cookie)).toBe('');
  expect(await page.evaluate(() => window.localStorage.length + window.sessionStorage.length)).toBe(
    0,
  );

  // exactly one cookie, host-only, Secure, HttpOnly, SameSite=Strict, bounded by the staff limit
  const cookies = await page.context().cookies();
  expect(cookies.map((c) => c.name)).toEqual([COOKIE]);
  const [cookie] = cookies;
  expect(cookie).toMatchObject({
    domain: '127.0.0.1',
    path: '/',
    httpOnly: true,
    secure: true,
    sameSite: 'Strict',
  });
  const left = (cookie?.expires ?? 0) - Date.now() / 1000;
  expect(left).toBeGreaterThan(8 * 3600 - 120);
  expect(left).toBeLessThanOrEqual(8 * 3600);

  // the browser called only its own origin: never the provider, never the API, never a vendor host
  const origins = new Set(browser.map((r) => new URL(r.url).origin));
  expect([...origins]).toEqual([APP_ORIGIN]);
  for (const forbidden of [API_ORIGIN, PROVIDER_ORIGIN]) expect(origins.has(forbidden)).toBe(false);
  expect(browser.some((r) => /stytch/i.test(r.url))).toBe(false);
  // and sent no credential header of its own
  expect(browser.filter((r) => r.headers.authorization !== undefined)).toEqual([]);

  // the API received the provider's session JWT as the bearer on every call, from the server
  expect(stubs.apiAuthorizations.length).toBeGreaterThan(0);
  for (const header of stubs.apiAuthorizations) {
    expect(stubs.issuedJwts).toContain(header.replace(/^Bearer /, ''));
  }
  // the staff reads after the code carried a JWT whose session holds the second factor
  expect(stubs.secondFactorJwts).toContain(stubs.apiAuthorizations.at(-1)?.replace(/^Bearer /, ''));
});

test('AC-12: a state-changing call from another origin, or with none, is refused and changes nothing', async ({
  page,
}) => {
  expectConsoleErrors(/Failed to load resource/);
  const { stubs } = await signInFully(page);
  const calls = { api: stubs.apiRequests.length, provider: stubs.providerRequests.length };
  const foreign = { origin: 'http://127.0.0.1:1', 'content-type': 'application/json' };

  for (const path of [
    '/session/sign-out',
    '/session/email-code',
    '/session/second-factor/challenge',
  ]) {
    const withForeign = await page.request.post(path, { headers: foreign, data: {} });
    expect(withForeign.status(), path).toBe(403);
    // the request context sends no Origin of its own: a missing Origin is refused the same way
    const withNone = await page.request.post(path, {
      headers: { 'content-type': 'application/json' },
      data: {},
    });
    expect(withNone.status(), path).toBe(403);
  }
  const crossSite = await page.request.post('/session/sign-out', {
    headers: {
      origin: APP_ORIGIN,
      'sec-fetch-site': 'cross-site',
      'content-type': 'application/json',
    },
    data: {},
  });
  expect(crossSite.status()).toBe(403);

  // nothing reached the stubs and the session still stands
  expect(stubs.apiRequests.length).toBe(calls.api);
  expect(stubs.providerRequests.length).toBe(calls.provider);
  expect((await page.context().cookies()).map((c) => c.name)).toEqual([COOKIE]);
  const state = await page.request.get('/session');
  expect(await state.json()).toMatchObject({ state: 'signed_in' });
});

test('FIX-MGMT-015 D-4: every state-changing operation this app forwards is refused from another origin, or with none, and nothing reaches the API', async ({
  page,
}) => {
  expectConsoleErrors(/Failed to load resource/);
  const { stubs } = await signInFully(page);
  const before = stubs.apiRequests.length;
  const mutations = FORWARDED_OPERATIONS.filter((operation) => operation.method !== 'GET');
  expect(mutations.length).toBeGreaterThan(20);
  for (const { method, path } of mutations) {
    const url = path.replace(/\{[^}]+\}/g, '00000000-0000-4000-8000-000000000001');
    for (const headers of [
      { origin: 'http://127.0.0.1:1', 'content-type': 'application/json' },
      { 'content-type': 'application/json' },
      { origin: APP_ORIGIN, 'sec-fetch-site': 'cross-site', 'content-type': 'application/json' },
    ]) {
      const answer = await page.request.fetch(url, { method, headers, data: {} });
      expect(answer.status(), `${method} ${url} ${JSON.stringify(headers)}`).toBe(403);
    }
  }
  expect(stubs.apiRequests.length).toBe(before);
  // the control: the same request from this app's own origin is forwarded (the refusals above are
  // the origin check, not a malformed request)
  const [first] = mutations;
  if (first === undefined) throw new Error('no mutation');
  const own = await page.request.fetch(
    first.path.replace(/\{[^}]+\}/g, '00000000-0000-4000-8000-000000000001'),
    {
      method: first.method,
      headers: { origin: APP_ORIGIN, 'content-type': 'application/json', 'idempotency-key': 'k-1' },
      data: {},
    },
  );
  expect(own.status()).not.toBe(403);
  expect(stubs.apiRequests.length).toBe(before + 1);
});

test('AC-12: an operation this app does not call is not forwarded', async ({ page }) => {
  expectConsoleErrors(/Failed to load resource/);
  const { stubs } = await signInFully(page);
  const before = stubs.apiRequests.length;
  // a real contract operation that Operations forwards and Management does not (2a review):
  // listHumanReviewQueue, GET /api/v1/manage/diagnostic-reviews
  const other = await page.request.get('/api/v1/manage/diagnostic-reviews');
  expect(other.status()).toBe(404);
  expect(stubs.apiRequests.length).toBe(before);
  expect(stubs.apiRequests).not.toContain('GET /api/v1/manage/diagnostic-reviews');
});

test('AC-12: sign-out revokes at the provider and removes the cookie', async ({ page }) => {
  expectConsoleErrors(/Failed to load resource/);
  const { stubs } = await signInFully(page);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'You are signed out' })).toBeVisible();
  expect(stubs.providerRequests).toContain('POST /sessions/revoke');
  expect(await page.context().cookies()).toEqual([]);
  const state = await page.request.get('/session');
  expect(await state.json()).toEqual({ state: 'signed_out' });
});

test('AC-12: the refusal for age removes the cookie and the server-held session', async ({
  page,
}) => {
  expectConsoleErrors(/Failed to load resource/);
  const stubs = await stub(page, STAFF_ME);
  stubs.sessionTooOld = true;
  await page.goto('/manage');
  await signInWithEmailCode(page);
  await expect(page.locator('[data-state="staff_session_limit"]')).toContainText(
    'reached its 8-hour limit',
  );
  expect(await page.context().cookies()).toEqual([]);
  expect(stubs.providerRequests).toContain('POST /sessions/revoke');
  // the old cookie value, replayed, names nothing on the server
  const state = await page.request.get('/session');
  expect(await state.json()).toEqual({ state: 'signed_out' });
});

test('AC-12: the server itself ends the session on the refusal for age, before the page reacts', async ({
  page,
}) => {
  expectConsoleErrors(/Failed to load resource/);
  const { stubs } = await signInFully(page);
  const value = (await page.context().cookies()).find((c) => c.name === COOKIE)?.value ?? '';
  stubs.sessionTooOld = true;
  const revokesBefore = stubs.providerRequests.filter((r) => r === 'POST /sessions/revoke').length;
  // a forwarded call outside the page's code: only the server can end the session here
  const refused = await page.request.get('/api/v1/manage/policies');
  expect(refused.status()).toBe(401);
  expect(refused.headers()['set-cookie']).toMatch(new RegExp(`^${COOKIE}=; Path=/; Max-Age=0;`));
  expect(stubs.providerRequests.filter((r) => r === 'POST /sessions/revoke').length).toBe(
    revokesBefore + 1,
  );
  // the old cookie value, replayed by hand, names nothing on the server any more
  const replayed = await page.request.get('/session', {
    headers: { cookie: `${COOKIE}=${value}` },
  });
  expect(await replayed.json()).toEqual({ state: 'signed_out' });
});

test('the session routes and the forwarder answer with no-store and leak no session value', async ({
  page,
}) => {
  expectConsoleErrors(/Failed to load resource/);
  await signInFully(page);
  for (const path of ['/session', '/session/second-factor', '/api/v1/me']) {
    const response = await page.request.get(path);
    expect(response.headers()['cache-control'], path).toBe('no-store');
    const text = await response.text();
    for (const secret of [
      'session-token-test',
      'user-test-1',
      'email-test-1',
      'staff@example.test',
    ]) {
      expect(text.includes(secret), `${secret} in ${path}`).toBe(false);
    }
  }
});
