import { readFile } from 'node:fs/promises';

import type { Page, Route } from '@playwright/test';

import {
  FIXTURE_SESSION_KEY,
  activateFulfillmentPolicies,
  activateSchedulingFixture,
  createHouseholdFor,
  createPropertyFor,
  ensureFixtureZone,
  expect,
  mintPrincipal,
  retireSchedulingFixture,
  seedVisit,
  test,
} from '../harness/index.js';
import type { SeededVisit } from '../harness/fulfillment-fixtures.js';
import { PHONE } from '../harness/a11y-baseline.js';

/**
 * The schedule and the calendar when the job list is slow or fails, and the week in high contrast
 * and with large text. Everything is the real E2E composition except the ONE read of the job list,
 * which is held back or refused here because a real server cannot be made to do it on demand.
 */
const JOBS = '**/api/v1/technician/assignments*';

/** The zone of the device, another one than that of the visits' area. */
test.use({ timezoneId: 'America/Denver' });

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

const APPOINTMENTS = '**/api/v1/technician/appointments';

const restricted = (route: Route) =>
  route.fulfill({
    status: 403,
    contentType: 'application/json',
    body: JSON.stringify({
      error: { code: 'IDENTITY_ACCOUNT_RESTRICTED', message: 'x', retryable: false, details: {} },
    }),
  });

/** From now on the server does not show the technician their job list. */
const refuseJobs = (page: Page) =>
  page.route(JOBS, (route) =>
    route.fulfill({
      status: 403,
      contentType: 'application/json',
      body: JSON.stringify({
        error: {
          code: 'FULFILLMENT_ACTOR_NOT_PERMITTED',
          message: 'x',
          retryable: false,
          details: {},
        },
      }),
    }),
  );

test.describe('the visits beside a slow or failing job list', () => {
  let visit: SeededVisit;

  test.beforeAll(async () => {
    await activateFulfillmentPolicies();
    await activateSchedulingFixture();
    await ensureFixtureZone();
    const owner = await mintPrincipal('homeowner');
    const propertyId = await createPropertyFor(owner, await createHouseholdFor(owner));
    visit = await seedVisit({ requester: owner, propertyId, withRegion: true, daysAhead: true });
  });
  test.afterAll(async () => {
    await retireSchedulingFixture();
  });

  test('the appointments never wait for the job list; its facts are added when it answers', async ({
    page,
  }) => {
    await signIn(page, visit.technician.token);
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(JOBS, async (route) => {
      await held;
      await route.continue();
    });
    for (const [path, shown] of [
      ['/schedule', 'open-appointment'],
      ['/calendar', 'calendar-visit'],
    ] as const) {
      await page.goto(path);
      await expect(page.getByTestId(shown)).toBeVisible();
      await expect(page.getByTestId('pull-note')).toContainText('until your job list');
    }
    release();
    await expect(page.getByTestId('calendar-visit')).toContainText('Plumbing');
    await expect(page.getByTestId('pull-note')).toContainText("each visit's area");
  });

  test('a failed later read of the job list keeps the day, the zone, the trade and the ZIP', async ({
    page,
  }) => {
    await signIn(page, visit.technician.token);
    await page.goto('/calendar');
    const card = page.getByTestId('calendar-visit');
    await expect(card).toContainText('Plumbing');
    const before = await card.innerText();
    const zone = await page.getByTestId('calendar-zone').innerText();
    let refused = 0;
    await page.route(JOBS, async (route) => {
      refused += 1;
      await route.fulfill({ status: 503, contentType: 'application/json', body: '{}' });
    });
    await page.getByRole('button', { name: 'Refresh' }).click();
    await expect.poll(() => refused).toBeGreaterThan(0);
    await expect(page.getByRole('button', { name: 'Refresh' })).toBeEnabled();
    await expect(card).toHaveText(before, { useInnerText: true });
    await expect(page.getByTestId('calendar-zone')).toHaveText(zone);
    // kept, and said to be from an earlier read
    await expect(page.getByTestId('pull-note')).toContainText('could not be read again');
  });

  test('a job list refused after a good read: its trade, ZIP and zone leave both pages', async ({
    page,
  }) => {
    await signIn(page, visit.technician.token);
    for (const [path, shown] of [
      ['/schedule', 'open-appointment'],
      ['/calendar', 'calendar-visit'],
    ] as const) {
      await page.goto(path);
      await expect(page.getByTestId(shown)).toBeVisible();
      await expect(page.locator('main')).toContainText('Plumbing');
      await expect(page.getByTestId('pull-note')).toContainText("each visit's area");
      await refuseJobs(page);
      await page.getByRole('button', { name: 'Refresh' }).click();
      await expect(page.getByTestId('pull-note')).toContainText('is not showing you your job list');
      await expect(page.getByTestId(shown)).toBeVisible();
      await expect(page.locator('main')).not.toContainText('Plumbing');
      await expect(page.locator('main')).not.toContainText('Central Time');
      await page.unroute(JOBS);
    }
  });

  test('a job list refused while the copy dialog is open: neither the dialog nor the file names the trade', async ({
    page,
  }) => {
    await signIn(page, visit.technician.token);
    await page.goto('/calendar');
    await page.getByTestId('copy-visit').click();
    const dialog = page.getByRole('dialog', { name: 'Copy to phone calendar?' });
    await expect(dialog).toContainText('Plumbing');
    await refuseJobs(page);
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(page.getByTestId('pull-note')).toContainText('is not showing you your job list');
    await expect(dialog).toContainText('Fixora • Visit');
    await expect(dialog).not.toContainText('Plumbing');
    await expect(dialog).not.toContainText('Central Time');
    const saved = page.waitForEvent('download');
    await page.getByTestId('save-copy').click();
    const file = await readFile(await (await saved).path(), 'utf8');
    expect(file).toContain('SUMMARY:Fixora • Visit\r\n');
    expect(file).not.toContain('Plumbing');
  });

  for (const [name, beside] of [
    ['cannot be reached', (route: Route) => route.abort('connectionreset')],
    ['answers', (route: Route) => route.continue()],
  ] as const) {
    test(`the account refused by the job list while the visit list ${name}: no visit stays, whichever lands last`, async ({
      page,
    }) => {
      await signIn(page, visit.technician.token);
      for (const [path, shown] of [
        ['/schedule', 'open-appointment'],
        ['/calendar', 'calendar-visit'],
      ] as const) {
        for (const last of ['jobs', 'visits'] as const) {
          await page.goto(path);
          await expect(page.getByTestId(shown)).toBeVisible();
          await expect(page.locator('main')).toContainText('Plumbing');
          let release = (): void => undefined;
          const first = new Promise<void>((resolve) => {
            release = resolve;
          });
          let landed = 0;
          await page.route(JOBS, async (route) => {
            if (last === 'jobs') await first;
            await restricted(route);
            landed += 1;
          });
          await page.route(APPOINTMENTS, async (route) => {
            if (last === 'visits') await first;
            await beside(route);
            landed += 1;
          });
          await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
          await expect.poll(() => landed).toBe(1);
          await page.waitForTimeout(200);
          release();
          await expect.poll(() => landed).toBe(2);
          await expect(page.getByTestId(shown)).toHaveCount(0);
          await page.waitForTimeout(200);
          await expect(page.getByTestId(shown)).toHaveCount(0);
          await expect(page.getByTestId('copy-visit')).toHaveCount(0);
          await expect(page.locator('main')).not.toContainText('Plumbing');
          // shown again by the server, shown again here
          await page.unroute(JOBS);
          await page.unroute(APPOINTMENTS);
          await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
          await expect(page.getByTestId(shown)).toBeVisible();
        }
      }
    });
  }

  test('rescheduling closed and opened again while it reads: the first answer never fills the second', async ({
    page,
  }) => {
    await signIn(page, visit.technician.token);
    await page.goto(`/schedule/${visit.appointmentId}`);
    await expect(page.getByTestId('appointment-trade')).toBeVisible();
    const release: ((stale: boolean) => void)[] = [];
    await page.route(JOBS, async (route) => {
      const stale = await new Promise<boolean>((resolve) => {
        release.push(resolve);
      });
      if (!stale) return route.continue();
      // what the list said when the first opening asked: no window of the homeowner's is left
      const response = await route.fetch();
      const body = (await response.json()) as {
        data: { assignments: { availability_windows: unknown[] }[] };
      };
      for (const job of body.data.assignments) job.availability_windows = [];
      return route.fulfill({ response, json: body });
    });
    await page.getByTestId('reschedule').click();
    await expect.poll(() => release.length).toBe(1);
    await page.getByRole('button', { name: 'Keep the appointment as it is' }).click();
    await page.getByTestId('reschedule').click();
    await expect.poll(() => release.length).toBe(2);
    const own = page.waitForResponse((r) => r.url().includes('/my-availability') && r.ok());
    const mine = page.waitForResponse(
      (r) => r.url().endsWith('/technician/appointments') && r.ok(),
    );
    release[0]?.(true);
    // the first opening has read everything it asks for, and the second still waits
    await own;
    await mine;
    await page.waitForTimeout(300);
    await expect(page.getByTestId('reading-times')).toBeVisible();
    await expect(page.locator('[data-state="visit_no_homeowner_time"]')).toHaveCount(0);
    release[1]?.(false);
    await expect(page.getByTestId('time-choices')).toBeVisible();
  });

  test('a job list that never answered: the visits stand in the zone of the device and the page says why', async ({
    page,
  }) => {
    await signIn(page, visit.technician.token);
    await page.route(JOBS, (route) =>
      route.fulfill({ status: 503, contentType: 'application/json', body: '{}' }),
    );
    await page.goto('/calendar');
    await expect(page.getByTestId('calendar-visit')).toContainText(/ M[SD]T/);
    await expect(page.getByTestId('pull-note')).toContainText(
      'Times are in Mountain Time (America/Denver), the time zone of this device: your job list, which states the time zones, could not be read.',
    );
  });

  test('high contrast: the chosen day and the visit mark keep a colour of their own', async ({
    page,
  }) => {
    await page.emulateMedia({ forcedColors: 'active' });
    await signIn(page, visit.technician.token);
    await page.goto('/calendar');
    await expect(page.getByTestId('calendar-visit')).toBeVisible();
    const colours = await page.evaluate(() => {
      const paint = (el: Element | null, pseudo?: string): string =>
        el === null ? 'none' : getComputedStyle(el, pseudo).backgroundColor;
      const chosen = document.querySelector('[data-day][aria-pressed="true"]');
      return {
        chosen: paint(chosen),
        other: paint(document.querySelector('[data-day][aria-pressed="false"]')),
        mark: paint(chosen, '::after'),
      };
    });
    expect(colours.chosen).not.toBe(colours.other);
    expect(colours.mark).not.toBe(colours.chosen);
  });

  test('text at 200% on the narrowest phone: every day and arrow stays on the card and apart', async ({
    page,
  }) => {
    await signIn(page, visit.technician.token);
    await page.goto('/calendar');
    await expect(page.getByTestId('calendar-visit')).toBeVisible();
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%';
    });
    const wrong = await page.evaluate(() => {
      const card = document.querySelector('.week')?.getBoundingClientRect();
      if (card === undefined) return ['no week'];
      const parts = [
        ...document.querySelectorAll<HTMLElement>('.week-head button, .week-days button'),
      ];
      return parts.flatMap((el) => {
        const box = el.getBoundingClientRect();
        const outside = box.left < card.left - 1 || box.right > card.right + 1;
        return outside || el.scrollWidth > el.clientWidth + 1 ? [el.textContent] : [];
      });
    });
    expect(wrong).toEqual([]);
  });
});
