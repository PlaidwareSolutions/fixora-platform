import type { Page } from '@playwright/test';

import {
  FIXTURE_ADDRESS,
  FIXTURE_ZIPS,
  type TestPrincipal,
  api,
  createHouseholdFor,
  createPropertyFor,
  drainOutbox,
  ensureFixtureZone,
  expect,
  getEffectiveConsent,
  mintMember,
  test,
  WEB_ORIGIN,
} from '../harness/index.js';

/**
 * FIX-HO-002 journeys against the real API composition (real Authorizer, real outbox dispatcher with
 * the real PROPERTY_CREATED consumer, no worker and no Redis): in-area onboarding, the optional
 * equipment step and its skip, the out-of-area waitlist with its separate consent, leave and
 * withdraw, a member refused, a foreign property id, the zone check failing, geolocation never used.
 */
test.beforeAll(async () => {
  await ensureFixtureZone();
});

async function fillAddress(page: Page, postal: string): Promise<void> {
  await page.goto('/property/onboard');
  await page.getByLabel('Street address').fill(FIXTURE_ADDRESS.line1);
  await page.getByLabel('City').fill(FIXTURE_ADDRESS.city);
  await page.getByLabel('State (two letters)').fill(FIXTURE_ADDRESS.region_code);
  await page.getByLabel('ZIP code').fill(postal);
}

test('an address that cannot be sent leads to the first field that needs something', async ({
  page,
  signInAs,
}) => {
  await createHouseholdFor(await signInAs('homeowner'));
  await page.goto('/property/onboard');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByLabel('Street address')).toBeFocused();
  await expect(page.getByLabel('Street address')).toHaveAttribute('aria-invalid', 'true');
  await fillAddress(page, '77');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByLabel('ZIP code')).toBeFocused();
});

test('AC-01, AC-07, AC-12: an address in the open zone is saved, access arrives, the equipment step is optional', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  const reports: string[] = [];
  page.on('console', (message) => {
    if (message.text().includes('[fixora report]')) reports.push(message.text());
  });
  const principal = await signInAs('homeowner');
  await createHouseholdFor(principal);
  await fillAddress(page, FIXTURE_ZIPS.open[0]);
  await checkAccessibility();
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByTestId('created')).toBeVisible();
  await expect(page.getByTestId('property-status')).toHaveText('Saved');
  await expect(page.getByTestId('market-name')).not.toBeEmpty();
  await expect(page.getByRole('link', { name: 'Add equipment details' })).toBeVisible();
  await checkAccessibility();

  await page.getByRole('link', { name: 'Add equipment details' }).click();
  await expect(page.getByRole('heading', { name: 'Tell us about your equipment' })).toBeVisible();
  await checkAccessibility();
  await page.getByLabel('Kind of system').selectOption('heating_cooling');
  await page.getByRole('button', { name: 'Add system' }).click();
  await expect(page.getByTestId('added-list')).toContainText('Heating and cooling');
  await page.getByLabel('Type of equipment').selectOption('furnace');
  await page.getByLabel('Model number (optional)').fill('FX-100');
  await page.getByLabel('Serial number (optional)').fill('SN-200');
  await page.getByRole('button', { name: 'Add equipment' }).click();
  await expect(page.getByTestId('added-list')).toContainText('Furnace');
  // model and serial in one go: the second identify uses the version the first one returned (review 1)
  await expect(page.locator('section.state')).toHaveCount(0);
  await page.getByRole('button', { name: 'Finish' }).click();
  await expect(page.getByTestId('done')).toBeVisible();
  await expect(page.getByTestId('property-status')).toHaveText('Saved');
  await checkAccessibility();

  // what was recorded is the user's own report (AC-07), and the property is still a draft (D4)
  const list = await api<{ property_ids: string[] }>(principal, 'GET', '/me/property-access');
  const propertyId = list.body.data?.property_ids[0] ?? '';
  const twin = await api<{
    property: { status: string };
    facts: { category: string; status: string }[];
  }>(principal, 'GET', `/properties/${propertyId}/twin`);
  expect(twin.body.data?.property.status).toBe('DRAFT');
  expect(twin.body.data?.facts.length).toBeGreaterThan(0);
  const equipment = await api<{
    equipment: { identifiers: { model: string | null; serial: string | null } }[];
  }>(principal, 'GET', `/properties/${propertyId}/twin`);
  expect(equipment.body.data?.equipment[0]?.identifiers).toEqual({
    model: 'FX-100',
    serial: 'SN-200',
  });
  for (const fact of twin.body.data?.facts ?? []) {
    expect(fact).toMatchObject({ category: 'USER_PROVIDED', status: 'REPORTED' });
  }
  // AC-10: nothing the screens reported carries the address, the ZIP or an identifier
  for (const text of reports) {
    expect(text).not.toContain(FIXTURE_ADDRESS.line1);
    // a random id can hold the same digits by chance, so ids are taken out first
    expect(
      text.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<id>'),
    ).not.toContain(FIXTURE_ZIPS.open[0]);
    expect(text).not.toContain('FX-100');
    expect(text).not.toContain('SN-200');
  }
  expect(reports.some((text) => text.includes('property_created_viewed'))).toBe(true);
});

/** The equipment step of a home with one system; a serial number `SN-BAD…` never reaches the server. */
async function equipmentStep(page: Page, owner: TestPrincipal) {
  const propertyId = await createPropertyFor(owner, await createHouseholdFor(owner));
  await api(owner, 'POST', `/properties/${propertyId}/systems`, {
    expected_version: 1,
    category_key: 'heating_cooling',
  });
  const saved: string[] = [];
  await page.route('**/api/v1/properties/*/equipment/*/identification', async (route) => {
    const body = route.request().postData() ?? '';
    if (body.includes('SN-BAD')) return route.abort('connectionreset');
    if (route.request().method() === 'POST') saved.push(/(FX|SN)-\w+/.exec(body)?.[0] ?? body);
    return route.continue();
  });
  const items = async () => {
    const twin = await api<{
      equipment: {
        category_key: string;
        identifiers: { model: string | null; serial: string | null };
      }[];
    }>(owner, 'GET', `/properties/${propertyId}/twin`);
    return twin.body.data?.equipment
      .map(({ category_key: kind, identifiers: { model, serial } }) =>
        [kind, model ?? '-', serial ?? '-'].join(' '),
      )
      .sort();
  };
  await page.goto(`/property/onboard/equipment?property=${propertyId}`);
  return {
    propertyId,
    saved,
    items,
    model: page.getByLabel('Model number (optional)'),
    serial: page.getByLabel('Serial number (optional)'),
    kind: page.getByLabel('Type of equipment'),
    system: page.getByLabel('System', { exact: true }),
    list: page.getByTestId('added-list'),
    press: (name: string) => page.getByRole('button', { name, exact: true }).click(),
    unfinished: page.getByRole('heading', { name: 'Finish adding: Furnace' }),
    fresh: page.getByRole('heading', { name: 'Add equipment', exact: true }),
    added: (text: string) => page.getByRole('heading', { name: text, exact: true }),
  };
}

test('AC-07: an item whose number could not be saved is shown as unfinished, and a corrected number goes to it', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  const at = await equipmentStep(page, await signInAs('homeowner'));
  await at.model.fill('FX-100');
  await at.serial.fill('SN-BAD1');
  await at.press('Add equipment');
  await expect(at.unfinished).toBeVisible();
  await expect(at.list).toContainText('Equipment: Furnace');
  await expect(page.getByTestId('unfinished')).toContainText('Saved: model number FX-100.');
  await expect(page.getByTestId('unfinished')).toContainText('Still to save: serial number.');
  await expect(at.kind).toBeDisabled();
  await expect(at.system).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Add equipment' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Save the serial number' })).toBeFocused();
  await checkAccessibility();

  // empty fields: the press says what to do, and changes nothing
  await at.model.fill('');
  await at.serial.fill('');
  await at.press('Save the serial number');
  await expect(
    page.getByText('Type a number to save, or press “Add a different item”.'),
  ).toBeVisible();
  await expect(at.unfinished).toBeVisible();
  expect(await at.items()).toEqual(['furnace FX-100 -']);

  // a system added in between moves nothing
  await page.getByLabel('Kind of system').selectOption('plumbing');
  await at.press('Add system');
  await expect(at.list).toContainText('Plumbing');
  await expect(at.unfinished).toBeVisible();
  await expect(at.system.locator('option:checked')).toHaveText('Heating and cooling');
  // only what is missing goes out, by the keyboard as well
  await at.serial.fill('SN-201');
  await page.keyboard.press('Enter');
  await expect(at.fresh).toBeVisible();
  await expect(at.serial).toHaveValue('');
  await expect(at.added('Equipment added: Furnace')).toBeFocused();
  await expect(at.kind).toBeEnabled();
  expect(await at.items()).toEqual(['furnace FX-100 SN-201']);
  expect(at.saved).toEqual(['FX-100', 'SN-201']);
});

test('AC-07, AC-12: what was added is said by the heading that takes the focus, each time', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  const at = await equipmentStep(page, await signInAs('homeowner'));
  const said = page.getByTestId('just-added');
  await expect(said).toHaveCount(0);
  await page.getByLabel('Kind of system').selectOption('plumbing');
  await page.getByRole('button', { name: 'Add system' }).focus();
  await page.keyboard.press('Enter');
  await expect(at.added('System added: Plumbing')).toBeFocused();
  await checkAccessibility();
  await at.press('Add equipment');
  await expect(at.added('Equipment added: Water softener')).toBeFocused();

  // the same kind once more, sent from a field: the words are the same and are read again
  await at.model.fill('FX-1');
  await page.keyboard.press('Enter');
  await expect(at.model).toHaveValue('');
  await expect(at.added('Equipment added: Water softener')).toBeFocused();
  await expect(at.list.getByText('Equipment: Water softener')).toHaveCount(2);

  // a failure says nothing was added
  await at.serial.fill('SN-BAD');
  await at.press('Add equipment');
  await expect(page.getByRole('button', { name: 'Save the serial number' })).toBeFocused();
  await expect(said).toHaveCount(0);
  await at.press('Add a different item');
  await expect(at.fresh).toBeFocused();

  // who has gone on to another field stays there
  const late = Promise.withResolvers<undefined>();
  await page.route('**/api/v1/properties/*/systems', async (route) => {
    await late.promise;
    return route.continue();
  });
  await at.press('Add system');
  await at.model.focus();
  late.resolve(undefined);
  await expect(at.added('System added: Plumbing')).toBeVisible();
  await expect(at.model).toBeFocused();
});

test('AC-07: the unfinished item keeps the kind that fitted its system, not the one chosen before', async ({
  page,
  signInAs,
}) => {
  const step = await equipmentStep(page, await signInAs('homeowner'));
  await expect(step.kind).toHaveValue('furnace');
  await page.getByLabel('Kind of system').selectOption('water_heating');
  await step.press('Add system');
  // the new system is chosen, and a furnace does not belong to it
  await expect(step.kind).toHaveValue('tank_water_heater');
  await step.model.fill('FX-100');
  await step.serial.fill('SN-BAD');
  await step.press('Add equipment');
  await expect(
    page.getByRole('heading', { name: 'Finish adding: Tank water heater' }),
  ).toBeVisible();
  await expect(step.kind).toHaveValue('tank_water_heater');
  await expect(step.kind).toBeDisabled();
  await step.serial.fill('SN-200');
  await step.press('Save the serial number');
  await expect(page.getByTestId('unfinished')).toHaveCount(0);
  expect(await step.items()).toEqual(['tank_water_heater FX-100 SN-200']);
});

test('AC-07: a number already saved for an unfinished item may be corrected', async ({
  page,
  signInAs,
}) => {
  const at = await equipmentStep(page, await signInAs('homeowner'));
  await at.model.fill('FX-200');
  await at.serial.fill('SN-BAD2');
  await at.press('Add equipment');
  await expect(at.unfinished).toBeVisible();
  await expect(at.model).toHaveAccessibleDescription('');
  await at.model.fill('FX-201');
  await expect(at.model).toHaveAccessibleDescription('Replaces FX-200');
  await expect(page.getByText('Replaces FX-200')).toBeVisible();
  await at.serial.fill('');
  await expect(page.getByRole('button', { name: 'Save the model number' })).toBeVisible();
  await at.serial.fill('SN-202');
  await at.press('Save');
  await expect(at.fresh).toBeVisible();
  expect(await at.items()).toEqual(['furnace FX-201 SN-202']);
});

test('AC-07: numbers another device saved for the unfinished item are shown, never replaced without a word', async ({
  page,
  signInAs,
}) => {
  const owner = await signInAs('homeowner');
  const at = await equipmentStep(page, owner);
  await at.model.fill('FX-500');
  await at.serial.fill('SN-BAD5');
  await at.press('Add equipment');
  await expect(at.unfinished).toBeVisible();
  const twin = await api<{ property: { version: number }; equipment: { equipment_id: string }[] }>(
    owner,
    'GET',
    `/properties/${at.propertyId}/twin`,
  );
  let version = twin.body.data?.property.version ?? 0;
  const equipmentId = twin.body.data?.equipment[0]?.equipment_id ?? '';
  for (const [type, value] of [
    ['model', 'FX-OTHER'],
    ['serial', 'SN-OTHER'],
  ] as const) {
    const answer = await api<{ version: number }>(
      owner,
      'POST',
      `/properties/${at.propertyId}/equipment/${equipmentId}/identification`,
      { expected_version: version, identifier_type: type, value },
    );
    version = answer.body.data?.version ?? 0;
  }

  await at.serial.fill('SN-500');
  await at.press('Save the serial number');
  await expect(page.getByTestId('unfinished')).toContainText(
    'Saved: model number FX-OTHER, serial number SN-OTHER.',
  );
  await expect(at.model).toHaveAccessibleDescription('Replaces FX-OTHER');
  await expect(at.serial).toHaveAccessibleDescription('Replaces SN-OTHER');
  expect(await at.items()).toEqual(['furnace FX-OTHER SN-OTHER']);
  await at.model.fill('');
  await at.press('Save the serial number');
  await expect(at.fresh).toBeVisible();
  expect(await at.items()).toEqual(['furnace FX-OTHER SN-500']);
});

test("AC-07: another unit's numbers never land on the unfinished item: it is left as it is", async ({
  page,
  signInAs,
}) => {
  const at = await equipmentStep(page, await signInAs('homeowner'));
  await at.model.fill('FX-300');
  await at.serial.fill('SN-BAD3');
  await at.press('Add equipment');
  await expect(at.unfinished).toBeVisible();
  await page.getByRole('button', { name: 'Add a different item' }).focus();
  await page.keyboard.press('Enter');
  await expect(at.fresh).toBeFocused();
  await expect(at.model).toHaveValue('');
  await expect(at.serial).toHaveValue('');
  await expect(page.locator('section.state')).toHaveCount(0);
  await expect(at.list.getByText('Equipment: Furnace')).toHaveCount(1);
  await at.model.fill('FX-301');
  await at.serial.fill('SN-301');
  await at.press('Add equipment');
  await expect(at.list.getByText('Equipment: Furnace')).toHaveCount(2);
  await expect(at.serial).toHaveValue('');
  await at.kind.selectOption('air_conditioner');
  await at.press('Add equipment');
  await expect(at.list).toContainText('Air conditioner');
  expect(await at.items()).toEqual([
    'air_conditioner - -',
    'furnace FX-300 -',
    'furnace FX-301 SN-301',
  ]);
});

test('AC-07: an item that was added although the reply was lost is not added again, also after another system', async ({
  page,
  signInAs,
}) => {
  const at = await equipmentStep(page, await signInAs('homeowner'));
  let lose = true;
  await page.route('**/api/v1/properties/*/equipment', async (route) => {
    if (route.request().method() !== 'POST' || !lose) return route.continue();
    await route.fetch();
    return route.abort('connectionreset');
  });
  await at.model.fill('FX-400');
  await at.serial.fill('SN-400');
  await at.press('Add equipment');
  await expect(page.locator('section.state')).toBeVisible();
  lose = false;
  // the home has moved on without this page: the first try is refused and rereads, the second one counts
  await page.getByLabel('Kind of system').selectOption('plumbing');
  await at.press('Add system');
  await expect(page.locator('section.state')).toHaveCount(2);
  await at.press('Add system');
  await expect(at.list).toContainText('Plumbing');
  await at.kind.selectOption('air_conditioner'); // another type and back is still the same item
  await at.kind.selectOption('furnace');
  await at.press('Add equipment');
  await expect(at.serial).toHaveValue('');
  expect(await at.items()).toEqual(['furnace FX-400 SN-400']);
});

test('AC-07: a number corrected after a lost reply does not add the item again', async ({
  page,
  signInAs,
}) => {
  const at = await equipmentStep(page, await signInAs('homeowner'));
  let lose = true;
  await page.route('**/api/v1/properties/*/equipment', async (route) => {
    if (route.request().method() !== 'POST' || !lose) return route.continue();
    await route.fetch();
    return route.abort('connectionreset');
  });
  await at.model.fill('FX-600');
  await at.press('Add equipment');
  await expect(page.locator('section.state')).toBeVisible();
  expect(await at.items()).toEqual(['furnace - -']);
  lose = false;
  await at.model.fill('FX-601');
  await at.press('Add equipment');
  await expect(at.model).toHaveValue('');
  await expect(page.locator('section.state')).toHaveCount(0);
  expect(await at.items()).toEqual(['furnace FX-601 -']);
});

test('AC-07: an item whose request never arrived is added once, also after the home changed elsewhere', async ({
  page,
  signInAs,
}) => {
  const owner = await signInAs('homeowner');
  const at = await equipmentStep(page, owner);
  let lose = true;
  await page.route('**/api/v1/properties/*/equipment', (route) =>
    route.request().method() === 'POST' && lose ? route.abort('connectionreset') : route.continue(),
  );
  await at.model.fill('FX-700');
  await at.press('Add equipment');
  await expect(page.locator('section.state')).toBeVisible();
  expect(await at.items()).toEqual([]);
  lose = false;
  const elsewhere = await api(owner, 'POST', `/properties/${at.propertyId}/systems`, {
    expected_version: 2,
    category_key: 'plumbing',
  });
  expect(elsewhere.status).toBe(201);
  // refused as out of date: nothing is added, the page reads the home again
  await at.press('Add equipment');
  await expect(page.locator('section.state[data-state="conflict"]')).toBeVisible();
  await expect(at.list).toContainText('Plumbing');
  expect(await at.items()).toEqual([]);
  await at.press('Add equipment');
  await expect(at.model).toHaveValue('');
  expect(await at.items()).toEqual(['furnace FX-700 -']);
});

/** While `held`, the newest state of the home waits; `sent` is the version of each change that went out. */
async function heldReads(page: Page, change: 'systems' | 'equipment') {
  const at = {
    held: false,
    waiting: 0,
    fail: false,
    sent: [] as number[],
    release: (): void => undefined,
  };
  const open = new Promise<void>((resolve) => {
    at.release = resolve;
  });
  await page.route('**/api/v1/properties/*/twin', async (route) => {
    if (!at.held) return route.continue();
    at.waiting += 1;
    await open;
    return at.fail ? route.abort('connectionreset') : route.continue();
  });
  await page.route(`**/api/v1/properties/*/${change}`, (route) => {
    if (route.request().method() === 'POST') {
      const body = route.request().postDataJSON() as { expected_version: number };
      at.sent.push(body.expected_version);
    }
    return route.continue();
  });
  return at;
}

for (const [name, change] of [
  ['Add system', 'systems'],
  ['Add equipment', 'equipment'],
] as const) {
  test(`AC-07: "${name}" refused as out of date can be pressed again only with the new version`, async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    const owner = await signInAs('homeowner');
    const at = await equipmentStep(page, owner);
    await expect(at.fresh).toBeVisible();
    const reads = await heldReads(page, change);
    const elsewhere = await api(owner, 'POST', `/properties/${at.propertyId}/systems`, {
      expected_version: 2,
      category_key: 'plumbing',
    });
    expect(elsewhere.status).toBe(201);
    reads.held = true;
    const button = page.getByRole('button', { name, exact: true });
    await button.focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => reads.waiting).toBeGreaterThan(0);
    // the page has had time to show the refusal; a quick second press, by any way
    await page.waitForTimeout(500);
    await button.evaluate((element: HTMLButtonElement) => {
      element.click();
    });
    await expect(page.getByRole('button', { name: 'Try again' })).toHaveCount(0);
    await expect(button).toBeDisabled();
    expect(reads.sent).toEqual([2]);
    // the button is off: the page says why, once
    const why = page.getByText('Your home changed in the meantime. Reading it again.');
    await expect(why).toHaveCount(1);
    await expect(page.getByRole('status').filter({ has: why })).toBeVisible();
    await checkAccessibility();

    reads.release();
    await expect(page.locator('section.state[data-state="conflict"]')).toBeVisible();
    await expect(why).toHaveCount(0);
    await expect(at.list).toContainText('Plumbing');
    await expect(button).toBeFocused();
    await checkAccessibility();
    await page.keyboard.press('Enter');
    await expect(page.locator('section.state')).toHaveCount(0);
    await expect.poll(() => reads.sent).toEqual([2, 3]);
  });
}

test('AC-07: when the home cannot be read again after a refusal the page says that, and nothing goes out before it can', async ({
  page,
  signInAs,
}) => {
  const owner = await signInAs('homeowner');
  const at = await equipmentStep(page, owner);
  await expect(at.fresh).toBeVisible();
  const reads = await heldReads(page, 'systems');
  const elsewhere = await api(owner, 'POST', `/properties/${at.propertyId}/systems`, {
    expected_version: 2,
    category_key: 'plumbing',
  });
  expect(elsewhere.status).toBe(201);
  reads.held = true;
  reads.fail = true;
  await at.press('Add system');
  await expect.poll(() => reads.waiting).toBeGreaterThan(0);
  reads.release();
  await expect(page.getByRole('button', { name: 'Add system' })).toHaveCount(0);
  await expect(page.locator('section.state')).toHaveCount(1);
  await expect(page.locator('section.state')).not.toHaveAttribute('data-state', 'conflict');
  reads.held = false;
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(at.list).toContainText('Plumbing');
  await at.press('Add system');
  await expect.poll(() => reads.sent).toEqual([2, 3]);
});

test('AC-07: skipping the equipment step writes nothing after the creation', async ({
  page,
  signInAs,
}) => {
  const principal = await signInAs('homeowner');
  await createHouseholdFor(principal);
  await fillAddress(page, FIXTURE_ZIPS.open[1]);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('link', { name: 'Add equipment details' }).click();
  await page.getByRole('button', { name: 'Skip for now' }).click();
  await expect(page.getByTestId('done')).toBeVisible();
  const access = await api<{ property_ids: string[] }>(principal, 'GET', '/me/property-access');
  const propertyId = access.body.data?.property_ids[0] ?? '';
  const twin = await api<{ systems: unknown[]; equipment: unknown[] }>(
    principal,
    'GET',
    `/properties/${propertyId}/twin`,
  );
  expect(twin.body.data?.systems).toEqual([]);
  expect(twin.body.data?.equipment).toEqual([]);
});

test('AC-02, AC-03, AC-04, AC-12: out of area, the waitlist needs its own consent, Leave keeps it, Withdraw removes both', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  const principal = await signInAs('homeowner');
  await createHouseholdFor(principal);
  await fillAddress(page, FIXTURE_ZIPS.uncovered);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByTestId('out-of-area')).toBeVisible();
  await expect(page.getByTestId('created')).toHaveCount(0);
  const consent = page.getByLabel('Contact me when Fixora serves my area');
  await expect(consent).not.toBeChecked();
  await expect(page.getByRole('button', { name: 'Join the waitlist' })).toBeDisabled();
  await checkAccessibility();
  expect(await getEffectiveConsent(principal)).toEqual(
    expect.not.arrayContaining([expect.objectContaining({ status: 'GRANTED' })]),
  );

  await consent.check();
  await page.getByRole('button', { name: 'Join the waitlist' }).click();
  await expect(page.getByTestId('waitlist-joined')).toBeVisible();
  expect(await getEffectiveConsent(principal)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ consent_type: 'waitlist', status: 'GRANTED' }),
    ]),
  );

  await page.goto('/waitlist');
  await expect(page.getByText(`ZIP ${FIXTURE_ZIPS.uncovered}`)).toBeVisible();
  await checkAccessibility();
  await page.getByRole('button', { name: /Leave the waitlist/ }).click();
  await expect(page.getByTestId('no-entries')).toBeVisible();
  // the pressed button is gone: what happened takes the focus, so it is heard
  await expect(page.getByTestId('just-left')).toBeFocused();
  await expect(page.getByTestId('just-left')).toHaveText(
    `You are no longer on the waitlist for ZIP ${FIXTURE_ZIPS.uncovered}.`,
  );
  await checkAccessibility();
  // leaving does not change the consent (AC-04)
  await expect(page.getByTestId('consent-state')).toContainText('You agreed');

  // join again by the API, then Withdraw leaves the entry first and then withdraws
  await api(principal, 'POST', '/waitlist-entries', { postal_code: FIXTURE_ZIPS.uncovered });
  await page.reload();
  await expect(page.getByText(`ZIP ${FIXTURE_ZIPS.uncovered}`)).toBeVisible();
  await page.getByRole('button', { name: 'Withdraw my consent' }).click();
  await expect(page.getByTestId('no-entries')).toBeVisible();
  await expect(page.getByTestId('consent-state')).toContainText('You have not agreed');
  await expect(page.getByTestId('consent-state')).toBeFocused();
  const after = await getEffectiveConsent(principal);
  expect(after.find((c) => c.consent_type === 'waitlist')?.status).toBe('WITHDRAWN');
  const entries = await api<{ entries: unknown[] }>(principal, 'GET', '/waitlist-entries');
  expect(entries.body.data?.entries).toEqual([]);
});

test('AC-11: out of area without joining, the address is saved with no market and no service action', async ({
  page,
  signInAs,
}) => {
  const principal = await signInAs('homeowner');
  await createHouseholdFor(principal);
  await fillAddress(page, FIXTURE_ZIPS.uncovered);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Save this address as my home' }).click();
  await expect(page.getByTestId('created')).toBeVisible();
  await expect(page.getByTestId('market-name')).toHaveCount(0);
  await expect(page.getByText('does not serve this area yet')).toBeVisible();
  expect(await getEffectiveConsent(principal)).toEqual(
    expect.not.arrayContaining([expect.objectContaining({ status: 'GRANTED' })]),
  );
});

test('a home whose answer was lost is one home: after a reload it is offered, the same address is the same request, another one is asked about', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  test.setTimeout(90_000);
  const principal = await signInAs('homeowner');
  await createHouseholdFor(principal);
  const keys: string[] = [];
  let lose = true;
  await page.route('**/api/v1/properties', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    keys.push(route.request().headers()['idempotency-key'] ?? '');
    if (!lose) return route.continue();
    await route.fetch();
    return route.abort('connectionreset');
  });
  const homes = async () =>
    (await api<{ properties: unknown[] }>(principal, 'GET', '/properties')).body.data?.properties
      .length ?? -1;
  const before = await homes();
  const notice = page.getByTestId('unanswered-home');
  await fillAddress(page, FIXTURE_ZIPS.open[0]);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(notice).toContainText('A new home can take a moment to appear');
  await drainOutbox();
  await page.reload();
  await expect(notice.getByTestId('unanswered-home-recent')).toContainText(FIXTURE_ADDRESS.line1);
  await checkAccessibility();
  // looking at a home ends nothing
  await notice.getByTestId('unanswered-home-recent').getByRole('link').first().click();
  await expect(page).toHaveURL(/\/property\?property=/);
  await page.goBack();
  await expect(notice.getByTestId('unanswered-home-recent')).toContainText(FIXTURE_ADDRESS.line1);
  // another address is not added by itself
  lose = false;
  await fillAddress(page, FIXTURE_ZIPS.open[0]);
  await page.getByLabel('Street address').fill('77 Another Street');
  await page.getByRole('button', { name: 'Continue' }).click();
  const question = page.getByTestId('another-home');
  await expect(question).toContainText('Is this another home?');
  await checkAccessibility();
  await drainOutbox();
  expect(await homes()).toBe(before + 1);
  await question.getByRole('button', { name: 'Go back' }).click();
  await expect(question).toHaveCount(0);
  // the same address is the same request
  await page.getByLabel('Street address').fill(FIXTURE_ADDRESS.line1);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByTestId('created')).toBeVisible();
  await drainOutbox();
  expect(await homes()).toBe(before + 1);
  expect(new Set(keys).size).toBe(1);
  await page.goto('/property/onboard');
  await expect(page.getByLabel('Street address')).toBeVisible();
  await expect(notice).toHaveCount(0);
  // the person finds it in the list: nothing is waited for any more, also after a reload
  lose = true;
  await fillAddress(page, FIXTURE_ZIPS.open[0]);
  await page.getByLabel('Street address').fill('78 Another Street');
  await page.getByRole('button', { name: 'Continue' }).click();
  await notice.getByRole('button', { name: 'My home is in this list' }).click();
  await expect(notice).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
  await page.reload();
  await expect(page.getByLabel('Street address')).toBeVisible();
  await expect(notice).toHaveCount(0);
});

test('AC-09: a household member is refused creation and the screen says so', async ({
  page,
  signInAs,
}) => {
  const owner = await signInAs('homeowner');
  const householdId = await createHouseholdFor(owner);
  const member = await mintMember(householdId);
  await page.goto('/health');
  await page.evaluate((token) => {
    sessionStorage.setItem('fixora.fixture-session', token);
  }, member.token);
  await fillAddress(page, FIXTURE_ZIPS.open[0]);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText('Your account cannot add a home to this household.')).toBeVisible();
  const memberAccess = await api<{ property_ids: string[] }>(member, 'GET', '/me/property-access');
  expect(memberAccess.body.data?.property_ids).toEqual([]);
});

test("AC-09: another household's property id shows not-found and no data", async ({
  page,
  signInAs,
}) => {
  const owner = await signInAs('homeowner');
  const householdId = await createHouseholdFor(owner);
  const propertyId = await createPropertyFor(owner, householdId);
  const stranger = await signInAs('homeowner');
  await createHouseholdFor(stranger);
  await page.goto(`/property/onboard/equipment?property=${propertyId}`);
  await expect(page.getByText('We could not find what you asked for.')).toBeVisible();
  await expect(page.getByText(FIXTURE_ADDRESS.line1)).toHaveCount(0);
});

test('AC-06: a zone check that fails shows neither outcome, only the retry', async ({
  page,
  signInAs,
}) => {
  const principal = await signInAs('homeowner');
  await createHouseholdFor(principal);
  await page.route('**/api/v1/serviceability*', (route) =>
    route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({
        error: { code: 'DATABASE_UNAVAILABLE', message: 'x', retryable: true },
      }),
    }),
  );
  await fillAddress(page, FIXTURE_ZIPS.open[0]);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
  await expect(page.getByTestId('out-of-area')).toHaveCount(0);
  await expect(page.getByTestId('created')).toHaveCount(0);
});

test('AC-13: the app never uses the Geolocation API', async ({ page, signInAs }) => {
  await page.addInitScript(() => {
    const calls: string[] = [];
    (window as unknown as { __geo: string[] }).__geo = calls;
    const record = (name: string) => () => {
      calls.push(name);
    };
    Object.defineProperty(navigator, 'geolocation', {
      value: {
        getCurrentPosition: record('getCurrentPosition'),
        watchPosition: record('watchPosition'),
        clearWatch: record('clearWatch'),
      },
    });
  });
  const principal = await signInAs('homeowner');
  await createHouseholdFor(principal);
  await fillAddress(page, FIXTURE_ZIPS.open[0]);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByTestId('created')).toBeVisible();
  await page.goto('/waitlist');
  expect(await page.evaluate(() => (window as unknown as { __geo: string[] }).__geo)).toEqual([]);
});

test('AC-14: a property read that answers 404 until the bound shows the pending state, never not-found', async ({
  page,
  signInAs,
}) => {
  test.setTimeout(90_000);
  const principal = await signInAs('homeowner');
  await createHouseholdFor(principal);
  await page.route(/\/api\/v1\/properties\/[0-9a-f-]{36}\/twin/, (route) =>
    route.fulfill({
      status: 404,
      contentType: 'application/json',
      body: JSON.stringify({
        error: { code: 'HOME_PROPERTY_NOT_FOUND', message: 'x', retryable: false },
      }),
    }),
  );
  await fillAddress(page, FIXTURE_ZIPS.open[0]);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByTestId('access-waiting')).toBeVisible();
  await expect(page.getByTestId('access-pending')).toBeVisible({ timeout: 45_000 });
  await expect(page.getByText('We could not find what you asked for.')).toHaveCount(0);
});

test('AC-08: two creations with one key and one body make one property', async ({ signInAs }) => {
  const principal = await signInAs('homeowner');
  const householdId = await createHouseholdFor(principal);
  const key = crypto.randomUUID();
  const body = { household_id: householdId, address: FIXTURE_ADDRESS };
  const first = await api<{ property_id: string }>(principal, 'POST', '/properties', body, key);
  const second = await api<{ property_id: string }>(principal, 'POST', '/properties', body, key);
  expect(first.status).toBe(201);
  expect(second.body.data?.property_id).toBe(first.body.data?.property_id);
  await drainOutbox();
  const access = await api<{ property_ids: string[] }>(principal, 'GET', '/me/property-access');
  expect(access.body.data?.property_ids).toHaveLength(1);
});

test('review 3: when the area opens during the waitlist offer, nothing is created until the person presses Continue', async ({
  page,
  signInAs,
}) => {
  const principal = await signInAs('homeowner');
  await createHouseholdFor(principal);
  let areaOpened = false;
  const created: string[] = [];
  const cors = { 'access-control-allow-origin': WEB_ORIGIN };
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/api/v1/properties')) {
      created.push(request.url());
    }
  });
  // the join is refused because the area has just opened, and from then on the zone check says so
  await page.route('**/api/v1/waitlist-entries', async (route) => {
    if (route.request().method() !== 'POST') {
      await route.continue();
      return;
    }
    areaOpened = true;
    await route.fulfill({
      status: 409,
      contentType: 'application/json',
      headers: cors,
      body: JSON.stringify({
        error: { code: 'HOME_WAITLIST_AREA_SERVED', message: 'x', retryable: false, details: {} },
      }),
    });
  });
  await page.route('**/api/v1/serviceability*', async (route) => {
    if (!areaOpened) {
      await route.continue();
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: cors,
      body: JSON.stringify({
        data: {
          postal_code: FIXTURE_ZIPS.uncovered,
          result: 'serviceable',
          serviceable: true,
          waitlist_offered: false,
          market: null,
          service_region: null,
        },
        meta: {},
      }),
    });
  });
  await fillAddress(page, FIXTURE_ZIPS.uncovered);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Contact me when Fixora serves my area').check();
  await page.getByRole('button', { name: 'Join the waitlist' }).click();

  const notice = page.getByTestId('area-served');
  await expect(notice).toBeVisible();
  await expect(notice).toContainText('this area is now served');
  await expect(notice.getByRole('link', { name: 'your waitlist page' })).toHaveAttribute(
    'href',
    '/waitlist',
  );
  // the consent was granted for real and is still on record; the person has not been added anywhere
  expect(await getEffectiveConsent(principal)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ consent_type: 'waitlist', status: 'GRANTED' }),
    ]),
  );
  await page.waitForTimeout(1000); // time for a silent creation to show up, were there one
  expect(created).toEqual([]);
  await expect(page.getByTestId('created')).toHaveCount(0);

  // only the person's own Continue creates the property
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByTestId('created')).toBeVisible();
  expect(created).toHaveLength(1);
});
