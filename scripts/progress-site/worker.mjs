/**
 * Cloudflare Worker for the progress site (see README.md, "Cloudflare target").
 *
 * The Worker runs for `/` only (`assets.run_worker_first: ["/"]`). It serves the built page from
 * the assets binding, replaces the static live-activity placeholder with facts read from GitHub,
 * and copies the asset response headers so the edge security policy is unchanged. Every failure
 * path serves the untouched page: a missing token or an unreachable GitHub becomes a short
 * "unavailable" note inside the section, and anything unexpected returns the asset as is.
 * `createHandler` takes its clock and fetch so tests run without a network or a real clock.
 *
 * The cron trigger (`triggers.crons`) calls `scheduled`, which runs the email alerts in
 * alerts.mjs through the `ALERT_EMAIL` send-email binding. It never throws; it logs one result
 * code per run.
 */
import { runAlerts } from './alerts.mjs';
import { createGitHubClient, fetchLiveSnapshot } from './live-github.mjs';
import { createMemo, DEFAULT_TTL_MS } from './live-memo.mjs';
import { buildLiveModel } from './live-model.mjs';
import { renderLiveSection, renderLiveUnavailable } from './live-render.mjs';
import { locateLiveSlot, replaceLiveSlot } from './live-slot.mjs';
import { guardHtmlFragment } from './output-guard.mjs';

/** Headers that describe the original asset body and must not survive composition. */
export const DROPPED_HEADERS = Object.freeze(['content-length', 'etag', 'last-modified']);

export function copyAssetHeaders(headers) {
  const copy = new Headers(headers);
  for (const name of DROPPED_HEADERS) copy.delete(name);
  return copy;
}

const isHtml = (response) => /text\/html/i.test(response.headers.get('content-type') ?? '');

export function createHandler({ fetchImpl, now, ttlMs = DEFAULT_TTL_MS } = {}) {
  if (typeof fetchImpl !== 'function') throw new TypeError('fetchImpl is required');
  if (typeof now !== 'function') throw new TypeError('now is required');
  const memo = createMemo({ ttlMs, now });

  async function liveFragment(env, evidenceSha) {
    const token = env?.GITHUB_TOKEN;
    let fragment;
    if (typeof token !== 'string' || token.trim() === '') {
      fragment = renderLiveUnavailable('LIVE_TOKEN_MISSING', evidenceSha);
    } else {
      const snapshot = await memo.get(evidenceSha, async () => {
        const client = createGitHubClient({ fetchImpl, token });
        const loaded = await fetchLiveSnapshot(client, { evidenceSha });
        return { ...loaded, fetchedAtMs: now() };
      });
      fragment = snapshot.error
        ? renderLiveUnavailable(snapshot.error, evidenceSha)
        : renderLiveSection(buildLiveModel(snapshot, { nowMs: now(), evidenceSha }));
    }
    if (guardHtmlFragment(fragment).length > 0) {
      fragment = renderLiveUnavailable('LIVE_FRAGMENT_REJECTED', evidenceSha);
      if (guardHtmlFragment(fragment).length > 0) throw new Error('fallback fragment rejected');
    }
    return fragment;
  }

  return async function handle(request, env) {
    const url = new URL(request.url);
    if (request.method !== 'GET' || url.pathname !== '/') return env.ASSETS.fetch(request);
    const asset = await env.ASSETS.fetch(request);
    if (asset.status !== 200 || !isHtml(asset)) return asset;
    const fallback = asset.clone();
    try {
      const html = await asset.text();
      const slot = locateLiveSlot(html);
      if (!slot) return fallback;
      const fragment = await liveFragment(env, slot.evidenceSha);
      return new Response(replaceLiveSlot(html, slot, fragment), {
        status: 200,
        headers: copyAssetHeaders(asset.headers),
      });
    } catch {
      return fallback;
    }
  };
}

/**
 * The cron entry. `loadEmailMessage` resolves the runtime's EmailMessage class; it is injected so
 * tests never import the `cloudflare:email` module, which exists only inside the Workers runtime.
 */
export function createScheduledHandler({ fetchImpl, loadEmailMessage, log = console.log } = {}) {
  if (typeof fetchImpl !== 'function') throw new TypeError('fetchImpl is required');
  if (typeof loadEmailMessage !== 'function') throw new TypeError('loadEmailMessage is required');
  return async function scheduled(controller, env) {
    // Without the runtime email class, email fails per recipient and Telegram still goes out.
    const EmailMessage = await loadEmailMessage().catch(() => null);
    const result = await runAlerts({
      env,
      scheduledMs: controller.scheduledTime,
      EmailMessage,
      fetchImpl,
      loadSnapshot: (token) =>
        fetchLiveSnapshot(createGitHubClient({ fetchImpl, token }), { maxPullDetails: 0 }),
    });
    log(
      `progress-site alerts: ${result.code} (email ${result.email.code} ${result.email.sent}, telegram ${result.telegram.code} ${result.telegram.sent})`,
    );
    return result;
  };
}

const realFetch = (...args) => globalThis.fetch(...args);

export default {
  fetch: createHandler({ fetchImpl: realFetch, now: () => Date.now() }),
  scheduled: createScheduledHandler({
    fetchImpl: realFetch,
    loadEmailMessage: async () => (await import('cloudflare:email')).EmailMessage,
  }),
};
