import AxeBuilder from '@axe-core/playwright';
import { type Page, expect } from '@playwright/test';

import { expectConsoleErrors, signInWithEmailCode, stub, test } from '../fixtures';
import {
  PAYMENTS_ME,
  PaymentStub,
  itemId,
  paymentId,
  stubIntent,
  stubItem,
  stubPayment,
} from '../payment-stub';

/**
 * "Charge again" after a charge the provider did not make (FIX-OPSW-008; FIX-COM-005), in a real
 * browser against the stand-in for Commerce's staff routes. Rule R-1: stubs only, no provider.
 */
const ID = 'payment-charge-again';
const REASON = 'The customer spoke with the bank';
const PATH = `/api/v1/manage/payments/${paymentId(1)}/capture/retry`;

const declinedCharge = () =>
  stubPayment(1, {
    state: 'CAPTURE_PENDING',
    version: 4,
    reconciliation_items: [stubItem(1, { kind: 'PROVIDER_DECLINED' })],
    intents: [
      stubIntent(1, {
        resolution: 'RECONCILIATION',
        reconciliation_item_id: itemId(1),
        provider_answer: { status: 'DECLINED', amount: null, needs_confirmation: false },
      }),
    ],
  });

async function enter(page: Page): Promise<PaymentStub> {
  const ps = new PaymentStub();
  ps.payments = [declinedCharge()];
  const stubs = await stub(page, PAYMENTS_ME);
  stubs.handler = ps.handler;
  await page.goto(`/ops/payments/${paymentId(1)}`);
  await signInWithEmailCode(page);
  return ps;
}

const panel = (page: Page) => page.locator(`[data-action="${ID}"]`);
const reason = (page: Page) => panel(page).getByLabel('Reason (required)');
const review = (page: Page) => panel(page).getByRole('button', { name: 'Review and confirm' });
const posts = (ps: PaymentStub) => ps.requests.filter((r) => r.method === 'POST');

async function confirm(page: Page): Promise<void> {
  await review(page).click();
  await panel(page)
    .getByRole('button', { name: /^Confirm: / })
    .click();
}

async function axe(page: Page): Promise<void> {
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(violations.map((v) => v.id)).toEqual([]);
}

test('the amount and effect first, a reason, one request; then nothing is offered until it is answered', async ({
  page,
}) => {
  const ps = await enter(page);
  await expect(page.getByTestId('charge-not-made')).toContainText('The provider declined');
  await expect(review(page)).toBeDisabled();
  await reason(page).fill(REASON);
  await review(page).click();
  const statement = page.getByTestId(`${ID}-statement`);
  await expect(statement).toContainText('$300.00');
  await expect(statement).toContainText('closes the open item');
  await expect(statement).toContainText('Test money only');
  await axe(page);
  expect(posts(ps)).toHaveLength(0);
  await panel(page)
    .getByRole('button', { name: /^Confirm: / })
    .click();
  await expect(page.getByTestId('done')).toContainText('The outcome is not known yet');
  await expect(panel(page)).toHaveCount(0);
  await expect(page.getByTestId('charged')).toHaveText('Nothing');
  await expect(page.locator('main')).not.toContainText(/was charged|success/i);
  expect(posts(ps).map((r) => [r.path, r.body])).toEqual([
    [PATH, { expected_version: 4, reason: REASON }],
  ]);
  await axe(page);
  expect(ps.violations).toEqual([]);
});

test('the latest check showed a charge: it is said before anybody asks for another one', async ({
  page,
}) => {
  const ps = await enter(page);
  await expect(review(page)).toBeVisible();
  await expect(page.getByTestId('charge-again-shown')).toHaveCount(0);
  const [intent] = ps.payment(1).intents;
  if (intent === undefined) throw new Error('no request');
  ps.payment(1).reported_charge = {
    operation_id: intent.operation_id,
    read_by_user_id: null,
    shown: 'CHARGED',
    charged_amount: null,
  };
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.getByTestId('charge-again-shown')).toContainText('the server refuses');
  await axe(page);
  expect(posts(ps)).toHaveLength(0);
});

for (const [precondition, title] of [
  ['DECLINE_NOT_PROVEN', 'It is not certain that the earlier charge or refund took no money'],
  ['CHARGE_REPORTED', 'The provider reported that this charge was made'],
  ['HOLD_LAPSED', 'The hold on the card is too old to charge'],
  ['SECOND_PERSON_NEEDED', 'Another staff member must do this'],
] as const) {
  test(`the server refuses with ${precondition}: said in words, the button and the reason stay`, async ({
    page,
  }) => {
    expectConsoleErrors(/Failed to load resource/);
    const ps = await enter(page);
    ps.captureRetryRefused = precondition;
    await reason(page).fill(REASON);
    await confirm(page);
    await expect(page.locator('[data-section="actions"] [data-refusal]')).toContainText(title);
    await expect(reason(page)).toHaveValue(REASON);
    await expect(review(page)).toBeEnabled();
    expect(ps.payment(1).intents).toHaveLength(1);
    expect(ps.violations).toEqual([]);
  });
}

test('without a fresh sign-in it is asked for once, and the same request is sent again', async ({
  page,
}) => {
  expectConsoleErrors(/Failed to load resource/);
  const ps = await enter(page);
  ps.recentSignIn = false;
  await reason(page).fill(REASON);
  await confirm(page);
  await expect(page.locator('[data-state="recent_sign_in_required"]')).toBeVisible();
  ps.recentSignIn = true;
  await signInWithEmailCode(page);
  await expect(reason(page)).toHaveValue(REASON);
  await confirm(page);
  await expect(page.getByTestId('done')).toBeVisible();
  const [first, second, ...more] = posts(ps);
  expect(more).toEqual([]);
  expect(second?.key).toBe(first?.key);
  expect(second?.body).toEqual(first?.body);
  expect(ps.payment(1).intents).toHaveLength(2);
});

test('an answer that is lost charges once', async ({ page }) => {
  expectConsoleErrors(/Failed to load resource/);
  const ps = await enter(page);
  ps.loseAnswers = 1;
  await reason(page).fill(REASON);
  await confirm(page);
  await expect(page.getByTestId('done')).toBeVisible();
  expect(new Set(posts(ps).map((r) => r.key)).size).toBe(1);
  expect(ps.payment(1).intents).toHaveLength(2);
});
