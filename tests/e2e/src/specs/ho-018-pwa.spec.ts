import type { Page } from '@playwright/test';

import { API_ORIGIN, STORAGE_ORIGIN, expect, test } from '../harness/index.js';

/**
 * FIX-HO-018: the homeowner app's manifest, service worker, update flow and install offer, in the
 * `pwa` project (service workers allowed).
 */

const INSTALL_FLAGS = 'fixora.homeowner.pwa';

/** Loads a page, waits for the worker, and loads again so the page is controlled. */
async function controlled(page: Page, path = '/'): Promise<void> {
  await page.goto(path);
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.reload();
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null))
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

/**
 * A new build arrives: a second worker is installed beside the active one and left waiting, as after
 * a deploy. Playwright cannot rewrite the worker script the browser fetches for its update check, so
 * the new worker is registered under the same script with a query (a different script URL is an
 * update to the browser even with the same bytes); that each build serves different bytes is unit
 * tested (T-SW-1).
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

test.describe('manifest and build identity (AC-1)', () => {
  test('the manifest is linked, valid and its icons are served', async ({ page, request }) => {
    await page.goto('/');
    const href = await page.locator('link[rel="manifest"]').getAttribute('href');
    expect(href).toBe('/manifest.webmanifest');
    await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute(
      'href',
      '/icons/apple-touch-icon.png',
    );
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#0b5cad');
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

  test('the worker is served never cached, with its build identity, the same one /version names', async ({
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
    expect(identity.build_id).not.toBe('unknown');
    expect(await worker.text()).toContain(`"build_id":"${String(identity.build_id)}"`);
  });

  test('the support page shows the build identity', async ({ page, checkAccessibility }) => {
    await page.goto('/support');
    await expect(page.getByRole('heading', { name: 'About this app' })).toBeVisible();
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
    const fromWorker: string[] = [];
    const crossOrigin: string[] = [];
    page.on('response', (response) => {
      const url = response.url();
      if (url.startsWith(API_ORIGIN) || url.startsWith(STORAGE_ORIGIN)) {
        crossOrigin.push(url);
        if (response.fromServiceWorker()) fromWorker.push(url);
      }
    });
    await page.goto('/home');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    // an upload-shaped request to the storage origin, as the capture flow sends one
    await page.evaluate(async (storage) => {
      await fetch(`${storage}/e2e-bucket/ho-018-probe`, { method: 'PUT', body: 'x' }).catch(
        () => undefined,
      );
    }, STORAGE_ORIGIN);
    await page.goto('/property');
    await expect.poll(() => crossOrigin.length).toBeGreaterThan(0);
    expect(fromWorker).toEqual([]);

    const signedIn = await cachedUrls(page);
    expect(signedIn.length).toBeGreaterThan(0);
    for (const url of signedIn) expect(new URL(url).pathname, url).toMatch(/^\/_next\/static\//);

    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/\/$/);
    for (const url of await cachedUrls(page)) {
      expect(new URL(url).pathname, url).toMatch(/^\/_next\/static\//);
    }
  });

  test('a failed navigation shows the offline page, and nothing is offered offline', async ({
    page,
    context,
  }) => {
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
    await page.evaluate(() => {
      (window as unknown as { marker: string }).marker = 'same page';
    });
    await deployNextBuild(page);
    // a new build waits while the capture page stays as it is: no notice, no reload
    await page.waitForTimeout(1_500);
    await expect(page.locator('[data-pwa="update"]')).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as { marker?: string }).marker)).toBe(
      'same page',
    );
    expect(new URL(page.url()).pathname).toBe('/diagnose/capture');

    // leaving the critical workflow: the update is offered, and still nothing reloads by itself
    await page.goto('/support');
    const notice = page.locator('[data-pwa="update"]');
    await expect(notice).toHaveAttribute('data-state', 'ready');
    await expect(
      page.getByRole('heading', { name: 'A new version of Fixora is ready' }),
    ).toBeVisible();
    await checkAccessibility();
    await page.evaluate(() => {
      (window as unknown as { marker: string }).marker = 'before update';
    });
    await page.waitForTimeout(1_000);
    expect(await page.evaluate(() => (window as unknown as { marker?: string }).marker)).toBe(
      'before update',
    );

    // the person's "Update now": the waiting worker takes over and the page reloads once
    await Promise.all([
      page.waitForEvent('load'),
      page.getByRole('button', { name: 'Update now' }).click(),
    ]);
    await expect
      .poll(() =>
        page.evaluate(() => (window as unknown as { marker?: string }).marker ?? 'reloaded'),
      )
      .toBe('reloaded');
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const registration = await navigator.serviceWorker.getRegistration();
          return registration?.waiting === null && navigator.serviceWorker.controller !== null;
        }),
      )
      .toBe(true);
    await expect(page.locator('[data-pwa="update"]')).toHaveCount(0);
  });

  test('"Not now" hides the offer for this page', async ({ page }) => {
    await controlled(page, '/support');
    await deployNextBuild(page);
    await page.goto('/support');
    await expect(page.locator('[data-pwa="update"]')).toHaveAttribute('data-state', 'ready');
    await page.getByRole('button', { name: 'Not now' }).click();
    await expect(page.locator('[data-pwa="update"]')).toHaveCount(0);
  });
});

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

test.describe('the install offer (OD-W7-20 option A)', () => {
  test('is not offered at first launch', async ({ page }) => {
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    await offerBrowserPrompt(page, 'accepted');
    await page.waitForTimeout(500);
    await expect(page.locator('[data-pwa="install"]')).toHaveCount(0);
  });

  test('after a completed first task it is offered on a calm page, never on a critical one, and "Not now" is remembered', async ({
    page,
    checkAccessibility,
  }) => {
    await page.goto('/');
    await page.evaluate((key) => {
      localStorage.setItem(key, JSON.stringify({ v: 1, firstTask: true, dismissed: false }));
    }, INSTALL_FLAGS);
    await page.goto('/sign-up');
    await page.waitForLoadState('networkidle');
    await offerBrowserPrompt(page, 'accepted');
    await page.waitForTimeout(500);
    await expect(page.locator('[data-pwa="install"]')).toHaveCount(0);

    await page.goto('/');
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

  test('"Install" opens the browser prompt', async ({ page }) => {
    await page.goto('/');
    await page.evaluate((key) => {
      localStorage.setItem(key, JSON.stringify({ v: 1, firstTask: true, dismissed: false }));
    }, INSTALL_FLAGS);
    await page.reload();
    await page.waitForLoadState('networkidle');
    await offerBrowserPrompt(page, 'accepted');
    await page.getByRole('button', { name: 'Install' }).click();
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { prompted?: boolean }).prompted))
      .toBe(true);
    await expect(page.locator('[data-pwa="install"]')).toHaveCount(0);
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
    checkAccessibility,
  }) => {
    await page.goto('/');
    await page.evaluate((key) => {
      localStorage.setItem(key, JSON.stringify({ v: 1, firstTask: true, dismissed: false }));
    }, INSTALL_FLAGS);
    await page.reload();
    const offer = page.locator('[data-pwa="install"]');
    await expect(offer).toHaveAttribute('data-state', 'ios_instructions');
    await expect(offer).toContainText('Add to Home Screen');
    await checkAccessibility();
  });
});
