import type { Locator, Page } from '@playwright/test';

import {
  API_ORIGIN,
  FIXTURE_SESSION_KEY,
  WEB_ORIGIN,
  api,
  createHouseholdFor,
  createPropertyFor,
  data,
  ensureFixtureZone,
  expect,
  mintMember,
  mintPlatformAdmin,
  mintPrincipal,
  test,
} from '../harness/index.js';
import type { TestPrincipal } from '../harness/index.js';

/**
 * FIX-HO-016 against the REAL E2E composition (plan section 3): no `page.route` and no stub of the
 * API origin anywhere in this file. The real FIX-HOME-009 routes record, correct and read the
 * household's entries; the real Authorizer allows the owner and a member and refuses a staff grant
 * (FIX-HOME-009 D-21); the real archive refuses writes. Every write the page sends is counted.
 */
test.describe.configure({ timeout: 90_000 });

test.beforeAll(async () => {
  await ensureFixtureZone();
});

const FORBIDDEN =
  /\bcover(s|ed|age|ing)?\b|claim|insur|expir|\bdue\b|overdue|remind|schedul|eligib|guarant|you entered|provided by you/i;

async function signIn(page: Page, principal: TestPrincipal): Promise<void> {
  await page.goto(`${WEB_ORIGIN}/health`);
  await page.evaluate(
    ([key, value]) => {
      sessionStorage.setItem(key, value);
    },
    [FIXTURE_SESSION_KEY, principal.token] as const,
  );
}

interface Home {
  readonly owner: TestPrincipal;
  readonly householdId: string;
  readonly propertyId: string;
  readonly equipmentId: string;
}

async function home(): Promise<Home> {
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
  const item = data<{ equipment: { equipment_id: string } }>(
    await api(owner, 'POST', `/properties/${propertyId}/equipment`, {
      expected_version: system.version,
      system_id: system.system.system_id,
      category_key: 'furnace',
    }),
    201,
    'addEquipment',
  );
  return { owner, householdId, propertyId, equipmentId: item.equipment.equipment_id };
}

/** Every record write the page sent to the API; no stub is installed. */
function writes(page: Page): { path: string; key: string | undefined; body: unknown }[] {
  const seen: { path: string; key: string | undefined; body: unknown }[] = [];
  page.on('request', (request) => {
    const url = request.url();
    if (
      request.method() === 'POST' &&
      url.startsWith(`${API_ORIGIN}/api/v1/properties/`) &&
      /\/(warranties|maintenance-records)(\/[^/]+\/correction)?$/.test(new URL(url).pathname)
    ) {
      seen.push({
        path: new URL(url).pathname,
        key: request.headers()['idempotency-key'],
        body: request.postDataJSON() as unknown,
      });
    }
  });
  return seen;
}

const records = async (
  owner: TestPrincipal,
  propertyId: string,
  kind: 'warranties' | 'maintenance-records',
) =>
  data<Record<string, { status: string; description?: string; provider_name?: string }[]>>(
    await api(owner, 'GET', `/properties/${propertyId}/${kind}`),
    200,
    kind,
  )[kind === 'warranties' ? 'warranties' : 'maintenance_records'] ?? [];

const section = (page: Page, list: string): Locator =>
  page.locator(`[data-testid="records-section"][data-list="${list}"]`);

test('AC-2: a recorded entry, confirmed in place and sent once, reads as the household’s; a member corrects it and the earlier version stays', async ({
  page,
  checkAccessibility,
}) => {
  const { owner, householdId, propertyId } = await home();
  const member = await mintMember(householdId);
  const sent = writes(page);
  await signIn(page, owner);
  await page.goto(`/maintenance?property=${propertyId}`);
  const maintenance = section(page, 'maintenance-home');
  await expect(page.getByTestId('records-interim').first()).toContainText(
    'INTERIM — pending counsel review',
  );
  await expect(maintenance.getByTestId('records-empty')).toHaveText(
    'No maintenance is recorded for this home yet.',
  );
  await checkAccessibility();

  // nothing is sent until Confirm; Go back keeps the values and sends nothing
  await maintenance.getByTestId('record-open-form').click();
  await maintenance.getByTestId('record-performed-input').fill('2026-10-01');
  await maintenance
    .getByTestId('record-description-input')
    .fill('Changed the filter.\nCleaned the drain line.');
  await maintenance.getByTestId('record-review').click();
  await expect(maintenance.getByTestId('record-confirm')).toBeVisible();
  await expect(maintenance.locator('[data-testid="record-confirm"] h3')).toBeFocused();
  await checkAccessibility();
  await maintenance.getByTestId('record-confirm-back').click();
  // review m-1: focus returns to the form's Review button
  await expect(maintenance.getByTestId('record-review')).toBeFocused();
  await expect(maintenance.getByTestId('record-description-input')).toHaveValue(
    'Changed the filter.\nCleaned the drain line.',
  );
  expect(sent).toHaveLength(0);

  // one POST for a double click on Confirm, and the server's answer shown
  await maintenance.getByTestId('record-review').click();
  await maintenance.getByTestId('record-confirm-send').dblclick();
  await expect(maintenance.getByTestId('record-outcome')).toHaveText('Fixora recorded the entry.');
  await expect(maintenance.getByTestId('record-outcome')).toBeFocused();
  expect(sent).toHaveLength(1);
  expect(sent[0]?.body).toEqual({
    subject: { type: 'property', id: null },
    performed_on: '2026-10-01',
    description: 'Changed the filter.\nCleaned the drain line.',
  });
  const entry = maintenance.getByTestId('record-entry');
  await expect(entry).toHaveCount(1);
  await expect(entry.getByTestId('record-source')).toHaveText('Entered by your household');
  await expect(entry.getByTestId('record-status')).toHaveText('Reported, not confirmed by Fixora');
  await expect(entry.getByTestId('record-performed')).toHaveText('2026-10-01');
  expect(await records(owner, propertyId, 'maintenance-records')).toHaveLength(1);

  // a member corrects the owner's entry: the correction is the current entry, the earlier one is kept
  await signIn(page, member);
  await page.goto(`/maintenance?property=${propertyId}`);
  await expect(entry.getByTestId('record-source')).toHaveText('Entered by your household');
  await entry.getByTestId('record-open-form').click();
  await entry.getByTestId('record-description-input').fill('Changed the filter only.');
  await entry.getByTestId('record-review').click();
  await expect(entry.getByTestId('record-confirm')).toContainText(
    'You are about to correct this entry',
  );
  await entry.getByTestId('record-confirm-send').click();
  await expect(maintenance.getByTestId('record-outcome')).toHaveText(
    'Fixora recorded the correction.',
  );
  expect(sent).toHaveLength(2);
  expect(sent[1]?.path).toMatch(/\/maintenance-records\/[0-9a-f-]{36}\/correction$/);
  expect(sent[1]?.key).not.toBe(sent[0]?.key);
  await expect(entry).toHaveCount(1);
  await expect(entry.getByTestId('record-description').first()).toHaveText(
    'Changed the filter only.',
  );
  await entry.getByTestId('record-earlier-toggle').click();
  const earlier = entry.getByTestId('record-earlier-entry');
  await expect(earlier).toHaveCount(1);
  await expect(earlier.getByTestId('record-status')).toHaveText('Corrected by a later entry');
  await expect(earlier.getByTestId('record-source')).toHaveText('Entered by your household');
  const stored = await records(owner, propertyId, 'maintenance-records');
  expect(stored.map((r) => r.status).sort()).toEqual(['REPORTED', 'SUPERSEDED']);
  expect(await page.locator('main').innerText()).not.toMatch(FORBIDDEN);
  await checkAccessibility();
});

test('AC-1, D-5, D-9: a warranty entry on the equipment page, dates as entered; local limits send nothing', async ({
  page,
}) => {
  const { owner, propertyId, equipmentId } = await home();
  const sent = writes(page);
  await signIn(page, owner);
  await page.goto(`/property/equipment/${equipmentId}?property=${propertyId}`);
  const warranty = section(page, 'warranty-item');
  await expect(warranty.getByTestId('records-empty')).toHaveText(
    'No warranty entry is recorded for this item yet.',
  );
  await warranty.getByTestId('record-open-form').click();
  await expect(warranty.getByTestId('record-subject-input')).toHaveCount(0);

  // the server-stated bounds are checked before any request
  await warranty.getByTestId('record-provider-input').fill('a'.repeat(201));
  await warranty.getByTestId('record-review').click();
  await expect(warranty.getByTestId('record-field-error')).toHaveText(
    'Use 200 characters or fewer.',
  );
  // review m-2: the refused field takes focus and names its message
  await expect(warranty.getByTestId('record-provider-input')).toBeFocused();
  await expect(warranty.getByTestId('record-provider-input')).toHaveAccessibleDescription(
    /Use 200 characters or fewer\./,
  );
  await warranty.getByTestId('record-provider-input').fill('Acme Home Plans');
  await warranty.getByTestId('record-start-input').fill('2024-03-01');
  await warranty.getByTestId('record-end-input').fill('2024-02-01');
  await warranty.getByTestId('record-review').click();
  await expect(warranty.getByTestId('record-field-error')).toHaveText(
    'The end date is before the start date.',
  );
  await expect(warranty.getByTestId('record-end-input')).toBeFocused();
  await expect(warranty.getByTestId('record-confirm')).toHaveCount(0);
  expect(sent).toHaveLength(0);

  // an end date long past: shown exactly as entered, with no state
  await warranty.getByTestId('record-start-input').fill('1999-03-01');
  await warranty.getByTestId('record-end-input').fill('2001-02-01');
  await warranty.getByTestId('record-review').click();
  await warranty.getByTestId('record-confirm-send').click();
  await expect(warranty.getByTestId('record-outcome')).toHaveText('Fixora recorded the entry.');
  expect(sent).toHaveLength(1);
  expect(sent[0]?.body).toEqual({
    subject: { type: 'equipment', id: equipmentId },
    provider_name: 'Acme Home Plans',
    start_date: '1999-03-01',
    end_date: '2001-02-01',
  });
  const entry = warranty.getByTestId('record-entry');
  await expect(entry.getByTestId('record-provider')).toHaveText('Acme Home Plans');
  await expect(entry.getByTestId('record-start')).toHaveText('1999-03-01');
  await expect(entry.getByTestId('record-end')).toHaveText('2001-02-01');
  await expect(entry.getByTestId('record-source')).toHaveText('Entered by your household');
  // the item's own facts keep FIX-HO-003's "Provided by you"; the warranty section never says it
  expect(await warranty.innerText()).not.toMatch(FORBIDDEN);

  // the center lists the same entry, named by its item
  await page.goto(`/maintenance?property=${propertyId}`);
  await expect(section(page, 'warranty-home').getByTestId('record-subject')).toHaveText('Furnace');
});

test('D-12, D-13: an archived home and a staff account are refused by the server, shown, nothing written', async ({
  page,
}) => {
  const { owner, propertyId } = await home();
  const sent = writes(page);

  // a platform admin may read but not write the household's entries (FIX-HOME-009 D-21)
  const admin = await mintPlatformAdmin();
  await signIn(page, admin);
  await page.goto(`/maintenance?property=${propertyId}`);
  const warranty = section(page, 'warranty-home');
  await warranty.getByTestId('record-open-form').click();
  await warranty.getByTestId('record-provider-input').fill('Acme');
  await warranty.getByTestId('record-review').click();
  await warranty.getByTestId('record-confirm-send').click();
  await expect(warranty.getByTestId('record-outcome')).toHaveText(
    'Your account cannot add or correct entries for this home. Nothing was recorded.',
  );
  await expect(warranty.getByTestId('records-empty')).toBeVisible();
  expect(sent).toHaveLength(1);
  expect(await records(owner, propertyId, 'warranties')).toHaveLength(0);

  // the owner archives the home: the records are still read, a write answers 409
  const property = data<{ version: number }>(
    await api(owner, 'GET', `/properties/${propertyId}`),
    200,
    'getProperty',
  );
  data(
    await api(owner, 'POST', `/properties/${propertyId}/archive`, {
      expected_version: property.version,
    }),
    200,
    'archiveProperty',
  );
  await signIn(page, owner);
  await page.goto(`/maintenance?property=${propertyId}`);
  const maintenance = section(page, 'maintenance-home');
  await maintenance.getByTestId('record-open-form').click();
  await maintenance.getByTestId('record-performed-input').fill('2026-10-01');
  await maintenance.getByTestId('record-description-input').fill('Changed the filter.');
  await maintenance.getByTestId('record-review').click();
  await maintenance.getByTestId('record-confirm-send').click();
  await expect(maintenance.getByTestId('record-outcome')).toHaveText(
    'This home is archived in Fixora, so entries cannot be added or corrected. Nothing was recorded.',
  );
  await expect(maintenance.getByTestId('record-outcome')).not.toContainText('Fixora recorded');
  // back to the form with the values kept
  await expect(maintenance.getByTestId('record-description-input')).toHaveValue(
    'Changed the filter.',
  );
  expect(sent).toHaveLength(2);
  expect(await records(owner, propertyId, 'maintenance-records')).toHaveLength(0);
});
