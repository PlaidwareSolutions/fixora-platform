import type { BrowserContext, Page } from '@playwright/test';

import {
  API_ORIGIN,
  FIXTURE_SESSION_KEY,
  TECHNICIAN_WEB_ORIGIN,
  activateFulfillmentPolicies,
  activateSchedulingFixture,
  api,
  data,
  expect,
  retireSchedulingFixture,
  seedVisit,
  test,
} from '../harness/index.js';
import type { SeededVisit } from '../harness/index.js';

/**
 * FIX-TECH-018 against the REAL E2E composition (no `page.route`, no stub of the API origin): with
 * OD-W4-05 and OD-W4-06 open (option A of each), "I'm on my way" and "I've arrived" work with the
 * browser's geolocation permission NOT granted (the headless browser denies it), GRANTED with a
 * position set, and granted then REVOKED between the taps. In every case the app calls no
 * geolocation or Permissions API (so no prompt can be raised), sends no coordinates or estimate in
 * any request, never calls the location route, and the real server moves the appointment on. The
 * visit is seeded as in `tech-016-appointment-taps.spec.ts` (`seedVisit`).
 */

interface Sent {
  readonly method: string;
  readonly url: string;
  readonly body: string | null;
}

/** Every request the page made (any origin), with its body. */
function requests(page: Page): Sent[] {
  const seen: Sent[] = [];
  page.on('request', (request) => {
    seen.push({ method: request.method(), url: request.url(), body: request.postData() });
  });
  return seen;
}

/** A key that names a position or an estimate (mirrors `location-eta.test-support.ts`). */
const LOCATION_KEY =
  /^(lat|lng|lon|long|latitude|longitude|coords?|coordinates?|position|location|geo|geolocation|accuracy|altitude|heading|speed|eta|eta_\w+|\w+_eta|estimated_arrival\w*|arrival_estimate\w*)$/i;
function carriesLocation(value: unknown, depth = 0): boolean {
  if (value === null || typeof value !== 'object') return false;
  if (depth > 8) return true;
  if (Array.isArray(value)) return value.some((item) => carriesLocation(item, depth + 1));
  return Object.keys(value).some(
    (key) =>
      LOCATION_KEY.test(key) || carriesLocation((value as Record<string, unknown>)[key], depth + 1),
  );
}

/**
 * Counts every use of the geolocation and Permissions APIs by the page, across navigations (the
 * count lives in the test, reached through an exposed binding). The originals stay reachable for
 * the test's own probe only, under a name the app never uses.
 */
async function watchLocationApis(page: Page): Promise<string[]> {
  const uses: string[] = [];
  await page.exposeFunction('__fixoraLocationUse', (what: string) => {
    uses.push(what);
  });
  await page.addInitScript(() => {
    const w = window as unknown as {
      __fixoraLocationUse: (what: string) => void;
      __fixoraProbe: { getCurrentPosition?: Geolocation['getCurrentPosition'] };
    };
    w.__fixoraProbe = {};
    const geo = navigator.geolocation as Geolocation | undefined;
    if (geo !== undefined) {
      w.__fixoraProbe.getCurrentPosition = geo.getCurrentPosition.bind(geo);
      for (const name of ['getCurrentPosition', 'watchPosition', 'clearWatch'] as const) {
        const original = (geo[name] as (...a: unknown[]) => unknown).bind(geo);
        (geo as unknown as Record<string, unknown>)[name] = (...args: unknown[]) => {
          w.__fixoraLocationUse(`geolocation.${name}`);
          return original(...args);
        };
      }
    }
    const permissions = navigator.permissions as Permissions | undefined;
    if (permissions !== undefined) {
      const query = permissions.query.bind(permissions);
      permissions.query = (descriptor: PermissionDescriptor) => {
        w.__fixoraLocationUse(`permissions.query:${descriptor.name}`);
        return query(descriptor);
      };
    }
  });
  return uses;
}

/** The test's own probe (not the app): what a position request on this page answers. */
async function probePosition(page: Page): Promise<string> {
  return page.evaluate(
    () =>
      new Promise<string>((done) => {
        const probe = (
          window as unknown as {
            __fixoraProbe: { getCurrentPosition?: Geolocation['getCurrentPosition'] };
          }
        ).__fixoraProbe.getCurrentPosition;
        if (probe === undefined) {
          done('no-api');
          return;
        }
        probe(
          () => {
            done('position');
          },
          (error) => {
            done(`error:${String(error.code)}`);
          },
          { timeout: 3_000 },
        );
      }),
  );
}

async function signIn(page: Page, token: string): Promise<void> {
  await page.goto('/health');
  await page.evaluate(
    ([key, value]) => {
      sessionStorage.setItem(key, value);
    },
    [FIXTURE_SESSION_KEY, token] as const,
  );
}

async function serverState(visit: SeededVisit): Promise<string> {
  return data<{ state: string }>(
    await api(visit.technician, 'GET', `/technician/appointments/${visit.appointmentId}`),
    200,
    'getTechnicianAppointment',
  ).state;
}

type Permission = 'not granted' | 'granted' | 'granted, then revoked';

async function setPermission(context: BrowserContext, permission: Permission): Promise<void> {
  await context.clearPermissions();
  if (permission !== 'not granted') {
    await context.grantPermissions(['geolocation'], { origin: TECHNICIAN_WEB_ORIGIN });
    await context.setGeolocation({ latitude: 29.6, longitude: -95.7, accuracy: 10 });
  }
}

/** No request carries a position or an estimate, in its body or its query, and none is a location route. */
function expectNoLocationSent(sent: readonly Sent[]): void {
  for (const request of sent) {
    const url = new URL(request.url);
    expect(url.pathname, request.url).not.toMatch(/location|eta\b|position/i);
    for (const key of url.searchParams.keys())
      expect(LOCATION_KEY.test(key), request.url).toBe(false);
    if (request.body !== null && request.body !== '') {
      let parsed: unknown;
      try {
        parsed = JSON.parse(request.body);
      } catch {
        parsed = undefined;
      }
      expect(carriesLocation(parsed), `${request.method} ${request.url}`).toBe(false);
      expect(request.body, request.url).not.toMatch(/latitude|longitude|29\.6|-95\.7/);
    }
  }
}

test.describe.serial('FIX-TECH-018: no location and no arrival estimate on the real server', () => {
  test.setTimeout(120_000);

  test.beforeAll(async () => {
    await activateFulfillmentPolicies();
    await activateSchedulingFixture();
  });

  test.afterAll(async () => {
    await retireSchedulingFixture();
  });

  for (const permission of ['not granted', 'granted', 'granted, then revoked'] as const) {
    test(`geolocation ${permission}: both taps are confirmed by the server; no location API is used, no prompt, nothing of a position is sent`, async ({
      page,
      context,
      checkAccessibility,
    }) => {
      await setPermission(context, permission);
      const uses = await watchLocationApis(page);
      const visit = await seedVisit();
      await signIn(page, visit.technician.token);
      const sent = requests(page);
      await page.goto(`/schedule/${visit.appointmentId}`);
      await expect(page.getByTestId('appointment-state')).toHaveText('Confirmed.');

      // whatever the browser allows, the response header denies location to this page
      // (Permissions-Policy geolocation=()): the test's own probe is refused (1, PERMISSION_DENIED)
      expect(await probePosition(page)).toBe('error:1');

      // the screen offers no estimate and asks for nothing
      const screen = page.locator('main');
      await expect(screen).not.toContainText(
        /arrival estimate|\bETA\b|estimated|tracking|share your location/i,
      );
      await expect(page.locator('main input, main select, main textarea')).toHaveCount(0);

      for (const [tap, settled, after] of [
        ['en-route', 'en_route', 'EN_ROUTE'],
        ['arrived', 'arrived', 'ARRIVED'],
      ] as const) {
        if (tap === 'arrived' && permission === 'granted, then revoked') {
          await context.clearPermissions();
        }
        const before = sent.length;
        await page.getByTestId(tap).click();
        await expect(page.locator(`[data-state="${settled}"]`)).toContainText(
          'Fixora confirmed it',
        );
        const posts = sent
          .slice(before)
          .filter((r) => r.method === 'POST' && r.url.startsWith(`${API_ORIGIN}/api/`));
        expect(posts.map((r) => new URL(r.url).pathname)).toEqual([
          `/api/v1/technician/appointments/${visit.appointmentId}/${tap}`,
        ]);
        expect(posts[0]?.body).toBe('{}');
        expect(await serverState(visit)).toBe(after);
      }
      await expect(page.getByTestId('no-actions')).toBeVisible();
      await checkAccessibility();

      // a moment for any late reader (a watch started on the tap would have reported by now)
      await page.waitForTimeout(1_000);
      expect(uses).toEqual([]);
      expectNoLocationSent(sent);
      expect(
        sent.filter((r) => r.method !== 'GET' && r.method !== 'OPTIONS' && r.method !== 'HEAD'),
      ).toHaveLength(2);
    });
  }
});
