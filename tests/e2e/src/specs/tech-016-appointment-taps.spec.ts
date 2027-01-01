import type { BrowserContext, Page } from '@playwright/test';

import {
  API_ORIGIN,
  FIXTURE_SESSION_KEY,
  activateFulfillmentPolicies,
  activateSchedulingFixture,
  api,
  data,
  expect,
  retireSchedulingFixture,
  seedOffers,
  seedVisit,
  test,
} from '../harness/index.js';
import type { SeededVisit, TestPrincipal } from '../harness/index.js';
import { keptText } from '../harness/other-tab.js';

/**
 * FIX-TECH-016 Part 2 (G-TECH-016-3 option A; plan section 10) against the REAL E2E composition: no
 * `page.route` and no stub of the API origin anywhere in this file. The device is taken offline
 * with Playwright's `context.setOffline` (the browser's own online flag, every request failing), so
 * "nothing was sent" is counted on the page's real requests and "nothing changed" is read back from
 * the real server. The visit is seeded as in `tech-007-visit-read-model.spec.ts` (`seedVisit`).
 */

const INTENTS_KEY = 'fixora.technician.action-intents.v1';
const OFFER_INTENTS_KEY = 'fixora.technician.offer-intents.v1';
const WAVE4_KEY = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

async function signIn(page: Page, token: string): Promise<void> {
  await page.goto('/health');
  await page.evaluate(
    ([key, value]) => {
      sessionStorage.setItem(key, value);
    },
    [FIXTURE_SESSION_KEY, token] as const,
  );
}

/** Every POST the page made to the API (path and key). */
function posts(page: Page): { path: string; key: string | undefined }[] {
  const seen: { path: string; key: string | undefined }[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().startsWith(`${API_ORIGIN}/api/`)) {
      seen.push({
        path: new URL(request.url()).pathname.replace('/api/v1', ''),
        key: request.headers()['idempotency-key'],
      });
    }
  });
  return seen;
}

async function stored(page: Page, key: string): Promise<string | null> {
  return keptText(page, key);
}

/** The action intents kept on the device (none when the store was never written). */
async function intents(page: Page): Promise<unknown[]> {
  const raw = await stored(page, INTENTS_KEY);
  return raw === null ? [] : (JSON.parse(raw) as { intents: unknown[] }).intents;
}

async function serverState(visit: SeededVisit): Promise<string> {
  return data<{ state: string }>(
    await api(visit.technician, 'GET', `/technician/appointments/${visit.appointmentId}`),
    200,
    'getTechnicianAppointment',
  ).state;
}

async function goOffline(context: BrowserContext, page: Page): Promise<void> {
  await context.setOffline(true);
  await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
}

/** Back online; any reconnect trigger has had its chance, and a reload (the Wave 4 "next open") too. */
async function reconnectAndReopen(context: BrowserContext, page: Page): Promise<void> {
  await context.setOffline(false);
  await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(true);
  await page.waitForTimeout(1_500); // a listener on the online event would have sent by now
  await page.reload();
}

async function openAppointment(page: Page, visit: SeededVisit): Promise<void> {
  await page.goto(`/schedule/${visit.appointmentId}`);
  await expect(page.getByTestId('appointment-state')).toBeVisible();
}

test.describe
  .serial('FIX-TECH-016 Part 2: the appointment taps refuse offline on the real server', () => {
  test.setTimeout(120_000);

  test.beforeAll(async () => {
    await activateFulfillmentPolicies();
    await activateSchedulingFixture();
  });

  test.afterAll(async () => {
    await retireSchedulingFixture();
  });

  test('en route, then arrival, each tapped offline: refused in place, nothing sent or kept, nothing sent after reconnecting; online each is ONE real command', async ({
    page,
    context,
    checkAccessibility,
  }) => {
    const visit = await seedVisit();
    await signIn(page, visit.technician.token);
    const sent = posts(page);
    await openAppointment(page, visit);
    await expect(page.getByTestId('appointment-state')).toHaveText('Confirmed.');

    for (const [tap, refusal, before, after, path] of [
      [
        'en-route',
        'This device is offline, so you were not marked on your way',
        'CONFIRMED',
        'EN_ROUTE',
        'en-route',
      ],
      [
        'arrived',
        'This device is offline, so you were not marked as arrived',
        'EN_ROUTE',
        'ARRIVED',
        'arrived',
      ],
    ] as const) {
      await expect(page.getByTestId(tap)).toBeVisible();
      const count = sent.length;
      await goOffline(context, page);
      await page.getByTestId(tap).dblclick();
      const refused = page.getByTestId('offline-refusal');
      await expect(refused).toContainText(refusal);
      await expect(refused).toContainText('Nothing was sent and nothing is kept on this device.');
      await expect(page.locator('[data-state="queued"]')).toHaveCount(0);
      expect(sent.length).toBe(count);
      expect(await intents(page)).toEqual([]);
      await checkAccessibility();

      await reconnectAndReopen(context, page);
      await expect(page.getByTestId(tap)).toBeVisible();
      expect(sent.length).toBe(count);
      expect(await intents(page)).toEqual([]);
      expect(await serverState(visit)).toBe(before);

      // online: the ordinary send, exactly one request, and the real server moved on
      await page.getByTestId(tap).click();
      await expect(
        page.locator(`[data-state="${tap === 'en-route' ? 'en_route' : 'arrived'}"]`),
      ).toContainText('Fixora confirmed it');
      expect(sent.slice(count).map((p) => p.path)).toEqual([
        `/technician/appointments/${visit.appointmentId}/${path}`,
      ]);
      expect(await serverState(visit)).toBe(after);
    }
    await expect(page.getByTestId('no-actions')).toBeVisible();
  });

  test('a tap the Wave 4 build queued on this device is deleted unsent at the next open, said so, and never sent after reconnecting', async ({
    page,
    context,
  }) => {
    const visit = await seedVisit();
    await signIn(page, visit.technician.token);
    const sent = posts(page);
    await page.evaluate(
      ([key, subjectId, idempotencyKey]) => {
        localStorage.setItem(
          key,
          JSON.stringify({
            version: 1,
            intents: [
              {
                subjectId,
                action: 'en_route',
                idempotencyKey,
                correlationId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
                payload: {},
                createdAt: Date.now() - 60_000,
                offline: true,
                sent: false,
              },
            ],
          }),
        );
      },
      [INTENTS_KEY, visit.appointmentId, WAVE4_KEY] as const,
    );
    // opened ONLINE, where the Wave 4 build sent such a tap by itself
    await openAppointment(page, visit);
    await expect(page.getByTestId('queued-tap-dropped')).toContainText(
      'It was not sent to Fixora and is no longer kept.',
    );
    await expect(page.getByTestId('en-route')).toBeVisible();
    expect(sent).toEqual([]);
    expect(JSON.parse((await stored(page, INTENTS_KEY)) ?? '{"intents":[]}')).toEqual({
      version: 1,
      intents: [],
    });
    expect(await serverState(visit)).toBe('CONFIRMED');
    // and the online event, which the Wave 4 build also sent on: nothing
    await goOffline(context, page);
    await reconnectAndReopen(context, page);
    await expect(page.getByTestId('en-route')).toBeVisible();
    expect(sent).toEqual([]);
    expect(await serverState(visit)).toBe('CONFIRMED');
    // a tap now is a NEW key, never the queued one
    await page.getByTestId('en-route').click();
    await expect(page.locator('[data-state="en_route"]')).toContainText('Fixora confirmed it');
    expect(sent).toHaveLength(1);
    expect(sent[0]?.key).not.toBe(WAVE4_KEY);
  });

  test('accepting a job offer offline is refused; nothing is sent or kept, and after reconnecting the offer is still open at Fixora', async ({
    page,
    context,
  }) => {
    const world = await seedOffers(1);
    const seeded = world.offers[0];
    if (seeded === undefined) throw new Error('no offer was seeded');
    const technician: TestPrincipal = seeded.technician;
    const offerState = async (): Promise<string> =>
      data<{ state: string }>(
        await api(technician, 'GET', `/technician/job-offers/${seeded.offerId}`),
        200,
        'getJobOffer',
      ).state;
    await signIn(page, technician.token);
    const sent = posts(page);
    await page.goto(`/offers/${seeded.offerId}`);
    await expect(page.getByTestId('accept')).toBeVisible();
    await goOffline(context, page);
    await page.getByTestId('accept').click();
    await expect(page.getByTestId('offline-refusal')).toContainText(
      'This device is offline, so the job was not accepted',
    );
    expect(sent).toEqual([]);
    expect(await stored(page, OFFER_INTENTS_KEY)).toBeNull();
    await reconnectAndReopen(context, page);
    await expect(page.getByTestId('accept')).toBeVisible();
    expect(sent).toEqual([]);
    expect(await offerState()).toBe('OFFERED');
  });
});
