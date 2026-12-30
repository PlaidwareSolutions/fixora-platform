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
 * FIX-HO-012 against a STUBBED API origin, for the states the real composition cannot reach cheaply
 * (a stale proposal, a priced body, a refused or lost send, an unreadable body). Every 2xx body is
 * held to the published contract by the control server (FIX-FUL-007 review m4); nothing here is
 * served off contract. The unmocked journey is `ho-012-scope-change-live.spec.ts`.
 */
test.describe.configure({ timeout: 60_000 });
test.use({ timezoneId: 'UTC' });

const REQUEST = '33333333-3333-4333-8333-333333333333';
const APPT = '44444444-4444-4444-8444-444444444444';
const WO = '55555555-5555-4555-8555-555555555555';
const OTHER = '66666666-6666-4666-8666-666666666666';
const V1 = '77777777-7777-4777-8777-777777777771';
const V2 = '77777777-7777-4777-8777-777777777772';
const V3 = '77777777-7777-4777-8777-777777777773';
const CHANGE = '88888888-8888-4888-8888-888888888888';
const AT = '2030-03-01T15:30:00.000Z';
const CORS = {
  'access-control-allow-origin': WEB_ORIGIN,
  'access-control-expose-headers': 'x-correlation-id,idempotency-replayed',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'GET,POST,OPTIONS',
};
const PRICE = {
  total: { amount_minor: 12500, currency: 'USD' },
  lines: [{ kind: 'LABOR', amount: { amount_minor: 12500, currency: 'USD' } }],
};
/** FIX-HO-022: the proposed version's price (labor and materials), and the change the server states. */
const PROPOSED_PRICE = {
  total: { amount_minor: 16050, currency: 'USD' },
  lines: [
    { kind: 'LABOR', amount: { amount_minor: 12500, currency: 'USD' } },
    { kind: 'MATERIALS', amount: { amount_minor: 3550, currency: 'USD' } },
  ],
};
const PRICE_CHANGE = { amount_minor: 3550, currency: 'USD' };

interface Stub {
  requestState: string;
  state: string;
  pending: { version: number; proposedId: string; proposedText: string; id?: string } | null;
  canApprove: boolean;
  canReject: boolean;
  priced: boolean;
  /** FIX-HO-022: the change the server states beside two prices (a wrong one makes the body unreadable). */
  priceChange: { amount_minor: number; currency: string };
  statusWorkOrder: string;
  /** What the next decision POST answers: a status and an error code, or `abort` (no answer). */
  decision: { status: number; code?: string } | 'abort';
  /** Every decision POST: its path, key and body. */
  readonly sent: { path: string; key: string | undefined; body: unknown }[];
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
    requestState: 'SCHEDULED',
    state: 'SCOPE_CHANGE_PENDING',
    pending: { version: 2, proposedId: V2, proposedText: 'Clear the line and replace the trap' },
    canApprove: true,
    canReject: true,
    priced: false,
    priceChange: PRICE_CHANGE,
    statusWorkOrder: WO,
    decision: { status: 200 },
    sent: [],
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
  await page.route(`${API_ORIGIN}/api/v1/service-requests/${REQUEST}/work-orders`, (route) =>
    answer(route, 200, {
      data: {
        work_orders: [
          {
            id: WO,
            service_request_id: REQUEST,
            state: stub.state,
            state_changed_at: AT,
            version: 3,
          },
        ],
      },
    }),
  );
  await page.route(`${API_ORIGIN}/api/v1/work-orders/${WO}/approval-status`, (route) =>
    answer(route, 200, {
      data: {
        work_order_id: stub.statusWorkOrder,
        work_order_state: stub.state,
        pending:
          stub.pending === null
            ? null
            : {
                scope_change_id: stub.pending.id ?? CHANGE,
                version: stub.pending.version,
                requested_at: AT,
                base_scope_version_id: V1,
                base_work_description: 'Clear the condensate line',
                proposed_scope_version_id: stub.pending.proposedId,
                proposed_work_description: stub.pending.proposedText,
                base_price: stub.priced ? PRICE : null,
                proposed_price: stub.priced ? PROPOSED_PRICE : null,
                price_change: stub.priced ? stub.priceChange : null,
              },
        last_decision: null,
        can_approve_scope_change: stub.pending !== null && stub.canApprove,
        can_reject_scope_change: stub.pending !== null && stub.canReject,
      },
    }),
  );
  await page.route(
    new RegExp(`${API_ORIGIN}/api/v1/work-orders/${WO}/scope-changes/[^/]+/(approve|reject)$`),
    async (route) => {
      if (route.request().method() === 'OPTIONS') {
        await route.fulfill({ status: 204, headers: CORS });
        return;
      }
      stub.sent.push({
        path: new URL(route.request().url()).pathname,
        key: route.request().headers()['idempotency-key'],
        body: route.request().postDataJSON() as unknown,
      });
      const decision = stub.decision;
      if (decision === 'abort') {
        await route.abort('internetdisconnected');
        return;
      }
      if (decision.status !== 200) {
        await answer(route, decision.status, failure(decision.status, decision.code ?? 'X'));
        return;
      }
      stub.state = 'IN_PROGRESS';
      stub.pending = null;
      await answer(route, 200, {
        data: {
          work_order: {
            id: WO,
            service_request_id: REQUEST,
            state: 'IN_PROGRESS',
            state_changed_at: AT,
            version: 5,
          },
        },
      });
    },
  );
  return stub;
}

const openChange = (page: Page) => page.goto(`/service/${REQUEST}/scope-change`);

/** Review note-7: an answer is the button, then the confirm state's confirm control. */
async function answerWith(page: Page, answer: 'approve' | 'reject'): Promise<void> {
  await page.getByTestId(answer === 'approve' ? 'change-approve' : 'change-reject').click();
  await expect(page.getByTestId('change-confirm')).toHaveAttribute('data-answer', answer);
  await page.getByTestId('change-confirm-send').click();
}

/** The page re-reads on `online` (the revalidating load), as after a reconnect. */
const reread = (page: Page) =>
  page.evaluate(() => {
    window.dispatchEvent(new Event('online'));
  });

test('invariant 4: a stale proposal (SERVICE_SCOPE_VERSION_STALE) re-reads, shows the conflict and the current change, and records nothing', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, {
    decision: { status: 409, code: 'SERVICE_SCOPE_VERSION_STALE' },
  });
  await openChange(page);
  await expect(page.getByTestId('change-proposed-text')).toHaveText(
    'Clear the line and replace the trap',
  );
  // the server holds a newer proposal than the one this page shows
  stub.pending = { version: 3, proposedId: V3, proposedText: 'Replace the whole drain line' };
  await answerWith(page, 'approve');
  await expect(page.getByTestId('change-conflict')).toContainText(
    'Nothing was recorded from this answer',
  );
  await expect(page.getByTestId('change-proposed-text')).toHaveText('Replace the whole drain line');
  await expect(page.getByTestId('change-outcome')).toHaveCount(0);
  // the send named exactly the change the page had rendered (invariant 4)
  expect(stub.sent).toHaveLength(1);
  expect(stub.sent[0]?.body).toEqual({ expected_version: 2, proposed_scope_version_id: V2 });
  expect(stub.sent[0]?.path).toBe(`/api/v1/work-orders/${WO}/scope-changes/${CHANGE}/approve`);
  await checkAccessibility();
});

test('a stale proposal while the change cannot be read again: the page never says that it shows the newest', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, {
    decision: { status: 409, code: 'SERVICE_SCOPE_VERSION_STALE' },
  });
  await openChange(page);
  await page.getByTestId('change-approve').click();
  // from here on the change is read slowly, and then not at all
  let down = true;
  let answerReads = (): void => undefined;
  const slow = new Promise<void>((resolve) => {
    answerReads = resolve;
  });
  await page.route(`${API_ORIGIN}/api/v1/work-orders/${WO}/approval-status`, async (route) => {
    await slow;
    await (down ? answer(route, 503, failure(503, 'DATABASE_UNAVAILABLE')) : route.fallback());
  });
  await page.getByTestId('change-confirm-send').click();
  const said = page.getByTestId('change-conflict');
  await expect(said).toContainText('Nothing was recorded from this answer');
  await expect(said).toContainText('Reading the newest details.');
  await expect(said).not.toContainText('now shows');
  answerReads();
  await expect(said).toContainText('The newest details could not be read just now');
  await expect(said).not.toContainText('now shows');
  down = false;
  await reread(page);
  await expect(said).toContainText('This page now shows what Fixora has on record');
  // an answer this app cannot read shows nothing newer either
  stub.priced = true;
  stub.priceChange = { ...PRICE_CHANGE, amount_minor: 1 };
  await reread(page);
  await expect(page.getByTestId('change-unreadable')).toBeVisible();
  await expect(said).toContainText('The newest details could not be read just now');
});

test('a recorded answer while the newest state cannot be read: only that is said, and the new state is announced where it always was', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  await install(page);
  await openChange(page);
  const region = page.getByTestId('service-work-region');
  await expect(region).toContainText('is waiting for an answer');
  await region.evaluate((el) => {
    el.dataset.kept = 'yes';
  });
  let down = true;
  await page.route(`${API_ORIGIN}/api/v1/work-orders/${WO}/approval-status`, (route) =>
    down ? answer(route, 503, failure(503, 'DATABASE_UNAVAILABLE')) : route.fallback(),
  );
  await answerWith(page, 'approve');
  await expect(page.getByTestId('change-outcome')).toHaveText(
    'Fixora recorded your approval of the change.',
  );
  await expect(page.getByTestId('service-work-stale')).toContainText('This may be out of date.');
  await expect(page.locator('main')).not.toContainText('is waiting for an answer');
  await expect(page.getByTestId('change-approve')).toHaveCount(0);
  await checkAccessibility();
  down = false;
  await page.getByTestId('service-work-stale').getByRole('button', { name: 'Try again' }).click();
  await expect(region).toContainText('Work in progress');
  // the same region, not a new one that arrives with its words
  await expect(region).toHaveAttribute('data-kept', 'yes');
});

test('FIX-HO-022 D-4, D-5 (gap G-P2a-2): a priced change shows both prices and the change between them, and the change again before an approval is sent', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, { priced: true });
  await openChange(page);
  await expect(page.getByTestId('change-base-price-total')).toHaveText('$125.00');
  await expect(page.getByTestId('change-proposed-price-labor')).toHaveText('$125.00');
  await expect(page.getByTestId('change-proposed-price-materials')).toHaveText('$35.50');
  await expect(page.getByTestId('change-proposed-price-total')).toHaveText('$160.50');
  await expect(page.getByTestId('change-price-change')).toHaveText(
    'Approving this change raises the total by $35.50.',
  );
  await expect(page.getByTestId('not-for-release')).toHaveText('(Placeholder)');
  await checkAccessibility();
  // a decline says no amount again; an approval repeats the change before anything is sent
  await page.getByTestId('change-reject').click();
  await expect(page.getByTestId('change-confirm')).toHaveAttribute('data-answer', 'reject');
  await expect(page.getByTestId('confirm-price-change')).toHaveCount(0);
  await page.getByTestId('change-confirm-back').click();
  await page.getByTestId('change-approve').click();
  await expect(page.getByTestId('confirm-price-change')).toHaveText(
    'Approving this change raises the total by $35.50.',
  );
  expect(stub.sent).toHaveLength(0);
  await checkAccessibility();
  await page.getByTestId('change-confirm-send').click();
  await expect(page.getByTestId('change-outcome')).toBeVisible();
  // the answer carries no amount: exactly the two fields the contract names
  expect(stub.sent[0]?.body).toEqual({ expected_version: 2, proposed_scope_version_id: V2 });
});

test('FIX-HO-022 D-6: a reader the server sends no price to is told so; no amount is shown', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  await install(page, { canApprove: false, canReject: false });
  await openChange(page);
  await expect(page.getByTestId('change-base-no-price')).toHaveText(
    'No price is shown to you here for this scope.',
  );
  await expect(page.getByTestId('change-proposed-no-price')).toBeVisible();
  await expect(page.getByTestId('change-price-change')).toHaveAttribute(
    'data-direction',
    'unknown',
  );
  await expect(page.locator('main')).not.toContainText(/\$|USD/);
  await checkAccessibility();
});

test('FIX-HO-022 D-2: a change that does not agree with the two prices beside it makes the page unreadable: no words, no price, no answer', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  await install(page, { priced: true, priceChange: { amount_minor: 3500, currency: 'USD' } });
  await openChange(page);
  await expect(page.getByTestId('change-unreadable')).toBeVisible();
  await expect(page.getByTestId('change-proposed-text')).toHaveCount(0);
  await expect(page.getByTestId('change-approve')).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText(/\$|USD/);
  await checkAccessibility();
});

test('D-2: a reader the server offers no answer reads the change, has no control and is pointed to support', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  await install(page, { canApprove: false, canReject: false });
  await openChange(page);
  await expect(page.getByTestId('change-proposed-text')).toBeVisible();
  await expect(page.getByTestId('change-no-answer')).toContainText(
    'This app does not offer you an answer to this change.',
  );
  await expect(page.locator('main button')).toHaveCount(0);
  await expect(page.getByTestId('change-support')).toHaveAttribute('href', '/support');
  await checkAccessibility();
});

test('the quiet states: no change waiting, an inactive request, a body for another work order', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, { pending: null, state: 'IN_PROGRESS' });
  await openChange(page);
  await expect(page.getByTestId('change-none')).toHaveText(
    'No change to the scope of work is waiting for an answer.',
  );
  await expect(page.getByTestId('service-work-title')).toHaveText('Work in progress');
  stub.requestState = 'CANCELLED';
  await page.reload();
  await expect(page.getByTestId('change-inactive')).toBeVisible();
  stub.requestState = 'SCHEDULED';
  stub.pending = { version: 2, proposedId: V2, proposedText: 'x' };
  stub.state = 'SCOPE_CHANGE_PENDING';
  stub.statusWorkOrder = OTHER;
  await page.reload();
  await expect(page.getByTestId('change-unreadable')).toBeVisible();
  await expect(page.locator('main')).not.toContainText('Clear the condensate line');
});

test('review minor-1: each confirmed answer sends its own path; a refused send is the shared refusal and records nothing; a lost send keeps the same key and goes through on the next confirm', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, { decision: { status: 403, code: 'AUTH_FORBIDDEN' } });
  await openChange(page);
  await answerWith(page, 'reject');
  await expect(page.getByRole('heading', { name: 'You cannot make this change' })).toBeVisible();
  // the answer is a screen above the button: the focus goes to it
  await expect(page.getByTestId('change-answer')).toBeFocused();
  await expect(page.getByTestId('change-outcome')).toHaveCount(0);
  // the Decline answer sent the reject path, once
  expect(stub.sent.map((p) => p.path)).toEqual([
    `/api/v1/work-orders/${WO}/scope-changes/${CHANGE}/reject`,
  ]);

  stub.decision = 'abort';
  await answerWith(page, 'approve');
  await expect(page.locator('main')).toContainText(/offline|connection/i);
  await expect(page.getByTestId('change-outcome')).toHaveCount(0);
  // the Approve answer sent only the approve path (a lost send is retried by the client)
  const afterLost = stub.sent.slice(1).map((p) => p.path);
  expect(afterLost.length).toBeGreaterThanOrEqual(1);
  expect(new Set(afterLost)).toEqual(
    new Set([`/api/v1/work-orders/${WO}/scope-changes/${CHANGE}/approve`]),
  );
  stub.decision = { status: 200 };
  await answerWith(page, 'approve');
  await expect(page.getByTestId('change-outcome')).toHaveText(
    'Fixora recorded your approval of the change.',
  );
  expect(stub.sent.at(-1)?.path).toBe(`/api/v1/work-orders/${WO}/scope-changes/${CHANGE}/approve`);
  const approvals = stub.sent.filter((p) => p.path.endsWith('/approve'));
  expect(approvals.length).toBeGreaterThanOrEqual(2);
  expect(new Set(approvals.map((p) => p.key)).size).toBe(1);
  // the decline and the approval are different answers: different keys
  const declines = stub.sent.filter((p) => p.path.endsWith('/reject'));
  expect(declines).toHaveLength(1);
  expect(declines.map((p) => p.key)).not.toContain(approvals[0]?.key);
  await expect(page.getByTestId('change-none')).toBeVisible();
});

test('an answer refused after a try without an answer: the page asks to check first', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, { decision: { status: 500, code: 'INTERNAL_UNEXPECTED' } });
  await openChange(page);
  await answerWith(page, 'approve');
  await expect(page.getByTestId('change-answer')).toContainText('Something went wrong');
  stub.decision = { status: 403, code: 'AUTH_FORBIDDEN' };
  await answerWith(page, 'approve');
  await expect(page.getByTestId('change-answer')).toContainText('Check before you try again');
  await expect(page.getByTestId('change-answer')).not.toContainText('You cannot make this change');
});

test('review note-7: a first tap sends nothing; go back sends nothing and returns focus; a re-read naming another change closes the confirm state and says so', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const stub = await install(page);
  await openChange(page);
  await page.getByTestId('change-reject').click();
  await expect(page.getByTestId('change-confirm')).toHaveAttribute('data-answer', 'reject');
  await expect(
    page.getByRole('heading', { name: 'You are about to decline this change' }),
  ).toBeFocused();
  await expect(page.getByTestId('change-confirm').getByTestId('not-for-release')).toBeVisible();
  await checkAccessibility();
  await page.getByTestId('change-confirm-back').click();
  await expect(page.getByTestId('change-confirm')).toHaveCount(0);
  await expect(page.getByTestId('change-reject')).toBeFocused();
  expect(stub.sent).toEqual([]);

  // the confirm state names this change; the server now holds another one
  await page.getByTestId('change-approve').click();
  await expect(page.getByTestId('change-confirm')).toBeVisible();
  stub.pending = {
    id: '99999999-9999-4999-8999-999999999999',
    version: 1,
    proposedId: V3,
    proposedText: 'Replace the whole drain line',
  };
  await reread(page);
  await expect(page.getByTestId('change-proposed-text')).toHaveText('Replace the whole drain line');
  await expect(page.getByTestId('change-confirm')).toHaveCount(0);
  await expect(page.getByTestId('change-confirm-closed')).toContainText('nothing was sent');
  await expect(page.getByTestId('change-approve')).toBeVisible();
  expect(stub.sent).toEqual([]);
});

test('review minor-3: after an approval, a newer change is shown without the earlier success message', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page);
  await openChange(page);
  await answerWith(page, 'approve');
  await expect(page.getByTestId('change-outcome')).toHaveText(
    'Fixora recorded your approval of the change.',
  );
  await expect(page.getByTestId('change-none')).toBeVisible();
  // the technician proposes a second change; the page re-reads
  stub.state = 'SCOPE_CHANGE_PENDING';
  stub.pending = {
    id: '99999999-9999-4999-8999-999999999999',
    version: 1,
    proposedId: V3,
    proposedText: 'Also flush the drain pan',
  };
  await reread(page);
  await expect(page.getByTestId('change-proposed-text')).toHaveText('Also flush the drain pan');
  await expect(page.getByTestId('change-approve')).toBeVisible();
  await expect(page.getByTestId('change-outcome')).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText('Fixora recorded your approval');
});

test('the entries: the request page and the scope screen link the change page while a change waits', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  await install(page);
  await page.route(new RegExp(`${API_ORIGIN}/api/v1/appointments/[^/]+$`), (route) =>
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
    new RegExp(`${API_ORIGIN}/api/v1/work-orders/${WO}/scope(-history)?$`),
    (route) => {
      const history = new URL(route.request().url()).pathname.endsWith('scope-history');
      const v = (id: string, n: number, words: string) => ({
        id,
        work_order_id: WO,
        version_number: n,
        based_on_scope_version_id: n === 1 ? null : V1,
        work_description: words,
        created_at: AT,
        price: null,
      });
      return history
        ? answer(route, 200, {
            data: {
              work_order_id: WO,
              current_scope_version_id: V1,
              versions: [v(V1, 1, 'Clear the condensate line'), v(V2, 2, 'Also the trap')],
              changes: [],
            },
          })
        : answer(route, 200, {
            data: {
              work_order_id: WO,
              work_order_state: 'SCOPE_CHANGE_PENDING',
              current: v(V1, 1, 'Clear the condensate line'),
              pending_change: {
                id: CHANGE,
                work_order_id: WO,
                base_scope_version_id: V1,
                proposed_scope_version_id: V2,
                status: 'PENDING',
                requested_at: AT,
                decided_at: null,
                version: 2,
              },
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
  await page.goto(`/diagnose/request?request=${REQUEST}`);
  await expect(page.getByTestId('service-work-change-link')).toHaveAttribute(
    'href',
    `/service/${REQUEST}/scope-change`,
  );
  await page.goto(`/service/${REQUEST}/scope`);
  await expect(page.getByTestId('scope-version-change-link')).toHaveAttribute(
    'href',
    `/service/${REQUEST}/scope-change`,
  );
  // the scope screen itself still offers no answer
  await expect(page.locator('main button')).toHaveCount(0);
  await page.getByTestId('scope-version-change-link').click();
  await expect(page.getByTestId('change-approve')).toBeVisible();
});

test('neither answer is put forward: the two controls look the same and have the same size; the page fits with text at 200%', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  await install(page, { priced: true });
  await openChange(page);
  const look = (id: string) =>
    page.getByTestId(id).evaluate((el) => {
      const { backgroundColor, color, borderColor, boxShadow, fontWeight, fontSize } =
        getComputedStyle(el);
      const { width, height } = el.getBoundingClientRect();
      return {
        backgroundColor,
        color,
        borderColor,
        boxShadow,
        fontWeight,
        fontSize,
        width: Math.round(width),
        height: Math.round(height),
      };
    });
  await expect(page.getByTestId('change-approve')).toBeVisible();
  // the pointer rests on neither
  await page.mouse.move(0, 0);
  for (const viewport of [
    { width: 320, height: 640 },
    { width: 1280, height: 800 },
  ]) {
    await page.setViewportSize(viewport);
    expect(await look('change-reject')).toEqual(await look('change-approve'));
  }
  await expect(page.getByRole('link', { name: 'Back to your request' })).toHaveCount(1);
  expect.soft(await largeTextProblems(page), 'the change').toEqual([]);
  await page.getByTestId('change-approve').click();
  await expect(page.getByTestId('change-confirm')).toBeVisible();
  expect.soft(await largeTextProblems(page), 'the confirm step').toEqual([]);
});

test('on a phone the answer to a change is said on the screen, not above it', async ({
  page,
  signInAs,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signInAs('homeowner');
  await install(page);
  await openChange(page);
  await answerWith(page, 'approve');
  await expect(page.getByTestId('change-outcome')).toBeInViewport();
  await expect(page.getByTestId('change-answer')).toBeFocused();
});
