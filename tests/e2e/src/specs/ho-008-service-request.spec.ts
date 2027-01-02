import type { Page, Route } from '@playwright/test';

import {
  API_ORIGIN,
  checkMockedAnswer,
  expect,
  servesMalformedOnPurpose,
  takeContractViolations,
  test,
  WEB_ORIGIN,
} from '../harness/index.js';

/**
 * FIX-HO-008 against a STUBBED API origin for the states the real server cannot be put in on demand
 * (failures, refusals, retries, hostile bodies); the real booking journey is proved UNMOCKED in
 * `ful-006-booking-offer.spec.ts` (FIX-FUL-006). Since FIX-FUL-006 the offer comes from Fulfillment's
 * `getBookingOffer` and the case's requests from `listCaseServiceRequests`, and every 2xx this spec
 * serves is held to the published contract (FIX-FUL-007's guard): `notice` is always null (OD-W4-08).
 * The session is the real fixture sign-in. axe runs on every main state.
 */
test.describe.configure({ timeout: 60_000 });

const CASE = '11111111-1111-4111-8111-111111111111';
const PROPERTY = '22222222-2222-4222-8222-222222222222';
const REQUEST = '33333333-3333-4333-8333-333333333333';
const W = [1, 2, 3].map((day) => ({
  starts_at: `2030-03-0${String(day)}T14:00:00.000Z`,
  ends_at: `2030-03-0${String(day)}T18:00:00.000Z`,
  part_of_day: 'MORNING',
}));
/** What the client sends back: the instants only. */
const sent = (w: { starts_at: string; ends_at: string }) => ({
  starts_at: w.starts_at,
  ends_at: w.ends_at,
});
/** Fields served on purpose although no route sends them (the client's allowlist is proved). */
const DELIBERATE: readonly string[] = ['price', 'html', 'quote', 'technician_name'];

test.afterEach(() => {
  expect(takeContractViolations()).toEqual([]);
});
const CORS = {
  'access-control-allow-origin': WEB_ORIGIN,
  'access-control-expose-headers': 'x-correlation-id,idempotency-replayed',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'GET,POST,OPTIONS',
};
const PRICE =
  /\$|\bprice|\bcost|\bestimate|\bquote|\bpay(ment|ing)?\b|\bfee\b|\bcharge|\bdeposit|\bfree\b|\bbill|\binvoice|\brefund/i;

const offer = (over: Record<string, unknown> = {}) => ({
  property_id: PROPERTY,
  trade_code: 'TEST_TRADE',
  urgency: 'STANDARD',
  max_windows: 2,
  allowed_windows: W,
  time_zone: 'America/New_York',
  notice: null,
  ...over,
});

const caseBody = {
  diagnostic_case_id: CASE,
  property_id: PROPERTY,
  equipment_id: null,
  status: 'CUSTOMER_DECISION',
  version: 4,
  created_at: '2030-01-01T00:00:00.000Z',
  intake_answer_count: 0,
  intake_answers: [],
  media: [],
};

const resultBody = () => ({
  label: 'PRELIMINARY',
  technician_confirmed: false,
  diagnostic_case_id: CASE,
  status: 'CUSTOMER_DECISION',
  recommendations: [
    {
      recommendation_code: 'X',
      source_type: 'HUMAN_REVIEWED',
      confidence: 0.4,
      text: 'SERVER TEXT',
    },
  ],
  scope: null,
  presentation: {
    wording_set_id: 't',
    wording_version: 1,
    release_status: 'NOT_FOR_RELEASE',
    preliminary_label: 'SERVER LABEL',
    confidence_notice: 'SERVER CONFIDENCE',
    limitations_notice: 'SERVER LIMITS',
    safety_instruction: 'SERVER SAFETY',
    next_step_notice: 'SERVER NEXT',
    booking_notice: 'SERVER BOOKING',
    reviewed_notice: null,
  },
});

const statusBody = {
  diagnostic_case_id: CASE,
  status: 'CUSTOMER_DECISION',
  version: 4,
  latest_analysis_outcome: null,
  review_status: null,
  step: 'READY',
  stuck: false,
  safety_notice: null,
  wording_set_id: 't',
  wording_version: 1,
  release_status: 'NOT_FOR_RELEASE',
  notice: { title: 'SERVER TITLE', text: 'SERVER TEXT' },
  stuck_notice: null,
  turnaround_notice: null,
};

const error = (code: string) => ({ error: { code, message: 'x', retryable: false, details: {} } });

interface Stub {
  booking: unknown;
  /** One answer per POST, in order; the last repeats. */
  posts: { status: number; body: unknown }[];
  requestState: string;
  readonly created: { key: string; body: Record<string, unknown> }[];
  readonly store: string[];
}

async function answer(route: Route, status: number, body: unknown): Promise<void> {
  await checkMockedAnswer(route.request(), status, body, DELIBERATE);
  await route.fulfill({
    status,
    contentType: 'application/json',
    headers: { ...CORS, 'x-correlation-id': route.request().headers()['x-correlation-id'] ?? 'c' },
    body: JSON.stringify(body),
  });
}

async function install(page: Page, over: Partial<Stub> = {}): Promise<Stub> {
  const stub: Stub = {
    booking: offer(),
    posts: [{ status: 201, body: undefined }],
    requestState: 'MATCHING',
    created: [],
    store: [],
    ...over,
  };
  const requestBody = (state: string, extra: Record<string, unknown> = {}) => ({
    id: REQUEST,
    state,
    state_changed_at: '2030-01-01T00:00:00.000Z',
    trade_code: 'TEST_TRADE',
    postal_code: '77406',
    version: 1,
    ...extra,
  });
  await page.route(`${API_ORIGIN}/api/v1/diagnostics/*/analysis-status`, (route) =>
    answer(route, 200, { data: statusBody }),
  );
  await page.route(`${API_ORIGIN}/api/v1/diagnostics/*/result`, (route) =>
    answer(route, 200, { data: resultBody() }),
  );
  await page.route(`${API_ORIGIN}/api/v1/diagnostics/${CASE}`, (route) =>
    answer(route, 200, { data: caseBody }),
  );
  // FIX-FUL-006: the offer and the case's requests, Fulfillment's reads on the case's property
  await page.route(
    `${API_ORIGIN}/api/v1/booking/offer?property_id=${PROPERTY}&diagnostic_case_id=${CASE}`,
    (route) => answer(route, 200, { data: { booking_offer: stub.booking ?? null } }),
  );
  await page.route(
    `${API_ORIGIN}/api/v1/booking/service-requests?property_id=${PROPERTY}&diagnostic_case_id=${CASE}`,
    (route) => answer(route, 200, { data: { service_requests: [] } }),
  );
  await page.route(`${API_ORIGIN}/api/v1/service-requests`, async (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    if (request.method() !== 'POST') return route.continue();
    stub.created.push({
      key: request.headers()['idempotency-key'] ?? '',
      body: request.postDataJSON() as Record<string, unknown>,
    });
    const index = Math.min(stub.created.length - 1, stub.posts.length - 1);
    const next = stub.posts[index] ?? { status: 201, body: undefined };
    if (next.status === 201) {
      // the server stores one request per key, as the real one does
      const key = stub.created[stub.created.length - 1]?.key ?? '';
      if (!stub.store.includes(key)) stub.store.push(key);
      return answer(route, 201, { data: { request: requestBody('CREATED') } });
    }
    return answer(route, next.status, next.body);
  });
  await page.route(`${API_ORIGIN}/api/v1/service-requests/${REQUEST}`, (route) =>
    answer(route, 200, {
      data: requestBody(stub.requestState, {
        // the household's read names the current appointment (FIX-FUL-007 D-6); none here
        property_id: '77777777-7777-4777-8777-777777777777',
        diagnostic_case_id: '88888888-8888-4888-8888-888888888888',
        current_appointment_id: null,
        price: '$99 HOSTILE',
        technician_name: 'HOSTILE NAME',
        html: '<img src=x alt=HOSTILE>',
      }),
    }),
  );
  // FIX-HO-011: the request's work orders (none: the request screen stays the Wave 4 view)
  await page.route(`${API_ORIGIN}/api/v1/service-requests/${REQUEST}/work-orders`, (route) =>
    answer(route, 200, { data: { work_orders: [] } }),
  );
  return stub;
}

const text = (page: Page) => page.locator('main, body').first().innerText();

async function choose(page: Page, count: number): Promise<void> {
  const boxes = page.getByTestId('booking-window');
  for (let i = 0; i < count; i += 1) await boxes.nth(i).check();
}

test('eligible result shows the action, an ineligible one hides it and the book route sends nothing', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const stub = await install(page);
  await page.goto(`/diagnose/result?case=${CASE}`);
  await expect(page.getByTestId('result-page')).toBeVisible();
  await expect(page.getByTestId('booking-entry')).toBeVisible();
  // the sentence "if a visit can be booked" is not said beside the action
  await expect(page.getByTestId('result-booking')).toHaveCount(0);
  await checkAccessibility();

  // a malformed offer is no offer; so is an absent one: never inferred (served malformed on purpose)
  servesMalformedOnPurpose();
  for (const none of [undefined, null, offer({ max_windows: 0 }), offer({ urgency: 'x y' })]) {
    stub.booking = none;
    await page.goto(`/diagnose/result?case=${CASE}`);
    await expect(page.getByTestId('result-page')).toBeVisible();
    await expect(page.getByTestId('result-booking')).toBeVisible();
    await expect(page.getByTestId('booking-entry')).toHaveCount(0);
    await page.goto(`/diagnose/book?case=${CASE}`);
    await expect(page.getByTestId('booking-no-offer')).toBeVisible();
    await expect(page.getByTestId('booking-window')).toHaveCount(0);
  }
  await checkAccessibility();
  expect(stub.created).toHaveLength(0);
});

test('create sends the offered trade and urgency with an idempotency key; a retry after a 503 reuses the key and makes one request', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, {
    posts: [
      { status: 503, body: error('DATABASE_UNAVAILABLE') },
      { status: 201, body: undefined },
    ],
  });
  await page.goto(`/diagnose/result?case=${CASE}`);
  await page.getByTestId('booking-entry').click();
  await expect(page).toHaveURL(new RegExp(`/diagnose/book\\?case=${CASE}$`));
  await expect(page.getByTestId('booking-window')).toHaveCount(3);
  await checkAccessibility();
  // tick out of order, the third refused beyond the limit of two
  await page.getByTestId('booking-window').nth(1).check();
  await page.getByTestId('booking-window').nth(0).check();
  await expect(page.getByTestId('booking-window').nth(2)).toBeDisabled();
  await page.getByTestId('booking-review-button').click();
  // focus follows the step: the review heading takes it
  await expect(page.getByRole('heading', { name: 'Check your request' })).toBeFocused();
  await expect(page.getByTestId('booking-review')).toBeVisible();
  await expect(page.getByTestId('booking-honest')).toContainText('No technician is booked yet');
  // OD-W4-08: the server sends no commitment wording, so none is shown
  await expect(page.getByTestId('booking-notice')).toHaveCount(0);
  await checkAccessibility();
  // nothing was sent by choosing and reviewing
  expect(stub.created).toHaveLength(0);
  await page.getByTestId('booking-send').click();

  await expect(page).toHaveURL(new RegExp(`/diagnose/request\\?request=${REQUEST}$`));
  await expect(page.getByTestId('request-title')).toHaveText('Looking for a technician');
  expect(stub.created).toHaveLength(2);
  const [first, second] = stub.created;
  expect(first?.key).not.toBe('');
  expect(second?.key).toBe(first?.key);
  expect(stub.store).toHaveLength(1);
  expect(first?.body).toEqual({
    property_id: PROPERTY,
    diagnostic_case_id: CASE,
    trade_code: 'TEST_TRADE',
    urgency: 'STANDARD',
    availability_windows: W.slice(0, 2).map(sent),
  });
  await checkAccessibility();
});

test('a send that fails three times and is sent again by the person keeps the same key and a changed selection gets a new one', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const down = { status: 503, body: error('DATABASE_UNAVAILABLE') };
  const stub = await install(page, {
    posts: [down, down, down, down, down, down, { status: 201, body: undefined }],
  });
  await page.goto(`/diagnose/book?case=${CASE}`);
  await choose(page, 1);
  await page.getByTestId('booking-review-button').click();
  await page.getByTestId('booking-send').click();
  await expect(page.locator('[data-state="unavailable"]')).toBeVisible({ timeout: 20_000 });
  expect(stub.created).toHaveLength(3);
  // same windows: the person sends again, the first intent is reused
  await page.getByRole('button', { name: 'Try again' }).click();
  await page.getByTestId('booking-send').click();
  await expect(page.locator('[data-state="unavailable"]')).toBeVisible({ timeout: 20_000 });
  expect(stub.created).toHaveLength(6);
  expect(new Set(stub.created.map((c) => c.key)).size).toBe(1);
  // a changed selection is another submission: a new key, and the one request is made
  await page.getByRole('button', { name: 'Try again' }).click();
  await page.getByTestId('booking-back').click();
  await page.getByTestId('booking-window').nth(1).check();
  await page.getByTestId('booking-review-button').click();
  await page.getByTestId('booking-send').click();
  await expect(page).toHaveURL(new RegExp(`/diagnose/request\\?request=${REQUEST}$`));
  expect(stub.created).toHaveLength(7);
  expect(stub.created[6]?.key).not.toBe(stub.created[0]?.key);
  expect(stub.store).toHaveLength(1);
});

test('a booking whose answer is lost and which is then refused: the page never says that nothing was booked', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const late = { status: 408, body: error('API_REQUEST_TIMEOUT') };
  const stub = await install(page, {
    posts: [late, late, late, { status: 403, body: error('AUTH_FORBIDDEN') }],
  });
  await page.goto(`/diagnose/book?case=${CASE}`);
  await choose(page, 1);
  await page.getByTestId('booking-review-button').click();
  await page.getByTestId('booking-send').click();
  await expect(page.locator('[data-state="timeout"]')).toContainText(
    'It may already have gone through.',
    { timeout: 20_000 },
  );
  await page.getByRole('button', { name: 'Try again' }).click();
  await page.getByTestId('booking-send').click();
  await expect(page.locator('[data-state="key_reused"]')).toContainText(
    'An earlier try may already have gone through.',
  );
  await expect(page.getByText('You cannot make this change')).toHaveCount(0);
  expect(stub.created).toHaveLength(4);
  // a third press is still the same request: the refusal proved nothing of the first one
  stub.posts = [{ status: 201, body: undefined }];
  await page.getByRole('button', { name: 'Try again' }).click();
  await page.getByTestId('booking-send').click();
  await expect(page).toHaveURL(new RegExp(`/diagnose/request\\?request=${REQUEST}$`));
  expect(stub.created).toHaveLength(5);
  expect(new Set(stub.created.map((c) => c.key)).size).toBe(1);
});

test('an open request the server names: it is shown even when its state cannot be read, and another one names it', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const conflict = error('FULFILLMENT_OPEN_REQUEST_EXISTS');
  const stub = await install(page, {
    posts: [
      {
        status: 409,
        body: { error: { ...conflict.error, details: { open_request_ids: [REQUEST] } } },
      },
      { status: 201, body: undefined },
    ],
  });
  await page.goto(`/diagnose/book?case=${CASE}`);
  await choose(page, 1);
  await page.getByTestId('booking-review-button').click();
  await page.route(`${API_ORIGIN}/api/v1/booking/service-requests?*`, (route) =>
    answer(route, 500, error('INTERNAL_UNEXPECTED')),
  );
  await page.getByTestId('booking-send').click();
  const open = page.getByTestId('booking-open-request');
  await expect(open).toContainText('Your request: see the request');
  await expect(open.getByTestId('booking-open-it')).toHaveAttribute(
    'href',
    `/diagnose/request?request=${REQUEST}`,
  );
  expect(await text(page)).not.toMatch(PRICE);
  await checkAccessibility();
  expect(stub.created[0]?.body).not.toHaveProperty('known_request_ids');
  await open.getByTestId('booking-another').click();
  await expect(page).toHaveURL(new RegExp(`/diagnose/request\\?request=${REQUEST}$`));
  expect(stub.created[1]?.body).toMatchObject({ known_request_ids: [REQUEST] });
  expect(stub.created[1]?.key).not.toBe(stub.created[0]?.key);
});

test('an open request the server names: other times can be chosen again, and that alone asks for no second one', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const conflict = error('FULFILLMENT_OPEN_REQUEST_EXISTS');
  const refused = {
    status: 409,
    body: { error: { ...conflict.error, details: { open_request_ids: [REQUEST] } } },
  };
  const stub = await install(page, { posts: [refused, refused, { status: 201, body: undefined }] });
  await page.goto(`/diagnose/book?case=${CASE}`);
  await choose(page, 1);
  await page.getByTestId('booking-review-button').click();
  await page.getByTestId('booking-send').click();
  const open = page.getByTestId('booking-open-request');
  await open.getByRole('button', { name: 'Choose other times' }).click();

  // the form again, with the focus at its start and the times as they were
  await expect(open).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
  const boxes = page.getByTestId('booking-window');
  await expect(boxes.first()).toBeChecked();
  await boxes.first().uncheck();
  await boxes.nth(1).check();
  await page.getByTestId('booking-review-button').click();
  await page.getByTestId('booking-send').click();

  // the person never asked for a second request, so the open one is shown again
  await expect(open).toBeVisible();
  expect(stub.created[1]?.body).not.toHaveProperty('known_request_ids');
  expect(stub.created[1]?.body.availability_windows).not.toEqual(
    stub.created[0]?.body.availability_windows,
  );
  await open.getByTestId('booking-another').click();
  await expect(page).toHaveURL(new RegExp(`/diagnose/request\\?request=${REQUEST}$`));
  expect(stub.created[2]?.body).toMatchObject({ known_request_ids: [REQUEST] });
});

test('a booking that is still being made when it is sent again keeps its key; other times get a new one', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const running = { status: 409, body: error('IDEMPOTENCY_REQUEST_IN_PROGRESS') };
  const stub = await install(page, {
    posts: [
      { status: 500, body: error('INTERNAL_UNEXPECTED') },
      running,
      running,
      running,
      running,
    ],
  });
  await page.goto(`/diagnose/book?case=${CASE}`);
  await choose(page, 1);
  await page.getByTestId('booking-review-button').click();
  await page.getByTestId('booking-send').click();
  await expect(page.locator('[data-state="unexpected"]')).toBeVisible();
  // a slow server: the first send is still running each time the page asks
  for (const sends of [4, 7]) {
    await page.getByRole('button', { name: 'Try again' }).click();
    await page.getByTestId('booking-send').click();
    await expect(page.locator('[data-state="in_progress"]')).toBeVisible({ timeout: 20_000 });
    expect(stub.created).toHaveLength(sends);
  }
  expect(new Set(stub.created.map((c) => c.key)).size).toBe(1);
  stub.posts = [{ status: 201, body: undefined }];
  await page.getByRole('button', { name: 'Try again' }).click();
  await page.getByTestId('booking-back').click();
  await page.getByTestId('booking-window').nth(1).check();
  await page.getByTestId('booking-review-button').click();
  await page.getByTestId('booking-send').click();
  await expect(page).toHaveURL(new RegExp(`/diagnose/request\\?request=${REQUEST}$`));
  expect(stub.created[7]?.key).not.toBe(stub.created[0]?.key);
});

test('a refusal shows the alternative and creates nothing', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, {
    posts: [{ status: 422, body: error('FULFILLMENT_PRECONDITION_NOT_MET') }],
  });
  await page.goto(`/diagnose/book?case=${CASE}`);
  await choose(page, 1);
  await page.getByTestId('booking-review-button').click();
  await page.getByTestId('booking-send').click();
  await expect(page.getByTestId('booking-refused')).toBeVisible();
  await expect(page.getByTestId('booking-refused')).toContainText('Nothing was sent');
  // neutral copy: no reason is asserted; the waitlist is a conditional option only
  await expect(page.getByTestId('booking-refused-text')).toContainText(
    "This request can't be created right now.",
  );
  await expect(page.getByTestId('booking-refused')).not.toContainText(/out of (the |our )?area/i);
  await expect(page.getByTestId('booking-waitlist-option')).toContainText(
    "If Fixora doesn't serve your area yet",
  );
  await expect(page.getByTestId('booking-waitlist')).toHaveAttribute('href', '/waitlist');
  await expect(page.getByRole('heading', { name: 'We could not send this request' })).toBeFocused();
  await checkAccessibility();
  expect(stub.store).toHaveLength(0);

  // unsupported trade: explained, no way to retry the same thing, nothing created
  stub.posts = [{ status: 422, body: error('FULFILLMENT_TRADE_NOT_BOOKABLE') }];
  await page.goto(`/diagnose/book?case=${CASE}`);
  await choose(page, 1);
  await page.getByTestId('booking-review-button').click();
  await page.getByTestId('booking-send').click();
  await expect(page.locator('[data-kind="trade"]')).toBeVisible();
  await expect(page.getByTestId('booking-waitlist')).toHaveCount(0);
  await expect(page.getByTestId('booking-retry')).toHaveCount(0);
  await checkAccessibility();
  expect(stub.store).toHaveLength(0);

  // times that cannot be used: choose again, which reloads the offer
  stub.posts = [{ status: 422, body: error('FULFILLMENT_WINDOWS_INVALID') }];
  await page.goto(`/diagnose/book?case=${CASE}`);
  await choose(page, 1);
  await page.getByTestId('booking-review-button').click();
  await page.getByTestId('booking-send').click();
  await page.getByTestId('booking-choose-again').click();
  await expect(page.getByTestId('booking-choose')).toBeVisible();
  await expect(page.getByTestId('booking-window').first()).not.toBeChecked();
  expect(stub.store).toHaveLength(0);
});

const OUTCOMES: [string, string, string][] = [
  ['MATCHING', 'matching', 'Looking for a technician'],
  ['MANUAL_DISPATCH', 'manual', 'A person is looking at your request'],
  ['UNFULFILLED', 'none', 'No technician is available'],
  ['CANCELLED', 'cancelled', 'This request was cancelled'],
];

for (const [state, outcome, title] of OUTCOMES) {
  test(`outcome ${state} is shown from the server state, with no cancel control and no price`, async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    await install(page, { requestState: state });
    await page.goto(`/diagnose/request?request=${REQUEST}`);
    await expect(page.getByTestId('request-outcome')).toHaveAttribute('data-outcome', outcome);
    await expect(page.getByTestId('request-title')).toHaveText(title);
    await expect(page.getByRole('button', { name: /cancel/i })).toHaveCount(0);
    expect(PRICE.test(await text(page))).toBe(false);
    await checkAccessibility();
  });
}

test('hostile extra fields in the offer and the request never reach the page', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  await install(page, {
    booking: offer({
      price: '$99 HOSTILE',
      html: '<img src=x alt=HOSTILE>',
      allowed_windows: W.map((w) => ({ ...w, quote: 'HOSTILE QUOTE' })),
    }),
  });
  await page.goto(`/diagnose/book?case=${CASE}`);
  await expect(page.getByTestId('booking-window')).toHaveCount(3);
  await choose(page, 1);
  await page.getByTestId('booking-review-button').click();
  await expect(page.getByTestId('booking-review')).toBeVisible();
  expect(await page.content()).not.toMatch(/HOSTILE/);
  await page.goto(`/diagnose/request?request=${REQUEST}`);
  await expect(page.getByTestId('request-outcome')).toBeVisible();
  expect(await page.content()).not.toMatch(/HOSTILE|technician_name/);
  await expect(page.locator('img')).toHaveCount(0);
});

test('no screen of the flow shows a price, an estimate or a payment word', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, {
    posts: [{ status: 422, body: error('FULFILLMENT_BOOKING_POLICY_UNAVAILABLE') }],
  });
  const seen: string[] = [];
  await page.goto(`/diagnose/result?case=${CASE}`);
  await expect(page.getByTestId('booking-entry')).toBeVisible();
  // the booking entry sits inside the result screen: scan that link's own text
  seen.push(await page.getByTestId('booking-entry').innerText());
  await page.goto(`/diagnose/book?case=${CASE}`);
  await expect(page.getByTestId('booking-choose')).toBeVisible();
  seen.push(await text(page));
  await choose(page, 1);
  await page.getByTestId('booking-review-button').click();
  seen.push(await text(page));
  await page.getByTestId('booking-send').click();
  await expect(page.getByTestId('booking-refused')).toBeVisible();
  seen.push(await text(page));
  for (const state of [
    'MATCHING',
    'MANUAL_DISPATCH',
    'UNFULFILLED',
    'CANCELLED',
    'ASSIGNED',
    'ODD',
  ]) {
    stub.requestState = state;
    await page.goto(`/diagnose/request?request=${REQUEST}`);
    await expect(page.getByTestId('request-outcome')).toBeVisible();
    seen.push(await text(page));
  }
  for (const page_ of seen) {
    expect(PRICE.test(page_), page_).toBe(false);
  }
});
