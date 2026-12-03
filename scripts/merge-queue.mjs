#!/usr/bin/env node
/**
 * Merge queue (owner decision of 2026-12-01: a queue of our own in GitHub Actions, because GitHub's
 * merge queue is offered only on organization-owned repositories; design record
 * docs/implementation/merge-queue-2026-12.md, lane rules in the operating model section 13.6).
 *
 * A lane queues a ready pull request by adding the `queue` label. Each run of
 * `.github/workflows/merge-queue.yml` advances the queue by at most one step, one pull request at a
 * time, oldest label first. A commit's CI state is the newest run of `ci.yml` for that exact commit.
 *
 *   - `main` red (the newest CI run on main's current commit did not succeed): pause; nothing merges
 *     onto a red `main` (the fix or revert is merged by hand, operating model 13.2).
 *   - the head entry is a draft, targets another branch, comes from a fork, its
 *     CI failed on its current head, or no CI started on it for 30 minutes: eject it (remove the
 *     label, comment why) and look at the next entry. So does a refusal to update or merge that is
 *     not a race (head or main moved) or a transient error (5xx, rate limit), which wait instead.
 *   - the head entry conflicts with `main`: if the progress report is the only conflicted file, merge
 *     `main` in and resolve it with `main`'s reconcile (merge-queue-resolve.mjs), push, and wait
 *     for that CI run; any other conflict, or a report reconcile refuses, ejects it;
 *   - an open batch (merge-queue-batch.mjs): wait for its CI, merge it when it and `main` passed,
 *     re-run its failed jobs once when its first CI attempt failed, close it as failed when it
 *     failed again (its members then go one at a time), drop it when stale;
 *   - the first two or three entries are each ready on their own: build a batch of them;
 *   - the head entry is behind `main`: merge `main` into it (update-branch), which starts its CI on
 *     exactly the tree that would land;
 *   - its CI passed on a head that contains `main`, and `main`'s own CI passed on that same `main`
 *     commit (re-read just before the call): merge it (merge commit, pinned to that head). A
 *     duplicate migration version fails `pnpm db:validate` on the updated branch, so the later of
 *     two clashing branches is ejected and renumbers;
 *   - otherwise (CI running, mergeability still computing after a few re-reads): wait for the next
 *     event.
 *
 * Every step is idempotent: a run that repeats one already done finds the new state and does the
 * next one, and the workflow runs one at a time. Calls use MERGE_QUEUE_TOKEN (a fine-grained token
 * for this repository) so that the pushes it makes start CI and the deploy; without it the run
 * prints a notice and does nothing.
 *
 *   node scripts/merge-queue.mjs           advance the queue once (GitHub Actions)
 */
import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  BATCH_PREFIX,
  BATCH_SIZE,
  FAILED_MARKER,
  batchBody,
  buildBatch,
  parseBatchBody,
} from './merge-queue-batch.mjs';
import { resolveReportConflict } from './merge-queue-resolve.mjs';

export const QUEUE_LABEL = 'queue';
export const BASE_BRANCH = 'main';
/** The workflow whose run on a commit decides it (its `checks` job is the required status). */
export const CI_WORKFLOW = 'ci.yml';
/** The most ejections one run makes before it stops (a guard, not a limit lanes should meet). */
export const MAX_STEPS = 10;
/** An entry whose head has had no CI run for this long is ejected rather than waited on forever. */
export const NO_CI_TIMEOUT_MS = 30 * 60 * 1000;
/** Re-reads within one run while GitHub is still computing mergeability, and the pause between. */
export const MERGEABILITY_RETRIES = 3;
export const MERGEABILITY_PAUSE_MS = 15 * 1000;

/**
 * The state of a commit from its CI workflow runs: the newest run (highest id; a re-run keeps its id
 * and goes back to queued) decides. `pending` while it is queued or running, `success`, `failure`
 * for any other final conclusion (failed, cancelled, skipped, timed out), `none` when there is no
 * run. A draft's run (work jobs skipped, `checks` red) is superseded by the run that marking it
 * ready starts, so it never decides a ready pull request.
 */
export function ciState(runs) {
  if (!Array.isArray(runs) || runs.length === 0) return 'none';
  const newest = [...runs].sort((a, b) => Number(b.id) - Number(a.id))[0];
  if (newest.status !== 'completed') return 'pending';
  return newest.conclusion === 'success' ? 'success' : 'failure';
}

/**
 * The newest CI run of a commit as `{ id, attempt }`, or null. A batch whose run failed on its first
 * attempt has its failed jobs re-run once before the batch is failed (`rerun-batch`).
 */
export function newestRun(runs) {
  if (!Array.isArray(runs) || runs.length === 0) return null;
  const newest = [...runs].sort((a, b) => Number(b.id) - Number(a.id))[0];
  return { id: Number(newest.id), attempt: Number(newest.run_attempt ?? 1) };
}

/** Entries in queue order: the time the label was (last) added, then the pull request number. */
export function queueOrder(entries) {
  return [...entries].sort(
    (a, b) => String(a.queuedAt).localeCompare(String(b.queuedAt)) || a.number - b.number,
  );
}

/**
 * The one step to take now. `state` is `{ main, entries, now }`: `main` is the CI state of main's
 * current commit; each entry is `{ number, queuedAt, updatedAt, draft, baseRef, sameRepo,
 * mergeableState, behindBy, headSha, ci }`. Returns `{ type: 'idle' | 'paused' | 'wait' | 'eject' |
 * 'update' | 'merge', number?, headSha?, reason?, retry? }`.
 */
export function decide(state) {
  const entries = queueOrder(state.entries ?? []);
  const batches = state.batches ?? [];
  if (entries.length === 0 && batches.length === 0) return { type: 'idle' };
  if (state.main === 'failure') {
    return {
      type: 'paused',
      reason: "main's newest commit failed CI; the queue waits until it is fixed or reverted",
    };
  }
  if (batches.length > 0) return decideBatch(state, entries, batches);
  const head = entries[0];
  const failed = failedMembers(state.failedBatch, entries);
  if (state.batching !== false && !failed.has(head.number)) {
    const members = [];
    for (const entry of entries) {
      if (members.length === BATCH_SIZE || !batchable(entry) || failed.has(entry.number)) break;
      members.push(entry);
    }
    if (members.length >= 2) {
      return {
        type: 'batch',
        number: head.number,
        members: members.map(({ number, headRef, headSha }) => ({ number, headRef, headSha })),
        reason: `${members.map((m) => `#${String(m.number)}`).join(', ')} are ready; test them together`,
      };
    }
  }
  const step = (type, reason, extra = {}) => ({
    type,
    number: head.number,
    headSha: head.headSha,
    reason,
    ...extra,
  });
  if (head.draft) return step('eject', 'it is a draft; mark it ready, then add the label again');
  if (head.baseRef !== BASE_BRANCH) return step('eject', 'it does not target main');
  if (!head.sameRepo)
    return step('eject', 'it comes from a fork; the queue merges branches of this repository only');
  if (head.mergeableState === 'dirty') {
    // a conflict only in the progress report is resolved by the queue (merge-queue-resolve.mjs)
    return step('resolve', 'it conflicts with main');
  }
  if (head.mergeableState === 'unknown' || head.mergeableState === null || head.behindBy === null) {
    return step('wait', 'GitHub is still computing mergeability', { retry: true });
  }
  if (head.behindBy > 0) {
    return step('update', `it is ${String(head.behindBy)} commit(s) behind main`);
  }
  // `behind` with nothing to merge in is GitHub's stale view; the compare is authoritative
  if (head.mergeableState === 'behind') {
    return step('wait', 'GitHub still reports it behind main', { retry: true });
  }
  if (head.ci === 'failure') {
    return step(
      'eject',
      'its CI run failed on its current head (with main merged in); fix it, or re-run the failed jobs if the failure is not this branch, then add the label again',
    );
  }
  if (head.ci === 'none') {
    const quietFor = Number(state.now) - Date.parse(head.updatedAt);
    if (quietFor > NO_CI_TIMEOUT_MS) {
      return step('eject', 'no CI run started on its current head within 30 minutes');
    }
    return step('wait', 'its CI run has not started');
  }
  if (head.ci !== 'success') return step('wait', 'its CI run is in progress');
  if (state.main === 'none' && Number(state.now) - Date.parse(state.mainAt) > NO_CI_TIMEOUT_MS) {
    return {
      type: 'paused',
      reason:
        "main's newest commit has had no CI run for 30 minutes; start one (re-run or dispatch) and the queue resumes",
    };
  }
  if (state.main !== 'success') {
    return step('wait', "main's own CI run on its newest commit has not passed yet");
  }
  // anything else branch protection still requires (an unresolved review conversation) makes the
  // merge call fail, and that refusal ejects it with GitHub's own message
  return step('merge', 'up to date with a green main, and its own CI passed');
}

/** mergeable_state values that leave an entry free to join a batch (dirty: the batch resolves a report-only conflict or stops before it). */
const BATCHABLE_STATES = new Set(['clean', 'behind', 'unstable', 'has_hooks', 'dirty']);

/** An entry that may be tested together with others: ready, green on its own head, no open conversation. */
export function batchable(entry) {
  return (
    !entry.draft &&
    entry.baseRef === BASE_BRANCH &&
    entry.sameRepo &&
    entry.ci === 'success' &&
    BATCHABLE_STATES.has(entry.mergeableState) &&
    entry.unresolvedThreads === 0
  );
}

/** Numbers of the last failed batch's members that are still queued at the head it tested. */
function failedMembers(failedBatch, entries) {
  const numbers = new Set();
  for (const m of failedBatch?.members ?? []) {
    if (entries.some((e) => e.number === m.number && e.headSha === m.headSha))
      numbers.add(m.number);
  }
  return numbers;
}

/** The step for an open batch pull request (`state.batches`, oldest first). */
function decideBatch(state, entries, batches) {
  const batch = batches[0];
  const step = (type, reason, extra = {}) => ({ type, number: batch.number, reason, ...extra });
  if (batches.length > 1) {
    return {
      type: 'drop-batch',
      number: batches[1].number,
      reason: 'only one batch runs at a time',
    };
  }
  if (batch.invalid) return step('drop-batch', 'its body does not record a batch the queue built');
  const changed = batch.members.find(
    (m) => !entries.some((e) => e.number === m.number && e.headSha === m.headSha),
  );
  if (changed) {
    return step('drop-batch', `#${String(changed.number)} left the queue or was pushed to`);
  }
  // what protection would check on each member alone still holds while the batch runs
  const unready = batch.members
    .map((m) => entries.find((e) => e.number === m.number))
    .find((e) => e.draft || e.unresolvedThreads !== 0 || e.ci !== 'success');
  if (unready) {
    return step(
      'drop-batch',
      `#${String(unready.number)} is no longer ready (a draft, an open conversation, or its own CI)`,
    );
  }
  if (batch.baseSha !== state.mainSha) return step('drop-batch', 'main moved under it');
  if (batch.ci === 'failure') {
    // one re-run of the failed jobs first: a single flaky test otherwise costs every member a run
    if (batch.ciRun?.attempt === 1) {
      return step('rerun-batch', 'its CI run failed once; its failed jobs are re-run', {
        runId: batch.ciRun.id,
      });
    }
    return step('fail-batch', 'its CI run failed; its members go one at a time');
  }
  if (batch.ci === 'none') {
    if (Number(state.now) - Date.parse(batch.createdAt) > NO_CI_TIMEOUT_MS) {
      return step('drop-batch', 'no CI run started on it within 30 minutes');
    }
    return step('wait', 'its CI run has not started');
  }
  if (batch.ci !== 'success') return step('wait', 'its CI run is in progress');
  if (state.main !== 'success') {
    return step('wait', "main's own CI run on its newest commit has not passed yet");
  }
  return step('merge-batch', 'its CI passed on a green main', {
    headSha: batch.headSha,
    headRef: batch.headRef,
    members: batch.members,
  });
}

/** A minimal GitHub REST client over fetch; `request` returns `{ status, body }` and never throws on 4xx. */
export function gitHub({ token, repository, fetchImpl = fetch, api = 'https://api.github.com' }) {
  const request = async (method, path, body) => {
    const response = await fetchImpl(`${api}/repos/${repository}/${path}`, {
      method,
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${token}`,
        'x-github-api-version': '2022-11-28',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    let parsed;
    try {
      parsed = text === '' ? null : JSON.parse(text);
    } catch {
      parsed = { message: text };
    }
    return { status: response.status, body: parsed };
  };
  const get = async (path) => {
    const { status, body } = await request('GET', path);
    if (status >= 300) throw new Error(`GET ${path}: ${String(status)} ${body?.message ?? ''}`);
    return body;
  };
  /** One GraphQL query; throws on an HTTP or GraphQL error. */
  const graphql = async (query, variables) => {
    const response = await fetchImpl(`${api}/graphql`, {
      method: 'POST',
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ query, variables }),
    });
    const body = await response.json().catch(() => null);
    if (response.status >= 300 || !body || body.errors) {
      throw new Error(`GraphQL: ${String(response.status)} ${JSON.stringify(body?.errors ?? '')}`);
    }
    return body.data;
  };
  return { request, get, graphql, repository };
}

const THREADS_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) { reviewThreads(first: 100) { totalCount nodes { isResolved } } }
  }
}`;

/** Unresolved review conversations on a pull request; null when they cannot be counted. */
async function unresolvedThreads(client, number) {
  if (typeof client.graphql !== 'function' || typeof client.repository !== 'string') return null;
  const [owner, name] = client.repository.split('/');
  try {
    const data = await client.graphql(THREADS_QUERY, { owner, name, number });
    const threads = data?.repository?.pullRequest?.reviewThreads;
    if (!threads || threads.totalCount > threads.nodes.length) return null;
    return threads.nodes.filter((t) => !t.isResolved).length;
  } catch {
    return null;
  }
}

/** Every page of a list endpoint (100 a page, explicit page numbers, at most 20 pages). */
export async function allPages(get, path, pick = (body) => body) {
  const items = [];
  for (let page = 1; page <= 20; page += 1) {
    const sep = path.includes('?') ? '&' : '?';
    const batch = pick(await get(`${path}${sep}per_page=100&page=${String(page)}`)) ?? [];
    items.push(...batch);
    if (batch.length < 100) break;
  }
  return items;
}

/** The CI state of one commit, from the runs of the CI workflow for that exact commit. */
async function commitRuns(get, sha, event, recent = []) {
  const body = await get(
    `actions/workflows/${CI_WORKFLOW}/runs?head_sha=${sha}&event=${event}&per_page=100`,
  );
  return mergeRuns(body.workflow_runs, recent, sha, event);
}

/**
 * GitHub's filtered run lists (`head_sha`, `event`) can lag the unfiltered list by an hour or more
 * (2026-12-02: a green run was invisible to the filter and its pull request was ejected for "no CI
 * run"). So the newest unfiltered runs of the workflow are read once per pass and merged in: a run
 * of this commit and event that only the unfiltered list shows counts, and where both show a run
 * the unfiltered copy (the fresher one) wins.
 */
export function mergeRuns(filtered, recent, sha, event) {
  const byId = new Map();
  for (const run of Array.isArray(filtered) ? filtered : []) byId.set(Number(run.id), run);
  for (const run of Array.isArray(recent) ? recent : []) {
    if (run.head_sha === sha && run.event === event) byId.set(Number(run.id), run);
  }
  return [...byId.values()];
}

/** The newest runs of the CI workflow, unfiltered; empty when the read fails (it only adds). */
async function recentRuns(get) {
  try {
    return (await get(`actions/workflows/${CI_WORKFLOW}/runs?per_page=100`)).workflow_runs ?? [];
  } catch {
    return [];
  }
}

async function commitCi(get, sha, event, recent) {
  return ciState(await commitRuns(get, sha, event, recent));
}

/** Reads the queue and `main` from GitHub into the shape `decide` takes. */
export async function readState(client, now = Date.now()) {
  const { get } = client;
  const pulls = await allPages(get, `pulls?state=open&base=${BASE_BRANCH}`);
  const isBatch = (pull) =>
    String(pull.head?.ref ?? '').startsWith(BATCH_PREFIX) &&
    pull.head?.repo?.full_name === pull.base?.repo?.full_name;
  const queued = pulls.filter(
    (pull) => !isBatch(pull) && (pull.labels ?? []).some((l) => l.name === QUEUE_LABEL),
  );
  const recent = queued.length === 0 && !pulls.some(isBatch) ? [] : await recentRuns(get);
  const batches = [];
  for (const pull of pulls.filter(isBatch).sort((a, b) => a.number - b.number)) {
    const parsed = parseBatchBody(pull.body);
    if (parsed === null) {
      batches.push({ number: pull.number, headRef: pull.head.ref, invalid: true, members: [] });
      continue;
    }
    const runs = await commitRuns(get, pull.head.sha, 'pull_request', recent);
    batches.push({
      number: pull.number,
      headSha: pull.head.sha,
      headRef: pull.head.ref,
      createdAt: pull.created_at,
      baseSha: parsed.baseSha,
      members: parsed.members,
      ci: ciState(runs),
      ciRun: newestRun(runs),
    });
  }
  // the newest closed batch that failed: its members go one at a time
  const closed = await get(
    `pulls?state=closed&base=${BASE_BRANCH}&sort=updated&direction=desc&per_page=50`,
  );
  const failedPull = (closed ?? []).find(
    (pull) => isBatch(pull) && String(pull.body ?? '').includes(FAILED_MARKER),
  );
  const failedBatch = failedPull ? parseBatchBody(failedPull.body) : null;
  const mainBranch = await get(`branches/${BASE_BRANCH}`);
  const mainSha = mainBranch.commit.sha;
  const mainAt = mainBranch.commit.commit?.committer?.date ?? null;
  const main =
    queued.length === 0 && batches.length === 0
      ? 'none'
      : await commitCi(get, mainSha, 'push', recent);
  const entries = [];
  for (const listed of queued) {
    const pull = await get(`pulls/${String(listed.number)}`);
    const events = await allPages(get, `issues/${String(pull.number)}/events`);
    const labeled = events.filter((e) => e.event === 'labeled' && e.label?.name === QUEUE_LABEL);
    const queuedAt = labeled.at(-1)?.created_at ?? pull.created_at;
    const compare = await get(`compare/${mainSha}...${pull.head.sha}?per_page=1`);
    entries.push({
      number: pull.number,
      queuedAt,
      updatedAt: pull.updated_at,
      draft: pull.draft === true,
      baseRef: pull.base.ref,
      sameRepo: pull.head.repo?.full_name === pull.base.repo.full_name,
      mergeableState: pull.mergeable_state ?? null,
      behindBy: typeof compare.behind_by === 'number' ? compare.behind_by : null,
      headSha: pull.head.sha,
      headRef: pull.head.ref,
      ci: await commitCi(get, pull.head.sha, 'pull_request', recent),
      unresolvedThreads: await unresolvedThreads(client, pull.number),
    });
  }
  return { main, mainSha, mainAt, now, entries, batches, failedBatch };
}

const FOOTER = '\n\n---\n_Posted by the merge queue workflow (`scripts/merge-queue.mjs`)._';

/** A refusal worth retrying on a later run rather than ejecting for: server errors and rate limits. */
export function isTransient(res) {
  return (
    res.status >= 500 ||
    res.status === 429 ||
    (res.status === 403 && /rate limit/i.test(String(res.body?.message ?? '')))
  );
}

/** A merge refusal that only means main or the head moved: the next run updates and retries. */
export function isMovedRefusal(res) {
  if (res.status === 409) return true;
  return (
    res.status === 405 &&
    /base branch was modified|not up to date|behind/i.test(String(res.body?.message ?? ''))
  );
}

/**
 * Whether the entry's head, `main`, or how far the head is behind `main` changed since the state the
 * refused action was decided on: such a refusal is a lost race, retried on the next run.
 */
async function somethingMoved(client, state, action) {
  const pull = await client.get(`pulls/${String(action.number)}`);
  if (pull.head.sha !== action.headSha) return true;
  const mainNow = (await client.get(`branches/${BASE_BRANCH}`)).commit.sha;
  if (mainNow !== state.mainSha) return true;
  const judged = state.entries.find((e) => e.number === action.number)?.behindBy;
  const compare = await client.get(`compare/${mainNow}...${action.headSha}?per_page=1`);
  return compare.behind_by !== judged;
}

/** Removes the label and comments why; false when the label could not be removed. */
async function eject(client, number, reason) {
  const res = await client.request('DELETE', `issues/${String(number)}/labels/${QUEUE_LABEL}`);
  if (res.status !== 200 && res.status !== 404) return false;
  await client.request('POST', `issues/${String(number)}/comments`, {
    body: `Merge queue: removed from the queue because ${reason}.${FOOTER}`,
  });
  return true;
}

/**
 * Closes a batch pull request and deletes its branch; `failed` records the failure in its body so
 * its members go one at a time. False when it could not be closed.
 */
async function closeBatch(client, batch, failed, reason) {
  const number = String(batch.number);
  const body = (await client.get(`pulls/${number}`)).body ?? '';
  const res = await client.request('PATCH', `pulls/${number}`, {
    state: 'closed',
    ...(failed && !body.includes(FAILED_MARKER) ? { body: `${body}\n\n${FAILED_MARKER}` } : {}),
  });
  if (res.status !== 200) return false;
  await client.request('POST', `issues/${number}/comments`, {
    body: `Merge queue: closed this batch because ${reason}.${FOOTER}`,
  });
  await client.request('DELETE', `git/refs/heads/${batch.headRef}`);
  return true;
}

/** How long, after a batch merged, the queue waits for GitHub to mark its members merged. */
export const SETTLE_TRIES = 6;
export const SETTLE_PAUSE_MS = 10 * 1000;

/**
 * After a batch merged: each member's tested head is now in main, and GitHub marks the member merged
 * in the background. Waits for that (never closes a member), then removes each label and comments.
 * A member pushed to after the batch was read keeps its newer commits out of main; its comment says
 * so.
 */
async function settleMembers(client, action, mergeSha, sleep) {
  const log = [`merged batch #${String(action.number)}`];
  const where = `batch #${String(action.number)}${mergeSha ? ` (merge commit ${String(mergeSha)})` : ''}`;
  for (const m of action.members) {
    const number = String(m.number);
    let pull = await client.get(`pulls/${number}`);
    for (let t = 1; t < SETTLE_TRIES && !pull.merged && pull.head?.sha === m.headSha; t += 1) {
      await sleep(SETTLE_PAUSE_MS);
      pull = await client.get(`pulls/${number}`);
    }
    const others = action.members
      .filter((o) => o.number !== m.number)
      .map((o) => `#${String(o.number)}`)
      .join(', ');
    let body;
    if (pull.merged) {
      body = `Merge queue: merged into main with ${where}, tested together with ${others}.`;
    } else if (pull.head?.sha !== m.headSha) {
      body = `Merge queue: its head as tested (\`${m.headSha}\`) landed in main with ${where}, but it was pushed to after that, so the newer commits did not. Add the label again to queue them.`;
      log.push(`#${number}: pushed to after the batch was read; label removed with a note`);
    } else {
      body = `Merge queue: merged into main with ${where}, tested together with ${others}. GitHub has not marked it merged yet; it does so once it sees its head in main.`;
      log.push(`#${number}: not marked merged yet`);
    }
    await client.request('DELETE', `issues/${number}/labels/${QUEUE_LABEL}`);
    await client.request('POST', `issues/${number}/comments`, { body: `${body}${FOOTER}` });
  }
  return log;
}

const message = (res) => `${String(res.status)}: ${String(res.body?.message ?? 'no message')}`;

/**
 * Advances the queue by one step (plus any ejections before it); returns the log lines. `read`
 * reads the state, `sleep` pauses between re-reads while mergeability is being computed.
 */
export async function advance(
  client,
  {
    read = readState,
    sleep = (ms) => new Promise((done) => setTimeout(done, ms)),
    resolveConflict = () => ({ resolved: false, reason: 'no resolver configured' }),
    makeBatch = () => ({ built: false, reason: 'batching is not configured' }),
  } = {},
) {
  const log = [];
  let retries = 0;
  // a batch that could not be built this run is not tried again in the same run
  let batching = true;
  for (let i = 0; i < MAX_STEPS + MERGEABILITY_RETRIES; i += 1) {
    const state = { ...(await read(client)), batching };
    const action = decide(state);
    log.push(
      `${action.type}${action.number ? ` #${String(action.number)}` : ''}: ${action.reason ?? 'queue empty'}`,
    );
    if (action.type === 'wait' && action.retry && retries < MERGEABILITY_RETRIES) {
      retries += 1;
      await sleep(MERGEABILITY_PAUSE_MS);
      continue;
    }
    if (action.type === 'eject') {
      if (!(await eject(client, action.number, action.reason))) {
        log.push(`could not remove the label from #${String(action.number)}; stopping`);
        return log;
      }
      continue;
    }
    if (action.type === 'batch') {
      const openPull = async ({ branch, members }) => {
        const numbers = members.map((m) => `#${String(m.number)}`).join(', ');
        const res = await client.request('POST', 'pulls', {
          title: `Merge queue batch: ${numbers}`,
          head: branch,
          base: BASE_BRANCH,
          body: `${batchBody({ members, baseSha: state.mainSha })}${FOOTER}`,
        });
        if (res.status >= 300) {
          log.push(`batch: could not open the pull request (${message(res)})`);
          return null;
        }
        return res.body.number;
      };
      const built = await makeBatch({ members: action.members, mainSha: state.mainSha, openPull });
      if (!built.built) {
        log.push(`batch: ${built.reason}; one at a time this run`);
        if (built.branch) await client.request('DELETE', `git/refs/heads/${built.branch}`);
        // whatever stopped it, the head entry still advances on its own
        batching = false;
        continue;
      }
      log.push(
        `batch #${String(built.pullNumber)} opened for ${built.members
          .map((m) => `#${String(m.number)}`)
          .join(', ')}${built.note ? ` (${built.note})` : ''}; CI runs on it`,
      );
      return log;
    }
    if (action.type === 'drop-batch' || action.type === 'fail-batch') {
      const batch = (state.batches ?? []).find((b) => b.number === action.number);
      if (!(await closeBatch(client, batch, action.type === 'fail-batch', action.reason))) {
        log.push(`could not close batch #${String(action.number)}; stopping`);
        return log;
      }
      continue;
    }
    if (action.type === 'rerun-batch') {
      // needs Actions read and write on the token; a refusal fails the batch as before
      const res = await client.request(
        'POST',
        `actions/runs/${String(action.runId)}/rerun-failed-jobs`,
      );
      if (res.status < 300) {
        log.push(`batch #${String(action.number)}: re-ran the failed jobs of its CI run once`);
        return log;
      }
      if (isTransient(res)) {
        log.push(`re-run batch: ${message(res)}; retry on the next run`);
        return log;
      }
      // a refusal because the re-run is already under way (an earlier run of the queue asked for it)
      const run = await client.get(`actions/runs/${String(action.runId)}`).catch(() => null);
      if (run && (run.status !== 'completed' || Number(run.run_attempt ?? 1) > 1)) {
        log.push(`batch #${String(action.number)}: its re-run is already under way`);
        return log;
      }
      const batch = (state.batches ?? []).find((b) => b.number === action.number);
      const reason = `its CI run failed and GitHub refused the one re-run (${message(res)}); its members go one at a time`;
      if (!(await closeBatch(client, batch, true, reason))) {
        log.push(`could not close batch #${String(action.number)}; stopping`);
        return log;
      }
      continue;
    }
    if (action.type === 'merge-batch') {
      const mainNow = (await client.get(`branches/${BASE_BRANCH}`)).commit.sha;
      if (mainNow !== state.mainSha) {
        log.push('main moved since the read; retry on the next run');
        return log;
      }
      const res = await client.request('PUT', `pulls/${String(action.number)}/merge`, {
        merge_method: 'merge',
        sha: action.headSha,
      });
      if (res.status === 200) {
        log.push(...(await settleMembers(client, action, res.body?.sha, sleep)));
        await client.request('DELETE', `git/refs/heads/${action.headRef}`);
        return log;
      }
      if (isMovedRefusal(res) || isTransient(res)) {
        log.push(`merge batch: ${message(res)}; retry on the next run`);
        return log;
      }
      const batch = (state.batches ?? []).find((b) => b.number === action.number);
      const reason = `GitHub refused to merge it (${message(res)})`;
      if (!(await closeBatch(client, batch, true, reason))) {
        log.push(`could not close batch #${String(action.number)}; stopping`);
        return log;
      }
      continue;
    }
    if (action.type === 'resolve') {
      const entry = state.entries.find((e) => e.number === action.number);
      const outcome = resolveConflict({ entry, mainSha: state.mainSha });
      if (outcome.resolved) {
        log.push(
          `resolved the progress-report conflict of #${String(action.number)} and pushed the merge`,
        );
        return log;
      }
      if (outcome.retry) {
        log.push(`resolve #${String(action.number)}: ${outcome.reason}; retry on the next run`);
        return log;
      }
      const reason = `it conflicts with main and ${outcome.reason}; merge main in, resolve, then add the label again`;
      if (!(await eject(client, action.number, reason))) {
        log.push(`could not remove the label from #${String(action.number)}; stopping`);
        return log;
      }
      continue;
    }
    if (action.type === 'update') {
      const res = await client.request('PUT', `pulls/${String(action.number)}/update-branch`, {
        expected_head_sha: action.headSha,
      });
      if (res.status < 300 || isTransient(res)) {
        if (res.status >= 300) log.push(`update-branch: ${message(res)}; retry on the next run`);
        return log;
      }
      // a moved head or main lost a race; anything else would fail the same way every run
      if (await somethingMoved(client, state, action)) {
        log.push(`update-branch: ${message(res)}; the head or main moved, retry on the next run`);
        return log;
      }
      if (
        !(await eject(
          client,
          action.number,
          `GitHub refused to merge main into it (${message(res)})`,
        ))
      ) {
        log.push(`could not remove the label from #${String(action.number)}; stopping`);
        return log;
      }
      continue;
    }
    if (action.type === 'merge') {
      // main must still be the commit the entry was tested on and whose own run passed
      const mainNow = (await client.get(`branches/${BASE_BRANCH}`)).commit.sha;
      if (mainNow !== state.mainSha) {
        log.push('main moved since the read; retry on the next run');
        return log;
      }
      const res = await client.request('PUT', `pulls/${String(action.number)}/merge`, {
        merge_method: 'merge',
        sha: action.headSha,
      });
      if (res.status === 200) {
        await client.request('DELETE', `issues/${String(action.number)}/labels/${QUEUE_LABEL}`);
        return log;
      }
      if (
        isMovedRefusal(res) ||
        isTransient(res) ||
        (await somethingMoved(client, state, action))
      ) {
        log.push(`merge: ${message(res)}; retry on the next run`);
        return log;
      }
      if (!(await eject(client, action.number, `GitHub refused the merge (${message(res)})`))) {
        log.push(`could not remove the label from #${String(action.number)}; stopping`);
        return log;
      }
      continue;
    }
    return log;
  }
  log.push(`stopped after ${String(MAX_STEPS + MERGEABILITY_RETRIES)} steps`);
  return log;
}

export async function main(env = process.env) {
  const token = env.MERGE_QUEUE_TOKEN;
  if (typeof token !== 'string' || token === '') {
    console.log('::notice::merge-queue: MERGE_QUEUE_TOKEN is not set; the queue does nothing');
    return 0;
  }
  const repository = env.GITHUB_REPOSITORY;
  if (
    typeof repository !== 'string' ||
    !/^[A-Za-z0-9][\w-]*\/[A-Za-z0-9_][\w.-]*$/.test(repository)
  ) {
    console.error('merge-queue: GITHUB_REPOSITORY is missing or malformed');
    return 2;
  }
  const log = await advance(gitHub({ token, repository }), {
    resolveConflict: ({ entry, mainSha }) =>
      resolveReportConflict({ repo: process.cwd(), repository, token, entry, mainSha }),
    makeBatch: ({ members, mainSha, openPull }) =>
      buildBatch({ repo: process.cwd(), repository, token, members, mainSha, openPull }),
  });
  for (const line of log) console.log(`merge-queue ${line}`);
  if (typeof env.GITHUB_STEP_SUMMARY === 'string' && env.GITHUB_STEP_SUMMARY !== '') {
    appendFileSync(env.GITHUB_STEP_SUMMARY, `${log.map((line) => `- ${line}`).join('\n')}\n`);
  }
  return 0;
}

const invokedDirectly =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.error(`merge-queue: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    },
  );
}
