import { expect } from '@playwright/test';

import {
  FORBIDDEN_ME,
  HOMEOWNER_ME,
  STAFF_ME,
  expectConsoleErrors,
  signInWithEmailCode,
  stub,
  test,
} from '../fixtures';

/**
 * The shell in a real browser (FIX-OPSW-001 review M2): the provider's backend API and the API are
 * stubs the app's server calls (FIX-SEC-005, `fixtures.ts`).
 * Each test starts a fresh browser context, so no session carries over.
 */

const HOME = { name: 'Operations', exact: true } as const;

test('signed out: the sign-in screen, and no request reaches the API', async ({ page }) => {
  expectConsoleErrors(/Failed to load resource: .* 404/); // the unknown path is a 404 document
  const stubs = await stub(page, STAFF_ME);
  await page.goto('/ops');
  await expect(page.getByRole('heading', { name: 'Sign in to continue' })).toBeVisible();
  await page.goto('/a/path/that/does/not/exist');
  await expect(page.getByRole('heading', { name: 'Sign in to continue' })).toBeVisible();
  await expect(page.getByText('Queues and cases are not available yet')).toHaveCount(0);
  await page.getByLabel('Work email').fill('staff@example.test');
  expect(stubs.apiRequests).toEqual([]);
});

test('email, code, the server read, then the shell (B1)', async ({ page }) => {
  const stubs = await stub(page, STAFF_ME);
  await page.goto('/ops');
  await signInWithEmailCode(page);
  await expect(page.getByRole('heading', HOME)).toBeVisible();
  await expect(
    page.getByRole('navigation', { name: 'Main' }).getByText('Operations home'),
  ).toBeVisible();
  expect(stubs.apiRequests.length).toBeGreaterThan(0);
  // the context, then the first staff-only read (FIX-SEC-004 D7, hand-off H-10)
  expect(
    stubs.apiRequests.every(
      (r) => r === 'GET /api/v1/me' || r === 'GET /api/v1/manage/diagnostic-reviews',
    ),
  ).toBe(true);
  expect(stubs.apiRequests).toContain('GET /api/v1/manage/diagnostic-reviews');
  // the API received the provider's session JWT as the bearer, added by the app's server (FIX-SEC-005)
  expect(stubs.meAuthorizations.length).toBeGreaterThan(0);
  for (const header of stubs.meAuthorizations) {
    expect(header).toMatch(/^Bearer [A-Za-z0-9._-]+$/);
    expect(stubs.issuedJwts).toContain(header.slice('Bearer '.length));
  }
});

test('a wrong code shows an alert, keeps the code step, and never reaches the API', async ({
  page,
}) => {
  expectConsoleErrors(/Failed to load resource|\[Stytch\]/); // the provider's refusal
  const stubs = await stub(page, STAFF_ME);
  stubs.codeFails = true;
  await page.goto('/ops');
  await signInWithEmailCode(page);
  await expect(page.getByRole('alert').filter({ hasText: 'That did not work' })).toBeVisible();
  await expect(page.getByLabel('The code we emailed you')).toBeVisible();
  await expect(page.getByText('Queues and cases are not available yet')).toHaveCount(0);
  expect(stubs.apiRequests).toEqual([]);
});

test('a refused code: the form says that a code works once and emails a new one', async ({
  page,
}) => {
  expectConsoleErrors(/Failed to load resource|\[Stytch\]/); // the provider's refusal
  const stubs = await stub(page, STAFF_ME);
  stubs.codeFails = true;
  const again = page.getByRole('button', { name: 'Email me a new code' });
  const code = page.getByLabel('The code we emailed you');
  await page.goto('/ops');
  await page.getByLabel('Work email').fill('staff@example.test');
  await page.getByRole('button', { name: 'Email me a code' }).click();
  await expect(code).toBeVisible();
  await expect(again).toHaveCount(0);
  await code.fill('123456');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'A code works only once' })).toBeVisible();
  stubs.sendFails = true;
  await again.click();
  await expect(
    page.getByRole('alert').filter({ hasText: 'temporarily unavailable' }),
  ).toBeVisible();
  await expect(code).toHaveValue('123456');
  // nothing was sent: the person goes on at the button they pressed
  await expect(again).toBeFocused();
  stubs.sendFails = false;
  await again.click();
  await expect(page.getByText('We emailed a new code to staff@example.test.')).toBeVisible();
  await expect(again).toHaveCount(0);
  await expect(code).toHaveValue('');
  await expect(code).toBeFocused();
  stubs.codeFails = false;
  await code.fill('654321');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', HOME)).toBeVisible();
});

test('a failed send shows an alert and keeps the email form', async ({ page }) => {
  expectConsoleErrors(/Failed to load resource|\[Stytch\]/);
  const stubs = await stub(page, STAFF_ME);
  stubs.sendFails = true;
  await page.goto('/ops');
  await page.getByLabel('Work email').fill('staff@example.test');
  await page.getByRole('button', { name: 'Email me a code' }).click();
  await expect(
    page.getByRole('alert').filter({ hasText: 'temporarily unavailable' }),
  ).toBeVisible();
  await expect(page.getByLabel('Work email')).toHaveValue('staff@example.test');
  expect(stubs.apiRequests).toEqual([]);
});

test('reloading while signed in restores the session and shows the shell again', async ({
  page,
}) => {
  const stubs = await stub(page, STAFF_ME);
  await page.goto('/ops');
  await signInWithEmailCode(page);
  await expect(page.getByRole('heading', HOME)).toBeVisible();
  const before = stubs.meAuthorizations.length;
  await page.reload();
  await expect(page.getByRole('heading', HOME)).toBeVisible();
  expect(stubs.meAuthorizations.length).toBeGreaterThan(before);
  expect(stubs.providerRequests.some((r) => r.includes('/sessions/authenticate'))).toBe(true);
});

test('a visitor to / reaches the same gate', async ({ page }) => {
  await stub(page, STAFF_ME);
  await page.goto('/');
  await expect(page).toHaveURL(/\/ops$/);
  await expect(page.getByRole('heading', { name: 'Sign in to continue' })).toBeVisible();
});

test('a /me without the permission shows forbidden, never the shell, and sign-out works', async ({
  page,
}) => {
  const stubs = await stub(page, HOMEOWNER_ME);
  await page.goto('/ops');
  await signInWithEmailCode(page);
  await expect(page.getByRole('heading', { name: 'You do not have access' })).toBeVisible();
  await expect(page.getByText('Queues and cases are not available yet')).toHaveCount(0);
  await expect(page.getByRole('navigation', { name: 'Main' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'You are signed out' })).toBeVisible();
  expect(stubs.providerRequests.some((r) => r.includes('/sessions/revoke'))).toBe(true);
});

test('regaining focus after the server answers 403 removes the shell', async ({ page }) => {
  expectConsoleErrors(/Failed to load resource: .* 403/);
  const stubs = await stub(page, STAFF_ME);
  await page.goto('/ops');
  await signInWithEmailCode(page);
  await expect(page.getByRole('heading', HOME)).toBeVisible();
  stubs.me = FORBIDDEN_ME;
  await page.evaluate(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(page.getByRole('heading', { name: 'You do not have access' })).toBeVisible();
  await expect(page.getByText('Queues and cases are not available yet')).toHaveCount(0);
});

test('the server being down is a screen with a retry, and retry recovers', async ({ page }) => {
  expectConsoleErrors(/Failed to load resource: .* 503/);
  const stubs = await stub(page, {
    status: 503,
    body: {
      error: { code: 'AUTH_AUTHORIZER_UNAVAILABLE', message: 'x', retryable: true, details: {} },
    },
  });
  await page.goto('/ops');
  await signInWithEmailCode(page);
  await expect(
    page.getByRole('heading', { name: 'Fixora is temporarily unavailable' }),
  ).toBeVisible();
  stubs.me = STAFF_ME;
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('heading', HOME)).toBeVisible();
});

test('every page response carries the CSP, and /health does not need it', async ({ request }) => {
  const page = await request.get('/healthzzz');
  expect(page.headers()['content-security-policy']).toContain("frame-ancestors 'none'");
  const health = await request.get('/health');
  expect(health.status()).toBe(200);
  expect(health.headers()['content-security-policy']).toBeUndefined();
});
