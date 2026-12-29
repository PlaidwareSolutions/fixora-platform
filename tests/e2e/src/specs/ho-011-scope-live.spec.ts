import type { Page } from '@playwright/test';

import {
  FIXTURE_SESSION_KEY,
  WEB_ORIGIN,
  activateFulfillmentPolicies,
  activateSchedulingFixture,
  api,
  createHouseholdFor,
  createPropertyFor,
  data,
  ensureFixtureZone,
  expect,
  mintMember,
  mintPlatformAdmin,
  mintPrincipal,
  retireSchedulingFixture,
  seedVisit,
  test,
} from '../harness/index.js';
import type { TestPrincipal } from '../harness/index.js';

const PRICE = {
  lines: [{ kind: 'LABOR', amount: { amount_minor: 12550, currency: 'USD' } }],
  total: { amount_minor: 12550, currency: 'USD' },
};
/**
 * FIX-HO-011 against the REAL E2E composition (plan section 4): no `page.route` and no stub of the API
 * origin anywhere in this file (founder round 20). It runs in the `technician` project because
 * `seedVisit` needs the scheduling and compliance fixtures, which the `chromium` project's
 * fail-closed specs need absent (plan D-11); it drives the HOMEOWNER app at its own origin. The
 * technician acts through the real routes (the technician's own screens are FIX-TECH-007/008's
 * proof); the homeowner's pages are read after each step and compared with the real reads.
 */

interface WorkOrder {
  readonly id: string;
  readonly version: number;
  readonly state: string;
}
interface CurrentScope {
  readonly work_order_state: string;
  readonly current: { id: string; version_number: number; work_description: string } | null;
  readonly pending_change: { proposed_scope_version_id: string } | null;
  readonly work_order_version: number;
}
interface ScopeHistory {
  readonly versions: { id: string; version_number: number; work_description: string }[];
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

interface Visit {
  readonly owner: TestPrincipal;
  readonly householdId: string;
  readonly requestId: string;
  readonly appointmentId: string;
  readonly technician: TestPrincipal;
  readonly workOrder: WorkOrder;
}

/** A scheduled visit through the real routes, then the work order of its assignment created by staff. */
async function scheduledVisit(): Promise<Visit> {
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
  const workOrder = data<{ work_order: WorkOrder }>(
    await api(staff, 'POST', '/manage/work-orders', { assignment_id: assignment.id }),
    201,
    'createWorkOrder',
  ).work_order;
  return {
    owner,
    householdId,
    requestId: visit.requestId,
    appointmentId: visit.appointmentId,
    technician: visit.technician,
    workOrder,
  };
}

/** The homeowner's own real reads of the work order. */
async function homeownerScope(v: Visit, who: TestPrincipal = v.owner): Promise<CurrentScope> {
  return data<CurrentScope>(
    await api(who, 'GET', `/work-orders/${v.workOrder.id}/scope`),
    200,
    'getCurrentScope',
  );
}
async function homeownerHistory(v: Visit): Promise<ScopeHistory> {
  return data<ScopeHistory>(
    await api(v.owner, 'GET', `/work-orders/${v.workOrder.id}/scope-history`),
    200,
    'getScopeHistory',
  );
}
async function technicianWorkOrder(v: Visit): Promise<WorkOrder> {
  return data<WorkOrder>(
    await api(v.technician, 'GET', `/technician/work-orders/${v.workOrder.id}`),
    200,
    'getWorkOrderAsTechnician',
  );
}

const requestPage = (v: Visit) => `${WEB_ORIGIN}/diagnose/request?request=${v.requestId}`;
const scopePage = (v: Visit) => `${WEB_ORIGIN}/service/${v.requestId}/scope`;

test.describe.serial('FIX-HO-011 Current scope review on the real server', () => {
  test.setTimeout(180_000);

  test.beforeAll(async () => {
    await activateFulfillmentPolicies();
    await activateSchedulingFixture();
  });

  test.afterAll(async () => {
    await retireSchedulingFixture();
  });

  test('a technician confirms the scope through the real server: the homeowner sees the confirmed version and the plain-words status; the arrived card stays until work starts', async ({
    page,
    checkAccessibility,
  }) => {
    const v = await scheduledVisit();
    await signIn(page, v.owner);

    // a work order exists, no scope yet (AC-2): the honest empty state and the not-confirmed words
    await page.goto(requestPage(v));
    await expect(page.getByTestId('appointment')).toBeVisible();
    await expect(page.getByTestId('service-work-title')).toHaveText(
      'Your technician has not confirmed the work yet',
    );
    await page.getByTestId('service-work-scope-link').click();
    await expect(page).toHaveURL(scopePage(v));
    expect(await homeownerScope(v)).toMatchObject({ work_order_state: 'CREATED', current: null });
    await expect(page.getByTestId('scope-none')).toHaveText(
      'The work is shown here once your technician confirms it.',
    );
    await checkAccessibility();

    // the technician on the way and on site (real Fulfillment routes): the arrived card shows
    for (const step of ['en-route', 'arrived'])
      data(
        await api(v.technician, 'POST', `/technician/appointments/${v.appointmentId}/${step}`, {}),
        200,
        step,
      );
    await page.goto(requestPage(v));
    await expect(page.getByTestId('appointment')).toHaveAttribute('data-outcome', 'arrived');
    await expect(page.getByTestId('service-work-title')).toHaveText(
      'Your technician has not confirmed the work yet',
    );

    // the technician accepts and confirms the scope through the real routes
    const accepted = data<{ work_order: WorkOrder }>(
      await api(v.technician, 'POST', `/technician/work-orders/${v.workOrder.id}/accept`, {
        expected_version: v.workOrder.version,
      }),
      200,
      'acceptWorkOrder',
    ).work_order;
    const words = `Clear the condensate line and flush the trap ${String(Date.now())}`;
    data(
      await api(
        v.technician,
        'POST',
        `/technician/work-orders/${v.workOrder.id}/scope/confirm/v2`,
        {
          expected_version: accepted.version,
          work_description: words,
          price: PRICE, // FIX-TECH-021 D-1, D-2 (TEST DATA)
        },
      ),
      200,
      'confirmScopeV2',
    );
    // the confirmation after the arrival caught the work order up (FIX-TECH-008 F6)
    const confirmed = await homeownerScope(v);
    expect(confirmed.work_order_state).toBe('ARRIVED');
    expect(confirmed.current).toMatchObject({ version_number: 1, work_description: words });

    // OD-W5-10 A: work has not started, so the arrived card stays beside the confirmed status
    await page.goto(requestPage(v));
    await expect(page.getByTestId('service-work-title')).toHaveText(
      'Your technician confirmed the work',
    );
    await expect(page.getByTestId('appointment')).toHaveAttribute('data-outcome', 'arrived');
    await checkAccessibility();

    // AC-1: the confirmed version from the server, labelled apart from the diagnosis result
    await page.goto(scopePage(v));
    await expect(page.getByTestId('scope-current-number')).toHaveText('Version 1');
    await expect(page.getByTestId('scope-current-text')).toHaveText(words);
    await expect(page.getByTestId('scope-separate')).toContainText(
      'separate from the preliminary result of your diagnosis',
    );
    expect((await homeownerHistory(v)).versions.map((x) => x.work_description)).toEqual([words]);
    await expect(page.getByTestId('scope-version-label')).toHaveText(['Current version']);
    await expect(page.locator('main')).not.toContainText(/price|amount|\$|USD/i);
    await checkAccessibility();

    // the technician starts work (real route): the arrived card goes, the status says so
    data(
      await api(v.technician, 'POST', `/technician/work-orders/${v.workOrder.id}/start`, {
        expected_version: confirmed.work_order_version,
      }),
      200,
      'startWork',
    );
    expect((await technicianWorkOrder(v)).state).toBe('IN_PROGRESS');
    await page.goto(requestPage(v));
    await expect(page.getByTestId('service-work-title')).toHaveText('Work in progress');
    await expect(page.getByTestId('appointment')).toHaveCount(0);
    await page.reload();
    await expect(page.getByTestId('service-work-title')).toHaveText('Work in progress');
    await expect(page.getByTestId('appointment')).toHaveCount(0);
    await expect(page.locator('main')).not.toContainText('has arrived');
    await checkAccessibility();

    // a scope change through the real route: waiting for an answer, labelled, and no answer control
    const started = await technicianWorkOrder(v);
    const proposal = `Also replace the trap ${String(Date.now())}`;
    data(
      await api(
        v.technician,
        'POST',
        `/technician/work-orders/${v.workOrder.id}/scope-changes/v2`,
        {
          expected_version: started.version,
          work_description: proposal,
          price: PRICE, // FIX-TECH-021 D-1, D-2 (TEST DATA)
        },
      ),
      201,
      'requestScopeChangeV2',
    );
    const pending = await homeownerScope(v);
    expect(pending.work_order_state).toBe('SCOPE_CHANGE_PENDING');
    await page.goto(scopePage(v));
    await expect(page.getByTestId('service-work-title')).toHaveText(
      'A change to the scope of work is waiting for an answer',
    );
    await expect(page.getByTestId('scope-current-text')).toHaveText(words);
    await expect(page.getByTestId('scope-version-label')).toHaveText([
      'Current version',
      'Proposed change, not approved',
    ]);
    await expect(page.getByTestId('scope-version-text')).toHaveText([words, proposal]);
    await expect(page.locator('main button')).toHaveCount(0);
    await expect(page.locator('main form')).toHaveCount(0);
    await checkAccessibility();

    // a household member is served the same reads (FIX-HO-011 F2) and sees what the server serves
    const member = await mintMember(v.householdId);
    expect((await homeownerScope(v, member)).current?.work_description).toBe(words);
    await signIn(page, member);
    await page.goto(scopePage(v));
    await expect(page.getByTestId('scope-current-text')).toHaveText(words);
  });

  test('AC-3: another homeowner cannot reach the work order: the shared refusal, no scope words, and the real read answers 403', async ({
    page,
  }) => {
    const v = await scheduledVisit();
    const words = `Private scope ${String(Date.now())}`;
    const accepted = data<{ work_order: WorkOrder }>(
      await api(v.technician, 'POST', `/technician/work-orders/${v.workOrder.id}/accept`, {
        expected_version: v.workOrder.version,
      }),
      200,
      'acceptWorkOrder',
    ).work_order;
    data(
      await api(
        v.technician,
        'POST',
        `/technician/work-orders/${v.workOrder.id}/scope/confirm/v2`,
        {
          expected_version: accepted.version,
          work_description: words,
          price: PRICE, // FIX-TECH-021 D-1, D-2 (TEST DATA)
        },
      ),
      200,
      'confirmScopeV2',
    );
    const stranger = await mintPrincipal('homeowner');
    await createHouseholdFor(stranger);
    for (const path of [
      `/work-orders/${v.workOrder.id}/scope`,
      `/work-orders/${v.workOrder.id}/scope-history`,
      `/service-requests/${v.requestId}/work-orders`,
    ])
      expect((await api(stranger, 'GET', path)).status).toBe(403);
    await signIn(page, stranger);
    await page.goto(scopePage(v));
    await expect(page.getByRole('heading', { name: 'You do not have access' })).toBeVisible();
    await expect(page.locator('body')).not.toContainText(words);
  });
});
