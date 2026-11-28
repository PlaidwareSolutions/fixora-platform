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
  drainOutbox,
  ensureFixtureZone,
  expect,
  fulfillmentRows,
  mintPlatformAdmin,
  mintPrincipal,
  retireCompletionFixture,
  retireSchedulingFixture,
  rowsByCorrelation,
  seedVisit,
  setFulfillmentConsumers,
  test,
} from '../harness/index.js';
import type { TestPrincipal } from '../harness/index.js';

/**
 * FIX-TECH-012 against the REAL E2E composition (plan section 5, AC-1 to AC-3): no `page.route` and
 * no stub of the API origin anywhere in this file (founder round 20). The visit arrives through the
 * real Fulfillment routes, the work order is created by the real staff route, work is started and the
 * photo attached through the real routes (the photo's bytes go to the loopback store), and the
 * completion conditions are a FIXTURE version of `service.completion-evidence` (test data: one
 * after-work photo; OD-W5-08's list is not supplied) authored through Trust & Risk's own commands.
 * The real `getCompletionEvidence` read, the outbox rows of the request's correlation and the
 * Fulfillment rows are the oracles. Fulfillment's real `WORK_COMPLETED` consumer ends the assignment.
 */

interface WorkOrder {
  readonly id: string;
  readonly version: number;
}
interface Statement {
  readonly can_complete_work: boolean;
  readonly work_order_version: number;
  readonly completion_check: {
    readonly status: string;
    readonly missing_kinds: string[];
    readonly required_evidence: {
      evidence_kind: string;
      minimum: number;
      verified_count: number;
    }[];
  };
}
interface Job {
  readonly requestId: string;
  readonly technician: TestPrincipal;
  readonly workOrder: WorkOrder;
}

async function signIn(page: Page, token: string): Promise<void> {
  await page.goto('/health');
  await page.evaluate(
    ([key, value]) => {
      sessionStorage.setItem(key, value);
    },
    [FIXTURE_SESSION_KEY, token] as const,
  );
}

/** Every POST the page made to the API (path after the work order, status, correlation sent). */
function writes(page: Page): { path: string; status: number; correlation: string }[] {
  const seen: { path: string; status: number; correlation: string }[] = [];
  page.on('response', (response) => {
    const request = response.request();
    const url = request.url();
    if (request.method() === 'POST' && url.startsWith(`${API_ORIGIN}/api/`)) {
      seen.push({
        path: new URL(url).pathname.replace(/^\/api\/v1\/technician\/work-orders\/[^/]+/, ''),
        status: response.status(),
        correlation: request.headers()['x-correlation-id'] ?? '',
      });
    }
  });
  return seen;
}

async function arrivedJob(): Promise<Job> {
  await ensureFixtureZone();
  const owner = await mintPrincipal('homeowner');
  const householdId = await createHouseholdFor(owner);
  const propertyId = await createPropertyFor(owner, householdId);
  const visit = await seedVisit({ requester: owner, propertyId });
  const assignments = data<{ assignments: { id: string; service_request_id: string }[] }>(
    await api(visit.technician, 'GET', '/technician/assignments'),
    200,
    'listMyAssignments',
  ).assignments;
  const assignment = assignments.find((a) => a.service_request_id === visit.requestId);
  if (assignment === undefined) throw new Error('the accepted job is not listed');
  const staff = await mintPlatformAdmin();
  const made = data<{ work_order: WorkOrder }>(
    await api(staff, 'POST', '/manage/work-orders', { assignment_id: assignment.id }),
    201,
    'createWorkOrder',
  ).work_order;
  for (const step of ['en-route', 'arrived']) {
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
  }
  return { requestId: visit.requestId, technician: visit.technician, workOrder: made };
}

const base = (job: Job) => `/technician/work-orders/${job.workOrder.id}`;

async function statement(job: Job): Promise<Statement> {
  return data<Statement>(
    await api(job.technician, 'GET', `${base(job)}/evidence`),
    200,
    'getCompletionEvidence',
  );
}

/** Accepted, the scope confirmed and work started, all through the real routes. */
async function inProgressByApi(job: Job): Promise<void> {
  let version = job.workOrder.version;
  const step = async (operation: string, path: string, body: Record<string, unknown> = {}) => {
    const answer = data<{ work_order: WorkOrder }>(
      await api(job.technician, 'POST', `${base(job)}${path}`, {
        expected_version: version,
        ...body,
      }),
      200,
      operation,
    );
    version = answer.work_order.version;
  };
  await step('acceptWorkOrder', '/accept');
  // FIX-TECH-021 D-1, D-2: every scope carries a price (TEST DATA)
  await step('confirmScopeV2', '/scope/confirm/v2', {
    work_description: `Replace the trap ${String(Date.now())}`,
    price: {
      lines: [{ kind: 'LABOR', amount: { amount_minor: 12550, currency: 'USD' } }],
      total: { amount_minor: 12550, currency: 'USD' },
    },
  });
  await step('startWork', '/start');
}

/** One after-work photo attached through the real routes: a slot, the bytes to storage, attach. */
async function attachAfterPhoto(job: Job): Promise<void> {
  const size = 2048;
  const asked = data<{
    evidence: { id: string };
    upload: { upload_url: string; required_headers: Record<string, string> };
  }>(
    await api(job.technician, 'POST', `${base(job)}/evidence`, {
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
    await api(job.technician, 'POST', `${base(job)}/evidence/${asked.evidence.id}/attach`, {}),
    200,
    'attachCompletionEvidence',
  );
}

test.describe.serial('FIX-TECH-012 Complete work on the real server', () => {
  test.setTimeout(180_000);

  test.beforeAll(async () => {
    await activateFulfillmentPolicies();
    await activateSchedulingFixture();
  });

  test.afterAll(async () => {
    await retireCompletionFixture();
    await setFulfillmentConsumers(false);
    await retireSchedulingFixture();
  });

  test('OD-W5-08 placeholder: with no completion version active the screen shows the fail-closed refusal and offers nothing', async ({
    page,
    checkAccessibility,
  }) => {
    await retireCompletionFixture();
    const job = await arrivedJob();
    await inProgressByApi(job);
    expect((await statement(job)).completion_check.status).toBe('CONDITIONS_UNCONFIGURED');
    await signIn(page, job.technician.token);
    const seen = writes(page);
    await page.goto(`/jobs/${job.requestId}/complete`);
    await expect(page.getByTestId('completion-status-text')).toHaveAttribute(
      'data-status',
      'CONDITIONS_UNCONFIGURED',
    );
    await expect(page.getByTestId('completion-status-text')).toContainText(
      'has not set up what completing a job needs yet',
    );
    await expect(page.getByTestId('completion-open')).toHaveCount(0);
    await checkAccessibility();
    expect(seen).toEqual([]);
  });

  test('AC-2: with the photo missing the server says what is still needed; the screen lists it and offers no completion', async ({
    page,
    checkAccessibility,
  }) => {
    await activateCompletionFixture();
    const job = await arrivedJob();
    await inProgressByApi(job);
    expect(await statement(job)).toMatchObject({
      can_complete_work: false,
      completion_check: {
        status: 'CONDITIONS_NOT_MET',
        missing_kinds: ['AFTER'],
        required_evidence: [{ evidence_kind: 'AFTER', minimum: 1, verified_count: 0 }],
      },
    });
    await signIn(page, job.technician.token);
    const seen = writes(page);
    await page.goto(`/jobs/${job.requestId}/complete`);
    await expect(page.getByTestId('completion-missing')).toContainText(
      'Still needed: photos of after work.',
    );
    const need = page.getByTestId('completion-need');
    await expect(need).toHaveCount(1);
    await expect(need).toHaveAttribute('data-missing', 'true');
    await expect(need).toContainText('After work photos: at least 1. Fixora holds 0.');
    await expect(page.getByTestId('completion-open')).toHaveCount(0);
    await checkAccessibility();
    expect(seen).toEqual([]);
    // the link to add photos goes to the evidence screen of the same job
    await page.getByTestId('completion-add-photos').click();
    await expect(page).toHaveURL(new RegExp(`/jobs/${job.requestId}/evidence$`));
  });

  test('AC-1 and AC-3: from the scope screen, confirm then complete sends one request; WORK_COMPLETED is published; the assignment ends and the job closes for the technician', async ({
    page,
    checkAccessibility,
  }) => {
    await activateCompletionFixture();
    await setFulfillmentConsumers(true);
    const job = await arrivedJob();
    await inProgressByApi(job);
    await attachAfterPhoto(job);
    const before = await statement(job);
    expect(before).toMatchObject({
      can_complete_work: true,
      completion_check: { status: 'READY', missing_kinds: [] },
    });
    await signIn(page, job.technician.token);
    const seen = writes(page);

    await page.goto(`/jobs/${job.requestId}/scope`);
    await page.getByTestId('scope-complete-link').click();
    await expect(page).toHaveURL(new RegExp(`/jobs/${job.requestId}/complete$`));
    await expect(page.getByTestId('completion-status-text')).toHaveAttribute(
      'data-status',
      'READY',
    );
    await expect(page.getByTestId('completion-need')).toHaveAttribute('data-missing', 'false');
    await checkAccessibility();

    // D-4: opening the confirm state sends nothing; Not now closes it and sends nothing
    await page.getByTestId('completion-open').click();
    await expect(page.getByTestId('completion-confirm')).toBeVisible();
    await expect(
      page.getByRole('heading', { name: 'Complete the work on this job?' }),
    ).toBeFocused();
    await checkAccessibility();
    await page.getByTestId('completion-confirm-no').click();
    await expect(page.getByTestId('completion-confirm')).toHaveCount(0);
    await expect(page.getByTestId('completion-open')).toBeFocused();
    expect(seen).toEqual([]);

    // confirm: exactly one completion request
    await page.getByTestId('completion-open').click();
    await page.getByTestId('completion-confirm-yes').click();
    await expect(page.getByTestId('completion-result')).toContainText(
      'Work completed. Fixora confirmed it.',
    );
    await expect(page.getByTestId('completion-result')).toContainText('waits for the homeowner');
    await expect(page.getByTestId('completion-result')).toBeFocused();
    expect(seen.map((s) => [s.path, s.status])).toEqual([['/complete', 200]]);
    // after the answer no job data is drawn
    await expect(page.getByTestId('completion-need')).toHaveCount(0);
    await checkAccessibility();

    // AC-1: the event, through the server's outbox, under the browser's correlation
    const correlation = seen[0]?.correlation ?? '';
    expect(correlation).toMatch(/^[0-9a-f-]{36}$/);
    const rows = await rowsByCorrelation(correlation);
    expect(rows.outbox.map((r) => r.event_type)).toContain(
      'fixora.service_execution.work_completed',
    );
    expect(rows.audit.map((r) => r.action)).toContain('work-order.complete');

    // AC-3: Fulfillment's consumer ends the assignment; the server now refuses the technician
    await drainOutbox();
    expect((await fulfillmentRows(job.requestId)).live_assignments).toBe(0);
    expect((await api(job.technician, 'GET', `${base(job)}/evidence`)).status).toBe(403);
    expect((await api(job.technician, 'GET', `${base(job)}/scope`)).status).toBe(403);
    await page.getByTestId('completion-refresh').click();
    await expect(
      page.locator('[data-testid="completion-absent"], [data-testid="completion-refused"]'),
    ).toBeVisible();
    await page.goto(`/jobs/${job.requestId}/scope`);
    await expect(
      page.locator('[data-testid="scope-absent"], [data-testid="scope-refused"]'),
    ).toBeVisible();
    await page.goto(`/jobs/${job.requestId}/brief`);
    await expect(page.locator('[data-state="brief_unavailable"]')).toBeVisible();
    await checkAccessibility();
  });

  test('a stranger is offered nothing; the real read refuses them', async ({ page }) => {
    const job = await arrivedJob();
    await inProgressByApi(job);
    const other = await arrivedJob();
    await signIn(page, other.technician.token);
    await page.goto(`/jobs/${job.requestId}/complete`);
    await expect(page.getByTestId('completion-absent')).toBeVisible();
    await expect(page.getByTestId('completion-open')).toHaveCount(0);
    expect((await api(other.technician, 'GET', `${base(job)}/evidence`)).status).toBe(403);
  });
});
