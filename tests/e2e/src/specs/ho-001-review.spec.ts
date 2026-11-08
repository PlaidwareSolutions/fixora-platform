import type { Page } from '@playwright/test';

import {
  API_ORIGIN,
  drainOutbox,
  expect,
  expirePrincipal,
  failProvider,
  mintPrincipal,
  restoreProvider,
  test,
  WEB_ORIGIN,
} from '../harness/index.js';

/**
 * The review-fix journeys of FIX-HO-001: property access through the real consumer, a 403 from the
 * real authoriser, the accessibility scan of every state, input kept through a failed re-sign-in,
 * the unexpected-failure support reference, and what the screens hand the reporter.
 */

async function signInThroughScreen(page: Page, token: string): Promise<void> {
  await page.goto('/sign-in');
  await page.getByLabel('Test sign-in token (development only)').fill(token);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

async function onboard(page: Page): Promise<string> {
  await expect(page).toHaveURL(/\/onboarding\/terms$/);
  await page.getByRole('button', { name: 'Accept and continue' }).click();
  await expect(page).toHaveURL(/\/onboarding\/household$/);
  await page.getByRole('button', { name: 'Create my household' }).click();
  await expect(page).toHaveURL(/\/home$/);
  const href = (await page.getByRole('link', { name: 'Household' }).getAttribute('href')) ?? '';
  return href.split('/').pop() ?? '';
}

const authorised = (token: string): Record<string, string> => ({
  authorization: `Bearer ${token}`,
  'content-type': 'application/json',
});

test('item 4: a property created through the API is accessible once the real property-created consumer has run', async ({
  page,
}) => {
  const principal = await mintPrincipal('homeowner');
  await signInThroughScreen(page, principal.token);
  const householdId = await onboard(page);
  const created = await page.request.post(`${API_ORIGIN}/api/v1/properties`, {
    headers: { ...authorised(principal.token), 'idempotency-key': crypto.randomUUID() },
    data: { household_id: householdId, address: null },
  });
  expect(created.status()).toBe(201);
  const propertyId = ((await created.json()) as { data: { property_id: string } }).data.property_id;
  await drainOutbox(); // the real outbox dispatcher hands PROPERTY_CREATED to the real consumer
  const read = await page.request.get(`${API_ORIGIN}/api/v1/properties/${propertyId}`, {
    headers: authorised(principal.token),
  });
  expect(read.status()).toBe(200);
  const list = await page.request.get(`${API_ORIGIN}/api/v1/properties`, {
    headers: authorised(principal.token),
  });
  expect(JSON.stringify(await list.json())).toContain(propertyId);
});

test('AC-07, AC-15: a 403 decided by the real authoriser shows the access-denied state with no protected data', async ({
  page,
  checkAccessibility,
}) => {
  // FIX-SEC-004: a staff route refuses a one-factor session before authorisation, so this homeowner
  // signed in with two factors, and the refusal below is the authoriser's own
  const principal = await mintPrincipal('homeowner-two-factor');
  await signInThroughScreen(page, principal.token);
  const householdId = await onboard(page);

  // the real Customer & Identity authoriser refuses a homeowner a staff-only read: no fault injection
  const direct = await page.request.get(`${API_ORIGIN}/api/v1/manage/markets`, {
    headers: authorised(principal.token),
  });
  expect(direct.status()).toBe(403);
  expect(JSON.stringify(await direct.json())).toContain('AUTH_FORBIDDEN');

  // the screen's own household read is answered with that real refusal (the request is re-aimed at
  // the staff-only route on the wire; everything after the network is the real API)
  await page.route(`${API_ORIGIN}/api/v1/households/*`, async (route) => {
    if (route.request().method() === 'GET') {
      await route.continue({ url: `${API_ORIGIN}/api/v1/manage/markets` });
    } else {
      await route.continue();
    }
  });
  await page.goto(`/households/${householdId}`);
  await expect(page.locator('[data-state="forbidden"]')).toBeVisible();
  await expect(page.getByTestId('member-count')).toHaveCount(0);
  await checkAccessibility();
});

test('AC-15: sign-in, its failure, the retry and error states, the household, pending, restricted and the callback pass the accessibility scan', async ({
  page,
  checkAccessibility,
}) => {
  await page.goto('/sign-in');
  await expect(page.getByRole('checkbox')).toHaveCount(0); // AC-06: no consent control on sign-in
  await checkAccessibility();
  await page.getByLabel('Test sign-in token (development only)').fill('not-a-token');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('[data-state="validation"]')).toBeVisible();
  await checkAccessibility();

  await page.goto('/account/pending');
  await checkAccessibility();
  await page.goto('/account/restricted');
  await checkAccessibility();
  await page.goto('/auth/callback?token=x');
  await expect(page.getByRole('link', { name: 'Back to sign in' })).toBeVisible();
  await checkAccessibility();

  const principal = await mintPrincipal('homeowner');
  await signInThroughScreen(page, principal.token);
  const householdId = await onboard(page);
  await page.goto(`/households/${householdId}`);
  await expect(page.getByTestId('member-count')).toHaveText('1');
  await checkAccessibility();

  await failProvider();
  await page.goto('/home');
  await expect(page.locator('[data-state="provider_unavailable"]')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
  await checkAccessibility(); // the retry state
  await restoreProvider();
});

test('item 11, 13, AC-15: an unexpected 500 shows the support reference and the support link', async ({
  page,
  checkAccessibility,
}) => {
  const principal = await mintPrincipal('homeowner');
  await signInThroughScreen(page, principal.token);
  await onboard(page);
  let correlation = '';
  await page.route(`${API_ORIGIN}/api/v1/households/*`, async (route) => {
    if (route.request().method() !== 'GET') {
      await route.continue(); // the preflight is the API's own
      return;
    }
    correlation = route.request().headers()['x-correlation-id'] ?? '';
    await route.fulfill({
      status: 500,
      contentType: 'application/json',
      headers: {
        'access-control-allow-origin': WEB_ORIGIN,
        'access-control-expose-headers': 'x-correlation-id',
        'x-correlation-id': correlation,
      },
      body: JSON.stringify({
        error: { code: 'INTERNAL_UNEXPECTED', message: 'x', retryable: false, details: {} },
      }),
    });
  });
  await page.goto(`/households/${crypto.randomUUID()}`);
  await expect(page.locator('[data-state="unexpected"]')).toBeVisible();
  await expect(page.getByTestId('support-reference')).toHaveText(correlation);
  expect(correlation).not.toBe('');
  await expect(page.getByRole('link', { name: 'Contact support' })).toBeVisible();
  await checkAccessibility();
});

test('AC-08: input typed into the sign-in again panel survives a failed attempt', async ({
  page,
}) => {
  const principal = await mintPrincipal('homeowner');
  await signInThroughScreen(page, principal.token);
  await expect(page).toHaveURL(/\/onboarding\/terms$/);
  await page.getByRole('button', { name: 'Accept and continue' }).click();
  await expect(page).toHaveURL(/\/onboarding\/household$/);
  // The screen's own context load must have finished before the credential expires: the button only
  // exists after it. Expiring on the URL change alone races that load, which then fails with 401 and
  // the screen shows the session-ended error in place of the button (the panel is still correct).
  const create = page.getByRole('button', { name: 'Create my household' });
  await expect(create).toBeVisible();
  await expirePrincipal(principal);
  await create.click();
  const panel = page.getByRole('region', { name: 'Your session has ended' });
  await expect(panel).toBeVisible();
  const field = panel.getByLabel('Test sign-in token (development only)');
  await field.fill('not-a-token');
  await panel.getByRole('button', { name: 'Sign in' }).click();
  await expect(panel.locator('[data-state="validation"]')).toBeVisible();
  await expect(field).toHaveValue('not-a-token'); // unsent input kept through the failure
  await expect(panel).toBeVisible(); // neither signed in nor out

  // a provider outage during sign-in neither signs in nor out: proven on the controller (auth-client)
});

test('AC-16: what the screens hand the reporter carries no credential, email, key or subject', async ({
  page,
}) => {
  const reports: string[] = [];
  page.on('console', (message) => {
    if (message.text().startsWith('[fixora report]')) reports.push(message.text());
  });
  const keys: string[] = [];
  page.on('request', (request) => {
    const key = request.headers()['idempotency-key'];
    if (key !== undefined) keys.push(key);
  });
  const principal = await mintPrincipal('homeowner');
  await page.goto('/sign-in');
  await page.getByLabel('Test sign-in token (development only)').fill('not-a-token');
  await page.getByRole('button', { name: 'Sign in' }).click(); // a failure report
  await signInThroughScreen(page, principal.token);
  await onboard(page);
  await page.goto(`/households/${crypto.randomUUID()}`); // a load failure report
  await expect(page.locator('[data-state="not_found"]')).toBeVisible();
  expect(reports.length).toBeGreaterThan(3);
  expect(keys.length).toBeGreaterThan(0);
  const text = reports.join('\n');
  for (const secret of [principal.token, principal.subject, ...keys, '@']) {
    expect(text).not.toContain(secret);
  }
  expect(text).toContain('sign_in_failed');
  expect(text).toContain('load_failed');
});
