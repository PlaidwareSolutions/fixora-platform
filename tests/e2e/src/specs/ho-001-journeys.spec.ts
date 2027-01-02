import type { Page } from '@playwright/test';

import {
  API_ORIGIN,
  FIXTURE_SESSION_KEY,
  expect,
  expirePrincipal,
  failProvider,
  mintPrincipal,
  renewPrincipal,
  restoreProvider,
  WEB_ORIGIN,
  test,
} from '../harness/index.js';

/**
 * FIX-HO-001 journeys against the real API pipeline and PostgreSQL with the test provider and the
 * E2E authoriser (re-proven against FIX-ID-005's `Authorizer` before merge).
 */

async function signInThroughScreen(page: Page, token: string): Promise<void> {
  await page.goto('/sign-in');
  await page.getByLabel('Test sign-in token (development only)').fill(token);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

/** Registration, terms and household through the screens; returns the household id. */
async function onboard(page: Page): Promise<string> {
  await expect(page).toHaveURL(/\/onboarding\/terms$/);
  await expect(page.getByTestId('terms-version')).toHaveText('placeholder-1-not-for-release');
  await page.getByRole('button', { name: 'Accept and continue' }).click();
  await expect(page).toHaveURL(/\/onboarding\/household$/);
  await page.getByRole('button', { name: 'Create my household' }).click();
  await expect(page).toHaveURL(/\/home$/);
  const link = page.getByRole('link', { name: 'Household' });
  const href = (await link.getAttribute('href')) ?? '';
  return href.split('/').pop() ?? '';
}

test('AC-03, AC-06, AC-15: first sign-in registers, accepts the placeholder terms without consent, creates the household as owner', async ({
  page,
  checkAccessibility,
}) => {
  const principal = await mintPrincipal('homeowner');
  const apiCalls: string[] = [];
  page.on('request', (request) => {
    if (request.url().startsWith(API_ORIGIN))
      apiCalls.push(`${request.method()} ${new URL(request.url()).pathname}`);
  });
  await page.goto('/');
  await checkAccessibility();
  await signInThroughScreen(page, principal.token);
  await expect(page.getByRole('heading', { name: 'Terms of service' })).toBeVisible();
  await expect(page.getByText('draft, not the final agreement. (Placeholder)')).toBeVisible();
  await expect(page.getByRole('checkbox')).toHaveCount(0); // no consent control (AC-06)
  await checkAccessibility();
  await page.getByRole('button', { name: 'Accept and continue' }).click();
  await expect(page.getByRole('heading', { name: 'Create your household' })).toBeVisible();
  await checkAccessibility();
  await page.getByRole('button', { name: 'Create my household' }).click();
  await expect(page).toHaveURL(/\/home$/);
  await expect(page.getByTestId('household-role')).toHaveText('owner');
  await expect(page).toHaveTitle('Home - Fixora');
  await expect(page.getByRole('link', { name: 'Add a home' })).toHaveAttribute(
    'href',
    '/property/onboard',
  );
  await checkAccessibility();
  expect(apiCalls).toContain('POST /api/v1/registrations');
  expect(apiCalls).toContain('POST /api/v1/me/terms-acceptances');
  expect(apiCalls).toContain('POST /api/v1/households');
  expect(apiCalls.filter((call) => call.includes('consent'))).toEqual([]);
});

test('a household whose answer is lost and which is then refused: the page says to check first', async ({
  page,
}) => {
  const keys: (string | undefined)[] = [];
  await signInThroughScreen(page, (await mintPrincipal('homeowner')).token);
  await expect(page).toHaveURL(/\/onboarding\/terms$/);
  await page.getByRole('button', { name: 'Accept and continue' }).click();
  await expect(page).toHaveURL(/\/onboarding\/household$/);
  await page.route(`${API_ORIGIN}/api/v1/households`, async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    keys.push(route.request().headers()['idempotency-key']);
    const [status, code] =
      keys.length === 1 ? [500, 'INTERNAL_UNEXPECTED'] : [403, 'AUTH_FORBIDDEN'];
    await route.fulfill({
      status,
      contentType: 'application/json',
      headers: { 'access-control-allow-origin': WEB_ORIGIN },
      body: JSON.stringify({
        error: { code, message: 'x', retryable: false, details: {} },
        meta: { request_id: 'r', correlation_id: 'c' },
      }),
    });
  });
  await page.getByRole('button', { name: 'Create my household' }).click();
  await expect(page.locator('[data-state="unexpected"]')).toBeVisible();
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.locator('[data-state="key_reused"]')).toContainText(
    'An earlier try may already have gone through.',
  );
  await expect(page.getByText('You cannot make this change')).toHaveCount(0);
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBe(keys[1]);
});

test('AC-04: a returning person goes straight home, and a deep link survives sign-in', async ({
  browser,
}) => {
  const principal = await mintPrincipal('homeowner');
  const first = await browser.newPage();
  await signInThroughScreen(first, principal.token);
  const householdId = await onboard(first);
  await first.goto('/');
  await expect(first).toHaveURL(/\/home$/);
  await first.close();

  const second = await browser.newPage();
  await second.goto(`/households/${householdId}`);
  await expect(second).toHaveURL(/\/sign-in$/);
  await second.getByLabel('Test sign-in token (development only)').fill(principal.token);
  await second.getByRole('button', { name: 'Sign in' }).click();
  await expect(second).toHaveURL(new RegExp(`/households/${householdId}$`));
  await expect(second.getByTestId('member-count')).toHaveText('1');
  await second.close();
});

test('AC-07: anonymous, unauthorised and foreign access show no protected data; a foreign household reads as missing', async ({
  browser,
  page,
  signInAs,
}) => {
  const apiCalls: string[] = [];
  page.on('request', (request) => {
    if (request.url().startsWith(API_ORIGIN)) apiCalls.push(request.url());
  });
  await page.goto('/home');
  await expect(page).toHaveURL(/\/sign-in$/);
  expect(apiCalls).toEqual([]); // no protected call while signed out

  await signInAs('no-permissions');
  await page.goto('/home');
  await expect(page.locator('[data-state="forbidden"]')).toBeVisible();
  await expect(page.getByTestId('household-role')).toHaveCount(0);

  // another person's real household (review finding G), created in its own tab
  const other = await browser.newPage();
  await signInThroughScreen(other, (await mintPrincipal('homeowner')).token);
  const foreignId = await onboard(other);
  await other.close();

  await page.evaluate((key) => {
    sessionStorage.removeItem(key);
  }, FIXTURE_SESSION_KEY);
  await signInThroughScreen(page, (await mintPrincipal('homeowner')).token);
  await onboard(page);
  for (const householdId of [foreignId, crypto.randomUUID()]) {
    await page.goto(`/households/${householdId}`);
    await expect(page.locator('[data-state="not_found"]')).toBeVisible(); // identical for both
    await expect(page.locator('[data-state="forbidden"]')).toHaveCount(0);
    await expect(page.getByTestId('member-count')).toHaveCount(0);
  }
});

test('AC-08: an expired credential mid-flow is renewed in place, the screen stays mounted; a provider outage is its own state', async ({
  page,
}) => {
  const principal = await mintPrincipal('homeowner');
  await signInThroughScreen(page, principal.token);
  await expect(page).toHaveURL(/\/onboarding\/terms$/);
  await page.getByRole('button', { name: 'Accept and continue' }).click();
  await expect(page).toHaveURL(/\/onboarding\/household$/);
  const mounted = await page.locator('[data-mount-id]').getAttribute('data-mount-id');
  await expirePrincipal(principal);
  await page.getByRole('button', { name: 'Create my household' }).click();
  const panel = page.getByRole('region', { name: 'Your session has ended' });
  await expect(panel).toBeVisible();
  await expect(page).toHaveURL(/\/onboarding\/household$/);

  // the same person signs in again in place (review finding A): no navigation, no remount
  const renewed = await renewPrincipal(principal);
  await panel.getByLabel('Test sign-in token (development only)').fill(renewed.token);
  await panel.getByRole('button', { name: 'Sign in' }).click();
  await expect(panel).toHaveCount(0);
  await expect(page).toHaveURL(/\/onboarding\/household$/);
  expect(await page.locator('[data-mount-id]').getAttribute('data-mount-id')).toBe(mounted);
  await page.getByRole('button', { name: 'Create my household' }).click();
  await expect(page).toHaveURL(/\/home$/);
  await expect(page.getByTestId('household-role')).toHaveText('owner');

  await failProvider();
  await page.goto('/home');
  await expect(page.locator('[data-state="provider_unavailable"]')).toBeVisible();
  await restoreProvider();
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByTestId('household-role')).toHaveText('owner');
});

// FIX-HO-001 review 16 end to end: two known, different subjects over the expired panel. This path was
// already covered by the earlier controller rule (it passes with the old session.ts too); the state
// below is the one only the FIX-AUTH-CLIENT-RENEWAL-SUBJECT rule covers.
test('review 16: a DIFFERENT person signing in over the expired panel starts the screen afresh (the mount changes)', async ({
  page,
}) => {
  const first = await mintPrincipal('homeowner');
  await signInThroughScreen(page, first.token);
  await expect(page).toHaveURL(/\/onboarding\/terms$/);
  await page.getByRole('button', { name: 'Accept and continue' }).click();
  await expect(page).toHaveURL(/\/onboarding\/household$/);
  const mounted = await page.locator('[data-mount-id]').getAttribute('data-mount-id');
  await expirePrincipal(first);
  await page.getByRole('button', { name: 'Create my household' }).click();
  const panel = page.getByRole('region', { name: 'Your session has ended' });
  await expect(panel).toBeVisible();

  // another person, minted afresh (another uuid): the controller names them differently
  const second = await mintPrincipal('homeowner');
  await panel.getByLabel('Test sign-in token (development only)').fill(second.token);
  await panel.getByRole('button', { name: 'Sign in' }).click();
  await expect(panel).toHaveCount(0);
  await expect
    .poll(() => page.locator('[data-mount-id]').first().getAttribute('data-mount-id'))
    .not.toBe(mounted);
});

test("FIX-AUTH-CLIENT-RENEWAL-SUBJECT: a renewal that finds ANOTHER person in the tab never resends the first person's household creation (one POST), starts the screen afresh and asks nobody to sign in", async ({
  page,
}) => {
  const first = await mintPrincipal('homeowner');
  const posts: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url() === `${API_ORIGIN}/api/v1/households`)
      posts.push(request.url());
  });
  await signInThroughScreen(page, first.token);
  await expect(page).toHaveURL(/\/onboarding\/terms$/);
  await page.getByRole('button', { name: 'Accept and continue' }).click();
  await expect(page).toHaveURL(/\/onboarding\/household$/);
  const mounted = await page.locator('[data-mount-id]').first().getAttribute('data-mount-id');
  const second = await mintPrincipal('homeowner');
  await expirePrincipal(first);
  // the tab now holds another person's token (another uuid), which the renewal reads; the earlier
  // controller resent A's household creation under it (two POSTs)
  await page.evaluate(
    ([key, value]) => {
      sessionStorage.setItem(key, value);
    },
    [FIXTURE_SESSION_KEY, second.token] as const,
  );
  await page.getByRole('button', { name: 'Create my household' }).click();
  await expect
    .poll(() => page.locator('[data-mount-id]').first().getAttribute('data-mount-id'))
    .not.toBe(mounted);
  await page.waitForTimeout(1_500);
  expect(posts).toHaveLength(1);
  await expect(page.getByRole('region', { name: 'Your session has ended' })).toHaveCount(0);
});

test("G-CMD-RETRY-PERSON-1: a 503, then A signs out and B signs in during the wait: A's household creation is never retried under B (exactly one POST)", async ({
  page,
}) => {
  // review MINOR 1: the run must end by the runner's own check (aborted), not by a rejected send
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  const posts: string[] = [];
  let first = true;
  await page.route(`${API_ORIGIN}/api/v1/households`, async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    posts.push(route.request().headers().authorization ?? '');
    if (!first) return route.continue();
    first = false;
    // the server asks for a wait long enough to change the person in the meantime
    return route.fulfill({
      status: 503,
      contentType: 'application/json',
      headers: {
        'access-control-allow-origin': WEB_ORIGIN,
        'access-control-expose-headers': 'x-correlation-id, retry-after',
        'retry-after': '6',
        'x-correlation-id': route.request().headers()['x-correlation-id'] ?? 'c',
      },
      body: JSON.stringify({
        error: { code: 'SERVICE_UNAVAILABLE', message: 'x', retryable: true, details: {} },
      }),
    });
  });
  const a = await mintPrincipal('homeowner');
  await signInThroughScreen(page, a.token);
  await expect(page).toHaveURL(/\/onboarding\/terms$/);
  await page.getByRole('button', { name: 'Accept and continue' }).click();
  await expect(page).toHaveURL(/\/onboarding\/household$/);
  await page.getByRole('button', { name: 'Create my household' }).click();
  await expect.poll(() => posts.length).toBe(1);
  const startedAt = Date.now();
  // within the wait, without a page load (the run's closure stays alive): A signs out, B signs in
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/$/);
  const b = await mintPrincipal('homeowner');
  await page.getByRole('link', { name: 'Sign in' }).first().click();
  await page.getByLabel('Test sign-in token (development only)').fill(b.token);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/onboarding\/terms$/);
  await page.waitForTimeout(Math.max(0, 8_000 - (Date.now() - startedAt)));
  expect(posts).toHaveLength(1); // the earlier runner sent attempt 2 under B's token
  expect(pageErrors).toEqual([]);
});

test('AC-12: sign-out ends the session, clears the tab, and back navigation shows nothing protected', async ({
  page,
}) => {
  const principal = await mintPrincipal('homeowner');
  await signInThroughScreen(page, principal.token);
  await onboard(page);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/$/);
  expect(await page.evaluate((key) => sessionStorage.getItem(key), FIXTURE_SESSION_KEY)).toBeNull();
  await page.goBack();
  await expect(page).toHaveURL(/\/$/); // back to the entry screen, nothing remembered
  await expect(page.getByTestId('household-role')).toHaveCount(0);
});

test('review finding C: signing out from a deep page leaves no deep link; the next sign-in on the tab lands home', async ({
  page,
}) => {
  const principal = await mintPrincipal('homeowner');
  await signInThroughScreen(page, principal.token);
  const householdId = await onboard(page);
  await page.goto(`/households/${householdId}`);
  await expect(page.getByTestId('member-count')).toHaveText('1');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/$/);
  expect(await page.evaluate(() => sessionStorage.getItem('fixora.destination'))).toBeNull();
  await signInThroughScreen(page, principal.token);
  await expect(page).toHaveURL(/\/home$/);
});

test('review finding I: a refused registration is attempted once and shows its state with a manual retry', async ({
  page,
}) => {
  const registrations: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url() === `${API_ORIGIN}/api/v1/registrations`)
      registrations.push(request.url());
  });
  const principal = await mintPrincipal('registration-denied');
  await signInThroughScreen(page, principal.token);
  await expect(page.locator('[data-state="forbidden"]')).toBeVisible();
  await page.waitForTimeout(1_500); // a loop would have registered again by now
  expect(registrations).toHaveLength(1);
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.locator('[data-state="forbidden"]')).toBeVisible();
  expect(registrations).toHaveLength(2);
});

test('AC-14: every page carries the nonce CSP and the security headers', async ({ request }) => {
  for (const path of ['/', '/sign-in', '/home']) {
    const response = await request.get(path);
    const headers = response.headers();
    expect(headers['content-security-policy']).toMatch(
      /script-src 'self' 'nonce-[A-Za-z0-9+/=]+' 'strict-dynamic'/,
    );
    expect(headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(headers['content-security-policy']).toContain(API_ORIGIN);
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
    expect(headers['permissions-policy']).toBe('camera=(), microphone=(), geolocation=()');
    expect(headers['cache-control']).toContain('no-store');
    const nonce = /'nonce-([^']+)'/.exec(headers['content-security-policy'] ?? '')?.[1] ?? '';
    expect(await response.text()).toContain(`nonce="${nonce}"`);
  }
});
