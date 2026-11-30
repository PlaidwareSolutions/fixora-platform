import type { Page, Route } from '@playwright/test';

import {
  API_ORIGIN,
  WEB_ORIGIN,
  checkMockedAnswer,
  expect,
  takeContractViolations,
  test,
} from '../harness/index.js';

/**
 * FIX-HO-014 Part 1 against a STUBBED API origin, for the states the real composition cannot reach
 * cheaply (a corrected finding, a recorded outcome, a refusal, an unreadable body, offline, a priced
 * scope that must never be read). Every 2xx body is held to the published contract by the control
 * server (FIX-FUL-007 review m4). The unmocked journey is `ho-014-completion-live.spec.ts`.
 */
test.describe.configure({ timeout: 60_000 });
test.use({ timezoneId: 'UTC' });

const REQUEST = '33333333-3333-4333-8333-333333333333';
const APPT = '44444444-4444-4444-8444-444444444444';
const WO = '55555555-5555-4555-8555-555555555555';
const OTHER = '66666666-6666-4666-8666-666666666666';
const F1 = '99999999-1111-4111-8111-111111111111';
const F2 = '99999999-1111-4111-8111-111111111112';
const P1 = '99999999-2222-4222-8222-222222222221';
const O1 = '99999999-3333-4333-8333-333333333331';
const V1 = '77777777-7777-4777-8777-777777777771';
const AT = '2030-03-01T15:30:00.000Z';
const CORS = {
  'access-control-allow-origin': WEB_ORIGIN,
  'access-control-expose-headers': 'x-correlation-id,idempotency-replayed',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'GET,POST,OPTIONS',
};
const MONEY =
  /\$|\bprice|\bamount|\bcost|\bestimate|\bquote|\bpay(ment|ing)?\b|\bfee\b|\bcharge|USD|125/i;
const PRICE = {
  total: { amount_minor: 12500, currency: 'USD' },
  lines: [{ kind: 'LABOR', amount: { amount_minor: 12500, currency: 'USD' } }],
};

interface Stub {
  state: string;
  outcome: string | null | undefined;
  findingsWorkOrder: string;
  /** A status and code the three record reads answer instead of 200, when set. */
  refuse: { status: number; code: string } | null;
  /** When true the three record reads are lost (no answer), as with no connection. */
  offline: boolean;
  /** Every API request the page sent, as `METHOD path`. */
  readonly calls: string[];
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

const failure = (status: number, code: string) => ({
  error: { code, message: 'x', retryable: status >= 500, details: {} },
});

async function install(page: Page, over: Partial<Stub> = {}): Promise<Stub> {
  const stub: Stub = {
    state: 'COMPLETED',
    outcome: undefined,
    findingsWorkOrder: WO,
    refuse: null,
    offline: false,
    calls: [],
    ...over,
  };
  page.on('request', (request) => {
    if (request.url().startsWith(`${API_ORIGIN}/api/`) && request.method() !== 'OPTIONS')
      stub.calls.push(`${request.method()} ${new URL(request.url()).pathname}`);
  });
  await page.route(`${API_ORIGIN}/api/v1/service-requests/${REQUEST}`, (route) =>
    answer(route, 200, {
      data: {
        id: REQUEST,
        state: 'SCHEDULED',
        state_changed_at: AT,
        trade_code: 'TEST_TRADE',
        postal_code: '77406',
        version: 1,
        current_appointment_id: APPT,
      },
    }),
  );
  await page.route(`${API_ORIGIN}/api/v1/service-requests/${REQUEST}/work-orders`, (route) =>
    answer(route, 200, {
      data: {
        work_orders: [
          {
            id: WO,
            service_request_id: REQUEST,
            state: stub.state,
            state_changed_at: AT,
            version: 7,
          },
        ],
      },
    }),
  );
  const refusedOr = (route: Route, body: unknown) => {
    if (stub.offline && route.request().method() !== 'OPTIONS')
      return route.abort('internetdisconnected');
    return stub.refuse === null
      ? answer(route, 200, { data: body })
      : answer(route, stub.refuse.status, failure(stub.refuse.status, stub.refuse.code));
  };
  await page.route(`${API_ORIGIN}/api/v1/work-orders/${WO}/findings`, (route) =>
    refusedOr(route, {
      work_order_id: stub.findingsWorkOrder,
      findings: [
        {
          id: F1,
          work_order_id: WO,
          source_type: 'TECHNICIAN_CONFIRMED',
          description: 'The trap looked loose.',
          observed_at: AT,
          supersedes_finding_id: null,
          recorded_at: AT,
        },
        {
          id: F2,
          work_order_id: WO,
          source_type: 'TECHNICIAN_CONFIRMED',
          description: 'The trap was cracked.',
          observed_at: AT,
          supersedes_finding_id: F1,
          recorded_at: AT,
        },
      ],
      work_order_version: 7,
      can_record_finding: false,
      correctable_finding_ids: [],
      can_accept_work_order: false,
    }),
  );
  await page.route(`${API_ORIGIN}/api/v1/work-orders/${WO}/parts`, (route) =>
    refusedOr(route, {
      work_order_id: WO,
      parts: [
        {
          id: P1,
          work_order_id: WO,
          work_task_id: null,
          description: 'P-trap',
          manufacturer: 'Acme',
          model_number: 'PT-15',
          serial_number: null,
          quantity: 1,
          installed_at: AT,
          supersedes_installed_part_id: null,
          // FIX-SVC-008: the equipment item the part was fitted to; none here (train 2026-12-01)
          equipment_id: null,
        },
      ],
      work_order_version: 7,
      can_record_part: false,
      correctable_part_ids: [],
    }),
  );
  await page.route(`${API_ORIGIN}/api/v1/work-orders/${WO}/outcome`, (route) =>
    refusedOr(route, {
      work_order_id: WO,
      outcome:
        stub.outcome === undefined
          ? null
          : {
              id: O1,
              work_order_id: WO,
              outcome_code: 'TEST_RESOLVED',
              summary: stub.outcome,
              recorded_at: AT,
              supersedes_outcome_id: null,
            },
      // FIX-HO-014 Part 2: the version and the server's sign-off statement (the page offers none yet)
      work_order_version: 7,
      can_sign_off: false,
    }),
  );
  // D-6: a priced scope exists; the completion page must never read it
  await page.route(`${API_ORIGIN}/api/v1/work-orders/${WO}/scope`, (route) =>
    answer(route, 200, {
      data: {
        work_order_id: WO,
        work_order_state: stub.state,
        current: {
          id: V1,
          work_order_id: WO,
          version_number: 1,
          based_on_scope_version_id: null,
          work_description: 'Replace the trap',
          created_at: AT,
          price: PRICE,
        },
        pending_change: null,
        work_order_version: 7,
        can_confirm_scope: false,
        can_start_work: false,
        can_request_scope_change: false,
        can_record_rejection_path: false,
        rejection_path: null,
        can_confirm_scope_with_price: false,
        can_request_scope_change_with_price: false,
      },
    }),
  );
  return stub;
}

const open = (page: Page) => page.goto(`/service/${REQUEST}/complete`);

test('D-4, D-5: the current finding only (the corrected one is hidden), the part, a recorded outcome; no scope read, no amount, nothing sent', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, { outcome: 'The trap was replaced.' });
  await open(page);
  await expect(page.getByTestId('completion-finding-text')).toHaveText('The trap was cracked.');
  await expect(page.getByTestId('completion-finding')).toHaveCount(1);
  await expect(page.getByTestId('completion-part')).toContainText('Model: PT-15');
  await expect(page.getByTestId('completion-outcome-text')).toHaveText('The trap was replaced.');
  await expect(page.locator('main')).not.toContainText('TEST_RESOLVED');
  await expect(page.locator('main')).not.toContainText(MONEY);
  await checkAccessibility();
  expect(stub.calls.filter((c) => c.endsWith('/scope') || c.includes('approval'))).toEqual([]);
  expect(stub.calls.filter((c) => !c.startsWith('GET '))).toEqual([]);
});

test('an outcome with no summary, and CLOSED work: the record is still shown, and no refresh is scheduled for closed work', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  await install(page, { outcome: null, state: 'CLOSED' });
  await open(page);
  await expect(page.getByTestId('completion-outcome-recorded')).toHaveText(
    'Fixora recorded an outcome.',
  );
  await expect(page.getByTestId('service-work')).toHaveAttribute('data-outcome', 'closed');
});

test('D-7, AC-3: a 403 on the record reads is the shared refusal, with nothing of the record shown', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  await install(page, { refuse: { status: 403, code: 'AUTH_FORBIDDEN' } });
  await open(page);
  await expect(page.locator('[data-state="forbidden"]')).toBeVisible();
  await expect(page.getByTestId('completion-finding')).toHaveCount(0);
  await expect(page.getByTestId('completion-signoff')).toHaveCount(0);
  await checkAccessibility();
});

test('a body naming another work order is unreadable: nothing of it is shown, and Try again reads again', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, { findingsWorkOrder: OTHER });
  await open(page);
  await expect(page.getByTestId('completion-unreadable')).toBeVisible();
  await expect(page.getByTestId('completion-finding')).toHaveCount(0);
  stub.findingsWorkOrder = WO;
  await page
    .getByTestId('completion-unreadable')
    .getByRole('button', { name: 'Try again' })
    .click();
  await expect(page.getByTestId('completion-finding-text')).toHaveText('The trap was cracked.');
});

test('before completion: the page says the work is not complete and reads no record', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, { state: 'IN_PROGRESS' });
  await open(page);
  await expect(page.getByTestId('completion-not-complete')).toBeVisible();
  expect(stub.calls.filter((c) => /\/(findings|parts|outcome)$/.test(c))).toEqual([]);
});

test('D-8 offline: a lost read is the shared offline state; a later lost refresh keeps the record labelled out of date; nothing is sent or committed', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, { offline: true });
  await open(page);
  await expect(page.locator('[data-state="offline"]')).toBeVisible();
  await expect(page.getByTestId('completion-finding')).toHaveCount(0);
  stub.offline = false;
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByTestId('completion-finding-text')).toHaveText('The trap was cracked.');
  stub.offline = true;
  await page.evaluate(() => {
    window.dispatchEvent(new Event('online'));
  });
  await expect(page.getByTestId('service-work-stale')).toContainText('This may be out of date.');
  await expect(page.getByTestId('completion-finding-text')).toHaveText('The trap was cracked.');
  expect(stub.calls.filter((c) => !c.startsWith('GET '))).toEqual([]);
});
