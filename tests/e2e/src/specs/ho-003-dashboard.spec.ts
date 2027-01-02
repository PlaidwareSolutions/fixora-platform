import type { Page } from '@playwright/test';

import {
  API_ORIGIN,
  FIXTURE_ADDRESS,
  FIXTURE_ZIPS,
  WEB_ORIGIN,
  api,
  createHouseholdFor,
  createPropertyFor,
  ensureFixtureZone,
  expect,
  mintPrincipal,
  test,
} from '../harness/index.js';
import type { TestPrincipal } from '../harness/index.js';

/**
 * FIX-HO-003 real flows: the real API composition, the real Authorizer and the real in-process
 * PROPERTY_CREATED consumer (`createPropertyFor` drains the outbox before the first read). Only
 * the facts of the other three provenance categories are not reachable here (HO3-F1); the mocked
 * spec covers them.
 */
test.beforeAll(async () => {
  await ensureFixtureZone();
});

interface Versioned {
  readonly version: number;
}

async function post<T>(principal: TestPrincipal, path: string, body?: unknown): Promise<T> {
  const answer = await api<T>(principal, 'POST', path, body);
  expect([200, 201]).toContain(answer.status);
  return answer.body.data as T;
}

/** A system and a furnace on the property; returns the ids and the version after the last write. */
async function addFurnace(principal: TestPrincipal, propertyId: string) {
  const system = await post<{ version: number; system: { system_id: string } }>(
    principal,
    `/properties/${propertyId}/systems`,
    { expected_version: 1, category_key: 'heating_cooling' },
  );
  const item = await post<{
    version: number;
    equipment: { equipment_id: string };
    fact: { fact_id: string };
  }>(principal, `/properties/${propertyId}/equipment`, {
    expected_version: system.version,
    system_id: system.system.system_id,
    category_key: 'furnace',
  });
  return {
    systemId: system.system.system_id,
    equipmentId: item.equipment.equipment_id,
    factId: item.fact.fact_id,
    version: item.version,
  };
}

async function setup(signInAs: (profile: 'homeowner') => Promise<TestPrincipal>) {
  const principal = await signInAs('homeowner');
  const householdId = await createHouseholdFor(principal);
  const propertyId = await createPropertyFor(principal, householdId);
  return { principal, householdId, propertyId };
}

test('AC-01, AC-11: the dashboard shows the address and the market names the server returns, axe clean', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  const { principal, propertyId } = await setup(signInAs);
  await addFurnace(principal, propertyId);
  const read = await api<{ geography: { market_name: string | null } }>(
    principal,
    'GET',
    `/properties/${propertyId}`,
  );
  const marketName = read.body.data?.geography.market_name ?? '';
  expect(marketName).not.toBe('');
  await page.goto('/property');
  await expect(page.getByRole('heading', { name: 'Your home', level: 1 })).toBeVisible();
  await expect(page.getByText(FIXTURE_ADDRESS.line1)).toBeVisible();
  await expect(page.getByText(marketName).first()).toBeVisible();
  await expect(page.getByText('Provided by you').first()).toBeVisible();
  await expect(page.locator('[data-icon="check"]')).toHaveCount(0);
  await checkAccessibility();
});

test('AC-04: the item page shows a fact with its source, times and status, and its history on request', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  const { principal, propertyId } = await setup(signInAs);
  const furnace = await addFurnace(principal, propertyId);
  // a correction supersedes the origin fact; the history keeps both
  await post(principal, `/properties/${propertyId}/facts/${furnace.factId}/supersede`, {
    expected_version: furnace.version,
    value: 'heat_pump',
  } satisfies Record<string, unknown>);
  await page.goto(`/property/equipment/${furnace.equipmentId}?property=${propertyId}`);
  await expect(page.getByRole('heading', { name: 'Equipment details' })).toBeVisible();
  await page.locator('details > summary').first().click();
  for (const label of ['Source', 'Observed', 'Recorded', 'Confidence', 'Status']) {
    await expect(page.getByText(label, { exact: true }).first()).toBeVisible();
  }
  await checkAccessibility();
  await page.getByRole('button', { name: 'Show history' }).first().click();
  const history = page.getByRole('list', { name: 'History of this fact, oldest first' });
  await expect(history).toBeVisible();
  await expect(history.locator('li')).toHaveCount(2);
  await expect(history.getByTestId('status-badge')).toBeVisible();
  await checkAccessibility();
});

test('AC-03: a disputed fact carries the Disputed badge', async ({ page, signInAs }) => {
  const { principal, propertyId } = await setup(signInAs);
  const furnace = await addFurnace(principal, propertyId);
  await post<Versioned>(principal, `/properties/${propertyId}/facts/${furnace.factId}/dispute`, {
    expected_version: furnace.version,
  });
  await page.goto(`/property?property=${propertyId}`);
  await expect(page.getByTestId('status-badge').first()).toHaveText('Disputed');
});

test("AC-06: another household's property id reads exactly like an unknown id, with no data", async ({
  page,
  signInAs,
}) => {
  const { propertyId: mine } = await setup(signInAs);
  // a second household with its own property, created with its own token
  const other = await mintPrincipal('homeowner');
  const otherHousehold = await createHouseholdFor(other);
  const theirs = await createPropertyFor(other, otherHousehold, {
    ...FIXTURE_ADDRESS,
    line1: '999 Elsewhere Court',
    postal_code: FIXTURE_ZIPS.open[1],
  } as unknown as typeof FIXTURE_ADDRESS);
  // the picker/dashboard shows only my own property
  await page.goto('/property');
  await expect(page.getByText(FIXTURE_ADDRESS.line1)).toBeVisible();
  await expect(page.getByText('999 Elsewhere Court')).toHaveCount(0);
  const copy = (): Promise<string[]> =>
    page
      .locator('[data-state="not_found"] > h2, [data-state="not_found"] > p:first-of-type')
      .allInnerTexts();
  await page.goto(`/property?property=${theirs}`);
  await expect(page.locator('[data-state="not_found"]')).toBeVisible();
  const foreign = await copy();
  await page.goto('/property?property=00000000-0000-4000-8000-0000000000ee');
  await expect(page.locator('[data-state="not_found"]')).toBeVisible();
  expect(await copy()).toEqual(foreign);
  await expect(page.locator('body')).not.toContainText('999 Elsewhere Court');
  expect(mine).not.toBe(theirs);
});

test('AC-07: after the owner revokes access the next revalidation shows no data of that property', async ({
  page,
  signInAs,
}) => {
  const { principal, propertyId } = await setup(signInAs);
  await page.goto(`/property?property=${propertyId}`);
  await expect(page.getByText(FIXTURE_ADDRESS.line1)).toBeVisible();
  const access = await api<{ grants: { property_access_grant_id: string; property_id: string }[] }>(
    principal,
    'GET',
    '/me/property-access',
  );
  const grant = access.body.data?.grants.find((g) => g.property_id === propertyId);
  expect(grant).toBeDefined();
  const revoked = await api(
    principal,
    'POST',
    `/property-access-grants/${grant?.property_access_grant_id ?? ''}/revoke`,
  );
  expect(revoked.status).toBe(200);
  // return to the app: the revalidation reads again
  await page.evaluate(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(page.locator('[data-state="not_found"], [data-state="forbidden"]')).toBeVisible();
  await expect(page.locator('body')).not.toContainText(FIXTURE_ADDRESS.line1);
});

test('AC-08: with no session the screen makes no property call', async ({ page }) => {
  const calls: string[] = [];
  page.on('request', (request) => {
    if (request.url().startsWith(`${API_ORIGIN}/api/v1/properties`)) calls.push(request.url());
  });
  await page.goto('/property');
  await expect(page).toHaveURL(/\/sign-in/);
  expect(calls).toEqual([]);
});

async function onboardThroughScreens(page: Page): Promise<void> {
  await page.goto('/property/onboard');
  await page.getByLabel('Street address').fill(FIXTURE_ADDRESS.line1);
  await page.getByLabel('City').fill(FIXTURE_ADDRESS.city);
  await page.getByLabel('State (two letters)').fill(FIXTURE_ADDRESS.region_code);
  await page.getByLabel('ZIP code').fill(FIXTURE_ZIPS.open[0]);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByTestId('created')).toBeVisible();
  await page.getByRole('link', { name: 'Add equipment details' }).click();
  await page.getByRole('button', { name: 'Skip for now' }).click();
  await expect(page.getByTestId('done')).toBeVisible();
}

test('AC-12: a just-created property whose read answers 404 first shows the setting-up message, then the dashboard', async ({
  page,
  signInAs,
}) => {
  const principal = await signInAs('homeowner');
  await createHouseholdFor(principal);
  await onboardThroughScreens(page);
  let reads = 0;
  await page.route(`${API_ORIGIN}/api/v1/properties/*/twin`, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    reads += 1;
    if (reads > 2) return route.continue();
    return route.fulfill({
      status: 404,
      contentType: 'application/json',
      headers: {
        'access-control-allow-origin': WEB_ORIGIN,
        'access-control-expose-headers': 'x-correlation-id',
        'x-correlation-id': route.request().headers()['x-correlation-id'] ?? 'c',
      },
      body: JSON.stringify({
        error: { code: 'HOME_PROPERTY_NOT_FOUND', message: 'x', retryable: false, details: {} },
      }),
    });
  });
  // a client-side navigation keeps the in-memory recent-creation id
  await page.getByRole('link', { name: 'See your home' }).click();
  await expect(page.getByText('Setting up access to your home')).toBeVisible();
  await expect(page.getByText(FIXTURE_ADDRESS.line1)).toBeVisible({ timeout: 15_000 });
  expect(reads).toBeGreaterThan(2);
  await expect(page.locator('[data-state="not_found"]')).toHaveCount(0);
});

test('AC-07: a property created through the screens, once read, is dropped at once after a revoke (no 30 s wait, no pending)', async ({
  page,
  signInAs,
}) => {
  const principal = await signInAs('homeowner');
  await createHouseholdFor(principal);
  await onboardThroughScreens(page);
  // client-side navigation keeps the in-memory recent-creation id; the first read removes it
  await page.getByRole('link', { name: 'See your home' }).click();
  await expect(
    page.getByRole('heading', { name: 'Your home', level: 1, exact: true }),
  ).toBeVisible();
  await expect(page.getByText(FIXTURE_ADDRESS.line1)).toBeVisible();
  const access = await api<{ grants: { property_access_grant_id: string }[] }>(
    principal,
    'GET',
    '/me/property-access',
  );
  const grantId = access.body.data?.grants[0]?.property_access_grant_id ?? '';
  expect((await api(principal, 'POST', `/property-access-grants/${grantId}/revoke`)).status).toBe(
    200,
  );
  await page.evaluate(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
  // well inside the 30 s bound: not the pending state, the not-found state
  await expect(page.locator('[data-state="not_found"], [data-state="forbidden"]')).toBeVisible({
    timeout: 5_000,
  });
  await expect(
    page.locator('[data-state="access_pending"], [data-state="access_setting_up"]'),
  ).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText(FIXTURE_ADDRESS.line1);
});

test('two properties in one household: the picker lists only its own, each opens its dashboard', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  const principal = await signInAs('homeowner');
  const householdId = await createHouseholdFor(principal);
  const address = (line1: string, zip: string): typeof FIXTURE_ADDRESS =>
    ({ ...FIXTURE_ADDRESS, line1, postal_code: zip }) as unknown as typeof FIXTURE_ADDRESS;
  const first = await createPropertyFor(
    principal,
    householdId,
    address('11 Alpha Row', FIXTURE_ZIPS.open[0]),
  );
  const second = await createPropertyFor(
    principal,
    householdId,
    address('22 Beta Row', FIXTURE_ZIPS.open[1]),
  );
  const other = await mintPrincipal('homeowner');
  const otherHousehold = await createHouseholdFor(other);
  await createPropertyFor(other, otherHousehold, address('33 Gamma Row', FIXTURE_ZIPS.open[0]));
  await page.goto('/property');
  const picker = page.getByRole('list', { name: 'Your homes' });
  await expect(picker).toBeVisible();
  await expect(picker.locator('li')).toHaveCount(2);
  await expect(picker.getByText('11 Alpha Row')).toBeVisible();
  await expect(picker.getByText('22 Beta Row')).toBeVisible();
  await expect(page.locator('body')).not.toContainText('33 Gamma Row');
  await checkAccessibility();
  await picker.getByRole('link', { name: /22 Beta Row/ }).click();
  await expect(page).toHaveURL(new RegExp(`property=${second}`));
  await expect(page.getByRole('heading', { name: 'Your home', level: 1 })).toBeVisible();
  await expect(page.getByText('22 Beta Row')).toBeVisible();
  expect(first).not.toBe(second);
});
