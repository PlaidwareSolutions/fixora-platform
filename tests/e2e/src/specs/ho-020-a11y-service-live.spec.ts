import { readFileSync } from 'node:fs';

import type { Page } from '@playwright/test';

import {
  DESKTOP,
  PHONE,
  axe,
  collectReports,
  errorAssociation,
  keyboard,
  structural,
} from '../harness/a11y-baseline.js';
import {
  API_ORIGIN,
  FIXTURE_SESSION_KEY,
  WEB_ORIGIN,
  activateCompletionFixture,
  activateFulfillmentPolicies,
  activateSchedulingFixture,
  api,
  createHouseholdFor,
  createPropertyFor,
  concludedCase,
  data,
  ensureFixtureZone,
  ensureTrade,
  expect,
  mintMember,
  mintPlatformAdmin,
  mintPrincipal,
  registerFor,
  requestLines,
  retireCompletionFixture,
  retireSchedulingFixture,
  seedVisit,
  test,
} from '../harness/index.js';
import type { TestPrincipal } from '../harness/index.js';

/**
 * FIX-HO-020 AC-1 and AC-2 on the service screens, against the REAL E2E composition: no `page.route`
 * and no stub of the API origin in this file. It runs in the `technician` project because a visit
 * needs the scheduling, compliance and completion fixtures (the FIX-HO-011, FIX-HO-012 and
 * FIX-HO-014 live specs, whose helpers are copied here). The screens are the request page, the
 * scope page, the scope-change page and the completion page (before and after completion, the
 * problem form, the sign-off), checked with the agreed checks (plan D-2) at 320 and 1280 CSS px.
 *
 * AC-2: `scope_change_approved`, `service_signed_off` and `api_failed` carry the correlation id the
 * API received in `x-correlation-id` and echoed (`scope_change_rejected` is the same call site); no
 * report carries an id of the request, work order, change or household, or any words of the visit.
 * The feedback section and `review_submitted` are proved in `ho-014-feedback.spec.ts`: the E2E
 * composition does not feed Engagement's consumers, so no feedback request follows a live sign-off
 * (plan G-HO-020-4).
 */

interface WorkOrder {
  readonly id: string;
  readonly version: number;
  readonly state: string;
}
interface Visit {
  readonly owner: TestPrincipal;
  readonly householdId: string;
  readonly requestId: string;
  readonly technician: TestPrincipal;
  readonly workOrderId: string;
  version: number;
}
interface Exchange {
  readonly method: string;
  readonly path: string;
  readonly status: number;
  readonly sent: string | undefined;
  readonly echoed: string | undefined;
}

const FINDING = 'The trap under the kitchen sink was cracked.';
const PART = 'P-trap, 1.5 inch';
/** The fields a report may hold (the reporter's allow-list, `apps/homeowner/src/lib/reporting.ts`). */
const REPORT_FIELDS = [
  'kind',
  'name',
  'route',
  'code',
  'state',
  'correlationId',
  'operation',
  'app',
  'version',
  'sessionId',
];

async function signIn(page: Page, principal: TestPrincipal): Promise<void> {
  await page.goto(`${WEB_ORIGIN}/health`);
  await page.evaluate(
    ([key, value]) => {
      sessionStorage.setItem(key, value);
    },
    [FIXTURE_SESSION_KEY, principal.token] as const,
  );
}

/** Every API answer the page got, with the correlation id it sent and the one the API echoed. */
function exchanges(page: Page): Exchange[] {
  const seen: Exchange[] = [];
  page.on('response', (response) => {
    const request = response.request();
    if (!request.url().startsWith(`${API_ORIGIN}/api/`) || request.method() === 'OPTIONS') return;
    seen.push({
      method: request.method(),
      path: new URL(request.url()).pathname,
      status: response.status(),
      sent: request.headers()['x-correlation-id'],
      echoed: response.headers()['x-correlation-id'],
    });
  });
  return seen;
}

/** The checks of plan D-2 that need no submit: A1 to A5 and A10 at both widths, A6 at 1280. */
async function checked(page: Page, ready: () => Promise<void>): Promise<void> {
  for (const size of [PHONE, DESKTOP]) {
    await page.setViewportSize(size);
    await ready();
    expect(await axe(page)).toEqual([]);
    expect(await structural(page, size === PHONE)).toEqual([]);
  }
  expect(await keyboard(page)).toEqual([]);
}

/** A scheduled visit (real routes), its work order created by staff, on site, work started on a priced scope. */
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
  await step(v, 'acceptWorkOrder', '/accept');
  // FIX-TECH-021 D-1, D-2: every scope carries a price (TEST DATA)
  await step(v, 'confirmScopeV2', '/scope/confirm/v2', {
    work_description: `Replace the trap ${String(Date.now())}`,
    price: {
      lines: [{ kind: 'LABOR', amount: { amount_minor: 12550, currency: 'USD' } }],
      total: { amount_minor: 12550, currency: 'USD' },
    },
  });
  await step(v, 'startWork', '/start');
  return v;
}

async function step(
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
  await step(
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

/** The finding, the part, the after-work photo and the completion, all through the real routes. */
async function complete(v: Visit): Promise<void> {
  const now = new Date().toISOString();
  await step(v, 'recordTechnicianFinding', '/findings', { description: FINDING, observed_at: now });
  await step(v, 'recordInstalledPart', '/parts', {
    description: PART,
    quantity: 1,
    installed_at: now,
    manufacturer: 'Acme Plumbing',
  });
  const base = `/technician/work-orders/${v.workOrderId}`;
  const size = 2048;
  const asked = data<{
    evidence: { id: string };
    upload: { upload_url: string; required_headers: Record<string, string> };
  }>(
    await api(v.technician, 'POST', `${base}/evidence`, {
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
    await api(v.technician, 'POST', `${base}/evidence/${asked.evidence.id}/attach`, {}),
    200,
    'attachCompletionEvidence',
  );
  v.version = data<WorkOrder>(
    await api(v.technician, 'GET', base),
    200,
    'getWorkOrderAsTechnician',
  ).version;
  await step(v, 'completeWork', '/complete');
}

/** The report of this name, once the page has sent it. */
async function reported(
  reports: Record<string, string>[],
  name: string,
): Promise<Record<string, string>> {
  await expect.poll(() => reports.some((r) => r.name === name)).toBe(true);
  const report = reports.find((r) => r.name === name);
  if (report === undefined) throw new Error(`no ${name} report`);
  return report;
}

/**
 * AC-2, the server half: the API wrote exactly one line for this operation and
 * correlation id, with its answer, by id and pattern only (never a word or an id of the visit).
 */
async function inServerTelemetry(
  correlationId: string | undefined,
  operation: string,
  status: number,
): Promise<void> {
  expect(correlationId).toMatch(/^[0-9a-f-]{36}$/);
  // the reads of one page load share an id, so the line is found by its operation too
  const lines = () => requestLines(correlationId ?? '').filter((l) => l.operation_id === operation);
  await expect.poll(() => lines().length).toBe(1);
  const [line] = lines();
  expect(line?.status).toBe(status);
  expect(String(line?.route)).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}/);
}

/** AC-2: the event carries the correlation id of the one command it describes, sent and echoed. */
function sameCorrelation(report: Record<string, string>, seen: Exchange[], suffix: string): void {
  const command = seen.filter((e) => e.method === 'POST' && e.path.endsWith(suffix));
  const answered = command.filter((e) => e.status === 200 || e.status === 201);
  expect(answered).toHaveLength(1);
  const [one] = answered;
  expect(report.correlationId).toBe(one?.sent);
  expect(report.correlationId).toBe(one?.echoed);
}

/** AC-3: only the allowed fields, and no id or words of the visit in any report. */
function nothingPersonal(reports: Record<string, string>[], secrets: string[]): void {
  expect(reports.length).toBeGreaterThan(0);
  for (const report of reports) {
    expect(Object.keys(report).filter((key) => !REPORT_FIELDS.includes(key))).toEqual([]);
    expect(report.app).toBe('homeowner');
  }
  const text = JSON.stringify(reports);
  for (const secret of secrets) expect(text).not.toContain(secret);
}

test.describe
  .serial('FIX-HO-020 accessibility and telemetry of the service screens (real server)', () => {
  test.setTimeout(240_000);

  test.beforeAll(async () => {
    await activateFulfillmentPolicies();
    await activateSchedulingFixture();
    await activateCompletionFixture();
  });

  test.afterAll(async () => {
    await retireCompletionFixture();
    await retireSchedulingFixture();
  });

  test('the booking page passes the checks at each of its steps; booking_request_sent carries the correlation id of the request the API created', async ({
    page,
  }) => {
    await ensureFixtureZone();
    const staff = await mintPlatformAdmin();
    await ensureTrade(staff, 'PLUMBING');
    const owner = await mintPrincipal('homeowner');
    await registerFor(owner);
    const caseId = await concludedCase(owner, staff, 'PLUMBING');
    const unready = await concludedCase(owner, staff);
    await signIn(page, owner);
    const reports = collectReports(page);
    const seen = exchanges(page);

    await page.goto(`${WEB_ORIGIN}/diagnose/book?case=${unready}`);
    await checked(page, async () => {
      await expect(page.getByTestId('booking-no-offer')).toBeVisible();
    });
    await page.goto(`${WEB_ORIGIN}/diagnose/book?case=${caseId}`);
    await checked(page, async () => {
      await expect(page.getByTestId('booking-window').first()).toBeVisible();
    });
    await page.getByTestId('booking-window').first().check();
    await page.getByTestId('booking-review-button').click();
    await checked(page, async () => {
      await expect(page.getByTestId('booking-review')).toBeVisible();
    });
    // the send fails before it reaches Fixora: the page keeps its heading and says so
    await page.context().setOffline(true);
    await page.getByTestId('booking-send').click();
    await expect(page.locator('main [role="alert"][data-state]')).toBeVisible();
    expect(await axe(page)).toEqual([]);
    expect(await structural(page, false)).toEqual([]);
    await page.context().setOffline(false);
    await page.getByRole('button', { name: 'Try again' }).click();
    await page.getByTestId('booking-send').click();
    await expect(page).toHaveURL(/\/diagnose\/request\?request=[0-9a-f-]{36}$/);
    const requestId = new URL(page.url()).searchParams.get('request') ?? '';
    const sent = await reported(reports, 'booking_request_sent');
    sameCorrelation(sent, seen, '/service-requests');
    await inServerTelemetry(sent.correlationId, 'createServiceRequest', 201);
    nothingPersonal(reports, [caseId, unready, requestId, 'PLUMBING', owner.subject]);
  });

  test('the request page, the scope page and the scope-change page pass the checks; scope_change_viewed, then scope_change_approved with the correlation id of the approve the API answered', async ({
    page,
  }) => {
    const v = await workInProgress();
    const proposal = await requestChange(v);
    await signIn(page, v.owner);
    const reports = collectReports(page);
    const seen = exchanges(page);

    await page.goto(`${WEB_ORIGIN}/diagnose/request?request=${v.requestId}`);
    await checked(page, async () => {
      await expect(page.getByTestId('service-work-title')).toHaveText(
        'A change to the scope of work is waiting for an answer',
      );
    });
    await page.goto(`${WEB_ORIGIN}/service/${v.requestId}/scope`);
    await checked(page, async () => {
      await expect(page.getByTestId('scope-current')).toBeVisible();
    });
    await page.goto(`${WEB_ORIGIN}/service/${v.requestId}/scope-change`);
    await checked(page, async () => {
      await expect(page.getByTestId('change-proposed-text')).toHaveText(proposal);
    });
    const viewed = await reported(reports, 'scope_change_viewed');
    expect(viewed.route).toBe('/service/[requestId]/scope-change');
    expect(viewed.correlationId).toBeUndefined();

    // the confirm state is checked too; then the approval, recorded by the real server
    await page.getByTestId('change-approve').click();
    await expect(page.getByTestId('change-confirm')).toHaveAttribute('data-answer', 'approve');
    expect(await axe(page)).toEqual([]);
    expect(await structural(page, false)).toEqual([]);
    await page.getByTestId('change-confirm-send').click();
    await expect(page.getByTestId('change-outcome')).toHaveText(
      'Fixora recorded your approval of the change.',
    );
    const approved = await reported(reports, 'scope_change_approved');
    sameCorrelation(approved, seen, '/approve');
    await inServerTelemetry(approved.correlationId, 'approveScopeChange', 200);
    expect(reports.some((r) => r.name === 'scope_change_rejected')).toBe(false);

    const pendingIds = seen
      .map((e) => /\/scope-changes\/([0-9a-f-]{36})\//.exec(e.path)?.[1])
      .filter((id): id is string => id !== undefined);
    expect(pendingIds.length).toBeGreaterThan(0);
    nothingPersonal(reports, [proposal, v.requestId, v.workOrderId, v.householdId, ...pendingIds]);
  });

  test('the completion page passes the checks before and after completion; the problem form names its error; service_signed_off carries the correlation id of the sign-off', async ({
    page,
  }) => {
    const v = await workInProgress();
    await signIn(page, v.owner);
    const reports = collectReports(page);
    const seen = exchanges(page);
    const completePage = `${WEB_ORIGIN}/service/${v.requestId}/complete`;

    await page.goto(completePage);
    await checked(page, async () => {
      await expect(page.getByTestId('completion-not-complete')).toBeVisible();
    });

    await complete(v);
    await page.goto(completePage);
    await checked(page, async () => {
      await expect(page.getByTestId('completion-finding-text')).toHaveText(FINDING);
    });

    // A7, A8: the problem form sent empty names its error on the field and announces it
    await page.getByTestId('completion-problem-open').click();
    await page.getByTestId('completion-problem-review').click();
    expect(await errorAssociation(page)).toEqual([]);
    expect(await axe(page)).toEqual([]);
    await page.getByTestId('completion-problem-cancel').click();

    // the sign-off, recorded by the real server
    await page.getByTestId('completion-signoff-choose').click();
    await expect(page.getByRole('heading', { name: 'You are about to sign off' })).toBeFocused();
    expect(await axe(page)).toEqual([]);
    await page.getByTestId('completion-signoff-send').click();
    await expect(page.getByTestId('completion-action-notice')).toHaveText(
      'Fixora recorded your sign-off.',
    );
    const signed = await reported(reports, 'service_signed_off');
    sameCorrelation(signed, seen, '/signoff');
    await inServerTelemetry(signed.correlationId, 'recordCustomerSignoffAsHomeowner', 200);
    // the page after the sign-off (the decision recorded, nothing more offered)
    await checked(page, async () => {
      await expect(page.getByTestId('completion-signoff-not-offered')).toBeVisible();
    });
    nothingPersonal(reports, [
      FINDING,
      PART,
      'Acme Plumbing',
      v.requestId,
      v.workOrderId,
      v.householdId,
    ]);
  });

  test('changing the address of a home with an open visit is warned about, not blocked', async ({
    page,
  }) => {
    const owner = await mintPrincipal('homeowner');
    const propertyId = await createPropertyFor(owner, await createHouseholdFor(owner));
    await signIn(page, owner);
    const url = `${WEB_ORIGIN}/property/address?property=${propertyId}`;
    await page.goto(url);
    await expect(page.getByRole('button', { name: 'Save the address' })).toBeEnabled();
    await expect(page.getByTestId('open-visit')).toHaveCount(0);

    const made = data<{ diagnostic_case_id: string }>(
      await api(owner, 'POST', '/diagnostics', { property_id: propertyId }),
      201,
      'createDiagnosticCase',
    );
    await seedVisit({
      requester: owner,
      propertyId,
      withRegion: true,
      diagnosticCaseId: made.diagnostic_case_id,
    });
    await page.goto(url);
    await checked(page, async () => {
      await expect(page.getByTestId('open-visit')).toContainText('A visit is booked at this home.');
    });
    await expect(page.getByRole('button', { name: 'Save the address' })).toBeEnabled();
  });

  test('the calendar opens on the visit, passes the checks and leads to it; the saved file holds its window and stays on the device', async ({
    page,
  }) => {
    const owner = await mintPrincipal('homeowner');
    const propertyId = await createPropertyFor(owner, await createHouseholdFor(owner));
    // the pages find a request through its case, as a real one has
    const made = data<{ diagnostic_case_id: string }>(
      await api(owner, 'POST', '/diagnostics', { property_id: propertyId }),
      201,
      'createDiagnosticCase',
    );
    const visit = await seedVisit({
      requester: owner,
      propertyId,
      withRegion: true,
      diagnosticCaseId: made.diagnostic_case_id,
      daysAhead: true,
    });
    const held = data<{ window_starts_at: string; window_ends_at: string }>(
      await api(owner, 'GET', `/appointments/${visit.appointmentId}`),
      200,
      'getAppointment',
    );
    await signIn(page, owner);
    await page.goto(`${WEB_ORIGIN}/calendar`);
    const card = page.getByTestId('calendar-visit');
    await checked(page, async () => {
      await expect(card).toHaveCount(1);
    });
    await expect(card).toContainText('Visit scheduled');
    const chosen = page.locator('.calendar-week button[aria-pressed="true"]');
    await expect(chosen).toHaveAccessibleName(/, 1 visit$/);

    const seen = exchanges(page);
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      card.getByRole('button', { name: 'Save to my own calendar' }).click(),
    ]);
    expect(download.suggestedFilename()).toMatch(/^fixora-visit-\d{4}-\d{2}-\d{2}\.ics$/);
    const file = readFileSync(await download.path(), 'utf8');
    const stamp = (iso: string) => new Date(iso).toISOString().replace(/[-:]|\.\d{3}/g, '');
    expect(file).toContain(`DTSTART:${stamp(held.window_starts_at)}`);
    expect(file).toContain(`DTEND:${stamp(held.window_ends_at)}`);
    expect(seen).toEqual([]);

    // another week holds nothing; "Next visit" or "Today" and the arrows lead back
    await page.getByRole('button', { name: 'Previous week' }).click();
    await expect(page.getByTestId('calendar-empty')).toContainText('No open visit on this day.');
    await page.getByRole('button', { name: 'Next visit' }).click();
    await expect(card).toHaveCount(1);
    // it was the last one, so its button is gone and the focus stands on the day
    await expect(page.getByRole('button', { name: 'Next visit' })).toHaveCount(0);
    await expect(page.locator('#calendar-chosen')).toBeFocused();
    await card.getByRole('link', { name: 'View service' }).click();
    await expect(page).toHaveURL(new RegExp(`/diagnose/request\\?request=${visit.requestId}$`));
  });

  test('a refused read: api_failed carries the operation, the failure kind, the view state and the correlation id the API received; never a server error code or an id', async ({
    page,
  }) => {
    const v = await workInProgress();
    await complete(v);
    const member = await mintMember(v.householdId);
    await signIn(page, member);
    const reports = collectReports(page);
    const seen = exchanges(page);
    await page.goto(`${WEB_ORIGIN}/service/${v.requestId}/complete`);
    await checked(page, async () => {
      await expect(page.locator('[data-state="forbidden"]')).toBeVisible();
    });
    await reported(reports, 'api_failed');
    const refused = seen.filter((e) => e.status === 403);
    expect(refused.length).toBeGreaterThan(0);
    for (const failed of reports.filter((r) => r.name === 'api_failed')) {
      expect(failed).toMatchObject({ kind: 'error', code: 'api', state: 'forbidden' });
      expect(failed.operation).toMatch(/^[a-zA-Z]+$/);
      const exchange = refused.find((e) => e.sent === failed.correlationId);
      expect(exchange?.echoed).toBe(failed.correlationId);
      await inServerTelemetry(failed.correlationId, failed.operation ?? '', 403);
    }
    expect(JSON.stringify(reports)).not.toContain('AUTH_FORBIDDEN');
    nothingPersonal(reports, [FINDING, v.requestId, v.workOrderId, v.householdId]);
  });
});
