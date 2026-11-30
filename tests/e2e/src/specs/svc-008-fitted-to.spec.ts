import type { Page } from '@playwright/test';

import {
  API_ORIGIN,
  FIXTURE_SESSION_KEY,
  activateFulfillmentPolicies,
  activateSchedulingFixture,
  api,
  concludedCase,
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
 * FIX-SVC-008 Part B against the REAL E2E composition: no `page.route` and no stub of the API origin
 * anywhere in this file (founder round 20). The home and its equipment are made through the real
 * Home routes, the case through the real Diagnosis and review routes, the visit through the real
 * Fulfillment routes (the request seeded by the control server, FIX-TECH-003; its optional case by
 * lead rulings 5 and 6), the work order by the real staff route, the scope confirmed and work started
 * on the scope SCREEN, then a part recorded on the parts SCREEN. The real
 * `listTechnicianPropertyEquipment` and `getInstalledPartsAsTechnician` reads are the oracles.
 */

interface WorkOrder {
  readonly id: string;
  readonly version: number;
}
interface Equipment {
  readonly request_id: string;
  readonly equipment: { readonly equipment_id: string; readonly category_key: string | null }[];
  readonly systems: { readonly category_key: string }[];
}
interface Parts {
  readonly parts: { readonly id: string; readonly equipment_id: string | null }[];
}
interface Home {
  readonly owner: TestPrincipal;
  readonly propertyId: string;
  /** The two equipment items, in the order they were added (the server's recording order). */
  readonly equipment: readonly [string, string];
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

/** A home with one system and two equipment items, all through the real Home routes (F13). */
async function homeWithEquipment(): Promise<Home> {
  const owner = await mintPrincipal('homeowner');
  const householdId = await createHouseholdFor(owner);
  const propertyId = await createPropertyFor(owner, householdId);
  const system = data<{ version: number; system: { system_id: string } }>(
    await api(owner, 'POST', `/properties/${propertyId}/systems`, {
      expected_version: 1,
      category_key: 'heating_cooling',
    }),
    201,
    'addPropertySystem',
  );
  const ids: string[] = [];
  let version = system.version;
  for (const category of ['air_conditioner', 'furnace']) {
    const made = data<{ version: number; equipment: { equipment_id: string } }>(
      await api(owner, 'POST', `/properties/${propertyId}/equipment`, {
        expected_version: version,
        system_id: system.system.system_id,
        category_key: category,
      }),
      201,
      'addEquipment',
    );
    version = made.version;
    ids.push(made.equipment.equipment_id);
  }
  const [first, second] = ids;
  if (first === undefined || second === undefined) throw new Error('two items were not added');
  return { owner, propertyId, equipment: [first, second] };
}

/** The visit on that home (its case when given), the work order by staff, then on site and accepted. */
async function acceptedJob(home: Home, diagnosticCaseId?: string): Promise<Job> {
  await ensureFixtureZone();
  const visit = await seedVisit({
    requester: home.owner,
    propertyId: home.propertyId,
    ...(diagnosticCaseId === undefined ? {} : { diagnosticCaseId }),
  });
  const assignment = data<{ assignments: { id: string; service_request_id: string }[] }>(
    await api(visit.technician, 'GET', '/technician/assignments'),
    200,
    'listMyAssignments',
  ).assignments.find((a) => a.service_request_id === visit.requestId);
  if (assignment === undefined) throw new Error('the accepted job is not listed');
  const made = data<{ work_order: WorkOrder }>(
    await api(await mintPlatformAdmin(), 'POST', '/manage/work-orders', {
      assignment_id: assignment.id,
    }),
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
  const accepted = data<{ work_order: WorkOrder }>(
    await api(visit.technician, 'POST', `/technician/work-orders/${made.id}/accept`, {
      expected_version: made.version,
    }),
    200,
    'acceptWorkOrder',
  ).work_order;
  return { requestId: visit.requestId, technician: visit.technician, workOrder: accepted };
}

/** FIX-TECH-008's journey on the scope SCREEN: confirm the scope, start work, then the parts screen. */
async function startOnScreen(page: Page, job: Job): Promise<void> {
  await page.goto(`/jobs/${job.requestId}/scope`);
  await page.getByTestId('scope-input').fill(`Replace the blower ${String(Date.now())}`);
  // FIX-TECH-021 D-6, D-7: the price, the review, then "Yes" (TEST DATA)
  await page.getByTestId('scope-labor').fill('125.50');
  await page.getByTestId('confirm-scope').click();
  await page.getByTestId('scope-confirm-yes').click();
  await expect(page.getByTestId('scope-result')).toContainText('Scope confirmed.');
  await page.getByTestId('start-work').click();
  await expect(page.getByTestId('scope-result')).toContainText('Work started.');
  await page.getByTestId('scope-parts-link').click();
  await expect(page).toHaveURL(new RegExp(`/jobs/${job.requestId}/parts$`));
  await expect(page.getByTestId('part-form')).toBeVisible();
}

async function serverEquipment(job: Job): Promise<Equipment> {
  return data<Equipment>(
    await api(job.technician, 'GET', `/technician/service-requests/${job.requestId}/equipment`),
    200,
    'listTechnicianPropertyEquipment',
  );
}
async function serverParts(job: Job): Promise<Parts> {
  return data<Parts>(
    await api(job.technician, 'GET', `/technician/work-orders/${job.workOrder.id}/parts`),
    200,
    'getInstalledPartsAsTechnician',
  );
}

/** Every POST of a part the page sent: its parsed body. No stub is installed. */
function partPosts(page: Page): Record<string, unknown>[] {
  const seen: Record<string, unknown>[] = [];
  page.on('request', (request) => {
    const url = request.url();
    if (request.method() === 'POST' && url.startsWith(`${API_ORIGIN}/api/`)) {
      if (url.endsWith('/parts')) seen.push(JSON.parse(request.postData() ?? '{}') as never);
    }
  });
  return seen;
}

test.describe.serial('FIX-SVC-008 Part B "Fitted to" on the real server', () => {
  test.setTimeout(180_000);

  test.beforeAll(async () => {
    await activateFulfillmentPolicies();
    await activateSchedulingFixture();
  });

  test.afterAll(async () => {
    await retireSchedulingFixture();
  });

  test('T-U-1 OD-SVC-008-B1: the request names no real case, so no item carries a category and none is offered; the part is recorded with no equipment_id key', async ({
    page,
    checkAccessibility,
  }) => {
    const home = await homeWithEquipment();
    const job = await acceptedJob(home);
    // the real list first: two items, every category null, no system (an unknown case, G-SVC-008-2)
    const listed = await serverEquipment(job);
    expect(listed.equipment.map((e) => e.equipment_id)).toEqual([...home.equipment]);
    expect(listed.equipment.map((e) => e.category_key)).toEqual([null, null]);
    expect(listed.systems).toEqual([]);

    await signIn(page, job.technician.token);
    const sent = partPosts(page);
    await startOnScreen(page, job);
    const group = page.getByTestId('part-equipment-choice');
    await expect(group.getByRole('radio')).toHaveCount(1);
    await expect(page.getByTestId('part-equipment-none')).toBeChecked();
    await expect(page.getByTestId('part-equipment-empty')).toBeVisible();
    await checkAccessibility();

    const words = `Blower capacitor ${String(Date.now())}`;
    await page.getByTestId('part-description').fill(words);
    await page.getByTestId('part-quantity').fill('1');
    await page.getByTestId('record-part').click();
    await expect(page.getByTestId('part-result')).toContainText(
      'Part recorded. Fixora confirmed it.',
    );
    expect(sent).toHaveLength(1);
    expect(Object.hasOwn(sent[0] ?? {}, 'equipment_id')).toBe(false);
    const parts = await serverParts(job);
    expect(parts.parts).toHaveLength(1);
    expect(parts.parts[0]?.equipment_id).toBeNull();
    // a part with no equipment shows no "Fitted to" line
    await expect(page.getByTestId('part-text')).toHaveText(words);
    await expect(page.getByTestId('part-equipment')).toHaveCount(0);
    await checkAccessibility();
  });

  test('T-U-2 AC-1: on a published case of the home, the offered items are the server list; the chosen item round-trips in exactly one POST and the stored part shows it', async ({
    page,
    checkAccessibility,
  }) => {
    const home = await homeWithEquipment();
    const [, fittedId] = home.equipment;
    const staff = await mintPlatformAdmin();
    // the case names item 2 through the real case-create route, concluded by the real review routes
    const caseId = await concludedCase(home.owner, staff, undefined, {
      propertyId: home.propertyId,
      equipmentId: fittedId,
    });
    const read = data<{ property_id: string; equipment_id: string | null; status: string }>(
      await api(home.owner, 'GET', `/diagnostics/${caseId}`),
      200,
      'getDiagnosticCase',
    );
    expect(read).toMatchObject({
      property_id: home.propertyId,
      equipment_id: fittedId,
      status: 'CUSTOMER_DECISION',
    });
    const job = await acceptedJob(home, caseId);
    // C-3: the brief reads the case's equipment (item 2, the furnace) and is not STOPPED
    const brief = data<{ state: string; equipment: { category_key: string } | null }>(
      await api(
        job.technician,
        'GET',
        `/technician/service-requests/${job.requestId}/diagnostic-brief`,
      ),
      200,
      'getTechnicianDiagnosticBrief',
    );
    expect(brief.state).not.toBe('STOPPED');
    expect(brief.equipment?.category_key).toBe('furnace');
    // G-SVC-008-1 option A: every item carries its category on the real list
    const listed = await serverEquipment(job);
    expect(listed.equipment).toEqual([
      { equipment_id: home.equipment[0], category_key: 'air_conditioner' },
      { equipment_id: fittedId, category_key: 'furnace' },
    ]);

    await signIn(page, job.technician.token);
    const sent = partPosts(page);
    await startOnScreen(page, job);
    // the radios are exactly the server's categorized items, numbered by the server's order
    const group = page.getByTestId('part-equipment-choice');
    await expect(group.getByRole('radio')).toHaveCount(3);
    await expect(group.locator('label[for="part-equipment-1"]')).toHaveText(
      'Equipment item 1, air_conditioner',
    );
    await expect(group.locator('label[for="part-equipment-2"]')).toHaveText(
      'Equipment item 2, furnace',
    );
    await expect(page.getByTestId('part-equipment-empty')).toHaveCount(0);
    // no id of the home's records is drawn as text
    await expect(page.locator('main')).not.toContainText(fittedId);

    await page.getByTestId('part-equipment-2').check();
    await expect(page.getByTestId('part-equipment-2')).toBeChecked();
    await checkAccessibility();
    const words = `Inducer motor ${String(Date.now())}`;
    await page.getByTestId('part-description').fill(words);
    await page.getByTestId('part-quantity').fill('1');
    await page.getByTestId('record-part').dblclick();
    await expect(page.getByTestId('part-result')).toContainText(
      'Part recorded. Fixora confirmed it.',
    );
    expect(sent).toHaveLength(1);
    expect(sent[0]?.equipment_id).toBe(fittedId);
    const parts = await serverParts(job);
    expect(parts.parts.map((p) => p.equipment_id)).toEqual([fittedId]);
    await expect(page.getByTestId('part-equipment')).toHaveText(
      'Fitted to: Equipment item 2, furnace',
    );
    // the form starts over at "None of these"
    await expect(page.getByTestId('part-equipment-none')).toBeChecked();
    await checkAccessibility();
    // a reload shows the same stored reference from the server
    await page.reload();
    await expect(page.getByTestId('part-equipment')).toHaveText(
      'Fitted to: Equipment item 2, furnace',
    );
  });
});
