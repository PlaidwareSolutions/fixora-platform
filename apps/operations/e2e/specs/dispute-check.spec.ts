import AxeBuilder from '@axe-core/playwright';
import { type Page, expect } from '@playwright/test';

import { expectConsoleErrors, signInWithEmailCode, stub, test } from '../fixtures';
import {
  PAYMENTS_ME,
  PaymentStub,
  itemId,
  paymentId,
  stubItem,
  stubPayment,
  usd,
} from '../payment-stub';

/**
 * "Check the disputes at the provider" (FIX-OPSW-008; G-COM-005-5), in a real browser against the
 * stand-in for Commerce's staff routes. Rule R-1: stubs only, no provider.
 */
const ID = 'payment-check-disputes';
const REASON = 'The reports disagree';
const PATH = `/api/v1/manage/payments/${paymentId(1)}/disputes/check`;

async function enter(page: Page): Promise<PaymentStub> {
  const ps = new PaymentStub();
  ps.payments = [
    stubPayment(1, {
      state: 'DISPUTED',
      version: 7,
      capture: { id: itemId(9), amount: usd(30000), captured_at: '2026-12-20T11:00:00.000Z' },
      reconciliation_items: [stubItem(1, { kind: 'PROVIDER_FACT_REFUSED' })],
    }),
  ];
  const stubs = await stub(page, PAYMENTS_ME);
  stubs.handler = ps.handler;
  await page.goto(`/ops/payments/${paymentId(1)}`);
  await signInWithEmailCode(page);
  // a reload before the sign-in is answered would end it
  await expect(page.getByTestId('payment-state')).toBeVisible();
  await expect(page.locator(`[data-action="${ID}"]`)).toHaveCount(1);
  return ps;
}

const panel = (page: Page) => page.locator(`[data-action="${ID}"]`);
const result = (page: Page) => page.getByTestId('dispute-check');
const posts = (ps: PaymentStub) => ps.requests.filter((r) => r.method === 'POST');

async function review(page: Page): Promise<void> {
  await panel(page).getByLabel('Reason (required)').fill(REASON);
  await panel(page).getByRole('button', { name: 'Review and confirm' }).click();
}
const confirm = (page: Page): Promise<void> =>
  panel(page)
    .getByRole('button', { name: /^Confirm: / })
    .click();

async function axe(page: Page): Promise<void> {
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(violations.map((v) => v.id)).toEqual([]);
}

test('the warning comes first, then one request, and what the provider showed stands with the disputes', async ({
  page,
}) => {
  const ps = await enter(page);
  await expect(result(page)).toHaveCount(0);
  await expect(panel(page).getByRole('button', { name: 'Review and confirm' })).toBeDisabled();
  await review(page);
  const statement = page.getByTestId(`${ID}-statement`);
  await expect(statement).toContainText(
    'Whoever asks cannot send this payment’s payout afterwards',
  );
  await expect(statement).toContainText('This moves no money');
  await axe(page);
  expect(posts(ps)).toHaveLength(0);
  await confirm(page);
  await expect(page.getByTestId('done')).toContainText('The result is not known yet');
  await expect(result(page)).toContainText('the customer lost');
  await expect(page.locator('[data-section="items"]')).toContainText('Open.');
  expect(posts(ps).map((r) => [r.path, r.body])).toEqual([
    [PATH, { expected_version: 7, reason: REASON }],
  ]);
  await axe(page);
  expect(ps.violations).toEqual([]);
});

test('an interrupted read claims nothing; asking again is a new request, and the latest check decides', async ({
  page,
}) => {
  const ps = await enter(page);
  ps.disputesShown = undefined;
  await review(page);
  await confirm(page);
  await expect(page.getByTestId('done')).toContainText('you can ask again');
  await expect(result(page)).toHaveCount(0);
  ps.disputesShown = 'ALL_WON';
  await review(page);
  await confirm(page);
  await expect(result(page)).toContainText('another staff member can ask to send the payout');
  ps.disputesShown = 'OPEN';
  await review(page);
  await confirm(page);
  await expect(result(page)).toContainText('still open at the provider');
  await expect(result(page)).not.toContainText('can ask to send');
  expect(posts(ps)).toHaveLength(3);
  expect(new Set(posts(ps).map((r) => r.key)).size).toBe(3);
  expect(ps.violations).toEqual([]);
});

test('no longer disputed: refused in words, and the page reads again', async ({ page }) => {
  expectConsoleErrors(/Failed to load resource/);
  const ps = await enter(page);
  await review(page);
  ps.payment(1).state = 'CAPTURED';
  await confirm(page);
  await expect(page.locator('[data-section="actions"] [data-refusal]')).toContainText(
    'This payment is not marked as disputed',
  );
  await expect(panel(page)).toHaveCount(0);
  expect(ps.violations).toEqual([]);
});

test('a dispute that Fixora could not record, of a charge that staff recorded: no refund before the check, then only of what is left', async ({
  page,
}) => {
  const ps = await enter(page);
  const payment = ps.payment(1);
  payment.state = 'CAPTURED';
  payment.unfinished_work_charge = {
    amount: usd(30000),
    charged_for: null,
    decided_at: '2026-12-20T11:00:00.000Z',
  };
  payment.recorded_charge = true;
  payment.dispute_return = { undecided: true, amount: usd(0) };
  payment.reconciliation_items = [];
  ps.disputesShown = 'LOST';
  ps.bankGaveBack = usd(700);
  await page.reload();
  const refund = page.locator('[data-action="payment-refund"]');
  await expect(page.getByTestId('bank-return')).toContainText('No refund can be sent until it is');
  await expect(panel(page)).toHaveCount(1);
  await expect(refund).toHaveCount(0);
  await review(page);
  await expect(page.getByTestId(`${ID}-statement`)).toContainText(
    'Whoever asks cannot ask for a refund of this charge afterwards',
  );
  await confirm(page);
  await expect(page.getByTestId('bank-return')).toHaveText('$7.00');
  await expect(result(page)).toContainText('What the bank gave back counts as given back');
  await expect(refund).toHaveCount(1);
  await expect(panel(page)).toHaveCount(0);
  await axe(page);
  expect(ps.violations).toEqual([]);
});

test('the provider never shows a dispute that was reported: its amount stays aside, and the rest can be refunded', async ({
  page,
}) => {
  const ps = await enter(page);
  const payment = ps.payment(1);
  payment.state = 'PARTIALLY_REFUNDED';
  payment.dispute_return = { undecided: true, amount: usd(0) };
  payment.reconciliation_items = [];
  ps.disputesShown = 'MISSING_DISPUTE';
  ps.leftAside = usd(700);
  await page.reload();
  const refund = page.locator('[data-action="payment-refund"]');
  await expect(refund).toHaveCount(0);
  await review(page);
  await confirm(page);
  await expect(page.getByTestId('bank-return')).toContainText('$7.00 stays aside for it');
  await expect(result(page)).toContainText('the part of the charge that is in no dispute');
  await expect(refund).toHaveCount(1);
  await axe(page);
  expect(ps.violations).toEqual([]);
});

test('a dispute of a partly refunded payment that Fixora could not record: the provider shows none, so the rest can be refunded', async ({
  page,
}) => {
  const ps = await enter(page);
  const payment = ps.payment(1);
  payment.state = 'PARTIALLY_REFUNDED';
  payment.dispute_return = { undecided: true, amount: usd(0) };
  payment.reconciliation_items = [];
  ps.disputesShown = 'MISSING_DISPUTE';
  ps.bankGaveBack = usd(0);
  await page.reload();
  const refund = page.locator('[data-action="payment-refund"]');
  await expect(page.getByTestId('bank-return')).toContainText('No refund can be sent until it is');
  await expect(refund).toHaveCount(0);
  await review(page);
  const statement = page.getByTestId(`${ID}-statement`);
  await expect(statement).toContainText('Whoever asks cannot send this payment’s payout');
  await expect(statement).toContainText('cannot ask for a refund of this charge afterwards');
  await confirm(page);
  await expect(result(page)).toContainText('The provider shows no dispute of this charge');
  await expect(refund).toHaveCount(1);
  await expect(panel(page)).toHaveCount(0);
  await axe(page);
  expect(ps.violations).toEqual([]);
});
