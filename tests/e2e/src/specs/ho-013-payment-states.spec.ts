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

/**
 * FIX-HO-013 against a STUBBED API origin (plan D-16): the E2E composition composes no Commerce and
 * no deployable composes a payment provider (plan F1 to F3), so no unmocked journey exists yet
 * (hand-off H-3). Every 2xx body is held to the published contract by the control server; nothing
 * is served off contract. The stub plays the server: it decides every payment state; the page only
 * reads it. The card entry is the development fixture (plan D-6): no card field exists.
 */
test.describe.configure({ timeout: 90_000 });
test.use({ timezoneId: 'UTC' });

const REQUEST = '33333333-3333-4333-8333-333333333333';
const APPT = '44444444-4444-4444-8444-444444444444';
const WO = '55555555-5555-4555-8555-555555555555';
const PAY = '99999999-9999-4999-8999-999999999999';
const PAY2 = '99999999-9999-4999-8999-999999999990';
const V1 = '77777777-7777-4777-8777-777777777771';
const AT = '2030-03-01T15:30:00.000Z';
const CORS = {
  'access-control-allow-origin': WEB_ORIGIN,
  'access-control-expose-headers': 'x-correlation-id,idempotency-replayed',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'GET,POST,OPTIONS',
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
}

type Answer = { status: number; code?: string } | 'abort';

interface Stub {
  payment: PaymentState | null;
  priced: boolean;
  /** What the status read answers: 200, or a refusal. */
  statusAnswer: number;
  /** What the next create answers (after it, the created payment is the stub's). */
  create: Answer;
  /** What each authorization answers, in turn (the last one repeats). */
  authorize: Answer[];
  /** What the payment moves to after an accepted authorization. */
  afterAuthorize: Partial<PaymentState>;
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
    priced: true,
    statusAnswer: 200,
    create: { status: 201 },
    authorize: [{ status: 202 }],
    afterAuthorize: {},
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
            state: 'SCOPE_CONFIRMED',
            state_changed_at: AT,
            version: 3,
          },
        ],
      },
    }),
  );
  await page.route(`${API_ORIGIN}/api/v1/work-orders/${WO}/scope`, (route) =>
    answer(route, 200, {
      data: {
        work_order_id: WO,
        work_order_state: 'SCOPE_CONFIRMED',
        current: {
          id: V1,
          work_order_id: WO,
          version_number: 1,
          based_on_scope_version_id: null,
          work_description: 'Clear the condensate line',
          created_at: AT,
          price: stub.priced ? PRICE : null,
        },
        pending_change: null,
        work_order_version: 3,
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
  await page.route(`${API_ORIGIN}/api/v1/work-orders/${WO}/payment-status`, async (route) => {
    if (route.request().method() !== 'OPTIONS') stub.reads += 1;
    if (stub.statusAnswer !== 200) {
      await answer(route, stub.statusAnswer, failure(stub.statusAnswer, 'AUTH_FORBIDDEN'));
      return;
    }
    const p = stub.payment;
    await answer(route, 200, {
      data: {
        work_order_id: WO,
        payment:
          p === null
            ? null
            : { id: p.id, state: p.state, version: p.version, state_changed_at: AT },
      },
    });
  });
  await page.route(new RegExp(`${API_ORIGIN}/api/v1/payments/[^/]+$`), async (route) => {
    const p = stub.payment;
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
  await page.route(new RegExp(`${API_ORIGIN}/api/v1/payments/[^/]+/authorize$`), async (route) => {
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
  });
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
  await expect(page.getByTestId('payment-not-for-release')).toHaveText(
    'Placeholder payment wording, not for release (OD-W6-12).',
  );
  await expect(page.getByTestId('payment-status-title')).toHaveText('Not authorized yet');
  await checkAccessibility();

  await enterCard(page);
  await expect(page.getByTestId('payment-notice')).toHaveAttribute('data-notice', 'sent');
  await expect(page.getByTestId('payment-status-title')).toHaveText(
    'Waiting for the card provider',
  );
  await expect(page.locator('main')).not.toContainText('Your card is authorized');
  expect(posts(stub, '/payments')).toHaveLength(1);
  expect(posts(stub, '/authorize')).toHaveLength(1);
  const body = posts(stub, '/authorize')[0]?.body as Record<string, unknown>;
  expect(Object.keys(body).sort()).toEqual(['expected_version', 'payment_method_reference']);
  expect(body.expected_version).toBe(1);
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
  const lost = posts(stub, '/authorize');
  expect(lost.length).toBeGreaterThanOrEqual(1);
  expect(lost.length).toBeLessThanOrEqual(3);
  expect(new Set(lost.map((s) => s.key)).size).toBe(1);
  // the page reads Fixora again by itself (it may have reached Fixora); here it did not
  await expect.poll(() => stub.reads).toBeGreaterThan(readsBefore);
  await expect(page.getByTestId('payment-status-title')).toHaveText('Not authorized yet');
  // nothing is resent by itself
  await page.waitForTimeout(2_000);
  expect(posts(stub, '/authorize')).toHaveLength(lost.length);
  // the offer resends what was entered: no card entry opens, the same reference and key go out
  await expect(page.getByTestId('payment-start')).toHaveText('Send the authorization again');
  await page.getByTestId('payment-start').click();
  await expect(page.getByTestId('payment-notice')).toHaveAttribute('data-notice', 'sent');
  const all = posts(stub, '/authorize');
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
  const sends = posts(stub, '/authorize').length;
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
  expect(posts(stub, '/authorize')).toHaveLength(sends);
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
  await expect(page.getByTestId('payment-status-title')).toHaveText('The card was not authorized');
  await expect(page.getByTestId('payment-status-text')).toContainText('Nothing was charged');
  await expect(page.getByTestId('payment-support')).toHaveAttribute('href', '/support');
  await expect(page.getByTestId('payment-start')).toHaveText('Try again with a card');
  await checkAccessibility();
  await enterCard(page);
  await expect(page.getByTestId('payment-notice')).toHaveAttribute('data-notice', 'sent');
  expect(posts(stub, '/payments')).toHaveLength(1);
  expect(posts(stub, '/authorize')[0]?.path).toBe(`/api/v1/payments/${PAY2}/authorize`);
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
  const before = posts(stub, '/authorize').length;

  const renewed = await renewPrincipal(owner);
  const panel = page.getByRole('region', { name: 'Your session has ended' });
  await panel.getByLabel('Test sign-in token (development only)').fill(renewed.token);
  await panel.getByRole('button', { name: 'Sign in' }).click();
  await expect(panel).toHaveCount(0);
  await page.waitForTimeout(2_000);
  expect(posts(stub, '/authorize')).toHaveLength(before);

  await page.getByTestId('payment-resend').click();
  await expect(page.getByTestId('payment-notice')).toHaveAttribute('data-notice', 'sent');
  const all = posts(stub, '/authorize');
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
    (posts(stub, '/authorize')[0]?.body as Record<string, unknown>).payment_method_reference,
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
    if (!url.pathname.endsWith('/authorize')) expect(seen).not.toContain(reference);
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
  await expect(page.getByTestId('payment-notice')).toHaveAttribute('data-notice', 'offline');
  expect(posts(stub, '/authorize')).toEqual([]);
  const reads = stub.reads;
  // meanwhile the server moved (a person or another device); the reconnect re-reads it
  stub.payment = { ...created(PAY), state: 'AUTH_FAILED', version: 3, requests: ['RESOLVED'] };
  await context.setOffline(false);
  await expect(page.getByTestId('payment-status-title')).toHaveText('The card was not authorized');
  expect(stub.reads).toBeGreaterThan(reads);
  expect(posts(stub, '/authorize')).toEqual([]);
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
