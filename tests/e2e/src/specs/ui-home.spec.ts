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
 * The home page of the founder's mobile design on the real server: the address, the open case, the
 * home passport's real progress, the trade tiles that open the one diagnosis. Nothing is mocked.
 */
async function openHome(page: Page, principal: TestPrincipal, path = '/home'): Promise<void> {
  await page.goto('/health');
  await page.evaluate(
    ([key, token]) => {
      sessionStorage.setItem(key, token);
    },
    [FIXTURE_SESSION_KEY, principal.token] as const,
  );
  await page.goto(path);
  await expect(page.getByTestId('household-role')).toBeVisible();
}

async function addEquipment(
  principal: TestPrincipal,
  propertyId: string,
  [system_key, category_key]: readonly [string, string],
): Promise<string> {
  const system = data<{ version: number; system: { system_id: string } }>(
    await api(principal, 'POST', `/properties/${propertyId}/systems`, {
      expected_version: 1,
      category_key: system_key,
    }),
    201,
    'addPropertySystem',
  );
  return data<{ equipment: { equipment_id: string } }>(
    await api(principal, 'POST', `/properties/${propertyId}/equipment`, {
      expected_version: system.version,
      system_id: system.system.system_id,
      category_key,
    }),
    201,
    'addEquipment',
  ).equipment.equipment_id;
}

test.beforeAll(async () => {
  await ensureFixtureZone();
});

test('a person with no home is offered to enroll one, and nothing open is claimed', async ({
  page,
}) => {
  const person = await mintPrincipal('homeowner');
  await createHouseholdFor(person);
  await openHome(page, person);
  await expect(page.getByTestId('open-services')).toHaveCount(0);
  await expect(page.getByTestId('passport-card')).toHaveCount(0);
  await page.getByTestId('enroll-card').click();
  await expect(page).toHaveURL(/\/property\/onboard$/);
});

test('the passport counts what the server holds, a tile opens the one diagnosis, and the open case comes back', async ({
  page,
}) => {
  const person = await mintPrincipal('homeowner');
  const propertyId = await createPropertyFor(person, await createHouseholdFor(person));
  await openHome(page, person);
  await expect(page.getByTestId('home-address')).toHaveText(/Fixtureville/);
  const passport = page.getByTestId('passport-card');
  await expect(passport).toContainText('1 of 2 saved');
  await expect(page.getByTestId('open-services')).toHaveCount(0);
  await expect(page.getByTestId('trade-tile')).toHaveText(['Plumbing', 'AC & heat', 'Electrical']);

  // the passport opens the home; with equipment recorded, it is complete
  await passport.click();
  await expect(page).toHaveURL(new RegExp(`/property\\?property=${propertyId}$`));
  await addEquipment(person, propertyId, ['heating_cooling', 'furnace']);
  await page.goto('/home');
  await expect(passport).toContainText('1 equipment item saved');

  // a tile is a way in to the same diagnosis, for this home
  await page.getByRole('link', { name: 'Electrical' }).click();
  await expect(page).toHaveURL(new RegExp(`/diagnose\\?property=${propertyId}$`));
  await expect(page.getByRole('radio')).toBeChecked();
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await expect(page).toHaveURL(/\/diagnose\/intake\?case=/);
  const caseId = new URL(page.url()).searchParams.get('case') ?? '';

  // the started case is on the home page and opens its progress
  await page.goto('/home');
  const row = page.getByTestId('open-services').getByTestId('service-row');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('Problem you started to describe');
  await expect(row).toContainText('Not sent yet');
  await row.click();
  await expect(page).toHaveURL(new RegExp(`/diagnose/status\\?case=${caseId}$`));
});

test('with several homes the person chooses one, and the passport and the tiles follow', async ({
  page,
}) => {
  const person = await mintPrincipal('homeowner');
  const household = await createHouseholdFor(person);
  const homes = [
    await createPropertyFor(person, household),
    await createPropertyFor(person, household),
  ];
  await openHome(page, person);
  const choice = page.getByRole('combobox', { name: 'Choose a home' });
  await expect(choice.locator('option')).toHaveCount(2);
  for (const home of homes) {
    await choice.selectOption(home);
    await expect(page.getByTestId('passport-card')).toHaveAttribute(
      'href',
      `/property?property=${home}`,
    );
    await expect(page.getByTestId('trade-tile').first()).toHaveAttribute(
      'href',
      `/diagnose?property=${home}`,
    );
  }
  // the choice is in the address, so it is still there after a reload
  await page.reload();
  await expect(choice).toHaveValue(homes[1] ?? '');
});

test('a failed read of the homes or the services says so in its place and can be tried again', async ({
  page,
}) => {
  const person = await mintPrincipal('homeowner');
  const propertyId = await createPropertyFor(person, await createHouseholdFor(person));
  data(await api(person, 'POST', '/diagnostics', { property_id: propertyId }), 201, 'case');
  await page.route('**/api/v1/diagnostics?*', (route) => route.abort());
  await openHome(page, person);
  const failed = page.getByText('Your open services could not be shown.');
  await expect(failed).toBeVisible();
  await page.unroute('**/api/v1/diagnostics?*');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(failed).toHaveCount(0);
  await expect(page.getByTestId('service-row')).toHaveCount(1);
});

test('what is kept from before a failed read is labelled once, and one tap reads it again', async ({
  page,
}) => {
  const person = await mintPrincipal('homeowner');
  const propertyId = await createPropertyFor(person, await createHouseholdFor(person));
  for (let n = 0; n < 5; n += 1) {
    data(await api(person, 'POST', '/diagnostics', { property_id: propertyId }), 201, 'case');
  }
  await openHome(page, person);
  const rows = page.getByTestId('service-row');
  await expect(rows).toHaveCount(3);
  await expect(page.getByTestId('passport-card')).toContainText('1 of 2 saved');
  await expect(page.getByRole('link', { name: 'See all 5' })).toHaveAttribute('href', '/services');

  // back to the tab with the server out of reach: all three reads fail, one notice says so
  const comeBack = () =>
    page.evaluate(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
  const notice = page.getByTestId('stale-notice');
  await expect(notice).toHaveCount(0);
  await page.route('**/api/v1/**', (route) => route.abort());
  await comeBack();
  await expect(notice).toHaveCount(1);
  await expect(notice).toContainText('This may be out of date.');
  await expect(rows).toHaveCount(3);
  await page.unroute('**/api/v1/**');
  const asked: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/api/v1/booking/service-requests')) asked.push(request.url());
  });
  await notice.getByRole('button', { name: 'Try again' }).click();
  await expect(notice).toHaveCount(0);
  await expect(rows).toHaveCount(3);
  // the five cases hold no request: they are not asked one by one again
  expect(asked).toEqual([]);
});

test('a request made in another tab is on the home page when the person comes back to it', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const staff = await mintPlatformAdmin();
  await ensureTrade(staff, 'PLUMBING');
  await activateSchedulingFixture();
  try {
    const person = await mintPrincipal('homeowner');
    const propertyId = await createPropertyFor(person, await createHouseholdFor(person));
    const equipmentId = await addEquipment(person, propertyId, ['plumbing', 'garbage_disposal']);
    const caseId = await concludedCase(person, staff, 'PLUMBING', { propertyId, equipmentId });
    await openHome(page, person);
    const row = page.getByTestId('open-services').getByTestId('service-row');
    await expect(row).toHaveCount(1);
    await expect(row).toContainText('Problem you reported');

    // booked on the real screens of a second tab, while the home page stays open
    const other = await page.context().newPage();
    await openHome(other, person);
    await other.goto(`/diagnose/result?case=${caseId}`);
    await other.getByTestId('booking-entry').click();
    await other.getByTestId('booking-window').first().check();
    await other.getByTestId('booking-review-button').click();
    await other.getByTestId('booking-send').click();
    await expect(other).toHaveURL(/\/diagnose\/request\?request=[0-9a-f-]{36}$/);
    const requestId = new URL(other.url()).searchParams.get('request');
    await other.close();

    await page.evaluate(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect(row).toContainText('Looking for a technician');
    await expect(row).toHaveCount(1);
    await expect(page.getByTestId('stale-notice')).toHaveCount(0);

    // no open request is left behind: a later spec's matching job would take it up
    data(
      await api(person, 'POST', `/service-requests/${String(requestId)}/cancel`, {
        reason_code: 'NO_LONGER_NEEDED',
      }),
      200,
      'cancelServiceRequest',
    );
  } finally {
    await retireSchedulingFixture();
  }
});

for (const colorScheme of ['light', 'dark'] as const) {
  test(`the home page is accessible on a small phone, ${colorScheme}`, async ({ page }) => {
    const person = await mintPrincipal('homeowner');
    const household = await createHouseholdFor(person);
    const propertyId = await createPropertyFor(person, household);
    await createPropertyFor(person, household);
    data(await api(person, 'POST', '/diagnostics', { property_id: propertyId }), 201, 'case');
    await page.setViewportSize(PHONE);
    await page.emulateMedia({ colorScheme });
    await openHome(page, person);
    await expect(page.getByTestId('service-row')).toHaveCount(1);
    expect(await axe(page)).toEqual([]);
    expect(await structural(page, true)).toEqual([]);
  });
}
