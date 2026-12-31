import AxeBuilder from '@axe-core/playwright';
import { type Locator, type Page, expect } from '@playwright/test';

import { expectConsoleErrors, signInWithEmailCode, stub, test } from '../fixtures';
import {
  ME_ID,
  OTHER_STAFF_ID,
  PAYMENTS_ME,
  PaymentStub,
  type StubIntent,
  itemId,
  operationId,
  paymentId,
  stubIntent,
  stubItem,
  stubPayment,
  usd,
} from '../payment-stub';

/**
 * A refund that did not go through, in a real browser (FIX-OPSW-008, the refund buttons): sent again,
 * withdrawn, checked and confirmed. Rule R-1: stubs only, no provider.
 */

const REFUSED_STATUS = /Failed to load resource/;
const REASON = 'Looked at the refund';
const AT = '2026-12-21T09:30:00.000Z';
const REFUND = operationId(70);
const REFUND_PATH = `/api/v1/manage/payments/${paymentId(1)}/refunds/${REFUND}`;
const RECONCILE = `/api/v1/manage/payments/${paymentId(1)}/reconcile`;

function refunded(
  status: StubIntent['provider_answer']['status'],
  read: StubIntent['provider_read'] = null,
): PaymentStub {
  const ps = new PaymentStub();
  ps.payments = [
    stubPayment(1, {
      state: 'CAPTURED',
      version: 6,
      capture: {
        id: operationId(90),
        amount: usd(30000),
        captured_at: '2026-12-20T11:00:00.000Z',
      },
      refunds: [
        {
          id: REFUND,
          payment_id: paymentId(1),
          amount: usd(5000),
          status: 'REQUESTED',
          requested_at: '2026-12-21T09:00:00.000Z',
          completed_at: null,
        },
      ],
      intents: [
        stubIntent(1, {
          command: 'RefundPayment',
          amount: usd(5000),
          refund_id: REFUND,
          resolution: 'RECONCILIATION',
          resolved_at: '2026-12-21T09:01:00.000Z',
          reconciliation_item_id: itemId(1),
          provider_answer: { status, amount: null, needs_confirmation: false },
          provider_read: read,
          refund_shown:
            read?.found === 'SUCCEEDED'
              ? { amount: usd(5000), needs_second_person: false, read_by_user_id: OTHER_STAFF_ID }
              : null,
        }),
      ],
      reconciliation_items: [stubItem(1, { kind: 'PROVIDER_CALL_NOT_SENT' })],
    }),
  ];
  return ps;
}

async function open(page: Page, ps: PaymentStub): Promise<void> {
  const stubs = await stub(page, PAYMENTS_ME);
  stubs.handler = ps.handler;
  await page.goto(`/ops/payments/${paymentId(1)}`);
  await signInWithEmailCode(page);
  await expect(page.getByTestId('payment-state')).toBeVisible();
}

const panel = (page: Page, step: string): Locator =>
  page.locator(`[data-action="refund-${step}-${REFUND}"]`);
const posts = (ps: PaymentStub) =>
  ps.requests.filter((r) => r.method === 'POST').map((r) => [r.path, r.body]);

async function review(page: Page, step: string): Promise<Locator> {
  await panel(page, step).getByLabel('Reason (required)').fill(REASON);
  await panel(page, step).getByRole('button', { name: 'Review and confirm' }).click();
  return page.getByTestId(`refund-${step}-${REFUND}-statement`);
}
const confirm = (page: Page, step: string): Promise<void> =>
  panel(page, step)
    .getByRole('button', { name: /^Confirm: / })
    .click();

const refusal = (page: Page): Locator => page.locator('[data-section="actions"] [data-refusal]');

/** The step is there for whoever asked the provider; the server refuses them, and what they typed stays (D-9). */
async function refusedAsAsker(page: Page, step: string): Promise<void> {
  expectConsoleErrors(REFUSED_STATUS);
  await expect(panel(page, step).getByTestId('needs-another-person')).toContainText(
    'Whoever asked the provider cannot confirm it',
  );
  await axe(page);
  await review(page, step);
  await confirm(page, step);
  await expect(refusal(page)).toContainText('Another staff member must confirm this');
  await expect(panel(page, step).getByLabel('Reason (required)')).toHaveValue(REASON);
}

async function axe(page: Page): Promise<void> {
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(
    violations.map((v) => v.id),
    'axe violations',
  ).toEqual([]);
}

test('a declined refund is sent again: one new refund of the same amount, and no button for the old one', async ({
  page,
}) => {
  const ps = refunded('DECLINED');
  await open(page, ps);
  await expect(panel(page, 'withdraw')).toHaveCount(0);
  await expect(
    panel(page, 'send-again').getByRole('button', { name: 'Review and confirm' }),
  ).toBeDisabled();
  const statement = await review(page, 'send-again');
  await expect(statement).toContainText('exactly $50.00');
  await expect(statement).toContainText('cannot be taken back');
  await expect(statement).not.toContainText('already lists');
  await axe(page);
  expect(posts(ps)).toEqual([]);
  await confirm(page, 'send-again');
  await expect(page.getByTestId('done')).toContainText('The outcome is not known yet');
  await expect(page.getByTestId('refunds')).toContainText('$50.00: given up');
  await expect(page.getByTestId('refunds')).toContainText('$50.00: asked for, not known');
  await expect(panel(page, 'send-again')).toHaveCount(0);
  expect(posts(ps)).toEqual([[`${REFUND_PATH}/retry`, { expected_version: 6, reason: REASON }]]);
  expect(ps.payment(1).refunds).toHaveLength(2);
  expect(ps.violations).toEqual([]);
});

test('sending again beside a refund a colleague made meanwhile: that one is named before the click', async ({
  page,
}) => {
  const ps = refunded('DECLINED');
  const now = ps.payment(1);
  now.state = 'PARTIALLY_REFUNDED';
  now.refunds = [
    ...now.refunds,
    {
      id: operationId(71),
      payment_id: paymentId(1),
      amount: usd(5000),
      status: 'COMPLETED',
      requested_at: '2026-12-21T10:00:00.000Z',
      completed_at: '2026-12-21T10:01:00.000Z',
    },
  ];
  await open(page, ps);
  await expect(await review(page, 'send-again')).toContainText(
    'This payment already lists a refund of $50.00: confirm only if you mean another one.',
  );
  expect(ps.violations).toEqual([]);
});

test('an open refund the provider did not take, beside another one: sending it again names that one first', async ({
  page,
}) => {
  const ps = refunded('NOT_APPLIED');
  const now = ps.payment(1);
  now.intents = now.intents.map((i) => ({ ...i, resolution: null, resolved_at: null }));
  now.refunds = [
    ...now.refunds,
    {
      id: operationId(71),
      payment_id: paymentId(1),
      amount: usd(2000),
      status: 'COMPLETED',
      requested_at: '2026-12-21T10:00:00.000Z',
      completed_at: '2026-12-21T10:01:00.000Z',
    },
  ];
  await open(page, ps);
  const ask = page.locator(`[data-action="ask-${operationId(1)}"]`);
  await expect(ask).toContainText('Send again what the provider did not take');
  await ask.getByLabel('Reason (required)').fill(REASON);
  await ask.getByRole('button', { name: 'Review and confirm' }).click();
  const statement = page.getByTestId(`ask-${operationId(1)}-statement`);
  // the other refund only, never the one that is sent again
  await expect(statement).toContainText(
    'This payment already lists a refund of $20.00: confirm only if you mean another one.',
  );
  expect(posts(ps)).toEqual([]);
  // sending is an order of its own: a question about a refund never sends it
  await ask.getByRole('button', { name: /^Confirm: / }).click();
  await expect(page.getByTestId('done')).toBeVisible();
  expect(
    ps.requests
      .filter((r) => r.method === 'POST')
      .map((r) => (r.body as { action: string }).action),
  ).toEqual(['SEND_AGAIN']);
  expect(ps.violations).toEqual([]);
});

test('a refund the provider did not take is sent again the same way, and is not called declined', async ({
  page,
}) => {
  const ps = refunded('NOT_APPLIED');
  await open(page, ps);
  await expect(panel(page, 'withdraw')).toHaveCount(0);
  const statement = await review(page, 'send-again');
  await expect(statement).toContainText('The provider did not take the refund of $50.00');
  await expect(statement).toContainText('exactly $50.00');
  await expect(statement).not.toContainText('declined');
  await confirm(page, 'send-again');
  await expect(page.getByTestId('done')).toContainText('The outcome is not known yet');
  expect(posts(ps)).toEqual([[`${REFUND_PATH}/retry`, { expected_version: 6, reason: REASON }]]);
  expect(ps.payment(1).refunds).toHaveLength(2);
  expect(ps.violations).toEqual([]);
});

test('sending again refused because the refund was reported paid: the words, and nothing is sent', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ps = refunded('DECLINED');
  ps.refundReportedPaid = true;
  await open(page, ps);
  await review(page, 'send-again');
  await confirm(page, 'send-again');
  await expect(page.locator('[data-section="actions"] [data-refusal]')).toContainText(
    'The provider reported that this refund was paid',
  );
  await expect(page.getByText('SERVER PROSE')).toHaveCount(0);
  expect(ps.payment(1).refunds).toHaveLength(1);
  expect(ps.violations).toEqual([]);
});

test('sending again before the first refund was checked: refused with the next step, and nothing is sent', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ps = refunded('DECLINED');
  ps.refundNotChecked = true;
  await open(page, ps);
  await expect(await review(page, 'send-again')).toContainText(
    'Check the first one with the provider before this',
  );
  await confirm(page, 'send-again');
  const refusal = page.locator('[data-section="actions"] [data-refusal]');
  await expect(refusal).toContainText('Check the earlier refund first');
  await expect(refusal).toContainText('“Check with the provider”');
  await expect(panel(page, 'check')).toBeVisible();
  await expect(page.getByText('SERVER PROSE')).toHaveCount(0);
  expect(ps.payment(1).refunds).toHaveLength(1);
  expect(ps.violations).toEqual([]);
});

test('the list of refunds did not match: the look at the whole list is offered at the paid refund, until the server no longer asks for it', async ({
  page,
}) => {
  const ps = refunded('CONFIRMED');
  const stored = ps.payment(1);
  stored.state = 'PARTIALLY_REFUNDED';
  stored.refunds = stored.refunds.map((r) => ({ ...r, status: 'COMPLETED', completed_at: AT }));
  stored.intents = stored.intents.map((i) => ({ ...i, resolution: 'APPLIED', resolved_at: AT }));
  stored.reconciliation_items = [];
  stored.refund_list_operation_id = stored.intents[0]?.operation_id ?? '';
  await open(page, ps);
  await expect(panel(page, 'check')).toHaveCount(0);
  await expect(panel(page, 'list')).toContainText('once the list matches');
  await expect(await review(page, 'list')).toContainText('nothing is sent again');
  await axe(page);
  await confirm(page, 'list');
  await expect(panel(page, 'list')).toHaveCount(0);
  expect(posts(ps).map(([, body]) => (body as { action: string }).action)).toEqual(['READ']);
  expect(ps.violations).toEqual([]);
});

test('a refund that Fixora never asked for: found by a look at the list, refused to whoever looked, recorded by a colleague', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ps = refunded('CONFIRMED');
  const stored = ps.payment(1);
  // Fixora never asked for a refund, so the list is asked for from the charge
  stored.refunds = [];
  stored.intents = [
    stubIntent(1, { command: 'CapturePayment', resolution: 'APPLIED', resolved_at: AT }),
  ];
  stored.refund_list_operation_id = operationId(1);
  stored.intents = stored.intents.map((i) => ({ ...i, operation_id: operationId(1) }));
  ps.refundInList = usd(5000);
  await open(page, ps);
  const list = page.locator(`[data-action="refund-list-${operationId(1)}"]`);
  await list.getByLabel('Reason (required)').fill(REASON);
  await list.getByRole('button', { name: 'Review and confirm' }).click();
  await list.getByRole('button', { name: /^Confirm: / }).click();

  const found = page.locator('[data-action^="found-refund-"]');
  await expect(found).toContainText('Record a refund that Fixora never asked for: $50.00');
  await found.getByLabel('Reason (required)').fill(REASON);
  await found.getByRole('button', { name: 'Review and confirm' }).click();
  await expect(found).toContainText('if it was you, leave this to a colleague');
  await expect(found).toContainText('Another staff member than the one who asked');
  await expect(found).toContainText('is still owed, this one can count in its place');
  await axe(page);
  await found.getByRole('button', { name: /^Confirm: / }).click();
  await expect(page.locator('[data-section="actions"] [data-refusal]')).toContainText(
    'Another staff member must confirm this',
  );
  expect(ps.payment(1).refunds).toEqual([]);

  // the same finding, asked for by somebody else
  const asked = ps.payment(1);
  asked.found_refunds = (asked.found_refunds ?? []).map((f) => ({
    ...f,
    read_by_user_id: OTHER_STAFF_ID,
  }));
  const named = asked.found_refunds[0]?.id ?? '';
  await found.getByRole('button', { name: 'Review and confirm' }).click();
  await found.getByRole('button', { name: /^Confirm: / }).click();
  await expect(found).toHaveCount(0);
  await expect(page.getByText('The refund of $50.00 is recorded.')).toBeVisible();
  expect(ps.payment(1).refunds.map((r) => [r.status, r.amount])).toEqual([
    ['COMPLETED', usd(5000)],
  ]);
  const bodies = posts(ps).map(([, body]) => body as Record<string, unknown>);
  expect(bodies.map((b) => b.action)).toEqual([
    'READ',
    'RECORD_FOUND_REFUND',
    'RECORD_FOUND_REFUND',
  ]);
  expect(bodies.map((b) => b.provider_read_id)).toEqual([undefined, named, named]);

  // it fails at the provider afterwards, and the newest look shows that
  const look = {
    id: operationId(77),
    operation_id: operationId(1),
    refund_id: ps.payment(1).refunds[0]?.id ?? '',
    read_at: '2026-12-21T10:00:00.000Z',
    read_by_user_id: OTHER_STAFF_ID,
    recorded_by_user_id: ME_ID,
  };
  ps.payment(1).failed_found_refunds = [look];
  // the same look shows another one: it waits for the one that failed
  const second = operationId(78);
  ps.payment(1).found_refunds = [
    {
      id: second,
      operation_id: operationId(1),
      amount: usd(4000),
      read_at: look.read_at,
      read_by_user_id: OTHER_STAFF_ID,
    },
  ];
  await page.reload();
  await expect(page.getByTestId(`found-refund-later-${second}`)).toContainText(
    'First take back the record of the one that failed',
  );
  await expect(page.locator(`[data-action="found-refund-${second}"]`)).toHaveCount(0);
  const failed = page.locator('[data-action^="failed-found-refund-"]');
  await expect(failed).toContainText('Take back the record of a refund that failed: $50.00');
  await failed.getByLabel('Reason (required)').fill(REASON);
  await failed.getByRole('button', { name: 'Review and confirm' }).click();
  await expect(failed).toContainText('the one who recorded the refund must confirm it');
  await axe(page);
  await failed.getByRole('button', { name: /^Confirm: / }).click();
  await expect(page.locator('[data-section="actions"] [data-refusal]')).toContainText(
    'you recorded the refund that failed since',
  );
  ps.payment(1).failed_found_refunds = [{ ...look, recorded_by_user_id: OTHER_STAFF_ID }];
  await failed.getByRole('button', { name: 'Review and confirm' }).click();
  await failed.getByRole('button', { name: /^Confirm: / }).click();
  await expect(failed).toHaveCount(0);
  await expect(page.getByText('The record of $50.00 is taken back.')).toBeVisible();
  await expect(page.getByText('its record was taken back').first()).toBeVisible();
  await expect(page.locator(`[data-action="found-refund-${second}"]`)).toContainText('$40.00');
  expect(ps.payment(1).refunds.map((r) => r.taken_back)).toEqual([true]);
  expect(ps.violations).toEqual([]);
});

test('a refund that was not sent yet: refused with the next step, then sent once', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ps = refunded('NOT_ASKED');
  const stored = ps.payment(1);
  stored.intents = stored.intents.map((i) => ({ ...i, resolution: null, resolved_at: null }));
  ps.refundNotChecked = true;
  await open(page, ps);
  const send = page.locator(`[data-action="ask-${stored.intents[0]?.operation_id ?? ''}"]`);
  await expect(send).toContainText('Send the refund that was not sent yet');
  await send.getByLabel('Reason (required)').fill(REASON);
  await send.getByRole('button', { name: 'Review and confirm' }).click();
  await axe(page);
  await send.getByRole('button', { name: /^Confirm: / }).click();
  await expect(page.locator('[data-section="actions"] [data-refusal]')).toContainText(
    'Check the earlier refund first',
  );
  ps.refundNotChecked = false;
  await send.getByRole('button', { name: 'Review and confirm' }).click();
  await send.getByRole('button', { name: /^Confirm: / }).click();
  await expect(send).not.toContainText('Send the refund that was not sent yet');
  expect(ps.payment(1).refunds).toHaveLength(1);
  expect(ps.violations).toEqual([]);
});

test('sending again whose answer is lost: after a reload one new refund, and the old one has no button', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ps = refunded('DECLINED');
  // every attempt of this press is carried out or replayed, and none is answered
  ps.loseAnswers = 99;
  await open(page, ps);
  await review(page, 'send-again');
  await confirm(page, 'send-again');
  await expect(page.locator('[data-section="actions"] [data-refusal]')).toBeVisible();
  const sent = ps.requestsTo(/\/retry$/);
  expect(sent.length).toBeGreaterThan(1);
  expect(new Set(sent.map((r) => r.key)).size, 'request codes of one press').toBe(1);
  ps.loseAnswers = 0;
  await page.reload();
  await expect(page.getByTestId('refunds')).toContainText('$50.00: given up');
  await expect(page.getByTestId('refunds')).toContainText('$50.00: asked for, not known');
  await expect(panel(page, 'send-again')).toHaveCount(0);
  expect(ps.payment(1).refunds).toHaveLength(2);
  expect(ps.violations).toEqual([]);
});

test('a refund that was never sent is withdrawn: its item closes and the provider is not asked', async ({
  page,
}) => {
  const ps = refunded('NOT_ASKED');
  await open(page, ps);
  await expect(panel(page, 'send-again')).toHaveCount(0);
  await expect(panel(page, 'check')).toHaveCount(0);
  const statement = await review(page, 'withdraw');
  await expect(statement).toContainText('the customer does not get this $50.00');
  await axe(page);
  await confirm(page, 'withdraw');
  await expect(page.getByTestId('done')).toContainText('Nothing was sent to the provider');
  await expect(page.locator('[data-status="OPEN"]')).toHaveCount(0);
  await expect(panel(page, 'withdraw')).toHaveCount(0);
  expect(posts(ps)).toEqual([[`${REFUND_PATH}/withdraw`, { expected_version: 6, reason: REASON }]]);
  expect(ps.violations).toEqual([]);
});

/** The declined refund, and another one of the payment that was paid since. */
function besidePaid(
  paid: number,
  more: Partial<PaymentStub['payments'][number]['refunds'][number]>,
) {
  const ps = refunded('DECLINED');
  const [payment] = ps.payments;
  const [declined] = payment?.refunds ?? [];
  if (payment === undefined || declined === undefined) throw new Error('the stub has one refund');
  payment.state = 'PARTIALLY_REFUNDED';
  payment.refunds = [
    { ...declined, ...more },
    {
      ...declined,
      id: operationId(92),
      amount: usd(paid),
      status: 'COMPLETED',
      requested_at: '2026-12-22T09:00:00.000Z',
      completed_at: '2026-12-22T09:01:00.000Z',
    },
  ];
  return ps;
}

test('a declined refund that another one gave back: nothing to send or withdraw, and a new refund is possible', async ({
  page,
}) => {
  const ps = besidePaid(5000, { not_paid: 'CLOSED', covered: true, given_back: true });
  await open(page, ps);
  await expect(page.getByText('another refund gave this money back')).toBeVisible();
  for (const step of ['send-again', 'withdraw']) await expect(panel(page, step)).toHaveCount(0);
  await expect(page.locator('[data-action="payment-refund"]')).toBeVisible();
  await axe(page);
  expect(posts(ps)).toEqual([]);
});

test('another refund gave back a part: the page says how much is left, and all of it is not sent again', async ({
  page,
}) => {
  const ps = besidePaid(2000, { not_paid: 'OWED', still_owed_amount: usd(3000) });
  await open(page, ps);
  await expect(
    page.getByText('the customer still has to get $30.00: ask for a new refund'),
  ).toBeVisible();
  await expect(panel(page, 'send-again')).toHaveCount(0);
  await expect(page.locator('[data-action="payment-refund"]')).toBeVisible();
  await axe(page);
  expect(posts(ps)).toEqual([]);
});

/** The refund the provider did not pay out, with a record that a colleague wrote down, or without one. */
function owedRefund(written?: { readonly cents: number; readonly by: string }): PaymentStub {
  const ps = refunded('UNKNOWN');
  const payment = ps.payments[0];
  if (payment === undefined) throw new Error('the stub has one payment');
  payment.refunds = payment.refunds.map((r) => ({
    ...r,
    not_paid: 'OWED',
    ...(written === undefined
      ? {}
      : {
          outside_records: [
            {
              id: operationId(93),
              standing: 'WAITING',
              amount: usd(written.cents),
              given_back_on: '2026-12-22',
              reference: 'BOOK-17',
              proposed_by_user_id: written.by,
              proposed_at: AT,
              confirmed_by_user_id: null,
              confirmed_at: null,
              withdrawn_by_user_id: null,
              withdrawn_at: null,
            },
          ],
        }),
  }));
  return ps;
}

test('money given back another way is written down by one person, whose own confirmation the server refuses in words (D-9)', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ps = owedRefund();
  await open(page, ps);
  const form = panel(page, 'given-back');
  const look = form.getByRole('button', { name: 'Review and confirm' });
  await form.getByLabel('Amount the customer got (USD)').fill('60.00');
  await expect(form).toContainText('Write $50.00 or less');
  await form.getByLabel('Amount the customer got (USD)').fill('50.00');
  await form.getByLabel('Day the customer got it').fill('2026-12-22');
  await form.getByLabel('Reference of that payment').fill('BOOK-17');
  await expect(look).toBeDisabled();
  await form.getByLabel('Reason (required)').fill(REASON);
  await look.click();
  const statement = page.getByTestId(`refund-given-back-${REFUND}-statement`);
  await expect(statement).toContainText('the customer got $50.00 on 2026-12-22');
  await expect(statement).toContainText('This moves no money');
  await axe(page);
  expect(posts(ps)).toEqual([]);
  await confirm(page, 'given-back');
  await expect(page.getByTestId('done')).toContainText('another staff member must confirm it');
  await expect(page.getByTestId(`refund-given-back-waiting-${REFUND}`)).toContainText('BOOK-17');
  await expect(page.getByTestId('needs-another-person')).toContainText(
    'Whoever wrote this record down cannot confirm it',
  );
  // no refund is sent beside it
  await expect(page.getByTestId('payment-refund-waits')).toContainText(
    '$50.00 another way on 2026-12-22',
  );
  await expect(page.locator('[data-action="payment-refund"]')).toHaveCount(0);
  // nothing counts yet
  await expect(page.getByTestId('refunds')).toContainText('the customer still has to get it');
  await axe(page);
  await review(page, 'given-back-confirm');
  await confirm(page, 'given-back-confirm');
  await expect(refusal(page)).toContainText('Another staff member must do this');
  await expect(panel(page, 'given-back-confirm').getByLabel('Reason (required)')).toHaveValue(
    REASON,
  );
  expect(ps.payment(1).refunds[0]).not.toHaveProperty('given_back_outside');
  expect(posts(ps).slice(0, 1)).toEqual([
    [
      `${REFUND_PATH}/outside-records`,
      {
        expected_version: 6,
        amount: usd(5000),
        given_back_on: '2026-12-22',
        reference: 'BOOK-17',
        reason: REASON,
      },
    ],
  ]);
  expect(ps.violations).toEqual([]);
});

for (const { name, part, above } of [
  { name: 'covers it', part: undefined, above: true },
  { name: 'covers a part of it, for what is still owed', part: 1000, above: false },
  { name: 'covers a part of it, for more than is still owed', part: 1000, above: true },
]) {
  test(`G-COM-005-47: a refund made by hand ${name}: both steps say what is owed and what is covered`, async ({
    page,
  }) => {
    const ps = owedRefund({ cents: above ? 4000 : 1000, by: OTHER_STAFF_ID });
    const payment = ps.payments[0];
    if (payment === undefined) throw new Error('the stub has one payment');
    payment.refunds = payment.refunds.map((refund) => ({
      ...refund,
      ...(part === undefined
        ? { not_paid: 'CLOSED' as const, covered: true, given_back: true }
        : { not_paid: 'OWED' as const, still_owed_amount: usd(part) }),
      outside_limit_amount: usd(part === undefined ? 4000 : 5000),
      covered_by_hand_amount: usd(4000),
    }));
    await open(page, ps);
    const both = page.getByTestId(`refund-given-back-both-${REFUND}`);
    await expect(both).toContainText('already counts for $40.00 of it');
    if (part !== undefined) await expect(both).toContainText('still has to get $10.00 of it');
    const say = async (statement: Locator, what: string): Promise<void> => {
      await expect(statement).toContainText(what);
      if (above) await expect(statement).toContainText('Go on only if the customer got both');
      else await expect(statement).not.toContainText('made by hand');
    };
    const confirming = await review(page, 'given-back-confirm');
    await say(
      confirming,
      !above
        ? 'Fixora owes that much less'
        : part === undefined
          ? 'the refund made by hand then counts for other money'
          : 'for what is above $10.00 the refund made by hand then counts for other money',
    );
    await axe(page);
    await page.getByRole('button', { name: 'Go back' }).click();
    const form = panel(page, 'given-back');
    await form.getByLabel('Amount the customer got (USD)').fill('60.00');
    await expect(form).toContainText(`Write $${part === undefined ? '40' : '50'}.00 or less`);
    await form.getByLabel('Amount the customer got (USD)').fill(above ? '40.00' : '10.00');
    await form.getByLabel('Day the customer got it').fill('2026-12-22');
    await form.getByLabel('Reference of that payment').fill('BOOK-17');
    const proposing = await review(page, 'given-back');
    await say(
      proposing,
      part === undefined ? 'until then no refund' : 'still reads that Fixora owes $10.00',
    );
    await axe(page);
    expect(posts(ps)).toEqual([]);
    expect(ps.violations).toEqual([]);
  });
}

for (const by of [ME_ID, OTHER_STAFF_ID]) {
  test(`a record that waits is withdrawn by ${by === ME_ID ? 'whoever wrote it' : 'a colleague'}, and the refund can be asked for again`, async ({
    page,
  }) => {
    const ps = owedRefund({ cents: 5000, by });
    await open(page, ps);
    await expect(page.getByTestId('payment-refund-waits')).toBeVisible();
    const statement = await review(page, 'given-back-withdraw');
    await expect(statement).toContainText('Withdraw it only when it is wrong');
    await axe(page);
    await confirm(page, 'given-back-withdraw');
    await expect(page.getByTestId('done')).toContainText('The record is withdrawn');
    await expect(page.getByTestId('payment-refund-waits')).toHaveCount(0);
    await expect(page.locator('[data-action="payment-refund"]')).toBeVisible();
    await expect(panel(page, 'given-back-withdraw')).toHaveCount(0);
    expect(posts(ps)).toEqual([
      [
        `${REFUND_PATH}/outside-records/${operationId(93)}/withdraw`,
        { expected_version: 6, reason: REASON },
      ],
    ]);
    expect(ps.violations).toEqual([]);
  });
}

test('a refund that is not owed any more keeps its record on the page: not counted, and to be settled', async ({
  page,
}) => {
  const ps = owedRefund({ cents: 5000, by: OTHER_STAFF_ID });
  const payment = ps.payments[0];
  if (payment === undefined) throw new Error('the stub has one payment');
  payment.refunds = payment.refunds.map((refund) => {
    const paid = { ...refund, status: 'COMPLETED' as const, completed_at: AT };
    delete paid.not_paid;
    return paid;
  });
  await open(page, ps);
  await expect(page.getByTestId('refunds')).toContainText(
    'Not counted: check whether the customer got this money twice',
  );
  await expect(panel(page, 'given-back-confirm')).toHaveCount(0);
  await expect(panel(page, 'given-back')).toHaveCount(0);
  await expect(page.getByTestId('payment-refund-waits')).toBeVisible();
  await axe(page);
  const statement = await review(page, 'given-back-withdraw');
  await expect(statement).toContainText('First find out whether the customer got this money');
  await confirm(page, 'given-back-withdraw');
  await expect(page.getByTestId('refunds')).not.toContainText('Not counted');
  expect(ps.violations).toEqual([]);
});

for (const { cents, left } of [
  { cents: 5000, left: undefined },
  { cents: 2000, left: '$30.00' },
]) {
  test(`a colleague confirms that $${String(cents / 100)} was given back another way`, async ({
    page,
  }) => {
    const ps = owedRefund({ cents, by: OTHER_STAFF_ID });
    await open(page, ps);
    const statement = await review(page, 'given-back-confirm');
    await expect(statement).toContainText('reference BOOK-17');
    await expect(statement).toContainText('It cannot be undone');
    await axe(page);
    await confirm(page, 'given-back-confirm');
    await expect(page.getByTestId('done')).toContainText('back another way');
    const list = page.getByTestId('refunds');
    await expect(list).toContainText('Given back another way than to the card: ');
    await expect(panel(page, 'given-back-confirm')).toHaveCount(0);
    if (left === undefined) {
      await expect(list).toContainText('the money was given back since');
      await expect(panel(page, 'given-back')).toHaveCount(0);
    } else {
      await expect(list).toContainText(`the customer still has to get ${left}`);
      await expect(panel(page, 'given-back')).toContainText(`At most ${left}`);
    }
    await axe(page);
    expect(posts(ps)).toEqual([
      [
        `${REFUND_PATH}/outside-records/${operationId(93)}/confirm`,
        { expected_version: 6, reason: REASON },
      ],
    ]);
    expect(ps.violations).toEqual([]);
  });
}

test('a refund the provider shows as paid: checked, then confirmed by naming exactly that read', async ({
  page,
}) => {
  const ps = refunded('UNKNOWN');
  ps.refundRead = 'SUCCEEDED';
  await open(page, ps);
  await expect(panel(page, 'check')).toContainText('No staff member has asked');
  await expect(panel(page, 'confirm')).toHaveCount(0);
  await expect(await review(page, 'check')).toContainText('nothing is sent again');
  await confirm(page, 'check');
  await expect(page.getByTestId('done')).toContainText('The result is not known yet');
  await expect(panel(page, 'check')).toContainText('its new answer is not here yet');
  await expect(panel(page, 'confirm')).toHaveCount(0);
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(panel(page, 'confirm')).toContainText(
    'showed this refund as paid, with exactly $50.00',
  );
  await expect(await review(page, 'confirm')).toContainText('It sends nothing to the provider');
  await axe(page);
  const read = ps.payment(1).intents[0]?.provider_read?.id;
  expect(read).toBeDefined();
  await confirm(page, 'confirm');
  await expect(page.getByTestId('done')).toContainText('confirmed and applied');
  await expect(page.getByTestId('refunds')).toContainText('$50.00: refunded');
  await expect(page.locator('[data-action^="refund-"]')).toHaveCount(0);
  const body = { expected_version: 6, operation_id: operationId(1), reason: REASON };
  expect(posts(ps)).toEqual([
    [RECONCILE, { ...body, action: 'READ' }],
    [RECONCILE, { ...body, action: 'CONFIRM', provider_read_id: read }],
  ]);
  expect(ps.violations).toEqual([]);
});

test('the provider paid another amount than asked: a colleague of whoever asked confirms exactly that amount', async ({
  page,
}) => {
  const ps = refunded('UNKNOWN');
  ps.refundRead = 'SUCCEEDED';
  ps.refundPaidAmount = usd(3000);
  await open(page, ps);
  await review(page, 'check');
  await confirm(page, 'check');
  await expect(page.getByTestId('done')).toContainText('The result is not known yet');
  await page.getByRole('button', { name: 'Refresh' }).click();
  // whoever asked sees the button too, and the server refuses them (D-9)
  await expect(page.getByTestId(/^refund-found-/)).toContainText(
    'but with $30.00 and not the $50.00 that Fixora asked for',
  );
  await refusedAsAsker(page, 'confirm');
  // the same page for a colleague
  const request = ps.payment(1).intents[0];
  if (request?.refund_shown === undefined || request.refund_shown === null)
    throw new Error('no refund shown');
  ps.payment(1).intents = [
    { ...request, refund_shown: { ...request.refund_shown, read_by_user_id: OTHER_STAFF_ID } },
  ];
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(await review(page, 'confirm')).toContainText('It then counts as a refund of $30.00');
  await axe(page);
  await confirm(page, 'confirm');
  await expect(page.getByTestId('refunds')).toContainText('$30.00: refunded');
  await expect(page.getByTestId('refunds')).toContainText('Fixora asked for $50.00');
  expect(posts(ps).map(([, body]) => (body as { action: string }).action)).toEqual([
    'READ',
    'CONFIRM',
    'CONFIRM',
  ]);
  expect(ps.violations).toEqual([]);
});

test('a refund that failed after it was recorded as paid: one asks, a colleague confirms, and it can be sent again', async ({
  page,
}) => {
  const ps = refunded('CONFIRMED');
  ps.refundRead = 'DECLINED';
  const payment = ps.payment(1);
  payment.state = 'PARTIALLY_REFUNDED';
  payment.refunds = payment.refunds.map((r) => ({
    ...r,
    status: 'COMPLETED' as const,
    completed_at: AT,
    in_question: true,
  }));
  payment.intents = payment.intents.map((i) => ({ ...i, resolution: 'APPLIED' as const }));
  payment.reconciliation_items = [
    stubItem(1, { kind: 'PROVIDER_ANSWER_CONFLICT', refund_id: REFUND }),
  ];
  await open(page, ps);
  await expect(page.getByTestId('refunds')).toContainText('the provider said later that it failed');
  await expect(page.locator('[data-section="items"]')).toContainText(
    'A refund that was recorded as paid may have failed',
  );
  await expect(panel(page, 'send-again')).toHaveCount(0);
  await expect(await review(page, 'check')).toContainText(
    'another staff member than you confirms that next',
  );
  await axe(page);
  await confirm(page, 'check');
  await expect(page.getByTestId('done')).toContainText('The result is not known yet');
  await page.getByRole('button', { name: 'Refresh' }).click();
  await refusedAsAsker(page, 'failed');
  // the same page for a colleague
  payment.intents = payment.intents.map((i) => ({
    ...i,
    refund_failed: { read_by_user_id: OTHER_STAFF_ID },
  }));
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(await review(page, 'failed')).toContainText('it is owed again');
  await axe(page);
  await confirm(page, 'failed');
  await expect(page.getByTestId('refunds')).toContainText('the customer still has to get it');
  await expect(panel(page, 'send-again')).toHaveCount(1);
  expect(posts(ps).map(([, body]) => (body as { action: string }).action)).toEqual([
    'READ',
    'CONFIRM',
    'CONFIRM',
  ]);
  expect(ps.violations).toEqual([]);
});

test('an older finding is not the new answer: it is named as older, and nobody confirms it', async ({
  page,
}) => {
  const ps = refunded('UNKNOWN', {
    id: operationId(80),
    found: 'SUCCEEDED',
    read_at: '2026-12-21T10:00:00.000Z',
  });
  ps.readsWait = true;
  await open(page, ps);
  await expect(panel(page, 'confirm')).toHaveCount(1);
  await review(page, 'check');
  await confirm(page, 'check');
  await expect(page.getByTestId('done')).toContainText('press Refresh in a moment');
  const refresh = page.getByRole('button', { name: 'Refresh' });
  await expect(panel(page, 'check')).toContainText('This is the older answer, from');
  await expect(panel(page, 'confirm')).toHaveCount(0);
  // looked too early: still nothing to confirm
  await refresh.click();
  await expect(refresh).toBeEnabled();
  await expect(panel(page, 'check')).toContainText('its new answer is not here yet');
  await expect(panel(page, 'confirm')).toHaveCount(0);
  ps.finishReads();
  await refresh.click();
  await expect(panel(page, 'check')).toContainText('gave no clear answer');
  await expect(panel(page, 'check')).not.toContainText('older');
  await expect(panel(page, 'confirm')).toHaveCount(0);
  expect(ps.violations).toEqual([]);
});

test('a read made since is never confirmed unseen', async ({ page }) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ps = refunded('DECLINED', {
    id: operationId(80),
    found: 'SUCCEEDED',
    read_at: '2026-12-21T10:00:00.000Z',
  });
  await open(page, ps);
  await review(page, 'confirm');
  // a colleague asks again meanwhile
  const now = ps.payment(1);
  now.intents = now.intents.map((i) => ({
    ...i,
    provider_read: {
      id: operationId(81),
      found: 'NOTHING' as const,
      read_at: '2026-12-21T11:00:00.000Z',
    },
    refund_shown: null,
  }));
  await confirm(page, 'confirm');
  await expect(page.locator('[data-section="actions"] [data-refusal]')).toContainText(
    'The provider was asked again after the answer you saw',
  );
  await expect(panel(page, 'confirm')).toHaveCount(0);
  expect(ps.payment(1).refunds[0]?.completed_at).toBeNull();
  expect(ps.violations).toEqual([]);
});

test('an old sign-in: sign in again in place, then the same request once', async ({ page }) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ps = refunded('NOT_ASKED');
  ps.recentSignIn = false;
  await open(page, ps);
  await review(page, 'withdraw');
  await confirm(page, 'withdraw');
  await expect(page.getByTestId('payment-state')).toHaveCount(0);
  ps.recentSignIn = true;
  await signInWithEmailCode(page);
  await expect(panel(page, 'withdraw').getByLabel('Reason (required)')).toHaveValue(REASON);
  await review(page, 'withdraw');
  await confirm(page, 'withdraw');
  await expect(page.getByTestId('done')).toBeVisible();
  const sent = ps.requestsTo(/\/withdraw$/);
  expect(sent).toHaveLength(2);
  expect(new Set(sent.map((r) => r.key)).size).toBe(1);
  expect(ps.violations).toEqual([]);
});

for (const [name, step] of [
  ['the same refund again', 'send-again'],
  ['a new refund', undefined],
] as const) {
  test(`D-9: whoever confirmed that a refund paid nothing sees the button too, and is refused in words: ${name}`, async ({
    page,
  }) => {
    expectConsoleErrors(REFUSED_STATUS);
    const ps = refunded('NOT_APPLIED');
    const payment = ps.payment(1);
    payment.intents = payment.intents.map((i) => ({
      ...i,
      not_taken_at: AT,
      not_taken_by_user_id: ME_ID,
    }));
    payment.refunds = payment.refunds.map((r) => ({ ...r, not_paid: 'OWED' as const }));
    await open(page, ps);
    await expect(page.getByTestId('needs-another-person')).toContainText(
      'Whoever confirmed that an earlier refund of this payment paid nothing cannot send the next one',
    );
    await axe(page);
    const form =
      step === undefined ? page.locator('[data-action="payment-refund"]') : panel(page, step);
    if (step === undefined) await form.getByLabel('Amount to refund (USD)').fill('50.00');
    await form.getByLabel('Reason (required)').fill(REASON);
    await form.getByRole('button', { name: 'Review and confirm' }).click();
    await form.getByRole('button', { name: /^Confirm: / }).click();
    await expect(refusal(page)).toContainText('Another staff member must do this');
    await expect(refusal(page)).toContainText('that an earlier refund paid nothing');
    await expect(page.getByTestId('done')).toHaveCount(0);
    await expect(form.getByLabel('Reason (required)')).toHaveValue(REASON);
    expect(ps.payment(1).refunds).toHaveLength(1);
    expect(ps.violations).toEqual([]);
  });
}
