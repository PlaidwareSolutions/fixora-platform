import { expect } from '@playwright/test';

import {
  FORBIDDEN_ME,
  HOMEOWNER_ME,
  STAFF_ME,
  axe,
  expectConsoleErrors,
  signInWithEmailCode,
  stub,
  test,
} from '../fixtures';

/**
 * The Management shell in a real browser (FIX-MGMT-001 AC-1a, AC-2, D5 to D9): the provider's backend
 * API and the API are the shared stubs the app's server calls (FIX-SEC-005 Part 2, `fixtures.ts`). Each test starts a fresh browser context, so no session carries over.
 */

const HOME = { name: 'Management', exact: true } as const;
const PLACEHOLDER = 'No management screens are available yet';

test('AC-2: signed out, every path is the sign-in screen, and no request reaches the API', async ({
  page,
}) => {
  expectConsoleErrors(/Failed to load resource: .* 404/); // the unknown path is a 404 document
  const stubs = await stub(page, STAFF_ME);
  for (const path of ['/manage', '/manage/policies', '/a/path/that/does/not/exist']) {
    await page.goto(path);
    await expect(page.getByRole('heading', { name: 'Sign in to continue' })).toBeVisible();
    await expect(page.getByText(PLACEHOLDER)).toHaveCount(0);
    await expect(page.getByRole('navigation', { name: 'Main' })).toHaveCount(0);
    // nothing of the application is in the document either, not only hidden
    expect(await page.content()).not.toContain(PLACEHOLDER);
  }
  await axe(page);
  await page.getByLabel('Work email').fill('staff@example.test');
  expect(stubs.apiRequests).toEqual([]);
});

test('AC-2: an unknown path, once admitted, is the not-found page inside the shell', async ({
  page,
}) => {
  expectConsoleErrors(/Failed to load resource: .* 404/);
  await stub(page, STAFF_ME);
  await page.goto('/manage/nothing-here');
  await signInWithEmailCode(page);
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'There is no such page' })).toBeVisible();
});

test('email, code, the two admission reads, then the shell with the bearer only', async ({
  page,
}) => {
  const stubs = await stub(page, STAFF_ME);
  await page.goto('/manage');
  await signInWithEmailCode(page);
  await expect(page.getByRole('heading', HOME)).toBeVisible();
  await expect(
    page.getByRole('navigation', { name: 'Main' }).getByText('Management home'),
  ).toBeVisible();
  // the context, then the staff-only read (FIX-MGMT-001 D3, D4); never /me/permissions
  expect([...new Set(stubs.apiRequests)].sort()).toEqual([
    'GET /api/v1/manage/policies',
    'GET /api/v1/me',
  ]);
  expect(stubs.meAuthorizations.length).toBeGreaterThan(0);
  for (const header of stubs.meAuthorizations) {
    expect(header).toMatch(/^Bearer [A-Za-z0-9._-]+$/);
    expect(stubs.issuedJwts).toContain(header.slice('Bearer '.length));
  }
  await axe(page);
});

test('rule R-1 is said once on every screen: under the brand, or above the page on a phone, in view with nothing scrolled', async ({
  page,
}) => {
  await stub(page, STAFF_ME);
  await page.goto('/manage');
  await signInWithEmailCode(page);
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
  const said = page.getByTestId('r1-notice').filter({ visible: true });
  const inMenu = page.getByRole('banner').getByTestId('r1-notice');
  const above = page.getByRole('complementary', { name: 'Test version' }).getByTestId('r1-notice');
  await page.setViewportSize({ width: 1280, height: 600 });
  await expect(said).toHaveCount(1);
  await expect(inMenu).toBeInViewport({ ratio: 1 });
  await inMenu.getByText('Test version: not for real data').click();
  await expect(inMenu).toContainText('do not use this with real data');
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(said).toHaveCount(1);
  await expect(above).toBeInViewport({ ratio: 1 });
  const notice = await above.boundingBox();
  const title = await page.getByRole('heading', { level: 1 }).boundingBox();
  expect((notice?.y ?? 0) + (notice?.height ?? 0)).toBeLessThanOrEqual(title?.y ?? 0);
  await above.getByText('Test version: not for real data').click();
  await expect(above).toContainText('do not use this with real data');
  await axe(page);
});

test('a deep link is kept through sign-in: the address never changes', async ({ page }) => {
  expectConsoleErrors(/Failed to load resource: .* 404/);
  await stub(page, STAFF_ME);
  await page.goto('/manage/policies?draft=1');
  await signInWithEmailCode(page);
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
  await expect(page).toHaveURL(/\/manage\/policies\?draft=1$/);
});

test('a wrong code shows an alert, keeps the code step, and never reaches the API', async ({
  page,
}) => {
  expectConsoleErrors(/Failed to load resource|\[Stytch\]/);
  const stubs = await stub(page, STAFF_ME);
  stubs.codeFails = true;
  await page.goto('/manage');
  await signInWithEmailCode(page);
  await expect(page.getByRole('alert').filter({ hasText: 'That did not work' })).toBeVisible();
  await expect(page.getByLabel('The code we emailed you')).toBeVisible();
  await expect(page.getByText(PLACEHOLDER)).toHaveCount(0);
  expect(stubs.apiRequests).toEqual([]);
});

test('reloading while signed in restores the session and shows the shell again', async ({
  page,
}) => {
  const stubs = await stub(page, STAFF_ME);
  await page.goto('/manage');
  await signInWithEmailCode(page);
  await expect(page.getByRole('heading', HOME)).toBeVisible();
  const before = stubs.meAuthorizations.length;
  await page.reload();
  await expect(page.getByRole('heading', HOME)).toBeVisible();
  expect(stubs.meAuthorizations.length).toBeGreaterThan(before);
});

test('a visitor to / reaches the same gate at /manage', async ({ page }) => {
  await stub(page, STAFF_ME);
  await page.goto('/');
  await expect(page).toHaveURL(/\/manage$/);
  await expect(page.getByRole('heading', { name: 'Sign in to continue' })).toBeVisible();
});

test('AC-1a: a /me without the entry permission is refused, never the shell, and sign-out works', async ({
  page,
}) => {
  const stubs = await stub(page, HOMEOWNER_ME);
  await page.goto('/manage');
  await signInWithEmailCode(page);
  await expect(page.getByRole('heading', { name: 'You do not have access' })).toBeVisible();
  await expect(page.getByText(PLACEHOLDER)).toHaveCount(0);
  await expect(page.getByRole('navigation', { name: 'Main' })).toHaveCount(0);
  // refused at the context: the staff read is not even asked
  expect(stubs.apiRequests).toEqual(['GET /api/v1/me']);
  await axe(page);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'You are signed out' })).toBeVisible();
  expect(stubs.providerRequests.some((r) => r.includes('/sessions/revoke'))).toBe(true);
});

test('AC-1a: the server refusing the staff read wins over a /me that lists the permission', async ({
  page,
}) => {
  expectConsoleErrors(/Failed to load resource: .* 403/);
  const stubs = await stub(page, STAFF_ME);
  stubs.handler = (request) =>
    request.path === '/api/v1/manage/policies'
      ? {
          status: 403,
          body: { error: { code: 'AUTH_FORBIDDEN', message: 'x', retryable: false, details: {} } },
        }
      : undefined;
  await page.goto('/manage');
  await signInWithEmailCode(page);
  await expect(page.getByRole('heading', { name: 'You do not have access' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Main' })).toHaveCount(0);
});

test('AC-1a: regaining focus after the server answers 403 removes the shell', async ({ page }) => {
  expectConsoleErrors(/Failed to load resource: .* 403/);
  const stubs = await stub(page, STAFF_ME);
  await page.goto('/manage');
  await signInWithEmailCode(page);
  await expect(page.getByRole('heading', HOME)).toBeVisible();
  stubs.me = FORBIDDEN_ME;
  await page.evaluate(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(page.getByRole('heading', { name: 'You do not have access' })).toBeVisible();
  await expect(page.getByText(PLACEHOLDER)).toHaveCount(0);
});

test('the server being down is a screen with a retry, and retry recovers', async ({ page }) => {
  expectConsoleErrors(/Failed to load resource: .* 503/);
  const stubs = await stub(page, {
    status: 503,
    body: {
      error: { code: 'AUTH_AUTHORIZER_UNAVAILABLE', message: 'x', retryable: true, details: {} },
    },
  });
  await page.goto('/manage');
  await signInWithEmailCode(page);
  await expect(
    page.getByRole('heading', { name: 'Fixora is temporarily unavailable' }),
  ).toBeVisible();
  await axe(page);
  stubs.me = STAFF_ME;
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('heading', HOME)).toBeVisible();
});

test('D9: offline switches actions off with a notice and sends nothing; online asks the server again', async ({
  page,
  context,
}) => {
  // the browser's own report of a request it could not send while offline (provider or prefetch)
  expectConsoleErrors(/ERR_INTERNET_DISCONNECTED|Failed to load resource|\[Stytch\]/);
  const stubs = await stub(page, STAFF_ME);
  await page.goto('/manage');
  await signInWithEmailCode(page);
  await expect(page.getByRole('heading', HOME)).toBeVisible();
  const sent = stubs.apiRequests.length;
  await expect(page.locator('[data-actions="on"]')).toHaveCount(1);
  await context.setOffline(true);
  await expect(page.getByTestId('offline')).toContainText('Changes are switched off');
  // what every screen is told: actions are off (actionsAllowed false)
  await expect(page.locator('[data-actions="off"]')).toHaveCount(1);
  await expect(page.locator('[data-actions="on"]')).toHaveCount(0);
  await expect(page.getByRole('heading', HOME)).toBeVisible();
  expect(stubs.apiRequests.length).toBe(sent);
  await axe(page);
  await context.setOffline(false);
  await expect(page.getByTestId('offline')).toHaveCount(0);
  await expect(page.locator('[data-actions="on"]')).toHaveCount(1);
  await expect.poll(() => stubs.apiRequests.length).toBeGreaterThan(sent);
});

test('every page response carries the CSP, and /health does not need it', async ({ request }) => {
  const page = await request.get('/healthzzz');
  expect(page.headers()['content-security-policy']).toContain("frame-ancestors 'none'");
  expect(page.headers()['cache-control']).toContain('no-store');
  const health = await request.get('/health');
  expect(health.status()).toBe(200);
  expect(health.headers()['content-security-policy']).toBeUndefined();
});
