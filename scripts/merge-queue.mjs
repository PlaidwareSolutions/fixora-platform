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
  if (entries.length === 0) return { type: 'idle' };
  if (state.main === 'failure') {
    return {
      type: 'paused',
      reason: "main's newest commit failed CI; the queue waits until it is fixed or reverted",
    };
  }
  const head = entries[0];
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
  return { request, get };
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
async function commitCi(get, sha, event) {
  const body = await get(
    `actions/workflows/${CI_WORKFLOW}/runs?head_sha=${sha}&event=${event}&per_page=100`,
  );
  return ciState(body.workflow_runs);
}

/** Reads the queue and `main` from GitHub into the shape `decide` takes. */
export async function readState(client, now = Date.now()) {
  const { get } = client;
  const pulls = await allPages(get, `pulls?state=open&base=${BASE_BRANCH}`);
  const queued = pulls.filter((pull) => (pull.labels ?? []).some((l) => l.name === QUEUE_LABEL));
  const mainBranch = await get(`branches/${BASE_BRANCH}`);
  const mainSha = mainBranch.commit.sha;
  const mainAt = mainBranch.commit.commit?.committer?.date ?? null;
  const main = queued.length === 0 ? 'none' : await commitCi(get, mainSha, 'push');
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
      ci: await commitCi(get, pull.head.sha, 'pull_request'),
    });
  }
  return { main, mainSha, mainAt, now, entries };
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
  } = {},
) {
  const log = [];
  let retries = 0;
  for (let i = 0; i < MAX_STEPS + MERGEABILITY_RETRIES; i += 1) {
    const state = await read(client);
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
