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
 * FIX-CON-009 Part 2: the states of the job report screen that the real server cannot be driven to
 * on demand (a held answer, an outage then a retry, the 500 of the technician-row bound, a failed
 * re-read, a refusal, a key from a newer server, an answer out of contract, a technician-role
 * member). Every one runs against a MOCKED API origin, and every 2xx body served is held to the
 * published contract by the E2E control server (`checkMockedAnswer`; the spec fails on any
 * violation). A body that breaks the contract on purpose says so (`deliberate` or
 * `servesMalformedOnPurpose`). The journey itself runs UNMOCKED in `con-009-jobs-live.spec.ts`.
 */
test.use({ baseURL: CONTRACTOR_ORIGIN });

const CORS = {
  'access-control-allow-origin': CONTRACTOR_ORIGIN,
  'access-control-expose-headers': 'x-correlation-id',
};
const ORG = '33333333-3333-4333-8333-333333333333';
const USER = '55555555-5555-4555-8555-555555555555';
const REPORT_PATH = `/contractors/${ORG}/job-report`;
const STATES = [
  'CREATED',
  'ACCEPTED',
  'TECH_REVIEW',
  'SCOPE_CONFIRMED',
  'SCHEDULED',
  'EN_ROUTE',
  'ARRIVED',
  'IN_PROGRESS',
  'COMPLETED',
  'CUSTOMER_REVIEW',
  'CLOSED',
  'SCOPE_CHANGE_PENDING',
  'CUSTOMER_APPROVED',
  'CUSTOMER_REJECTED',
  'CANCELLED',
] as const;
const zeros = (keys: readonly string[]) => Object.fromEntries(keys.map((key) => [key, 0]));

test.afterEach(() => {
  expect(takeContractViolations()).toEqual([]);
});

async function answer(
  route: Route,
  status: number,
  body: unknown,
  deliberate: readonly string[] = [],
): Promise<void> {
  await checkMockedAnswer(route.request(), status, body, deliberate);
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

const report = (
  over: {
    live?: number;
    ended?: Record<string, number>;
    states?: Record<string, number>;
  } = {},
) => ({
  data: {
    contractor_id: ORG,
    as_of: '2026-11-27T14:05:09.000Z',
    assignments: {
      live: over.live ?? 0,
      ended_by_reason: {
        ...zeros(['REQUEST_CANCELLED', 'STAFF_TAKEOVER', 'WORK_COMPLETED', 'UNRECORDED']),
        ...over.ended,
      },
    },
    work_orders: { by_state: { ...zeros(STATES), ...over.states } },
  },
});
const BUSY = report({ live: 2, ended: { WORK_COMPLETED: 6 }, states: { CLOSED: 5, SCHEDULED: 1 } });

type Handler = (route: Route) => Promise<void>;

/** One dispatcher over the API origin: the context reads, and the report as the test says. */
async function mock(page: Page, role: string, onReport: Handler, seen: string[] = []) {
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
    if (path === REPORT_PATH) {
      seen.push(request.method());
      return onReport(route);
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

const counts = (page: Page) => page.getByTestId('count');
/** The count cell of the row whose header is exactly `label`. */
const countOf = (page: Page, label: string) =>
  page
    .getByRole('row')
    .filter({ has: page.getByRole('rowheader', { name: label, exact: true }) })
    .getByRole('cell');

// times are shown in the viewer's own zone; these steps read them in one
test.use({ timezoneId: 'UTC' });

test('AC: while the report is read the screen says so, then shows exactly the counts sent', async ({
  page,
  checkAccessibility,
}) => {
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await mock(page, 'contractor_admin', async (route) => {
    await held;
    await answer(route, 200, BUSY);
  });
  await signIn(page);
  await page.goto('/jobs');
  await expect(page.locator('main [data-state="loading"]')).toBeVisible();
  await expect(counts(page)).toHaveCount(0);
  release();
  await expect(page.getByTestId('assignment-counts').getByTestId('count')).toHaveText([
    // the live count, then the reasons with work, then the zeros
    '2',
    '6',
    '0',
    '0',
    '0',
  ]);
  const byState = page.getByTestId('work-order-counts').getByTestId('count');
  await expect(byState).toHaveCount(15);
  await expect(countOf(page, 'Scheduled')).toHaveText('1');
  await expect(countOf(page, 'Closed')).toHaveText('5');
  await expect(page.getByTestId('report-read-at')).toHaveText(
    'Counted at Nov 27, 2026, 2:05 PM UTC.',
  );
  // nothing derived: no total, share or ranking appears beside the counts
  await expect(page.locator('main')).not.toContainText(/total|%|rank|score|average/i);
  await checkAccessibility();
});

test('AC: all zeros is a real answer: every row at zero and a plain line saying so', async ({
  page,
  checkAccessibility,
}) => {
  await mock(page, 'contractor_admin', (route) => answer(route, 200, report()));
  await signIn(page);
  await page.goto('/jobs');
  await expect(page.getByTestId('nothing-yet')).toHaveText(
    'Your company has no assignments or work orders yet, so every count is zero.',
  );
  await expect(counts(page)).toHaveCount(20);
  expect(new Set(await counts(page).allTextContents())).toEqual(new Set(['0']));
  await expect(page.locator('main [role="alert"]')).toHaveCount(0);
  await checkAccessibility();
});

test('AC: an outage shows the error with a retry, and the retry reads again and shows the counts', async ({
  page,
  checkAccessibility,
}) => {
  const seen: string[] = [];
  let calls = 0;
  await mock(
    page,
    'contractor_admin',
    (route) => {
      calls += 1;
      return calls === 1
        ? answer(route, 503, failure('DATABASE_UNAVAILABLE'))
        : answer(route, 200, BUSY);
    },
    seen,
  );
  await signIn(page);
  await page.goto('/jobs');
  await expect(page.locator('main [data-state="unavailable"]')).toBeVisible();
  await expect(counts(page)).toHaveCount(0);
  await checkAccessibility();
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(counts(page)).toHaveCount(20);
  expect(seen).toEqual(['GET', 'GET']);
});

test('AC: the server failing the report (the 500 of the technician-row bound) shows the error and its reference, never zeros', async ({
  page,
  checkAccessibility,
}) => {
  await mock(page, 'contractor_admin', (route) =>
    answer(route, 500, failure('INTERNAL_UNEXPECTED')),
  );
  await signIn(page);
  await page.goto('/jobs');
  await expect(page.locator('main [data-state="unexpected"]')).toBeVisible();
  await expect(page.getByTestId('support-reference')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
  await expect(counts(page)).toHaveCount(0);
  await expect(page.getByTestId('nothing-yet')).toHaveCount(0);
  await checkAccessibility();
});

test('AC: a failed "Count again" shows the error, and none of the earlier counts', async ({
  page,
  checkAccessibility,
}) => {
  let calls = 0;
  await mock(page, 'contractor_admin', (route) => {
    calls += 1;
    return calls === 1
      ? answer(route, 200, BUSY)
      : answer(route, 503, failure('DATABASE_UNAVAILABLE'));
  });
  await signIn(page);
  await page.goto('/jobs');
  await expect(counts(page)).toHaveCount(20);
  await page.getByRole('button', { name: 'Count again' }).click();
  await expect(page.locator('main [data-state="unavailable"]')).toBeVisible();
  await expect(counts(page)).toHaveCount(0);
  // the live region stays, empty: no earlier read time is shown
  await expect(page.getByTestId('report-read-at')).toHaveText('');
  expect(calls).toBe(2);
  await checkAccessibility();
});

test('AC: a server refusal says the report is not available, with no hint of any other company', async ({
  page,
  checkAccessibility,
}) => {
  await mock(page, 'contractor_admin', (route) => answer(route, 403, failure('AUTH_FORBIDDEN')));
  await signIn(page);
  await page.goto('/jobs');
  const refused = page.locator('main [data-state="forbidden"]');
  await expect(refused).toBeVisible();
  await expect(refused).toHaveText(
    'The job report is not availableYour account cannot open the job report.',
  );
  await expect(counts(page)).toHaveCount(0);
  await checkAccessibility();
});

test('AC: a status from a newer server is shown as its own unknown row, never dropped or raw', async ({
  page,
  checkAccessibility,
}) => {
  await mock(page, 'contractor_admin', (route) => {
    const body = report({ states: { CLOSED: 1 } });
    const shaped = {
      data: {
        ...body.data,
        work_orders: { by_state: { ...body.data.work_orders.by_state, ON_HOLD: 3 } },
      },
    };
    // ON_HOLD is the one key the contract does not list; the rest is still held to it
    return answer(route, 200, shaped, ['ON_HOLD']);
  });
  await signIn(page);
  await page.goto('/jobs');
  const rows = page.getByTestId('work-order-counts').getByTestId('count-row');
  await expect(rows).toHaveCount(16);
  // exactly one row is unknown: after the known row with work, before the zeros
  const unknown = page.locator('[data-testid="count-row"][data-known="false"]');
  await expect(unknown).toHaveCount(1);
  await expect(unknown.getByRole('rowheader')).toHaveText('Unknown status');
  await expect(unknown.getByRole('cell')).toHaveText('3');
  await expect(rows.nth(0).getByRole('rowheader')).toHaveText('Closed');
  await expect(rows.nth(1)).toHaveAttribute('data-known', 'false');
  await expect(page.locator('main')).not.toContainText('ON_HOLD');
  // the unknown count is not "nothing yet" and moves no known row
  await expect(page.getByTestId('nothing-yet')).toHaveCount(0);
  await expect(countOf(page, 'Closed')).toHaveText('1');
  await checkAccessibility();
});

test('AC: an answer out of contract (a state missing) shows the error, never a zero in its place', async ({
  page,
}) => {
  servesMalformedOnPurpose();
  await mock(page, 'contractor_admin', (route) => {
    const body = report({ live: 1 });
    const { CLOSED: closed, ...partial } = body.data.work_orders.by_state;
    expect(closed).toBe(0);
    return answer(route, 200, { data: { ...body.data, work_orders: { by_state: partial } } });
  });
  await signIn(page);
  await page.goto('/jobs');
  await expect(page.locator('main [data-state="unexpected"]')).toBeVisible();
  await expect(counts(page)).toHaveCount(0);
});

test('AC: a technician-role member has no Jobs entry, sees the report is not available, and nothing is requested', async ({
  page,
  checkAccessibility,
}) => {
  const seen: string[] = [];
  await mock(page, 'technician', (route) => answer(route, 200, BUSY), seen);
  await signIn(page);
  await expect(page.getByTestId('shell-role')).toHaveText('Technician');
  await expect(page.getByRole('link', { name: 'Jobs' })).toHaveCount(0);
  await page.goto('/jobs');
  await expect(page.locator('main [data-state="forbidden"]')).toBeVisible();
  await expect(counts(page)).toHaveCount(0);
  await checkAccessibility();
  expect(seen).toEqual([]);
});

test('review MINOR-3: "Count again" is announced in the same polite region, and the time is machine-readable', async ({
  page,
  checkAccessibility,
}) => {
  let calls = 0;
  await mock(page, 'contractor_admin', (route) => {
    calls += 1;
    const body = report({ live: calls });
    const asOf = calls === 1 ? '2026-11-27T14:05:09.000Z' : '2026-11-27T14:07:30.000Z';
    return answer(route, 200, { data: { ...body.data, as_of: asOf } });
  });
  await signIn(page);
  await page.goto('/jobs');
  const region = page.getByTestId('report-read-at');
  await expect(region).toHaveText('Counted at Nov 27, 2026, 2:05 PM UTC.');
  await expect(region).toHaveAttribute('role', 'status');
  await expect(region).toHaveAttribute('aria-live', 'polite');
  await expect(region.locator('time')).toHaveAttribute('datetime', '2026-11-27T14:05:09.000Z');
  const before = await region.elementHandle();
  await page.getByRole('button', { name: 'Count again' }).click();
  await expect(region).toHaveText('Counted at Nov 27, 2026, 2:07 PM UTC.');
  await expect(region.locator('time')).toHaveAttribute('datetime', '2026-11-27T14:07:30.000Z');
  // the same live region, never remounted, so assistive technology announces the new answer
  expect(await before.evaluate((node) => node.isConnected)).toBe(true);
  expect(calls).toBe(2);
  await checkAccessibility();
});

test('review MINOR-1: the screen reports job_report_viewed once, with exactly kind, name and route', async ({
  page,
}) => {
  const reports: unknown[] = [];
  await mock(page, 'contractor_admin', (route) => answer(route, 200, BUSY));
  await signIn(page);
  // listened to from the dashboard on, so no earlier page's handles are read after it has gone
  page.on('console', (message) => {
    const [label, value] = message.args();
    if (label === undefined || value === undefined) return;
    void (async () => {
      if ((await label.jsonValue()) === '[fixora report]') reports.push(await value.jsonValue());
    })().catch(() => undefined);
  });
  await page.goto('/jobs');
  await expect(counts(page)).toHaveCount(20);
  await page.getByRole('button', { name: 'Count again' }).click();
  await expect(counts(page)).toHaveCount(20);
  await expect
    .poll(() => reports.filter((r) => JSON.stringify(r).includes('job_report_viewed')))
    .toEqual([{ kind: 'funnel', name: 'job_report_viewed', route: '/jobs' }]);
});

test('review MINOR-2: a 404 on the report still offers a retry', async ({ page }) => {
  await mock(page, 'contractor_admin', (route) => answer(route, 404, failure('NOT_FOUND')));
  await signIn(page);
  await page.goto('/jobs');
  await expect(page.locator('main [data-state="not_found"]')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
  await expect(counts(page)).toHaveCount(0);
});

test.describe('for a viewer in Chicago', () => {
  test.use({ timezoneId: 'America/Chicago' });

  test('the time is in their own zone, and the rows at zero open from one button', async ({
    page,
    checkAccessibility,
  }) => {
    await mock(page, 'contractor_admin', (route) =>
      answer(route, 200, report({ states: { CLOSED: 1 } })),
    );
    await signIn(page);
    await page.goto('/jobs');
    await expect(page.getByTestId('report-read-at')).toHaveText(
      'Counted at Nov 27, 2026, 8:05 AM CST.',
    );
    // shown: the live count and the one state with work; nothing is dropped from the page
    await expect(counts(page)).toHaveCount(20);
    await expect(counts(page).filter({ visible: true })).toHaveCount(2);
    const all = page.getByRole('button', { name: 'Show all states' });
    await expect(all).toHaveAttribute('aria-expanded', 'false');
    await all.click();
    await expect(all).toHaveAttribute('aria-expanded', 'true');
    await expect(counts(page).filter({ visible: true })).toHaveCount(20);
    await checkAccessibility();
    await all.click();
    await expect(counts(page).filter({ visible: true })).toHaveCount(2);
  });
});
