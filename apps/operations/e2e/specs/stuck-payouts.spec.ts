import AxeBuilder from '@axe-core/playwright';
import { type Locator, type Page, expect } from '@playwright/test';

import { expectReflow } from '../baseline-checks';
import {
  DISCONNECTED,
  type MeAnswer,
  expectConsoleErrors,
  signInWithEmailCode,
  stub,
  test,
} from '../fixtures';
import {
  OTHER_STAFF_ID,
  PAYMENTS_ME,
  PAYMENT_KEYS,
  PaymentStub,
  itemId,
  meWith,
  operationId,
  payoutId,
  stubPayment,
  stubPayout,
  stubRelease,
} from '../payment-stub';

/**
 * A stuck payout (FIX-OPSW-008 plan section 4d; G-OPSW-008-7): started again as a new request, or read
 * at the provider and confirmed. A real browser against the stand-in for Commerce's staff routes. Rule
 * R-1: stubs only, no provider.
 */
const REASON = 'The company fixed its bank details';
const START = 'payout-start';
const ASK = 'payout-ask';
const CONFIRM = 'payout-confirm';
const AGAIN = 'payout-ask-again';
const REFUSED_STATUS = /Failed to load resource/;
const PAYOUT_PATH = `/api/v1/manage/payouts/${payoutId(1)}`;

const panel = (page: Page, id: string): Locator => page.locator(`[data-action="${id}"]`);
const done = (page: Page): Locator => page.getByTestId('done');
const refusal = (page: Page): Locator => page.locator('[data-section="actions"] [data-refusal]');
const payoutState = (page: Page): Locator => page.getByTestId('payout-state');
const reasonOf = (page: Page, id: string): Locator =>
  panel(page, id).getByLabel('Reason (required)');
const review = (page: Page, id: string): Locator =>
  panel(page, id).getByRole('button', { name: 'Review and confirm' });
const send = (page: Page, id: string): Locator =>
  panel(page, id).getByRole('button', { name: /^Confirm: / });
const posts = (ps: PaymentStub) => ps.requests.filter((r) => r.method === 'POST');

async function stuck(
  page: Page,
  step: 'START_NEW' | 'ASK_PROVIDER',
  change: (ps: PaymentStub) => void = () => undefined,
  me: MeAnswer = PAYMENTS_ME,
): Promise<PaymentStub> {
  const ps = new PaymentStub();
  ps.payments = [stubPayment(1, { state: 'CAPTURED', version: 5 })];
  ps.payouts = [
    stubPayout(1, {
      state: 'RELEASE_PENDING',
      version: 4,
      stuck_step: step,
      release_requests: [
        stubRelease(1, {
          resolution: 'RECONCILIATION',
          resolved_at: '2026-12-21T09:01:00.000Z',
          reconciliation_item_id: itemId(1),
          provider_answer: { status: 'NOT_APPLIED', amount: null, needs_confirmation: false },
        }),
      ],
    }),
  ];
  change(ps);
  const stubs = await stub(page, me);
  stubs.handler = ps.handler;
  await page.goto(`/ops/payments/payouts/${payoutId(1)}`);
  await signInWithEmailCode(page);
  await expect(payoutState(page)).toBeVisible();
  return ps;
}

async function press(page: Page, id: string): Promise<void> {
  await reasonOf(page, id).fill(REASON);
  await review(page, id).click();
  await expect(page.getByTestId(`${id}-statement`)).toBeVisible();
  await send(page, id).click();
}

async function axe(page: Page): Promise<void> {
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(
    violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join()}`),
  ).toEqual([]);
}

// started again -----------------------------------------------------------------------------------

test('started again: the dispute warning first, by keyboard, on a screen 320 pixels wide', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const ps = await stuck(page, 'START_NEW', (s) => {
    s.providerAnswers = true;
    s.payout(1).unmatched_dispute_open = true;
  });
  await expect(page.getByTestId('unmatched-dispute')).toBeVisible();
  await expect(page.getByTestId('start-new')).toContainText('That request moved no money');
  await expect(panel(page, START)).toContainText('$261.00');
  await expect(review(page, START)).toBeDisabled();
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
  await tabTo(reasonOf(page, START));
  await page.keyboard.type(REASON);
  await tabTo(review(page, START));
  await page.keyboard.press('Enter');
  const step = panel(page, START).getByRole('group', { name: /^Confirm: / });
  await expect(step).toBeFocused();
  await expect(step).toHaveAccessibleDescription(
    /^A dispute that matches no payment was reported\..*NEW request to send \$261\.00.*under your name/,
  );
  await expectReflow(page);
  await axe(page);
  await tabTo(step.getByRole('button', { name: /^Confirm: / }));
  await page.keyboard.press('Enter');
  await expect(done(page)).toContainText('The outcome is not known yet');
  await expect(done(page).locator('..')).toBeFocused();
  await expect(panel(page, START)).toHaveCount(0);
  await expect(payoutState(page)).toHaveText('Sent, not yet reported paid');
  expect(posts(ps).map((r) => [r.path, r.body])).toEqual([
    [`${PAYOUT_PATH}/start-again`, { expected_version: 4, reason: REASON }],
  ]);
  expect(ps.payout(1).release_requests).toHaveLength(2);
  expect(ps.violations).toEqual([]);
});

test('a lost answer: sent once, kept over a reload, and asked again as the same request', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ps = await stuck(page, 'START_NEW', (s) => {
    s.loseAnswers = 1;
    // the server took the request, and has not asked the provider yet
    s.safetyReadsFail = true;
  });
  await reasonOf(page, START).fill(REASON);
  await review(page, START).click();
  await send(page, START).dblclick();
  await expect(panel(page, AGAIN)).toBeVisible();
  await expect(panel(page, START)).toHaveCount(0);
  expect(posts(ps)).toHaveLength(1);
  await page.reload();
  await expect(page.getByTestId('kept-reason')).toHaveText(REASON);
  expect(posts(ps)).toHaveLength(1);
  ps.safetyReadsFail = false;
  ps.providerAnswers = true;
  await review(page, AGAIN).click();
  await send(page, AGAIN).click();
  await expect(payoutState(page)).toHaveText('Sent, not yet reported paid');
  await expect(panel(page, AGAIN)).toHaveCount(0);
  const [first, second] = posts(ps);
  expect(posts(ps)).toHaveLength(2);
  expect(first?.key).toBeDefined();
  expect([second?.path, second?.body, second?.key]).toEqual([first?.path, first?.body, first?.key]);
  // the first one, and the one new request
  expect(ps.payout(1).release_requests).toHaveLength(2);
  expect(ps.violations).toEqual([]);
});

test('the request never reached the server: only the same one can be asked again', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ps = await stuck(page, 'START_NEW');
  ps.failAll = {
    match: /^POST /,
    answer: {
      status: 503,
      body: { error: { code: 'SERVICE_UNAVAILABLE', message: 'x', retryable: true, details: {} } },
    },
  };
  await press(page, START);
  await expect(panel(page, AGAIN)).toBeVisible();
  await expect(panel(page, START)).toHaveCount(0);
  // the pressed button is gone: the refusal that says why has the focus
  await expect(refusal(page).locator('..')).toBeFocused();
  expect(posts(ps)).toHaveLength(1);
  ps.failAll = undefined;
  await review(page, AGAIN).click();
  await send(page, AGAIN).click();
  await expect(done(page)).toBeVisible();
  expect(new Set(posts(ps).map((r) => r.key)).size).toBe(1);
  expect(ps.payout(1).release_requests).toHaveLength(2);
  expect(ps.violations).toEqual([]);
});

for (const [code, title] of [
  ['SECOND_PERSON_NEEDED', 'Another staff member must do this'],
  ['EARLIER_REQUEST_UNDECIDED', 'It is not certain what became of an earlier request'],
  ['EARLIER_ANSWER_IN_CONFLICT', 'The provider gave two different answers'],
  ['PAYOUT_REPORT_UNMATCHED', 'The company may already have this money'],
  ['UNMATCHED_DISPUTE_OPEN', 'A dispute that matches no payment comes first'],
] as const) {
  test(`starting again is refused in words (${code}), and what was typed stays`, async ({
    page,
  }) => {
    expectConsoleErrors(REFUSED_STATUS);
    const ps = await stuck(page, 'START_NEW', (s) => {
      s.startRefused = code;
    });
    await press(page, START);
    await expect(refusal(page)).toContainText(title);
    await expect(done(page)).toHaveCount(0);
    await expect(panel(page, AGAIN)).toHaveCount(0);
    await expect(reasonOf(page, START)).toHaveValue(REASON);
    expect(posts(ps)).toHaveLength(1);
    expect(ps.violations).toEqual([]);
  });
}

test('a condition that does not hold is named, and nothing is sent', async ({ page }) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ps = await stuck(page, 'START_NEW', (s) => {
    s.ineligible = ['DISPUTE_OPEN'];
  });
  await press(page, START);
  await expect(refusal(page)).toContainText('This payout cannot be sent yet');
  expect(ps.payout(1).release_requests).toHaveLength(1);
});

test('an old sign-in is asked for once, and what was typed is still there', async ({ page }) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ps = await stuck(page, 'START_NEW', (s) => {
    s.recentSignIn = false;
  });
  await press(page, START);
  await expect(page.locator('[data-state="recent_sign_in_required"]')).toBeVisible();
  ps.recentSignIn = true;
  await signInWithEmailCode(page);
  await expect(reasonOf(page, START)).toHaveValue(REASON);
  await expect(panel(page, AGAIN)).toHaveCount(0);
  await press(page, START);
  await expect(done(page)).toBeVisible();
  expect(ps.payout(1).release_requests).toHaveLength(2);
  expect(ps.violations).toEqual([]);
});

test('changed by somebody else meanwhile: nothing is sent, and the page shows the payout as it is', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ps = await stuck(page, 'START_NEW');
  await expect(panel(page, START)).toBeVisible();
  ps.payout(1).version = 5;
  ps.payout(1).stuck_step = null;
  await press(page, START);
  await expect(refusal(page)).toContainText('The record changed since you opened it');
  await expect(panel(page, START)).toHaveCount(0);
  expect(ps.payout(1).release_requests).toHaveLength(1);
});

// read at the provider ----------------------------------------------------------------------------

for (const [found, state, consequence] of [
  ['PAID', 'Paid', 'counts as paid'],
  ['FAILED', 'Failed', 'the server refuses that from you'],
] as const) {
  test(`read as ${found}: only then a person can confirm it, and is told what follows`, async ({
    page,
  }) => {
    const ps = await stuck(page, 'ASK_PROVIDER', (s) => {
      s.readFinds = found;
    });
    await expect(page.getByTestId('read-stuck')).toContainText('may or may not have the money');
    await expect(panel(page, CONFIRM)).toHaveCount(0);
    await axe(page);
    await press(page, ASK);
    await expect(done(page)).toContainText('Press Refresh in a moment');
    await expect(page.getByTestId('provider-found')).toContainText(`this payout as ${found}`);
    await expect(payoutState(page)).not.toHaveText(state);
    await reasonOf(page, CONFIRM).fill(REASON);
    await review(page, CONFIRM).click();
    await expect(page.getByTestId(`${CONFIRM}-statement`)).toContainText(consequence);
    await expect(page.getByTestId(`${CONFIRM}-statement`)).toContainText('under your name');
    await axe(page);
    await send(page, CONFIRM).click();
    await expect(payoutState(page)).toContainText(state);
    const request = { operation_id: operationId(1), expected_version: 4, reason: REASON };
    expect(posts(ps).map((r) => [r.path, r.body])).toEqual([
      [`${PAYOUT_PATH}/reconcile`, { ...request, action: 'READ' }],
      [
        `${PAYOUT_PATH}/reconcile`,
        {
          ...request,
          action: 'CONFIRM',
          provider_read_id: ps.payout(1).release_requests[0]?.provider_read?.id,
        },
      ],
    ]);
    expect(ps.violations).toEqual([]);
  });
}

test('the provider shows nothing: said in words, and only asking again is offered', async ({
  page,
}) => {
  const ps = await stuck(page, 'ASK_PROVIDER', (s) => {
    s.readFinds = 'NOTHING';
  });
  await press(page, ASK);
  await expect(page.getByTestId('read-stuck')).toContainText('did not settle it');
  await expect(page.getByTestId('read-stuck')).toContainText('tell the commerce lead');
  await expect(panel(page, CONFIRM)).toHaveCount(0);
  await expect(panel(page, ASK)).toBeVisible();
  expect(ps.payout(1).state).toBe('RELEASE_PENDING');
  expect(ps.violations).toEqual([]);
});

test('a report that came after the finding: not confirmed, and the provider is asked again', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ps = await stuck(page, 'ASK_PROVIDER', (s) => {
    s.reportSinceRead = true;
  });
  await press(page, ASK);
  await expect(panel(page, CONFIRM)).toBeVisible();
  await press(page, CONFIRM);
  await expect(refusal(page)).toBeVisible();
  await expect(panel(page, CONFIRM)).toHaveCount(0);
  await expect(page.getByTestId('read-stuck')).toContainText('can no longer be confirmed');
  await expect(panel(page, ASK)).toBeVisible();
  expect(ps.payout(1).state).toBe('RELEASE_PENDING');
  expect(ps.violations).toEqual([]);
});

test('a lost answer to a confirmation is not sent again by itself', async ({ page }) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ps = await stuck(page, 'ASK_PROVIDER');
  await press(page, ASK);
  await expect(panel(page, CONFIRM)).toBeVisible();
  ps.failAll = {
    match: /^POST /,
    answer: {
      status: 503,
      body: { error: { code: 'SERVICE_UNAVAILABLE', message: 'x', retryable: true, details: {} } },
    },
  };
  await press(page, CONFIRM);
  await expect(refusal(page)).toBeVisible();
  expect(posts(ps)).toHaveLength(2);
  ps.failAll = undefined;
  await review(page, CONFIRM).click();
  await send(page, CONFIRM).click();
  await expect(payoutState(page)).toHaveText('Paid');
  expect(posts(ps)).toHaveLength(3);
  expect(posts(ps)[2]?.key).toBe(posts(ps)[1]?.key);
});

// two people settle contradicting reports ------------------------------------------------------------

const UNDECIDED = 'outcome-undecided';
const READ_ID = 'a0000000-0000-4000-8000-000000009901';

/** A payout with one request whose reports contradict each other, seen by the signed-in person. */
async function undecided(
  page: Page,
  state: 'PAID' | 'FAILED' | 'RELEASED' | 'RELEASE_PENDING',
  readBy: string | null,
  change: (ps: PaymentStub) => void = () => undefined,
  found: 'PAID' | 'FAILED' = 'FAILED',
): Promise<PaymentStub> {
  return stuck(page, 'ASK_PROVIDER', (s) => {
    const payout = s.payout(1);
    payout.state = state;
    payout.stuck_step = null;
    payout.release_requests = [
      stubRelease(1, {
        resolution: 'APPLIED',
        resolved_at: '2026-12-21T09:01:00.000Z',
        reconciliation_item_id: itemId(1),
        provider_answer: { status: 'PENDING', amount: null, needs_confirmation: false },
        outcome_step: readBy === null ? 'ASK_PROVIDER' : 'CONFIRM_FOUND',
        provider_read:
          readBy === null
            ? null
            : {
                id: READ_ID,
                found,
                read_at: '2026-12-21T10:00:00.000Z',
                read_by_user_id: readBy,
              },
      }),
    ];
    change(s);
  });
}

test('contradicting reports about a paid payout: one person asks, and the server refuses their own confirmation in words (D-9)', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ps = await undecided(page, 'PAID', null, (s) => {
    s.readFinds = 'FAILED';
    s.unnamedPayouts = 1;
  });
  await expect(page.getByTestId(UNDECIDED)).toContainText('contradict each other');
  await expect(page.getByTestId('no-action')).toHaveCount(0);
  await expect(panel(page, CONFIRM)).toHaveCount(0);
  await axe(page);
  await press(page, ASK);
  await expect(panel(page, CONFIRM)).toContainText('this payout as FAILED');
  await expect(page.getByTestId('unnamed-payouts')).toContainText('1 payout that names no request');
  await expect(panel(page, CONFIRM)).toContainText('Whoever asked the provider cannot confirm it');
  await axe(page);
  await press(page, CONFIRM);
  await expect(refusal(page)).toContainText('Another staff member must confirm this');
  await expect(refusal(page)).toContainText('You asked the provider about this payout yourself');
  await expect(panel(page, CONFIRM)).toBeVisible();
  await expect(payoutState(page)).toHaveText('Paid');
  await axe(page);
  expect(posts(ps)).toHaveLength(2);
  expect(ps.violations).toEqual([]);
});

test('a payout request that nobody can explain: two people, and nothing says that reports contradict', async ({
  page,
}) => {
  const ps = await undecided(page, 'RELEASE_PENDING', null, (s) => {
    const [request] = s.payout(1).release_requests;
    if (request === undefined) throw new Error('no request');
    s.payout(1).release_requests = [
      {
        ...request,
        resolution: 'RECONCILIATION',
        provider_answer: { status: 'UNKNOWN', amount: null, needs_confirmation: false },
      },
    ];
    s.readFinds = 'NOTHING';
    s.tooEarlyUntil = '2026-12-21T12:05:00.000Z';
  });
  const note = page.getByTestId(UNDECIDED);
  await expect(note).toContainText('did not answer it clearly');
  await expect(note).not.toContainText('contradict');
  await axe(page);
  await press(page, ASK);
  await expect(note).toContainText('too soon after the last try to send this payout');
  await expect(note).toContainText('You can ask again from');
  // later: a payout that names no request may be this money
  ps.tooEarlyUntil = undefined;
  ps.unnamedPayouts = 1;
  await press(page, ASK);
  await expect(note).toContainText('1 payout that names no request of Fixora');
  await expect(note).toContainText('asking again does not help');
  await axe(page);
  ps.unnamedPayouts = 0;
  await press(page, ASK);
  await expect(note).toContainText('did not settle it. You can ask again later');
  await expect(note).toContainText('tell the commerce lead');
  await expect(panel(page, CONFIRM)).toHaveCount(0);
  expect(ps.payout(1).state).toBe('RELEASE_PENDING');
  expect(ps.violations).toEqual([]);
});

for (const [from, found, state, consequence] of [
  ['PAID', 'FAILED', 'Failed', 'it then counts as failed'],
  ['FAILED', 'PAID', 'Paid', 'then counts as paid'],
] as const) {
  test(`another person confirms: a payout that counts as ${from} is found ${found}`, async ({
    page,
  }) => {
    const ps = await undecided(page, from, OTHER_STAFF_ID, () => undefined, found);
    // no new request while it is not certain that no earlier one paid
    await expect(panel(page, 'payout-retry')).toHaveCount(0);
    await reasonOf(page, CONFIRM).fill(REASON);
    await review(page, CONFIRM).click();
    await expect(page.getByTestId(`${CONFIRM}-statement`)).toContainText(consequence);
    await axe(page);
    await send(page, CONFIRM).click();
    await expect(payoutState(page)).toContainText(state);
    await expect(page.getByTestId(UNDECIDED)).toHaveCount(0);
    expect(posts(ps).map((r) => r.body)).toEqual([
      {
        operation_id: operationId(1),
        expected_version: 4,
        reason: REASON,
        action: 'CONFIRM',
        provider_read_id: READ_ID,
      },
    ]);
    expect(ps.violations).toEqual([]);
  });
}

test('an earlier request is found paid: both requests and what became of them stay readable', async ({
  page,
}) => {
  await undecided(
    page,
    'FAILED',
    OTHER_STAFF_ID,
    (s) => {
      const payout = s.payout(1);
      const later = stubRelease(2, {
        resolution: 'APPLIED',
        resolved_at: '2026-12-21T09:30:00.000Z',
        provider_answer: { status: 'PENDING', amount: null, needs_confirmation: false },
        outcome: 'NOT_PAID',
      });
      payout.release_requests = [...payout.release_requests, later];
    },
    'PAID',
  );
  const request = (n: number) =>
    page.locator('[data-section="releases"]').locator(`[data-request="${operationId(n)}"]`);
  await expect(request(1)).toContainText('It is not known yet whether the company got the money');
  await expect(request(2)).toContainText('The company got no money from this request.');
  const confirm = `${CONFIRM}-${operationId(1)}`;
  await reasonOf(page, confirm).fill(REASON);
  await review(page, confirm).click();
  await send(page, confirm).click();
  await expect(payoutState(page)).toContainText('Paid');
  await expect(request(1)).toContainText('The company got the money from this request.');
  await expect(request(2)).toContainText('The company got no money from this request.');
  await axe(page);
});

test('another request may have paid too: refused in words, and nothing changes', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ps = await undecided(
    page,
    'FAILED',
    OTHER_STAFF_ID,
    (s) => {
      s.otherRequestUndecided = true;
    },
    'PAID',
  );
  await press(page, CONFIRM);
  await expect(refusal(page)).toContainText('Another request may have paid the same money');
  expect(ps.payout(1).state).toBe('FAILED');
  expect(ps.violations).toEqual([]);
});

test('an earlier request is settled beside the newest one, on a screen 320 pixels wide', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const ps = await undecided(page, 'RELEASED', null, (s) => {
    const payout = s.payout(1);
    payout.release_requests = [
      ...payout.release_requests,
      stubRelease(2, {
        resolution: 'APPLIED',
        resolved_at: '2026-12-22T09:01:00.000Z',
        provider_answer: { status: 'PENDING', amount: null, needs_confirmation: false },
      }),
    ];
  });
  const earlier = `${ASK}-${operationId(1)}`;
  await expect(panel(page, ASK)).toBeVisible();
  await expect(panel(page, earlier)).toBeVisible();
  await expectReflow(page);
  await axe(page);
  await press(page, earlier);
  await expect(panel(page, `${CONFIRM}-${operationId(1)}`)).toBeVisible();
  expect(posts(ps).map((r) => (r.body as { operation_id: string }).operation_id)).toEqual([
    operationId(1),
  ]);
  expect(ps.violations).toEqual([]);
});

// both --------------------------------------------------------------------------------------------

test('without the key nothing is offered, and the page says so', async ({ page }) => {
  const without = (key: string) => meWith(PAYMENT_KEYS.filter((k) => k !== key));
  await stuck(page, 'START_NEW', undefined, without('payout.release'));
  await expect(page.getByTestId('not-your-action')).toBeVisible();
  await expect(panel(page, START)).toHaveCount(0);
});

test('offline: the step is off, and what was typed is kept', async ({ page, context }) => {
  expectConsoleErrors(DISCONNECTED);
  const ps = await stuck(page, 'START_NEW');
  await reasonOf(page, START).fill(REASON);
  await context.setOffline(true);
  await expect(page.getByTestId('offline')).toBeVisible();
  await expect(review(page, START)).toBeDisabled();
  await context.setOffline(false);
  await expect(review(page, START)).toBeEnabled();
  await expect(reasonOf(page, START)).toHaveValue(REASON);
  expect(posts(ps)).toHaveLength(0);
});
