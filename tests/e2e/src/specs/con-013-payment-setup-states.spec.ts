import type { Page, Route } from '@playwright/test';

import {
  API_ORIGIN,
  CONTRACTOR_ORIGIN,
  checkMockedAnswer,
  expect,
  mintPrincipal,
  renewPrincipal,
  servesMalformedOnPurpose,
  takeContractViolations,
  test,
} from '../harness/index.js';
import type { TestPrincipal } from '../harness/index.js';

/**
 * FIX-CON-013: every state of the payment setup card, and what comes of a press, on answers that the E2E control server holds to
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
type Step = 'START' | 'ADDRESS' | null;
const setup = (state: string, step: Step, at: string | null = null, contractorId = ORG) => ({
  data: { contractor_id: contractorId, state, provider_answered_at: at, next_step: step },
});
const PROVIDER_PAGE = 'https://provider.example/onboard/one-use';
const started = (url: string | null = PROVIDER_PAGE) => ({
  data: {
    contractor_id: ORG,
    onboarding: url === null ? null : { url, valid_until: '2026-12-01T14:00:00.000Z' },
  },
});

/** The company's context and an empty payout report; the payment setup as the test says. */
async function mock(
  page: Page,
  onSetup: (route: Route) => Promise<void>,
  role = 'contractor_admin',
  onPress: (route: Route, step: Step) => Promise<void> = (route) =>
    answer(route, 500, failure('INTERNAL_UNEXPECTED')),
) {
  await page.route('https://provider.example/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<h1>Stand-in for the provider</h1>' }),
  );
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
    if (path === `/contractors/${ORG}/payment-setup` && request.method() === 'GET') {
      return onSetup(route);
    }
    if (path.startsWith(`/contractors/${ORG}/payment-setup`) && request.method() === 'POST') {
      return onPress(route, path.endsWith('/address') ? 'ADDRESS' : 'START');
    }
    return answer(route, 404, failure('NOT_FOUND'));
  });
}

async function signIn(page: Page): Promise<TestPrincipal> {
  const principal = await mintPrincipal('homeowner');
  await page.goto('/sign-in');
  await page.getByLabel('Test sign-in token (development only)').fill(principal.token);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(/\/dashboard$/);
  return principal;
}
const card = (page: Page) => page.getByTestId('payment-setup');

for (const [state, step, at, title, words] of [
  ['NOT_AVAILABLE', null, null, 'Not open yet.', 'You have missed nothing.'],
  [
    'NOT_STARTED',
    'START',
    null,
    'Not started.',
    'You enter your details on our payment provider’s',
  ],
  ['BEING_PREPARED', null, null, 'Being prepared.', 'Fixora is working on your payment setup.'],
  ['BEING_PREPARED', 'START', null, 'Not finished yet.', 'You can go on now.'],
  [
    // the account exists, and the setup is withheld in this environment
    'DETAILS_NEEDED',
    null,
    null,
    'Not open just now.',
    'payment setup is not open just now.',
  ],
  [
    'DETAILS_NEEDED',
    'ADDRESS',
    AT,
    'Your details are needed.',
    'Our payment provider last answered on Dec 1, 2026, 1:00 PM UTC.',
  ],
  [
    'READY',
    null,
    AT,
    'Finished.',
    'Our payment provider last answered on Dec 1, 2026, 1:00 PM UTC.',
  ],
] as const) {
  const button =
    step === null
      ? undefined
      : state === 'NOT_STARTED'
        ? 'Start payment setup'
        : 'Continue payment setup';
  test(`AC: ${state}${at === null ? '' : ' with the time of the answer'}: said in words over the payouts, ${button === undefined ? 'without a button' : `with "${button}"`}`, async ({
    page,
    checkAccessibility,
  }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await mock(page, (route) => answer(route, 200, setup(state, step, at)));
    await signIn(page);
    await page.goto('/payouts');
    await expect(page.getByTestId('payment-setup-title')).toHaveText(title);
    await expect(card(page)).toContainText(words);
    await expect(card(page)).toContainText(
      'Fixora never asks for your bank details by email or phone. (Placeholder)',
    );
    await expect(card(page).getByRole('button')).toHaveText(button === undefined ? [] : [button]);
    await expect(page.getByTestId('payouts-empty')).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
      .toBeLessThanOrEqual(360);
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
      : answer(route, 200, setup('READY', null, AT)),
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
  await mock(page, (route) => answer(route, 200, setup('READY', null, AT, USER)));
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
      return answer(route, 200, setup('READY', null, AT));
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
  await mock(page, (route) => answer(route, 200, setup('DETAILS_NEEDED', 'ADDRESS')));
  await signIn(page);
  await page
    .getByTestId('to-do')
    .getByRole('link', { name: /Check your payment setup/ })
    .click();
  await expect(page).toHaveURL(/\/payouts$/);
  await expect(page.getByTestId('payment-setup-title')).toHaveText('Your details are needed.');
});

const press = (page: Page) =>
  card(page)
    .getByRole('button', { name: /payment setup$/ })
    .click();
const note = (page: Page) => page.getByTestId('payment-setup-note');

/** The page with its button. `states`: before a press, and after it. */
async function open(
  page: Page,
  onPress: (route: Route, count: number) => Promise<void>,
  states: readonly ReturnType<typeof setup>[] = [setup('NOT_STARTED', 'START')],
  search = '',
) {
  const seen = { reads: 0, presses: [] as Step[] };
  await mock(
    page,
    (route) => {
      const body = states[Math.min(seen.presses.length, states.length - 1)];
      seen.reads += 1;
      return answer(route, 200, body);
    },
    'contractor_admin',
    (route, step) => {
      seen.presses.push(step);
      return onPress(route, seen.presses.length);
    },
  );
  const who = await signIn(page);
  await page.goto(`/payouts${search}`);
  await expect(page.getByTestId('payment-setup-title')).toBeVisible();
  return Object.assign(seen, { who });
}

test("AC: a press opens the provider's page in this window; the address is kept nowhere", async ({
  page,
}) => {
  const seen = await open(page, (route) => answer(route, 201, started()));
  await press(page);
  await expect(page).toHaveURL(PROVIDER_PAGE);
  expect(seen.presses).toEqual(['START']);
  await page.goBack();
  await expect(page).toHaveURL(/\/payouts$/);
  await expect(card(page).getByRole('button', { name: 'Start payment setup' })).toBeEnabled();
  expect(await page.content()).not.toContain('one-use');
  expect(
    await page.evaluate(() => JSON.stringify([localStorage, sessionStorage, document.cookie])),
  ).not.toContain('one-use');
});

test('AC: two quick presses send one request, and the button is off meanwhile', async ({
  page,
}) => {
  let release = (): void => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const seen = await open(page, async (route) => {
    await held;
    await answer(route, 201, started());
  });
  await card(page)
    .getByRole('button', { name: 'Start payment setup' })
    .evaluate((button: HTMLButtonElement) => {
      button.click();
      button.click();
    });
  await expect(card(page).getByRole('button', { name: 'Opening the page' })).toBeDisabled();
  release();
  await expect(page).toHaveURL(PROVIDER_PAGE);
  expect(seen.presses).toEqual(['START']);
});

test('AC: an old sign-in: the person signs in again on the page, and only a new press asks again', async ({
  page,
  checkAccessibility,
}) => {
  let old = true;
  const seen = await open(
    page,
    (route) =>
      old
        ? answer(route, 401, failure('AUTH_RECENT_SIGN_IN_REQUIRED'))
        : answer(route, 201, started()),
    [setup('DETAILS_NEEDED', 'ADDRESS')],
  );
  await press(page);
  await expect(note(page)).toHaveText(
    'Sign in again at the top of this page. Then press the button again.',
  );
  const again = page.getByRole('region', { name: 'Your session has ended' });
  await expect(again).toBeVisible();
  await checkAccessibility();
  old = false;
  const asked = seen.presses.length;
  await again
    .getByLabel('Test sign-in token (development only)')
    .fill((await renewPrincipal(seen.who)).token);
  await again.getByRole('button', { name: 'Sign in' }).click();
  await expect(again).toHaveCount(0);
  expect(seen.presses).toHaveLength(asked);
  await press(page);
  await expect(page).toHaveURL(PROVIDER_PAGE);
  expect(seen.presses).toHaveLength(asked + 1);
});

for (const [name, reply, after, says] of [
  [
    'the answer is lost',
    (route: Route) => route.abort('connectionreset'),
    setup('DETAILS_NEEDED', 'ADDRESS'),
    'We could not open our payment provider’s page. Read below how far your setup is, then try again.',
  ],
  [
    'the start succeeded and no address came',
    (route: Route) => answer(route, 201, started(null)),
    setup('DETAILS_NEEDED', 'ADDRESS'),
    'Your payment setup is started. Press the button to go on.',
  ],
  [
    'Fixora staff started it first',
    (route: Route) => answer(route, 409, failure('COMMERCE_PAYEE_ALREADY_ONBOARDED')),
    setup('DETAILS_NEEDED', 'ADDRESS'),
    'Your payment setup is started. Press the button to go on.',
  ],
  [
    'it is finished meanwhile',
    (route: Route) => answer(route, 409, failure('COMMERCE_PAYEE_SETUP_FINISHED')),
    setup('READY', null, AT),
    'Our payment provider needs nothing more from you now.',
  ],
  [
    'Fixora has to settle something first',
    (route: Route) => answer(route, 409, failure('COMMERCE_PAYEE_SETUP_BEING_PREPARED')),
    setup('BEING_PREPARED', null),
    'You cannot go on just now. We will show here when you can.',
  ],
  [
    'this administrator may not do it',
    (route: Route) =>
      answer(route, 409, {
        error: {
          code: 'COMMERCE_PRECONDITION_NOT_MET',
          message: 'x',
          retryable: false,
          details: { precondition: 'PAYOUT_SENT_BY_YOU' },
        },
      }),
    setup('NOT_STARTED', 'START'),
    'You cannot do this step yourself for this company. Another administrator of your company can do it. Contact Fixora support if there is nobody else.',
  ],
  [
    'the setup is withheld meanwhile',
    (route: Route) => answer(route, 503, failure('COMMERCE_PAYEE_SETUP_ADDRESS_REFUSED')),
    setup('NOT_AVAILABLE', null),
    'You cannot do this just now. Nothing was changed.',
  ],
] as const) {
  test(`AC: ${name}: said once, the state is read again, and nothing is sent by itself`, async ({
    page,
    checkAccessibility,
  }) => {
    const seen = await open(page, reply, [setup('NOT_STARTED', 'START'), after]);
    const reads = seen.reads;
    await press(page);
    await expect(note(page)).toHaveText(says);
    await expect(card(page)).toHaveAttribute('data-setup', after.data.state);
    await expect(note(page)).toBeFocused();
    expect(seen.presses).toEqual(['START']);
    expect(seen.reads).toBe(reads + 1);
    await expect(page).toHaveURL(/\/payouts$/);
    await checkAccessibility();
  });
}

test("AC: an address that is not the provider's own secure page is not opened", async ({
  page,
}) => {
  await open(page, (route) => answer(route, 201, started('http://provider.example/onboard')));
  await press(page);
  await expect(note(page)).toContainText('We could not open our payment provider’s page.');
  await expect(page).toHaveURL(/\/payouts$/);
});

for (const [value, says] of [
  ['expired', 'That page had run out. Press the button to get a new one.'],
  ['back', 'You are back at Fixora. What you just sent can take a while to show here.'],
] as const) {
  test(`AC: sent back as "${value}": the page says so once, and asks for no address by itself`, async ({
    page,
  }) => {
    const seen = await open(
      page,
      (route) => answer(route, 201, started()),
      [setup('DETAILS_NEEDED', 'ADDRESS')],
      `?setup=${value}`,
    );
    await expect(note(page)).toHaveText(says);
    await expect(page).toHaveURL(/\/payouts$/);
    expect(seen.presses).toEqual([]);
    await page.reload();
    await expect(page.getByTestId('payment-setup-title')).toBeVisible();
    await expect(note(page)).toHaveCount(0);
    await press(page);
    await expect(page).toHaveURL(PROVIDER_PAGE);
    expect(seen.presses).toEqual(['ADDRESS']);
  });
}

test("the dashboard's to-do list names a setup that was not started", async ({ page }) => {
  await mock(page, (route) => answer(route, 200, setup('NOT_STARTED', 'START')));
  await signIn(page);
  await expect(
    page.getByTestId('to-do').getByRole('link', { name: /Set up how your company is paid/ }),
  ).toBeVisible();
});
