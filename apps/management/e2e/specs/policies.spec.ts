import { type Locator, type Page, expect } from '@playwright/test';

import { MARKET_ID } from '../geography-stub';
import { RETIRED_TRADE_ID, TRADE_ID } from '../trades-stub';
import { axe, expectConsoleErrors, signInWithEmailCode, stub, test, openAll } from '../fixtures';
import {
  DECISION_ID,
  FLAGS,
  LEGACY,
  POLICY_ADMIN_ME,
  POLICY_READER_ME,
  POLICY_TRADE_ME,
  PoliciesStub,
  V1_ID,
  VETO,
} from '../policies-stub';

/**
 * The policy screens in a real browser (FIX-MGMT-004 D-10): sign in, the policies, a policy's
 * versions and values, a draft version created for each declared policy from a form generated from
 * its parameters, the server's refusals shown field by field, no edit of a historical version, the
 * decision lookup, offline and the gates. The API is a stateful, real-shaped stub; each test asserts
 * what the server received. Rule R-1: stubs only.
 */

const REFUSED_STATUS = /Failed to load resource/;
const ID = 'create-version';

async function enter(page: Page, ps: PoliciesStub, path: string, me = POLICY_ADMIN_ME) {
  const stubs = await stub(page, me);
  stubs.handler = ps.handler;
  await page.goto(path);
  await signInWithEmailCode(page);
}

const at = (name: string): string => `/manage/policies/${encodeURIComponent(name)}`;
const panel = (page: Page): Locator => page.locator(`[data-action="${ID}"]`);
const posts = (ps: PoliciesStub) => ps.requests.filter((r) => r.method === 'POST');

async function review(page: Page): Promise<Locator> {
  await openAll(page);
  await panel(page).getByRole('button', { name: 'Review and confirm' }).click();
  const statement = page.getByTestId(`${ID}-statement`);
  await expect(statement).toBeVisible();
  return statement;
}

async function confirm(page: Page): Promise<void> {
  await panel(page)
    .getByRole('button', { name: /^Confirm: / })
    .click();
}

async function ready(page: Page, name: string): Promise<void> {
  // the plain name is the heading; the policy's own name is under it, in full
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.locator('.page-head code')).toHaveText(name);
  await expect(page.getByRole('heading', { level: 2, name: 'Versions' })).toBeVisible();
  await openAll(page);
}

test.describe('the policy screens (FIX-MGMT-004)', () => {
  test('lists the policies with owners and versions in force, and links each; axe', async ({
    page,
  }) => {
    const ps = new PoliciesStub();
    await enter(page, ps, '/manage/policies');
    await expect(page.getByRole('heading', { level: 1, name: 'Policies' })).toBeVisible();
    const veto = page.locator(`[data-policy="${VETO}"]`);
    await expect(veto).toContainText('v1');
    await expect(veto).not.toContainText('history only');
    await expect(page.locator(`[data-policy="${LEGACY}"]`)).toContainText('history only');
    await expect(page.getByRole('link', { name: 'Policies' })).toBeVisible();
    await axe(page);
    await veto.getByRole('link', { name: 'Deletion veto window', exact: true }).click();
    await ready(page, VETO);
    await expect(
      page.getByRole('heading', { level: 1, name: 'Deletion veto window' }),
    ).toBeVisible();
    expect(ps.violations).toEqual([]);
  });

  test('the list names the versions activated and never says that one applies now: one has ended, one starts later', async ({
    page,
  }) => {
    const ps = new PoliciesStub();
    const v1 = ps.policy(VETO)?.versions[0];
    if (v1 === undefined) throw new Error('fixture');
    v1.effective_to = '2026-11-21T10:00:00.000Z';
    ps.policy(FLAGS)?.versions.push({
      ...v1,
      policy_version_id: '60000000-0000-4000-8000-000000000060',
      policy_version: 'v7',
      effective_from: '2099-01-01T00:00:00.000Z',
      effective_to: null,
    });
    const stubs = await stub(page, POLICY_ADMIN_ME);
    stubs.handler = ps.handler;
    await page.goto('/manage/policies');
    await signInWithEmailCode(page);
    for (const chip of [page.getByText('Activated: v1'), page.getByText('Activated: v7')]) {
      await expect(chip).toBeVisible();
      // the look of "in force" belongs to a version that is
      await expect(chip).not.toHaveAttribute('data-tone');
    }
    // two: how many, in the same plain look
    ps.policy(VETO)?.versions.push({
      ...v1,
      policy_version_id: '60000000-0000-4000-8000-000000000061',
      policy_version: 'v2',
      effective_from: v1.effective_to,
      effective_to: null,
    });
    await page.reload();
    const both = page.getByText('2 versions activated');
    await expect(both).toBeVisible();
    await expect(both).not.toHaveAttribute('data-tone');
  });

  test("a policy's versions with state, scope and window; values on request; nothing editable (AC-2); axe", async ({
    page,
  }) => {
    const ps = new PoliciesStub();
    await enter(page, ps, at(VETO));
    await ready(page, VETO);
    const row = page.locator('[data-version="v1"]');
    await expect(row.getByTestId('version-state')).toHaveText('Active');
    await expect(row).toContainText('Global (everywhere)');
    await expect(row).toContainText('Nov 20, 2026, 4:00 AM CST to no end');
    await row.getByRole('button', { name: 'Show the values of v1' }).click();
    await expect(page.getByTestId(`values-${V1_ID}`)).toContainText('Veto window, in hours');
    await expect(row.locator('[data-codes]')).toContainText('vetoWindowHours');
    await expect(page.getByTestId(`values-${V1_ID}`)).toContainText('24');
    // no control edits a version: the only inputs belong to the new-draft form
    await expect(page.locator('[data-version] input, [data-version] textarea')).toHaveCount(0);
    await expect(page.getByRole('button', { name: /edit|change|update/i })).toHaveCount(0);
    await expect(page.getByTestId('history-only')).toBeVisible();
    await axe(page);
  });

  test('creates a draft of an integer policy, the statement showing every value, scope and window (AC-1)', async ({
    page,
  }) => {
    const ps = new PoliciesStub();
    await enter(page, ps, at(VETO));
    await ready(page, VETO);
    await page.getByLabel('Value of veto window, in hours').fill('2.5');
    await expect(page.getByText('Enter a whole number.')).toBeVisible();
    await expect(panel(page).getByRole('button', { name: 'Review and confirm' })).toBeDisabled();
    await page.getByLabel('Value of veto window, in hours').fill('48');
    await page.getByLabel('Where this version applies').selectOption('market');
    await page.getByLabel('Market', { exact: true }).selectOption(MARKET_ID);
    const statement = await review(page);
    await expect(statement).toContainText('Veto window, in hours (vetoWindowHours)');
    await expect(statement.getByTestId(`${ID}-value-text-vetoWindowHours`)).toHaveText('48');
    await expect(statement.getByTestId(`${ID}-scope-text`)).toHaveText('market Fixture market');
    await expect(statement).toContainText('draft');
    expect(posts(ps)).toEqual([]);
    await confirm(page);
    await expect(page.getByTestId('outcome')).toContainText('Draft v2 was created');
    await expect(page.locator('[data-version="v2"]').getByTestId('version-state')).toHaveText(
      'Draft',
    );
    await expect(page.getByLabel('Value of veto window, in hours')).toHaveValue('');
    expect(posts(ps).map((r) => [r.path, r.body])).toEqual([
      [
        `/api/v1/manage/policies/${VETO}/versions`,
        { scope: { market: MARKET_ID }, values: { vetoWindowHours: 48 } },
      ],
    ]);
    expect(ps.violations).toEqual([]);
  });

  test('C-10: a policy that takes trades offers the active ones beside the place, and never widens a version of one trade; axe', async ({
    page,
  }) => {
    const ps = new PoliciesStub();
    const veto = ps.policy(VETO);
    if (veto === undefined) throw new Error('no fixture policy');
    veto.tradeScopes = true;
    await enter(page, ps, at(VETO), POLICY_TRADE_ME);
    await ready(page, VETO);
    const trade = page.getByLabel('Which trade it is for');
    await expect(trade.locator('option')).toHaveText(['Every trade', 'Plumbing']);
    await page.getByLabel('Value of veto window, in hours').fill('48');
    await page.getByLabel('Where this version applies').selectOption('market');
    await page.getByLabel('Market', { exact: true }).selectOption(MARKET_ID);
    await trade.selectOption(TRADE_ID);
    const statement = await review(page);
    await expect(statement.getByTestId(`${ID}-scope-text`)).toHaveText(
      'market Fixture market, only for the trade Plumbing',
    );
    await axe(page);
    await confirm(page);
    await expect(page.getByTestId('outcome')).toContainText('Draft v2 was created');
    expect(posts(ps).map((r) => r.body)).toEqual([
      { scope: { market: MARKET_ID, trade: TRADE_ID }, values: { vetoWindowHours: 48 } },
    ]);
    const v2 = page.locator('[data-version="v2"]');
    await expect(v2).toContainText('only for the trade Plumbing');

    // a version of a trade retired since: the new draft asks, it never reads "every trade"
    const stored = veto.versions.find((v) => v.policy_version === 'v2');
    if (stored === undefined) throw new Error('v2 was not stored');
    stored.scope = { ...stored.scope, trade: RETIRED_TRADE_ID };
    await page.getByRole('button', { name: 'Refresh' }).first().click();
    await expect(v2).toContainText('only for the trade Old trade');
    await v2.getByRole('button', { name: 'Show the values of v2' }).click();
    await v2.getByRole('button', { name: 'Start a new draft from v2' }).click();
    await expect(page.getByTestId(`${ID}-source-trade`)).toBeVisible();
    await expect(page.getByText('Choose a trade, or every trade.', { exact: true })).toBeVisible();
    await expect(panel(page).getByRole('button', { name: 'Review and confirm' })).toBeDisabled();
    await axe(page);
    await trade.selectOption({ label: 'Every trade' });
    await expect(panel(page).getByRole('button', { name: 'Review and confirm' })).toBeEnabled();
    expect(ps.violations).toEqual([]);
  });

  test('a policy that takes no trades offers none and reads none', async ({ page }) => {
    const ps = new PoliciesStub();
    await enter(page, ps, at(VETO), POLICY_TRADE_ME);
    await ready(page, VETO);
    await expect(page.getByLabel('Which trade it is for')).toHaveCount(0);
    expect(ps.requestsTo(/manage\/trades/)).toEqual([]);
  });

  test('a rollback is a new draft started from an earlier version: filled from it, named, sent as a new draft; the earlier version unchanged (FIX-MGMT-014 D-5); axe', async ({
    page,
  }) => {
    const ps = new PoliciesStub();
    await enter(page, ps, at(VETO));
    await ready(page, VETO);
    // v2: a market draft of 48 hours
    await page.getByLabel('Value of veto window, in hours').fill('48');
    await page.getByLabel('Where this version applies').selectOption('market');
    await page.getByLabel('Market', { exact: true }).selectOption(MARKET_ID);
    await review(page);
    await confirm(page);
    await expect(page.getByTestId('outcome')).toContainText('Draft v2 was created');

    // start from v2: its market and value are filled in, and the notice takes focus
    const v2 = page.locator('[data-version="v2"]');
    await v2.getByRole('button', { name: 'Show the values of v2' }).click();
    await v2.getByRole('button', { name: 'Start a new draft from v2' }).click();
    const source = page.getByTestId(`${ID}-source`);
    await expect(source).toBeFocused();
    await expect(source).toContainText('Started from v2');
    await expect(page.getByLabel('Value of veto window, in hours')).toHaveValue('48');
    await expect(page.getByLabel('Where this version applies')).toHaveValue('market');
    await expect(page.getByLabel('Market', { exact: true })).toHaveValue(MARKET_ID);
    await axe(page);
    // "start from empty" clears it all
    await source.getByRole('button', { name: 'Start from empty instead' }).click();
    await expect(source).toHaveCount(0);
    await expect(page.getByLabel('Value of veto window, in hours')).toHaveValue('');
    await expect(page.getByLabel('Where this version applies')).toHaveValue('global');

    // start from v1, the version in force: global, 24 hours
    const v1 = page.locator('[data-version="v1"]');
    await v1.getByRole('button', { name: 'Show the values of v1' }).click();
    await v1.getByRole('button', { name: 'Start a new draft from v1' }).click();
    await expect(page.getByTestId(`${ID}-source`)).toContainText('Started from v1');
    await expect(page.getByLabel('Value of veto window, in hours')).toHaveValue('24');
    await expect(page.getByLabel('Where this version applies')).toHaveValue('global');
    const statement = await review(page);
    await expect(statement.getByTestId(`${ID}-from-source`)).toContainText(
      'starts from v1, which is not changed',
    );
    await expect(statement.getByTestId(`${ID}-value-text-vetoWindowHours`)).toHaveText('24');
    await expect(statement.getByTestId(`${ID}-scope-text`)).toHaveText('Global (everywhere)');
    // the shared confirmation: this command records no reason, and it is not a power action
    const facts = statement.getByTestId(`${ID}-facts`);
    await expect(facts.locator('[data-fact="no-reason"]')).toBeVisible();
    await expect(facts.locator('[data-fact="power"]')).toHaveCount(0);
    await confirm(page);
    await expect(page.getByTestId('outcome')).toContainText('Draft v3 was created');
    await expect(page.getByTestId(`${ID}-source`)).toHaveCount(0);
    await expect(v1.getByTestId('version-state')).toHaveText('Active');
    // two new drafts, each a createPolicyVersion; nothing was sent to v1
    expect(posts(ps).map((r) => [r.path, r.body])).toEqual([
      [
        `/api/v1/manage/policies/${VETO}/versions`,
        { scope: { market: MARKET_ID }, values: { vetoWindowHours: 48 } },
      ],
      [`/api/v1/manage/policies/${VETO}/versions`, { scope: {}, values: { vetoWindowHours: 24 } }],
    ]);
    expect(ps.violations).toEqual([]);
  });

  test('every parameter kind and a governed placeholder, with a window, for another declared policy (AC-1)', async ({
    page,
  }) => {
    const ps = new PoliciesStub();
    await enter(page, ps, at(FLAGS));
    await ready(page, FLAGS);
    await page.getByLabel('Value of codes, one item per line').fill('A1\nB2');
    await page.getByRole('radiogroup', { name: 'Value of enabled' }).getByLabel('Yes').check();
    await page.getByLabel('Value of label').fill('Fixture label');
    await page.locator('[data-parameter="ratio"]').getByLabel('Not decided yet').check();
    await page.getByLabel('Decision that waits: ratio').fill('OD-W8-99');
    await page.getByLabel('Where this version applies').selectOption('state');
    await page.getByLabel('Country code').fill('US');
    await page.getByLabel('State code (ISO 3166-2)').fill('US-TX');
    await page.getByLabel('From').fill('2099-01-01T09:00');
    await page.getByLabel('Until').fill('2099-02-01T09:00');
    const statement = await review(page);
    await expect(statement.getByTestId(`${ID}-value-text-ratio`)).toHaveText(
      'not decided yet (waits for OD-W8-99)',
    );
    await expect(statement.getByTestId(`${ID}-value-text-enabled`)).toHaveText('yes');
    await confirm(page);
    await expect(page.getByTestId('outcome')).toContainText('Draft v1 was created');
    const [sent] = posts(ps);
    expect(sent?.body).toMatchObject({
      scope: { country: 'US', state: 'US-TX' },
      values: {
        codes: ['A1', 'B2'],
        enabled: true,
        label: 'Fixture label',
        ratio: { kind: 'unresolved', decision: 'OD-W8-99' },
      },
    });
    const body = sent?.body as { effective_from: string; effective_to: string };
    expect(Date.parse(body.effective_to) - Date.parse(body.effective_from)).toBe(31 * 86_400_000);
    expect(ps.violations).toEqual([]);
  });

  test("the server's refusals are shown at the field they name; what was typed is kept (AC-1)", async ({
    page,
  }) => {
    expectConsoleErrors(REFUSED_STATUS);
    const ps = new PoliciesStub();
    await enter(page, ps, at(VETO));
    await ready(page, VETO);
    await page.getByLabel('Value of veto window, in hours').fill('48');
    await page.getByLabel('From').fill('2099-01-01T09:00');
    ps.failNext = {
      status: 400,
      body: {
        error: {
          code: 'RISK_REQUEST_INVALID',
          message: 'SERVER PROSE',
          retryable: false,
          details: { fields: ['effective_from'] },
        },
      },
    };
    await review(page);
    await confirm(page);
    await expect(page.locator('[data-refusal="request_invalid"]')).toBeVisible();
    await expect(page.getByText('The server did not accept this start.')).toBeVisible();
    await expect(page.getByText('SERVER PROSE')).toHaveCount(0);
    await expect(page.getByLabel('Value of veto window, in hours')).toHaveValue('48');

    // a scope node that does not exist: the reason is shown at the scope
    await page.getByLabel('From').fill('');
    await page.getByLabel('Where this version applies').selectOption('service_region');
    ps.failNext = {
      status: 400,
      body: {
        error: {
          code: 'POLICY_SCOPE_INVALID',
          message: 'SERVER PROSE',
          retryable: false,
          details: { reason: 'unknown-node' },
        },
      },
    };
    await page.getByLabel('Service region').selectOption({ index: 1 });
    await review(page);
    await confirm(page);
    await expect(
      page.getByText('No market, region or active trade with that identifier exists.'),
    ).toBeVisible();
    expect(ps.policy(VETO)?.versions).toHaveLength(1);
  });

  test('a start in the past or an end not after the start is refused before anything is sent (no back-dating)', async ({
    page,
  }) => {
    const ps = new PoliciesStub();
    await enter(page, ps, at(VETO));
    await ready(page, VETO);
    await page.getByLabel('Value of veto window, in hours').fill('48');
    const from = page.getByLabel('From');
    await from.fill('2020-01-01T09:00');
    await expect(
      page.getByText('The start is in the past. A version is never back-dated.'),
    ).toBeVisible();
    await expect(from).toHaveAttribute('aria-invalid', 'true');
    await expect(from).toHaveAccessibleDescription(
      'The start is in the past. A version is never back-dated.',
    );
    await expect(panel(page).getByRole('button', { name: 'Review and confirm' })).toBeDisabled();
    await from.fill('2099-01-01T09:00');
    await page.getByLabel('Until').fill('2099-01-01T09:00');
    await expect(page.getByLabel('Until')).toHaveAccessibleDescription(
      'The end must be after the start.',
    );
    await expect(panel(page).getByRole('button', { name: 'Review and confirm' })).toBeDisabled();
    expect(posts(ps)).toEqual([]);
  });

  test('a form opened on one policy is closed on the next, and still open on the first', async ({
    page,
  }) => {
    const ps = new PoliciesStub();
    await enter(page, ps, at(VETO));
    const form = panel(page).locator(':scope > details');
    const heading = page.getByRole('heading', { level: 1 });
    await expect(heading).toHaveText('Deletion veto window');
    await form.locator(':scope > summary').click();
    await expect(form).toHaveAttribute('open');
    // moving inside the application keeps what is open and what was typed in memory
    await page.getByRole('link', { name: 'All policies' }).click();
    await page.locator(`[data-policy="${FLAGS}"]`).getByRole('link').click();
    await expect(heading).toHaveText('Every kind');
    await expect(form).toHaveCount(1);
    await expect(form).not.toHaveAttribute('open');
    await page.getByRole('link', { name: 'All policies' }).click();
    await page.locator(`[data-policy="${VETO}"]`).getByRole('link').click();
    await expect(heading).toHaveText('Deletion veto window');
    await expect(form).toHaveAttribute('open');
  });

  test('a policy the service does not declare offers no form', async ({ page }) => {
    const ps = new PoliciesStub();
    await enter(page, ps, at(LEGACY));
    await ready(page, LEGACY);
    await expect(page.locator('[data-version="v1"]').getByTestId('version-state')).toHaveText(
      'Retired',
    );
    await expect(page.getByTestId('not-authorable')).toBeVisible();
    await expect(panel(page)).toHaveCount(0);
  });

  test('a reader without policy-version.create sees the versions and no form; no decision lookup', async ({
    page,
  }) => {
    const ps = new PoliciesStub();
    await enter(page, ps, at(VETO), POLICY_READER_ME);
    await ready(page, VETO);
    await expect(panel(page)).toHaveCount(0);
    await page.goto('/manage/policies');
    await expect(page.getByRole('heading', { level: 1, name: 'Policies' })).toBeVisible();
    await expect(page.getByTestId('decision-lookup')).toHaveCount(0);
    expect(ps.requestsTo(/markets|policy-decisions/)).toEqual([]);
  });

  test('looks up a recorded decision by its identifier; an unknown one is refused', async ({
    page,
  }) => {
    expectConsoleErrors(REFUSED_STATUS);
    const ps = new PoliciesStub();
    await enter(page, ps, '/manage/policies');
    const field = page.getByLabel('Decision identifier');
    const why = page.getByText('This is not a full decision identifier.');
    await expect(why).toHaveCount(0);
    await field.fill('abc');
    await expect(why).toBeVisible();
    await expect(field).toHaveAttribute('aria-invalid', 'true');
    await expect(field).toHaveAccessibleDescription(/^This is not a full decision identifier\./);
    await field.fill(DECISION_ID);
    await expect(why).toHaveCount(0);
    await page.getByRole('button', { name: 'Show the decision' }).click();
    await expect(page.getByTestId('decision-outcome')).toHaveText('Allow');
    await expect(page.getByTestId('decision')).toContainText('VETO_WINDOW_PUBLISHED');
    await page.getByLabel('Decision identifier').fill('70000000-0000-4000-8000-000000000999');
    await page.getByRole('button', { name: 'Show the decision' }).click();
    await expect(page.locator('[data-refusal="decision_not_found"]')).toBeVisible();
    expect(posts(ps)).toEqual([]);
  });

  test('offline: no form is offered; back online the versions are read again', async ({
    page,
    context,
  }) => {
    // the browser's own report of a request it could not send while offline
    expectConsoleErrors(/ERR_INTERNET_DISCONNECTED/);
    const ps = new PoliciesStub();
    await enter(page, ps, at(VETO));
    await ready(page, VETO);
    await expect(panel(page)).toBeVisible();
    await context.setOffline(true);
    await expect(page.getByTestId('offline')).toBeVisible();
    await expect(panel(page)).toHaveCount(0);
    const reads = ps.requestsTo(/versions$/).length;
    await context.setOffline(false);
    await expect(panel(page)).toBeVisible();
    await expect.poll(() => ps.requestsTo(/versions$/).length).toBeGreaterThan(reads);
  });
});
