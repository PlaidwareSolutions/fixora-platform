import type { Page } from '@playwright/test';

import { PHONE, axe, structural } from '../harness/a11y-baseline.js';
import {
  FIXTURE_SESSION_KEY,
  api,
  createHouseholdFor,
  createPropertyFor,
  data,
  ensureFixtureZone,
  expect,
  mintPrincipal,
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

async function addFurnace(principal: TestPrincipal, propertyId: string): Promise<void> {
  const system = data<{ version: number; system: { system_id: string } }>(
    await api(principal, 'POST', `/properties/${propertyId}/systems`, {
      expected_version: 1,
      category_key: 'heating_cooling',
    }),
    201,
    'addPropertySystem',
  );
  data(
    await api(principal, 'POST', `/properties/${propertyId}/equipment`, {
      expected_version: system.version,
      system_id: system.system.system_id,
      category_key: 'furnace',
    }),
    201,
    'addEquipment',
  );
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
  await addFurnace(person, propertyId);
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
  await expect(row).toContainText('Open case');
  await expect(row).toContainText('In progress');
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
  await page.getByRole('button', { name: 'Show all 5' }).click();
  await expect(rows).toHaveCount(5);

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
  await expect(rows).toHaveCount(5);
  await page.unroute('**/api/v1/**');
  const asked: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/api/v1/booking/service-requests')) asked.push(request.url());
  });
  await notice.getByRole('button', { name: 'Try again' }).click();
  await expect(notice).toHaveCount(0);
  await expect(rows).toHaveCount(5);
  // the five cases hold no request: they are not asked one by one again
  expect(asked).toEqual([]);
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
