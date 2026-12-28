import AxeBuilder from '@axe-core/playwright';
import type { BrowserContext, Page, Response } from '@playwright/test';

import {
  API_ORIGIN,
  FIXTURE_SESSION_KEY,
  STORAGE_ORIGIN,
  TECHNICIAN_WEB_ORIGIN,
  activateFulfillmentPolicies,
  activateSchedulingFixture,
  api,
  createHouseholdFor,
  createPropertyFor,
  data,
  expect,
  mintPlatformAdmin,
  mintPrincipal,
  retireSchedulingFixture,
  seedOffers,
  test,
} from '../harness/index.js';
import type { TestPrincipal } from '../harness/index.js';
import { switchableApp } from '../harness/switchable-worker.js';

/**
 * FIX-TECH-015 against the REAL E2E composition, in the `technician-pwa` project (service workers
 * allowed): no `page.route` and no stub of the API origin anywhere in this file. The device is taken
 * offline with `context.setOffline`. The job is seeded as in `tech-016-offline-queue.spec.ts`: an
 * accepted offer, the work order by the REAL staff route, accepted through the REAL technician route.
 *
 * A new build is stood for as FIX-HO-018 did: a second worker registered under the same script with
 * a query, left waiting (Playwright cannot rewrite the browser's own update-check fetch of `/sw.js`);
 * that each build serves different bytes, and a restart the same bytes, is unit tested.
 */

const QUEUE_KEY = 'fixora.technician.offline-queue.v1';

interface WorkOrder {
  readonly id: string;
  readonly version: number;
}
interface Job {
  readonly requestId: string;
  readonly technician: TestPrincipal;
  readonly workOrder: WorkOrder;
}

/**
 * One stored send of each of the seven kinds, as `[key, record]`, in the format the app writes, by
 * this person and for jobs of their own.
 */
async function storedSends(person: TestPrincipal): Promise<[string, string][]> {
  const ownerId = data<{ user_id: string }>(
    await api(person, 'GET', '/me'),
    200,
    'getCurrentUserContext',
  ).user_id;
  const now = new Date().toISOString();
  const price = {
    lines: [{ kind: 'LABOR', amount: { amount_minor: 12_500, currency: 'USD' } }],
    total: { amount_minor: 12_500, currency: 'USD' },
  };
  const send = () => ({
    ownerId,
    idempotencyKey: crypto.randomUUID(),
    correlationId: crypto.randomUUID(),
    createdAt: Date.now(),
  });
  const forJob = (action: string, body: object) => ({
    ...send(),
    subjectId: crypto.randomUUID(),
    workOrderId: crypto.randomUUID(),
    action,
    body: { expected_version: 2, ...body },
  });
  const sends = {
    offer: { ...send(), offerId: crypto.randomUUID(), action: 'decline' },
    action: { ...send(), subjectId: crypto.randomUUID(), action: 'en_route', payload: {} },
    finding: forJob('record', {
      description: 'Rust at the base',
      observed_at: now,
      supersedes_finding_id: null,
    }),
    task: forJob('record', {
      scope_version_id: crypto.randomUUID(),
      description: 'Cleaned the burner',
      completed_at: now,
    }),
    part: forJob('record', {
      description: 'Thermocouple',
      quantity: 1,
      installed_at: now,
      manufacturer: null,
      model_number: null,
      serial_number: null,
      supersedes_installed_part_id: null,
      equipment_id: null,
    }),
    scope: forJob('confirm', { work_description: 'Replace the valve', price }),
    'scope-change': forJob('request', { work_description: 'Also replace the pipe', price }),
  };
  return Object.entries(sends).map(([kind, entry]) => [
    `fixora.technician.${kind}-intents.v1`,
    JSON.stringify({ version: 1, intents: [entry] }),
  ]);
}

test.beforeAll(async () => {
  await activateFulfillmentPolicies();
  await activateSchedulingFixture();
});

test.afterAll(async () => {
  await retireSchedulingFixture();
});

/** An accepted offer and its accepted work order (the tech-016 seeding). */
async function job(): Promise<Job> {
  const owner = await mintPrincipal('homeowner');
  const householdId = await createHouseholdFor(owner);
  const propertyId = await createPropertyFor(owner, householdId);
  const world = await seedOffers(1, { requester: owner, propertyId });
  const seeded = world.offers[0];
  if (seeded === undefined) throw new Error('no offer was seeded');
  const { technician } = seeded;
  data(
    await api(technician, 'POST', `/technician/job-offers/${seeded.offerId}/accept`, {}),
    200,
    'acceptJobOffer',
  );
  const assignment = data<{ assignments: { id: string; service_request_id: string }[] }>(
    await api(technician, 'GET', '/technician/assignments'),
    200,
    'listMyAssignments',
  ).assignments.find((a) => a.service_request_id === world.requestId);
  if (assignment === undefined) throw new Error('the accepted job is not listed');
  const staff = await mintPlatformAdmin();
  const created = data<{ work_order: WorkOrder }>(
    await api(staff, 'POST', '/manage/work-orders', { assignment_id: assignment.id }),
    201,
    'createWorkOrder',
  ).work_order;
  const workOrder = data<{ work_order: WorkOrder }>(
    await api(technician, 'POST', `/technician/work-orders/${created.id}/accept`, {
      expected_version: created.version,
    }),
    200,
    'acceptWorkOrder',
  ).work_order;
  return { requestId: world.requestId, technician, workOrder };
}

async function serverFindings(j: Job): Promise<string[]> {
  return data<{ findings: { description: string }[] }>(
    await api(j.technician, 'GET', `/technician/work-orders/${j.workOrder.id}/findings`),
    200,
    'getTechnicianFindings',
  ).findings.map((f) => f.description);
}

/** Signs this tab in through the fixture adapter's tab storage (on a document with no app code). */
async function signIn(page: Page, token: string): Promise<void> {
  await page.goto('/health');
  await page.evaluate(
    ([key, value]) => {
      sessionStorage.setItem(key, value);
    },
    [FIXTURE_SESSION_KEY, token] as const,
  );
}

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

/** Every POST the page made to a work order's findings, with its key. */
function findingPosts(page: Page): (string | undefined)[] {
  const keys: (string | undefined)[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && /\/work-orders\/[^/]+\/findings$/.test(request.url())) {
      keys.push(request.headers()['idempotency-key']);
    }
  });
  return keys;
}

/** A new build arrives and waits beside the active worker (see the file comment). */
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
  meanwhile: () => Promise<void> = () => Promise.resolve(),
): Promise<void> {
  // a build file still on its way would be put into the cache again by the old worker
  await page.waitForLoadState('networkidle');
  let served = false;
  await page.context().route('**/sw.js?ops-off=1', async (route) => {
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

/** Everything this device keeps for the app outside the worker's caches. */
const keptOnDevice = (page: Page) =>
  page.evaluate(() =>
    JSON.stringify([localStorage, sessionStorage].map((store) => Object.entries(store).sort())),
  );

const marker = (page: Page) =>
  page.evaluate(() => (window as unknown as { marker?: string }).marker ?? 'reloaded');
const setMarker = (page: Page, value: string) =>
  page.evaluate((v) => {
    (window as unknown as { marker: string }).marker = v;
  }, value);
const updateNotice = (page: Page) => page.locator('[data-pwa="update"]');

/**
 * Presses "Update now" and waits for the page to reload. The reload is seen by the page marker
 * being gone, not by a `load` event: a listener can miss a fast reload on a slow runner (train 1
 * CI failed once with the click done and no event seen), while a marker cannot be missed. On a
 * failure the message names what the notice said and what the worker held.
 */
async function updateNow(page: Page): Promise<void> {
  await setMarker(page, 'before update');
  await page.getByRole('button', { name: 'Update now' }).click();
  try {
    // a read made while the page is navigating throws; that is not yet the answer
    await expect
      .poll(() => marker(page).catch(() => 'navigating'), { timeout: 45_000 })
      .toBe('reloaded');
  } catch (error) {
    const seen = await page
      .evaluate(async () => {
        const registration = await navigator.serviceWorker.getRegistration();
        return {
          state: document.querySelector('[data-pwa="update"]')?.getAttribute('data-pwa-state'),
          waiting: registration?.waiting?.state ?? 'none',
          active: registration?.active?.state ?? 'none',
        };
      })
      .catch(() => 'the page could not be read');
    throw new Error(
      `"Update now" did not reload the page within 45 s; it saw ${JSON.stringify(seen)}`,
      { cause: error },
    );
  }
}

/** The fixture's WCAG 2.2 AA scan, for a second tab (the fixture is bound to the first). */
async function expectAccessible(page: Page): Promise<void> {
  // a client-side navigation re-renders the head: wait for the title, so a scan in that gap does
  // not report `document-title` (a page with no title still fails here)
  await expect(page).toHaveTitle(/\S/);
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(results.violations.map((violation) => violation.id)).toEqual([]);
}

async function goOffline(context: BrowserContext, page: Page): Promise<void> {
  await context.setOffline(true);
  await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
}

async function queueFinding(page: Page, j: Job, words: string): Promise<void> {
  await page.goto(`/jobs/${j.requestId}/findings`);
  await expect(page.getByTestId('finding-form')).toBeVisible();
  await goOffline(page.context(), page);
  await page.getByTestId('finding-input').fill(words);
  await page.getByTestId('save-finding').click();
  await expect(page.getByTestId('finding-result')).toHaveAttribute('data-finding-state', 'queued');
}

test.describe('manifest and build identity (AC-1)', () => {
  test('the manifest is linked and valid, its icons are served, and Chromium finds the app installable', async ({
    page,
    request,
  }) => {
    await controlled(page, '/');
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
      icons: { src: string }[];
    };
    expect(body).toMatchObject({
      name: 'Fixora Technician',
      display: 'standalone',
      start_url: '/',
    });
    for (const icon of body.icons) {
      const answer = await request.get(icon.src);
      expect(answer.status(), icon.src).toBe(200);
      expect(answer.headers()['content-type'], icon.src).toBe('image/png');
    }
    // Chromium's own installability check: manifest, icons, a controlling worker with a fetch handler
    const cdp = await page.context().newCDPSession(page);
    const { installabilityErrors } = (await cdp.send('Page.getInstallabilityErrors')) as {
      installabilityErrors: { errorId: string }[];
    };
    expect(installabilityErrors).toEqual([]);
  });

  test('the worker is served never cached, naming only its build, the same build /version and "About this app" name', async ({
    page,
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
      app_name: 'technician-web',
      app_version: 'e2e',
      supported_api_contract_range: '>=1.0.0 <2.0.0',
    });
    expect(identity.build_id).toMatch(/^b[A-Za-z0-9_-]+$/);
    const script = await worker.text();
    expect(script).toContain(`"build_id":"${String(identity.build_id)}"`);
    expect(script).not.toContain('deployed_at');
    expect(await (await request.get('/sw.js')).text()).toBe(script);

    await page.goto('/');
    await page.getByText('About this app').click();
    const about = page.locator('[data-pwa="app-info"]');
    await expect(about).toContainText(String(identity.build_id));
    await expect(about).toContainText('>=1.0.0 <2.0.0');
  });
});

test.describe.serial('the worker on a real job', () => {
  test.setTimeout(120_000);

  test('never handles an API or upload request, and caches only build files: never a page, the brief, a job read or a signed link, signed in or after sign-out (AC-3)', async ({
    page,
  }) => {
    const j = await job();
    await signIn(page, j.technician.token);
    await controlled(page, '/jobs');
    const responses = crossOriginResponses(page);
    const rsc: boolean[] = [];
    page.on('response', (response) => {
      if (response.url().includes('_rsc=')) rsc.push(response.fromServiceWorker());
    });
    // the brief, the findings and the scope of a real job, through full and client-side navigation
    await page.goto(`/jobs/${j.requestId}/brief`);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    // the heading is there before the brief is: leaving now would drop its request
    await expect
      .poll(() => responses.seen.some((entry) => entry.includes('/diagnostic-brief')))
      .toBe(true);
    await page.goto(`/jobs/${j.requestId}/findings`);
    await expect(page.getByRole('heading', { name: 'Findings', level: 1 })).toBeVisible();
    await page.getByRole('link', { name: 'My jobs', exact: true }).click();
    await expect(page).toHaveURL(/\/jobs$/);
    // an upload-shaped request to the storage origin, as the evidence screen sends one
    await page.evaluate(async (storage) => {
      await fetch(`${storage}/e2e-bucket/tech-015-probe`, { method: 'PUT', body: 'x' }).catch(
        () => undefined,
      );
    }, STORAGE_ORIGIN);
    await expect.poll(() => responses.seen.length).toBeGreaterThan(3);
    expect(responses.seen.some((entry) => entry.includes('/diagnostic-brief'))).toBe(true);
    expect(responses.fromWorker).toEqual([]);
    expect(rsc.filter(Boolean)).toEqual([]);

    const signedIn = await cachedUrls(page);
    expect(signedIn.length).toBeGreaterThan(0);
    for (const url of signedIn) expect(new URL(url).pathname, url).toMatch(/^\/_next\/static\//);
    expect(signedIn.filter((url) => /brief|findings|api|X-Amz/i.test(url))).toEqual([]);
    for (const name of await page.evaluate(() => caches.keys())) {
      expect(name).toMatch(/^fixora-technician-static-b[A-Za-z0-9_-]+$/);
    }

    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/\/$/);
    for (const url of await cachedUrls(page)) {
      expect(new URL(url).pathname, url).toMatch(/^\/_next\/static\//);
    }
  });

  test('a new build waits while a finding is queued: never offered with a button, never applied, until the queue is sent; then applied only on "Update now" (AC-2)', async ({
    page,
    context,
  }) => {
    const j = await job();
    await signIn(page, j.technician.token);
    await controlled(page, '/jobs');
    await deployNextBuild(page);
    // a calm page, an empty queue: the update is offered
    await page.goto('/jobs');
    await expect(updateNotice(page)).toHaveAttribute('data-pwa-state', 'ready');

    // a second tab, signed out, on the entry screen (calm)
    const other = await context.newPage();
    const otherPosts = findingPosts(other);
    await other.goto('/');
    await expect(updateNotice(other)).toHaveAttribute('data-pwa-state', 'ready');
    await setMarker(other, 'kept');

    // the critical findings page: no notice; offline, Save queues the finding (nothing sent)
    const firstPosts = findingPosts(page);
    const words = `Scorched wiring at the blower ${String(Date.now())}`;
    await queueFinding(page, j, words);
    await expect(updateNotice(page)).toHaveAttribute('data-pwa-state', 'none');
    expect(firstPosts).toEqual([]);
    const key = (
      JSON.parse((await page.evaluate((k) => localStorage.getItem(k), QUEUE_KEY)) ?? '{}') as {
        operations: { operation_id: string }[];
      }
    ).operations[0]?.operation_id;
    expect(key).toMatch(/^[0-9a-f-]{36}$/);

    // the calm tab now sees a pending queue: announced, NO update button, nothing applied
    await expect(updateNotice(other)).toHaveAttribute('data-pwa-state', 'ready_pending');
    await expect(other.getByRole('button', { name: 'Update now' })).toHaveCount(0);
    await expect(other.locator('#pwa-update-status')).toContainText(
      'changes kept on this device and words Fixora did not save wait until you have sent or removed them',
    );
    await expectAccessible(other);

    // the finding tab closes; the device comes back; the calm tab is signed out, so nothing is sent
    // and the new build still waits
    await page.close();
    await context.setOffline(false);
    await other.waitForTimeout(1_000);
    expect(otherPosts).toEqual([]);
    expect(await marker(other)).toBe('kept');
    await expect(updateNotice(other)).toHaveAttribute('data-pwa-state', 'ready_pending');
    expect(
      await other.evaluate(
        async () => (await navigator.serviceWorker.getRegistration())?.waiting?.state ?? 'none',
      ),
    ).toBe('installed');
    expect(await serverFindings(j)).toEqual([]);

    // signed in: the queue is sent ONCE with its stored key; the update is then offered
    await signIn(other, j.technician.token);
    await other.goto('/jobs');
    await expect.poll(() => otherPosts.length).toBe(1);
    expect(otherPosts).toEqual([key]);
    await expect(updateNotice(other)).toHaveAttribute('data-pwa-state', 'ready');
    expect(await serverFindings(j)).toEqual([words]);

    // applied only on the person's "Update now": the waiting build takes over, one reload
    await updateNow(other);
    await expect
      .poll(() =>
        other.evaluate(async () => {
          const registration = await navigator.serviceWorker.getRegistration();
          return registration?.waiting === null && navigator.serviceWorker.controller !== null;
        }),
      )
      .toBe(true);
    expect(otherPosts).toHaveLength(1);
  });

  test('a build applied in another tab makes this tab stale: it sends nothing from the queue by itself, the tab on the new build sends it once, and the update is announced here, never reloaded (D7)', async ({
    page,
    context,
    checkAccessibility,
  }) => {
    const j = await job();
    await signIn(page, j.technician.token);
    await controlled(page, '/jobs');
    await deployNextBuild(page);
    // this tab is on the critical findings page of the OLD build
    await page.goto(`/jobs/${j.requestId}/findings`);
    await expect(page.getByTestId('finding-form')).toBeVisible();
    await setMarker(page, 'kept');
    const stalePosts = findingPosts(page);

    // the other tab applies the new build
    const other = await context.newPage();
    const freshPosts = findingPosts(other);
    await signIn(other, j.technician.token);
    await other.goto('/jobs');
    await expect(updateNotice(other)).toHaveAttribute('data-pwa-state', 'ready');
    await updateNow(other);
    // nothing reloads here; on the critical page the stale tab says so WITHOUT a button (review m1)
    await page.waitForTimeout(1_000);
    expect(await marker(page)).toBe('kept');
    await expect(updateNotice(page)).toHaveAttribute('data-pwa-state', 'updated_elsewhere_held');
    await expect(page.locator('#pwa-update-status')).toContainText(
      'This page does not send the changes kept on this device',
    );
    await expect(updateNotice(page).getByRole('button')).toHaveCount(0);

    // the stale tab's old code queues a finding offline; the device comes back: the stale tab sends
    // nothing, the tab on the new build sends it ONCE with the stored key
    await goOffline(context, page);
    const words = `Loose gas valve handle ${String(Date.now())}`;
    await page.getByTestId('finding-input').fill(words);
    await page.getByTestId('save-finding').click();
    await expect(page.getByTestId('finding-result')).toHaveAttribute(
      'data-finding-state',
      'queued',
    );
    const key = (
      JSON.parse((await page.evaluate((k) => localStorage.getItem(k), QUEUE_KEY)) ?? '{}') as {
        operations: { operation_id: string }[];
      }
    ).operations[0]?.operation_id;
    await context.setOffline(false);
    await expect.poll(() => freshPosts.length).toBe(1);
    expect(freshPosts).toEqual([key]);
    await page.waitForTimeout(1_000);
    expect(stalePosts).toEqual([]);
    expect(await serverFindings(j)).toEqual([words]);

    // on a calm page the stale tab says so and offers the reload, which it never does by itself
    await page.getByRole('link', { name: 'My jobs', exact: true }).click();
    await expect(page).toHaveURL(/\/jobs$/);
    await expect(updateNotice(page)).toHaveAttribute('data-pwa-state', 'updated_elsewhere');
    await expect(page.getByRole('button', { name: 'Reload now' })).toBeVisible();
    await expect(page.locator('#pwa-update-status')).toContainText(
      'this page does not send the changes kept on this device',
    );
    expect(await marker(page)).toBe('kept');
    await checkAccessibility();
    expect(stalePosts).toEqual([]);
  });

  test('a replay that conflicts leaves the words in this tab only: the new build stays held, with no button (review M1)', async ({
    page,
    context,
  }) => {
    const j = await job();
    await signIn(page, j.technician.token);
    await controlled(page, '/jobs');
    await deployNextBuild(page);
    // a calm tab, signed in, that will do the replay
    const other = await context.newPage();
    const otherPosts = findingPosts(other);
    await signIn(other, j.technician.token);
    await other.goto('/jobs');
    await expect(updateNotice(other)).toHaveAttribute('data-pwa-state', 'ready');

    // queued offline on the findings page; meanwhile the job moves on at Fixora
    const words = `Cracked heat exchanger ${String(Date.now())}`;
    await queueFinding(page, j, words);
    await expect(updateNotice(other)).toHaveAttribute('data-pwa-state', 'ready_pending');
    const at = data<{ work_order_version: number }>(
      await api(j.technician, 'GET', `/technician/work-orders/${j.workOrder.id}/findings`),
      200,
      'getTechnicianFindings',
    );
    const elsewhere = `Recorded elsewhere ${String(Date.now())}`;
    data(
      await api(j.technician, 'POST', `/technician/work-orders/${j.workOrder.id}/findings`, {
        expected_version: at.work_order_version,
        description: elsewhere,
        observed_at: new Date().toISOString(),
        supersedes_finding_id: null,
      }),
      200,
      'recordTechnicianFinding',
    );

    // the finding tab closes; back online the calm tab replays once and gets the real conflict
    await page.close();
    await context.setOffline(false);
    await expect.poll(() => otherPosts.length).toBe(1);
    await expect
      .poll(() => other.evaluate((k) => localStorage.getItem(k), QUEUE_KEY))
      .toBe(JSON.stringify({ version: 1, operations: [] }));
    expect(await serverFindings(j)).toEqual([elsewhere]);
    // the device keeps nothing, but the words are in this tab's memory: no update is offered
    await other.waitForTimeout(500);
    await expect(updateNotice(other)).toHaveAttribute('data-pwa-state', 'ready_pending');
    await expect(other.getByRole('button', { name: 'Update now' })).toHaveCount(0);
    expect(
      await other.evaluate(
        async () => (await navigator.serviceWorker.getRegistration())?.waiting?.state ?? 'none',
      ),
    ).toBe('installed');
    expect(otherPosts).toHaveLength(1);
  });
});

test.describe('the worker lifecycle', () => {
  test('a failed navigation shows the offline page', async ({ page, context }) => {
    await controlled(page, '/');
    await context.setOffline(true);
    try {
      await page.goto('/credentials').catch(() => undefined);
      await expect(page.getByRole('heading', { name: 'You are offline' })).toBeVisible();
      expect(await page.locator('script').count()).toBe(0);
    } finally {
      await context.setOffline(false);
    }
  });

  test('switched off (the ops fallback): the disabled worker replaces the active one at once, deletes the caches and unregisters, with no page script involved', async ({
    page,
  }) => {
    await controlled(page, '/');
    expect((await cachedUrls(page)).length).toBeGreaterThan(0);
    await switchOff(page);
    await expect.poll(() => registered(page)).toBe(false);
    await expect.poll(() => cachedUrls(page)).toEqual([]);
  });

  // G-HO-018-FLAKE-3: a request of an open page in the moment the browser stops the old worker
  // starts that worker again, and the takeover then waits until it has been idle for 30 seconds
  test('switched off while an open page keeps asking: the registration and the caches still go at once, and the next load has no worker', async ({
    page,
  }) => {
    await controlled(page, '/');
    expect((await cachedUrls(page)).length).toBeGreaterThan(0);
    await switchOff(page, () => keepAsking(page));
    await expect.poll(() => registered(page)).toBe(false);
    await expect.poll(() => cachedUrls(page)).toEqual([]);
    await page.reload();
    expect(await page.evaluate(() => navigator.serviceWorker.controller === null)).toBe(true);
  });

  test('switched on again while a page from before is still open: the next loads answer, and the new build is offered and applied', async ({
    page,
    context,
  }) => {
    const app = await switchableApp(TECHNICIAN_WEB_ORIGIN);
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
      await updateNow(other);
      await other.goto(`${app.origin}/support`, { timeout: 15_000 });
      await expect.poll(() => cachedUrls(other)).not.toEqual([]);
      expect(await registered(other)).toBe(true);
      await expect(updateNotice(other)).toHaveAttribute('data-pwa-state', 'none');
    } finally {
      await app.close();
    }
  });

  // G-HO-018-FLAKE-4. The first reload never answers and the takeover is a dispatched event, so the
  // case does not depend on hitting the stalled moment of G-TECH-015-FLAKE-1
  test('a due reload never runs on a critical page, not even in the moment that page appears', async ({
    page,
  }) => {
    await signIn(page, (await mintPrincipal('homeowner')).token);
    await controlled(page, '/jobs');
    await deployNextBuild(page);
    await page.goto('/jobs');
    await expect(updateNotice(page)).toHaveAttribute('data-pwa-state', 'ready');
    await setMarker(page, 'before update');
    await page.evaluate(() => {
      ServiceWorker.prototype.postMessage = () => undefined;
    });
    // Playwright cannot hold a request the worker makes, so this tab's loads go past the worker
    const session = await page.context().newCDPSession(page);
    await session.send('Network.enable');
    await session.send('Network.setBypassServiceWorker', { bypass: true });
    let loads = 0;
    await page.route(/\/jobs$/, async (route) => {
      loads += 1;
      if (loads > 1) await route.continue();
    });
    // while the reload hangs: into a critical page, the takeover, a second there, and out again
    await page.evaluate(() => {
      const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
      const state = () =>
        document.querySelector('[data-pwa="update"]')?.getAttribute('data-pwa-state') ?? 'gone';
      const follow = (path: string) =>
        document.querySelector<HTMLAnchorElement>(`a[href="${path}"]`)?.click();
      const steps = async () => {
        const appeared = new Promise<void>((resolve) => {
          new MutationObserver((_, observer) => {
            if (state() !== 'applying_held') return;
            observer.disconnect();
            resolve();
          }).observe(document.body, { attributes: true, childList: true, subtree: true });
        });
        follow('/availability');
        await appeared;
        navigator.serviceWorker.dispatchEvent(new Event('controllerchange'));
        await wait(1_000);
        const kept = (window as unknown as { marker?: string }).marker;
        sessionStorage.setItem('e2e-held', `${location.pathname} ${state()} ${String(kept)}`);
        follow('/jobs');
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
      '/availability applying_held before update',
    );
    expect(await marker(page)).toBe('reloaded');
  });
});

test.describe.serial('the switch-off and work that was not sent', () => {
  test.setTimeout(120_000);

  test('a queued finding and every stored send stay on the device, and the finding is sent once with its own key', async ({
    page,
    context,
  }) => {
    const j = await job();
    await signIn(page, j.technician.token);
    await controlled(page, '/jobs');
    // a calm tab, signed out: it sends nothing from the queue
    const other = await context.newPage();
    const posts = findingPosts(other);
    await controlled(other, '/');
    const words = `Cracked flue collar ${String(Date.now())}`;
    await queueFinding(page, j, words);
    await page.close();
    await context.setOffline(false);
    // a stored send of each other kind, as the app writes them; it reads them on a page load only
    const others = await storedSends(j.technician);
    await other.evaluate((records) => {
      for (const [name, record] of records) localStorage.setItem(name, record);
    }, others);
    const storedNow = () =>
      other.evaluate(
        (names) => names.map((name) => [name, localStorage.getItem(name)]),
        others.map(([name]) => name),
      );
    await setMarker(other, 'kept');
    const before = await keptOnDevice(other);
    expect(before).toContain(words);
    expect(await storedNow()).toEqual(others);

    await switchOff(other, () => keepAsking(other));
    await expect.poll(() => registered(other)).toBe(false);
    await expect.poll(() => cachedUrls(other)).toEqual([]);
    expect(await keptOnDevice(other)).toBe(before);
    expect(await marker(other)).toBe('kept');
    expect(posts).toEqual([]);

    // the next load, signed in: the queue is still there and is sent once, with its stored key
    const key = (
      JSON.parse((await other.evaluate((k) => localStorage.getItem(k), QUEUE_KEY)) ?? '{}') as {
        operations: { operation_id: string }[];
      }
    ).operations[0]?.operation_id;
    expect(key).toMatch(/^[0-9a-f-]{36}$/);
    await signIn(other, j.technician.token);
    await other.goto('/jobs');
    await expect.poll(() => posts.length).toBe(1);
    expect(posts).toEqual([key]);
    await expect.poll(() => serverFindings(j)).toEqual([words]);
    // the seven stored sends survive that load too, unchanged and unsent, and Sync names each one
    expect(await storedNow()).toEqual(others);
    await other.goto('/sync');
    await expect(other.getByTestId('sync-unconfirmed-item')).toHaveCount(others.length);
    expect(await storedNow()).toEqual(others);
    expect(posts).toEqual([key]);
  });

  test('words being typed stay on an open page: it is not reloaded, and they can still be saved', async ({
    page,
  }) => {
    const j = await job();
    await signIn(page, j.technician.token);
    await controlled(page, `/jobs/${j.requestId}/findings`);
    const words = `Loose blower wheel ${String(Date.now())}`;
    await page.getByTestId('finding-input').fill(words);
    await setMarker(page, 'kept');
    await switchOff(page, () => keepAsking(page));
    await expect.poll(() => registered(page)).toBe(false);
    await page.waitForTimeout(1_000);
    expect(await marker(page)).toBe('kept');
    await expect(page.getByTestId('finding-input')).toHaveValue(words);
    await page.getByTestId('save-finding').click();
    await expect.poll(() => serverFindings(j)).toEqual([words]);
  });
});
