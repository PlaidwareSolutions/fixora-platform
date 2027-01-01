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

const street = (page: Page) => page.getByRole('textbox', { name: 'Street address' });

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

for (const form of ['address', 'numbers'] as const) {
  test(`${form}: while a home that changed elsewhere is read again, the form says so`, async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    const owner = await signInAs('homeowner');
    const propertyId = await createPropertyFor(owner, await createHouseholdFor(owner));
    const item = await furnace(owner, propertyId);
    await page.goto(
      form === 'address'
        ? `/property/address?property=${propertyId}`
        : `/property/equipment/${item}/edit?property=${propertyId}`,
    );
    const field = form === 'address' ? street(page) : page.getByLabel('Model number');
    await field.fill('2 Corrected Lane');
    data(
      await api(owner, 'POST', `/properties/${propertyId}/systems`, {
        expected_version: (await homeOf(owner, propertyId)).version,
        category_key: 'plumbing',
      }),
      201,
      'addPropertySystem',
    );
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(/\/properties\/[^/]+\/twin$/, async (route) => {
      await held;
      await route.continue();
    });
    await page.locator('main form button[type="submit"]').click();
    const why = page.getByRole('status').filter({ hasText: 'Your home changed in the meantime.' });
    await expect(why).toHaveText('Your home changed in the meantime. Reading it again.');
    await expect(page.locator('main form button[type="submit"]')).toBeDisabled();
    await expect(page.getByTestId('reading-again')).toHaveCount(0);
    await checkAccessibility();
    release();
    await expect(page.locator('main [data-state="conflict"]')).toBeVisible();
    await expect(why).toHaveCount(0);
    await expect(field).toHaveValue('2 Corrected Lane');
  });
}

test('a number saved later is said by the heading that takes the focus, also when the form is gone', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  const owner = await signInAs('homeowner');
  const householdId = await createHouseholdFor(owner);
  const propertyId = await createPropertyFor(owner, householdId);
  const item = await furnace(owner, propertyId);
  await page.goto(`/property/equipment/${item}?property=${propertyId}`);
  const form = page.getByTestId('identify-equipment');
  const said = page.getByTestId('just-saved');
  const back = page.getByRole('link', { name: 'Back to the equipment list' });
  // one that fails says nothing of a success
  const url = /\/equipment\/[^/]+\/identification$/;
  await page.route(url, (route) => route.abort('failed'));
  await form.getByLabel('Model number').fill('FX-99');
  await form.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(form.locator('section.state')).toBeVisible();
  await expect(said).toHaveCount(0);
  await page.unroute(url);
  // with Enter in the field: the focus is there until it is saved
  await form.getByLabel('Model number').press('Enter');
  await expect(said).toHaveText('Model number saved');
  await expect(said).toBeFocused();
  await checkAccessibility();
  // the last one: the form goes away, and the focus stays
  await form.getByLabel('Serial number').fill('SN-1');
  await form.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(said).toHaveText('Serial number saved');
  await expect(form).toHaveCount(0);
  await expect(said).toBeFocused();

  // both at once, and somebody who has gone on meanwhile is not called back
  const second = await createPropertyFor(owner, householdId);
  const other = await furnace(owner, second);
  await page.goto(`/property/equipment/${other}?property=${second}`);
  let release = (): void => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(url, async (route) => {
    await held;
    await route.continue();
  });
  await form.getByLabel('Model number').fill('FX-1');
  await form.getByLabel('Serial number').fill('SN-2');
  await form.getByRole('button', { name: 'Save', exact: true }).click();
  await back.focus();
  release();
  await expect(said).toHaveText('Model number and serial number saved');
  await expect(form).toHaveCount(0);
  await expect(back).toBeFocused();
});

test('an item without a number: refused as out of date it can be saved again only with the new version', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  const owner = await signInAs('homeowner');
  const propertyId = await createPropertyFor(owner, await createHouseholdFor(owner));
  const item = await furnace(owner, propertyId);
  await page.goto(`/property/equipment/${item}?property=${propertyId}`);
  const form = page.getByTestId('identify-equipment');
  await form.getByLabel('Model number').fill('FX-99');
  const { version } = await homeOf(owner, propertyId);
  data(
    await api(owner, 'POST', `/properties/${propertyId}/systems`, {
      expected_version: version,
      category_key: 'plumbing',
    }),
    201,
    'addPropertySystem',
  );
  let release = (): void => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(/\/properties\/[^/]+$/, async (route) => {
    await held;
    await route.continue();
  });
  const sent: number[] = [];
  await page.route(/\/equipment\/[^/]+\/identification$/, (route) => {
    if (route.request().method() === 'POST')
      sent.push((route.request().postDataJSON() as { expected_version: number }).expected_version);
    return route.continue();
  });
  const save = form.getByRole('button', { name: 'Save', exact: true });
  await save.click();
  await expect(form.getByTestId('changed-reading')).toHaveText(
    'Your home changed in the meantime. Reading it again.',
  );
  await save.evaluate((element: HTMLButtonElement) => {
    element.click();
  });
  await expect(save).toBeDisabled();
  await checkAccessibility();
  expect(sent).toEqual([version]);
  release();
  await expect(form.locator('[data-state="conflict"]')).toBeVisible();
  await expect(form.getByTestId('changed-reading')).toHaveText('');
  await expect(save).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(form.getByLabel('Model number')).toHaveCount(0);
  expect(sent).toEqual([version, version + 1]);
});

test('equipment: only what fits the chosen system is offered, and what is chosen first is accepted', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  const owner = await signInAs('homeowner');
  const propertyId = await createPropertyFor(owner, await createHouseholdFor(owner));
  await page.goto(`/property/onboard/equipment?property=${propertyId}&back=list`);
  const system = page.getByLabel('System', { exact: true });
  const type = page.getByLabel('Type of equipment');
  const submit = page.getByRole('button', { name: 'Add equipment' });
  const added = page.getByTestId('added-list');
  for (const kind of ['heating_cooling', 'roofing', 'electrical']) {
    await page.getByLabel('Kind of system').selectOption(kind);
    await page.getByRole('button', { name: 'Add system' }).click();
    await expect(system.locator('option:checked')).toHaveText(
      { heating_cooling: 'Heating and cooling', roofing: 'Roofing', electrical: 'Electrical' }[
        kind
      ] ?? '',
    );
  }
  // the newest system is chosen, with a kind that belongs to it: sent untouched, the server takes it
  await expect(type.locator('option')).toHaveText(['Electrical panel', 'Generator', 'Other']);
  await expect(type).toHaveValue('electrical_panel');
  await checkAccessibility();
  await submit.click();
  await expect(added).toContainText('Equipment: Electrical panel');
  // a system with no kind of its own still has the catch-all, which the server takes too
  await system.selectOption({ label: 'Roofing' });
  await expect(type.locator('option')).toHaveText(['Other']);
  await submit.click();
  await expect(added).toContainText('Equipment: Other');
  await system.selectOption({ label: 'Heating and cooling' });
  await expect(type).toHaveValue('furnace');
  await expect(type.locator('option', { hasText: 'Generator' })).toHaveCount(0);
  await submit.click();
  await expect(added).toContainText('Equipment: Furnace');
});

test('equipment: a system whose category was corrected offers what fits the corrected one', async ({
  page,
  signInAs,
}) => {
  const owner = await signInAs('homeowner');
  const propertyId = await createPropertyFor(owner, await createHouseholdFor(owner));
  const { version } = data<{ version: number }>(
    await api(owner, 'POST', `/properties/${propertyId}/systems`, {
      expected_version: 1,
      category_key: 'plumbing',
    }),
    201,
    'addPropertySystem',
  );
  const { facts } = data<{
    facts: { fact_id: string; attribute: string; subject: { type: string } }[];
  }>(await api(owner, 'GET', `/properties/${propertyId}/twin`), 200, 'getPropertyTwin');
  const category = facts.find((f) => f.attribute === 'category' && f.subject.type === 'system');
  data(
    await api(
      owner,
      'POST',
      `/properties/${propertyId}/facts/${category?.fact_id ?? ''}/supersede`,
      { expected_version: version, value: 'electrical' },
    ),
    201,
    'supersedePropertyFact',
  );
  await page.goto(`/property/onboard/equipment?property=${propertyId}&back=list`);
  await expect(page.getByLabel('System', { exact: true }).locator('option')).toHaveText([
    'Electrical',
  ]);
  await expect(page.getByLabel('Type of equipment').locator('option')).toHaveText([
    'Electrical panel',
    'Generator',
    'Other',
  ]);
  await page.getByRole('button', { name: 'Add equipment' }).click();
  await expect(page.getByTestId('added-list')).toContainText('Equipment: Electrical panel');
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
  // nothing is recorded yet, so there is nothing to correct: the item's own page adds the first number
  const missing = page.getByTestId('identify-equipment');
  await expect(missing).toBeVisible();
  await expect(edit).toHaveCount(0);
  await missing.getByLabel('Model number').fill('FX-99');
  await missing.getByRole('button', { name: 'Save', exact: true }).click();
  await edit.click();
  const model = page.getByLabel('Model number');
  const serial = page.getByLabel('Serial number');
  const save = page.getByRole('button', { name: 'Save', exact: true });
  // the item's own page has fields for missing numbers too (FIX-HO-023): the correction page must be open
  const correction = page.getByRole('heading', {
    level: 1,
    name: 'Correct model and serial number',
  });
  await expect(correction).toBeVisible();
  await expect(model).toHaveValue('FX-99');
  await expect(serial).toHaveValue('');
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
  await expect(correction).toBeVisible();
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
  await expect(page.getByRole('heading', { name: 'You cannot make this change' })).toBeVisible();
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
  // the item stays readable, with nothing that would change it: no missing number, photo or correction
  await page.goto(`/property/equipment/${equipmentId}?property=${propertyId}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Equipment details' })).toBeVisible();
  await expect(page.locator('main form')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Correct model and serial number' })).toHaveCount(0);
  await page.goto(`/property?property=${propertyId}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Your home' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Change the address' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Add equipment' })).toHaveCount(0);
});

/** Another person of the household saves a change while the form is open. */
async function otherSaves(
  owner: TestPrincipal,
  propertyId: string,
  change:
    | { readonly address: Partial<Record<'line1' | 'line2' | 'city', string>> }
    | { readonly equipmentId: string; readonly type: 'model' | 'serial'; readonly value: string },
): Promise<void> {
  const { version } = await homeOf(owner, propertyId);
  if ('address' in change) {
    data(
      await api(owner, 'POST', `/properties/${propertyId}/address`, {
        expected_version: version,
        address: { ...FIXTURE_ADDRESS, ...change.address },
      }),
      200,
      'updatePropertyAddress',
    );
    return;
  }
  data(
    await api(
      owner,
      'POST',
      `/properties/${propertyId}/equipment/${change.equipmentId}/identification`,
      { expected_version: version, identifier_type: change.type, value: change.value },
    ),
    201,
    'identifyEquipment',
  );
}
const numbersOf = async (owner: TestPrincipal, propertyId: string) =>
  data<{ equipment: { identifiers: { model: string | null; serial: string | null } }[] }>(
    await api(owner, 'GET', `/properties/${propertyId}/twin`),
    200,
    'getPropertyTwin',
  ).equipment[0]?.identifiers;

test('equipment: a number someone else saved meanwhile is kept, and one both changed is asked about', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  const owner = await signInAs('homeowner');
  const propertyId = await createPropertyFor(owner, await createHouseholdFor(owner));
  const equipmentId = await furnace(owner, propertyId);
  const url = `/property/equipment/${equipmentId}/edit?property=${propertyId}`;
  const model = page.getByRole('textbox', { name: 'Model number' });
  const serial = page.getByRole('textbox', { name: 'Serial number' });
  const save = page.getByRole('button', { name: 'Save', exact: true });
  const meanwhile = page.getByTestId('changed-meanwhile');

  // the other person changes the number this person did not touch: it is shown and stays theirs
  await page.goto(url);
  await model.fill('FX-MINE');
  await otherSaves(owner, propertyId, { equipmentId, type: 'serial', value: 'SN-OTHER' });
  await save.click();
  await expect(meanwhile).toContainText('The form now shows the saved value for: Serial number.');
  await expect(page.locator('main [data-state="conflict"]')).toHaveCount(0);
  await expect(serial).toHaveValue('SN-OTHER');
  await expect(model).toHaveValue('FX-MINE');
  await save.click();
  await expect(page).toHaveURL(new RegExp(`/property/equipment/${equipmentId}\\?property=`));
  expect(await numbersOf(owner, propertyId)).toEqual({ model: 'FX-MINE', serial: 'SN-OTHER' });

  // both change the same number: nothing is sent before the person has chosen
  await page.goto(url);
  await model.fill('FX-MINE-2');
  await otherSaves(owner, propertyId, { equipmentId, type: 'model', value: 'FX-OTHER-2' });
  await save.click();
  const choice = page.getByRole('group', { name: 'Two values for Model number' });
  await expect(choice).toContainText('Saved meanwhile: FX-OTHER-2');
  await expect(meanwhile).toContainText('Changed here and meanwhile: Model number.');
  await checkAccessibility();
  await expect(model).toHaveValue('FX-MINE-2');
  await save.click();
  expect(await numbersOf(owner, propertyId)).toMatchObject({ model: 'FX-OTHER-2' });
  await choice.getByRole('button', { name: 'Use the saved one' }).click();
  await expect(model).toHaveValue('FX-OTHER-2');
  await expect(model).toBeFocused();
  await expect(choice).toHaveCount(0);
  await save.click();
  await expect(page.getByText('Nothing has changed yet.')).toBeVisible();

  // and with "Keep mine" the typed number is sent, now over the change the person has seen
  await model.fill('FX-MINE-3');
  await otherSaves(owner, propertyId, { equipmentId, type: 'model', value: 'FX-OTHER-3' });
  await save.click();
  await choice.getByRole('button', { name: 'Keep mine' }).click();
  await expect(model).toBeFocused();
  // the last answer settles it: the old refusal does not come back with "Try again"
  await expect(meanwhile).toHaveCount(0);
  await expect(page.locator('main [data-state="conflict"]')).toHaveCount(0);
  await save.click();
  await expect(page).toHaveURL(new RegExp(`/property/equipment/${equipmentId}\\?property=`));
  expect(await numbersOf(owner, propertyId)).toEqual({ model: 'FX-MINE-3', serial: 'SN-OTHER' });
});

test('address: a part someone else saved meanwhile is kept, and one both changed is asked about', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  const owner = await signInAs('homeowner');
  const propertyId = await createPropertyFor(owner, await createHouseholdFor(owner));
  const url = `/property/address?property=${propertyId}`;
  const unit = page.getByRole('textbox', { name: 'Unit (optional)' });
  const save = page.getByRole('button', { name: 'Save the address' });

  await page.goto(url);
  await unit.fill('Unit 7');
  await otherSaves(owner, propertyId, { address: { line1: '5 Other Lane' } });
  await save.click();
  await expect(page.getByTestId('changed-meanwhile')).toContainText(
    'The form now shows the saved value for: Street address.',
  );
  await expect(street(page)).toHaveValue('5 Other Lane');
  await expect(unit).toHaveValue('Unit 7');
  await save.click();
  await expect(page.getByTestId('address-saved')).toContainText('5 Other Lane, Unit 7');
  expect(await homeOf(owner, propertyId)).toMatchObject({
    address: { line1: '5 Other Lane', line2: 'Unit 7' },
  });

  await page.goto(url);
  await street(page).fill('6 My Lane');
  await otherSaves(owner, propertyId, { address: { line1: '7 Other Lane', line2: 'Unit 7' } });
  await save.click();
  const choice = page.getByRole('group', { name: 'Two values for Street address' });
  await expect(choice).toContainText('Saved meanwhile: 7 Other Lane');
  await checkAccessibility();
  await expect(street(page)).toHaveValue('6 My Lane');
  await save.click();
  expect(await homeOf(owner, propertyId)).toMatchObject({ address: { line1: '7 Other Lane' } });
  await choice.getByRole('button', { name: 'Keep mine' }).click();
  await expect(street(page)).toBeFocused();
  await save.click();
  await expect(page.getByTestId('address-saved')).toContainText('6 My Lane, Unit 7');

  // the last answer settles the conflict: the old refusal does not come back with "Try again"
  await page.goto(url);
  await street(page).fill('8 My Lane');
  await otherSaves(owner, propertyId, { address: { line1: '9 Other Lane', line2: 'Unit 7' } });
  await save.click();
  await choice.getByRole('button', { name: 'Use the saved one' }).click();
  await expect(street(page)).toHaveValue('9 Other Lane');
  await expect(page.getByTestId('changed-meanwhile')).toHaveCount(0);
  await expect(page.locator('main [data-state="conflict"]')).toHaveCount(0);
});

test('a later read of the home that fails keeps the form and what was typed; only a refusal takes it away', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  const owner = await signInAs('homeowner');
  const propertyId = await createPropertyFor(owner, await createHouseholdFor(owner));
  const equipmentId = await furnace(owner, propertyId);
  const answer = (status: number, code: string) =>
    page.route(/\/properties\/[^/]+\/twin$/, (route) =>
      route.request().method() === 'GET'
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
  const model = page.getByRole('textbox', { name: 'Model number' });
  const save = page.getByRole('button', { name: 'Save', exact: true });
  await page.goto(`/property/equipment/${equipmentId}/edit?property=${propertyId}`);
  await model.fill('FX-TYPED');
  await otherSaves(owner, propertyId, { equipmentId, type: 'serial', value: 'SN-OTHER' });
  await answer(503, 'DATABASE_UNAVAILABLE');
  await save.click();
  const notRead = page.getByTestId('not-read-again');
  await expect(notRead).toContainText('What you typed is kept on this page.');
  await expect(model).toHaveValue('FX-TYPED');
  await checkAccessibility();

  // trying again keeps it too, and the focus is not lost with the button
  await page.unrouteAll();
  await notRead.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
  await expect(page.getByRole('textbox', { name: 'Serial number' })).toHaveValue('SN-OTHER');
  await expect(notRead).toHaveCount(0);
  await expect(model).toHaveValue('FX-TYPED');

  // the server says no: the home is not this person's to see any more
  await otherSaves(owner, propertyId, { equipmentId, type: 'serial', value: 'SN-OTHER-2' });
  await answer(404, 'PROPERTY_NOT_FOUND');
  await save.click();
  await expect(page.locator('main [data-state="not_found"]')).toBeVisible();
  await expect(page.locator('main form')).toHaveCount(0);
});

test('one number saved and the other refused is said as it is, and Save stays off until the page changes', async ({
  page,
  signInAs,
}) => {
  const owner = await signInAs('homeowner');
  const propertyId = await createPropertyFor(owner, await createHouseholdFor(owner));
  const equipmentId = await furnace(owner, propertyId);
  const sent: string[] = [];
  let refuseSerial = true;
  await page.route(/\/equipment\/[^/]+\/identification$/, (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    const body = route.request().postData() ?? '';
    sent.push(body);
    if (!refuseSerial || !body.includes('"serial"')) return route.fallback();
    return route.fulfill({
      status: 403,
      headers: {
        'access-control-allow-origin': WEB_ORIGIN,
        'access-control-expose-headers': 'x-correlation-id',
        'x-correlation-id': route.request().headers()['x-correlation-id'] ?? 'c',
      },
      json: {
        error: { code: 'AUTHORIZATION_DENIED', message: 'x', retryable: false, details: {} },
      },
    });
  });
  await page.goto(`/property/equipment/${equipmentId}/edit?property=${propertyId}`);
  await page.getByRole('textbox', { name: 'Model number' }).fill('FX-1');
  await page.getByRole('textbox', { name: 'Serial number' }).fill('SN-1');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByTestId('partly-saved')).toHaveText(
    'Model number saved. Serial number was not.',
  );
  expect(await numbersOf(owner, propertyId)).toEqual({ model: 'FX-1', serial: null });
  expect(sent).toHaveLength(2);

  // the next try sends the serial number only; the button stays off while the next page is awaited
  refuseSerial = false;
  let open = (): void => undefined;
  const held = new Promise<void>((resolve) => {
    open = resolve;
  });
  await page.route(/\/property\/equipment\/[^/]+\?.*_rsc=/, async (route) => {
    await held;
    await route.fallback();
  });
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(async () => (await numbersOf(owner, propertyId))?.serial).toBe('SN-1');
  await expect(page.locator('main form button[type="submit"]')).toBeDisabled();
  expect(sent).toHaveLength(3);
  open();
  await expect(page).toHaveURL(new RegExp(`/property/equipment/${equipmentId}\\?property=`));
  expect(sent).toHaveLength(3);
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
