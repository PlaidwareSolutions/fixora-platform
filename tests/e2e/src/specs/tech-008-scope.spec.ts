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
 * FIX-TECH-008 against the REAL E2E composition (plan section 4, AC-1 to AC-3): no `page.route` and
 * no stub of the API origin anywhere in this file (founder round 20). The control server seeds only
 * what no route creates yet (the request, the technician's Supply facts and the offer); the technician
 * accepts the offer and sets the visit time through the real routes (`seedVisit`), staff create the
 * work order through the REAL staff route (the E2E composition runs no `TECHNICIAN_ASSIGNED`
 * consumer, FIX-SVC-004 H-9). The journey extends FIX-TECH-007's: the job is accepted and a finding
 * recorded on the findings SCREEN, then the scope is confirmed and work started on the scope SCREEN,
 * every answer from the real Service Execution routes.
 */

interface WorkOrder {
  readonly id: string;
  readonly version: number;
  readonly state: string;
}
interface CurrentScope {
  readonly current: {
    id: string;
    version_number: number;
    work_description: string;
    price: unknown;
  } | null;
  readonly work_order_version: number;
  readonly can_confirm_scope: boolean;
  readonly can_confirm_scope_with_price: boolean;
  readonly can_start_work: boolean;
}
interface ScopeHistory {
  readonly versions: { id: string; version_number: number; work_description: string }[];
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
  readonly technician: TestPrincipal;
  readonly workOrder: WorkOrder;
}

/** A scheduled visit (real routes), then the work order of its assignment created by staff (CREATED). */
async function scheduledJob(): Promise<Job> {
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
  return {
    requestId: visit.requestId,
    appointmentId: visit.appointmentId,
    technician: visit.technician,
    workOrder: made,
  };
}

/** The technician on the way and on site, through the real Fulfillment routes. */
async function arrive(job: Job): Promise<void> {
  for (const step of ['en-route', 'arrived']) {
    data(
      await api(
        job.technician,
        'POST',
        `/technician/appointments/${job.appointmentId}/${step}`,
        {},
      ),
      200,
      step,
    );
  }
}

async function acceptByApi(job: Job): Promise<WorkOrder> {
  return data<{ work_order: WorkOrder }>(
    await api(job.technician, 'POST', `/technician/work-orders/${job.workOrder.id}/accept`, {
      expected_version: job.workOrder.version,
    }),
    200,
    'acceptWorkOrder',
  ).work_order;
}

async function serverScope(job: Job): Promise<CurrentScope> {
  return data<CurrentScope>(
    await api(job.technician, 'GET', `/technician/work-orders/${job.workOrder.id}/scope`),
    200,
    'getCurrentScopeAsTechnician',
  );
}
async function serverHistory(job: Job): Promise<ScopeHistory> {
  return data<ScopeHistory>(
    await api(job.technician, 'GET', `/technician/work-orders/${job.workOrder.id}/scope-history`),
    200,
    'getScopeHistoryAsTechnician',
  );
}
async function serverWorkOrder(job: Job): Promise<WorkOrder> {
  return data<WorkOrder>(
    await api(job.technician, 'GET', `/technician/work-orders/${job.workOrder.id}`),
    200,
    'getWorkOrderAsTechnician',
  );
}

const SCOPE_INTENTS = 'fixora.technician.scope-intents.v1';
/** FIX-TECH-021: every confirmation carries a price (TEST DATA). */
const PRICE = {
  lines: [{ kind: 'LABOR', amount: { amount_minor: 12550, currency: 'USD' } }],
  total: { amount_minor: 12550, currency: 'USD' },
};

/** FIX-TECH-021 D-7: words and a labor amount, the review, then "Yes" (nothing is sent before it). */
async function confirmOnScreen(page: Page, words: string, labor = '125.50'): Promise<void> {
  await page.getByTestId('scope-input').fill(words);
  await page.getByTestId('scope-labor').fill(labor);
  await page.getByTestId('confirm-scope').click();
  await expect(page.getByTestId('scope-confirm')).toBeVisible();
  await page.getByTestId('scope-confirm-yes').click();
}

test.describe.serial('FIX-TECH-008 Confirm scope on the real server', () => {
  test.setTimeout(150_000);

  test.beforeAll(async () => {
    await activateFulfillmentPolicies();
    await activateSchedulingFixture();
  });

  test.afterAll(async () => {
    await retireSchedulingFixture();
  });

  test('G-SVC-006-1: a price below the lowest price for a job is refused with the reason, nothing is saved, and the corrected price is accepted', async ({
    page,
    checkAccessibility,
  }) => {
    const job = await scheduledJob();
    await arrive(job);
    await signIn(page, job.technician.token);
    await page.goto(`/jobs/${job.requestId}/findings`);
    await page.getByTestId('accept-work-order').click();
    await expect(page.getByTestId('finding-form')).toBeVisible();
    await page.goto(`/jobs/${job.requestId}/scope`);
    // the test server's SAMPLE minimum is 50.00 dollars: one cent below it, then exactly it
    const words = `Replace the trap ${String(Date.now())}`;
    await confirmOnScreen(page, words, '49.99');
    const result = page.getByTestId('scope-result');
    await expect(result).toContainText('This price is too low for a job');
    await expect(page.getByTestId('scope-below-minimum')).toContainText(
      'The lowest total Fixora accepts for a job is $50.00.',
    );
    await expect(page.getByTestId('scope-below-minimum')).toContainText('(Placeholder)');
    await expect(result).toBeFocused();
    await checkAccessibility();
    expect((await serverHistory(job)).versions).toEqual([]);
    // the form keeps what was typed; only the price has to change
    await expect(page.getByTestId('scope-input')).toHaveValue(words);
    await expect(page.getByTestId('scope-labor')).toHaveValue('49.99');
    await confirmOnScreen(page, words, '50');
    await expect(result).toContainText('Scope confirmed. Fixora confirmed it.');
    expect((await serverScope(job)).current).toMatchObject({
      price: { total: { amount_minor: 5000, currency: 'USD' } },
    });
  });

  test('from a recorded finding to a confirmed scope to started work: no start before a confirmed scope (the server refuses it too); a double tap confirms ONE immutable version; work starts once', async ({
    page,
    checkAccessibility,
  }) => {
    const job = await scheduledJob();
    await arrive(job);
    await signIn(page, job.technician.token);
    const sent = posts(page);

    // FIX-TECH-007's journey on the screen: accept the job, record a finding
    await page.goto(`/jobs/${job.requestId}/findings`);
    await page.getByTestId('accept-work-order').click();
    await expect(page.getByTestId('finding-form')).toBeVisible();
    const finding = `Blocked condensate line ${String(Date.now())}`;
    await page.getByTestId('finding-input').fill(finding);
    await page.getByTestId('save-finding').click();
    await expect(page.getByTestId('finding-result')).toContainText('Finding saved.');

    // from the findings to the scope
    await page.getByTestId('findings-scope-link').click();
    await expect(page).toHaveURL(new RegExp(`/jobs/${job.requestId}/scope$`));
    await expect(page.getByRole('heading', { name: 'Scope', level: 1 })).toBeVisible();
    // AC-2: the real server reports no valid scope: no start is offered, and the server refuses one
    const before = await serverScope(job);
    expect(before).toMatchObject({
      current: null,
      can_confirm_scope: false, // FIX-TECH-021 D-1: never without a price
      can_confirm_scope_with_price: true,
      can_start_work: false,
    });
    await expect(page.getByTestId('scope-none')).toBeVisible();
    await expect(page.getByTestId('scope-form')).toBeVisible();
    await expect(page.getByTestId('start-work')).toHaveCount(0);
    await expect(page.getByTestId('start-closed')).toHaveText(
      'Work cannot be started yet: Fixora has no confirmed scope for this job.',
    );
    const early = await api(
      job.technician,
      'POST',
      `/technician/work-orders/${job.workOrder.id}/start`,
      {
        expected_version: before.work_order_version,
      },
    );
    expect([early.status, (early.body as { error?: { code?: string } }).error?.code]).toEqual([
      409,
      'SERVICE_INVALID_STATE_TRANSITION',
    ]);
    await checkAccessibility();

    // an empty confirmation is refused on the page, the field marked and focused, nothing sent
    await page.getByTestId('confirm-scope').click();
    await expect(page.getByTestId('scope-input')).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByTestId('scope-input')).toBeFocused();
    expect(sent.filter((p) => p.path.endsWith('/scope/confirm/v2'))).toHaveLength(0);

    // AC-1: a double tap sends ONE confirmation with one key; the immutable version round-trips
    const words = `Clear the condensate line and flush the trap ${String(Date.now())}`;
    await page.getByTestId('scope-input').fill(words);
    // FIX-TECH-021 AC-3: more decimals than the currency has is refused on the page, never rounded,
    // and nothing is sent
    await page.getByTestId('scope-labor').fill('10.505');
    await page.getByTestId('confirm-scope').click();
    await expect(page.getByTestId('scope-labor-problem')).toContainText('not rounded');
    await expect(page.getByTestId('scope-confirm')).toHaveCount(0);
    expect(sent.filter((p) => p.path.includes('/scope/confirm'))).toHaveLength(0);
    // FIX-TECH-021 AC-1: labor and materials; the screen shows what Fixora will receive
    await page.getByTestId('scope-labor').fill('100');
    await page.getByTestId('scope-materials').fill('25.50');
    await expect(page.getByTestId('scope-understood-price-total')).toContainText('$125.50');
    await page.getByTestId('confirm-scope').click();
    await expect(page.getByTestId('scope-confirm-price-total')).toContainText('$125.50');
    // FIX-TECH-021 D-7: the confirm state sends nothing
    await expect(page.getByTestId('scope-confirm')).toBeVisible();
    expect(sent.filter((p) => p.path.endsWith('/scope/confirm/v2'))).toHaveLength(0);
    await page.getByTestId('scope-confirm-yes').dblclick();
    const result = page.getByTestId('scope-result');
    await expect(result).toContainText('Scope confirmed. Fixora confirmed it.');
    await expect(result).toBeFocused();
    const confirms = sent.filter((p) => p.path.endsWith('/scope/confirm/v2'));
    expect(confirms).toHaveLength(1);
    expect(confirms[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
    const after = await serverScope(job);
    expect(after.current).toMatchObject({ version_number: 1, work_description: words });
    // FIX-TECH-021 AC-1: the stored price equals what the screen showed, to the minor unit
    expect(after.current?.price).toEqual({
      total: { amount_minor: 12550, currency: 'USD' },
      lines: [
        { kind: 'LABOR', amount: { amount_minor: 10000, currency: 'USD' } },
        { kind: 'MATERIALS', amount: { amount_minor: 2550, currency: 'USD' } },
      ],
    });
    // the visit had arrived: the confirmation caught the work order up, and the server allows the start
    expect([after.can_confirm_scope_with_price, after.can_start_work]).toEqual([false, true]);
    await expect(page.getByTestId('scope-current-number')).toHaveText('Current scope: version 1');
    await expect(page.getByTestId('scope-current').getByTestId('scope-version-text')).toHaveText(
      words,
    );
    const history = await serverHistory(job);
    expect(history.versions.map((v) => [v.version_number, v.work_description])).toEqual([
      [1, words],
    ]);
    await expect(page.getByTestId('scope-version-number')).toHaveText(['Version 1']);
    await expect(page.getByTestId('scope-form')).toHaveCount(0);
    // FIX-TECH-021 D-9: the version shows the price Fixora holds, and its wording ends with the quiet mark
    await expect(
      page.getByTestId('scope-current').getByTestId('scope-version-price-total'),
    ).toContainText('$125.50');
    await expect(
      page.getByTestId('scope-current').getByTestId('scope-version-price-not-for-release'),
    ).toHaveText('(Placeholder)');
    // nothing stays on the device once the server answered
    expect(await page.evaluate((key) => localStorage.getItem(key), SCOPE_INTENTS)).toBe(
      JSON.stringify({ version: 1, intents: [] }),
    );
    await checkAccessibility();

    // work starts on the server-confirmed scope, once
    await expect(page.getByTestId('start-work')).toBeVisible();
    await page.getByTestId('start-work').dblclick();
    await expect(result).toContainText('Work started. Fixora confirmed it.');
    await expect(result).toBeFocused();
    expect(sent.filter((p) => p.path.endsWith('/start'))).toHaveLength(1);
    expect((await serverWorkOrder(job)).state).toBe('IN_PROGRESS');
    expect((await serverScope(job)).can_start_work).toBe(false);
    await expect(page.getByTestId('start-work')).toHaveCount(0);
    // review m5: the server's own word, shown as such, also after a reload
    await expect(page.getByTestId('start-done')).toHaveText(
      'Fixora holds the work on this job as in progress.',
    );
    await page.reload();
    await expect(page.getByTestId('start-done')).toHaveText(
      'Fixora holds the work on this job as in progress.',
    );
    await expect(page.getByTestId('start-closed')).toHaveCount(0);
    await checkAccessibility();
  });

  test('AC-3: a stale version (another device confirmed first) shows what Fixora holds beside the unsent words; nothing is overwritten or resent', async ({
    page,
    checkAccessibility,
  }) => {
    const job = await scheduledJob();
    const accepted = await acceptByApi(job);
    await signIn(page, job.technician.token);
    const sent = posts(page);
    await page.goto(`/jobs/${job.requestId}/scope`);
    await expect(page.getByTestId('scope-form')).toBeVisible();
    const mine = `My scope from this device ${String(Date.now())}`;
    await page.getByTestId('scope-input').fill(mine);

    // another device confirms first, through the real route
    const theirs = `The scope confirmed elsewhere ${String(Date.now())}`;
    data(
      await api(
        job.technician,
        'POST',
        `/technician/work-orders/${job.workOrder.id}/scope/confirm/v2`,
        {
          expected_version: accepted.version,
          work_description: theirs,
          price: PRICE,
        },
      ),
      200,
      'confirmScopeV2',
    );

    const refused = page.waitForResponse(
      (r) => r.request().method() === 'POST' && r.url().endsWith('/scope/confirm/v2'),
    );
    await page.getByTestId('scope-labor').fill('99');
    await page.getByTestId('confirm-scope').click();
    await page.getByTestId('scope-confirm-yes').click();
    const answer = await refused;
    expect(answer.status()).toBe(409);
    const result = page.getByTestId('scope-result');
    await expect(result).toContainText('The job changed, so this request saved nothing');
    await expect(result).toBeFocused();
    const conflict = page.getByTestId('scope-conflict');
    await expect(conflict.getByTestId('scope-conflict-current')).toContainText(theirs);
    await expect(conflict.getByTestId('scope-conflict-unsent')).toHaveText(mine);
    await expect(conflict).toContainText('contact your company or Fixora');
    // the server holds exactly the other device's version: nothing overwritten, nothing merged
    const history = await serverHistory(job);
    expect(history.versions.map((v) => v.work_description)).toEqual([theirs]);
    // the screen shows it as the current version; the confirmation is no longer offered
    await expect(page.getByTestId('scope-current').getByTestId('scope-version-text')).toHaveText(
      theirs,
    );
    await expect(page.getByTestId('scope-form')).toHaveCount(0);
    // and the words were never resent by the app
    expect(sent.filter((p) => p.path.endsWith('/scope/confirm/v2'))).toHaveLength(1);
    await page.waitForTimeout(500);
    expect(sent.filter((p) => p.path.endsWith('/scope/confirm/v2'))).toHaveLength(1);
    await checkAccessibility();
  });

  test('a scope confirmed before the visit has arrived: the version is shown and no start is offered, because the server allows none', async ({
    page,
  }) => {
    const job = await scheduledJob();
    await acceptByApi(job);
    await signIn(page, job.technician.token);
    await page.goto(`/jobs/${job.requestId}/scope`);
    const words = `Replace the float switch ${String(Date.now())}`;
    await confirmOnScreen(page, words);
    await expect(page.getByTestId('scope-result')).toContainText('Scope confirmed.');
    await expect(page.getByTestId('scope-current-number')).toHaveText('Current scope: version 1');
    const scope = await serverScope(job);
    expect([scope.can_confirm_scope_with_price, scope.can_start_work]).toEqual([false, false]);
    await expect(page.getByTestId('start-work')).toHaveCount(0);
    await expect(page.getByTestId('start-closed')).toHaveText(
      'Fixora does not offer the start of work on this job right now.',
    );
    await expect(page.getByTestId('scope-schedule-link')).toHaveAttribute('href', '/schedule');
    await expect(page.getByTestId('start-done')).toHaveCount(0);
  });

  test('review m5: a job not yet accepted points to the findings screen, where the real server offers the accept', async ({
    page,
  }) => {
    const job = await scheduledJob();
    await signIn(page, job.technician.token);
    await page.goto(`/jobs/${job.requestId}/scope`);
    expect(await serverScope(job)).toMatchObject({
      can_confirm_scope_with_price: false,
      current: null,
    });
    await expect(page.getByTestId('scope-closed')).toContainText(
      'Accepting the job and recording your findings are on the findings screen.',
    );
    await expect(page.getByTestId('scope-form')).toHaveCount(0);
    await page.getByTestId('scope-findings-link').click();
    await expect(page).toHaveURL(new RegExp(`/jobs/${job.requestId}/findings$`));
    await expect(page.getByTestId('accept-work-order')).toBeVisible();
  });

  test('another technician sees no work order of the job and is refused by the server', async ({
    page,
  }) => {
    const job = await scheduledJob();
    await acceptByApi(job);
    const other = await scheduledJob();
    await signIn(page, other.technician.token);
    await page.goto(`/jobs/${job.requestId}/scope`);
    await expect(page.getByTestId('scope-absent')).toBeVisible();
    await expect(page.getByTestId('scope-form')).toHaveCount(0);
    const answer = await api(
      other.technician,
      'GET',
      `/technician/work-orders/${job.workOrder.id}/scope`,
    );
    expect(answer.status).toBe(403);
  });
});
