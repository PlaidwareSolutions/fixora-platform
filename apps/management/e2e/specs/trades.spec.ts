import { type Locator, type Page, expect } from '@playwright/test';

import {
  type Stubs,
  axe,
  expectConsoleErrors,
  holdReads,
  signInWithEmailCode,
  stub,
  test,
  openAll,
  openPanel,
} from '../fixtures';
import {
  NO_TRADES_ME,
  RETIRED_SKILL_ID,
  RETIRED_TRADE_ID,
  SKILL_ID,
  TRADE_ID,
  TRADES_ME,
  TradesStub,
} from '../trades-stub';

/**
 * The trades screen in a real browser (FIX-MGMT-003 D-10): sign in, the trades with their skills
 * (retired ones shown as retired), the four commands, the code confirmed exactly as typed, the
 * power-action refusal answered with the sign-in in place, offline and the gate. The API is a
 * stateful, real-shaped stub that checks the bearer, the `Idempotency-Key` and the closed body
 * fields; each test asserts what the server received. Rule R-1: stubs only.
 */

const REFUSED_STATUS = /Failed to load resource/;

async function enter(page: Page, ts: TradesStub, me = TRADES_ME): Promise<Stubs> {
  const stubs = await stub(page, me);
  stubs.handler = ts.handler;
  await page.goto('/manage/trades');
  await signInWithEmailCode(page);
  return stubs;
}

const panel = (page: Page, id: string): Locator => page.locator(`[data-action="${id}"]`);
const posts = (ts: TradesStub) => ts.requests.filter((r) => r.method === 'POST');

async function review(page: Page, id: string): Promise<Locator> {
  await openPanel(page, id);
  await panel(page, id).getByRole('button', { name: 'Review and confirm' }).click();
  const statement = page.getByTestId(`${id}-statement`);
  await expect(statement).toBeVisible();
  return statement;
}

async function confirm(page: Page, id: string): Promise<void> {
  await panel(page, id)
    .getByRole('button', { name: /^Confirm: / })
    .click();
}

const ready = async (page: Page): Promise<void> => {
  await expect(page.getByRole('heading', { level: 1, name: 'Trades and skills' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: 'Plumbing' })).toBeVisible();
  await openAll(page);
};

const trade = (page: Page, code: string): Locator => page.locator(`[data-trade="${code}"]`);

test.describe('the trades screen (FIX-MGMT-003)', () => {
  test('lists the trades and skills, retired ones as retired with no control; axe', async ({
    page,
  }) => {
    const ts = new TradesStub();
    await enter(page, ts);
    await ready(page);
    await expect(trade(page, 'PLUMBING').getByTestId('state').first()).toHaveText('Active');
    // what is in use comes before what is retired
    await expect(page.locator('[data-trade]').first()).toHaveAttribute('data-trade', 'PLUMBING');
    await expect(trade(page, 'PLUMBING').locator('[data-skill="LEAK_REPAIR"]')).toBeVisible();
    // the codes themselves are one line lower, for who needs them
    await expect(trade(page, 'PLUMBING').locator('[data-codes] code')).toContainText([
      'PLUMBING',
      'LEAK_REPAIR',
    ]);
    await expect(trade(page, 'OLD_TRADE').getByTestId('state').first()).toHaveText(
      'Retired on Nov 20, 2026',
    );
    // a skill of a retired trade is retired by derivation and offers no control
    await expect(
      trade(page, 'OLD_TRADE').locator('[data-skill="OLD_SKILL"]').getByTestId('state'),
    ).toHaveText('Retired with its trade');
    await expect(panel(page, `retire-skill-${RETIRED_SKILL_ID}`)).toHaveCount(0);
    // a retired trade takes no new skill and cannot be retired again
    await expect(panel(page, `create-skill-${RETIRED_TRADE_ID}`)).toHaveCount(0);
    await expect(panel(page, `retire-trade-${RETIRED_TRADE_ID}`)).toHaveCount(0);
    await expect(page.getByTestId('codes-only')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Trades and skills' })).toBeVisible();
    await axe(page);
    expect(ts.violations).toEqual([]);
  });

  test('creates a trade and a skill; the statement shows the exact code in full (AC-1, AC-2)', async ({
    page,
  }) => {
    const ts = new TradesStub();
    await enter(page, ts);
    await ready(page);

    await page.getByLabel('New trade code').fill('HVAC');
    const statement = await review(page, 'create-trade');
    await expect(statement.getByTestId('create-trade-code')).toHaveText('HVAC');
    await expect(statement).toContainText('sign-in from the last 15 minutes');
    expect(posts(ts)).toEqual([]);
    await confirm(page, 'create-trade');
    await expect(page.getByTestId('outcome')).toContainText('The trade was created');
    await expect(page.getByRole('heading', { level: 2, name: 'HVAC' })).toBeVisible();
    await expect(page.getByLabel('New trade code')).toHaveValue('');

    const id = `create-skill-${TRADE_ID}`;
    await page.getByLabel('New skill code for Plumbing').fill('PIPE_FITTING');
    await expect((await review(page, id)).getByTestId(`${id}-code`)).toHaveText('PIPE_FITTING');
    await confirm(page, id);
    await expect(page.getByTestId('outcome')).toContainText('PIPE_FITTING under PLUMBING');
    await expect(trade(page, 'PLUMBING').locator('[data-skill="PIPE_FITTING"]')).toBeVisible();
    await openAll(page);
    await expect(
      trade(page, 'PLUMBING').locator('[data-codes]').getByText('PIPE_FITTING', { exact: true }),
    ).toBeVisible();

    expect(posts(ts).map((r) => [r.path, r.body])).toEqual([
      ['/api/v1/manage/trades', { trade_code: 'HVAC' }],
      [`/api/v1/manage/trades/${TRADE_ID}/skills`, { skill_code: 'PIPE_FITTING' }],
    ]);
    expect(new Set(posts(ts).map((r) => r.key)).size).toBe(2);
    expect(ts.violations).toEqual([]);
  });

  test('a code that does not match the pattern is named and never sent', async ({ page }) => {
    const ts = new TradesStub();
    await enter(page, ts);
    await ready(page);
    await page.getByLabel('New trade code').fill('hvac');
    await expect(page.getByText('A code is upper case: use capital letters.')).toBeVisible();
    await expect(
      panel(page, 'create-trade').getByRole('button', { name: 'Review and confirm' }),
    ).toBeDisabled();
    // why the button is off is said beside it and read with it, until it is on
    await expect(page.getByTestId('create-trade-incomplete')).toBeVisible();
    await expect(
      panel(page, 'create-trade').getByRole('button', { name: 'Review and confirm' }),
    ).toHaveAccessibleDescription('To go on, fill in or change what is asked above.');
    await page.getByLabel('New trade code').fill('HVAC');
    await expect(page.getByTestId('create-trade-incomplete')).toHaveCount(0);
    expect(posts(ts)).toEqual([]);
  });

  test('a code that exists is refused by the server, the list is read again and nothing is resent', async ({
    page,
  }) => {
    expectConsoleErrors(REFUSED_STATUS);
    const ts = new TradesStub();
    await enter(page, ts);
    await ready(page);
    const reads = ts.requestsTo(/^GET \/api\/v1\/manage\/trades$/).length;
    await page.getByLabel('New trade code').fill('PLUMBING');
    await review(page, 'create-trade');
    await confirm(page, 'create-trade');
    await expect(page.locator('[data-refusal="code_exists"]')).toBeVisible();
    await expect(page.getByText('SERVER PROSE')).toHaveCount(0);
    await expect
      .poll(() => ts.requestsTo(/^GET \/api\/v1\/manage\/trades$/).length)
      .toBeGreaterThan(reads);
    expect(posts(ts)).toHaveLength(1);
    expect(ts.trades.filter((t) => t.trade_code === 'PLUMBING')).toHaveLength(1);
  });

  test('a code that exists on a slow connection, then with a failed read: read again is said only of a newer read', async ({
    page,
  }) => {
    expectConsoleErrors(REFUSED_STATUS);
    const ts = new TradesStub();
    const answer = ts.handler;
    const stubs = await enter(page, ts);
    await ready(page);
    await page.getByLabel('New trade code').fill('PLUMBING');
    await review(page, 'create-trade');
    const letGo = await holdReads(page, '/manage/trades');
    await confirm(page, 'create-trade');
    const said = page.locator('[data-refusal="code_exists"]');
    await expect(said).toContainText('The trades are being read again.');
    await expect(said).not.toContainText(/read again just now|as it is now/);
    stubs.handler = (request) =>
      request.method === 'GET' && request.path.endsWith('/manage/trades')
        ? {
            status: 503,
            body: {
              error: { code: 'DATABASE_UNAVAILABLE', message: 'x', retryable: true, details: {} },
            },
          }
        : answer(request);
    letGo();
    await expect(said).toContainText('The trades could not be read again just now. ');
    await expect(said).toContainText('Refresh before you act.');
    stubs.handler = answer;
    await page.getByRole('button', { name: 'Refresh the trades' }).click();
    await expect(said).toContainText(/were read again: check the list as it is now/);
  });

  test('without a recent sign-in the sign-in opens in place, the code is kept, and the same request is sent after (AC-3)', async ({
    page,
  }) => {
    expectConsoleErrors(REFUSED_STATUS);
    const ts = new TradesStub();
    ts.recentSignIn = false;
    await enter(page, ts);
    await ready(page);
    await page.getByLabel('New trade code').fill('ELECTRICAL');
    await review(page, 'create-trade');
    await confirm(page, 'create-trade');
    // the session is ended in place: the sign-in form, with the reason
    await expect(page.getByLabel('Work email')).toBeVisible();
    expect(posts(ts)).toHaveLength(1);
    ts.recentSignIn = true;
    await signInWithEmailCode(page);
    await ready(page);
    await expect(page.getByLabel('New trade code')).toHaveValue('ELECTRICAL');
    await review(page, 'create-trade');
    await confirm(page, 'create-trade');
    await expect(page.getByTestId('outcome')).toContainText('The trade was created');
    const [first, second] = posts(ts);
    expect(second?.body).toEqual({ trade_code: 'ELECTRICAL' });
    expect(second?.key).toBe(first?.key);
    expect(ts.trades.filter((t) => t.trade_code === 'ELECTRICAL')).toHaveLength(1);
    expect(ts.violations).toEqual([]);
  });

  test('retires a skill and a trade with a reason; each then shows as retired (AC-4)', async ({
    page,
  }) => {
    const ts = new TradesStub();
    await enter(page, ts);
    await ready(page);

    const skillPanel = `retire-skill-${SKILL_ID}`;
    await page.getByLabel('Reason code for retiring Leak repair of Plumbing').fill('MISTYPED');
    await expect((await review(page, skillPanel)).getByTestId(`${skillPanel}-reason`)).toHaveText(
      'MISTYPED',
    );
    await confirm(page, skillPanel);
    await expect(page.getByTestId('outcome')).toContainText('The skill was retired');
    await expect(
      trade(page, 'PLUMBING').locator('[data-skill="LEAK_REPAIR"]').getByTestId('state'),
    ).toHaveText(/^Retired on [A-Z][a-z]{2} \d{1,2}, \d{4}$/);
    await expect(panel(page, skillPanel)).toHaveCount(0);

    const tradePanel = `retire-trade-${TRADE_ID}`;
    await page.getByLabel('Reason code for retiring Plumbing').fill('NO_LONGER_OFFERED');
    const statement = await review(page, tradePanel);
    await expect(statement).toContainText('It has no active skill.');
    await confirm(page, tradePanel);
    await expect(page.getByTestId('outcome')).toContainText('The trade was retired');
    await expect(trade(page, 'PLUMBING').getByTestId('state').first()).toHaveText(
      /^Retired on [A-Z][a-z]{2} \d{1,2}, \d{4}$/,
    );
    await expect(panel(page, `create-skill-${TRADE_ID}`)).toHaveCount(0);

    expect(posts(ts).map((r) => [r.path, r.body])).toEqual([
      [`/api/v1/manage/skills/${SKILL_ID}/retire`, { reason_code: 'MISTYPED' }],
      [`/api/v1/manage/trades/${TRADE_ID}/retire`, { reason_code: 'NO_LONGER_OFFERED' }],
    ]);
    expect(ts.violations).toEqual([]);
  });

  test('retiring a trade says its active skills are retired with it, and then shows them so', async ({
    page,
  }) => {
    const ts = new TradesStub();
    await enter(page, ts);
    await ready(page);
    const tradePanel = `retire-trade-${TRADE_ID}`;
    await page.getByLabel('Reason code for retiring Plumbing').fill('NO_LONGER_OFFERED');
    await expect(await review(page, tradePanel)).toContainText(
      'Its active skill is retired with it: no technician can be given it afterwards.',
    );
    await confirm(page, tradePanel);
    await expect(page.getByTestId('outcome')).toContainText('The trade was retired');
    await expect(
      trade(page, 'PLUMBING').locator('[data-skill="LEAK_REPAIR"]').getByTestId('state'),
    ).toHaveText('Retired with its trade');
    await expect(panel(page, `retire-skill-${SKILL_ID}`)).toHaveCount(0);
    expect(posts(ts)).toHaveLength(1);
  });

  test('offline: no change control is offered; back online the trades are read again', async ({
    page,
    context,
  }) => {
    // the browser's own report of a request it could not send while offline
    expectConsoleErrors(/ERR_INTERNET_DISCONNECTED/);
    const ts = new TradesStub();
    await enter(page, ts);
    await ready(page);
    await expect(page.getByRole('button', { name: 'Review and confirm' }).first()).toBeVisible();
    await context.setOffline(true);
    await expect(page.getByTestId('offline')).toBeVisible();
    await expect(page.locator('[data-action]')).toHaveCount(0);
    const reads = ts.requestsTo(/^GET \/api\/v1\/manage\/trades$/).length;
    await context.setOffline(false);
    await expect(page.getByRole('button', { name: 'Review and confirm' }).first()).toBeVisible();
    await expect
      .poll(() => ts.requestsTo(/^GET \/api\/v1\/manage\/trades$/).length)
      .toBeGreaterThan(reads);
  });

  test('a person admitted to the shell without trade.manage sees the refusal and no read is sent', async ({
    page,
  }) => {
    const ts = new TradesStub();
    await enter(page, ts, NO_TRADES_ME);
    await expect(
      page.getByRole('heading', { name: 'You do not have access to this page' }),
    ).toBeVisible();
    await expect(page.getByRole('link', { name: 'Trades and skills' })).toHaveCount(0);
    expect(ts.requestsTo(/trades|skills/)).toEqual([]);
  });
});
