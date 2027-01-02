import { type Locator, type Page, expect } from '@playwright/test';

import {
  ADMIN_B,
  AGREEMENT,
  AI_ME,
  COST,
  AI_READER_ME,
  AiStub,
  FIRST_ROLLOUT,
  MODEL_1,
  NO_AI_ME,
  PROMPT_1,
  PROMPT_2,
  PROVIDER,
  RULE_1,
  RULE_2,
  SUM_1,
  aiMe,
  setKey,
} from '../ai-stub';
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
 * The AI versions screen in a real browser (FIX-MGMT-007 Part 1): the version set the server reports
 * for its environment, an unlisted id and no set at all (AC-1); a prompt change proposed by one
 * administrator and approved by another, and its rollback, end to end (AC-2, OD-W9-17); no control
 * for the provider, the model that runs or the switch-off (AC-3); axe in the ready, empty and
 * refused states (AC-4); a set that moved; registrations; the power-action refusal answered with the
 * sign-in in place; the gates. The API is a stateful, real-shaped stub that checks the bearer, the
 * `Idempotency-Key` and the closed body fields and applies the server's rules; each test asserts
 * what the server received. Rule R-1: stubs only.
 */

const REFUSED_STATUS = /Failed to load resource/;
const ROLLOUTS = '/api/v1/manage/ai-rollouts';
const VERSIONS = '/api/v1/manage/ai-versions';
const P1 = `diagnosis.analysis version 1 (checksum ${SUM_1.slice(0, 12)}…)`;
const P2 = 'diagnosis.analysis version 2 (checksum 222222222222…)';
const R1 = `diagnosis.safety version 1 (checksum ${SUM_1.slice(0, 12)}…)`;
const R2 = 'diagnosis.safety version 2 (checksum 222222222222…)';
const M1 = `${PROVIDER} / example-model, label 2026-10`;
const ACTIVE = { model_version_id: MODEL_1, prompt_version_id: PROMPT_1, rule_version_id: RULE_1 };

async function enter(page: Page, ai: AiStub, me: MeAnswer = AI_ME): Promise<Stubs> {
  const stubs = await stub(page, me);
  stubs.handler = ai.handler;
  await page.goto('/manage/ai');
  await signInWithEmailCode(page);
  return stubs;
}

const ready = async (page: Page): Promise<void> => {
  await expect(page.getByRole('heading', { level: 1, name: 'AI versions' })).toBeVisible();
  await expect(page.getByTestId('environment')).toHaveText('staging');
  await openAll(page);
};

/** Signs out and in again as another staff member (the stub's actor and the server's list). */
async function switchPerson(page: Page, ai: AiStub, stubs: Stubs, userId: string) {
  ai.actor = userId;
  stubs.me = aiMe(userId);
  await signOut(page);
  await page.goto('/manage/ai');
  await signInWithEmailCode(page);
  await ready(page);
}

const panel = (page: Page, id: string): Locator => page.locator(`[data-action="${id}"]`);

async function review(page: Page, id: string, reason: string): Promise<Locator> {
  await openPanel(page, id);
  await page.locator(`#${id}-reason`).fill(reason);
  await panel(page, id).getByRole('button', { name: 'Review and confirm' }).click();
  const statement = page.getByTestId(`${id}-statement`);
  await expect(statement).toBeVisible();
  return statement;
}

const press = (page: Page, id: string) =>
  panel(page, id)
    .getByRole('button', { name: /^Confirm: / })
    .click();

async function confirm(page: Page, id: string, outcome: string | RegExp): Promise<void> {
  await press(page, id);
  await expect(page.getByTestId('outcome')).toContainText(outcome);
}

/** Proposes the prompt change from version 1 to version 2. */
async function proposePrompt(page: Page, reason = 'Clearer wording for leaks'): Promise<void> {
  const id = 'propose-rollout';
  await page.locator(`#${id}-prompt`).selectOption(PROMPT_2);
  await page.locator(`#${id}-evidence`).fill('EVAL-42');
  await review(page, id, reason);
  await confirm(page, id, 'The change was proposed');
  // the read that follows a success has answered: the proposal is shown
  await expect(page.getByTestId('pending-set')).toBeVisible();
}

test.describe('the AI versions screen (FIX-MGMT-007)', () => {
  test('shows the version set the server reports for its environment; no provider, model or switch-off control exists (AC-1, AC-3); axe', async ({
    page,
  }) => {
    const ai = new AiStub();
    await enter(page, ai);
    await ready(page);
    await expect(page.getByTestId('active-set')).toContainText(M1);
    await expect(page.getByTestId('active-set')).toContainText(P1);
    await expect(page.getByTestId('active-set')).toContainText(R1);
    await expect(page.getByTestId('active-since')).toContainText('Evidence reference: EVAL-1.');
    await expect(page.getByText('the others are not visible from here')).toBeVisible();
    await expect(page.getByTestId('guard')).toContainText(
      'a person still reviews the result where review is required and the fixed safety rules still apply',
    );
    await expect(page.getByTestId('not-here')).toContainText('the server refuses a model switch');
    await expect(page.getByTestId('evidence-note')).toContainText(
      'each shown or withheld by the server, and nothing is worked out from them here',
    );
    // version 1 is the first set: nothing earlier to return to
    await expect(page.getByTestId('no-rollback')).toBeVisible();
    await expect(page.getByTestId('history').locator('tbody tr')).toHaveCount(1);

    // AC-3: every control of the screen, by id. None names a provider, a model to run or the switch-off
    const controls = await page
      .locator('main input, main select, main textarea')
      .evaluateAll((els) => els.map((el) => el.id));
    expect(controls).toEqual([
      'propose-rollout-prompt',
      'propose-rollout-rule',
      'propose-rollout-evidence',
      'propose-rollout-reason',
      'register-prompt-key',
      'register-prompt-number',
      'register-prompt-checksum',
      'register-prompt-reason',
      'register-rule-key',
      'register-rule-number',
      'register-rule-checksum',
      'register-rule-reason',
      'register-model-key',
      'register-model-label',
      'register-model-reason',
    ]);
    for (const label of await page.locator('main label').allTextContents()) {
      expect(label).not.toMatch(/provider|switch|enable|disable|turn o/i);
    }
    await expect(
      page.getByRole('button', { name: /provider|switch off|turn off|disable/i }),
    ).toHaveCount(0);
    await expect(page.locator('main')).not.toContainText('DIAGNOSIS_AI_PROVIDER');
    // the model is stated, not chosen
    await expect(page.getByTestId('propose-rollout-model')).toContainText(`Model: ${M1}. It stays`);
    await expect(page.getByTestId('register-model-provider')).toContainText(
      `Provider: ${PROVIDER}, the provider of the model that runs now. It is not chosen here.`,
    );
    await axe(page);
    expect(ai.commands()).toEqual([]);
    expect(ai.violations).toEqual([]);
  });

  test('a prompt change is proposed by one administrator, approved by another, and rolled back as a new rollout (AC-2)', async ({
    page,
  }) => {
    expectConsoleErrors(REFUSED_STATUS);
    const ai = new AiStub();
    const stubs = await enter(page, ai);
    await ready(page);
    const id = 'propose-rollout';
    const trigger = panel(page, id).getByRole('button', { name: 'Review and confirm' });
    await page.locator(`#${id}-reason`).fill('Clearer wording for leaks');
    // what runs now is not a proposal, and a reference with a space is not sent
    await expect(page.getByTestId(`${id}-problem`)).toContainText(
      'These are the versions running now',
    );
    await expect(trigger).toBeDisabled();
    await page.locator(`#${id}-prompt`).selectOption(PROMPT_2);
    await page.locator(`#${id}-evidence`).fill('see the doc');
    await expect(trigger).toBeDisabled();
    await page.locator(`#${id}-evidence`).fill('EVAL-42');
    await trigger.click();
    const statement = page.getByTestId(`${id}-statement`);
    await expect(statement).toContainText('Nothing changes when this is confirmed');
    await expect(statement).toContainText('another administrator, not the proposer, approves it');
    await expect(statement).toContainText('a rollout removes neither');
    await expect(page.getByTestId(`${id}-changes`).locator('li')).toHaveText([
      `Model stays: ${M1}.`,
      `Prompt changes: from ${P1} to ${P2}.`,
      `Safety and decision rules stays: ${R1}.`,
    ]);
    await expect(page.getByTestId(`${id}-evidence-stated`)).toContainText(
      'EVAL-42. It is recorded as typed; nothing checks',
    );
    await expect(page.getByTestId(`${id}-facts`)).toContainText('sign-in from the last 15 minutes');
    await axe(page);
    await confirm(page, id, 'The change was proposed');
    const [proposed] = ai.commands();
    expect(proposed?.path).toBe(ROLLOUTS);
    expect(proposed?.body).toEqual({
      kind: 'rollout',
      model_version_id: MODEL_1,
      prompt_version_id: PROMPT_2,
      rule_version_id: RULE_1,
      evidence_reference: 'EVAL-42',
      expected_active_rollout_id: FIRST_ROLLOUT,
      reason: 'Clearer wording for leaks',
    });
    // nothing changed yet, and the proposer is not offered an approval
    expect(ai.active()?.ai_rollout_id).toBe(FIRST_ROLLOUT);
    const rolloutId = ai.pending()?.ai_rollout_id ?? '';
    expect(rolloutId).not.toBe('');
    await expect(page.getByTestId('active-set')).toContainText(P1);
    await expect(page.getByTestId('pending-set')).toContainText(P2);
    await expect(page.getByTestId('pending-evidence')).toHaveText('EVAL-42');
    await expect(page.getByTestId('approve-not-offered')).toBeVisible();
    await expect(panel(page, `approve-${rolloutId}`)).toHaveCount(0);
    await expect(panel(page, `decline-${rolloutId}`)).toContainText('Withdraw this proposal');
    await expect(page.getByTestId('one-at-a-time')).toBeVisible();
    await expect(panel(page, id)).toHaveCount(0);
    await axe(page);

    // another administrator approves it
    await switchPerson(page, ai, stubs, ADMIN_B);
    const approve = await review(page, `approve-${rolloutId}`, 'Read EVAL-42, agreed');
    await expect(approve).toContainText('with you as the second person');
    await expect(approve).toContainText('Read it before you approve: nothing here checks it');
    await expect(
      page.getByTestId(`approve-${rolloutId}-changes`).locator('[data-change="changes"]'),
    ).toHaveText([`Prompt changes: from ${P1} to ${P2}.`]);
    await confirm(page, `approve-${rolloutId}`, 'The proposal was approved and applied');
    await expect(page.getByTestId('active-set')).toContainText(P2);
    expect(ai.active()?.ai_rollout_id).toBe(rolloutId);
    expect(ai.commands().at(-1)?.body).toEqual({
      expected_version: 1,
      reason: 'Read EVAL-42, agreed',
    });

    // the same administrator proposes the rollback; the first one approves it
    const back = await review(page, 'propose-rollback', 'Wrong answers for roof leaks');
    await expect(back).toContainText(
      'The earlier rollout is not edited: the rollback is a new record',
    );
    await expect(
      page.getByTestId('propose-rollback-changes').locator('[data-change="changes"]'),
    ).toHaveText([`Prompt changes: from ${P2} to ${P1}.`]);
    await confirm(page, 'propose-rollback', 'The rollback was proposed');
    expect(ai.commands().at(-1)?.body).toEqual({
      kind: 'rollback',
      rollback_to_rollout_id: FIRST_ROLLOUT,
      expected_active_rollout_id: rolloutId,
      reason: 'Wrong answers for roof leaks',
    });
    const rollbackId = ai.pending()?.ai_rollout_id ?? '';
    await expect(
      page.getByRole('heading', { name: 'A rollback waiting for a second person' }),
    ).toBeVisible();
    await switchPerson(page, ai, stubs, ME_ID);
    await review(page, `approve-${rollbackId}`, 'Agreed, return');
    await confirm(page, `approve-${rollbackId}`, 'The proposal was approved and applied');
    await expect(page.getByTestId('active-set')).toContainText(P1);
    // history is kept: the rollback is a third rollout, and the two before it are replaced
    expect(ai.rollouts.map((r) => [r.kind, r.status])).toEqual([
      ['ROLLOUT', 'SUPERSEDED'],
      ['ROLLOUT', 'SUPERSEDED'],
      ['ROLLBACK', 'ACTIVE'],
    ]);
    await expect(page.getByTestId('history').locator('tbody tr')).toHaveCount(3);
    await axe(page);
    expect(ai.violations).toEqual([]);
  });

  test("the proposer may withdraw; the server's second-person refusal is shown if an approval is forced", async ({
    page,
  }) => {
    expectConsoleErrors(REFUSED_STATUS);
    const ai = new AiStub();
    const stubs = await enter(page, ai);
    await ready(page);
    await proposePrompt(page);
    const rolloutId = ai.pending()?.ai_rollout_id ?? '';
    // the screen believes another person is signed in; the server knows it is the proposer
    stubs.me = aiMe(ADMIN_B);
    await signOut(page);
    await page.goto('/manage/ai');
    await signInWithEmailCode(page);
    await ready(page);
    await review(page, `approve-${rolloutId}`, 'Looks fine');
    await press(page, `approve-${rolloutId}`);
    const refusal = page.locator('[data-refusal="second_person"]');
    await expect(refusal).toContainText('A second person is required');
    await expect(refusal).not.toContainText('SERVER PROSE');
    expect(ai.active()?.ai_rollout_id).toBe(FIRST_ROLLOUT);
    expect(ai.pending()?.status).toBe('PROPOSED');

    // back as the proposer: a withdrawal, which is not a power action
    await switchPerson(page, ai, stubs, ME_ID);
    const withdraw = await review(page, `decline-${rolloutId}`, 'Wrong version picked');
    await expect(withdraw).toContainText('This withdraws the change. Nothing changes');
    await expect(page.getByTestId(`decline-${rolloutId}-facts`)).not.toContainText(
      'sign-in from the last 15 minutes',
    );
    await confirm(page, `decline-${rolloutId}`, 'The proposal was withdrawn');
    expect(ai.rollouts.at(-1)?.status).toBe('DECLINED');
    await expect(panel(page, 'propose-rollout')).toBeVisible();
    expect(ai.violations).toEqual([]);
  });

  test('a set that moved on a slow connection, then with a failed read: read again is said only of a newer read', async ({
    page,
  }) => {
    expectConsoleErrors(REFUSED_STATUS);
    const ai = new AiStub();
    const answer = ai.handler;
    const stubs = await enter(page, ai);
    await ready(page);
    const id = 'propose-rollout';
    await page.locator(`#${id}-prompt`).selectOption(PROMPT_2);
    await page.locator(`#${id}-evidence`).fill('EVAL-42');
    await review(page, id, 'Clearer wording');
    ai.applyBehind(PROMPT_1, RULE_2);
    const letGo = await holdReads(page, '/manage/ai-rollouts');
    await press(page, id);
    const said = page.locator('[data-refusal="stale"]');
    await expect(said).toContainText('The rollouts are being read again.');
    await expect(said).not.toContainText(/read again just now|runs now/);
    stubs.handler = (request) =>
      request.method === 'GET' && request.path.endsWith('/manage/ai-rollouts')
        ? {
            status: 503,
            body: {
              error: { code: 'DATABASE_UNAVAILABLE', message: 'x', retryable: true, details: {} },
            },
          }
        : answer(request);
    letGo();
    await expect(said).toContainText('The rollouts could not be read again just now. ');
    await expect(said).toContainText('Refresh before you act.');
    stubs.handler = answer;
    await page.getByRole('button', { name: 'Refresh the versions' }).click();
    await expect(said).toContainText(/were read again\. Nothing was changed: propose again/);
  });

  test('a set that moved since it was read is refused and read again; a proposal made against the old set can only be declined', async ({
    page,
  }) => {
    expectConsoleErrors(REFUSED_STATUS);
    const ai = new AiStub();
    const stubs = await enter(page, ai);
    await ready(page);
    const id = 'propose-rollout';
    await page.locator(`#${id}-prompt`).selectOption(PROMPT_2);
    await page.locator(`#${id}-evidence`).fill('EVAL-42');
    await review(page, id, 'Clearer wording');
    // two other administrators change the rules first
    ai.applyBehind(PROMPT_1, RULE_2);
    await press(page, id);
    const stale = page.locator('[data-refusal="stale"]');
    await expect(stale).toContainText('The versions running changed since this was read');
    await expect(stale).toHaveAttribute('role', 'alert');
    await expect(page.getByTestId('active-set')).toContainText(R2);
    expect(ai.pending()).toBeUndefined();

    // a proposal that was waiting when the set moved
    const second = new AiStub();
    stubs.handler = second.handler;
    await page.goto('/manage/ai');
    await ready(page);
    await proposePrompt(page);
    const rolloutId = second.pending()?.ai_rollout_id ?? '';
    second.applyBehind(PROMPT_1, RULE_2);
    second.actor = ADMIN_B;
    stubs.me = aiMe(ADMIN_B);
    await signOut(page);
    await page.goto('/manage/ai');
    await signInWithEmailCode(page);
    await ready(page);
    await expect(page.getByTestId('pending-stale')).toContainText('it can no longer be approved');
    await expect(panel(page, `approve-${rolloutId}`)).toHaveCount(0);
    await review(page, `decline-${rolloutId}`, 'Overtaken by the rule change');
    await confirm(page, `decline-${rolloutId}`, 'The proposal was declined');
    await axe(page);
    expect(second.violations).toEqual([]);
  });

  test('with no version set the screen says so and offers no proposal or model registration; axe (AC-1, AC-4)', async ({
    page,
  }) => {
    const ai = AiStub.empty();
    await enter(page, ai);
    await ready(page);
    await expect(page.getByTestId('no-active')).toContainText(
      'The first set includes a model, so it cannot be proposed here',
    );
    await expect(page.getByTestId('no-history')).toBeVisible();
    await expect(panel(page, 'propose-rollout')).toHaveCount(0);
    await expect(panel(page, 'propose-rollback')).toHaveCount(0);
    await expect(panel(page, 'register-model')).toHaveCount(0);
    await expect(page.getByTestId('no-model-registration')).toContainText(
      'the provider is never typed',
    );
    await expect(panel(page, 'register-prompt')).toBeVisible();
    await axe(page);
    expect(ai.violations).toEqual([]);
  });

  test('an id that is not among the registered versions read is shown as its short id and said to be so (AC-1)', async ({
    page,
  }) => {
    const ai = new AiStub();
    ai.unlisted.add(PROMPT_1);
    ai.more = true;
    await enter(page, ai);
    await ready(page);
    await expect(page.getByTestId('active-set')).toContainText(
      `version ${PROMPT_1.slice(0, 8)}… (not among the 100 newest registered, so only its id is known)`,
    );
    // what runs stays choosable, so a rule change alone can still be proposed
    await expect(page.locator('#propose-rollout-prompt')).toHaveValue(PROMPT_1);
    await page.locator('#propose-rollout-rule').selectOption(RULE_2);
    await page.locator('#propose-rollout-evidence').fill('EVAL-7');
    await review(page, 'propose-rollout', 'Stricter gas rule');
    await confirm(page, 'propose-rollout', 'The change was proposed');
    expect(ai.commands()[0]?.body).toMatchObject({
      prompt_version_id: PROMPT_1,
      rule_version_id: RULE_2,
    });
    await expect(page.getByTestId('history-more')).toContainText('Only the 50 newest rollouts');
    expect(ai.violations).toEqual([]);
  });

  test('registers a prompt and a model version; a repeat is said to be unchanged, a conflict is refused, and nothing that runs changes', async ({
    page,
  }) => {
    expectConsoleErrors(REFUSED_STATUS);
    const ai = new AiStub();
    await enter(page, ai);
    await ready(page);
    const id = 'register-prompt';
    const trigger = panel(page, id).getByRole('button', { name: 'Review and confirm' });
    await page.locator(`#${id}-key`).fill('diagnosis.analysis');
    await page.locator(`#${id}-number`).fill('3');
    await page.locator(`#${id}-checksum`).fill('not-a-checksum');
    await page.locator(`#${id}-reason`).fill('Wording reviewed in the repository');
    await expect(page.locator(`#${id}-checksum-problem`)).toContainText('SHA-256');
    await expect(page.locator(`#${id}-checksum`)).toHaveAttribute('aria-invalid', 'true');
    await expect(trigger).toBeDisabled();
    await page.locator(`#${id}-checksum`).fill('3'.repeat(64));
    await trigger.click();
    await expect(page.getByTestId(`${id}-statement`)).toContainText(
      'Registering changes nothing that runs',
    );
    await expect(page.getByTestId(`${id}-facts`)).toContainText('sign-in from the last 15 minutes');
    await confirm(page, id, 'The version was registered');
    expect(ai.commands()[0]?.path).toBe(`${VERSIONS}/prompts`);
    expect(ai.commands()[0]?.body).toEqual({
      prompt_key: 'diagnosis.analysis',
      version_number: 3,
      content_checksum: '3'.repeat(64),
      reason: 'Wording reviewed in the repository',
    });
    // it can now be chosen, and what runs did not move
    await expect(page.locator('#propose-rollout-prompt option')).toHaveCount(3);
    await expect(page.getByTestId('active-set')).toContainText(P1);

    // the same key and number with another checksum is refused
    await page.locator(`#${id}-key`).fill('diagnosis.analysis');
    await page.locator(`#${id}-number`).fill('3');
    await page.locator(`#${id}-checksum`).fill('4'.repeat(64));
    await review(page, id, 'Changed my mind');
    await press(page, id);
    await expect(page.locator('[data-refusal="version_record_conflict"]')).toContainText(
      'registered with another checksum',
    );
    await expect(page.locator(`#${id}-reason`)).toHaveValue('Changed my mind');

    // a model version: the provider is the one that runs, never typed
    const model = 'register-model';
    await page.locator(`#${model}-key`).fill('example-model');
    await page.locator(`#${model}-label`).fill('2026-12');
    const statement = await review(page, model, 'Next dated label');
    await expect(statement).toContainText(`of the provider ${PROVIDER}`);
    await expect(statement).toContainText('it does not switch the model');
    await confirm(page, model, 'The version was registered');
    expect(ai.commands().at(-1)?.path).toBe(`${VERSIONS}/models`);
    expect(ai.commands().at(-1)?.body).toEqual({
      provider_key: PROVIDER,
      model_key: 'example-model',
      version_label: '2026-12',
      reason: 'Next dated label',
    });
    expect(ai.active()?.model_version_id).toBe(MODEL_1);
    await expect(page.getByTestId('active-set')).toContainText(M1);
    expect(ai.violations).toEqual([]);
  });

  test('without a recent sign-in the sign-in opens in place, what was chosen is kept, and the same request is sent after', async ({
    page,
  }) => {
    expectConsoleErrors(REFUSED_STATUS);
    const ai = new AiStub();
    ai.recentSignIn = false;
    await enter(page, ai);
    await ready(page);
    const id = 'propose-rollout';
    await page.locator(`#${id}-rule`).selectOption(RULE_2);
    await page.locator(`#${id}-evidence`).fill('docs/evals/2026-12.md');
    await review(page, id, 'Stricter gas rule');
    await press(page, id);
    await expect(page.getByLabel('Work email')).toBeVisible();
    expect(ai.commands()).toHaveLength(1);
    ai.recentSignIn = true;
    await signInWithEmailCode(page);
    await ready(page);
    await expect(page.locator(`#${id}-rule`)).toHaveValue(RULE_2);
    await expect(page.locator(`#${id}-evidence`)).toHaveValue('docs/evals/2026-12.md');
    await expect(page.locator(`#${id}-reason`)).toHaveValue('Stricter gas rule');
    await panel(page, id).getByRole('button', { name: 'Review and confirm' }).click();
    await confirm(page, id, 'The change was proposed');
    const [first, second] = ai.commands();
    expect(second?.key).toBe(first?.key);
    expect(second?.body).toEqual(first?.body);
    expect(ai.violations).toEqual([]);
  });

  test('a reader sees the versions and no command; without ai-rollout.read the page is refused and no read is sent', async ({
    page,
  }) => {
    const ai = new AiStub();
    const stubs = await enter(page, ai, AI_READER_ME);
    await ready(page);
    await expect(page.getByTestId('active-set')).toContainText(P1);
    await expect(page.locator('[data-action]')).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'AI versions' })).toBeVisible();

    const refused = new AiStub();
    stubs.handler = refused.handler;
    stubs.me = NO_AI_ME;
    await signOut(page);
    await page.goto('/manage/ai');
    await signInWithEmailCode(page);
    await expect(
      page.getByRole('heading', { name: 'You do not have access to this page' }),
    ).toBeVisible();
    await expect(page.getByRole('link', { name: 'AI versions' })).toHaveCount(0);
    expect(refused.requests.filter((r) => r.path.startsWith('/api/v1/manage/ai-'))).toEqual([]);
  });
  test('as main composes it every evaluation figure is withheld and no number reaches the page; the figures are of the set that runs and of the proposal waiting (Part 2, AC-5); axe', async ({
    page,
  }) => {
    const ai = new AiStub();
    // the server holds counts; with no minimum group size composed it answers none of them
    // and a faulty server that sends a count with a withheld figure still puts no number on the page
    ai.leakWithheld = true;
    ai.evaluations.set(setKey(ACTIVE), {
      evaluations: 947,
      reviewed: 853,
      agreed: 761,
      technician: 673,
    });
    await enter(page, ai);
    await ready(page);
    const figures = page.getByTestId('active-agreement');
    await expect(figures.locator('caption')).toHaveText(
      'Evaluation figures of the versions running now',
    );
    await expect(figures.locator('tbody th')).toHaveText([
      'Evaluations recorded',
      'Agreed with the human review, of those a person reviewed',
      'Reached the technician stage (a count, not agreement)',
    ]);
    await expect(figures.locator('tbody td')).toHaveText(
      Array(3).fill('Withheld: no smallest group is set'),
    );
    await expect(page.getByTestId('active-agreement-minimum')).toHaveText(
      'Every figure is withheld: the server gave no smallest group that may be shown.',
    );
    const html = await page.locator('main').innerHTML();
    for (const held of ['947', '853', '761', '673']) expect(html).not.toContain(held);
    expect(ai.agreementReads).toEqual([ACTIVE]);
    await expect(page.getByTestId('pending-agreement')).toHaveCount(0);

    // a proposal: the approver sees the figures of the proposed set, which has never run
    await proposePrompt(page);
    await expect(page.getByTestId('pending-agreement').locator('caption')).toHaveText(
      'Evaluation figures of the proposed versions',
    );
    await expect(page.getByTestId('pending-agreement').locator('tbody td')).toHaveText(
      Array(3).fill('Withheld: no smallest group is set'),
    );
    expect(ai.agreementReads.at(-1)).toEqual({ ...ACTIVE, prompt_version_id: PROMPT_2 });
    await axe(page);
    expect(ai.violations).toEqual([]);
  });

  test('once a minimum is composed a figure is the counts the server sent, a small one stays withheld, and nothing is worked out (Part 2, AC-6)', async ({
    page,
  }) => {
    const ai = new AiStub();
    ai.minimumGroupSize = 5;
    ai.evaluations.set(setKey(ACTIVE), {
      evaluations: 41,
      reviewed: 37,
      agreed: 29,
      technician: 3,
    });
    await enter(page, ai);
    await ready(page);
    await expect(page.getByTestId('active-agreement').locator('tbody td')).toHaveText([
      '41',
      '29 of 37',
      'Withheld: too few to show',
    ]);
    await expect(page.getByTestId('active-agreement-minimum')).toContainText(
      'A figure is shown only when it is made of at least 5 distinct homes, and a figure that is shown is rounded down to a multiple of 5; for agreement that includes the number that did not agree.',
    );
    // 36 of 37 agreed leaves one who did not: the server withholds it, and so does the page
    ai.evaluations.set(setKey(ACTIVE), {
      evaluations: 41,
      reviewed: 37,
      agreed: 36,
      technician: 9,
    });
    await page.getByRole('button', { name: 'Refresh the versions' }).click();
    await expect(page.getByTestId('active-agreement').locator('tbody td')).toHaveText([
      '41',
      'Withheld: too few to show',
      '9',
    ]);
    // no percentage and no difference: 29 of 37 is 78 per cent, and 4 were not reviewed
    const text = await page.locator('section[aria-labelledby="ai-active"]').innerText();
    expect(text).not.toMatch(/%|per cent|78|\b4 (were|not)/);
    await axe(page);
    expect(ai.violations).toEqual([]);
  });

  test('evidence reads that are refused leave the versions and every command as they are, and say what could not be read (Part 2, AC-8)', async ({
    page,
  }) => {
    expectConsoleErrors(REFUSED_STATUS);
    const ai = new AiStub();
    ai.agreementAnswers.set(setKey(ACTIVE), {
      status: 403,
      body: {
        error: {
          code: 'AUTH_FORBIDDEN',
          message: 'SERVER PROSE THAT MUST NOT BE SHOWN',
          retryable: false,
          details: {},
        },
      },
    });
    ai.costAnswer = {
      status: 503,
      body: {
        error: {
          code: 'DATABASE_UNAVAILABLE',
          message: 'SERVER PROSE THAT MUST NOT BE SHOWN',
          retryable: true,
          details: {},
        },
      },
    };
    // the reports the development sink writes to the console (`consoleSink`)
    const reported: { name?: string; state?: string; correlationId?: string }[] = [];
    page.on('console', (message) => {
      if (!message.text().startsWith('[fixora report]')) return;
      void message
        .args()[1]
        ?.jsonValue()
        .then(
          (report: { name?: string }) => reported.push(report),
          () => undefined,
        );
    });
    await enter(page, ai);
    await ready(page);
    await expect(page.getByTestId('active-set')).toContainText(P1);
    // each unread read is reported once per read, with a closed state and its reference
    await expect
      .poll(() =>
        reported
          .filter((r) => r.name === 'ai_evidence_unread')
          .map((r) => r.state)
          .sort(),
      )
      .toEqual(['agreement:forbidden', 'cost:unavailable']);
    expect(reported.filter((r) => r.name === 'ai_load_failed')).toEqual([]);
    await expect(page.getByTestId('cost-unread')).toContainText(
      'The AI cost of this month could not be read. Nothing else on this page depends on it. Reference: ',
    );
    await expect(page.getByTestId('cost')).toHaveCount(0);
    await expect(page.getByTestId('active-agreement-unread')).toContainText(
      'The evaluation figures of this set could not be read. Nothing else on this page depends on them. Reference: ',
    );
    await expect(page.getByTestId('active-agreement')).toHaveCount(0);
    await expect(page.locator('main')).not.toContainText('SERVER PROSE');
    // the commands are still offered and still work
    await proposePrompt(page);
    await expect(page.getByTestId('pending-agreement')).toBeVisible();
    expect(ai.requests.filter((r) => r.path === AGREEMENT).length).toBeGreaterThan(1);
    expect(ai.requests.filter((r) => r.path === COST).length).toBeGreaterThan(1);
    await axe(page);
    expect(ai.violations).toEqual([]);
  });
  test("shows the month's recorded AI cost beside the monthly ceiling, as a statement with no control; a cost with unpriced answers is a floor and a reached ceiling is said (Part 2, AC-7); axe", async ({
    page,
  }) => {
    const ai = new AiStub();
    await enter(page, ai);
    await ready(page);
    const cost = page.getByTestId('cost');
    await expect(cost.locator('caption')).toHaveText(
      'Recorded in this environment for Dec 2026: from Dec 1, 2026 up to, not including, Jan 1, 2027 (UTC)',
    );
    await expect(cost.locator('tbody th')).toHaveText([
      'Recorded cost',
      'Of that, reading equipment labels',
      'Monthly ceiling',
      'Provider answers recorded',
      'Of those, with no price',
      'Label photos sent with no recorded answer, counted at the most each can cost',
      'Units the provider read',
      'Units the provider wrote',
    ]);
    await expect(cost.locator('tbody td')).toHaveText([
      '$12.345678',
      '$0.345678',
      '$50.00',
      '320',
      '0',
      '3',
      '812345',
      '94321',
    ]);
    await expect(page.getByTestId('cost-standing')).toContainText(
      'The ceiling is monitored and is never a hard stop: no analysis is refused for cost',
    );
    await expect(page.getByTestId('cost-floor')).toHaveCount(0);
    await expect(page.getByTestId('cost-reached')).toHaveCount(0);
    // a statement only: the section holds no control, and nothing says the cost is under the ceiling
    const section = page.locator('section[aria-labelledby="ai-cost"]');
    await expect(section.locator('input, select, textarea, button, a')).toHaveCount(0);
    expect(await section.innerText()).not.toMatch(/under|within|below|remaining|%/i);

    // over the ceiling, with answers that had no price
    ai.cost = { ...ai.cost, calls: 900, unpriced_calls: 2, cost_micro_usd: 50_000_001 };
    await page.getByRole('button', { name: 'Refresh the versions' }).click();
    await expect(cost.locator('[data-figure="cost"] td')).toHaveText('At least $50.000001');
    await expect(page.getByTestId('cost-reached')).toHaveText(
      'The recorded cost has reached the monthly ceiling.',
    );
    await expect(page.getByTestId('cost-floor')).toContainText(
      '2 recorded answers have no price, so their cost is unknown and is not in the figure',
    );
    // reaching the ceiling switches nothing off: the proposal form is still offered
    await expect(panel(page, 'propose-rollout')).toBeVisible();
    await axe(page);
    expect(ai.commands()).toEqual([]);
    expect(ai.violations).toEqual([]);
  });

  for (const decision of ['approve', 'decline'] as const) {
    test(`${decision}: another proposal starts its own step, and the same one keeps it`, async ({
      page,
    }) => {
      const ai = new AiStub();
      const propose = (id: string, prompt: string, rule: string): void => {
        const waiting = ai.pending();
        if (waiting !== undefined) waiting.status = 'DECLINED';
        ai.rollouts.push({
          ai_rollout_id: id,
          environment: 'staging',
          purpose: 'DIAGNOSIS',
          kind: 'ROLLOUT',
          status: 'PROPOSED',
          model_version_id: MODEL_1,
          prompt_version_id: prompt,
          rule_version_id: rule,
          base_rollout_id: ai.active()?.ai_rollout_id ?? null,
          rollback_of_rollout_id: null,
          evidence_reference: 'EVAL-42',
          proposed_by: ADMIN_B,
          proposed_at: '2026-11-28T09:00:00.000Z',
          decided_by: null,
          decided_at: null,
          superseded_at: null,
          version: 1,
        });
      };
      const [first, second] = [
        '92000000-0000-4000-8000-000000000001',
        '92000000-0000-4000-8000-000000000002',
      ] as const;
      propose(first, PROMPT_2, RULE_1);
      await enter(page, ai);
      await ready(page);
      const statement = await review(page, `${decision}-${first}`, 'Read the evidence');
      const reads = ai.requests.length;
      await comesBack(page);
      await expect.poll(() => ai.requests.length).toBeGreaterThan(reads);
      await quiet(page);
      await expect(statement).toBeVisible();
      await expect(page.locator(`#${decision}-${first}-reason`)).toHaveValue('Read the evidence');
      // away from the tab: it was withdrawn, and other versions were proposed
      propose(second, PROMPT_1, RULE_2);
      await comesBack(page);
      await expect(page.getByTestId('pending-set')).toContainText(R2);
      await openPanel(page, `${decision}-${second}`);
      await expect(page.getByTestId(`${decision}-${second}-statement`)).toHaveCount(0);
      await expect(page.locator(`#${decision}-${second}-reason`)).toHaveValue('');
      expect(ai.requests.filter((r) => r.method === 'POST')).toEqual([]);
      expect(ai.violations).toEqual([]);
    });
  }
});
