import type { Page, Route } from '@playwright/test';

import {
  API_ORIGIN,
  FOUR_CATEGORIES,
  TWIN_IDS,
  WEB_ORIGIN,
  expect,
  test,
  twinBody,
  twinFact,
} from '../harness/index.js';

/**
 * FIX-HO-003 against a MOCKED API origin for the property reads (D13, D14): the states the real
 * server cannot produce yet (inferred, template and confirmed facts; a 503; a 404 for any id). The
 * session is the real fixture sign-in. Real-flow specs wait on FIX-HO-002's harness (see the plan).
 */
const CORS = {
  'access-control-allow-origin': WEB_ORIGIN,
  'access-control-expose-headers': 'x-correlation-id',
};

async function answer(route: Route, status: number, body: unknown): Promise<void> {
  await route.fulfill({
    status,
    contentType: 'application/json',
    headers: { ...CORS, 'x-correlation-id': route.request().headers()['x-correlation-id'] ?? 'c' },
    body: JSON.stringify(body),
  });
}

async function mockTwin(page: Page, handler: (route: Route) => Promise<void>): Promise<void> {
  await page.route(`${API_ORIGIN}/api/v1/properties/*/twin`, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    return handler(route);
  });
}

const error = (code: string) => ({ error: { code, message: 'x', retryable: false, details: {} } });

test('AC-02, AC-11: four categories read distinctly, only the confirmed fact has the confirmed icon, axe clean', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  await mockTwin(page, (route) => answer(route, 200, { data: twinBody(FOUR_CATEGORIES) }));
  await page.goto(`/property?property=${TWIN_IDS.property}`);
  await expect(page.getByRole('heading', { name: 'Your home', level: 1 })).toBeVisible();
  for (const text of [
    'Provided by you',
    'Inferred by Fixora, not confirmed',
    'From a standard template, not confirmed',
  ]) {
    await expect(page.getByText(text, { exact: true }).first()).toBeVisible();
  }
  await expect(page.locator('[data-tone="confirmed"]')).toHaveCount(1);
  await expect(page.locator('[data-icon="check"]')).toHaveCount(1);
  await expect(page.getByText('Test Market')).toBeVisible();
  await checkAccessibility();
});

test('AC-03: a disputed confirmed fact keeps the text without the icon; an unknown category is Other source', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const facts = [
    twinFact(1, 'CONFIRMED', 'DISPUTED', 'TECHNICIAN_CONFIRMED'),
    twinFact(2, 'VERIFIED', 'REPORTED', 'USER_PROVIDED'),
  ];
  await mockTwin(page, (route) => answer(route, 200, { data: twinBody(facts) }));
  await page.goto(`/property?property=${TWIN_IDS.property}`);
  await expect(page.getByTestId('status-badge')).toHaveText('Disputed');
  await expect(page.locator('[data-icon="check"]')).toHaveCount(0);
  await expect(page.getByText('Other source', { exact: true })).toBeVisible();
  await checkAccessibility();
});

test('AC-09: a 503 shows the retry state and retrying works; an empty twin links to the equipment step', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  let calls = 0;
  await mockTwin(page, (route) => {
    calls += 1;
    return calls === 1
      ? answer(route, 503, error('SERVICE_UNAVAILABLE'))
      : answer(route, 200, { data: { ...twinBody([]), systems: [], equipment: [] } });
  });
  await page.goto(`/property?property=${TWIN_IDS.property}`);
  await expect(page.locator('[data-state="unavailable"]')).toBeVisible();
  await checkAccessibility();
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText('Nothing is recorded yet')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Add equipment' })).toHaveAttribute(
    'href',
    /\/property\/onboard\/equipment\?property=/,
  );
  await checkAccessibility();
});

test('AC-06: a 404 shows the same not-found copy for any id and no data', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  await mockTwin(page, (route) => answer(route, 404, error('NOT_FOUND')));
  await page.goto(`/property?property=${TWIN_IDS.property}`);
  await expect(page.locator('[data-state="not_found"]')).toBeVisible();
  const copy = (): Promise<string[]> =>
    page
      .locator('[data-state="not_found"] > h2, [data-state="not_found"] > p:first-of-type')
      .allInnerTexts();
  const first = await copy();
  await page.goto('/property?property=00000000-0000-4000-8000-0000000000ff');
  await expect(page.locator('[data-state="not_found"]')).toBeVisible();
  expect(await copy()).toEqual(first);
  await checkAccessibility();
});

test('AC-08: with no session the screen asks the API for no property data', async ({ page }) => {
  const calls: string[] = [];
  await page.route(`${API_ORIGIN}/api/v1/properties**`, async (route) => {
    calls.push(route.request().url());
    await route.continue();
  });
  await page.goto('/property');
  await expect(page).toHaveURL(/\/sign-in/);
  expect(calls).toEqual([]);
});
