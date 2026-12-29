import type { Page, Route } from '@playwright/test';

import {
  API_ORIGIN,
  WEB_ORIGIN,
  expect,
  test,
  checkMockedAnswer,
  takeContractViolations,
} from '../harness/index.js';

/**
 * FIX-HO-010 against a STUBBED API origin (the real server sends no appointment id on a request,
 * HO-009 hand-off H-1). The status is the appointment's own `state`; the stub plays the server and
 * is the only truth. No ETA, position or technician field is ever shown, whatever the stub sends.
 */
test.describe.configure({ timeout: 60_000 });
test.use({ timezoneId: 'UTC' });

const REQUEST = '33333333-3333-4333-8333-333333333333';
const APPT = '44444444-4444-4444-8444-444444444444';
const CORS = {
  'access-control-allow-origin': WEB_ORIGIN,
  'access-control-expose-headers': 'x-correlation-id,idempotency-replayed',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'GET,POST,OPTIONS',
};
const ETA =
  /\bETA\b|estimated|arrives? (in|by|at)|will arrive|\bminutes?\b|\bmins?\b|\bsoon\b|\bshortly\b|\bmiles?\b|\bmap\b|HOSTILE/i;

interface Stub {
  state: string;
  /** While set, the appointment read answers this status instead. */
  failWith?: number;
  extra: Record<string, unknown>;
  reads: number;
}

/**
 * FIX-FUL-007 review m4: the fields this spec serves on purpose although no route sends them (to prove
 * the client's allowlist); everything else a mock serves is held to the contract.
 */
const DELIBERATE: readonly string[] = [
  'technician_name',
  'technician',
  'eta',
  'eta_minutes',
  'position',
  'price',
  'en_route',
  'enroute_at',
];

test.afterEach(() => {
  expect(takeContractViolations()).toEqual([]);
});

async function answer(route: Route, status: number, body: unknown): Promise<void> {
  await checkMockedAnswer(route.request(), status, body, DELIBERATE);
  await route.fulfill({
    status,
    contentType: 'application/json',
    headers: { ...CORS, 'x-correlation-id': route.request().headers()['x-correlation-id'] ?? 'c' },
    body: JSON.stringify(body),
  });
}

async function install(
  page: Page,
  state: string,
  extra: Record<string, unknown> = {},
): Promise<Stub> {
  const stub: Stub = { state, extra, reads: 0 };
  await page.route(`${API_ORIGIN}/api/v1/service-requests/${REQUEST}`, (route) =>
    answer(route, 200, {
      data: {
        id: REQUEST,
        state: 'SCHEDULED',
        state_changed_at: '2030-01-01T00:00:00.000Z',
        trade_code: 'TEST_TRADE',
        postal_code: '77406',
        version: 1,
        property_id: '77777777-7777-4777-8777-777777777777',
        diagnostic_case_id: '88888888-8888-4888-8888-888888888888',
        current_appointment_id: APPT,
        eta: 'HOSTILE ETA',
      },
    }),
  );
  // FIX-HO-011: the request's work orders (none: the request screen stays the Wave 4 view)
  await page.route(`${API_ORIGIN}/api/v1/service-requests/${REQUEST}/work-orders`, (route) =>
    answer(route, 200, { data: { work_orders: [] } }),
  );
  await page.route(`${API_ORIGIN}/api/v1/appointments/*`, (route) => {
    if (route.request().method() === 'OPTIONS')
      return route.fulfill({ status: 204, headers: CORS });
    stub.reads += 1;
    if (stub.failWith !== undefined)
      return answer(route, stub.failWith, {
        error: { code: 'DATABASE_UNAVAILABLE', message: 'x', retryable: true, details: {} },
      });
    return answer(route, 200, {
      data: {
        id: APPT,
        service_request_id: REQUEST,
        state: stub.state,
        window_starts_at: '2030-03-01T15:00:00.000Z',
        window_ends_at: '2030-03-01T17:00:00.000Z',
        version: 1,
        technician_name: 'HOSTILE NAME',
        technician: { display_name: 'HOSTILE PERSON', phone: '555-HOSTILE' },
        eta: 'HOSTILE ETA',
        eta_minutes: 12,
        position: { lat: 1, lng: 2 },
        allowed_actions: {
          reschedule: {
            windows: [
              { starts_at: '2030-03-02T15:00:00.000Z', ends_at: '2030-03-02T17:00:00.000Z' },
            ],
          },
          cancel: { reason_codes: ['OTHER'] },
        },
        ...stub.extra,
      },
    });
  });
  return stub;
}

// FIX-FUL-007 D-9: the card is the request's current appointment; the address names only the request
const open = (page: Page) => page.goto(`/diagnose/request?request=${REQUEST}`);
const text = (page: Page) => page.locator('main, body').first().innerText();
const outcome = (page: Page) => page.getByTestId('appointment');

for (const [state, expected, title] of [
  ['EN_ROUTE', 'enroute', 'Your technician is on the way'],
  ['ARRIVED', 'arrived', 'Your technician has arrived'],
] as const) {
  test(`${state} shows its own words, no ETA, no technician, no action; survives a reload`, async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    await install(page, state);
    await open(page);
    await expect(outcome(page)).toHaveAttribute('data-outcome', expected);
    await expect(page.locator('#appointment-heading')).toHaveText(title);
    await expect(page.getByTestId('appointment-window')).toContainText('Friday, March 1');
    await expect(page.getByTestId('reschedule-open')).toHaveCount(0);
    await expect(page.getByTestId('cancel-open')).toHaveCount(0);
    await expect(page.getByTestId('technician-card')).toHaveCount(0);
    await checkAccessibility();
    await page.reload();
    await expect(outcome(page)).toHaveAttribute('data-outcome', expected);
    expect(await text(page)).not.toMatch(ETA);
    expect(await page.content()).not.toMatch(/HOSTILE|555-|technician_name/);
  });
}

test('dark by default: states that prove no progress show no on-the-way or arrived claim', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, 'SCHEDULED');
  for (const state of [
    'SCHEDULED',
    'CONFIRMED',
    'UNSCHEDULED',
    'en_route',
    'Arrived',
    'IN_PROGRESS',
    'ODD',
    '',
  ]) {
    stub.state = state;
    await open(page);
    await expect(outcome(page)).toBeVisible();
    expect(await text(page), state).not.toMatch(/on the way|has arrived|set out/i);
    expect(await text(page), state).not.toMatch(ETA);
  }
  // fields that look like progress do not make one
  stub.state = 'CONFIRMED';
  stub.extra = {
    en_route: true,
    enroute_at: '2030-01-01T00:00:00.000Z',
    // the allowance stays in the contract's shape (review m4); a technician word in it is not read
    allowed_actions: { reschedule: { windows: [] }, cancel: { reason_codes: [] } },
  };
  await open(page);
  await expect(outcome(page)).toHaveAttribute('data-outcome', 'scheduled');
  expect(await text(page)).not.toMatch(/on the way|has arrived/i);
});

test('a poll moves the screen from scheduled to on the way to arrived, and a failed poll says there is no recent update', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  await page.clock.install();
  const stub = await install(page, 'CONFIRMED');
  await open(page);
  await expect(outcome(page)).toHaveAttribute('data-outcome', 'scheduled');
  stub.state = 'EN_ROUTE';
  await page.clock.fastForward(61_000);
  await expect(outcome(page)).toHaveAttribute('data-outcome', 'enroute');
  stub.state = 'ARRIVED';
  await page.clock.fastForward(61_000);
  await expect(outcome(page)).toHaveAttribute('data-outcome', 'arrived');
  stub.failWith = 503;
  await page.clock.fastForward(61_000);
  await expect(page.getByTestId('appointment-stale')).toContainText(
    "We don't have a recent update",
  );
  // the last server answer stays; nothing new is claimed
  await expect(outcome(page)).toHaveAttribute('data-outcome', 'arrived');
});

test('an en-route appointment beside a cancelled request shows no appointment at all', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  await install(page, 'EN_ROUTE');
  await page.route(`${API_ORIGIN}/api/v1/service-requests/${REQUEST}`, (route) =>
    answer(route, 200, {
      data: {
        id: REQUEST,
        state: 'CANCELLED',
        state_changed_at: '2030-01-01T00:00:00.000Z',
        trade_code: 'TEST_TRADE',
        postal_code: '77406',
        version: 1,
        property_id: '77777777-7777-4777-8777-777777777777',
        diagnostic_case_id: '88888888-8888-4888-8888-888888888888',
        current_appointment_id: null,
      },
    }),
  );
  await open(page);
  await expect(page.getByTestId('request-outcome')).toHaveAttribute('data-outcome', 'cancelled');
  await expect(page.getByTestId('appointment')).toHaveCount(0);
  expect(await text(page)).not.toMatch(/on the way|has arrived/i);
});
