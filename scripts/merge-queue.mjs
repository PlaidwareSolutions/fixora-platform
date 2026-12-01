#!/usr/bin/env node
/**
 * Merge queue (owner decision of 2026-12-01: a queue of our own in GitHub Actions, because GitHub's
 * merge queue is offered only on organization-owned repositories; design record
 * docs/implementation/merge-queue-2026-12.md, lane rules in the operating model section 13.6).
 *
 * A lane queues a ready pull request by adding the `queue` label. Each run of
 * `.github/workflows/merge-queue.yml` advances the queue by at most one step, one pull request at a
 * time, oldest label first:
 *
 *   - `main` red (its newest finished, not cancelled, CI push run did not succeed): pause; nothing
 *     merges onto a red `main` (the fix or revert is merged by hand, operating model 13.2).
 *   - the head entry is a draft, targets another branch, comes from a fork, conflicts with `main`, or
 *     its required `checks` failed on its current head: eject it (remove the label, comment why) and
 *     look at the next entry;
 *   - the head entry is behind `main`: merge `main` into it (update-branch), which starts its CI on
 *     exactly the tree that would land;
 *   - its `checks` passed on a head that contains `main`: merge it (merge commit, pinned to that
 *     head), so `main` only ever receives a tree CI has already passed. A duplicate migration
 *     version fails `pnpm db:validate` in that run, so the later of two clashing branches is ejected
 *     and renumbers;
 *   - otherwise (CI running, GitHub still computing mergeability): wait for the next event.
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

export const QUEUE_LABEL = 'queue';
export const BASE_BRANCH = 'main';
export const REQUIRED_CHECK = 'checks';
/** The most ejections one run makes before it stops (a guard, not a limit lanes should meet). */
export const MAX_STEPS = 10;

/**
 * The state of the `checks` check run on a commit: `success`, `failure` (failed, cancelled, skipped,
 * timed out or anything else that is final and not success), `pending` (queued or running) or
 * `none` (no run yet). The newest run by start time wins.
 */
export function checkState(runs) {
  if (!Array.isArray(runs) || runs.length === 0) return 'none';
  const latest = [...runs].sort((a, b) =>
    String(b.started_at ?? '').localeCompare(String(a.started_at ?? '')),
  )[0];
  if (latest.status !== 'completed') return 'pending';
  return latest.conclusion === 'success' ? 'success' : 'failure';
}

/** Entries in queue order: the time the label was (last) added, then the pull request number. */
export function queueOrder(entries) {
  return [...entries].sort(
    (a, b) => String(a.queuedAt).localeCompare(String(b.queuedAt)) || a.number - b.number,
  );
}

/**
 * The one step to take now. `state` is `{ mainRed, entries }`; each entry is
 * `{ number, queuedAt, draft, baseRef, sameRepo, mergeableState, behindBy, headSha, checks }`.
 * Returns `{ type: 'idle' | 'paused' | 'wait' | 'eject' | 'update' | 'merge', number?, headSha?, reason? }`.
 */
export function decide(state) {
  const entries = queueOrder(state.entries ?? []);
  if (entries.length === 0) return { type: 'idle' };
  if (state.mainRed) {
    return { type: 'paused', reason: `main is red; the queue waits until it is fixed or reverted` };
  }
  const head = entries[0];
  const step = (type, reason) => ({ type, number: head.number, headSha: head.headSha, reason });
  if (head.draft) return step('eject', 'it is a draft; mark it ready, then add the label again');
  if (head.baseRef !== BASE_BRANCH) return step('eject', `it targets ${head.baseRef}, not main`);
  if (!head.sameRepo)
    return step('eject', 'it comes from a fork; the queue merges branches of this repository only');
  if (head.mergeableState === 'dirty') {
    return step(
      'eject',
      'it conflicts with main; merge main in, resolve, then add the label again',
    );
  }
  if (head.mergeableState === 'unknown' || head.mergeableState === null || head.behindBy === null) {
    return step('wait', 'GitHub is still computing mergeability');
  }
  if (head.behindBy > 0)
    return step('update', `it is ${String(head.behindBy)} commit(s) behind main`);
  if (head.checks === 'failure') {
    return step(
      'eject',
      `its required \`${REQUIRED_CHECK}\` failed on its current head (with main merged in)`,
    );
  }
  if (head.checks !== 'success')
    return step(
      'wait',
      `its \`${REQUIRED_CHECK}\` is ${head.checks === 'none' ? 'not started' : 'running'}`,
    );
  // anything else branch protection still requires (an unresolved review conversation) makes the
  // merge call fail, and that refusal ejects it with GitHub's own message
  return step('merge', 'up to date with main and green');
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

/** Every page of a list endpoint (100 a page, explicit page numbers). */
async function allPages(get, path, pick = (body) => body) {
  const items = [];
  for (let page = 1; page <= 20; page += 1) {
    const sep = path.includes('?') ? '&' : '?';
    const batch = pick(await get(`${path}${sep}per_page=100&page=${String(page)}`)) ?? [];
    items.push(...batch);
    if (batch.length < 100) break;
  }
  return items;
}

/** Reads the queue and `main` from GitHub into the shape `decide` takes. */
export async function readState(client) {
  const { get } = client;
  const pulls = await allPages(get, `pulls?state=open&base=${BASE_BRANCH}`);
  const queued = pulls.filter((pull) => (pull.labels ?? []).some((l) => l.name === QUEUE_LABEL));
  const main = await get(`branches/${BASE_BRANCH}`);
  const mainSha = main.commit.sha;
  const runs = await get(
    `actions/workflows/ci.yml/runs?branch=${BASE_BRANCH}&event=push&per_page=10`,
  );
  // a main run GitHub dropped while a newer one queued ends `cancelled`; it says nothing about main
  const newestDone = (runs.workflow_runs ?? []).find(
    (run) => run.status === 'completed' && run.conclusion !== 'cancelled',
  );
  const mainRed = newestDone !== undefined && newestDone.conclusion !== 'success';
  const entries = [];
  for (const listed of queued) {
    const pull = await get(`pulls/${String(listed.number)}`);
    const events = await allPages(get, `issues/${String(pull.number)}/events`);
    const labeled = events.filter((e) => e.event === 'labeled' && e.label?.name === QUEUE_LABEL);
    const queuedAt = labeled.at(-1)?.created_at ?? pull.created_at;
    const compare = await get(`compare/${mainSha}...${pull.head.sha}`);
    const checks = await get(
      `commits/${pull.head.sha}/check-runs?check_name=${REQUIRED_CHECK}&filter=latest&per_page=100`,
    );
    entries.push({
      number: pull.number,
      queuedAt,
      draft: pull.draft === true,
      baseRef: pull.base.ref,
      sameRepo: pull.head.repo?.full_name === pull.base.repo.full_name,
      mergeableState: pull.mergeable_state ?? null,
      behindBy: typeof compare.behind_by === 'number' ? compare.behind_by : null,
      headSha: pull.head.sha,
      checks: checkState(checks.check_runs),
    });
  }
  return { mainRed, mainSha, newestMainRun: newestDone?.html_url, entries };
}

const FOOTER = '\n\n---\n_Posted by the merge queue workflow (`scripts/merge-queue.mjs`)._';

/** Removes the label and comments why. */
async function eject(client, number, reason) {
  await client.request('DELETE', `issues/${String(number)}/labels/${QUEUE_LABEL}`);
  await client.request('POST', `issues/${String(number)}/comments`, {
    body: `Merge queue: removed from the queue because ${reason}.${FOOTER}`,
  });
}

/** Advances the queue by one step (plus any ejections before it); returns the log lines. */
export async function advance(client, read = readState) {
  const log = [];
  for (let i = 0; i < MAX_STEPS; i += 1) {
    const state = await read(client);
    const action = decide(state);
    log.push(
      `${action.type}${action.number ? ` #${String(action.number)}` : ''}: ${action.reason ?? 'queue empty'}`,
    );
    if (action.type === 'eject') {
      await eject(client, action.number, action.reason);
      continue;
    }
    if (action.type === 'update') {
      const res = await client.request('PUT', `pulls/${String(action.number)}/update-branch`, {
        expected_head_sha: action.headSha,
      });
      // 422 with a moved head: another push won the race; the next event decides again
      if (res.status >= 300)
        log.push(`update-branch: ${String(res.status)} ${res.body?.message ?? ''}`);
      return log;
    }
    if (action.type === 'merge') {
      const res = await client.request('PUT', `pulls/${String(action.number)}/merge`, {
        merge_method: 'merge',
        sha: action.headSha,
      });
      if (res.status === 200) {
        await client.request('DELETE', `issues/${String(action.number)}/labels/${QUEUE_LABEL}`);
        return log;
      }
      // 409: the head moved since it was read; the next event sees the new head
      if (res.status === 409) {
        log.push(`merge: 409 ${res.body?.message ?? ''}`);
        return log;
      }
      await eject(
        client,
        action.number,
        `GitHub refused the merge (${String(res.status)}: ${res.body?.message ?? 'no message'})`,
      );
      continue;
    }
    return log;
  }
  log.push(`stopped after ${String(MAX_STEPS)} steps`);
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
  const log = await advance(gitHub({ token, repository }));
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
