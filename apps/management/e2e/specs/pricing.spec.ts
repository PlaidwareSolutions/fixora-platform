import { type Page, expect } from '@playwright/test';

import { axe, expectConsoleErrors, signInWithEmailCode, signOut, stub, test } from '../fixtures';
import { MARKET_ID } from '../geography-stub';
import {
  HVAC_ID,
  PRICES,
  PRICING_ME,
  PRICING_NO_APPROVE_ME,
  type PoliciesStub,
  priceInUse,
  pricingStub,
} from '../policies-stub';
import { TRADE_ID } from '../trades-stub';

/**
 * The lowest job prices in a real browser (FIX-MGMT-008): one table in dollars with the next step of
 * each row; a price entered, made ready, refused to its own author, approved by a second person and
 * started; an earlier price entered again; and what is refused before and after sending. The API is
 * the stateful policies stub; the amounts are the examples of OD-W9-19. Rule R-1: stubs only.
 */
const PATH = '/manage/pricing';
const PLUMBING = `${TRADE_ID}:everywhere`;

async function enter(page: Page, ps: PoliciesStub, me = PRICING_ME) {
  const stubs = await stub(page, me);
  stubs.handler = ps.handler;
  await page.goto(PATH);
  await signInWithEmailCode(page);
  await expect(page.getByRole('heading', { level: 1, name: 'Lowest job prices' })).toBeVisible();
  await expect(page.getByTestId('price-list')).toBeVisible();
}
async function switchPerson(page: Page, ps: PoliciesStub, actor: string) {
  ps.actor = actor;
  await signOut(page);
  await page.goto(PATH);
  await signInWithEmailCode(page);
  await expect(page.getByTestId('price-list')).toBeVisible();
}
const row = (page: Page, key = PLUMBING) => page.locator(`[data-row="${key}"]`);
const next = (page: Page, key = PLUMBING) => row(page, key).getByRole('button');
const versionsOf = (ps: PoliciesStub) => ps.policy(PRICES)?.versions ?? [];
const outcome = (page: Page) => page.getByTestId('outcome');

/** Opens the row's next step, gives a reason where one is asked, and confirms. */
async function takeStep(page: Page, title: string, reason?: string, key = PLUMBING) {
  await next(page, key).click();
  await confirmPanel(page, title, reason);
}
async function confirmPanel(page: Page, title: string, reason?: string) {
  const panel = page
    .locator('[data-action]')
    .filter({ has: page.getByRole('heading', { name: title }) });
  if (reason !== undefined) await panel.getByLabel('Why? (kept in the history)').fill(reason);
  await panel.getByRole('button', { name: 'Review and confirm' }).click();
  const statement = await panel.locator('.statement').innerText();
  await panel.getByRole('button', { name: `Confirm: ${title}` }).click();
  return statement;
}
async function enterPrice(page: Page, title: string, dollars: string) {
  await next(page).click();
  await page.getByLabel('Lowest price in dollars').fill(dollars);
  await confirmPanel(page, title);
  await expect(outcome(page)).toContainText('The draft was saved');
}

test.describe('the lowest job prices (FIX-MGMT-008)', () => {
  test('two people take a price from draft to use, and the earlier one comes back the same way; axe', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    expectConsoleErrors(/Failed to load resource/);
    const ps = pricingStub();
    await enter(page, ps);

    // each active trade is there, also without a price; a retired one is not
    await expect(page.locator('[data-row]')).toHaveCount(2);
    await expect(row(page)).toContainText('Plumbing');
    await expect(row(page)).toContainText('No lowest price');
    await expect(row(page, `${HVAC_ID}:everywhere`)).toContainText('Heating and cooling');
    await expect(page.getByTestId('guard')).toContainText('Nobody has approved a real price yet');

    await enterPrice(page, 'Set a lowest price', '95');
    expect(versionsOf(ps)[0]).toMatchObject({
      scope: { geography: {}, trade: TRADE_ID },
      values: { minimumAmountMinor: 9_500, currency: 'USD', placeholder: true },
    });
    await expect(row(page)).toContainText('$95.00 (Placeholder)');
    await expect(row(page)).toContainText('Draft');
    await takeStep(page, 'Make ready for approval');
    await expect(row(page)).toContainText('Waits for approval');

    // its own author is refused, with the reason
    await takeStep(page, 'Approve this price', 'Demo price list');
    await expect(page.locator('[data-refusal="separation_required"]')).toContainText(
      'ask another administrator to open this page and approve it',
    );
    await expect(row(page)).toContainText('Waits for approval');
    await axe(page);

    await switchPerson(page, ps, 'admin-b');
    await takeStep(page, 'Approve this price', 'Demo price list');
    await expect(row(page)).toContainText('Approved, not in use yet');
    await expect(row(page)).toContainText('No lowest price');
    await next(page).click();
    const said = await confirmPanel(page, 'Start using this price', 'Demo price list');
    expect(said).toContain('does not change, and nobody is charged');
    expect(said).toContain(
      'if the work on a running job changes later, the new price of that job must also be at least this lowest price',
    );
    await expect(outcome(page)).toContainText('The price is in use');
    await expect(row(page)).not.toContainText('No lowest price');
    await expect(next(page)).toContainText('Change the price');

    // a second price takes its place, and says so
    await enterPrice(page, 'Change the lowest price', '1,130.50');
    await takeStep(page, 'Make ready for approval');
    await expect(row(page)).toContainText('Waits for approval');
    await switchPerson(page, ps, 'admin-a');
    await takeStep(page, 'Approve this price', 'Trial');
    await expect(row(page)).toContainText('Approved, not in use yet');
    await next(page).click();
    expect(await confirmPanel(page, 'Start using this price', 'Trial')).toContain(
      'It takes the place of $95.00',
    );
    await expect(outcome(page)).toContainText('The price is in use');
    await expect(row(page)).toContainText('$1,130.50 (Placeholder)');

    // going back is a new price: a third version, a draft again
    await page.getByTestId('earlier-prices').locator('summary').click();
    await page.getByRole('button', { name: 'Use $95.00 again' }).click();
    await expect(page.getByLabel('Lowest price in dollars')).toHaveValue('95.00');
    await expect(page.getByLabel('Lowest price in dollars')).toBeFocused();
    await expect(page.getByTestId('price-set-again')).toBeVisible();
    await confirmPanel(page, 'Change the lowest price');
    await expect(outcome(page)).toContainText('The draft was saved');
    expect(versionsOf(ps).map((v) => [v.state, v.values.minimumAmountMinor])).toEqual([
      ['ACTIVE', 9_500],
      ['ACTIVE', 113_050],
      ['DRAFT', 9_500],
    ]);
    await expect(row(page)).toContainText('Draft');
    await axe(page);
    expect(ps.violations).toEqual([]);
  });

  test('zero, a minus and half cents are refused before anything is sent', async ({ page }) => {
    const ps = pricingStub();
    await enter(page, ps);
    await next(page).click();
    const review = page.getByRole('button', { name: 'Review and confirm' });
    for (const [typed, words] of [
      ['0', 'Enter more than $0.'],
      ['-95', 'Enter dollars and cents'],
      ['95.005', 'Use at most 2 digits after the point.'],
    ] as const) {
      await page.getByLabel('Lowest price in dollars').fill(typed);
      await expect(page.locator('#price-set-amount-problem')).toContainText(words);
      await expect(review).toBeDisabled();
    }
    expect(ps.requestsTo(/^POST /)).toEqual([]);
  });

  test('a price for one market gets a row of its own, chosen after it is saved', async ({
    page,
  }) => {
    const ps = pricingStub();
    await enter(page, ps);
    await next(page).click();
    await page.getByLabel('Lowest price in dollars').fill('110');
    await page.getByLabel('Where it counts').selectOption(MARKET_ID);
    await confirmPanel(page, 'Set a lowest price');
    const market = row(page, `${TRADE_ID}:${MARKET_ID}`);
    await expect(market).toContainText('$110.00 (Placeholder)');
    await expect(market.getByRole('button')).toHaveAttribute('aria-expanded', 'true');
    expect(versionsOf(ps)[0]?.scope).toMatchObject({
      trade: TRADE_ID,
      geography: { market: MARKET_ID },
    });
    expect(ps.violations).toEqual([]);
  });

  test('an old sign-in, a changed price and a conflict each say what happened, and change nothing', async ({
    page,
  }) => {
    test.setTimeout(60_000);
    expectConsoleErrors(/Failed to load resource/);
    const ps = pricingStub();
    await enter(page, ps);
    await enterPrice(page, 'Set a lowest price', '95');
    await takeStep(page, 'Make ready for approval');
    await expect(row(page)).toContainText('Waits for approval');
    await switchPerson(page, ps, 'admin-b');

    // an old sign-in: asked again in place, what was typed is kept, the same step goes through
    ps.recentSignIn = false;
    await takeStep(page, 'Approve this price', 'Demo price list');
    await expect(page.getByTestId('price-list')).toHaveCount(0);
    ps.recentSignIn = true;
    await signInWithEmailCode(page);
    await expect(page.getByLabel('Why? (kept in the history)').first()).toHaveValue(
      'Demo price list',
    );
    await confirmPanel(page, 'Approve this price');
    await expect(row(page)).toContainText('Approved, not in use yet');

    const refuse = async (code: string, details: Record<string, unknown>, id: string) => {
      ps.failNext = {
        status: 409,
        body: { error: { code, message: 'SERVER PROSE', retryable: false, details } },
      };
      // a reason of its own: the same request again would be answered from the first
      await takeStep(page, 'Start using this price', `Demo price list, ${id}`);
      const refusal = page.locator(`[data-refusal="${id}"]`);
      await expect(refusal).toBeVisible();
      await expect(refusal).not.toContainText('SERVER PROSE');
      await expect(refusal).toContainText('Next: ');
      await expect(refusal).not.toContainText(/version|scope|v3/i);
      await expect(row(page)).toContainText('Approved, not in use yet');
    };
    await refuse(
      'POLICY_SCOPE_CONFLICT',
      { rule: 'incomparable-scopes', versions: ['v1', 'v3'] },
      'scope_conflict',
    );
    await refuse('VERSION_CONFLICT', {}, 'conflict');
    await refuse('POLICY_TEST_VALUES_NOT_PERMITTED', {}, 'test_values');
    await refuse('AUTH_FORBIDDEN', {}, 'forbidden');
  });

  test('a price for every trade is shown at each trade it counts for, and a market price leaves the row for everywhere', async ({
    page,
  }) => {
    const ps = pricingStub();
    priceInUse(ps, { geography: {} }, 8_000);
    priceInUse(
      ps,
      { geography: { country: 'US', state: 'US-TX', market: MARKET_ID }, trade: TRADE_ID },
      11_000,
    );
    await enter(page, ps);
    await expect(row(page)).toContainText('$80.00 (Placeholder), from Every trade');
    await expect(row(page, `${HVAC_ID}:everywhere`)).toContainText('from Every trade');
    await expect(row(page, `${TRADE_ID}:${MARKET_ID}`)).toContainText('$110.00 (Placeholder)');
    await expect(page.getByTestId('price-list')).not.toContainText('No lowest price');

    // stopping the narrow one says which price counts then
    await next(page, `${TRADE_ID}:${MARKET_ID}`).click();
    await page.getByRole('heading', { name: 'Stop using this price' }).click();
    const said = await confirmPanel(page, 'Stop using this price', 'Trial over');
    expect(said).toContain('The price for Every trade, Everywhere then counts: $80.00');
    expect(said).toContain('A price a customer already agreed to does not change');
    await expect(outcome(page)).toContainText('The price is no longer in use');
  });

  test('one form is open at a time, also on the next row', async ({ page }) => {
    const ps = pricingStub();
    await enter(page, ps);
    const open = page.locator('[data-action] details[open]');
    await enterPrice(page, 'Set a lowest price', '95');
    await expect(open).toHaveCount(1);
    await expect(open).toContainText('Make ready for approval');
    await page.getByRole('heading', { name: 'Set a lowest price' }).click();
    await expect(open).toHaveCount(1);
    await expect(open).toContainText('Lowest price in dollars');
    await page.getByRole('heading', { name: 'Throw this price away' }).click();
    await expect(open).toHaveCount(1);
    await expect(open).toContainText('Why?');
    await next(page, `${HVAC_ID}:everywhere`).click();
    await expect(open).toHaveCount(1);
    await expect(open).toContainText('Lowest price in dollars');
    await next(page).click();
    await expect(open).toHaveCount(1);
    await expect(open).toContainText('Make ready for approval');
  });

  test('who may not approve sees whose turn it is, and no form for it', async ({ page }) => {
    const ps = pricingStub();
    await enter(page, ps, PRICING_NO_APPROVE_ME);
    await enterPrice(page, 'Set a lowest price', '95');
    await takeStep(page, 'Make ready for approval');
    await expect(row(page)).toContainText('Waits for approval');
    await expect(row(page)).toContainText('Waits for an administrator who may do this');
    await expect(next(page)).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Approve this price' })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Throw this price away' })).toBeVisible();
  });
});
