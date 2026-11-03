import type { Page } from '@playwright/test';

import {
  API_ORIGIN,
  FIXTURE_SESSION_KEY,
  expect,
  expirePrincipal,
  failProvider,
  mintPrincipal,
  restoreProvider,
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
  await expect(page.getByText('not for release')).toBeVisible();
  await expect(page.getByRole('checkbox')).toHaveCount(0); // no consent control (AC-06)
  await checkAccessibility();
  await page.getByRole('button', { name: 'Accept and continue' }).click();
  await expect(page.getByRole('heading', { name: 'Create your household' })).toBeVisible();
  await checkAccessibility();
  await page.getByRole('button', { name: 'Create my household' }).click();
  await expect(page).toHaveURL(/\/home$/);
  await expect(page.getByTestId('household-role')).toHaveText('owner');
  await expect(page.getByRole('link', { name: 'Add your home' })).toHaveAttribute(
    'href',
    '/property/onboard',
  );
  await checkAccessibility();
  expect(apiCalls).toContain('POST /api/v1/registrations');
  expect(apiCalls).toContain('POST /api/v1/me/terms-acceptances');
  expect(apiCalls).toContain('POST /api/v1/households');
  expect(apiCalls.filter((call) => call.includes('consent'))).toEqual([]);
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

test('AC-07: anonymous, unauthorised and foreign access show no protected data', async ({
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

  await page.evaluate((key) => {
    sessionStorage.removeItem(key);
  }, FIXTURE_SESSION_KEY);
  const registered = await mintPrincipal('homeowner');
  await signInThroughScreen(page, registered.token);
  await onboard(page);
  await page.goto(`/households/${crypto.randomUUID()}`);
  await expect(page.locator('[data-state="forbidden"], [data-state="not_found"]')).toBeVisible();
  await expect(page.getByTestId('member-count')).toHaveCount(0);
});

test('AC-08: an expired credential mid-flow keeps the screen; a provider outage is its own state', async ({
  page,
}) => {
  const principal = await mintPrincipal('homeowner');
  await signInThroughScreen(page, principal.token);
  await expect(page).toHaveURL(/\/onboarding\/terms$/);
  await page.getByRole('button', { name: 'Accept and continue' }).click();
  await expect(page).toHaveURL(/\/onboarding\/household$/);
  await expirePrincipal(principal);
  await page.getByRole('button', { name: 'Create my household' }).click();
  await expect(page.locator('[data-state="session_expired"]').first()).toBeVisible();
  await expect(page).toHaveURL(/\/onboarding\/household$/);

  // "Sign in again" keeps the app loaded (no reload), so the session controller knows it expired
  const fresh = await mintPrincipal('homeowner');
  await page.getByRole('link', { name: 'Sign in again' }).first().click();
  await page.getByLabel('Test sign-in token (development only)').fill(fresh.token);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/onboarding\/terms$/);
  await failProvider();
  await page.goto('/home');
  await expect(page.locator('[data-state="provider_unavailable"]')).toBeVisible();
  await restoreProvider();
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page).toHaveURL(/\/onboarding\/terms$/);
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
  await expect(page).toHaveURL(/\/sign-in$/);
  await expect(page.getByTestId('household-role')).toHaveCount(0);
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
