import { type Locator, type Page, expect } from '@playwright/test';

import {
  ADMIN_B,
  FLAGS_ME,
  FLAG_READER_ME,
  FRESH,
  FlagsStub,
  NEW_FLOW,
  NO_FLAGS_ME,
  flagsMe,
} from '../flags-stub';
import {
  type MeAnswer,
  type Stubs,
  axe,
  expectConsoleErrors,
  holdReads,
  signInWithEmailCode,
  signOut,
  stub,
  test,
  openAll,
  openPanel,
} from '../fixtures';
import { ME_ID } from '../geography-stub';
import { comesBack, quiet } from '../place-checks';

/**
 * The feature flag screen in a real browser (FIX-MGMT-006 D-13): the declared flags with their rules
 * in force; a rollout proposed by one administrator and approved by another, and its rollback, end to
 * end (AC-1); a stale version refused and read again with what was typed kept (AC-2); only the four
 * targeting attributes and a percentage, never a permission, consent or safety control (AC-3); axe
 * (AC-4); the power-action refusal answered with the sign-in in place; offline and the gates. The
 * API is a stateful, real-shaped stub that checks the bearer, the `Idempotency-Key` and the closed
 * body fields; each test asserts what the server received. Rule R-1: stubs only.
 */

const REFUSED_STATUS = /Failed to load resource/;
const ROUTE = '/api/v1/manage/feature-flags';

async function enter(page: Page, fs: FlagsStub, me: MeAnswer = FLAGS_ME): Promise<Stubs> {
  const stubs = await stub(page, me);
  stubs.handler = fs.handler;
  await page.goto('/manage/flags');
  await signInWithEmailCode(page);
  return stubs;
}

/** Signs out and in again as another staff member (the stub's actor and the server's list). */
async function switchPerson(page: Page, fs: FlagsStub, stubs: Stubs, userId: string) {
  fs.actor = userId;
  stubs.me = flagsMe(userId);
  await signOut(page);
  await page.goto('/manage/flags');
  await signInWithEmailCode(page);
  await ready(page);
}

const ready = async (page: Page): Promise<void> => {
  await expect(page.getByRole('heading', { level: 1, name: 'Feature flags' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: 'Example new flow' })).toBeVisible();
  await openAll(page);
};

const panel = (page: Page, id: string): Locator => page.locator(`[data-action="${id}"]`);

async function review(page: Page, id: string, reason: string): Promise<Locator> {
  await openPanel(page, id);
  await page.locator(`#${id}-reason`).fill(reason);
  await panel(page, id).getByRole('button', { name: 'Review and confirm' }).click();
  const statement = page.getByTestId(`${id}-statement`);
  await expect(statement).toBeVisible();
  return statement;
}

async function confirm(page: Page, id: string, outcome: string | RegExp): Promise<void> {
  await panel(page, id)
    .getByRole('button', { name: /^Confirm: / })
    .click();
  await expect(page.getByTestId('outcome')).toContainText(outcome);
}

const openRollout = (fs: FlagsStub, key: string) =>
  fs.rollouts.find((r) => r.flag === key && r.status === 'PROPOSED');

test.describe('the feature flag screen (FIX-MGMT-006)', () => {
  test('lists the declared flags with their rules in plain words; only four targets and a percentage exist (AC-3); axe', async ({
    page,
  }) => {
    const fs = new FlagsStub();
    await enter(page, fs);
    await ready(page);
    await expect(page.getByTestId('guard')).toContainText(
      'never grants a permission, records consent or replaces a safety',
    );
    await expect(page.getByTestId(`${NEW_FLOW}-rules`)).toHaveText('On for environment staging');
    await expect(page.getByTestId(`${NEW_FLOW}-version`)).toContainText('1, since');
    await expect(page.getByTestId(`${FRESH}-version`)).toContainText('off everywhere');
    await expect(page.getByTestId(`${FRESH}-rules`)).toHaveText(
      'No rule: the flag is off everywhere.',
    );
    // no flag can be created here, and the only controls of a rule are the four targets, on or off
    // and a percentage: nothing names a permission, a consent or a safety rule
    await expect(page.getByRole('button', { name: /create|new flag/i })).toHaveCount(0);
    const change = panel(page, `change-${NEW_FLOW}`);
    const fields = await change
      .locator('input, select, textarea')
      .evaluateAll((els) => els.map((el) => el.id.replace(/^change-[A-Z_]+-/, '')));
    expect(fields).toEqual([
      'rule-1-environment',
      'rule-1-market',
      'rule-1-trade',
      'rule-1-cohort',
      'rule-1-enabled',
      'rule-1-percentage',
      'reason',
    ]);
    const labels = await change.locator('label').allTextContents();
    expect(labels).toEqual([
      'Environment (empty: any)',
      'Market (empty: any)',
      'Trade (empty: any)',
      'Cohort (empty: any)',
      'For requests this rule matches',
      'Percentage (empty: all of them)',
      `Reason to change ${NEW_FLOW}`,
    ]);
    // a rollback needs an earlier version: version 1 has none
    await expect(panel(page, `rollback-${NEW_FLOW}`)).toHaveCount(0);
    await axe(page);
    expect(fs.violations).toEqual([]);
  });

  test('a rollout is proposed by one administrator, approved by another, and rolled back as a new version (AC-1)', async ({
    page,
  }) => {
    expectConsoleErrors(REFUSED_STATUS);
    const fs = new FlagsStub();
    const stubs = await enter(page, fs);
    await ready(page);
    const id = `change-${NEW_FLOW}`;
    // add a rule: on for a quarter of the Austin market
    await panel(page, id).getByRole('button', { name: 'Add a rule' }).click();
    await page.locator(`#${id}-rule-2-market`).fill('austin');
    await page.locator(`#${id}-rule-2-percentage`).fill('25');
    const statement = await review(page, id, 'Start the Austin rollout');
    await expect(statement).toContainText('This proposes version 2 of EXAMPLE_NEW_FLOW');
    await expect(statement).toContainText('Nothing changes when this is confirmed');
    await expect(page.getByTestId(`${id}-now`)).toHaveText('On for environment staging');
    await expect(page.getByTestId(`${id}-after`)).toContainText('On for 25% of market austin');
    await expect(page.getByTestId(`${id}-effects`)).toHaveText(
      'Turns on for 25% of market austin.',
    );
    await expect(page.getByTestId(`${id}-facts`)).toContainText('Start the Austin rollout');
    await expect(page.getByTestId(`${id}-facts`)).toContainText('sign-in from the last 15 minutes');
    await axe(page);
    await confirm(page, id, 'The change was proposed');
    const [proposed] = fs.commands();
    expect(proposed?.path).toBe(`${ROUTE}/${NEW_FLOW}/rollouts`);
    expect(proposed?.body).toEqual({
      kind: 'change',
      expected_version: 1,
      rules: [
        { target: { environment: 'staging' }, enabled: true },
        { target: { market: 'austin' }, enabled: true, percentage: 25 },
      ],
      reason: 'Start the Austin rollout',
    });
    // nothing changed yet, and the proposer cannot approve it
    expect(fs.flag(NEW_FLOW)?.versions).toHaveLength(1);
    const rollout = openRollout(fs, NEW_FLOW);
    expect(rollout).toBeDefined();
    const rolloutId = rollout?.id ?? '';
    await expect(page.getByTestId(`approve-${rolloutId}-not-offered`)).toBeVisible();
    await expect(panel(page, `approve-${rolloutId}`)).toHaveCount(0);
    await expect(panel(page, `decline-${rolloutId}`)).toContainText('Withdraw this proposal');
    await expect(page.getByTestId(`${NEW_FLOW}-one-at-a-time`)).toBeVisible();
    await axe(page);

    // another administrator approves it
    await switchPerson(page, fs, stubs, ADMIN_B);
    await expect(page.getByTestId(`${NEW_FLOW}-proposed`)).toContainText(
      'On for 25% of market austin',
    );
    const approve = await review(page, `approve-${rolloutId}`, 'Reviewed the Austin plan');
    await expect(approve).toContainText('as version 2, with you as the second person');
    await expect(page.getByTestId(`approve-${rolloutId}-effects`)).toHaveText(
      'Turns on for 25% of market austin.',
    );
    await confirm(page, `approve-${rolloutId}`, 'The proposal was approved and applied');
    await expect(page.getByTestId(`${NEW_FLOW}-version`)).toContainText('2, since');
    await expect(page.getByTestId(`${NEW_FLOW}-rules`)).toContainText(
      'On for 25% of market austin',
    );

    // the same administrator proposes the rollback; the first one approves it
    const back = await review(page, `rollback-${NEW_FLOW}`, 'Austin errors went up');
    await expect(back).toContainText(
      'This proposes version 3 of EXAMPLE_NEW_FLOW with the rules of version 1',
    );
    await confirm(page, `rollback-${NEW_FLOW}`, 'restores the rules of version 1');
    const rollback = openRollout(fs, NEW_FLOW);
    expect(fs.commands().at(-1)?.body).toEqual({
      kind: 'rollback',
      expected_version: 2,
      reason: 'Austin errors went up',
    });
    await switchPerson(page, fs, stubs, ME_ID);
    await expect(page.getByTestId(`${NEW_FLOW}-proposed`)).toHaveText('On for environment staging');
    await review(page, `approve-${rollback?.id ?? ''}`, 'Agreed, roll back');
    await confirm(page, `approve-${rollback?.id ?? ''}`, 'is at version 3');
    await expect(page.getByTestId(`${NEW_FLOW}-rules`)).toHaveText('On for environment staging');
    // every version is kept: the rollback is a new one
    expect(fs.flag(NEW_FLOW)?.versions).toHaveLength(3);
    expect(fs.violations).toEqual([]);
  });

  test('a stale version is refused and read again; what was typed is kept and sent again at the new version (AC-2)', async ({
    page,
  }) => {
    expectConsoleErrors(REFUSED_STATUS);
    const fs = new FlagsStub();
    await enter(page, fs);
    await ready(page);
    const id = `change-${NEW_FLOW}`;
    await page.locator(`#${id}-rule-1-enabled`).selectOption('off');
    await review(page, id, 'Pause staging');
    // another administrator's change lands first
    fs.applyBehind(NEW_FLOW, [
      { target: { environment: 'staging' }, enabled: true, percentage: 50 },
    ]);
    await panel(page, id)
      .getByRole('button', { name: /^Confirm: / })
      .click();
    const alert = page.locator('[data-refusal="conflict"]');
    await expect(alert).toContainText('The flag is at version 2 now.');
    await expect(alert).toHaveAttribute('role', 'alert');
    await expect(page.getByTestId(`${NEW_FLOW}-version`)).toContainText('2, since');
    await expect(page.getByTestId(`${NEW_FLOW}-rules`)).toHaveText(
      'On for 50% of environment staging',
    );
    // the typed draft is kept; confirmed again, it goes against version 2
    await expect(page.locator(`#${id}-rule-1-enabled`)).toHaveValue('off');
    await expect(page.locator(`#${id}-reason`)).toHaveValue('Pause staging');
    await panel(page, id).getByRole('button', { name: 'Review and confirm' }).click();
    await expect(page.getByTestId(`${id}-effects`)).toHaveText(
      'Turns off for environment staging.',
    );
    await confirm(page, id, 'The change was proposed');
    const [first, second] = fs.commands();
    expect((first?.body as { expected_version: number }).expected_version).toBe(1);
    expect((second?.body as { expected_version: number }).expected_version).toBe(2);
    expect(second?.key).not.toBe(first?.key);
    expect(fs.violations).toEqual([]);
  });

  test('a flag with no state is proposed with no expected version; a rule the server would refuse cannot be confirmed', async ({
    page,
  }) => {
    const fs = new FlagsStub();
    await enter(page, fs);
    await ready(page);
    const id = `change-${FRESH}`;
    const trigger = panel(page, id).getByRole('button', { name: 'Review and confirm' });
    await page.locator(`#${id}-reason`).fill('Turn on for the beta cohort');
    // no rule yet, and the same rules as in force: nothing to propose
    await expect(page.getByTestId(`${id}-no-rules`)).toBeVisible();
    await expect(page.getByTestId(`${id}-unchanged`)).toBeVisible();
    await expect(trigger).toBeDisabled();
    await panel(page, id).getByRole('button', { name: 'Add a rule' }).click();
    await page.locator(`#${id}-rule-1-cohort`).fill('beta');
    await page.locator(`#${id}-rule-1-percentage`).fill('150');
    await expect(page.getByTestId(`${id}-problem`)).toHaveText(
      'Rule 1: Percentage: A whole number from 0 to 100.',
    );
    await expect(trigger).toBeDisabled();
    await page.locator(`#${id}-rule-1-percentage`).fill('');
    await trigger.click();
    await expect(page.getByTestId(`${id}-statement`)).toContainText('against version 0');
    await confirm(page, id, 'The change was proposed');
    expect(fs.commands()[0]?.body).toEqual({
      kind: 'change',
      rules: [{ target: { cohort: 'beta' }, enabled: true }],
      reason: 'Turn on for the beta cohort',
    });
    expect(fs.violations).toEqual([]);
  });

  test('the proposer may withdraw their own proposal; the server still refuses their approval', async ({
    page,
  }) => {
    expectConsoleErrors(REFUSED_STATUS);
    const fs = new FlagsStub();
    await enter(page, fs);
    await ready(page);
    const id = `change-${NEW_FLOW}`;
    await page.locator(`#${id}-rule-1-percentage`).fill('10');
    await review(page, id, 'Ten percent first');
    await confirm(page, id, 'The change was proposed');
    const rolloutId = openRollout(fs, NEW_FLOW)?.id ?? '';
    await review(page, `decline-${rolloutId}`, 'Wrong market');
    await expect(page.getByTestId(`decline-${rolloutId}-statement`)).toContainText(
      'This withdraws the change of EXAMPLE_NEW_FLOW. Nothing changes',
    );
    await expect(page.getByTestId(`decline-${rolloutId}-facts`)).not.toContainText(
      'sign-in from the last 15 minutes',
    );
    // the proposer was never offered an approval
    await expect(panel(page, `approve-${rolloutId}`)).toHaveCount(0);
    await confirm(page, `decline-${rolloutId}`, 'The proposal was withdrawn');
    expect(fs.rollouts[0]?.status).toBe('DECLINED');
    expect(fs.flag(NEW_FLOW)?.versions).toHaveLength(1);
    await expect(panel(page, id)).toBeVisible();
    expect(fs.violations).toEqual([]);
  });

  test('without a recent sign-in the sign-in opens in place, the rules and reason are kept, and the same request is sent after', async ({
    page,
  }) => {
    expectConsoleErrors(REFUSED_STATUS);
    const fs = new FlagsStub();
    fs.recentSignIn = false;
    await enter(page, fs);
    await ready(page);
    const id = `change-${NEW_FLOW}`;
    await page.locator(`#${id}-rule-1-market`).fill('denver');
    await review(page, id, 'Denver only');
    await panel(page, id)
      .getByRole('button', { name: /^Confirm: / })
      .click();
    await expect(page.getByLabel('Work email')).toBeVisible();
    expect(fs.commands()).toHaveLength(1);
    fs.recentSignIn = true;
    await signInWithEmailCode(page);
    await ready(page);
    await expect(page.locator(`#${id}-rule-1-market`)).toHaveValue('denver');
    await expect(page.locator(`#${id}-reason`)).toHaveValue('Denver only');
    await panel(page, id).getByRole('button', { name: 'Review and confirm' }).click();
    await confirm(page, id, 'The change was proposed');
    const [first, second] = fs.commands();
    expect(second?.key).toBe(first?.key);
    expect(second?.body).toEqual(first?.body);
    expect(fs.violations).toEqual([]);
  });

  test('a flag that changed on a slow connection, then with a failed read: read again is said only of a newer read', async ({
    page,
  }) => {
    expectConsoleErrors(REFUSED_STATUS);
    const fs = new FlagsStub();
    const answer = fs.handler;
    const stubs = await enter(page, fs);
    await ready(page);
    const id = `change-${NEW_FLOW}`;
    await page.locator(`#${id}-rule-1-enabled`).selectOption('off');
    await review(page, id, 'Pause staging');
    fs.applyBehind(NEW_FLOW, [
      { target: { environment: 'staging' }, enabled: true, percentage: 50 },
    ]);
    const letGo = await holdReads(page, '/manage/feature-flags');
    await panel(page, id)
      .getByRole('button', { name: /^Confirm: / })
      .click();
    const said = page.locator('[data-refusal="conflict"]');
    await expect(said).toContainText('The page is being read again.');
    await expect(said).not.toContainText(/read again just now|Check what you see/);
    stubs.handler = (request) =>
      request.method === 'GET' && request.path.endsWith('/manage/feature-flags')
        ? {
            status: 503,
            body: {
              error: { code: 'DATABASE_UNAVAILABLE', message: 'x', retryable: true, details: {} },
            },
          }
        : answer(request);
    letGo();
    await expect(said).toContainText('The page could not be read again just now. ');
    await expect(said).toContainText('Refresh before you act.');
    stubs.handler = answer;
    await page.getByRole('button', { name: 'Refresh the flags' }).click();
    await expect(said).toContainText(/was read again\. Check what you see/);
  });

  test('offline: no change control is offered; back online the flags are read again', async ({
    page,
    context,
  }) => {
    expectConsoleErrors(/ERR_INTERNET_DISCONNECTED/);
    const fs = new FlagsStub();
    await enter(page, fs);
    await ready(page);
    await expect(page.locator('[data-action]').first()).toBeVisible();
    await context.setOffline(true);
    await expect(page.getByTestId('offline')).toBeVisible();
    await expect(page.locator('[data-action]')).toHaveCount(0);
    await axe(page);
    const reads = fs.requests.filter((r) => r.method === 'GET').length;
    await context.setOffline(false);
    await expect(page.locator('[data-action]').first()).toBeVisible();
    await expect
      .poll(() => fs.requests.filter((r) => r.method === 'GET').length)
      .toBeGreaterThan(reads);
  });

  test('a reader of flags sees the rules and no command', async ({ page }) => {
    const fs = new FlagsStub();
    await enter(page, fs, FLAG_READER_ME);
    await ready(page);
    await expect(page.getByTestId(`${NEW_FLOW}-rules`)).toHaveText('On for environment staging');
    await expect(page.locator('[data-action]')).toHaveCount(0);
  });

  test("the server's second-person refusal is shown and nothing changes (review m-6)", async ({
    page,
  }) => {
    expectConsoleErrors(REFUSED_STATUS);
    const fs = new FlagsStub();
    const stubs = await enter(page, fs);
    await ready(page);
    const id = `change-${NEW_FLOW}`;
    await page.locator(`#${id}-rule-1-percentage`).fill('20');
    await review(page, id, 'Twenty percent');
    await confirm(page, id, 'The change was proposed');
    const rolloutId = openRollout(fs, NEW_FLOW)?.id ?? '';
    // the screen believes another person is signed in; the server knows it is the proposer
    stubs.me = flagsMe(ADMIN_B);
    await signOut(page);
    await page.goto('/manage/flags');
    await signInWithEmailCode(page);
    await ready(page);
    await review(page, `approve-${rolloutId}`, 'Looks fine');
    await panel(page, `approve-${rolloutId}`)
      .getByRole('button', { name: /^Confirm: / })
      .click();
    await expect(page.locator('[data-refusal="second_person"]')).toContainText(
      'A second person is required',
    );
    await expect(page.locator('[data-refusal="second_person"]')).not.toContainText('SERVER PROSE');
    expect(fs.flag(NEW_FLOW)?.versions).toHaveLength(1);
    expect(openRollout(fs, NEW_FLOW)?.status).toBe('PROPOSED');
    expect(fs.violations).toEqual([]);
  });

  test('a proposal whose flag moved since can only be declined; an untyped change form follows the new rules (review m-1, m-6)', async ({
    page,
  }) => {
    const fs = new FlagsStub();
    const stubs = await enter(page, fs);
    await ready(page);
    const id = `change-${NEW_FLOW}`;
    await page.locator(`#${id}-rule-1-market`).fill('austin');
    await review(page, id, 'Austin staging only');
    await confirm(page, id, 'The change was proposed');
    const rolloutId = openRollout(fs, NEW_FLOW)?.id ?? '';
    fs.applyBehind(NEW_FLOW, [{ target: { environment: 'dev' }, enabled: true }]);
    await switchPerson(page, fs, stubs, ADMIN_B);
    await expect(page.getByTestId(`${NEW_FLOW}-moved`)).toBeVisible();
    await expect(panel(page, `approve-${rolloutId}`)).toHaveCount(0);
    await review(page, `decline-${rolloutId}`, 'Overtaken');
    await confirm(page, `decline-${rolloutId}`, 'The proposal was declined');
    // nothing was typed in this session: the form starts from version 2's rules
    await expect(page.locator(`#${id}-rule-1-environment`)).toHaveValue('dev');
    await openAll(page);
    await expect(page.getByTestId(`${id}-unchanged`)).toBeVisible();
    await axe(page);
    expect(fs.violations).toEqual([]);
  });

  test('a person admitted to the shell without feature-flag.read sees the refusal and no read is sent', async ({
    page,
  }) => {
    const fs = new FlagsStub();
    await enter(page, fs, NO_FLAGS_ME);
    await expect(
      page.getByRole('heading', { name: 'You do not have access to this page' }),
    ).toBeVisible();
    await expect(page.getByRole('link', { name: 'Feature flags' })).toHaveCount(0);
    expect(fs.requests.filter((r) => r.path.startsWith(ROUTE))).toEqual([]);
  });

  for (const decision of ['approve', 'decline'] as const) {
    test(`${decision}: another proposal starts its own step, and the same one keeps it`, async ({
      page,
    }) => {
      const fs = new FlagsStub();
      const propose = (id: string, percentage: number): void => {
        for (const earlier of fs.rollouts) earlier.status = 'DECLINED';
        fs.rollouts.push({
          id,
          flag: NEW_FLOW,
          kind: 'change',
          expected_version: 1,
          rules: [{ target: { environment: 'staging' }, enabled: true, percentage }],
          restores_version: null,
          status: 'PROPOSED',
          proposed_by: ADMIN_B,
          proposed_at: '2026-11-28T09:00:00.000Z',
          decided_by: null,
          decided_at: null,
          applied_version: null,
          version: 1,
        });
      };
      const [first, second] = [
        '91000000-0000-4000-8000-000000000001',
        '91000000-0000-4000-8000-000000000002',
      ] as const;
      propose(first, 10);
      await enter(page, fs);
      await ready(page);
      const statement = await review(page, `${decision}-${first}`, 'Ten percent is fine');
      const reads = fs.requests.length;
      await comesBack(page);
      await expect.poll(() => fs.requests.length).toBeGreaterThan(reads);
      await quiet(page);
      await expect(statement).toBeVisible();
      await expect(page.locator(`#${decision}-${first}-reason`)).toHaveValue('Ten percent is fine');
      // away from the tab: it was withdrawn, and another change was proposed
      propose(second, 100);
      await comesBack(page);
      await expect(page.getByTestId(`${NEW_FLOW}-proposed`)).toContainText('100%');
      await openPanel(page, `${decision}-${second}`);
      await expect(page.getByTestId(`${decision}-${second}-statement`)).toHaveCount(0);
      await expect(page.locator(`#${decision}-${second}-reason`)).toHaveValue('');
      expect(fs.commands()).toEqual([]);
      expect(fs.violations).toEqual([]);
    });
  }

  test('an open step to roll back ends when another version is in force', async ({ page }) => {
    const fs = new FlagsStub();
    fs.applyBehind(NEW_FLOW, [
      { target: { environment: 'staging' }, enabled: true, percentage: 50 },
    ]);
    await enter(page, fs);
    await ready(page);
    const id = `rollback-${NEW_FLOW}`;
    const statement = await review(page, id, 'Errors went up');
    await expect(statement).toContainText('version 1');
    fs.applyBehind(NEW_FLOW, [
      { target: { environment: 'staging' }, enabled: true, percentage: 75 },
    ]);
    await comesBack(page);
    await expect(page.getByTestId(`${NEW_FLOW}-version`)).toContainText('3, since');
    await expect(statement).toHaveCount(0);
    await expect(page.locator(`#${id}-reason`)).toHaveValue('Errors went up');
    expect(fs.commands()).toEqual([]);
    expect(fs.violations).toEqual([]);
  });
});
