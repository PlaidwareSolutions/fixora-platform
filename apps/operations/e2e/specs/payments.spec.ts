import AxeBuilder from '@axe-core/playwright';
import { withoutRandomIds } from '@fixora/test-utils/leak-check';
import { type Locator, type Page, type Route, expect } from '@playwright/test';

import {
  DISCONNECTED,
  type MeAnswer,
  expectConsoleErrors,
  recordBrowserRequests,
  signInWithEmailCode,
  stub,
  test,
  holdReads,
} from '../fixtures';
import {
  PAYMENTS_ME,
  PAYMENT_KEYS,
  ME_ID,
  OTHER_STAFF_ID,
  PaymentStub,
  caseId,
  itemId,
  meWith,
  operationId,
  paymentId,
  payoutId,
  stubIntent,
  stubItem,
  stubPayment,
  stubPayout,
  stubRelease,
  usd,
} from '../payment-stub';

/**
 * The payment exceptions, a payment and a payout in a real browser (FIX-OPSW-008; plan section 5). The
 * API is a stateful, real-shaped stub that checks each request against the contract. Rule R-1: stubs
 * only, no provider. A failing request logs a browser console error, which the suite fails on unless
 * the test declares it.
 */

const REFUSED_STATUS = /Failed to load resource/;
const KEPT = 'fixora.ops.pending-requests';
const REASON = 'Checked the finished work';
const UNAVAILABLE = {
  status: 503,
  body: { error: { code: 'SERVICE_UNAVAILABLE', message: 'x', retryable: true, details: {} } },
};

async function enter(page: Page, ps: PaymentStub, path: string, me: MeAnswer = PAYMENTS_ME) {
  const stubs = await stub(page, me);
  stubs.handler = ps.handler;
  await page.goto(path);
  await signInWithEmailCode(page);
  return { stubs };
}

const paymentPath = (n: number): string => `/ops/payments/${paymentId(n)}`;
const payoutPath = (n: number): string => `/ops/payments/payouts/${payoutId(n)}`;
const panel = (page: Page, id: string): Locator => page.locator(`[data-action="${id}"]`);
const refusal = (page: Page): Locator => page.locator('[data-section="actions"] [data-refusal]');
const done = (page: Page): Locator => page.getByTestId('done');
const posts = (ps: PaymentStub) => ps.requests.filter((r) => r.method === 'POST');
const review = (page: Page, id: string): Locator =>
  panel(page, id).getByRole('button', { name: 'Review and confirm' });
const kept = (page: Page): Promise<string | null> =>
  page.evaluate((name) => window.sessionStorage.getItem(name), KEPT);

async function giveReason(page: Page, id: string, reason = REASON): Promise<void> {
  await panel(page, id).getByLabel('Reason (required)').fill(reason);
}

async function confirm(page: Page, id: string): Promise<void> {
  await review(page, id).click();
  await expect(page.getByTestId(`${id}-statement`)).toBeVisible();
  await panel(page, id)
    .getByRole('button', { name: /^Confirm: / })
    .click();
}

async function axe(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(
    results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`),
    'axe violations',
  ).toEqual([]);
}

const noViolations = (ps: PaymentStub): void => {
  expect(ps.violations, 'requests that broke the contract').toEqual([]);
};

const captured = (n: number, overrides: Parameters<typeof stubPayment>[1] = {}) =>
  stubPayment(n, {
    state: 'CAPTURED',
    version: 5,
    capture: {
      id: operationId(90),
      amount: usd(30000),
      captured_at: '2026-12-20T11:00:00.000Z',
    },
    ...overrides,
  });

// the lists ---------------------------------------------------------------------------------------

test('the exceptions: open items, cases and a payment by its identifier', async ({ page }) => {
  const ps = new PaymentStub();
  ps.payments = [stubPayment(1, { reconciliation_items: [stubItem(1)] })];
  ps.looseItems = [stubItem(2, { kind: 'UNMATCHED_CAPTURE', difference: usd(1250) })];
  ps.truncated = true;
  ps.cases = [
    { id: caseId(1), subject_type: 'PAYMENT', subject_id: paymentId(1) },
    { id: caseId(2), subject_type: 'PAYOUT', subject_id: payoutId(1) },
  ];
  await enter(page, ps, '/ops/payments');
  await expect(page.getByRole('heading', { name: 'Payments', exact: true })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Main' })).toContainText('Payments');
  // the test version is said at the sign-in and under "About this app", not on the page itself
  await expect(page.getByTestId('r1-notice')).toBeHidden();
  const rows = page.locator('[data-section="open-items"] tbody tr');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText('A dispute was reported that Fixora could not record');
  await expect(rows.nth(1)).toContainText('A charge was reported that matches no payment');
  await expect(rows.nth(1)).toContainText('$12.50');
  await expect(rows.nth(1)).toContainText('Tied to no payment');
  await expect(rows.nth(1).getByRole('link')).toHaveCount(0);
  await expect(page.getByTestId('open-items-truncated')).toBeVisible();
  const cases = page.getByTestId('payment-cases');
  await expect(cases.getByRole('link', { name: /Open payment/ })).toHaveAttribute(
    'href',
    paymentPath(1),
  );
  await expect(cases.getByRole('link', { name: /Open payout/ })).toHaveAttribute(
    'href',
    payoutPath(1),
  );
  const field = page.getByLabel('Payment identifier');
  await field.fill('not one');
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  await expect(field).toHaveAccessibleDescription(/not a full reference/);
  await axe(page);
  await field.fill(paymentId(1));
  await page.getByTestId('open-payment').click();
  await expect(page.getByTestId('payment-state')).toHaveText('Held on the card, not charged');
  expect(posts(ps)).toHaveLength(0);
  noViolations(ps);
});

/** `count` reports that match no payment, the oldest first. */
const manyItems = (count: number) => {
  const ps = new PaymentStub();
  ps.looseItems = Array.from({ length: count }, (_, n) =>
    stubItem(100 + n, { kind: 'UNMATCHED_AUTHORIZATION' }),
  );
  return ps;
};
const openRows = (page: Page) => page.locator('[data-section="open-items"] tbody tr');
const showMore = (page: Page) => page.getByRole('button', { name: 'Show more items' });

test('more than 100 open items: every one can be reached and closed, and the page says when there are more', async ({
  page,
}) => {
  const ps = manyItems(120);
  // the report of this payment waits on the last page
  const waits = itemId(210);
  ps.payments = [
    stubPayment(1, { unmatched_report_open: true, unmatched_report_item_ids: [waits] }),
  ];
  await enter(page, ps, paymentPath(1));
  const note = page.getByTestId('unmatched-report');
  await expect(note).toContainText(`as item ${waits.slice(0, 8)}`);
  await note.getByRole('link').click();

  const rows = openRows(page);
  await expect(rows).toHaveCount(50);
  await expect(page.getByTestId('open-items-truncated')).toContainText('The oldest 50 are shown');
  await showMore(page).focus();
  await page.keyboard.press('Enter');
  await expect(rows).toHaveCount(100);
  await expect(showMore(page)).toBeFocused();
  await expect(page.getByTestId('open-items-truncated')).toContainText('The oldest 100 are shown');
  await page.keyboard.press('Enter');
  await expect(rows).toHaveCount(120);
  await expect(showMore(page)).toHaveCount(0);
  await expect(page.getByTestId('open-items-truncated')).toHaveCount(0);
  await expect(page.getByText('Everything is shown.')).toBeFocused();
  const ids = await rows.evaluateAll((all) => all.map((row) => row.getAttribute('data-item')));
  expect(ids).toEqual(ps.looseItems.map((i) => i.id));

  // the reference of the note finds the row and the form
  const named = `item ${waits.slice(0, 8)}`;
  await expect(rows.filter({ hasText: named })).toHaveCount(1);
  const form = page.locator('[data-unmatched] > summary', { hasText: named });
  await expect(form).toHaveCount(1);
  await form.click();
  await giveReason(page, `close-${waits}`);

  // the person looks it up at the provider in another tab and comes back: all is read again and stays
  const before = ps.requests.length;
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  const reads = () =>
    ps.requests.slice(before).filter((r) => r.path.endsWith('/reconciliation-items')).length;
  await expect.poll(reads).toBe(3);
  await expect(rows).toHaveCount(120);
  await expect(panel(page, `close-${waits}`).getByLabel('Reason (required)')).toHaveValue(REASON);
  await confirm(page, `close-${waits}`);
  await expect(done(page)).toBeVisible();
  await expect(rows).toHaveCount(119);
  await expect(rows.filter({ hasText: named })).toHaveCount(0);
  noViolations(ps);
});

test('exactly 50 open items: nothing more is offered', async ({ page }) => {
  const ps = manyItems(50);
  await enter(page, ps, '/ops/payments');
  await expect(openRows(page)).toHaveCount(50);
  await expect(page.getByTestId('open-items-truncated')).toHaveCount(0);
  await expect(showMore(page)).toHaveCount(0);
  noViolations(ps);
});

test('the next items cannot be read: Refresh brings back what is shown, and only the button asks for them again', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ps = manyItems(51);
  const { stubs } = await enter(page, ps, '/ops/payments');
  const rows = openRows(page);
  const section = page.locator('[data-section="open-items"]');
  await expect(rows).toHaveCount(50);
  const first = itemId(100);
  const form = `close-${first}`;
  await page.locator(`[data-unmatched="${first}"] > summary`).click();
  await giveReason(page, form);
  // its first request does not reach the server, so it is kept, with its key
  const sent: { path: string; key: string | undefined }[] = [];
  const asked: (string | undefined)[] = [];
  let [lose, refuse] = [true, true];
  stubs.handler = (request) => {
    if (request.method === 'POST') {
      sent.push({ path: request.path, key: request.headers['idempotency-key'] });
      if (lose) return UNAVAILABLE;
    }
    if (request.path.endsWith('/reconciliation-items')) asked.push(request.query.after);
    return refuse && request.query.after !== undefined ? UNAVAILABLE : ps.handler(request);
  };
  await confirm(page, form);
  await expect(refusal(page)).toBeVisible();
  lose = false;
  await expect(review(page, form)).toBeEnabled();
  asked.length = 0;

  await showMore(page).click();
  await expect(section.locator('[data-refusal]')).toBeVisible();
  await expect(rows).toHaveCount(50);
  expect(asked).toContain(itemId(149));
  // while the last read failed, nothing can be sent
  await expect(review(page, form)).toBeDisabled();

  asked.length = 0;
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(section.locator('[data-refusal]')).toHaveCount(0);
  expect(asked).toEqual([undefined]);
  await expect(rows).toHaveCount(50);
  await expect(page.getByTestId('open-items-truncated')).toBeVisible();
  await expect(panel(page, form).getByLabel('Reason (required)')).toHaveValue(REASON);
  await expect(review(page, form)).toBeEnabled();

  refuse = false;
  await showMore(page).click();
  await expect(rows).toHaveCount(51);
  await axe(page);
  // the reason and the key stayed with this item, and no other one got them
  await page.locator(`[data-unmatched="${itemId(150)}"] > summary`).click();
  await expect(panel(page, `close-${itemId(150)}`).getByLabel('Reason (required)')).toHaveValue('');
  await confirm(page, form);
  await expect(done(page)).toBeVisible();
  await expect(rows).toHaveCount(50);
  expect(new Set(sent.map((r) => r.path))).toEqual(
    new Set([`/api/v1/manage/reconciliation-items/${first}/resolve`]),
  );
  expect(sent.length).toBeGreaterThan(1);
  expect(new Set(sent.map((r) => r.key)).size).toBe(1);
  noViolations(ps);
});

test('the browser tab is looked at again while the next items are read: they still come, also when the first read fails', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ps = manyItems(51);
  await enter(page, ps, '/ops/payments');
  const rows = openRows(page);
  await expect(rows).toHaveCount(50);
  const isList = (url: URL) => url.pathname.endsWith('/reconciliation-items');
  const held: Route[] = [];
  await page.route(isList, (route) => {
    held.push(route);
  });
  await showMore(page).click();
  await expect.poll(() => held.length).toBe(1);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect.poll(() => held.length).toBe(2);
  // the read of the press fails while the read that took over from it is still under way
  const failed = page.waitForEvent('requestfailed');
  await held[0]?.abort();
  await failed;
  await page.unroute(isList);
  await held[1]?.fallback();
  await expect(rows).toHaveCount(51);
  await expect(page.locator('[data-section="open-items"] [data-refusal]')).toHaveCount(0);

  // the later reads take both pages too
  const before = ps.requests.length;
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect
    .poll(() =>
      ps.requests
        .slice(before)
        .filter((r) => r.path.endsWith('/reconciliation-items'))
        .map((r) => r.query.after),
    )
    .toEqual([undefined, itemId(149)]);
  await expect(rows).toHaveCount(51);
  noViolations(ps);
});

test('the next page comes from an older server: the page never says that everything is shown', async ({
  page,
}) => {
  const ps = manyItems(51);
  const { stubs } = await enter(page, ps, '/ops/payments');
  await expect(openRows(page)).toHaveCount(50);
  await showMore(page).click();
  await expect(page.getByText('Everything is shown.')).toBeVisible();
  // it says that more are open, and names no next page
  stubs.handler = (request) => {
    if (!request.path.endsWith('/reconciliation-items')) return ps.handler(request);
    const answer = ps.handler({ ...request, query: { status: 'OPEN' } });
    const body = answer?.body as { data: Record<string, unknown> };
    return {
      status: 200,
      // left out of the answer, as an undefined field is
      body: { ...body, data: { ...body.data, truncated: true, next_after: undefined } },
    };
  };
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.getByTestId('open-items-truncated')).toContainText(
    'More items are open than are shown',
  );
  await expect(openRows(page)).toHaveCount(50);
  await expect(page.getByText('Everything is shown.')).toHaveCount(0);
  await expect(showMore(page)).toHaveCount(0);
  noViolations(ps);
});

// a report that matches no payment ----------------------------------------------------------------

const LOOSE = `close-${itemId(2)}`;
const RESOLVE = /\/reconciliation-items\/[^/]+\/resolve$/;
const looseReads = (ps: PaymentStub): number =>
  ps.requestsTo(/^GET .*\/reconciliation-items$/).length;
function unmatchedStub(): PaymentStub {
  const ps = new PaymentStub();
  ps.looseItems = [stubItem(2, { kind: 'UNMATCHED_DISPUTE', version: 4 })];
  return ps;
}

test('of many reports nobody could read, some are shown, of how many, and every one can be read', async ({
  page,
}) => {
  const ps = new PaymentStub();
  ps.looseItems = [stubItem(2, { kind: 'UNREADABLE_PROVIDER_EVENT', version: 73 })];
  ps.unreadable = Array.from({ length: 73 }, (_, n) => ({
    event_id: `evt_${String(n + 1)}`,
    event_type: 'refund.updated',
    provider_account: 'acct_test1',
    payee_organization_id: null,
  }));
  await enter(page, ps, '/ops/payments');
  const form = panel(page, LOOSE);
  const reports = form.getByRole('list', { name: 'Reports to look up at the provider' });
  await expect(form).toContainText('10 of 73 reports shown.');
  await form.getByRole('button', { name: 'Show every report' }).click();
  await expect(form).toContainText('50 of 73 reports shown.');
  await form.getByRole('button', { name: 'Show more reports' }).click();
  await expect(form).toContainText('73 of 73 reports shown.');
  await expect(reports.getByRole('listitem')).toHaveCount(73);
  await expect(reports).toContainText('evt_73');
  await expect(form.getByRole('button', { name: /^Show/ })).toHaveCount(0);
  // the button is gone: a keyboard user goes on at the line that says that all are shown
  await expect(form.getByText('73 of 73 reports shown.')).toBeFocused();
  await axe(page);
  noViolations(ps);
});

test('the last reports arrive while the person writes the reason: they stay in the field', async ({
  page,
}) => {
  const ps = new PaymentStub();
  ps.looseItems = [stubItem(2, { kind: 'UNREADABLE_PROVIDER_EVENT', version: 73 })];
  ps.unreadable = Array.from({ length: 73 }, (_, n) => ({
    event_id: `evt_${String(n + 1)}`,
    event_type: 'refund.updated',
    provider_account: 'acct_test1',
    payee_organization_id: null,
  }));
  await enter(page, ps, '/ops/payments');
  const form = panel(page, LOOSE);
  await form.getByRole('button', { name: 'Show every report' }).click();
  await expect(form).toContainText('50 of 73 reports shown.');
  const letGo = await holdReads(page, 'unreadable-events');
  await form.getByRole('button', { name: 'Show more reports' }).click();
  const reason = form.getByLabel('Reason (required)');
  await reason.pressSequentially('Looked up');
  letGo();
  await expect(form).toContainText('73 of 73 reports shown.');
  await expect(form.getByRole('button', { name: /^Show/ })).toHaveCount(0);
  await expect(reason).toBeFocused();
  await page.keyboard.type(' both');
  await expect(reason).toHaveValue('Looked up both');
  noViolations(ps);
});

test('with more reports to come, and after a refused read, the keyboard goes on at the button', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ps = new PaymentStub();
  ps.looseItems = [stubItem(2, { kind: 'UNREADABLE_PROVIDER_EVENT', version: 73 })];
  ps.unreadable = Array.from({ length: 73 }, (_, n) => ({
    event_id: `evt_${String(n + 1)}`,
    event_type: 'refund.updated',
    provider_account: 'acct_test1',
    payee_organization_id: null,
  }));
  const { stubs } = await enter(page, ps, '/ops/payments');
  const form = panel(page, LOOSE);
  const every = form.getByRole('button', { name: 'Show every report' });
  const more = form.getByRole('button', { name: 'Show more reports' });
  let refuse = true;
  stubs.handler = (request) =>
    refuse && request.path.endsWith('/unreadable-events')
      ? { status: 403, body: { error: { code: 'POLICY_DENIED', message: 'x' } } }
      : ps.handler(request);
  await every.press('Enter');
  await expect(form.locator('[data-refusal]')).toBeVisible();
  await expect(form).toContainText('10 of 73 reports shown.');
  await expect(every).toBeFocused();
  refuse = false;
  await page.keyboard.press('Enter');
  await expect(form).toContainText('50 of 73 reports shown.');
  await expect(more).toBeFocused();
  // the next key press reads the rest, without a way back to the button
  await page.keyboard.press('Enter');
  await expect(form.getByText('73 of 73 reports shown.')).toBeFocused();
  noViolations(ps);
});

test('an unmatched report is closed with a reason, at its own version', async ({ page }) => {
  const reports: string[] = [];
  page.on('console', (message) => reports.push(message.text()));
  const ps = unmatchedStub();
  // G-COM-004-9: which record to look up at the provider, and the reported amount
  ps.providerRecords.set(itemId(2), {
    reference: 'acct_stub1/dp_stub2',
    amount: usd(8_700),
    occurred_at: '2026-12-20T09:30:00.000Z',
  });
  await enter(page, ps, '/ops/payments');
  const record = page.locator(`[data-provider-record="${itemId(2)}"]`);
  await expect(record).toHaveCount(2);
  for (const shown of await record.all()) {
    await expect(shown).toHaveText(
      'Look up at the provider: dp_stub2, in the company account acct_stub1. Reported amount: $87.00. Reported for Dec 20, 2026, 3:30 AM CST.',
    );
  }
  await expect(panel(page, LOOSE)).toContainText('sends no payout at all while this item is open');
  await expect(review(page, LOOSE)).toBeDisabled();
  await giveReason(page, LOOSE);
  await review(page, LOOSE).click();
  const statement = page.getByTestId(`${LOOSE}-statement`);
  await expect(statement).toContainText('cannot be undone');
  await expect(statement).toContainText('another staff member must');
  await expect(statement).toContainText('This moves no money.');
  await axe(page);
  await panel(page, LOOSE)
    .getByRole('button', { name: /^Confirm: / })
    .click();
  await expect(done(page)).toHaveText('The item is closed.');
  await expect(panel(page, LOOSE)).toHaveCount(0);
  await expect(page.getByTestId('open-items-empty')).toBeVisible();
  // the form is gone, so the focus goes to the answer
  await expect(done(page).locator('..')).toBeFocused();
  expect(posts(ps).map((r) => [r.path, r.body])).toEqual([
    [
      `/api/v1/manage/reconciliation-items/${itemId(2)}/resolve`,
      { expected_version: 4, reason: REASON },
    ],
  ]);
  await axe(page);
  const text = reports.join('\n');
  expect(text).toContain('payment_exception_resolved');
  expect(text).not.toMatch(/0000\d{4}-0000|Checked|acct_|dp_|87\.00/);
  noViolations(ps);
});

test('several unmatched reports are folded, and each closes on its own', async ({ page }) => {
  const ps = unmatchedStub();
  ps.looseItems = [...ps.looseItems, stubItem(3, { kind: 'UNMATCHED_REFUND' })];
  await enter(page, ps, '/ops/payments');
  await expect(page.locator('[data-unmatched]')).toHaveCount(2);
  await expect(review(page, LOOSE)).toBeHidden();
  // with the keyboard, as any native disclosure
  await page.locator(`[data-unmatched="${itemId(3)}"] summary`).focus();
  await page.keyboard.press('Enter');
  await axe(page);
  await giveReason(page, `close-${itemId(3)}`);
  await confirm(page, `close-${itemId(3)}`);
  await expect(done(page)).toBeVisible();
  await expect(page.locator('[data-unmatched]')).toHaveCount(1);
  expect(ps.looseItems.map((i) => i.status)).toEqual(['OPEN', 'RESOLVED']);
  noViolations(ps);
});

test('an open step to close an unmatched report ends when a further report came, and the reason stays', async ({
  page,
}) => {
  const ps = unmatchedStub();
  await enter(page, ps, '/ops/payments');
  await giveReason(page, LOOSE);
  await review(page, LOOSE).click();
  const statement = page.getByTestId(`${LOOSE}-statement`);
  await expect(statement).toBeVisible();
  ps.looseItems = [stubItem(2, { kind: 'UNMATCHED_DISPUTE', version: 5 })];
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(statement).toHaveCount(0);
  await expect(panel(page, LOOSE).getByLabel('Reason (required)')).toHaveValue(REASON);
  await expect(review(page, LOOSE)).toBeEnabled();
  expect(posts(ps)).toEqual([]);
  noViolations(ps);
});

test('two tabs: what one closed, the other is refused in words and reads again', async ({
  page,
  context,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ps = unmatchedStub();
  await enter(page, ps, '/ops/payments');
  const opening = context.waitForEvent('page');
  await page.evaluate(() => {
    window.open(window.location.href);
  });
  const other = await opening;
  await giveReason(other, LOOSE);
  await giveReason(page, LOOSE);
  await confirm(page, LOOSE);
  await expect(done(page)).toBeVisible();
  // the other tab still shows the item as it read it
  await confirm(other, LOOSE);
  await expect(refusal(other)).toBeVisible();
  await expect(panel(other, LOOSE)).toHaveCount(0);
  await expect(done(other)).toHaveCount(0);
  expect(ps.looseItems[0]?.version).toBe(5);
  noViolations(ps);
});

test('two tabs: a sign-out in one leaves nothing typed or waiting in the other', async ({
  page,
  context,
}) => {
  const ps = unmatchedStub();
  await enter(page, ps, '/ops/payments');
  const opening = context.waitForEvent('page');
  await page.evaluate(() => {
    window.open(window.location.href);
  });
  const other = await opening;
  await giveReason(other, LOOSE);
  await review(other, LOOSE).click();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(other.getByLabel('Work email')).toBeVisible();
  await signInWithEmailCode(other);
  await expect(panel(other, LOOSE)).toBeVisible();
  await expect(panel(other, LOOSE).getByLabel('Reason (required)')).toHaveValue('');
  expect(posts(ps)).toHaveLength(0);
});

test('a lost answer and a repeated press close an unmatched report once', async ({ page }) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ps = unmatchedStub();
  ps.loseAnswers = 3;
  await enter(page, ps, '/ops/payments');
  await giveReason(page, LOOSE);
  await confirm(page, LOOSE);
  await expect(refusal(page)).toBeVisible();
  await expect(panel(page, LOOSE).getByLabel('Reason (required)')).toHaveValue(REASON);
  await review(page, LOOSE).click();
  await panel(page, LOOSE)
    .getByRole('button', { name: /^Confirm: / })
    .dblclick();
  await expect(done(page)).toBeVisible();
  const sent = ps.requestsTo(RESOLVE);
  expect(new Set(sent.map((r) => r.key)).size).toBe(1);
  expect(ps.looseItems[0]?.version, 'closed once').toBe(5);
  noViolations(ps);
});

test('closing an unmatched report without a fresh sign-in keeps the text and resends the same request', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ps = unmatchedStub();
  ps.recentSignIn = false;
  await enter(page, ps, '/ops/payments');
  await giveReason(page, LOOSE);
  await confirm(page, LOOSE);
  await expect(page.locator('[data-state="recent_sign_in_required"]')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Confirm it is you', level: 1 })).toBeVisible();
  ps.recentSignIn = true;
  await signInWithEmailCode(page);
  await expect(panel(page, LOOSE).getByLabel('Reason (required)')).toHaveValue(REASON);
  await confirm(page, LOOSE);
  await expect(done(page)).toBeVisible();
  const sent = posts(ps);
  expect(sent).toHaveLength(2);
  expect(sent[1]?.key).toBe(sent[0]?.key);
  noViolations(ps);
});

test('offline and after a failed re-read an unmatched report cannot be closed', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  expectConsoleErrors(DISCONNECTED);
  const ps = unmatchedStub();
  await enter(page, ps, '/ops/payments');
  await giveReason(page, LOOSE);
  await expect(review(page, LOOSE)).toBeEnabled();
  await page.context().setOffline(true);
  await expect(review(page, LOOSE)).toBeDisabled();
  await page.context().setOffline(false);
  await expect(review(page, LOOSE)).toBeEnabled();
  ps.failAll = { match: /^GET .*\/reconciliation-items$/, answer: UNAVAILABLE };
  const reads = looseReads(ps);
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect.poll(() => looseReads(ps)).toBeGreaterThan(reads);
  await expect(review(page, LOOSE)).toBeDisabled();
  await expect(panel(page, LOOSE).getByLabel('Reason (required)')).toHaveValue(REASON);
  expect(posts(ps)).toHaveLength(0);
});

test('without the key an unmatched report is shown and cannot be closed', async ({ page }) => {
  const ps = unmatchedStub();
  await enter(
    page,
    ps,
    '/ops/payments',
    meWith(PAYMENT_KEYS.filter((k) => k !== 'payment.reconcile')),
  );
  await expect(page.locator('[data-section="open-items"] tbody tr')).toContainText(
    'Your account can see it, but not close it',
  );
  await expect(page.locator('[data-action]')).toHaveCount(0);
});

test('without payment.staff-read there is no entry and no read; without ops-queue.read the cases say so', async ({
  page,
}) => {
  const ps = new PaymentStub();
  await enter(page, ps, '/ops/payments', meWith(['payment.capture', 'payout.release']));
  await expect(
    page.getByRole('heading', { name: 'You do not have access to this page' }),
  ).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Main' })).not.toContainText('Payments');
  expect(ps.requests).toHaveLength(0);

  const reader = new PaymentStub();
  await enter(page, reader, '/ops/payments', meWith(['payment.staff-read']));
  await expect(page.getByTestId('cases-not-yours')).toBeVisible();
  await expect(page.getByTestId('open-items-empty')).toBeVisible();
  expect(reader.requestsTo(/ops\/queues/)).toHaveLength(0);
  await axe(page);
  noViolations(reader);
});

// a payment ---------------------------------------------------------------------------------------

test('charge: the amount and effect first, a reason, one server command; an unknown outcome is never shown as charged', async ({
  page,
}) => {
  const ps = new PaymentStub();
  ps.payments = [stubPayment(1)];
  await enter(page, ps, paymentPath(1));
  // no reason, no command
  await expect(review(page, 'payment-capture')).toBeDisabled();
  await giveReason(page, 'payment-capture', '   ');
  await expect(review(page, 'payment-capture')).toBeDisabled();
  await expect(
    panel(page, 'payment-capture').getByLabel('Reason (required)'),
  ).toHaveAccessibleDescription(/cannot be empty/);
  await giveReason(page, 'payment-capture');
  await review(page, 'payment-capture').click();
  const statement = page.getByTestId('payment-capture-statement');
  await expect(statement).toContainText('$300.00');
  await expect(statement).toContainText('Test money only');
  await axe(page);
  expect(posts(ps)).toHaveLength(0);
  await panel(page, 'payment-capture').getByRole('button', { name: 'Go back' }).click();
  expect(posts(ps)).toHaveLength(0);
  await confirm(page, 'payment-capture');
  await expect(done(page)).toContainText('The outcome is not known yet');
  await expect(page.getByTestId('payment-state')).toHaveText(
    'Asked to charge, the outcome is not known yet',
  );
  // the panel is gone: the focus is on the answer, not lost
  await expect(page.locator('div:focus > [data-testid="done"]')).toBeVisible();
  await expect(page.getByTestId('charged')).toHaveText('Nothing');
  await expect(page.locator('main')).not.toContainText(/was charged|success/i);
  expect(posts(ps).map((r) => [r.path, r.body])).toEqual([
    [`/api/v1/manage/payments/${paymentId(1)}/capture/v2`, { expected_version: 3, reason: REASON }],
  ]);
  await axe(page);
  noViolations(ps);
});

test('refund: exactly the typed amount is stated and sent; the server’s limit is shown and the text kept', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ps = new PaymentStub();
  ps.payments = [captured(1)];
  await enter(page, ps, paymentPath(1));
  const amount = panel(page, 'payment-refund').getByLabel(/Amount to refund/);
  await giveReason(page, 'payment-refund');
  await amount.fill('10.505');
  await expect(amount).toHaveAccessibleDescription(/for example 50\.00/);
  await expect(review(page, 'payment-refund')).toBeDisabled();
  await amount.fill('999.00');
  await confirm(page, 'payment-refund');
  await expect(refusal(page)).toHaveAttribute(
    'data-refusal',
    'amount_not_allowed_refund_exceeds_refundable',
  );
  await expect(page.getByText('SERVER PROSE')).toHaveCount(0);
  await expect(amount).toHaveValue('999.00');
  await amount.fill('50.29');
  await review(page, 'payment-refund').click();
  await expect(page.getByTestId('payment-refund-statement')).toContainText('$50.29');
  await panel(page, 'payment-refund')
    .getByRole('button', { name: /^Confirm: / })
    .click();
  await expect(done(page)).toContainText('The outcome is not known yet');
  await expect(page.getByTestId('refunds')).toContainText('$50.29: asked for, not known');
  expect(posts(ps).at(-1)?.body).toEqual({
    expected_version: 5,
    amount: { amount_minor: 5029, currency: 'USD' },
    reason: REASON,
  });
  noViolations(ps);
});

test('an unknown outcome: ask the provider, see its answer, and only then confirm it', async ({
  page,
}) => {
  const ps = new PaymentStub();
  ps.payments = [
    stubPayment(1, { state: 'CAPTURE_PENDING', version: 4, intents: [stubIntent(1)] }),
  ];
  await enter(page, ps, paymentPath(1));
  const ask = `ask-${operationId(1)}`;
  const settle = `confirm-${operationId(1)}`;
  await expect(panel(page, ask)).toBeVisible();
  await expect(panel(page, settle)).toHaveCount(0);
  await giveReason(page, ask);
  await review(page, ask).click();
  // said before the click
  await expect(page.getByTestId(`${ask}-statement`)).toContainText(
    'people of the company being paid cannot do this',
  );
  await panel(page, ask)
    .getByRole('button', { name: /^Confirm: / })
    .click();
  await expect(panel(page, settle)).toBeVisible();
  await expect(panel(page, settle).getByTestId('provider-found')).toContainText(
    'confirmed the request to charge the card $300.00, with the amount $300.00',
  );
  // the provider said yes, and the payment is still not shown as charged
  await expect(page.getByTestId('charged')).toHaveText('Nothing');
  await axe(page);
  await giveReason(page, settle);
  await review(page, settle).click();
  // said before the click
  await expect(page.getByTestId(`${settle}-statement`)).toContainText(
    'people of the company being paid cannot do this',
  );
  await panel(page, settle)
    .getByRole('button', { name: /^Confirm: / })
    .click();
  await expect(done(page)).toContainText('confirmed and applied');
  await expect(page.getByTestId('payment-state')).toHaveText('Charged');
  expect(posts(ps).map((r) => (r.body as { action: string }).action)).toEqual(['READ', 'CONFIRM']);
  noViolations(ps);
});

test('close a dispute item: the runbook’s check comes first, and the item’s own version is sent', async ({
  page,
}) => {
  const ps = new PaymentStub();
  ps.payments = [captured(1, { reconciliation_items: [stubItem(1, { version: 7 })] })];
  await enter(page, ps, paymentPath(1));
  const id = `close-${itemId(1)}`;
  await giveReason(page, id);
  await review(page, id).click();
  const statement = page.getByTestId(`${id}-statement`);
  await expect(statement).toContainText('ONLY when you have looked at the provider');
  await expect(statement).toContainText('another staff member must');
  await panel(page, id)
    .getByRole('button', { name: /^Confirm: / })
    .click();
  await expect(done(page)).toContainText('The item is closed');
  await expect(page.locator(`[data-item="${itemId(1)}"]`)).toContainText('Closed by you');
  expect(posts(ps).map((r) => r.body)).toEqual([{ expected_version: 7, reason: REASON }]);
  noViolations(ps);
});

test('a reason with a card number is refused in words and stays to be corrected', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ps = new PaymentStub();
  ps.payments = [stubPayment(1)];
  await enter(page, ps, paymentPath(1));
  await giveReason(page, 'payment-capture', 'card 4111 1111 1111 1111');
  await confirm(page, 'payment-capture');
  await expect(refusal(page)).toContainText('looks like a card number');
  await expect(panel(page, 'payment-capture').getByLabel('Reason (required)')).toHaveValue(/4111/);
  await axe(page);
  noViolations(ps);
});

test('a version conflict reads again and sends nothing until it is confirmed again', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ps = new PaymentStub();
  ps.payments = [stubPayment(1)];
  await enter(page, ps, paymentPath(1));
  await giveReason(page, 'payment-capture');
  ps.payment(1).version = 4;
  await confirm(page, 'payment-capture');
  await expect(refusal(page)).toHaveAttribute('data-refusal', 'conflict');
  await page.waitForTimeout(400);
  // the focus is on the notice or the button, never dropped
  await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).not.toBe('BODY');
  expect(posts(ps)).toHaveLength(1);
  // what was typed is kept, and the next send carries the version read again
  await confirm(page, 'payment-capture');
  await expect(done(page)).toBeVisible();
  expect(posts(ps).map((r) => (r.body as { expected_version: number }).expected_version)).toEqual([
    3, 4,
  ]);
  noViolations(ps);
});

test('a version conflict: the page says that the record was read again only once a newer read is there', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ps = new PaymentStub();
  ps.payments = [stubPayment(1)];
  await enter(page, ps, paymentPath(1));
  await giveReason(page, 'payment-capture');
  ps.payment(1).version = 4;
  // the read that follows the answer waits, and then fails
  let letGo = (): void => undefined;
  const held = new Promise<void>((resolve) => {
    letGo = resolve;
  });
  await page.route(/\/api\/v1\/manage\/payments\/[0-9a-f-]{36}$/, async (route) => {
    await held;
    await route.fallback();
  });
  await confirm(page, 'payment-capture');
  await expect(refusal(page)).toContainText('The record is being read again.');
  await expect(refusal(page)).not.toContainText('check what you see');
  ps.failAll = { match: /^GET .*\/payments\/[0-9a-f-]{36}$/, answer: UNAVAILABLE };
  letGo();
  await expect(refusal(page)).toContainText(
    'The record could not be read again just now. Refresh before you act.',
  );
  await expect(refusal(page)).not.toContainText('check what you see');
  await axe(page);
  ps.failAll = undefined;
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(refusal(page)).toContainText(
    'The record was read again; check what you see before you act.',
  );
  expect(posts(ps)).toHaveLength(1);
  noViolations(ps);
});

test('the open items: a refused close says that they were read again only when they were', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ps = unmatchedStub();
  await enter(page, ps, '/ops/payments');
  await giveReason(page, LOOSE);
  ps.failAll = {
    match: /^POST .*\/resolve$/,
    answer: {
      status: 409,
      body: { error: { code: 'VERSION_CONFLICT', message: 'x', retryable: false, details: {} } },
    },
  };
  await confirm(page, LOOSE);
  await expect(refusal(page)).toContainText('The record was read again');
  // a later read that fails takes it back
  ps.failAll = { match: /^GET .*\/reconciliation-items$/, answer: UNAVAILABLE };
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(refusal(page)).toContainText('could not be read again just now');
  await expect(refusal(page)).not.toContainText('was read again');
  noViolations(ps);
});

test('a charge without a fresh sign-in asks for it once and resends the same request', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ps = new PaymentStub();
  ps.recentSignIn = false;
  ps.payments = [stubPayment(1)];
  await enter(page, ps, paymentPath(1));
  await giveReason(page, 'payment-capture');
  await confirm(page, 'payment-capture');
  await expect(page.locator('[data-state="recent_sign_in_required"]')).toBeVisible();
  expect(ps.payment(1).state).toBe('AUTHORIZED');
  ps.recentSignIn = true;
  await signInWithEmailCode(page);
  await expect(panel(page, 'payment-capture').getByLabel('Reason (required)')).toHaveValue(REASON);
  await confirm(page, 'payment-capture');
  await expect(done(page)).toBeVisible();
  const sent = posts(ps);
  expect(sent).toHaveLength(2);
  expect(sent[1]?.key).toBe(sent[0]?.key);
  expect(sent[1]?.body).toEqual(sent[0]?.body);
  noViolations(ps);
});

test('a missing second factor replaces the screen with the way to give it', async ({ page }) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ps = new PaymentStub();
  ps.payments = [stubPayment(1)];
  await enter(page, ps, paymentPath(1));
  await giveReason(page, 'payment-capture');
  ps.failAll = {
    match: /^POST /,
    answer: {
      status: 403,
      body: {
        error: { code: 'AUTH_MULTI_FACTOR_REQUIRED', message: 'x', retryable: false, details: {} },
      },
    },
  };
  await confirm(page, 'payment-capture');
  await expect(
    page.getByRole('heading', { name: 'A second sign-in step is required' }),
  ).toBeVisible();
  expect(ps.payment(1).state).toBe('AUTHORIZED');
  await axe(page);
});

test('offline switches every action off, keeps the text and reads again on return', async ({
  page,
}) => {
  expectConsoleErrors(DISCONNECTED);
  const ps = new PaymentStub();
  ps.payments = [stubPayment(1)];
  await enter(page, ps, paymentPath(1));
  await giveReason(page, 'payment-capture');
  await review(page, 'payment-capture').click();
  await page.context().setOffline(true);
  await expect(page.getByTestId('offline')).toBeVisible();
  await expect(
    panel(page, 'payment-capture').getByRole('button', { name: /^Confirm: / }),
  ).toBeDisabled();
  await axe(page);
  const reads = ps.requestsTo(/^GET .*\/payments\/[^/]+$/).length;
  await page.context().setOffline(false);
  await expect.poll(() => ps.requestsTo(/^GET .*\/payments\/[^/]+$/).length).toBeGreaterThan(reads);
  await expect(panel(page, 'payment-capture').getByLabel('Reason (required)')).toHaveValue(REASON);
  await expect(
    panel(page, 'payment-capture').getByRole('button', { name: /^Confirm: / }),
  ).toBeEnabled();
  expect(posts(ps)).toHaveLength(0);
  noViolations(ps);
});

test('a hold that is being freed: no charge, the lost answer is asked for; once freed nothing is left to do', async ({
  page,
}) => {
  const ps = new PaymentStub();
  const { operation_id, amount, asked_at, resolved_at, provider_answer } = stubIntent(1);
  const hold_release_request = {
    operation_id,
    amount,
    asked_at,
    resolution: null,
    resolved_at,
    reconciliation_item_id: itemId(1),
    provider_read: null,
    provider_answer,
  };
  ps.payments = [
    stubPayment(1, {
      hold_release: 'PENDING',
      hold_release_request,
      reconciliation_items: [stubItem(1, { kind: 'PROVIDER_OUTCOME_UNKNOWN' })],
    }),
    stubPayment(2, { state: 'CREATED', hold_release: 'RELEASED' }),
  ];
  await enter(page, ps, paymentPath(1));
  await expect(page.getByTestId('payment-state')).toHaveText(
    'The job ended: Fixora asked to free the hold, the outcome is not known yet',
  );
  await expect(page.locator('[data-action="payment-capture"]')).toHaveCount(0);
  await expect(page.locator(`[data-request="${operation_id}"]`)).toContainText(
    'To free the card hold of $300.00',
  );
  await expect(panel(page, `ask-${operation_id}`)).toBeVisible();
  await axe(page);
  await page.goto(paymentPath(2));
  await expect(page.getByTestId('payment-state')).toHaveText(
    'The hold was freed, nothing was charged',
  );
  await expect(page.locator('[data-action]')).toHaveCount(0);
  await expect(page.getByTestId('charged')).toHaveText('Nothing');
  expect(posts(ps)).toHaveLength(0);
  noViolations(ps);
});

test('a reader sees the record and no action; an unknown payment says so', async ({ page }) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ps = new PaymentStub();
  ps.payments = [captured(1, { reconciliation_items: [stubItem(1)], intents: [stubIntent(1)] })];
  await enter(page, ps, paymentPath(1), meWith(['payment.staff-read']));
  await expect(page.getByTestId('payment-state')).toHaveText('Charged');
  await expect(page.getByTestId('not-your-action')).toBeVisible();
  await expect(page.locator('[data-action]')).toHaveCount(0);
  await axe(page);
  await page.goto(paymentPath(9));
  await expect(page.locator('[data-refusal="payment_not_found"]')).toBeVisible();
  await page.goto('/ops/payments/not-an-id');
  await expect(page.getByTestId('not-found')).toBeVisible();
  expect(ps.requestsTo(/not-an-id/)).toHaveLength(0);
  noViolations(ps);
});

// a refund with no answer --------------------------------------------------------------------------

/** What makes the page read the payment again, each with the version the lost refund moved on. */
const READ_AGAIN: readonly (readonly [string, (page: Page) => Promise<unknown>])[] = [
  [
    'the tab is left and shown again',
    (page) => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))),
  ],
  ['Refresh', (page) => page.getByRole('button', { name: 'Refresh' }).click()],
  [
    'offline and back online',
    async (page) => {
      await page.context().setOffline(true);
      await expect(page.getByTestId('offline')).toBeVisible();
      await page.context().setOffline(false);
      await expect(page.getByTestId('offline')).toHaveCount(0);
    },
  ],
  ['a page reload', (page) => page.reload()],
];

async function askRefund(page: Page, typed = '50.00'): Promise<void> {
  await panel(page, 'payment-refund')
    .getByLabel(/Amount to refund/)
    .fill(typed);
  await giveReason(page, 'payment-refund');
  await confirm(page, 'payment-refund');
}

for (const [name, readAgain] of READ_AGAIN) {
  test(`a refund whose answer is lost is made once: ${name}, then confirmed again`, async ({
    page,
  }) => {
    expectConsoleErrors(REFUSED_STATUS);
    const ps = new PaymentStub();
    ps.payments = [captured(1)];
    ps.loseAnswers = 3;
    await enter(page, ps, paymentPath(1));
    await askRefund(page);
    await expect(refusal(page)).toContainText('it may have been made');
    const reads = ps.requestsTo(/^GET .*\/payments\/[^/]+$/).length;
    await readAgain(page);
    await expect
      .poll(() => ps.requestsTo(/^GET .*\/payments\/[^/]+$/).length)
      .toBeGreaterThan(reads);
    // the page shows the refund the server made, and still offers no second one beside it
    await expect(page.getByTestId('refunds')).toContainText('$50.00: asked for');
    if ((await panel(page, 'payment-refund').count()) > 0) {
      if (name === 'a page reload') await askRefund(page);
      else await confirm(page, 'payment-refund');
    } else {
      await expect(page.getByTestId('kept-refund')).toContainText('$50.00');
      await expect(page.getByTestId('kept-reason')).toHaveText(REASON);
      await axe(page);
      await confirm(page, 'payment-refund-again');
    }
    await expect(done(page)).toContainText('The outcome is not known yet');
    const sent = ps.requestsTo(/\/refunds$/);
    expect(ps.payment(1).refunds, 'refunds the server made').toHaveLength(1);
    expect(new Set(sent.map((r) => r.key)).size).toBe(1);
    expect(new Set(sent.map((r) => JSON.stringify(r.body))).size).toBe(1);
    // answered: a new refund can be written again, from an empty form
    await expect(panel(page, 'payment-refund-again')).toHaveCount(0);
    await expect(panel(page, 'payment-refund').getByLabel(/Amount to refund/)).toHaveValue('');
    expect(await kept(page)).toBeNull();
    noViolations(ps);
  });
}

test('a refund of the same amount by somebody else does not settle a lost one', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ps = new PaymentStub();
  ps.payments = [captured(1)];
  ps.failAll = { match: /^POST .*\/refunds$/, answer: UNAVAILABLE };
  await enter(page, ps, paymentPath(1));
  await askRefund(page);
  await expect(refusal(page)).toHaveAttribute('data-refusal', 'unavailable');
  // the request never arrived; a colleague refunds $50.00 meanwhile
  ps.failAll = undefined;
  const now = ps.payment(1);
  now.version += 1;
  now.refunds = [
    {
      id: operationId(91),
      payment_id: now.id,
      amount: usd(5000),
      status: 'REQUESTED',
      requested_at: '2026-12-21T09:30:00.000Z',
      completed_at: null,
    },
  ];
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.getByTestId('refunds')).toContainText('$50.00: asked for');
  await expect(panel(page, 'payment-refund')).toHaveCount(0);
  await expect(panel(page, 'payment-refund-again')).toContainText(
    'cannot tell whether a refund listed on it is yours',
  );
  // the server's answer to the same request settles it: refused, so nothing of it was done
  await confirm(page, 'payment-refund-again');
  await expect(refusal(page)).toHaveAttribute('data-refusal', 'conflict');
  await expect(panel(page, 'payment-refund-again')).toHaveCount(0);
  await expect(panel(page, 'payment-refund').getByLabel(/Amount to refund/)).toHaveValue('50.00');
  expect(ps.payment(1).refunds).toHaveLength(1);
  // a new one says that a refund is already there
  await review(page, 'payment-refund').click();
  await expect(page.getByTestId('payment-refund-statement')).toContainText(
    'already lists a refund of $50.00',
  );
  noViolations(ps);
});

test('a lost refund refused after a reload: it was not made, and nothing typed is said to be kept', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ps = new PaymentStub();
  ps.payments = [captured(1)];
  ps.failAll = { match: /^POST .*\/refunds$/, answer: UNAVAILABLE };
  await enter(page, ps, paymentPath(1));
  await askRefund(page);
  await expect(panel(page, 'payment-refund-again')).toBeVisible();
  // the request never arrived, and somebody changes the payment
  ps.failAll = undefined;
  ps.payment(1).version += 1;
  await page.reload();
  await confirm(page, 'payment-refund-again');
  await expect(refusal(page)).toHaveAttribute('data-refusal', 'conflict');
  await expect(refusal(page)).toContainText('Your earlier refund was not made');
  await expect(refusal(page)).toContainText('ask for the refund again if it is still needed');
  await expect(refusal(page)).not.toContainText('What you typed');
  await expect(panel(page, 'payment-refund').getByLabel(/Amount to refund/)).toHaveValue('');
  await askRefund(page);
  await expect(done(page)).toBeVisible();
  expect(ps.payment(1).refunds).toHaveLength(1);
  noViolations(ps);
});

for (const [status, code] of [
  [409, 'IDEMPOTENCY_KEY_REUSED'],
  [403, 'AUTH_FORBIDDEN'],
  [400, 'SOMETHING_NEW'],
] as const) {
  test(`a lost refund answered ${String(status)} ${code} stays open, and the page says whom to tell`, async ({
    page,
  }) => {
    expectConsoleErrors(REFUSED_STATUS);
    const ps = new PaymentStub();
    ps.payments = [captured(1)];
    ps.loseAnswers = 3;
    await enter(page, ps, paymentPath(1));
    await askRefund(page);
    await expect(page.getByTestId('kept-warning')).toContainText('Do not sign out');
    ps.failAll = {
      match: /^POST .*\/refunds$/,
      answer: {
        status,
        body: { error: { code, message: 'x', retryable: false, details: {} } },
      },
    };
    await confirm(page, 'payment-refund-again');
    await expect(refusal(page)).toContainText('still has no answer: it may have been made');
    await expect(refusal(page)).toContainText('tell the commerce lead');
    await expect(refusal(page)).not.toContainText('What you typed');
    await expect(panel(page, 'payment-refund-again')).toBeVisible();
    await expect(panel(page, 'payment-refund')).toHaveCount(0);
    await axe(page);
    noViolations(ps);
  });
}

test('a refund refused only for the sign-in started nothing: the form is back with what was typed', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ps = new PaymentStub();
  ps.recentSignIn = false;
  ps.payments = [captured(1)];
  await enter(page, ps, paymentPath(1));
  await askRefund(page);
  await expect(page.locator('[data-state="recent_sign_in_required"]')).toBeVisible();
  expect(await kept(page)).toBeNull();
  ps.recentSignIn = true;
  await signInWithEmailCode(page);
  await expect(panel(page, 'payment-refund-again')).toHaveCount(0);
  await expect(panel(page, 'payment-refund').getByLabel(/Amount to refund/)).toHaveValue('50.00');
  await confirm(page, 'payment-refund');
  await expect(done(page)).toBeVisible();
  expect(ps.payment(1).refunds).toHaveLength(1);
  noViolations(ps);
});

test('a sign-in refusal while an earlier attempt is unanswered keeps the request', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ps = new PaymentStub();
  ps.payments = [captured(1)];
  ps.loseAnswers = 3;
  await enter(page, ps, paymentPath(1));
  await askRefund(page);
  await expect(panel(page, 'payment-refund-again')).toBeVisible();
  ps.recentSignIn = false;
  await confirm(page, 'payment-refund-again');
  await expect(page.locator('[data-state="recent_sign_in_required"]')).toBeVisible();
  ps.recentSignIn = true;
  await signInWithEmailCode(page);
  await expect(panel(page, 'payment-refund')).toHaveCount(0);
  await confirm(page, 'payment-refund-again');
  await expect(done(page)).toBeVisible();
  expect(ps.payment(1).refunds).toHaveLength(1);
  noViolations(ps);
});

// a release refused, two tabs, and what switches an action off --------------------------------------

test('a release refused only for the sign-in can be written again, with another reason', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ps = new PaymentStub();
  ps.recentSignIn = false;
  ps.payments = [captured(1)];
  ps.payouts = [stubPayout(1)];
  await enter(page, ps, payoutPath(1));
  await giveReason(page, 'payout-release');
  await confirm(page, 'payout-release');
  await expect(page.locator('[data-state="recent_sign_in_required"]')).toBeVisible();
  ps.recentSignIn = true;
  await signInWithEmailCode(page);
  await expect(panel(page, 'payout-ask-again')).toHaveCount(0);
  await expect(panel(page, 'payout-release').getByLabel('Reason (required)')).toHaveValue(REASON);
  await giveReason(page, 'payout-release', 'A better reason');
  await confirm(page, 'payout-release');
  await expect(done(page)).toBeVisible();
  expect(ps.requestsTo(/\/release$/).at(-1)?.body).toMatchObject({ reason: 'A better reason' });
  expect(ps.payout(1).release_requests).toHaveLength(1);
  noViolations(ps);
});

test('sign-out in one tab removes the copy of the kept request a tab opened from it holds', async ({
  page,
  context,
}) => {
  const ps = new PaymentStub();
  ps.safetyReadsFail = true;
  ps.payments = [captured(1)];
  ps.payouts = [stubPayout(1)];
  // both tabs talk to the same stand-in server
  await enter(page, ps, payoutPath(1));
  await giveReason(page, 'payout-release');
  await confirm(page, 'payout-release');
  await expect(panel(page, 'payout-ask-again')).toBeVisible();
  const opening = context.waitForEvent('page');
  await page.evaluate(() => {
    window.open(window.location.href);
  });
  const other = await opening;
  await expect(other.getByTestId('kept-reason')).toHaveText(REASON);
  expect(await kept(other)).not.toBeNull();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByLabel('Work email')).toBeVisible();
  await expect(other.getByTestId('kept-reason')).toHaveCount(0);
  await expect(other.getByLabel('Work email')).toBeVisible();
  expect(await kept(other)).toBeNull();
});

test('a failed re-read switches the actions of both pages off until the record can be read', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ps = new PaymentStub();
  ps.payments = [captured(1)];
  ps.payouts = [stubPayout(1)];
  await enter(page, ps, paymentPath(1));
  for (const [path, id] of [
    [paymentPath(1), 'payment-refund'],
    [payoutPath(1), 'payout-release'],
  ] as const) {
    if (id === 'payout-release') await page.goto(path);
    else
      await panel(page, id)
        .getByLabel(/Amount to refund/)
        .fill('50.00');
    await giveReason(page, id);
    await review(page, id).click();
    const button = panel(page, id).getByRole('button', { name: /^Confirm: / });
    await expect(button).toBeEnabled();
    ps.failAll = { match: /^GET .*\/(payments|payouts)\/[^/]+$/, answer: UNAVAILABLE };
    await page.getByRole('button', { name: 'Refresh' }).click();
    await expect(page.locator('main [data-refusal="unavailable"]').first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Refresh' })).toBeEnabled();
    await expect(button).toBeDisabled();
    ps.failAll = undefined;
    await page.getByRole('button', { name: 'Refresh' }).click();
    await expect(button).toBeEnabled();
  }
  expect(posts(ps)).toHaveLength(0);
});

test('an answer of the provider that cannot be read is not confirmed', async ({ page }) => {
  const ps = new PaymentStub();
  ps.payments = [
    stubPayment(1, {
      state: 'CAPTURE_PENDING',
      intents: [
        stubIntent(1, {
          provider_answer: {
            status: 'CONFIRMED',
            amount: { amount_minor: 1.5, currency: 'USD' },
            needs_confirmation: true,
          },
        }),
      ],
    }),
  ];
  await enter(page, ps, paymentPath(1));
  const id = `confirm-${operationId(1)}`;
  await expect(panel(page, id)).toBeVisible();
  await giveReason(page, id);
  await expect(review(page, id)).toBeDisabled();
  await expect(page.getByTestId('provider-found')).toContainText('cannot be read');
  // the same page with an answer that can be read
  const [intent] = ps.payment(1).intents;
  if (intent === undefined) throw new Error('no request');
  ps.payment(1).intents = [
    { ...intent, provider_answer: { ...intent.provider_answer, amount: usd(30000) } },
  ];
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.getByTestId('provider-found')).toContainText('with the amount $300.00');
  await expect(review(page, id)).toBeEnabled();
  // a payout's request, the same
  const answered = stubRelease(1, {
    provider_answer: {
      status: 'CONFIRMED',
      amount: { amount_minor: 1.5, currency: 'USD' },
      needs_confirmation: true,
    },
  });
  ps.payouts = [
    stubPayout(1, { state: 'RELEASE_PENDING', version: 4, release_requests: [answered] }),
  ];
  await page.goto(payoutPath(1));
  await expect(page.getByTestId('provider-found')).toContainText('cannot be read');
  await giveReason(page, 'payout-confirm');
  await expect(review(page, 'payout-confirm')).toBeDisabled();
  expect(posts(ps)).toHaveLength(0);
});

// a payout ----------------------------------------------------------------------------------------

test('a payout is checked: what does not hold is said in words, and nothing is sent', async ({
  page,
}) => {
  const ps = new PaymentStub();
  ps.payments = [captured(1)];
  ps.payouts = [stubPayout(1, { state: 'NOT_ELIGIBLE', version: 1 })];
  ps.ineligible = ['CLAIM_OPEN'];
  await enter(page, ps, payoutPath(1));
  await confirm(page, 'payout-evaluate');
  await expect(done(page)).toContainText('A claim about this work is open.');
  await expect(page.getByTestId('payout-state')).toHaveText('Not ready to be sent');
  await axe(page);
  ps.ineligible = [];
  await confirm(page, 'payout-evaluate');
  await expect(done(page)).toContainText('nothing was sent');
  await expect(page.getByTestId('payout-state')).toHaveText(
    'Waiting for a staff member to send it',
  );
  expect(posts(ps).map((r) => r.body)).toEqual([{ expected_version: 1 }, { expected_version: 1 }]);
  noViolations(ps);
});

test('send a payout: accepted is not paid; the provider’s silence is asked about and its answer confirmed', async ({
  page,
}) => {
  const ps = new PaymentStub();
  ps.providerAnswers = true;
  ps.payments = [captured(1)];
  ps.payouts = [stubPayout(1)];
  await enter(page, ps, payoutPath(1));
  await giveReason(page, 'payout-release');
  await review(page, 'payout-release').click();
  await expect(page.getByTestId('payout-release-statement')).toContainText('$261.00');
  await expect(page.getByTestId('payout-release-statement')).toContainText('00009600');
  await panel(page, 'payout-release')
    .getByRole('button', { name: /^Confirm: / })
    .click();
  await expect(done(page)).toContainText('The outcome is not known yet');
  await expect(page.getByTestId('payout-state')).toHaveText('Sent, not yet reported paid');
  await expect(page.getByTestId('not-reported')).toBeVisible();
  // answered for good: nothing stays in the tab
  await expect.poll(() => kept(page)).toBeNull();
  await giveReason(page, 'payout-ask');
  await confirm(page, 'payout-ask');
  await expect(page.getByTestId('provider-found')).toContainText('showed this payout as PAID');
  await expect(page.getByTestId('payout-state')).toHaveText('Sent, not yet reported paid');
  await axe(page);
  await giveReason(page, 'payout-confirm');
  await confirm(page, 'payout-confirm');
  await expect(page.getByTestId('payout-state')).toHaveText('Paid');
  expect(posts(ps).at(-1)?.body).toMatchObject({
    action: 'CONFIRM',
    provider_read_id: '00009900-0000-4000-8000-000000000000',
  });
  noViolations(ps);
});

test('who closed a dispute item cannot send the payout: the button is there, and the server’s refusal says why', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ps = new PaymentStub();
  ps.payments = [captured(1, { reconciliation_items: [stubItem(1)] })];
  ps.payouts = [stubPayout(1)];
  await enter(page, ps, paymentPath(1));
  await giveReason(page, `close-${itemId(1)}`);
  await confirm(page, `close-${itemId(1)}`);
  await expect(done(page)).toContainText('The item is closed');
  await page.goto(payoutPath(1));
  await expect(page.locator(`[data-item="${itemId(1)}"]`)).toContainText('Closed by you');
  await giveReason(page, 'payout-release');
  await confirm(page, 'payout-release');
  await expect(refusal(page)).toContainText('Another staff member must do this');
  await expect(review(page, 'payout-release')).toBeEnabled();
  expect(ps.payout(1).state).toBe('HOLD');
  expect(await kept(page)).toBeNull();
  await axe(page);
  noViolations(ps);
});

// a payout the provider was too busy to take (G-COM-005-9) -----------------------------------------

const SAME = 'payout-send-same';
const REPEAT = /\/repeat$/;
function busyStub(askedBy: string = OTHER_STAFF_ID): PaymentStub {
  const ps = new PaymentStub();
  ps.payments = [captured(1)];
  ps.payouts = [
    stubPayout(1, {
      state: 'RELEASE_PENDING',
      version: 4,
      way_out: 'SEND_SAME_AGAIN',
      release_requests: [
        stubRelease(1, {
          asked_by_user_id: askedBy,
          resolution: 'RECONCILIATION',
          resolved_at: '2026-12-21T09:01:00.000Z',
          reconciliation_item_id: itemId(1),
          provider_answer: { status: 'NOT_APPLIED', amount: null, needs_confirmation: false },
        }),
      ],
    }),
  ];
  return ps;
}

test('a second person sends the same payout again: the dispute warning comes first, by keyboard, on a small screen', async ({
  page,
}) => {
  const ps = busyStub();
  ps.providerAnswers = true;
  ps.payout(1).unmatched_dispute_open = true;
  await page.setViewportSize({ width: 320, height: 640 });
  await enter(page, ps, payoutPath(1));
  await expect(page.getByTestId('unmatched-dispute')).toBeVisible();
  await expect(panel(page, SAME)).toContainText('$261.00');
  await expect(review(page, SAME)).toBeDisabled();
  await axe(page);
  const tabTo = async (target: Locator) => {
    for (let i = 0; i < 60; i += 1) {
      await page.keyboard.press('Tab');
      if (await target.evaluate((el) => el === document.activeElement)) {
        expect(await target.evaluate((el) => getComputedStyle(el).outlineWidth)).not.toBe('0px');
        return;
      }
    }
    throw new Error('not reached with Tab');
  };
  await tabTo(panel(page, SAME).getByLabel('Reason (required)'));
  await page.keyboard.type(REASON);
  await tabTo(review(page, SAME));
  await page.keyboard.press('Enter');
  const step = panel(page, SAME).getByRole('group', { name: /^Confirm: / });
  await expect(step).toBeFocused();
  await expect(step).toHaveAccessibleDescription(
    /^A dispute that matches no payment was reported\..*same request again: \$261\.00.*does not pay twice/,
  );
  const overflow = await page.evaluate(() => {
    const { scrollWidth, clientWidth } = document.documentElement;
    return scrollWidth - clientWidth;
  });
  expect(overflow).toBe(0);
  await axe(page);
  await tabTo(step.getByRole('button', { name: /^Confirm: / }));
  await page.keyboard.press('Enter');
  await expect(done(page)).toContainText('The outcome is not known yet');
  await expect(panel(page, SAME)).toHaveCount(0);
  await expect(page.getByTestId('payout-state')).toHaveText('Sent, not yet reported paid');
  expect(posts(ps).map((r) => [r.path, r.body])).toEqual([
    [`/api/v1/manage/payouts/${payoutId(1)}/repeat`, { expected_version: 4, reason: REASON }],
  ]);
  noViolations(ps);
});

test('the person who asked for the payout first may press, and the server refuses in words', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ps = busyStub(ME_ID);
  await enter(page, ps, payoutPath(1));
  await expect(page.getByTestId('not-taken')).toContainText('somebody else must do this');
  await giveReason(page, SAME);
  await confirm(page, SAME);
  await expect(refusal(page)).toContainText('Another staff member must do this');
  await expect(done(page)).toHaveCount(0);
  await expect(panel(page, SAME).getByLabel('Reason (required)')).toHaveValue(REASON);
  await axe(page);
  noViolations(ps);
});

for (const [code, title] of [
  ['REPEAT_WINDOW_OVER', 'It is too late to send this payout again'],
  ['REPEAT_NOT_APPLICABLE', 'This payout cannot be sent again'],
  ['PROVIDER_REPORTED', 'The provider reported something about this payout'],
  ['JUDGED_AT_UNKNOWN_TIME', 'Nobody can send this payout again here'],
  ['SECOND_PERSON_NEEDED', 'Another staff member must do this'],
] as const) {
  test(`sending the same payout again is refused in words (${code}), and what was typed stays`, async ({
    page,
  }) => {
    expectConsoleErrors(REFUSED_STATUS);
    const ps = busyStub();
    ps.repeatRefused = code;
    await enter(page, ps, payoutPath(1));
    await giveReason(page, SAME);
    await confirm(page, SAME);
    await expect(refusal(page)).toContainText(title);
    await expect(done(page)).toHaveCount(0);
    await expect(panel(page, SAME).getByLabel('Reason (required)')).toHaveValue(REASON);
    noViolations(ps);
  });
}

for (const [name, id, change] of [
  ['a held payout', 'payout-release', { state: 'HOLD' }],
  ['a failed payout', 'payout-retry', { state: 'FAILED' }],
  ['the same payout again', SAME, {}],
  ['a stuck payout anew', 'payout-start', { way_out: null, stuck_step: 'START_NEW' }],
] as const) {
  test(`D-9: whoever helped to set up the company sees the button too, and is refused in words: ${name}`, async ({
    page,
  }) => {
    expectConsoleErrors(REFUSED_STATUS);
    const ps = busyStub();
    Object.assign(ps.payout(1), { ...change, set_up_by_user_ids: [ME_ID] });
    await enter(page, ps, payoutPath(1));
    await expect(page.getByTestId('needs-another-person')).toContainText(
      'Whoever helped to set up this company’s bank account with the payment provider cannot send money to it',
    );
    await axe(page);
    await giveReason(page, id);
    await confirm(page, id);
    await expect(refusal(page)).toContainText('Another staff member must send this payout');
    await expect(done(page)).toHaveCount(0);
    await expect(panel(page, id).getByLabel('Reason (required)')).toHaveValue(REASON);
    noViolations(ps);
  });
}

test('sending again: a lost answer and a double press make one request; a later try is a new one', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ps = busyStub();
  ps.loseAnswers = 3;
  await enter(page, ps, payoutPath(1));
  await giveReason(page, SAME);
  await confirm(page, SAME);
  await expect(refusal(page)).toBeVisible();
  await review(page, SAME).click();
  await panel(page, SAME)
    .getByRole('button', { name: /^Confirm: / })
    .dblclick();
  await expect(done(page)).toBeVisible();
  const first = new Set(ps.requestsTo(REPEAT).map((r) => r.key));
  expect(first.size).toBe(1);
  // this try ended as well: the payout can be sent again, and not with the answered request
  const payout = ps.payout(1);
  payout.way_out = 'SEND_SAME_AGAIN';
  payout.release_requests = payout.release_requests.map((r) => ({
    ...r,
    resolution: 'RECONCILIATION' as const,
    resolved_at: '2026-12-21T10:00:00.000Z',
  }));
  await page.getByRole('button', { name: 'Refresh' }).click();
  await giveReason(page, SAME);
  await confirm(page, SAME);
  await expect(panel(page, SAME)).toHaveCount(0);
  expect(first.has(ps.requestsTo(REPEAT).at(-1)?.key)).toBe(false);
  noViolations(ps);
});

test('sending again after a lost answer and a reload: the page offers it only while the server does', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ps = busyStub();
  ps.loseAnswers = 3;
  await enter(page, ps, payoutPath(1));
  await giveReason(page, SAME);
  await confirm(page, SAME);
  await expect(refusal(page)).toBeVisible();
  await page.reload();
  await expect(page.getByTestId('payout-state')).toBeVisible();
  await expect(panel(page, SAME)).toHaveCount(0);
  expect(new Set(ps.requestsTo(REPEAT).map((r) => r.key)).size).toBe(1);
});

test('sending again needs a fresh sign-in and a connection, and keeps what was typed', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  expectConsoleErrors(DISCONNECTED);
  const ps = busyStub();
  ps.recentSignIn = false;
  await enter(page, ps, payoutPath(1));
  await giveReason(page, SAME);
  await page.context().setOffline(true);
  await expect(review(page, SAME)).toBeDisabled();
  await page.context().setOffline(false);
  await expect(review(page, SAME)).toBeEnabled();
  await confirm(page, SAME);
  await expect(page.locator('[data-state="recent_sign_in_required"]')).toBeVisible();
  ps.recentSignIn = true;
  await signInWithEmailCode(page);
  await expect(panel(page, SAME).getByLabel('Reason (required)')).toHaveValue(REASON);
  await confirm(page, SAME);
  await expect(done(page)).toBeVisible();
  const sent = ps.requestsTo(REPEAT);
  expect(sent).toHaveLength(2);
  expect(sent[1]?.key).toBe(sent[0]?.key);
  noViolations(ps);
});

test('a release that stays pending is asked again after a reload, with the same request', async ({
  page,
}) => {
  const ps = new PaymentStub();
  ps.safetyReadsFail = true;
  ps.payments = [captured(1)];
  ps.payouts = [stubPayout(1)];
  await enter(page, ps, payoutPath(1));
  await giveReason(page, 'payout-release');
  await confirm(page, 'payout-release');
  await expect(panel(page, 'payout-ask-again')).toBeVisible();
  await page.reload();
  await expect(page.getByTestId('kept-reason')).toHaveText(REASON);
  await expect(page.locator('[data-action]')).toHaveCount(1);
  await axe(page);
  ps.safetyReadsFail = false;
  ps.providerAnswers = true;
  await confirm(page, 'payout-ask-again');
  await expect(page.getByTestId('payout-state')).toHaveText('Sent, not yet reported paid');
  const sent = ps.requestsTo(/\/release$/);
  expect(sent).toHaveLength(2);
  expect(sent[1]?.key).toBe(sent[0]?.key);
  expect(sent[1]?.body).toEqual(sent[0]?.body);
  expect(ps.payout(1).release_requests).toHaveLength(1);
  await expect.poll(() => kept(page)).toBeNull();
  noViolations(ps);
});

test('a release whose answer is lost is sent again as the same request, never as a second one', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ps = new PaymentStub();
  ps.payments = [captured(1)];
  ps.payouts = [stubPayout(1)];
  ps.failAll = {
    match: /^POST .*\/release$/,
    answer: {
      status: 503,
      body: {
        error: { code: 'SERVICE_UNAVAILABLE', message: 'x', retryable: true, details: {} },
      },
    },
  };
  await enter(page, ps, payoutPath(1));
  await giveReason(page, 'payout-release');
  await confirm(page, 'payout-release');
  await expect(refusal(page)).toHaveAttribute('data-refusal', 'unavailable');
  // no second release can be written while the first may still arrive
  await expect(panel(page, 'payout-release')).toHaveCount(0);
  await expect(panel(page, 'payout-ask-again')).toBeVisible();
  ps.failAll = undefined;
  await page.reload();
  await confirm(page, 'payout-ask-again');
  await expect(done(page)).toBeVisible();
  expect(new Set(ps.requestsTo(/\/release$/).map((r) => r.key)).size).toBe(1);
  expect(ps.payout(1).release_requests).toHaveLength(1);
  noViolations(ps);
});

test('a release that was made while its answer was lost is found again, and made once', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ps = new PaymentStub();
  ps.payments = [captured(1)];
  ps.payouts = [stubPayout(1)];
  ps.loseAnswers = 3;
  await enter(page, ps, payoutPath(1));
  await giveReason(page, 'payout-release');
  await confirm(page, 'payout-release');
  await expect(refusal(page)).toContainText('it may have been sent');
  // the panel was replaced: the focus is on the notice, not lost
  await expect(page.locator('div:focus > [data-refusal]')).toBeVisible();
  await confirm(page, 'payout-ask-again');
  await expect(done(page)).toContainText('The outcome is not known yet');
  await expect(page.getByTestId('payout-state')).toHaveText(
    'Asked to send, the outcome is not known yet',
  );
  expect(new Set(ps.requestsTo(/\/release$/).map((r) => r.key)).size).toBe(1);
  expect(ps.payout(1).release_requests).toHaveLength(1);
  noViolations(ps);
});

test('without the kept request a pending release waits for a person and has no button', async ({
  page,
}) => {
  const ps = new PaymentStub();
  ps.payments = [captured(1)];
  ps.payouts = [
    stubPayout(1, { state: 'RELEASE_PENDING', version: 4, release_requests: [stubRelease(1)] }),
  ];
  await enter(page, ps, payoutPath(1));
  await expect(page.getByTestId('waiting-for-person')).toBeVisible();
  await expect(page.locator('[data-action]')).toHaveCount(0);
  await axe(page);
  expect(posts(ps)).toHaveLength(0);
});

test('the kept request leaves the tab at sign-out, and only the request header ever carries its code', async ({
  page,
}) => {
  const ps = new PaymentStub();
  ps.safetyReadsFail = true;
  ps.payments = [captured(1)];
  ps.payouts = [stubPayout(1)];
  const messages: string[] = [];
  page.on('console', (message) => messages.push(message.text()));
  const seen = recordBrowserRequests(page);
  await enter(page, ps, payoutPath(1));
  await giveReason(page, 'payout-release');
  await confirm(page, 'payout-release');
  await expect(panel(page, 'payout-ask-again')).toBeVisible();
  const key = ps.requestsTo(/\/release$/)[0]?.key ?? '';
  expect(key).toMatch(/^[0-9a-f-]{36}$/);
  // exactly one stored entry holds it, in this tab only
  const stores = await page.evaluate(() => ({
    session: Object.fromEntries(
      Object.keys(window.sessionStorage).map((name) => [
        name,
        window.sessionStorage.getItem(name) ?? '',
      ]),
    ),
    local: Object.keys(window.localStorage).length,
    cookie: document.cookie,
  }));
  expect(Object.keys(stores.session).filter((n) => stores.session[n]?.includes(key))).toEqual([
    KEPT,
  ]);
  expect(Object.keys(stores.session).filter((n) => stores.session[n]?.includes(REASON))).toEqual([
    KEPT,
  ]);
  expect(stores.local).toBe(0);
  expect(stores.cookie).not.toContain(key);
  // never on the page, in an address, a console line (the development reports go there) or a header
  // other than its own
  expect(await page.content()).not.toContain(key);
  for (const secret of [key, REASON, encodeURIComponent(REASON)]) {
    expect(page.url()).not.toContain(secret);
    for (const request of seen) expect(request.url).not.toContain(secret);
    for (const message of messages) expect(message).not.toContain(secret);
  }
  for (const request of seen) {
    const { 'idempotency-key': own, ...others } = request.headers;
    expect(JSON.stringify(others)).not.toContain(key);
    if (own === key) expect(request.url).toMatch(/\/release$/);
  }
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByLabel('Work email')).toBeVisible();
  expect(await kept(page)).toBeNull();
  // the same person signs in again: the code is gone, so there is no button
  await page.goto(payoutPath(1));
  await signInWithEmailCode(page);
  await expect(page.getByTestId('waiting-for-person')).toBeVisible();
  await expect(page.locator('[data-action]')).toHaveCount(0);
});

test('no report holds an amount, an identifier or a reason', async ({ page }) => {
  const ps = new PaymentStub();
  const reports: string[] = [];
  page.on('console', (message) => reports.push(message.text()));
  ps.payments = [captured(1, { reconciliation_items: [stubItem(1)] })];
  await enter(page, ps, paymentPath(1));
  await panel(page, 'payment-refund')
    .getByLabel(/Amount to refund/)
    .fill('50.29');
  await giveReason(page, 'payment-refund');
  await confirm(page, 'payment-refund');
  await expect(done(page)).toBeVisible();
  await giveReason(page, `close-${itemId(1)}`);
  await confirm(page, `close-${itemId(1)}`);
  await expect(done(page)).toContainText('The item is closed');
  const text = reports.join('\n');
  for (const name of ['case_opened', 'payment_action_submitted', 'payment_exception_resolved']) {
    expect(text).toContain(name);
  }
  // one exception was settled: asking for the refund settled none
  expect(text.match(/payment_exception_resolved/g)).toHaveLength(1);
  expect(text).not.toMatch(/50\.29|\$|0000\d{4}-0000|Checked/);
  // a random correlation id can hold these four digits by chance; the stub's own ids are searched above
  expect(withoutRandomIds(text)).not.toContain('5029');
});

test('the keyboard alone charges a payment: every control is reached, with a visible focus', async ({
  page,
}) => {
  const ps = new PaymentStub();
  ps.payments = [stubPayment(1)];
  await enter(page, ps, paymentPath(1));
  await expect(review(page, 'payment-capture')).toBeVisible();
  const focused = () =>
    page.evaluate(() => {
      const el = document.activeElement;
      return {
        text: (el?.textContent ?? '').trim(),
        id: el?.id ?? '',
        outline: el === null ? '0px' : getComputedStyle(el).outlineWidth,
      };
    });
  const tabTo = async (found: (f: Awaited<ReturnType<typeof focused>>) => boolean) => {
    for (let i = 0; i < 60; i += 1) {
      await page.keyboard.press('Tab');
      const now = await focused();
      if (found(now)) {
        expect(now.outline, now.text).not.toBe('0px');
        return;
      }
    }
    throw new Error('not reached with Tab');
  };
  await tabTo((f) => f.text === 'Refresh');
  await tabTo((f) => f.id === 'payment-capture-reason');
  await page.keyboard.type(REASON);
  await tabTo((f) => f.text === 'Review and confirm: Charge $300.00');
  await page.keyboard.press('Enter');
  // the confirmation takes the focus with its amount and effect, and going back returns it
  const step = panel(page, 'payment-capture').getByRole('group', { name: /^Confirm: / });
  await expect(step).toBeFocused();
  await expect(step).toHaveAccessibleDescription(/charge the customer’s card \$300\.00/);
  await tabTo((f) => f.text === 'Go back');
  await page.keyboard.press('Enter');
  await expect(review(page, 'payment-capture')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(step).toBeFocused();
  await tabTo((f) => f.text.startsWith('Confirm: Charge $300.00'));
  await page.keyboard.press('Enter');
  await expect(done(page)).toBeVisible();
  expect(posts(ps)).toHaveLength(1);
  noViolations(ps);
});

test('a dispute that matches no payment: the page and the confirmation say so, and the buttons stay for everybody', async ({
  page,
}) => {
  const ps = new PaymentStub();
  ps.payments = [captured(1)];
  ps.payouts = [stubPayout(1)];
  await enter(page, ps, payoutPath(1));
  await expect(review(page, 'payout-release')).toBeVisible();
  const warning = page.getByTestId('unmatched-dispute');
  await expect(warning).toHaveCount(0);

  // it is reported while the page is open: the next read says so, aloud too
  ps.payouts = [stubPayout(1, { unmatched_dispute_open: true })];
  await page.setViewportSize({ width: 320, height: 640 });
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(warning).toBeVisible();
  await expect(warning).toHaveRole('status');
  await expect(warning).toContainText('matches no payment');
  // the item may not be there yet, or be further down the list: the page says both
  await expect(warning).toContainText('no payout is sent until a person has looked at it');
  await expect(warning).toContainText('can take about 15 minutes to appear');
  await expect(warning).toContainText('for as long as the list offers it');
  await expect(warning).toContainText('not there after that time, tell the commerce lead');
  const overflow = () =>
    page.evaluate(() => {
      const { scrollWidth, clientWidth } = document.documentElement;
      return scrollWidth - clientWidth;
    });
  expect(await overflow()).toBe(0);
  await axe(page);

  // the keyboard alone: the link to the open items, the reason, then the confirmation
  const tabTo = async (target: Locator) => {
    for (let i = 0; i < 60; i += 1) {
      await page.keyboard.press('Tab');
      if (await target.evaluate((el) => el === document.activeElement)) {
        const outline = await target.evaluate((el) => getComputedStyle(el).outlineWidth);
        expect(outline).not.toBe('0px');
        return;
      }
    }
    throw new Error('not reached with Tab');
  };
  const link = warning.getByRole('link', { name: 'Look at the open items' });
  await expect(link).toHaveAttribute('href', '/ops/payments');
  await tabTo(link);
  await tabTo(panel(page, 'payout-release').getByLabel('Reason (required)'));
  await page.keyboard.type(REASON);
  await tabTo(review(page, 'payout-release'));
  await page.keyboard.press('Enter');
  const step = panel(page, 'payout-release').getByRole('group', { name: /^Confirm: / });
  await expect(step).toBeFocused();
  await expect(step).toHaveAccessibleDescription(
    /^A dispute that matches no payment was reported\..*send \$261\.00/,
  );
  expect(await overflow()).toBe(0);
  await axe(page);
  await tabTo(step.getByRole('button', { name: /^Confirm: / }));
  await page.keyboard.press('Enter');
  // the item was closed meanwhile; while it is open the server refuses (UNMATCHED_DISPUTE_OPEN)
  await expect(done(page)).toBeVisible();
  expect(ps.requestsTo(/\/release$/)).toHaveLength(1);
  noViolations(ps);
});

test('each key opens only its own actions', async ({ page }) => {
  const ps = new PaymentStub();
  ps.payments = [captured(1, { reconciliation_items: [stubItem(1)] })];
  await enter(
    page,
    ps,
    paymentPath(1),
    meWith(PAYMENT_KEYS.filter((k) => k !== 'payment.reconcile')),
  );
  await expect(panel(page, 'payment-refund')).toBeVisible();
  await expect(page.locator('[data-action]')).toHaveCount(1);
  await expect(page.getByTestId('not-your-action')).toBeVisible();
});
