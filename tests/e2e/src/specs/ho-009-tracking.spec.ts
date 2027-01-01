import type { Page, Route } from '@playwright/test';

import {
  API_ORIGIN,
  WEB_ORIGIN,
  checkMockedAnswer,
  expect,
  servesMalformedOnPurpose,
  takeContractViolations,
  test,
} from '../harness/index.js';
import { largeTextProblems } from '../harness/large-text.js';

/**
 * FIX-HO-009 against a STUBBED API origin for the service-request and appointment routes (the real
 * server does not send an appointment id on a request, any technician field or an allowance: plan
 * hand-offs H-1 to H-3). The session is the real fixture sign-in. The stub plays the server: it is
 * the only truth, and a page that is reloaded shows what the stub holds. axe runs on every main state.
 */
test.describe.configure({ timeout: 60_000 });
// the windows are formatted in the browser's zone: pin it so the day names below hold
test.use({ timezoneId: 'UTC' });

const REQUEST = '33333333-3333-4333-8333-333333333333';
const APPT = '44444444-4444-4444-8444-444444444444';
const APPT2 = '55555555-5555-4555-8555-555555555555';
const WORK_ORDER = '99999999-9999-4999-8999-999999999999';
const OTHER_REQUEST = '66666666-6666-4666-8666-666666666666';
const W = [1, 2, 3].map((day) => ({
  starts_at: `2030-03-0${String(day)}T15:00:00.000Z`,
  ends_at: `2030-03-0${String(day)}T17:00:00.000Z`,
}));
const CORS = {
  'access-control-allow-origin': WEB_ORIGIN,
  'access-control-expose-headers': 'x-correlation-id,idempotency-replayed',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'GET,POST,OPTIONS',
};
const PRICE =
  /\$|\bprice|\bcost|\bestimate|\bquote|\bpay(ment|ing)?\b|\bfee\b|\bcharge|\bdeposit|\bfree\b|\bbill|\binvoice|\brefund/i;
/** G-HO-009-1: the one sentence about money the screen may say, word for word. */
const CANCEL_FREE =
  'You can cancel until your technician is on the way, and you are not charged for it.';
/**
 * FIX-FUL-007 review m4: a homeowner read always carries `allowed_actions` in the contract's shape.
 * `ALLOWED` lists replacement windows the contract permits but the real server does not send today
 * (OD-FUL-007-01: always empty, proven unmocked by tech-007): this spec keeps them to cover the
 * client's reschedule form for the day the server lists windows. `NONE` is what is sent with nothing
 * allowed.
 */
const NONE = { reschedule: { windows: [] }, cancel: { reason_codes: [] } };
const ALLOWED = {
  reschedule: { windows: [W[1], W[2]] },
  cancel: { reason_codes: ['NO_LONGER_NEEDED', 'SCHEDULING_CONFLICT'] },
};
const error = (code: string) => ({
  error: { code, message: 'MESSAGE WITH limit', retryable: false, details: {} },
});

interface Posted {
  readonly path: string;
  readonly key: string;
  readonly body: Record<string, unknown>;
}
interface Stub {
  requestState: string;
  /** The server says that Fixora closed the request. */
  closedByStaff?: { reason_code: string | null };
  /** The server says that the times are over and no visit can be set. */
  timesPassed?: true;
  /** The id of the question staff asked, while it is open (G-ID-009-4). */
  question?: string | undefined;
  /** What the server does with an answer to it; without one it takes the answer. */
  questionAnswer?: (route: Route) => Promise<void>;
  /** The reasons the server lists for cancelling the whole request (G-FUL-002-1 step 1b). */
  requestCancel: readonly string[];
  /** FIX-FUL-007 D-6: the appointment the request names as current (the card's only source). */
  current: string | null;
  /** The request's work order, by its state; without one the server lists none. */
  workState?: string;
  /** More than one work order, oldest first; then `workState` is not read. */
  workStates?: readonly string[];
  /** What the server says of the start of each of them, in the same order; without it, as an older server. */
  workStarts?: readonly ('NOT_STARTED' | 'STARTED' | 'NOT_KNOWN')[];
  /** Set: reading the work orders fails with this status while it stays so. */
  workDown?: 403 | 503;
  /** While set, the read of the work orders waits for it. */
  workHold?: Promise<void>;
  /** How often the work orders were read. */
  workReads?: number;
  /** Set: reading this appointment fails while it stays so. */
  unreadable?: string;
  /** How it fails; 503 when not set. */
  unreadableStatus?: 403 | 404 | 503;
  /** Set: reading the request itself fails with 503 while it stays so. */
  requestDown?: boolean;
  /** The appointments the server holds, by id. */
  appointments: Record<string, Record<string, unknown>>;
  /** One answer per POST, in order; the last repeats. `undefined` body means success. */
  posts: {
    status: number;
    body?: unknown;
    /** What the server holds from this answer on: a refusal is never given in a state that would accept. */
    meanwhile?: Partial<
      Pick<Stub, 'requestState' | 'requestCancel' | 'current' | 'appointments' | 'requestDown'>
    >;
  }[];
  /** While set, a POST waits for it (so the pending state can be observed). */
  hold?: Promise<void>;
  readonly posted: Posted[];
  /** Changes the server applied, one per distinct key. */
  readonly applied: string[];
  /** The stored answer of each key: a known key gets it again and nothing is run. */
  readonly answers: Record<string, unknown>;
}

const appointment = (over: Record<string, unknown> = {}) => ({
  id: APPT,
  service_request_id: REQUEST,
  state: 'SCHEDULED',
  window_starts_at: W[0]?.starts_at,
  window_ends_at: W[0]?.ends_at,
  version: 1,
  allowed_actions: NONE,
  ...over,
});

/**
 * FIX-FUL-007 review m4: the fields this spec serves on purpose although no route sends them (to prove
 * the client's allowlist); everything else a mock serves is held to the contract.
 */
const DELIBERATE: readonly string[] = [
  'technician_name',
  'technician',
  'eta',
  'position',
  'price',
  'html',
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

function apply(stub: Stub, path: string, key: string, body: Record<string, unknown>): void {
  stub.applied.push(key);
  if (path === 'reschedule') {
    stub.current = APPT2;
    stub.appointments[APPT] = appointment({ state: 'RESCHEDULED' });
    stub.appointments[APPT2] = appointment({
      id: APPT2,
      window_starts_at: body.starts_at,
      window_ends_at: body.ends_at,
      allowed_actions: { reschedule: { windows: [] }, cancel: ALLOWED.cancel },
    });
  } else {
    stub.appointments[APPT] = appointment({ state: 'CANCELLED' });
  }
  // a command's answer is the plain appointment: no allowance (the page reads it again)
  stub.answers[key] = Object.fromEntries(
    Object.entries(stub.appointments[path === 'reschedule' ? APPT2 : APPT] ?? {}).filter(
      ([name]) => name !== 'allowed_actions',
    ),
  );
}

/** The server takes the answer, or had it already: the request as it stands, whatever became of it. */
async function acceptAnswer(stub: Stub, route: Route): Promise<void> {
  stub.question = undefined;
  await answer(route, 200, {
    data: {
      request: {
        id: REQUEST,
        state: stub.requestState,
        state_changed_at: '2030-01-01T00:00:00.000Z',
        trade_code: 'TEST_TRADE',
        postal_code: '77406',
        version: 2,
      },
    },
  });
}

async function install(page: Page, over: Partial<Stub> = {}): Promise<Stub> {
  const stub: Stub = {
    requestState: 'SCHEDULED',
    requestCancel: [],
    current: APPT,
    appointments: { [APPT]: appointment({ allowed_actions: ALLOWED }) },
    posts: [{ status: 200 }],
    posted: [],
    applied: [],
    answers: {},
    ...over,
  };
  await page.route(`${API_ORIGIN}/api/v1/service-requests/${REQUEST}`, (route) => {
    if (stub.requestDown === true) return answer(route, 503, error('INTERNAL_UNEXPECTED'));
    return answer(route, 200, {
      data: {
        id: REQUEST,
        state: stub.requestState,
        state_changed_at: '2030-01-01T00:00:00.000Z',
        trade_code: 'TEST_TRADE',
        postal_code: '77406',
        version: 1,
        property_id: '77777777-7777-4777-8777-777777777777',
        diagnostic_case_id: '88888888-8888-4888-8888-888888888888',
        current_appointment_id: stub.current,
        allowed_actions: { cancel: { reason_codes: stub.requestCancel } },
        ...(stub.closedByStaff === undefined ? {} : { closed_by_staff: stub.closedByStaff }),
        ...(stub.timesPassed === undefined ? {} : { times_passed: true }),
        ...(stub.question === undefined
          ? {}
          : { question: { question_id: stub.question, asked_at: '2030-01-01T00:00:00.000Z' } }),
        price: '$99 HOSTILE',
        technician_name: 'HOSTILE NAME',
      },
    });
  });
  await page.route(
    `${API_ORIGIN}/api/v1/service-requests/${REQUEST}/homeowner-question/answer`,
    async (route) => {
      const request = route.request();
      if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
      stub.posted.push({
        path: 'answer-question',
        key: request.headers()['idempotency-key'] ?? '',
        body: request.postDataJSON() as Record<string, unknown>,
      });
      if (stub.questionAnswer !== undefined) return stub.questionAnswer(route);
      return acceptAnswer(stub, route);
    },
  );
  await page.route(`${API_ORIGIN}/api/v1/service-requests/${REQUEST}/cancel`, async (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    const key = request.headers()['idempotency-key'] ?? '';
    stub.posted.push({
      path: 'cancel-request',
      key,
      body: request.postDataJSON() as Record<string, unknown>,
    });
    const next = stub.posts[Math.min(stub.posted.length - 1, stub.posts.length - 1)] ?? {
      status: 200,
    };
    Object.assign(stub, next.meanwhile);
    if (next.status !== 200) return answer(route, next.status, next.body);
    if (!stub.applied.includes(key)) stub.applied.push(key);
    stub.requestState = 'CANCELLED';
    stub.requestCancel = [];
    delete stub.timesPassed;
    return answer(route, 200, {
      data: {
        request: {
          id: REQUEST,
          state: 'CANCELLED',
          state_changed_at: '2030-01-01T00:00:00.000Z',
          trade_code: 'TEST_TRADE',
          postal_code: '77406',
          version: 2,
        },
      },
    });
  });
  // FIX-HO-011: the request's work orders (none: the request screen stays the Wave 4 view)
  await page.route(
    `${API_ORIGIN}/api/v1/service-requests/${REQUEST}/work-orders`,
    async (route) => {
      stub.workReads = (stub.workReads ?? 0) + 1;
      await stub.workHold;
      if (stub.workDown !== undefined)
        return answer(
          route,
          stub.workDown,
          error(stub.workDown === 403 ? 'AUTH_FORBIDDEN' : 'INTERNAL_UNEXPECTED'),
        );
      return answer(route, 200, {
        data: {
          work_orders: (
            stub.workStates ?? (stub.workState === undefined ? [] : [stub.workState])
          ).map((state, i) => ({
            id: i === 0 ? WORK_ORDER : `99999999-9999-4999-8999-99999999999${String(i)}`,
            service_request_id: REQUEST,
            state,
            state_changed_at: '2030-01-01T00:00:00.000Z',
            version: 1,
            ...(stub.workStarts === undefined ? {} : { work_start: stub.workStarts[i] }),
          })),
        },
      });
    },
  );
  await page.route(`${API_ORIGIN}/api/v1/appointments/*`, (route) => {
    const id = route.request().url().split('/').pop() ?? '';
    const held = stub.appointments[id];
    if (held === undefined) return answer(route, 403, error('AUTH_FORBIDDEN'));
    if (stub.unreadable === id) {
      const status = stub.unreadableStatus ?? 503;
      const code = { 403: 'AUTH_FORBIDDEN', 404: 'RESOURCE_NOT_FOUND', 503: 'INTERNAL_UNEXPECTED' };
      return answer(route, status, error(code[status]));
    }
    return answer(route, 200, {
      data: {
        ...held,
        technician_name: 'HOSTILE NAME',
        technician: { display_name: 'HOSTILE PERSON', phone: '555-HOSTILE' },
        eta: 'HOSTILE ETA',
        position: { lat: 1, lng: 2 },
        price: '$99 HOSTILE',
        html: '<img src=x alt=HOSTILE>',
      },
    });
  });
  await page.route(`${API_ORIGIN}/api/v1/appointments/*/*`, async (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    if (request.method() !== 'POST') return route.continue();
    const path = request.url().split('/').pop() ?? '';
    const key = request.headers()['idempotency-key'] ?? '';
    const body = request.postDataJSON() as Record<string, unknown>;
    stub.posted.push({ path, key, body });
    if (stub.hold !== undefined) await stub.hold;
    const next = stub.posts[Math.min(stub.posted.length - 1, stub.posts.length - 1)] ?? {
      status: 200,
    };
    if (next.status !== 200) return answer(route, next.status, next.body);
    // the server applies one change per key, as the real one does; a known key gets the stored answer
    if (stub.answers[key] === undefined) apply(stub, path, key, body);
    return answer(route, 200, { data: { appointment: stub.answers[key] } });
  });
  return stub;
}

const text = (page: Page) => page.locator('main, body').first().innerText();
// FIX-FUL-007 D-9: the card is found from the request's current appointment, never from the address
const open = (page: Page) => page.goto(`/diagnose/request?request=${REQUEST}`);

/** With both offered, the page's one "Cancel" asks which: this goes the way a person goes. */
async function chooseCancel(page: Page, what: 'visit' | 'request'): Promise<void> {
  await page.getByTestId('cancel-ask').click();
  await expect(page.locator('#cancel-request-heading')).toHaveText('What do you want to cancel?');
  await expect(page.locator('#cancel-request-heading')).toBeFocused();
  await page.getByTestId(what === 'visit' ? 'cancel-open' : 'cancel-request-open').click();
}

const STATES: [string, string, string][] = [
  ['CREATED', 'matching', 'Looking for a technician'],
  ['MATCHING', 'matching', 'Looking for a technician'],
  ['OFFERING', 'matching', 'Looking for a technician'],
  ['MANUAL_DISPATCH', 'manual', 'A person is looking at your request'],
  ['ASSIGNED', 'assigned', 'A technician is assigned'],
  ['SCHEDULED', 'scheduled', 'Your appointment is scheduled'],
  ['UNFULFILLED', 'none', 'No technician is available'],
  ['CANCELLED', 'cancelled', 'This request was cancelled'],
  ['SOMETHING_NEW', 'neutral', 'We could not show this request'],
];

for (const [state, outcome, title] of STATES) {
  test(`request state ${state} renders from the server and survives a reload`, async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    await install(page, { requestState: state, current: null });
    await open(page);
    await expect(page.getByTestId('request-outcome')).toHaveAttribute('data-outcome', outcome);
    await expect(page.getByTestId('request-title')).toHaveText(title);
    await checkAccessibility();
    await page.reload();
    await expect(page.getByTestId('request-outcome')).toHaveAttribute('data-outcome', outcome);
    await expect(page.getByTestId('request-title')).toHaveText(title);
    // an honest manual state, never a promise
    if (outcome === 'manual')
      await expect(page.getByTestId('request-text')).toContainText(
        'waiting for a person at Fixora',
      );
    // the request names no current appointment: no appointment is asked for or shown
    await expect(page.getByTestId('appointment')).toHaveCount(0);
  });
}

test('a request Fixora closed says so and why, and offers nothing more to do', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, {
    requestState: 'CANCELLED',
    current: null,
    closedByStaff: { reason_code: 'HOMEOWNER_NOT_REACHED' },
  });
  await open(page);
  await expect(page.getByTestId('request-title')).toHaveText('Fixora closed this request');
  await expect(page.getByTestId('request-text')).toContainText(
    'We tried to reach you and could not',
  );
  await checkAccessibility();
  stub.closedByStaff = { reason_code: null };
  await page.reload();
  await expect(page.getByTestId('request-text')).toContainText('A person at Fixora closed it.');
  await expect(page.getByTestId('request-text')).not.toContainText('reach you');
});

test('an assigned request says no visit time is set, links to the calendar, and shows the time once the server has one', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, { requestState: 'ASSIGNED', current: null });
  await open(page);
  const none = page.getByTestId('request-no-visit');
  await expect(none).toContainText('No visit time is set for this request yet.');
  await expect(none.getByRole('link', { name: 'Open your calendar' })).toHaveAttribute(
    'href',
    '/calendar',
  );
  await expect(page.getByTestId('appointment')).toHaveCount(0);
  await checkAccessibility();
  // the technician sets the visit while the page is open: coming back to it reads the server again
  stub.requestState = 'SCHEDULED';
  stub.current = APPT;
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByTestId('request-title')).toHaveText('Your appointment is scheduled');
  await expect(page.getByTestId('request-trade')).toHaveText('Service: Test trade');
  await expect(page.getByTestId('appointment-window')).toContainText('Friday, March 1');
  await expect(none).toHaveCount(0);
  // a visit the server names is shown whatever the request's own state says, and never denied above it
  stub.requestState = 'ASSIGNED';
  await page.reload();
  await expect(page.getByTestId('request-outcome')).toHaveAttribute('data-outcome', 'assigned');
  await expect(page.getByTestId('appointment-window')).toContainText('Friday, March 1');
  await expect(none).toHaveCount(0);
});

for (const visit of ['none', 'cancelled'] as const) {
  test(`the times of a job with a technician are over, visit ${visit}: the page says so, and the person can cancel and start again`, async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    const stub = await install(page, {
      requestState: visit === 'none' ? 'ASSIGNED' : 'SCHEDULED',
      current: visit === 'none' ? null : APPT,
      appointments: { [APPT]: appointment({ state: 'CANCELLED' }) },
      requestCancel: ['OTHER'],
      timesPassed: true,
    });
    await open(page);
    const passed = page.getByTestId('request-times-passed');
    await expect(page.getByTestId('request-title')).toHaveText(
      visit === 'none' ? 'A technician is assigned' : 'No visit is planned now',
    );
    await expect(passed).toContainText(
      'The times you gave us have passed, and no visit is booked. To give new times, cancel this request and send a new one.',
    );
    await expect(passed).toContainText('you are not charged for it');
    await expect(passed.getByRole('link', { name: 'Open your result' })).toHaveAttribute(
      'href',
      '/diagnose/result?case=88888888-8888-4888-8888-888888888888',
    );
    // no word that promises a visit time, no list of what usually follows, and it is said once
    await expect(page.getByTestId('request-no-visit')).toHaveCount(0);
    await expect(page.getByTestId('request-steps')).toHaveCount(0);
    const words = await text(page);
    expect(words).not.toMatch(/Once it is, you will see it here|If a new time is set/);
    expect(words.match(/ passed\b/g)).toHaveLength(1);
    await checkAccessibility();
    // the way out it names is on the page and works
    await page.getByTestId('cancel-request-open').click();
    await page.getByLabel('Another reason').check();
    await page.getByTestId('cancel-send').click();
    await expect(page.getByTestId('request-title')).toHaveText('This request was cancelled');
    await expect(passed).toHaveCount(0);
    expect(stub.posted.map(({ path }) => path)).toEqual(['cancel-request']);
  });
}

test('the times of a request that waits for a person are over: the page says so, and the person can cancel and start again', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, {
    requestState: 'MANUAL_DISPATCH',
    current: null,
    requestCancel: ['OTHER'],
    timesPassed: true,
  });
  await open(page);
  const passed = page.getByTestId('request-times-passed');
  await expect(page.getByTestId('request-title')).toHaveText('A person is looking at your request');
  await expect(page.getByTestId('request-text')).toHaveText(
    'It is waiting for a person at Fixora.',
  );
  await expect(passed).toContainText('cancel this request and send a new one');
  await expect(passed).not.toContainText(/technician|charged/);
  await checkAccessibility();
  await page.reload();
  await expect(passed.getByRole('link', { name: 'Open your result' })).toBeVisible();
  await page.getByTestId('cancel-request-open').click();
  await page.getByLabel('Another reason').check();
  await page.getByTestId('cancel-send').click();
  await expect(page.getByTestId('request-title')).toHaveText('This request was cancelled');
  await expect(passed).toHaveCount(0);
  expect(stub.posted.map(({ path }) => path)).toEqual(['cancel-request']);
});

const WAITS_OVER = {
  requestState: 'MANUAL_DISPATCH',
  current: null,
  requestCancel: ['OTHER'],
  timesPassed: true,
} as const;
const EARLIER_TEXT =
  'It is waiting for a person at Fixora. No technician is booked yet and no appointment time is confirmed.';

for (const [name, over] of [
  // the server offers no cancelling then
  ['has started', { workState: 'IN_PROGRESS', requestCancel: [] }],
  ['is completed', { workState: 'COMPLETED', requestCancel: [] }],
  ['was cancelled, so it may have started', { workState: 'CANCELLED' }],
  [
    'was cancelled after its start',
    { workState: 'CANCELLED', workStarts: ['STARTED'], requestCancel: [] },
  ],
  [
    'was cancelled long ago',
    { workState: 'CANCELLED', workStarts: ['NOT_KNOWN'], requestCancel: [] },
  ],
  ['cannot be read', { workDown: 503 }],
  ['may not be read', { workDown: 403 }],
] as const) {
  test(`the times of a request that waits for a person are over and its work ${name}: nobody is told to cancel and start again`, async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const stub = await install(page, { ...WAITS_OVER, ...over, question: QUESTION });
    await open(page);
    // the question stands wherever the note does not
    await expect(page.getByTestId('keep-looking')).toBeVisible();
    await expect.poll(() => stub.workReads).toBe(1);
    // the answer has arrived
    await page.waitForLoadState('networkidle');
    await expect(page.getByTestId('request-text')).toHaveText(EARLIER_TEXT);
    await expect(page.getByTestId('request-times-passed')).toHaveCount(0);
    expect(await text(page)).not.toContain('send a new one');
  });
}

test('the times of a request that waits for a person are over: the note waits for the read of the work, and then stands in place of the question and its thank-you', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  let read = (): void => undefined;
  const workHold = new Promise<void>((resolve) => {
    read = resolve;
  });
  const stub = await install(page, {
    ...WAITS_OVER,
    workState: 'ARRIVED',
    workHold,
    question: QUESTION,
  });
  await open(page);
  const passed = page.getByTestId('request-times-passed');
  const question = page.getByTestId('keep-looking');
  await expect(page.getByTestId('request-text')).toHaveText(EARLIER_TEXT);
  await expect(question).toBeVisible();
  await expect(passed).toHaveCount(0);
  // answered before the page knew: the thank-you would be untrue beside the note
  await page.getByTestId('keep-looking-yes').click();
  await expect(question).toHaveAttribute('data-step', 'thanks');
  read();
  await expect(passed).toContainText('cancel this request and send a new one');
  await expect(question).toHaveCount(0);
  await expect(page.locator('#request-heading')).toBeFocused();
  expect(await text(page)).not.toContain('go on looking');
  // one read for the note and for the way to the payment page
  expect(stub.workReads).toBe(1);
  // asked again: still no question, and the way on is there
  stub.question = QUESTION;
  await page.reload();
  await expect(passed).toBeVisible();
  await expect(question).toHaveCount(0);
  await expect(page.getByTestId('keep-looking-status')).toHaveText('');
  await expect(page.getByTestId('cancel-request-open')).toBeVisible();
  await checkAccessibility();
});

for (const visit of ['none', 'cancelled'] as const) {
  for (const [name, work] of [
    ['was cancelled for a second technician', { workStates: ['CANCELLED', 'CREATED'] }],
    [
      'was started by the first technician',
      {
        workStates: ['CANCELLED', 'CREATED'],
        workStarts: ['STARTED', 'NOT_STARTED'],
        requestCancel: [],
      },
    ],
    ['is in progress', { workState: 'IN_PROGRESS', requestCancel: [] }],
    ['cannot be read', { workDown: 503 }],
  ] as const) {
    if (visit === 'cancelled' && name === 'is in progress') continue;
    test(`the times of a job are over, visit ${visit}, and its work ${name}: no charge is ruled out and nobody is told to start again`, async ({
      page,
      signInAs,
    }) => {
      await signInAs('homeowner');
      const stub = await install(page, {
        requestState: visit === 'none' ? 'ASSIGNED' : 'SCHEDULED',
        current: visit === 'none' ? null : APPT,
        appointments: { [APPT]: appointment({ state: 'CANCELLED' }) },
        requestCancel: ['OTHER'],
        timesPassed: true,
        ...work,
      });
      await open(page);
      await expect.poll(() => stub.workReads).toBe(1);
      await page.waitForLoadState('networkidle');
      const passed = page.getByTestId('request-times-passed');
      await expect(passed).toContainText('have passed, and no visit is booked.');
      await expect(passed).toContainText('Your request is still open.');
      await expect(passed).not.toContainText(/charged|send a new one/);
      await expect(passed.getByRole('link', { name: 'Open your result' })).toHaveCount(0);
      if ('requestCancel' in work) {
        await expect(page.getByTestId('cancel-none')).toHaveAttribute('data-kind', 'work_began');
        await expect(page.getByTestId('cancel-request-open')).toHaveCount(0);
      } else await expect(page.getByTestId('cancel-request-open')).toBeVisible();
    });
  }
}

for (const [requestState, current] of [
  ['ASSIGNED', null],
  ['SCHEDULED', APPT],
  ['MANUAL_DISPATCH', null],
] as const)
  test(`the times of a job in ${requestState} are over, the first technician never started: with a cancelled work order too the page says how to start again`, async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    await install(page, {
      requestState,
      current,
      appointments: { [APPT]: appointment({ state: 'CANCELLED' }) },
      requestCancel: ['OTHER'],
      timesPassed: true,
      workStates: ['CANCELLED', 'CREATED'],
      workStarts: ['NOT_STARTED', 'NOT_STARTED'],
    });
    await open(page);
    const passed = page.getByTestId('request-times-passed');
    await expect(passed).toContainText('cancel this request and send a new one');
    await expect(passed.getByRole('link', { name: 'Open your result' })).toBeVisible();
    if (requestState === 'MANUAL_DISPATCH') await expect(passed).not.toContainText('charged');
    else await expect(passed).toContainText('you are not charged for it');
  });

test('times that are over, for a member who cannot cancel: who can is named, and no charge is spoken of', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  await install(page, { requestState: 'ASSIGNED', current: null, timesPassed: true });
  await open(page);
  const passed = page.getByTestId('request-times-passed');
  await expect(passed).toContainText('The person who made the request can cancel it');
  await expect(passed).not.toContainText('charged');
  await expect(passed.getByRole('link')).toHaveCount(0);
});

test('an assigned request whose visit cannot be read never says that no visit time is set', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  // a malformed id is served on purpose below
  servesMalformedOnPurpose();
  // the server names a visit and then refuses to show it
  const stub = await install(page, { requestState: 'ASSIGNED', appointments: {} });
  await open(page);
  await expect(page.getByTestId('request-title')).toHaveText('A technician is assigned');
  await expect(page.locator('[data-state="forbidden"]')).toBeVisible();
  await expect(page.getByTestId('request-no-visit')).toHaveCount(0);
  expect(await text(page)).not.toMatch(/no visit time/i);
  // nor does an id this app cannot read
  stub.current = 'not-an-id';
  await page.reload();
  await expect(page.getByTestId('request-title')).toHaveText('A technician is assigned');
  await expect(page.getByTestId('request-no-visit')).toHaveCount(0);
  stub.current = APPT;
  // read again once the server answers, the visit is there
  stub.appointments[APPT] = appointment();
  await page.reload();
  await expect(page.getByTestId('appointment-window')).toContainText('Friday, March 1');
  await expect(page.getByTestId('request-no-visit')).toHaveCount(0);
});

test('the appointment shows the server window and survives a reload; hostile fields never reach the page; no technician card, ETA or position', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  await install(page);
  await open(page);
  await expect(page.getByTestId('appointment')).toHaveAttribute('data-outcome', 'scheduled');
  await expect(page.getByTestId('appointment-window')).toContainText('Friday, March 1');
  await expect(page.getByTestId('technician-card')).toHaveCount(0);
  await checkAccessibility();
  await page.reload();
  await expect(page.getByTestId('appointment-window')).toContainText('Friday, March 1');
  const html = await page.content();
  expect(html).not.toMatch(/HOSTILE|technician_name|555-/);
  await expect(page.locator('img')).toHaveCount(0);
  expect(await text(page)).not.toMatch(/\bETA\b|on the way|arrives?\b/i);
});

test('an appointment of another request, a malformed id and an unknown one never show a window; an address parameter is ignored', async ({
  page,
  signInAs,
}) => {
  // a malformed current appointment id is served on purpose: the page must ignore it
  servesMalformedOnPurpose();
  await signInAs('homeowner');
  const stub = await install(page, {
    appointments: { [APPT]: appointment({ service_request_id: OTHER_REQUEST }) },
  });
  await open(page);
  await expect(page.getByTestId('appointment')).toHaveAttribute('data-outcome', 'neutral');
  await expect(page.getByTestId('appointment-window')).toHaveCount(0);
  stub.current = 'not-an-id';
  await open(page);
  await expect(page.getByTestId('request-outcome')).toBeVisible();
  await expect(page.getByTestId('appointment')).toHaveCount(0);
  stub.current = APPT2;
  await open(page);
  await expect(page.getByTestId('appointment')).toHaveCount(0);
  await expect(page.locator('[data-state]')).toBeVisible();
  // FIX-FUL-007 D-9: an appointment id in the address is not read; the request's current one is
  stub.current = APPT;
  stub.appointments[APPT] = appointment({ allowed_actions: ALLOWED });
  await page.goto(`/diagnose/request?request=${REQUEST}&appointment=${APPT2}`);
  await expect(page.getByTestId('appointment')).toHaveAttribute('data-outcome', 'scheduled');
  await expect(page.getByTestId('appointment-window')).toContainText('Friday, March 1');
});

test('reschedule and cancel are hidden unless the server lists them and the appointment can change', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  // a malformed allowance is served on purpose below: the page must list nothing from it
  servesMalformedOnPurpose();
  await signInAs('homeowner');
  const stub = await install(page, {
    appointments: { [APPT]: appointment() },
  });
  await open(page);
  await expect(page.getByTestId('appointment')).toBeVisible();
  await expect(page.getByTestId('reschedule-open')).toHaveCount(0);
  await expect(page.getByTestId('cancel-open')).toHaveCount(0);
  await checkAccessibility();
  // one action alone
  stub.appointments[APPT] = appointment({
    allowed_actions: { reschedule: { windows: [] }, cancel: ALLOWED.cancel },
  });
  await open(page);
  await expect(page.getByTestId('cancel-open')).toBeVisible();
  await expect(page.getByTestId('reschedule-open')).toHaveCount(0);
  // listed by a server that says the appointment is not in a state to change: still hidden
  for (const state of [
    'UNSCHEDULED',
    'EN_ROUTE',
    'ARRIVED',
    'CANCELLED',
    'RESCHEDULED',
    'NO_SHOW',
    'ODD',
  ]) {
    stub.appointments[APPT] = appointment({ state, allowed_actions: ALLOWED });
    await open(page);
    await expect(page.getByTestId('appointment')).toBeVisible();
    await expect(page.getByTestId('reschedule-open'), state).toHaveCount(0);
    await expect(page.getByTestId('cancel-open'), state).toHaveCount(0);
  }
  // a malformed allowance lists nothing
  stub.appointments[APPT] = appointment({
    allowed_actions: {
      reschedule: { windows: [{ starts_at: 'x' }] },
      cancel: { reason_codes: ['bad code'] },
    },
  });
  await open(page);
  await expect(page.getByTestId('appointment')).toBeVisible();
  await expect(page.getByTestId('reschedule-open')).toHaveCount(0);
  await expect(page.getByTestId('cancel-open')).toHaveCount(0);
  expect(stub.posted).toHaveLength(0);
});

test('a reschedule is pending until the server answers, then reads the replacement from the server and survives a reload', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  let release: () => void = () => undefined;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const stub = await install(page, { hold });
  await open(page);
  await page.getByTestId('reschedule-open').click();
  await expect(page.getByRole('heading', { name: 'Your appointment', exact: true })).toBeFocused();
  await expect(page.getByTestId('reschedule-window')).toHaveCount(2);
  await checkAccessibility();
  await page.getByTestId('reschedule-window').nth(1).check();
  await page.getByTestId('reschedule-send').click();
  await expect(page.getByTestId('appointment-status')).toHaveText(
    'Sending your change. Please wait.',
  );
  // pending: nothing is confirmed and the old window still shows
  await expect(page.getByTestId('appointment-window')).toContainText('Friday, March 1');
  await expect(page.getByTestId('appointment-status')).not.toContainText('confirmed');
  expect(stub.applied).toHaveLength(0);
  release();
  // FIX-FUL-007 D-9: the request names the replacement; the address does not change
  await expect(page.getByTestId('appointment-status')).toHaveText('Fixora confirmed the new time.');
  await expect(page.getByTestId('appointment-window')).toContainText('Sunday, March 3');
  expect(page.url()).not.toContain('appointment=');
  await expect(page.getByTestId('appointment-window')).toContainText('Sunday, March 3');
  expect(stub.posted).toHaveLength(1);
  expect(stub.posted[0]?.path).toBe('reschedule');
  expect(stub.posted[0]?.key).not.toBe('');
  expect(stub.posted[0]?.body).toEqual({ starts_at: W[2]?.starts_at, ends_at: W[2]?.ends_at });
  await checkAccessibility();
  await page.reload();
  await expect(page.getByTestId('appointment-window')).toContainText('Sunday, March 3');
  // the replacement carries its own allowance: cancel only
  await expect(page.getByTestId('reschedule-open')).toHaveCount(0);
  await expect(page.getByTestId('cancel-open')).toBeVisible();
});

test('a retry after a 503 reuses the key and the server applies the change once', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, {
    posts: [{ status: 503, body: error('DATABASE_UNAVAILABLE') }, { status: 200 }],
  });
  await open(page);
  await page.getByTestId('reschedule-open').click();
  await page.getByTestId('reschedule-window').first().check();
  await page.getByTestId('reschedule-send').click();
  await expect(page.getByTestId('appointment-status')).toHaveText('Fixora confirmed the new time.');
  expect(stub.posted).toHaveLength(2);
  expect(stub.posted[1]?.key).toBe(stub.posted[0]?.key);
  expect(stub.applied).toHaveLength(1);
});

/** Loses the answers to every send until `restore`: the server carries the change out each time. */
async function loseAnswers(page: Page, stub: Stub, command: 'reschedule' | 'cancel') {
  const lost: Posted[] = [];
  const url = `${API_ORIGIN}/api/v1/appointments/*/${command}`;
  await page.route(url, async (route) => {
    const request = route.request();
    if (request.method() !== 'POST') return route.fallback();
    const body = request.postDataJSON() as Record<string, unknown>;
    const key = request.headers()['idempotency-key'] ?? '';
    lost.push({ path: command, key, body });
    if (!stub.applied.includes(key)) apply(stub, command, key, body);
    return route.abort('connectionreset');
  });
  return { lost, restore: () => page.unroute(url) };
}
/** Someone else moves the visit on: the shown one is replaced by another at `window`. */
function moveOn(stub: Stub, window: (typeof W)[number] | undefined): void {
  const id = '77777777-7777-4777-8777-777777777777';
  if (stub.current !== null)
    stub.appointments[stub.current] = appointment({ state: 'RESCHEDULED' });
  stub.current = id;
  stub.appointments[id] = appointment({
    id,
    window_starts_at: window?.starts_at,
    window_ends_at: window?.ends_at,
    allowed_actions: ALLOWED,
  });
}
const TIME_CHANGED = 'The time of this visit has changed. The time shown here is the current one.';

test('a stored answer to a reschedule never confirms a time the visit no longer has', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  // the page has asked, the server made the change, and the visit moved on before the answer is read
  let release: () => void = () => undefined;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const stub = await install(page, { hold });
  await open(page);
  await page.getByTestId('reschedule-open').click();
  await page.getByTestId('reschedule-window').nth(1).check();
  await page.getByTestId('reschedule-send').click();
  await expect.poll(() => stub.posted.length).toBe(1);
  apply(stub, 'reschedule', stub.posted[0]?.key ?? '', stub.posted[0]?.body ?? {});
  moveOn(stub, W[1]);
  release();
  await expect(page.getByTestId('appointment-window')).toContainText('Saturday, March 2');
  await expect(page.getByTestId('appointment-status')).toHaveText(TIME_CHANGED);
  await expect(page.getByText('Fixora confirmed')).toHaveCount(0);
  await expect(page.getByTestId('reschedule-form')).toHaveCount(0);
  await checkAccessibility();
  // nothing is sent again by itself; the person decides
  expect(stub.posted).toHaveLength(1);
  await page.getByTestId('reschedule-open').click();
  await expect(page.getByTestId('appointment-status')).toHaveText('');
  expect(stub.posted).toHaveLength(1);
});

test('a lost answer to a reschedule is read back from the visit, never sent for the new one', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page);
  const { lost } = await loseAnswers(page, stub, 'reschedule');
  await open(page);
  await page.getByTestId('reschedule-open').click();
  await page.getByTestId('reschedule-window').nth(1).check();
  await page.getByTestId('reschedule-send').click();
  // the visit now has the time that was asked for: that is the confirmation
  await expect(page.getByTestId('appointment-status')).toHaveText(
    'Fixora confirmed the new time.',
    {
      timeout: 30_000,
    },
  );
  await expect(page.getByTestId('appointment-window')).toContainText('Sunday, March 3');
  await expect(page.getByTestId('reschedule-form')).toHaveCount(0);
  expect(new Set(lost.map((one) => one.key)).size).toBe(1);
  expect(stub.applied).toHaveLength(1);
  // a later change by someone else ends the confirmation
  moveOn(stub, W[1]);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByTestId('appointment-window')).toContainText('Saturday, March 2');
  await expect(page.getByTestId('appointment-status')).toHaveText(TIME_CHANGED);
  expect(stub.applied).toHaveLength(1);
});

test('a send that is still running is not called refused and keeps its choice and its key', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, {
    posts: [
      ...Array.from({ length: 9 }, () => ({
        status: 409,
        body: error('IDEMPOTENCY_REQUEST_IN_PROGRESS'),
      })),
    ],
  });
  await open(page);
  await page.getByTestId('reschedule-open').click();
  await page.getByTestId('reschedule-window').nth(1).check();
  await page.getByTestId('reschedule-send').click();
  await expect(page.locator('[data-state="in_progress"]')).toBeVisible({ timeout: 30_000 });
  // the same send is still running: nothing says that it was refused
  await expect(page.getByTestId('action-refused')).toHaveCount(0);
  await expect(page.getByText('Nothing was changed')).toHaveCount(0);
  const before = stub.posted.length;
  stub.posts = [{ status: 200 }];
  await page.locator('[data-state="in_progress"]').getByRole('button').first().click();
  await page.getByTestId('reschedule-window').nth(1).check();
  await page.getByTestId('reschedule-send').click();
  await expect(page.getByTestId('appointment-status')).toHaveText('Fixora confirmed the new time.');
  expect(stub.posted.length).toBe(before + 1);
  expect(new Set(stub.posted.map((one) => one.key)).size).toBe(1);
  expect(stub.applied).toHaveLength(1);
});

test('no access after a lost answer: the page never says that nothing was changed, and keeps the key', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const lost = { status: 500, body: error('INTERNAL_UNEXPECTED') };
  const noAccess = { status: 403, body: error('AUTH_FORBIDDEN') };
  const stub = await install(page, {
    requestCancel: ['NO_LONGER_NEEDED'],
    posts: [lost, noAccess, { status: 200 }],
  });
  await open(page);
  await page.getByTestId('reschedule-open').click();
  const send = async () => {
    await page.getByTestId('reschedule-window').nth(1).check();
    await page.getByTestId('reschedule-send').click();
  };
  await send();
  await page.locator('[data-state="unexpected"]').getByRole('button').first().click();
  await send();
  const said = page.locator('[data-state="key_reused"]');
  await expect(said).toContainText('An earlier try may already have gone through.');
  await expect(page.getByTestId('action-refused')).toHaveCount(0);
  await expect(page.getByText(/Nothing was changed|You cannot make this change/)).toHaveCount(0);
  await said.getByRole('button').first().click();
  await send();
  await expect(page.getByTestId('appointment-status')).toHaveText('Fixora confirmed the new time.');
  expect(stub.posted).toHaveLength(3);
  expect(new Set(stub.posted.map((one) => one.key)).size).toBe(1);

  // the whole request, cancelled the same way
  stub.posted.splice(0);
  stub.posts = [lost, noAccess, { status: 200 }];
  await chooseCancel(page, 'request');
  const refused = page.getByTestId('cancel-request-refused');
  for (const sends of [1, 2]) {
    await page.getByLabel('I no longer need this').check();
    await page.getByTestId('cancel-send').click();
    await expect(refused).toHaveAttribute('data-kind', 'unclear');
    expect(stub.posted).toHaveLength(sends);
    await refused.getByRole('button', { name: 'Try again' }).click();
  }
  await page.getByLabel('I no longer need this').check();
  await page.getByTestId('cancel-send').click();
  await expect(page.getByTestId('request-title')).toHaveText('This request was cancelled');
  expect(new Set(stub.posted.map((one) => one.key)).size).toBe(1);
});

test('a stored answer to a cancel never stands above another visit', async ({ page, signInAs }) => {
  await signInAs('homeowner');
  let release: () => void = () => undefined;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const stub = await install(page, { hold });
  await open(page);
  await page.getByTestId('cancel-open').click();
  await page.getByTestId('cancel-reason').first().check();
  await page.getByTestId('cancel-send').click();
  await expect.poll(() => stub.posted.length).toBe(1);
  apply(stub, 'cancel', stub.posted[0]?.key ?? '', {});
  // the technician set a new visit after the cancellation
  stub.current = APPT2;
  stub.appointments[APPT2] = appointment({
    id: APPT2,
    window_starts_at: W[1]?.starts_at,
    window_ends_at: W[1]?.ends_at,
  });
  release();
  await expect(page.getByTestId('appointment-window')).toContainText('Saturday, March 2');
  await expect(page.getByTestId('appointment-status')).toHaveText(
    'This visit has changed. This page shows how it stands now.',
  );
  await expect(page.getByText('Fixora confirmed')).toHaveCount(0);
  expect(stub.posted).toHaveLength(1);
});

test('a cancel sends a reason the server listed with a key, then reads the server state; no action remains', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const stub = await install(page);
  await open(page);
  await page.getByTestId('cancel-open').click();
  await expect(page.getByTestId('cancel-reason')).toHaveCount(2);
  await expect(page.getByTestId('cancel-form')).toContainText('I no longer need this');
  await expect(page.getByTestId('cancel-terms')).toHaveText(
    `${CANCEL_FREE} This cancels the visit only: your request stays open.`,
  );
  await checkAccessibility();
  // nothing is sent by opening, choosing or backing out
  await page.getByTestId('cancel-reason').first().check();
  await page.getByTestId('cancel-back').click();
  expect(stub.posted).toHaveLength(0);
  await page.getByTestId('cancel-open').click();
  await page.getByTestId('cancel-reason').nth(1).check();
  await page.getByTestId('cancel-send').click();
  await expect(page.getByTestId('appointment')).toHaveAttribute('data-outcome', 'cancelled');
  await expect(page.getByTestId('appointment-status')).toHaveText(
    'Fixora confirmed the cancellation.',
  );
  expect(stub.posted).toHaveLength(1);
  expect(stub.posted[0]?.path).toBe('cancel');
  expect(stub.posted[0]?.body).toEqual({ reason_code: 'SCHEDULING_CONFLICT' });
  expect(stub.posted[0]?.key).not.toBe('');
  await expect(page.getByTestId('appointment-window')).toHaveCount(0);
  await expect(page.getByTestId('cancel-open')).toHaveCount(0);
  await expect(page.getByTestId('reschedule-open')).toHaveCount(0);
  // the card above it does not still call the visit scheduled
  await expect(page.getByTestId('request-title')).toHaveText('No visit is planned now');
  await checkAccessibility();
  await page.reload();
  await expect(page.getByTestId('appointment')).toHaveAttribute('data-outcome', 'cancelled');
  await expect(page.getByTestId('request-title')).toHaveText('No visit is planned now');
});

test('one form at a time: opening the form of the visit closes the one of the request, and the other way round', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, { requestCancel: ['OTHER'] });
  await open(page);
  const reasons = page.getByTestId('cancel-reason');
  const heading = page.locator('#cancel-request-heading');
  await chooseCancel(page, 'visit');
  await expect(page.locator('#appointment-heading')).toBeFocused();
  await expect(reasons).toHaveCount(2);
  await expect(heading).toHaveText('Need to cancel?');
  await chooseCancel(page, 'request');
  await expect(heading).toBeFocused();
  await expect(reasons).toHaveCount(1);
  await checkAccessibility();
  // the form of the visit takes over from the form of the request, and from the question
  for (const from of ['form', 'question']) {
    await page.getByTestId('reschedule-open').click();
    await expect(page.locator('#appointment-heading')).toBeFocused();
    await expect(page.getByTestId('reschedule-form')).toHaveCount(1);
    await expect(page.getByTestId('cancel-form'), from).toHaveCount(0);
    await expect(page.getByTestId('cancel-question')).toHaveCount(0);
    await expect(heading).toHaveText('Need to cancel?');
    await page.getByTestId('cancel-ask').click();
    await expect(heading).toBeFocused();
    await expect(page.getByTestId('reschedule-form')).toHaveCount(0);
  }
  await page.getByTestId('cancel-open').click();
  await expect(page.getByTestId('cancel-terms')).toContainText('This cancels the visit only');
  await expect(reasons).toHaveCount(2);
  expect(stub.posted).toEqual([]);
});

test('one "Cancel" asks which, by the keyboard too; the way back sends nothing, and each choice goes to its own command', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const heading = page.locator('#cancel-request-heading');
  const stub = await install(page, { requestCancel: ['OTHER'] });
  await open(page);
  // one button for both, not one in each card
  await expect(page.getByTestId('cancel-ask')).toHaveText('Cancel');
  await expect(page.getByRole('button', { name: /cancel/i })).toHaveCount(1);
  await page.getByTestId('cancel-ask').press('Enter');
  await expect(heading).toHaveText('What do you want to cancel?');
  await expect(heading).toBeFocused();
  await expect(page.getByTestId('cancel-question')).not.toContainText(/new time|another time/i);
  await checkAccessibility();
  for (const next of ['cancel-open', 'cancel-request-open', 'cancel-question-back']) {
    await page.keyboard.press('Tab');
    await expect(page.getByTestId(next)).toBeFocused();
  }
  await page.keyboard.press('Enter');
  await expect(heading).toHaveText('Need to cancel?');
  await expect(heading).toBeFocused();
  expect(stub.posted).toEqual([]);

  // only the visit: its own terms, its own command, and the request stays open
  await chooseCancel(page, 'visit');
  await expect(page.locator('#appointment-heading')).toBeFocused();
  await expect(page.getByTestId('cancel-terms')).toHaveText(
    `${CANCEL_FREE} This cancels the visit only: your request stays open.`,
  );
  await page.getByTestId('cancel-back').click();
  await expect(page.locator('#appointment-heading')).toBeFocused();
  await chooseCancel(page, 'visit');
  await page.getByTestId('cancel-reason').first().check();
  await page.getByTestId('cancel-send').click();
  await expect(page.getByTestId('appointment-status')).toHaveText(
    'Fixora confirmed the cancellation.',
  );
  await expect(page.getByTestId('request-text')).toHaveText(
    'Your appointment was cancelled. Your request is still open. If a new time is set, you will see it here.',
  );
  // only the request is left: straight to its form, without a question
  await expect(page.getByTestId('cancel-ask')).toHaveCount(0);
  await page.getByTestId('cancel-request-open').click();
  await expect(page.getByTestId('cancel-terms')).toContainText('closes the whole request');
  await page.getByLabel('Another reason').check();
  await page.getByTestId('cancel-send').click();
  await expect(page.getByTestId('request-title')).toHaveText('This request was cancelled');
  expect(stub.posted.map((p) => p.path)).toEqual(['cancel', 'cancel-request']);
});

test('nothing to cancel here: the page says what to do instead, and nothing once the request is over', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const none = page.getByTestId('cancel-none');
  const stub = await install(page, { appointments: { [APPT]: appointment() } });
  await open(page);
  await expect(none).toHaveAttribute('data-kind', 'not_here');
  // it can also be somebody else of the household who reads this page
  await expect(none).toContainText('Ask the person who asked for the visit, or Fixora.');
  await expect(none.getByRole('link', { name: 'Contact support' })).toHaveAttribute(
    'href',
    '/support',
  );
  await checkAccessibility();
  stub.appointments[APPT] = appointment({ state: 'EN_ROUTE' });
  await page.reload();
  await expect(none).toHaveAttribute('data-kind', 'under_way');
  await expect(none).toContainText('only a person at Fixora can stop this visit now');
  // a visit that cannot be read: not said either way, nor from the last time it was read
  stub.unreadable = APPT;
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(none).toHaveCount(0);
  await page.reload();
  await expect(page.locator('[data-state]').first()).toBeVisible();
  await expect(none).toHaveCount(0);
  delete stub.unreadable;
  // only the visit can be cancelled: its own card has the button
  stub.appointments[APPT] = appointment({ allowed_actions: ALLOWED });
  await page.reload();
  await expect(page.getByTestId('cancel-open')).toHaveText('Cancel this appointment');
  await expect(none).toHaveCount(0);
  stub.workState = 'IN_PROGRESS';
  stub.appointments[APPT] = appointment({ state: 'ARRIVED' });
  await page.reload();
  await expect(none).toHaveAttribute('data-kind', 'work_started');
  await expect(none).toContainText('so only a person at Fixora can stop it now');
  await expect(none).not.toContainText(/on the way|has arrived/);
  stub.workState = 'COMPLETED';
  await page.reload();
  await expect(page.getByTestId('request-title')).toHaveText("Your technician's visit is over");
  await expect(none).toHaveCount(0);
  stub.requestState = 'CANCELLED';
  await page.reload();
  await expect(page.getByTestId('request-title')).toHaveText('This request was cancelled');
  await expect(none).toHaveCount(0);
});

const STARTED =
  'Work on this request was started, so you cannot cancel it here. A person at Fixora can help.';
const CAN_STOP = 'so only a person at Fixora can stop it now';
for (const [name, over] of [
  ['IN_PROGRESS', { workState: 'IN_PROGRESS' }],
  ['COMPLETED', { workState: 'COMPLETED' }],
  ['CANCELLED', { workStates: ['CANCELLED'], workStarts: ['STARTED'] as const }],
] as const)
  test(`work that was started, its work order ${name}: the page says why nothing can be cancelled here, in every state of the request`, async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    const stub = await install(page, {
      requestState: 'MANUAL_DISPATCH',
      current: null,
      requestCancel: [],
      ...over,
    });
    await open(page);
    const none = page.getByTestId('cancel-none');
    const noCancel = async () => {
      await expect(none).toHaveAttribute('data-kind', 'work_began');
      await expect(none).toContainText(STARTED);
      await expect(none.getByRole('link', { name: 'Contact support' })).toBeVisible();
      await expect(page.getByRole('button', { name: /cancel/i })).toHaveCount(0);
      expect(await text(page)).not.toMatch(/charge|Your technician marked/);
    };
    await noCancel();
    await expect(page.getByTestId('work-began')).toHaveText(
      'Work on this request began on an earlier visit. A person at Fixora is looking at it.',
    );
    await checkAccessibility();

    stub.requestState = 'ASSIGNED';
    await page.reload();
    await noCancel();
    await expect(page.getByTestId('work-began')).toHaveCount(0);

    // a visit that is still to come: there is nothing to stop yet
    if (name !== 'IN_PROGRESS') return;
    stub.requestState = 'SCHEDULED';
    stub.current = APPT;
    stub.appointments[APPT] = appointment();
    await page.reload();
    await page.waitForLoadState('networkidle');
    await noCancel();
    await expect(none).not.toContainText(CAN_STOP);
    // the technician starts there: now there is
    stub.appointments[APPT] = appointment({ state: 'ARRIVED' });
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(none).toHaveAttribute('data-kind', 'work_started');
  });

test('a planned visit can be cancelled where the whole request cannot, and the page says so', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, {
    requestCancel: [],
    workStates: ['CANCELLED', 'CREATED'],
    workStarts: ['STARTED', 'NOT_STARTED'],
  });
  await open(page);
  const none = page.getByTestId('cancel-none');
  await expect(page.getByTestId('cancel-open')).toHaveText('Cancel this appointment');
  await expect(none).toHaveAttribute('data-kind', 'work_began_visit');
  await expect(none).toContainText('you cannot cancel the whole request here');
  await expect(page.getByTestId('cancel-request-open')).toHaveCount(0);
  await checkAccessibility();
  stub.workStarts = ['NOT_KNOWN', 'NOT_STARTED'];
  await page.reload();
  await expect(page.getByTestId('cancel-open')).toHaveText('Cancel this appointment');
  await expect(none).toHaveAttribute('data-kind', 'start_not_known_visit');
  await expect(none).toContainText('but not the whole request here');
});

for (const [name, over] of [
  ['is not recorded', { workState: 'CANCELLED', workStarts: ['NOT_KNOWN'] as const }],
  ['cannot be read', { workDown: 503 as const }],
] as const)
  test(`whether work began ${name}: the page says it cannot be cancelled here, never that it has started`, async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const stub = await install(page, {
      requestState: 'MANUAL_DISPATCH',
      current: null,
      requestCancel: [],
      ...over,
    });
    await open(page);
    const none = page.getByTestId('cancel-none');
    await expect(none).toHaveAttribute('data-kind', 'start_not_known');
    await expect(none).toContainText(
      'Either we cannot see whether work on it has started, or somebody else asked for the visit.',
    );
    await expect(none.getByRole('link', { name: 'Contact support' })).toBeVisible();
    await expect(page.getByTestId('work-began')).toHaveCount(0);
    // known after all: the page says so without a reload
    delete stub.workDown;
    stub.workState = 'IN_PROGRESS';
    delete stub.workStarts;
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(none).toHaveAttribute('data-kind', 'work_began');
    await expect(page.getByTestId('work-began')).toBeVisible();
  });

test('"never started" is not believed once the work can no longer be read', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, { ...WAITS_OVER, workState: 'ARRIVED' });
  await open(page);
  const passed = page.getByTestId('request-times-passed');
  await expect(passed).toContainText('cancel this request and send a new one');
  stub.workDown = 503;
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(passed).toHaveCount(0);
  await expect(page.getByTestId('request-text')).toHaveText(EARLIER_TEXT);
  delete stub.workDown;
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(passed).toBeVisible();
});

test('a cancellation refused because work was started says so, and the page follows', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, {
    requestState: 'MANUAL_DISPATCH',
    current: null,
    requestCancel: ['OTHER'],
    workState: 'ARRIVED',
    posts: [
      {
        status: 409,
        body: {
          error: {
            ...error('FULFILLMENT_PRECONDITION_NOT_MET').error,
            details: { precondition: 'WORK_STARTED', next_step: 'CONTACT_FIXORA' },
          },
        },
        meanwhile: { requestCancel: [] },
      },
    ],
  });
  await open(page);
  await page.getByTestId('cancel-request-open').click();
  await page.getByLabel('Another reason').check();
  stub.workState = 'IN_PROGRESS';
  await page.getByTestId('cancel-send').click();
  const refused = page.getByTestId('cancel-request-refused');
  await expect(refused).toHaveAttribute('data-kind', 'work_started');
  await expect(refused).toContainText('Nothing was changed.');
  await expect(refused.getByRole('link', { name: 'Contact support' })).toBeVisible();
  await expect(page.getByTestId('work-began')).toBeVisible();
  await checkAccessibility();
  await refused.getByRole('button', { name: 'Back to your request' }).click();
  await expect(page.getByTestId('cancel-none')).toContainText(STARTED);
  await expect(page.locator('#request-heading')).toBeFocused();
});

test('the one "Cancel" stays the same while a new time is sent and after it was refused', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  let release: () => void = () => undefined;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  await install(page, {
    requestCancel: ['OTHER'],
    hold,
    posts: [{ status: 409, body: error('VERSION_CONFLICT') }],
  });
  await open(page);
  await page.getByTestId('reschedule-open').click();
  await page.getByTestId('reschedule-window').nth(1).check();
  await page.getByTestId('reschedule-send').click();
  await expect(page.getByTestId('appointment-status')).toHaveText(
    'Sending your change. Please wait.',
  );
  await expect(page.getByTestId('cancel-ask')).toHaveText('Cancel');
  await page.getByTestId('cancel-ask').click();
  // one change of the visit at a time
  await expect(page.getByTestId('cancel-open')).toBeDisabled();
  await page.getByTestId('cancel-question-back').click();
  release();
  await expect(page.getByTestId('action-refused')).toBeVisible();
  await expect(page.getByTestId('cancel-ask')).toHaveText('Cancel');
  await page.getByTestId('cancel-ask').click();
  await expect(page.getByTestId('cancel-open')).toBeEnabled();
});

test('leaving a refusal takes the focus along, also while the other form is open', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const reasons = page.getByTestId('cancel-reason');
  const refused = page.getByTestId('cancel-request-refused');
  const heading = page.locator('#cancel-request-heading');
  const refusedRequest = async (status: number, code: string): Promise<Stub> => {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    const stub = await install(page, {
      requestCancel: ['OTHER'],
      posts: [{ status, body: error(code) }],
    });
    await open(page);
    await chooseCancel(page, 'request');
    await page.getByLabel('Another reason').check();
    await page.getByTestId('cancel-send').click();
    await expect(refused).toBeVisible();
    await page.getByTestId('reschedule-open').click();
    await expect(page.locator('#appointment-heading')).toBeFocused();
    return stub;
  };
  await test.step('a refused request: the form of the visit stays open', async () => {
    await refusedRequest(409, 'VERSION_CONFLICT');
    await refused.getByRole('button', { name: 'Back to your request' }).click();
    await expect(heading).toHaveText('Need to cancel?');
    await expect(heading).toBeFocused();
    await expect(page.getByTestId('reschedule-form')).toHaveCount(1);
  });
  await test.step('no clear answer: "Try again" opens the form of the request again', async () => {
    const stub = await refusedRequest(503, 'DATABASE_UNAVAILABLE');
    const sent = stub.posted.length;
    await refused.getByRole('button', { name: 'Try again' }).click();
    await expect(heading).toBeFocused();
    await expect(page.getByTestId('cancel-terms')).toContainText('closes the whole request');
    await expect(reasons).toHaveCount(1);
    await expect(page.getByTestId('reschedule-form')).toHaveCount(0);
    // it opens the form and sends nothing: only the person's own confirmation does
    expect(stub.posted).toHaveLength(sent);
  });
  await test.step('a refused change of the visit: the form of the request stays open', async () => {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await install(page, {
      requestCancel: ['OTHER'],
      posts: [{ status: 422, body: error('FULFILLMENT_INVALID_STATE_TRANSITION') }],
    });
    await open(page);
    await chooseCancel(page, 'visit');
    await reasons.first().check();
    await page.getByTestId('cancel-send').click();
    await expect(page.getByTestId('action-refused')).toBeVisible();
    await chooseCancel(page, 'request');
    await expect(heading).toBeFocused();
    await page.getByTestId('action-back').click();
    await expect(page.locator('#appointment-heading')).toBeFocused();
    await expect(reasons).toHaveCount(1);
  });
});

test('a new visit read while the form of the request is open leaves the focus in that form, also after a refusal of the visit', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, {
    requestCancel: ['OTHER'],
    posts: [{ status: 422, body: error('FULFILLMENT_INVALID_STATE_TRANSITION') }],
  });
  await open(page);
  await chooseCancel(page, 'visit');
  await page.getByTestId('cancel-reason').first().check();
  await page.getByTestId('cancel-send').click();
  await page.getByTestId('action-back').click();
  await expect(page.locator('#appointment-heading')).toBeFocused();
  await chooseCancel(page, 'request');
  const reason = page.getByLabel('Another reason');
  await reason.check();
  await expect(reason).toBeFocused();
  // the technician sets another time: the request names a new visit, whose card is a new one
  const before = await page.getByTestId('appointment-window').innerText();
  stub.current = APPT2;
  stub.appointments[APPT2] = appointment({
    id: APPT2,
    window_starts_at: W[1]?.starts_at,
    window_ends_at: W[1]?.ends_at,
  });
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByTestId('appointment-window')).not.toHaveText(before);
  await expect(reason).toBeFocused();
  await expect(reason).toBeChecked();
  expect(stub.posted).toHaveLength(1);
});

test('the visit read again after a dropped read leaves the focus in the open form of the request, also after a refusal', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, {
    requestCancel: ['OTHER'],
    posts: [{ status: 422, body: error('FULFILLMENT_INVALID_STATE_TRANSITION') }],
  });
  await open(page);
  await chooseCancel(page, 'visit');
  await page.getByTestId('cancel-reason').first().check();
  await page.getByTestId('cancel-send').click();
  await page.getByTestId('action-back').click();
  await expect(page.locator('#appointment-heading')).toBeFocused();
  await chooseCancel(page, 'request');
  const reason = page.getByLabel('Another reason');
  await reason.check();
  // the visit cannot be read for a moment, so its card goes and comes back
  const held = stub.appointments;
  stub.appointments = {};
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByTestId('appointment')).toHaveCount(0);
  stub.appointments = held;
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByTestId('appointment')).toBeVisible();
  await expect(reason).toBeFocused();
  await expect(reason).toBeChecked();
});

test('a refusal is read by code, neutral, changes nothing and a repeat is a new submission', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, {
    posts: [
      { status: 422, body: error('FULFILLMENT_RESCHEDULE_LIMIT') },
      { status: 422, body: error('SOMETHING_UNLISTED') },
      { status: 422, body: error('FULFILLMENT_INVALID_STATE_TRANSITION') },
    ],
  });
  await open(page);
  await page.getByTestId('reschedule-open').click();
  await page.getByTestId('reschedule-window').first().check();
  await page.getByTestId('reschedule-send').click();
  await expect(page.getByTestId('action-refused')).toHaveAttribute('data-kind', 'limit');
  await expect(page.getByTestId('action-refused-text')).toHaveText(
    "This appointment can't be moved online any more. Nothing was changed.",
  );
  await expect(page.getByRole('heading', { name: 'We could not make this change' })).toBeFocused();
  await checkAccessibility();
  expect(stub.applied).toHaveLength(0);
  // the message text ("limit") proved nothing: an unlisted code reads generically
  await page.getByTestId('action-back').click();
  await expect(page.getByRole('heading', { name: 'Your appointment', exact: true })).toBeFocused();
  await expect(page.getByTestId('appointment-window')).toContainText('Friday, March 1');
  await page.getByTestId('reschedule-open').click();
  await page.getByTestId('reschedule-window').first().check();
  await page.getByTestId('reschedule-send').click();
  await expect(page.getByTestId('action-refused')).toHaveAttribute('data-kind', 'other');
  await expect(page.getByTestId('action-refused')).not.toContainText(/limit|because|policy/i);
  // a definitive refusal resolves the intent: the repeat carries a new key
  expect(stub.posted).toHaveLength(2);
  expect(stub.posted[1]?.key).not.toBe(stub.posted[0]?.key);
  await page.getByTestId('action-back').click();
  await page.getByTestId('cancel-open').click();
  await page.getByTestId('cancel-reason').first().check();
  await page.getByTestId('cancel-send').click();
  await expect(page.getByTestId('action-refused')).toHaveAttribute('data-kind', 'state');
  expect(stub.applied).toHaveLength(0);
  expect(stub.posted).toHaveLength(3);
});

test('a request that waits for a person can be cancelled: with a reason, once, and the page says it is closed', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, {
    requestState: 'MANUAL_DISPATCH',
    current: null,
    requestCancel: ['NO_LONGER_NEEDED', 'OTHER'],
    posts: [{ status: 503, body: error('DATABASE_UNAVAILABLE') }],
  });
  await open(page);
  await page.getByTestId('cancel-request-open').click();
  await expect(page.locator('#cancel-request-heading')).toBeFocused();
  await expect(page.getByTestId('cancel-terms')).toContainText('closes the whole request');
  await checkAccessibility();
  // nothing goes out without a reason, by the keyboard either
  await expect(page.getByTestId('cancel-send')).toHaveAttribute('aria-disabled', 'true');
  await page.getByTestId('cancel-send').press('Enter');
  expect(stub.posted).toEqual([]);
  await page.getByLabel('I no longer need this').check();
  await page.getByTestId('cancel-send').click();
  // no clear answer: never said to be cancelled, and the same choice goes out with the same key
  const refused = page.getByTestId('cancel-request-refused');
  await expect(refused).toHaveAttribute('data-kind', 'unclear');
  await checkAccessibility();
  stub.posts = [{ status: 200 }];
  await refused.getByRole('button', { name: 'Try again' }).click();
  await page.getByLabel('I no longer need this').check();
  await page.getByTestId('cancel-send').click();
  await expect(page.getByTestId('request-title')).toHaveText('This request was cancelled');
  await expect(page.locator('#request-heading')).toBeFocused();
  await expect(page.getByTestId('cancel-request')).toHaveCount(0);
  expect(new Set(stub.posted.map((p) => p.key)).size).toBe(1);
  expect(stub.posted.at(-1)?.body).toEqual({ reason_code: 'NO_LONGER_NEEDED' });
});

test('the whole request is not offered for cancelling when the server lists no reason, in any state', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, { current: null });
  for (const state of ['MANUAL_DISPATCH', 'ASSIGNED', 'SCHEDULED']) {
    stub.requestState = state;
    await open(page);
    await expect(page.getByTestId('request-outcome')).toBeVisible();
    await expect(page.getByTestId('cancel-request')).toHaveCount(0);
  }
});

test('with a technician assigned the whole request can be cancelled, and the page says first what ends', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, {
    requestState: 'ASSIGNED',
    current: null,
    requestCancel: ['OTHER'],
  });
  await open(page);
  await page.getByTestId('cancel-request-open').click();
  const terms = page.getByTestId('cancel-terms');
  await expect(terms).toContainText('closes the whole request');
  await expect(terms).toContainText('Your technician is taken off the job');
  await expect(terms).toContainText(CANCEL_FREE);
  await expect(terms).not.toContainText(/visit is cancelled|card|hold|refund/i);
  await checkAccessibility();
  expect(stub.posted).toEqual([]);

  // with a visit: the one "Cancel" asks which, and the visit alone leaves the request open
  stub.requestState = 'SCHEDULED';
  stub.current = APPT;
  await open(page);
  await chooseCancel(page, 'visit');
  await expect(terms).toContainText('This cancels the visit only: your request stays open.');
  await page.getByTestId('cancel-back').click();
  await chooseCancel(page, 'request');
  await expect(page.locator('#cancel-request-heading')).toBeFocused();
  await expect(terms).toContainText('The planned visit is cancelled');
  await expect(terms).toContainText('your technician is taken off the job');
  await expect(terms).toContainText(CANCEL_FREE);
  await checkAccessibility();
  await page.getByTestId('cancel-back').click();
  await expect(page.getByTestId('cancel-ask')).toBeVisible();
  expect(stub.posted).toEqual([]);
  await chooseCancel(page, 'request');
  await page.getByLabel('Another reason').check();
  await page.getByRole('button', { name: 'Cancel the whole request' }).click();
  await expect(page.getByTestId('request-title')).toHaveText('This request was cancelled');
  await expect(page.locator('#request-heading')).toBeFocused();
  await expect(page.getByTestId('appointment')).toHaveCount(0);
  await expect(page.getByTestId('cancel-request')).toHaveCount(0);
  expect(stub.posted.map((p) => p.path)).toEqual(['cancel-request']);
});

test('a technician who set out in the meantime: the refusal, its way on and the focus stay while the page shows the visit under way', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const refusal = error('FULFILLMENT_PRECONDITION_NOT_MET');
  await install(page, {
    requestState: 'MANUAL_DISPATCH',
    current: null,
    requestCancel: ['OTHER'],
    posts: [
      {
        status: 409,
        body: {
          error: {
            ...refusal.error,
            details: { precondition: 'VISIT_UNDER_WAY', next_step: 'CONTACT_FIXORA' },
          },
        },
        // only a request with a visit under way is refused so: this is what the page reads next
        meanwhile: {
          requestState: 'SCHEDULED',
          requestCancel: [],
          current: APPT,
          appointments: { [APPT]: appointment({ state: 'EN_ROUTE' }) },
        },
      },
    ],
  });
  await open(page);
  await page.getByTestId('cancel-request-open').click();
  await page.getByLabel('Another reason').check();
  await page.getByTestId('cancel-send').click();
  await expect(page.getByTestId('appointment')).toHaveAttribute('data-outcome', 'enroute');
  const refused = page.getByTestId('cancel-request-refused');
  await expect(refused).toHaveAttribute('data-kind', 'under_way');
  // the card above the visit does not say that it is still only planned
  await expect(page.getByTestId('request-title')).toHaveText("Your technician's visit");
  await expect(refused).toContainText('only a person at Fixora can stop this visit');
  await expect(refused.getByRole('link', { name: 'Contact support' })).toHaveAttribute(
    'href',
    '/support',
  );
  await expect(page.locator('#cancel-request-heading')).toBeFocused();
  await checkAccessibility();
  // the person leaves it: nothing is offered any more, and the focus is on the page, not lost
  await refused.getByRole('button', { name: 'Back to your request' }).click();
  await expect(page.getByTestId('cancel-request')).toHaveCount(0);
  await expect(page.locator('#request-heading')).toBeFocused();
});

test('the choice goes away while the person is making it: the page says so and sends nothing', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, { requestCancel: ['OTHER'] });
  await open(page);
  await chooseCancel(page, 'request');
  await page.getByLabel('Another reason').check();
  stub.requestCancel = [];
  stub.appointments[APPT] = appointment({ state: 'EN_ROUTE' });
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByTestId('cancel-request-refused')).toContainText('Nothing was cancelled');
  await expect(page.locator('#cancel-request-heading')).toBeFocused();
  // the visit is under way now, so the page says who can still stop it
  const refused = page.getByTestId('cancel-request-refused');
  await expect(refused).toContainText('only a person at Fixora can stop this visit now');
  await expect(refused.getByRole('link', { name: 'Contact support' })).toBeVisible();
  await expect(page.getByTestId('cancel-send')).toHaveCount(0);
  expect(stub.posted).toEqual([]);
});

test('a refused cancel while the request cannot be read again never says that the page shows how it stands', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, {
    requestCancel: ['OTHER'],
    posts: [{ status: 409, body: error('VERSION_CONFLICT'), meanwhile: { requestDown: true } }],
  });
  await open(page);
  await chooseCancel(page, 'request');
  await page.getByLabel('Another reason').check();
  await page.getByTestId('cancel-send').click();
  const refused = page.getByTestId('cancel-request-refused');
  await expect(refused).toContainText(
    'Nothing was cancelled. The newest details could not be read just now.',
  );
  await expect(refused).not.toContainText('now shows');
  stub.requestDown = false;
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(refused).toContainText('This page now shows what Fixora has on record.');
});

test('a refused cancel of a request that changed says who can stop the visit only when it is under way', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  for (const under of [true, false]) {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await install(page, {
      requestCancel: ['OTHER'],
      posts: [
        {
          status: 409,
          body: error('VERSION_CONFLICT'),
          meanwhile: {
            requestCancel: under ? [] : ['OTHER'],
            appointments: { [APPT]: appointment({ state: under ? 'EN_ROUTE' : 'CONFIRMED' }) },
          },
        },
      ],
    });
    await open(page);
    await chooseCancel(page, 'request');
    await page.getByLabel('Another reason').check();
    await page.getByTestId('cancel-send').click();
    const refused = page.getByTestId('cancel-request-refused');
    await expect(refused).toHaveAttribute('data-kind', 'changed');
    await expect(page.getByTestId('appointment')).toHaveAttribute(
      'data-outcome',
      under ? 'enroute' : 'scheduled',
    );
    const who = refused.getByText('only a person at Fixora can stop this visit now');
    await expect(who).toHaveCount(under ? 1 : 0);
    await expect(page.locator('#cancel-request-heading')).toBeFocused();
  }
});

test('a request that somebody else cancels while the form is open: the page says it is closed and takes the focus', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, { requestCancel: ['OTHER'] });
  await open(page);
  await chooseCancel(page, 'request');
  await page.getByLabel('Another reason').check();
  stub.requestState = 'CANCELLED';
  stub.requestCancel = [];
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByTestId('request-title')).toHaveText('This request was cancelled');
  await expect(page.getByTestId('cancel-request')).toHaveCount(0);
  await expect(page.locator('#request-heading')).toBeFocused();
  expect(stub.posted).toEqual([]);
});

test('a new visit after a cancelled one is never headed "No visit is planned now", also while it cannot be read', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, {
    appointments: { [APPT]: appointment({ state: 'CANCELLED' }) },
  });
  await open(page);
  const title = page.getByTestId('request-title');
  await expect(title).toHaveText('No visit is planned now');
  // the technician sets a new time: the request names another visit, whose own read fails
  stub.current = APPT2;
  stub.appointments[APPT2] = appointment({ id: APPT2 });
  stub.unreadable = APPT2;
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByTestId('appointment')).toHaveCount(0);
  await expect(title).toHaveText('Your appointment is scheduled');
  delete stub.unreadable;
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByTestId('appointment')).toHaveAttribute('data-outcome', 'scheduled');
  await expect(title).toHaveText('Your appointment is scheduled');
});

for (const [workState, title, started] of [
  ['IN_PROGRESS', "Your technician's visit", true],
  ['COMPLETED', "Your technician's visit is over", false],
  ['CANCELLED', "Your technician's visit", false],
] as const) {
  test(`a refused cancel while the work is ${workState}: "on the way or has arrived" is never said then${started ? ', but that work was started' : ''}`, async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    await install(page, {
      requestCancel: ['OTHER'],
      workState,
      posts: [{ status: 409, body: error('VERSION_CONFLICT') }],
    });
    await open(page);
    await expect(page.getByTestId('request-title')).toHaveText(title);
    await page.getByTestId('cancel-request-open').click();
    await page.getByLabel('Another reason').check();
    await page.getByTestId('cancel-send').click();
    const refused = page.getByTestId('cancel-request-refused');
    await expect(refused).toHaveAttribute('data-kind', 'changed');
    await expect(refused.getByText(STARTED)).toHaveCount(started ? 1 : 0);
    await expect(refused).not.toContainText(/on the way|has arrived/);
  });
}

for (const form of ['cancel', 'reschedule'] as const) {
  test(`a request that somebody else cancels while the ${form} form of the visit is open: the heading takes the focus`, async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const stub = await install(page);
    await open(page);
    await page.getByTestId(`${form}-open`).click();
    await expect(page.getByTestId(`${form}-form`)).toBeVisible();
    stub.requestState = 'CANCELLED';
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(page.getByTestId('request-title')).toHaveText('This request was cancelled');
    await expect(page.locator('#request-heading')).toBeFocused();
    expect(stub.posted).toEqual([]);
  });
}

test('the focus is not taken once the form of the visit is done with', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page);
  await open(page);
  await page.getByTestId('cancel-open').click();
  await page.getByTestId('cancel-reason').first().check();
  await page.getByTestId('cancel-send').click();
  await expect(page.getByTestId('appointment')).toHaveAttribute('data-outcome', 'cancelled');
  const support = page.getByTestId('request-foot').getByRole('link', { name: 'Contact support' });
  await support.focus();
  stub.requestState = 'CANCELLED';
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByTestId('request-title')).toHaveText('This request was cancelled');
  await expect(support).toBeFocused();
});

const HOME = '77777777-7777-4777-8777-777777777777';
const PROBLEM = '88888888-8888-4888-8888-888888888888';

/**
 * The home and the problem the request names; `status` other than 200 refuses or fails both, and
 * `problem`, when set, stands for the problem alone.
 */
async function nameHomeAndProblem(
  page: Page,
  at: { status: number; problem?: number },
): Promise<string[]> {
  const asked: string[] = [];
  const serve = (path: string, data: unknown) =>
    page.route(`${API_ORIGIN}/api/v1${path}`, (route) => {
      asked.push(path);
      const status = path.startsWith('/diagnostics') ? (at.problem ?? at.status) : at.status;
      return status === 200
        ? answer(route, 200, { data })
        : answer(route, status, error(status === 503 ? 'INTERNAL_UNEXPECTED' : 'AUTH_FORBIDDEN'));
    });
  await serve(`/properties/${HOME}`, {
    property_id: HOME,
    household_id: OTHER_REQUEST,
    status: 'ACTIVE',
    version: 1,
    address: {
      line1: '12 Sample Street',
      line2: null,
      city: 'Katy',
      region_code: 'TX',
      postal_code: '77406',
      country_code: 'US',
    },
    geography: {
      market_id: null,
      market_name: null,
      service_region_id: null,
      service_region_name: null,
      community_id: null,
      community_name: null,
      time_zone: null,
    },
    status_changed_at: '2030-01-01T00:00:00.000Z',
    created_at: '2030-01-01T00:00:00.000Z',
    updated_at: '2030-01-01T00:00:00.000Z',
  });
  await serve(`/diagnostics/${PROBLEM}`, {
    diagnostic_case_id: PROBLEM,
    property_id: HOME,
    equipment_id: null,
    status: 'SUBMITTED',
    version: 2,
    created_at: '2030-01-01T00:00:00.000Z',
    intake_answer_count: 2,
    intake_answers: [
      { question_key: 'more', answer: 'NOT SHOWN' },
      { question_key: 'what', answer: 'Water under the sink <b>since Monday</b>' },
    ],
    media: [],
  });
  await serve(`/diagnostics/${PROBLEM}/intake-questions`, {
    question_set_id: 'test-set',
    version: 1,
    release_status: 'NOT_FOR_RELEASE',
    questions: [
      {
        question_key: 'sure',
        section: 'safety',
        prompt: 'S',
        answer_type: 'yes_no',
        required: true,
      },
      { question_key: 'what', section: 'intake', prompt: 'P', answer_type: 'text', required: true },
      {
        question_key: 'more',
        section: 'intake',
        prompt: 'Q',
        answer_type: 'text',
        required: false,
      },
    ],
    outcome_notices: [],
  });
  return asked;
}

test('the page says what was reported and for which home, in the words of the household', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  await install(page);
  await nameHomeAndProblem(page, { status: 200 });
  await open(page);
  await expect(page.getByTestId('request-home')).toHaveText(
    'Home: 12 Sample Street, Katy, TX 77406',
  );
  await expect(page.getByTestId('reported-words')).toHaveText(
    'Water under the sink <b>since Monday</b>',
  );
  await expect(page.getByText('NOT SHOWN')).toHaveCount(0);
  // the state is announced alone, not again when the home arrives
  await expect(
    page.locator('[role="status"]', { has: page.getByTestId('request-home') }),
  ).toHaveCount(0);
  await checkAccessibility();
});

test('what the server refuses about the home and the problem is left out; a failed read says so and can be tried again', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  await install(page);
  const at = { status: 403 };
  const asked = await nameHomeAndProblem(page, at);
  await open(page);
  await expect(page.getByTestId('appointment')).toBeVisible();
  await expect.poll(() => asked.length).toBeGreaterThanOrEqual(3);
  await expect(page.getByTestId('request-home')).toHaveCount(0);
  await expect(page.getByTestId('reported')).toHaveCount(0);
  await expect(page.getByTestId('reported-failed')).toHaveCount(0);

  at.status = 503;
  await page.reload();
  await expect(page.getByTestId('reported-failed')).toContainText(
    'We could not show what was reported and for which home.',
  );
  await expect(page.getByTestId('appointment')).toBeVisible();
  at.status = 200;
  await page.getByTestId('reported-failed').getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByTestId('reported-words')).toContainText('Water under the sink');
  await expect(page.getByTestId('request-home')).toBeVisible();
  // the pressed button is gone: the focus is on what it brought
  await expect(page.getByRole('heading', { name: 'What was reported' })).toBeFocused();
});

test('when only the problem cannot be read, the home stays and only what is missing is named', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  await install(page);
  const at: { status: number; problem?: number } = { status: 200, problem: 503 };
  await nameHomeAndProblem(page, at);
  await open(page);
  const failed = page.getByTestId('reported-failed');
  await expect(failed).toContainText('We could not show what was reported.');
  await expect(page.getByTestId('request-home')).toHaveText(
    'Home: 12 Sample Street, Katy, TX 77406',
  );
  await checkAccessibility();
  delete at.problem;
  await failed.getByRole('button', { name: 'Try again' }).press('Enter');
  await expect(failed).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'What was reported' })).toBeFocused();
});

const presentStep = (page: Page) =>
  page.getByTestId('request-steps').locator('[aria-current="step"]');

test('what happens next: the present step follows the visit, below the visit itself', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const stub = await install(page);
  await open(page);
  await expect(presentStep(page)).toHaveText('Visit planned Now');
  await expect(page.getByTestId('request-step').first()).toHaveText('Technician assigned Done');
  const visit = await page.getByTestId('appointment').boundingBox();
  const steps = await page.getByTestId('request-steps').boundingBox();
  const foot = await page.getByTestId('request-foot').boundingBox();
  expect((visit?.y ?? 0) + (visit?.height ?? 0)).toBeLessThanOrEqual(steps?.y ?? 0);
  expect((steps?.y ?? 0) + (steps?.height ?? 0)).toBeLessThanOrEqual(foot?.y ?? 0);
  await checkAccessibility();
  for (const [state, step] of [
    ['EN_ROUTE', 'Technician on the way Now'],
    ['ARRIVED', 'Technician arrived Now'],
  ] as const) {
    stub.appointments[APPT] = appointment({ state });
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(presentStep(page)).toHaveText(step);
  }
});

for (const status of [403, 404, 503] as const) {
  test(`what happens next goes when the visit can no longer be read (${String(status)}), and comes back with it`, async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const stub = await install(page);
    await open(page);
    await expect(presentStep(page)).toHaveText('Visit planned Now');
    const again = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    stub.unreadable = APPT;
    stub.unreadableStatus = status;
    await again();
    await expect(page.getByTestId('request-steps')).toHaveCount(0);
    // a visit that is only out of date keeps its card, a refused one does not
    await expect(page.getByTestId('appointment')).toHaveCount(status === 503 ? 1 : 0);
    delete stub.unreadable;
    await again();
    await expect(presentStep(page)).toHaveText('Visit planned Now');
  });
}

for (const [requestState, now] of [
  ['MATCHING', 'Looking for a technician Now'],
  ['ASSIGNED', 'Technician assigned Now'],
] as const) {
  test(`what happens next goes while the request itself is out of date: ${requestState} without a visit`, async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const stub = await install(page, { requestState, current: null });
    await open(page);
    await expect(presentStep(page)).toHaveText(now);
    const again = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    stub.requestDown = true;
    await again();
    await expect(page.getByTestId('request-stale')).toBeVisible();
    await expect(page.getByTestId('request-steps')).toHaveCount(0);
    stub.requestDown = false;
    await again();
    await expect(page.getByTestId('request-stale')).toHaveCount(0);
    await expect(presentStep(page)).toHaveText(now);
  });
}

test('the way to the payment of ended work stays on the page beside what happens next, whatever happens to the steps', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  // the work of an earlier technician ended; somebody new is looked for
  const stub = await install(page, {
    requestState: 'MATCHING',
    current: null,
    workState: 'CANCELLED',
  });
  await open(page);
  const steps = page.getByTestId('request-steps');
  const payment = page.getByTestId('service-payment-link');
  await expect(presentStep(page)).toHaveText('Looking for a technician Now');
  await expect(payment).toBeVisible();
  const [above, below] = [await steps.boundingBox(), await payment.boundingBox()];
  expect((above?.y ?? 0) + (above?.height ?? 0)).toBeLessThanOrEqual(below?.y ?? 0);
  await checkAccessibility();
  const again = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));

  // out of date: no step is claimed, the payment is still in reach
  stub.requestDown = true;
  await again();
  await expect(page.getByTestId('request-stale')).toBeVisible();
  await expect(steps).toHaveCount(0);
  await expect(payment).toBeVisible();
  stub.requestDown = false;
  await again();
  await expect(presentStep(page)).toHaveText('Looking for a technician Now');

  // closed: nothing follows any more, but what was charged can still be read
  stub.requestState = 'CANCELLED';
  await again();
  await expect(steps).toHaveCount(0);
  await expect(payment).toBeVisible();
});

test('after only the visit was cancelled, cancelling the request no longer speaks of a planned visit', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, { requestCancel: ['OTHER'] });
  await open(page);
  await page.getByTestId('cancel-ask').click();
  const button = page.getByTestId('cancel-request-open');
  await expect(button).toHaveAccessibleDescription(
    'This ends the whole request, not only this visit. Nobody will come.',
  );
  await expect(page.getByTestId('cancel-open')).toHaveAccessibleDescription(
    'Cancelling the appointment ends this visit only. Your request stays open.',
  );
  stub.appointments[APPT] = appointment({ state: 'CANCELLED' });
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByTestId('appointment')).toHaveAttribute('data-outcome', 'cancelled');
  await expect(button).toHaveAccessibleDescription(
    'This ends the whole request. Nobody will come.',
  );
  // the open question lost a choice: the focus is on it, not lost
  await expect(page.getByTestId('cancel-open')).toHaveCount(0);
  await expect(page.locator('#cancel-request-heading')).toBeFocused();
  await button.click();
  const terms = page.getByTestId('cancel-terms');
  await expect(terms).toContainText('closes the whole request');
  await expect(terms).not.toContainText('planned visit');
});

for (const [requestState, visitState] of [
  ['MANUAL_DISPATCH', undefined],
  ['UNFULFILLED', undefined],
  ['CANCELLED', undefined],
  ['SCHEDULED', 'CANCELLED'],
] as const) {
  test(`no steps are listed when none follow: ${requestState}, visit ${visitState ?? 'none'}`, async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    await install(page, {
      requestState,
      ...(visitState === undefined
        ? { current: null }
        : { appointments: { [APPT]: appointment({ state: visitState }) } }),
    });
    await open(page);
    if (visitState !== undefined)
      await expect(page.getByTestId('appointment')).toHaveAttribute('data-outcome', 'cancelled');
    await expect(page.getByTestId('request-foot')).toBeVisible();
    await expect(page.getByTestId('request-steps')).toHaveCount(0);
  });
}

test('no screen of the flow shows a price, an estimate or a payment word', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, {
    posts: [{ status: 422, body: error('FULFILLMENT_APPOINTMENT_OVERLAP') }],
  });
  const seen: string[] = [];
  for (const state of [
    'MATCHING',
    'MANUAL_DISPATCH',
    'ASSIGNED',
    'SCHEDULED',
    'UNFULFILLED',
    'ODD',
  ]) {
    stub.requestState = state;
    await open(page);
    await expect(page.getByTestId('request-outcome')).toBeVisible();
    seen.push(await text(page));
  }
  stub.requestState = 'SCHEDULED';
  await open(page);
  await page.getByTestId('reschedule-open').click();
  seen.push(await text(page));
  await page.getByTestId('reschedule-window').first().check();
  await page.getByTestId('reschedule-send').click();
  await expect(page.getByTestId('action-refused')).toBeVisible();
  seen.push(await text(page));
  await page.getByTestId('action-back').click();
  await page.getByTestId('cancel-open').click();
  const form = await text(page);
  expect(form).toContain(CANCEL_FREE);
  seen.push(form.replace(CANCEL_FREE, ''));
  for (const state of ['UNSCHEDULED', 'EN_ROUTE', 'RESCHEDULED', 'CANCELLED', 'NO_SHOW', 'ODD']) {
    stub.appointments[APPT] = appointment({ state });
    await open(page);
    await expect(page.getByTestId('appointment')).toBeVisible();
    seen.push(await text(page));
  }
  for (const page_ of seen) expect(PRICE.test(page_), page_).toBe(false);
});

test('text at 200% on the smallest phone: the request page and both of its forms fit', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  await install(page);
  await open(page);
  await expect(page.getByTestId('cancel-open')).toBeVisible();
  expect.soft(await largeTextProblems(page), 'the visit').toEqual([]);
  await page.getByTestId('cancel-open').click();
  await expect(page.getByTestId('cancel-form')).toBeVisible();
  expect.soft(await largeTextProblems(page), 'cancelling').toEqual([]);
  await page.getByTestId('cancel-back').click();
  await page.getByTestId('reschedule-open').click();
  await expect(page.getByTestId('reschedule-form')).toBeVisible();
  expect.soft(await largeTextProblems(page), 'another time').toEqual([]);
});

const QUESTION = 'abababab-abab-4bab-8bab-abababababab';
const WAITS: Partial<Stub> = {
  requestState: 'MANUAL_DISPATCH',
  current: null,
  requestCancel: ['NO_LONGER_NEEDED', 'OTHER'],
};
const readAgain = (page: Page) =>
  page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));

test('G-ID-009-4: a question that arrives is read out and leaves the focus; a yes is thanked for', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, WAITS);
  await open(page);
  const question = page.getByTestId('keep-looking');
  await page.getByTestId('cancel-request-open').focus();
  await expect(page.getByTestId('keep-looking-status')).toHaveText('');
  await expect(question).toHaveCount(0);
  stub.question = QUESTION;
  await readAgain(page);
  await expect(question).toContainText('Do you still want us to keep looking?');
  await expect(question).toContainText('Your request stays open. (Placeholder)');
  await expect(page.getByTestId('keep-looking-status')).toContainText(
    'A question about your request',
  );
  await expect(page.getByTestId('cancel-request-open')).toBeFocused();
  expect(PRICE.test(await question.innerText())).toBe(false);
  await checkAccessibility();
  expect.soft(await largeTextProblems(page), 'the question').toEqual([]);

  await page.getByTestId('keep-looking-yes').focus();
  await page.keyboard.press('Enter');
  await expect(question).toHaveAttribute('data-step', 'thanks');
  await expect(question).toContainText(
    'We keep your request open and go on looking. (Placeholder)',
  );
  await expect(page.locator('#keep-looking-heading')).toBeFocused();
  await expect(page.getByTestId('keep-looking-status')).toContainText('Thank you');
  await checkAccessibility();
  expect(stub.posted.map((p) => [p.path, p.body])).toEqual([
    ['answer-question', { question_id: QUESTION, answer: 'KEEP_LOOKING' }],
  ]);

  // the request moves on: the thank-you goes, nobody is told that no answer is needed, the focus stays on the page
  await page.evaluate(() => {
    const heard: string[] = [];
    const status = document.querySelector('[data-testid="keep-looking-status"]');
    if (status === null) throw new Error('no status');
    new MutationObserver(() => heard.push(status.textContent)).observe(status, {
      childList: true,
      characterData: true,
      subtree: true,
    });
    Object.assign(globalThis, { heard });
  });
  stub.requestState = 'ASSIGNED';
  await readAgain(page);
  await expect(page.getByTestId('request-title')).toHaveText('A technician is assigned');
  await expect(question).toHaveCount(0);
  await expect(page.locator('#request-heading')).toBeFocused();
  expect(
    await page.evaluate(() => (globalThis as unknown as { heard: string[] }).heard.join(' ')),
  ).not.toContain('You do not need to answer');
  // the technician is gone again: the old thank-you does not come back
  stub.requestState = 'MANUAL_DISPATCH';
  await readAgain(page);
  await expect(page.getByTestId('request-title')).toHaveText('A person is looking at your request');
  await expect(question).toHaveCount(0);
});

test('G-ID-009-4: a no opens the one form that cancels; keeping the request leaves the question', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, { ...WAITS, question: QUESTION });
  await open(page);
  await page.getByTestId('keep-looking-no').click();
  await expect(page.getByTestId('cancel-form')).toHaveCount(1);
  await expect(page.locator('#cancel-request-heading')).toBeFocused();
  // pressed again with the form open: it leads there again
  await page.getByTestId('keep-looking-no').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#cancel-request-heading')).toBeFocused();
  await page.getByRole('button', { name: 'Keep the request' }).click();
  await expect(page.getByTestId('cancel-form')).toHaveCount(0);
  await expect(page.getByTestId('keep-looking')).toHaveAttribute('data-step', 'ask');
  expect(stub.posted).toEqual([]);
  await page.getByTestId('keep-looking-no').click();
  await page.getByLabel('I no longer need this').check();
  stub.question = undefined;
  await page.getByTestId('cancel-send').click();
  await expect(page.getByTestId('request-title')).toHaveText('This request was cancelled');
  await expect(page.getByTestId('keep-looking')).toHaveCount(0);
  expect(stub.posted.map((p) => p.path)).toEqual(['cancel-request']);
});

test('G-ID-009-4: a no pressed again while a refused cancellation is shown leads to that refusal', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  await install(page, {
    ...WAITS,
    question: QUESTION,
    posts: [{ status: 503, body: error('DATABASE_UNAVAILABLE') }],
  });
  await open(page);
  await page.getByTestId('keep-looking-no').click();
  await page.getByLabel('I no longer need this').check();
  await page.getByTestId('cancel-send').click();
  await expect(page.getByTestId('cancel-request-refused')).toHaveAttribute('data-kind', 'unclear');
  await page.getByTestId('keep-looking-no').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#cancel-request-heading')).toBeFocused();
  await expect(page.getByTestId('cancel-request-refused')).toBeVisible();
});

for (const [name, refused] of [
  ['refused, because a technician was found', true],
  ['accepted once more, after the request was cancelled', false],
] as const) {
  test(`G-ID-009-4: a late yes that is ${name}, is never told that the request stays open`, async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const stub = await install(page, { ...WAITS, question: QUESTION });
    stub.questionAnswer = (route) => {
      stub.question = undefined;
      stub.requestCancel = [];
      stub.requestState = refused ? 'ASSIGNED' : 'CANCELLED';
      return refused
        ? answer(route, 409, error('FULFILLMENT_PRECONDITION_NOT_MET'))
        : acceptAnswer(stub, route);
    };
    await open(page);
    await page.getByTestId('keep-looking-yes').click();
    const question = page.getByTestId('keep-looking');
    await expect(question).toHaveAttribute('data-step', 'over');
    await expect(question).toContainText('You do not need to answer any more');
    await expect(page.getByTestId('request-title')).toHaveText(
      refused ? 'A technician is assigned' : 'This request was cancelled',
    );
    await expect(page.getByTestId('keep-looking-yes')).toHaveCount(0);
    expect(await text(page)).not.toContain('We keep your request open');
  });
}

test('G-ID-009-4: an answer without a clear result keeps the question and its key; offline it is not kept for later', async ({
  page,
  context,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, { ...WAITS, question: QUESTION });
  stub.questionAnswer = (route) => answer(route, 503, error('DATABASE_UNAVAILABLE'));
  await open(page);
  const question = page.getByTestId('keep-looking');
  await page.getByTestId('keep-looking-yes').click();
  await expect(question).toHaveAttribute('data-step', 'ask_unclear');
  await expect(page.locator('#keep-looking-heading')).toBeFocused();
  await checkAccessibility();
  delete stub.questionAnswer;
  await page.getByTestId('keep-looking-yes').click();
  await expect(question).toHaveAttribute('data-step', 'thanks');
  expect(stub.posted.length).toBeGreaterThanOrEqual(2);
  expect(new Set(stub.posted.map((p) => p.key)).size).toBe(1);

  // a second question, answered without a connection
  stub.posted.length = 0;
  stub.question = 'cdcdcdcd-cdcd-4dcd-8dcd-cdcdcdcdcdcd';
  await readAgain(page);
  await expect(question).toHaveAttribute('data-step', 'ask');
  await context.setOffline(true);
  await page.getByTestId('keep-looking-yes').click();
  await expect(question).toHaveAttribute('data-step', 'ask_not_sent');
  await expect(question).toContainText('Your answer was not sent');
  await context.setOffline(false);
  await readAgain(page);
  await page.waitForTimeout(500);
  await expect(question).toHaveAttribute('data-step', 'ask_not_sent');
  // back online nothing goes out by itself: the person presses again
  expect(stub.posted).toEqual([]);
  await page.getByTestId('keep-looking-yes').click();
  await expect(question).toHaveAttribute('data-step', 'thanks');
});
