import { runInNewContext } from 'node:vm';

import { describe, expect, it } from 'vitest';

import { P, historyPage, wireEntry } from '../history/fixtures.test-support';
import { parseHistoryPage } from '../history/read';
import {
  KEEP_AT_MOST_MS,
  type KeptPage,
  keptPath,
  keptPropertySummary,
  keptServiceHistory,
} from '../offline/kept-reads';
import { property } from '../property-dashboard/fixtures.test-support';
import { buildIdentityFrom } from './identity';
import {
  CACHE_PREFIX,
  KEPT_CACHE,
  SERVICE_WORKER_HEADERS,
  SKIP_WAITING_MESSAGE,
  serviceWorkerScript,
  staticCacheName,
} from './sw-script';

/**
 * The service worker's body runs here in a sandbox with fake caches, a fake network and fake
 * clients (FIX-HO-018 test matrix T-SW-*). Acceptance criterion 3: no never-cache response is ever
 * stored; only same-origin `/_next/static/` build files are.
 */

const ORIGIN = 'https://home.example.test';
const API = 'https://api.example.test';
const STORAGE = 'https://storage.example.test';
const IDENTITY = buildIdentityFrom({
  version: 'abc123',
  buildId: 'build-1',
  deployedAt: '2026-11-24T10:00:00.000Z',
});

type Handler = (event: Record<string, unknown>) => void;

const urlOf = (request: Request | string): string =>
  typeof request === 'string' ? request : request.url;

class FakeCache {
  readonly entries = new Map<string, Response>();
  match(request: Request | string): Promise<Response | undefined> {
    return Promise.resolve(this.entries.get(urlOf(request))?.clone());
  }
  put(request: Request | string, response: Response): Promise<void> {
    this.entries.set(urlOf(request), response);
    return Promise.resolve();
  }
  delete(request: Request | string): Promise<boolean> {
    return Promise.resolve(this.entries.delete(urlOf(request)));
  }
  keys(): Promise<Request[]> {
    return Promise.resolve([...this.entries.keys()].map((url) => new Request(url)));
  }
}

function worker(options: {
  enabled?: boolean;
  network?: (request: Request) => Promise<Response>;
  /** The worker's clock (`Date.now`), for the kept reads' keep-until instant. */
  now?: number;
}) {
  const handlers = new Map<string, Handler>();
  const stores = new Map<string, FakeCache>();
  const fetched: string[] = [];
  const state = { skipped: 0, unregistered: 0, preload: 0 };
  const caches = {
    open: (name: string) => {
      const existing = stores.get(name) ?? new FakeCache();
      stores.set(name, existing);
      return Promise.resolve(existing);
    },
    keys: () => Promise.resolve([...stores.keys()]),
    delete: (name: string) => Promise.resolve(stores.delete(name)),
    has: (name: string) => Promise.resolve(stores.has(name)),
  };
  const fixedNow = options.now;
  class WorkerDate extends Date {
    static override now(): number {
      return fixedNow ?? Date.now();
    }
  }
  const self = {
    location: new URL(`${ORIGIN}/sw.js`),
    addEventListener: (type: string, handler: Handler) => handlers.set(type, handler),
    skipWaiting: () => {
      state.skipped += 1;
      return Promise.resolve();
    },
    registration: {
      unregister: () => {
        state.unregistered += 1;
        return Promise.resolve(true);
      },
      navigationPreload: {
        enable: () => {
          state.preload += 1;
          return Promise.resolve();
        },
      },
    },
  };
  const network =
    options.network ??
    ((request: Request) =>
      Promise.resolve(
        new Response(`body of ${request.url}`, {
          status: 200,
          headers: { 'cache-control': 'public, max-age=31536000, immutable' },
        }),
      ));
  const fetchFake = (request: Request) => {
    fetched.push(request.url);
    return network(request).then((response) => {
      // a same-origin network answer is a "basic" response in a browser
      Object.defineProperty(response, 'type', {
        value: new URL(request.url).origin === ORIGIN ? 'basic' : 'cors',
      });
      return response;
    });
  };
  runInNewContext(serviceWorkerScript(IDENTITY, { enabled: options.enabled ?? true }), {
    self,
    caches,
    fetch: fetchFake,
    Response,
    URL,
    Promise,
    JSON,
    Date: WorkerDate,
  });

  /** Dispatches a fetch; resolves to the response, or `undefined` when the worker did not intercept. */
  const dispatchFetch = async (
    url: string,
    init: { method?: string; mode?: 'navigate' | 'cors' | 'no-cors' } = {},
  ): Promise<Response | undefined> => {
    const request = new Request(url, { method: init.method ?? 'GET' });
    Object.defineProperty(request, 'mode', { value: init.mode ?? 'cors' });
    let answered: Promise<Response> | undefined;
    handlers.get('fetch')?.({
      request,
      preloadResponse: Promise.resolve(undefined),
      respondWith: (value: Promise<Response>) => {
        answered = value;
      },
    });
    return answered === undefined ? undefined : await answered;
  };
  const dispatch = async (type: string, extra: Record<string, unknown> = {}): Promise<void> => {
    let pending: Promise<unknown> = Promise.resolve();
    handlers.get(type)?.({
      ...extra,
      waitUntil: (value: Promise<unknown>) => {
        pending = value;
      },
    });
    await pending;
  };
  const stored = (): string[] => [...stores.values()].flatMap((cache) => [...cache.entries.keys()]);
  return { handlers, stores, fetched, state, dispatchFetch, dispatch, stored };
}

describe('the service worker script', () => {
  it('names its build first, so every build serves different bytes (T-SW-1)', () => {
    const one = serviceWorkerScript(IDENTITY, { enabled: true });
    const two = serviceWorkerScript({ ...IDENTITY, buildId: 'bbuild-2' }, { enabled: true });
    const three = serviceWorkerScript({ ...IDENTITY, appVersion: 'def456' }, { enabled: true });
    expect(one).not.toBe(two);
    expect(one).not.toBe(three);
    expect(one).toContain('"build_id":"bbuild-1"');
  });

  it('serves byte-identical bytes for the same build across restarts (T-SW-1b, review M1)', () => {
    const first = buildIdentityFrom({
      version: 'abc123',
      buildId: 'build-1',
      deployedAt: '2026-11-24T10:00:00.000Z',
    });
    const restarted = buildIdentityFrom({
      version: 'abc123',
      buildId: 'build-1',
      deployedAt: '2026-11-25T03:17:42.123Z',
    });
    const a = serviceWorkerScript(first, { enabled: true });
    const b = serviceWorkerScript(restarted, { enabled: true });
    expect(a).toBe(b);
    // nothing time-like is embedded at all
    expect(a).not.toContain('deployed_at');
    expect(a).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
  });

  it('handles no push, notification or sync event and asks for no permission (OD-W7-03)', () => {
    const { handlers } = worker({});
    expect([...handlers.keys()].sort()).toEqual(['activate', 'fetch', 'install', 'message']);
    const script = serviceWorkerScript(IDENTITY, { enabled: true });
    for (const word of [
      'push',
      'Notification',
      'showNotification',
      'pushManager',
      'clients.claim',
    ]) {
      expect(script).not.toContain(word);
    }
  });

  it('does not skip waiting on install: a new build waits for the person (T-SW-2)', async () => {
    const sw = worker({});
    await sw.dispatch('install');
    expect(sw.state.skipped).toBe(0);
  });

  it('skips waiting only on the page message from its own origin (T-SW-3)', async () => {
    const sw = worker({});
    await sw.dispatch('message', { data: { type: 'OTHER' }, source: { url: `${ORIGIN}/home` } });
    await sw.dispatch('message', {
      data: { type: SKIP_WAITING_MESSAGE },
      source: { url: 'https://evil.example.test/' },
    });
    await sw.dispatch('message', { data: { type: SKIP_WAITING_MESSAGE }, source: undefined });
    expect(sw.state.skipped).toBe(0);
    await sw.dispatch('message', {
      data: { type: SKIP_WAITING_MESSAGE },
      source: { url: `${ORIGIN}/diagnose` },
    });
    expect(sw.state.skipped).toBe(1);
  });

  it('never intercepts the API, signed uploads, the provider or any other origin (T-SW-4)', async () => {
    const sw = worker({});
    for (const url of [
      `${API}/api/v1/me`,
      `${API}/api/v1/diagnostic-cases/x`,
      `${STORAGE}/bucket/key?X-Amz-Signature=abc`,
      'https://idp.example.test/session',
    ]) {
      expect(await sw.dispatchFetch(url), url).toBeUndefined();
      expect(await sw.dispatchFetch(url, { method: 'PUT' }), url).toBeUndefined();
    }
    // even when another origin's path looks like a build file, or the request is a navigation
    expect(await sw.dispatchFetch(`${API}/_next/static/chunks/a.js`)).toBeUndefined();
    expect(await sw.dispatchFetch(`${STORAGE}/key`, { mode: 'navigate' })).toBeUndefined();
    expect(sw.fetched).toEqual([]);
    expect(sw.stored()).toEqual([]);
  });

  it('never intercepts a non-GET or a same-origin request that is not a build file or a page (T-SW-5)', async () => {
    const sw = worker({});
    for (const [url, method] of [
      [`${ORIGIN}/home`, 'POST'],
      [`${ORIGIN}/_next/static/chunk.js`, 'POST'],
      [`${ORIGIN}/home?_rsc=1a2b`, 'GET'],
      [`${ORIGIN}/version`, 'GET'],
      [`${ORIGIN}/health`, 'GET'],
      [`${ORIGIN}/sw.js`, 'GET'],
      [`${ORIGIN}/manifest.webmanifest`, 'GET'],
      [`${ORIGIN}/icons/icon-192.png`, 'GET'],
      [`${ORIGIN}/_next/image?url=x`, 'GET'],
      [`${ORIGIN}/_next/static/chunk.js?dpl=1`, 'GET'],
    ] as const) {
      expect(await sw.dispatchFetch(url, { method }), `${method} ${url}`).toBeUndefined();
    }
    expect(sw.stored()).toEqual([]);
  });

  it('serves pages network-first and NEVER stores one (T-SW-6)', async () => {
    const sw = worker({
      network: () =>
        Promise.resolve(
          new Response('<html>a person’s page</html>', {
            status: 200,
            headers: { 'content-type': 'text/html', 'cache-control': 'no-store' },
          }),
        ),
    });
    const answer = await sw.dispatchFetch(`${ORIGIN}/home`, { mode: 'navigate' });
    expect(await answer?.text()).toContain('a person’s page');
    await sw.dispatchFetch(`${ORIGIN}/property?property=1`, { mode: 'navigate' });
    expect(sw.stored()).toEqual([]);
  });

  it('answers a failed navigation with the inline offline page: no script, its own CSP, not stored (T-SW-7)', async () => {
    const sw = worker({ network: () => Promise.reject(new TypeError('offline')) });
    const answer = await sw.dispatchFetch(`${ORIGIN}/home`, { mode: 'navigate' });
    expect(answer?.status).toBe(503);
    expect(answer?.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(answer?.headers.get('cache-control')).toBe('no-store');
    const html = (await answer?.text()) ?? '';
    expect(html).toContain('You are offline');
    expect(html).not.toContain('<script');
    expect(sw.stored()).toEqual([]);
  });

  it('FIX-HO-013 D-12: the payment page is never stored, even when its answer allows caching, and the payment API is never intercepted', async () => {
    const page = `${ORIGIN}/service/0b7f6a4e-3c1d-4e2f-9a8b-7c6d5e4f3a2b/payment`;
    const sw = worker({
      network: () =>
        Promise.resolve(
          new Response('<html>a payment page</html>', {
            status: 200,
            headers: { 'content-type': 'text/html', 'cache-control': 'public, max-age=600' },
          }),
        ),
    });
    expect(await (await sw.dispatchFetch(page, { mode: 'navigate' }))?.text()).toContain(
      'a payment page',
    );
    await sw.dispatchFetch(`${page}?redirect_status=succeeded`, { mode: 'navigate' });
    for (const [url, method] of [
      [`${API}/api/v1/payments/0b7f6a4e-3c1d-4e2f-9a8b-7c6d5e4f3a2b`, 'GET'],
      [`${API}/api/v1/work-orders/0b7f6a4e-3c1d-4e2f-9a8b-7c6d5e4f3a2b/payment-status`, 'GET'],
      [`${API}/api/v1/payments/0b7f6a4e-3c1d-4e2f-9a8b-7c6d5e4f3a2b/authorize`, 'POST'],
      [`${API}/api/v1/work-orders/0b7f6a4e-3c1d-4e2f-9a8b-7c6d5e4f3a2b/payments`, 'POST'],
      [`${page}?_rsc=1a2b`, 'GET'],
    ] as const) {
      expect(await sw.dispatchFetch(url, { method }), `${method} ${url}`).toBeUndefined();
    }
    expect(sw.stored()).toEqual([]);
    // offline: the plain offline page, never a kept or earlier payment page
    const offline = worker({ network: () => Promise.reject(new TypeError('offline')) });
    const answer = await offline.dispatchFetch(page, { mode: 'navigate' });
    expect(answer?.status).toBe(503);
    const html = (await answer?.text()) ?? '';
    expect(html).toContain('Fixora needs a connection to show this page.');
    expect(html).not.toContain('a payment page');
    expect(offline.stored()).toEqual([]);
  });

  it('keeps a build file cache-first in this build’s cache (T-SW-8)', async () => {
    const sw = worker({});
    const url = `${ORIGIN}/_next/static/chunks/app-1234.js`;
    expect(await (await sw.dispatchFetch(url))?.text()).toBe(`body of ${url}`);
    expect(await (await sw.dispatchFetch(url))?.text()).toBe(`body of ${url}`);
    expect(sw.fetched).toEqual([url]);
    expect([...sw.stores.keys()]).toEqual([staticCacheName(IDENTITY.buildId)]);
    expect(sw.stored()).toEqual([url]);
  });

  it('stores no build file the server marked no-store or private, and no failed answer (T-SW-9)', async () => {
    for (const [status, control] of [
      [200, 'no-store'],
      [200, 'private, max-age=60'],
      [404, 'public'],
      [500, 'public'],
    ] as const) {
      const sw = worker({
        network: () =>
          Promise.resolve(
            new Response(status === 200 ? 'x' : null, {
              status,
              headers: { 'cache-control': control },
            }),
          ),
      });
      await sw.dispatchFetch(`${ORIGIN}/_next/static/chunks/a.js`);
      expect(sw.stored(), `${String(status)} ${control}`).toEqual([]);
    }
  });

  it('deletes the caches of other builds on activation, keeps others’ caches, and enables preload (T-SW-10)', async () => {
    const sw = worker({});
    for (const name of [
      `${CACHE_PREFIX}static-old-build`,
      staticCacheName(IDENTITY.buildId),
      'someone-else',
    ]) {
      sw.stores.set(name, new FakeCache());
    }
    await sw.dispatch('activate');
    expect([...sw.stores.keys()].sort()).toEqual([
      staticCacheName(IDENTITY.buildId),
      'someone-else',
    ]);
    expect(sw.state.preload).toBe(1);
    expect(sw.state.unregistered).toBe(0);
  });

  it('switched off (the ops fallback): takes over at once on install, so a broken worker is replaced without the page (T-SW-11a, review M2)', async () => {
    const sw = worker({ enabled: false });
    await sw.dispatch('install');
    expect(sw.state.skipped).toBe(1);
  });

  it('switched off: cleans up on install already, for the takeover can be held back by an open page (T-SW-11b, G-HO-018-FLAKE-3)', async () => {
    const sw = worker({ enabled: false });
    sw.stores.set(staticCacheName(IDENTITY.buildId), new FakeCache());
    sw.stores.set(KEPT_CACHE, new FakeCache());
    sw.stores.set('someone-else', new FakeCache());
    await sw.dispatch('install');
    expect(sw.state.unregistered).toBe(1);
    expect([...sw.stores.keys()]).toEqual(['someone-else']);
  });

  it('a normal build touches neither the registration nor a cache on install (T-SW-11c)', async () => {
    const sw = worker({});
    sw.stores.set(`${CACHE_PREFIX}static-old`, new FakeCache());
    await sw.dispatch('install');
    expect(sw.state).toEqual({ skipped: 0, unregistered: 0, preload: 0 });
    expect([...sw.stores.keys()]).toEqual([`${CACHE_PREFIX}static-old`]);
  });

  it('switched off (the ops fallback): deletes every cache of this app, unregisters, intercepts nothing (T-SW-11)', async () => {
    const sw = worker({ enabled: false });
    sw.stores.set(staticCacheName(IDENTITY.buildId), new FakeCache());
    sw.stores.set(`${CACHE_PREFIX}static-old`, new FakeCache());
    await sw.dispatch('activate');
    expect([...sw.stores.keys()]).toEqual([]);
    expect(sw.state.unregistered).toBe(1);
    expect(await sw.dispatchFetch(`${ORIGIN}/home`, { mode: 'navigate' })).toBeUndefined();
    expect(await sw.dispatchFetch(`${ORIGIN}/_next/static/a.js`)).toBeUndefined();
  });

  it('is served never cached, with a same-origin-only worker CSP', () => {
    expect(SERVICE_WORKER_HEADERS['cache-control']).toContain('no-store');
    expect(SERVICE_WORKER_HEADERS['content-type']).toMatch(/^text\/javascript/);
    expect(SERVICE_WORKER_HEADERS['content-security-policy']).toContain("connect-src 'self'");
    expect(SERVICE_WORKER_HEADERS['content-security-policy']).not.toContain('*');
  });

  it('keeps a cache name to safe characters whatever the build id', () => {
    expect(staticCacheName('a/b c?d')).toBe(`${CACHE_PREFIX}static-a_b_c_d`);
  });
});

/**
 * FIX-HO-019 plan D-1, D-4, D-7 (T-SW-K*): the worker shows the reads the page kept, only when a
 * navigation to `/property` or `/history` failed; it checks each record and never writes one.
 */
describe('the offline fallback with kept reads (FIX-HO-019)', () => {
  const NOW = Date.parse('2026-12-01T12:00:00.000Z');
  const HOME = property.property_id;
  const offlineNetwork = () => Promise.reject(new TypeError('offline'));

  function historyOf(propertyId: string): KeptPage {
    const parsed = parseHistoryPage(historyPage([wireEntry()]), P);
    if (parsed.kind !== 'page') throw new Error('fixture unreadable');
    return keptServiceHistory(
      propertyId,
      { zone: 'America/Chicago', entries: parsed.page.entries, more: false },
      NOW,
    );
  }

  interface Raw {
    readonly key: string;
    readonly body: string;
  }

  /** A worker whose kept cache holds these records, as the page writes them. */
  function keptWorker(records: readonly (KeptPage | Raw)[], now = NOW) {
    const sw = worker({ network: offlineNetwork, now });
    const cache = new FakeCache();
    for (const record of records) {
      if ('body' in record) {
        cache.entries.set(`${ORIGIN}${record.key}`, new Response(record.body));
      } else {
        cache.entries.set(
          `${ORIGIN}${keptPath(record.kind, record.propertyId)}`,
          new Response(JSON.stringify({ ...record, owner: 'a'.repeat(64), v: 1 })),
        );
      }
    }
    sw.stores.set(KEPT_CACHE, cache);
    return { sw, cache };
  }

  const open = async (sw: ReturnType<typeof worker>, path: string) => {
    const answer = await sw.dispatchFetch(`${ORIGIN}${path}`, { mode: 'navigate' });
    return { answer, html: (await answer?.text()) ?? '' };
  };

  it('T-SW-K1 a kept summary: shown with its last-confirmed time, no script, the strict CSP, nothing stored', async () => {
    const summary = keptPropertySummary(property, NOW);
    const { sw, cache } = keptWorker([summary]);
    const { answer, html } = await open(sw, `/property?property=${HOME}`);
    expect(answer?.status).toBe(503);
    expect(answer?.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(answer?.headers.get('cache-control')).toBe('no-store');
    expect(html).toContain('You are offline');
    expect(html).toContain(
      `This is what Fixora last confirmed on ${summary.confirmedText}. It may be out of date.`,
    );
    expect(html).toContain('1 Test Lane, Testville, ZZ 00000');
    expect(html).not.toContain('<script');
    // the worker stores nothing and writes no kept record
    expect(cache.entries.size).toBe(1);
    expect([...sw.stores.keys()]).toEqual([KEPT_CACHE]);
  });

  it('T-SW-K2 the kept history, with a link to the kept summary of the same home', async () => {
    const { sw } = keptWorker([keptPropertySummary(property, NOW), historyOf(HOME)]);
    const { html } = await open(sw, `/history?property=${HOME}`);
    expect(html).toContain('Service history');
    expect(html).toContain('Corroded valve seat under the kitchen sink');
    expect(html).toContain(`href="/property?property=${HOME}"`);
    const summary = await open(sw, `/property?property=${HOME}`);
    expect(summary.html).toContain(`href="/history?property=${HOME}"`);
  });

  it('T-SW-K3 every kept value is escaped text: a record cannot add markup or script', async () => {
    const summary = keptPropertySummary(property, NOW);
    const hostile: KeptPage = {
      ...summary,
      heading: '<img src=x onerror=alert(1)>',
      blocks: [
        {
          heading: '"><script>alert(1)</script>',
          items: [{ label: '<b>', text: "a & 'b'" }],
        },
      ],
    };
    const { sw } = keptWorker([hostile]);
    const { html } = await open(sw, `/property?property=${HOME}`);
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<b>');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).toContain('a &amp; &#39;b&#39;');
  });

  it('T-SW-K4 a record past its keep-until instant is deleted and not shown (D-4)', async () => {
    const { sw, cache } = keptWorker([keptPropertySummary(property, NOW)], NOW + KEEP_AT_MOST_MS);
    const { html } = await open(sw, `/property?property=${HOME}`);
    expect(html).not.toContain('Test Lane');
    expect(html).toContain('Fixora needs a connection to show this page.');
    expect(cache.entries.size).toBe(0);
  });

  it('T-SW-K5 an unreadable record, another version or another home is deleted and not shown', async () => {
    const other = '99999999-9999-4999-8999-999999999999';
    const { sw, cache } = keptWorker([
      {
        key: keptPath('property', HOME),
        body: JSON.stringify({ ...keptPropertySummary(property, NOW), v: 2 }),
      },
      { key: keptPath('history', HOME), body: '{broken' },
      {
        key: keptPath('property', other),
        body: JSON.stringify({ ...keptPropertySummary(property, NOW), v: 1 }),
      },
    ]);
    for (const path of [
      `/property?property=${HOME}`,
      `/history?property=${HOME}`,
      `/property?property=${other}`,
    ]) {
      const { html } = await open(sw, path);
      expect(html, path).not.toContain('Test Lane');
    }
    expect(cache.entries.size).toBe(0);
  });

  it('T-SW-K6 the homes kept on the device are listed on /property and /history without a home', async () => {
    const { sw } = keptWorker([keptPropertySummary(property, NOW), historyOf(HOME)]);
    for (const path of ['/property', '/history/']) {
      const { html } = await open(sw, path);
      expect(html, path).toContain('Homes kept on this device');
      expect(html, path).toContain('1 Test Lane, Testville, ZZ 00000');
      expect(html, path).toContain(`href="/history?property=${HOME}"`);
      expect(html, path).not.toContain('<script');
    }
  });

  it('T-SW-K7 kept reads appear on no other page, and a malformed home id gets the plain offline page', async () => {
    const { sw } = keptWorker([keptPropertySummary(property, NOW), historyOf(HOME)]);
    for (const path of [
      '/home',
      `/property/equipment?property=${HOME}`,
      `/notifications?property=${HOME}`,
      `/maintenance?property=${HOME}`,
      '/property?property=not-a-uuid',
    ]) {
      const { html } = await open(sw, path);
      expect(html, path).not.toContain('Test Lane');
      expect(html, path).not.toContain('Corroded');
      expect(html, path).toContain('Fixora needs a connection to show this page.');
    }
  });

  it('T-SW-K8 nothing kept (after sign-out): the plain offline page; with the network the page itself is served', async () => {
    const sw = worker({ network: offlineNetwork, now: NOW });
    const { html } = await open(sw, `/property?property=${HOME}`);
    expect(html).toContain('Fixora needs a connection to show this page.');
    expect([...sw.stores.keys()]).toEqual([]);
    const { cache } = keptWorker([keptPropertySummary(property, NOW)]);
    const live = worker({ now: NOW });
    live.stores.set(KEPT_CACHE, cache);
    const answer = await live.dispatchFetch(`${ORIGIN}/property?property=${HOME}`, {
      mode: 'navigate',
    });
    expect(await answer?.text()).toBe(`body of ${ORIGIN}/property?property=${HOME}`);
  });

  it('T-SW-K9 a new build activating deletes the kept reads (a format it may not read, D-4)', async () => {
    const { sw } = keptWorker([keptPropertySummary(property, NOW)]);
    await sw.dispatch('activate');
    expect(sw.stores.has(KEPT_CACHE)).toBe(false);
  });

  it('T-SW-K10 a record with no owner tag or a malformed one is deleted and not shown (review m-d)', async () => {
    const summary = keptPropertySummary(property, NOW);
    for (const owner of [undefined, 'not-a-tag', 'A'.repeat(64), 'a'.repeat(63), 42]) {
      const { sw, cache } = keptWorker([
        {
          key: keptPath('property', HOME),
          body: JSON.stringify({ ...summary, ...(owner === undefined ? {} : { owner }), v: 1 }),
        },
      ]);
      const { html } = await open(sw, `/property?property=${HOME}`);
      expect(html, String(owner)).not.toContain('Test Lane');
      expect(cache.entries.size, String(owner)).toBe(0);
    }
  });
});
