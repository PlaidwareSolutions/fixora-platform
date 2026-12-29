import type { Page } from '@playwright/test';

import { PHONE, axe, structural } from '../harness/a11y-baseline.js';
import {
  FIXTURE_SESSION_KEY,
  activateSchedulingFixture,
  api,
  concludedCase,
  createHouseholdFor,
  createPropertyFor,
  data,
  ensureFixtureZone,
  ensureTrade,
  expect,
  mintPlatformAdmin,
  mintPrincipal,
  retireSchedulingFixture,
  test,
} from '../harness/index.js';
import type { TestPrincipal } from '../harness/index.js';

/**
 * The Services page of the founder's mobile design on the real server: a booked case stays listed as
 * its request, a cancelled request moves down, a case with no request is listed as itself, and every
 * home of the person is read. A visit under way and finished work are in `vs-008`, whose technician
 * this file does not have. Only the failed-read test cuts a request; the scheduling version is the
 * FIXTURE one.
 */
async function signIn(page: Page, principal: TestPrincipal): Promise<void> {
  await page.goto('/health');
  await page.evaluate(
    ([key, token]) => {
      sessionStorage.setItem(key, token);
    },
    [FIXTURE_SESSION_KEY, principal.token] as const,
  );
}

test.describe.serial('the Services page', () => {
  test.setTimeout(120_000);
  let owner: TestPrincipal;
  let bookedCase = '';
  let otherHome = '';

  test.beforeAll(async () => {
    await ensureFixtureZone();
    const staff = await mintPlatformAdmin();
    await ensureTrade(staff, 'PLUMBING');
    await activateSchedulingFixture();
    owner = await mintPrincipal('homeowner');
    const household = await createHouseholdFor(owner);
    const home = await createPropertyFor(owner, household);
    const item = data<{ version: number; system: { system_id: string } }>(
      await api(owner, 'POST', `/properties/${home}/systems`, {
        expected_version: 1,
        category_key: 'plumbing',
      }),
      201,
      'addPropertySystem',
    );
    const equipment = data<{ equipment: { equipment_id: string } }>(
      await api(owner, 'POST', `/properties/${home}/equipment`, {
        expected_version: item.version,
        system_id: item.system.system_id,
        category_key: 'garbage_disposal',
      }),
      201,
      'addEquipment',
    );
    bookedCase = await concludedCase(owner, staff, 'PLUMBING', {
      propertyId: home,
      equipmentId: equipment.equipment.equipment_id,
    });
    otherHome = await createPropertyFor(owner, household);
  });
  test.afterAll(async () => {
    await retireSchedulingFixture();
  });

  test('a person with nothing open sees the empty page and its two ways on', async ({ page }) => {
    const other = await mintPrincipal('homeowner');
    await createPropertyFor(other, await createHouseholdFor(other));
    await signIn(page, other);
    await page.goto('/services');
    const main = page.locator('main');
    await expect(main).toContainText('No open services.');
    await main.getByRole('link', { name: 'See finished work' }).click();
    await expect(page).toHaveURL(/\/history$/);
    await page.goBack();
    await main.getByRole('link', { name: 'Start a diagnosis' }).click();
    await expect(page).toHaveURL(/\/diagnose$/);
  });

  test('a booked case stays listed as its request; cancelled, it moves down; the count follows', async ({
    page,
  }) => {
    await signIn(page, owner);
    const rows = page.getByTestId('service-row');
    await page.goto('/services');
    await expect(rows).toHaveCount(1);
    await expect(rows).toHaveAttribute('data-kind', 'case');

    // booked on the real screens
    await page.goto(`/diagnose/result?case=${bookedCase}`);
    await page.getByTestId('booking-entry').click();
    await page.getByTestId('booking-window').first().check();
    await page.getByTestId('booking-review-button').click();
    await page.getByTestId('booking-send').click();
    await expect(page).toHaveURL(/\/diagnose\/request\?request=[0-9a-f-]{36}$/);
    const requestId = new URL(page.url()).searchParams.get('request') ?? '';

    // a second home with a case of its own
    data(
      await api(owner, 'POST', '/diagnostics', { property_id: otherHome }),
      201,
      'createDiagnosticCase',
    );
    const menu = page.getByRole('navigation', { name: 'Main' });
    await expect(menu.getByRole('link', { name: 'Services', exact: true })).toBeVisible();
    await menu.getByRole('link', { name: 'Services' }).click();
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText('Problem you started to describe');
    await expect(rows.nth(1)).toContainText('Plumbing');
    await expect(rows.nth(1)).toContainText('Looking for a technician');
    await expect(rows.nth(1)).toContainText('Fixtureville');
    await expect(menu.getByRole('link', { name: 'Services 2 open' })).toBeVisible();
    await expect(page.getByTestId('ended-services')).toHaveCount(0);

    // the home page shows the same two
    await menu.getByRole('link', { name: 'Home', exact: true }).click();
    await expect(page.getByTestId('open-services').getByTestId('service-row')).toHaveCount(2);

    data(
      await api(owner, 'POST', `/service-requests/${requestId}/cancel`, {
        reason_code: 'NO_LONGER_NEEDED',
      }),
      200,
      'cancelServiceRequest',
    );
    await menu.getByRole('link', { name: 'Services' }).click();
    const ended = page.getByTestId('ended-services').getByTestId('service-row');
    await expect(ended).toHaveCount(1);
    await expect(ended).toContainText('Cancelled');
    await expect(rows).toHaveCount(2); // one open, one cancelled
    await expect(menu.getByRole('link', { name: 'Services 1 open' })).toBeVisible();
    await ended.click();
    await expect(page).toHaveURL(new RegExp(`/diagnose/request\\?request=${requestId}$`));
    await expect(page.getByTestId('request-title')).toHaveText('This request was cancelled');
  });

  test('a failed read shows no list and can be tried again; another person reads nothing of it', async ({
    page,
  }) => {
    await signIn(page, owner);
    await page.route('**/api/v1/diagnostics?*', (route) => route.abort());
    await page.goto('/services');
    await expect(page.locator('main [role="alert"]')).toBeVisible();
    await expect(page.getByTestId('service-row')).toHaveCount(0);
    await page.unrouteAll();
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByTestId('service-row')).toHaveCount(2);
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/\/$/);

    const stranger = await mintPrincipal('homeowner');
    await createHouseholdFor(stranger);
    await signIn(page, stranger);
    await page.goto('/services');
    await expect(page.locator('main')).toContainText('No open services.');
    await expect(page.getByTestId('service-row')).toHaveCount(0);
  });

  test('a home whose cases the server refuses is named as not read, here, at home and in the menu', async ({
    page,
  }) => {
    const person = await mintPrincipal('homeowner');
    await createPropertyFor(person, await createHouseholdFor(person));
    await signIn(page, person);
    await page.route('**/api/v1/diagnostics?*', (route) =>
      route.fulfill({
        status: 403,
        json: { error: { code: 'AUTH_FORBIDDEN', message: 'x', retryable: false, details: {} } },
      }),
    );
    const main = page.locator('main');
    for (const path of ['/services', '/home']) {
      await page.goto(path);
      await expect(page.getByTestId('services-not-read')).toBeVisible();
      await expect(main).not.toContainText('No open services');
      await expect(page.getByRole('link', { name: 'Services', exact: true })).toBeVisible();
    }
    await page.unrouteAll();
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByTestId('services-not-read')).toHaveCount(0);
  });

  test('a request of an archived home is on both pages, also when no other home is left', async ({
    page,
  }) => {
    const person = await mintPrincipal('homeowner');
    const home = await createPropertyFor(person, await createHouseholdFor(person));
    data(await api(person, 'POST', '/diagnostics', { property_id: home }), 201, 'case');
    await signIn(page, person);
    // no screen archives a home: the server's own answer, with that one word changed
    await page.route('**/api/v1/properties', async (route) => {
      const answer = await route.fetch();
      const body = (await answer.json()) as { data: { properties: { status: string }[] } };
      for (const property of body.data.properties) property.status = 'ARCHIVED';
      await route.fulfill({ response: answer, json: body });
    });
    for (const path of ['/services', '/home']) {
      await page.goto(path);
      await expect(page.getByTestId('service-row')).toHaveCount(1);
    }
    await expect(page.getByTestId('enroll-card')).toBeVisible();
    await expect(page.getByTestId('passport-card')).toHaveCount(0);
  });

  test('on a wide window the menu is beside the page and pushes nothing down', async ({ page }) => {
    await signIn(page, owner);
    for (const width of [1280, 1440, 1920]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto('/services');
      await expect(page.getByRole('link', { name: 'Services 1 open' })).toBeVisible();
      const at = await page.evaluate(() => {
        const box = (one: Element) => one.getBoundingClientRect();
        const entries = [...document.querySelectorAll('header.shell li > *')].map(box);
        const main = document.querySelector('main');
        if (main === null) return undefined;
        return {
          menuRight: Math.max(...entries.map((one) => one.right)),
          menuBottom: Math.max(...entries.map((one) => one.bottom)),
          rows: new Set(entries.map((one) => Math.round(one.top))).size,
          entries: entries.length,
          pageLeft: box(main).left,
          pageTop: box(main).top,
        };
      });
      expect(at?.menuRight, String(width)).toBeLessThanOrEqual(at?.pageLeft ?? 0);
      expect(at?.menuBottom, String(width)).toBeLessThanOrEqual(800);
      expect(at?.rows, String(width)).toBe(at?.entries);
      expect(at?.pageTop, String(width)).toBe(0);
    }
  });

  for (const colorScheme of ['light', 'dark'] as const) {
    test(`it is accessible on a small phone, ${colorScheme}, from the bottom bar`, async ({
      page,
    }) => {
      await page.setViewportSize(PHONE);
      await page.emulateMedia({ colorScheme });
      await signIn(page, owner);
      await page.goto('/home');
      await page.getByRole('link', { name: /^Services/ }).click();
      await expect(page.getByTestId('ended-services')).toBeVisible();
      expect(await axe(page)).toEqual([]);
      expect(await structural(page, true)).toEqual([]);
    });
  }
});
