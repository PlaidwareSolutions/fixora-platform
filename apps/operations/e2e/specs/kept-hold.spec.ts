import AxeBuilder from '@axe-core/playwright';
import { type Locator, type Page, expect } from '@playwright/test';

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
  usd,
} from '../payment-stub';
import { holdAll, quiet } from '../place-checks';

/**
 * The ways out for a payment that no command could move, in a real browser (FIX-COM-005): the decision about
 * the kept hold of an unfinished job, a hold that was charged instead of freed, and a reported charge that was
 * false. Rule R-1: stubs only, no provider.
 */
const REFUSED_STATUS = /Failed to load resource/;
const REASON = 'Looked at the photos and the visit';
const BASE = `/api/v1/manage/payments/${paymentId(1)}`;

function kept(): PaymentStub {
  const ps = new PaymentStub();
  ps.payments = [
    stubPayment(1, { reconciliation_items: [stubItem(1, { kind: 'HOLD_NOT_RELEASED' })] }),
  ];
  return ps;
}
/** A colleague proposed $45.00 for the material. */
function proposed(): PaymentStub {
  const ps = kept();
  ps.payment(1).kept_hold_decisions = [
    {
      id: operationId(70),
      outcome: 'CHARGE',
      status: 'PROPOSED',
      charge: {
        amount: usd(4500),
        held: usd(30000),
        limit: usd(30000),
        charged_for: 'MATERIALS',
        evidence: { kind: 'MATERIAL', id: '00009900-0000-4000-8000-000000000000' },
      },
      proposed_by_user_id: OTHER_STAFF_ID,
      proposed_at: '2026-12-21T10:00:00.000Z',
      decided_by_user_id: null,
      decided_at: null,
      ended_at: null,
    },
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

const panel = (page: Page, id: string): Locator => page.locator(`[data-action="${id}"]`);
const posts = (ps: PaymentStub) =>
  ps.requests.filter((r) => r.method === 'POST').map((r) => [r.path, r.body]);

async function review(page: Page, id: string): Promise<Locator> {
  await panel(page, id).getByLabel('Reason (required)').fill(REASON);
  await panel(page, id).getByRole('button', { name: 'Review and confirm' }).click();
  return page.getByTestId(`${id}-statement`);
}
const press = (page: Page, id: string): Promise<void> =>
  panel(page, id)
    .getByRole('button', { name: /^Confirm: / })
    .click();
/**
 * Asks the provider, and presses Refresh as the answer says. Refresh works while the question is still being
 * sent too, but what it reads then is from before it.
 */
async function askAndRefresh(page: Page, id: string): Promise<void> {
  await review(page, id);
  await press(page, id);
  await expect(page.getByTestId('done')).toContainText('press Refresh in a moment');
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

/** D-9: the button is there for whoever asked or proposed too, and the server refuses them in words. */
async function refusedToThisPerson(page: Page, id: string, title: string, why: string) {
  expectConsoleErrors(REFUSED_STATUS);
  await expect(panel(page, id).getByTestId('needs-another-person')).toContainText(
    'cannot confirm it: the server refuses that',
  );
  await review(page, id);
  await press(page, id);
  const refusal = page.locator('[data-section="actions"] [data-refusal]');
  await expect(refusal).toContainText(title);
  await expect(refusal).toContainText(why);
  await expect(page.getByText('SERVER PROSE')).toHaveCount(0);
  await expect(page.getByTestId('done')).toHaveCount(0);
  await expect(panel(page, id)).toBeVisible();
  await axe(page);
}
const ASKED_IT = [
  'Another staff member must confirm this',
  'You asked the provider about this payout yourself, or about a reported charge',
] as const;

test('free the whole hold: said before the click, asked once, and not shown as freed yet', async ({
  page,
}) => {
  const ps = kept();
  await open(page, ps);
  const statement = await review(page, 'kept-hold-free');
  await expect(statement).toContainText('free the hold of $300.00');
  await expect(statement).toContainText('The customer pays nothing for this job');
  await expect(statement).toContainText('sign-in from the last 15 minutes');
  await axe(page);
  await press(page, 'kept-hold-free');
  await expect(page.getByTestId('done')).toContainText('The outcome is not known yet');
  await expect(page.getByTestId('payment-state')).toContainText('asked to free the hold');
  await expect(page.locator('[data-section="kept-hold-decisions"]')).toContainText(
    'free the whole hold without a charge',
  );
  await expect(page.getByTestId('kept-hold')).toHaveCount(0);
  expect(posts(ps)).toEqual([
    [`${BASE}/kept-hold/release`, { expected_version: 3, reason: REASON }],
  ]);
  expect(ps.violations).toEqual([]);
});

const OPTIONS = `${BASE}/kept-hold`;
const comesBack = (page: Page): Promise<void> =>
  page.evaluate(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });

for (const [what, readAgain] of [
  ['coming back to the browser tab', comesBack],
  ['Refresh', (page: Page) => page.getByRole('button', { name: 'Refresh' }).click()],
] as const) {
  test(`${what}: the decision is off until what can be decided is read again, not only the payment`, async ({
    page,
  }) => {
    await open(page, proposed());
    const statement = await review(page, 'kept-hold-confirm');
    await panel(page, 'kept-hold-withdraw').getByLabel('Reason (required)').fill(REASON);
    const confirm = panel(page, 'kept-hold-confirm').getByRole('button', { name: /^Confirm: / });
    const withdraw = panel(page, 'kept-hold-withdraw').getByRole('button', {
      name: 'Review and confirm',
    });
    await expect(confirm).toBeEnabled();
    await expect(withdraw).toBeEnabled();
    const options = await holdAll(page, (url) => url.pathname === OPTIONS);
    await readAgain(page);
    await expect.poll(options.asked).toBe(1);
    await quiet(page);
    await expect(confirm).toBeDisabled();
    await expect(withdraw).toBeDisabled();
    await options.letGo();
    await expect(confirm).toBeEnabled();
    await expect(withdraw).toBeEnabled();
    await expect(statement).toBeVisible();
  });
}

const replaceProposal = (ps: PaymentStub): void => {
  const [earlier] = ps.payment(1).kept_hold_decisions;
  if (!earlier?.charge) throw new Error('no proposal');
  ps.payment(1).kept_hold_decisions = [
    { ...earlier, status: 'WITHDRAWN', ended_at: '2026-12-21T10:05:00.000Z' },
    {
      ...earlier,
      id: operationId(71),
      proposed_at: '2026-12-21T10:06:00.000Z',
      charge: { ...earlier.charge, amount: usd(9000) },
    },
  ];
};

for (const [id, other] of [
  ['kept-hold-confirm', 'kept-hold-withdraw'],
  ['kept-hold-withdraw', 'kept-hold-confirm'],
] as const) {
  test(`${id}: another proposal starts its own confirmation, and the same one keeps the open step`, async ({
    page,
  }) => {
    const ps = proposed();
    await open(page, ps);
    const facts = page.getByTestId('kept-hold-proposal');
    const reason = (form: string): Locator => panel(page, form).getByLabel('Reason (required)');
    const statement = await review(page, id);
    await reason(other).fill(REASON);
    const read = page.waitForResponse((answer) => new URL(answer.url()).pathname === OPTIONS);
    await comesBack(page);
    await read;
    await quiet(page);
    await expect(facts).toContainText('$45.00');
    await expect(statement).toBeVisible();
    await expect(reason(id)).toHaveValue(REASON);
    await expect(reason(other)).toHaveValue(REASON);
    // away from the tab: the proposal is taken back and another one is made
    replaceProposal(ps);
    await comesBack(page);
    await expect(facts).toContainText('$90.00');
    await expect(statement).toHaveCount(0);
    await expect(reason(id)).toHaveValue('');
    await expect(reason(other)).toHaveValue('');
    await expect(
      panel(page, id).getByRole('button', { name: 'Review and confirm' }),
    ).toBeDisabled();
    expect(posts(ps)).toEqual([]);
    expect(ps.violations).toEqual([]);
  });
}

test('what can be decided could not be read again: said in the panel, the decision is off, and it recovers', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ps = proposed();
  await open(page, ps);
  await panel(page, 'kept-hold-confirm').getByLabel('Reason (required)').fill(REASON);
  const button = panel(page, 'kept-hold-confirm').getByRole('button', {
    name: 'Review and confirm',
  });
  await expect(button).toBeEnabled();
  const unreadable = page.getByTestId('kept-hold').getByTestId('kept-hold-unreadable');
  await expect(unreadable).toHaveCount(0);
  const isOptions = (url: URL): boolean => url.pathname === OPTIONS;
  await page.route(isOptions, (route) =>
    route.fulfill({ status: 503, contentType: 'application/json', body: '{}' }),
  );
  await comesBack(page);
  await expect(unreadable).toContainText('What can be decided could not be read. Press Refresh.');
  await expect(button).toBeDisabled();
  await axe(page);
  await page.unroute(isOptions);
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(unreadable).toHaveCount(0);
  await expect(button).toBeEnabled();
  await expect(panel(page, 'kept-hold-confirm').getByLabel('Reason (required)')).toHaveValue(
    REASON,
  );
  expect(posts(ps)).toEqual([]);
});

test('propose a charge: every field is needed, nothing is sent, and the same person cannot confirm it', async ({
  page,
}) => {
  const ps = kept();
  await open(page, ps);
  const form = panel(page, 'kept-hold-propose');
  const go = form.getByRole('button', { name: 'Review and confirm' });
  await expect(form).toContainText('At most $300.00.');
  await expect(form.getByLabel('Amount to charge (USD)')).toHaveValue('');
  await form.getByLabel('Reason (required)').fill(REASON);
  await form.getByLabel('Amount to charge (USD)').fill('0');
  await expect(form).toContainText('To charge nothing, free the hold instead');
  await form.getByLabel('Amount to charge (USD)').fill('45.00');
  await expect(go).toBeDisabled();
  await form.getByLabel('What the charge is for').selectOption('MATERIALS');
  await expect(go).toBeDisabled();
  await form.getByLabel('The record that shows it').selectOption({ index: 1 });
  await go.click();
  const statement = page.getByTestId('kept-hold-propose-statement');
  await expect(statement).toContainText('charge the customer’s card $45.00 for materials used');
  await expect(statement).toContainText('Another staff member must confirm it');
  await axe(page);
  await press(page, 'kept-hold-propose');
  await expect(page.getByTestId('done')).toContainText('Nothing was sent');
  await expect(page.getByTestId('kept-hold-proposal')).toContainText('$45.00 for materials used');
  await refusedToThisPerson(
    page,
    'kept-hold-confirm',
    'Another staff member must do this',
    'You proposed this charge for unfinished work',
  );
  await expect(page.getByTestId('payment-state')).toContainText('Held on the card, not charged');
  expect(posts(ps).slice(0, 1)).toEqual([
    [
      `${BASE}/kept-hold/charge`,
      {
        expected_version: 3,
        amount: usd(4500),
        charged_for: 'MATERIALS',
        evidence: { kind: 'MATERIAL', id: '00009900-0000-4000-8000-000000000000' },
        reason: REASON,
      },
    ],
  ]);
  expect(ps.violations).toEqual([]);
});

test('the second person sees amount, limit, record and reason, and confirms that proposal', async ({
  page,
}) => {
  const ps = proposed();
  await open(page, ps);
  const facts = page.getByTestId('kept-hold-proposal');
  for (const said of ['$45.00', '$300.00', 'P trap', 'The old trap was removed']) {
    await expect(facts).toContainText(said);
  }
  const statement = await review(page, 'kept-hold-confirm');
  await expect(statement).toContainText('charge the customer’s card $45.00');
  await expect(statement).toContainText('how to object');
  await axe(page);
  await press(page, 'kept-hold-confirm');
  await expect(page.getByTestId('done')).toContainText('The outcome is not known yet');
  await expect(page.getByTestId('charged')).toHaveText('Nothing');
  expect(posts(ps)).toEqual([
    [
      `${BASE}/kept-hold/charge/confirm`,
      { expected_version: 3, decision_id: operationId(70), reason: REASON },
    ],
  ]);
  expect(ps.violations).toEqual([]);
});

test('where one person may do both, the proposer confirms, and no sentence says that the server refuses it', async ({
  page,
}) => {
  const ps = proposed();
  ps.onePersonMayDecide = true;
  const stored = ps.payment(1);
  stored.kept_hold_decisions = stored.kept_hold_decisions.map((d) => ({
    ...d,
    proposed_by_user_id: ME_ID,
  }));
  await open(page, ps);
  await expect(page.getByTestId('kept-hold-proposal')).toContainText('you,');
  await expect(panel(page, 'kept-hold-confirm')).toBeVisible();
  await expect(page.getByTestId('needs-another-person')).toHaveCount(0);
  await review(page, 'kept-hold-confirm');
  await press(page, 'kept-hold-confirm');
  await expect(page.getByTestId('done')).toContainText('The outcome is not known yet');
  expect(ps.violations).toEqual([]);
});

test('a proposal is taken back, and the decision is open again', async ({ page }) => {
  const ps = proposed();
  await open(page, ps);
  await review(page, 'kept-hold-withdraw');
  await press(page, 'kept-hold-withdraw');
  await expect(page.getByTestId('done')).toContainText('taken back');
  await expect(panel(page, 'kept-hold-free')).toBeVisible();
  await expect(panel(page, 'kept-hold-propose')).toBeVisible();
  expect(ps.violations).toEqual([]);
});

test('an amount above the limit is refused in words, and what was typed is kept', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ps = kept();
  await open(page, ps);
  const form = panel(page, 'kept-hold-propose');
  await form.getByLabel('Amount to charge (USD)').fill('300.01');
  await form.getByLabel('What the charge is for').selectOption('WORK');
  await form.getByLabel('The record that shows it').selectOption({ index: 2 });
  await review(page, 'kept-hold-propose');
  await press(page, 'kept-hold-propose');
  await expect(page.locator('[data-section="actions"] [data-refusal]')).toContainText(
    'That is more than can be charged',
  );
  await expect(page.getByText('SERVER PROSE')).toHaveCount(0);
  await expect(form.getByLabel('Amount to charge (USD)')).toHaveValue('300.01');
  expect(ps.payment(1).kept_hold_decisions).toEqual([]);
});

/** Fixora asked to free the hold, and the provider answered that it had been charged. */
function releaseSaysCharged(): PaymentStub {
  const ps = kept();
  Object.assign(ps.payment(1), {
    version: 6,
    hold_release: 'PENDING',
    hold_release_request: {
      operation_id: operationId(1),
      amount: usd(30000),
      asked_at: '2026-12-21T09:00:00.000Z',
      resolution: 'RECONCILIATION',
      resolved_at: '2026-12-21T09:01:00.000Z',
      reconciliation_item_id: itemId(1),
      provider_read: null,
      provider_answer: { status: 'DECLINED', amount: null, needs_confirmation: false },
    },
  });
  ps.keptHold = { release_refusal: 'HOLD_NOT_KEPT', charge_refusal: 'HOLD_NOT_KEPT' };
  return ps;
}

test('a hold that was charged instead of freed: read, then recorded, so that it can be refunded', async ({
  page,
}) => {
  const ps = releaseSaysCharged();
  ps.requestRead = 'SUCCEEDED';
  await open(page, ps);
  const check = `release-check-${operationId(1)}`;
  const confirm = `release-charge-confirm-${operationId(1)}`;
  await expect(panel(page, confirm)).toHaveCount(0);
  await askAndRefresh(page, check);
  const statement = await review(page, confirm);
  await expect(statement).toContainText('It does not give the money back');
  await press(page, confirm);
  await expect(page.getByTestId('done')).toContainText('The charge is recorded');
  await expect(page.getByTestId('charged')).toContainText('$300.00');
  await expect(panel(page, 'payment-refund')).toBeVisible();
  expect(ps.violations).toEqual([]);
});

for (const shows of ['CHARGED', 'GONE'] as const) {
  test(`a hold to free that the provider had said was charged, and its record shows ${shows === 'GONE' ? 'gone' : 'charged with another amount'}: two people`, async ({
    page,
  }) => {
    const ps = releaseSaysCharged();
    ps.requestRead = shows === 'GONE' ? 'DECLINED' : 'NOTHING';
    ps.releaseShows = shows;
    await open(page, ps);
    await askAndRefresh(page, `release-check-${operationId(1)}`);
    const confirm = `reported-confirm-${operationId(1)}`;
    await expect(panel(page, confirm)).toContainText(
      shows === 'CHARGED' ? '$45.00 was charged on the hold' : 'is gone and was not charged',
    );
    await refusedToThisPerson(page, confirm, ...ASKED_IT);
    // a colleague had asked instead
    const { reported_charge } = ps.payment(1);
    if (reported_charge === null) throw new Error('no doubt');
    ps.payment(1).reported_charge = { ...reported_charge, read_by_user_id: OTHER_STAFF_ID };
    await page.getByRole('button', { name: 'Refresh' }).click();
    const statement = await review(page, confirm);
    await expect(statement).toContainText(
      shows === 'CHARGED' ? 'It does not give the money back' : 'records the hold as freed',
    );
    await press(page, confirm);
    await expect(page.getByTestId('done')).toContainText(
      shows === 'CHARGED' ? 'The charge is recorded' : 'The hold is recorded as freed',
    );
    if (shows === 'CHARGED') await expect(page.getByTestId('charged')).toContainText('$45.00');
    await expect(page.locator('[data-action^="reported-"]')).toHaveCount(0);
    expect(ps.violations).toEqual([]);
  });
}

test('a reported charge that was false: one person asks, and another one confirms', async ({
  page,
}) => {
  const ps = new PaymentStub();
  ps.payments = [
    stubPayment(1, {
      state: 'AUTH_FAILED',
      reported_charge: {
        operation_id: operationId(1),
        read_by_user_id: null,
        shown: null,
        charged_amount: null,
      },
      intents: [
        stubIntent(1, {
          command: 'AuthorizePayment',
          resolution: 'APPLIED',
          resolved_at: '2026-12-21T09:01:00.000Z',
          provider_answer: { status: 'CONFIRMED', amount: usd(30000), needs_confirmation: false },
        }),
      ],
      reconciliation_items: [stubItem(1, { kind: 'PROVIDER_FACT_REFUSED' })],
    }),
  ];
  ps.requestRead = 'DECLINED';
  await open(page, ps);
  const check = `reported-check-${operationId(1)}`;
  const confirm = `reported-confirm-${operationId(1)}`;
  await askAndRefresh(page, check);
  await refusedToThisPerson(page, confirm, ...ASKED_IT);
  // a colleague had asked instead
  ps.payment(1).reported_charge = {
    operation_id: operationId(1),
    read_by_user_id: OTHER_STAFF_ID,
    shown: 'GONE',
    charged_amount: null,
  };
  await page.getByRole('button', { name: 'Refresh' }).click();
  await review(page, confirm);
  await press(page, confirm);
  await expect(page.getByTestId('done')).toContainText('The report is set aside');
  await expect(page.locator('[data-action^="reported-"]')).toHaveCount(0);
  expect(posts(ps).at(-1)).toEqual([
    `${BASE}/reconcile`,
    {
      expected_version: 3,
      operation_id: operationId(1),
      action: 'CONFIRM',
      reason: REASON,
      provider_read_id: ps.payment(1).intents[0]?.provider_read?.id,
    },
  ]);
  expect(ps.violations).toEqual([]);
});

for (const shows of ['CHARGED', 'HELD'] as const) {
  test(`the kept hold was reported as charged, and the provider shows it as ${shows}: two people`, async ({
    page,
  }) => {
    const ps = kept();
    const operation_id = operationId(1);
    Object.assign(ps.payment(1), {
      reported_charge: { operation_id, read_by_user_id: null, shown: null, charged_amount: null },
      intents: [
        stubIntent(1, {
          command: 'AuthorizePayment',
          resolution: 'APPLIED',
          resolved_at: '2026-12-21T09:01:00.000Z',
          provider_answer: { status: 'CONFIRMED', amount: usd(30000), needs_confirmation: false },
        }),
      ],
    });
    ps.keptHold = { release_refusal: 'CHARGE_REPORTED', charge_refusal: 'CHARGE_REPORTED' };
    ps.requestRead = 'NOTHING';
    ps.reportedShows = shows;
    await open(page, ps);
    const check = `reported-check-${operation_id}`;
    const confirm = `reported-confirm-${operation_id}`;
    await askAndRefresh(page, check);
    await expect(panel(page, confirm)).toContainText(
      shows === 'CHARGED' ? '$45.00 was charged on the hold' : 'still on the card',
    );
    await refusedToThisPerson(page, confirm, ...ASKED_IT);
    // a colleague had asked instead
    const { reported_charge } = ps.payment(1);
    if (reported_charge === null) throw new Error('no report');
    ps.payment(1).reported_charge = { ...reported_charge, read_by_user_id: OTHER_STAFF_ID };
    await page.getByRole('button', { name: 'Refresh' }).click();
    const statement = await review(page, confirm);
    await expect(statement).toContainText(
      shows === 'CHARGED'
        ? 'It does not give the money back'
        : 'staff decide what becomes of the hold',
    );
    if (shows === 'HELD') ps.keptHold = {};
    await press(page, confirm);
    if (shows === 'CHARGED') {
      await expect(page.getByTestId('done')).toContainText('The charge is recorded');
      await expect(page.getByTestId('charged')).toContainText('$45.00');
      await expect(panel(page, 'payment-refund')).toBeVisible();
    } else {
      await expect(page.getByTestId('done')).toContainText('The report is set aside');
    }
    await expect(page.locator('[data-action^="reported-"]')).toHaveCount(0);
    expect(posts(ps).at(-1)).toEqual([
      `${BASE}/reconcile`,
      expect.objectContaining({
        operation_id,
        action: 'CONFIRM',
        provider_read_id: ps.payment(1).intents[0]?.provider_read?.id,
      }),
    ]);
    expect(ps.violations).toEqual([]);
  });
}

for (const chargeIsFor of ['APPROVED_PRICE', 'OTHER_PAYMENT'] as const) {
  test(`the hold of an ended payment was charged after all (${chargeIsFor}): two people record it, and the page says what is owed back and that the pay waits`, async ({
    page,
  }) => {
    const ps = new PaymentStub();
    const operation_id = operationId(1);
    ps.payments = [
      stubPayment(1, {
        state: 'AUTH_FAILED',
        reported_charge: { operation_id, read_by_user_id: null, shown: null, charged_amount: null },
        intents: [
          stubIntent(1, {
            command: 'AuthorizePayment',
            amount: usd(4000),
            resolution: 'APPLIED',
            resolved_at: '2026-12-21T09:01:00.000Z',
            provider_answer: { status: 'CONFIRMED', amount: usd(4000), needs_confirmation: false },
          }),
        ],
        reconciliation_items: [stubItem(1, { kind: 'PROVIDER_FACT_REFUSED' })],
      }),
    ];
    ps.requestRead = 'NOTHING';
    ps.reportedShows = 'CHARGED';
    ps.chargeIsFor = chargeIsFor;
    await open(page, ps);
    await askAndRefresh(page, `reported-check-${operation_id}`);
    await refusedToThisPerson(page, `reported-confirm-${operation_id}`, ...ASKED_IT);
    // a colleague had asked instead
    const { reported_charge } = ps.payment(1);
    if (reported_charge === null) throw new Error('no report');
    ps.payment(1).reported_charge = { ...reported_charge, read_by_user_id: OTHER_STAFF_ID };
    await page.getByRole('button', { name: 'Refresh' }).click();
    const confirm = `reported-confirm-${operation_id}`;
    const statement = await review(page, confirm);
    await expect(statement).toContainText(
      'what is above $40.00, or all of it if the job has another',
    );
    await expect(statement).toContainText('waits for a decision of the commerce lead');
    await press(page, confirm);
    await expect(page.getByTestId('done')).toContainText('The charge is recorded');
    await expect(page.getByTestId('charged')).toContainText('$45.00');
    await expect(page.getByTestId('authorized')).toHaveText('$40.00');
    await expect(page.getByTestId('owed-back')).toHaveText(
      chargeIsFor === 'OTHER_PAYMENT' ? '$45.00' : '$5.00',
    );
    await expect(page.getByTestId('pay-waits')).toContainText(
      chargeIsFor === 'OTHER_PAYMENT'
        ? 'not charged before all of this charge was given back'
        : 'waits for a decision of the commerce lead',
    );
    await expect(panel(page, 'payment-refund')).toBeVisible();
    await axe(page);
    expect(ps.violations).toEqual([]);
  });
}
