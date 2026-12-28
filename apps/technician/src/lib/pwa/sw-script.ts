import { type BuildIdentity, workerIdentityDocument } from './identity';

/**
 * The technician service worker (FIX-TECH-015 D2 to D4; the FIX-HO-018 worker with the technician's
 * cache names), served by `app/sw.js/route.ts`. Hand-written, no library. Its whole job is the
 * install and update lifecycle, one versioned cache of Next's content-hashed build files, and a
 * static offline page for a failed navigation.
 *
 * What it does (Client Experience Standard section 10):
 *
 * - `/_next/static/**` (same origin, GET, no query, a 200 basic response that does not say
 *   `no-store` or `private`): cache-first, in a cache named after this build; the files are
 *   content-hashed build output and hold no personal data.
 * - A navigation: network-first, NEVER stored (the brief page and every job page included). When
 *   the network fails, an inline offline page with no script and its own strict CSP is returned (it
 *   is built here, not cached, so it cannot hold a person's data or a stale nonce).
 * - Everything else is not intercepted at all (`respondWith` is never called): every cross-origin
 *   request (the API with the job context, findings, scope, approvals, price, payment, eligibility,
 *   credentials and the diagnostic brief; signed uploads to storage; the identity provider), every
 *   non-GET request, framework data requests, `/sw.js`, `/version`, `/health`, the manifest and the
 *   icons. So nothing on the never-cache list of section 10, and never the brief (Technician App
 *   Specification amendment of 2026-11-15), can reach a cache.
 *
 * What it never does: store an API response, a page, a signed media link, a photo or any other
 * response; call `skipWaiting` on its own (only on a `SKIP_WAITING` message, which the page sends
 * only when the person chooses to update outside a critical workflow and with no pending queue);
 * claim open pages; handle push, notification, sync or periodic-sync events (the offline queue is
 * replayed by the page, FIX-TECH-016 D-7).
 *
 * `serviceWorkerScript` puts the build (app, version, build id; nothing that changes on a restart)
 * first, so every build serves different bytes and the browser sees an update, and a restart of the
 * same build serves the same bytes (FIX-HO-018 review M1). The body is plain ES2020 in a string: the
 * unit tests run it in a sandbox with fake caches and clients (`sw-script.test.ts`).
 */

/** Every cache this app ever creates starts with this; activation deletes any other of ours. */
export const CACHE_PREFIX = 'fixora-technician-';

/** The page sends this to the waiting worker only on the person's "Update now". */
export const SKIP_WAITING_MESSAGE = 'FIXORA_SKIP_WAITING';

const CACHE_SAFE = /[^A-Za-z0-9._-]/g;

export function staticCacheName(buildId: string): string {
  return `${CACHE_PREFIX}static-${buildId.replace(CACHE_SAFE, '_').slice(0, 64)}`;
}

/** The offline page: no script, no external resource, no data; its own CSP forbids everything else. */
const OFFLINE_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>You are offline - Fixora</title><style>body{font-family:system-ui,-apple-system,'Segoe UI',sans-serif;line-height:1.5;color:#1b1f24;margin:0}main{max-width:40rem;margin:0 auto;padding:1rem}a{color:#086450}</style></head><body><main><h1>You are offline</h1><p>Fixora needs a connection to show this page. Nothing you have already sent is lost.</p><p><a href="">Try again</a></p></main></body></html>`;

const OFFLINE_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/** The worker's body. `BUILD`, `ENABLED`, `STATIC_CACHE` and the constants are defined before it. */
const BODY = String.raw`
async function deleteCaches() {
  var names = await caches.keys();
  await Promise.all(
    names
      .filter(function (name) {
        return name.indexOf(CACHE_PREFIX) === 0 && (!ENABLED || name !== STATIC_CACHE);
      })
      .map(function (name) {
        return caches.delete(name);
      }),
  );
}

self.addEventListener('install', function (event) {
  // a new build waits until the person chooses to update (section 11); the switched-off worker
  // takes over at once, so it can remove a broken one even when the page's scripts cannot run
  if (!ENABLED) {
    self.skipWaiting();
    // G-HO-018-FLAKE-3: a request of an open page can hold the takeover back until the old worker
    // has been idle for 30 seconds, so the clean-up does not wait for it. Only our caches and the
    // registration go: unsent work is in the page's storage, which a worker cannot reach. The
    // answer is not awaited: the browser removes the registration after this install has ended
    self.registration.unregister().catch(function () {});
    event.waitUntil(deleteCaches().catch(function () {}));
  }
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    (async function () {
      await deleteCaches();
      if (!ENABLED) {
        await self.registration.unregister();
        return;
      }
      if (self.registration.navigationPreload) {
        try {
          await self.registration.navigationPreload.enable();
        } catch (error) {
          // preload is an optimisation only
        }
      }
    })(),
  );
});

self.addEventListener('message', function (event) {
  var source = event.source;
  var sameOrigin =
    source && typeof source.url === 'string' && new URL(source.url).origin === self.location.origin;
  if (sameOrigin && event.data && event.data.type === SKIP_WAITING) self.skipWaiting();
});

function storable(response) {
  if (!response || response.status !== 200 || response.type !== 'basic') return false;
  var control = (response.headers.get('cache-control') || '').toLowerCase();
  return control.indexOf('no-store') === -1 && control.indexOf('private') === -1;
}

function offline() {
  return new Response(OFFLINE_HTML, {
    status: 503,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-security-policy': OFFLINE_CSP,
      'x-content-type-options': 'nosniff',
    },
  });
}

async function staticFirst(request) {
  var cache = await caches.open(STATIC_CACHE);
  var hit = await cache.match(request);
  if (hit) return hit;
  var response = await fetch(request);
  if (storable(response)) {
    try {
      await cache.put(request, response.clone());
    } catch (error) {
      // a full or unavailable cache never fails the request
    }
  }
  return response;
}

async function navigate(event) {
  try {
    var preloaded = await event.preloadResponse;
    if (preloaded) return preloaded;
    return await fetch(event.request);
  } catch (error) {
    return offline();
  }
}

self.addEventListener('fetch', function (event) {
  if (!ENABLED) return;
  var request = event.request;
  if (request.method !== 'GET') return;
  var url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.mode === 'navigate') {
    event.respondWith(navigate(event));
    return;
  }
  if (url.pathname.indexOf('/_next/static/') === 0 && url.search === '') {
    event.respondWith(staticFirst(request));
  }
});
`;

export interface ServiceWorkerOptions {
  readonly enabled: boolean;
}

export function serviceWorkerScript(
  identity: BuildIdentity,
  options: ServiceWorkerOptions,
): string {
  return [
    `/* Fixora technician service worker (FIX-TECH-015). Generated per build; never cached. */`,
    `'use strict';`,
    `var BUILD = ${JSON.stringify(workerIdentityDocument(identity))};`,
    `var ENABLED = ${options.enabled ? 'true' : 'false'};`,
    `var CACHE_PREFIX = ${JSON.stringify(CACHE_PREFIX)};`,
    `var STATIC_CACHE = ${JSON.stringify(staticCacheName(identity.buildId))};`,
    `var SKIP_WAITING = ${JSON.stringify(SKIP_WAITING_MESSAGE)};`,
    `var OFFLINE_HTML = ${JSON.stringify(OFFLINE_HTML)};`,
    `var OFFLINE_CSP = ${JSON.stringify(OFFLINE_CSP)};`,
    BODY,
  ].join('\n');
}

/** The headers of `/sw.js` (the proxy does not run on it): never cached, a worker-only CSP. */
export const SERVICE_WORKER_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  'content-type': 'text/javascript; charset=utf-8',
  'cache-control': 'no-store, max-age=0',
  'content-security-policy':
    "default-src 'self'; script-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
});
