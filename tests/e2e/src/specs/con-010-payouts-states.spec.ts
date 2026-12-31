import { readFileSync } from 'node:fs';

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
 * FIX-CON-010: the states of the payout report that the real server cannot be driven to on demand
 * (no payout is created in any environment yet, G-COM-002-6): every payout state with its amount, a
 * failed re-read after a good answer (stale, export withdrawn), offline then reconnect, a refusal,
 * an answer out of contract, the export's file, a technician-role member, 360 px. Every 2xx body
 * served is held to the published contract by the E2E control server (`checkMockedAnswer`). The
 * journey itself runs UNMOCKED in `con-010-payouts.spec.ts`.
 */
test.use({ baseURL: CONTRACTOR_ORIGIN });

const CORS = {
  'access-control-allow-origin': CONTRACTOR_ORIGIN,
  'access-control-expose-headers': 'x-correlation-id',
};
const ORG = '33333333-3333-4333-8333-333333333333';
const USER = '55555555-5555-4555-8555-555555555555';
const PAYOUTS_PATH = `/contractors/${ORG}/payouts/v2`;
const STATES = [
  'NOT_ELIGIBLE',
  'ELIGIBLE',
  'HOLD',
  'RELEASE_PENDING',
  'RELEASED',
  'PAID',
  'FAILED',
] as const;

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

const id = (n: number, prefix: string) =>
  `${prefix.repeat(8)}-${prefix.repeat(4)}-4${prefix.repeat(3)}-8${prefix.repeat(3)}-${String(n).padStart(12, '0')}`;
const payout = (n: number, status: string, minor: number) => ({
  payout_id: id(n, '4'),
  work_order_id: id(n, '6'),
  status,
  status_changed_at: '2026-11-30T10:00:00.000Z',
  recorded_at: '2026-11-29T09:00:00.000Z',
  amount: { amount_minor: minor, currency: 'USD' },
});
const report = (payouts: unknown[], over: Record<string, unknown> = {}) => ({
  data: {
    contractor_id: ORG,
    as_of: '2026-12-01T14:05:09.000Z',
    has_more: false,
    payouts,
    unfinished_jobs: [],
    pay_waiting: [],
    ...over,
  },
});
const EVERY = report(STATES.map((state, index) => payout(index + 1, state, 8_200 + index)));

type Handler = (route: Route) => Promise<void>;

/** One dispatcher over the API origin: the context reads, and the payouts as the test says. */
async function mock(page: Page, role: string, onPayouts: Handler, seen: string[] = []) {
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
    // FIX-CON-013: the card over the report; its states are `con-013-payment-setup-states.spec.ts`
    if (path === `/contractors/${ORG}/payment-setup`) {
      return answer(route, 200, {
        data: {
          contractor_id: ORG,
          state: 'READY',
          provider_answered_at: '2026-12-01T13:00:00.000Z',
          next_step: null,
        },
      });
    }
    if (path === PAYOUTS_PATH) {
      seen.push(request.method());
      return onPayouts(route);
    }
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

const rows = (page: Page) => page.getByTestId('payout-row');

// times are shown in the viewer's own zone; these steps read them in one
test.use({ timezoneId: 'UTC' });

test('FIX-COM-005 box 4: the company sees what was decided about an unfinished job; no payout, no action', async ({
  page,
  checkAccessibility,
}) => {
  const jobs = [
    {
      work_order_id: id(1, '6'),
      outcome: 'CHARGED',
      decided_at: '2026-11-30T10:00:00.000Z',
    },
    {
      work_order_id: id(2, '6'),
      outcome: 'NOTHING_CHARGED',
      decided_at: '2026-11-29T10:00:00.000Z',
    },
  ];
  await mock(page, 'contractor_admin', (route) =>
    answer(route, 200, report([], { unfinished_jobs: jobs })),
  );
  await signIn(page);
  await page.goto('/payouts');
  const listed = page.getByTestId('unfinished-job');
  await expect(listed).toHaveCount(2);
  await expect(listed.first()).toContainText('The homeowner was charged');
  await expect(listed.first()).not.toContainText('$');
  await expect(page.getByTestId('unfinished-jobs').getByRole('link')).toHaveAttribute(
    'href',
    '/support',
  );
  await expect(listed.last()).toContainText('Nothing was charged to the homeowner');
  await expect(page.getByTestId('payouts-empty')).toBeVisible();
  // the file holds the jobs of this list
  await expect(page.getByTestId('payouts-export')).toBeVisible();
  await checkAccessibility();
});

test('G-COM-005-16: a job whose pay waits for Fixora is told, without an amount or a date', async ({
  page,
  checkAccessibility,
}) => {
  const waiting = [{ work_order_id: id(1, '6'), since: '2026-11-30T10:00:00.000Z' }];
  await mock(page, 'contractor_admin', (route) =>
    answer(route, 200, report([], { pay_waiting: waiting })),
  );
  await signIn(page);
  await page.goto('/payouts');
  const section = page.getByTestId('pay-waiting');
  await expect(section.getByRole('heading')).toHaveText('Pay on hold');
  await expect(section).toContainText('Your company’s pay for them waits until that is settled.');
  await expect(section.getByTestId('pay-waiting-job')).toHaveCount(1);
  await expect(section).not.toContainText('USD');
  await checkAccessibility();
});

test('AC: every payout state in words with the amount paid out; the screen derives nothing', async ({
  page,
  checkAccessibility,
}) => {
  await mock(page, 'contractor_admin', (route) => answer(route, 200, EVERY));
  await signIn(page);
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Payouts' })
    .click();
  await expect(page).toHaveURL(/\/payouts$/);
  await expect(rows(page)).toHaveCount(7);
  await expect(page.getByTestId('payout-words')).toHaveText([
    'Not ready for payout yet',
    'Waiting for Fixora to release it',
    'Waiting for Fixora to release it',
    'Being sent to your company',
    'Sent to your company',
    'Paid to your company',
    'The payout did not go through. Contact Fixora support',
  ]);
  await expect(page.getByTestId('payout-amount').first()).toHaveText('$82.00');
  // the whole work order reference opens in place, by keyboard as by touch
  const reference = page.getByTestId('work-order-reference').first();
  await expect(reference.getByText(id(1, '6'))).toBeHidden();
  await reference.locator('summary').press('Enter');
  await expect(reference.getByText(id(1, '6'))).toBeVisible();
  await expect(page.getByTestId('payouts-current')).toContainText('Dec 1, 2026, 2:05 PM UTC');
  await expect(page.locator('main')).not.toContainText(/total|fee|share|%/i);
  await checkAccessibility();
});

test('AC: the export is a CSV of exactly the rows on screen, every cell quoted', async ({
  page,
}) => {
  await mock(page, 'contractor_admin', (route) => answer(route, 200, EVERY));
  await signIn(page);
  await page.goto('/payouts');
  await expect(rows(page)).toHaveCount(7);
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Export CSV' }).click(),
  ]);
  expect(file.suggestedFilename()).toBe('fixora-payouts-2026-12-01.csv');
  const path = await file.path();
  const text = readFileSync(path, 'utf8');
  const lines = text.trimEnd().split('\r\n');
  expect(lines).toHaveLength(9);
  expect(lines[0]).toBe('"Report as of (UTC)","2026-12-01T14:05:09.000Z"');
  expect(lines[2]).toBe(
    `"Payout","${id(1, '4')}","${id(1, '6')}","Not ready for payout yet","NOT_ELIGIBLE","82.00","USD","2026-11-30T10:00:00.000Z","2026-11-29T09:00:00.000Z"`,
  );
  for (const line of lines) expect(line.startsWith('"')).toBe(true);
});

test('AC: beside other lists the export holds their rows too, by kind and without an amount, and the page says so', async ({
  page,
  checkAccessibility,
}) => {
  const others = {
    pay_waiting: [{ work_order_id: id(8, '6'), since: '2026-11-30T10:00:00.000Z' }],
    unfinished_jobs: [
      { work_order_id: id(9, '6'), outcome: 'CHARGED', decided_at: '2026-11-30T10:00:00.000Z' },
    ],
  };
  const both = { data: { ...EVERY.data, ...others } };
  await mock(page, 'contractor_admin', (route) => answer(route, 200, both));
  await signIn(page);
  await page.goto('/payouts');
  await expect(page.getByTestId('payouts-export-note')).toHaveText(
    'The export holds every row on this page. Only payouts have an amount.',
  );
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Export CSV' }).click(),
  ]);
  const text = readFileSync(await file.path(), 'utf8');
  const lines = text.trimEnd().split('\r\n');
  expect(lines).toHaveLength(11);
  expect(lines.slice(9)).toEqual([
    `"Pay on hold","","${id(8, '6')}","Waiting for Fixora","","","","2026-11-30T10:00:00.000Z",""`,
    `"Job that ended unfinished","","${id(9, '6')}","The homeowner was charged","CHARGED","","","2026-11-30T10:00:00.000Z",""`,
  ]);
  await checkAccessibility();
});

test('AC: a state newer than this app reads as words with its code, never blank or an error (D-10)', async ({
  page,
  checkAccessibility,
}) => {
  // a payout state the published contract does not have yet
  servesMalformedOnPurpose();
  await mock(page, 'contractor_admin', (route) =>
    answer(route, 200, report([payout(1, 'ON_REVIEW', 8_200), payout(2, 'PAID', 8_201)])),
  );
  await signIn(page);
  await page.goto('/payouts');
  await expect(rows(page)).toHaveCount(2);
  await expect(page.getByTestId('payout-words')).toHaveText([
    'Status not known: On review',
    'Paid to your company',
  ]);
  await expect(page.getByTestId('payout-amount').first()).toHaveText('$82.00');
  await expect(page.getByRole('button', { name: 'Export CSV' })).toBeVisible();
  await checkAccessibility();
});

test('AC: none recorded yet is a plain line, with nothing to export', async ({
  page,
  checkAccessibility,
}) => {
  await mock(page, 'contractor_admin', (route) => answer(route, 200, report([])));
  await signIn(page);
  await page.goto('/payouts');
  await expect(page.getByTestId('payouts-empty')).toHaveText('No payout recorded yet.');
  await expect(page.getByRole('button', { name: 'Export CSV' })).toHaveCount(0);
  await checkAccessibility();
});

test('AC: a failed re-read keeps the report marked "Not current" and withdraws the export; a good one restores it', async ({
  page,
  checkAccessibility,
}) => {
  let calls = 0;
  await mock(page, 'contractor_admin', (route) => {
    calls += 1;
    return calls === 2
      ? answer(route, 503, failure('DATABASE_UNAVAILABLE'))
      : answer(route, 200, EVERY);
  });
  await signIn(page);
  await page.goto('/payouts');
  await expect(rows(page)).toHaveCount(7);
  await page.getByRole('button', { name: 'Refresh' }).click();
  const stale = page.getByTestId('payouts-stale');
  await expect(stale).toHaveAttribute('data-reason', 'read_failed');
  await expect(stale).toContainText('Not current.');
  await expect(stale).toContainText('Dec 1, 2026, 2:05 PM UTC');
  await expect(rows(page)).toHaveCount(7);
  await expect(page.getByRole('button', { name: 'Export CSV' })).toHaveCount(0);
  await expect(page.getByTestId('payouts-live')).toHaveText('The report is not current.');
  await checkAccessibility();
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.getByTestId('payouts-current')).toBeVisible();
  await expect(stale).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Export CSV' })).toBeVisible();
  expect(calls).toBe(3);
});

test('AC: offline marks the report stale without a read; reconnecting reads again', async ({
  page,
  context,
}) => {
  let calls = 0;
  await mock(page, 'contractor_admin', (route) => {
    calls += 1;
    return answer(route, 200, EVERY);
  });
  await signIn(page);
  await page.goto('/payouts');
  await expect(rows(page)).toHaveCount(7);
  await context.setOffline(true);
  await expect(page.getByTestId('payouts-stale')).toHaveAttribute('data-reason', 'offline');
  await expect(page.getByRole('button', { name: 'Export CSV' })).toHaveCount(0);
  await context.setOffline(false);
  await expect(page.getByTestId('payouts-current')).toBeVisible();
  await expect.poll(() => calls).toBe(2);
});

test('AC: a server refusal shows the report is not available, and no amount', async ({
  page,
  checkAccessibility,
}) => {
  await mock(page, 'contractor_admin', (route) => answer(route, 403, failure('AUTH_FORBIDDEN')));
  await signIn(page);
  await page.goto('/payouts');
  await expect(page.locator('main [data-state="forbidden"]')).toContainText(
    'The payout report is not available',
  );
  await expect(page.locator('main')).not.toContainText('USD');
  await checkAccessibility();
});

test('AC: an answer out of contract shows the error, nothing of it', async ({ page }) => {
  servesMalformedOnPurpose();
  await mock(page, 'contractor_admin', (route) =>
    answer(route, 200, report([payout(1, 'HOLD', 100)], { contractor_id: USER })),
  );
  await signIn(page);
  await page.goto('/payouts');
  await expect(page.locator('main [data-state="unexpected"]')).toBeVisible();
  await expect(rows(page)).toHaveCount(0);
});

test('AC: a technician-role member has no Payouts entry, sees the report is not available, and nothing is requested', async ({
  page,
}) => {
  const seen: string[] = [];
  await mock(page, 'technician', (route) => answer(route, 200, EVERY), seen);
  await signIn(page);
  await expect(page.getByTestId('shell-role')).toHaveText('Technician');
  await expect(page.getByRole('link', { name: 'Payouts' })).toHaveCount(0);
  await page.goto('/payouts');
  await expect(page.locator('main [data-state="forbidden"]')).toBeVisible();
  expect(seen).toEqual([]);
});

test('AC: at 360 px each payout is a row that fits: neither the page nor the table scrolls sideways', async ({
  page,
  checkAccessibility,
}) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await mock(page, 'contractor_admin', (route) => answer(route, 200, EVERY));
  await signIn(page);
  await page.goto('/payouts');
  await expect(rows(page)).toHaveCount(7);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
  // the longest value open too, and still a table with its headers for assistive technology
  await page.getByTestId('work-order-reference').first().locator('summary').click();
  const table = await page
    .locator('.table-wrap')
    .evaluate((wrap) => wrap.scrollWidth - wrap.clientWidth);
  expect(table).toBeLessThanOrEqual(0);
  await expect(page.getByRole('table', { name: 'Payouts to your company' })).toBeVisible();
  await expect(page.getByRole('columnheader')).toHaveCount(5);
  await expect(page.getByRole('row')).toHaveCount(8);
  await checkAccessibility();
});
