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
import type { TestPrincipal } from '../harness/index.js';
import { PHONE, axe, structural } from '../harness/a11y-baseline.js';

/**
 * Times chosen by tapping, on the visit-time form and when a visit is moved, and the visit's own
 * page of the phone design, against the REAL E2E composition (no `page.route` in this file).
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

interface Job {
  readonly availability_windows: readonly { starts_at: string; ends_at: string }[];
  readonly current_appointment_id: string | null;
  readonly arrival_window_minutes: number;
}
async function jobOf(technician: TestPrincipal): Promise<Job> {
  const { assignments } = data<{ assignments: Job[] }>(
    await api(technician, 'GET', '/technician/assignments'),
    200,
    'listMyAssignments',
  );
  const job = assignments[0];
  if (job === undefined || assignments.length !== 1) throw new Error('expected exactly one job');
  return job;
}
const visitOf = async (technician: TestPrincipal, id: string) =>
  data<{ window_starts_at: string; window_ends_at: string; state: string }>(
    await api(technician, 'GET', `/technician/appointments/${id}`),
    200,
    'getTechnicianAppointment',
  );

/** Every start the page offers as a button, day by day. */
async function offered(page: Page): Promise<string[]> {
  const starts: string[] = [];
  const days = page.getByTestId('day-choice');
  for (let i = 0; i < (await days.count()); i += 1) {
    await days.nth(i).click();
    starts.push(
      ...(await page
        .getByTestId('time-choice')
        .evaluateAll((all) => all.map((el) => el.getAttribute('data-start') ?? ''))),
    );
  }
  return starts;
}

const inside = (job: Job, start: string): boolean => {
  const from = Date.parse(start);
  const to = from + job.arrival_window_minutes * 60_000;
  return job.availability_windows.some(
    (w) => Date.parse(w.starts_at) <= from && to <= Date.parse(w.ends_at),
  );
};

async function check(page: Page): Promise<void> {
  expect.soft(await axe(page)).toEqual([]);
  expect.soft(await structural(page, true)).toEqual([]);
}

test.describe('times chosen by tapping', () => {
  test.beforeAll(async () => {
    await activateFulfillmentPolicies();
    await activateSchedulingFixture();
    await ensureFixtureZone();
  });
  test.afterAll(async () => {
    await retireSchedulingFixture();
  });

  test('a first visit time: the buttons and the lists hold one choice, only inside the homeowner windows', async ({
    page,
  }) => {
    const offer = (await seedOffers(1, await requester())).offers[0];
    if (offer === undefined) throw new Error('no offer was seeded');
    await signIn(page, offer.technician.token);
    await page.goto(`/offers/${offer.offerId}`);
    await page.getByTestId('accept').click();
    await expect(page.getByTestId('assignment')).toBeVisible();
    const job = await jobOf(offer.technician);
    await page.goto('/jobs');
    await page.getByTestId('job-schedule').click();
    await expect(page.getByTestId('time-choices')).toBeVisible();
    await expect(page.getByTestId('time-choice')).toHaveCount(0);
    await check(page);

    const starts = await offered(page);
    expect(starts.length).toBeGreaterThan(1);
    expect(starts.filter((s) => !inside(job, s))).toEqual([]);

    await page.getByTestId('day-choice').first().click();
    const earliest = page.getByTestId('time-choice').filter({ hasText: 'Earliest' });
    await expect(earliest).toHaveCount(1);
    await expect(earliest).toHaveAttribute('data-start', starts[0] ?? '');
    await earliest.click();
    await expect(page.getByTestId('visit-start')).toHaveValue(starts[0] ?? '');
    // the list and the buttons are one choice, whichever is used
    await page.getByTestId('visit-start').selectOption(starts[1] ?? '');
    const pressed = page.locator('[data-testid="time-choice"][aria-pressed="true"]');
    await expect(pressed).toHaveAttribute('data-start', starts[1] ?? '');
    await check(page);
    await page.getByTestId('send-visit-time').click();
    await expect(page.locator('[data-state="visit_scheduled"]')).toBeVisible();
    const { current_appointment_id: id } = await jobOf(offer.technician);
    expect(Date.parse((await visitOf(offer.technician, id ?? '')).window_starts_at)).toBe(
      Date.parse(starts[1] ?? ''),
    );
  });

  test('text at 200%: the form stays inside the window', async ({ page }) => {
    const offer = (await seedOffers(1, await requester())).offers[0];
    if (offer === undefined) throw new Error('no offer was seeded');
    await signIn(page, offer.technician.token);
    await page.goto(`/offers/${offer.offerId}`);
    await page.getByTestId('accept').click();
    await expect(page.getByTestId('assignment')).toBeVisible();
    // the browser's own text size, so the widths that follow the text change with it
    const browser = await page.context().newCDPSession(page);
    await browser.send('Page.setFontSizes', { fontSizes: { standard: 32, fixed: 26 } });
    await page.goto('/jobs');
    await page.getByTestId('job-schedule').click();
    await page.getByTestId('day-choice').first().click();
    await page.getByTestId('time-choice').first().click();
    const beside = await page.evaluate(() => {
      const width = document.documentElement.clientWidth;
      const outside = [...document.querySelectorAll('main *')]
        .filter((el) => el.getBoundingClientRect().right > width + 1)
        .map((el) => `${el.tagName} ${el.getAttribute('data-testid') ?? el.className}`);
      return { scroll: document.documentElement.scrollWidth - width, outside };
    });
    expect(beside).toEqual({ scroll: 0, outside: [] });
  });

  test('moving a visit: only other times that fit, the old and the new time shown, then what Fixora holds', async ({
    page,
  }) => {
    const visit = await seedVisit({ ...(await requester()), daysAhead: true });
    await signIn(page, visit.technician.token);
    const job = await jobOf(visit.technician);
    const before = await visitOf(visit.technician, visit.appointmentId);
    await page.goto(`/schedule/${visit.appointmentId}`);
    await page.getByTestId('reschedule').click();
    await expect(page.getByTestId('time-choices')).toBeVisible();
    // the step keeps the focus it took on opening, and no time is typed
    await expect(page.locator('[data-state="reschedule_form"]')).toBeFocused();
    await expect(page.locator('main input')).toHaveCount(0);
    const starts = await offered(page);
    expect(starts.length).toBeGreaterThan(0);
    expect(starts.filter((s) => !inside(job, s))).toEqual([]);
    expect(starts.map((s) => Date.parse(s))).not.toContain(Date.parse(before.window_starts_at));

    await page.getByTestId('day-choice').first().click();
    await page.getByTestId('send-reschedule').click();
    await expect(page.getByTestId('reschedule-problem')).toHaveText('Choose a start time.');
    await expect(page.getByTestId('new-window')).toHaveText('Not chosen yet');
    await page.getByTestId('time-choice').first().click();
    await expect(page.getByTestId('new-window').locator('time').first()).toHaveAttribute(
      'datetime',
      starts[0] ?? '',
    );
    const held = page.getByTestId('reschedule-preview').getByTestId('appointment-window');
    await expect(held.locator('time').first()).toHaveAttribute('datetime', before.window_starts_at);
    await page.getByTestId('send-reschedule').click();
    await expect(page.locator('[data-state="rescheduled"]')).toBeVisible();
    const { current_appointment_id: id } = await jobOf(visit.technician);
    expect(id).not.toBe(visit.appointmentId);
    expect(Date.parse((await visitOf(visit.technician, id ?? '')).window_starts_at)).toBe(
      Date.parse(starts[0] ?? ''),
    );
  });

  test('the cancel dialog: Escape keeps the visit and gives the focus back; nothing goes without a reason', async ({
    page,
  }) => {
    const visit = await seedVisit({ ...(await requester()), daysAhead: true });
    await signIn(page, visit.technician.token);
    await page.goto(`/schedule/${visit.appointmentId}`);
    await expect(page.getByTestId('appointment-trade')).toHaveText('Plumbing');
    await page.getByTestId('cancel').click();
    await expect(page.getByRole('dialog', { name: 'Cancel this appointment?' })).toBeFocused();
    await page.getByTestId('send-cancel').click();
    await expect(page.getByTestId('cancel-problem')).toBeVisible();
    // the reasons are one stop of the keyboard: backwards from the chosen one stays in the dialog
    await page.getByRole('radio').last().check();
    await page.keyboard.press('Shift+Tab');
    await expect(page.getByRole('dialog').locator('button:focus')).toHaveCount(1);
    await page.keyboard.press('Tab');
    await expect(page.getByRole('radio').last()).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByTestId('cancel')).toBeFocused();
    expect((await visitOf(visit.technician, visit.appointmentId)).state).toBe('CONFIRMED');
    await page.getByTestId('to-calendar').click();
    await expect(page.getByTestId('calendar-visit')).toBeVisible();
  });

  for (const colorScheme of ['light', 'dark'] as const) {
    test(`${colorScheme}: the visit, its two steps and the choices pass the phone checks`, async ({
      page,
    }) => {
      const visit = await seedVisit({ ...(await requester()), daysAhead: true });
      await page.emulateMedia({ colorScheme });
      await signIn(page, visit.technician.token);
      await page.goto(`/schedule/${visit.appointmentId}`);
      await expect(page.getByTestId('appointment-trade')).toBeVisible();
      await check(page);
      await page.getByTestId('cancel').click();
      await check(page);
      await page.keyboard.press('Escape');
      await page.getByTestId('reschedule').click();
      await page.getByTestId('time-choice').first().click();
      await check(page);
    });
  }
});
