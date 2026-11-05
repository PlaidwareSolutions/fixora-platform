import { expect, test } from '@playwright/test';

import { FORBIDDEN_ME, HOMEOWNER_ME, STAFF_ME, signInWithEmailCode, stub } from '../fixtures';

/**
 * The shell in a real browser (FIX-OPSW-001 review M2): provider and API stubbed with `route()`.
 * Each test starts a fresh browser context, so no session carries over.
 */

const HOME = { name: 'Operations', exact: true } as const;

test('signed out: the sign-in screen, and no request reaches the API', async ({ page }) => {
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
  expect(stubs.apiRequests.every((r) => r === 'GET /api/v1/me')).toBe(true);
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
