import type { Page } from '@playwright/test';

import {
  API_ORIGIN,
  FIXTURE_SESSION_KEY,
  WEB_ORIGIN,
  activateFulfillmentPolicies,
  activateSchedulingFixture,
  agePrincipal,
  api,
  createHouseholdFor,
  createPropertyFor,
  data,
  ensureFixtureZone,
  expect,
  mintMember,
  mintPlatformAdmin,
  mintPrincipal,
  renewPrincipal,
  retireSchedulingFixture,
  seedVisit,
  test,
} from '../harness/index.js';
import type { TestPrincipal } from '../harness/index.js';

/**
 * FIX-HO-012 against the REAL E2E composition (plan section 3): no `page.route` and no stub of the API
 * origin anywhere in this file (founder round 20). It runs in the `technician` project because
 * `seedVisit` needs the scheduling and compliance fixtures (FIX-HO-011 D-11) and drives the HOMEOWNER
 * app at its own origin. The technician acts through the real routes; the homeowner answers on the
 * change page, and every outcome is compared with the real reads afterwards.
 */

interface WorkOrder {
  readonly id: string;
  readonly version: number;
  readonly state: string;
}
interface ApprovalStatus {
  readonly work_order_state: string;
  readonly pending: {
    scope_change_id: string;
    version: number;
    proposed_scope_version_id: string;
    base_work_description: string;
    proposed_work_description: string;
  } | null;
  readonly last_decision: { scope_change_id: string; status: string } | null;
  readonly can_approve_scope_change: boolean;
  readonly can_reject_scope_change: boolean;
}
interface CurrentScope {
  readonly work_order_state: string;
  readonly current: { id: string; work_description: string } | null;
}

async function signIn(page: Page, principal: TestPrincipal): Promise<void> {
  await page.goto(`${WEB_ORIGIN}/health`);
  await page.evaluate(
    ([key, value]) => {
      sessionStorage.setItem(key, value);
    },
    [FIXTURE_SESSION_KEY, principal.token] as const,
  );
}

/** Every decision POST the page made to the API, with its key; no stub is installed. */
function decisions(page: Page): { path: string; key: string | undefined }[] {
  const seen: { path: string; key: string | undefined }[] = [];
  page.on('request', (request) => {
    const url = request.url();
    if (
      request.method() === 'POST' &&
      url.startsWith(`${API_ORIGIN}/api/`) &&
      /\/scope-changes\/[^/]+\/(approve|reject)$/.test(url)
    ) {
      seen.push({ path: new URL(url).pathname, key: request.headers()['idempotency-key'] });
    }
  });
  return seen;
}

interface Visit {
  readonly owner: TestPrincipal;
  readonly householdId: string;
  readonly requestId: string;
  readonly technician: TestPrincipal;
  readonly workOrderId: string;
  version: number;
}

/** A scheduled visit (real routes), its work order created by staff, then on site with work started. */
async function workInProgress(): Promise<Visit> {
  await ensureFixtureZone();
  const owner = await mintPrincipal('homeowner');
  const householdId = await createHouseholdFor(owner);
  const propertyId = await createPropertyFor(owner, householdId);
  const visit = await seedVisit({ requester: owner, propertyId });
  const assignment = data<{ assignments: { id: string; service_request_id: string }[] }>(
    await api(visit.technician, 'GET', '/technician/assignments'),
    200,
    'listMyAssignments',
  ).assignments.find((a) => a.service_request_id === visit.requestId);
  if (assignment === undefined) throw new Error('the accepted job is not listed');
  const staff = await mintPlatformAdmin();
  const made = data<{ work_order: WorkOrder }>(
    await api(staff, 'POST', '/manage/work-orders', { assignment_id: assignment.id }),
    201,
    'createWorkOrder',
  ).work_order;
  for (const step of ['en-route', 'arrived'])
    data(
      await api(
        visit.technician,
        'POST',
        `/technician/appointments/${visit.appointmentId}/${step}`,
        {},
      ),
      200,
      step,
    );
  const v: Visit = {
    owner,
    householdId,
    requestId: visit.requestId,
    technician: visit.technician,
    workOrderId: made.id,
    version: made.version,
  };
  await technicianStep(v, 'acceptWorkOrder', '/accept');
  // FIX-TECH-021 D-1, D-2: every scope carries a price (TEST DATA)
  await technicianStep(v, 'confirmScopeV2', '/scope/confirm/v2', {
    work_description: `Clear the condensate line ${String(Date.now())}`,
    price: {
      lines: [{ kind: 'LABOR', amount: { amount_minor: 12550, currency: 'USD' } }],
      total: { amount_minor: 12550, currency: 'USD' },
    },
  });
  await technicianStep(v, 'startWork', '/start');
  return v;
}

async function technicianStep(
  v: Visit,
  operation: string,
  path: string,
  body: Record<string, unknown> = {},
  status = 200,
): Promise<void> {
  const answer = data<{ work_order: WorkOrder }>(
    await api(v.technician, 'POST', `/technician/work-orders/${v.workOrderId}${path}`, {
      expected_version: v.version,
      ...body,
    }),
    status,
    operation,
  );
  v.version = answer.work_order.version;
}

/** The technician asks for a change through the real route; returns the proposed words. */
async function requestChange(v: Visit): Promise<string> {
  const words = `Also replace the trap ${String(Date.now())}`;
  await technicianStep(
    v,
    'requestScopeChangeV2',
    '/scope-changes/v2',
    {
      work_description: words,
      price: {
        lines: [{ kind: 'LABOR', amount: { amount_minor: 12550, currency: 'USD' } }],
        total: { amount_minor: 12550, currency: 'USD' },
      },
    },
    201,
  );
  return words;
}

const status = async (v: Visit, who: TestPrincipal = v.owner): Promise<ApprovalStatus> =>
  data<ApprovalStatus>(
    await api(who, 'GET', `/work-orders/${v.workOrderId}/approval-status`),
    200,
    'getCustomerApprovalStatus',
  );
const scope = async (v: Visit): Promise<CurrentScope> =>
  data<CurrentScope>(
    await api(v.owner, 'GET', `/work-orders/${v.workOrderId}/scope`),
    200,
    'getCurrentScope',
  );
const changePage = (v: Visit) => `${WEB_ORIGIN}/service/${v.requestId}/scope-change`;

test.describe.serial('FIX-HO-012 Scope-change approval and rejection on the real server', () => {
  test.setTimeout(180_000);

  test.beforeAll(async () => {
    await activateFulfillmentPolicies();
    await activateSchedulingFixture();
  });

  test.afterAll(async () => {
    await retireSchedulingFixture();
  });

  test('AC-1, AC-3, D-8: a member reads the change and is offered nothing (the real approve answers 403); the creator approves on the screen with one POST for a double tap, and the server shows it', async ({
    page,
    checkAccessibility,
  }) => {
    const v = await workInProgress();
    const proposal = await requestChange(v);

    // AC-3: a household member reads the change, is offered no answer, and the real route refuses
    const member = await mintMember(v.householdId);
    const seen = await status(v, member);
    expect(seen).toMatchObject({ can_approve_scope_change: false, can_reject_scope_change: false });
    const pending = seen.pending;
    if (pending === null) throw new Error('no change is pending');
    const memberAnswer = await api(
      member,
      'POST',
      `/work-orders/${v.workOrderId}/scope-changes/${pending.scope_change_id}/approve`,
      {
        expected_version: pending.version,
        proposed_scope_version_id: pending.proposed_scope_version_id,
      },
    );
    expect(memberAnswer.status).toBe(403);
    expect(JSON.stringify(memberAnswer.body)).toContain('AUTH_FORBIDDEN');
    await signIn(page, member);
    await page.goto(changePage(v));
    await expect(page.getByTestId('change-proposed-text')).toHaveText(proposal);
    await expect(page.getByTestId('change-no-answer')).toBeVisible();
    await expect(page.getByTestId('change-approve')).toHaveCount(0);
    await expect(page.getByTestId('change-reject')).toHaveCount(0);
    // FIX-HO-022 D-6 (OD-SVC-006-03 option C): the server sends a household member no price
    await expect(page.getByTestId('change-base-no-price')).toBeVisible();
    await expect(page.getByTestId('change-proposed-no-price')).toBeVisible();
    await expect(page.getByTestId('change-price-change')).toHaveAttribute(
      'data-direction',
      'unknown',
    );
    await expect(page.locator('main')).not.toContainText(/\$|USD|125\.50/);
    await checkAccessibility();

    // the creator: the server offers both answers; the page shows the real change
    expect(await status(v)).toMatchObject({
      can_approve_scope_change: true,
      can_reject_scope_change: true,
    });
    const sent = decisions(page);
    await signIn(page, v.owner);
    await page.goto(`${WEB_ORIGIN}/diagnose/request?request=${v.requestId}`);
    await expect(page.getByTestId('service-work-title')).toHaveText(
      'A change to the scope of work is waiting for an answer',
    );
    await page.getByTestId('service-work-change-link').click();
    await expect(page).toHaveURL(changePage(v));
    await expect(page.getByTestId('change-base-text')).toHaveText(pending.base_work_description);
    await expect(page.getByTestId('change-proposed-text')).toHaveText(proposal);
    await expect(page.getByTestId('not-for-release')).toBeVisible();
    // FIX-HO-022 D-4 (gap G-P2a-2): the creator sees both prices and the change between them, as
    // the real server serves them (both versions carry the same fixture price here)
    await expect(page.getByTestId('change-base-price-total')).toHaveText('$125.50');
    await expect(page.getByTestId('change-proposed-price-total')).toHaveText('$125.50');
    await expect(page.getByTestId('change-price-change')).toHaveAttribute('data-direction', 'same');
    await checkAccessibility();

    // review note-7: Decline first opens its confirm state; go back sends nothing
    await page.getByTestId('change-reject').click();
    await expect(
      page.getByRole('heading', { name: 'You are about to decline this change' }),
    ).toBeFocused();
    await page.getByTestId('change-confirm-back').click();
    await expect(page.getByTestId('change-reject')).toBeFocused();
    expect(sent).toEqual([]);
    // Approve opens its confirm state and sends nothing until confirmed
    await page.getByTestId('change-approve').click();
    await expect(page.getByTestId('change-confirm')).toHaveAttribute('data-answer', 'approve');
    expect(sent).toEqual([]);
    await checkAccessibility();

    // D-8: a double tap on confirm sends one answer; the outcome only after the server's answer
    await page.getByTestId('change-confirm-send').dblclick();
    await expect(page.getByTestId('change-outcome')).toHaveText(
      'Fixora recorded your approval of the change.',
    );
    expect(sent.filter((p) => p.path.endsWith('/approve'))).toHaveLength(1);
    expect(sent.filter((p) => p.path.endsWith('/reject'))).toHaveLength(0);

    // the server-confirmed outcome: work resumed under the approved scope (FIX-TECH-009 F3)
    const after = await status(v);
    expect(after).toMatchObject({
      work_order_state: 'IN_PROGRESS',
      pending: null,
      last_decision: { scope_change_id: pending.scope_change_id, status: 'APPROVED' },
      can_approve_scope_change: false,
      can_reject_scope_change: false,
    });
    expect((await scope(v)).current).toMatchObject({
      id: pending.proposed_scope_version_id,
      work_description: proposal,
    });
    await expect(page.getByTestId('change-none')).toHaveText(
      'No change to the scope of work is waiting for an answer.',
    );
    await expect(page.getByTestId('service-work-title')).toHaveText('Work in progress');
    await checkAccessibility();
  });

  test('AC-2: an answer from a page whose change was decided meanwhile is a conflict and writes nothing; then the creator declines a new change on the screen', async ({
    page,
  }) => {
    const v = await workInProgress();
    await requestChange(v);
    await signIn(page, v.owner);
    await page.goto(changePage(v));
    await expect(page.getByTestId('change-reject')).toBeVisible();

    // the same person approves from another device first (real route)
    const first = (await status(v)).pending;
    if (first === null) throw new Error('no change is pending');
    data(
      await api(
        v.owner,
        'POST',
        `/work-orders/${v.workOrderId}/scope-changes/${first.scope_change_id}/approve`,
        {
          expected_version: first.version,
          proposed_scope_version_id: first.proposed_scope_version_id,
        },
      ),
      200,
      'approveScopeChange',
    );
    // this page still shows the change it read; its confirmed decline meets the server's 409
    await page.getByTestId('change-reject').click();
    await page.getByTestId('change-confirm-send').click();
    await expect(page.getByTestId('change-conflict')).toContainText(
      'Nothing was recorded from this answer',
    );
    await expect(page.getByTestId('change-none')).toBeVisible();
    await expect(page.getByTestId('change-outcome')).toHaveCount(0);
    // nothing was written by the refused decline: the first decision stands
    expect(await status(v)).toMatchObject({
      work_order_state: 'IN_PROGRESS',
      pending: null,
      last_decision: { scope_change_id: first.scope_change_id, status: 'APPROVED' },
    });

    // a second change, declined on the screen: the work order waits for the path (OD-W5-06 A)
    v.version = data<WorkOrder>(
      await api(v.technician, 'GET', `/technician/work-orders/${v.workOrderId}`),
      200,
      'getWorkOrderAsTechnician',
    ).version;
    const second = await requestChange(v);
    await page.reload();
    await expect(page.getByTestId('change-proposed-text')).toHaveText(second);
    await page.getByTestId('change-reject').click();
    await expect(page.getByTestId('change-confirm')).toHaveAttribute('data-answer', 'reject');
    await page.getByTestId('change-confirm-send').click();
    await expect(page.getByTestId('change-outcome')).toHaveText(
      'Fixora recorded that you declined the change.',
    );
    const declined = await status(v);
    expect(declined).toMatchObject({
      work_order_state: 'CUSTOMER_REJECTED',
      pending: null,
      last_decision: { status: 'REJECTED' },
    });
    await expect(page.getByTestId('service-work-title')).toHaveText(
      'The change to the scope of work was declined',
    );
  });

  test('AC-4: a sign-in older than 15 minutes is asked to sign in again in place; nothing is recorded until then; the answer then goes through', async ({
    page,
    checkAccessibility,
  }) => {
    const v = await workInProgress();
    await requestChange(v);
    await signIn(page, v.owner);
    await page.goto(changePage(v));
    await expect(page.getByTestId('change-approve')).toBeVisible();
    const sent = decisions(page);

    await agePrincipal(v.owner, 20);
    await page.getByTestId('change-approve').click();
    await page.getByTestId('change-confirm-send').click();
    await expect(page.getByRole('heading', { name: 'Sign in again to continue' })).toBeVisible();
    await expect(page.getByTestId('change-step-up')).toContainText('15 minutes');
    await expect(page.getByTestId('change-outcome')).toHaveCount(0);
    expect((await status(v)).work_order_state).toBe('SCOPE_CHANGE_PENDING');
    await checkAccessibility();

    // the same person signs in again in place (FIX-HO-001 review finding A), then answers again
    const renewed = await renewPrincipal(v.owner);
    const panel = page.getByRole('region', { name: 'Your session has ended' });
    await panel.getByLabel('Test sign-in token (development only)').fill(renewed.token);
    await panel.getByRole('button', { name: 'Sign in' }).click();
    await expect(panel).toHaveCount(0);
    // review minor-2: no answer is resent by itself after the sign-in; the person is back at the
    // confirm state for the same change and must confirm again
    const before = sent.length;
    expect(before).toBeGreaterThanOrEqual(1);
    await expect(page.getByTestId('change-confirm')).toHaveAttribute('data-answer', 'approve');
    await page.waitForTimeout(3_000);
    expect(sent).toHaveLength(before);
    expect((await status(v)).work_order_state).toBe('SCOPE_CHANGE_PENDING');
    await page.getByTestId('change-confirm-send').click();
    await expect(page.getByTestId('change-outcome')).toHaveText(
      'Fixora recorded your approval of the change.',
    );
    expect(await status(v)).toMatchObject({
      work_order_state: 'IN_PROGRESS',
      last_decision: { status: 'APPROVED' },
    });
    // the refused send and the accepted one are the same answer: one key, sent until accepted
    const approvals = sent.filter((p) => p.path.endsWith('/approve'));
    expect(approvals.length).toBeGreaterThanOrEqual(2);
    expect(new Set(approvals.map((p) => p.key)).size).toBe(1);
  });
});
