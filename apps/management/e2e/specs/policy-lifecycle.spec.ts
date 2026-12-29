import { type Locator, type Page, expect } from '@playwright/test';

import {
  axe,
  expectConsoleErrors,
  signInWithEmailCode,
  signOut,
  stub,
  test,
  openAll,
} from '../fixtures';
import { POLICY_ADMIN_ME, POLICY_LIFECYCLE_ME, PoliciesStub, V1_ID, VETO } from '../policies-stub';

/**
 * The policy lifecycle in a real browser (FIX-MGMT-005 D-9): a draft created, validated, refused to
 * its own author's approval outside Development, approved by a second staff member, activated (the
 * screen naming the version it replaces), and retired; each power action asking for a recent sign-in
 * in place; and the simulation of the version in force. The API is a stateful, real-shaped stub; the
 * second person is the stub's `actor`, switched with a fresh sign-in. Rule R-1: stubs only.
 */

const REFUSED_STATUS = /Failed to load resource/;
const at = (name: string): string => `/manage/policies/${encodeURIComponent(name)}`;

async function enter(page: Page, ps: PoliciesStub, me = POLICY_LIFECYCLE_ME) {
  const stubs = await stub(page, me);
  stubs.handler = ps.handler;
  await page.goto(at(VETO));
  await signInWithEmailCode(page);
  await ready(page);
}

async function ready(page: Page): Promise<void> {
  await expect(page.getByRole('heading', { level: 1, name: 'Deletion veto window' })).toBeVisible();
  await expect(page.locator('.page-head code')).toHaveText(VETO);
  await expect(page.getByRole('heading', { level: 2, name: 'Versions' })).toBeVisible();
  await openAll(page);
}

/** Signs out and in again as another staff member (the stub's actor). */
async function switchPerson(page: Page, ps: PoliciesStub, actor: string): Promise<void> {
  ps.actor = actor;
  await signOut(page);
  await page.goto(at(VETO));
  await signInWithEmailCode(page);
  await ready(page);
}

const panel = (page: Page, id: string): Locator => page.locator(`[data-action="${id}"]`);
const lifecyclePosts = (ps: PoliciesStub) =>
  ps.requests.filter(
    (r) => r.method === 'POST' && r.path.startsWith('/api/v1/manage/policy-versions/'),
  );

async function act(page: Page, id: string, reason?: string): Promise<Locator> {
  await openAll(page);
  if (reason !== undefined) await page.locator(`#${id}-reason-input`).fill(reason);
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

const state = (page: Page, label: string): Locator =>
  page.locator(`[data-version="${label}"]`).getByTestId('version-state');

async function createDraft(page: Page): Promise<string> {
  await page.getByLabel('Value of veto window, in hours').fill('48');
  await panel(page, 'create-version').getByRole('button', { name: 'Review and confirm' }).click();
  await confirm(page, 'create-version');
  await expect(state(page, 'v2')).toHaveText('Draft');
  return 'v2';
}

const idOf = (ps: PoliciesStub, label: string): string =>
  ps.policy(VETO)?.versions.find((v) => v.policy_version === label)?.policy_version_id ?? '';

/** A second active version from `start`, activated then, which closed v1 at that moment. */
function addSecond(ps: PoliciesStub, start: string) {
  const v1 = ps.policy(VETO)?.versions[0];
  if (v1 === undefined) throw new Error('fixture');
  v1.effective_to = start;
  const v2 = {
    ...v1,
    policy_version_id: '60000000-0000-4000-8000-000000000051',
    policy_version: 'v2',
    effective_from: start,
    effective_to: null as string | null,
    activated_at: start as string | null,
    state_changed_at: start,
  };
  ps.policy(VETO)?.versions.push(v2);
  return v2;
}

test.describe('the policy lifecycle (FIX-MGMT-005)', () => {
  test('two staff members run a version from draft to active and retire its predecessor; the author may not approve (AC-1, AC-3); axe', async ({
    page,
  }) => {
    expectConsoleErrors(REFUSED_STATUS);
    const ps = new PoliciesStub();
    await enter(page, ps);
    await createDraft(page);
    const v2 = idOf(ps, 'v2');

    // validate: no reason, not a power action
    const validate = await act(page, `validate-${v2}`);
    await expect(validate).toContainText('content is fixed');
    await expect(
      page.getByTestId(`validate-${v2}-facts`).locator('[data-fact="no-reason"]'),
    ).toBeVisible();
    await expect(
      page.getByTestId(`validate-${v2}-facts`).locator('[data-fact="power"]'),
    ).toHaveCount(0);
    await confirm(page, `validate-${v2}`);
    await expect(page.getByTestId('outcome')).toContainText('The version was validated');
    await expect(state(page, 'v2')).toHaveText('Validated');

    // the author's own approval: refused in Staging, and the screen says why
    const approve = await act(page, `approve-${v2}`, 'Reviewed with the owner');
    await expect(approve).toContainText('approved by an administrator other than its author');
    await confirm(page, `approve-${v2}`);
    const refusal = page.locator('[data-refusal="separation_required"]');
    await expect(refusal).toBeVisible();
    await expect(refusal).toContainText('You created this version');
    await expect(refusal).not.toContainText('SERVER PROSE');
    await expect(state(page, 'v2')).toHaveText('Validated');
    await axe(page);

    // a second staff member approves and activates
    await switchPerson(page, ps, 'admin-b');
    await act(page, `approve-${v2}`, 'Second review done');
    await confirm(page, `approve-${v2}`);
    await expect(page.getByTestId('outcome')).toContainText('The version was approved');
    await expect(state(page, 'v2')).toHaveText('Approved');

    const activate = await act(page, `activate-${v2}`, 'Go live');
    await expect(page.getByTestId(`activate-${v2}-scope`)).toHaveText('Global (everywhere)');
    await expect(page.getByTestId(`activate-${v2}-from`)).toHaveText('the moment you confirm');
    await expect(page.getByTestId(`activate-${v2}-replaces`)).toContainText(
      'v1, active at the same scope, stops applying',
    );
    await expect(activate).toContainText('Go live');
    await confirm(page, `activate-${v2}`);
    await expect(page.getByTestId('outcome')).toContainText('The version was activated');
    await expect(state(page, 'v2')).toHaveText('Active');
    expect(ps.policy(VETO)?.versions[0]?.effective_to).not.toBeNull();

    // the closed predecessor no longer reads as active, and its step is folded with the ended ones
    await expect(state(page, 'v1')).toHaveText('Ended');
    await expect(page.getByTestId('ended-versions').locator('[data-lifecycle="v1"] h3')).toHaveText(
      'v1 (Ended)',
    );
    await expect(page.getByTestId('ended-versions').locator('[data-lifecycle]')).toHaveCount(1);

    // retire the closed predecessor, stating what stops applying
    const retire = await act(page, `retire-${V1_ID}`, 'Replaced by v2');
    // v1's period was ended by the activation: retiring it changes nothing in force
    await expect(page.getByTestId(`retire-${V1_ID}-stops`)).toContainText(
      'already applies nowhere',
    );
    await expect(retire).toContainText('Replaced by v2');
    await confirm(page, `retire-${V1_ID}`);
    await expect(page.getByTestId('outcome')).toContainText('The version was retired');
    await expect(state(page, 'v1')).toHaveText('Retired');

    const sent = lifecyclePosts(ps).map((r) => [r.path.split('/').pop(), r.body]);
    expect(sent).toEqual([
      ['validate', { expected_version: 1 }],
      ['approve', { expected_version: 2, reason: 'Reviewed with the owner' }],
      ['approve', { expected_version: 2, reason: 'Second review done' }],
      ['activate', { expected_version: 3, reason: 'Go live' }],
      ['retire', { expected_version: 5, reason: 'Replaced by v2' }],
    ]);
    for (const r of lifecyclePosts(ps)) expect(r.key).toMatch(/^[0-9a-f-]{36}$/);
    expect(ps.violations).toEqual([]);
  });

  test('in Development the sole administrator may approve their own version with the reason recorded', async ({
    page,
  }) => {
    const ps = new PoliciesStub();
    ps.environment = 'development';
    await enter(page, ps);
    await createDraft(page);
    const v2 = idOf(ps, 'v2');
    await act(page, `validate-${v2}`);
    await confirm(page, `validate-${v2}`);
    await expect(state(page, 'v2')).toHaveText('Validated');
    await act(page, `approve-${v2}`, 'Sole administrator in Development');
    await confirm(page, `approve-${v2}`);
    await expect(state(page, 'v2')).toHaveText('Approved');
    expect(ps.violations).toEqual([]);
  });

  test('a power action without a recent sign-in opens the sign-in in place, keeps the reason, and sends the same request after (AC-2; retire here, approve in lifecycle-api.test.ts)', async ({
    page,
  }) => {
    expectConsoleErrors(REFUSED_STATUS);
    const ps = new PoliciesStub();
    await enter(page, ps);
    ps.recentSignIn = false;
    const statement = await act(page, `retire-${V1_ID}`, 'End of trial');
    // v1 is in force: retiring it stops its values, and with no other version the policy fails closed
    await expect(statement).toContainText('fails closed');
    // the shared confirmation (FIX-MGMT-014 D-1): the reason recorded and the sign-in rule
    const facts = page.getByTestId(`retire-${V1_ID}-facts`);
    await expect(facts.getByTestId(`retire-${V1_ID}-facts-reason`)).toHaveText('End of trial');
    await expect(facts.locator('[data-fact="power"]')).toContainText('sign-in from the last 15');
    await confirm(page, `retire-${V1_ID}`);
    await expect(page.getByLabel('Work email')).toBeVisible();
    ps.recentSignIn = true;
    await signInWithEmailCode(page);
    await ready(page);
    await expect(page.locator(`#retire-${V1_ID}-reason-input`)).toHaveValue('End of trial');
    await act(page, `retire-${V1_ID}`);
    await confirm(page, `retire-${V1_ID}`);
    await expect(page.getByTestId('outcome')).toContainText('The version was retired');
    const [first, second] = lifecyclePosts(ps);
    expect(second?.body).toEqual(first?.body);
    expect(second?.key).toBe(first?.key);
    expect(ps.violations).toEqual([]);
  });

  test('the step of a version that has ended stays in view after the sign-in in place', async ({
    page,
  }) => {
    expectConsoleErrors(REFUSED_STATUS);
    const ps = new PoliciesStub();
    addSecond(ps, '2026-12-01T00:00:00.000Z');
    await enter(page, ps);
    ps.recentSignIn = false;
    await act(page, `retire-${V1_ID}`, 'Replaced by v2');
    await expect(page.getByTestId(`retire-${V1_ID}-stops`)).toContainText(
      'already applies nowhere',
    );
    await confirm(page, `retire-${V1_ID}`);
    await expect(page.getByLabel('Work email')).toBeVisible();
    ps.recentSignIn = true;
    await signInWithEmailCode(page);
    // nothing is opened by the test from here on: the person must not have to look for their step
    const reason = page.locator(`#retire-${V1_ID}-reason-input`);
    await expect(reason).toBeVisible();
    await expect(reason).toHaveValue('Replaced by v2');
  });

  test('a version replaced before it began never applied, and its step says so', async ({
    page,
  }) => {
    const ps = new PoliciesStub();
    const start = '2099-01-01T00:00:00.000Z';
    const v2 = addSecond(ps, start);
    v2.effective_to = start;
    await enter(page, ps);
    await expect(state(page, 'v2')).toHaveText('Never applied');
    await expect(page.getByTestId('ended-versions').locator('[data-lifecycle="v2"] h3')).toHaveText(
      'v2 (Never applied)',
    );
    await act(page, `retire-${v2.policy_version_id}`, 'Not needed');
    await expect(page.getByTestId(`retire-${v2.policy_version_id}-stops`)).toContainText(
      'it never applies, so nothing in force changes',
    );
  });

  test('a device clock behind the server: the state, the heading and the confirmation agree that a version just activated applies', async ({
    page,
  }) => {
    const ps = new PoliciesStub();
    // what the server recorded a moment ago is still ahead of this device's clock
    const recorded = new Date(Date.now() + 10 * 60_000).toISOString();
    const v2 = addSecond(ps, recorded);
    await enter(page, ps);
    await expect(state(page, 'v2')).toHaveText('Active');
    await expect(state(page, 'v1')).toHaveText('Ended');
    await expect(page.locator('[data-lifecycle="v2"] h3')).toHaveText('v2 (Active)');
    await act(page, `retire-${v2.policy_version_id}`, 'Wrong value');
    const stops = page.getByTestId(`retire-${v2.policy_version_id}-stops`);
    await expect(stops).toContainText('stops applying');
    await expect(stops).not.toContainText('has not begun');
  });

  test('a page left open tells the versions right when one ends and the next begins, without asking the server again', async ({
    page,
  }) => {
    const ps = new PoliciesStub();
    await page.clock.install();
    const start = new Date(Date.now() + 10 * 60_000).toISOString();
    const v2 = addSecond(ps, start);
    v2.activated_at = v2.state_changed_at = '2026-11-20T11:00:00.000Z';
    await enter(page, ps);
    await expect(state(page, 'v1')).toHaveText('Active');
    await expect(state(page, 'v2')).toHaveText('Starts later');
    await act(page, `retire-${V1_ID}`, 'Still being written');
    const reads = ps.requestsTo(/^GET .*\/versions$/).length;
    await page.clock.fastForward('10:05');
    await expect(state(page, 'v1')).toHaveText('Ended');
    await expect(state(page, 'v2')).toHaveText('Active');
    // the step in use says so where it is, and does not move away
    await expect(page.locator('[data-lifecycle="v1"] h3')).toHaveText('v1 (Ended)');
    await expect(page.getByTestId(`retire-${V1_ID}-stops`)).toContainText(
      'already applies nowhere',
    );
    await expect(page.getByTestId('ended-versions')).toHaveCount(0);
    expect(ps.requestsTo(/^GET .*\/versions$/).length).toBe(reads);
  });

  test('a version that ends while its reason is being typed stays in view when the versions are read again, also beside an older ended one', async ({
    page,
  }) => {
    const ps = new PoliciesStub();
    await page.clock.install();
    const v2 = addSecond(ps, new Date(Date.now() + 10 * 60_000).toISOString());
    v2.activated_at = v2.state_changed_at = '2026-11-20T11:00:00.000Z';
    const v1 = ps.policy(VETO)?.versions[0];
    if (v1 === undefined) throw new Error('fixture');
    ps.policy(VETO)?.versions.unshift({
      ...v1,
      policy_version_id: '60000000-0000-4000-8000-000000000052',
      policy_version: 'v0',
      effective_from: '2026-11-01T10:00:00.000Z',
      effective_to: v1.effective_from,
    });
    await enter(page, ps);
    // the person has the older one closed and works on v1, which applies now
    const past = page.getByTestId('ended-versions');
    await past.locator('summary').first().click();
    await expect(past).not.toHaveAttribute('open');
    const reason = page.locator(`#retire-${V1_ID}-reason-input`);
    await reason.fill('Being written');
    await page.clock.fastForward('10:05');
    await expect(page.locator('[data-lifecycle="v1"] h3')).toHaveText('v1 (Ended)');
    // they leave the tab and return: the versions are read again and v1 joins the older one
    const reads = ps.requestsTo(/^GET .*\/versions$/).length;
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect.poll(() => ps.requestsTo(/^GET .*\/versions$/).length).toBeGreaterThan(reads);
    await expect(past.locator('[data-lifecycle="v1"] h3')).toHaveCount(1);
    await expect(reason).toBeVisible();
    await expect(reason).toHaveValue('Being written');
    // the person may still close it
    await past.locator('summary').first().click();
    await expect(past).not.toHaveAttribute('open');
  });

  test('a stored start in the past is stated before activation and nothing is sent; a stale version is read again', async ({
    page,
  }) => {
    expectConsoleErrors(REFUSED_STATUS);
    const ps = new PoliciesStub();
    const v1 = ps.policy(VETO)?.versions[0];
    if (v1 === undefined) throw new Error('fixture');
    ps.policy(VETO)?.versions.push({
      ...v1,
      policy_version_id: '60000000-0000-4000-8000-000000000050',
      policy_version: 'v2',
      state: 'APPROVED',
      version: 3,
      effective_from: '2020-01-01T00:00:00.000Z',
      activated_at: null,
    });
    await enter(page, ps);
    const id = 'activate-60000000-0000-4000-8000-000000000050';
    await expect(page.getByTestId(`${id}-blocked`)).toContainText('never back-dated');
    // nothing typed can help here, so the panel never asks for it, before or after the reason
    await expect(page.getByTestId(`${id}-incomplete`)).toHaveCount(0);
    await page.locator(`#${id}-reason-input`).fill('Go');
    await expect(
      panel(page, id).getByRole('button', { name: 'Review and confirm' }),
    ).toBeDisabled();
    await expect(page.getByTestId(`${id}-incomplete`)).toHaveCount(0);

    // another person moved v1 on: the refusal reads the versions again
    const reads = ps.requestsTo(/^GET .*\/versions$/).length;
    ps.failNext = {
      status: 409,
      body: {
        error: {
          code: 'POLICY_VERSION_TRANSITION_INVALID',
          message: 'SERVER PROSE',
          retryable: false,
          details: { from: 'RETIRED', operation: 'retire' },
        },
      },
    };
    await act(page, `retire-${V1_ID}`, 'Done');
    await confirm(page, `retire-${V1_ID}`);
    await expect(page.locator('[data-refusal="transition_invalid"]')).toContainText(
      'Only an active version can be retired.',
    );
    await expect.poll(() => ps.requestsTo(/^GET .*\/versions$/).length).toBeGreaterThan(reads);
    expect(lifecyclePosts(ps).filter((r) => r.path.endsWith('/activate'))).toEqual([]);
  });

  test('simulates the version in force, recording nothing; a bad context is refused at the server', async ({
    page,
  }) => {
    expectConsoleErrors(REFUSED_STATUS);
    const ps = new PoliciesStub();
    await enter(page, ps);
    const preview = page.getByTestId('preview');
    await expect(page.getByTestId('preview-scope-note')).toContainText('cannot evaluate a draft');
    await preview.getByLabel('Subject type (for example property)').fill('deletion_intent');
    await preview.getByLabel('Subject identifier').fill('80000000-0000-4000-8000-000000000001');
    await preview.getByLabel('State code (optional)').fill('US-TX');
    await expect(preview.getByText('Give every level above the deepest one')).toBeVisible();
    await expect(preview.getByRole('button', { name: 'Simulate' })).toBeDisabled();
    await preview.getByLabel('Country code (optional)').fill('US');
    await preview
      .getByLabel('Context the policy reads (a JSON object)')
      .fill('{"subjectKind":"deletion-intent"}');
    await preview.getByRole('button', { name: 'Simulate' }).click();
    await expect(page.getByTestId('preview-answer')).toContainText('v1: Allowed');
    await expect(page.getByTestId('preview-answer')).toContainText('Nothing was recorded.');
    const [sent] = ps.requestsTo(/^POST .*\/preview$/);
    expect(sent?.body).toEqual({
      subject_type: 'deletion_intent',
      subject_id: '80000000-0000-4000-8000-000000000001',
      scope: { country: 'US', state: 'US-TX' },
      context: { subjectKind: 'deletion-intent' },
    });
    expect(sent?.key).toBeUndefined();

    ps.failNext = {
      status: 422,
      body: {
        error: {
          code: 'POLICY_CONTEXT_INVALID',
          message: 'SERVER PROSE',
          retryable: false,
          details: { violation: 'missing-property' },
        },
      },
    };
    await preview.getByRole('button', { name: 'Simulate' }).click();
    await expect(page.locator('[data-refusal="context_invalid"]')).toContainText(
      'The context lacks a property the policy needs.',
    );
    expect(ps.violations).toEqual([]);
  });

  test('a person without the lifecycle permissions sees no step and no simulation', async ({
    page,
  }) => {
    const ps = new PoliciesStub();
    await enter(page, ps, POLICY_ADMIN_ME);
    await expect(page.getByTestId('lifecycle')).toHaveCount(0);
    await expect(page.getByTestId('preview')).toHaveCount(0);
  });

  test('offline: no step or simulation is offered', async ({ page, context }) => {
    // the browser's own report of a request it could not send while offline
    expectConsoleErrors(/ERR_INTERNET_DISCONNECTED/);
    const ps = new PoliciesStub();
    await enter(page, ps);
    await expect(page.getByTestId('lifecycle')).toBeVisible();
    await context.setOffline(true);
    await expect(page.getByTestId('offline')).toBeVisible();
    await expect(page.getByTestId('lifecycle')).toHaveCount(0);
    await expect(page.getByTestId('preview')).toHaveCount(0);
    await context.setOffline(false);
    await expect(page.getByTestId('lifecycle')).toBeVisible();
  });
});
