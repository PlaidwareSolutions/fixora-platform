import type { Browser, Page } from '@playwright/test';

import {
  API_ORIGIN,
  FIXTURE_SESSION_KEY,
  TECHNICIAN_WEB_ORIGIN,
  WEB_ORIGIN,
  activateFulfillmentPolicies,
  activateSchedulingFixture,
  retireSchedulingFixture,
  api,
  createHouseholdFor,
  createPropertyFor,
  data,
  ensureFixtureZone,
  expect,
  mintPrincipal,
  seedOffers,
  seedVisit,
  test,
} from '../harness/index.js';

/**
 * FIX-FUL-007 in two browsers against the REAL E2E composition (plan section 5, AC-1, AC-2): no
 * `page.route` and no stub of the API origin anywhere in this file; every assertion is on what the
 * real Fulfillment routes, authorizer, Trust & Risk preview and PostgreSQL answered. The control
 * server seeds only what no route creates yet (the request, the technician's Supply facts and the
 * offer: FIX-TECH-003's fixture), the technician accepts and sets the visit time through the real
 * routes (the screen for that is FIX-TECH-020), and the FIXTURE policy versions are authored through
 * Trust & Risk's own commands. It lives in the technician project because those fixture versions
 * must not be active while the chromium project's fail-closed specs run (the config's ordering).
 */

/** A tab signed in through the fixture adapter's session key on `origin` (as `signInAs` does). */
async function signedIn(
  browser: Browser,
  origin: string,
  token: string,
  timezoneId?: string,
): Promise<Page> {
  const context = await browser.newContext(timezoneId === undefined ? {} : { timezoneId });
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

/** The buttons the technician page shows, as the server's words. */
async function shownWords(page: Page): Promise<string[]> {
  const words: string[] = [];
  for (const [testId, word] of [
    ['reschedule', 'RESCHEDULE'],
    ['cancel', 'CANCEL'],
    ['en-route', 'MARK_EN_ROUTE'],
    ['arrived', 'MARK_ARRIVED'],
  ] as const) {
    if ((await page.getByTestId(testId).count()) > 0) words.push(word);
  }
  return words;
}

test.describe
  .serial('FIX-FUL-007 the visit read model through the real screens and the real server', () => {
  test.setTimeout(120_000);

  test.beforeAll(async () => {
    await activateFulfillmentPolicies();
    await activateSchedulingFixture();
  });

  // review m7: no later spec inherits the fixture scheduling version
  test.afterAll(async () => {
    await retireSchedulingFixture();
  });

  test('the technician page shows exactly the server-allowed buttons: confirmed, on the way, arrived', async ({
    browser,
  }) => {
    const visit = await seedVisit();
    const serverWords = async (): Promise<string[]> =>
      data<{ allowed_actions: string[] }>(
        await api(visit.technician, 'GET', `/technician/appointments/${visit.appointmentId}`),
        200,
        'getTechnicianAppointment',
      ).allowed_actions;
    const page = await signedIn(browser, TECHNICIAN_WEB_ORIGIN, visit.technician.token);
    const paths = apiPaths(page);
    await page.goto(`${TECHNICIAN_WEB_ORIGIN}/schedule/${visit.appointmentId}`);
    await expect(page.getByTestId('appointment-state')).toHaveText('Confirmed.');
    // the active fixture version allows two reschedules per side and none was made: all three words
    await expect(page.getByTestId('en-route')).toHaveText("I'm on my way");
    expect(await serverWords()).toEqual(['RESCHEDULE', 'CANCEL', 'MARK_EN_ROUTE']);
    expect(await shownWords(page)).toEqual(await serverWords());
    // the page asked the technician's own read, never the household's, and never fell back to a list
    expect(paths).toContain(`GET /technician/appointments/${visit.appointmentId}`);
    expect(paths).not.toContain(`GET /appointments/${visit.appointmentId}`);

    await page.getByTestId('en-route').click();
    await expect(page.locator('[data-state="en_route"]')).toContainText('Fixora confirmed it');
    // the command's answer carries no allowance: the page read the server again and shows its words
    await expect(page.getByTestId('arrived')).toHaveText("I've arrived");
    expect(await serverWords()).toEqual(['MARK_ARRIVED']);
    expect(await shownWords(page)).toEqual(['MARK_ARRIVED']);

    await page.getByTestId('arrived').click();
    await expect(page.locator('[data-state="arrived"]')).toContainText('Fixora confirmed it');
    await expect(page.getByTestId('no-actions')).toBeVisible();
    expect(await serverWords()).toEqual([]);
    expect(await shownWords(page)).toEqual([]);
    await page.context().close();
  });

  test('a technician who is not on the visit is refused by the server and the page says so', async ({
    browser,
  }) => {
    const visit = await seedVisit();
    const stranger = (await seedOffers(1)).offers[0]?.technician;
    if (stranger === undefined) throw new Error('no second technician');
    const refused = await api(stranger, 'GET', `/technician/appointments/${visit.appointmentId}`);
    expect(refused.status).toBe(403);
    const page = await signedIn(browser, TECHNICIAN_WEB_ORIGIN, stranger.token);
    await page.goto(`${TECHNICIAN_WEB_ORIGIN}/schedule/${visit.appointmentId}`);
    await expect(page.locator('[data-state="forbidden"]')).toContainText('not available to you');
    await expect(page.getByTestId('appointment-actions')).toHaveCount(0);
    await page.context().close();
  });

  test('the homeowner finds the appointment from the request (no appointment id in the address) and sees cancel exactly when the server lists it', async ({
    browser,
  }) => {
    await ensureFixtureZone();
    const owner = await mintPrincipal('homeowner');
    const householdId = await createHouseholdFor(owner);
    const propertyId = await createPropertyFor(owner, householdId);
    const visit = await seedVisit({
      requester: owner,
      propertyId,
      withRegion: true,
      daysAhead: true,
    });
    // a browser in another zone (review m7): the card must still show the region's time
    const page = await signedIn(browser, WEB_ORIGIN, owner.token, 'Asia/Tokyo');
    const paths = apiPaths(page);
    await page.goto(`${WEB_ORIGIN}/diagnose/request?request=${visit.requestId}`);
    expect(page.url()).not.toContain('appointment=');
    const card = page.getByTestId('appointment');
    await expect(card).toHaveAttribute('data-outcome', 'scheduled');
    // FIX-FUL-006 review m7: the household's read names the region's zone, and the card shows the
    // visit in it (Central time on the fixture region), not in the browser's zone
    const zoned = data<{ time_zone: string | null }>(
      await api(owner, 'GET', `/appointments/${visit.appointmentId}`),
      200,
      'getAppointment',
    );
    expect(zoned.time_zone).not.toBeNull();
    await expect(page.getByTestId('appointment-window')).toHaveText(/ C[SD]T$/);
    // the server lists the cancel reasons and no replacement window (OD-FUL-007-01)
    const allowance = data<{
      allowed_actions: { reschedule: { windows: unknown[] }; cancel: { reason_codes: string[] } };
    }>(
      await api(owner, 'GET', `/appointments/${visit.appointmentId}`),
      200,
      'getAppointment',
    ).allowed_actions;
    expect(allowance.cancel.reason_codes.length).toBeGreaterThan(0);
    expect(allowance.reschedule.windows).toEqual([]);
    // the visit and the whole request can both be cancelled: one button asks which
    await expect(page.getByTestId('cancel-ask')).toBeVisible();
    await expect(page.getByTestId('reschedule-open')).toHaveCount(0);
    expect(paths).toContain(`GET /service-requests/${visit.requestId}`);
    expect(paths).toContain(`GET /appointments/${visit.appointmentId}`);

    // the homeowner cancels through the card; the server confirms and then lists nothing
    await page.getByTestId('cancel-ask').click();
    await page.getByTestId('cancel-open').click();
    await page.getByTestId('cancel-reason').first().check();
    await page.getByTestId('cancel-send').click();
    await expect(page.getByTestId('appointment-status')).toHaveText(
      'Fixora confirmed the cancellation.',
    );
    await expect(card).toHaveAttribute('data-outcome', 'cancelled');
    await expect(page.getByTestId('cancel-open')).toHaveCount(0);
    expect(
      data<{ allowed_actions: { cancel: { reason_codes: string[] } } }>(
        await api(owner, 'GET', `/appointments/${visit.appointmentId}`),
        200,
        'getAppointment',
      ).allowed_actions.cancel.reason_codes,
    ).toEqual([]);
    await page.context().close();
  });

  test('when the technician is on the way the homeowner card shows it from the request and offers no change, as the server lists none', async ({
    browser,
  }) => {
    await ensureFixtureZone();
    const owner = await mintPrincipal('homeowner');
    const householdId = await createHouseholdFor(owner);
    const propertyId = await createPropertyFor(owner, householdId);
    const visit = await seedVisit({ requester: owner, propertyId });
    data(
      await api(
        visit.technician,
        'POST',
        `/technician/appointments/${visit.appointmentId}/en-route`,
        {},
      ),
      200,
      'markTechnicianEnRoute',
    );
    const page = await signedIn(browser, WEB_ORIGIN, owner.token);
    await page.goto(`${WEB_ORIGIN}/diagnose/request?request=${visit.requestId}`);
    await expect(page.getByTestId('appointment')).toHaveAttribute('data-outcome', 'enroute');
    await expect(page.getByTestId('cancel-open')).toHaveCount(0);
    await expect(page.getByTestId('reschedule-open')).toHaveCount(0);
    expect(
      data<{ allowed_actions: { cancel: { reason_codes: string[] } } }>(
        await api(owner, 'GET', `/appointments/${visit.appointmentId}`),
        200,
        'getAppointment',
      ).allowed_actions.cancel.reason_codes,
    ).toEqual([]);
    await page.context().close();
  });

  test('G-FUL-002-1: the homeowner cancels the whole request with a visit planned; the visit, the assignment and the request end on the server', async ({
    browser,
  }) => {
    await ensureFixtureZone();
    const owner = await mintPrincipal('homeowner');
    const propertyId = await createPropertyFor(owner, await createHouseholdFor(owner));
    const visit = await seedVisit({ requester: owner, propertyId });
    const page = await signedIn(browser, WEB_ORIGIN, owner.token);
    await page.goto(`${WEB_ORIGIN}/diagnose/request?request=${visit.requestId}`);
    await page.getByTestId('cancel-ask').click();
    await page.getByTestId('cancel-request-open').click();
    await expect(page.getByTestId('cancel-terms')).toContainText('The planned visit is cancelled');
    await page.getByLabel('I no longer need this').check();
    await page.getByRole('button', { name: 'Cancel the whole request' }).click();
    await expect(page.getByTestId('request-title')).toHaveText('This request was cancelled');
    await expect(page.locator('#request-heading')).toBeFocused();
    expect(
      data<{ state: string }>(
        await api(owner, 'GET', `/appointments/${visit.appointmentId}`),
        200,
        'getAppointment',
      ).state,
    ).toBe('CANCELLED');
    const late = await api(
      visit.technician,
      'POST',
      `/technician/appointments/${visit.appointmentId}/en-route`,
      {},
    );
    expect(late.status).toBeGreaterThanOrEqual(400);
    await page.context().close();
  });

  test('G-FUL-002-1: the technician sets out while the homeowner is choosing: the server refuses, and the page keeps the words and the focus beside the visit under way', async ({
    browser,
  }) => {
    await ensureFixtureZone();
    const owner = await mintPrincipal('homeowner');
    const propertyId = await createPropertyFor(owner, await createHouseholdFor(owner));
    const visit = await seedVisit({ requester: owner, propertyId });
    const page = await signedIn(browser, WEB_ORIGIN, owner.token);
    await page.goto(`${WEB_ORIGIN}/diagnose/request?request=${visit.requestId}`);
    await page.getByTestId('cancel-ask').click();
    await page.getByTestId('cancel-request-open').click();
    await page.getByLabel('Another reason').check();
    data(
      await api(
        visit.technician,
        'POST',
        `/technician/appointments/${visit.appointmentId}/en-route`,
        {},
      ),
      200,
      'markTechnicianEnRoute',
    );
    await page.getByRole('button', { name: 'Cancel the whole request' }).click();
    await expect(page.getByTestId('cancel-request-refused')).toHaveAttribute(
      'data-kind',
      'under_way',
    );
    await expect(page.getByTestId('appointment')).toHaveAttribute('data-outcome', 'enroute');
    await expect(page.getByTestId('cancel-request-refused')).toContainText(
      'only a person at Fixora can stop this visit',
    );
    await expect(page.locator('#cancel-request-heading')).toBeFocused();
    await page.context().close();
  });
});
