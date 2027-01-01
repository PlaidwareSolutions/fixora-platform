import AxeBuilder from '@axe-core/playwright';
import { type Locator, type Page, expect } from '@playwright/test';

import { expectReflow } from '../baseline-checks';
import {
  DISCONNECTED,
  type MeAnswer,
  expectConsoleErrors,
  recordBrowserRequests,
  signInWithEmailCode,
  stub,
  test,
} from '../fixtures';
import {
  COMPANY_ID,
  type LostAsk,
  PAYMENTS_ME,
  PAYMENT_KEYS,
  PaymentStub,
  itemId,
  meWith,
  paymentId,
  stubItem,
  stubPayment,
} from '../payment-stub';

/**
 * A lost customer record and a lost company account (FIX-OPSW-008 plan section 4c; G-COM-002-9,
 * G-COM-002-11 b), in a real browser against the stand-in for Commerce's staff routes. Rule R-1: stubs
 * only, no provider.
 */
const REASON = 'Asked by the support team';
const MADE = '2026-12-21T09:58:41.507Z';
const ADDRESS = 'https://setup.example.test/s/ONE-TIME-SECRET';
const LOOK = `look-${itemId(1)}`;
const CONFIRM = `confirm-${itemId(1)}`;
const ANSWER = `answer-${itemId(1)}`;
const REPEAT = `repeat-${itemId(1)}`;
const CLOSE = `close-${itemId(1)}`;
const REFUSED_STATUS = /Failed to load resource/;
const CUSTOMER_PATH = `/api/v1/manage/payments/${paymentId(1)}/reconciliation-items/${itemId(1)}/customer-record`;
const COMPANY_PATH = `/api/v1/manage/reconciliation-items/${itemId(1)}/payee-account`;

const unclear = () =>
  stubItem(1, { kind: 'PROVIDER_OUTCOME_UNKNOWN', about: 'CUSTOMER_RECORD', version: 2 });

async function enter(page: Page, ps: PaymentStub, path: string, me: MeAnswer = PAYMENTS_ME) {
  const stubs = await stub(page, me);
  stubs.handler = ps.handler;
  await page.goto(path);
  await signInWithEmailCode(page);
}

async function customer(page: Page, ask: LostAsk): Promise<PaymentStub> {
  const ps = new PaymentStub();
  ps.payments = [
    stubPayment(1, { state: 'CREATED', authorizations: [], reconciliation_items: [unclear()] }),
  ];
  ps.lost.set(itemId(1), ask);
  await enter(page, ps, `/ops/payments/${paymentId(1)}`);
  await expect(panel(page, LOOK)).toBeVisible();
  return ps;
}

async function company(page: Page, ask: LostAsk, me?: MeAnswer): Promise<PaymentStub> {
  const ps = new PaymentStub();
  ps.looseItems = [unclear()];
  ps.lost.set(itemId(1), { companyId: COMPANY_ID, ...ask });
  await enter(page, ps, '/ops/payments', me);
  await expect(page.locator('[data-section="open-items"] tbody tr')).toHaveCount(1);
  return ps;
}

const panel = (page: Page, id: string): Locator => page.locator(`[data-action="${id}"]`);
const answer = (page: Page): Locator => page.getByTestId('lost-answer');
const done = (page: Page): Locator => page.getByTestId('done');
const refusal = (page: Page): Locator => page.locator('[data-section="actions"] [data-refusal]');
const address = (page: Page): Locator => page.getByTestId('setup-address');
const posts = (ps: PaymentStub) => ps.requests.filter((r) => r.method === 'POST');

async function press(page: Page, id: string, reason = REASON): Promise<void> {
  const own = panel(page, id);
  await own.getByLabel('Reason (required)').fill(reason);
  await own.getByRole('button', { name: 'Review and confirm' }).click();
  await expect(page.getByTestId(`${id}-statement`)).toBeVisible();
  await own.getByRole('button', { name: /^Confirm: / }).click();
}

async function axe(page: Page): Promise<void> {
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(
    violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join()}`),
  ).toEqual([]);
}

test('a customer record: looked for, found, confirmed by its time, and the item is closed', async ({
  page,
}) => {
  const ps = await customer(page, { look: 'FOUND', madeAt: MADE, repeat: 'RECORDED' });
  await expect(panel(page, CONFIRM)).toHaveCount(0);
  await expect(panel(page, REPEAT)).toHaveCount(0);
  await expect(panel(page, LOOK).getByRole('button')).toBeDisabled();
  await press(page, LOOK);
  await expect(answer(page)).toContainText(
    'One customer record was found, made Dec 21, 2026, 3:58 AM CST',
  );
  await expect(answer(page)).toContainText('Nothing is stored yet');
  await expect(panel(page, REPEAT)).toHaveCount(0);
  await axe(page);

  await panel(page, CONFIRM).getByLabel('Reason (required)').fill(REASON);
  await panel(page, CONFIRM).getByRole('button', { name: 'Review and confirm' }).click();
  const statement = page.getByTestId(`${CONFIRM}-statement`);
  await expect(statement).toContainText('exactly one, made Dec 21, 2026, 3:58 AM CST');
  await expect(statement).toContainText('closes the item under your name');
  await expect(statement).toContainText('This moves no money');
  await panel(page, CONFIRM)
    .getByRole('button', { name: /^Confirm: / })
    .click();
  await expect(done(page)).toContainText('The customer record is stored and the item is closed');
  await expect(done(page).locator('..')).toBeFocused();
  await expect(page.locator('[data-lost]')).toHaveCount(0);
  await expect(page.locator('[data-section="items"]')).toContainText('Closed by you');
  expect(posts(ps).map((r) => [r.path, r.body, r.key])).toEqual([
    [CUSTOMER_PATH, { expected_version: 2, action: 'LOOK', reason: REASON }, undefined],
    [
      CUSTOMER_PATH,
      { expected_version: 2, action: 'CONFIRM', reason: REASON, provider_created_at: MADE },
      undefined,
    ],
  ]);
  await axe(page);
  expect(ps.violations).toEqual([]);
});

test('none found: the page says that it proves nothing, and only then offers to send again', async ({
  page,
}) => {
  const ps = await customer(page, { look: 'NONE', repeat: 'STILL_UNCLEAR' });
  await expect(panel(page, LOOK)).toContainText('that does not prove that none was made');
  await press(page, LOOK);
  await expect(answer(page)).toContainText('No customer record was found. That proves nothing.');
  await expect(answer(page)).toContainText('The provider may still have made it');
  await expect(panel(page, CONFIRM)).toHaveCount(0);
  await axe(page);
  await press(page, REPEAT);
  await expect(answer(page)).toContainText('The answer was lost again');
  await expect(page.locator('[data-section="items"]')).toContainText('Open.');
  expect(posts(ps).map((r) => (r.body as { action: string }).action)).toEqual(['LOOK', 'REPEAT']);
  expect(ps.violations).toEqual([]);
});

test('another record than the one shown is not confirmed: the new time is shown and asked again', async ({
  page,
}) => {
  const ask: LostAsk = { look: 'FOUND', madeAt: MADE, repeat: 'RECORDED' };
  const ps = await customer(page, ask);
  await press(page, LOOK);
  await expect(answer(page)).toContainText('made Dec 21, 2026, 3:58 AM CST');
  ask.madeAt = '2026-12-21T10:30:00.000Z';
  await press(page, CONFIRM);
  await expect(answer(page)).toContainText('made Dec 21, 2026, 4:30 AM CST');
  await expect(panel(page, CONFIRM)).toContainText('made Dec 21, 2026, 4:30 AM CST');
  expect(ps.payment(1).reconciliation_items[0]?.status).toBe('OPEN');
  expect(ps.violations).toEqual([]);
});

for (const [result, text] of [
  ['SEVERAL', 'More than one customer record was found'],
  ['TAKEN', 'If you sent the request again, nothing was sent'],
  ['UNREADABLE', 'could not be read to its end'],
  ['IN_PROGRESS', 'A request is on its way'],
] as const) {
  test(`${result}: said in words, and nothing but looking is offered`, async ({ page }) => {
    const ps = await customer(page, { look: result, repeat: 'RECORDED' });
    await press(page, LOOK);
    await expect(answer(page)).toContainText(text);
    await expect(page.locator('[data-lost] [data-action]')).toHaveCount(1);
    expect(ps.violations).toEqual([]);
  });
}

test('not taken: closing is refused until it is too late to send again, and then ends the request', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ask: LostAsk = { look: 'NOT_TAKEN', repeat: 'NOT_TAKEN' };
  const ps = await customer(page, ask);
  await press(page, LOOK);
  await expect(answer(page)).toContainText('The provider did not take the request');
  await expect(answer(page)).toContainText('Send the same request again first');
  await expect(page.locator('[data-lost] [data-action]')).toHaveCount(3);
  await axe(page);
  await expect(panel(page, CLOSE)).toContainText('Send it again first');
  await press(page, CLOSE);
  await expect(refusal(page)).toContainText('The request behind this item is still open');
  await expect(refusal(page)).toContainText('send it again first');
  ask.windowOver = true;
  await press(page, REPEAT);
  await expect(refusal(page)).toContainText('It is too late to send this request again');
  await expect(refusal(page)).toContainText('close the item');
  await press(page, CLOSE);
  await expect(done(page)).toHaveText('The item is closed.');
  expect(ps.payment(1).reconciliation_items[0]?.status).toBe('RESOLVED');
  expect(ps.violations).toEqual([]);
});

test('not taken because the provider refused it: the answer is applied, and the item can be closed at once', async ({
  page,
}) => {
  const ps = await company(page, { look: 'NOT_TAKEN', repeat: 'NOT_TAKEN', refused: true });
  await press(page, LOOK);
  await press(page, ANSWER);
  await expect(answer(page)).toContainText('close the item');
  await press(page, CLOSE);
  await expect(page.getByTestId('open-items-empty')).toBeVisible();
  expect(posts(ps).map((r) => r.body)).toEqual([
    { expected_version: 2, action: 'LOOK', reason: REASON },
    { expected_version: 2, action: 'CONFIRM', reason: REASON },
    { expected_version: 2, reason: REASON },
  ]);
  expect(ps.violations).toEqual([]);
});

test('sending again when a record is held already: nothing was sent, and the page says so', async ({
  page,
}) => {
  const ps = await customer(page, { look: 'NONE', repeat: 'TAKEN' });
  await press(page, LOOK);
  await press(page, REPEAT);
  await expect(answer(page)).toContainText('If you sent the request again, nothing was sent');
  await expect(page.locator('[data-lost] [data-action]')).toHaveCount(1);
  expect(ps.violations).toEqual([]);
});

test('two different answers: the item is replaced, and nobody is offered to look again', async ({
  page,
}) => {
  const ps = await customer(page, { look: 'ANSWERED', repeat: 'CONFLICT' });
  await press(page, LOOK);
  await expect(answer(page)).toContainText('The provider has answered in the meantime');
  await press(page, ANSWER);
  await expect(done(page)).toContainText('The provider’s answers do not agree');
  await expect(done(page)).toContainText('tell the commerce lead');
  await expect(page.locator('[data-section="items"] li')).toHaveCount(2);
  await expect(page.locator('[data-lost]')).toHaveCount(0);
  expect(ps.violations).toEqual([]);
});

test('later than 23 hours: refused in words about the record, and looking stays', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ps = await customer(page, { look: 'NONE', repeat: 'RECORDED', windowOver: true });
  await press(page, LOOK);
  await press(page, REPEAT);
  await expect(refusal(page)).toContainText('It is too late to send this request again');
  await expect(refusal(page)).not.toContainText('payout');
  await expect(panel(page, REPEAT)).toHaveCount(0);
  await expect(panel(page, LOOK)).toBeVisible();
  await axe(page);
  expect(ps.violations).toEqual([]);
});

test('answered: confirmed without a time, also later than 23 hours', async ({ page }) => {
  const ps = await customer(page, { look: 'ANSWERED', repeat: 'RECORDED', windowOver: true });
  await press(page, LOOK);
  await expect(answer(page)).toContainText('This has no time limit');
  await expect(panel(page, REPEAT)).toHaveCount(0);
  await axe(page);
  await press(page, ANSWER);
  await expect(done(page)).toContainText('The customer record is stored and the item is closed');
  expect(posts(ps).map((r) => r.body)).toEqual([
    { expected_version: 2, action: 'LOOK', reason: REASON },
    { expected_version: 2, action: 'CONFIRM', reason: REASON },
  ]);
  expect(ps.violations).toEqual([]);
});

test('unclear again before the answer was confirmed: only looking is offered', async ({ page }) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ask: LostAsk = { look: 'NOT_TAKEN', repeat: 'RECORDED' };
  await customer(page, ask);
  await press(page, LOOK);
  await expect(panel(page, ANSWER)).toBeVisible();
  ask.look = 'NONE';
  await press(page, ANSWER);
  await expect(refusal(page)).toContainText('Look for the record again');
  await expect(page.locator('[data-lost] [data-action]')).toHaveCount(1);
});

test('an item about something else is refused in words', async ({ page }) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ps = await customer(page, { look: 'NONE', repeat: 'RECORDED' });
  ps.lost.clear();
  await press(page, LOOK);
  await expect(refusal(page)).toContainText('This item cannot be settled by looking for a record');
  await expect(panel(page, LOOK).getByLabel('Reason (required)')).toHaveValue(REASON);
});

test('an old sign-in: asked for once, and what was found and typed is still there', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ps = await customer(page, { look: 'FOUND', madeAt: MADE, repeat: 'RECORDED' });
  await press(page, LOOK);
  await expect(panel(page, CONFIRM)).toBeVisible();
  ps.recentSignIn = false;
  await press(page, CONFIRM);
  await expect(page.getByLabel('Work email')).toBeVisible();
  ps.recentSignIn = true;
  await signInWithEmailCode(page);
  await expect(panel(page, CONFIRM).getByLabel('Reason (required)')).toHaveValue(REASON);
  await press(page, CONFIRM);
  await expect(done(page)).toContainText('is stored');
  expect(ps.violations).toEqual([]);
});

// a company's account -----------------------------------------------------------------------------

test('a company: named on its item, sent again, and its setup address is shown once and nowhere else', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const logs: string[] = [];
  page.on('console', (message) => logs.push(message.text()));
  const seen = recordBrowserRequests(page);
  const headers: string[] = [];
  page.on('response', (response) => {
    if (response.url().endsWith('/payee-account')) {
      headers.push(response.headers()['cache-control'] ?? '');
    }
  });
  const ps = await company(page, { look: 'NONE', repeat: 'RECORDED', address: ADDRESS });
  const row = page.locator('[data-section="open-items"] tbody tr');
  await expect(row).toContainText('The answer about a company’s account was lost');
  await expect(row).toContainText(`About company ${COMPANY_ID.slice(0, 8)}`);
  await expect(page.locator('[data-company-item]')).toContainText(COMPANY_ID);
  await press(page, LOOK);
  await expect(answer(page)).toContainText('No account was found. That proves nothing.');
  await panel(page, REPEAT).getByLabel('Reason (required)').fill(REASON);
  await panel(page, REPEAT).getByRole('button', { name: 'Review and confirm' }).click();
  await expect(page.getByTestId(`${REPEAT}-statement`)).toContainText(
    /It is shown once.*stay on this page until the answer is here/,
  );
  await axe(page);
  await panel(page, REPEAT)
    .getByRole('button', { name: /^Confirm: / })
    .click();
  await expect(done(page)).toContainText('The account is stored and the item is closed');
  await expect(address(page)).toHaveValue(ADDRESS);
  await expect(page.getByTestId('setup-address-panel')).toContainText('Dec 25, 2026, 5:00 AM CST');
  await expect(page.locator(`a[href*="ONE-TIME"]`)).toHaveCount(0);
  await axe(page);
  await page.getByRole('button', { name: 'Copy the address' }).click();
  await expect(page.getByText('Copied.')).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(ADDRESS);

  // a read of the list again leaves it; putting it away removes it for good
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.getByTestId('open-items-empty')).toBeVisible();
  await expect(address(page)).toHaveValue(ADDRESS);
  const stored = await page.evaluate(() =>
    JSON.stringify([
      Object.entries(window.localStorage),
      Object.entries(window.sessionStorage),
      document.cookie,
      window.location.href,
      window.history.state,
    ]),
  );
  expect(stored).not.toContain('ONE-TIME');
  await page.getByRole('button', { name: 'Done, I have the address' }).click();
  await expect(address(page)).toHaveCount(0);
  await expect(page.getByTestId('setup-address-away')).toBeFocused();
  await expect(page.getByTestId('setup-address-away')).toContainText('on the company’s page');
  expect(await page.content()).not.toContain('ONE-TIME');

  expect(logs.join('\n')).toContain('repeat_record:ok');
  expect(logs.join('\n')).toContain('payment_exception_resolved');
  expect(logs.join('\n')).not.toMatch(/ONE-TIME|0000\d{4}-0000|support team/);
  expect(seen.map((r) => r.url).join('\n')).not.toContain('ONE-TIME');
  expect(headers).toHaveLength(2);
  for (const header of headers) expect(header).toContain('no-store');
  expect(posts(ps).map((r) => [r.path, r.body, r.key])).toEqual([
    [COMPANY_PATH, { expected_version: 2, action: 'LOOK', reason: REASON }, undefined],
    [COMPANY_PATH, { expected_version: 2, action: 'REPEAT', reason: REASON }, undefined],
  ]);
  expect(ps.violations).toEqual([]);
});

test('the setup address goes at sign-out, also from another tab, and when the page is left', async ({
  page,
  context,
}) => {
  const ps = await company(page, { look: 'NONE', repeat: 'RECORDED', address: ADDRESS });
  await press(page, LOOK);
  await press(page, REPEAT);
  await expect(address(page)).toHaveValue(ADDRESS);
  const opening = context.waitForEvent('page');
  await page.evaluate(() => {
    window.open(window.location.href);
  });
  const other = await opening;
  await expect(other.getByRole('heading', { name: 'Payments', exact: true })).toBeVisible();
  await expect(address(other)).toHaveCount(0);
  await other.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByLabel('Work email')).toBeVisible();
  expect(await page.content()).not.toContain('ONE-TIME');
  await signInWithEmailCode(page);
  await expect(page.getByTestId('open-items-empty')).toBeVisible();
  await expect(address(page)).toHaveCount(0);

  ps.looseItems = [unclear()];
  await page.getByRole('button', { name: 'Refresh' }).click();
  await press(page, LOOK);
  await press(page, REPEAT);
  await expect(address(page)).toHaveValue(ADDRESS);
  await page.getByRole('link', { name: 'Operations home' }).first().click();
  await expect(page.getByRole('heading', { name: 'Operations', exact: true })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Payments', exact: true })).toBeVisible();
  await expect(address(page)).toHaveCount(0);
});

test('the setup address goes when the browser puts the page away', async ({ page }) => {
  await company(page, { look: 'NONE', repeat: 'RECORDED', address: ADDRESS });
  await press(page, LOOK);
  await press(page, REPEAT);
  await expect(address(page)).toHaveValue(ADDRESS);
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  await expect(address(page)).toHaveCount(0);
});

test('an answer that arrives after a sign-out in another tab shows no address, now or later', async ({
  page,
  context,
}) => {
  const ps = await company(page, { look: 'NONE', repeat: 'RECORDED', address: ADDRESS });
  await press(page, LOOK);
  await expect(panel(page, REPEAT)).toBeVisible();
  const opening = context.waitForEvent('page');
  await page.evaluate(() => {
    window.open(window.location.href);
  });
  const other = await opening;
  await expect(other.getByRole('button', { name: 'Sign out' })).toBeVisible();
  let release = (): void => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/payee-account', async (route) => {
    const response = await route.fetch();
    await held;
    await route.fulfill({ response });
  });
  await press(page, REPEAT);
  await expect.poll(() => posts(ps).length).toBe(2);
  await other.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByLabel('Work email')).toBeVisible();
  const arrived = page.waitForResponse('**/payee-account');
  release();
  await arrived;
  expect(await page.content()).not.toContain('ONE-TIME');
  await signInWithEmailCode(page);
  await expect(page.getByTestId('open-items-empty')).toBeVisible();
  await expect(address(page)).toHaveCount(0);
});

test('a confirmed account has no address, and the page leads to where a new one is made', async ({
  page,
}) => {
  const ps = await company(page, { look: 'FOUND', madeAt: MADE, repeat: 'RECORDED' });
  await press(page, LOOK);
  await press(page, CONFIRM);
  await expect(done(page)).toContainText('No setup address came with the answer');
  await expect(done(page)).toContainText('Make a new one on the company’s page');
  await expect(address(page)).toHaveCount(0);
  await expect(page.getByTestId('company-settled').getByRole('link')).toHaveAttribute(
    'href',
    `/ops/credentials/companies/${COMPANY_ID}`,
  );
  await axe(page);
  expect(ps.violations).toEqual([]);
});

test('a lost answer is never sent again by itself, and says that the address may be gone', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ps = await company(page, { look: 'NONE', repeat: 'RECORDED', address: ADDRESS });
  await press(page, LOOK);
  await expect(panel(page, REPEAT)).toBeVisible();
  ps.loseAnswers = 1;
  await press(page, REPEAT);
  await expect(refusal(page)).toContainText('No answer arrived, so it is not known what was done');
  await expect(refusal(page)).toContainText('cannot be shown again');
  await expect(refusal(page)).toContainText('on the company’s page');
  // the list was read again: the account was stored, so the item is gone
  await expect(page.getByTestId('open-items-empty')).toBeVisible();
  await expect(done(page)).toHaveCount(0);
  await expect(page.getByTestId('company-settled').getByRole('link')).toBeVisible();
  expect(posts(ps)).toHaveLength(2);
  expect(ps.violations).toEqual([]);
});

test('a lost answer to a look: the item stays, and only looking is offered', async ({ page }) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ps = await company(page, { look: 'NONE', repeat: 'RECORDED' });
  await press(page, LOOK);
  await expect(panel(page, REPEAT)).toBeVisible();
  ps.loseAnswers = 1;
  await press(page, LOOK);
  await expect(refusal(page)).toContainText('looking changes nothing');
  await expect(panel(page, REPEAT)).toHaveCount(0);
  await expect(answer(page)).toHaveCount(0);
  await expect(panel(page, LOOK).getByLabel('Reason (required)')).toHaveValue(REASON);
});

test('each key shows its own actions', async ({ page }) => {
  const only = (key: string) =>
    meWith([
      ...PAYMENT_KEYS.filter((k) => k !== 'payee.onboard' && k !== 'payment.reconcile'),
      key,
    ]);
  await company(page, { look: 'NONE', repeat: 'RECORDED' }, only('payment.reconcile'));
  await expect(panel(page, CLOSE)).toBeVisible();
  await expect(panel(page, LOOK)).toHaveCount(0);
  await expect(page.getByTestId('not-your-action')).toBeVisible();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await company(page, { look: 'NONE', repeat: 'RECORDED' }, only('payee.onboard'));
  await expect(panel(page, LOOK)).toBeVisible();
  await expect(panel(page, CLOSE)).toHaveCount(0);
});

test('offline: every step is off, and what was typed is kept', async ({ page, context }) => {
  expectConsoleErrors(DISCONNECTED);
  const ps = await company(page, { look: 'NONE', repeat: 'RECORDED' });
  await panel(page, LOOK).getByLabel('Reason (required)').fill(REASON);
  await context.setOffline(true);
  await expect(page.getByTestId('offline')).toBeVisible();
  await expect(
    panel(page, LOOK).getByRole('button', { name: 'Review and confirm' }),
  ).toBeDisabled();
  await context.setOffline(false);
  await expect(panel(page, LOOK).getByRole('button', { name: 'Review and confirm' })).toBeEnabled();
  await expect(panel(page, LOOK).getByLabel('Reason (required)')).toHaveValue(REASON);
  expect(posts(ps)).toHaveLength(0);
});

test('the keyboard alone, on a screen 320 pixels wide: look, send again, take the address', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const ps = await company(page, { look: 'NONE', repeat: 'RECORDED', address: ADDRESS });
  const tabTo = async (target: Locator) => {
    for (let i = 0; i < 80; i += 1) {
      await page.keyboard.press('Tab');
      if (await target.evaluate((el) => el === document.activeElement)) {
        expect(await target.evaluate((el) => getComputedStyle(el).outlineWidth)).not.toBe('0px');
        return;
      }
    }
    throw new Error('not reached with Tab');
  };
  for (const id of [LOOK, REPEAT]) {
    await tabTo(panel(page, id).getByLabel('Reason (required)'));
    await page.keyboard.type(REASON);
    await tabTo(panel(page, id).getByRole('button', { name: 'Review and confirm' }));
    await page.keyboard.press('Enter');
    const step = panel(page, id).getByRole('group', { name: /^Confirm: / });
    await expect(step).toBeFocused();
    await expectReflow(page);
    await tabTo(step.getByRole('button', { name: /^Confirm: / }));
    await page.keyboard.press('Enter');
    await expect(done(page)).toBeVisible();
    if (id === LOOK) await expect(panel(page, REPEAT)).toBeVisible();
  }
  await expect(address(page)).toBeVisible();
  await expect(done(page).locator('..')).toBeFocused();
  await expectReflow(page);
  await axe(page);
  await tabTo(address(page));
  await tabTo(page.getByRole('button', { name: 'Done, I have the address' }));
  await page.keyboard.press('Enter');
  await expect(address(page)).toHaveCount(0);
  expect(posts(ps)).toHaveLength(2);
  expect(ps.violations).toEqual([]);
});
