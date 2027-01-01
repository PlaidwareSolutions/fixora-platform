import type { Page, Route } from '@playwright/test';

import {
  API_ORIGIN,
  TECHNICIAN_WEB_ORIGIN,
  checkMockedAnswer,
  expect,
  servesMalformedOnPurpose,
  takeContractViolations,
  test,
} from '../harness/index.js';

/**
 * FIX-TECH-013: the states of `/earnings` that the real server cannot be driven to on demand (no
 * payout can be created in any environment yet, G-COM-002-6): every payout status, the 50-job bound,
 * a failed re-read after a good one (stale shown as stale), a refusal, 360 px.
 * Every one runs against a MOCKED API origin and every 2xx body served is held to the published
 * contract by the E2E control server (`checkMockedAnswer`; the spec fails on any violation). The
 * journey itself, offline and reconnect included, runs UNMOCKED in `tech-013-earnings.spec.ts`.
 */
const CONTRACTOR = '33333333-3333-4333-8333-333333333333';
const TECHNICIAN = 'abcdef12-3333-4333-8333-333333333333';
const CORS = {
  'access-control-allow-origin': TECHNICIAN_WEB_ORIGIN,
  'access-control-expose-headers': 'x-correlation-id, idempotency-replayed',
};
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
  await checkMockedAnswer(route.request(), status, body);
  await route.fulfill({
    status,
    contentType: 'application/json',
    headers: { ...CORS, 'x-correlation-id': route.request().headers()['x-correlation-id'] ?? 'c' },
    body: JSON.stringify(body),
  });
}
const error = (code: string) => ({
  error: { code, message: 'x', retryable: false, details: {} },
});
const workOrder = (n: number) => `0a0a0a0a-0000-4000-8000-${String(n).padStart(12, '0')}`;
const earnings = (
  jobs: { work_order_id: string; completed_at: string; payouts: unknown[] }[],
  hasMore = false,
) => ({
  data: { contractor_id: CONTRACTOR, as_of: '2030-01-05T15:00:00Z', has_more: hasMore, jobs },
  meta: { request_id: 'r', correlation_id: 'c' },
});
const job = (n: number, statuses: readonly string[]) => ({
  work_order_id: workOrder(n),
  completed_at: '2030-01-04T15:00:00Z',
  payouts: statuses.map((status) => ({ status, status_changed_at: '2030-01-05T10:00:00Z' })),
});

interface Seen {
  reads: number;
  methods: string[];
}

async function mock(page: Page, read: (route: Route, n: number) => Promise<void>): Promise<Seen> {
  const seen: Seen = { reads: 0, methods: [] };
  await page.route(`${API_ORIGIN}/api/v1/**`, async (route) => {
    const request = route.request();
    const method = request.method();
    if (method === 'OPTIONS') return route.continue();
    seen.methods.push(method);
    const path = new URL(request.url()).pathname.replace('/api/v1', '');
    if (path === '/me/organization-memberships') {
      return answer(route, 200, {
        data: {
          user_id: '44444444-4444-4444-8444-444444444444',
          memberships: [
            {
              organization_membership_id: '55555555-5555-4555-8555-555555555555',
              organization_id: CONTRACTOR,
              started_at: '2026-11-01T00:00:00Z',
              role_keys: ['opaque'],
            },
          ],
        },
      });
    }
    if (/^\/contractors\/[^/]+\/technicians\/me$/.test(path)) {
      return answer(route, 200, {
        data: {
          id: TECHNICIAN,
          contractor_id: CONTRACTOR,
          status: 'ACTIVE',
          created_at: '2026-10-28T18:00:00.000Z',
          profile_started_at: '2026-10-30T18:00:00.000Z',
          status_changed_at: '2026-11-02T00:00:00Z',
          version: 3,
          service_profile_approved: true,
        },
      });
    }
    if (/^\/contractors\/[^/]+$/.test(path)) {
      return answer(route, 200, {
        data: { id: CONTRACTOR, legal_name: 'Acme Heating LLC', version: 1 },
      });
    }
    if (path === `/technician/contractors/${CONTRACTOR}/earnings` && method === 'GET') {
      seen.reads += 1;
      return read(route, seen.reads);
    }
    return answer(route, 500, error('INTERNAL_UNEXPECTED'));
  });
  return seen;
}

test('signed-out access to /earnings redirects to sign-in and calls no API', async ({ page }) => {
  const calls: string[] = [];
  page.on('request', (request) => {
    if (request.url().startsWith(`${API_ORIGIN}/api/`)) calls.push(request.url());
  });
  await page.goto('/earnings');
  await expect(page).toHaveURL(/\/sign-in$/);
  expect(calls).toEqual([]);
});

test.describe('Earnings (mocked states)', () => {
  test('every payout status in words, a job with none; no amount and no payout action', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    const seen = await mock(page, (route) =>
      answer(
        route,
        200,
        earnings([...STATES.map((status, index) => job(index + 1, [status])), job(20, [])]),
      ),
    );
    await page.goto('/earnings');
    const panel = page.getByTestId('earnings-panel');
    await expect(panel).toHaveAttribute('data-display', 'current');
    await expect(page.getByRole('heading', { name: 'Earnings', level: 1 })).toBeVisible();
    await expect(panel.getByTestId('earnings-job')).toHaveCount(STATES.length + 1);
    const words = {
      NOT_ELIGIBLE: 'Not ready for payout yet',
      ELIGIBLE: 'Waiting for Fixora to release it',
      HOLD: 'Waiting for Fixora to release it',
      RELEASE_PENDING: 'Being sent to your company',
      RELEASED: 'Sent to your company',
      PAID: 'Paid to your company',
      FAILED: 'The payout did not go through. Ask your company',
    };
    for (const status of STATES) {
      await expect(
        panel.locator(`[data-testid="payout-status"][data-status="${status}"]`),
      ).toContainText(words[status]);
    }
    await expect(
      panel.locator(`[data-work-order-id="${workOrder(20)}"] [data-testid="payout-none"]`),
    ).toHaveText('No payout recorded yet');
    await expect(page.getByTestId('earnings-payee-note')).toContainText('not amounts');
    await expect(page.locator('main')).not.toContainText(/\$|USD/);
    // the only control in the panel re-reads; nothing is ever sent
    await expect(panel.getByRole('button')).toHaveCount(1);
    await expect(panel.getByRole('button')).toHaveText('Check with Fixora again');
    await expect(panel.locator('form, input, textarea, a')).toHaveCount(0);
    await checkAccessibility();
    expect(seen.methods.every((m) => m === 'GET')).toBe(true);
  });

  test('a status newer than this app reads as words with its code, never blank or an error', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    // a payout state the published contract does not have yet
    servesMalformedOnPurpose();
    await signInAs('homeowner');
    await mock(page, (route) =>
      answer(route, 200, earnings([job(1, ['ON_REVIEW']), job(2, ['PAID'])])),
    );
    await page.goto('/earnings');
    const panel = page.getByTestId('earnings-panel');
    await expect(panel).toHaveAttribute('data-display', 'current');
    await expect(
      panel.locator('[data-testid="payout-status"][data-status="ON_REVIEW"]'),
    ).toContainText('Status not known ON_REVIEW');
    await expect(panel.locator('[data-testid="payout-status"][data-status="PAID"]')).toContainText(
      'Paid to your company',
    );
    await checkAccessibility();
  });

  test('a failed re-read after a good one keeps the list marked "Not current" with the time Fixora answered; a good one clears it', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    const seen = await mock(page, (route, n) =>
      n === 2
        ? answer(route, 503, error('DATABASE_UNAVAILABLE'))
        : answer(route, 200, earnings([job(1, ['HOLD'])])),
    );
    await page.goto('/earnings');
    const panel = page.getByTestId('earnings-panel');
    await expect(panel).toHaveAttribute('data-display', 'current');
    await panel.getByTestId('earnings-refresh').click();
    await expect(panel).toHaveAttribute('data-display', 'stale');
    const stale = panel.getByTestId('earnings-stale');
    await expect(stale).toHaveAttribute('data-reason', 'read_failed');
    await expect(stale).toContainText('Not current.');
    await expect(stale).toContainText('Fixora last answered at Sat, Jan 5');
    await expect(panel.getByTestId('earnings-current')).toHaveCount(0);
    await expect(panel.getByTestId('payout-status')).toHaveAttribute('data-status', 'HOLD');
    await expect(page.getByTestId('earnings-live')).toHaveText('The list is not current.');
    await checkAccessibility();
    await panel.getByTestId('earnings-refresh').click();
    await expect(panel).toHaveAttribute('data-display', 'current');
    await expect(panel.getByTestId('earnings-stale')).toHaveCount(0);
    await expect(page.getByTestId('earnings-live')).toHaveText('The list is current.');
    expect(seen.reads).toBe(3);
  });

  test('a first read that fails shows the error and no list', async ({ page, signInAs }) => {
    await signInAs('homeowner');
    await mock(page, (route) => answer(route, 503, error('DATABASE_UNAVAILABLE')));
    await page.goto('/earnings');
    const panel = page.getByTestId('earnings-panel');
    await expect(panel.getByTestId('earnings-error')).toBeVisible();
    await expect(panel.getByTestId('earnings-list')).toHaveCount(0);
  });

  test('a refusal is "not available" and drops any earlier list', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    await mock(page, (route, n) =>
      n === 1
        ? answer(route, 200, earnings([job(1, ['PAID'])]))
        : answer(route, 403, error('AUTH_FORBIDDEN')),
    );
    await page.goto('/earnings');
    const panel = page.getByTestId('earnings-panel');
    await expect(panel.getByTestId('earnings-job')).toHaveCount(1);
    await panel.getByTestId('earnings-refresh').click();
    await expect(panel.getByTestId('earnings-unavailable')).toBeVisible();
    await expect(panel.getByTestId('earnings-list')).toHaveCount(0);
    await checkAccessibility();
  });

  test("the account refused for one company: the other company's list, whose read failed, goes too", async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const OTHER = '33333333-3333-4333-8333-444444444444';
    await mock(page, (route, n) =>
      n === 1
        ? answer(route, 200, earnings([job(1, ['PAID'])]))
        : answer(route, 403, error('IDENTITY_ACCOUNT_RESTRICTED')),
    );
    await page.route(`${API_ORIGIN}/api/v1/me/organization-memberships`, (route) =>
      route.request().method() === 'OPTIONS'
        ? route.fallback()
        : answer(route, 200, {
            data: {
              user_id: '44444444-4444-4444-8444-444444444444',
              memberships: [CONTRACTOR, OTHER].map((organization, i) => ({
                organization_membership_id: `55555555-5555-4555-8555-55555555555${String(i)}`,
                organization_id: organization,
                started_at: '2026-11-01T00:00:00Z',
                role_keys: ['opaque'],
              })),
            },
          }),
    );
    await page.route(`${API_ORIGIN}/api/v1/contractors/${OTHER}/technicians/me`, (route) =>
      route.request().method() === 'OPTIONS'
        ? route.fallback()
        : answer(route, 200, {
            data: {
              id: 'abcdef12-3333-4333-8333-444444444444',
              contractor_id: OTHER,
              status: 'ACTIVE',
              created_at: '2026-10-28T18:00:00.000Z',
              profile_started_at: '2026-10-30T18:00:00.000Z',
              status_changed_at: '2026-11-02T00:00:00Z',
              version: 3,
              service_profile_approved: true,
            },
          }),
    );
    let reads = 0;
    await page.route(`${API_ORIGIN}/api/v1/technician/contractors/${OTHER}/earnings`, (route) => {
      if (route.request().method() === 'OPTIONS') return route.fallback();
      reads += 1;
      return reads === 1
        ? answer(route, 200, earnings([job(2, ['PAID'])]))
        : route.abort('connectionreset');
    });
    await page.goto('/earnings');
    await expect(page.getByTestId('earnings-job')).toHaveCount(2);
    const other = page.locator(`[data-contractor-id="${OTHER}"]`);
    await other.getByTestId('earnings-refresh').click();
    await expect(other).toHaveAttribute('data-display', 'stale');
    await page
      .locator(`[data-contractor-id="${CONTRACTOR}"]`)
      .getByTestId('earnings-refresh')
      .click();
    await expect(page.locator('[data-state="account_restricted"]')).toBeVisible();
    await expect(page.getByTestId('earnings-job')).toHaveCount(0);
  });

  test('the 50-job bound is stated, empty is stated, and the layout holds at 360 px', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await page.setViewportSize({ width: 360, height: 780 });
    await signInAs('homeowner');
    await mock(page, (route, n) =>
      answer(
        route,
        200,
        n === 1
          ? earnings(
              Array.from({ length: 50 }, (_, i) => job(i + 1, ['RELEASE_PENDING'])),
              true,
            )
          : earnings([]),
      ),
    );
    await page.goto('/earnings');
    const panel = page.getByTestId('earnings-panel');
    await expect(panel.getByTestId('earnings-job')).toHaveCount(50);
    await expect(panel.getByTestId('earnings-more')).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    expect(overflow).toBe(false);
    await checkAccessibility();
    await panel.getByTestId('earnings-refresh').click();
    await expect(panel.getByTestId('earnings-empty')).toBeVisible();
  });
});
