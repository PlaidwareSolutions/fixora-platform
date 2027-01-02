import type { Page, Request, Route } from '@playwright/test';

import {
  DESKTOP,
  PHONE,
  axe,
  collectReports,
  keyboard,
  structural,
} from '../harness/a11y-baseline.js';
import {
  API_ORIGIN,
  WEB_ORIGIN,
  checkMockedAnswer,
  expect,
  mintPrincipal,
  renewPrincipal,
  takeContractViolations,
  test,
} from '../harness/index.js';
import { largeTextProblems } from '../harness/large-text.js';

/**
 * FIX-HO-013 against a STUBBED API origin (plan D-16), for the states a real server is hard to bring
 * to; the journey on the real server is `ho-013-payment-live.spec.ts` (hand-off H-3). Every 2xx body is held to the published contract by the control server; nothing
 * is served off contract. The stub plays the server: it decides every payment state; the page only
 * reads it. The card entry is the development fixture (plan D-6) wherever the stub answers that no
 * provider is configured (its default, as in every deployment today), and the provider's own fields
 * (Part 2, P2-3) where it answers a card entry: those tests serve a STAND-IN for the provider's
 * browser library from the provider's address, so no request leaves the test machine. No card field
 * exists in either.
 */
test.describe.configure({ timeout: 90_000 });
test.use({ timezoneId: 'UTC' });

const REQUEST = '33333333-3333-4333-8333-333333333333';
const APPT = '44444444-4444-4444-8444-444444444444';
const WO = '55555555-5555-4555-8555-555555555555';
const EARLIER_WO = '55555555-5555-4555-8555-555555555550';
const PAY = '99999999-9999-4999-8999-999999999999';
const PAY2 = '99999999-9999-4999-8999-999999999990';
const V1 = '77777777-7777-4777-8777-777777777771';
const V2 = '77777777-7777-4777-8777-777777777772';
const AT = '2030-03-01T15:30:00.000Z';
const CORS = {
  'access-control-allow-origin': WEB_ORIGIN,
  'access-control-expose-headers': 'x-correlation-id,idempotency-replayed',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'GET,POST,OPTIONS',
};
const WAITING_CHANGE = {
  id: '66666666-6666-4666-8666-666666666666',
  work_order_id: WO,
  base_scope_version_id: V1,
  proposed_scope_version_id: V2,
  status: 'PENDING',
  requested_at: AT,
  decided_at: null,
  version: 1,
};
const usd = (minor: number) => ({ amount_minor: minor, currency: 'USD' });
const PRICE = {
  total: usd(18550),
  lines: [
    { kind: 'LABOR', amount: usd(12500) },
    { kind: 'MATERIALS', amount: usd(6050) },
  ],
};
const PAGE = `/service/${REQUEST}/payment`;
const ENTRY_HANDLE = 'seti_standin_secret_standin';
const ENTRY_ACCOUNT = 'acct_standin';
const ENTRY_KEY = 'pk_test_standin';
const LIBRARY = 'https://js.stripe.com/v3/';
const METHOD = 'pm_standin_1';
/** A run of 13 to 19 digits (with spaces or hyphens between): the shape of a card number. */
const CARD_SHAPED = /(?:\d[ -]?){13,19}/;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
/** Whether the text holds a card-shaped number once the ids (UUIDs, digit runs too) are set aside. */
const cardShaped = (text: string): boolean => CARD_SHAPED.test(text.replace(UUID, '<id>'));

interface PaymentState {
  id: string;
  state: string;
  version: number;
  holds: number[];
  capture: number | null;
  refunds: { minor: number; completed: boolean }[];
  requests: ('WAITING' | 'RESOLVED')[];
  /** What the server states about raising the hold (H-5); absent: null. */
  raise?: 'NEEDED' | 'WAITING' | 'NOT_RAISED' | 'CHECKING' | undefined;
  /** Set when a new hold is made instead of a raise (G-HO-013-H5-1); absent: null. */
  newHold?:
    | {
        reason: 'NEW_TOTAL' | 'HOLD_RAN_OUT';
        both: boolean;
        notAccepted?: 'EARLIER_CARD' | 'ENTERED_CARD' | 'BOTH_CARDS';
      }
    | undefined;
  /** The hold of a job that ended (G-COM-004-1 step 3); absent: null. */
  release?: 'PENDING' | 'RELEASED' | undefined;
  /** What was charged for work that was not completed (FIX-COM-005 box 4); absent: null. */
  unfinished?: number | undefined;
  /** Nobody decided that charge: staff recorded what the card provider had charged. */
  undecidedCharge?: boolean;
  /** What the bank gave back of a recorded charge, or that nobody knows it yet. */
  bankReturn?: number | 'undecided';
  /** `charge_in_doubt`: held, and something said that this hold was charged. */
  inDoubt?: boolean;
  /** The recorded charge is not the ordinary one (G-COM-005-16); absent: null. */
  difference?:
    | {
        reason: 'APPROVED_PRICE' | 'OTHER_PAYMENT';
        authorized: number;
        owed: number;
        undecided?: boolean;
        otherCharged?: boolean;
      }
    | undefined;
}

type Answer = { status: number; code?: string } | 'abort';

interface Stub {
  payment: PaymentState | null;
  /** Earlier payments of the work that were found charged (`charged_beside`). */
  beside: PaymentState[];
  /** The request's state (FIX-COM-005 box 4: its work can end while money was taken). */
  requestState: string;
  /** The state of its work order, and whether an earlier one was cancelled before it. */
  workState: string;
  earlierWork: boolean;
  priced: boolean;
  /** What the status read answers: 200, or a refusal. */
  statusAnswer: number;
  /** What the next create answers (after it, the created payment is the stub's). */
  create: Answer;
  /**
   * What the card-entry request answers, in turn (the last one repeats): a refusal, or `provider`
   * (hosted fields, as the Stripe adapter answers) or `page` (a hosted page, which the app does not
   * open). The default is "no provider configured", so the development fixture opens.
   */
  entry: (Answer | 'provider' | 'page')[];
  /** What each authorization answers, in turn (the last one repeats). */
  authorize: Answer[];
  /** What the payment moves to after an accepted authorization. */
  afterAuthorize: Partial<PaymentState>;
  /** What each raise of the hold answers, in turn (the last one repeats), and what it leads to. */
  raise: Answer[];
  afterRaise: Partial<PaymentState>;
  /** The approved scope version and its total, once extra work was approved elsewhere. */
  newScope?: { readonly id: string; readonly total: number };
  /** A change to the work waits for the homeowner's answer (`pending_change`). */
  changeWaits?: boolean;
  /** While set, no read of the scope is answered before it is settled. */
  scopeHeld?: Promise<void> | undefined;
  readonly sent: { path: string; method: string; key: string | undefined; body: unknown }[];
  reads: number;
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

function paymentBody(p: PaymentState) {
  return {
    id: p.id,
    work_order_id: WO,
    state: p.state,
    version: p.version,
    currency: 'USD',
    state_changed_at: AT,
    created_at: AT,
    hold_release: p.release ?? null,
    unfinished_work_charge:
      p.unfinished === undefined
        ? null
        : {
            amount: usd(p.unfinished),
            charged_for: p.undecidedCharge === true ? null : 'WORK_AND_MATERIALS',
            decided_at: AT,
          },
    dispute_return:
      p.bankReturn === undefined
        ? null
        : {
            undecided: p.bankReturn === 'undecided',
            amount: usd(p.bankReturn === 'undecided' ? 0 : p.bankReturn),
          },
    charge_in_doubt: p.inDoubt ?? false,
    charge_difference:
      p.difference === undefined
        ? null
        : {
            reason: p.difference.reason,
            authorized: usd(p.difference.authorized),
            owed_back: usd(p.difference.owed),
            dispute_undecided: p.difference.undecided ?? false,
            other_payment_charged: p.difference.otherCharged ?? false,
          },
    authorizations: p.holds.map((minor, i) => ({
      id: `aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa${String(i)}`,
      sequence_number: i + 1,
      scope_version_id: V1,
      amount: usd(minor),
      authorized_at: AT,
    })),
    capture:
      p.capture === null
        ? null
        : { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', amount: usd(p.capture), captured_at: AT },
    refunds: p.refunds.map((r, i) => ({
      id: `cccccccc-cccc-4ccc-8ccc-cccccccccc${String(i).padStart(2, '0')}`,
      payment_id: p.id,
      amount: usd(r.minor),
      status: r.completed ? 'COMPLETED' : 'REQUESTED',
      requested_at: AT,
      completed_at: r.completed ? AT : null,
    })),
    requests: p.requests.map((status, i) => ({
      operation_id: `dddddddd-dddd-4ddd-8ddd-dddddddddd${String(i).padStart(2, '0')}`,
      command: 'AuthorizePayment',
      asked_at: AT,
      status,
    })),
  };
}

const created = (id: string): PaymentState => ({
  id,
  state: 'CREATED',
  version: 1,
  holds: [],
  capture: null,
  refunds: [],
  requests: [],
});

async function install(page: Page, over: Partial<Stub> = {}): Promise<Stub> {
  const stub: Stub = {
    payment: null,
    beside: [],
    requestState: 'SCHEDULED',
    workState: 'SCOPE_CONFIRMED',
    earlierWork: false,
    priced: true,
    statusAnswer: 200,
    create: { status: 201 },
    entry: [{ status: 503, code: 'COMMERCE_PROVIDER_NOT_CONFIGURED' }],
    authorize: [{ status: 202 }],
    afterAuthorize: {},
    raise: [{ status: 202 }],
    afterRaise: {},
    sent: [],
    reads: 0,
    ...over,
  };
  const record = (route: Route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return;
    stub.sent.push({
      path: new URL(request.url()).pathname,
      method: request.method(),
      key: request.headers()['idempotency-key'],
      body: request.method() === 'POST' ? (request.postDataJSON() as unknown) : undefined,
    });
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
  await page.route(`${API_ORIGIN}/api/v1/service-requests/${REQUEST}/work-orders`, (route) =>
    answer(route, 200, {
      data: {
        work_orders: [
          ...(stub.earlierWork
            ? [
                {
                  id: EARLIER_WO,
                  service_request_id: REQUEST,
                  state: 'CANCELLED',
                  state_changed_at: AT,
                  version: 5,
                },
              ]
            : []),
          {
            id: WO,
            service_request_id: REQUEST,
            state: stub.workState,
            state_changed_at: AT,
            version: 3,
          },
        ],
      },
    }),
  );
  await page.route(`${API_ORIGIN}/api/v1/work-orders/${WO}/scope`, async (route) => {
    await stub.scopeHeld;
    await answer(route, 200, {
      data: {
        work_order_id: WO,
        work_order_state: 'SCOPE_CONFIRMED',
        current: {
          id: stub.newScope?.id ?? V1,
          work_order_id: WO,
          version_number: 1,
          based_on_scope_version_id: null,
          work_description: 'Clear the condensate line',
          created_at: AT,
          price: !stub.priced
            ? null
            : stub.newScope === undefined
              ? PRICE
              : {
                  total: usd(stub.newScope.total),
                  lines: [{ kind: 'LABOR', amount: usd(stub.newScope.total) }],
                },
        },
        pending_change: stub.changeWaits === true ? WAITING_CHANGE : null,
        work_order_version: 3,
        can_confirm_scope: false,
        can_start_work: false,
        can_request_scope_change: false,
        can_record_rejection_path: false,
        rejection_path: null,
        can_confirm_scope_with_price: false,
        can_request_scope_change_with_price: false,
      },
    });
  });
  await page.route(`${API_ORIGIN}/api/v1/work-orders/${WO}/payment-status`, async (route) => {
    if (route.request().method() !== 'OPTIONS') stub.reads += 1;
    if (stub.statusAnswer !== 200) {
      const code = stub.statusAnswer === 503 ? 'DATABASE_UNAVAILABLE' : 'AUTH_FORBIDDEN';
      await answer(route, stub.statusAnswer, failure(stub.statusAnswer, code));
      return;
    }
    const p = stub.payment;
    await answer(route, 200, {
      data: {
        work_order_id: WO,
        charged_beside: stub.beside.map((earlier) => earlier.id),
        payment:
          p === null
            ? null
            : {
                id: p.id,
                state: p.state,
                version: p.version,
                state_changed_at: AT,
                hold_raise: p.newHold?.reason === 'HOLD_RAN_OUT' ? null : (p.raise ?? null),
                hold_replacement:
                  p.newHold === undefined || p.raise === undefined
                    ? null
                    : {
                        reason: p.newHold.reason,
                        standing: p.raise,
                        both_holds_may_show: p.newHold.both,
                        ...(p.newHold.notAccepted === undefined
                          ? {}
                          : { method_not_accepted: p.newHold.notAccepted }),
                      },
                hold_release: p.release ?? null,
              },
      },
    });
  });
  await page.route(new RegExp(`${API_ORIGIN}/api/v1/payments/[^/]+$`), async (route) => {
    const asked = new URL(route.request().url()).pathname.split('/').at(-1);
    const p = stub.beside.find((earlier) => earlier.id === asked) ?? stub.payment;
    if (p === null) {
      await answer(route, 403, failure(403, 'AUTH_FORBIDDEN'));
      return;
    }
    await answer(route, 200, { data: paymentBody(p) });
  });
  await page.route(`${API_ORIGIN}/api/v1/work-orders/${WO}/payments`, async (route) => {
    record(route);
    if (route.request().method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: CORS });
      return;
    }
    const create = stub.create;
    if (create === 'abort') {
      await route.abort('internetdisconnected');
      return;
    }
    if (create.status !== 201) {
      await answer(route, create.status, failure(create.status, create.code ?? 'X'));
      return;
    }
    stub.payment = created(stub.payment === null ? PAY : PAY2);
    await answer(route, 201, { data: { payment: paymentBody(stub.payment) } });
  });
  await page.route(
    new RegExp(`${API_ORIGIN}/api/v1/payments/[^/]+/payment-entry$`),
    async (route) => {
      record(route);
      if (route.request().method() === 'OPTIONS') {
        await route.fulfill({ status: 204, headers: CORS });
        return;
      }
      const next = stub.entry.length > 1 ? stub.entry.shift() : stub.entry[0];
      if (next === undefined || next === 'abort') {
        await route.abort('internetdisconnected');
        return;
      }
      const paymentId = new URL(route.request().url()).pathname.split('/').at(-2) ?? '';
      if (next === 'provider' || next === 'page') {
        await answer(route, 201, {
          data: {
            payment_id: paymentId,
            provider: 'stripe',
            entry:
              next === 'provider'
                ? {
                    kind: 'PROVIDER_HOSTED_FIELDS',
                    handle: ENTRY_HANDLE,
                    provider_account: ENTRY_ACCOUNT,
                    client_key: ENTRY_KEY,
                    url: null,
                    valid_until: '2099-01-01T00:00:00.000Z',
                  }
                : {
                    kind: 'PROVIDER_HOSTED_PAGE',
                    handle: null,
                    provider_account: null,
                    client_key: null,
                    url: 'https://pay.provider.example/c/1',
                    valid_until: '2099-01-01T00:00:00.000Z',
                  },
          },
        });
        return;
      }
      await answer(route, next.status, failure(next.status, next.code ?? 'X'));
    },
  );
  await page.route(
    new RegExp(`${API_ORIGIN}/api/v1/payments/[^/]+/authorize/v2$`),
    async (route) => {
      record(route);
      if (route.request().method() === 'OPTIONS') {
        await route.fulfill({ status: 204, headers: CORS });
        return;
      }
      const next = stub.authorize.length > 1 ? stub.authorize.shift() : stub.authorize[0];
      if (next === undefined || next === 'abort') {
        await route.abort('internetdisconnected');
        return;
      }
      if (next.status !== 202) {
        await answer(route, next.status, failure(next.status, next.code ?? 'X'));
        return;
      }
      const p = stub.payment;
      if (p === null) throw new Error('authorize before create');
      // the server records the request and asks the provider after its commit: still pending
      stub.payment = {
        ...p,
        state: 'AUTHORIZATION_PENDING',
        version: p.version + 1,
        requests: ['WAITING'],
        ...stub.afterAuthorize,
      };
      await answer(route, 202, {
        data: {
          payment: paymentBody({
            ...stub.payment,
            state: 'AUTHORIZATION_PENDING',
            requests: ['WAITING'],
          }),
          request: { operation_id: 'dddddddd-dddd-4ddd-8ddd-dddddddddd00', status: 'WAITING' },
        },
      });
    },
  );
  await page.route(
    new RegExp(`${API_ORIGIN}/api/v1/payments/[^/]+/adjust-authorization/v2$`),
    async (route) => {
      record(route);
      if (route.request().method() === 'OPTIONS') {
        await route.fulfill({ status: 204, headers: CORS });
        return;
      }
      const next = stub.raise.length > 1 ? stub.raise.shift() : stub.raise[0];
      if (next === undefined || next === 'abort') {
        await route.abort('internetdisconnected');
        return;
      }
      if (next.status !== 202) {
        await answer(route, next.status, failure(next.status, next.code ?? 'X'));
        return;
      }
      const p = stub.payment;
      if (p === null) throw new Error('a raise before a hold');
      stub.payment = {
        ...p,
        version: p.version + 1,
        requests: ['RESOLVED', 'WAITING'],
        raise: 'WAITING',
        ...stub.afterRaise,
      };
      await answer(route, 202, {
        data: {
          payment: paymentBody(stub.payment),
          request: { operation_id: 'dddddddd-dddd-4ddd-8ddd-dddddddddd01', status: 'WAITING' },
        },
      });
    },
  );
  return stub;
}

const posts = (stub: Stub, suffix: string) =>
  stub.sent.filter((s) => s.method === 'POST' && s.path.endsWith(suffix));

/** Every request the page sends during a test, with its body and headers (AC-5). */
function traffic(page: Page): Request[] {
  const all: Request[] = [];
  page.on('request', (request) => all.push(request));
  return all;
}

/** Two taps in the same tick, before the page can show the button as busy (D-8's in-flight guard). */
async function tapTwice(page: Page, testId: string): Promise<void> {
  await page.getByTestId(testId).evaluate((button: HTMLElement) => {
    button.click();
    button.click();
  });
}

async function enterCard(page: Page): Promise<void> {
  await page.getByTestId('payment-start').click();
  await expect(page.getByTestId('payment-entry')).toHaveAttribute('data-entry', 'fixture');
  await page.getByTestId('payment-entry-fixture').click();
}

test('AC-1 (stub), rule 1: create, the fixture entry, the authorization: the 202 is "asked", and only the server read shows authorized', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const reports = collectReports(page);
  const stub = await install(page);
  await page.goto(PAGE);
  await expect(page.getByTestId('payment-scope-text')).toHaveText('Clear the condensate line');
  await expect(page.getByTestId('payment-price-total')).toHaveText('$185.50');
  await expect(page.getByTestId('payment-price-labor')).toHaveText('$125.00');
  await expect(page.getByTestId('payment-not-for-release')).toHaveText('(Placeholder)');
  await expect(page.getByTestId('payment-status-title')).toHaveText('Not authorized yet');
  await checkAccessibility();

  await enterCard(page);
  await expect(page.getByTestId('payment-notice')).toHaveAttribute('data-notice', 'sent');
  await expect(page.getByTestId('payment-status-title')).toHaveText(
    'Waiting for the card provider',
  );
  await expect(page.locator('main')).not.toContainText('Your card is authorized');
  expect(posts(stub, '/payments')).toHaveLength(1);
  expect(posts(stub, '/authorize/v2')).toHaveLength(1);
  const body = posts(stub, '/authorize/v2')[0]?.body as Record<string, unknown>;
  expect(Object.keys(body).sort()).toEqual([
    'expected_version',
    'payment_method_reference',
    'scope_version_id',
  ]);
  expect(body.expected_version).toBe(1);
  expect(body.scope_version_id).toBe(V1);
  expect(String(body.payment_method_reference)).toMatch(/^fixture-method-/);

  // the provider answers (the server applies it): the next read shows it; the poll waits 5 s
  if (stub.payment !== null)
    stub.payment = { ...stub.payment, state: 'AUTHORIZED', holds: [18550], requests: ['RESOLVED'] };
  await expect(page.getByTestId('payment-status-title')).toHaveText('Your card is authorized', {
    timeout: 15_000,
  });
  await expect(page.getByTestId('payment-hold-amount')).toHaveText('$185.50');
  await expect(page.getByTestId('payment-start')).toHaveCount(0);
  await checkAccessibility();

  // D-13: payment_ui_opened once, route template only, no value of the payment
  await expect.poll(() => reports.filter((r) => r.name === 'payment_ui_opened').length).toBe(1);
  const opened = reports.find((r) => r.name === 'payment_ui_opened');
  expect(opened?.route).toBe('/service/[requestId]/payment');
  expect(Object.keys(opened ?? {}).sort()).toEqual(
    ['app', 'kind', 'name', 'route', 'sessionId', 'version'].sort(),
  );
  const text = JSON.stringify(reports);
  for (const id of [PAY, WO, REQUEST]) expect(text).not.toContain(id);
  // the random session and correlation ids may hold any digits ('185' among them), so the short
  // values are looked for in the text with every uuid masked
  const masked = text.replace(
    /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,
    '<id>',
  );
  for (const secret of ['185', 'fixture-method', 'AUTHORIZED', 'authorized'])
    expect(masked).not.toContain(secret);
});

test('AC-2, D-8, review MAJOR-1 and MINOR-3: a double tap creates once and authorizes once; a lost answer is "could not confirm", re-read, and the person\'s resend carries the same reference and key, with no second card entry', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, { authorize: ['abort', 'abort', 'abort', { status: 202 }] });
  await page.goto(PAGE);
  await tapTwice(page, 'payment-start');
  await expect(page.getByTestId('payment-entry')).toBeVisible();
  expect(posts(stub, '/payments')).toHaveLength(1);
  await expect.poll(() => stub.reads).toBeGreaterThanOrEqual(2);
  const readsBefore = stub.reads;
  await tapTwice(page, 'payment-entry-fixture');
  await expect(page.getByTestId('payment-notice')).toHaveAttribute('data-notice', 'unsettled');
  await expect(page.getByTestId('payment-notice')).toContainText(
    'Do not enter your card again until this page updates',
  );
  await expect(page.locator('main')).not.toContainText(/nothing was sent/i);
  // the client's bounded resends of one lost send: one key, never a loop
  const lost = posts(stub, '/authorize/v2');
  expect(lost.length).toBeGreaterThanOrEqual(1);
  expect(lost.length).toBeLessThanOrEqual(3);
  expect(new Set(lost.map((s) => s.key)).size).toBe(1);
  // the page reads Fixora again by itself (it may have reached Fixora); here it did not
  await expect.poll(() => stub.reads).toBeGreaterThan(readsBefore);
  await expect(page.getByTestId('payment-status-title')).toHaveText('Not authorized yet');
  // nothing is resent by itself
  await page.waitForTimeout(2_000);
  expect(posts(stub, '/authorize/v2')).toHaveLength(lost.length);
  // the offer resends what was entered: no card entry opens, the same reference and key go out
  await expect(page.getByTestId('payment-start')).toHaveText('Send the authorization again');
  await page.getByTestId('payment-start').click();
  await expect(page.getByTestId('payment-notice')).toHaveAttribute('data-notice', 'sent');
  const all = posts(stub, '/authorize/v2');
  expect(all.length).toBe(lost.length + 1);
  expect(new Set(all.map((s) => s.key)).size).toBe(1);
  expect(new Set(all.map((s) => JSON.stringify(s.body))).size).toBe(1);
  await expect(page.getByTestId('payment-status-title')).toHaveText(
    'Waiting for the card provider',
  );
});

test('review MAJOR-1: a lost answer whose send reached Fixora: the page keeps reading by itself (no reconnect, no tap) and shows what Fixora then holds', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, { payment: created(PAY), authorize: ['abort'] });
  await page.goto(PAGE);
  await enterCard(page);
  await expect(page.getByTestId('payment-notice')).toHaveAttribute('data-notice', 'unsettled');
  await expect(page.getByTestId('payment-status-title')).toHaveText('Not authorized yet');
  const sends = posts(stub, '/authorize/v2').length;
  // the server commits the authorization after the browser lost its answer
  stub.payment = {
    ...created(PAY),
    state: 'AUTHORIZATION_PENDING',
    version: 2,
    requests: ['WAITING'],
  };
  await expect(page.getByTestId('payment-status-title')).toHaveText(
    'Waiting for the card provider',
    { timeout: 15_000 },
  );
  await expect(page.getByTestId('payment-notice')).toHaveCount(0);
  await expect(page.getByTestId('payment-start')).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText(/nothing was sent/i);
  expect(posts(stub, '/authorize/v2')).toHaveLength(sends);
});

test('a refusal after a try without an answer, and a press while offline after it, are both "could not confirm", never "nothing was sent"', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, {
    payment: created(PAY),
    authorize: ['abort', { status: 403, code: 'AUTH_FORBIDDEN' }],
  });
  await page.goto(PAGE);
  await enterCard(page);
  const notice = page.getByTestId('payment-notice');
  await expect(notice).toHaveAttribute('data-notice', 'unsettled');
  await expect(notice).toContainText('could not confirm whether your authorization arrived');
  await expect(page.locator('main')).not.toContainText(/nothing was sent/i);
  expect(posts(stub, '/authorize/v2')).toHaveLength(2);
  await expect(page.getByTestId('payment-start')).toHaveText('Send the authorization again');
  await page.context().setOffline(true);
  await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
  await page.getByTestId('payment-start').click();
  await expect(notice).toHaveAttribute('data-notice', 'unsettled');
  await expect(page.locator('main')).not.toContainText(/nothing was sent/i);
  expect(posts(stub, '/authorize/v2')).toHaveLength(2);
});

test('no answer, then a new price: the new price is said beside the button, and a refusal of the next send never says that nothing was sent', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, {
    payment: created(PAY),
    authorize: ['abort', 'abort', 'abort', { status: 403, code: 'AUTH_FORBIDDEN' }],
  });
  await page.goto(PAGE);
  await enterCard(page);
  const notice = page.getByTestId('payment-notice');
  const again = page.getByTestId('payment-start');
  await expect(notice).toHaveAttribute('data-notice', 'unsettled');
  await expect(again).toHaveText('Send the authorization again');
  stub.newScope = { id: V2, total: 24000 };
  // the page reads by itself while the answer is open
  await expect(page.getByTestId('payment-price-total')).toHaveText('$240.00', { timeout: 15_000 });
  await expect(page.getByTestId('payment-price-changed')).toContainText('The price has changed');
  await expect(again).toHaveText('Send the authorization');
  await checkAccessibility();
  await again.click();
  await expect.poll(() => posts(stub, '/authorize/v2').length).toBe(4);
  await expect(notice).toHaveAttribute('data-notice', 'unsettled');
  await expect(page.locator('main')).not.toContainText(/nothing was sent/i);
  const sent = posts(stub, '/authorize/v2');
  expect(new Set(sent.slice(0, 3).map((s) => s.key)).size).toBe(1);
  expect(sent[3]?.key).not.toBe(sent[0]?.key);
  expect(sent[3]?.body).toMatchObject({ scope_version_id: V2 });
});

test('no answer, then "payment cannot be taken now": the page keeps to what it could not confirm, asks for no other card and reads on', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, {
    payment: created(PAY),
    authorize: [
      'abort',
      'abort',
      'abort',
      { status: 409, code: 'COMMERCE_APPROVED_PRICE_UNAVAILABLE' },
    ],
  });
  await page.goto(PAGE);
  await enterCard(page);
  const notice = page.getByTestId('payment-notice');
  await expect(notice).toHaveAttribute('data-notice', 'unsettled');
  stub.newScope = { id: V2, total: 24000 };
  await expect(page.getByTestId('payment-price-changed')).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('payment-start').click();
  await expect.poll(() => posts(stub, '/authorize/v2').length).toBe(4);
  await expect(notice).toHaveAttribute('data-notice', 'unsettled');
  await expect(notice).not.toContainText('Nothing was charged');
  // the same card is offered, not the entry of another one
  await expect(page.getByTestId('payment-start')).toHaveText('Send the authorization');
  await expect(page.getByTestId('payment-entry')).toHaveCount(0);
  // the first try had arrived: the page finds it without a press
  stub.payment = { ...created(PAY), state: 'AUTHORIZED', version: 3, holds: [18550] };
  await expect(page.getByTestId('payment-status-title')).toHaveText('Your card is authorized', {
    timeout: 15_000,
  });
  await expect(notice).toHaveCount(0);
  expect(posts(stub, '/authorize/v2')).toHaveLength(4);
});

test('no answer, then a stale sign-in: the page says that it could not confirm, and reads on by itself after the sign-in', async ({
  page,
  signInAs,
}) => {
  const owner = await signInAs('homeowner');
  const stale = { status: 401, code: 'AUTH_RECENT_SIGN_IN_REQUIRED' };
  const stub = await install(page, { payment: created(PAY), authorize: ['abort', stale, stale] });
  await page.goto(PAGE);
  await enterCard(page);
  await expect(page.getByTestId('payment-step-up')).toBeVisible();
  await expect(page.getByTestId('payment-notice')).toHaveAttribute('data-notice', 'unsettled');
  const renewed = await renewPrincipal(owner);
  const panel = page.getByRole('region', { name: 'Your session has ended' });
  await panel.getByLabel('Test sign-in token (development only)').fill(renewed.token);
  await panel.getByRole('button', { name: 'Sign in' }).click();
  await expect(panel).toHaveCount(0);
  await expect(page.getByTestId('payment-step-up')).toBeVisible();
  const sends = posts(stub, '/authorize/v2').length;
  // the first try had arrived: the page finds it without a press
  stub.payment = { ...created(PAY), state: 'AUTHORIZED', version: 3, holds: [18550] };
  await expect(page.getByTestId('payment-status-title')).toHaveText('Your card is authorized', {
    timeout: 15_000,
  });
  await expect(page.getByTestId('payment-step-up')).toHaveCount(0);
  expect(posts(stub, '/authorize/v2')).toHaveLength(sends);
});

test('a raise without an answer: another card is offered only after the page was read again', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, {
    payment: { ...toRaise(), newHold: { reason: 'NEW_TOTAL', both: true } },
    raise: ['abort'],
  });
  await page.goto(PAGE);
  const other = page.getByTestId('payment-raise-other-card');
  await expect(other).toBeVisible();
  const release = holdScope(stub);
  await page.getByTestId('payment-raise-ask').click();
  await expect(page.getByTestId('payment-notice')).toHaveAttribute('data-notice', 'unsettled');
  await expect(other).toHaveCount(0);
  release();
  await expect(other).toBeVisible();
});

test('AC-3: a decline shows nothing charged, the contact and a new card; the retry creates a new payment', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, {
    payment: { ...created(PAY), state: 'AUTH_FAILED', version: 3, requests: ['RESOLVED'] },
  });
  await page.goto(PAGE);
  await expect(page.getByTestId('payment-status-title')).toHaveText('No card is authorized');
  await expect(page.getByTestId('payment-status-text')).toContainText(
    'Fixora has recorded no charge',
  );
  await expect(page.getByTestId('payment-support')).toHaveAttribute('href', '/support');
  await expect(page.getByTestId('payment-start')).toHaveText('Try again with a card');
  await checkAccessibility();
  await enterCard(page);
  await expect(page.getByTestId('payment-notice')).toHaveAttribute('data-notice', 'sent');
  expect(posts(stub, '/payments')).toHaveLength(1);
  expect(posts(stub, '/authorize/v2')[0]?.path).toBe(`/api/v1/payments/${PAY2}/authorize/v2`);
});

test('AC-3: an unclear answer (timeout) is "a person is checking", never success, no resend and no offer', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, {
    payment: {
      ...created(PAY),
      state: 'AUTHORIZATION_PENDING',
      version: 2,
      requests: ['RESOLVED'],
    },
  });
  await page.goto(PAGE);
  await expect(page.getByTestId('payment-status-title')).toHaveText(
    'A person at Fixora is checking this payment',
  );
  await expect(page.getByTestId('payment-status-text')).toContainText(
    'Do not enter your card again',
  );
  await expect(page.getByTestId('payment-support')).toBeVisible();
  await expect(page.getByTestId('payment-start')).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText(/Your card is authorized|was charged/);
  await page.waitForTimeout(2_000);
  expect(stub.sent.filter((s) => s.method === 'POST')).toEqual([]);
  await checkAccessibility();
});

test('AC-3, D-10: no provider configured: the server refusal, nothing charged, a contact, no loop', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, {
    create: { status: 503, code: 'COMMERCE_PROVIDER_NOT_CONFIGURED' },
  });
  await page.goto(PAGE);
  await page.getByTestId('payment-start').click();
  await expect(page.getByTestId('payment-notice')).toHaveAttribute('data-notice', 'not_available');
  await expect(page.getByTestId('payment-notice')).toContainText('Nothing was charged');
  const tries = posts(stub, '/payments').length;
  expect(tries).toBeLessThanOrEqual(3);
  await page.waitForTimeout(2_000);
  expect(posts(stub, '/payments')).toHaveLength(tries);
  await expect(page.getByTestId('payment-entry')).toHaveCount(0);
});

test('AC-4: a non-payer is refused with the non-participant answer; nothing of the scope or price is read', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const asked: string[] = [];
  page.on('request', (r) => asked.push(new URL(r.url()).pathname));
  await install(page, { statusAnswer: 403 });
  await page.goto(PAGE);
  await expect(page.getByRole('heading', { name: 'You do not have access' })).toBeVisible();
  await expect(page.locator('main')).not.toContainText(/\$|\b185\b|Clear the condensate line/);
  expect(asked.filter((p) => p.endsWith('/scope') || p.includes('/payments/'))).toEqual([]);
  await checkAccessibility();
});

test('the page of the request leads the payer to the payment, and shows a reader who does not pay no way to it', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const asked: string[] = [];
  page.on('request', (r) => asked.push(new URL(r.url()).pathname));
  await install(page, { statusAnswer: 403 });
  await page.goto(`/diagnose/request?request=${REQUEST}`);
  await expect(page.getByTestId('service-work-title')).toBeVisible();
  await expect.poll(() => asked.filter((p) => p.endsWith('/payment-status')).length).toBe(1);
  // the refusal is read: no link comes afterwards either
  await page.waitForTimeout(1_000);
  await expect(page.getByTestId('service-payment-link')).toHaveCount(0);
  await expect(page.getByTestId('payment-ask')).toHaveCount(0);
  expect(asked.filter((p) => /\/work-orders\/[^/]+\/scope$/.test(p))).toEqual([]);

  // the same page for the payer, whose card was not accepted
  await install(page, { payment: { ...created(PAY), state: 'AUTH_FAILED' } });
  await page.reload();
  await expect(page.getByTestId('payment-ask')).toHaveAttribute('data-ask', 'another_card');
  await page.getByTestId('service-payment-link').click();
  await expect(page.getByTestId('payment-status-title')).toHaveText('No card is authorized');
});

/** The work before the price is confirmed, while it runs, and after it ended. */
const WORK_STATES = ['TECH_REVIEW', 'SCOPE_CONFIRMED', 'COMPLETED', 'CLOSED', 'CANCELLED'] as const;
const NOT_YOURS =
  'Only the person who asked for this visit can see its payment and pay. (Placeholder)';

for (const state of WORK_STATES) {
  test(`the page of the request, work ${state}: a member of the household gets no link to a refusal, the payer the way to the payment`, async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    const link = page.getByTestId('service-payment-link');
    const notYours = page.getByTestId('payment-not-yours');
    const isEarly = state === 'TECH_REVIEW';

    const member = await install(page, { statusAnswer: 403, workState: state });
    await page.goto(`/diagnose/request?request=${REQUEST}`);
    await expect(page.getByTestId('service-work-title')).toBeVisible();
    if (!isEarly) await expect(notYours).toHaveText(NOT_YOURS);
    await page.waitForTimeout(1_000);
    await expect(notYours).toHaveCount(isEarly ? 0 : 1);
    await expect(link).toHaveCount(0);
    await expect(page.getByTestId('payment-ask')).toHaveCount(0);
    // nothing is asked about a payment before there is a price; after that one read says who reads
    expect(member.reads).toBe(isEarly ? 0 : 1);
    await checkAccessibility();

    await install(page, {
      workState: state,
      payment: { ...created(PAY), state: 'CAPTURED', version: 5, holds: [12500], capture: 12500 },
    });
    await page.reload();
    await expect(page.getByTestId('service-work-title')).toBeVisible();
    if (isEarly) await page.waitForTimeout(1_000);
    await expect(link).toHaveCount(isEarly ? 0 : 1);
    await expect(notYours).toHaveCount(0);
    if (isEarly) return;
    await link.click();
    await expect(page.getByTestId('payment-status-title')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'You do not have access' })).toHaveCount(0);
  });
}

test('the page of the request stays open while the work is closed: the refused member is not asked for again, the payer keeps the link', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const link = page.getByTestId('service-payment-link');
  const notYours = page.getByTestId('payment-not-yours');
  const work = page.getByTestId('service-work');
  const again = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));

  const member = await install(page, { statusAnswer: 403, workState: 'COMPLETED' });
  await page.goto(`/diagnose/request?request=${REQUEST}`);
  await expect(notYours).toBeVisible();
  member.workState = 'CLOSED';
  await again();
  await expect(work).toHaveAttribute('data-outcome', 'closed');
  await expect(notYours).toBeVisible();
  await expect(link).toHaveCount(0);
  expect(member.reads).toBe(1);

  // the payer had no card on it yet: asked for while the work is only completed, and no longer once it is closed
  const payer = await install(page, { workState: 'COMPLETED' });
  await page.reload();
  await expect(page.getByTestId('payment-ask')).toHaveAttribute('data-ask', 'card');
  payer.workState = 'CLOSED';
  await again();
  await expect(work).toHaveAttribute('data-outcome', 'closed');
  await expect(page.getByTestId('payment-ask')).toHaveCount(0);
  await expect(link).toHaveText('Payment for this work');
});

test('the page of the request stays open while the scope is confirmed: the card is asked for without a reload', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  // an earlier technician's work was ended, perhaps charged: its payer keeps the way there meanwhile
  const stub = await install(page, { workState: 'TECH_REVIEW', earlierWork: true });
  await page.goto(`/diagnose/request?request=${REQUEST}`);
  await expect(page.getByTestId('service-payment-link')).toHaveText('Payment for this work');
  await expect(page.getByTestId('payment-ask')).toHaveCount(0);
  stub.workState = 'SCOPE_CONFIRMED';
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByTestId('payment-ask')).toHaveAttribute('data-ask', 'card');

  // a member of the household gets no link there either
  await install(page, { statusAnswer: 403, workState: 'TECH_REVIEW', earlierWork: true });
  await page.reload();
  await expect(page.getByTestId('payment-not-yours')).toBeVisible();
  await expect(page.getByTestId('service-payment-link')).toHaveCount(0);
});

test('nobody is on the request any more: a member of the household gets no link, the payer keeps it', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const ended = { requestState: 'CANCELLED', workState: 'CANCELLED' };
  await install(page, { ...ended, statusAnswer: 403 });
  await page.goto(`/diagnose/request?request=${REQUEST}`);
  await expect(page.getByTestId('payment-not-yours')).toHaveText(NOT_YOURS);
  await expect(page.getByTestId('service-payment-link')).toHaveCount(0);
  await install(page, ended);
  await page.reload();
  await expect(page.getByTestId('service-payment-link')).toBeVisible();
  await expect(page.getByTestId('payment-not-yours')).toHaveCount(0);
});

test('the page of the request, while the payment cannot be read: nothing is asked for, the plain way stays, and the payment page says what is wrong', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, { statusAnswer: 503 });
  await page.goto(`/diagnose/request?request=${REQUEST}`);
  const link = page.getByTestId('service-payment-link');
  await expect(link).toHaveText('Payment for this work');
  await expect(page.getByTestId('payment-ask')).toHaveCount(0);
  await link.click();
  await expect(page.getByRole('heading', { name: 'Payment', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
  // nothing to press that the server would refuse
  await expect(page.getByTestId('payment-start')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'You do not have access' })).toHaveCount(0);
  stub.statusAnswer = 200;
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByTestId('payment-start')).toBeVisible();
});

test('the page of the request never asks again for a card that was given, also right after the price changed', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const ask = page.getByTestId('payment-ask');
  const link = page.getByTestId('service-payment-link');
  const show = async (payment: PaymentState): Promise<void> => {
    await install(page, { payment });
    await page.goto(`/diagnose/request?request=${REQUEST}`);
    await expect(link).toBeVisible();
  };
  const held = { ...toRaise(), raise: undefined };
  const asked = { ...created(PAY), state: 'AUTHORIZATION_PENDING', requests: ['WAITING' as const] };
  // given and waiting, held, the new total being asked for, with a person, charged
  for (const payment of [
    asked,
    held,
    { ...toRaise(), raise: 'WAITING' as const },
    { ...toRaise(), raise: 'CHECKING' as const },
    { ...held, state: 'CAPTURED', capture: 12500 },
  ]) {
    await show(payment);
    await expect(link).toHaveText('Payment for this work');
    await expect(ask).toHaveCount(0);
  }
  // another price was approved: only that the new total is not held, never "authorize your card"
  await show(toRaise());
  await expect(ask).toHaveAttribute('data-ask', 'new_total');
  await expect(ask).not.toContainText(/authorize|enter your card/i);
});

test('AC-4, D-9: a stale sign-in asks to sign in again; after the in-place sign-in the person sends once more, with the same key; nothing is sent by itself', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  const owner = await signInAs('homeowner');
  const stub = await install(page, {
    payment: created(PAY),
    authorize: [
      { status: 401, code: 'AUTH_RECENT_SIGN_IN_REQUIRED' },
      { status: 401, code: 'AUTH_RECENT_SIGN_IN_REQUIRED' },
      { status: 202 },
    ],
  });
  await page.goto(PAGE);
  await enterCard(page);
  await expect(page.getByRole('heading', { name: 'Sign in again to continue' })).toBeVisible();
  await expect(page.getByTestId('payment-step-up')).toContainText('15 minutes');
  await expect(page.getByTestId('payment-status-title')).toHaveText('Not authorized yet');
  await checkAccessibility();
  const before = posts(stub, '/authorize/v2').length;

  const renewed = await renewPrincipal(owner);
  const panel = page.getByRole('region', { name: 'Your session has ended' });
  await panel.getByLabel('Test sign-in token (development only)').fill(renewed.token);
  await panel.getByRole('button', { name: 'Sign in' }).click();
  await expect(panel).toHaveCount(0);
  await page.waitForTimeout(2_000);
  expect(posts(stub, '/authorize/v2')).toHaveLength(before);

  await page.getByTestId('payment-resend').click();
  await expect(page.getByTestId('payment-notice')).toHaveAttribute('data-notice', 'sent');
  const all = posts(stub, '/authorize/v2');
  expect(all.length).toBe(before + 1);
  expect(new Set(all.map((s) => s.key)).size).toBe(1);
  expect(new Set(all.map((s) => JSON.stringify(s.body))).size).toBe(1);
});

test('AC-5: no card data in any request, header, address, console line or storage of the run', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const all = traffic(page);
  const consoleLines: string[] = [];
  page.on('console', (m) => consoleLines.push(m.text()));
  const stub = await install(page);
  await page.goto(`${PAGE}?redirect_status=succeeded&payment_intent_client_secret=pi_1_secret_2`);
  await enterCard(page);
  await expect(page.getByTestId('payment-notice')).toHaveAttribute('data-notice', 'sent');
  if (stub.payment !== null)
    stub.payment = { ...stub.payment, state: 'AUTHORIZED', holds: [18550], requests: ['RESOLVED'] };
  await expect(page.getByTestId('payment-status-title')).toHaveText('Your card is authorized', {
    timeout: 15_000,
  });
  expect(all.length).toBeGreaterThan(5);
  const reference = String(
    (posts(stub, '/authorize/v2')[0]?.body as Record<string, unknown>).payment_method_reference,
  );
  for (const request of all) {
    const url = new URL(request.url());
    const seen = [
      url.pathname + (url.origin === API_ORIGIN ? url.search : ''),
      request.postData() ?? '',
      JSON.stringify(await request.allHeaders()),
    ].join('\n');
    expect(cardShaped(seen), seen).toBe(false);
    expect(/cvc|cvv|card_?number|security.?code|exp_(month|year)/i.test(seen), seen).toBe(false);
    // the provider's return words never leave the page: not to the API, and not to the web origin
    // in a Referer (review MAJOR-2: the payment page sends no referrer at all)
    expect(seen).not.toMatch(/redirect_status|secret/);
    const referer = (await request.allHeaders()).referer;
    if (referer !== undefined) expect(new URL(referer).pathname, url.pathname).not.toBe(PAGE);
    // the opaque reference goes only to the authorization
    if (!url.pathname.endsWith('/authorize/v2')) expect(seen).not.toContain(reference);
  }
  const stored = await page.evaluate(() => {
    const dump = (s: Storage) =>
      Array.from({ length: s.length }, (_, i) => {
        const key = s.key(i) ?? '';
        return `${key}=${s.getItem(key) ?? ''}`;
      });
    return [...dump(localStorage), ...dump(sessionStorage)].join('\n');
  });
  expect(cardShaped(stored)).toBe(false);
  expect(stored).not.toMatch(/fixture-method|payment|redirect_status|secret|\b185\b/);
  const cached = await page.evaluate(async () => (await caches.keys()).join(','));
  expect(cached).not.toMatch(/payment/);
  const logged = consoleLines.join('\n');
  expect(cardShaped(logged)).toBe(false);
  expect(logged).not.toContain(reference);
  expect(logged).not.toMatch(/secret|redirect_status/);
});

test('D-7, rule 1: a provider return saying "succeeded" is removed from the address and only re-reads Fixora, which still says not authorized', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, { payment: created(PAY) });
  await page.goto(
    `${PAGE}?redirect_status=succeeded&payment_intent=pi_123&payment_intent_client_secret=pi_123_secret_abc`,
  );
  await expect(page.getByTestId('payment-notice')).toHaveAttribute('data-notice', 'returned');
  await expect(page.getByTestId('payment-status-title')).toHaveText('Not authorized yet');
  await expect(page).toHaveURL(`${WEB_ORIGIN}${PAGE}`);
  await expect(page.locator('main')).not.toContainText(/succeeded|authorized\b(?! yet)/i);
  expect(stub.reads).toBeGreaterThanOrEqual(1);
  expect(stub.sent.filter((s) => s.method === 'POST')).toEqual([]);
});

test('review MAJOR-2: signed out, a provider return is remembered by its path alone; after sign-in the page opens with no query, and its page answer sends no referrer', async ({
  page,
}) => {
  const stub = await install(page, { payment: created(PAY) });
  const response = await page.goto(
    `${PAGE}?redirect_status=succeeded&payment_intent_client_secret=pi_1_secret_2`,
  );
  expect(response?.headers()['referrer-policy']).toBe('no-referrer');
  await expect(page).toHaveURL(/\/sign-in$/);
  expect(await page.evaluate(() => sessionStorage.getItem('fixora.destination'))).toBe(PAGE);
  const principal = await mintPrincipal('homeowner');
  await page.getByLabel('Test sign-in token (development only)').fill(principal.token);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(`${WEB_ORIGIN}${PAGE}`);
  await expect(page.getByTestId('payment-status-title')).toHaveText('Not authorized yet');
  expect(stub.sent.filter((s) => s.method === 'POST')).toEqual([]);
});

test('D-12: offline nothing is sent and the page says so; on reconnect the page re-reads, and nothing is sent by itself', async ({
  page,
  context,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, { payment: created(PAY) });
  await page.goto(PAGE);
  await expect(page.getByTestId('payment-status-title')).toHaveText('Not authorized yet');
  await page.getByTestId('payment-start').click();
  await context.setOffline(true);
  await page.getByTestId('payment-entry-fixture').click();
  // Part 2 review MINOR-5: nothing was sent, and the entered reference is kept for the person's send
  const kept = page.getByTestId('payment-step-up');
  await expect(kept).toHaveAttribute('data-step', 'offline');
  await expect(kept).toContainText('nothing was sent');
  expect(posts(stub, '/authorize/v2')).toEqual([]);
  const reads = stub.reads;
  // meanwhile the server moved (a person or another device); the reconnect re-reads it
  stub.payment = { ...created(PAY), state: 'AUTH_FAILED', version: 3, requests: ['RESOLVED'] };
  await context.setOffline(false);
  await expect(page.getByTestId('payment-status-title')).toHaveText('No card is authorized');
  expect(stub.reads).toBeGreaterThan(reads);
  // the payment changed meanwhile: nothing is left to send, so the kept send is gone
  await expect(page.getByTestId('payment-step-up')).toHaveCount(0);
  expect(posts(stub, '/authorize/v2')).toEqual([]);
});

test('step 4: later changes come from the server (adjusted, captured, refunded), each shown after a re-read', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const authorized = {
    ...created(PAY),
    state: 'AUTHORIZED',
    version: 3,
    holds: [12500],
    requests: ['RESOLVED' as const],
  };
  const stub = await install(page, { payment: authorized });
  const reread = () =>
    page.evaluate(() => {
      window.dispatchEvent(new Event('online'));
    });
  await page.goto(PAGE);
  await expect(page.getByTestId('payment-hold-amount')).toHaveText('$125.00');
  stub.payment = { ...authorized, version: 4, holds: [12500, 18550] };
  await reread();
  await expect(page.getByTestId('payment-hold-amount')).toHaveText('$185.50');
  await expect(page.getByTestId('payment-holds')).toContainText('the hold was raised');
  await expect(page.getByTestId('payment-earlier-hold')).toHaveText('$125.00');
  stub.payment = { ...authorized, state: 'CAPTURED', version: 5, holds: [18550], capture: 18550 };
  await reread();
  await expect(page.getByTestId('payment-status-title')).toHaveText('Your card was charged');
  await expect(page.getByTestId('payment-capture-amount')).toHaveText('$185.50');
  stub.payment = {
    ...authorized,
    state: 'PARTIALLY_REFUNDED',
    version: 6,
    holds: [18550],
    capture: 18550,
    refunds: [{ minor: 5000, completed: true }],
  };
  await reread();
  await expect(page.getByTestId('payment-status-title')).toHaveText(
    'Part of the charge was refunded',
  );
  await expect(page.getByTestId('payment-refund')).toContainText('$50.00 refunded');
  expect(stub.sent.filter((s) => s.method === 'POST')).toEqual([]);
});

test('FIX-COM-005 box 4: a charge for work that was not completed is told after the job ended', async ({
  page,
  checkAccessibility,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, {
    requestState: 'CANCELLED',
    payment: {
      ...created(PAY),
      state: 'CAPTURED',
      version: 6,
      holds: [18550],
      capture: 4050,
      requests: ['RESOLVED'],
      unfinished: 4050,
    },
  });
  // the way there from the request, though nobody is on it any more
  await page.goto(`/diagnose/request?request=${REQUEST}`);
  await page.getByTestId('service-payment-link').click();
  const charge = page.getByTestId('payment-unfinished');
  await expect(charge.getByTestId('payment-unfinished-amount')).toHaveText('$40.50');
  await expect(charge.getByTestId('payment-unfinished-for')).toHaveText(
    'Work that was done and materials that were used',
  );
  await expect(charge.getByTestId('payment-unfinished-state')).toHaveText('Your card was charged.');
  await expect(charge).toContainText('If you do not agree with this charge');
  await expect(page.getByTestId('payment-offer')).toHaveCount(0);
  await checkAccessibility();
  await charge.getByTestId('payment-support').click();
  await expect(page).toHaveURL(/\/support$/);
  expect(stub.sent.filter((s) => s.method === 'POST')).toEqual([]);
});

test('G-COM-005-16: the bank gave the charge of an ended job back: that is said, and no refund is promised', async ({
  page,
  checkAccessibility,
  signInAs,
}) => {
  await signInAs('homeowner');
  const charged = {
    ...created(PAY),
    state: 'CAPTURED',
    version: 6,
    holds: [18550],
    capture: 18550,
    requests: ['RESOLVED' as const],
    unfinished: 18550,
    undecidedCharge: true,
  };
  const stub = await install(page, {
    requestState: 'CANCELLED',
    payment: { ...charged, bankReturn: 'undecided' },
  });
  await page.goto(`/service/${REQUEST}/payment`);
  const objection = page.getByTestId('payment-unfinished-object');
  await expect(objection).toContainText('the outcome is not clear yet');
  await expect(page.getByTestId('payment-bank-return')).toHaveCount(0);
  await checkAccessibility();
  stub.payment = { ...charged, bankReturn: 18550 };
  await page.reload();
  await expect(page.getByTestId('payment-bank-return')).toHaveText('$185.50');
  await expect(objection).toContainText('You have all of this charge back.');
  await expect(objection).not.toContainText('can refund');
  await checkAccessibility();
  expect(stub.sent.filter((s) => s.method === 'POST')).toEqual([]);
});

test('FIX-COM-005 box 4: the payment of an ended job stays on the page, whatever a person records', async ({
  page,
  checkAccessibility,
  signInAs,
}) => {
  await signInAs('homeowner');
  const asked = {
    ...created(PAY),
    state: 'CAPTURE_PENDING',
    version: 6,
    holds: [18550],
    requests: ['RESOLVED' as const],
  };
  const stub = await install(page, { requestState: 'CANCELLED', payment: asked });
  await page.goto(`/service/${REQUEST}/payment`);
  const past = page.getByTestId('payment-past');
  await expect(past).toHaveAttribute('data-standing', 'checking');
  await expect(past.getByRole('heading')).toHaveText('A person at Fixora is checking this payment');
  const recorded: readonly (readonly [PaymentState, string, string])[] = [
    [
      { ...asked, state: 'CAPTURED', version: 7, capture: 12050 },
      'charge',
      'Your card was charged',
    ],
    [
      { ...asked, state: 'AUTH_FAILED', version: 7 },
      'ended',
      'Your card is no longer held for this work',
    ],
    [
      { ...asked, state: 'CREATED', version: 7, holds: [], release: 'RELEASED' },
      'ended',
      'Your card is no longer held for this work',
    ],
    [{ ...asked, state: 'AUTHORIZED', version: 7 }, 'held', 'Amount held for work that ended'],
  ];
  for (const [payment, standing, title] of recorded) {
    stub.payment = payment;
    await page.reload();
    await expect(past).toHaveAttribute('data-standing', standing);
    await expect(past.getByRole('heading')).toHaveText(title);
    await expect(page.getByTestId('payment-offer')).toHaveCount(0);
    await expect(page.getByTestId('payment-inactive')).toHaveCount(0);
    if (standing === 'charge') {
      await expect(past.getByTestId('payment-capture-amount')).toHaveText('$120.50');
    }
    await checkAccessibility();
  }
  expect(stub.sent.filter((s) => s.method === 'POST')).toEqual([]);
});

test('G-COM-005-16: charged more than authorized: the three amounts, and the page follows the refund', async ({
  page,
  checkAccessibility,
  signInAs,
}) => {
  await signInAs('homeowner');
  const charged: PaymentState = {
    ...created(PAY),
    state: 'CAPTURED',
    version: 5,
    capture: 20000,
    requests: ['RESOLVED'],
    difference: { reason: 'APPROVED_PRICE', authorized: 18550, owed: 1450 },
  };
  const stub = await install(page, { payment: charged });
  await page.goto(PAGE);
  const difference = page.getByTestId('payment-difference');
  await expect(difference.getByRole('heading')).toHaveText(
    'You were charged more than you authorized',
  );
  await expect(difference.getByTestId('payment-difference-authorized')).toHaveText('$185.50');
  await expect(difference.getByTestId('payment-difference-charged')).toHaveText('$200.00');
  await expect(difference.getByTestId('payment-difference-owed')).toHaveText('$14.50');
  await checkAccessibility();
  // asked for, and nobody knows yet whether it was paid: it is still owed
  const refund = { minor: 1450, completed: false };
  stub.payment = { ...charged, version: 6, refunds: [refund], requests: ['WAITING'] };
  await page.reload();
  await expect(difference.getByTestId('payment-difference-owed')).toHaveText('$14.50');
  await expect(page.getByTestId('payment-refund')).toContainText('waiting for the card provider');
  stub.payment = {
    ...charged,
    state: 'PARTIALLY_REFUNDED',
    version: 7,
    refunds: [{ ...refund, completed: true }],
    difference: { reason: 'APPROVED_PRICE', authorized: 18550, owed: 0 },
  };
  await page.reload();
  await expect(difference).toContainText(
    'The amount above what you authorized was given back to you.',
  );
  await expect(difference.getByTestId('payment-difference-owed')).toHaveCount(0);
  // less than authorized: said, and nothing more is asked for
  stub.payment = {
    ...charged,
    capture: 10000,
    difference: { reason: 'APPROVED_PRICE', authorized: 18550, owed: 0 },
  };
  await page.reload();
  await expect(difference).toContainText('Fixora does not charge the rest by itself.');
  await expect(page.getByTestId('payment-offer')).toHaveCount(0);
  await checkAccessibility();
  expect(stub.sent.filter((s) => s.method === 'POST')).toEqual([]);
});

test('G-COM-005-24: held, and something said that the hold was charged: the page no longer says that nothing was charged', async ({
  page,
  checkAccessibility,
  signInAs,
}) => {
  await signInAs('homeowner');
  const held: PaymentState = { ...created(PAY), state: 'AUTHORIZED', version: 3, holds: [18550] };
  const stub = await install(page, { payment: held });
  await page.goto(PAGE);
  const section = page.getByTestId('payment-status');
  await expect(section).toContainText('Nothing has been charged');
  stub.payment = { ...held, inDoubt: true };
  await page.reload();
  await expect(section).toContainText('A person at Fixora is checking this payment');
  await expect(section).toContainText('Fixora has recorded no charge of your card');
  await expect(section).not.toContainText('Nothing has been charged');
  await expect(section).toContainText('Amount held, as Fixora recorded it');
  await expect(page.getByTestId('payment-raise')).toHaveCount(0);
  await expect(page.getByTestId('payment-offer')).toHaveCount(0);
  await checkAccessibility();
  expect(stub.sent.filter((s) => s.method === 'POST')).toEqual([]);
});

test('G-COM-005-16: an earlier payment of the same work was charged: told beside the current one, and no card is asked for until it is given back', async ({
  page,
  checkAccessibility,
  signInAs,
}) => {
  await signInAs('homeowner');
  const earlier: PaymentState = {
    ...created('99999999-9999-4999-8999-999999999998'),
    state: 'CAPTURED',
    version: 5,
    capture: 18550,
    requests: ['RESOLVED'],
    difference: { reason: 'OTHER_PAYMENT', authorized: 18550, owed: 18550 },
  };
  const held: PaymentState = {
    ...created(PAY),
    state: 'AUTHORIZED',
    version: 3,
    holds: [18550],
    requests: ['RESOLVED'],
  };
  const stub = await install(page, { payment: held, beside: [earlier] });
  await page.goto(PAGE);
  const difference = page.getByTestId('payment-difference');
  await expect(page.getByTestId('payment-status-title')).toHaveText('Your card is authorized');
  await expect(page.getByTestId('payment-status-text')).toContainText(
    'This payment has not been charged. An earlier payment for this work was charged; see below.',
  );
  await expect(page.getByTestId('payment-status-text')).not.toContainText(
    'Nothing has been charged',
  );
  await expect(difference).toContainText('All of it is owed back to you');
  await expect(difference).toContainText('Fixora does not charge your other payment for this work');
  await expect(difference.getByTestId('payment-difference-owed')).toHaveText('$185.50');
  await checkAccessibility();
  // the newer hold ended too: no card is asked for while the earlier charge is owed back
  stub.payment = { ...held, state: 'AUTH_FAILED', version: 4, holds: [] };
  await page.reload();
  await expect(page.getByTestId('payment-status-text')).toContainText(
    'once all of it was given back',
  );
  await expect(page.getByTestId('payment-offer')).toHaveCount(0);
  // the homeowner disputed the earlier charge: nothing is promised while the bank decides
  const disputed = { reason: 'OTHER_PAYMENT', authorized: 18550, owed: 18550 } as const;
  stub.beside = [
    { ...earlier, state: 'DISPUTED', version: 7, difference: { ...disputed, undecided: true } },
  ];
  await page.reload();
  await expect(difference).toContainText('Until it is clear what your bank decided');
  await expect(difference).not.toContainText('as a refund to your card');
  await expect(page.getByTestId('payment-offer')).toHaveCount(0);
  await checkAccessibility();
  // the bank gave all of it back: a card can be entered again
  stub.beside = [
    { ...earlier, state: 'DISPUTED', version: 8, difference: { ...disputed, owed: 0 } },
  ];
  await page.reload();
  await expect(difference).toContainText('All of it was given back to you.');
  await expect(page.getByTestId('payment-start')).toHaveText('Try again with a card');
  stub.beside = [
    {
      ...earlier,
      state: 'REFUNDED',
      version: 8,
      refunds: [{ minor: 18550, completed: true }],
      difference: { reason: 'OTHER_PAYMENT', authorized: 18550, owed: 0 },
    },
  ];
  await page.reload();
  await expect(difference).toContainText('All of it was given back to you.');
  await expect(difference.getByTestId('payment-refund')).toContainText('$185.50 refunded');
  await expect(page.getByTestId('payment-start')).toHaveText('Try again with a card');
  expect(stub.sent.filter((s) => s.method === 'POST')).toEqual([]);
  // the other payment was charged before the earlier charge was found: nothing says that it was not
  stub.payment = { ...held, state: 'CAPTURED', version: 5, capture: 18550 };
  stub.beside = [{ ...earlier, difference: { ...disputed, otherCharged: true } }];
  await page.reload();
  await expect(difference).toContainText('All of it is owed back to you');
  await expect(difference).not.toContainText('does not charge your other payment');
});

test('while the card provider has not answered, the page names support beside it', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  await install(page, {
    payment: {
      ...created(PAY),
      state: 'AUTHORIZATION_PENDING',
      version: 2,
      requests: ['WAITING'],
    },
  });
  await page.goto(PAGE);
  await expect(page.getByTestId('payment-status-title')).toHaveText(
    'Waiting for the card provider',
  );
  await expect(page.getByTestId('payment-status').getByTestId('payment-support')).toHaveAttribute(
    'href',
    '/support',
  );
});

test('D-15: the FIX-HO-020 baseline (A1 to A6) on the payment states, at 320 and 1280', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page);
  const states: [string, () => void, string][] = [
    ['the offer', () => undefined, 'payment-start'],
    [
      'authorized, raised and refunded',
      () => {
        stub.payment = {
          ...created(PAY),
          state: 'PARTIALLY_REFUNDED',
          version: 6,
          holds: [12500, 18550],
          capture: 18550,
          refunds: [{ minor: 5000, completed: true }],
          requests: ['RESOLVED'],
        };
      },
      'payment-refunds',
    ],
    [
      'declined',
      () => {
        stub.payment = { ...created(PAY), state: 'AUTH_FAILED', version: 3 };
      },
      'payment-start',
    ],
  ];
  for (const [name, set, marker] of states) {
    set();
    for (const viewport of [PHONE, DESKTOP]) {
      await page.setViewportSize(viewport);
      await page.goto(PAGE);
      await expect(page.getByTestId(marker)).toBeVisible();
      expect(await axe(page), name).toEqual([]);
      expect(await structural(page, viewport === PHONE), name).toEqual([]);
    }
    expect(await keyboard(page), name).toEqual([]);
  }
  // the entry, open
  stub.payment = created(PAY);
  await page.goto(PAGE);
  await page.getByTestId('payment-start').click();
  await expect(page.getByTestId('payment-entry')).toBeVisible();
  await expect(page.locator('#payment-entry-heading')).toBeFocused();
  expect(await axe(page)).toEqual([]);
  expect(await structural(page, false)).toEqual([]);
});

/**
 * A stand-in for the provider's browser library, served at the provider's address (no request
 * leaves the machine). It records what the page opened it with, draws a marker where the provider
 * would draw its frames, and answers the set-up as the test says: `window.__standIn.next`.
 */
async function standInLibrary(page: Page): Promise<{ loads: () => number }> {
  let loads = 0;
  await page.route(`${LIBRARY}**`, async (route) => {
    if (route.request().url().endsWith('stand-in-frame.html')) {
      await route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: '<!doctype html><html lang="en"><title>Stand-in</title><body><p id="stand-in-loaded">Card provider fields (stand-in)</p></body></html>',
      });
      return;
    }
    loads += 1;
    await route.fulfill({
      status: 200,
      contentType: 'text/javascript',
      body: `
        window.__standIn = { opened: [], elements: [], mounted: 0, destroyed: 0, confirmed: [], submitted: 0, next: 'succeeded' };
        window.Stripe = function (key, options) {
          window.__standIn.opened.push({ key: key, options: options === undefined ? null : options });
          return {
            elements: function (config) {
              window.__standIn.elements.push(config);
              return {
                create: function () {
                  var marker;
                  return {
                    mount: function (container) {
                      // a frame from the provider's origin, as the real fields are: a policy that
                      // does not allow it leaves the frame unloaded (review MAJOR-1)
                      marker = document.createElement('iframe');
                      marker.setAttribute('data-testid', 'stand-in-frame');
                      marker.setAttribute('title', 'Card provider fields (stand-in)');
                      marker.src = 'https://js.stripe.com/v3/stand-in-frame.html';
                      container.appendChild(marker);
                      window.__standIn.mounted += 1;
                    },
                    destroy: function () {
                      if (marker) marker.remove();
                      window.__standIn.destroyed += 1;
                    },
                  };
                },
                submit: function () {
                  window.__standIn.submitted += 1;
                  return Promise.resolve(
                    window.__standIn.next === 'incomplete' ? { error: { message: 'provider words' } } : {},
                  );
                },
              };
            },
            confirmSetup: function (config) {
              window.__standIn.confirmed.push({
                keys: Object.keys(config).sort().join(','),
                redirect: config.redirect,
                returnAddress: config.confirmParams.return_url,
              });
              if (window.__standIn.next === 'declined')
                return Promise.resolve({ error: { message: 'provider words: declined' } });
              return Promise.resolve({
                setupIntent: { status: 'succeeded', payment_method: '${METHOD}' },
              });
            },
          };
        };`,
    });
  });
  return { loads: () => loads };
}

interface StandIn {
  opened: { key: string; options: { stripeAccount?: string } | null }[];
  elements: { clientSecret?: string }[];
  mounted: number;
  destroyed: number;
  submitted: number;
  confirmed: { keys: string; redirect: string; returnAddress: string }[];
  next: 'succeeded' | 'declined' | 'incomplete';
}
const standIn = (page: Page): Promise<StandIn> =>
  page.evaluate(() => (window as unknown as { __standIn: StandIn }).__standIn);
const setNext = (page: Page, next: StandIn['next']): Promise<void> =>
  page.evaluate((value) => {
    (window as unknown as { __standIn: StandIn }).__standIn.next = value;
  }, next);

test("Part 2, P2-1 to P2-3, AC-5: the server's card entry opens the provider's own fields; only the provider's reference reaches Fixora, and only on the authorization", async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const all = traffic(page);
  const consoleLines: string[] = [];
  page.on('console', (m) => consoleLines.push(m.text()));
  const library = await standInLibrary(page);
  const stub = await install(page, { payment: created(PAY), entry: ['provider'] });
  await page.goto(PAGE);
  // nothing of the provider is loaded until the person opens card entry
  expect(library.loads()).toBe(0);
  await page.getByTestId('payment-start').click();
  const entry = page.getByTestId('payment-entry');
  await expect(entry).toHaveAttribute('data-entry', 'provider');
  await expect(entry).toHaveAttribute('data-phase', 'ready');
  await expect(page.getByTestId('stand-in-frame')).toBeVisible();
  // the provider's frame really loaded: the page's policy allows the provider's origin to be framed
  await expect(
    page.frameLocator('[data-testid="stand-in-frame"]').locator('#stand-in-loaded'),
  ).toHaveText('Card provider fields (stand-in)');
  await expect(page.getByRole('heading', { name: 'Card entry' })).toBeFocused();
  // Fixora's page holds no field of its own
  expect(await page.locator('main input, main textarea, main select, main form').count()).toBe(0);
  await checkAccessibility();
  expect(library.loads()).toBe(1);
  expect(posts(stub, '/payment-entry')).toHaveLength(1);
  expect(posts(stub, '/payment-entry')[0]?.body).toEqual({});
  expect(posts(stub, '/payment-entry')[0]?.key).toBeUndefined();
  let seen = await standIn(page);
  // P2-1, P2-3: the public key, the payee's account and the handle of the server's answer
  expect(seen.opened).toEqual([{ key: ENTRY_KEY, options: { stripeAccount: ENTRY_ACCOUNT } }]);
  expect(seen.elements).toEqual([{ clientSecret: ENTRY_HANDLE }]);
  expect(posts(stub, '/authorize/v2')).toHaveLength(0);

  // the provider's own validation: nothing is confirmed, nothing sent, the entry stays open
  await setNext(page, 'incomplete');
  await page.getByTestId('payment-entry-confirm').click();
  await expect(page.getByTestId('payment-entry-message')).toHaveAttribute(
    'data-message',
    'incomplete',
  );
  // the provider refuses the card: nothing reaches Fixora, and its words are not shown
  await setNext(page, 'declined');
  await page.getByTestId('payment-entry-confirm').click();
  await expect(page.getByTestId('payment-entry-message')).toHaveAttribute(
    'data-message',
    'notTaken',
  );
  await expect(page.locator('main')).not.toContainText('provider words');
  expect(posts(stub, '/authorize/v2')).toHaveLength(0);
  await expect(page.getByTestId('payment-status-title')).toHaveText('Not authorized yet');

  // the provider takes the card: its reference is the authorization's, the 202 is "asked"
  await setNext(page, 'succeeded');
  await tapTwice(page, 'payment-entry-confirm');
  await expect(page.getByTestId('payment-notice')).toHaveAttribute('data-notice', 'sent');
  await expect(page.getByTestId('payment-status-title')).toHaveText(
    'Waiting for the card provider',
  );
  await expect(page.getByTestId('payment-entry')).toHaveCount(0);
  const sent = posts(stub, '/authorize/v2');
  expect(sent).toHaveLength(1);
  expect(sent[0]?.body).toEqual({
    expected_version: 1,
    scope_version_id: V1,
    payment_method_reference: METHOD,
  });
  seen = await standIn(page);
  // the double tap asked the provider once; the return address is the path alone
  expect(seen.confirmed).toHaveLength(2);
  expect(seen.confirmed.at(-1)).toEqual({
    keys: 'confirmParams,elements,redirect',
    redirect: 'if_required',
    returnAddress: `${WEB_ORIGIN}${PAGE}`,
  });
  // closing destroyed the provider's fields
  expect(seen.destroyed).toBe(seen.mounted);
  await expect(page.getByTestId('stand-in-frame')).toHaveCount(0);

  // AC-5: the handle and the key go to no Fixora address; the reference only to the authorization
  for (const request of all) {
    const url = new URL(request.url());
    const text = [
      url.pathname + url.search,
      request.postData() ?? '',
      JSON.stringify(await request.allHeaders()),
    ].join('\n');
    expect(cardShaped(text), text).toBe(false);
    expect(text).not.toContain(ENTRY_HANDLE);
    expect(text).not.toContain(ENTRY_KEY);
    expect(text).not.toContain(ENTRY_ACCOUNT);
    if (!url.pathname.endsWith('/authorize/v2')) expect(text).not.toContain(METHOD);
  }
  const stored = await page.evaluate(() => {
    const dump = (s: Storage) =>
      Array.from({ length: s.length }, (_, i) => {
        const key = s.key(i) ?? '';
        return `${key}=${s.getItem(key) ?? ''}`;
      });
    return [...dump(localStorage), ...dump(sessionStorage)].join('\n');
  });
  expect(stored).not.toMatch(/seti_|pk_test|acct_|pm_standin/);
  const logged = consoleLines.join('\n');
  expect(logged).not.toMatch(/seti_|pk_test|acct_standin|pm_standin/);
});

test("Part 2, P2-5: cancelling the provider's fields sends nothing and removes them; opening card entry again asks the server for a new entry", async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const library = await standInLibrary(page);
  const stub = await install(page, { payment: created(PAY), entry: ['provider'] });
  await page.goto(PAGE);
  await page.getByTestId('payment-start').click();
  await expect(page.getByTestId('payment-entry')).toHaveAttribute('data-phase', 'ready');
  await page.getByTestId('payment-entry-cancel').click();
  await expect(page.getByTestId('payment-notice')).toHaveAttribute('data-notice', 'cancelled');
  await expect(page.getByTestId('stand-in-frame')).toHaveCount(0);
  await expect(page.getByTestId('payment-start')).toBeFocused();
  expect(posts(stub, '/authorize/v2')).toHaveLength(0);
  await page.getByTestId('payment-start').click();
  await expect(page.getByTestId('payment-entry')).toHaveAttribute('data-phase', 'ready');
  expect(posts(stub, '/payment-entry')).toHaveLength(2);
  // the library is loaded once for the page
  expect(library.loads()).toBe(1);
  const seen = await standIn(page);
  expect(seen.mounted).toBe(2);
  expect(seen.destroyed).toBe(1);
});

test('Part 2, P2-4, P2-6: a hosted-page answer opens nothing and navigates nowhere; a stale sign-in asks to sign in again and then to open card entry once more', async ({
  page,
  signInAs,
}) => {
  const owner = await signInAs('homeowner');
  const library = await standInLibrary(page);
  const stub = await install(page, {
    payment: created(PAY),
    // the first 401 is answered by a silent renewal and one more try; the second is the step-up
    entry: [
      'page',
      { status: 401, code: 'AUTH_RECENT_SIGN_IN_REQUIRED' },
      { status: 401, code: 'AUTH_RECENT_SIGN_IN_REQUIRED' },
      'provider',
    ],
  });
  await page.goto(PAGE);
  await page.getByTestId('payment-start').click();
  await expect(page.getByTestId('payment-notice')).toHaveAttribute(
    'data-notice',
    'entry_unavailable',
  );
  await expect(page.getByTestId('payment-entry')).toHaveCount(0);
  expect(new URL(page.url()).pathname).toBe(PAGE);
  expect(library.loads()).toBe(0);

  await page.getByTestId('payment-start').click();
  const stepUp = page.getByTestId('payment-step-up');
  await expect(stepUp).toHaveAttribute('data-step', 'entry');
  await expect(stepUp).toContainText('15 minutes');
  await expect(page.getByTestId('payment-entry')).toHaveCount(0);
  const before = posts(stub, '/payment-entry').length;
  const renewed = await renewPrincipal(owner);
  const panel = page.getByRole('region', { name: 'Your session has ended' });
  await panel.getByLabel('Test sign-in token (development only)').fill(renewed.token);
  await panel.getByRole('button', { name: 'Sign in' }).click();
  await expect(panel).toHaveCount(0);
  await page.waitForTimeout(1_500);
  // nothing is asked by itself after the sign-in
  expect(posts(stub, '/payment-entry')).toHaveLength(before);
  await page.getByTestId('payment-resend').click();
  await expect(page.getByTestId('payment-entry')).toHaveAttribute('data-entry', 'provider');
  await expect(page.getByTestId('payment-step-up')).toHaveCount(0);
  expect(posts(stub, '/authorize/v2')).toHaveLength(0);
});

test("Part 2, P2-7: the card provider's origins are in the content security policy of the payment page only", async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  await install(page);
  const policyOf = async (path: string): Promise<string> => {
    const response = await page.goto(path);
    return (await response?.allHeaders())?.['content-security-policy'] ?? '';
  };
  const directive = (csp: string, name: string) =>
    csp.split('; ').find((part) => part.startsWith(`${name} `)) ?? '';
  const payment = await policyOf(PAGE);
  expect(directive(payment, 'frame-src')).toBe(
    'frame-src https://js.stripe.com https://*.js.stripe.com https://hooks.stripe.com',
  );
  expect(directive(payment, 'script-src')).toContain('https://js.stripe.com');
  expect(directive(payment, 'connect-src')).toContain('https://api.stripe.com');
  const scope = await policyOf(`/service/${REQUEST}/scope`);
  expect(scope).not.toMatch(/stripe/);
  expect(directive(scope, 'frame-src')).toBe("frame-src 'none'");
});

test('Part 2 review MINOR-5: a card taken while the device went offline is kept; back online the person sends it once, with no second card entry', async ({
  page,
  context,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, { payment: created(PAY) });
  await page.goto(PAGE);
  await page.getByTestId('payment-start').click();
  await context.setOffline(true);
  await page.getByTestId('payment-entry-fixture').click();
  await expect(page.getByTestId('payment-step-up')).toHaveAttribute('data-step', 'offline');
  await context.setOffline(false);
  await page.waitForTimeout(1_500);
  // nothing is sent by itself on reconnect
  expect(posts(stub, '/authorize/v2')).toEqual([]);
  const asked = posts(stub, '/payment-entry').length;
  await page.getByTestId('payment-resend').click();
  await expect(page.getByTestId('payment-notice')).toHaveAttribute('data-notice', 'sent');
  const sent = posts(stub, '/authorize/v2');
  expect(sent).toHaveLength(1);
  expect(String((sent[0]?.body as Record<string, unknown>).payment_method_reference)).toMatch(
    /^fixture-method-/,
  );
  // no card entry was asked for again
  expect(posts(stub, '/payment-entry')).toHaveLength(asked);
  await expect(page.getByTestId('payment-entry')).toHaveCount(0);
});

test('G-COM-005-33: another price was approved while a card waits offline: the page says so beside the button, and the new price is the one that is agreed to', async ({
  page,
  context,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, { payment: created(PAY) });
  await page.goto(PAGE);
  await page.getByTestId('payment-start').click();
  await context.setOffline(true);
  await page.getByTestId('payment-entry-fixture').click();
  await expect(page.getByTestId('payment-step-up')).toHaveAttribute('data-step', 'offline');
  await expect(page.getByTestId('payment-price-changed')).toHaveCount(0);
  stub.newScope = { id: V2, total: 24000 };
  await context.setOffline(false);
  await expect(page.getByTestId('payment-price-total')).toHaveText('$240.00');
  await expect(page.getByTestId('payment-price-changed')).toContainText(
    'The price has changed since you entered your card',
  );
  await checkAccessibility();
  expect(posts(stub, '/authorize/v2')).toEqual([]);
  await page.getByTestId('payment-resend').click();
  await expect(page.getByTestId('payment-notice')).toHaveAttribute('data-notice', 'sent');
  expect(posts(stub, '/authorize/v2').map((s) => s.body)).toMatchObject([{ scope_version_id: V2 }]);
});

test('G-COM-004-1: while the hold of an ended job is freed, and after, the card is never offered again', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const held = {
    ...created(PAY),
    version: 4,
    holds: [12500],
    requests: ['RESOLVED' as const],
  };
  const stub = await install(page, {
    payment: { ...held, state: 'AUTHORIZED', release: 'PENDING' },
  });
  await page.goto(PAGE);
  await expect(page.getByTestId('payment-hold-amount')).toHaveText('$125.00');
  await expect(page.getByTestId('payment-offer')).toHaveCount(0);
  await expect(page.getByTestId('payment-raise')).toHaveCount(0);
  stub.payment = { ...held, version: 5, holds: [], state: 'CREATED', release: 'RELEASED' };
  await page.reload();
  await expect(page.locator('main')).toContainText('Fixora holds no authorization from your card');
  await expect(page.getByTestId('payment-hold-amount')).toHaveCount(0);
  await expect(page.getByTestId('payment-offer')).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText(/was charged/);
  await checkAccessibility();
  expect(stub.sent).toHaveLength(0);
});

/** The key of a raise: the payment's id with the version and the end of the scope's id added to its last digits. */
const RAISE_3 = '99999999-9999-4999-8999-11111111110d';
const RAISE_4 = '99999999-9999-4999-8999-11111111110e';

/** H-5: a card that holds $125.00 after a total of $185.50 was approved. */
const toRaise = (): PaymentState => ({
  ...created(PAY),
  state: 'AUTHORIZED',
  version: 3,
  holds: [12500],
  requests: ['RESOLVED'],
  raise: 'NEEDED',
});

test('H-5: the hold is raised once: two taps, a lost answer and a reload are one request, and only the server read shows the new hold', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, { payment: toRaise(), raise: ['abort'] });
  await page.goto(PAGE);
  await expect(page.getByTestId('payment-hold-amount')).toHaveText('$125.00');
  await expect(page.getByTestId('payment-raise-text')).toContainText('A hold is not a charge.');
  await expect(page.getByTestId('payment-raise-ask')).toHaveText('Hold the new total');
  await checkAccessibility();

  await tapTwice(page, 'payment-raise-ask');
  await expect(page.getByTestId('payment-notice')).toHaveAttribute('data-notice', 'unsettled');
  await expect(page.locator('main')).not.toContainText(/nothing was sent/i);
  await page.reload();
  stub.raise = [{ status: 202 }];
  await page.getByTestId('payment-raise-ask').click();
  await expect(page.getByTestId('payment-raise')).toHaveAttribute('data-standing', 'WAITING');
  await expect(page.getByTestId('payment-notice')).toHaveAttribute('data-notice', 'raise_sent');
  await expect(page.getByTestId('payment-raise-ask')).toHaveCount(0);
  await expect(page.getByTestId('payment-hold-amount')).toHaveText('$125.00');
  const sent = posts(stub, '/adjust-authorization/v2');
  expect(new Set(sent.map((s) => s.key))).toEqual(new Set([RAISE_3]));
  for (const { body } of sent) expect(body).toEqual({ expected_version: 3, scope_version_id: V1 });

  // the provider held it: the page reads that by itself
  stub.payment = {
    ...toRaise(),
    version: 5,
    holds: [12500, 18550],
    requests: ['RESOLVED', 'RESOLVED'],
    raise: undefined,
  };
  await expect(page.getByTestId('payment-hold-amount')).toHaveText('$185.50', { timeout: 15_000 });
  // the status is read before the payment, so its word can be one read behind: the page's next poll, after 5 s
  await expect(page.getByTestId('payment-raise')).toHaveCount(0, { timeout: 15_000 });
  await expect(page.locator('main')).not.toContainText(/was charged/);
});

test('H-5: a decline is said plainly and leaves a way on; an unclear answer offers no button', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, {
    payment: toRaise(),
    afterRaise: { requests: ['RESOLVED', 'RESOLVED'], raise: 'NOT_RAISED' },
  });
  await page.goto(PAGE);
  await page.getByTestId('payment-raise-ask').click();
  await expect(page.getByTestId('payment-raise-text')).toContainText(
    'Fixora has no confirmation that the new total is held. This request did not charge your card.',
  );
  await expect(page.getByTestId('payment-hold-amount')).toHaveText('$125.00');
  await expect(page.getByTestId('payment-support')).toHaveAttribute('href', '/support');
  await checkAccessibility();

  stub.afterRaise = { requests: ['RESOLVED', 'RESOLVED'], raise: 'CHECKING' };
  await expect(page.getByTestId('payment-raise-ask')).toHaveText('Try again');
  await page.getByTestId('payment-raise-ask').click();
  await expect(page.getByTestId('payment-raise-text')).toContainText(
    'A person at Fixora is checking it',
  );
  await expect(page.getByTestId('payment-raise-ask')).toHaveCount(0);
  // the second request is a new one: the first moved the payment's version
  expect(posts(stub, '/adjust-authorization/v2').map((s) => s.key)).toEqual([RAISE_3, RAISE_4]);
  await checkAccessibility();
});

test('the card provider refused the new total on this card: said plainly, and only another card or support is offered', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, {
    payment: {
      ...toRaise(),
      raise: 'NOT_RAISED',
      newHold: { reason: 'NEW_TOTAL', both: true, notAccepted: 'EARLIER_CARD' },
    },
    afterRaise: { requests: ['RESOLVED', 'WAITING'], raise: 'WAITING' },
  });
  await page.goto(PAGE);
  await expect(page.getByTestId('payment-raise-text')).toContainText(
    'The card provider did not accept a hold of the new total on the card that was used. This request charged nothing.',
  );
  await expect(page.getByTestId('payment-raise-ask')).toHaveCount(0);
  await expect(page.getByTestId('payment-support')).toHaveAttribute('href', '/support');
  await checkAccessibility();
  await page.getByTestId('payment-raise-other-card').click();
  await page.getByTestId('payment-entry-fixture').click();
  await expect(page.getByTestId('payment-raise')).toHaveAttribute('data-standing', 'WAITING');
  expect(posts(stub, '/adjust-authorization/v2').map((s) => s.body)).toMatchObject([
    { payment_method_reference: expect.any(String) as unknown },
  ]);
});

test('G-HO-013-H5-1: a new hold: that two may show is read before the press, and another card can be entered', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, {
    payment: { ...toRaise(), newHold: { reason: 'NEW_TOTAL', both: true } },
    afterRaise: { requests: ['RESOLVED', 'RESOLVED'], raise: 'NOT_RAISED' },
  });
  await page.goto(PAGE);
  await expect(page.getByTestId('payment-raise-text')).toContainText(
    'Your bank may show both holds for a short time.',
  );
  await expect(page.getByTestId('payment-raise-ask')).toHaveText('Hold the new total');
  await checkAccessibility();
  await page.getByTestId('payment-raise-ask').click();
  await expect(page.getByTestId('payment-raise-text')).toContainText(
    'The earlier hold was not changed',
  );

  // the stub has no provider configured, so the development card entry opens
  stub.afterRaise = { requests: ['RESOLVED', 'WAITING'], raise: 'WAITING' };
  await page.getByTestId('payment-raise-other-card').click();
  await expect(page.getByTestId('payment-entry')).toBeVisible();
  await expect(page.getByTestId('payment-raise-ask')).toHaveCount(0);
  await checkAccessibility();
  await page.getByTestId('payment-entry-fixture').click();
  await expect(page.getByTestId('payment-raise')).toHaveAttribute('data-standing', 'WAITING');
  await expect(page.getByTestId('payment-entry')).toHaveCount(0);
  const sent = posts(stub, '/adjust-authorization/v2');
  expect(sent.map((s) => s.body)).toEqual([
    { expected_version: 3, scope_version_id: V1 },
    {
      expected_version: 4,
      scope_version_id: V1,
      payment_method_reference: expect.any(String) as unknown,
    },
  ]);
  expect(posts(stub, '/authorize/v2')).toHaveLength(0);
  await expect(page.locator('main')).not.toContainText(/was charged/);
});

test('G-HO-013-H5-1: after another card was declined, the button names the card that it uses', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, {
    payment: { ...toRaise(), newHold: { reason: 'NEW_TOTAL', both: true } },
    afterRaise: { requests: ['RESOLVED', 'RESOLVED'], raise: 'NOT_RAISED' },
  });
  await page.goto(PAGE);
  await page.getByTestId('payment-raise-other-card').click();
  await page.getByTestId('payment-entry-fixture').click();
  await expect(page.getByTestId('payment-raise')).toHaveAttribute('data-standing', 'NOT_RAISED');
  const again = page.getByTestId('payment-raise-ask');
  await expect(again).toHaveText('Use the card of your earlier hold');
  await again.click();
  // no card is named, so the server takes the one of the hold that stands
  await expect
    .poll(() => posts(stub, '/adjust-authorization/v2').map((s) => s.body))
    .toEqual([
      {
        expected_version: 3,
        scope_version_id: V1,
        payment_method_reference: expect.any(String) as unknown,
      },
      { expected_version: 4, scope_version_id: V1 },
    ]);
});

test('G-HO-013-H5-1: a hold that ran out is not shown as held, and can be made again', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, {
    payment: { ...toRaise(), newHold: { reason: 'HOLD_RAN_OUT', both: false } },
  });
  await page.goto(PAGE);
  await expect(page.getByTestId('payment-status-title')).toHaveText(
    'The hold on your card has run out',
  );
  await expect(page.getByTestId('payment-raise-text')).not.toContainText('both holds');
  await checkAccessibility();
  await page.getByTestId('payment-raise-ask').click();
  await expect(page.getByTestId('payment-raise')).toHaveAttribute('data-standing', 'WAITING');
  expect(posts(stub, '/adjust-authorization/v2')).toHaveLength(1);
});

test('a payment that may be out of date: every press of Try again is answered, and what was read stays', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, { payment: toRaise() });
  await page.goto(PAGE);
  await expect(page.getByTestId('payment-hold-amount')).toBeVisible();
  stub.statusAnswer = 503;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  const note = page.getByTestId('payment-stale');
  const again = note.getByRole('button', { name: 'Try again' });
  for (let press = 0; press < 2; press += 1) {
    const before = stub.reads;
    await again.click();
    await expect.poll(() => stub.reads).toBeGreaterThan(before);
    await expect(note.getByTestId('try-again-said')).toHaveText(
      'Nothing new yet. Try again in a moment.',
    );
  }
  await expect(page.getByTestId('payment-hold-amount')).toBeVisible();
  stub.statusAnswer = 200;
  await again.click();
  await expect(note).toHaveCount(0);
});

test('H-5: the provider answers between the two reads of one refresh: the page still reads the decline by itself', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  // the status was read before the answer (WAITING), the payment after it (every request resolved)
  const stub = await install(page, {
    payment: toRaise(),
    afterRaise: { requests: ['RESOLVED', 'RESOLVED'], raise: 'WAITING' },
  });
  await page.goto(PAGE);
  await page.getByTestId('payment-raise-ask').click();
  const raise = page.getByTestId('payment-raise');
  await expect(raise).toHaveAttribute('data-standing', 'WAITING');
  stub.payment = {
    ...toRaise(),
    version: 4,
    requests: ['RESOLVED', 'RESOLVED'],
    raise: 'NOT_RAISED',
  };
  await expect(raise).toHaveAttribute('data-standing', 'NOT_RAISED', { timeout: 15_000 });
  await expect(page.getByTestId('payment-hold-amount')).toHaveText('$125.00');
});

test('H-5: a read that takes longer than the 5 s between two reads is not given up: the page shows its answer', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, {
    payment: toRaise(),
    afterRaise: { requests: ['RESOLVED', 'WAITING'], raise: 'WAITING' },
  });
  await page.goto(PAGE);
  await page.getByTestId('payment-raise-ask').click();
  const raise = page.getByTestId('payment-raise');
  await expect(raise).toHaveAttribute('data-standing', 'WAITING');
  // from now on every read of the page needs 7 s
  await page.route(`${API_ORIGIN}/api/v1/work-orders/${WO}/scope`, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 7_000));
    await route.fallback();
  });
  stub.payment = {
    ...toRaise(),
    version: 4,
    requests: ['RESOLVED', 'RESOLVED'],
    raise: 'NOT_RAISED',
  };
  await expect(raise).toHaveAttribute('data-standing', 'NOT_RAISED', { timeout: 40_000 });
});

test('H-5: an offer that is out of date: the refusal is a changed payment, the page reads again and sends nothing more', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, {
    payment: toRaise(),
    raise: [{ status: 409, code: 'COMMERCE_PRECONDITION_NOT_MET' }],
  });
  await page.goto(PAGE);
  await expect(page.getByTestId('payment-raise-ask')).toBeVisible();
  // another tab asked meanwhile
  stub.payment = { ...toRaise(), version: 4, requests: ['WAITING'], raise: 'WAITING' };
  await page.getByTestId('payment-raise-ask').click();
  await expect(page.getByTestId('payment-notice')).toHaveAttribute('data-notice', 'conflict');
  await expect(page.getByTestId('payment-raise')).toHaveAttribute('data-standing', 'WAITING');
  expect(posts(stub, '/adjust-authorization/v2')).toHaveLength(1);
});

const OUT_OF_DATE = { status: 409, code: 'VERSION_CONFLICT' };

/** Holds back every read of the scope until the answer is called. */
function holdScope(stub: Stub): () => void {
  let release = (): void => undefined;
  stub.scopeHeld = new Promise((resolve) => {
    release = () => {
      stub.scopeHeld = undefined;
      resolve();
    };
  });
  return () => {
    release();
  };
}

test('G-COM-005-33: extra work was approved in another tab: the new total is not held for the old one, and nothing can be pressed before the new price is shown', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, { payment: toRaise(), raise: [OUT_OF_DATE, { status: 202 }] });
  await page.goto(PAGE);
  const ask = page.getByTestId('payment-raise-ask');
  await expect(page.getByTestId('payment-price-total')).toHaveText('$185.50');
  await expect(ask).toBeEnabled();
  stub.newScope = { id: V2, total: 24000 };
  const release = holdScope(stub);
  await tapTwice(page, 'payment-raise-ask');
  await expect(page.getByTestId('payment-rereading')).toContainText('Reading it again');
  await expect(ask).toBeDisabled();
  await expect(page.getByTestId('payment-notice')).toHaveCount(0);
  await checkAccessibility();
  expect(posts(stub, '/adjust-authorization/v2')).toHaveLength(1);
  release();
  await expect(page.getByTestId('payment-notice')).toHaveAttribute('data-notice', 'conflict');
  await expect(page.getByTestId('payment-notice')).toContainText('Nothing was sent.');
  await expect(page.getByTestId('payment-price-total')).toHaveText('$240.00');
  await expect(page.getByTestId('payment-rereading')).toBeEmpty();
  await ask.click();
  await expect(page.getByTestId('payment-raise')).toHaveAttribute('data-standing', 'WAITING');
  const sent = posts(stub, '/adjust-authorization/v2');
  expect(sent.map((s) => s.body)).toEqual([
    { expected_version: 3, scope_version_id: V1 },
    { expected_version: 3, scope_version_id: V2 },
  ]);
  // another price is another request, although the payment did not change
  expect(new Set(sent.map((s) => s.key)).size).toBe(2);
});

test('G-COM-005-33: the same for the first hold', async ({ page, signInAs }) => {
  await signInAs('homeowner');
  const stub = await install(page, {
    payment: created(PAY),
    authorize: [OUT_OF_DATE, { status: 202 }],
  });
  await page.goto(PAGE);
  await expect(page.getByTestId('payment-price-total')).toHaveText('$185.50');
  await page.getByTestId('payment-start').click();
  await expect(page.getByTestId('payment-entry')).toHaveAttribute('data-entry', 'fixture');
  stub.newScope = { id: V2, total: 24000 };
  const release = holdScope(stub);
  await page.getByTestId('payment-entry-fixture').click();
  await expect(page.getByTestId('payment-rereading')).toContainText('Reading it again');
  release();
  await expect(page.getByTestId('payment-notice')).toHaveAttribute('data-notice', 'conflict');
  await expect(page.getByTestId('payment-price-total')).toHaveText('$240.00');
  expect(posts(stub, '/authorize/v2')).toHaveLength(1);
  await enterCard(page);
  await expect(page.getByTestId('payment-notice')).toHaveAttribute('data-notice', 'sent');
  expect(
    posts(stub, '/authorize/v2').map((s) => (s.body as Record<string, unknown>).scope_version_id),
  ).toEqual([V1, V2]);
});

test('a change waits for an answer: the page left open asks for the card by itself once it was answered elsewhere', async ({
  page,
  signInAs,
}) => {
  await page.clock.install();
  await signInAs('homeowner');
  const stub = await install(page, { payment: created(PAY), changeWaits: true });
  await page.goto(PAGE);
  await expect(page.getByTestId('payment-not-now')).toHaveAttribute('data-why', 'change_waits');
  await expect(page.getByTestId('payment-start')).toHaveCount(0);
  const reads = stub.reads;
  await page.clock.runFor(61_000);
  await expect.poll(() => stub.reads).toBeGreaterThan(reads);
  await expect(page.getByTestId('payment-not-now')).toBeVisible();
  // approved on another device, so the price is another one too
  stub.changeWaits = false;
  stub.newScope = { id: V2, total: 24000 };
  await page.clock.runFor(61_000);
  await expect(page.getByTestId('payment-start')).toBeVisible();
  await expect(page.getByTestId('payment-not-now')).toHaveCount(0);
  await expect(page.getByTestId('payment-price-total')).toHaveText('$240.00');
  expect(stub.sent.filter((s) => s.method === 'POST')).toEqual([]);
});

/** The person comes back to the page, which reads again. */
const comeBack = (page: Page) =>
  page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));

test('a change arrives while the card form is open: the form closes for good and the page says why', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await page.clock.install();
  await signInAs('homeowner');
  const stub = await install(page, { payment: created(PAY) });
  await page.goto(PAGE);
  await page.getByTestId('payment-start').click();
  await expect(page.getByTestId('payment-entry')).toHaveAttribute('data-entry', 'fixture');
  // a read that brings no news leaves the form open
  const reads = stub.reads;
  await comeBack(page);
  await expect.poll(() => stub.reads).toBeGreaterThan(reads);
  await expect(page.getByTestId('payment-entry')).toBeVisible();
  stub.changeWaits = true;
  await comeBack(page);
  const why = page.getByTestId('payment-not-now');
  await expect(why).toHaveAttribute('data-why', 'change_waits');
  await expect(page.getByTestId('payment-entry')).toHaveCount(0);
  // the focus went with the form, so it goes to the reason
  await expect(why.locator('p').first()).toBeFocused();
  await expect(why.getByRole('link', { name: 'See the change' })).toBeVisible();
  await checkAccessibility();
  // the page goes on reading by itself, and the closed form does not come back
  stub.changeWaits = false;
  await page.clock.runFor(61_000);
  await expect(page.getByTestId('payment-start')).toBeVisible();
  await expect(page.getByTestId('payment-entry')).toHaveCount(0);
  expect(posts(stub, '/authorize/v2')).toEqual([]);
});

test('a change arrives while an entered card waits to be sent: it is let go, and nothing is sent', async ({
  page,
  context,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, { payment: created(PAY) });
  await page.goto(PAGE);
  await page.getByTestId('payment-start').click();
  await context.setOffline(true);
  await page.getByTestId('payment-entry-fixture').click();
  await expect(page.getByTestId('payment-step-up')).toHaveAttribute('data-step', 'offline');
  stub.changeWaits = true;
  await context.setOffline(false);
  await expect(page.getByTestId('payment-not-now')).toHaveAttribute('data-why', 'change_waits');
  await expect(page.getByTestId('payment-step-up')).toHaveCount(0);
  // answered with the same price: the card is entered anew, never sent from before
  stub.changeWaits = false;
  await comeBack(page);
  await expect(page.getByTestId('payment-start')).toBeVisible();
  await expect(page.getByTestId('payment-step-up')).toHaveCount(0);
  expect(posts(stub, '/authorize/v2')).toEqual([]);
});

test('H-5, D-9: a stale sign-in asks to sign in again; the person asks once more with the same key', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  const owner = await signInAs('homeowner');
  const stale = { status: 401, code: 'AUTH_RECENT_SIGN_IN_REQUIRED' };
  const stub = await install(page, { payment: toRaise(), raise: [stale, stale, { status: 202 }] });
  await page.goto(PAGE);
  await page.getByTestId('payment-raise-ask').click();
  await expect(page.getByTestId('payment-step-up')).toHaveAttribute('data-step', 'raise');
  await expect(page.getByTestId('payment-raise-ask')).toHaveCount(0);
  await checkAccessibility();
  const before = posts(stub, '/adjust-authorization/v2').length;
  const renewed = await renewPrincipal(owner);
  const panel = page.getByRole('region', { name: 'Your session has ended' });
  await panel.getByLabel('Test sign-in token (development only)').fill(renewed.token);
  await panel.getByRole('button', { name: 'Sign in' }).click();
  await expect(panel).toHaveCount(0);
  await page.waitForTimeout(2_000);
  expect(posts(stub, '/adjust-authorization/v2')).toHaveLength(before);
  await page.getByTestId('payment-resend').click();
  await expect(page.getByTestId('payment-raise')).toHaveAttribute('data-standing', 'WAITING');
  await expect(page.getByTestId('payment-step-up')).toHaveCount(0);
  const all = posts(stub, '/adjust-authorization/v2');
  expect(all).toHaveLength(before + 1);
  expect(new Set(all.map((s) => s.key))).toEqual(new Set([RAISE_3]));
});

test('text at 200% on the smallest phone: the payment page fits, with one way back', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  await install(page);
  await page.goto(`/service/${REQUEST}/payment`);
  await expect(page.getByRole('link', { name: 'Back to your request' })).toHaveCount(1);
  await expect(page.getByTestId('payment-price')).toBeVisible();
  expect(await largeTextProblems(page)).toEqual([]);
});
