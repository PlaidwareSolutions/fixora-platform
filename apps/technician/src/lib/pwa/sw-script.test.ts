import { runInNewContext } from 'node:vm';

import { describe, expect, it } from 'vitest';

import { buildIdentityFrom } from './identity';
import {
  CACHE_PREFIX,
  SERVICE_WORKER_HEADERS,
  SKIP_WAITING_MESSAGE,
  serviceWorkerScript,
  staticCacheName,
} from './sw-script';

/**
 * The service worker's body runs here in a sandbox with fake caches, a fake network and fake
 * clients (FIX-TECH-015 D3, D4, D10: the FIX-HO-018 T-SW-* tests over the technician's paths).
 * Acceptance criterion 3: no never-cache response, and never the diagnostic brief, is ever stored;
 * only same-origin `/_next/static/` build files are.
 */

const ORIGIN = 'https://technician.example.test';
const API = 'https://api.example.test';
const STORAGE = 'https://storage.example.test';
const IDENTITY = buildIdentityFrom({
  version: 'abc123',
  buildId: 'build-1',
  deployedAt: '2026-11-24T10:00:00.000Z',
});

type Handler = (event: Record<string, unknown>) => void;

class FakeCache {
  readonly entries = new Map<string, Response>();
  match(request: Request): Promise<Response | undefined> {
    return Promise.resolve(this.entries.get(request.url)?.clone());
  }
  put(request: Request, response: Response): Promise<void> {
    this.entries.set(request.url, response);
    return Promise.resolve();
  }
}

function worker(options: { enabled?: boolean; network?: (request: Request) => Promise<Response> }) {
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
  };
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

  it('handles no push, notification, sync or periodic-sync event and asks for no permission (D4)', () => {
    const { handlers } = worker({});
    expect([...handlers.keys()].sort()).toEqual(['activate', 'fetch', 'install', 'message']);
    const script = serviceWorkerScript(IDENTITY, { enabled: true });
    for (const word of [
      'push',
      'Notification',
      'showNotification',
      'pushManager',
      'clients.claim',
      "'sync'",
      'periodicsync',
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
    await sw.dispatch('message', { data: { type: 'OTHER' }, source: { url: `${ORIGIN}/jobs` } });
    await sw.dispatch('message', {
      data: { type: SKIP_WAITING_MESSAGE },
      source: { url: 'https://evil.example.test/' },
    });
    await sw.dispatch('message', { data: { type: SKIP_WAITING_MESSAGE }, source: undefined });
    expect(sw.state.skipped).toBe(0);
    await sw.dispatch('message', {
      data: { type: SKIP_WAITING_MESSAGE },
      source: { url: `${ORIGIN}/offers` },
    });
    expect(sw.state.skipped).toBe(1);
  });

  it('never intercepts the API, signed uploads, the provider or any other origin (T-SW-4)', async () => {
    const sw = worker({});
    for (const url of [
      `${API}/api/v1/me/organization-memberships`,
      `${API}/api/v1/technician/work-orders/x/findings`,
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

  it('never sees, so never stores, anything on the never-cache list or the diagnostic brief (AC-3, D3)', async () => {
    const sw = worker({});
    const job = '11111111-1111-4111-8111-111111111111';
    // each is an API answer or a signed storage link: another origin, never intercepted
    for (const url of [
      `${API}/api/v1/technician/service-requests/${job}/diagnostic-brief`,
      `${API}/api/v1/technician/work-orders/${job}/scope`,
      `${API}/api/v1/technician/work-orders/${job}/scope-changes`,
      `${API}/api/v1/technician/work-orders/${job}/completion`,
      `${API}/api/v1/me/technician/credential-status`,
      `${API}/api/v1/contractors/x/technicians/me`,
      `${API}/api/v1/manage/work-orders`,
      `${STORAGE}/work-order-evidence/${job}/photo.jpg?X-Amz-Signature=abc&X-Amz-Expires=300`,
    ]) {
      expect(await sw.dispatchFetch(url), url).toBeUndefined();
    }
    // the brief page itself is a navigation: answered from the network, never stored
    await sw.dispatchFetch(`${ORIGIN}/jobs/${job}/brief`, { mode: 'navigate' });
    await sw.dispatchFetch(`${ORIGIN}/jobs/${job}/scope`, { mode: 'navigate' });
    expect(sw.stored()).toEqual([]);
  });

  it('never intercepts a non-GET or a same-origin request that is not a build file or a page (T-SW-5)', async () => {
    const sw = worker({});
    for (const [url, method] of [
      [`${ORIGIN}/home`, 'POST'],
      [`${ORIGIN}/_next/static/chunk.js`, 'POST'],
      [`${ORIGIN}/jobs?_rsc=1a2b`, 'GET'],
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
    await sw.dispatchFetch(`${ORIGIN}/jobs/11111111-1111-4111-8111-111111111111/brief`, {
      mode: 'navigate',
    });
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
      'fixora-homeowner-static-x',
    ]) {
      sw.stores.set(name, new FakeCache());
    }
    await sw.dispatch('activate');
    expect([...sw.stores.keys()].sort()).toEqual([
      'fixora-homeowner-static-x',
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
    for (const name of [staticCacheName(IDENTITY.buildId), `${CACHE_PREFIX}static-old`, 'other'])
      sw.stores.set(name, new FakeCache());
    await sw.dispatch('install');
    expect(sw.state.unregistered).toBe(1);
    expect([...sw.stores.keys()]).toEqual(['other']);
  });

  it('a normal build touches neither the registration nor a cache on install (T-SW-11c)', async () => {
    const sw = worker({});
    sw.stores.set(`${CACHE_PREFIX}static-old`, new FakeCache());
    await sw.dispatch('install');
    expect(sw.state).toEqual({ skipped: 0, unregistered: 0, preload: 0 });
    expect([...sw.stores.keys()]).toEqual([`${CACHE_PREFIX}static-old`]);
  });

  it('names no storage that holds unsent work, switched on or off (T-SW-11d)', () => {
    for (const enabled of [true, false])
      expect(serviceWorkerScript(IDENTITY, { enabled })).not.toMatch(
        /indexedDB|localStorage|sessionStorage|cookieStore|navigator\.storage|clear-site-data/i,
      );
    // a header could clear the device's storage too
    expect(JSON.stringify(SERVICE_WORKER_HEADERS)).not.toMatch(/clear-site-data/i);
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
