import { type BuildIdentity, workerIdentityDocument } from './identity';

/**
 * The homeowner service worker (FIX-HO-018 D2 to D4), served by `app/sw.js/route.ts`. Hand-written,
 * no library. Its whole job is the install and update lifecycle, one versioned cache of Next's
 * content-hashed build files, and a static offline page for a failed navigation.
 *
 * What it does (Client Experience Standard section 10, OD-W7-20 option A; this worker caches no data read):
 *
 * - `/_next/static/**` (same origin, GET, a 200 basic response that does not say `no-store`):
 *   cache-first, in a cache named after this build; the files are content-hashed build output and
 *   hold no personal data.
 * - A navigation: network-first, NEVER stored. When the network fails, an inline offline page with
 *   no script and its own strict CSP is returned (it is built here, not cached, so it cannot hold a
 *   person's data or a stale nonce).
 * - Everything else is not intercepted at all (`respondWith` is never called): every cross-origin
 *   request (the API, signed uploads to storage, the identity provider), every non-GET request,
 *   framework data requests, `/sw.js`, `/version`, `/health`, the manifest and the icons.
 *
 * FIX-HO-019 (plan D-1, D-7; OD-W7-20 option A): when a navigation to `/property` or `/history` fails,
 * the fallback shows the reads the PAGE kept on the device (`lib/offline/kept-reads.ts`: the property
 * summary and the service history text, in the `fixora-homeowner-kept-v1` cache), as escaped text in
 * the same no-script page, each with the time Fixora last confirmed it. The worker only reads those
 * records: it checks each one (version, kind, home, shape, `keepUntil`) and deletes one that is
 * unreadable or past its time; it never writes one and never stores a response.
 *
 * What it never does: store an API response, a page, a signed media link or any other response;
 * call `skipWaiting` on its own (only on a `SKIP_WAITING` message, which the page sends only when
 * the person chooses to update); claim open pages; handle push, notification or sync events.
 *
 * `serviceWorkerScript` puts the build (app, version, build id; nothing that changes on a restart)
 * first, so every build serves different bytes and the browser sees an update, and a restart of the
 * same build serves the same bytes (review M1). The body is plain ES2020 in a string: the unit tests run it in a
 * sandbox with fake caches and clients (`sw-script.test.ts`).
 */

/** Every cache this app ever creates starts with this; activation deletes any other of ours. */
export const CACHE_PREFIX = 'fixora-homeowner-';

/** The page sends this to the waiting worker only on the person's "Update now". */
export const SKIP_WAITING_MESSAGE = 'FIXORA_SKIP_WAITING';

const CACHE_SAFE = /[^A-Za-z0-9._-]/g;

/**
 * The cache of the reads kept for offline viewing (FIX-HO-019 D-3). Its name starts with the prefix,
 * so a new build's activation and the switched-off worker delete it like any other (D-4).
 */
export const KEPT_VERSION = 1;
export const KEPT_CACHE = `${CACHE_PREFIX}kept-v${String(KEPT_VERSION)}`;
/** The same-origin path under which each kept read is stored: `<path><kind>/<property id>`. */
export const KEPT_PATH = `/__kept/v${String(KEPT_VERSION)}/`;

export function staticCacheName(buildId: string): string {
  return `${CACHE_PREFIX}static-${buildId.replace(CACHE_SAFE, '_').slice(0, 64)}`;
}

/** The offline page: no script, no external resource, no data; its own CSP forbids everything else. */
const PAGE_HEAD = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>You are offline - Fixora</title><style>body{font-family:system-ui,-apple-system,'Segoe UI',sans-serif;line-height:1.5;color:#1b1f24;margin:0}main{max-width:40rem;margin:0 auto;padding:1rem}a{color:#086450;display:inline-flex;align-items:center;min-height:44px;min-width:44px}dt{font-weight:600}dd{margin:0 0 .5rem 0;white-space:pre-wrap;overflow-wrap:anywhere}.kept{border:2px dashed #6b7280;padding:.5rem 1rem}</style></head><body><main>`;
const PAGE_TAIL = `<p><a href="">Try again</a></p></main></body></html>`;
const OFFLINE_HTML = `${PAGE_HEAD}<h1>You are offline</h1><p>Fixora needs a connection to show this page. Nothing you have already sent is lost.</p>${PAGE_TAIL}`;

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
    // has been idle for 30 seconds, so the clean-up does not wait for it. An unregistered worker
    // answers no later page load. Not awaited: the browser runs it after this install has ended
    self.registration.unregister().catch(function () {});
    event.waitUntil(deleteCaches().catch(function () {}));
  }
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    (async function () {
      await deleteCaches();
      if (!ENABLED) {
        // again: a page that was still open may have registered or filled a cache meanwhile, with
        // build files or with the kept home summary and service history (kept-reads.ts)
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

function offline(html) {
  return new Response(html || OFFLINE_HTML, {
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

// FIX-HO-019 D-7: the reads the page kept, shown only when a navigation failed; read, never written
var UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
var MAX_TEXT = 8200;
var MAX_HOMES = 50;

function esc(value) {
  return String(value).replace(/[&<>"']/g, function (c) {
    return c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : c === '"' ? '&quot;' : '&#39;';
  });
}

function isText(value) {
  return typeof value === 'string' && value.length <= MAX_TEXT;
}

function readable(record, kind, id) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return false;
  if (record.v !== KEPT_VERSION || record.kind !== kind || record.propertyId !== id) return false;
  if (typeof record.owner !== 'string' || !/^[0-9a-f]{64}$/.test(record.owner)) return false;
  if (!isText(record.heading) || !isText(record.confirmedText)) return false;
  if (record.name !== null && !isText(record.name)) return false;
  if (typeof record.keepUntil !== 'string' || !(Date.parse(record.keepUntil) > Date.now())) return false;
  if (!Array.isArray(record.blocks) || record.blocks.length > 1000) return false;
  return record.blocks.every(function (block) {
    return (
      block &&
      (block.heading === null || isText(block.heading)) &&
      Array.isArray(block.items) &&
      block.items.length <= 400 &&
      block.items.every(function (item) {
        return item && isText(item.label) && isText(item.text);
      })
    );
  });
}

function keptKey(kind, id) {
  return self.location.origin + KEPT_PATH + kind + '/' + id;
}

/** The record of this kind and home, or null; an unreadable or expired one is deleted. */
async function keptRecord(cache, kind, id) {
  var key = keptKey(kind, id);
  var hit = await cache.match(key);
  if (!hit) return null;
  var record = null;
  try {
    record = JSON.parse(await hit.text());
  } catch (error) {
    record = null;
  }
  if (readable(record, kind, id)) return record;
  try {
    await cache.delete(key);
  } catch (error) {
    // the record is not shown all the same
  }
  return null;
}

function keptHref(kind, id) {
  return '/' + kind + '?property=' + id;
}

function renderKept(record, other) {
  var html = '<h1>You are offline</h1><section class="kept" aria-labelledby="kept-heading">';
  html += '<p data-kept-confirmed>This is what Fixora last confirmed on ' + esc(record.confirmedText) + '. It may be out of date.</p>';
  html += '<h2 id="kept-heading">' + esc(record.heading) + '</h2>';
  record.blocks.forEach(function (block) {
    html += '<section>';
    if (block.heading !== null) html += '<h3>' + esc(block.heading) + '</h3>';
    html += '<dl>';
    block.items.forEach(function (item) {
      html += '<dt>' + esc(item.label) + '</dt><dd>' + esc(item.text) + '</dd>';
    });
    html += '</dl></section>';
  });
  html += '</section>';
  if (other) {
    html += '<p><a href="' + esc(keptHref(other.kind, other.propertyId)) + '">' +
      (other.kind === 'history' ? 'Service history kept on this device' : 'Home summary kept on this device') +
      '</a></p>';
  }
  return PAGE_HEAD + html + PAGE_TAIL;
}

async function renderIndex(cache) {
  var ids = [];
  (await cache.keys()).forEach(function (request) {
    var path = new URL(request.url).pathname;
    if (path.indexOf(KEPT_PATH) !== 0) return;
    var id = path.slice(path.lastIndexOf('/') + 1);
    if (UUID.test(id) && ids.indexOf(id) === -1 && ids.length < MAX_HOMES) ids = ids.concat([id]);
  });
  var rows = '';
  for (var i = 0; i < ids.length; i += 1) {
    var summary = await keptRecord(cache, 'property', ids[i]);
    var history = await keptRecord(cache, 'history', ids[i]);
    if (!summary && !history) continue;
    var name = summary && summary.name !== null ? summary.name : 'A home kept on this device';
    rows += '<li>' + esc(name);
    if (summary) rows += ' <a href="' + esc(keptHref('property', ids[i])) + '">Summary</a>';
    if (history) rows += ' <a href="' + esc(keptHref('history', ids[i])) + '">Service history</a>';
    rows += '</li>';
  }
  if (rows === '') return null;
  return PAGE_HEAD + '<h1>You are offline</h1><p>Fixora needs a connection to show this page. These homes are kept on this device as Fixora last confirmed them; they may be out of date.</p><ul aria-label="Homes kept on this device">' + rows + '</ul>' + PAGE_TAIL;
}

async function keptFallback(url) {
  var path = url.pathname.replace(/\/$/, '');
  var kind = path === '/property' ? 'property' : path === '/history' ? 'history' : null;
  if (kind === null || !(await caches.has(KEPT_CACHE))) return null;
  var cache = await caches.open(KEPT_CACHE);
  var id = url.searchParams.get('property');
  if (id === null) return renderIndex(cache);
  if (!UUID.test(id)) return null;
  var record = await keptRecord(cache, kind, id);
  if (!record) return null;
  var other = await keptRecord(cache, kind === 'property' ? 'history' : 'property', id);
  return renderKept(record, other);
}

async function navigate(event) {
  try {
    var preloaded = await event.preloadResponse;
    if (preloaded) return preloaded;
    return await fetch(event.request);
  } catch (error) {
    var kept = null;
    try {
      kept = await keptFallback(new URL(event.request.url));
    } catch (ignored) {
      kept = null;
    }
    return offline(kept);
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
    `/* Fixora homeowner service worker (FIX-HO-018). Generated per build; never cached. */`,
    `'use strict';`,
    `var BUILD = ${JSON.stringify(workerIdentityDocument(identity))};`,
    `var ENABLED = ${options.enabled ? 'true' : 'false'};`,
    `var CACHE_PREFIX = ${JSON.stringify(CACHE_PREFIX)};`,
    `var STATIC_CACHE = ${JSON.stringify(staticCacheName(identity.buildId))};`,
    `var SKIP_WAITING = ${JSON.stringify(SKIP_WAITING_MESSAGE)};`,
    `var OFFLINE_HTML = ${JSON.stringify(OFFLINE_HTML)};`,
    `var PAGE_HEAD = ${JSON.stringify(PAGE_HEAD)};`,
    `var PAGE_TAIL = ${JSON.stringify(PAGE_TAIL)};`,
    `var KEPT_CACHE = ${JSON.stringify(KEPT_CACHE)};`,
    `var KEPT_PATH = ${JSON.stringify(KEPT_PATH)};`,
    `var KEPT_VERSION = ${JSON.stringify(KEPT_VERSION)};`,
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
