/**
 * Cloudflare Worker for the progress site (see README.md, "Cloudflare target").
 *
 * The Worker runs for `/` only (`assets.run_worker_first: ["/"]`). It serves the built page from
 * the assets binding, replaces the static live placeholders (the live status and the "Now" tile in
 * the status view, and the live activity details) with facts read from GitHub, and copies the asset response headers so the edge security policy is unchanged. Every failure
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
import {
  renderLiveNow,
  renderLiveNowUnavailable,
  renderLiveSection,
  renderLiveStatus,
  renderLiveStatusUnavailable,
  renderLiveUnavailable,
} from './live-render.mjs';
import { NOW_LIVE_ID, STATUS_LIVE_ID, locateLiveSlot, replaceLiveSlot } from './live-slot.mjs';
import { guardHtmlFragment } from './output-guard.mjs';

/** Headers that describe the original asset body and must not survive composition. */
export const DROPPED_HEADERS = Object.freeze(['content-length', 'etag', 'last-modified']);

export function copyAssetHeaders(headers) {
  const copy = new Headers(headers);
  for (const name of DROPPED_HEADERS) copy.delete(name);
  return copy;
}

const isHtml = (response) => /text\/html/i.test(response.headers.get('content-type') ?? '');

/**
 * The longest `/` waits for the live fragments before serving the untouched page. Each GitHub
 * request is bounded by its own timeout in two waves; this bounds the whole composition, so a
 * stalled subrequest can never leave the page spinning.
 */
export const DEFAULT_DEADLINE_MS = 8000;

export function createHandler({
  fetchImpl,
  now,
  ttlMs = DEFAULT_TTL_MS,
  deadlineMs = DEFAULT_DEADLINE_MS,
} = {}) {
  if (typeof fetchImpl !== 'function') throw new TypeError('fetchImpl is required');
  if (typeof now !== 'function') throw new TypeError('now is required');
  const memo = createMemo({ ttlMs, now });

  /** A rendered fragment that passed the output guard, or its "unavailable" form. */
  function guarded(fragment, unavailable) {
    if (guardHtmlFragment(fragment).length === 0) return fragment;
    const fallback = unavailable('LIVE_FRAGMENT_REJECTED');
    if (guardHtmlFragment(fallback).length > 0) throw new Error('fallback fragment rejected');
    return fallback;
  }

  /**
   * The live fragments from one snapshot: the activity details, the compact status and the "Now"
   * slot. `nowSlot` is null when there is no snapshot, so its hidden placeholder stays as built.
   */
  async function liveFragments(env, evidenceSha) {
    const activityUnavailable = (code) => renderLiveUnavailable(code, evidenceSha);
    const statusUnavailable = (code) => renderLiveStatusUnavailable(code, evidenceSha);
    const nowUnavailable = (code) => renderLiveNowUnavailable(code, evidenceSha);
    const token = env?.GITHUB_TOKEN;
    let activity;
    let status;
    let nowSlot = null;
    if (typeof token !== 'string' || token.trim() === '') {
      activity = activityUnavailable('LIVE_TOKEN_MISSING');
      status = statusUnavailable('LIVE_TOKEN_MISSING');
    } else {
      const snapshot = await memo.get(evidenceSha, async () => {
        const client = createGitHubClient({ fetchImpl, token });
        const loaded = await fetchLiveSnapshot(client, { evidenceSha });
        return { ...loaded, fetchedAtMs: now() };
      });
      if (snapshot.error) {
        activity = activityUnavailable(snapshot.error);
        status = statusUnavailable(snapshot.error);
      } else {
        const model = buildLiveModel(snapshot, { nowMs: now(), evidenceSha });
        activity = renderLiveSection(model);
        status = renderLiveStatus(model);
        nowSlot = renderLiveNow(model);
      }
    }
    return {
      activity: guarded(activity, activityUnavailable),
      status: guarded(status, statusUnavailable),
      nowSlot: nowSlot === null ? null : guarded(nowSlot, nowUnavailable),
    };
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
      let timer;
      const deadline = new Promise((resolve) => {
        timer = setTimeout(() => resolve(null), deadlineMs);
      });
      const fragments = await Promise.race([liveFragments(env, slot.evidenceSha), deadline]);
      clearTimeout(timer);
      if (fragments === null) return fallback;
      // The status-view slots sit above the activity slot. Each is filled only when it is present
      // once, above the activity slot, with the same evidence commit; replacing from the last to
      // the first keeps the earlier offsets valid. A page without them still gets its activity.
      const replacements = [{ slot, fragment: fragments.activity }];
      for (const [id, fragment] of [
        [STATUS_LIVE_ID, fragments.status],
        [NOW_LIVE_ID, fragments.nowSlot],
      ]) {
        const found = locateLiveSlot(html, id);
        if (
          fragment !== null &&
          found?.evidenceSha === slot.evidenceSha &&
          found.end <= slot.start
        ) {
          replacements.push({ slot: found, fragment });
        }
      }
      replacements.sort((a, b) => b.slot.start - a.slot.start);
      let composed = html;
      let limit = html.length;
      for (const { slot: target, fragment } of replacements) {
        if (target.end > limit) continue; // overlapping slots: keep the later one only
        composed = replaceLiveSlot(composed, target, fragment);
        limit = target.start;
      }
      return new Response(composed, {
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
