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
 * FIX-HO-014 Part 1 against a STUBBED API origin, for the states the real composition cannot reach
 * cheaply (a corrected finding, a recorded outcome, a refusal, an unreadable body, offline, a priced
 * scope that must never be read). Every 2xx body is held to the published contract by the control
 * server (FIX-FUL-007 review m4). The unmocked journey is `ho-014-completion-live.spec.ts`.
 * Hand-offs H-6 and H-8: the sign-off and "report a problem" controls in the states the real
 * composition cannot reach on demand (a production-like read with no statement, a 422, a refused
 * send, a lost send, the browser offline, the text bound).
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
const C1 = '99999999-4444-4444-8444-444444444441';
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
  /** H-6, H-8: the outcome read's version and statements. */
  version: number;
  canSignOff: boolean;
  canReport: boolean;
  /** What the sign-off and concern routes answer: a status and code, or a lost answer. */
  signoff: { status: number; code?: string } | 'abort';
  concern: { status: number; code?: string } | 'abort';
  /** Every command the page sent, with its key and body. */
  readonly sent: { path: string; key: string | undefined; body: unknown }[];
  /** When set, the outcome read waits for it before answering (a re-read that has not landed yet). */
  outcomeGate: Promise<void> | null;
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
    version: 7,
    canSignOff: false,
    canReport: false,
    signoff: { status: 200 },
    concern: { status: 200 },
    sent: [],
    outcomeGate: null,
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
  await page.route(`${API_ORIGIN}/api/v1/work-orders/${WO}/outcome`, async (route) => {
    if (stub.outcomeGate !== null && route.request().method() !== 'OPTIONS') await stub.outcomeGate;
    await refusedOr(route, {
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
      // FIX-HO-014 Part 2 and H-8: the version and the server's two statements
      work_order_version: stub.version,
      can_sign_off: stub.canSignOff,
      can_report_problem: stub.canReport,
    });
  });
  // H-6, H-8: the two commands; each send is recorded with its key and body
  await page.route(
    new RegExp(`${API_ORIGIN}/api/v1/work-orders/${WO}/(signoff|concerns)$`),
    async (route) => {
      if (route.request().method() === 'OPTIONS') {
        await route.fulfill({ status: 204, headers: CORS });
        return;
      }
      const path = new URL(route.request().url()).pathname;
      stub.sent.push({
        path,
        key: route.request().headers()['idempotency-key'],
        body: route.request().postDataJSON() as unknown,
      });
      const isSignoff = path.endsWith('/signoff');
      const answerWith = isSignoff ? stub.signoff : stub.concern;
      if (answerWith === 'abort') {
        await route.abort('internetdisconnected');
        return;
      }
      if (answerWith.status !== 200) {
        await answer(
          route,
          answerWith.status,
          failure(answerWith.status, answerWith.code ?? 'INTERNAL_UNEXPECTED'),
        );
        return;
      }
      const body = route.request().postDataJSON() as { statement?: string };
      stub.version += 1;
      if (isSignoff) {
        stub.state = 'CUSTOMER_REVIEW';
        stub.canSignOff = false;
      }
      await answer(route, 200, {
        data: {
          work_order: {
            id: WO,
            service_request_id: REQUEST,
            state: stub.state,
            state_changed_at: AT,
            version: stub.version,
          },
          ...(isSignoff
            ? {}
            : {
                customer_concern: {
                  id: C1,
                  work_order_id: WO,
                  statement: body.statement ?? '',
                  reported_at: AT,
                },
              }),
        },
      });
    },
  );
  // FIX-HO-014 Part 4: no feedback request for this person (its states are ho-014-feedback.spec.ts)
  await page.route(`${API_ORIGIN}/api/v1/work-orders/${WO}/review`, (route) =>
    answer(route, 403, failure(403, 'AUTH_FORBIDDEN')),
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
  // H-6, H-8: a refused reader sees neither control
  await expect(page.getByTestId('completion-problem')).toHaveCount(0);
  await expect(page.locator('main textarea')).toHaveCount(0);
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

const signoffPath = `/api/v1/work-orders/${WO}/signoff`;
const concernPath = `/api/v1/work-orders/${WO}/concerns`;
const outcomeReads = (stub: Stub) =>
  stub.calls.filter((c) => c === `GET /api/v1/work-orders/${WO}/outcome`);

test('H-6: the creator signs off: the interim statement is labelled; Sign off opens the confirm state and sends nothing; Confirm (keyboard) sends once with expected_version and a key; the outcome only from the 200; the page re-reads and offers no second sign-off', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, { canSignOff: true, canReport: true });
  await open(page);
  const section = page.getByTestId('completion-signoff');
  await expect(section.getByRole('note')).toHaveText('INTERIM — pending counsel review');
  await expect(page.getByTestId('completion-signoff-statement')).toHaveText(
    'The work was completed as described.',
  );
  await checkAccessibility();
  await page.getByTestId('completion-signoff-choose').click();
  // the confirm heading takes focus; nothing is sent yet
  await expect(page.getByRole('heading', { name: 'You are about to sign off' })).toBeFocused();
  expect(stub.sent).toEqual([]);
  await checkAccessibility();
  // Go back sends nothing and returns focus to the control that opened it
  await page.getByTestId('completion-signoff-back').click();
  await expect(page.getByTestId('completion-signoff-choose')).toBeFocused();
  expect(stub.sent).toEqual([]);
  // keyboard only: open, then confirm
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('completion-signoff-confirm')).toBeVisible();
  await page.getByTestId('completion-signoff-send').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('completion-action-notice')).toHaveText(
    'Fixora recorded your sign-off.',
  );
  await expect(page.getByTestId('completion-action-notice')).toBeFocused();
  expect(stub.sent).toEqual([
    {
      path: signoffPath,
      key: expect.any(String) as unknown as string,
      body: { expected_version: 7 },
    },
  ]);
  // the re-read states no second sign-off, and the page says that this person signed off
  await expect(page.getByTestId('completion-signoff-signed')).toHaveText(
    'Your sign-off on this work is recorded.',
  );
  await expect(page.getByTestId('completion-signoff-not-offered')).toHaveCount(0);
  // whether Fixora asks for feedback is read only now: before the sign-off it cannot
  const at = (call: string) => stub.calls.indexOf(call);
  const review = `GET /api/v1/work-orders/${WO}/review`;
  await expect.poll(() => at(review)).toBeGreaterThan(at(`POST ${signoffPath}`));
  await expect(page.getByTestId('completion-signoff-choose')).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText(MONEY);
  await checkAccessibility();
});

test('H-6: a stale version (409) records nothing, says so and re-reads; a 422 (no approved statement) is explained and records nothing; production-like (can_sign_off false) has no sign-off control while report a problem stays offered', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, {
    canSignOff: true,
    canReport: true,
    signoff: { status: 409, code: 'VERSION_CONFLICT' },
  });
  await open(page);
  const readsBefore = outcomeReads(stub).length;
  await page.getByTestId('completion-signoff-choose').click();
  await page.getByTestId('completion-signoff-send').click();
  await expect(page.getByTestId('completion-action-notice')).toHaveAttribute(
    'data-kind',
    'conflict',
  );
  await expect(page.getByTestId('completion-action-notice')).toContainText('Nothing was recorded.');
  await expect(page.getByTestId('completion-action-notice')).not.toContainText('recorded your');
  await expect.poll(() => outcomeReads(stub).length).toBeGreaterThan(readsBefore);
  expect(stub.sent).toHaveLength(1);

  stub.signoff = { status: 422, code: 'SERVICE_SIGNOFF_STATEMENT_NOT_APPROVED' };
  await page.getByTestId('completion-signoff-choose').click();
  await page.getByTestId('completion-signoff-send').click();
  await expect(page.getByTestId('completion-action-notice')).toHaveText(
    'Sign-off is not available in this app yet. Nothing was recorded.',
  );

  // production-like: the server serves no statement, so the read says can_sign_off false
  stub.canSignOff = false;
  await page.evaluate(() => {
    window.dispatchEvent(new Event('online'));
  });
  await expect(page.getByTestId('completion-signoff-not-offered')).toBeVisible();
  await expect(page.getByTestId('completion-signoff-interim')).toHaveCount(0);
  await expect(page.getByTestId('completion-signoff-statement')).toHaveCount(0);
  await expect(page.getByTestId('completion-problem-open')).toBeVisible();
});

test('H-6: a stale version (409) while the work cannot be read again: the page never says that it shows the newest', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, {
    canSignOff: true,
    canReport: true,
    signoff: { status: 409, code: 'VERSION_CONFLICT' },
  });
  await open(page);
  await page.getByTestId('completion-signoff-choose').click();
  stub.refuse = { status: 503, code: 'DATABASE_UNAVAILABLE' };
  await page.getByTestId('completion-signoff-send').click();
  const notice = page.getByTestId('completion-action-notice');
  await expect(notice).toContainText(
    'Nothing was recorded. The work changed in the meantime. The newest details could not be read just now.',
  );
  await expect(notice).not.toContainText('now shows');
  stub.refuse = null;
  await page.evaluate(() => {
    window.dispatchEvent(new Event('online'));
  });
  await expect(notice).toContainText(
    'This page now shows what Fixora has on record. Check it, then try again.',
  );
});

test('H-6, H-8 offline never commits: with the browser offline nothing is sent and the page says it needs a connection; a lost send keeps its key, and the next confirm sends the same key', async ({
  page,
  context,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, { canSignOff: true, canReport: true });
  await open(page);
  await expect(page.getByTestId('completion-signoff-choose')).toBeVisible();
  await context.setOffline(true);
  await page.getByTestId('completion-signoff-choose').click();
  await page.getByTestId('completion-signoff-send').click();
  await expect(page.getByTestId('completion-action-notice')).toContainText('needs a connection');
  expect(stub.sent).toEqual([]);
  // the confirm state stays for the same attempt
  await expect(page.getByTestId('completion-signoff-confirm')).toBeVisible();
  // review MINOR-4: focus stays on the confirm button, so the person confirms again by keyboard
  await expect(page.getByTestId('completion-signoff-send')).toBeFocused();
  await context.setOffline(false);

  // online, but the answer is lost: never shown as recorded; the same key on the next confirm
  stub.signoff = 'abort';
  await page.getByTestId('completion-signoff-send').click();
  await expect(page.getByTestId('completion-action-notice')).toContainText('needs a connection');
  await expect(page.getByTestId('completion-action-notice')).not.toContainText('recorded your');
  const lost = stub.sent.length;
  expect(lost).toBeGreaterThanOrEqual(1);
  await expect(page.getByTestId('completion-signoff-send')).toBeFocused();
  stub.signoff = { status: 200 };
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('completion-action-notice')).toHaveText(
    'Fixora recorded your sign-off.',
  );
  expect(new Set(stub.sent.map((p) => p.key)).size).toBe(1);
  expect(new Set(stub.sent.map((p) => JSON.stringify(p.body)))).toEqual(
    new Set([JSON.stringify({ expected_version: 7 })]),
  );
});

test('H-8: report a problem: the labelled field with its counter; Review opens the confirm state with the exact text; Confirm sends expected_version and the statement once; the outcome only from the 200; a 403 records nothing', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, {
    canReport: true,
    concern: { status: 403, code: 'AUTH_FORBIDDEN' },
  });
  await open(page);
  await expect(page.getByTestId('completion-signoff-not-offered')).toBeVisible();
  await page.getByTestId('completion-problem-open').click();
  const field = page.getByLabel('What is the problem?');
  await expect(field).toBeFocused();
  await field.fill('The cabinet floor is wet again.');
  await expect(page.getByTestId('completion-problem-count')).toHaveText(
    '31 of 4000 characters used',
  );
  await checkAccessibility();
  await page.getByTestId('completion-problem-review').click();
  await expect(
    page.getByRole('heading', { name: 'You are about to send this to Fixora' }),
  ).toBeFocused();
  await expect(page.getByTestId('completion-problem-confirm-text')).toHaveText(
    'The cabinet floor is wet again.',
  );
  expect(stub.sent).toEqual([]);
  await checkAccessibility();
  await page.getByTestId('completion-problem-send').click();
  await expect(page.getByTestId('completion-action-notice')).toHaveText(
    'You do not have access to do this. Nothing was recorded.',
  );

  stub.concern = { status: 200 };
  // the text is kept after a refusal; Review and confirm again
  await expect(field).toHaveValue('The cabinet floor is wet again.');
  await page.getByTestId('completion-problem-review').click();
  await page.getByTestId('completion-problem-send').click();
  await expect(page.getByTestId('completion-action-notice')).toHaveText(
    'Fixora recorded what you sent. A person at Fixora reads it.',
  );
  expect(stub.sent.map((p) => [p.path, p.body])).toEqual([
    [concernPath, { expected_version: 7, statement: 'The cabinet floor is wet again.' }],
    [concernPath, { expected_version: 7, statement: 'The cabinet floor is wet again.' }],
  ]);
  // the form closed and its text is gone; the control is offered again from the re-read
  await expect(page.locator('main textarea')).toHaveCount(0);
  await expect(page.getByTestId('completion-problem-open')).toBeVisible();
  await expect(page.locator('main')).not.toContainText(MONEY);
});

test('a report refused after a try without an answer: the page asks to check first, and does not say that nothing was recorded', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, {
    canReport: true,
    concern: { status: 500, code: 'INTERNAL_UNEXPECTED' },
  });
  await open(page);
  await page.getByTestId('completion-problem-open').click();
  await page.getByLabel('What is the problem?').fill('The cabinet floor is wet again.');
  await page.getByTestId('completion-problem-review').click();
  await page.getByTestId('completion-problem-send').click();
  await expect(page.locator('main [data-state="unexpected"]')).toBeVisible();
  stub.concern = { status: 403, code: 'AUTH_FORBIDDEN' };
  await page.getByTestId('completion-problem-send').click();
  await expect(page.locator('main [data-state="key_reused"]')).toContainText(
    'Check before you try again',
  );
  await expect(page.locator('main')).not.toContainText('Nothing was recorded');
});

test('H-8 bounded text: an empty statement and one over 4000 characters are stopped by Review with an error summary and nothing is sent; exactly 4000 characters reach the confirm state', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, { canReport: true });
  await open(page);
  await page.getByTestId('completion-problem-open').click();
  const field = page.getByLabel('What is the problem?');
  await field.fill('   ');
  await page.getByTestId('completion-problem-review').click();
  const summary = page.getByTestId('completion-problem-summary');
  await expect(summary).toBeFocused();
  await expect(summary).toContainText('Enter what the problem is.');
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  await checkAccessibility();
  // the summary links the field
  await summary.getByRole('link').click();
  await expect(field).toBeFocused();

  await field.fill('x'.repeat(4001));
  await expect(page.getByTestId('completion-problem-count')).toHaveText(
    '4001 of 4000 characters used',
  );
  await page.getByTestId('completion-problem-review').click();
  await expect(summary).toContainText('Use 4000 characters or fewer.');
  expect(stub.sent).toEqual([]);

  await field.fill('x'.repeat(4000));
  await page.getByTestId('completion-problem-review').click();
  await expect(page.getByTestId('completion-problem-confirm')).toBeVisible();
  // Go back keeps the text and returns to the form's Review button
  await page.getByTestId('completion-problem-back').click();
  await expect(page.getByTestId('completion-problem-review')).toBeFocused();
  await expect(field).toHaveValue('x'.repeat(4000));
  expect(stub.sent).toEqual([]);
});

/** The revalidating load reads again on `online`, as after a reconnect or a poll. */
const reread = (page: Page) =>
  page.evaluate(() => {
    window.dispatchEvent(new Event('online'));
  });

test('review MAJOR-1: a re-read stating another version closes the open confirm state, says so and moves focus to the notice; a re-read withdrawing the offer does the same; nothing is sent', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, { canSignOff: true, canReport: true, version: 1 });
  await open(page);
  await page.getByTestId('completion-signoff-choose').click();
  await expect(page.getByTestId('completion-signoff-confirm')).toBeVisible();
  stub.version = 2;
  await reread(page);
  await expect(page.getByTestId('completion-action-notice')).toHaveAttribute(
    'data-kind',
    'confirm_closed',
  );
  await expect(page.getByTestId('completion-action-notice')).toBeFocused();
  await expect(page.getByTestId('completion-signoff-confirm')).toHaveCount(0);
  await expect(page.getByTestId('completion-signoff-send')).toHaveCount(0);

  // the problem confirm at version 2, then the read withdraws the offer (same version)
  await page.getByTestId('completion-problem-open').click();
  await page.getByLabel('What is the problem?').fill('Water on the floor.');
  await page.getByTestId('completion-problem-review').click();
  await expect(page.getByTestId('completion-problem-confirm')).toBeVisible();
  stub.canReport = false;
  await reread(page);
  await expect(page.getByTestId('completion-problem-not-offered')).toBeVisible();
  await expect(page.getByTestId('completion-problem-send')).toHaveCount(0);
  await expect(page.getByTestId('completion-action-notice')).toHaveAttribute(
    'data-kind',
    'confirm_closed',
  );

  // the sign-off offer withdrawn while its confirm is open
  await page.getByTestId('completion-signoff-choose').click();
  await expect(page.getByTestId('completion-signoff-confirm')).toBeVisible();
  stub.canSignOff = false;
  await reread(page);
  await expect(page.getByTestId('completion-signoff-not-offered')).toBeVisible();
  await expect(page.getByTestId('completion-signoff-send')).toHaveCount(0);
  expect(stub.sent).toEqual([]);
  expect(stub.calls.filter((c) => c.startsWith('POST '))).toEqual([]);
});

test('review MAJOR-1: after a 200 no new attempt opens until a read newer than the send has landed', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, { canReport: true });
  await open(page);
  await page.getByTestId('completion-problem-open').click();
  await page.getByLabel('What is the problem?').fill('First report.');
  await page.getByTestId('completion-problem-review').click();
  // hold every outcome read from now on: the re-read after the 200 has not landed
  let release: () => void = () => undefined;
  stub.outcomeGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.getByTestId('completion-problem-send').click();
  await expect(page.getByTestId('completion-action-notice')).toHaveText(
    'Fixora recorded what you sent. A person at Fixora reads it.',
  );
  await expect(page.getByTestId('completion-problem-open')).toBeDisabled();
  await page.waitForTimeout(500);
  await expect(page.getByTestId('completion-problem-open')).toBeDisabled();
  stub.outcomeGate = null;
  release();
  await expect(page.getByTestId('completion-problem-open')).toBeEnabled();
  // the next attempt is made at the version the newer read stated
  await page.getByTestId('completion-problem-open').click();
  await page.getByLabel('What is the problem?').fill('Second report.');
  await page.getByTestId('completion-problem-review').click();
  await page.getByTestId('completion-problem-send').click();
  await expect(page.getByTestId('completion-action-notice')).toHaveText(
    'Fixora recorded what you sent. A person at Fixora reads it.',
  );
  expect(stub.sent.map((p) => (p.body as { expected_version: number }).expected_version)).toEqual([
    7, 8,
  ]);
});

test('review MAJOR-2: two clicks dispatched in the same tick on a confirm button send ONE command', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, { canSignOff: true, canReport: true });
  await open(page);
  await page.getByTestId('completion-signoff-choose').click();
  await expect(page.getByTestId('completion-signoff-send')).toBeEnabled();
  await page.evaluate(() => {
    const button = document.querySelector<HTMLButtonElement>(
      '[data-testid="completion-signoff-send"]',
    );
    button?.click();
    button?.click();
  });
  await expect(page.getByTestId('completion-action-notice')).toHaveText(
    'Fixora recorded your sign-off.',
  );
  await page.waitForTimeout(500);
  expect(stub.sent.map((p) => p.path)).toEqual([signoffPath]);
});

test('review MINOR-3: the statement leaves the device only in the POST body: not in the console, local or session storage, nor in any URL', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const MARKER = `leak-marker-${String(Date.now())}-zq`;
  const consoleLines: string[] = [];
  page.on('console', (message) => consoleLines.push(message.text()));
  const urls: string[] = [];
  page.on('request', (request) => urls.push(request.url()));
  const stub = await install(page, { canReport: true });
  await open(page);
  await page.getByTestId('completion-problem-open').click();
  await page.getByLabel('What is the problem?').fill(`The sink drips. ${MARKER}`);
  await page.getByTestId('completion-problem-review').click();
  await page.getByTestId('completion-problem-send').click();
  await expect(page.getByTestId('completion-action-notice')).toHaveText(
    'Fixora recorded what you sent. A person at Fixora reads it.',
  );
  const stored = await page.evaluate(() =>
    JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage), document.cookie]),
  );
  expect(stored).not.toContain(MARKER);
  expect(consoleLines.join('\n')).not.toContain(MARKER);
  expect(urls.join('\n')).not.toContain(MARKER);
  // the one place it went: the POST body
  expect(stub.sent.filter((p) => JSON.stringify(p.body).includes(MARKER))).toHaveLength(1);
  // and it is not left on the page once recorded (the form closed and its text cleared)
  await expect(page.locator('main')).not.toContainText(MARKER);
});

test('review MINOR-4: a failed send (503) leaves the confirm state open with focus on its confirm button; Enter sends again with the same key', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, {
    canSignOff: true,
    canReport: true,
    signoff: { status: 503, code: 'DATABASE_UNAVAILABLE' },
  });
  await open(page);
  await page.getByTestId('completion-signoff-choose').click();
  await page.getByTestId('completion-signoff-send').click();
  await expect(page.locator('[data-state="unavailable"]')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('completion-signoff-send')).toBeFocused();
  stub.signoff = { status: 200 };
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('completion-action-notice')).toHaveText(
    'Fixora recorded your sign-off.',
  );
  expect(new Set(stub.sent.map((p) => p.key)).size).toBe(1);
});

test('text at 200% on the smallest phone: the completed work, signing off and reporting fit, with one way back', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  await install(page, { canSignOff: true, canReport: true, outcome: 'The trap was replaced.' });
  await open(page);
  await expect(page.getByTestId('completion-request-link')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Back to your request' })).toHaveCount(1);
  expect(await largeTextProblems(page)).toEqual([]);
});

test('on a phone a sign-off that did not go through says so beside its button', async ({
  page,
  context,
  signInAs,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signInAs('homeowner');
  const stub = await install(page, { canSignOff: true, canReport: true });
  await open(page);
  await page.getByTestId('completion-signoff-choose').click();
  const send = page.getByTestId('completion-signoff-send');
  await context.setOffline(true);
  await send.click();
  await expect(page.getByTestId('completion-action-notice')).toBeInViewport();
  await expect(send).toBeFocused();
  await context.setOffline(false);
  stub.signoff = { status: 503, code: 'DATABASE_UNAVAILABLE' };
  await send.click();
  await expect(page.locator('[data-state="unavailable"]')).toBeInViewport({ timeout: 15_000 });
  // recorded: the confirm state is gone, and the page's top says so
  stub.signoff = { status: 200 };
  await send.click();
  await expect(page.getByTestId('completion-action-notice')).toHaveText(
    'Fixora recorded your sign-off.',
  );
  await expect(page.getByTestId('completion-action-notice')).toBeInViewport();
});
