import type { Page } from '@playwright/test';

import { DESKTOP, PHONE, axe, structural } from '../harness/a11y-baseline.js';
import {
  API_ORIGIN,
  FIXTURE_ADDRESS,
  createHouseholdFor,
  createPropertyFor,
  ensureFixtureZone,
  expect,
  test,
} from '../harness/index.js';

/**
 * FIX-HO-019: offline and read-only resilience, in the `pwa` project (service workers allowed, no
 * page.route: the real API, the real worker). The property summary and the service history text a
 * signed-in person saw are kept on the device; with no connection a navigation shows them, marked
 * with when Fixora last confirmed them; a sign-out deletes them (acceptance criteria 1 and 3).
 */

const KEPT_PATH = '/__kept/v1/';

test.beforeAll(async () => {
  await ensureFixtureZone();
});

/** Loads a page, waits for the worker, and loads again so the page is controlled. */
async function controlled(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.reload();
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null))
    .toBe(true);
}

/** Every kept-read key on the device. */
function keptKeys(page: Page): Promise<string[]> {
  return page.evaluate(async (prefix) => {
    const urls: string[] = [];
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      for (const request of await cache.keys()) {
        if (new URL(request.url).pathname.startsWith(prefix)) urls.push(request.url);
      }
    }
    return urls;
  }, KEPT_PATH);
}

/**
 * FIX-HO-020 AC-1 on the pages the worker draws itself and on the kept copy inside a screen: the
 * agreed checks at 320 and 1280. The worker's pages hold no navigation (there is nowhere to go
 * without a connection), so the check for a named `nav` does not apply to them.
 */
async function accessible(page: Page, what: string, drawnByWorker = true): Promise<void> {
  for (const size of [PHONE, DESKTOP]) {
    await page.setViewportSize(size);
    expect(await axe(page), what).toEqual([]);
    const problems = await structural(page, size === PHONE);
    expect(
      problems.filter((p) => !(drawnByWorker && p === 'A4 nav without a name')),
      what,
    ).toEqual([]);
  }
}

const address = `${FIXTURE_ADDRESS.line1}, ${FIXTURE_ADDRESS.city}`;

test.describe('kept reads offline (OD-W7-20 option A)', () => {
  test('the summary and the history load offline with their last-confirmed time; nothing else does; sign-out deletes them', async ({
    page,
    context,
    signInAs,
  }) => {
    const principal = await signInAs('homeowner');
    const householdId = await createHouseholdFor(principal);
    const propertyId = await createPropertyFor(principal, householdId);
    const summaryPath = `/property?property=${propertyId}`;
    const historyPath = `/history?property=${propertyId}`;

    await controlled(page, summaryPath);
    await expect(page.getByText(address).first()).toBeVisible();
    await page.goto(historyPath);
    await expect(page.getByTestId('history-empty')).toBeVisible();
    await expect.poll(async () => (await keptKeys(page)).length).toBe(2);

    await context.setOffline(true);
    try {
      // a navigation with no connection: the worker's page, built from the kept summary
      await page.goto(summaryPath).catch(() => undefined);
      await expect(page.getByRole('heading', { name: 'You are offline' })).toBeVisible();
      await expect(
        page.getByText(/This is what Fixora last confirmed on .+\. It may be out of date\./),
      ).toBeVisible();
      await expect(page.getByText(address)).toBeVisible();
      expect(await page.locator('script').count()).toBe(0);
      await accessible(page, 'the kept summary');

      // its link to the kept history, and the history itself
      await page.getByRole('link', { name: 'Service history kept on this device' }).click();
      await expect(page).toHaveURL(new RegExp(`/history\\?property=${propertyId}$`));
      await expect(page.getByText(/last confirmed on/)).toBeVisible();
      await expect(
        page.getByText('No completed work is recorded for this home yet.'),
      ).toBeVisible();
      await accessible(page, 'the kept history');

      // the homes kept on this device
      await page.goto('/property').catch(() => undefined);
      await expect(page.getByRole('list', { name: 'Homes kept on this device' })).toContainText(
        FIXTURE_ADDRESS.line1,
      );
      await accessible(page, 'the homes kept on this device');

      // any other page: the plain offline page, nothing of the person
      for (const path of [
        '/notifications',
        '/home',
        `/property/equipment?property=${propertyId}`,
      ]) {
        await page.goto(path).catch(() => undefined);
        await expect(page.getByText('Fixora needs a connection to show this page.')).toBeVisible();
        await expect(page.getByText(FIXTURE_ADDRESS.line1)).toHaveCount(0);
        await accessible(page, `the plain offline page for ${path}`);
      }
    } finally {
      await context.setOffline(false);
    }

    // sign out: every kept read is deleted
    await page.goto('/home');
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect.poll(() => keptKeys(page)).toEqual([]);

    await context.setOffline(true);
    try {
      await page.goto(summaryPath).catch(() => undefined);
      await expect(page.getByText('Fixora needs a connection to show this page.')).toBeVisible();
      await expect(page.getByText(FIXTURE_ADDRESS.line1)).toHaveCount(0);
    } finally {
      await context.setOffline(false);
    }
  });

  test('in the page: while the API cannot be reached the kept summary is shown, labelled; the server answer replaces it', async ({
    page,
    context,
    signInAs,
  }) => {
    const principal = await signInAs('homeowner');
    const householdId = await createHouseholdFor(principal);
    const propertyId = await createPropertyFor(principal, householdId);
    await controlled(page, `/property?property=${propertyId}`);
    await expect(page.getByText(address).first()).toBeVisible();
    await expect.poll(async () => (await keptKeys(page)).length).toBe(1);

    // the API cannot be reached on the next load of the screen: the kept copy, labelled, with Try again
    const unreachable = `${API_ORIGIN}/**`;
    await context.route(unreachable, (route) => route.abort('internetdisconnected'));
    try {
      await page.reload();
      const kept = page.getByTestId('kept-read');
      await expect(kept).toBeVisible();
      await expect(kept).toHaveAttribute('data-kept-mode', 'offline');
      await expect(kept).toContainText('Last confirmed by Fixora on');
      await expect(kept).toContainText('may be out of date');
      await expect(kept).toContainText(FIXTURE_ADDRESS.line1);
      await expect(kept.getByRole('button', { name: 'Try again' })).toBeVisible();
      await accessible(page, 'the kept copy inside the screen', false);
    } finally {
      await context.unroute(unreachable);
    }
    // the server answers again: its answer replaces the kept copy
    await page.getByTestId('kept-read').getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByTestId('kept-read')).toHaveCount(0);
    await expect(page.getByText(address).first()).toBeVisible();
  });

  test('another person signed in on the same browser never sees the first person kept reads, and they are deleted (review M-1)', async ({
    page,
    context,
    signInAs,
  }) => {
    const first = await signInAs('homeowner');
    const householdId = await createHouseholdFor(first);
    const propertyId = await createPropertyFor(first, householdId);
    await controlled(page, `/property?property=${propertyId}`);
    await expect(page.getByText(address).first()).toBeVisible();
    await expect.poll(async () => (await keptKeys(page)).length).toBe(1);

    // a second person signs in on this tab without the first signing out; the API is unreachable,
    // so neither a 404 nor the list of homes can remove the copy: only its owner tag protects it
    await signInAs('homeowner');
    const unreachable = `${API_ORIGIN}/**`;
    await context.route(unreachable, (route) => route.abort('internetdisconnected'));
    try {
      await page.goto(`/property?property=${propertyId}`);
      await expect.poll(() => keptKeys(page)).toEqual([]);
      await expect(page.locator('[data-state="offline"]')).toBeVisible();
      await expect(page.getByTestId('kept-read')).toHaveCount(0);
      await expect(page.getByText(FIXTURE_ADDRESS.line1)).toHaveCount(0);
    } finally {
      await context.unroute(unreachable);
    }
  });
});
