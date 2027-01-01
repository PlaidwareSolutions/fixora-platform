import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Page, Route } from '@playwright/test';

import {
  API_ORIGIN,
  WEB_ORIGIN,
  checkMockedAnswer,
  expect,
  takeContractViolations,
  test,
} from '../harness/index.js';
import { largeTextProblems } from '../harness/large-text.js';

/**
 * FIX-HO-011 against a STUBBED API origin, for the states the real composition cannot reach cheaply
 * (every work-order state, supersession, a priced version, failures). Every 2xx body is held to the
 * published contract by the control server (FIX-FUL-007 review m4); nothing here is served off
 * contract. The unmocked journey is `ho-011-scope-live.spec.ts`.
 */
test.describe.configure({ timeout: 60_000 });
test.use({ timezoneId: 'UTC' });

const REQUEST = '33333333-3333-4333-8333-333333333333';
const APPT = '44444444-4444-4444-8444-444444444444';
const WO = '55555555-5555-4555-8555-555555555555';
const OLD_WO = '66666666-6666-4666-8666-666666666666';
const V1 = '77777777-7777-4777-8777-777777777771';
const V2 = '77777777-7777-4777-8777-777777777772';
const AT = '2030-03-01T15:30:00.000Z';
const CORS = {
  'access-control-allow-origin': WEB_ORIGIN,
  'access-control-expose-headers': 'x-correlation-id,idempotency-replayed',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'GET,POST,OPTIONS',
};
const MONEY =
  /\$|\bprice|\bamount|\bcost|\bestimate|\bquote|\bpay(ment|ing)?\b|\bfee\b|\bcharge|USD|125/i;
/**
 * Review m6: the work-order states are read from the same source the homeowner unit test pins (the
 * Service Execution vocabulary, as text), so this list cannot drift from the server; every state
 * must have its expected title below, or the first test fails.
 */
const STATES: readonly string[] = (() => {
  const source = readFileSync(
    resolve(
      fileURLToPath(new URL('.', import.meta.url)),
      '../../../../domains/service-execution/src/domain/value-objects/vocabulary.ts',
    ),
    'utf8',
  );
  const block = /export const WORK_ORDER_STATES = Object\.freeze\(\[([\s\S]*?)\]/.exec(source);
  if (block?.[1] === undefined) throw new Error('WORK_ORDER_STATES not found');
  return [...block[1].matchAll(/'([A-Z_]+)'/g)].map((m) => m[1] ?? '');
})();
const TITLE: Record<string, string> = {
  CREATED: 'Your technician has not confirmed the work yet',
  ACCEPTED: 'Your technician has not confirmed the work yet',
  TECH_REVIEW: 'Your technician has not confirmed the work yet',
  SCOPE_CONFIRMED: 'Your technician confirmed the work',
  SCHEDULED: 'Your technician confirmed the work',
  EN_ROUTE: 'Your technician confirmed the work',
  ARRIVED: 'Your technician confirmed the work',
  IN_PROGRESS: 'Work in progress',
  SCOPE_CHANGE_PENDING: 'A change to the scope of work is waiting for an answer',
  CUSTOMER_APPROVED: 'The change to the scope of work was approved',
  CUSTOMER_REJECTED: 'The change to the scope of work was declined',
  COMPLETED: 'The work is recorded as complete',
  CUSTOMER_REVIEW: 'The work is recorded as complete',
  CLOSED: 'This work is closed',
  CANCELLED: 'This work was cancelled',
  PAUSED: 'We could not show where the work stands',
};
/** OD-W5-10 A: the arrived card stays until work starts. */
const BEFORE_START = new Set([
  'CREATED',
  'ACCEPTED',
  'TECH_REVIEW',
  'SCOPE_CONFIRMED',
  'SCHEDULED',
  'EN_ROUTE',
  'ARRIVED',
  'PAUSED',
]);

const PRICE = {
  total: { amount_minor: 12500, currency: 'USD' },
  lines: [{ kind: 'LABOR', amount: { amount_minor: 12500, currency: 'USD' } }],
};
const version = (id: string, n: number, words: string, price: unknown = null, wo = WO) => ({
  id,
  work_order_id: wo,
  version_number: n,
  based_on_scope_version_id: n === 1 ? null : V1,
  work_description: words,
  created_at: AT,
  price,
});
const workOrder = (id: string, state: string) => ({
  id,
  service_request_id: REQUEST,
  state,
  state_changed_at: AT,
  version: 3,
});
const failure = (status: number) => ({
  error: {
    code: status === 403 ? 'AUTH_FORBIDDEN' : 'DATABASE_UNAVAILABLE',
    message: 'x',
    retryable: status !== 403,
    details: {},
  },
});

interface Stub {
  requestState: string;
  workOrders: { id: string; state: string }[];
  listStatus?: number;
  scopeState: string;
  current: unknown;
  pending: unknown;
  versions: unknown[];
  scopeWorkOrder?: string;
  /** Every scope or history read, by work-order id. */
  readonly scopeReads: string[];
  /** Review m3: how many times the work-order list was read. */
  listReads: number;
}

test.afterEach(() => {
  expect(takeContractViolations()).toEqual([]);
});

async function answer(route: Route, status: number, body: unknown): Promise<void> {
  if (route.request().method() === 'OPTIONS') {
    await route.fulfill({ status: 204, headers: CORS });
    return;
  }
  await checkMockedAnswer(route.request(), status, body);
  await route.fulfill({
    status,
    contentType: 'application/json',
    headers: { ...CORS, 'x-correlation-id': route.request().headers()['x-correlation-id'] ?? 'c' },
    body: JSON.stringify(body),
  });
}

async function install(page: Page, over: Partial<Stub> = {}): Promise<Stub> {
  const stub: Stub = {
    requestState: 'SCHEDULED',
    workOrders: [{ id: WO, state: 'SCOPE_CONFIRMED' }],
    scopeState: 'SCOPE_CONFIRMED',
    current: version(V1, 1, 'Clear the condensate line'),
    pending: null,
    versions: [version(V1, 1, 'Clear the condensate line')],
    scopeReads: [],
    listReads: 0,
    ...over,
  };
  await page.route(`${API_ORIGIN}/api/v1/service-requests/${REQUEST}`, (route) =>
    answer(route, 200, {
      data: {
        id: REQUEST,
        state: stub.requestState,
        state_changed_at: AT,
        trade_code: 'TEST_TRADE',
        postal_code: '77406',
        version: 1,
        property_id: '77777777-7777-4777-8777-777777777777',
        diagnostic_case_id: '88888888-8888-4888-8888-888888888888',
        current_appointment_id: APPT,
      },
    }),
  );
  await page.route(`${API_ORIGIN}/api/v1/service-requests/${REQUEST}/work-orders`, (route) => {
    if (route.request().method() !== 'OPTIONS') stub.listReads += 1;
    return stub.listStatus === undefined
      ? answer(route, 200, {
          data: { work_orders: stub.workOrders.map((w) => workOrder(w.id, w.state)) },
        })
      : answer(route, stub.listStatus, failure(stub.listStatus));
  });
  await page.route(`${API_ORIGIN}/api/v1/appointments/*`, (route) =>
    answer(route, 200, {
      data: {
        id: APPT,
        service_request_id: REQUEST,
        state: 'ARRIVED',
        window_starts_at: '2030-03-01T15:00:00.000Z',
        window_ends_at: '2030-03-01T17:00:00.000Z',
        version: 2,
        allowed_actions: { reschedule: { windows: [] }, cancel: { reason_codes: [] } },
        time_zone: null,
      },
    }),
  );
  await page.route(
    new RegExp(`${API_ORIGIN}/api/v1/work-orders/[^/]+/scope(-history)?$`),
    (route) => {
      const parts = new URL(route.request().url()).pathname.split('/');
      const id = parts[4] ?? '';
      if (route.request().method() !== 'OPTIONS') stub.scopeReads.push(id);
      const workOrderId = stub.scopeWorkOrder ?? id;
      if (parts[5] === 'scope-history')
        return answer(route, 200, {
          data: {
            work_order_id: workOrderId,
            current_scope_version_id: (stub.current as { id?: string } | null)?.id ?? null,
            versions: stub.versions,
            changes: [],
          },
        });
      return answer(route, 200, {
        data: {
          work_order_id: workOrderId,
          work_order_state: stub.scopeState,
          current: stub.current,
          pending_change: stub.pending,
          work_order_version: 3,
          can_confirm_scope: false,
          can_start_work: false,
          can_request_scope_change: false,
          can_record_rejection_path: false,
          rejection_path: null,
          // FIX-TECH-021 D-4: required by the contract; never true for a household viewer
          can_confirm_scope_with_price: false,
          can_request_scope_change_with_price: false,
        },
      });
    },
  );
  return stub;
}

const openRequest = (page: Page) => page.goto(`/diagnose/request?request=${REQUEST}`);
const openScope = (page: Page) => page.goto(`/service/${REQUEST}/scope`);

test('every work-order state: its plain words on both pages, and the arrived card only until work starts', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  test.setTimeout(180_000);
  // review m6: the list is the server's and every state has its words here
  expect(STATES).toHaveLength(15);
  expect(STATES.filter((state) => TITLE[state] === undefined)).toEqual([]);
  await signInAs('homeowner');
  const stub = await install(page);
  for (const state of [...STATES, 'PAUSED']) {
    stub.workOrders = [{ id: WO, state }];
    stub.scopeState = state;
    await openRequest(page);
    await expect(page.getByTestId('service-work-title')).toHaveText(TITLE[state] ?? '');
    await expect(page.getByTestId('appointment')).toHaveCount(BEFORE_START.has(state) ? 1 : 0);
    if (BEFORE_START.has(state))
      await expect(page.getByTestId('appointment')).toHaveAttribute('data-outcome', 'arrived');
    await expect(page.getByTestId('service-work-scope-link')).toHaveAttribute(
      'href',
      `/service/${REQUEST}/scope`,
    );
    if (state === 'SCOPE_CHANGE_PENDING') {
      // what waits for the household comes before the list of the usual steps
      const steps = await page.getByTestId('request-steps').boundingBox();
      const change = await page.getByTestId('service-work-change-link').boundingBox();
      expect(change).not.toBeNull();
      expect((change?.y ?? 0) + (change?.height ?? 0)).toBeLessThanOrEqual(steps?.y ?? 0);
    }
    await openScope(page);
    await expect(page.getByTestId('service-work-title')).toHaveText(TITLE[state] ?? '');
    // no answer, approval or sign-off control in any state
    await expect(page.locator('main button')).toHaveCount(0);
    await expect(page.locator('main form')).toHaveCount(0);
    if (state === 'SCOPE_CHANGE_PENDING' || state === 'IN_PROGRESS' || state === 'CREATED')
      await checkAccessibility();
  }
});

test('a priced version and a pending change: the version and its words, the proposal labelled not approved, no amount anywhere', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  await install(page, {
    workOrders: [{ id: WO, state: 'SCOPE_CHANGE_PENDING' }],
    scopeState: 'SCOPE_CHANGE_PENDING',
    current: version(V1, 1, 'Clear the condensate line', PRICE),
    pending: {
      id: '88888888-8888-4888-8888-888888888888',
      work_order_id: WO,
      base_scope_version_id: V1,
      proposed_scope_version_id: V2,
      status: 'PENDING',
      requested_at: AT,
      decided_at: null,
      version: 1,
    },
    versions: [
      version(V1, 1, 'Clear the condensate line', PRICE),
      version(V2, 2, 'Also replace the trap', PRICE),
    ],
  });
  await openScope(page);
  await expect(page.getByTestId('scope-current-number')).toHaveText('Version 1');
  await expect(page.getByTestId('scope-current-text')).toHaveText('Clear the condensate line');
  await expect(page.getByTestId('scope-separate')).toContainText(
    'separate from the preliminary result of your diagnosis',
  );
  await expect(page.getByTestId('scope-version-label')).toHaveText([
    'Current version',
    'Proposed change, not approved',
  ]);
  await expect(page.getByTestId('service-work-support')).toHaveAttribute('href', '/support');
  expect(MONEY.test(await page.locator('body').innerText())).toBe(false);
  await expect(page.locator('main button')).toHaveCount(0);
  await checkAccessibility();
});

test('server text by the server count: 4000 emoji are shown, never refused; format characters are not rendered', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const emoji = '\u{1F527}'.repeat(4000);
  await install(page, {
    current: version(V1, 1, emoji),
    versions: [version(V1, 1, emoji), version(V2, 2, 'Clear‮ the line')],
  });
  await openScope(page);
  await expect(page.getByTestId('scope-current-text')).toHaveText(emoji);
  await expect(page.getByTestId('scope-version-text').nth(1)).toHaveText('Clear the line');
});

test('no work order yet: the honest empty state; the request page is the Wave 4 view with the arrived card', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, { workOrders: [] });
  await openScope(page);
  await expect(page.getByTestId('scope-no-work-order')).toBeVisible();
  await expect(page.getByTestId('scope-none')).toHaveText(
    'Your technician has not confirmed the work for this visit yet.',
  );
  expect(stub.scopeReads).toEqual([]);
  await checkAccessibility();
  await openRequest(page);
  await expect(page.getByTestId('appointment')).toHaveAttribute('data-outcome', 'arrived');
  await expect(page.getByTestId('service-work')).toHaveCount(0);
});

test('a superseded work order is never the current one: only the newest is read and shown', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, {
    workOrders: [
      { id: OLD_WO, state: 'CANCELLED' },
      { id: WO, state: 'CREATED' },
    ],
    scopeState: 'CREATED',
    current: null,
    versions: [],
  });
  await openRequest(page);
  await expect(page.getByTestId('service-work-title')).toHaveText(
    'Your technician has not confirmed the work yet',
  );
  await expect(page.getByTestId('appointment')).toBeVisible();
  await openScope(page);
  await expect(page.getByTestId('scope-none')).toBeVisible();
  expect(new Set(stub.scopeReads)).toEqual(new Set([WO]));
});

test('a request with no technician on it shows no work order, whatever the server holds', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, { requestState: 'MANUAL_DISPATCH' });
  await openScope(page);
  await expect(page.getByTestId('scope-inactive')).toBeVisible();
  await page.getByTestId('scope-inactive').getByRole('link').click();
  await expect(page).toHaveURL(new RegExp(`/diagnose/request\\?request=${REQUEST}$`));
  await expect(page.getByTestId('service-work')).toHaveCount(0);
  expect(stub.scopeReads).toEqual([]);
});

test('a refusal is the shared neutral state, with no scope words and no reason', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  await install(page, { listStatus: 403 });
  await openScope(page);
  await expect(page.getByRole('heading', { name: 'You do not have access' })).toBeVisible();
  await expect(page.locator('main')).not.toContainText('condensate');
});

test('a failed work read on the request page: its own line, and the arrived card stays (fail closed)', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  await install(page, { listStatus: 503 });
  await openRequest(page);
  await expect(page.getByTestId('service-work-failed')).toContainText(
    'Where the work stands could not be shown.',
  );
  await expect(page.getByTestId('appointment')).toHaveAttribute('data-outcome', 'arrived');
  // the visit stays "arrived" after the work: without the work order no step is proven
  await expect(page.getByTestId('request-steps')).toHaveCount(0);
});

test('a scope answer naming another work order is not shown at all', async ({ page, signInAs }) => {
  await signInAs('homeowner');
  await install(page, {
    scopeWorkOrder: OLD_WO,
    current: version(V1, 1, 'Someone else', null, OLD_WO),
    versions: [version(V1, 1, 'Someone else', null, OLD_WO)],
  });
  await openScope(page);
  await expect(page.getByTestId('scope-unreadable')).toBeVisible();
  await expect(page.locator('main')).not.toContainText('Someone else');
});

test('review m2: 4000 characters with no break point reflow at phone width (no horizontal scroll)', async ({
  page,
  signInAs,
}) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await signInAs('homeowner');
  const long = 'x'.repeat(4000);
  await install(page, { current: version(V1, 1, long), versions: [version(V1, 1, long)] });
  await openScope(page);
  await expect(page.getByTestId('scope-current-text')).toHaveText(long);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});

test('review m3: the request page stops reading the work once it is closed, and keeps reading while it can move', async ({
  page,
  signInAs,
}) => {
  await page.clock.install();
  await signInAs('homeowner');
  const stub = await install(page, { workOrders: [{ id: WO, state: 'CLOSED' }] });
  await openRequest(page);
  await expect(page.getByTestId('service-work-title')).toHaveText('This work is closed');
  const first = stub.listReads;
  await page.clock.runFor(65_000);
  await page.clock.runFor(65_000);
  // the request itself is still read on each tick (it never leaves SCHEDULED); the list is not
  await expect(page.getByTestId('service-work-title')).toHaveText('This work is closed');
  expect(stub.listReads).toBe(first);
  stub.workOrders = [{ id: WO, state: 'IN_PROGRESS' }];
  await page.reload();
  await expect(page.getByTestId('service-work-title')).toHaveText('Work in progress');
  const moving = stub.listReads;
  await page.clock.runFor(65_000);
  await expect.poll(() => stub.listReads).toBeGreaterThan(moving);
});

test('review m4: after work began, a refused later read never brings the arrived card back', async ({
  page,
  signInAs,
}) => {
  await page.clock.install();
  await signInAs('homeowner');
  const stub = await install(page, { workOrders: [{ id: WO, state: 'IN_PROGRESS' }] });
  await openRequest(page);
  await expect(page.getByTestId('service-work-title')).toHaveText('Work in progress');
  await expect(page.getByTestId('appointment')).toHaveCount(0);
  stub.listStatus = 403;
  await page.clock.runFor(65_000);
  await expect(page.getByTestId('service-work-failed')).toBeVisible();
  await expect(page.getByTestId('appointment')).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText('has arrived');
});

test('text at 200% on the smallest phone: the scope page fits', async ({ page, signInAs }) => {
  await signInAs('homeowner');
  await install(page);
  await openScope(page);
  await expect(page.getByTestId('scope-request-link')).toBeVisible();
  expect(await largeTextProblems(page)).toEqual([]);
  // one way back, not two
  await expect(page.getByRole('link', { name: 'Back to your request' })).toHaveCount(1);
});
