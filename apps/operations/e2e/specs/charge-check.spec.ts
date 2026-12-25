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
 * "Read the charge again" when a payout is missing because the amounts differ (FIX-OPSW-008;
 * G-COM-005-9), in a real browser against the stand-in for Commerce's staff routes. Rule R-1: stubs
 * only, no provider.
 */
const ID = 'payment-check-charge';
const REASON = 'The provider corrected the amount';
const PATH = `/api/v1/manage/payments/${paymentId(1)}/capture/check-again`;

async function enter(page: Page): Promise<PaymentStub> {
  const ps = new PaymentStub();
  ps.payments = [
    stubPayment(1, {
      state: 'CAPTURED',
      version: 6,
      capture: { id: itemId(9), amount: usd(30000), captured_at: '2026-12-20T11:00:00.000Z' },
      reconciliation_items: [stubItem(1, { kind: 'PAYOUT_NOT_CREATED', difference: usd(-500) })],
    }),
  ];
  const stubs = await stub(page, PAYMENTS_ME);
  stubs.handler = ps.handler;
  await page.goto(`/ops/payments/${paymentId(1)}`);
  await signInWithEmailCode(page);
  return ps;
}

const panel = (page: Page, id = ID) => page.locator(`[data-action="${id}"]`);
const reason = (page: Page, id = ID) => panel(page, id).getByLabel('Reason (required)');
const posts = (ps: PaymentStub) => ps.requests.filter((r) => r.method === 'POST');

async function confirm(page: Page, id = ID): Promise<void> {
  await panel(page, id).getByRole('button', { name: 'Review and confirm' }).click();
  await panel(page, id)
    .getByRole('button', { name: /^Confirm: / })
    .click();
}

async function axe(page: Page): Promise<void> {
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(violations.map((v) => v.id)).toEqual([]);
}

test('equal now: the recorded amount and effect first, one request without an amount, then the payout', async ({
  page,
}) => {
  const ps = await enter(page);
  ps.chargeShown = 'equal';
  await expect(panel(page).getByRole('button', { name: 'Review and confirm' })).toBeDisabled();
  await reason(page).fill(REASON);
  await panel(page).getByRole('button', { name: 'Review and confirm' }).click();
  const statement = page.getByTestId(`${ID}-statement`);
  await expect(statement).toContainText('Fixora recorded a charge of $300.00');
  await expect(statement).toContainText('closed under your name');
  await expect(statement).toContainText(
    'If the card fee is as large as the company’s share, no payout is set up',
  );
  await expect(statement).toContainText('This moves no money');
  await axe(page);
  expect(posts(ps)).toHaveLength(0);
  await panel(page)
    .getByRole('button', { name: /^Confirm: / })
    .click();
  await expect(page.getByTestId('done')).toContainText('The result is not known yet');
  await expect(page.locator('[data-section="payouts"]')).toContainText('Not ready to be sent');
  await expect(page.locator('[data-section="items"]')).toContainText('Closed by you');
  await expect(panel(page)).toHaveCount(0);
  expect(posts(ps).map((r) => [r.path, r.body])).toEqual([
    [PATH, { expected_version: 6, reason: REASON }],
  ]);
  await axe(page);
  expect(ps.violations).toEqual([]);
});

test('still different: no payout, nothing claimed, and it can be asked again as a new request', async ({
  page,
}) => {
  const ps = await enter(page);
  for (const times of [1, 2]) {
    await reason(page).fill(REASON);
    await confirm(page);
    await expect(page.getByTestId('done')).toContainText('you can ask again');
    await expect(page.getByTestId('done')).toContainText(
      'or a new item when the card fee leaves nothing to pay out',
    );
    await expect(page.getByTestId('payouts-none')).toBeVisible();
    await expect(page.locator('[data-section="items"]')).toContainText('Open.');
    await expect(reason(page)).toHaveValue('');
    expect(posts(ps)).toHaveLength(times);
  }
  expect(new Set(posts(ps).map((r) => r.key)).size).toBe(2);
  expect(ps.violations).toEqual([]);
});

test('the item cannot be closed while the amounts differ: said in words, with what to do', async ({
  page,
}) => {
  expectConsoleErrors(/Failed to load resource/);
  const ps = await enter(page);
  const close = `close-${itemId(1)}`;
  await reason(page, close).fill('Looked at it');
  await confirm(page, close);
  const refusal = page.locator('[data-section="actions"] [data-refusal]');
  await expect(refusal).toContainText('The provider shows another amount for this charge');
  await expect(refusal).toContainText('Read the charge again at the provider');
  expect(ps.payment(1).reconciliation_items[0]?.status).toBe('OPEN');
  expect(ps.violations).toEqual([]);
});

test('the card fee was the reason: the server says there is nothing to check, the reason stays', async ({
  page,
}) => {
  expectConsoleErrors(/Failed to load resource/);
  const ps = await enter(page);
  ps.feeRecorded = true;
  await reason(page).fill(REASON);
  await confirm(page);
  await expect(page.locator('[data-section="actions"] [data-refusal]')).toContainText(
    'The two amounts of this charge do not differ now',
  );
  await expect(reason(page)).toHaveValue(REASON);
  expect(ps.violations).toEqual([]);
});
