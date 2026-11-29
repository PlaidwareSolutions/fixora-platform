/**
 * Renders the live-activity view model to the HTML fragment the Worker injects (Worker only;
 * see README.md). Script-free, escaped throughout, links only into the Fixora repository, and
 * the same opening tag as the build's placeholder so anchors and the navigation keep working.
 * Site-authored wording here never uses a requirement lifecycle status word.
 */
import {
  LIVE_ID,
  NOW_HEADING,
  NOW_LIVE_ID,
  STATUS_LIVE_ID,
  liveSectionOpenTag,
} from './live-slot.mjs';
import { NOW_TRACK, STEP_LABELS } from './live-now.mjs';
import { relativeTime } from './live-model.mjs';
import { escapeHtml } from './markdown.mjs';
import { commitUrl, isRepositoryUrl, pullRequestUrl } from './repository.mjs';

export const LIVE_NOTE =
  'Live facts read from GitHub by the deployment layer about once a minute. This section is not part of the authoritative report, records no requirement lifecycle status, and nothing in the report below depends on it. Open pull requests are unmerged work; a requirement counts as complete only when the report on <code>main</code> records it.';

const KIND_LABELS = {
  pr_merged: 'PR merged',
  merge: 'merge to main',
  commit: 'commit to main',
  pr_opened: 'PR opened',
  ci_run: 'CI run',
};

/** The last gate before an href is written: anything outside the repository is a bug. */
export function repoHref(url) {
  if (!isRepositoryUrl(url)) throw new TypeError('link outside the repository');
  return url;
}

const link = (url, inner) =>
  url ? `<a href="${escapeHtml(repoHref(url))}" rel="noopener">${inner}</a>` : inner;
const time = (iso, nowMs) =>
  iso
    ? `<time datetime="${escapeHtml(iso)}">${escapeHtml(relativeTime(iso, nowMs))}</time>`
    : '<span>at an unknown time</span>';
const badge = (state, label) =>
  `<span class="badge badge-${escapeHtml(state)}">${escapeHtml(label)}</span>`;
const sha7 = (sha, url) =>
  link(url, `<code class="live-sha">${escapeHtml(sha.slice(0, 7))}</code>`);
const requirement = (id) => (id ? `<code class="req">${escapeHtml(id)}</code> ` : '');
const unavailable = (code) =>
  `<p class="live-unavailable">Unavailable right now: <code>${escapeHtml(code)}</code></p>`;

function panel(key, title, body, { wide = false } = {}) {
  return [
    `<div class="tile live-panel${wide ? ' live-panel-wide' : ''}" role="region" aria-labelledby="live-${key}-heading">`,
    `<h3 class="tile-label" id="live-${key}-heading">${title}</h3>`,
    body,
    '</div>',
  ].join('\n');
}

function duration(seconds) {
  if (!Number.isFinite(seconds)) return null;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return minutes > 0 ? `${minutes} min ${rest} s` : `${rest} s`;
}

function commitLink(sha) {
  try {
    return sha7(sha, commitUrl(sha));
  } catch {
    return '<code>unknown</code>';
  }
}

function renderFreshness(model) {
  const { freshness, evidenceSha } = model;
  const evidence = commitLink(evidenceSha);
  switch (freshness.state) {
    case 'match':
      return [
        `<p class="live-value">Report matches <code>main</code></p>`,
        `<p class="live-meta">The report was last synchronised at ${evidence}, the tip of <code>main</code>.</p>`,
      ].join('\n');
    case 'ahead': {
      const count = freshness.aheadBy ?? 0;
      const head = freshness.headSha ? commitLink(freshness.headSha) : '<code>unknown</code>';
      return [
        `<p class="live-value"><code>main</code> is ${count} commit${count === 1 ? '' : 's'} past the report’s last synchronisation</p>`,
        `<p class="live-meta">Since 2026-11-29 each completing pull request updates the report itself and CI checks the counts at every commit of <code>main</code>, so this is not a pending reconciliation: the report was last synchronised at ${evidence}; <code>main</code> is now at ${head}. ${link(freshness.compareUrl, 'Compare on GitHub')}.</p>`,
      ].join('\n');
    }
    case 'behind':
    case 'diverged':
      return [
        `<p class="live-value">Report evidence commit is not on <code>main</code></p>`,
        `<p class="live-meta">GitHub reports the evidence commit ${evidence} as ${escapeHtml(freshness.state)} relative to <code>main</code>. ${link(freshness.compareUrl, 'Compare on GitHub')}.</p>`,
      ].join('\n');
    default:
      return unavailable(freshness.error ?? 'LIVE_INTERNAL');
  }
}

function renderCi(model) {
  const { ci, nowMs } = model;
  if (ci.state === 'unavailable') return unavailable(ci.error ?? 'LIVE_INTERNAL');
  if (ci.state === 'none') {
    return `<p class="live-empty">No workflow run on <code>main</code> among the last 20 runs.</p>`;
  }
  const took = duration(ci.durationSec);
  const parts = [
    ci.name ? `${escapeHtml(ci.name)} run started ${time(ci.startedIso, nowMs)}` : 'run started',
    took ? `took ${escapeHtml(took)}` : null,
    ci.headSha ? `on ${commitLink(ci.headSha)}` : null,
  ].filter(Boolean);
  return [
    `<p class="live-value">${badge(ci.state, ci.label)}</p>`,
    `<p class="live-meta">${parts.join(', ')}. ${link(ci.url, 'View run')}.</p>`,
  ].join('\n');
}

const RUNWAY_LINK = '<a href="#decision-runway">founder decision runway</a>';

function renderWaiting(model) {
  const { waiting, nowMs } = model;
  if (waiting.error) return unavailable(waiting.error);
  if (waiting.items.length === 0) {
    return `<p class="live-value">Nothing is waiting on you.</p>\n<p class="live-meta">No open pull request is labelled <code>needs-owner</code> or has a review requested. Upcoming founder decisions are in the ${RUNWAY_LINK}.</p>`;
  }
  const items = waiting.items.map(
    (item) =>
      `<li class="live-item">\n<p class="live-item-title">${requirement(item.requirementId)}${link(item.url, `#${item.number}`)} ${escapeHtml(item.title)}${item.draft ? ` ${badge('draft', 'draft')}` : ''}</p>\n<p class="live-meta">${escapeHtml(item.reasons.join('; '))}, opened ${time(item.createdIso, nowMs)}.</p>\n</li>`,
  );
  return [
    `<p class="live-value">${waiting.items.length} item${waiting.items.length === 1 ? '' : 's'} waiting on you, oldest first</p>`,
    `<ul class="live-list">\n${items.join('\n')}\n</ul>`,
    `<p class="live-meta">Upcoming founder decisions are in the ${RUNWAY_LINK}.</p>`,
  ].join('\n');
}

function renderMomentum(model) {
  const { momentum, nowMs } = model;
  if (!momentum || momentum.error) return unavailable(momentum?.error ?? 'LIVE_INTERNAL');
  const head = momentum.latest
    ? `<p class="live-value">Last activity ${time(momentum.latest.iso, nowMs)}</p>\n<p class="live-meta">${escapeHtml(momentum.latest.text)}.</p>`
    : '<p class="live-value">No recent activity returned</p>';
  const limit = durationText(momentum.thresholdMs);
  const flag =
    momentum.stalled === true
      ? `<p class="live-meta">${badge('fail', 'stalled')} No activity for more than ${limit}, the agreed limit.</p>`
      : momentum.stalled === false
        ? `<p class="live-meta">${badge('pass', 'moving')} Activity within the agreed limit of ${limit}.</p>`
        : '';
  const oldest = momentum.oldest
    ? `<p class="live-meta">${momentum.openCount} open pull request${momentum.openCount === 1 ? '' : 's'}; oldest ${link(momentum.oldest.url, `#${momentum.oldest.number}`)}${momentum.oldest.draft ? ' (draft)' : ''}, opened ${time(momentum.oldest.createdIso, nowMs)}.</p>`
    : '<p class="live-meta">No open pull requests.</p>';
  return [head, flag, oldest].filter(Boolean).join('\n');
}

/** A whole-hour or whole-minute threshold as words, for example "4 hours" or "90 minutes". */
export function durationText(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return 'the limit';
  const minutes = Math.round(ms / 60_000);
  if (minutes % 60 === 0) return `${minutes / 60} hour${minutes === 60 ? '' : 's'}`;
  return `${minutes} minute${minutes === 1 ? '' : 's'}`;
}

function renderInFlight(model) {
  const { inFlight, nowMs } = model;
  if (inFlight.error) return unavailable(inFlight.error);
  if (inFlight.items.length === 0) return '<p class="live-empty">No open pull requests.</p>';
  const items = inFlight.items.map((item) => {
    const flags = [
      item.draft ? badge('draft', 'draft') : null,
      item.reconciliation ? '<span class="live-kind">reconciliation PR</span>' : null,
    ].filter(Boolean);
    const commit = item.lastCommit
      ? `<p class="live-meta">Last commit ${sha7(item.lastCommit.sha, item.lastCommit.url)} ${escapeHtml(item.lastCommit.subject)}, ${time(item.lastCommit.iso, nowMs)}.</p>`
      : '';
    return [
      '<li class="live-item">',
      `<p class="live-item-title">${requirement(item.requirementId)}${link(item.url, `#${item.number}`)} ${escapeHtml(item.title)}${flags.length ? ` ${flags.join(' ')}` : ''}</p>`,
      `<p class="live-meta">Branch ${link(item.branchUrl, `<code>${escapeHtml(item.branch)}</code>`)}, ${link(item.ci.url, badge(item.ci.state, item.ci.label))}, review: ${escapeHtml(item.review.label)}, updated ${time(item.updatedIso, nowMs)}.</p>`,
      commit,
      '</li>',
    ]
      .filter(Boolean)
      .join('\n');
  });
  return `<ul class="live-list">\n${items.join('\n')}\n</ul>`;
}

function renderFeed(model) {
  const { feed, nowMs } = model;
  if (feed.error) return unavailable(feed.error);
  if (feed.items.length === 0) return '<p class="live-empty">No recent activity returned.</p>';
  const items = feed.items.map(
    (item) =>
      `<li>${time(item.iso, nowMs)} <span class="live-kind">${escapeHtml(KIND_LABELS[item.kind] ?? 'event')}</span> ${requirement(item.requirementId)}${link(item.url, escapeHtml(item.ref))} ${escapeHtml(item.text)}</li>`,
  );
  return `<ol class="live-feed">\n${items.join('\n')}\n</ol>`;
}

/** The complete live section for a view model. */
export function renderLiveSection(model) {
  const fetched = model.fetchedIso ? ` Fetched ${time(model.fetchedIso, model.nowMs)}.` : '';
  return [
    liveSectionOpenTag(model.evidenceSha),
    `<h2 id="${LIVE_ID}-heading">Live activity</h2>`,
    `<p class="live-note">${LIVE_NOTE}${fetched}</p>`,
    '<div class="live-grid">',
    panel('waiting', 'Waiting on you', renderWaiting(model), { wide: true }),
    panel('momentum', 'Momentum', renderMomentum(model)),
    panel('freshness', 'Report freshness', renderFreshness(model)),
    panel('ci', 'CI on main', renderCi(model)),
    panel('in-flight', 'In-flight work', renderInFlight(model), { wide: true }),
    panel('feed', 'Recent activity', renderFeed(model), { wide: true }),
    '</div>',
    '</section>',
  ].join('\n');
}

/** The section shown when live data cannot be produced; the rest of the page is untouched. */
export function renderLiveUnavailable(code, evidenceSha) {
  return [
    liveSectionOpenTag(evidenceSha),
    `<h2 id="${LIVE_ID}-heading">Live activity</h2>`,
    `<p class="live-note">${LIVE_NOTE}</p>`,
    `<p class="live-unavailable">Live activity is unavailable right now: <code>${escapeHtml(String(code))}</code>. The report below is unaffected.</p>`,
    '</section>',
  ].join('\n');
}

/* Compact live status for the status view at the top of the page. */

const STATUS_WAITING_SHOWN = 3;

function statusTile(key, label, value, meta) {
  return [
    `<div class="tile status-tile status-live-${key}" role="group" aria-labelledby="status-${key}-label">`,
    `<p class="tile-label" id="status-${key}-label">${label}</p>`,
    `<p class="status-value">${value}</p>`,
    meta ? `<p class="tile-hint">${meta}</p>` : '',
    '</div>',
  ]
    .filter(Boolean)
    .join('\n');
}

function nowTrack(item) {
  const steps = NOW_TRACK.map((step, index) => {
    const label = escapeHtml(STEP_LABELS[step]);
    if (item.trackIndex < 0 || index > item.trackIndex) {
      return `<li class="now-step now-later">${label}</li>`;
    }
    if (index < item.trackIndex) {
      return `<li class="now-step now-past"><span aria-hidden="true">✓ </span>${label}<span class="visually-hidden"> (finished)</span></li>`;
    }
    return `<li class="now-step now-current" aria-current="step">${label}<span class="visually-hidden"> (current step)</span></li>`;
  });
  // Waiting with no track step in the recent log: no step is current, and the note says why.
  const note = item.paused
    ? '<p class="tile-hint now-track-note"><span class="live-kind">Paused</span> No step of the track in the recent log; the work waits on the question above.</p>\n'
    : '';
  const label = item.paused ? 'Requirement steps, none current' : 'Requirement steps';
  return `${note}<ol class="now-track${item.paused ? ' now-track-paused' : ''}" aria-label="${label}">\n${steps.join('\n')}\n</ol>`;
}

/** The "Now" tile under the status view's wave row; empty when no open pull request carries a block. */
function statusNow(model) {
  const item = model.now?.item;
  if (!item) return '';
  const { nowMs } = model;
  const subject = item.requirementId
    ? `<code class="req">${escapeHtml(item.requirementId)}</code>`
    : `#${item.number}`;
  const value = item.waiting !== null ? badge('open', item.stepLabel) : escapeHtml(item.stepLabel);
  const lines = [
    `<div class="tile status-tile status-live-now${item.waiting !== null ? ' now-is-waiting' : ''}" role="group" aria-labelledby="status-now-label">`,
    `<p class="tile-label" id="status-now-label">Now</p>`,
    `<p class="status-value">${subject} · ${value}</p>`,
    item.waiting !== null
      ? `<p class="now-waiting"><strong>Waiting on you:</strong> ${escapeHtml(item.waiting)}</p>`
      : '',
    `<p class="tile-hint now-detail">${escapeHtml(item.detail)}</p>`,
    `<p class="tile-hint">Updated ${time(item.updatedIso, nowMs)} on ${link(item.url, `#${item.number}`)}.</p>`,
    item.stale
      ? `<p class="tile-hint now-stale">${badge('fail', 'stale')} No update for more than ${durationText(item.thresholdMs)}, the agreed limit.</p>`
      : '',
    nowTrack(item),
    item.log.length > 0
      ? `<ol class="now-log" aria-label="Recent steps, newest first">\n${item.log
          .map(
            (entry) =>
              `<li>${time(entry.iso, nowMs)} <span class="live-kind">${escapeHtml(entry.stepLabel)}</span> ${escapeHtml(entry.text)}</li>`,
          )
          .join('\n')}\n</ol>`
      : '',
    '</div>',
  ];
  return lines.filter(Boolean).join('\n');
}

/** Why the "Now" tile is absent, when an open pull request carries a block that cannot be read. */
function nowIssue(model) {
  const issue = model.now?.item ? null : model.now?.issue;
  if (!issue) return '';
  let pull = `#${issue.number}`;
  try {
    pull = link(pullRequestUrl(issue.number), pull);
  } catch {
    // An invalid number is shown as text.
  }
  return `The status block on ${pull} cannot be read: <code>${escapeHtml(issue.code)}</code>.`;
}

const statusUnavailable = (code) => `Unavailable right now: <code>${escapeHtml(code)}</code>`;

function statusWaiting(model) {
  const { waiting } = model;
  if (waiting.error)
    return statusTile('waiting', 'Waiting on you', 'Unknown', statusUnavailable(waiting.error));
  const count = waiting.items.length;
  if (count === 0) {
    return statusTile(
      'waiting',
      'Waiting on you',
      'Nothing',
      'No pull request needs your decision or review.',
    );
  }
  const shown = waiting.items
    .slice(0, STATUS_WAITING_SHOWN)
    .map((item) => `${link(item.url, `#${item.number}`)} ${escapeHtml(item.title)}`);
  const more = count > STATUS_WAITING_SHOWN ? `; ${count - STATUS_WAITING_SHOWN} more below` : '';
  return statusTile(
    'waiting',
    'Waiting on you',
    `${badge('open', `${count} item${count === 1 ? '' : 's'}`)}`,
    `${shown.join('; ')}${more}. <a href="#${LIVE_ID}">Details</a>.`,
  );
}

/** The momentum half of the combined tile: a verdict badge and its sentence. */
function momentumPart(model) {
  const { momentum, nowMs } = model;
  if (!momentum || momentum.error) {
    return {
      value: 'Momentum unknown',
      meta: statusUnavailable(momentum?.error ?? 'LIVE_INTERNAL'),
    };
  }
  const value =
    momentum.stalled === true
      ? badge('fail', 'stalled')
      : momentum.stalled === false
        ? badge('pass', 'moving')
        : 'No limit set';
  const limit = durationText(momentum.thresholdMs);
  const last = momentum.latest
    ? `Last activity ${time(momentum.latest.iso, nowMs)}`
    : 'No recent activity returned';
  return {
    value,
    meta: momentum.stalled === true ? `${last}; the limit is ${limit}.` : `${last}.`,
  };
}

/** The CI half of the combined tile: the latest run on main and its sentence. */
function ciPart(model) {
  const { ci, nowMs } = model;
  if (ci.state === 'unavailable') {
    return { value: 'CI unknown', meta: `CI: ${statusUnavailable(ci.error ?? 'LIVE_INTERNAL')}` };
  }
  if (ci.state === 'none') {
    return { value: 'No CI run', meta: 'No workflow run on main among the last 20 runs.' };
  }
  const started = ci.startedIso ? ` started ${time(ci.startedIso, nowMs)}` : '';
  return {
    value: badge(ci.state, ci.label),
    meta: `CI on main${started}: ${link(ci.url, 'view run')}.`,
  };
}

/**
 * Momentum and CI on main share one tile (owner request of 2026-11-01): both answer "is work
 * flowing", so the tile carries both verdicts as badges and both sentences as its hint.
 */
function statusMomentumCi(model) {
  const momentum = momentumPart(model);
  const ci = ciPart(model);
  return statusTile(
    'momentum-ci',
    'Momentum and CI on main',
    `${momentum.value} ${ci.value}`,
    `${momentum.meta} ${ci.meta}`,
  );
}

function statusFreshness(model) {
  const { freshness } = model;
  switch (freshness.state) {
    case 'match':
      return statusTile(
        'freshness',
        'Report',
        'Up to date',
        'The report describes the tip of main.',
      );
    case 'ahead': {
      const count = freshness.aheadBy ?? 0;
      return statusTile(
        'freshness',
        'Report',
        `${count} commit${count === 1 ? '' : 's'} behind main`,
        `Reconciliation pending. ${link(freshness.compareUrl, 'Compare')}.`,
      );
    }
    case 'behind':
    case 'diverged':
      return statusTile(
        'freshness',
        'Report',
        'Check needed',
        `Evidence commit is ${escapeHtml(freshness.state)} relative to main.`,
      );
    default:
      return statusTile(
        'freshness',
        'Report',
        'Unknown',
        statusUnavailable(freshness.error ?? 'LIVE_INTERNAL'),
      );
  }
}

/** The compact live status that replaces the placeholder inside the status view. */
export function renderLiveStatus(model) {
  const fetched = model.fetchedIso ? `, fetched ${time(model.fetchedIso, model.nowMs)}` : '';
  return [
    liveSectionOpenTag(model.evidenceSha, STATUS_LIVE_ID),
    `<h3 class="visually-hidden" id="${STATUS_LIVE_ID}-heading">Live status</h3>`,
    '<div class="status-live">',
    statusWaiting(model),
    statusMomentumCi(model),
    statusFreshness(model),
    '</div>',
    `<p class="status-live-note">Live from GitHub${fetched}: waiting on you, momentum, CI on main and report freshness. Not part of the authoritative report.</p>`,
    '</section>',
  ]
    .filter(Boolean)
    .join('\n');
}

/** The compact live status when live data cannot be produced. */
export function renderLiveStatusUnavailable(code, evidenceSha) {
  return [
    liveSectionOpenTag(evidenceSha, STATUS_LIVE_ID),
    `<h3 class="visually-hidden" id="${STATUS_LIVE_ID}-heading">Live status</h3>`,
    `<p class="live-unavailable">Live status is unavailable right now: <code>${escapeHtml(String(code))}</code>.</p>`,
    '</section>',
  ].join('\n');
}

/**
 * The "Now" slot under the status view's wave row: the Now tile, or the line naming a status block
 * that cannot be read, or, when neither applies, the hidden slot the build wrote.
 */
export function renderLiveNow(model) {
  const tile = statusNow(model);
  const issue = tile ? '' : nowIssue(model);
  const body = tile || (issue ? `<p class="status-live-note">${issue}</p>` : '');
  return [
    liveSectionOpenTag(model.evidenceSha, NOW_LIVE_ID, { hidden: body === '' }),
    NOW_HEADING,
    body,
    '</section>',
  ]
    .filter(Boolean)
    .join('\n');
}

/** The "Now" slot when its fragment cannot be shown: a quiet line with the code. */
export function renderLiveNowUnavailable(code, evidenceSha) {
  return [
    liveSectionOpenTag(evidenceSha, NOW_LIVE_ID),
    NOW_HEADING,
    `<p class="status-live-note">The Now tile is unavailable right now: <code>${escapeHtml(String(code))}</code>.</p>`,
    '</section>',
  ].join('\n');
}
