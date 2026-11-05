/**
 * Pure transformation of a GitHub snapshot into the live-activity view model (Worker only; see
 * README.md). Everything GitHub returns is untrusted: text is cleaned and bounded here, links are
 * rebuilt from validated identifiers (GitHub's own `html_url` values are ignored) and nothing is
 * ever interpreted as a requirement lifecycle status. The model carries GitHub facts only: open
 * pull requests, CI results, commits, and whether `main` has moved past the report's evidence.
 */
import {
  DEFAULT_BRANCH,
  branchUrl,
  commitUrl,
  compareUrl,
  pullRequestUrl,
  runUrl,
} from './repository.mjs';
import { NOW_TRACK, STEP_LABELS, WAITING_STEP, parseStamp, selectNowBlock } from './live-now.mjs';

export const REQUIREMENT_ID = /\bFIX-[A-Z]+-\d+[A-Z]?\b/;
export const FEED_CAP = 15;
const COMMIT_SHA = /^[0-9a-f]{40}$/;
const RECONCILIATION_BRANCH = /^docs\/reconcile-after-/;
const MERGE_SUBJECT = /^Merge pull request #(\d+)\b/;
/* eslint-disable-next-line no-control-regex -- control and bidi characters are stripped on purpose */
const UNSAFE_TEXT = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;
const KIND_ORDER = ['pr_merged', 'merge', 'commit', 'pr_opened', 'ci_run'];

const safe = (build) => {
  try {
    return build();
  } catch {
    return null;
  }
};
const arrayOf = (source) => (Array.isArray(source?.data) ? source.data : []);
const runsOf = (source) =>
  Array.isArray(source?.data?.workflow_runs) ? source.data.workflow_runs : [];
const isSha = (value) => typeof value === 'string' && COMMIT_SHA.test(value);
const nonNegativeInteger = (value) => (Number.isInteger(value) && value >= 0 ? value : null);

/** Strips control and direction-override characters, collapses whitespace, bounds the length. */
export function cleanText(value, max = 120) {
  const text = String(value ?? '')
    .replace(UNSAFE_TEXT, '')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

export function firstLine(message) {
  return cleanText(String(message ?? '').split('\n')[0]);
}

export function extractRequirementId(...texts) {
  for (const text of texts) {
    const match = REQUIREMENT_ID.exec(String(text ?? ''));
    if (match) return match[0];
  }
  return null;
}

export function parseIso(iso) {
  const ms = typeof iso === 'string' ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(ms) ? ms : null;
}

/** Coarse, honest relative time; clock skew (a future timestamp) reads as "just now". */
export function relativeTime(iso, nowMs) {
  const ms = parseIso(iso);
  if (ms === null) return 'at an unknown time';
  const seconds = Math.round(Math.max(0, nowMs - ms) / 1000);
  if (seconds < 45) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 90) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 36) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  if (days < 14) return `${days} d ago`;
  return `on ${new Date(ms).toISOString().slice(0, 10)}`;
}

/** Maps a workflow run to a CI state and a CI-worded label; never a lifecycle status. */
export function ciStateOf(run) {
  if (!run || typeof run !== 'object') return { state: 'none', label: 'No CI run' };
  if (run.status === 'completed') {
    switch (run.conclusion) {
      case 'success':
        return { state: 'pass', label: 'CI passed' };
      case 'failure':
      case 'timed_out':
      case 'startup_failure':
        return { state: 'fail', label: 'CI failed' };
      case 'cancelled':
        return { state: 'cancelled', label: 'CI cancelled' };
      case 'skipped':
        return { state: 'neutral', label: 'CI skipped' };
      case 'action_required':
        return { state: 'neutral', label: 'CI needs action' };
      case 'stale':
        return { state: 'neutral', label: 'CI stale' };
      default:
        return { state: 'neutral', label: 'CI finished' };
    }
  }
  if (run.status === 'in_progress') return { state: 'running', label: 'CI running' };
  if (['queued', 'waiting', 'pending', 'requested'].includes(run.status)) {
    return { state: 'queued', label: 'CI queued' };
  }
  return { state: 'neutral', label: 'CI unknown' };
}

const runTime = (run) => parseIso(run?.run_started_at) ?? parseIso(run?.created_at) ?? 0;
const newestFirst = (runs) => [...runs].sort((a, b) => runTime(b) - runTime(a));

export function latestRunFor(runs, headSha) {
  if (!isSha(headSha)) return null;
  return newestFirst(runs.filter((run) => run?.head_sha === headSha))[0] ?? null;
}

export function latestMainRun(runs, { branch = DEFAULT_BRANCH, preferredName = 'CI' } = {}) {
  const onBranch = newestFirst(runs.filter((run) => run?.head_branch === branch));
  return onBranch.find((run) => run.name === preferredName) ?? onBranch[0] ?? null;
}

const REVIEW_LABELS = {
  APPROVED: 'approved',
  CHANGES_REQUESTED: 'changes requested',
  COMMENTED: 'commented',
  DISMISSED: 'review dismissed',
};

export function reviewStateOf(reviews) {
  if (!Array.isArray(reviews)) return { state: 'unknown', label: 'review state unavailable' };
  const latest = reviews
    .filter((review) => typeof review?.state === 'string' && review.state in REVIEW_LABELS)
    .sort((a, b) => (parseIso(b.submitted_at) ?? 0) - (parseIso(a.submitted_at) ?? 0))[0];
  if (!latest) return { state: 'none', label: 'no review yet' };
  return { state: latest.state.toLowerCase(), label: REVIEW_LABELS[latest.state] };
}

function runSummary(run) {
  const ci = ciStateOf(run);
  if (!run) return { ...ci, url: null, runId: null };
  return { ...ci, url: safe(() => runUrl(run.id)), runId: run.id ?? null };
}

/** Recent events across commits, pull requests and CI runs, newest first, capped. */
export function buildFeed(snapshot, { cap = FEED_CAP } = {}) {
  const items = [];
  const mergedNumbers = new Set();
  for (const pull of arrayOf(snapshot.closedPulls)) {
    if (!pull?.merged_at || !Number.isInteger(pull.number)) continue;
    mergedNumbers.add(pull.number);
    items.push({
      kind: 'pr_merged',
      iso: pull.merged_at,
      text: cleanText(pull.title),
      ref: `#${pull.number}`,
      url: safe(() => pullRequestUrl(pull.number)),
      requirementId: extractRequirementId(pull.title, pull.head?.ref),
    });
  }
  for (const commit of arrayOf(snapshot.commits)) {
    if (!isSha(commit?.sha)) continue;
    const subject = firstLine(commit.commit?.message);
    const merge = Array.isArray(commit.parents) && commit.parents.length > 1;
    const mergedPull = MERGE_SUBJECT.exec(subject);
    if (merge && mergedPull && mergedNumbers.has(Number(mergedPull[1]))) continue;
    items.push({
      kind: merge ? 'merge' : 'commit',
      iso: commit.commit?.committer?.date ?? commit.commit?.author?.date ?? null,
      text: subject,
      ref: commit.sha.slice(0, 7),
      url: safe(() => commitUrl(commit.sha)),
      requirementId: extractRequirementId(subject),
    });
  }
  for (const pull of arrayOf(snapshot.openPulls)) {
    if (!Number.isInteger(pull?.number)) continue;
    items.push({
      kind: 'pr_opened',
      iso: pull.created_at ?? null,
      text: cleanText(pull.title),
      ref: `#${pull.number}`,
      url: safe(() => pullRequestUrl(pull.number)),
      requirementId: extractRequirementId(pull.title, pull.head?.ref),
    });
  }
  for (const run of runsOf(snapshot.runs)) {
    if (run?.status !== 'completed') continue;
    const ci = ciStateOf(run);
    items.push({
      kind: 'ci_run',
      iso: run.updated_at ?? null,
      text: `${cleanText(run.name, 40)} on ${cleanText(run.head_branch, 60)}: ${ci.label}`,
      ref: Number.isInteger(run.run_number) ? `run ${run.run_number}` : 'run',
      url: safe(() => runUrl(run.id)),
      requirementId: extractRequirementId(run.head_branch),
      outcome: ci.state,
    });
  }
  return items
    .filter((item) => parseIso(item.iso) !== null)
    .sort(
      (a, b) =>
        parseIso(b.iso) - parseIso(a.iso) ||
        KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind),
    )
    .slice(0, cap);
}

const FRESHNESS_STATES = {
  identical: 'match',
  ahead: 'ahead',
  behind: 'behind',
  diverged: 'diverged',
};

function freshnessOf(snapshot, evidenceSha) {
  const head = arrayOf(snapshot.commits)[0];
  const base = {
    headSha: isSha(head?.sha) ? head.sha : null,
    compareUrl: safe(() => compareUrl(evidenceSha)),
    aheadBy: null,
    behindBy: null,
    error: null,
  };
  if (snapshot.compare?.error)
    return { ...base, state: 'unavailable', error: snapshot.compare.error };
  const data = snapshot.compare?.data;
  const state = FRESHNESS_STATES[data?.status] ?? null;
  if (!state) return { ...base, state: 'unavailable', error: 'LIVE_GITHUB_SHAPE' };
  return {
    ...base,
    state,
    aheadBy: nonNegativeInteger(data.ahead_by),
    behindBy: nonNegativeInteger(data.behind_by),
  };
}

function ciOnMain(snapshot) {
  if (snapshot.runs?.error) {
    return { state: 'unavailable', label: 'CI status unavailable', error: snapshot.runs.error };
  }
  const run = latestMainRun(runsOf(snapshot.runs));
  const summary = runSummary(run);
  if (!run) return { ...summary, error: null, name: null, startedIso: null, durationSec: null };
  const started = parseIso(run.run_started_at);
  const updated = parseIso(run.updated_at);
  const finished = run.status === 'completed' && started !== null && updated !== null;
  return {
    ...summary,
    error: null,
    name: cleanText(run.name, 40),
    startedIso: typeof run.run_started_at === 'string' ? run.run_started_at : null,
    durationSec: finished ? Math.max(0, Math.round((updated - started) / 1000)) : null,
    headSha: isSha(run.head_sha) ? run.head_sha : null,
  };
}

function inFlightOf(snapshot) {
  if (snapshot.openPulls?.error) return { items: [], error: snapshot.openPulls.error };
  const runs = runsOf(snapshot.runs);
  const items = arrayOf(snapshot.openPulls)
    .filter((pull) => Number.isInteger(pull?.number))
    .map((pull) => {
      const detail = snapshot.details?.[pull.number] ?? null;
      const headSha = isSha(pull.head?.sha) ? pull.head.sha : null;
      const commitData = detail?.headCommit?.data;
      const lastCommit =
        commitData && isSha(commitData.sha)
          ? {
              sha: commitData.sha,
              sha7: commitData.sha.slice(0, 7),
              subject: firstLine(commitData.commit?.message),
              iso: commitData.commit?.committer?.date ?? commitData.commit?.author?.date ?? null,
              url: safe(() => commitUrl(commitData.sha)),
            }
          : null;
      return {
        number: pull.number,
        url: safe(() => pullRequestUrl(pull.number)),
        title: cleanText(pull.title),
        branch: cleanText(pull.head?.ref, 80),
        branchUrl: safe(() => branchUrl(pull.head?.ref)),
        draft: pull.draft === true,
        requirementId: extractRequirementId(pull.title, pull.head?.ref),
        reconciliation: RECONCILIATION_BRANCH.test(String(pull.head?.ref ?? '')),
        createdIso: typeof pull.created_at === 'string' ? pull.created_at : null,
        updatedIso: typeof pull.updated_at === 'string' ? pull.updated_at : null,
        review: detail
          ? reviewStateOf(detail.reviews?.data)
          : { state: 'unknown', label: 'details not loaded' },
        ci: runSummary(latestRunFor(runs, headSha)),
        lastCommit,
      };
    });
  return { items, error: null };
}

function feedError(snapshot) {
  const sources = ['commits', 'closedPulls', 'openPulls', 'runs'];
  const errors = sources.map((name) => snapshot[name]?.error).filter(Boolean);
  return errors.length === sources.length ? errors[0] : null;
}

/**
 * After how long without any activity the momentum panel flags a stall: four hours, the owner's
 * decision of 2026-10-31. Null would mean never (facts only, no verdict).
 */
export const STALL_AFTER_MS = 4 * 60 * 60 * 1000;

/**
 * Facts about momentum: the newest event anywhere in the snapshot (commit to main, pull request
 * opened, updated or merged, CI run started or finished on any branch) and the oldest open pull
 * request. With a threshold set, `stalled` says whether the newest event is older than it.
 */
export function momentumOf(snapshot, nowMs, stallAfterMs = STALL_AFTER_MS) {
  const events = [];
  const add = (iso, text) => {
    const ms = parseIso(iso);
    if (ms !== null) events.push({ ms, iso, text });
  };
  for (const commit of arrayOf(snapshot.commits)) {
    add(commit?.commit?.committer?.date, `commit to main ${firstLine(commit?.commit?.message)}`);
  }
  for (const pull of [...arrayOf(snapshot.openPulls), ...arrayOf(snapshot.closedPulls)]) {
    if (!Number.isInteger(pull?.number)) continue;
    add(pull.updated_at, `#${pull.number} ${cleanText(pull.title, 80)} updated`);
  }
  for (const run of runsOf(snapshot.runs)) {
    add(run?.updated_at, `${cleanText(run?.name, 40)} on ${cleanText(run?.head_branch, 60)}`);
  }
  const sources = ['commits', 'openPulls', 'closedPulls', 'runs'];
  const errors = sources.map((name) => snapshot[name]?.error).filter(Boolean);
  if (errors.length === sources.length) return { error: errors[0] };
  const latest = events.sort((a, b) => b.ms - a.ms)[0] ?? null;
  const open = arrayOf(snapshot.openPulls)
    .filter((pull) => Number.isInteger(pull?.number) && parseIso(pull.created_at) !== null)
    .sort((a, b) => parseIso(a.created_at) - parseIso(b.created_at));
  const oldest = open[0]
    ? {
        number: open[0].number,
        url: safe(() => pullRequestUrl(open[0].number)),
        title: cleanText(open[0].title),
        createdIso: open[0].created_at,
        draft: open[0].draft === true,
      }
    : null;
  const idleMs = latest ? Math.max(0, nowMs - latest.ms) : null;
  return {
    error: null,
    latest: latest ? { iso: latest.iso, text: latest.text } : null,
    idleMs,
    openCount: open.length,
    oldest,
    thresholdMs: Number.isFinite(stallAfterMs) ? stallAfterMs : null,
    stalled: Number.isFinite(stallAfterMs) && idleMs !== null ? idleMs > stallAfterMs : null,
  };
}

/** The label the engineering lead puts on any pull request that needs the owner. */
export const OWNER_LABEL = 'needs-owner';

/**
 * Open pull requests waiting on a person: labelled for the owner, or with a review requested.
 * Oldest first, so the longest wait is on top.
 */
export function waitingOnOwnerOf(snapshot) {
  if (snapshot.openPulls?.error) return { items: [], error: snapshot.openPulls.error };
  const items = arrayOf(snapshot.openPulls)
    .filter((pull) => Number.isInteger(pull?.number))
    .map((pull) => {
      const labels = Array.isArray(pull.labels) ? pull.labels.map((label) => label?.name) : [];
      const reviewers = Array.isArray(pull.requested_reviewers)
        ? pull.requested_reviewers.map((reviewer) => cleanText(reviewer?.login, 40)).filter(Boolean)
        : [];
      const reasons = [];
      if (labels.includes(OWNER_LABEL)) reasons.push(`labelled ${OWNER_LABEL}`);
      if (reviewers.length > 0 && pull.draft !== true) {
        reasons.push(`review requested from ${reviewers.join(', ')}`);
      }
      return {
        number: pull.number,
        url: safe(() => pullRequestUrl(pull.number)),
        title: cleanText(pull.title),
        requirementId: extractRequirementId(pull.title, pull.head?.ref),
        draft: pull.draft === true,
        reasons,
        createdIso: typeof pull.created_at === 'string' ? pull.created_at : null,
      };
    })
    .filter((item) => item.reasons.length > 0)
    .sort((a, b) => (parseIso(a.createdIso) ?? 0) - (parseIso(b.createdIso) ?? 0));
  return { items, error: null };
}

/**
 * The "Now" tile: the newest valid status block among the open pull requests (live-now.mjs).
 * `item` is null when no open pull request carries a valid block; `issue` then names the first
 * malformed one, if any, so the page can say why the tile is absent. A block not updated for
 * longer than the stall limit is marked stale; a time more than NOW_FUTURE_MAX_MS ahead of `nowMs`
 * makes the block malformed, so it can neither win nor hide staleness. While waiting, the track
 * marks the newest track step the log records; with none, `trackIndex` is -1 and `paused` is true.
 */
export function nowOf(snapshot, nowMs, stallAfterMs = STALL_AFTER_MS) {
  if (snapshot.openPulls?.error) return { item: null, issue: null };
  const { pull, block, issues } = selectNowBlock(arrayOf(snapshot.openPulls), { nowMs });
  if (!block) return { item: null, issue: issues[0] ?? null };
  const updatedMs = parseStamp(block.updated);
  const idleMs = Math.max(0, nowMs - updatedMs);
  const log = [...block.log].reverse().map((entry) => ({
    iso: entry.at,
    step: entry.step,
    stepLabel: STEP_LABELS[entry.step],
    text: cleanText(entry.text, 200),
  }));
  // While waiting, the track shows the newest step of the track the log records.
  const trackStep =
    block.step === WAITING_STEP
      ? (log.find((entry) => NOW_TRACK.includes(entry.step))?.step ?? null)
      : block.step;
  return {
    item: {
      number: pull.number,
      url: safe(() => pullRequestUrl(pull.number)),
      requirementId: extractRequirementId(pull.title, pull.head?.ref),
      step: block.step,
      stepLabel: STEP_LABELS[block.step],
      trackIndex: trackStep ? NOW_TRACK.indexOf(trackStep) : -1,
      paused: block.step === WAITING_STEP && !trackStep,
      detail: cleanText(block.detail, 200),
      waiting: block.step === WAITING_STEP ? cleanText(block.waiting, 200) : null,
      updatedIso: block.updated,
      idleMs,
      thresholdMs: Number.isFinite(stallAfterMs) ? stallAfterMs : null,
      stale: Number.isFinite(stallAfterMs) ? idleMs > stallAfterMs : false,
      log,
    },
    issue: null,
  };
}

/** Builds the complete view model; `nowMs` is the request time, injected by the Worker. */
export function buildLiveModel(snapshot, { nowMs, evidenceSha }) {
  if (!snapshot || typeof snapshot !== 'object') throw new TypeError('snapshot is required');
  if (!Number.isFinite(nowMs)) throw new TypeError('nowMs must be a number');
  return {
    evidenceSha,
    nowMs,
    fetchedIso: Number.isFinite(snapshot.fetchedAtMs)
      ? new Date(snapshot.fetchedAtMs).toISOString()
      : null,
    now: nowOf(snapshot, nowMs),
    waiting: waitingOnOwnerOf(snapshot),
    momentum: momentumOf(snapshot, nowMs),
    freshness: freshnessOf(snapshot, evidenceSha),
    ci: ciOnMain(snapshot),
    inFlight: inFlightOf(snapshot),
    feed: { items: buildFeed(snapshot), error: feedError(snapshot) },
  };
}
