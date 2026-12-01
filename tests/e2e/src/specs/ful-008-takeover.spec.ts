import type { Browser, Page } from '@playwright/test';

import {
  API_ORIGIN,
  FIXTURE_SESSION_KEY,
  TECHNICIAN_WEB_ORIGIN,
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

/**
 * FIX-FUL-008 (founder round 17, GAP-1 and GAP-2) in the technician's browser against the REAL E2E
 * composition: no `page.route` and no stub of the API origin anywhere in this file. The control
 * server seeds only what no route creates yet (the request, the technician's Supply facts and the
 * offer: FIX-TECH-003's fixture); the technician accepts and sets the visit time through the real
 * routes; staff suspend the technician and take the request over through the real staff routes.
 * Every assertion is on what the real Fulfillment and Supply routes and PostgreSQL answered.
 */

/** A tab signed in through the fixture adapter's session key on `origin` (as `signInAs` does). */
async function signedIn(browser: Browser, origin: string, token: string): Promise<Page> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${origin}/health`);
  await page.evaluate(
    ([key, value]) => {
      sessionStorage.setItem(key, value);
    },
    [FIXTURE_SESSION_KEY, token] as const,
  );
  return page;
}

/** Every API path the page asked for; a stub would answer without the real routes, none is installed. */
function apiPaths(page: Page): string[] {
  const paths: string[] = [];
  page.on('request', (request) => {
    if (request.url().startsWith(`${API_ORIGIN}/api/`) && request.method() !== 'OPTIONS') {
      paths.push(`${request.method()} ${new URL(request.url()).pathname.replace('/api/v1', '')}`);
    }
  });
  return paths;
}

test.describe
  .serial('FIX-FUL-008 a suspended technician and the staff takeover through the real screens and server', () => {
  test.setTimeout(120_000);

  test.beforeAll(async () => {
    await activateFulfillmentPolicies();
    await activateSchedulingFixture();
  });

  test.afterAll(async () => {
    await retireSchedulingFixture();
  });

  test('GAP-1: once suspended, the technician sees the visit with no action and every progress press is refused; GAP-2: after the staff takeover the visit is no longer theirs', async ({
    browser,
  }) => {
    await ensureFixtureZone();
    const owner = await mintPrincipal('homeowner');
    const householdId = await createHouseholdFor(owner);
    const propertyId = await createPropertyFor(owner, householdId);
    const visit = await seedVisit({ requester: owner, propertyId });
    const staff = await mintPlatformAdmin();

    // before: the server offers the assignee the progress word, and the page shows it
    const page = await signedIn(browser, TECHNICIAN_WEB_ORIGIN, visit.technician.token);
    const paths = apiPaths(page);
    await page.goto(`${TECHNICIAN_WEB_ORIGIN}/schedule/${visit.appointmentId}`);
    await expect(page.getByTestId('appointment-state')).toHaveText('Confirmed.');
    await expect(page.getByTestId('en-route')).toBeVisible();

    // staff suspend the technician through the real Supply route
    const technician = data<{ version: number }>(
      await api(staff, 'GET', `/technicians/${visit.technicianId}`),
      200,
      'getTechnician',
    );
    data(
      await api(staff, 'POST', `/manage/technicians/${visit.technicianId}/suspend`, {
        expected_version: technician.version,
        reason_code: 'SAFETY_INCIDENT_UNDER_REVIEW',
      }),
      200,
      'suspendTechnician',
    );

    // GAP-1: the page, read again, shows the visit and no action, because the server lists none
    await page.reload();
    await expect(page.getByTestId('appointment-state')).toHaveText('Confirmed.');
    await expect(page.getByTestId('no-actions')).toBeVisible();
    await expect(page.getByTestId('en-route')).toHaveCount(0);
    await expect(page.getByTestId('appointment-actions')).toHaveCount(0);
    expect(
      data<{ allowed_actions: string[] }>(
        await api(visit.technician, 'GET', `/technician/appointments/${visit.appointmentId}`),
        200,
        'getTechnicianAppointment',
      ).allowed_actions,
    ).toEqual([]);
    // and a press made anyway is refused by the server with the stranger's answer
    const pressed = await api(
      visit.technician,
      'POST',
      `/technician/appointments/${visit.appointmentId}/en-route`,
      {},
    );
    expect([pressed.status, (pressed.body as { error?: { code?: string } }).error?.code]).toEqual([
      403,
      'FULFILLMENT_ACTOR_NOT_PERMITTED',
    ]);
    expect(paths).toContain(`GET /technician/appointments/${visit.appointmentId}`);

    // GAP-2: staff take the request over at the version the household reads, through the real route
    const request = data<{ version: number; state: string }>(
      await api(owner, 'GET', `/service-requests/${visit.requestId}`),
      200,
      'getServiceRequest',
    );
    expect(request.state).toBe('SCHEDULED');
    const taken = data<{
      request: { state: string };
      ended_assignment: { end_reason: string };
      cancelled_appointment_ids: string[];
    }>(
      await api(staff, 'POST', `/manage/service-requests/${visit.requestId}/take-over`, {
        expected_version: request.version,
        reason_code: 'ASSIGNED_TECHNICIAN_SUSPENDED',
      }),
      200,
      'takeOverServiceRequest',
    );
    expect(taken.request.state).toBe('MANUAL_DISPATCH');
    expect(taken.ended_assignment.end_reason).toBe('STAFF_TAKEOVER');
    expect(taken.cancelled_appointment_ids).toEqual([visit.appointmentId]);

    // the displaced technician's page is refused by the server and says so; the job list is empty of it
    await page.reload();
    await expect(page.locator('[data-state="forbidden"]')).toContainText('not available to you');
    await expect(page.getByTestId('appointment-actions')).toHaveCount(0);
    await expect(page.getByTestId('no-actions')).toHaveCount(0);
    const jobs = data<{ assignments: { service_request_id: string }[] }>(
      await api(visit.technician, 'GET', '/technician/assignments'),
      200,
      'listMyAssignments',
    );
    expect(jobs.assignments.map((a) => a.service_request_id)).not.toContain(visit.requestId);
    await page.context().close();
  });
});
