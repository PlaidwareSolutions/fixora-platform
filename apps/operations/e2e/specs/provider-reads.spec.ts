import AxeBuilder from '@axe-core/playwright';
import { type Locator, type Page, expect } from '@playwright/test';

import { expectConsoleErrors, signInWithEmailCode, stub, test } from '../fixtures';
import {
  ME_ID,
  PAYMENTS_ME,
  PaymentStub,
  itemId,
  operationId,
  paymentId,
  stubIntent,
  stubItem,
  stubPayment,
  usd,
} from '../payment-stub';

/**
 * A charge that was made after all, and a hold of another amount than asked, in a real browser
 * (FIX-OPSW-008; G-COM-005-12, G-COM-005-15): read at the provider, then confirmed by naming that read.
 * Rule R-1: stubs only, no provider.
 */
type Kind = 'charge' | 'hold';

const REFUSED_STATUS = /Failed to load resource/;
const REASON = 'Looked at it at the provider';
const RECONCILE = `/api/v1/manage/payments/${paymentId(1)}/reconcile`;
const BODY = { expected_version: 6, operation_id: operationId(1), reason: REASON };

function waiting(kind: Kind): PaymentStub {
  const ps = new PaymentStub();
  const charge = kind === 'charge';
  ps.payments = [
    stubPayment(1, {
      state: charge ? 'CAPTURE_PENDING' : 'AUTHORIZATION_PENDING',
      version: 6,
      ...(charge ? {} : { authorizations: [] }),
      intents: [
        stubIntent(1, {
          command: charge ? 'CapturePayment' : 'AuthorizePayment',
          resolution: 'RECONCILIATION',
          resolved_at: '2026-12-21T09:01:00.000Z',
          reconciliation_item_id: itemId(1),
          provider_answer: charge
            ? { status: 'DECLINED', amount: null, needs_confirmation: false }
            : { status: 'CONFIRMED', amount: usd(28000), needs_confirmation: false },
        }),
      ],
      reconciliation_items: [
        stubItem(1, { kind: charge ? 'PROVIDER_ANSWER_CONFLICT' : 'PROVIDER_FACT_REFUSED' }),
      ],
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
  page.locator(`[data-action="${step}-${operationId(1)}"]`);
const posts = (ps: PaymentStub) =>
  ps.requests.filter((r) => r.method === 'POST').map((r) => [r.path, r.body]);
const refusal = (page: Page): Locator => page.locator('[data-section="actions"] [data-refusal]');

const NOT_THEY = 'The person who pays and people of the company being paid cannot do this';

async function review(page: Page, step: string): Promise<Locator> {
  await panel(page, step).getByLabel('Reason (required)').fill(REASON);
  await panel(page, step).getByRole('button', { name: 'Review and confirm' }).click();
  return page.getByTestId(`${step}-${operationId(1)}-statement`);
}
const press = (page: Page, step: string): Promise<void> =>
  panel(page, step)
    .getByRole('button', { name: /^Confirm: / })
    .click();

/** The new answer comes with Refresh, never with the answer to the request. */
async function askAndRefresh(page: Page, step: string): Promise<void> {
  await press(page, step);
  await expect(page.getByTestId('done')).toContainText('The result is not known yet');
  await expect(panel(page, step)).toContainText('its new answer is not here yet');
  await page.getByRole('button', { name: 'Refresh' }).click();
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

for (const [kind, found, shown, effect, after, state] of [
  [
    'charge',
    'SUCCEEDED',
    'showed the card as charged, with exactly $300.00',
    'records the charge of $300.00 as made',
    'confirmed and applied',
    'Charged',
  ],
  [
    'hold',
    'DECLINED',
    'showed that the hold is gone',
    'ends this payment',
    'The payment has ended',
    'No hold on the card, no charge recorded',
  ],
] as const) {
  test(`a ${kind}: checked, then confirmed by naming exactly that read`, async ({ page }) => {
    const ps = waiting(kind);
    ps.requestRead = found;
    await open(page, ps);
    await expect(panel(page, `${kind}-check`)).toContainText('No staff member has asked');
    await expect(panel(page, `${kind}-confirm`)).toHaveCount(0);
    await expect(
      panel(page, `${kind}-check`).getByRole('button', { name: 'Review and confirm' }),
    ).toBeDisabled();
    const question = await review(page, `${kind}-check`);
    await expect(question).toContainText('nothing is sent again');
    await expect(question).toContainText('This moves no money');
    await expect(question).toContainText(NOT_THEY);
    await askAndRefresh(page, `${kind}-check`);
    await expect(panel(page, `${kind}-confirm`)).toContainText(shown);
    const statement = await review(page, `${kind}-confirm`);
    await expect(statement).toContainText(effect);
    await expect(statement).toContainText('It sends nothing to the provider');
    // the limits are said before the click
    await expect(statement).toContainText('another staff member must confirm it');
    await expect(statement).toContainText(NOT_THEY);
    await expect(statement).toContainText('sign-in from the last 15 minutes');
    await axe(page);
    const read = ps.payment(1).intents[0]?.provider_read?.id;
    expect(read).toBeDefined();
    expect(posts(ps)).toHaveLength(1);
    await press(page, `${kind}-confirm`);
    await expect(page.getByTestId('done')).toContainText(after);
    await expect(page.getByTestId('payment-state')).toContainText(state);
    await expect(page.locator(`[data-action^="${kind}-"]`)).toHaveCount(0);
    await expect(page.locator('[data-status="OPEN"]')).toHaveCount(0);
    expect(posts(ps)).toEqual([
      [RECONCILE, { ...BODY, action: 'READ' }],
      [RECONCILE, { ...BODY, action: 'CONFIRM', provider_read_id: read }],
    ]);
    expect(ps.violations).toEqual([]);
  });

  test(`a ${kind}: the person who pays may not even ask; the refusal is in words`, async ({
    page,
  }) => {
    expectConsoleErrors(REFUSED_STATUS);
    const ps = waiting(kind);
    ps.payment(1).payer_user_id = ME_ID;
    await open(page, ps);
    await review(page, `${kind}-check`);
    await press(page, `${kind}-check`);
    await expect(refusal(page)).toContainText('You may not do this for this payment');
    await expect(refusal(page)).toContainText('Ask another staff member');
    await expect(page.getByText('SERVER PROSE')).toHaveCount(0);
    await expect(page.getByTestId('done')).toHaveCount(0);
    // nothing was asked, so the page does not wait for an answer
    await expect(panel(page, `${kind}-check`)).toContainText('No staff member has asked');
    expect(ps.violations).toEqual([]);
  });

  test(`a ${kind}: whoever judged a conflict about it is refused in words, and nothing moves`, async ({
    page,
  }) => {
    expectConsoleErrors(REFUSED_STATUS);
    const ps = waiting(kind);
    ps.requestRead = found;
    const payment = ps.payment(1);
    payment.reconciliation_items = [
      ...payment.reconciliation_items,
      stubItem(2, {
        kind: 'PROVIDER_ANSWER_CONFLICT',
        status: 'RESOLVED',
        resolved_by_user_id: ME_ID,
        resolved_at: '2026-12-21T11:00:00.000Z',
      }),
    ];
    await open(page, ps);
    await review(page, `${kind}-check`);
    await askAndRefresh(page, `${kind}-check`);
    await review(page, `${kind}-confirm`);
    await press(page, `${kind}-confirm`);
    await expect(refusal(page)).toContainText('Another staff member must confirm this');
    await expect(page.getByText('SERVER PROSE')).toHaveCount(0);
    await expect(page.getByTestId('done')).toHaveCount(0);
    expect(ps.payment(1).version).toBe(6);
    expect(ps.violations).toEqual([]);
  });
}

test('a charge tried with different fees: said before the click, refused in words, and nothing is recorded', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ps = waiting('charge');
  ps.requestRead = 'SUCCEEDED';
  ps.feesDiffer = true;
  await open(page, ps);
  await review(page, 'charge-check');
  await askAndRefresh(page, 'charge-check');
  await expect(await review(page, 'charge-confirm')).toContainText(
    'more than once with different Fixora fees, the one that the provider shows is recorded',
  );
  await press(page, 'charge-confirm');
  await expect(refusal(page)).toContainText('Fixora cannot tell which fee was taken');
  await expect(refusal(page)).toContainText('Tell the commerce lead');
  await expect(page.getByText('SERVER PROSE')).toHaveCount(0);
  await expect(page.getByTestId('done')).toHaveCount(0);
  expect(ps.payment(1)).toMatchObject({ state: 'CAPTURE_PENDING', version: 6, capture: null });
  expect(ps.violations).toEqual([]);
});

test('a read that settles nothing offers no confirmation, only the question again', async ({
  page,
}) => {
  const ps = waiting('hold');
  await open(page, ps);
  await review(page, 'hold-check');
  await askAndRefresh(page, 'hold-check');
  await expect(panel(page, 'hold-check')).toContainText('did not show that the hold is gone');
  await expect(panel(page, 'hold-confirm')).toHaveCount(0);
  expect(ps.violations).toEqual([]);
});

test('an older finding is not the new answer: it is named as older, and nobody confirms it', async ({
  page,
}) => {
  const ps = waiting('charge');
  ps.readsWait = true;
  const older = ps.payment(1);
  older.intents = older.intents.map((i) => ({
    ...i,
    provider_read: {
      id: operationId(80),
      found: 'SUCCEEDED' as const,
      read_at: '2026-12-19T08:00:00.000Z',
    },
  }));
  await open(page, ps);
  await expect(panel(page, 'charge-confirm')).toHaveCount(1);
  await review(page, 'charge-check');
  await press(page, 'charge-check');
  await expect(page.getByTestId('done')).toContainText('press Refresh in a moment');
  const line = page.getByTestId(`charge-read-${operationId(1)}`);
  const refresh = page.getByRole('button', { name: 'Refresh' });
  await expect(line).toContainText('This is the older answer, from');
  await expect(panel(page, 'charge-confirm')).toHaveCount(0);
  // looked too early: still nothing to confirm
  await refresh.click();
  await expect(refresh).toBeEnabled();
  await expect(line).toContainText('its new answer is not here yet');
  await expect(panel(page, 'charge-confirm')).toHaveCount(0);
  ps.finishReads();
  await refresh.click();
  await expect(line).toHaveText(/^Asked .*no proof/);
  await expect(panel(page, 'charge-confirm')).toHaveCount(0);
  expect(ps.violations).toEqual([]);
});

test('a charge whose hold is gone: a person confirms it, and the payment ends without a charge', async ({
  page,
}) => {
  const ps = waiting('charge');
  ps.requestRead = 'DECLINED';
  await open(page, ps);
  await review(page, 'charge-check');
  await askAndRefresh(page, 'charge-check');
  // nothing is recorded as charged, and the card is not charged again beside it
  await expect(panel(page, 'charge-confirm')).toHaveCount(0);
  await expect(page.locator('[data-action="payment-charge-again"]')).toHaveCount(0);
  const statement = await review(page, 'charge-hold-confirm');
  await expect(statement).toContainText('ends this payment without a charge');
  await expect(statement).toContainText('sign-in from the last 15 minutes');
  await axe(page);
  const read = ps.payment(1).intents[0]?.provider_read?.id;
  await press(page, 'charge-hold-confirm');
  await expect(page.getByTestId('done')).toContainText('The payment has ended without a charge');
  await expect(page.getByTestId('payment-state')).toContainText(
    'No hold on the card, no charge recorded',
  );
  expect(posts(ps).at(-1)).toEqual([
    RECONCILE,
    { ...BODY, action: 'CONFIRM', provider_read_id: read },
  ]);
  expect(ps.payment(1)).toMatchObject({ state: 'AUTH_FAILED', capture: null });
  expect(ps.violations).toEqual([]);
});

test('a wrong hold that was charged: refused in words, and the payment stays', async ({ page }) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ps = waiting('hold');
  ps.requestRead = 'DECLINED';
  ps.holdCharged = true;
  await open(page, ps);
  await review(page, 'hold-check');
  await askAndRefresh(page, 'hold-check');
  // the promise of a new card has its limits
  await expect(await review(page, 'hold-confirm')).toContainText(
    'unless the company no longer has the job or earlier holds of this job still have open items',
  );
  await press(page, 'hold-confirm');
  await expect(refusal(page)).toContainText('The provider reported that this hold was charged');
  await expect(refusal(page)).toContainText('tell the commerce lead');
  await expect(page.getByText('SERVER PROSE')).toHaveCount(0);
  expect(ps.payment(1)).toMatchObject({ state: 'AUTHORIZATION_PENDING', version: 6 });
  expect(ps.violations).toEqual([]);
});

test('a charge still open, asked again: the older finding is named as older and is not confirmed', async ({
  page,
}) => {
  const ps = waiting('charge');
  ps.readsWait = true;
  const older = ps.payment(1);
  older.intents = older.intents.map((i) => ({
    ...i,
    resolution: null,
    resolved_at: null,
    provider_answer: { status: 'UNKNOWN' as const, amount: null, needs_confirmation: false },
    provider_read: {
      id: operationId(80),
      found: 'SUCCEEDED' as const,
      read_at: '2026-12-19T08:00:00.000Z',
    },
  }));
  await open(page, ps);
  await expect(panel(page, 'charge-confirm')).toHaveCount(1);
  await expect(await review(page, 'ask')).toContainText('nothing is sent again');
  await press(page, 'ask');
  await expect(page.getByTestId('done')).toBeVisible();
  await expect(page.getByTestId('provider-read')).toContainText('This is the older answer, from');
  await expect(panel(page, 'charge-confirm')).toHaveCount(0);
  ps.finishReads();
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.getByTestId('provider-read')).toHaveText(/^Asked .*no proof/);
  await expect(panel(page, 'charge-confirm')).toHaveCount(0);
  expect(ps.violations).toEqual([]);
});

test('a charge the provider did not take: it is sent again by an action of its own', async ({
  page,
}) => {
  const ps = waiting('charge');
  const now = ps.payment(1);
  now.intents = now.intents.map((i) => ({
    ...i,
    resolution: null,
    resolved_at: null,
    provider_answer: { status: 'NOT_APPLIED' as const, amount: null, needs_confirmation: false },
  }));
  await open(page, ps);
  await expect(panel(page, 'ask')).toContainText('Send again what the provider did not take');
  const statement = await review(page, 'ask');
  await expect(statement).toContainText('the customer’s card can be charged $300.00');
  await expect(statement).not.toContainText('nothing is sent again');
  await expect(statement).not.toContainText('This moves no money');
  await axe(page);
  await press(page, 'ask');
  await expect(page.getByTestId('done')).toBeVisible();
  expect(ps.payment(1).intents.map((i) => i.provider_answer.status)).toEqual(['IN_PROGRESS']);
  expect(ps.violations).toEqual([]);
});

test('a read made since is never confirmed unseen', async ({ page }) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ps = waiting('charge');
  ps.requestRead = 'SUCCEEDED';
  await open(page, ps);
  await review(page, 'charge-check');
  await askAndRefresh(page, 'charge-check');
  await review(page, 'charge-confirm');
  // a colleague asks again meanwhile
  const now = ps.payment(1);
  now.intents = now.intents.map((i) => ({
    ...i,
    provider_read: {
      id: operationId(81),
      found: 'NOTHING' as const,
      read_at: '2026-12-21T11:00:00.000Z',
    },
  }));
  await press(page, 'charge-confirm');
  await expect(refusal(page)).toContainText(
    'The provider was asked again after the answer you saw',
  );
  await expect(panel(page, 'charge-confirm')).toHaveCount(0);
  await expect(panel(page, 'charge-check')).toContainText('no proof');
  expect(ps.payment(1).capture).toBeNull();
  expect(ps.violations).toEqual([]);
});

test('a confirmation whose answer is lost is sent again with one key, and records one charge', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ps = waiting('charge');
  ps.requestRead = 'SUCCEEDED';
  await open(page, ps);
  await review(page, 'charge-check');
  await askAndRefresh(page, 'charge-check');
  await review(page, 'charge-confirm');
  const before = ps.requestsTo(/\/reconcile$/).length;
  ps.loseAnswers = 1;
  await press(page, 'charge-confirm');
  await expect(page.getByTestId('done')).toContainText('confirmed and applied');
  const sent = ps.requestsTo(/\/reconcile$/).slice(before);
  expect(sent.length).toBeGreaterThan(1);
  expect(new Set(sent.map((r) => r.key)).size, 'keys of one press').toBe(1);
  expect(ps.payment(1).version).toBe(7);
  expect(ps.violations).toEqual([]);
});

test('an old sign-in: sign in again in place, then the same request once', async ({ page }) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ps = waiting('hold');
  ps.recentSignIn = false;
  await open(page, ps);
  await review(page, 'hold-check');
  await press(page, 'hold-check');
  await expect(page.getByTestId('payment-state')).toHaveCount(0);
  ps.recentSignIn = true;
  await signInWithEmailCode(page);
  await expect(panel(page, 'hold-check').getByLabel('Reason (required)')).toHaveValue(REASON);
  await review(page, 'hold-check');
  await press(page, 'hold-check');
  await expect(page.getByTestId('done')).toBeVisible();
  const sent = ps.requestsTo(/\/reconcile$/);
  expect(sent).toHaveLength(2);
  expect(new Set(sent.map((r) => r.key)).size).toBe(1);
  expect(ps.violations).toEqual([]);
});

test('the hold of an ended job that the provider refused to free: checked, then confirmed as gone', async ({
  page,
}) => {
  const ps = new PaymentStub();
  const { operation_id, amount, asked_at } = stubIntent(1);
  ps.requestRead = 'DECLINED';
  ps.payments = [
    stubPayment(1, {
      state: 'AUTHORIZED',
      version: 6,
      intents: [],
      hold_release: 'PENDING',
      hold_release_request: {
        operation_id,
        amount,
        asked_at,
        resolution: 'RECONCILIATION',
        resolved_at: '2026-12-21T09:01:00.000Z',
        reconciliation_item_id: itemId(1),
        provider_read: null,
        provider_answer: { status: 'NOT_APPLIED', amount: null, needs_confirmation: false },
      },
      reconciliation_items: [stubItem(1, { kind: 'PROVIDER_NOT_APPLIED' })],
    }),
  ];
  await open(page, ps);
  await expect(panel(page, 'release-check')).toContainText('No staff member has asked');
  await expect(panel(page, 'release-confirm')).toHaveCount(0);
  await expect(page.locator('[data-action="payment-capture"]')).toHaveCount(0);
  await expect(await review(page, 'release-check')).toContainText('nothing is sent again');
  await askAndRefresh(page, 'release-check');
  const statement = await review(page, 'release-confirm');
  await expect(statement).toContainText('the hold of $300.00 is gone');
  await expect(statement).toContainText('Nothing can be charged on this payment any more');
  await axe(page);
  const read = ps.payment(1).hold_release_request?.provider_read?.id;
  expect(read).toBeDefined();
  await press(page, 'release-confirm');
  await expect(page.getByTestId('done')).toContainText('The hold is recorded as freed');
  await expect(page.getByTestId('payment-state')).toHaveText(
    'The hold was freed, nothing was charged',
  );
  await expect(page.locator('[data-status="OPEN"]')).toHaveCount(0);
  expect(posts(ps)).toEqual([
    [RECONCILE, { ...BODY, action: 'READ' }],
    [RECONCILE, { ...BODY, action: 'CONFIRM', provider_read_id: read }],
  ]);
  expect(ps.violations).toEqual([]);
});
