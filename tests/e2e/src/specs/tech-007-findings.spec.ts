import type { Page } from '@playwright/test';

import {
  API_ORIGIN,
  FIXTURE_SESSION_KEY,
  activateFulfillmentPolicies,
  activateSchedulingFixture,
  api,
  createHouseholdFor,
  createPropertyFor,
  data,
  expect,
  mintPlatformAdmin,
  mintPrincipal,
  retireSchedulingFixture,
  seedOffers,
  test,
} from '../harness/index.js';
import type { TestPrincipal } from '../harness/index.js';

/**
 * FIX-TECH-007 against the REAL E2E composition (plan section 4, AC-1 to AC-3): no `page.route` and
 * no stub of the API origin anywhere in this file (founder round 20). The control server seeds only
 * what no route creates yet (the request, the technician's Supply facts and the offer: FIX-TECH-003's
 * fixture). The E2E composition runs no `TECHNICIAN_ASSIGNED` consumer (FIX-SVC-004 H-9), so the work
 * order is created through the REAL staff route `POST /manage/work-orders`. The first journey accepts
 * it on the SCREEN (the lead ruling on G-TECH-007-1); the refusal and stranger cases start from a work
 * order already accepted through the REAL technician route `POST /technician/work-orders/{id}/accept`.
 * Everything else is the screen against the real Service Execution routes.
 */

interface WorkOrder {
  readonly id: string;
  readonly version: number;
  readonly state: string;
}
interface Findings {
  readonly findings: { id: string; description: string; source_type: string }[];
  readonly work_order_version: number;
  readonly can_record_finding: boolean;
  readonly correctable_finding_ids: string[];
  readonly can_accept_work_order: boolean;
}

/** This tab signed in through the fixture adapter's session key (as `signInAs` does). */
async function signIn(page: Page, token: string): Promise<void> {
  await page.goto('/health');
  await page.evaluate(
    ([key, value]) => {
      sessionStorage.setItem(key, value);
    },
    [FIXTURE_SESSION_KEY, token] as const,
  );
}

/** Every POST the page made to the API (path and key); a stub would answer without the real routes, none is installed. */
function posts(page: Page): { path: string; key: string | undefined }[] {
  const seen: { path: string; key: string | undefined }[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().startsWith(`${API_ORIGIN}/api/`)) {
      seen.push({
        path: new URL(request.url()).pathname.replace('/api/v1', ''),
        key: request.headers()['idempotency-key'],
      });
    }
  });
  return seen;
}

interface Job {
  readonly requestId: string;
  readonly technician: TestPrincipal;
  readonly technicianId: string;
  readonly workOrder: WorkOrder;
}

/** An accepted offer, then the work order of its assignment created by staff (CREATED). */
async function jobWithWorkOrder(): Promise<Job> {
  const owner = await mintPrincipal('homeowner');
  const householdId = await createHouseholdFor(owner);
  const propertyId = await createPropertyFor(owner, householdId);
  const world = await seedOffers(1, { requester: owner, propertyId });
  const seeded = world.offers[0];
  if (seeded === undefined) throw new Error('no offer was seeded');
  const { technician } = seeded;
  data(
    await api(technician, 'POST', `/technician/job-offers/${seeded.offerId}/accept`, {}),
    200,
    'acceptJobOffer',
  );
  const assignments = data<{ assignments: { id: string; service_request_id: string }[] }>(
    await api(technician, 'GET', '/technician/assignments'),
    200,
    'listMyAssignments',
  ).assignments;
  const assignment = assignments.find((a) => a.service_request_id === world.requestId);
  if (assignment === undefined) throw new Error('the accepted job is not listed');
  const staff = await mintPlatformAdmin();
  const made = data<{ work_order: WorkOrder }>(
    await api(staff, 'POST', '/manage/work-orders', { assignment_id: assignment.id }),
    201,
    'createWorkOrder',
  ).work_order;
  return {
    requestId: world.requestId,
    technician,
    technicianId: seeded.technicianId,
    workOrder: made,
  };
}

async function acceptWorkOrder(job: Job): Promise<WorkOrder> {
  return data<{ work_order: WorkOrder }>(
    await api(job.technician, 'POST', `/technician/work-orders/${job.workOrder.id}/accept`, {
      expected_version: job.workOrder.version,
    }),
    200,
    'acceptWorkOrder',
  ).work_order;
}

async function serverFindings(job: Job): Promise<Findings> {
  return data<Findings>(
    await api(job.technician, 'GET', `/technician/work-orders/${job.workOrder.id}/findings`),
    200,
    'getTechnicianFindings',
  );
}

test.describe.serial('FIX-TECH-007 Record findings on the real server', () => {
  test.setTimeout(120_000);

  test.beforeAll(async () => {
    await activateFulfillmentPolicies();
    await activateSchedulingFixture();
  });

  test.afterAll(async () => {
    await retireSchedulingFixture();
  });

  test('from My jobs: no form before the job is accepted; accepted on the SCREEN (one request), the form appears; a double tap records ONE finding, shown apart from the AI hypothesis; a correction marks the first', async ({
    page,
    checkAccessibility,
  }) => {
    const job = await jobWithWorkOrder();
    expect(job.workOrder.state).toBe('CREATED');
    await signIn(page, job.technician.token);
    const sent = posts(page);

    // entry from My jobs
    await page.goto('/jobs');
    await page.getByTestId('job-findings').click();
    await expect(page).toHaveURL(new RegExp(`/jobs/${job.requestId}/findings$`));
    await expect(page.getByRole('heading', { name: 'Findings', level: 1 })).toBeVisible();
    // CREATED: the real server says no finding may be recorded yet, and that the job may be accepted
    const before = await serverFindings(job);
    expect([before.can_record_finding, before.can_accept_work_order]).toEqual([false, true]);
    await expect(page.getByTestId('accept-offer')).toBeVisible();
    await expect(page.getByTestId('finding-form')).toHaveCount(0);
    await expect(page.getByTestId('findings-closed')).toHaveCount(0);
    await expect(page.getByTestId('ai-hypothesis')).toContainText('AI hypothesis: not a finding');
    await checkAccessibility();

    // accepted through the SCREEN (lead ruling on G-TECH-007-1): one request, then the form without a reload
    await page.getByTestId('accept-work-order').dblclick();
    await expect(page.getByTestId('finding-result')).toContainText(
      'Job accepted and your review started. Fixora confirmed it.',
    );
    await expect(page.getByTestId('finding-result')).toBeFocused();
    await expect(page.getByTestId('finding-form')).toBeVisible();
    await expect(page.getByTestId('findings-empty')).toBeVisible();
    await expect(page.getByTestId('accept-work-order')).toHaveCount(0);
    const accepts = sent.filter((p) => p.path.endsWith('/accept'));
    expect(accepts).toHaveLength(1);
    const after = await serverFindings(job);
    expect([after.can_record_finding, after.can_accept_work_order]).toEqual([true, false]);
    expect(after.work_order_version).toBeGreaterThan(job.workOrder.version);
    await checkAccessibility();

    // a double tap sends ONE request with one key; the server records one finding
    const words = `Corroded shut-off valve under the sink ${String(Date.now())}`;
    await page.getByTestId('finding-input').fill(words);
    await page.getByTestId('save-finding').dblclick();
    await expect(page.getByTestId('finding-result')).toContainText(
      'Finding saved. Fixora confirmed it.',
    );
    await expect(page.getByTestId('finding-result')).toBeFocused();
    const saves = sent.filter((p) => p.path.endsWith('/findings'));
    expect(saves).toHaveLength(1);
    expect(saves[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
    const afterFirst = await serverFindings(job);
    expect(afterFirst.findings).toHaveLength(1);
    expect(afterFirst.findings[0]).toMatchObject({
      description: words,
      source_type: 'TECHNICIAN_CONFIRMED',
    });
    // shown under "Your findings" exactly as the server holds it, never in the AI region
    await expect(page.getByTestId('findings-list').getByTestId('finding-text')).toHaveText([words]);
    await expect(page.getByTestId('ai-hypothesis')).not.toContainText(words);
    await expect(page.getByTestId('findings')).not.toContainText('AI hypothesis');
    // the form is empty again and the device keeps nothing once the server confirmed it
    await expect(page.getByTestId('finding-input')).toHaveValue('');
    expect(
      await page.evaluate(() => localStorage.getItem('fixora.technician.finding-intents.v1')),
    ).toBe(JSON.stringify({ version: 1, intents: [] }));
    await checkAccessibility();

    // correct it: the server lists it as correctable, the correction supersedes it
    const first = afterFirst.findings[0]?.id ?? '';
    expect(afterFirst.correctable_finding_ids).toEqual([first]);
    await page.getByTestId('correct-finding').click();
    await expect(page.getByTestId('finding-input')).toHaveValue(words);
    const corrected = `${words}, and a cracked trap`;
    await page.getByTestId('finding-input').fill(corrected);
    await page.getByTestId('save-finding').click();
    await expect(page.getByTestId('finding-result')).toContainText('Finding saved.');
    const afterSecond = await serverFindings(job);
    expect(afterSecond.findings.map((f) => f.description)).toEqual([words, corrected]);
    const second = afterSecond.findings[1]?.id ?? '';
    expect(afterSecond.correctable_finding_ids).toEqual([second]);
    await expect(page.getByTestId('finding')).toHaveCount(2);
    await expect(page.getByTestId('finding').first()).toHaveAttribute('data-corrected', 'yes');
    await expect(page.getByTestId('correct-finding')).toHaveCount(1);
  });

  test('AC-2: a suspended assignee is refused by the real server; the screen says nothing was saved, claims no reason and keeps the text', async ({
    page,
    checkAccessibility,
  }) => {
    const job = await jobWithWorkOrder();
    await acceptWorkOrder(job);
    await signIn(page, job.technician.token);
    await page.goto(`/jobs/${job.requestId}/findings`);
    // already accepted (through the real route): the form at once, no accept offered
    await expect(page.getByTestId('finding-form')).toBeVisible();
    await expect(page.getByTestId('accept-work-order')).toHaveCount(0);
    const words = `Water damage behind the heater ${String(Date.now())}`;
    await page.getByTestId('finding-input').fill(words);

    // staff suspend the technician through the real Supply route while the form is open
    const staff = await mintPlatformAdmin();
    const row = data<{ version: number }>(
      await api(staff, 'GET', `/technicians/${job.technicianId}`),
      200,
      'getTechnician',
    );
    data(
      await api(staff, 'POST', `/manage/technicians/${job.technicianId}/suspend`, {
        expected_version: row.version,
        reason_code: 'SAFETY_INCIDENT_UNDER_REVIEW',
      }),
      200,
      'suspendTechnician',
    );

    const refused = page.waitForResponse(
      (r) => r.request().method() === 'POST' && r.url().endsWith('/findings'),
    );
    await page.getByTestId('save-finding').click();
    expect((await refused).status()).toBe(403);
    const result = page.getByTestId('finding-result');
    await expect(result).toContainText('Fixora did not let you record this finding');
    await expect(result).toContainText('Nothing was saved.');
    await expect(result).not.toContainText(/suspend|status|ended|assign/i);
    await expect(result).toBeFocused();
    // read again: the suspended record's work orders are no longer listed to the person (the server
    // lists only ACTIVE records' work orders), so the job's findings are not available; the text stays
    await expect(page.getByTestId('findings-absent')).toBeVisible();
    await expect(page.getByTestId('finding-form')).toHaveCount(0);
    await expect(page.getByTestId('finding-unsaved-text')).toHaveText(words);
    await checkAccessibility();
  });

  test('another technician sees no work order of the job and is refused by the server', async ({
    page,
  }) => {
    const job = await jobWithWorkOrder();
    await acceptWorkOrder(job);
    const other = await jobWithWorkOrder();
    await signIn(page, other.technician.token);
    await page.goto(`/jobs/${job.requestId}/findings`);
    await expect(page.getByTestId('findings-absent')).toBeVisible();
    await expect(page.getByTestId('finding-form')).toHaveCount(0);
    const answer = await api(
      other.technician,
      'GET',
      `/technician/work-orders/${job.workOrder.id}/findings`,
    );
    expect(answer.status).toBe(403);
  });
});
