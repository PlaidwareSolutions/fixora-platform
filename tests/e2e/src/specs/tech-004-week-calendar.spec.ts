import { readFile } from 'node:fs/promises';

import type { Page } from '@playwright/test';

import {
  FIXTURE_SESSION_KEY,
  activateFulfillmentPolicies,
  activateSchedulingFixture,
  api,
  createHouseholdFor,
  createPropertyFor,
  data,
  ensureFixtureZone,
  expect,
  mintPrincipal,
  retireSchedulingFixture,
  seedOffers,
  seedVisit,
  test,
} from '../harness/index.js';
import type { SeededVisit } from '../harness/fulfillment-fixtures.js';
import { PHONE, axe, structural } from '../harness/a11y-baseline.js';

/**
 * The schedule cards, the week calendar and the calendar file of the phone design, against the REAL
 * E2E composition (no `page.route` in this file). The states a real server cannot be driven to on
 * demand are `tech-004-schedule`.
 */
async function requester() {
  const owner = await mintPrincipal('homeowner');
  const propertyId = await createPropertyFor(owner, await createHouseholdFor(owner));
  return { requester: owner, propertyId, withRegion: true };
}

async function signIn(page: Page, token: string): Promise<void> {
  await page.setViewportSize(PHONE);
  await page.goto('/health');
  await page.evaluate(
    ([key, value]) => {
      sessionStorage.setItem(key, value);
    },
    [FIXTURE_SESSION_KEY, token] as const,
  );
}

const windowOf = async (visit: SeededVisit) =>
  data<{ window_starts_at: string; window_ends_at: string }>(
    await api(visit.technician, 'GET', `/technician/appointments/${visit.appointmentId}`),
    200,
    'getTechnicianAppointment',
  );

const chosenDay = (page: Page) => page.locator('[data-day][aria-pressed="true"]');

test.describe('the week calendar', () => {
  let visit: SeededVisit;

  test.beforeAll(async () => {
    await activateFulfillmentPolicies();
    await activateSchedulingFixture();
    await ensureFixtureZone();
    visit = await seedVisit({ ...(await requester()), daysAhead: true });
  });
  test.afterAll(async () => {
    await retireSchedulingFixture();
  });

  for (const colorScheme of ['light', 'dark'] as const) {
    test(`${colorScheme}: schedule, week, month and copy dialog pass the phone checks`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme });
      await signIn(page, visit.technician.token);
      await page.goto('/schedule');
      await expect(page.getByTestId('open-appointment')).toBeVisible();
      expect.soft(await axe(page)).toEqual([]);
      expect.soft(await structural(page, true)).toEqual([]);
      await page.goto('/calendar');
      await expect(page.getByTestId('calendar-visit')).toBeVisible();
      expect.soft(await axe(page)).toEqual([]);
      expect.soft(await structural(page, true)).toEqual([]);
      await page.getByTestId('month').click();
      expect.soft(await axe(page)).toEqual([]);
      expect.soft(await structural(page, true)).toEqual([]);
      await page.getByTestId('copy-visit').click();
      await expect(page.getByRole('dialog', { name: 'Copy to phone calendar?' })).toBeFocused();
      expect.soft(await axe(page)).toEqual([]);
      expect.soft(await structural(page, true)).toEqual([]);
    });
  }

  test('the bottom bar: the raised button shows its picture, the current tab is no filled block', async ({
    page,
  }) => {
    await signIn(page, visit.technician.token);
    await page.goto('/schedule');
    await expect(page.getByTestId('open-appointment')).toBeVisible();
    const menu = page.getByRole('navigation', { name: 'Main' });
    const look = (name: string, part?: string) =>
      menu.getByRole('link', { name, exact: true }).evaluate((link, pseudo) => {
        const { backgroundColor, color, maskImage, width } = getComputedStyle(link, pseudo);
        return { backgroundColor, color, maskImage, width: Number.parseFloat(width) };
      }, part);
    const raised = await look('Calendar', '::before');
    expect(raised.maskImage).toContain('data:image/svg+xml');
    expect(raised.width).toBeGreaterThan(20);
    expect(raised.backgroundColor).not.toBe('rgba(0, 0, 0, 0)');
    const current = await look('Schedule');
    const other = await look('My jobs');
    expect(current.backgroundColor).toBe(other.backgroundColor);
    expect(current.color).not.toBe(other.color);
    // on the narrowest phone the name and the button beside it stay apart
    await page.setViewportSize({ width: 320, height: 700 });
    const name = await page.getByRole('link', { name: 'Fixora Technician' }).boundingBox();
    const out = await page.getByRole('button', { name: 'Sign out' }).boundingBox();
    if (name === null || out === null) throw new Error('the header is not drawn');
    expect(out.x - (name.x + name.width)).toBeGreaterThanOrEqual(8);
    await page.setViewportSize(PHONE);
    // the other sections are not in the header of a phone; the profile page leads to each
    for (const name of ['Availability', 'Credentials', 'Earnings', 'Sync']) {
      await expect(menu.getByRole('link', { name, exact: true })).toBeHidden();
    }
    await menu.getByRole('link', { name: 'My profile', exact: true }).click();
    for (const name of ['Availability', 'Credentials', 'Earnings', 'Sync']) {
      await expect(page.locator('main').getByRole('link', { name, exact: true })).toBeVisible();
    }
  });

  test('a schedule card names trade, ZIP and window, and a tap on it opens the appointment', async ({
    page,
  }) => {
    await signIn(page, visit.technician.token);
    await page.goto('/schedule');
    const card = page.getByTestId('appointment-list').getByRole('article', { name: 'Plumbing' });
    await expect(card).toContainText(/ZIP \d{5}/);
    await expect(card.getByTestId('appointment-window').locator('time').first()).toHaveAttribute(
      'datetime',
      (await windowOf(visit)).window_starts_at,
    );
    await card.click({ position: { x: 24, y: 28 } });
    await expect(page).toHaveURL(new RegExp(`/schedule/${visit.appointmentId}$`));
  });

  test('opens on the next visit, marks its day, and every way through the days works', async ({
    page,
  }) => {
    await signIn(page, visit.technician.token);
    await page.goto('/schedule');
    await page
      .getByRole('navigation', { name: 'Main' })
      .getByRole('link', { name: 'Calendar' })
      .click();
    await expect(page.getByTestId('calendar-visit')).toBeVisible();
    const day = await chosenDay(page).getAttribute('data-day');
    await expect(chosenDay(page)).toHaveAttribute('data-busy', 'true');
    await expect(chosenDay(page)).toHaveAccessibleName(/, visit booked$/);
    await expect(page.locator('[data-day]')).toHaveCount(7);
    // the only visit is chosen, so there is no later one
    await expect(page.getByTestId('next-visit')).toHaveCount(0);

    await page.getByRole('button', { name: 'Previous week' }).click();
    await expect(page.getByTestId('calendar-empty')).toHaveText('No visits booked on this day.');
    await page.getByTestId('next-visit').click();
    await expect(chosenDay(page)).toHaveAttribute('data-day', day ?? '');
    await expect(page.getByTestId('calendar-visit')).toBeVisible();

    await page.getByRole('button', { name: 'Next week' }).click();
    await expect(page.getByTestId('calendar-visit')).toHaveCount(0);
    await page.getByRole('button', { name: 'Today' }).click();
    await expect(chosenDay(page)).toHaveAccessibleName(/, today/);

    await page.getByTestId('month').click();
    expect(await page.locator('[data-day]').count()).toBeGreaterThanOrEqual(28);
    await page.getByRole('button', { name: 'Next month' }).click();
    await page.getByRole('button', { name: 'Previous month' }).click();
    await page.getByTestId('next-visit').click();
    await expect(page.locator(`[data-day="${day ?? ''}"]`)).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId('view-visit').click();
    await expect(page).toHaveURL(new RegExp(`/schedule/${visit.appointmentId}$`));
  });

  test('the calendar file holds the visit window and nothing of the homeowner; Escape makes none', async ({
    page,
  }) => {
    await signIn(page, visit.technician.token);
    await page.goto('/calendar');
    await page.getByTestId('copy-visit').click();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByTestId('copy-visit')).toBeFocused();

    await page.getByTestId('copy-visit').click();
    const saved = page.waitForEvent('download');
    await page.getByTestId('save-copy').click();
    const download = await saved;
    expect(download.suggestedFilename()).toMatch(/^fixora-visit-\d{4}-\d{2}-\d{2}\.ics$/);
    const file = await readFile(await download.path(), 'utf8');
    const { window_starts_at, window_ends_at } = await windowOf(visit);
    const utc = (iso: string) =>
      new Date(iso)
        .toISOString()
        .replace(/\.\d{3}/, '')
        .replace(/[-:]/g, '');
    expect(file).toContain(`DTSTART:${utc(window_starts_at)}\r\n`);
    expect(file).toContain(`DTEND:${utc(window_ends_at)}\r\n`);
    expect(file).toContain('SUMMARY:Fixora • Plumbing\r\n');
    expect(file).not.toMatch(/LOCATION|\b\d{5}\b/);
    await expect(page.getByTestId('copy-message')).toContainText('on its way to this device');
  });

  test('a visit cancelled while the copy dialog is open is not copied', async ({ page }) => {
    const gone = await seedVisit({ ...(await requester()), daysAhead: true });
    await signIn(page, gone.technician.token);
    await page.goto('/calendar');
    await page.getByTestId('copy-visit').click();
    data(
      await api(gone.technician, 'POST', `/technician/appointments/${gone.appointmentId}/cancel`, {
        reason_code: 'SCHEDULING_CONFLICT',
      }),
      200,
      'cancelAppointmentAsTechnician',
    );
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(page.getByTestId('calendar-visit')).toHaveCount(0);
    await expect(page.getByRole('dialog').getByRole('status')).toContainText('This visit changed');
    let downloads = 0;
    page.on('download', () => {
      downloads += 1;
    });
    await page.getByTestId('save-copy').click();
    await expect(page.getByTestId('copy-message')).toContainText('This visit changed');
    expect(downloads).toBe(0);
    // the button that opened the dialog is gone with the visit: the focus stays on the page
    await expect(page.getByTestId('calendar-day-heading')).toBeFocused();
  });

  test('with no visit the calendar opens on today', async ({ page }) => {
    const offer = (await seedOffers(1, await requester())).offers[0];
    if (offer === undefined) throw new Error('no offer was seeded');
    await signIn(page, offer.technician.token);
    await page.goto('/calendar');
    await expect(chosenDay(page)).toHaveAccessibleName(/, today$/);
    await expect(page.getByTestId('calendar-empty')).toBeVisible();
  });
});
