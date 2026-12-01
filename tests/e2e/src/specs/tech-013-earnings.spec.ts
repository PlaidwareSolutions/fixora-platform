import type { Page } from '@playwright/test';

import {
  API_ORIGIN,
  FIXTURE_SESSION_KEY,
  activateCompletionFixture,
  activateFulfillmentPolicies,
  activateSchedulingFixture,
  api,
  createHouseholdFor,
  createPropertyFor,
  data,
  ensureFixtureZone,
  expect,
  mintPlatformAdmin,
  mintPrincipal,
  retireCompletionFixture,
  retireSchedulingFixture,
  seedVisit,
  test,
} from '../harness/index.js';
import type { TestPrincipal } from '../harness/index.js';

/**
 * FIX-TECH-013: `/earnings` against the REAL E2E composition (no `page.route` anywhere in this file:
 * the owner's no-mocked-server rule for journey specs). A technician completes a job through the
 * real routes (the FIX-HO-014 journey: a scheduled visit, a staff-made work order, a priced scope
 * (test data), a finding, a part, the after-work photo and the completion under the FIX-TECH-012
 * fixture version); the real `getMyEarnings` read is the oracle. No payout can exist in any
 * environment yet (G-COM-002-6), so the job shows "No payout recorded yet" and no amount; the
 * payout states are `tech-013-earnings-states.spec.ts`. Offline and reconnect are the browser's own
 * (`context.setOffline`), so the reconnect re-read meets the real server.
 */

interface WorkOrder {
  readonly id: string;
  readonly version: number;
}
interface Job {
  readonly technician: TestPrincipal;
  readonly workOrderId: string;
  version: number;
}

async function signIn(page: Page, principal: TestPrincipal): Promise<void> {
  await page.goto('/health');
  await page.evaluate(
    ([key, value]) => {
      sessionStorage.setItem(key, value);
    },
    [FIXTURE_SESSION_KEY, principal.token] as const,
  );
}

async function step(j: Job, operation: string, path: string, body: Record<string, unknown> = {}) {
  const answer = data<{ work_order: WorkOrder }>(
    await api(j.technician, 'POST', `/technician/work-orders/${j.workOrderId}${path}`, {
      expected_version: j.version,
      ...body,
    }),
    200,
    operation,
  );
  j.version = answer.work_order.version;
}

/** A job completed by its technician through the real routes. */
async function completedJob(): Promise<Job> {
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
  for (const move of ['en-route', 'arrived'])
    data(
      await api(
        visit.technician,
        'POST',
        `/technician/appointments/${visit.appointmentId}/${move}`,
        {},
      ),
      200,
      move,
    );
  const j: Job = { technician: visit.technician, workOrderId: made.id, version: made.version };
  await step(j, 'acceptWorkOrder', '/accept');
  await step(j, 'confirmScopeV2', '/scope/confirm/v2', {
    work_description: `Replace the trap ${String(Date.now())}`,
    price: {
      lines: [{ kind: 'LABOR', amount: { amount_minor: 12550, currency: 'USD' } }],
      total: { amount_minor: 12550, currency: 'USD' },
    },
  });
  await step(j, 'startWork', '/start');
  const now = new Date().toISOString();
  await step(j, 'recordTechnicianFinding', '/findings', {
    description: 'The trap was cracked.',
    observed_at: now,
  });
  await step(j, 'recordInstalledPart', '/parts', {
    description: 'P-trap, 1.5 inch',
    quantity: 1,
    installed_at: now,
    manufacturer: 'Acme Plumbing',
  });
  const base = `/technician/work-orders/${j.workOrderId}`;
  const size = 2048;
  const asked = data<{
    evidence: { id: string };
    upload: { upload_url: string; required_headers: Record<string, string> };
  }>(
    await api(j.technician, 'POST', `${base}/evidence`, {
      evidence_kind: 'AFTER',
      content_type: 'image/jpeg',
      size_bytes: size,
    }),
    201,
    'requestCompletionEvidenceUpload',
  );
  const headers = { ...asked.upload.required_headers };
  delete headers['content-length'];
  const put = await fetch(asked.upload.upload_url, {
    method: 'PUT',
    headers,
    body: Buffer.alloc(size, 0xff),
  });
  expect(put.ok).toBe(true);
  data(
    await api(j.technician, 'POST', `${base}/evidence/${asked.evidence.id}/attach`, {}),
    200,
    'attachCompletionEvidence',
  );
  j.version = data<WorkOrder>(
    await api(j.technician, 'GET', base),
    200,
    'getWorkOrderAsTechnician',
  ).version;
  await step(j, 'completeWork', '/complete');
  return j;
}

test.describe.serial('FIX-TECH-013: earnings against the real server', () => {
  test.setTimeout(240_000);
  let mine: Job;
  let theirs: Job;

  test.beforeAll(async () => {
    await activateFulfillmentPolicies();
    await activateSchedulingFixture();
    await activateCompletionFixture();
    mine = await completedJob();
    theirs = await completedJob();
  });

  test.afterAll(async () => {
    await retireCompletionFixture();
    await retireSchedulingFixture();
  });

  test('my completed job is listed with no payout recorded and no amount, exactly as the real read says; nothing is sent', async ({
    page,
    checkAccessibility,
  }) => {
    const sent: string[] = [];
    page.on('request', (request) => {
      if (
        request.method() !== 'GET' &&
        request.method() !== 'OPTIONS' &&
        request.url().startsWith(`${API_ORIGIN}/api/`)
      )
        sent.push(`${request.method()} ${new URL(request.url()).pathname}`);
    });
    await signIn(page, mine.technician);
    await page.goto('/earnings');
    await expect(page.getByRole('heading', { name: 'Earnings', level: 1 })).toBeVisible();
    const panel = page.getByTestId('earnings-panel');
    await expect(panel).toHaveAttribute('data-display', 'current');
    const contractorId = (await panel.getAttribute('data-contractor-id')) ?? '';
    const truth = data<{ jobs: { work_order_id: string; payouts: unknown[] }[] }>(
      await api(mine.technician, 'GET', `/technician/contractors/${contractorId}/earnings`),
      200,
      'getMyEarnings',
    );
    expect(truth.jobs.map((j) => j.work_order_id)).toContain(mine.workOrderId);
    expect(truth.jobs.map((j) => j.work_order_id)).not.toContain(theirs.workOrderId);
    const row = panel.locator(`[data-work-order-id="${mine.workOrderId}"]`);
    await expect(row.getByTestId('payout-none')).toHaveText('No payout recorded yet');
    await expect(panel.getByTestId('earnings-job')).toHaveCount(truth.jobs.length);
    await expect(panel.locator(`[data-work-order-id="${theirs.workOrderId}"]`)).toHaveCount(0);
    await expect(page.locator('main')).not.toContainText(/\$|USD|125\.50|12550/);
    await checkAccessibility();
    expect(sent).toEqual([]);
  });

  test("another technician's company path is refused like an unknown one", async () => {
    const theirsPanelCompany = data<{ memberships: { organization_id: string }[] }>(
      await api(theirs.technician, 'GET', '/me/organization-memberships'),
      200,
      'getOrganizationMemberships',
    ).memberships.map((m) => m.organization_id);
    const myCompanies = data<{ memberships: { organization_id: string }[] }>(
      await api(mine.technician, 'GET', '/me/organization-memberships'),
      200,
      'getOrganizationMemberships',
    ).memberships.map((m) => m.organization_id);
    for (const company of theirsPanelCompany.filter((c) => !myCompanies.includes(c))) {
      const refused = await api(
        mine.technician,
        'GET',
        `/technician/contractors/${company}/earnings`,
      );
      expect([refused.status, refused.body.error?.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    }
    const unknown = await api(
      mine.technician,
      'GET',
      '/technician/contractors/0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f/earnings',
    );
    expect([unknown.status, unknown.body.error?.code]).toEqual([403, 'AUTH_FORBIDDEN']);
  });

  test('offline marks the list "Not current"; reconnecting re-reads the real server and clears it', async ({
    page,
    context,
    checkAccessibility,
  }) => {
    await signIn(page, mine.technician);
    await page.goto('/earnings');
    const panel = page.getByTestId('earnings-panel');
    await expect(panel).toHaveAttribute('data-display', 'current');
    const reads: number[] = [];
    page.on('response', (response) => {
      if (/\/technician\/contractors\/[^/]+\/earnings$/.test(new URL(response.url()).pathname))
        reads.push(response.status());
    });
    await context.setOffline(true);
    await expect(panel).toHaveAttribute('data-display', 'stale');
    await expect(panel.getByTestId('earnings-stale')).toHaveAttribute('data-reason', 'offline');
    await expect(panel.getByTestId('earnings-stale')).toContainText('Not current.');
    await expect(panel.locator(`[data-work-order-id="${mine.workOrderId}"]`)).toHaveCount(1);
    await checkAccessibility();
    await context.setOffline(false);
    await expect(panel).toHaveAttribute('data-display', 'current');
    await expect(panel.getByTestId('earnings-stale')).toHaveCount(0);
    expect(reads).toEqual([200]);
  });
});
