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
  ensureFixtureZone,
  expect,
  mintPlatformAdmin,
  mintPrincipal,
  retireSchedulingFixture,
  seedVisit,
  test,
} from '../harness/index.js';
import type { TestPrincipal } from '../harness/index.js';

/**
 * FIX-TECH-009 against the REAL E2E composition (plan section 5, AC-1 to AC-3): no `page.route` and
 * no stub of the API origin anywhere in this file (founder round 20). The journey extends
 * FIX-TECH-008's: the visit arrives through the real Fulfillment routes, the work order is created by
 * the real staff route, the scope is confirmed and work started on the scope SCREEN, then a change is
 * requested on the scope-change SCREEN. The creating homeowner approves or rejects it through the real
 * route (driven by the test through the API, as earlier journeys drive the other party), a person at
 * Fixora confirms the recorded path through the real staff route, and the technician's screen shows
 * every answer as the real Service Execution reads hold it.
 */

interface WorkOrder {
  readonly id: string;
  readonly version: number;
  readonly state: string;
}
interface Change {
  readonly id: string;
  readonly status: string;
  readonly version: number;
  readonly proposed_scope_version_id: string;
}
interface CurrentScope {
  readonly current: { id: string; version_number: number; work_description: string } | null;
  readonly pending_change: Change | null;
  readonly work_order_version: number;
  readonly can_request_scope_change_with_price: boolean;
  readonly can_record_rejection_path: boolean;
  readonly rejection_path: { choice: string; confirmed_at: string | null } | null;
}
interface ScopeHistory {
  readonly versions: { id: string; version_number: number; work_description: string }[];
  readonly changes: Change[];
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
  readonly appointmentId: string;
  readonly owner: TestPrincipal;
  readonly technician: TestPrincipal;
  readonly staff: TestPrincipal;
  readonly workOrder: WorkOrder;
}

/** A scheduled visit (real routes), the work order of its assignment created by staff, then on site. */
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
  return {
    requestId: visit.requestId,
    appointmentId: visit.appointmentId,
    owner,
    technician: visit.technician,
    staff,
    workOrder: made,
  };
}

const base = (job: Job) => `/technician/work-orders/${job.workOrder.id}`;

async function serverScope(job: Job): Promise<CurrentScope> {
  return data<CurrentScope>(
    await api(job.technician, 'GET', `${base(job)}/scope`),
    200,
    'getCurrentScopeAsTechnician',
  );
}
async function serverHistory(job: Job): Promise<ScopeHistory> {
  return data<ScopeHistory>(
    await api(job.technician, 'GET', `${base(job)}/scope-history`),
    200,
    'getScopeHistoryAsTechnician',
  );
}
async function serverWorkOrder(job: Job): Promise<WorkOrder> {
  return data<WorkOrder>(
    await api(job.technician, 'GET', base(job)),
    200,
    'getWorkOrderAsTechnician',
  );
}

/** Accepted, the scope confirmed with a price (FIX-TECH-021 D-1) and work started, through the real routes. */
async function inProgressByApi(job: Job, price: unknown = API_PRICE): Promise<void> {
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
  await step('confirmScopeV2', '/scope/confirm/v2', {
    work_description: `Clear the condensate line ${String(Date.now())}`,
    price,
  });
  await step('startWork', '/start');
}

/** The homeowner who created the request decides the pending change through the real route. */
async function decide(job: Job, verb: 'approve' | 'reject'): Promise<void> {
  const pending = (await serverScope(job)).pending_change;
  if (pending === null) throw new Error('no change is pending');
  data(
    await api(
      job.owner,
      'POST',
      `/work-orders/${job.workOrder.id}/scope-changes/${pending.id}/${verb}`,
      {
        expected_version: pending.version,
        proposed_scope_version_id: pending.proposed_scope_version_id,
      },
    ),
    200,
    `${verb}ScopeChange`,
  );
}

const CHANGE_INTENTS = 'fixora.technician.scope-change-intents.v1';
const usd = (minor: number) => ({ amount_minor: minor, currency: 'USD' });
/** FIX-TECH-021: every confirmation and change carries a price (TEST DATA). */
const API_PRICE = { lines: [{ kind: 'LABOR', amount: usd(12550) }], total: usd(12550) };

/** FIX-TECH-021 D-7: words and a labor amount, the review, then "Yes" on the scope-change screen. */
async function requestOnScreen(page: Page, words: string, labor = '145.50'): Promise<void> {
  await page.getByTestId('change-input').fill(words);
  await page.getByTestId('change-labor').fill(labor);
  await page.getByTestId('request-change').click();
  await expect(page.getByTestId('change-confirm')).toBeVisible();
  await page.getByTestId('change-confirm-yes').click();
}

test.describe.serial('FIX-TECH-009 Request a scope change on the real server', () => {
  test.setTimeout(180_000);

  test.beforeAll(async () => {
    await activateFulfillmentPolicies();
    await activateSchedulingFixture();
  });

  test.afterAll(async () => {
    await retireSchedulingFixture();
  });

  test('AC-1 to AC-3: from started work a change is requested on the screen (one POST), shows as waiting, a second is refused with its reason, and the homeowner approval shows as the server holds it', async ({
    page,
    checkAccessibility,
  }) => {
    const job = await arrivedJob();
    data(
      await api(job.technician, 'POST', `${base(job)}/accept`, {
        expected_version: job.workOrder.version,
      }),
      200,
      'acceptWorkOrder',
    );
    await signIn(page, job.technician.token);
    const sent = posts(page);

    // FIX-TECH-008's journey on the scope SCREEN: confirm the scope, start work
    await page.goto(`/jobs/${job.requestId}/scope`);
    const first = `Clear the condensate line ${String(Date.now())}`;
    await page.getByTestId('scope-input').fill(first);
    await page.getByTestId('scope-labor').fill('125.50');
    await page.getByTestId('confirm-scope').click();
    await page.getByTestId('scope-confirm-yes').click();
    await expect(page.getByTestId('scope-result')).toContainText('Scope confirmed.');
    await page.getByTestId('start-work').click();
    await expect(page.getByTestId('scope-result')).toContainText('Work started.');

    // from the scope to the scope-change screen
    await page.getByTestId('scope-change-link').click();
    await expect(page).toHaveURL(new RegExp(`/jobs/${job.requestId}/scope-change$`));
    await expect(page.getByRole('heading', { name: 'Scope change', level: 1 })).toBeVisible();
    expect(await serverScope(job)).toMatchObject({
      can_request_scope_change_with_price: true,
      pending_change: null,
    });
    await expect(page.getByTestId('change-current-number')).toHaveText('Current scope: version 1');
    await expect(page.getByTestId('change-none')).toBeVisible();
    await expect(page.getByTestId('change-form')).toBeVisible();
    await checkAccessibility();

    // an empty request is refused on the page, the field marked and focused, nothing sent
    await page.getByTestId('request-change').click();
    await expect(page.getByTestId('change-input')).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByTestId('change-input')).toBeFocused();
    expect(sent.filter((p) => p.path.endsWith('/scope-changes/v2'))).toHaveLength(0);

    // AC-1: a double tap requests ONE change with one key; it round-trips as waiting
    await page.getByTestId('change-copy-current').click();
    await expect(page.getByTestId('change-input')).toHaveValue(first);
    const words = `${first} and replace the cracked trap`;
    await page.getByTestId('change-input').fill(words);
    await page.getByTestId('change-labor').fill('145.50');
    await page.getByTestId('request-change').click();
    // FIX-TECH-021 D-7: the confirm state sends nothing
    await expect(page.getByTestId('change-confirm')).toBeVisible();
    expect(sent.filter((p) => p.path.endsWith('/scope-changes/v2'))).toHaveLength(0);
    await page.getByTestId('change-confirm-yes').dblclick();
    const result = page.getByTestId('change-result');
    await expect(result).toContainText('Change requested. Fixora recorded it.');
    await expect(result).toBeFocused();
    const requests = sent.filter((p) => p.path.endsWith('/scope-changes/v2'));
    expect(requests).toHaveLength(1);
    expect(requests[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
    const history = await serverHistory(job);
    expect(history.changes.map((c) => c.status)).toEqual(['PENDING']);
    expect(history.versions.map((v) => [v.version_number, v.work_description])).toEqual([
      [1, first],
      [2, words],
    ]);
    await expect(page.getByTestId('change-row')).toHaveCount(1);
    await expect(page.getByTestId('change-status')).toHaveText(
      "Waiting for the homeowner's decision",
    );
    await expect(page.getByTestId('change-proposed-text')).toHaveText(words);
    // FIX-TECH-021 AC-2: the proposed version holds exactly the new price the screen showed
    const proposedPrice = (
      history.versions as unknown as { version_number: number; price: unknown }[]
    ).find((v) => v.version_number === 2)?.price;
    expect(proposedPrice).toEqual({
      total: usd(14550),
      lines: [{ kind: 'LABOR', amount: usd(14550) }],
    });

    // AC-2: the real server offers no second change; the screen offers none and says why
    expect((await serverScope(job)).can_request_scope_change_with_price).toBe(false);
    await expect(page.getByTestId('change-form')).toHaveCount(0);
    await expect(page.getByTestId('change-closed')).toHaveAttribute('data-reason', 'waiting');
    await expect(page.getByTestId('change-closed')).toContainText(
      'Only one change can wait for a decision at a time',
    );
    const second = await api(job.technician, 'POST', `${base(job)}/scope-changes/v2`, {
      expected_version: (await serverScope(job)).work_order_version,
      work_description: 'And the valve.',
      price: API_PRICE,
    });
    expect([second.status, (second.body as { error?: { code?: string } }).error?.code]).toEqual([
      409,
      'SERVICE_SCOPE_CHANGE_PENDING',
    ]);
    expect((await serverHistory(job)).changes).toHaveLength(1);
    // FIX-TECH-021 D-9: the proposed version shows its price; nothing stays on the device
    await expect(page.getByTestId('change-proposed-price-total')).toContainText('$145.50');
    expect(await page.evaluate((key) => localStorage.getItem(key), CHANGE_INTENTS)).toBe(
      JSON.stringify({ version: 1, intents: [] }),
    );
    await checkAccessibility();

    // AC-3: the creating homeowner approves through the real route; the screen shows the server's answer
    await decide(job, 'approve');
    await page.getByTestId('change-refresh').click();
    await expect(page.getByTestId('change-status')).toHaveText('Approved by the homeowner');
    await expect(page.getByTestId('change-row')).toHaveAttribute('data-change-status', 'approved');
    await expect(page.getByTestId('change-current-number')).toHaveText('Current scope: version 2');
    await expect(page.getByTestId('change-current-text')).toHaveText(words);
    const approved = await serverScope(job);
    expect(approved).toMatchObject({
      current: { version_number: 2, work_description: words },
      pending_change: null,
      can_request_scope_change_with_price: true,
    });
    expect((await serverWorkOrder(job)).state).toBe('IN_PROGRESS');
    expect((await serverHistory(job)).changes.map((c) => c.status)).toEqual(['APPROVED']);
    // work resumed on the approved scope: a new change may be requested again
    await expect(page.getByTestId('change-form')).toBeVisible();
    await checkAccessibility();
  });

  test('AC-3 rejected: the screen shows the rejection, the technician records the path on the screen (one POST), it waits for a person, and the confirmation by staff shows as the server holds it', async ({
    page,
    checkAccessibility,
  }) => {
    const job = await arrivedJob();
    await inProgressByApi(job);
    await signIn(page, job.technician.token);
    const sent = posts(page);
    await page.goto(`/jobs/${job.requestId}/scope-change`);
    const words = `Replace the float switch too ${String(Date.now())}`;
    await requestOnScreen(page, words);
    await expect(page.getByTestId('change-result')).toContainText('Change requested.');

    await decide(job, 'reject');
    await page.getByTestId('change-refresh').click();
    await expect(page.getByTestId('change-status')).toHaveText('Rejected by the homeowner');
    expect(await serverScope(job)).toMatchObject({
      can_request_scope_change_with_price: false,
      can_record_rejection_path: true,
      rejection_path: null,
    });
    await expect(page.getByTestId('path-form')).toBeVisible();
    await expect(page.getByTestId('change-closed')).toHaveAttribute('data-reason', 'rejected');
    await checkAccessibility();

    // no choice: refused on the page, nothing sent
    await page.getByTestId('record-path').click();
    await expect(page.getByTestId('path-problem')).toBeVisible();
    expect(sent.filter((p) => p.path.endsWith('/rejection-path'))).toHaveLength(0);

    await page.getByTestId('path-resume').check();
    await page.getByTestId('record-path').dblclick();
    const result = page.getByTestId('change-result');
    await expect(result).toContainText('Your choice is recorded. Fixora recorded it.');
    expect(sent.filter((p) => p.path.endsWith('/rejection-path'))).toHaveLength(1);
    expect(await serverScope(job)).toMatchObject({
      can_record_rejection_path: false,
      rejection_path: { choice: 'RESUME', confirmed_at: null },
    });
    await expect(page.getByTestId('path-recorded-choice')).toHaveText(
      'Continue the work under the current approved scope',
    );
    await expect(page.getByTestId('path-unconfirmed')).toContainText(
      'A person at Fixora has not confirmed it yet',
    );
    await expect(page.getByTestId('path-form')).toHaveCount(0);
    await expect(page.getByTestId('change-form')).toHaveCount(0);
    expect((await serverWorkOrder(job)).state).toBe('CUSTOMER_REJECTED');
    await checkAccessibility();

    // a person at Fixora confirms it through the real staff route
    const staffRead = data<WorkOrder>(
      await api(job.staff, 'GET', `/manage/work-orders/${job.workOrder.id}`),
      200,
      'getWorkOrderAsStaff',
    );
    data(
      await api(
        job.staff,
        'POST',
        `/manage/work-orders/${job.workOrder.id}/rejection-path/confirm`,
        {
          expected_version: staffRead.version,
        },
      ),
      200,
      'confirmRejectionPath',
    );
    await page.getByTestId('change-refresh').click();
    await expect(page.getByTestId('path-confirmed')).toContainText('Fixora confirmed it');
    const after = await serverScope(job);
    expect(after.rejection_path?.confirmed_at).toEqual(expect.any(String));
    expect(after.can_request_scope_change_with_price).toBe(true);
    expect((await serverWorkOrder(job)).state).toBe('IN_PROGRESS');
    await expect(page.getByTestId('change-form')).toBeVisible();
    await checkAccessibility();
  });

  test('AC-2 stale screen: another device requested first; the request is refused, the waiting change shows beside the unsent words; nothing is resent', async ({
    page,
    checkAccessibility,
  }) => {
    const job = await arrivedJob();
    await inProgressByApi(job);
    await signIn(page, job.technician.token);
    const sent = posts(page);
    await page.goto(`/jobs/${job.requestId}/scope-change`);
    await expect(page.getByTestId('change-form')).toBeVisible();
    const mine = `My change from this device ${String(Date.now())}`;
    await page.getByTestId('change-input').fill(mine);

    const theirs = `The change requested elsewhere ${String(Date.now())}`;
    data(
      await api(job.technician, 'POST', `${base(job)}/scope-changes/v2`, {
        expected_version: (await serverScope(job)).work_order_version,
        work_description: theirs,
        price: API_PRICE,
      }),
      201,
      'requestScopeChangeV2',
    );

    const refused = page.waitForResponse(
      (r) => r.request().method() === 'POST' && r.url().endsWith('/scope-changes/v2'),
    );
    await page.getByTestId('change-labor').fill('1');
    await page.getByTestId('request-change').click();
    await page.getByTestId('change-confirm-yes').click();
    expect((await refused).status()).toBe(409);
    await expect(page.getByTestId('change-result')).toContainText('saved nothing');
    const conflict = page.getByTestId('change-conflict');
    await expect(conflict.getByTestId('change-conflict-waiting')).toContainText(
      'Only one change can wait for a decision at a time',
    );
    await expect(conflict.getByTestId('change-conflict-unsent')).toHaveText(mine);
    await expect(page.getByTestId('change-proposed-text')).toHaveText(theirs);
    expect((await serverHistory(job)).changes).toHaveLength(1);
    await page.waitForTimeout(500);
    expect(sent.filter((p) => p.path.endsWith('/scope-changes/v2'))).toHaveLength(1);
    await checkAccessibility();
  });

  test('FIX-TECH-021 rule 4: on a priced work order in progress the server offers a priced change only; the retired operation refuses one without a price', async ({
    page,
  }) => {
    const job = await arrivedJob();
    await inProgressByApi(job, {
      total: usd(12550),
      lines: [
        { kind: 'LABOR', amount: usd(8000) },
        { kind: 'MATERIALS', amount: usd(4550) },
      ],
    });
    const scope = await api(job.technician, 'GET', `${base(job)}/scope`);
    expect(scope.body).toMatchObject({
      data: { can_request_scope_change: false, can_request_scope_change_with_price: true },
    });
    const retired = await api(job.technician, 'POST', `${base(job)}/scope-changes`, {
      expected_version: (await serverScope(job)).work_order_version,
      work_description: 'Without a price.',
    });
    expect(retired.body).toMatchObject({
      error: { code: 'SERVICE_PRECONDITION_NOT_MET', details: { precondition: 'PRICE_REQUIRED' } },
    });
    await signIn(page, job.technician.token);
    await page.goto(`/jobs/${job.requestId}/scope-change`);
    await expect(page.getByTestId('change-form')).toBeVisible();
    await expect(page.getByTestId('change-current-price-total')).toContainText('$125.50');
    await expect(page.getByTestId('change-current-price-line')).toHaveCount(2);
  });

  test('no confirmed scope yet: no change is offered and the screen points to the scope screen; a stranger is refused', async ({
    page,
  }) => {
    const job = await arrivedJob();
    await signIn(page, job.technician.token);
    await page.goto(`/jobs/${job.requestId}/scope-change`);
    expect((await serverScope(job)).can_request_scope_change_with_price).toBe(false);
    await expect(page.getByTestId('change-closed')).toHaveAttribute('data-reason', 'no-scope');
    await page.getByTestId('change-scope-link').click();
    await expect(page).toHaveURL(new RegExp(`/jobs/${job.requestId}/scope$`));

    const other = await arrivedJob();
    await signIn(page, other.technician.token);
    await page.goto(`/jobs/${job.requestId}/scope-change`);
    await expect(page.getByTestId('change-absent')).toBeVisible();
    const answer = await api(other.technician, 'GET', `${base(job)}/scope`);
    expect(answer.status).toBe(403);
  });
});
