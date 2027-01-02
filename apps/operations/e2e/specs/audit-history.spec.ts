import AxeBuilder from '@axe-core/playwright';
import { type Page, expect } from '@playwright/test';

import {
  ADMIN_ID,
  CASE_ADMIN_ME,
  CASE_AGENT_ME,
  CASE_ID,
  CaseStub,
  SUBJECT_ID,
  auditRow,
} from '../case-stub';
import type { MeAnswer } from '../fixtures';
import { DISCONNECTED, expectConsoleErrors, signInWithEmailCode, stub, test } from '../fixtures';

/**
 * The audit trails of the case workspace in a real browser (FIX-OPSW-012 D-1 to D-5; AC-1, AC-2):
 * absent and never read without `audit-event.read`; for an administrator each trail is read only
 * when asked for, shows the server's rows as sent, pages to older records, and never touches the
 * case's actions. The API is the case workspace's stateful, real-shaped stub. Rule R-1: stubs only.
 */

const REFUSED_STATUS = /Failed to load resource/;
const AUDIT = /^GET \/api\/v1\/manage\/audit$/;
const auditReads = (cs: CaseStub) => cs.requestsTo(AUDIT);
const section = (page: Page) => page.locator('[data-section="audit"]');
const trail = (page: Page, type: string, id: string) =>
  page.locator(`[data-audit-trail="${type}:${id}"]`);

async function enter(page: Page, cs: CaseStub, me: MeAnswer): Promise<void> {
  const stubs = await stub(page, me);
  stubs.handler = cs.handler;
  await page.goto(`/ops/cases/${CASE_ID}`);
  await signInWithEmailCode(page);
  await expect(page.getByTestId('case-state')).toBeVisible();
}

test('without audit-event.read the audit section is absent and no audit read is sent (AC-1)', async ({
  page,
}) => {
  const cs = new CaseStub();
  cs.auditAllowed = false;
  await enter(page, cs, CASE_AGENT_ME);
  await expect(page.locator('[data-section="timeline"]')).toBeVisible();
  await expect(section(page)).toHaveCount(0);
  expect(auditReads(cs)).toHaveLength(0);
  expect(cs.violations).toEqual([]);
});

test('an administrator reads the case trail only on request; rows are the server’s, newest first (AC-2)', async ({
  page,
}) => {
  const cs = new CaseStub();
  cs.audit = [
    auditRow(3, 'ops_case', CASE_ID, 'operations.case.escalated', { reason_recorded: true }),
    auditRow(2, 'ops_case', CASE_ID, null as unknown as string, {
      action: null,
      actor_id: null,
      withheld: ['action', 'actor_id'],
    }),
    auditRow(1, 'ops_case', CASE_ID, 'operations.case.created', {
      actor_type: 'system',
      actor_id: null,
      before_recorded: false,
    }),
    auditRow(9, 'service_request', SUBJECT_ID, 'fulfillment.request.submitted'),
  ];
  await enter(page, cs, CASE_ADMIN_ME);
  await expect(section(page)).toBeVisible();
  // nothing is read until asked for: every audit read is itself audited
  expect(auditReads(cs)).toHaveLength(0);
  await expect(section(page).getByTestId('audit-rows')).toHaveCount(0);

  const caseTrail = trail(page, 'ops_case', CASE_ID);
  await caseTrail.getByRole('button', { name: 'Show the audit trail of this case' }).click();
  const rows = caseTrail.getByTestId('audit-rows').locator('tbody tr');
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toContainText('Case escalated operations.case.escalated');
  await expect(rows.nth(0)).toContainText(`user ${ADMIN_ID.slice(0, 8)} (you)`);
  await expect(rows.nth(0)).toContainText('Recorded: a reason, the state before, the state after.');
  await expect(rows.nth(1)).toContainText('withheld');
  await expect(rows.nth(1)).not.toContainText('(you)');
  await expect(rows.nth(2)).toContainText('system (not recorded)');
  await expect(caseTrail.getByTestId('audit-count')).toContainText(
    '3 records shown; that is all, as read at',
  );
  expect(auditReads(cs).map((r) => r.query)).toEqual([
    { resource_type: 'ops_case', resource_id: CASE_ID },
  ]);
  // no form or link in the section; its buttons only read
  await expect(section(page).locator('form, a, input, select')).toHaveCount(0);
  const results = await new AxeBuilder({ page })
    .include('[data-section="audit"]')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(results.violations.map((v) => v.id)).toEqual([]);

  // the subject's trail is its own read, by the subject's audit type
  const subjectTrail = trail(page, 'service_request', SUBJECT_ID);
  await subjectTrail.getByRole('button', { name: 'Show the audit trail of the record' }).click();
  await expect(subjectTrail.getByTestId('audit-rows').locator('tbody tr')).toHaveCount(1);
  expect(auditReads(cs).at(-1)?.query).toEqual({
    resource_type: 'service_request',
    resource_id: SUBJECT_ID,
  });
  // a command's answer re-reads the case, never the audit
  const reads = auditReads(cs).length;
  const take = page.locator('[data-action="take"]');
  await take.getByRole('button', { name: 'Review and confirm' }).click();
  await take.getByRole('button', { name: /^Confirm: / }).click();
  await expect(page.getByTestId('done')).toBeVisible();
  await expect(page.getByTestId('case-state')).toHaveText('Assigned');
  expect(auditReads(cs)).toHaveLength(reads);
  // what was read stays shown through the case's re-read
  await expect(rows).toHaveCount(3);
  expect(cs.violations).toEqual([]);
});

test('older records are read on request after the last one shown; an empty trail says so', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const cs = new CaseStub();
  cs.auditPageSize = 2;
  cs.audit = [5, 4, 3, 2, 1].map((n) =>
    auditRow(n, 'ops_case', CASE_ID, `operations.case.step-${String(n)}`),
  );
  await enter(page, cs, CASE_ADMIN_ME);
  const caseTrail = trail(page, 'ops_case', CASE_ID);
  await caseTrail.getByRole('button', { name: 'Show the audit trail of this case' }).click();
  const rows = caseTrail.getByTestId('audit-rows').locator('tbody tr');
  await expect(rows).toHaveCount(2);
  const older = caseTrail.getByRole('button', { name: 'Show older records of this case' });
  await older.click();
  await expect(rows).toHaveCount(4);
  expect(auditReads(cs).at(-1)?.query).toEqual({
    resource_type: 'ops_case',
    resource_id: CASE_ID,
    after: cs.audit[1]?.audit_id,
  });
  await older.click();
  await expect(rows).toHaveCount(5);
  await expect(older).toHaveCount(0);
  await expect(rows.nth(4)).toContainText('operations.case.step-1');

  const subjectTrail = trail(page, 'service_request', SUBJECT_ID);
  await subjectTrail.getByRole('button', { name: 'Show the audit trail of the record' }).click();
  await expect(subjectTrail.getByTestId('audit-empty')).toBeVisible();

  // review L-7: a refused "read again" keeps the rows shown and says so
  cs.auditAllowed = false;
  await caseTrail.getByRole('button', { name: 'Read the audit trail of this case again' }).click();
  await expect(caseTrail.locator('[data-refusal]')).toBeVisible();
  await expect(rows).toHaveCount(5);
  expect(cs.violations).toEqual([]);
});

test('a manual action has its own trail; offline switches the audit buttons off', async ({
  page,
  context,
}) => {
  expectConsoleErrors(DISCONNECTED);
  const cs = new CaseStub();
  await enter(page, cs, CASE_ADMIN_ME);
  // propose an action so the case has one
  const propose = page.locator('[data-action="propose"]');
  await propose.getByLabel('Reason').selectOption('CUSTOMER_REQUEST');
  await propose.getByRole('button', { name: 'Review and confirm' }).click();
  await propose.getByRole('button', { name: 'Confirm: Propose a manual action' }).click();
  await expect(page.locator('[data-manual-action]')).toHaveCount(1);
  const actionId = cs.actions[0]?.id ?? 'missing';
  cs.audit = [auditRow(1, 'manual_action', actionId, 'operations.manual-action.proposed')];
  const actionTrail = trail(page, 'manual_action', actionId);
  const show = actionTrail.getByRole('button', { name: /^Show the audit trail of manual action / });
  await context.setOffline(true);
  await expect(show).toBeDisabled();
  await context.setOffline(false);
  await expect(show).toBeEnabled();
  await show.click();
  await expect(actionTrail.getByTestId('audit-rows').locator('tbody tr')).toHaveCount(1);
  expect(auditReads(cs).at(-1)?.query).toEqual({
    resource_type: 'manual_action',
    resource_id: actionId,
  });
  expect(cs.violations).toEqual([]);
});

test('a refused audit read is shown in its own words and leaves the case’s actions as they were', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const cs = new CaseStub();
  cs.auditAllowed = false;
  await enter(page, cs, CASE_ADMIN_ME);
  const caseTrail = trail(page, 'ops_case', CASE_ID);
  await caseTrail.getByRole('button', { name: 'Show the audit trail of this case' }).click();
  await expect(caseTrail.locator('[data-refusal]')).toBeVisible();
  await expect(page.getByText('SERVER PROSE THAT MUST NOT BE SHOWN')).toHaveCount(0);
  await expect(caseTrail.getByTestId('audit-rows')).toHaveCount(0);
  await expect(
    page.locator('[data-action="take"]').getByRole('button', { name: 'Review and confirm' }),
  ).toBeEnabled();
  expect(cs.violations).toEqual([]);
});
