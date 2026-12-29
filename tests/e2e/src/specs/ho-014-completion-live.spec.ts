import type { Page } from '@playwright/test';

import {
  API_ORIGIN,
  FIXTURE_SESSION_KEY,
  OPERATIONS_ORIGIN,
  WEB_ORIGIN,
  activateCompletionFixture,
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
  retireCompletionFixture,
  retireSchedulingFixture,
  seedVisit,
  startStaffProvider,
  test,
} from '../harness/index.js';
import type { TestPrincipal } from '../harness/index.js';

/**
 * FIX-HO-014 Part 1 against the REAL E2E composition (plan D-9): no `page.route` and no stub of the
 * API origin anywhere in this file (founder round 20). It runs in the `technician` project because
 * `seedVisit` needs the scheduling and compliance fixtures (FIX-HO-011 D-11) and opens the HOMEOWNER
 * app at its own origin. The technician records a finding and a part, attaches the after-work photo
 * and completes the work through the real routes (the completion conditions are the FIX-TECH-012
 * fixture version, test data), on a PRICED scope (FIX-TECH-021, test data). The real reads are the
 * oracles. Hand-offs H-6 and H-8: the creator signs off and reports a problem through the real
 * routes (the E2E composition serves the interim statement version, as the bootstrap does outside
 * production); a stale version, the recent sign-in and the text bound meet the real server.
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

interface ConcernPage {
  readonly concerns: { work_order_id: string; statement: string }[];
  readonly next_after: string | null;
}

const FINDING = 'The trap under the kitchen sink was cracked.';
const PART = 'P-trap, 1.5 inch';

async function signIn(page: Page, principal: TestPrincipal): Promise<void> {
  await page.goto(`${WEB_ORIGIN}/health`);
  await page.evaluate(
    ([key, value]) => {
      sessionStorage.setItem(key, value);
    },
    [FIXTURE_SESSION_KEY, principal.token] as const,
  );
}

/** Every non-GET request the page sent to the API (no stub is installed). */
function writes(page: Page): string[] {
  const seen: string[] = [];
  page.on('request', (request) => {
    if (request.method() !== 'GET' && request.url().startsWith(`${API_ORIGIN}/api/`)) {
      seen.push(`${request.method()} ${new URL(request.url()).pathname}`);
    }
  });
  return seen;
}

/** Every completed-work read the page made, by path suffix. */
function recordReads(page: Page): string[] {
  const seen: string[] = [];
  page.on('request', (request) => {
    const url = request.url();
    if (
      request.method() === 'GET' &&
      url.startsWith(`${API_ORIGIN}/api/v1/work-orders/`) &&
      /\/(findings|parts|outcome)$/.test(url)
    ) {
      seen.push(new URL(url).pathname.replace(/^.*\//, ''));
    }
  });
  return seen;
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
  // FIX-TECH-021 D-1, D-2: every scope carries a price (TEST DATA); the page must show none of it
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
): Promise<void> {
  const answer = data<{ work_order: WorkOrder }>(
    await api(v.technician, 'POST', `/technician/work-orders/${v.workOrderId}${path}`, {
      expected_version: v.version,
      ...body,
    }),
    200,
    operation,
  );
  v.version = answer.work_order.version;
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
  const current = data<WorkOrder>(
    await api(v.technician, 'GET', base),
    200,
    'getWorkOrderAsTechnician',
  );
  v.version = current.version;
  await step(v, 'completeWork', '/complete');
}

const completePage = (v: Visit) => `${WEB_ORIGIN}/service/${v.requestId}/complete`;

test.describe.serial('FIX-HO-014 Part 1: the completion page on the real server', () => {
  test.setTimeout(180_000);

  test.beforeAll(async () => {
    await activateFulfillmentPolicies();
    await activateSchedulingFixture();
    await activateCompletionFixture();
  });

  test.afterAll(async () => {
    await retireCompletionFixture();
    await retireSchedulingFixture();
  });

  test('D-4: before completion the page says so and reads no record; the real record read refuses the creator', async ({
    page,
    checkAccessibility,
  }) => {
    const v = await workInProgress();
    const early = await api(v.owner, 'GET', `/work-orders/${v.workOrderId}/findings`);
    expect(early.status).toBe(403);
    await signIn(page, v.owner);
    const reads = recordReads(page);
    const sent = writes(page);
    await page.goto(completePage(v));
    await expect(page.getByTestId('completion-not-complete')).toBeVisible();
    await expect(page.getByTestId('service-work')).toHaveAttribute('data-outcome', 'in_progress');
    await checkAccessibility();
    expect(reads).toEqual([]);
    expect(sent).toEqual([]);
  });

  test('AC-1, AC-4: the creator opens the page from the request page and reads the technician record, labelled, with no amount although the scope is priced; nothing is sent', async ({
    page,
    checkAccessibility,
  }) => {
    const v = await workInProgress();
    await complete(v);
    await signIn(page, v.owner);
    const sent = writes(page);
    await page.goto(`${WEB_ORIGIN}/diagnose/request?request=${v.requestId}`);
    await expect(page.getByTestId('service-work')).toHaveAttribute('data-outcome', 'completed');
    await page.getByTestId('service-work-complete-link').click();
    await expect(page).toHaveURL(completePage(v));
    await expect(page.getByTestId('completion-finding-text')).toHaveText(FINDING);
    await expect(page.getByTestId('completion-part-text')).toHaveText(PART);
    await expect(page.getByTestId('completion-part')).toContainText('Make: Acme Plumbing');
    await expect(page.getByTestId('completion-separate')).toContainText(
      'separate from the preliminary result of your diagnosis',
    );
    await expect(page.getByTestId('completion-no-outcome')).toBeVisible();
    // H-6, H-8: the real read offers the creator both controls; nothing is sent until one is used
    await expect(page.getByTestId('completion-signoff-choose')).toBeVisible();
    await expect(page.getByTestId('completion-problem-open')).toBeVisible();
    // W7-C10 and FIX-TECH-021 H-5: the scope holds 125.50 USD; no amount reaches the page
    await expect(page.locator('main')).not.toContainText(/price|amount|\$|USD|\b125\b|\b12550\b/i);
    await expect(page.locator('main form, main textarea')).toHaveCount(0);
    await checkAccessibility();
    expect(sent).toEqual([]);
    // the page and the real read agree
    const real = data<{ findings: { description: string }[] }>(
      await api(v.owner, 'GET', `/work-orders/${v.workOrderId}/findings`),
      200,
      'getTechnicianFindingsAsHomeowner',
    );
    expect(real.findings.map((f) => f.description)).toEqual([FINDING]);
  });

  test('AC-3: a household member who did not book sees the refusal while the real route answers 403; another household is refused alike', async ({
    page,
    checkAccessibility,
  }) => {
    const v = await workInProgress();
    await complete(v);
    const member = await mintMember(v.householdId);
    for (const suffix of ['findings', 'parts', 'outcome']) {
      const refused = await api(member, 'GET', `/work-orders/${v.workOrderId}/${suffix}`);
      expect([suffix, refused.status, JSON.stringify(refused.body)]).toEqual([
        suffix,
        403,
        expect.stringContaining('AUTH_FORBIDDEN'),
      ]);
    }
    await signIn(page, member);
    const sent = writes(page);
    await page.goto(completePage(v));
    await expect(page.locator('[data-state="forbidden"]')).toBeVisible();
    await expect(page.getByTestId('completion-finding')).toHaveCount(0);
    await expect(page.locator('main')).not.toContainText(FINDING);
    // H-6, H-8: a household member who did not book sees no control, and the real routes refuse
    await expect(page.getByTestId('completion-signoff')).toHaveCount(0);
    await expect(page.getByTestId('completion-problem')).toHaveCount(0);
    await checkAccessibility();
    expect(sent).toEqual([]);
    const version = data<WorkOrder>(
      await api(v.owner, 'GET', `/work-orders/${v.workOrderId}`),
      200,
      'getWorkOrder',
    ).version;
    for (const [path, body] of [
      ['signoff', { expected_version: version }],
      ['concerns', { expected_version: version, statement: 'Not mine to report.' }],
    ] as const) {
      const refused = await api(member, 'POST', `/work-orders/${v.workOrderId}/${path}`, body);
      expect([path, refused.status]).toEqual([path, 403]);
    }
    const stranger = await mintPrincipal('homeowner');
    const foreign = await api(stranger, 'GET', `/work-orders/${v.workOrderId}/findings`);
    expect(foreign.status).toBe(403);
  });
  test('H-6: the creator signs off on the real server: a stale version (the work order moved after the page read it) records nothing and re-reads; the next confirm is recorded; the real read and state agree', async ({
    page,
    checkAccessibility,
  }) => {
    const v = await workInProgress();
    await complete(v);
    await signIn(page, v.owner);
    const sent = writes(page);
    await page.goto(completePage(v));
    await expect(page.getByTestId('completion-signoff-interim')).toHaveText(
      'INTERIM — pending counsel review',
    );
    await page.getByTestId('completion-signoff-choose').click();
    await expect(page.getByRole('heading', { name: 'You are about to sign off' })).toBeFocused();
    // the work order moves on after the page read it: the creator's own statement through the API
    const read = data<{ work_order_version: number }>(
      await api(v.owner, 'GET', `/work-orders/${v.workOrderId}/outcome`),
      200,
      'getServiceOutcome',
    ).work_order_version;
    data(
      await api(v.owner, 'POST', `/work-orders/${v.workOrderId}/concerns`, {
        expected_version: read,
        statement: 'Recorded elsewhere first.',
      }),
      200,
      'recordCustomerConcern',
    );
    await page.getByTestId('completion-signoff-send').click();
    await expect(page.getByTestId('completion-action-notice')).toHaveAttribute(
      'data-kind',
      'conflict',
    );
    expect(
      data<WorkOrder>(
        await api(v.owner, 'GET', `/work-orders/${v.workOrderId}`),
        200,
        'getWorkOrder',
      ).state,
    ).toBe('COMPLETED');
    // the re-read offers the sign-off at the new version
    await page.getByTestId('completion-signoff-choose').click();
    await page.getByTestId('completion-signoff-send').click();
    await expect(page.getByTestId('completion-action-notice')).toHaveText(
      'Fixora recorded your sign-off.',
    );
    expect(
      data<WorkOrder>(
        await api(v.owner, 'GET', `/work-orders/${v.workOrderId}`),
        200,
        'getWorkOrder',
      ).state,
    ).toBe('CUSTOMER_REVIEW');
    expect(
      data<{ can_sign_off: boolean; can_report_problem: boolean }>(
        await api(v.owner, 'GET', `/work-orders/${v.workOrderId}/outcome`),
        200,
        'getServiceOutcome',
      ),
    ).toMatchObject({ can_sign_off: false, can_report_problem: true });
    await expect(page.getByTestId('completion-signoff-not-offered')).toBeVisible();
    await checkAccessibility();
    const signoffs = sent.filter((p) => p.endsWith('/signoff'));
    expect(signoffs).toHaveLength(2);
  });

  test('H-8: the creator reports a problem on the real server; the text bound stops an over-long text before any send (and the real route refuses it too); a sign-in older than 15 minutes is asked to sign in again in place, then the same statement goes through', async ({
    page,
    checkAccessibility,
  }) => {
    const v = await workInProgress();
    await complete(v);
    await signIn(page, v.owner);
    const sent = writes(page);
    await page.goto(completePage(v));
    await page.getByTestId('completion-problem-open').click();
    const field = page.getByLabel('What is the problem?');
    await field.fill('x'.repeat(4001));
    await page.getByTestId('completion-problem-review').click();
    await expect(page.getByTestId('completion-problem-summary')).toContainText(
      'Use 4000 characters or fewer.',
    );
    expect(sent).toEqual([]);
    const version = data<{ work_order_version: number }>(
      await api(v.owner, 'GET', `/work-orders/${v.workOrderId}/outcome`),
      200,
      'getServiceOutcome',
    ).work_order_version;
    const tooLong = await api(v.owner, 'POST', `/work-orders/${v.workOrderId}/concerns`, {
      expected_version: version,
      statement: 'x'.repeat(4001),
    });
    expect(tooLong.status).toBe(400);

    const STATEMENT = 'The trap under the sink drips again since the visit.';
    await field.fill(STATEMENT);
    await agePrincipal(v.owner, 20);
    await page.getByTestId('completion-problem-review').click();
    await page.getByTestId('completion-problem-send').click();
    await expect(page.getByRole('heading', { name: 'Sign in again to continue' })).toBeVisible();
    await expect(page.getByTestId('completion-action-notice')).toHaveCount(0);
    await checkAccessibility();
    const renewed = await renewPrincipal(v.owner);
    const panel = page.getByRole('region', { name: 'Your session has ended' });
    await panel.getByLabel('Test sign-in token (development only)').fill(renewed.token);
    await panel.getByRole('button', { name: 'Sign in' }).click();
    await expect(panel).toHaveCount(0);
    // nothing is resent by itself: the person is back at the confirm state with the same text
    await expect(page.getByTestId('completion-problem-confirm-text')).toHaveText(STATEMENT);
    await page.getByTestId('completion-problem-send').click();
    await expect(page.getByTestId('completion-action-notice')).toHaveText(
      'Fixora recorded what you sent. A person at Fixora reads it.',
    );
    // the real staff list holds it, and the work order stays COMPLETED at the next version
    const staff = await mintPlatformAdmin();
    const listed: { work_order_id: string; statement: string }[] = [];
    let after: string | null = null;
    do {
      const page_: ConcernPage = data<ConcernPage>(
        await api(
          staff,
          'GET',
          `/manage/customer-concerns${after === null ? '' : `?after=${after}`}`,
        ),
        200,
        'listOpenCustomerConcerns',
      );
      listed.push(...page_.concerns);
      after = page_.next_after;
    } while (after !== null);
    expect(listed.filter((c) => c.work_order_id === v.workOrderId).map((c) => c.statement)).toEqual(
      [STATEMENT],
    );
    expect(
      data<WorkOrder>(
        await api(v.owner, 'GET', `/work-orders/${v.workOrderId}`),
        200,
        'getWorkOrder',
      ),
    ).toMatchObject({ state: 'COMPLETED', version: version + 1 });
    // the refused send and the accepted one carried the same text
    expect(sent.filter((p) => p.endsWith('/concerns')).length).toBeGreaterThanOrEqual(2);

    // the person at Fixora reads it: the real Operations screen over the same routes (plan section 13)
    const provider = await startStaffProvider();
    try {
      const account = provider.accountOf(staff);
      await page.goto(`${OPERATIONS_ORIGIN}/ops/complaints`);
      await page.getByLabel('Work email').fill(account.email);
      await page.getByRole('button', { name: 'Email me a code' }).click();
      await page.getByLabel('The code we emailed you').fill(account.code);
      await page.getByRole('button', { name: 'Continue' }).click();
      const list = page.locator('[data-list="reported-problems"]');
      const entry = list.locator('li[data-record]', { hasText: STATEMENT });
      await expect(list.locator('li[data-record]').first()).toBeVisible();
      // oldest first: it is on the last page
      const next = list.getByRole('button', { name: 'Next page' });
      while ((await next.count()) > 0) {
        const first = await list.locator('li[data-record]').first().getAttribute('data-record');
        await next.click();
        await expect(list.locator(`[data-record="${first ?? ''}"]`)).toHaveCount(0);
        await expect(list.locator('li[data-record]').first()).toBeVisible();
      }
      await expect(entry).toHaveCount(1);
      await expect(entry).toContainText(`Work order ${v.workOrderId.slice(0, 8)}`);
      await expect(entry).toContainText('Completed');
      // the staff app sends through its own origin, so its requests are watched here
      const commands: string[] = [];
      page.on('request', (request) => {
        if (request.method() !== 'GET' && request.url().includes('/manage/')) {
          commands.push(`${request.method()} ${request.url()}`);
        }
      });
      await entry.getByRole('button', { name: /^Open a complaint on work order / }).click();
      await expect(page.locator('#complaint-work-order')).toHaveValue(v.workOrderId);
      await expect(page.getByTestId('complaint-list-empty')).toBeVisible();
      // reading and filling the form changed nothing on the server
      expect(commands).toEqual([]);
    } finally {
      await provider.close();
    }
  });
});
