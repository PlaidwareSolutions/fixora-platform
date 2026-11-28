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
 * FIX-TECH-011 against the REAL E2E composition (plan section 3, AC-1 to AC-3): no `page.route` and
 * no stub of the API origin anywhere in this file (founder round 20). The visit arrives through the
 * real Fulfillment routes, the work order is created by the real staff route, the scope is confirmed
 * and work started on the scope SCREEN (first test), then parts are recorded and corrected on the
 * parts SCREEN; the real `getInstalledPartsAsTechnician` read is the oracle of every assertion.
 */

interface WorkOrder {
  readonly id: string;
  readonly version: number;
  readonly state: string;
}
interface Part {
  readonly id: string;
  readonly description: string;
  readonly quantity: number;
  readonly manufacturer: string | null;
  readonly model_number: string | null;
  readonly serial_number: string | null;
  readonly installed_at: string;
  readonly supersedes_installed_part_id: string | null;
}
interface Parts {
  readonly parts: Part[];
  readonly work_order_version: number;
  readonly can_record_part: boolean;
  readonly correctable_part_ids: string[];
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
  readonly technician: TestPrincipal;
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
  return { requestId: visit.requestId, technician: visit.technician, workOrder: made };
}

const base = (job: Job) => `/technician/work-orders/${job.workOrder.id}`;

async function serverParts(job: Job): Promise<Parts> {
  return data<Parts>(
    await api(job.technician, 'GET', `${base(job)}/parts`),
    200,
    'getInstalledPartsAsTechnician',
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

const PART_INTENTS = 'fixora.technician.part-intents.v1';
const partPosts = (sent: { path: string; key: string | undefined }[]) =>
  sent.filter((p) => p.path.endsWith('/parts'));

test.describe.serial('FIX-TECH-011 Parts recording on the real server', () => {
  test.setTimeout(180_000);

  test.beforeAll(async () => {
    await activateFulfillmentPolicies();
    await activateSchedulingFixture();
  });

  test.afterAll(async () => {
    await retireSchedulingFixture();
  });

  test('AC-1 to AC-3: from started work a part is recorded on the screen (one POST), listed as the server holds it, then corrected by a new entry that never rewrites the first', async ({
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
    await page.getByTestId('scope-input').fill(`Replace the trap ${String(Date.now())}`);
    // FIX-TECH-021 D-6, D-7: the price, the review, then "Yes" (TEST DATA)
    await page.getByTestId('scope-labor').fill('125.50');
    await page.getByTestId('confirm-scope').click();
    await page.getByTestId('scope-confirm-yes').click();
    await expect(page.getByTestId('scope-result')).toContainText('Scope confirmed.');
    await page.getByTestId('start-work').click();
    await expect(page.getByTestId('scope-result')).toContainText('Work started.');

    // from the scope to the parts screen
    await page.getByTestId('scope-parts-link').click();
    await expect(page).toHaveURL(new RegExp(`/jobs/${job.requestId}/parts$`));
    await expect(page.getByRole('heading', { name: 'Parts', level: 1 })).toBeVisible();
    expect(await serverParts(job)).toMatchObject({
      parts: [],
      can_record_part: true,
      correctable_part_ids: [],
    });
    await expect(page.getByTestId('parts-empty')).toHaveText('No parts are recorded on this job.');
    await expect(page.getByTestId('part-form')).toBeVisible();
    await checkAccessibility();

    // an empty part is refused on the page, the field marked and focused, nothing sent
    await page.getByTestId('record-part').click();
    await expect(page.getByTestId('part-description')).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByTestId('part-quantity')).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByTestId('part-description')).toBeFocused();
    expect(partPosts(sent)).toHaveLength(0);
    await checkAccessibility();

    // AC-1: a double tap records ONE part with one key; it round-trips and is listed
    const first = `P-trap 1.25 inch ${String(Date.now())}`;
    await page.getByTestId('part-description').fill(first);
    await page.getByTestId('part-quantity').fill('2');
    await page.getByTestId('part-manufacturer').fill('Acme');
    await page.getByTestId('record-part').dblclick();
    const result = page.getByTestId('part-result');
    await expect(result).toContainText('Part recorded. Fixora confirmed it.');
    await expect(result).toBeFocused();
    expect(partPosts(sent)).toHaveLength(1);
    expect(partPosts(sent)[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
    const one = await serverParts(job);
    expect(one.parts).toHaveLength(1);
    expect(one.parts[0]).toMatchObject({
      description: first,
      quantity: 2,
      manufacturer: 'Acme',
      model_number: null,
      serial_number: null,
      supersedes_installed_part_id: null,
    });
    await expect(page.getByTestId('part')).toHaveCount(1);
    await expect(page.getByTestId('part-text')).toHaveText(first);
    await expect(page.getByTestId('part-item-quantity')).toHaveText('Quantity 2');
    // the form is empty again; nothing stays on the device once the server answered
    await expect(page.getByTestId('part-description')).toHaveValue('');
    expect(await page.evaluate((key) => localStorage.getItem(key), PART_INTENTS)).toBe(
      JSON.stringify({ version: 1, intents: [] }),
    );

    // AC-2: a correction is a new entry; the first is kept and marked from the server link only
    await page.getByTestId('correct-part').click();
    await expect(page.getByTestId('part-correcting')).toBeVisible();
    await expect(page.getByTestId('part-description')).toHaveValue(first);
    await expect(page.getByTestId('part-quantity')).toHaveValue('2');
    // rule 5: once something is typed, Correct (which fills the form) is no longer offered
    await expect(page.getByTestId('correct-part')).toHaveCount(0);
    const corrected = `P-trap 1.5 inch ${String(Date.now())}`;
    await page.getByTestId('part-description').fill(corrected);
    await page.getByTestId('part-quantity').fill('1');
    await page.getByTestId('part-serial').fill('SN-0042');
    await page.getByTestId('record-part').click();
    await expect(result).toContainText('Part recorded. Fixora confirmed it.');
    const two = await serverParts(job);
    expect(two.parts).toHaveLength(2);
    // the first entry is exactly as it was: nothing of it was rewritten
    expect(two.parts).toContainEqual(one.parts[0]);
    const correction = two.parts.find((p) => p.id !== one.parts[0]?.id);
    expect(correction).toMatchObject({
      description: corrected,
      quantity: 1,
      manufacturer: 'Acme',
      serial_number: 'SN-0042',
      supersedes_installed_part_id: one.parts[0]?.id,
    });
    expect(two.correctable_part_ids).toEqual([correction?.id]);
    await expect(page.getByTestId('part')).toHaveCount(2);
    await expect(page.locator('[data-testid="part"][data-corrected="yes"]')).toHaveCount(1);
    await expect(
      page.locator('[data-testid="part"][data-corrected="yes"]').getByTestId('part-text'),
    ).toHaveText(first);
    await expect(page.getByTestId('part-corrects')).toHaveCount(1);
    // only the server's correctable part is offered (the corrected one is not)
    await expect(page.getByTestId('correct-part')).toHaveCount(1);
    await expect(
      page.locator('[data-testid="part"][data-corrected="yes"]').getByTestId('correct-part'),
    ).toHaveCount(0);
    // the command refuses a second correction of the corrected part, as the read said
    const again = await api(job.technician, 'POST', `${base(job)}/parts`, {
      expected_version: two.work_order_version,
      description: 'Again',
      quantity: 1,
      installed_at: new Date().toISOString(),
      supersedes_installed_part_id: one.parts[0]?.id,
    });
    expect([
      again.status,
      (again.body as { error?: { code?: string; details?: { precondition?: string } } }).error,
    ]).toMatchObject([
      409,
      { code: 'SERVICE_PRECONDITION_NOT_MET', details: { precondition: 'ROW_ALREADY_SUPERSEDED' } },
    ]);
    expect(partPosts(sent)).toHaveLength(2);
    // AC-3: no money word anywhere on the screen (OD-W5-04)
    await expect(page.locator('main')).not.toContainText(/price|amount|cost|\$|USD/i);
    await checkAccessibility();

    // a reload shows the same history from the server
    await page.reload();
    await expect(page.getByTestId('part')).toHaveCount(2);
    await expect(page.locator('[data-testid="part"][data-corrected="yes"]')).toHaveCount(1);
  });

  test('rule 7: before work starts the server offers no part; the screen says so and links to the scope screen', async ({
    page,
  }) => {
    const job = await arrivedJob();
    data(
      await api(job.technician, 'POST', `${base(job)}/accept`, {
        expected_version: job.workOrder.version,
      }),
      200,
      'acceptWorkOrder',
    );
    expect(await serverParts(job)).toMatchObject({ parts: [], can_record_part: false });
    await signIn(page, job.technician.token);
    await page.goto(`/jobs/${job.requestId}/parts`);
    await expect(page.getByTestId('parts-closed')).toContainText(
      'Fixora does not offer recording a part on this job right now.',
    );
    await expect(page.getByTestId('part-form')).toHaveCount(0);
    await page.getByTestId('parts-scope-link').click();
    await expect(page).toHaveURL(new RegExp(`/jobs/${job.requestId}/scope$`));
  });

  test('a stranger sees no part of the job; the real read refuses them', async ({ page }) => {
    const job = await arrivedJob();
    await inProgressByApi(job);
    const other = await arrivedJob();
    await signIn(page, other.technician.token);
    await page.goto(`/jobs/${job.requestId}/parts`);
    await expect(page.getByTestId('parts-absent')).toBeVisible();
    await expect(page.getByTestId('part-form')).toHaveCount(0);
    const answer = await api(other.technician, 'GET', `${base(job)}/parts`);
    expect(answer.status).toBe(403);
  });
});
