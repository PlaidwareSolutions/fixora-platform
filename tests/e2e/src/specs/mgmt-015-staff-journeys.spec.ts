import type { Browser, Locator, Page } from '@playwright/test';

import {
  MANAGEMENT_ORIGIN,
  OPERATIONS_ORIGIN,
  type StaffProvider,
  type TestPrincipal,
  advanceCase,
  api,
  data,
  expect,
  mintPlatformAdmin,
  mintPrincipal,
  registerFor,
  sentCase,
  startStaffProvider,
  test,
} from '../harness/index.js';
import { CONTROL_ORIGIN } from '../harness/ports.js';

/**
 * FIX-MGMT-015 and FIX-OPSW-015, section 22 item 3, on this machine: critical staff journeys on the
 * built Management and Operations apps, the real E2E API and PostgreSQL. No request is intercepted
 * and no answer is stubbed; the identity provider's backend alone is a stand-in, as in every spec.
 * Every journey ends with its entries in the audit history (item 5). That nobody approves their own
 * policy version is proven by `policy-version-lifecycle.integration.test.ts` ("self-approval is
 * refused outside Development ..."), not here. It is not the Staging run.
 *
 * What it leaves behind changes no other suite: a trade that is retired, a policy version for one
 * state without homes that is retired, a role that is taken away, and one concluded case.
 */
test.describe('critical staff journeys on the real API', () => {
  test.setTimeout(120_000);
  let provider: StaffProvider;
  let first: TestPrincipal;
  let second: TestPrincipal;
  let one: Page;
  let two: Page;

  test.beforeAll(async ({ browser }) => {
    provider = await startStaffProvider();
    first = await mintPlatformAdmin();
    second = await mintPlatformAdmin();
    one = await signedIn(browser, first, `${MANAGEMENT_ORIGIN}/manage`);
    two = await signedIn(browser, second, `${MANAGEMENT_ORIGIN}/manage`);
  });
  test.afterAll(async () => {
    await one.context().close();
    await two.context().close();
    await provider.close();
  });

  async function signedIn(browser: Browser, staff: TestPrincipal, url: string): Promise<Page> {
    const page = await (await browser.newContext()).newPage();
    await page.goto(url);
    const account = provider.accountOf(staff);
    await page.getByLabel('Work email').fill(account.email);
    await page.getByRole('button', { name: 'Email me a code' }).click();
    await page.getByLabel('The code we emailed you').fill(account.code);
    await page.getByRole('button', { name: 'Continue' }).click();
    return page;
  }

  const panel = (page: Page, id: string): Locator => page.locator(`[data-action="${id}"]`);
  /** Opens every closed line of the page, as a person does. */
  async function openAll(page: Page): Promise<void> {
    const closed = page.locator('main details:not([open]) > summary');
    while ((await closed.count()) > 0) await closed.first().click();
  }
  /** Reviews and confirms one change; `outcome` is what the page says after the server's answer. */
  async function change(page: Page, id: string, outcome: string, reason?: string): Promise<void> {
    await panel(page, id).waitFor({ state: 'attached' });
    await openAll(page);
    if (reason !== undefined)
      await panel(page, id)
        .getByLabel(/^Reason/)
        .fill(reason);
    await panel(page, id)
      .getByRole('button', { name: /^Review and confirm/ })
      .click();
    await expect(page.getByTestId(`${id}-statement`)).toBeVisible();
    await panel(page, id)
      .getByRole('button', { name: /^Confirm: / })
      .click();
    await expect(page.getByTestId('outcome')).toContainText(outcome);
  }
  const idOf = async (staff: TestPrincipal): Promise<string> =>
    data<{ user_id: string }>(await api(staff, 'GET', '/me'), 200, 'getMe').user_id;

  /** The record id in the name of a change's panel (`retire-trade-<id>`). */
  async function idIn(target: Locator, prefix: string): Promise<string> {
    await target.first().waitFor({ state: 'attached' });
    return ((await target.first().getAttribute('data-action')) ?? '').slice(prefix.length);
  }

  /** What one person did in one area, newest first, as the audit history page lists it. */
  async function history(area: string, staff: TestPrincipal): Promise<string[]> {
    const actor = await idOf(staff);
    await one.goto(`${MANAGEMENT_ORIGIN}/manage/audit`);
    await openAll(one);
    await one.getByLabel('Area').selectOption(area);
    await one.getByLabel('Changed by (account identifier)').fill(actor);
    await one.getByRole('button', { name: 'Show the history' }).click();
    const entries = one.getByTestId('audit-list').locator('[data-audit]');
    await expect(entries.first()).toBeVisible();
    // each entry begins with its time and what was done
    return (await entries.allInnerTexts()).map((text) => text.split('\n')[1] ?? '');
  }

  test('a trade of the market: created with a skill and retired; each step is in the audit history', async () => {
    const code = `JOURNEY_${String(Date.now())}`;
    const name = code.replace('JOURNEY_', 'Journey ');
    const page = one;
    await page.goto(`${MANAGEMENT_ORIGIN}/manage/trades`);
    await panel(page, 'create-trade').waitFor({ state: 'attached' });
    await openAll(page);
    await page.getByLabel('New trade code').fill(code);
    await change(page, 'create-trade', 'The trade was created');
    const trade = page.locator(`[data-trade="${code}"]`);
    await expect(trade.getByTestId('state').first()).toHaveText('Active');
    const id = await idIn(trade.locator('[data-action^="retire-trade-"]'), 'retire-trade-');

    await openAll(page);
    await page.getByLabel(`New skill code for ${name}`).fill('JOURNEY_SKILL');
    await change(page, `create-skill-${id}`, 'JOURNEY_SKILL');
    await expect(trade.locator('[data-skill="JOURNEY_SKILL"]')).toBeVisible();

    await change(page, `retire-trade-${id}`, 'The trade was retired', 'JOURNEY_DONE');
    await expect(trade.getByTestId('state').first()).toHaveText(/^Retired on /);
    expect(await history('trade', first)).toEqual(['Trade retire', 'Trade create']);
    expect(await history('skill', first)).toEqual(['Skill create']);
  });

  test('a policy version: drafted by one administrator, approved and started by another, then retired', async () => {
    const policy = 'trust-risk.deletion-veto-window';
    const at = `/manage/policies/${encodeURIComponent(policy)}`;
    await one.goto(`${MANAGEMENT_ORIGIN}${at}`);
    await panel(one, 'create-version').waitFor({ state: 'attached' });
    await openAll(one);
    await one.getByLabel('Value of veto window, in hours').fill('48');
    await one.getByLabel('Where this version applies').selectOption('state');
    await one.getByLabel('Country code', { exact: true }).fill('US');
    await one.getByLabel('State code (ISO 3166-2)', { exact: true }).fill('US-WY');
    await change(one, 'create-version', 'was created');
    const id = await idIn(one.locator('[data-action^="validate-"]'), 'validate-');
    await change(one, `validate-${id}`, 'The version was validated');

    // another administrator approves it and starts it
    await two.goto(`${MANAGEMENT_ORIGIN}${at}`);
    await change(two, `approve-${id}`, 'The version was approved', 'Second review done');
    await change(two, `activate-${id}`, 'The version was activated', 'Start in one state');
    // the first one reads it again and takes it out of use
    await one.reload();
    await change(one, `retire-${id}`, 'The version was retired', 'The journey is over');
    expect(await history('policy_version', first)).toEqual([
      'Policy version retire',
      'Policy version validate',
      'Policy version create',
    ]);
    expect(await history('policy_version', second)).toEqual([
      'Policy version activate',
      'Policy version approve',
    ]);
  });

  test('a staff role: proposed by one administrator, approved by another, used, and taken away', async ({
    browser,
  }) => {
    const person = await mintPrincipal('homeowner-two-factor');
    await registerFor(person);
    const id = await idOf(person);
    const refused = async (page: Page): Promise<void> => {
      await expect(
        page.getByRole('heading', { level: 1, name: 'You do not have access' }),
      ).toBeVisible();
      await expect(page.getByRole('navigation')).toHaveCount(0);
    };
    /** The other administrator approves the one open proposal about this account. */
    const approveFor = async (account: string, reason: string): Promise<void> => {
      await two.goto(`${MANAGEMENT_ORIGIN}/manage/access`);
      const waiting = two.locator('[data-request]', { hasText: account.slice(0, 8) });
      const request = await idIn(waiting.locator('[data-action^="approve-"]'), 'approve-');
      await change(two, `approve-${request}`, 'approved and applied', reason);
    };
    const place = `${MANAGEMENT_ORIGIN}/manage/access/${id}`;
    const agent = await signedIn(browser, person, `${OPERATIONS_ORIGIN}/ops`);
    await refused(agent);

    await one.goto(place);
    await panel(one, `assign-${id}`).waitFor({ state: 'attached' });
    await openAll(one);
    await one.locator(`#assign-${id}-role`).selectOption('ops_agent');
    await change(one, `assign-${id}`, 'The change was proposed', 'New operations hire');
    // a proposal gives nothing
    await agent.reload();
    await refused(agent);

    await approveFor(id, 'Hire confirmed');
    await agent.reload();
    await expect(agent.getByRole('navigation').first()).toBeVisible();

    await one.goto(place);
    const role = one.locator('[data-action^="revoke-"]', { hasText: 'Ops agent' });
    await change(
      one,
      `revoke-${await idIn(role, 'revoke-')}`,
      'The change was proposed',
      'The journey is over',
    );
    // taking a staff role away needs the second person as well
    await agent.reload();
    await expect(agent.getByRole('navigation').first()).toBeVisible();
    await approveFor(id, 'Agreed');
    await agent.reload();
    await refused(agent);
    await agent.context().close();
    expect(await history('role_change_request', first)).toEqual([
      'Role change propose',
      'Role change propose',
    ]);
    expect(await history('role_change_request', second)).toEqual([
      'Role change approve',
      'Role change approve',
    ]);
  });

  test('an AI review: a held case is sent to review, started and given a written result; the household reads it', async ({
    browser,
  }) => {
    const owner = await mintPrincipal('homeowner');
    const caseId = await sentCase(owner, 'unresolved');
    await advanceCase(caseId, 'processing');
    const media = await fetch(`${CONTROL_ORIGIN}/diagnosis/processed-media`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ case_id: caseId }),
    });
    expect(media.status).toBe(201);
    const staff = await signedIn(browser, first, `${OPERATIONS_ORIGIN}/ops/ai-review`);
    const row = staff.locator('[data-section="held"] tbody tr', { hasText: caseId.slice(0, 8) });
    await row.getByRole('button', { name: 'Send to review' }).click();
    await row.getByRole('button', { name: 'Confirm', exact: true }).click();
    await staff.getByTestId('routed').getByRole('link', { name: 'Open the review' }).click();
    const step = async (id: string, title: string, review: string) => {
      await panel(staff, id).getByRole('button', { name: review, exact: true }).click();
      await expect(staff.getByTestId(`${id}-statement`)).toBeVisible();
      await panel(staff, id)
        .getByRole('button', { name: `Confirm: ${title}` })
        .click();
    };
    await step('start', 'Start review', 'Review and confirm: Start review');
    const form = panel(staff, 'conclude');
    await form.getByLabel('Recommendation code').fill('JOURNEY_RESULT');
    await form
      .getByLabel('Trade the household can book')
      .selectOption({ label: 'No trade fits (the household cannot book)' });
    await form.getByLabel('Scope note for the household').fill('Inspect the blower');
    await step('conclude', 'Write the result', 'Review the result');
    await expect(staff.getByTestId('done')).toContainText('The result was recorded');
    // it is out of the queue, and the household has a result to decide about
    await staff.getByRole('link', { name: 'Back to the queue' }).click();
    await expect(staff.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(staff.locator('main')).not.toContainText(caseId.slice(0, 8));
    const read = data<{ status: string }>(
      await api(owner, 'GET', `/diagnostics/${caseId}`),
      200,
      'getDiagnosticCase',
    );
    expect(read.status).toBe('CUSTOMER_DECISION');
    const result = data<{
      technician_confirmed: boolean;
      recommendations: { recommendation_code: string; source_type: string }[];
      scope: { content: { summary: string } };
    }>(await api(owner, 'GET', `/diagnostics/${caseId}/result`), 200, 'getDiagnosticResult');
    expect(result.technician_confirmed).toBe(false);
    expect(result.recommendations).toEqual([
      expect.objectContaining({
        recommendation_code: 'JOURNEY_RESULT',
        source_type: 'HUMAN_REVIEWED',
      }),
    ]);
    expect(result.scope.content.summary).toBe('Inspect the blower');
    // the page has no area for reviews: they are listed among all areas, newest first
    // (what the screens read of the case is recorded too, as often as they read it)
    const reviews = (await history('', first)).filter(
      (entry) => entry.startsWith('Diagnostic') && !entry.endsWith(' read'),
    );
    expect(reviews).toEqual([
      'Diagnostic review conclude with result',
      'Diagnostic review start',
      'Diagnostic case route to review',
    ]);
    await staff.context().close();
  });
});
