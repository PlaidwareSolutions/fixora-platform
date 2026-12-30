import type { Page, Route } from '@playwright/test';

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
  takeContractViolations,
  test,
} from '../harness/index.js';

/**
 * FIX-HO-014 Part 4 (plan section 12, P4-9) against a STUBBED API origin, in the pattern of
 * `ho-014-completion-states.spec.ts`: the private feedback section of the completion page. With no
 * request for the person there is no section; a request shows the founder's five questions (round
 * 34 item 5) with nothing preselected and one Send button; Send sends once with the read's version,
 * an idempotency key and only the answers chosen; the outcome is the server's answer; a second
 * submission is refused and re-read; nothing is sent offline. Every 2xx body is held to the
 * published contract by the control server.
 */
test.describe.configure({ timeout: 60_000 });
test.use({ timezoneId: 'UTC' });

const REQUEST = '33333333-3333-4333-8333-333333333333';
const APPT = '44444444-4444-4444-8444-444444444444';
const WO = '55555555-5555-4555-8555-555555555555';
const REVIEW = '88888888-8888-4888-8888-888888888888';
const AT = '2030-03-01T15:30:00.000Z';
const CORS = {
  'access-control-allow-origin': WEB_ORIGIN,
  'access-control-expose-headers': 'x-correlation-id,idempotency-replayed',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'GET,POST,OPTIONS',
};
const QUESTIONS = [
  'Did the technician arrive in the scheduled window?',
  'Was the work explained clearly before it started?',
  'Is the problem fixed?',
  'Was the work area left clean?',
  'Would you book us again?',
];
const NONE = {
  arrived_in_window: null,
  work_explained: null,
  problem_fixed: null,
  area_left_clean: null,
  would_book_again: null,
};

interface Stub {
  /** The person's request: none (403, as for another person's), REQUESTED or SUBMITTED. */
  review: 'none' | 'REQUESTED' | 'SUBMITTED';
  version: number;
  answers: Record<string, string | null>;
  /** What the submit route answers: a status and code, or a lost answer. */
  submit: { status: number; code?: string } | 'abort';
  readonly sent: { key: string | undefined; body: unknown }[];
  readonly calls: string[];
  /** While set, reading the person's request waits for it. */
  hold?: Promise<void>;
  /** While set, reading the person's request fails with 503. */
  reviewDown?: boolean;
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

const reviewBody = (stub: Stub) => ({
  data: {
    id: REVIEW,
    work_order_id: WO,
    state: stub.review,
    requested_at: AT,
    submitted_at: stub.review === 'SUBMITTED' ? AT : null,
    answers: stub.answers,
    version: stub.version,
  },
});

async function install(page: Page, over: Partial<Stub> = {}): Promise<Stub> {
  const stub: Stub = {
    review: 'REQUESTED',
    version: 1,
    answers: { ...NONE },
    submit: { status: 200 },
    sent: [],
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
          {
            id: WO,
            service_request_id: REQUEST,
            state: 'CLOSED',
            state_changed_at: AT,
            version: 9,
          },
        ],
      },
    }),
  );
  await page.route(`${API_ORIGIN}/api/v1/work-orders/${WO}/findings`, (route) =>
    answer(route, 200, {
      data: {
        work_order_id: WO,
        findings: [],
        work_order_version: 9,
        can_record_finding: false,
        correctable_finding_ids: [],
        can_accept_work_order: false,
      },
    }),
  );
  await page.route(`${API_ORIGIN}/api/v1/work-orders/${WO}/parts`, (route) =>
    answer(route, 200, {
      data: {
        work_order_id: WO,
        parts: [],
        work_order_version: 9,
        can_record_part: false,
        correctable_part_ids: [],
      },
    }),
  );
  await page.route(`${API_ORIGIN}/api/v1/work-orders/${WO}/outcome`, (route) =>
    answer(route, 200, {
      data: {
        work_order_id: WO,
        outcome: null,
        work_order_version: 9,
        can_sign_off: false,
        can_report_problem: false,
      },
    }),
  );
  await page.route(`${API_ORIGIN}/api/v1/work-orders/${WO}/review`, async (route) => {
    if (stub.hold !== undefined) await stub.hold;
    if (stub.reviewDown === true) {
      await answer(route, 503, failure(503, 'DATABASE_UNAVAILABLE'));
      return;
    }
    await (stub.review === 'none'
      ? answer(route, 403, failure(403, 'AUTH_FORBIDDEN'))
      : answer(route, 200, reviewBody(stub)));
  });
  await page.route(`${API_ORIGIN}/api/v1/reviews/${REVIEW}/submit`, async (route) => {
    if (route.request().method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: CORS });
      return;
    }
    const body = route.request().postDataJSON() as {
      expected_version: number;
      answers: Record<string, string>;
    };
    stub.sent.push({ key: route.request().headers()['idempotency-key'], body });
    if (stub.submit === 'abort') {
      await route.abort('internetdisconnected');
      return;
    }
    if (stub.submit.status !== 200) {
      await answer(
        route,
        stub.submit.status,
        failure(stub.submit.status, stub.submit.code ?? 'INTERNAL_UNEXPECTED'),
      );
      return;
    }
    stub.review = 'SUBMITTED';
    stub.version += 1;
    stub.answers = { ...NONE, ...body.answers };
    await answer(route, 200, reviewBody(stub));
  });
  return stub;
}

const open = (page: Page) => page.goto(`/service/${REQUEST}/complete`);
const submits = (stub: Stub) => stub.calls.filter((c) => c.startsWith('POST '));

test('no request for this person (none made, or not theirs): no feedback section, nothing sent', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, { review: 'none' });
  await open(page);
  await expect(page.getByTestId('completion-outcome')).toBeVisible();
  await expect(page.getByTestId('completion-feedback')).toHaveCount(0);
  expect(stub.calls).toContain(`GET /api/v1/work-orders/${WO}/review`);
  expect(submits(stub)).toEqual([]);
});

test("P4-9: the founder's five questions, none preselected; Send (keyboard) sends once with the read version, a key and only the answers chosen; the outcome from the 200; no second send is offered", async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const stub = await install(page);
  await open(page);
  const section = page.getByTestId('completion-feedback');
  await expect(section.locator('legend')).toHaveText(QUESTIONS);
  await expect(section.locator('input[type="radio"]')).toHaveCount(14);
  await expect(section.locator('input[type="radio"]:checked')).toHaveCount(0);
  await expect(section.locator('textarea, input[type="text"]')).toHaveCount(0);
  await checkAccessibility();
  // feedback is asked for only after this person's sign-off: the page says that they gave it
  await expect(page.getByTestId('completion-signoff-signed')).toBeVisible();
  // no answer chosen: nothing is sent, nobody is thanked, and the page says what is missing
  await page.getByTestId('completion-feedback-send').click();
  const notice = page.getByTestId('completion-feedback-notice');
  await expect(notice).toHaveText(
    'Choose an answer to at least one question first. Nothing was sent.',
  );
  await expect(notice).toBeFocused();
  expect(stub.sent).toEqual([]);
  await page.getByTestId('completion-feedback-arrived_in_window-NO').check();
  await page.getByTestId('completion-feedback-problem_fixed-TOO_EARLY_TO_TELL').check();
  await page.getByTestId('completion-feedback-send').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('completion-feedback-notice')).toHaveText(
    'Fixora has your feedback. Thank you.',
  );
  expect(stub.sent).toEqual([
    {
      key: expect.any(String) as unknown,
      body: {
        expected_version: 1,
        answers: { arrived_in_window: 'NO', problem_fixed: 'TOO_EARLY_TO_TELL' },
      },
    },
  ]);
  await expect(page.getByTestId('completion-feedback-form')).toHaveCount(0);
  await expect(page.getByTestId('completion-feedback-send')).toHaveCount(0);
  // the answers are not repeated on the page
  await expect(section).not.toContainText('Too early to tell');
  expect(submits(stub)).toHaveLength(1);
});

test('already sent: one line, no form; a second submission refused 409 re-reads and records nothing', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const sent = await install(page, { review: 'SUBMITTED', version: 2 });
  await open(page);
  await expect(page.getByTestId('completion-feedback-sent')).toHaveText(
    'Fixora has your feedback. Thank you.',
  );
  await expect(page.getByTestId('completion-feedback-form')).toHaveCount(0);
  expect(submits(sent)).toEqual([]);

  // another tab still showed the request: the server refuses the second submission
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  const stale = await install(page, {
    submit: { status: 409, code: 'ENGAGEMENT_INVALID_STATE_TRANSITION' },
  });
  await open(page);
  await page.getByTestId('completion-feedback-would_book_again-YES').check();
  await page.getByTestId('completion-feedback-send').click();
  await expect(page.getByTestId('completion-feedback-notice')).toHaveAttribute(
    'data-kind',
    'conflict',
  );
  expect(stale.sent).toHaveLength(1);
});

test('a refused submission while the request cannot be read again: Try again reads it, and the page then says so', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, {
    submit: { status: 409, code: 'ENGAGEMENT_INVALID_STATE_TRANSITION' },
  });
  await open(page);
  await page.getByTestId('completion-feedback-would_book_again-YES').check();
  let down = true;
  await page.route(`${API_ORIGIN}/api/v1/work-orders/${WO}/review`, (route) =>
    down ? answer(route, 503, failure(503, 'DATABASE_UNAVAILABLE')) : route.fallback(),
  );
  await page.getByTestId('completion-feedback-send').click();
  const notice = page.getByTestId('completion-feedback-notice');
  await expect(notice).toHaveText(
    'Nothing new was recorded. The newest details could not be read just now. Try again in a moment.',
  );
  down = false;
  const again = page.getByTestId('completion-feedback-read-again');
  await again.click();
  await expect(notice).toHaveText(
    'Nothing new was recorded. This page now shows what Fixora has on record. Check it, then try again.',
  );
  await expect(again).toHaveCount(0);
  await expect(notice).toBeFocused();
  // reading again sends nothing, and the answer picked is kept
  expect(stub.sent).toHaveLength(1);
  await expect(page.getByTestId('completion-feedback-would_book_again-YES')).toBeChecked();
});

test('feedback refused as out of date can be sent again only with the new version, and the page says why it waits', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, {
    submit: { status: 409, code: 'ENGAGEMENT_VERSION_CONFLICT' },
  });
  await open(page);
  await page.getByTestId('completion-feedback-would_book_again-YES').check();
  let release = (): void => undefined;
  stub.hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  stub.version = 2;
  const send = page.getByTestId('completion-feedback-send');
  await send.click();
  await expect(page.getByTestId('completion-feedback-region')).toHaveText(
    'This changed in the meantime. Reading it again.',
  );
  await send.evaluate((element: HTMLButtonElement) => {
    element.click();
  });
  await expect(send).toBeDisabled();
  await checkAccessibility();
  expect(stub.sent.map(({ body }) => body)).toMatchObject([{ expected_version: 1 }]);
  release();
  delete stub.hold;
  const notice = page.getByTestId('completion-feedback-notice');
  await expect(notice).toHaveAttribute('data-kind', 'conflict');
  await expect(notice).toBeFocused();
  // what was chosen is still there
  await expect(page.getByTestId('completion-feedback-would_book_again-YES')).toBeChecked();
  stub.submit = { status: 200 };
  await send.click();
  await expect(notice).toHaveAttribute('data-kind', 'sent');
  expect(stub.sent.map(({ body }) => body)).toMatchObject([
    { expected_version: 1 },
    { expected_version: 2 },
  ]);
});

test('feedback refused as out of date and not read again: the page does not say it shows the newest', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, {
    submit: { status: 409, code: 'ENGAGEMENT_VERSION_CONFLICT' },
  });
  await open(page);
  await page.getByTestId('completion-feedback-would_book_again-YES').check();
  stub.reviewDown = true;
  const send = page.getByTestId('completion-feedback-send');
  await send.click();
  const notice = page.getByTestId('completion-feedback-notice');
  await expect(notice).toHaveText(
    'Nothing new was recorded. The newest details could not be read just now. Try again in a moment.',
  );
  // sending again reads the request again too
  delete stub.reviewDown;
  await send.click();
  await expect(notice).toContainText('This page now shows what Fixora has on record.');
  await expect(page.getByTestId('completion-feedback-would_book_again-YES')).toBeChecked();
});

test('offline: nothing is sent and the page says it needs a connection; back online, Send sends once', async ({
  page,
  context,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page);
  await open(page);
  await expect(page.getByTestId('completion-feedback-form')).toBeVisible();
  await page.getByTestId('completion-feedback-area_left_clean-YES').check();
  await context.setOffline(true);
  await page.getByTestId('completion-feedback-send').click();
  await expect(page.getByTestId('completion-feedback-notice')).toHaveAttribute(
    'data-kind',
    'offline',
  );
  expect(stub.sent).toEqual([]);
  await context.setOffline(false);
  await page.getByTestId('completion-feedback-send').click();
  await expect(page.getByTestId('completion-feedback-notice')).toHaveAttribute('data-kind', 'sent');
  expect(stub.sent).toHaveLength(1);
});

/*
 * FIX-HO-020 AC-1, AC-2 (plan D-2, D-6): the E2E composition does not feed Engagement's consumers, so
 * no feedback request is made after a live sign-off (`ho-020-a11y-service-live.spec.ts`); the
 * feedback section's accessibility checks and its `review_submitted` event are proved here.
 */
test('FIX-HO-020: the feedback section passes the agreed checks at both widths; review_submitted carries the correlation id of the submit and nothing else of the review', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const reports = collectReports(page);
  const submitted: (string | undefined)[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith(`/reviews/${REVIEW}/submit`))
      submitted.push(request.headers()['x-correlation-id']);
  });
  await install(page);
  await open(page);
  for (const size of [PHONE, DESKTOP]) {
    await page.setViewportSize(size);
    await expect(page.getByTestId('completion-feedback-form')).toBeVisible();
    expect(await axe(page)).toEqual([]);
    expect(await structural(page, size === PHONE)).toEqual([]);
  }
  expect(await keyboard(page)).toEqual([]);
  await page.getByTestId('completion-feedback-would_book_again-YES').check();
  await page.getByTestId('completion-feedback-send').click();
  await expect(page.getByTestId('completion-feedback-notice')).toHaveAttribute('data-kind', 'sent');
  await expect.poll(() => reports.some((r) => r.name === 'review_submitted')).toBe(true);
  const events = reports.filter((r) => r.name === 'review_submitted');
  expect(submitted).toHaveLength(1);
  expect(events).toEqual([
    {
      kind: 'funnel',
      name: 'review_submitted',
      route: '/service/[requestId]/complete',
      correlationId: submitted[0],
      app: 'homeowner',
      version: expect.any(String) as unknown,
      sessionId: expect.stringMatching(/^[0-9a-f-]{36}$/) as unknown,
    },
  ]);
  const text = JSON.stringify(reports);
  for (const secret of [REQUEST, WO, REVIEW, 'YES', 'would_book_again']) {
    expect(text).not.toContain(secret);
  }
});
