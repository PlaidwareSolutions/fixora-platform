import type { BrowserContext, Page } from '@playwright/test';

import {
  API_ORIGIN,
  FIXTURE_SESSION_KEY,
  activateFulfillmentPolicies,
  activateSchedulingFixture,
  api,
  data,
  expect,
  fulfillmentRows,
  retireSchedulingFixture,
  seedOffers,
  seedVisit,
  test,
} from '../harness/index.js';
import type { TestPrincipal } from '../harness/index.js';
import { keptText } from '../harness/other-tab.js';

/**
 * FIX-TECH-OWNER-BIND against the REAL E2E composition: a send person A left unresolved on a shared
 * phone is never shown to person B and never sent under B's session (lead ruling of 2026-11-29). The
 * only `page.route` in this file makes A's own send go unanswered (the request is aborted before it
 * reaches the server), exactly as `tech-003-accept-decline.spec.ts` AC-3 does; every other request
 * reaches the real routes, and "nothing was sent" is counted on the page's real requests.
 * Two shapes of the hole are covered for each store: A signs out (the store is emptied at once), and
 * A leaves without a sign-out an entry for a subject B can read (as after a reassignment): B is
 * shown nothing of it, B's tap is a NEW key, and A's entry is deleted.
 */

const OFFER_INTENTS_KEY = 'fixora.technician.offer-intents.v1';
const ACTION_INTENTS_KEY = 'fixora.technician.action-intents.v1';
const A_KEY = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

async function signIn(page: Page, token: string): Promise<void> {
  // right after a sign-out the app may still be moving to its sign-in screen: try again until the
  // health page is the document the token is written to
  await expect(async () => {
    await page.goto('/health');
    await page.evaluate(
      ([key, value]) => {
        sessionStorage.setItem(key, value);
      },
      [FIXTURE_SESSION_KEY, token] as const,
    );
  }).toPass({ timeout: 15_000 });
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

/** The stored entries of a key, read strictly (a document of the app's origin must be open). */
async function storedNow(page: Page, key: string): Promise<unknown[] | null> {
  const raw = await keptText(page, key);
  return raw === null || raw === '' ? null : (JSON.parse(raw) as { intents: unknown[] }).intents;
}

/**
 * A signs out while the device is offline. The session runs its cleanups BEFORE it reports
 * `signed_out`, and only then does the app leave the screen (offline that navigation fails and the
 * tab shows the browser's error page, where no storage of the app can be read). So: wait until the
 * screen is left, reconnect, open a page of the app's origin with nobody signed in, and read there.
 */
async function signOutOfflineThenReconnect(
  context: BrowserContext,
  page: Page,
  screen: string,
): Promise<void> {
  await goOffline(context, page);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect.poll(() => page.url()).not.toContain(screen);
  await context.setOffline(false);
  await expect(async () => {
    await page.goto('/health');
    await page.evaluate(() => sessionStorage.length);
  }).toPass({ timeout: 15_000 });
}

/** The person as the server names them (`user_id`), the owner the device binds a send to. */
async function userIdOf(principal: TestPrincipal): Promise<string> {
  return data<{ user_id: string }>(
    await api(principal, 'GET', '/me/organization-memberships'),
    200,
    'getOrganizationMemberships',
  ).user_id;
}

/** Writes an unresolved send of person A for `subject` into the device store, as A's own build kept it. */
async function seedAsA(
  page: Page,
  key: string,
  entry: Readonly<Record<string, unknown>>,
): Promise<void> {
  await page.evaluate(
    ([k, e]) => {
      localStorage.setItem(
        k,
        JSON.stringify({
          version: 1,
          intents: [
            {
              idempotencyKey: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
              correlationId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
              createdAt: Date.now() - 60_000,
              ...e,
            },
          ],
        }),
      );
    },
    [key, entry] as const,
  );
}

async function goOffline(context: BrowserContext, page: Page): Promise<void> {
  await context.setOffline(true);
  await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
}

test.describe
  .serial('FIX-TECH-OWNER-BIND: a handed-over phone shows and sends nothing of the first person', () => {
  test.setTimeout(120_000);

  test.beforeAll(async () => {
    await activateFulfillmentPolicies();
    await activateSchedulingFixture();
  });

  test.afterAll(async () => {
    await retireSchedulingFixture();
  });

  test("offer: A's unanswered acceptance is emptied at A's sign-out; after reconnecting, B signed in on the device is shown and sends nothing of it", async ({
    page,
    context,
  }) => {
    const world = await seedOffers(2);
    const [mine, theirs] = world.offers;
    if (mine === undefined || theirs === undefined) throw new Error('two offers were not seeded');
    await signIn(page, mine.technician.token);
    const sent = posts(page);
    // A's acceptance never reaches the server: the send is unresolved and kept for A's check
    const acceptOf = (offerId: string) =>
      `${API_ORIGIN}/api/v1/technician/job-offers/${offerId}/accept`;
    await page.route(acceptOf(mine.offerId), (route) =>
      route.request().method() === 'POST' ? route.abort('failed') : route.continue(),
    );
    await page.goto(`/offers/${mine.offerId}`);
    await page.getByTestId('accept').click();
    await expect(page.locator('[data-state="unconfirmed"]')).toContainText('not final');
    const kept = (await storedNow(page, OFFER_INTENTS_KEY)) as {
      ownerId: string;
      idempotencyKey: string;
    }[];
    expect(kept).toHaveLength(1);
    expect(kept[0]?.ownerId).toBe(await userIdOf(mine.technician));
    const aKey = kept[0]?.idempotencyKey;
    await page.unroute(acceptOf(mine.offerId));
    const before = sent.length;

    // the phone goes offline, A signs out: the device keeps nothing of the acceptance
    await signOutOfflineThenReconnect(context, page, `/offers/${mine.offerId}`);
    expect(await storedNow(page, OFFER_INTENTS_KEY)).toBeNull();

    // reconnected, B signs in on the same device and opens A's offer, then B's own
    await signIn(page, theirs.technician.token);
    await page.goto(`/offers/${mine.offerId}`);
    await expect(page.locator('[data-state="forbidden"]')).toBeVisible();
    await expect(page.locator('[data-state="unconfirmed"]')).toHaveCount(0);
    await page.goto(`/offers/${theirs.offerId}`);
    await expect(page.getByTestId('accept')).toBeVisible();
    await expect(page.locator('[data-state="unconfirmed"]')).toHaveCount(0);
    await page.waitForTimeout(1_500); // a send on reconnecting or on opening would have gone out by now
    expect(sent.slice(before)).toEqual([]);
    expect(await storedNow(page, OFFER_INTENTS_KEY)).toBeNull();
    // the real server holds nothing of A's acceptance
    const rows = await fulfillmentRows(world.requestId);
    expect(rows.assignments).toBe(0);
    expect(rows.offers.map((o) => o.state)).toEqual(['OFFERED', 'OFFERED']);
    expect(aKey).toMatch(/^[0-9a-f-]{36}$/);
  });

  test("offer: A's response left on the device without a sign-out, for an offer B can read, is never shown to B, never sent by B's tap, and is deleted", async ({
    page,
  }) => {
    const world = await seedOffers(2);
    const [first, second] = world.offers;
    if (first === undefined || second === undefined) throw new Error('two offers were not seeded');
    const personA = await userIdOf(first.technician);
    await signIn(page, second.technician.token);
    const sent = posts(page);
    // A's accept, kept under A's name, for the offer B is now shown (the shape a reassignment leaves)
    await seedAsA(page, OFFER_INTENTS_KEY, {
      offerId: second.offerId,
      ownerId: personA,
      action: 'accept',
    });
    await page.goto(`/offers/${second.offerId}`);
    await expect(page.getByTestId('accept')).toBeVisible();
    await expect(page.locator('[data-state="unconfirmed"]')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Check with Fixora' })).toHaveCount(0);
    await page.waitForTimeout(1_000);
    expect(sent).toEqual([]);
    // A's entry is gone from the device
    expect(await storedNow(page, OFFER_INTENTS_KEY)).toEqual([]);
    // B's own acceptance is ONE request with a NEW key, never A's
    await page.getByTestId('accept').click();
    await expect(page.locator('[data-state="accepted"]')).toContainText('Fixora confirmed it');
    expect(sent).toHaveLength(1);
    expect(sent[0]?.key).not.toBe(A_KEY);
    expect((await fulfillmentRows(world.requestId)).assignments).toBe(1);
  });

  test("offer: A's old tab stays open while B signs in in another: A's button there leaves B's unanswered acceptance, and B's check sends the same key", async ({
    page,
    context,
  }) => {
    const world = await seedOffers(2);
    const [mine, theirs] = world.offers;
    if (mine === undefined || theirs === undefined) throw new Error('two offers were not seeded');
    await signIn(page, mine.technician.token);
    await page.goto(`/offers/${mine.offerId}`);
    await expect(page.getByTestId('accept')).toBeVisible();
    // no acceptance reaches the server for now, from either tab
    const accepts = /\/technician\/job-offers\/[^/]+\/accept$/;
    await context.route(accepts, (route) =>
      route.request().method() === 'POST' ? route.abort('failed') : route.continue(),
    );
    // another tab of the same browser: B signs in and accepts, with no answer
    const other = await context.newPage();
    await signIn(other, theirs.technician.token);
    const sent = posts(other);
    await other.goto(`/offers/${theirs.offerId}`);
    await other.getByTestId('accept').click();
    await expect(other.locator('[data-state="unconfirmed"]')).toContainText('not final');
    const key = sent[0]?.key;
    // the old tab: A's button keeps A's own send beside it
    await page.getByTestId('accept').click();
    await expect(page.locator('[data-state="unconfirmed"]')).toContainText('not final');
    const kept = (await storedNow(other, OFFER_INTENTS_KEY)) as {
      ownerId: string;
      idempotencyKey: string;
    }[];
    expect(kept.map((entry) => entry.ownerId).sort()).toEqual(
      [await userIdOf(mine.technician), await userIdOf(theirs.technician)].sort(),
    );
    // B's check is the same send, and Fixora takes it
    await context.unroute(accepts);
    await other.getByRole('button', { name: 'Check with Fixora' }).click();
    await expect(other.locator('[data-state="accepted"]')).toContainText('Fixora confirmed it');
    expect(key).toBeDefined();
    expect(new Set(sent.map((post) => post.key))).toEqual(new Set([key]));
    await other.close();
  });

  test("appointment: A's unanswered en-route tap is emptied at A's sign-out; B's appointment then shows and sends nothing of A's, and an entry A left for it is deleted", async ({
    page,
    context,
  }) => {
    const visitA = await seedVisit();
    const visitB = await seedVisit();
    await signIn(page, visitA.technician.token);
    const sent = posts(page);
    const enRouteOf = (id: string) => `${API_ORIGIN}/api/v1/technician/appointments/${id}/en-route`;
    await page.route(enRouteOf(visitA.appointmentId), (route) =>
      route.request().method() === 'POST' ? route.abort('failed') : route.continue(),
    );
    await page.goto(`/schedule/${visitA.appointmentId}`);
    await page.getByTestId('en-route').click();
    await expect(page.locator('[data-state="unconfirmed"]')).toBeVisible();
    const kept = (await storedNow(page, ACTION_INTENTS_KEY)) as { ownerId: string }[];
    expect(kept).toHaveLength(1);
    const personA = await userIdOf(visitA.technician);
    expect(kept[0]?.ownerId).toBe(personA);
    await page.unroute(enRouteOf(visitA.appointmentId));
    const before = sent.length;

    await signOutOfflineThenReconnect(context, page, `/schedule/${visitA.appointmentId}`);
    expect(await storedNow(page, ACTION_INTENTS_KEY)).toBeNull();

    // B signs in; an en-route tap of A's is on the device for B's appointment (left without a sign-out)
    await signIn(page, visitB.technician.token);
    await seedAsA(page, ACTION_INTENTS_KEY, {
      subjectId: visitB.appointmentId,
      ownerId: personA,
      action: 'en_route',
      payload: {},
    });
    await page.goto(`/schedule/${visitB.appointmentId}`);
    await expect(page.getByTestId('en-route')).toBeVisible();
    await expect(page.locator('[data-state="unconfirmed"]')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Check with Fixora' })).toHaveCount(0);
    await page.waitForTimeout(1_500);
    expect(sent.slice(before)).toEqual([]);
    expect(await storedNow(page, ACTION_INTENTS_KEY)).toEqual([]);
    const stateOf = async (principal: TestPrincipal, id: string): Promise<string> =>
      data<{ state: string }>(
        await api(principal, 'GET', `/technician/appointments/${id}`),
        200,
        'getTechnicianAppointment',
      ).state;
    expect(await stateOf(visitA.technician, visitA.appointmentId)).toBe('CONFIRMED');
    expect(await stateOf(visitB.technician, visitB.appointmentId)).toBe('CONFIRMED');
    // B's own tap: ONE request with a NEW key, on B's appointment
    await page.getByTestId('en-route').click();
    await expect(page.locator('[data-state="en_route"]')).toContainText('Fixora confirmed it');
    expect(sent.slice(before)).toEqual([
      expect.objectContaining({
        path: `/technician/appointments/${visitB.appointmentId}/en-route`,
      }),
    ]);
    expect(sent.slice(before)[0]?.key).not.toBe(A_KEY);
    expect(await stateOf(visitA.technician, visitA.appointmentId)).toBe('CONFIRMED');
  });
});
