import type { Page, Route } from '@playwright/test';

import {
  API_ORIGIN,
  CONTRACTOR_ORIGIN,
  checkMockedAnswer,
  expect,
  mintPrincipal,
  servesMalformedOnPurpose,
  takeContractViolations,
  test,
} from '../harness/index.js';

/**
 * FIX-CON-013 Part 1: every state of the payment setup card, on answers that the E2E control server holds to
 * the published contract. The real server is `con-013-payment-setup.spec.ts`.
 */
test.use({ baseURL: CONTRACTOR_ORIGIN, timezoneId: 'UTC' });

const CORS = {
  'access-control-allow-origin': CONTRACTOR_ORIGIN,
  'access-control-expose-headers': 'x-correlation-id',
};
const ORG = '33333333-3333-4333-8333-333333333333';
const USER = '55555555-5555-4555-8555-555555555555';
const AT = '2026-12-01T13:00:00.000Z';

test.afterEach(() => {
  expect(takeContractViolations()).toEqual([]);
});

async function answer(route: Route, status: number, body: unknown): Promise<void> {
  await checkMockedAnswer(route.request(), status, body, []);
  await route.fulfill({
    status,
    contentType: 'application/json',
    headers: { ...CORS, 'x-correlation-id': route.request().headers()['x-correlation-id'] ?? 'c' },
    body: JSON.stringify(body),
  });
}
const failure = (code: string) => ({
  error: { code, message: 'x', retryable: false, details: {} },
});
const setup = (state: string, at: string | null = null, contractorId = ORG) => ({
  data: { contractor_id: contractorId, state, provider_answered_at: at },
});

/** The company's context and an empty payout report; the payment setup as the test says. */
async function mock(
  page: Page,
  onSetup: (route: Route) => Promise<void>,
  role = 'contractor_admin',
) {
  await page.route(`${API_ORIGIN}/api/v1/**`, async (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.continue();
    const path = new URL(request.url()).pathname.replace('/api/v1', '');
    if (path === '/me/organization-memberships') {
      return answer(route, 200, {
        data: {
          user_id: USER,
          memberships: [
            {
              organization_membership_id: '77777777-7777-4777-8777-777777777777',
              organization_id: ORG,
              started_at: '2026-11-01T00:00:00.000Z',
              role_keys: [role],
            },
          ],
        },
      });
    }
    if (path === `/contractors/${ORG}`) {
      return answer(route, 200, { data: { id: ORG, legal_name: 'Acme Plumbing LLC', version: 1 } });
    }
    if (path === `/contractors/${ORG}/payouts/v2`) {
      return answer(route, 200, {
        data: {
          contractor_id: ORG,
          as_of: '2026-12-01T14:05:09.000Z',
          has_more: false,
          payouts: [],
          unfinished_jobs: [],
          pay_waiting: [],
        },
      });
    }
    if (path === `/contractors/${ORG}/payment-setup`) return onSetup(route);
    return answer(route, 404, failure('NOT_FOUND'));
  });
}

async function signIn(page: Page): Promise<void> {
  const principal = await mintPrincipal('homeowner');
  await page.goto('/sign-in');
  await page.getByLabel('Test sign-in token (development only)').fill(principal.token);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(/\/dashboard$/);
}
const card = (page: Page) => page.getByTestId('payment-setup');

for (const [state, at, title, words] of [
  ['NOT_AVAILABLE', null, 'Not open yet.', 'You have missed nothing.'],
  ['NOT_STARTED', null, 'Not started.', 'Fixora starts it and sends you a link.'],
  ['BEING_PREPARED', null, 'Being prepared.', 'Fixora is working on your payment setup.'],
  [
    'DETAILS_NEEDED',
    null,
    'Your details are needed.',
    'We have not heard from our payment provider yet.',
  ],
  [
    'DETAILS_NEEDED',
    AT,
    'Your details are needed.',
    'Our payment provider last answered on Dec 1, 2026, 1:00 PM UTC.',
  ],
  ['READY', AT, 'Finished.', 'Our payment provider last answered on Dec 1, 2026, 1:00 PM UTC.'],
] as const) {
  test(`AC: ${state}${at === null ? '' : ' with the time of the answer'}: said in words over the payouts, without a button`, async ({
    page,
    checkAccessibility,
  }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await mock(page, (route) => answer(route, 200, setup(state, at)));
    await signIn(page);
    await page.goto('/payouts');
    await expect(page.getByTestId('payment-setup-title')).toHaveText(title);
    await expect(card(page)).toContainText(words);
    await expect(card(page)).toContainText(
      'Fixora never asks for your bank details by email or phone. (Placeholder)',
    );
    await expect(card(page).getByRole('button')).toHaveCount(0);
    await expect(page.getByTestId('payouts-empty')).toBeVisible();
    await checkAccessibility();
  });
}

test('AC: a failed read claims no state, leaves the payouts, and "Try again" reads it', async ({
  page,
  checkAccessibility,
}) => {
  let failing = true;
  await mock(page, (route) =>
    failing
      ? answer(route, 503, failure('DATABASE_UNAVAILABLE'))
      : answer(route, 200, setup('READY', AT)),
  );
  await signIn(page);
  await page.goto('/payouts');
  await expect(card(page)).toContainText('We could not check your payment setup just now.');
  await expect(page.getByTestId('payment-setup-title')).toHaveCount(0);
  await expect(page.getByTestId('payouts-empty')).toBeVisible();
  await checkAccessibility();
  failing = false;
  await card(page).getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByTestId('payment-setup-title')).toHaveText('Finished.');
});

test("AC: another company's answer shows nothing of it", async ({ page }) => {
  servesMalformedOnPurpose();
  await mock(page, (route) => answer(route, 200, setup('READY', AT, USER)));
  await signIn(page);
  await page.goto('/payouts');
  await expect(card(page)).toContainText('We could not check your payment setup just now.');
  await expect(card(page)).not.toContainText('Finished');
});

test('AC: a technician of the company sees no card, and nothing is requested', async ({ page }) => {
  let asked = 0;
  await mock(
    page,
    (route) => {
      asked += 1;
      return answer(route, 200, setup('READY', AT));
    },
    'technician',
  );
  await signIn(page);
  await page.goto('/payouts');
  await expect(page.locator('main [data-state="forbidden"]')).toBeVisible();
  await expect(card(page)).toHaveCount(0);
  expect(asked).toBe(0);
});

test("the dashboard's to-do list names it while the company's details are needed, and leads to it", async ({
  page,
}) => {
  await mock(page, (route) => answer(route, 200, setup('DETAILS_NEEDED')));
  await signIn(page);
  await page
    .getByTestId('to-do')
    .getByRole('link', { name: /Check your payment setup/ })
    .click();
  await expect(page).toHaveURL(/\/payouts$/);
  await expect(page.getByTestId('payment-setup-title')).toHaveText('Your details are needed.');
});
