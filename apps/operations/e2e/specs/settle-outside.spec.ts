import AxeBuilder from '@axe-core/playwright';
import { type Locator, type Page, expect } from '@playwright/test';

import { expectConsoleErrors, signInWithEmailCode, stub, test } from '../fixtures';
import {
  PAYMENTS_ME,
  PaymentStub,
  type StubItem,
  itemId,
  operationId,
  paymentId,
  stubItem,
  stubPayment,
  usd,
} from '../payment-stub';
import { quiet } from '../place-checks';

/**
 * Two people end an alert that money may be in the wrong place, in a real browser (FIX-COM-005 box 4): one states
 * how it ended at the provider, another confirms, in the item's own place. Rule R-1: stubs only, no provider.
 */
const REFUSED_STATUS = /Failed to load resource/;
const REASON = 'Found both payments in the provider’s list';
const PATH = `/api/v1/manage/reconciliation-items/${itemId(1)}/settle-outside`;
const STATE = `state-${itemId(1)}`;
const CONFIRM = `confirm-${itemId(1)}`;
const WITHDRAW = `withdraw-${itemId(1)}`;
const CAME_BACK = 'The extra money came back to Fixora';

type Outside = NonNullable<StubItem['outside']>;
const stated = (stands = true): Outside => ({
  statement: {
    id: operationId(70),
    finding: 'EXTRA_MONEY_CAME_BACK',
    stated_at: '2026-12-21T10:00:00.000Z',
    stands,
  },
});
const alert = (outside: Outside): StubItem =>
  stubItem(1, { kind: 'PROVIDER_CALL_MISMATCH', difference: usd(1250), outside });

function onPayment(outside: Outside): PaymentStub {
  const ps = new PaymentStub();
  ps.payments = [stubPayment(1, { reconciliation_items: [alert(outside)] })];
  return ps;
}

async function open(page: Page, ps: PaymentStub, path = `/ops/payments/${paymentId(1)}`) {
  const stubs = await stub(page, PAYMENTS_ME);
  stubs.handler = ps.handler;
  await page.goto(path);
  await signInWithEmailCode(page);
}

const panel = (page: Page, id: string): Locator => page.locator(`[data-action="${id}"]`);
const review = (page: Page, id: string): Locator =>
  panel(page, id).getByRole('button', { name: 'Review and confirm' });
const press = (page: Page, id: string): Promise<void> =>
  panel(page, id)
    .getByRole('button', { name: /^Confirm: / })
    .click();
const posts = (ps: PaymentStub) =>
  ps.requests.filter((r) => r.method === 'POST').map((r) => [r.path, r.body]);

async function axe(page: Page): Promise<void> {
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(
    violations.map((v) => v.id),
    'axe violations',
  ).toEqual([]);
}

test('one person states how it ended, and the item stays open for a second person', async ({
  page,
}) => {
  const ps = onPayment({ statement: null });
  await open(page, ps);
  // the one-person form is not there
  await expect(panel(page, `close-${itemId(1)}`)).toHaveCount(0);
  await expect(panel(page, STATE)).toContainText('one person cannot close it');
  // short words with the item's number, which the text above names too
  await expect(review(page, STATE)).toHaveText('Review and confirm: State how item 00009301 ended');
  await expect(panel(page, STATE)).toContainText('Item 00009301, opened');
  await panel(page, STATE).getByLabel('Reason (required)').fill(REASON);
  await expect(review(page, STATE)).toBeDisabled();
  await panel(page, STATE)
    .getByLabel('What you found and settled at the provider')
    .selectOption({ label: CAME_BACK });
  await review(page, STATE).click();
  const statement = page.getByTestId(`${STATE}-statement`);
  await expect(statement).toContainText(`You state: ${CAME_BACK}.`);
  await expect(statement).toContainText('stays open until another staff member confirms');
  await expect(statement).toContainText('lifts nothing that Fixora holds back');
  await axe(page);
  await press(page, STATE);
  await expect(page.getByTestId('done')).toContainText('Another staff member must confirm it');
  await expect(page.getByTestId('statement-waits')).toContainText(CAME_BACK);
  expect(posts(ps)).toEqual([
    [
      PATH,
      { action: 'STATE', finding: 'EXTRA_MONEY_CAME_BACK', expected_version: 1, reason: REASON },
    ],
  ]);
  await axe(page);

  // the same person is told why they cannot confirm it, and can take it back
  expectConsoleErrors(REFUSED_STATUS);
  await expect(panel(page, CONFIRM).getByTestId('needs-another-person')).toBeVisible();
  await expect(review(page, CONFIRM)).toHaveText(
    'Review and confirm: Confirm and close item 00009301',
  );
  await expect(review(page, WITHDRAW)).toHaveText(
    'Review and confirm: Take back the statement on item 00009301',
  );
  await panel(page, CONFIRM).getByLabel('Reason (required)').fill(REASON);
  await review(page, CONFIRM).click();
  await press(page, CONFIRM);
  await expect(page.locator('[data-section="actions"] [data-refusal]')).toContainText(
    'you stated how this item ended yourself',
  );
  await panel(page, WITHDRAW).getByLabel('Reason (required)').fill('It was another payment');
  await review(page, WITHDRAW).click();
  await press(page, WITHDRAW);
  await expect(panel(page, STATE)).toBeVisible();
  await expect(panel(page, CONFIRM)).toHaveCount(0);
  expect(ps.violations).toEqual([]);
});

test('another person confirms a colleague’s statement, and the item is closed', async ({
  page,
}) => {
  const ps = onPayment(stated());
  await open(page, ps);
  await expect(panel(page, STATE)).toHaveCount(0);
  await panel(page, CONFIRM).getByLabel('Reason (required)').fill(REASON);
  await review(page, CONFIRM).click();
  await expect(page.getByTestId(`${CONFIRM}-statement`)).toContainText(CAME_BACK);
  await press(page, CONFIRM);
  await expect(page.getByTestId('done')).toHaveText('The item is closed.');
  await expect(panel(page, CONFIRM)).toHaveCount(0);
  expect(posts(ps)).toEqual([
    [
      PATH,
      { action: 'CONFIRM', statement_id: operationId(70), expected_version: 1, reason: REASON },
    ],
  ]);
  expect(ps.violations).toEqual([]);
});

test('whoever asked for the money is refused in words, and so is taking back another’s statement', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ps = onPayment(stated());
  ps.askedByMe = true;
  await open(page, ps);
  const refusal = page.locator('[data-section="actions"] [data-refusal]');
  await panel(page, CONFIRM).getByLabel('Reason (required)').fill(REASON);
  await review(page, CONFIRM).click();
  await press(page, CONFIRM);
  await expect(refusal).toContainText('A colleague who had no part in this must confirm it');
  await panel(page, WITHDRAW).getByLabel('Reason (required)').fill(REASON);
  await review(page, WITHDRAW).click();
  await press(page, WITHDRAW);
  await expect(refusal).toContainText('Only the person who stated this can take it back');
  await expect(page.getByText('SERVER PROSE')).toHaveCount(0);
  await axe(page);
  expect(ps.violations).toEqual([]);
});

test('a statement that something overtook is shown as void, and is stated again', async ({
  page,
}) => {
  const ps = onPayment(stated(false));
  await open(page, ps);
  await expect(page.getByTestId('statement-void')).toContainText('no longer counts');
  await expect(panel(page, CONFIRM)).toHaveCount(0);
  await expect(panel(page, STATE)).toBeVisible();
  await axe(page);
  expect(ps.violations).toEqual([]);
});

test('a report of no payment is ended the same way in the list, which says who it waits for', async ({
  page,
}) => {
  const ps = new PaymentStub();
  ps.looseItems = [stubItem(1, { kind: 'UNMATCHED_CAPTURE', outside: stated() })];
  await open(page, ps, '/ops/payments');
  await expect(page.getByTestId('waits-for-second-person')).toContainText(
    'Another one must confirm it',
  );
  await panel(page, CONFIRM).getByLabel('Reason (required)').fill(REASON);
  await review(page, CONFIRM).click();
  await axe(page);
  await press(page, CONFIRM);
  await expect(page.getByTestId('done')).toHaveText('The item is closed.');
  await expect(page.getByTestId('open-items-empty')).toBeVisible();
  expect(ps.violations).toEqual([]);
});

/** The person comes back to the browser tab, and the page reads again. */
const comesBack = (page: Page): Promise<void> =>
  page.evaluate(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });

for (const [where, path] of [
  ['on the payment page', `/ops/payments/${paymentId(1)}`],
  ['in the list', '/ops/payments'],
] as const) {
  for (const [id, other] of [
    [CONFIRM, WITHDRAW],
    [WITHDRAW, CONFIRM],
  ] as const) {
    test(`${where}, ${id === CONFIRM ? 'confirm' : 'take back'}: another statement starts its own step, and the same one keeps it`, async ({
      page,
    }) => {
      const loose = path === '/ops/payments';
      const item = (outside: Outside): StubItem =>
        loose ? stubItem(1, { kind: 'UNMATCHED_CAPTURE', outside }) : alert(outside);
      const ps = new PaymentStub();
      const show = (outside: Outside): void => {
        if (loose) ps.looseItems = [item(outside)];
        else ps.payments = [stubPayment(1, { reconciliation_items: [item(outside)] })];
      };
      show(stated());
      await open(page, ps, path);
      const reason = (form: string): Locator => panel(page, form).getByLabel('Reason (required)');
      await reason(id).fill(REASON);
      await reason(other).fill(REASON);
      await review(page, id).click();
      const statement = page.getByTestId(`${id}-statement`);
      await expect(statement).toBeVisible();
      const reads = ps.requests.length;
      await comesBack(page);
      await expect.poll(() => ps.requests.length).toBeGreaterThan(reads);
      await quiet(page);
      await expect(statement).toBeVisible();
      await expect(reason(id)).toHaveValue(REASON);
      await expect(reason(other)).toHaveValue(REASON);
      // away from the tab: it was taken back, and something else was stated about the same item
      show({
        statement: {
          id: operationId(71),
          finding: 'REPORT_WAS_WRONG',
          stated_at: '2026-12-21T11:00:00.000Z',
          stands: true,
        },
      });
      await comesBack(page);
      await expect(page.getByTestId('statement-waits')).not.toContainText(CAME_BACK);
      await expect(statement).toHaveCount(0);
      await expect(reason(id)).toHaveValue('');
      await expect(reason(other)).toHaveValue('');
      await expect(review(page, id)).toBeDisabled();
      expect(posts(ps)).toEqual([]);
      expect(ps.violations).toEqual([]);
    });
  }
}
