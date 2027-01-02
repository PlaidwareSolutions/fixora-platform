import AxeBuilder from '@axe-core/playwright';
import { type Page, expect } from '@playwright/test';

import { AGENT_ID, CASE_AGENT_ME, CASE_ID, CaseStub } from '../case-stub';
import { expectConsoleErrors, signInWithEmailCode, stub, test } from '../fixtures';

/**
 * Manual actions in the case workspace (FIX-OPSW-011 D-1 to D-7): propose on the case's own subject
 * with a reason from the owning list, authorize, execute, and each outcome; the client only calls
 * the Operations routes (the stub records any other call as a violation). Rule R-1: stubs only.
 */

const REFUSED_STATUS = /Failed to load resource/;
const SUBJECT = '00000301-0000-4000-8000-000000000000';

async function enter(page: Page, cs: CaseStub): Promise<void> {
  const stubs = await stub(page, CASE_AGENT_ME);
  stubs.handler = cs.handler;
  await page.goto(`/ops/cases/${CASE_ID}`);
  await signInWithEmailCode(page);
  await expect(page.locator('[data-section="manual-actions"]')).toBeVisible();
}

const panel = (page: Page, id: string) => page.locator(`[data-action="${id}"]`);
const actionPanel = (page: Page, step: string) => page.locator(`[data-action^="${step}-"]`);
const posts = (cs: CaseStub) => cs.requests.filter((r) => r.method === 'POST');
const actionState = (page: Page) =>
  page.locator('[data-manual-action]').getByTestId('action-state');

async function propose(page: Page): Promise<void> {
  await panel(page, 'propose').getByLabel('Reason').selectOption('CUSTOMER_REQUEST');
  await panel(page, 'propose').getByRole('button', { name: 'Review and confirm' }).click();
  await expect(page.getByTestId('propose-statement')).toContainText(
    `Propose "Take over dispatch" on Service request ${SUBJECT.slice(0, 8)}`,
  );
  await panel(page, 'propose')
    .getByRole('button', { name: 'Confirm: Propose a manual action' })
    .click();
  await expect(actionState(page)).toHaveText('Proposed: waiting to be authorized.');
}

async function confirmStep(page: Page, step: string): Promise<void> {
  await actionPanel(page, step).getByRole('button', { name: 'Review and confirm' }).click();
  await actionPanel(page, step)
    .getByRole('button', { name: /^Confirm: / })
    .click();
}

test('propose, authorize and execute: each step confirmed by the server, the owning call made by it', async ({
  page,
}) => {
  const cs = new CaseStub();
  cs.executionOutcome = null;
  await enter(page, cs);
  // only the kinds for the case's subject, and no rejection-path confirm (G-OPSW-011-1)
  await expect(panel(page, 'propose').getByLabel('Kind').locator('option')).toHaveText([
    'Take over dispatch',
    'Assign a technician',
  ]);
  await expect(
    panel(page, 'propose').getByRole('button', { name: 'Review and confirm' }),
  ).toBeDisabled();
  await propose(page);
  await confirmStep(page, 'authorize');
  await expect(actionState(page)).toHaveText('Authorized: waiting to be executed.');
  await confirmStep(page, 'execute');
  // the answer is not known yet: never a success
  await expect(actionState(page)).toContainText('the answer of the owning domain is not known');
  await expect(page.locator('[data-manual-action]')).not.toContainText('Succeeded');
  await expect(actionPanel(page, 'execute')).toHaveCount(0);
  await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze()
    .then((r) => {
      expect(r.violations.map((v) => v.id)).toEqual([]);
    });

  cs.executionOutcome = { state: 'SUCCEEDED', code: 'APPLIED' };
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(actionState(page)).toHaveText('Succeeded: the owning domain applied it.');

  const [proposed, authorized, executed] = posts(cs);
  expect(proposed?.path).toBe(`/api/v1/manage/ops/cases/${CASE_ID}/manual-actions`);
  expect(proposed?.body).toEqual({
    action_kind: 'DISPATCH_TAKEOVER',
    target_type: 'SERVICE_REQUEST',
    target_id: SUBJECT,
    reason_code: 'CUSTOMER_REQUEST',
    expected_version: 1,
  });
  expect(authorized?.body).toEqual({ expected_version: 1 });
  expect(executed?.body).toEqual({ expected_version: 2 });
  // every write went to an Operations route; no owning-domain command was called by the client
  expect(posts(cs).every((r) => r.path.startsWith('/api/v1/manage/ops/'))).toBe(true);
  expect(cs.violations).toEqual([]);
});

test('a rejected and a failed execution each say so, with no retry offered', async ({ page }) => {
  for (const outcome of [
    { state: 'REJECTED', code: 'FULFILLMENT_INVALID_STATE_TRANSITION', text: 'Rejected by' },
    { state: 'FAILED', code: 'PORT_FAILED', text: 'Failed:' },
  ] as const) {
    const cs = new CaseStub();
    cs.executionOutcome = { state: outcome.state, code: outcome.code };
    await enter(page, cs);
    await propose(page);
    await confirmStep(page, 'authorize');
    await confirmStep(page, 'execute');
    await expect(actionState(page)).toContainText(outcome.text);
    await expect(page.locator('[data-manual-action]')).toContainText(outcome.code);
    await expect(actionPanel(page, 'execute')).toHaveCount(0);
    await expect(actionPanel(page, 'authorize')).toHaveCount(0);
    expect(cs.violations).toEqual([]);
  }
});

test('the server’s second-person refusal and the power action’s sign-in are shown', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const cs = new CaseStub();
  cs.secondPersonRequired = true;
  await enter(page, cs);
  await propose(page);
  await confirmStep(page, 'authorize');
  await expect(page.locator('[data-refusal="second_person"]')).toBeVisible();
  await expect(page.locator('body')).not.toContainText('SERVER PROSE');
  expect(cs.actions[0]?.state).toBe('PROPOSED');
  expect(cs.actions[0]?.proposed_by_user_id).toBe(AGENT_ID);

  // another staff member authorizes it; the agent's screen reads it again
  const proposed = cs.actions[0];
  if (proposed === undefined) throw new Error('no action');
  proposed.state = 'AUTHORIZED';
  proposed.authorized_by_user_id = '22222222-2222-4222-8222-222222222222';
  proposed.authorized_at = '2026-12-01T10:30:00.000Z';
  proposed.version += 1;
  cs.signInStale = true;
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(actionState(page)).toHaveText('Authorized: waiting to be executed.');
  await confirmStep(page, 'execute');
  // the gate asks for a fresh sign-in in place; nothing was executed
  await expect(page.getByRole('heading', { name: /sign in/i }).first()).toBeVisible();
  expect(cs.actions[0]?.state).toBe('AUTHORIZED');
  expect(cs.violations).toEqual([]);
});

test('a credential reject records the credential and its version, shown at every later step', async ({
  page,
}) => {
  const CREDENTIAL = '00000c01-0000-4000-8000-000000000000';
  const cs = new CaseStub();
  cs.caseKind = 'CREDENTIAL';
  cs.subjectType = 'TECHNICIAN';
  await enter(page, cs);
  const form = panel(page, 'propose');
  // the verify has no closed reason list (G-OPS-006-3): only the reject is offered
  await expect(form.getByLabel('Kind').locator('option')).toHaveText(['Reject a credential']);
  const review = form.getByRole('button', { name: 'Review and confirm' });
  await form.getByLabel('Reason').selectOption('DOCUMENT_EXPIRED');
  await expect(review).toBeDisabled();
  // nothing typed is corrected: a malformed identifier or version is never sent
  await form.getByLabel('Credential reference').fill('not-an-id');
  await form.getByLabel('Credential version').fill('3');
  await expect(review).toBeDisabled();
  await expect(form.getByText('This is not a full reference.')).toBeVisible();
  await form.getByLabel('Credential reference').fill(CREDENTIAL);
  await form.getByLabel('Credential version').fill('0');
  await expect(review).toBeDisabled();
  await expect(form.getByText('A whole number, 1 or more.')).toBeVisible();
  await form.getByLabel('Credential version').fill('3');
  await review.click();
  await expect(page.getByTestId('propose-statement')).toContainText(
    `Propose "Reject a credential" on Credential ${CREDENTIAL}, with the reason “Document expired”. Recorded with it: Credential version: 3.`,
  );
  await form.getByRole('button', { name: 'Confirm: Propose a manual action' }).click();
  await expect(actionState(page)).toHaveText('Proposed: waiting to be authorized.');
  await expect(page.getByTestId('action-input')).toHaveText(
    'Recorded with the proposal: Credential version: 3',
  );

  // the person who authorizes sees what was recorded, in the statement they confirm
  await actionPanel(page, 'authorize').getByRole('button', { name: 'Review and confirm' }).click();
  await expect(actionPanel(page, 'authorize')).toContainText(
    `on Credential ${CREDENTIAL}, with the reason “Document expired”. Recorded with the proposal: Credential version: 3.`,
  );
  await actionPanel(page, 'authorize')
    .getByRole('button', { name: /^Confirm: / })
    .click();
  await expect(actionState(page)).toHaveText('Authorized: waiting to be executed.');
  await actionPanel(page, 'execute').getByRole('button', { name: 'Review and confirm' }).click();
  await expect(actionPanel(page, 'execute')).toContainText(
    `on Credential ${CREDENTIAL}. Recorded with the proposal: Credential version: 3.`,
  );
  await actionPanel(page, 'execute')
    .getByRole('button', { name: /^Confirm: / })
    .click();
  await expect(actionState(page)).toHaveText('Succeeded: the owning domain applied it.');

  const [proposed] = posts(cs);
  expect(proposed?.body).toEqual({
    action_kind: 'CREDENTIAL_REJECT',
    target_type: 'CREDENTIAL',
    target_id: CREDENTIAL,
    reason_code: 'DOCUMENT_EXPIRED',
    input: { credential_version: 3 },
    expected_version: 1,
  });
  expect(posts(cs).every((r) => r.path.startsWith('/api/v1/manage/ops/'))).toBe(true);
  expect(cs.violations).toEqual([]);
  await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze()
    .then((r) => {
      expect(r.violations.map((v) => v.id)).toEqual([]);
    });
});

test('an assign records the technician; a change of kind carries nothing typed to another kind', async ({
  page,
}) => {
  const TECHNICIAN = '00000b01-0000-4000-8000-000000000000';
  const cs = new CaseStub();
  await enter(page, cs);
  const form = panel(page, 'propose');
  const review = form.getByRole('button', { name: 'Review and confirm' });
  // a reason picked for the takeover is not a reason of the assign
  await form.getByLabel('Reason').selectOption('CUSTOMER_REQUEST');
  await form.getByLabel('Kind').selectOption('DISPATCH_ASSIGN');
  await expect(form.getByLabel('Reason')).toHaveValue('');
  await expect(form.getByLabel('Reason').locator('option')).toContainText([
    'No eligible technician',
  ]);
  await form.getByLabel('Reason').selectOption('TECHNICIAN_UNRESPONSIVE');
  await expect(review).toBeDisabled();
  await form.getByLabel('Technician reference').fill(TECHNICIAN.toUpperCase());
  await expect(review).toBeDisabled();
  await form.getByLabel('Technician reference').fill(TECHNICIAN);
  // the takeover has no technician field, and comes back with its own reason
  await form.getByLabel('Kind').selectOption('DISPATCH_TAKEOVER');
  await expect(form.getByLabel('Technician reference')).toHaveCount(0);
  await expect(form.getByLabel('Reason')).toHaveValue('CUSTOMER_REQUEST');
  await form.getByLabel('Kind').selectOption('DISPATCH_ASSIGN');
  await expect(form.getByLabel('Technician reference')).toHaveValue(TECHNICIAN);
  await review.click();
  await expect(page.getByTestId('propose-statement')).toContainText(
    `Propose "Assign a technician" on Service request ${SUBJECT.slice(0, 8)}, the record this case is about, with the reason “Technician unresponsive”. Recorded with it: Technician reference: ${TECHNICIAN}.`,
  );
  await form.getByRole('button', { name: 'Confirm: Propose a manual action' }).click();
  await expect(page.getByTestId('action-input')).toHaveText(
    `Recorded with the proposal: Technician reference: ${TECHNICIAN}`,
  );
  // while the assign is pending only the other kind is offered
  await expect(form.getByLabel('Kind').locator('option')).toHaveText(['Take over dispatch']);
  await actionPanel(page, 'authorize').getByRole('button', { name: 'Review and confirm' }).click();
  await expect(actionPanel(page, 'authorize')).toContainText(
    `Recorded with the proposal: Technician reference: ${TECHNICIAN}.`,
  );

  const [proposed] = posts(cs);
  expect(proposed?.body).toEqual({
    action_kind: 'DISPATCH_ASSIGN',
    target_type: 'SERVICE_REQUEST',
    target_id: SUBJECT,
    reason_code: 'TECHNICIAN_UNRESPONSIVE',
    input: { assignee_technician_id: TECHNICIAN },
    expected_version: 1,
  });
  expect(cs.violations).toEqual([]);
});

test('a proposal whose answer is lost and that is confirmed again after a Refresh is recorded once', async ({
  page,
}) => {
  const cs = new CaseStub();
  const answer = cs.handler;
  let lose = true;
  let behind = true;
  cs.handler = (request) => {
    // the history does not show the proposal yet, so its kind is still offered
    if (behind && request.method === 'GET' && request.path.endsWith('/manual-actions')) {
      return {
        status: 200,
        body: {
          data: { case_id: CASE_ID, manual_actions: [] },
          meta: { request_id: SUBJECT, correlation_id: SUBJECT },
        },
      };
    }
    const given = answer(request);
    if (request.method !== 'POST' || !lose) return given;
    lose = false;
    return { status: 200, body: {} };
  };
  await enter(page, cs);
  const form = panel(page, 'propose');
  const confirm = async (): Promise<void> => {
    await form.getByRole('button', { name: 'Review and confirm' }).click();
    await form.getByRole('button', { name: 'Confirm: Propose a manual action' }).click();
  };
  await form.getByLabel('Reason').selectOption('CUSTOMER_REQUEST');
  await confirm();
  await expect(page.locator('[data-refusal="unconfirmed"]')).toBeVisible();
  const reads = (): number => cs.requests.filter((r) => r.path.endsWith(CASE_ID)).length;
  const before = reads();
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect.poll(reads).toBeGreaterThan(before);
  await confirm();
  behind = false;
  await expect(page.getByText('nothing was applied twice')).toBeVisible();
  expect(posts(cs)).toHaveLength(2);
  expect(new Set(posts(cs).map((r) => r.key)).size).toBe(1);
  expect(cs.actions).toHaveLength(1);
});
