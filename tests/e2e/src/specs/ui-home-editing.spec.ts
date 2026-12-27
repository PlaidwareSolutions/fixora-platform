import type { Page } from '@playwright/test';

import { largeTextProblems } from '../harness/large-text.js';
import {
  FIXTURE_ADDRESS,
  WEB_ORIGIN,
  api,
  createHouseholdFor,
  createPropertyFor,
  data,
  ensureFixtureZone,
  expect,
  test,
} from '../harness/index.js';
import type { TestPrincipal } from '../harness/index.js';

/** Correcting a home that is already set up (the founder's mobile app), on the real server. */
test.beforeAll(async () => {
  await ensureFixtureZone();
});

interface Home {
  readonly address: { readonly line1: string; readonly line2: string | null } | null;
  readonly version: number;
}

async function furnace(owner: TestPrincipal, propertyId: string): Promise<string> {
  const system = data<{ version: number; system: { system_id: string } }>(
    await api(owner, 'POST', `/properties/${propertyId}/systems`, {
      expected_version: 1,
      category_key: 'heating_cooling',
    }),
    201,
    'addPropertySystem',
  );
  return data<{ equipment: { equipment_id: string } }>(
    await api(owner, 'POST', `/properties/${propertyId}/equipment`, {
      expected_version: system.version,
      system_id: system.system.system_id,
      category_key: 'furnace',
    }),
    201,
    'addEquipment',
  ).equipment.equipment_id;
}
const homeOf = async (owner: TestPrincipal, propertyId: string): Promise<Home> =>
  data<Home>(await api(owner, 'GET', `/properties/${propertyId}`), 200, 'getProperty');

const street = (page: Page) => page.getByLabel('Street address');

test('the address is corrected from the home, once, with what was there before in the form', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  const owner = await signInAs('homeowner');
  const propertyId = await createPropertyFor(owner, await createHouseholdFor(owner));
  const before = await homeOf(owner, propertyId);
  await page.goto(`/property?property=${propertyId}`);
  await page.getByRole('link', { name: 'Change the address' }).click();
  await expect(street(page)).toHaveValue(FIXTURE_ADDRESS.line1);
  await checkAccessibility();

  // nothing changed: nothing is sent
  const save = page.getByRole('button', { name: 'Save the address' });
  await save.click();
  await expect(page.getByText('Nothing has changed yet.')).toBeVisible();
  await street(page).fill('');
  await save.click();
  await expect(page.getByText('Enter the street address.')).toBeVisible();
  expect((await homeOf(owner, propertyId)).version).toBe(before.version);

  await street(page).fill('2 Corrected Lane');
  await page.getByLabel('Unit (optional)').fill('Unit 7');
  await save.click();
  const saved = page.getByTestId('address-saved');
  await expect(saved).toContainText('2 Corrected Lane, Unit 7');
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
  await expect(page.getByTestId('address-not-served')).toHaveCount(0);
  await checkAccessibility();
  expect(await homeOf(owner, propertyId)).toMatchObject({
    version: before.version + 1,
    address: { line1: '2 Corrected Lane', line2: 'Unit 7' },
  });
  await saved.getByRole('link', { name: 'Back to your home' }).click();
  await expect(page.getByText('2 Corrected Lane').first()).toBeVisible();
});

test('an address no area covers is saved and said to be not served; a home changed elsewhere is not overwritten unseen', async ({
  page,
  signInAs,
}) => {
  const owner = await signInAs('homeowner');
  const propertyId = await createPropertyFor(owner, await createHouseholdFor(owner));
  await page.goto(`/property/address?property=${propertyId}`);
  await expect(street(page)).toHaveValue(FIXTURE_ADDRESS.line1);
  // another tab adds a system meanwhile, so the version on this page is old
  data(
    await api(owner, 'POST', `/properties/${propertyId}/systems`, {
      expected_version: 1,
      category_key: 'plumbing',
    }),
    201,
    'addPropertySystem',
  );
  await page.getByLabel('ZIP code').fill('99999');
  const save = page.getByRole('button', { name: 'Save the address' });
  await save.click();
  await expect(page.locator('main [data-state="conflict"]')).toBeVisible();
  // what was typed is still there, and the next try goes out with the version read again
  await expect(page.getByLabel('ZIP code')).toHaveValue('99999');
  await expect(async () => {
    await save.click();
    await expect(page.getByTestId('address-saved')).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 10_000 });
  await expect(page.getByTestId('address-not-served')).toBeVisible();
});

test('equipment: another item from the list, then its numbers are corrected one by one', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  const owner = await signInAs('homeowner');
  const propertyId = await createPropertyFor(owner, await createHouseholdFor(owner));
  const equipmentId = await furnace(owner, propertyId);
  await page.goto(`/property/equipment?property=${propertyId}`);
  await page.getByRole('link', { name: 'Add equipment' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Add equipment' })).toBeVisible();
  await checkAccessibility();
  await page.getByLabel('Type of equipment').selectOption('thermostat');
  await page.getByRole('button', { name: 'Add equipment' }).click();
  await expect(page.getByTestId('added-list')).toContainText('Thermostat');
  await page.getByRole('button', { name: 'Back to the equipment list' }).click();
  await expect(page).toHaveURL(new RegExp(`/property/equipment\\?property=${propertyId}$`));
  const items = page.getByRole('list', { name: 'Equipment' }).getByRole('listitem');
  await expect(items).toHaveCount(2);

  await page.goto(`/property/equipment/${equipmentId}?property=${propertyId}`);
  const edit = page.getByRole('link', { name: 'Correct model and serial number' });
  await edit.click();
  const model = page.getByLabel('Model number');
  const serial = page.getByLabel('Serial number');
  const save = page.getByRole('button', { name: 'Save', exact: true });
  await expect(model).toHaveValue('');
  await checkAccessibility();
  await save.click();
  await expect(page.getByText('Nothing has changed yet.')).toBeVisible();
  await model.fill('FX-100');
  await serial.fill('SN-1');
  await save.click();
  await expect(page).toHaveURL(new RegExp(`/property/equipment/${equipmentId}\\?property=`));
  await expect(page.getByText('FX-100').first()).toBeVisible();
  await expect(page.getByText('SN-1').first()).toBeVisible();

  // one number is corrected: one request, for that number only
  await edit.click();
  await expect(model).toHaveValue('FX-100');
  await serial.fill('');
  await save.click();
  await expect(page.getByText('A recorded number can be corrected, not removed.')).toBeVisible();
  await checkAccessibility();
  await serial.fill('SN-2');
  const sent: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().includes('/equipment/')) {
      sent.push(request.postData() ?? '');
    }
  });
  await save.click();
  await expect(page.getByText('SN-2').first()).toBeVisible();
  expect(sent).toHaveLength(1);
  expect(sent[0]).toContain('"identifier_type":"serial"');
});

test('a confirmed number, a person without the right and an archived home are said in plain words', async ({
  page,
  signInAs,
}) => {
  const owner = await signInAs('homeowner');
  const householdId = await createHouseholdFor(owner);
  const propertyId = await createPropertyFor(owner, householdId);
  const equipmentId = await furnace(owner, propertyId);
  const edit = `/property/equipment/${equipmentId}/edit?property=${propertyId}`;
  const refuse = (status: number, code: string) =>
    page.route(/\/properties\/[^/]+\/(address|equipment\/[^/]+\/identification)$/, (route) =>
      route.request().method() === 'POST'
        ? route.fulfill({
            status,
            headers: {
              'access-control-allow-origin': WEB_ORIGIN,
              'access-control-expose-headers': 'x-correlation-id',
              'x-correlation-id': route.request().headers()['x-correlation-id'] ?? 'c',
            },
            json: { error: { code, message: 'x', retryable: false, details: {} } },
          })
        : route.fallback(),
    );
  await refuse(409, 'HOME_FACT_TRANSITION_INVALID');
  await page.goto(edit);
  await page.getByLabel('Model number').fill('FX-9');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByTestId('number-confirmed')).toContainText('Model number');
  await expect(page.getByLabel('Model number')).toHaveValue('FX-9');
  await page.unrouteAll();
  await refuse(403, 'AUTHORIZATION_DENIED');
  await page.goto(`/property/address?property=${propertyId}`);
  await street(page).fill('3 Other Lane');
  await page.getByRole('button', { name: 'Save the address' }).click();
  await expect(page.getByText('Your account cannot change this home.')).toBeVisible();
  await page.unrouteAll();

  data(
    await api(owner, 'POST', `/properties/${propertyId}/archive`, {
      expected_version: (await homeOf(owner, propertyId)).version,
    }),
    200,
    'archiveProperty',
  );
  for (const path of [
    edit,
    `/property/address?property=${propertyId}`,
    `/property/onboard/equipment?property=${propertyId}&back=list`,
  ]) {
    await page.goto(path);
    await expect(page.getByRole('heading', { name: 'This home is archived' }), path).toBeVisible();
    await expect(page.locator('main form'), path).toHaveCount(0);
  }
  await page.goto(`/property?property=${propertyId}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Your home' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Change the address' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Add equipment' })).toHaveCount(0);
});

test('text at 200% on the smallest phone: both forms fit', async ({ page, signInAs }) => {
  const owner = await signInAs('homeowner');
  const propertyId = await createPropertyFor(owner, await createHouseholdFor(owner));
  const equipmentId = await furnace(owner, propertyId);
  for (const path of [
    `/property/address?property=${propertyId}`,
    `/property/equipment/${equipmentId}/edit?property=${propertyId}`,
  ]) {
    await page.goto(path);
    await expect(page.locator('main form')).toBeVisible();
    expect(await largeTextProblems(page), path).toEqual([]);
  }
});
