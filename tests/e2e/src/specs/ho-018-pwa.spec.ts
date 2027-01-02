import type { BrowserContext, Page, Response } from '@playwright/test';

import {
  API_ORIGIN,
  STORAGE_ORIGIN,
  WEB_ORIGIN,
  api,
  createHouseholdFor,
  createPropertyFor,
  ensureFixtureZone,
  expect,
  test,
} from '../harness/index.js';
import { film } from '../harness/film.js';
import type { TestPrincipal } from '../harness/index.js';
import { switchableApp } from '../harness/switchable-worker.js';

/**
 * FIX-HO-018: the homeowner app's manifest, service worker, update flow and install offer, in the
 * `pwa` project (service workers allowed).
 */

const INSTALL_FLAGS = 'fixora.homeowner.pwa';

test.beforeAll(async () => {
  await ensureFixtureZone();
});

/** Notes on the page when the app has registered its worker. */
async function noteRegistration(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const container = ServiceWorkerContainer.prototype;
    const register = Reflect.get(container, 'register');
    container.register = async function (this: ServiceWorkerContainer, ...args) {
      const registration = await register.apply(this, args);
      document.documentElement.dataset.e2eRegistered = 'yes';
      return registration;
    };
  });
}

const noted = (page: Page) =>
  page.evaluate(() => document.documentElement.dataset.e2eRegistered === 'yes');

/**
 * Loads a page, waits for the worker, and loads again so the page is controlled. The app registers
 * its worker on every load, some time after the page is controlled: that is waited for too, so a test
 * that registers another script never runs into it (G-HO-018-FLAKE-3).
 */
async function controlled(page: Page, path = '/'): Promise<void> {
  await noteRegistration(page);
  await page.goto(path);
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.reload();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          navigator.serviceWorker.controller !== null &&
          document.documentElement.dataset.e2eRegistered === 'yes',
      ),
    )
    .toBe(true);
}

/** Every request URL held in any cache of this origin. */
async function cachedUrls(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const urls: string[] = [];
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      for (const request of await cache.keys()) urls.push(request.url);
    }
    return urls;
  });
}

/** Records every API and storage response, and those a worker answered. */
function crossOriginResponses(page: Page) {
  const seen: string[] = [];
  const fromWorker: string[] = [];
  page.on('response', (response: Response) => {
    const url = response.url();
    if (url.startsWith(API_ORIGIN) || url.startsWith(STORAGE_ORIGIN)) {
      seen.push(`${response.request().method()} ${url}`);
      if (response.fromServiceWorker()) fromWorker.push(url);
    }
  });
  return { seen, fromWorker };
}

/**
 * A new build arrives: a second worker is installed beside the active one and left waiting, as after
 * a deploy. Playwright cannot rewrite the worker script the browser fetches for its update check, so
 * the new worker is registered under the same script with a query (a different script URL is an
 * update to the browser even with the same bytes); that each build serves different bytes, and a
 * restart the same bytes, is unit tested (T-SW-1, T-SW-1b).
 */
async function deployNextBuild(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await navigator.serviceWorker.register('/sw.js?e2e-next-build=1', {
      scope: '/',
      updateViaCache: 'none',
    });
  });
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const registration = await navigator.serviceWorker.getRegistration();
        return registration?.waiting?.state ?? 'none';
      }),
    )
    .toBe('installed');
}

const registered = (page: Page) =>
  page.evaluate(async () => (await navigator.serviceWorker.getRegistration()) !== undefined);

/**
 * Stands for the deploy with SERVICE_WORKER_ENABLED = false: the same script, switched off, and
 * registered from the test, not from the app's page code.
 */
async function switchOff(
  page: Page,
  context: BrowserContext,
  meanwhile: () => Promise<void> = () => Promise.resolve(),
): Promise<void> {
  // a build file still on its way would be put into the cache again by the old worker
  await page.waitForLoadState('networkidle');
  let served = false;
  await context.route('**/sw.js?ops-off=1', async (route) => {
    const response = await route.fetch();
    const body = (await response.text()).replace('var ENABLED = true;', 'var ENABLED = false;');
    served = body.includes('var ENABLED = false;');
    await route.fulfill({ response, body });
  });
  await meanwhile();
  await page.evaluate(async () => {
    await navigator.serviceWorker.register('/sw.js?ops-off=1', {
      scope: '/',
      updateViaCache: 'none',
    });
  });
  expect(served).toBe(true);
}

/** The page sends a request about every third of a millisecond until the next worker has installed. */
const keepAsking = (page: Page) =>
  page.evaluate(() => {
    const { port1, port2 } = new MessageChannel();
    let next = 0;
    let until = Infinity;
    void navigator.serviceWorker.getRegistration().then((registration) => {
      registration?.addEventListener('updatefound', () => {
        // the old worker is stopped a few milliseconds after this
        until = performance.now() + 150;
      });
    });
    port1.onmessage = () => {
      const now = performance.now();
      if (now >= next) {
        next = now + 0.3;
        // only the event at the worker matters: the request itself is dropped at once
        const dropped = new AbortController();
        void fetch('/version', { signal: dropped.signal }).catch(() => undefined);
        setTimeout(() => {
          dropped.abort();
        }, 5);
      }
      if (now < until) port2.postMessage(0);
    };
    port2.postMessage(0);
  });

const marker = (page: Page) =>
  page.evaluate(() => (window as unknown as { marker?: string }).marker ?? 'reloaded');
const setMarker = (page: Page, value: string) =>
  page.evaluate((v) => {
    (window as unknown as { marker: string }).marker = v;
  }, value);

/** Keeps the waiting worker from ever taking over, so the "applying" state stays on screen. */
const blockTakeover = (page: Page) =>
  page.evaluate(() => {
    ServiceWorker.prototype.postMessage = () => undefined;
  });

/** The next load of `/support` is never answered; later ones are. */
async function hangFirstReload(page: Page): Promise<{ asked: number }> {
  // Playwright cannot hold a request the worker makes, so this tab's loads go past the worker
  const session = await page.context().newCDPSession(page);
  await session.send('Network.enable');
  await session.send('Network.setBypassServiceWorker', { bypass: true });
  const loads = { asked: 0 };
  await page.route(/\/support$/, async (route) => {
    loads.asked += 1;
    if (loads.asked > 1) await route.continue();
  });
  return loads;
}

const updateNotice = (page: Page) => page.locator('[data-pwa="update"]');

/** A case ready for capture: consent granted and the people question confirmed through the API. */
async function readyCase(principal: TestPrincipal): Promise<string> {
  const householdId = await createHouseholdFor(principal);
  const propertyId = await createPropertyFor(principal, householdId);
  const made = await api<{ diagnostic_case_id: string; version: number }>(
    principal,
    'POST',
    '/diagnostics',
    { property_id: propertyId },
  );
  const caseId = made.body.data?.diagnostic_case_id ?? '';
  await api(principal, 'POST', '/me/consents/media_capture/grant', {});
  const current = await api<{ version: number }>(principal, 'GET', `/diagnostics/${caseId}`);
  const confirmed = await api(principal, 'POST', `/diagnostics/${caseId}/intake-answers`, {
    expected_version: current.body.data?.version,
    question_key: 'people_in_frame_agreed',
    answer: true,
  });
  if (confirmed.status !== 200) throw new Error(`confirm answered ${String(confirmed.status)}`);
  return caseId;
}

/** A stand-in for Chromium's `beforeinstallprompt`, whose prompt resolves with the given outcome. */
async function offerBrowserPrompt(page: Page, outcome: 'accepted' | 'dismissed'): Promise<void> {
  await page.evaluate((choice) => {
    const event = new Event('beforeinstallprompt', { cancelable: true });
    Object.assign(event, {
      prompt: () => {
        (window as unknown as { prompted: boolean }).prompted = true;
        return Promise.resolve();
      },
      userChoice: Promise.resolve({ outcome: choice }),
    });
    window.dispatchEvent(event);
  }, outcome);
}

const seedFirstTask = (page: Page) =>
  page.evaluate((key) => {
    localStorage.setItem(key, JSON.stringify({ v: 1, firstTask: true, dismissed: false }));
  }, INSTALL_FLAGS);

test.describe('manifest and build identity (AC-1)', () => {
  test('the manifest is linked, valid and its icons are served', async ({ page, request }) => {
    await page.goto('/');
    const href = await page.locator('link[rel="manifest"]').getAttribute('href');
    expect(href).toBe('/manifest.webmanifest');
    await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute(
      'href',
      '/icons/apple-touch-icon.png',
    );
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#086450');
    const manifest = await request.get('/manifest.webmanifest');
    expect(manifest.ok()).toBe(true);
    const body = (await manifest.json()) as {
      name: string;
      display: string;
      start_url: string;
      icons: { src: string; sizes: string }[];
    };
    expect(body).toMatchObject({ name: 'Fixora', display: 'standalone', start_url: '/' });
    for (const icon of body.icons) {
      const answer = await request.get(icon.src);
      expect(answer.status(), icon.src).toBe(200);
      expect(answer.headers()['content-type'], icon.src).toBe('image/png');
    }
  });

  test('the worker is served never cached, naming only its build, the same build /version names', async ({
    request,
  }) => {
    const worker = await request.get('/sw.js');
    expect(worker.status()).toBe(200);
    expect(worker.headers()['cache-control']).toContain('no-store');
    expect(worker.headers()['content-type']).toMatch(/^text\/javascript/);
    expect(worker.headers()['content-security-policy']).toContain("connect-src 'self'");
    const version = await request.get('/version');
    expect(version.headers()['cache-control']).toContain('no-store');
    const identity = (await version.json()) as Record<string, string>;
    expect(Object.keys(identity).sort()).toEqual([
      'app_name',
      'app_version',
      'build_id',
      'deployed_at',
      'supported_api_contract_range',
    ]);
    expect(identity).toMatchObject({
      app_name: 'homeowner-web',
      app_version: 'e2e',
      supported_api_contract_range: '>=1.0.0 <2.0.0',
    });
    // m4: the derived build id always starts with a letter, as the API's header grammar requires
    expect(identity.build_id).toMatch(/^b[A-Za-z0-9_-]+$/);
    const script = await worker.text();
    expect(script).toContain(`"build_id":"${String(identity.build_id)}"`);
    // M1, m3: nothing that moves on a restart is in the worker
    expect(script).not.toContain('deployed_at');
    expect(await (await request.get('/sw.js')).text()).toBe(script);
  });

  test('the support page shows the build identity', async ({ page, checkAccessibility }) => {
    await page.goto('/support');
    await expect(page.getByRole('heading', { name: 'About this app' })).toBeVisible();
    await expect(page.getByText('>=1.0.0 <2.0.0')).toBeHidden();
    await checkAccessibility();
    await page.getByText('Details for support').click();
    await expect(page.getByText('>=1.0.0 <2.0.0')).toBeVisible();
    await checkAccessibility();
  });
});

test.describe('the service worker', () => {
  test('registers for the whole origin and controls the next load', async ({ page }) => {
    await controlled(page);
    const scope = await page.evaluate(
      async () => (await navigator.serviceWorker.getRegistration())?.scope,
    );
    expect(scope).toBe(`${new URL(page.url()).origin}/`);
  });

  test('never handles an API or upload request and caches only build files, signed in and after sign-out (AC-3)', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    await controlled(page, '/home');
    const responses = crossOriginResponses(page);
    await page.goto('/home');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    // an upload-shaped request to the storage origin, as the capture flow sends one
    await page.evaluate(async (storage) => {
      await fetch(`${storage}/e2e-bucket/ho-018-probe`, { method: 'PUT', body: 'x' }).catch(
        () => undefined,
      );
    }, STORAGE_ORIGIN);
    await page.goto('/property');
    await expect.poll(() => responses.seen.length).toBeGreaterThan(0);
    expect(responses.fromWorker).toEqual([]);

    const signedIn = await cachedUrls(page);
    expect(signedIn.length).toBeGreaterThan(0);
    for (const url of signedIn) expect(new URL(url).pathname, url).toMatch(/^\/_next\/static\//);

    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/\/$/);
    for (const url of await cachedUrls(page)) {
      expect(new URL(url).pathname, url).toMatch(/^\/_next\/static\//);
    }
  });

  test('a failed navigation shows the offline page', async ({ page, context }) => {
    await controlled(page);
    await context.setOffline(true);
    try {
      await page.goto('/support').catch(() => undefined);
      await expect(page.getByRole('heading', { name: 'You are offline' })).toBeVisible();
      expect(await page.locator('script').count()).toBe(0);
    } finally {
      await context.setOffline(false);
    }
  });

  test('switched off (the ops fallback): the disabled worker replaces the active one at once, deletes the caches and unregisters, with no page script involved (review M2)', async ({
    page,
    context,
  }) => {
    await controlled(page, '/support');
    expect((await cachedUrls(page)).length).toBeGreaterThan(0);
    await switchOff(page, context);
    await expect.poll(() => registered(page)).toBe(false);
    await expect.poll(() => cachedUrls(page)).toEqual([]);
  });

  // G-HO-018-FLAKE-3: a request of an open page in the moment the browser stops the old worker
  // starts that worker again, and the takeover then waits until it has been idle for 30 seconds
  test('switched off while an open page keeps asking: the registration and the caches still go at once, and the next load has no worker', async ({
    page,
    context,
  }) => {
    await controlled(page, '/support');
    expect((await cachedUrls(page)).length).toBeGreaterThan(0);
    await switchOff(page, context, () => keepAsking(page));
    await expect.poll(() => registered(page)).toBe(false);
    await expect.poll(() => cachedUrls(page)).toEqual([]);
    await page.reload();
    expect(await page.evaluate(() => navigator.serviceWorker.controller === null)).toBe(true);
  });

  test('switched on again while a page from before is still open: the next loads answer, and the new build is offered and applied', async ({
    page,
    context,
  }) => {
    const app = await switchableApp(WEB_ORIGIN);
    try {
      await controlled(page, `${app.origin}/`);
      await page.waitForLoadState('networkidle');
      await keepAsking(page);
      app.serve(false);
      // the browser's own check, as on a return to the tab
      await page.evaluate(async () => {
        await (await navigator.serviceWorker.getRegistration())?.update();
      });
      await expect.poll(() => registered(page)).toBe(false);

      app.serve(true);
      const other = await context.newPage();
      await noteRegistration(other);
      for (const path of ['/', '/', '/support', '/']) {
        await other.goto(`${app.origin}${path}`, { timeout: 15_000 });
        await expect.poll(() => noted(other)).toBe(true);
        await other.waitForTimeout(500);
      }
      await expect(updateNotice(other)).toHaveAttribute('data-pwa-state', 'ready');
      await Promise.all([
        other.waitForEvent('load'),
        other.getByRole('button', { name: 'Update now' }).click(),
      ]);
      await other.goto(`${app.origin}/support`, { timeout: 15_000 });
      await expect.poll(() => cachedUrls(other)).not.toEqual([]);
      expect(await registered(other)).toBe(true);
      await expect(updateNotice(other)).toHaveAttribute('data-pwa-state', 'none');
    } finally {
      await app.close();
    }
  });
});

test.describe('a real journey with the worker in control (review m8, m9)', () => {
  test('sign in, move between pages client-side, capture and upload with a signed link, send: nothing is answered by the worker, and the real first task brings the install offer', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    const principal = await signInAs('homeowner');
    const caseId = await readyCase(principal);
    await controlled(page, '/support');
    const responses = crossOriginResponses(page);
    const framework: { url: string; fromWorker: boolean }[] = [];
    page.on('response', (response) => {
      if (response.url().includes('_rsc=')) {
        framework.push({ url: response.url(), fromWorker: response.fromServiceWorker() });
      }
    });

    // client-side navigation: the framework's data requests pass the worker untouched
    await page.getByRole('link', { name: 'Property' }).click();
    await expect(page).toHaveURL(/\/property$/);
    await page.getByRole('link', { name: 'Diagnose' }).click();
    await expect(page).toHaveURL(/\/diagnose$/);
    await expect.poll(() => framework.length).toBeGreaterThan(0);
    expect(framework.filter((entry) => entry.fromWorker)).toEqual([]);

    // the capture flow, as FIX-HO-005's file path: a signed upload straight to the storage origin
    await page.goto(`/diagnose/capture?case=${caseId}`);
    await expect(page.getByRole('heading', { name: 'Add photos or video' })).toBeVisible();
    await page.getByLabel('Choose photos or video').setInputFiles({
      name: 'clip.webm',
      mimeType: 'video/webm',
      buffer: film(),
    });
    await page.getByRole('button', { name: 'Upload now' }).click();
    await expect(page.getByTestId('asset-state').filter({ hasText: 'Received' })).toHaveCount(1);
    await page.getByRole('button', { name: 'Send my case' }).click();
    await expect(page.getByTestId('capture-sent')).toBeVisible();

    expect(responses.seen.some((entry) => entry.startsWith(`PUT ${STORAGE_ORIGIN}`))).toBe(true);
    expect(responses.seen.some((entry) => entry.includes('/submit'))).toBe(true);
    expect(responses.fromWorker).toEqual([]);
    expect(await page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true);

    // m8: that send was a real first task; on the next calm page the install is offered
    expect(
      JSON.parse((await page.evaluate((key) => localStorage.getItem(key), INSTALL_FLAGS)) ?? '{}'),
    ).toMatchObject({ v: 1, firstTask: true });
    await page.getByRole('link', { name: 'See progress' }).click();
    await expect(page).toHaveURL(/\/diagnose\/status/);
    await offerBrowserPrompt(page, 'accepted');
    await expect(page.locator('[data-pwa="install"]')).toHaveAttribute('data-pwa-state', 'prompt');
    await checkAccessibility();
  });
});

test.describe('the update flow (AC-2)', () => {
  test('a new build is not offered and the page does not reload during capture; it is offered after, and applied only on "Update now"', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    await controlled(page, '/support');
    await page.goto(`/diagnose/capture?case=${crypto.randomUUID()}`);
    await setMarker(page, 'same page');
    await deployNextBuild(page);
    // a new build waits while the capture page stays as it is: no notice, no reload
    await page.waitForTimeout(1_500);
    await expect(updateNotice(page)).toHaveAttribute('data-pwa-state', 'none');
    expect(await marker(page)).toBe('same page');
    expect(new URL(page.url()).pathname).toBe('/diagnose/capture');

    // leaving the critical workflow: the update is offered, and still nothing reloads by itself
    await page.goto('/support');
    await expect(updateNotice(page)).toHaveAttribute('data-pwa-state', 'ready');
    await expect(
      page
        .locator('#pwa-update-status')
        .getByRole('heading', { name: 'A new version of Fixora is ready' }),
    ).toBeVisible();
    await checkAccessibility();
    await setMarker(page, 'before update');
    await page.waitForTimeout(1_000);
    expect(await marker(page)).toBe('before update');

    // the person's "Update now": the waiting worker takes over and the page reloads once
    await Promise.all([
      page.waitForEvent('load'),
      page.getByRole('button', { name: 'Update now' }).click(),
    ]);
    await expect.poll(() => marker(page)).toBe('reloaded');
    // the waiting build took over: nothing waits any more and the page is controlled
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const registration = await navigator.serviceWorker.getRegistration();
          return registration?.waiting === null && navigator.serviceWorker.controller !== null;
        }),
      )
      .toBe(true);
    await expect(updateNotice(page)).toHaveAttribute('data-pwa-state', 'none');
  });

  test('"Not now" hides the offer for this page', async ({ page }) => {
    await controlled(page, '/support');
    await deployNextBuild(page);
    await page.goto('/support');
    await expect(updateNotice(page)).toHaveAttribute('data-pwa-state', 'ready');
    await page.getByRole('button', { name: 'Not now' }).click();
    await expect(updateNotice(page)).toHaveAttribute('data-pwa-state', 'none');
  });

  test('"applying" keeps focus on its text; moving into a critical page after "Update now" defers the reload until the person leaves it (review m5, m10)', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    await controlled(page, '/support');
    await deployNextBuild(page);
    await page.goto('/support');
    await expect(updateNotice(page)).toHaveAttribute('data-pwa-state', 'ready');
    await blockTakeover(page);
    await setMarker(page, 'kept');
    await page.getByRole('button', { name: 'Update now' }).click();
    await expect(updateNotice(page)).toHaveAttribute('data-pwa-state', 'applying');
    await expect(page.locator('#pwa-update-status')).toBeFocused();
    await checkAccessibility();

    // client-side into a critical page before the new build took over
    await page.getByRole('link', { name: 'Privacy' }).click();
    await expect(page).toHaveURL(/\/account\/privacy$/);
    await expect(updateNotice(page)).toHaveAttribute('data-pwa-state', 'applying_held');
    await checkAccessibility();
    // the 10-second fallback passes: still no reload while the person is on the critical page
    await page.waitForTimeout(11_000);
    expect(await marker(page)).toBe('kept');
    expect(new URL(page.url()).pathname).toBe('/account/privacy');

    // leaving it lets the reload the person asked for happen
    await Promise.all([
      page.waitForEvent('load'),
      page.getByRole('link', { name: 'Support', exact: true }).click(),
    ]);
    await expect.poll(() => marker(page)).toBe('reloaded');
  });

  test('a build applied in another tab is announced here, never reloaded', async ({
    page,
    context,
    checkAccessibility,
  }) => {
    await controlled(page, '/support');
    await deployNextBuild(page);
    const other = await context.newPage();
    await other.goto('/support');
    await expect(updateNotice(other)).toHaveAttribute('data-pwa-state', 'ready');
    await page.goto('/support');
    // this tab watches for a takeover from here on (a load event alone does not say so)
    await expect(updateNotice(page)).toHaveAttribute('data-pwa-state', 'ready');
    await setMarker(page, 'kept');
    await Promise.all([
      other.waitForEvent('load'),
      other.getByRole('button', { name: 'Update now' }).click(),
    ]);
    await expect(updateNotice(page)).toHaveAttribute('data-pwa-state', 'updated_elsewhere');
    await expect(page.getByRole('button', { name: 'Reload now' })).toBeVisible();
    expect(await marker(page)).toBe('kept');
    await checkAccessibility();
  });

  // G-HO-018-FLAKE-2: a request from any open page in the takeover moment stalls the takeover; the
  // bounded wait then reloads, that load hangs on the stopped old worker, and the new worker takes
  // control while it is pending. Both are simulated here (the first reload is never answered and the
  // takeover is a dispatched event), so the cases do not depend on hitting that moment.
  test('a reload that hangs while the new build takes over is replaced, so the page still loads', async ({
    page,
  }) => {
    await controlled(page, '/support');
    await deployNextBuild(page);
    await page.goto('/support');
    await expect(updateNotice(page)).toHaveAttribute('data-pwa-state', 'ready');
    await setMarker(page, 'before update');
    await blockTakeover(page);
    const loads = await hangFirstReload(page);
    // Playwright runs nothing in a tab whose load is pending: the page is told beforehand
    await page.evaluate(() => {
      const takeover = () => navigator.serviceWorker.dispatchEvent(new Event('controllerchange'));
      window.addEventListener('beforeunload', () => setTimeout(takeover, 100), { once: true });
    });
    await Promise.all([
      page.waitForEvent('load'),
      page.getByRole('button', { name: 'Update now' }).click(),
    ]);
    expect(await marker(page)).toBe('reloaded');
    expect(loads.asked).toBe(2);
  });

  test('the replacing reload waits while the person is on a critical page, and happens when they leave it', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    await controlled(page, '/support');
    await deployNextBuild(page);
    await page.goto('/support');
    await expect(updateNotice(page)).toHaveAttribute('data-pwa-state', 'ready');
    await setMarker(page, 'before update');
    await blockTakeover(page);
    await hangFirstReload(page);
    // while the reload hangs: into a critical page, the takeover, a second there, and out again
    await page.evaluate(() => {
      const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
      const state = () =>
        document.querySelector('[data-pwa="update"]')?.getAttribute('data-pwa-state') ?? 'gone';
      const follow = (path: string) =>
        document.querySelector<HTMLAnchorElement>(`a[href="${path}"]`)?.click();
      const steps = async () => {
        // the takeover comes in the very moment the critical page appears (G-HO-018-FLAKE-4)
        const appeared = new Promise<void>((resolve) => {
          new MutationObserver((_, observer) => {
            if (state() !== 'applying_held') return;
            observer.disconnect();
            resolve();
          }).observe(document.body, { attributes: true, childList: true, subtree: true });
        });
        follow('/account/privacy');
        await appeared;
        navigator.serviceWorker.dispatchEvent(new Event('controllerchange'));
        await wait(1_000);
        const kept = (window as unknown as { marker?: string }).marker;
        sessionStorage.setItem('e2e-held', `${location.pathname} ${state()} ${String(kept)}`);
        follow('/support');
      };
      window.addEventListener('beforeunload', () => setTimeout(() => void steps(), 0), {
        once: true,
      });
    });
    await Promise.all([
      page.waitForEvent('load'),
      page.getByRole('button', { name: 'Update now' }).click(),
    ]);
    expect(await page.evaluate(() => sessionStorage.getItem('e2e-held'))).toBe(
      '/account/privacy applying_held before update',
    );
    expect(await marker(page)).toBe('reloaded');
  });
});

test.describe('the install offer (OD-W7-20 option A)', () => {
  test('is not offered at first launch', async ({ page }) => {
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    await offerBrowserPrompt(page, 'accepted');
    await page.waitForTimeout(500);
    await expect(page.locator('[data-pwa="install"]')).toHaveCount(0);
  });

  test('after a first task it is offered on a calm page, never on a critical one, and "Not now" is remembered', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    await page.goto('/support');
    await seedFirstTask(page);
    await page.goto('/onboarding/household');
    await page.waitForLoadState('networkidle');
    await offerBrowserPrompt(page, 'accepted');
    await page.waitForTimeout(500);
    await expect(page.locator('[data-pwa="install"]')).toHaveCount(0);

    await page.goto('/support');
    await page.waitForLoadState('networkidle');
    await offerBrowserPrompt(page, 'accepted');
    await expect(
      page.getByRole('heading', { name: 'Add Fixora to your home screen' }),
    ).toBeVisible();
    await checkAccessibility();
    await page.getByRole('button', { name: 'Not now' }).click();
    await expect(page.locator('[data-pwa="install"]')).toHaveCount(0);
    expect(
      JSON.parse((await page.evaluate((key) => localStorage.getItem(key), INSTALL_FLAGS)) ?? '{}'),
    ).toEqual({ v: 1, firstTask: true, dismissed: true });

    await page.reload();
    await page.waitForLoadState('networkidle');
    await offerBrowserPrompt(page, 'accepted');
    await page.waitForTimeout(500);
    await expect(page.locator('[data-pwa="install"]')).toHaveCount(0);
  });

  test('"Install" opens the browser prompt', async ({ page, signInAs }) => {
    await signInAs('homeowner');
    await page.goto('/support');
    await seedFirstTask(page);
    await page.reload();
    await page.waitForLoadState('networkidle');
    await offerBrowserPrompt(page, 'accepted');
    await page.getByRole('button', { name: 'Install' }).click();
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { prompted?: boolean }).prompted))
      .toBe(true);
    await expect(page.locator('[data-pwa="install"]')).toHaveCount(0);
  });

  test('a sign-out clears the first task: the next person on the device is not offered it (review m11)', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    await page.goto('/support');
    await seedFirstTask(page);
    await page.reload();
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect
      .poll(async (): Promise<unknown> =>
        JSON.parse(
          (await page.evaluate((key) => localStorage.getItem(key), INSTALL_FLAGS)) ?? '{}',
        ),
      )
      .toEqual({ v: 1, firstTask: false, dismissed: false });
  });

  test('an unknown stored record is rejected and removed', async ({ page }) => {
    await page.goto('/');
    await page.evaluate((key) => {
      localStorage.setItem(key, JSON.stringify({ v: 99, firstTask: true, dismissed: false }));
    }, INSTALL_FLAGS);
    await page.reload();
    await expect
      .poll(() => page.evaluate((key) => localStorage.getItem(key), INSTALL_FLAGS))
      .toBeNull();
  });
});

test.describe('the install offer on iPhone', () => {
  test.use({
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  });

  test('gives the Share, Add to Home Screen steps after a first task', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    await page.goto('/support');
    await seedFirstTask(page);
    await page.reload();
    const offer = page.locator('[data-pwa="install"]');
    await expect(offer).toHaveAttribute('data-pwa-state', 'ios_instructions');
    await expect(offer).toContainText('Add to Home Screen');
    await checkAccessibility();
  });
});
