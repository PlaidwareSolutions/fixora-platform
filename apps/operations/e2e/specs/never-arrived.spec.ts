import AxeBuilder from '@axe-core/playwright';
import { type Page, expect } from '@playwright/test';

import { expectConsoleErrors, signInWithEmailCode, stub, test } from '../fixtures';
import {
  ME_ID,
  OTHER_STAFF_ID,
  PAYMENTS_ME,
  PaymentStub,
  itemId,
  operationId,
  paymentId,
  stubIntent,
  stubItem,
  stubPayment,
} from '../payment-stub';

/**
 * A request whose answer was lost and that never reached the provider, in a real browser (FIX-COM-005 box 2;
 * G-COM-002-16): one person asks, another one ends it. Rule R-1: stubs only, no provider.
 */
const REASON = 'Looked at it at the provider';
const FROM = '2026-12-21T08:00:00.000Z';
const READ_ID = operationId(91);
const id = operationId(1);

function lost(
  command: 'AuthorizePayment' | 'AdjustAuthorization' | 'CapturePayment',
  read: { by: string; nothingTaken: boolean; holdGone?: true } | null,
  everyHold = false,
): PaymentStub {
  const ps = new PaymentStub();
  const hold = command === 'AuthorizePayment';
  ps.payments = [
    stubPayment(1, {
      state: {
        AuthorizePayment: 'AUTHORIZATION_PENDING',
        AdjustAuthorization: 'AUTHORIZED',
        CapturePayment: 'CAPTURE_PENDING',
      }[command] as 'AUTHORIZED',
      version: 6,
      ...(hold ? { authorizations: [] } : {}),
      intents: [
        stubIntent(1, {
          command,
          reconciliation_item_id: itemId(1),
          not_taken: {
            possible_from: FROM,
            every_hold: everyHold,
            read:
              read === null
                ? null
                : {
                    id: READ_ID,
                    nothing_taken: read.nothingTaken,
                    hold_gone: read.holdGone ?? false,
                    read_at: '2026-12-21T09:30:00.000Z',
                    read_by_user_id: read.by,
                  },
          },
        }),
      ],
      reconciliation_items: [stubItem(1, { kind: 'PROVIDER_OUTCOME_UNKNOWN' })],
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

const panel = (page: Page) => page.locator(`[data-action="not-taken-confirm-${id}"]`);

async function axe(page: Page): Promise<void> {
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(
    violations.map((v) => v.id),
    'axe violations',
  ).toEqual([]);
}

async function confirm(page: Page): Promise<void> {
  await panel(page).getByLabel('Reason (required)').fill(REASON);
  await panel(page).getByRole('button', { name: 'Review and confirm' }).click();
  await expect(page.getByTestId(`not-taken-confirm-${id}-statement`)).toContainText(
    'This moves no money',
  );
  await axe(page);
  await panel(page)
    .getByRole('button', { name: /^Confirm: / })
    .click();
}

test('a card hold that never arrived: a second person ends it by naming the read, and the page says what comes next', async ({
  page,
}) => {
  const ps = lost('AuthorizePayment', { by: OTHER_STAFF_ID, nothingTaken: true });
  await open(page, ps);
  await expect(page.getByTestId(`not-taken-found-${id}`)).toContainText('never arrived');
  await axe(page);
  await confirm(page);
  await expect(page.getByTestId('done')).toContainText('the customer can enter a card again');
  expect(ps.requests.filter((r) => r.method === 'POST').map((r) => r.body)).toEqual([
    {
      expected_version: 6,
      operation_id: id,
      action: 'CONFIRM_NOT_TAKEN',
      reason: REASON,
      provider_read_id: READ_ID,
    },
  ]);
  await expect(page.locator(`[data-request="${id}"]`)).toContainText(
    'Two staff members saw at the provider that nothing came of it',
  );
  await expect(panel(page)).toHaveCount(0);
  expect(ps.violations).toEqual([]);
});

test('a higher hold whose hold is gone: the page says that nothing is held, and that a card is entered again', async ({
  page,
}) => {
  const ps = lost('AdjustAuthorization', {
    by: OTHER_STAFF_ID,
    nothingTaken: true,
    holdGone: true,
  });
  await open(page, ps);
  await expect(page.getByTestId(`not-taken-found-${id}`)).toContainText(
    'the hold is gone from the card and was never charged',
  );
  await axe(page);
  await confirm(page);
  await expect(page.getByTestId('done')).toContainText('the customer can enter a card again');
  expect(ps.violations).toEqual([]);
});

test('two holds were told of: a second person ends it once every hold is gone, and the page never says that it did not arrive', async ({
  page,
}) => {
  const ps = lost(
    'AuthorizePayment',
    { by: OTHER_STAFF_ID, nothingTaken: true, holdGone: true },
    true,
  );
  await open(page, ps);
  await expect(page.getByTestId(`not-taken-found-${id}`)).toContainText(
    'every hold that this request can have made is gone from the card',
  );
  await expect(page.locator('[data-section="actions"]')).not.toContainText('never arrived');
  await axe(page);
  await confirm(page);
  await expect(page.getByTestId('done')).toContainText('the customer can enter a card again');
  expect(ps.violations).toEqual([]);
});

for (const [name, read, testId, words] of [
  ['nobody asked yet', null, 'ask', 'It may still arrive until'],
  [
    'the read proves nothing',
    { by: OTHER_STAFF_ID, nothingTaken: false },
    'no-proof',
    'did not prove',
  ],
] as const) {
  test(`no button to end it: ${name}`, async ({ page }) => {
    const ps = lost('CapturePayment', read);
    await open(page, ps);
    await expect(page.getByTestId(`not-taken-${testId}-${id}`)).toContainText(words);
    await expect(panel(page)).toHaveCount(0);
    await axe(page);
    expect(ps.violations).toEqual([]);
  });
}

test('a charge declined after an unanswered try: the page says "not charged", and never "it never arrived"', async ({
  page,
}) => {
  const ps = lost('CapturePayment', { by: OTHER_STAFF_ID, nothingTaken: true });
  const payment = ps.payment(1);
  payment.intents = payment.intents.map((intent) => ({
    ...intent,
    resolution: 'RECONCILIATION' as const,
    resolved_at: '2026-12-20T09:00:00.000Z',
    provider_answer: { status: 'DECLINED' as const, amount: null, needs_confirmation: false },
  }));
  payment.reconciliation_items = [stubItem(1, { kind: 'PROVIDER_DECLINED' })];
  await open(page, ps);
  await expect(page.getByTestId(`not-taken-found-${id}`)).toContainText('The card was not charged');
  await expect(page.locator('main')).not.toContainText('never arrived');
  await axe(page);
  await confirm(page);
  await expect(page.getByTestId('done')).toContainText('a staff member can charge it again');
  await expect(page.locator(`[data-request="${id}"]`)).toContainText(
    'Two staff members saw at the provider that the card was not charged',
  );
  await expect(page.locator('main')).not.toContainText('never arrived');
  expect(ps.violations).toEqual([]);
});

test('D-9: whoever asked the provider sees the button too, and the server refuses them in words', async ({
  page,
}) => {
  expectConsoleErrors(/Failed to load resource/);
  const ps = lost('CapturePayment', { by: ME_ID, nothingTaken: true });
  await open(page, ps);
  await expect(panel(page).getByTestId('needs-another-person')).toContainText(
    'Whoever asked the provider cannot confirm it',
  );
  await confirm(page);
  const refusal = page.locator('[data-section="actions"] [data-refusal]');
  await expect(refusal).toContainText('Another staff member must confirm this');
  await expect(refusal).toContainText('about a request that may never have arrived');
  await expect(panel(page)).toBeVisible();
  await expect(page.getByTestId('done')).toHaveCount(0);
  expect(ps.payment(1).intents[0]?.resolution).toBeNull();
  expect(ps.violations).toEqual([]);
});

test('refused when something reported it after all: the page says so in plain words', async ({
  page,
}) => {
  expectConsoleErrors(/Failed to load resource/);
  const ps = lost('CapturePayment', { by: OTHER_STAFF_ID, nothingTaken: true });
  ps.arrivedAfterAll = true;
  await open(page, ps);
  await confirm(page);
  await expect(page.locator('[data-section="actions"] [data-refusal]')).toContainText(
    'The provider’s report says something else',
  );
  expect(ps.payment(1).intents[0]?.resolution).toBeNull();
  expect(ps.violations).toEqual([]);
});
