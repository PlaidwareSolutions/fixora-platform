/** Merge queue: one step at a time, oldest first, never merging a tree CI has not passed. */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { FAILED_MARKER, batchBody } from './merge-queue-batch.mjs';
import {
  MERGEABILITY_RETRIES,
  NO_CI_TIMEOUT_MS,
  QUEUE_LABEL,
  advance,
  allPages,
  batchable,
  ciState,
  mergeRuns,
  newestRun,
  decide,
  gitHub,
  isMovedRefusal,
  isTransient,
  main,
  queueOrder,
  readState,
} from './merge-queue.mjs';

const NOW = Date.parse('2026-12-01T12:00:00Z');
const MAIN = '1'.repeat(40);
const HEAD = 'h'.repeat(40);

const ready = (over = {}) => ({
  number: 10,
  queuedAt: '2026-12-01T10:00:00Z',
  updatedAt: '2026-12-01T11:59:00Z',
  draft: false,
  baseRef: 'main',
  sameRepo: true,
  mergeableState: 'clean',
  behindBy: 0,
  headSha: HEAD,
  ci: 'success',
  ...over,
});
const state = (entries, over = {}) => ({
  main: 'success',
  mainSha: MAIN,
  now: NOW,
  entries,
  ...over,
});

describe('ciState', () => {
  test('none, pending, success, and every other final conclusion is a failure', () => {
    assert.equal(ciState([]), 'none');
    assert.equal(ciState(undefined), 'none');
    assert.equal(ciState([{ id: 1, status: 'in_progress' }]), 'pending');
    assert.equal(ciState([{ id: 1, status: 'queued' }]), 'pending');
    assert.equal(ciState([{ id: 1, status: 'completed', conclusion: 'success' }]), 'success');
    for (const conclusion of ['failure', 'cancelled', 'skipped', 'timed_out', 'neutral', null]) {
      assert.equal(
        ciState([{ id: 1, status: 'completed', conclusion }]),
        'failure',
        String(conclusion),
      );
    }
  });

  test('the newest run decides: a draft run is superseded by the queued ready run', () => {
    const draftRun = { id: 100, status: 'completed', conclusion: 'failure' };
    const readyRun = { id: 101, status: 'queued' };
    assert.equal(ciState([draftRun, readyRun]), 'pending');
    assert.equal(ciState([readyRun, draftRun]), 'pending');
    assert.equal(
      ciState([draftRun, { id: 101, status: 'completed', conclusion: 'success' }]),
      'success',
    );
  });
});

describe('decide', () => {
  test('an empty queue is idle; a red main pauses a non-empty one', () => {
    assert.equal(decide(state([])).type, 'idle');
    assert.equal(decide(state([], { main: 'failure' })).type, 'idle');
    assert.equal(decide(state([ready()], { main: 'failure' })).type, 'paused');
  });

  test('the oldest label goes first, then the lower number', () => {
    const order = queueOrder([
      ready({ number: 3, queuedAt: '2026-12-01T12:00:00Z' }),
      ready({ number: 9, queuedAt: '2026-12-01T09:00:00Z' }),
      ready({ number: 2, queuedAt: '2026-12-01T12:00:00Z' }),
    ]).map((e) => e.number);
    assert.deepEqual(order, [9, 2, 3]);
    assert.equal(
      decide(state([ready({ number: 5, queuedAt: 'b' }), ready({ number: 6, queuedAt: 'a' })]))
        .number,
      6,
    );
  });

  test('up to date with a green main and green itself merges, pinned to the head it judged', () => {
    const action = decide(state([ready()]));
    assert.deepEqual([action.type, action.number, action.headSha], ['merge', 10, HEAD]);
    for (const mergeableState of ['unstable', 'blocked', 'has_hooks']) {
      assert.equal(decide(state([ready({ mergeableState })])).type, 'merge', mergeableState);
    }
  });

  test("main's own run still running or not started: update may go on, merge waits", () => {
    for (const main of ['pending', 'none']) {
      assert.equal(decide(state([ready()], { main })).type, 'wait', main);
      assert.equal(decide(state([ready({ behindBy: 1 })], { main })).type, 'update', main);
    }
  });

  test('behind main is updated first, whatever its CI says', () => {
    for (const ci of ['success', 'failure', 'pending', 'none']) {
      assert.equal(decide(state([ready({ behindBy: 2, ci })])).type, 'update', ci);
    }
    // GitHub's `behind` with nothing to merge in (compare says 0) is stale: re-read, never update
    const stale = decide(state([ready({ mergeableState: 'behind' })]));
    assert.deepEqual([stale.type, stale.retry], ['wait', true]);
    assert.equal(decide(state([ready({ mergeableState: 'behind', behindBy: 1 })])).type, 'update');
  });

  test('a green run on a head behind main never merges', () => {
    assert.notEqual(decide(state([ready({ behindBy: 1 })])).type, 'merge');
  });

  test('main with no CI run on its newest commit for 30 minutes pauses; before that, merges wait', () => {
    const at = (ms) => new Date(NOW - ms).toISOString();
    assert.equal(decide(state([ready()], { main: 'none', mainAt: at(60_000) })).type, 'wait');
    assert.equal(
      decide(state([ready()], { main: 'none', mainAt: at(NO_CI_TIMEOUT_MS + 1000) })).type,
      'paused',
    );
    assert.equal(
      decide(state([ready()], { main: 'pending', mainAt: at(NO_CI_TIMEOUT_MS + 1000) })).type,
      'wait',
    );
  });

  test('running CI, or unknown mergeability (retryable), waits', () => {
    assert.equal(decide(state([ready({ ci: 'pending' })])).type, 'wait');
    for (const over of [
      { mergeableState: 'unknown' },
      { mergeableState: null },
      { behindBy: null },
    ]) {
      const action = decide(state([ready(over)]));
      assert.deepEqual([action.type, action.retry], ['wait', true], JSON.stringify(over));
    }
  });

  test('no CI run waits for 30 minutes after the last update, then ejects', () => {
    const at = (ms) => new Date(NOW - ms).toISOString();
    assert.equal(decide(state([ready({ ci: 'none', updatedAt: at(60_000) })])).type, 'wait');
    assert.equal(
      decide(state([ready({ ci: 'none', updatedAt: at(NO_CI_TIMEOUT_MS + 1000) })])).type,
      'eject',
    );
  });

  test('a conflict goes to the resolver first, whatever its CI says', () => {
    for (const ci of ['success', 'failure', 'pending']) {
      assert.equal(decide(state([ready({ mergeableState: 'dirty', ci })])).type, 'resolve', ci);
    }
  });

  test('draft, another base, a fork or failed CI eject', () => {
    for (const over of [
      { draft: true },
      { baseRef: 'release' },
      { sameRepo: false },
      { ci: 'failure' },
    ]) {
      const action = decide(state([ready(over)]));
      assert.equal(action.type, 'eject', JSON.stringify(over));
      assert.ok(action.reason.length > 0);
    }
  });
});

describe('refusals', () => {
  const res = (status, message) => ({ status, body: { message } });
  test('server errors and rate limits are transient; other 4xx are not', () => {
    assert.ok(isTransient(res(502)));
    assert.ok(isTransient(res(429)));
    assert.ok(isTransient(res(403, 'API rate limit exceeded')));
    assert.ok(!isTransient(res(403, 'Resource not accessible by personal access token')));
    assert.ok(!isTransient(res(422, 'merge conflict')));
  });
  test('a moved head or base waits; a permanent 405 does not', () => {
    assert.ok(isMovedRefusal(res(409, 'Head branch was modified')));
    assert.ok(
      isMovedRefusal(res(405, 'Base branch was modified. Review and try the merge again.')),
    );
    assert.ok(isMovedRefusal(res(405, 'Head branch is not up to date with the base branch')));
    assert.ok(!isMovedRefusal(res(405, 'All comments must be resolved')));
  });
});

/** A fake client: records calls; `responses` maps "METHOD path" to a status or {status, message}. */
function fakeClient(responses = {}, gets = {}) {
  const calls = [];
  return {
    calls,
    request: async (method, path, body) => {
      calls.push([method, path, body]);
      const r = responses[`${method} ${path}`] ?? 200;
      const [status, message] = typeof r === 'number' ? [r, 'm'] : [r.status, r.message];
      return { status, body: typeof r === 'object' && r.body ? r.body : { message } };
    },
    get: async (path) => {
      calls.push(['GET', path]);
      if (path === 'branches/main') return gets[path] ?? { commit: { sha: MAIN } };
      if (path in gets) return gets[path];
      throw new Error(`unexpected GET ${path}`);
    },
  };
}

/** A reader over a fixed list: entries leave it when their label is removed. */
function reader(entries, over = {}) {
  return async (client) => {
    const removed = new Set(
      client.calls
        .filter(([m, p]) => m === 'DELETE' && p.endsWith(`/labels/${QUEUE_LABEL}`))
        .map(([, p]) => Number(p.split('/')[1])),
    );
    return state(
      entries.filter((e) => !removed.has(e.number)),
      over,
    );
  };
}
const writes = (client) => client.calls.filter(([m]) => m !== 'GET').map(([m, p]) => `${m} ${p}`);
const noSleep = () => Promise.resolve();

describe('advance', () => {
  test('ejects failed entries with a comment, then merges the next green one and unlabels it', async () => {
    const client = fakeClient();
    const entries = [
      ready({ number: 1, queuedAt: 'a', ci: 'failure' }),
      ready({ number: 2, queuedAt: 'b' }),
    ];
    await advance(client, { read: reader(entries), sleep: noSleep });
    assert.deepEqual(writes(client), [
      'DELETE issues/1/labels/queue',
      'POST issues/1/comments',
      'PUT pulls/2/merge',
      'DELETE issues/2/labels/queue',
    ]);
    const comment = client.calls.find(([m]) => m === 'POST')[2].body;
    assert.match(comment, /removed from the queue/);
    assert.deepEqual(client.calls.find(([, p]) => p === 'pulls/2/merge')[2], {
      merge_method: 'merge',
      sha: HEAD,
    });
  });

  test('does not merge when main moved after the read', async () => {
    const client = fakeClient({}, { 'branches/main': { commit: { sha: 'n'.repeat(40) } } });
    await advance(client, { read: reader([ready()]), sleep: noSleep });
    assert.deepEqual(writes(client), []);
  });

  test('updates a branch behind main and stops', async () => {
    const client = fakeClient();
    await advance(client, { read: reader([ready({ behindBy: 3 })]), sleep: noSleep });
    assert.deepEqual(client.calls, [
      ['PUT', 'pulls/10/update-branch', { expected_head_sha: HEAD }],
    ]);
  });

  test('a refused update: transient or a moved head waits; otherwise it ejects', async () => {
    const transient = fakeClient({ 'PUT pulls/10/update-branch': 503 });
    await advance(transient, { read: reader([ready({ behindBy: 1 })]), sleep: noSleep });
    assert.deepEqual(writes(transient), ['PUT pulls/10/update-branch']);

    const moved = fakeClient(
      { 'PUT pulls/10/update-branch': 422 },
      { 'pulls/10': { head: { sha: 'x'.repeat(40) } } },
    );
    await advance(moved, { read: reader([ready({ behindBy: 1 })]), sleep: noSleep });
    assert.deepEqual(writes(moved), ['PUT pulls/10/update-branch']);

    const stuck = fakeClient(
      {
        'PUT pulls/10/update-branch': {
          status: 403,
          message: 'refusing to allow a token to update a workflow',
        },
      },
      {
        'pulls/10': { head: { sha: HEAD } },
        [`compare/${MAIN}...${HEAD}?per_page=1`]: { behind_by: 1 },
      },
    );
    await advance(stuck, { read: reader([ready({ behindBy: 1 })]), sleep: noSleep });
    assert.deepEqual(writes(stuck), [
      'PUT pulls/10/update-branch',
      'DELETE issues/10/labels/queue',
      'POST issues/10/comments',
    ]);
    assert.match(stuck.calls.at(-1)[2].body, /workflow/);

    // same head, but main moved or the distance to main changed: a lost race, retried
    for (const gets of [
      { 'branches/main': { commit: { sha: 'n'.repeat(40) } } },
      { [`compare/${MAIN}...${HEAD}?per_page=1`]: { behind_by: 2 } },
    ]) {
      const raced = fakeClient(
        { 'PUT pulls/10/update-branch': 422 },
        { 'pulls/10': { head: { sha: HEAD } }, ...gets },
      );
      await advance(raced, { read: reader([ready({ behindBy: 1 })]), sleep: noSleep });
      assert.deepEqual(writes(raced), ['PUT pulls/10/update-branch'], JSON.stringify(gets));
    }
  });

  test('a merge refused because something moved, or transiently, keeps the entry', async () => {
    for (const r of [409, 502, 429, { status: 405, message: 'Base branch was modified.' }]) {
      const client = fakeClient({ 'PUT pulls/10/merge': r });
      await advance(client, { read: reader([ready()]), sleep: noSleep });
      assert.deepEqual(writes(client), ['PUT pulls/10/merge'], JSON.stringify(r));
    }
  });

  test('a refusal of unknown wording after main moved under it is retried, not ejected', async () => {
    let mainReads = 0;
    const client = fakeClient(
      { 'PUT pulls/10/merge': { status: 405, message: 'Some new wording' } },
      { 'pulls/10': { head: { sha: HEAD } } },
    );
    const get = client.get;
    client.get = async (path) => {
      if (path === 'branches/main') {
        mainReads += 1;
        client.calls.push(['GET', path]);
        return { commit: { sha: mainReads === 1 ? MAIN : 'n'.repeat(40) } };
      }
      return get(path);
    };
    await advance(client, { read: reader([ready()]), sleep: noSleep });
    assert.deepEqual(writes(client), ['PUT pulls/10/merge']);
  });

  test('any other merge refusal ejects with GitHub’s message', async () => {
    const client = fakeClient(
      { 'PUT pulls/10/merge': { status: 405, message: 'All comments must be resolved' } },
      {
        'pulls/10': { head: { sha: HEAD } },
        [`compare/${MAIN}...${HEAD}?per_page=1`]: { behind_by: 0 },
      },
    );
    await advance(client, { read: reader([ready()]), sleep: noSleep });
    assert.deepEqual(writes(client), [
      'PUT pulls/10/merge',
      'DELETE issues/10/labels/queue',
      'POST issues/10/comments',
    ]);
    assert.match(client.calls.at(-1)[2].body, /405: All comments must be resolved/);
  });

  test('a resolved report conflict pushes and stops; a retryable one waits; any other ejects with why', async () => {
    const dirty = [ready({ mergeableState: 'dirty', headRef: 'feat/x' })];
    const seen = [];
    const resolvedClient = fakeClient();
    await advance(resolvedClient, {
      read: reader(dirty),
      sleep: noSleep,
      resolveConflict: (args) => {
        seen.push(args);
        return { resolved: true };
      },
    });
    assert.deepEqual(writes(resolvedClient), []);
    assert.deepEqual(seen, [{ entry: dirty[0], mainSha: MAIN }]);

    const retry = fakeClient();
    await advance(retry, {
      read: reader(dirty),
      sleep: noSleep,
      resolveConflict: () => ({ resolved: false, retry: true, reason: 'moved' }),
    });
    assert.deepEqual(writes(retry), []);

    const refused = fakeClient();
    await advance(refused, {
      read: reader(dirty),
      sleep: noSleep,
      resolveConflict: () => ({
        resolved: false,
        reason: 'the conflict is not only in the progress report (a.ts)',
      }),
    });
    assert.deepEqual(writes(refused), ['DELETE issues/10/labels/queue', 'POST issues/10/comments']);
    assert.match(
      refused.calls.at(-1)[2].body,
      /conflicts with main and the conflict is not only in the progress report \(a\.ts\)/,
    );

    const unconfigured = fakeClient();
    await advance(unconfigured, { read: reader(dirty), sleep: noSleep });
    assert.deepEqual(writes(unconfigured), [
      'DELETE issues/10/labels/queue',
      'POST issues/10/comments',
    ]);
  });

  test('a label that cannot be removed stops the run without commenting', async () => {
    const client = fakeClient({ 'DELETE issues/10/labels/queue': 403 });
    const log = await advance(client, { read: reader([ready({ ci: 'failure' })]), sleep: noSleep });
    assert.deepEqual(writes(client), ['DELETE issues/10/labels/queue']);
    assert.match(log.at(-1), /could not remove/);
  });

  test('unknown mergeability is re-read a few times within the run, then left for the next', async () => {
    let reads = 0;
    let sleeps = 0;
    const client = fakeClient();
    await advance(client, {
      read: async () => {
        reads += 1;
        return state([ready({ mergeableState: 'unknown' })]);
      },
      sleep: async () => {
        sleeps += 1;
      },
    });
    assert.equal(sleeps, MERGEABILITY_RETRIES);
    assert.equal(reads, MERGEABILITY_RETRIES + 1);
    assert.deepEqual(writes(client), []);
  });

  test('a red main, a wait or an empty queue does nothing', async () => {
    for (const [entries, over] of [
      [[ready()], { main: 'failure' }],
      [[ready({ ci: 'pending' })], {}],
      [[], {}],
    ]) {
      const client = fakeClient();
      await advance(client, { read: reader(entries, over), sleep: noSleep });
      assert.deepEqual(writes(client), []);
    }
  });
});

describe('readState', () => {
  const routes = (over = {}) => ({
    'pulls?state=open&base=main&per_page=100&page=1': [
      { number: 7, labels: [{ name: 'queue' }] },
      { number: 8, labels: [{ name: 'other' }] },
    ],
    'branches/main': { commit: { sha: MAIN } },
    'pulls?state=closed&base=main&sort=updated&direction=desc&per_page=50': [],
    [`actions/workflows/ci.yml/runs?head_sha=${MAIN}&event=push&per_page=100`]: {
      workflow_runs: [{ id: 5, status: 'completed', conclusion: 'success' }],
    },
    'pulls/7': {
      number: 7,
      draft: false,
      created_at: '2026-12-01T08:00:00Z',
      updated_at: '2026-12-01T11:00:00Z',
      mergeable_state: 'clean',
      base: { ref: 'main', repo: { full_name: 'o/r' } },
      head: { sha: HEAD, ref: 'feat/x', repo: { full_name: 'o/r' } },
    },
    'issues/7/events?per_page=100&page=1': [
      { event: 'labeled', label: { name: 'queue' }, created_at: '2026-12-01T09:00:00Z' },
      { event: 'labeled', label: { name: 'queue' }, created_at: '2026-12-01T10:00:00Z' },
      { event: 'labeled', label: { name: 'x' }, created_at: '2026-12-01T11:00:00Z' },
    ],
    [`compare/${MAIN}...${HEAD}?per_page=1`]: { behind_by: 0 },
    [`actions/workflows/ci.yml/runs?head_sha=${HEAD}&event=pull_request&per_page=100`]: {
      workflow_runs: [
        { id: 1, status: 'completed', conclusion: 'failure' },
        { id: 2, status: 'completed', conclusion: 'success' },
      ],
    },
    ...over,
  });
  const client = (table) => ({
    get: async (path) => {
      if (!(path in table)) throw new Error(`unexpected GET ${path}`);
      return table[path];
    },
  });

  test('a run the filtered list does not show yet is found in the unfiltered list, whose copy wins', async () => {
    const filtered = `actions/workflows/ci.yml/runs?head_sha=${HEAD}&event=pull_request&per_page=100`;
    const lagging = await readState(
      client(
        routes({
          [filtered]: { total_count: 0, workflow_runs: [] },
          'actions/workflows/ci.yml/runs?per_page=100': {
            workflow_runs: [
              {
                id: 9,
                head_sha: HEAD,
                event: 'pull_request',
                status: 'completed',
                conclusion: 'success',
              },
              { id: 8, head_sha: HEAD, event: 'push', status: 'completed', conclusion: 'failure' },
              { id: 10, head_sha: 'f'.repeat(40), event: 'pull_request', status: 'in_progress' },
            ],
          },
        }),
      ),
      NOW,
    );
    assert.equal(lagging.entries[0].ci, 'success');
    // the filter still shows a re-run as finished: the unfiltered copy of the same run decides
    assert.equal(
      ciState(
        mergeRuns(
          [{ id: 2, status: 'completed', conclusion: 'failure' }],
          [{ id: 2, head_sha: HEAD, event: 'pull_request', status: 'queued' }],
          HEAD,
          'pull_request',
        ),
      ),
      'pending',
    );
    assert.deepEqual(mergeRuns(undefined, undefined, HEAD, 'push'), []);
  });

  test('reads only labelled pull requests, the last label time, and CI by exact commit', async () => {
    const read = await readState(client(routes()), NOW);
    assert.equal(read.main, 'success');
    assert.deepEqual(read.entries, [
      {
        number: 7,
        queuedAt: '2026-12-01T10:00:00Z',
        updatedAt: '2026-12-01T11:00:00Z',
        draft: false,
        baseRef: 'main',
        sameRepo: true,
        mergeableState: 'clean',
        behindBy: 0,
        headSha: HEAD,
        headRef: 'feat/x',
        ci: 'success',
        unresolvedThreads: null,
      },
    ]);
    assert.deepEqual(read.batches, []);
    assert.equal(read.failedBatch, null);
    assert.equal(decide(read).type, 'merge');
  });

  test("main's failed run is red; a fork is not the same repository", async () => {
    const read = await readState(
      client(
        routes({
          [`actions/workflows/ci.yml/runs?head_sha=${MAIN}&event=push&per_page=100`]: {
            workflow_runs: [{ id: 5, status: 'completed', conclusion: 'failure' }],
          },
          'pulls/7': {
            number: 7,
            created_at: '2026-12-01T08:00:00Z',
            base: { ref: 'main', repo: { full_name: 'o/r' } },
            head: { sha: HEAD, repo: { full_name: 'fork/r' } },
          },
        }),
      ),
      NOW,
    );
    assert.equal(read.main, 'failure');
    assert.equal(read.entries[0].sameRepo, false);
    assert.equal(read.entries[0].mergeableState, null);
  });

  test('allPages follows full pages and stops at a short one', async () => {
    const asked = [];
    const get = async (path) => {
      asked.push(path);
      const page = Number(/page=(\d+)$/.exec(path)[1]);
      return Array.from({ length: page < 3 ? 100 : 7 }, (_, i) => page * 1000 + i);
    };
    const items = await allPages(get, 'pulls?state=open');
    assert.equal(items.length, 207);
    assert.deepEqual(asked, [
      'pulls?state=open&per_page=100&page=1',
      'pulls?state=open&per_page=100&page=2',
      'pulls?state=open&per_page=100&page=3',
    ]);
  });
});

describe('main and the client', () => {
  test('without a token it does nothing and succeeds', async () => {
    assert.equal(await main({}), 0);
  });

  test('a malformed repository is refused', async () => {
    assert.equal(await main({ MERGE_QUEUE_TOKEN: 't', GITHUB_REPOSITORY: '../x' }), 2);
  });

  test('the client sends the token to the repository path and throws on a failed GET', async () => {
    const seen = [];
    const fetchImpl = async (url, init) => {
      seen.push([url, init.method, init.headers.authorization, init.body]);
      return { status: url.endsWith('/bad') ? 404 : 200, text: async () => '{"message":"x"}' };
    };
    const c = gitHub({ token: 't', repository: 'o/r', fetchImpl });
    assert.deepEqual(await c.get('ok'), { message: 'x' });
    await assert.rejects(c.get('bad'), /404/);
    const res = await c.request('PUT', 'pulls/1/merge', { a: 1 });
    assert.equal(res.status, 200);
    assert.deepEqual(seen[0].slice(0, 3), [
      'https://api.github.com/repos/o/r/ok',
      'GET',
      'Bearer t',
    ]);
    assert.equal(seen[2][3], '{"a":1}');
  });
});

describe('batches', () => {
  const A = 'a'.repeat(40);
  const B = 'b'.repeat(40);
  const C = 'c'.repeat(40);
  const D = 'd'.repeat(40);
  const green = (number, headSha, over = {}) =>
    ready({
      number,
      headSha,
      headRef: `feat/${String(number)}`,
      queuedAt: `t${String(number)}`,
      behindBy: 2,
      mergeableState: 'behind',
      unresolvedThreads: 0,
      ...over,
    });
  const batch = (over = {}) => ({
    number: 90,
    headSha: 'e'.repeat(40),
    headRef: 'merge-queue/batch-1-2',
    createdAt: '2026-12-01T11:50:00Z',
    baseSha: MAIN,
    members: [
      { number: 1, headSha: A },
      { number: 2, headSha: B },
    ],
    ci: 'pending',
    ...over,
  });

  test('a member must be ready, green on its own head, and free of open conversations', () => {
    assert.equal(batchable(green(1, A)), true);
    assert.equal(batchable(green(1, A, { mergeableState: 'dirty' })), true);
    assert.equal(batchable(green(1, A, { ci: 'pending' })), false);
    assert.equal(batchable(green(1, A, { unresolvedThreads: 1 })), false);
    assert.equal(batchable(green(1, A, { unresolvedThreads: null })), false);
    assert.equal(batchable(green(1, A, { mergeableState: 'blocked' })), false);
    assert.equal(batchable(green(1, A, { draft: true })), false);
    assert.equal(batchable(green(1, A, { sameRepo: false })), false);
  });

  test('the first two to six ready entries, in queue order, become one batch', () => {
    const entries = [1, 2, 3, 4, 5, 6, 7].map((n) => green(n, n === 1 ? A : `${n}`.repeat(40)));
    const action = decide(state(entries));
    assert.equal(action.type, 'batch');
    assert.deepEqual(
      action.members.map((m) => m.number),
      [1, 2, 3, 4, 5, 6],
    );
    assert.deepEqual(action.members[0], { number: 1, headRef: 'feat/1', headSha: A });
  });

  test('a batch stops at the first entry that is not ready; one ready entry goes alone', () => {
    const two = decide(state([green(1, A), green(2, B), green(3, C, { ci: 'pending' })]));
    assert.deepEqual(
      two.members.map((m) => m.number),
      [1, 2],
    );
    assert.equal(decide(state([green(1, A), green(2, B, { ci: 'pending' })])).type, 'update');
    assert.equal(decide(state([green(1, A)])).type, 'update');
    assert.equal(decide(state([green(1, A), green(2, B)], { batching: false })).type, 'update');
  });

  test('after a failed batch its members go one at a time until they leave or change', () => {
    const failedBatch = {
      members: [
        { number: 1, headSha: A },
        { number: 2, headSha: B },
      ],
    };
    const entries = [green(1, A), green(2, B), green(3, C)];
    assert.equal(decide(state(entries, { failedBatch })).type, 'update');
    // #1 merged alone; #2 is still from the failed batch, so it goes alone too
    assert.equal(decide(state(entries.slice(1), { failedBatch })).type, 'update');
    // #2 pushed a fix: it may batch again
    const fixed = [green(2, D), green(3, C)];
    assert.equal(decide(state(fixed, { failedBatch })).type, 'batch');
  });

  test('after a failed batch of six each member is brought up to date alone, then later entries may batch', () => {
    const six = [1, 2, 3, 4, 5, 6].map((n) => green(n, `${n}`.repeat(40)));
    const failedBatch = { members: six.map(({ number, headSha }) => ({ number, headSha })) };
    const queue = [...six, green(7, A), green(8, B)];
    for (let left = 0; left < 6; left += 1) {
      const action = decide(state(queue.slice(left), { failedBatch }));
      assert.deepEqual([action.type, action.number], ['update', left + 1]);
    }
    assert.deepEqual(
      decide(state(queue.slice(6), { failedBatch })).members.map((m) => m.number),
      [7, 8],
    );
  });

  test('a member brought up to date after a failed batch merges alone, not with the rest of that batch', () => {
    const six = [1, 2, 3, 4, 5, 6].map((n) => green(n, `${n}`.repeat(40)));
    const failedBatch = { members: six.map(({ number, headSha }) => ({ number, headSha })) };
    const updated = green(1, A, { behindBy: 0, mergeableState: 'clean' });
    const action = decide(state([updated, ...six.slice(1)], { failedBatch }));
    assert.deepEqual([action.type, action.number], ['merge', 1]);
  });

  test('an open batch of six merges only as a whole: one member that moved drops it', () => {
    const six = [1, 2, 3, 4, 5, 6].map((n) => green(n, `${n}`.repeat(40)));
    const open = batch({
      ci: 'success',
      members: six.map(({ number, headSha }) => ({ number, headSha })),
    });
    const passed = decide(state(six, { batches: [open] }));
    assert.equal(passed.type, 'merge-batch');
    assert.equal(passed.members.length, 6);
    const moved = [...six.slice(0, 5), green(6, D)];
    assert.equal(decide(state(moved, { batches: [open] })).type, 'drop-batch');
    const unready = [...six.slice(0, 5), { ...six[5], unresolvedThreads: 1 }];
    assert.equal(decide(state(unready, { batches: [open] })).type, 'drop-batch');
  });

  test('an open batch waits for its CI, then merges on a green main', () => {
    const entries = [green(1, A), green(2, B)];
    assert.equal(decide(state(entries, { batches: [batch()] })).type, 'wait');
    const passed = decide(state(entries, { batches: [batch({ ci: 'success' })] }));
    assert.equal(passed.type, 'merge-batch');
    assert.equal(passed.number, 90);
    assert.equal(passed.headSha, 'e'.repeat(40));
    assert.equal(
      decide(state(entries, { main: 'pending', batches: [batch({ ci: 'success' })] })).type,
      'wait',
    );
    assert.equal(
      decide(state(entries, { main: 'failure', batches: [batch({ ci: 'success' })] })).type,
      'paused',
    );
  });

  test('a failed batch is failed; a stale one is dropped', () => {
    const entries = [green(1, A), green(2, B)];
    assert.equal(
      decide(state(entries, { batches: [batch({ ci: 'failure' })] })).type,
      'fail-batch',
    );
    assert.equal(
      decide(state([green(1, A), green(2, C)], { batches: [batch()] })).type,
      'drop-batch',
    );
    assert.equal(decide(state([green(1, A)], { batches: [batch()] })).type, 'drop-batch');
    assert.equal(
      decide(state(entries, { batches: [batch({ baseSha: 'n'.repeat(40) })] })).type,
      'drop-batch',
    );
    assert.equal(
      decide(
        state(entries, { batches: [batch({ ci: 'none', createdAt: '2026-12-01T11:00:00Z' })] }),
      ).type,
      'drop-batch',
    );
    const two = decide(state(entries, { batches: [batch(), batch({ number: 91 })] }));
    assert.deepEqual([two.type, two.number], ['drop-batch', 91]);
  });

  test('advance opens a pull request for a built batch and stops', async () => {
    const client = fakeClient({ 'POST pulls': { status: 201, body: { number: 90 } } });
    const built = [];
    const log = await advance(client, {
      read: reader([green(1, A), green(2, B)]),
      sleep: noSleep,
      makeBatch: async (args) => {
        built.push(args);
        const pullNumber = await args.openPull({
          branch: 'merge-queue/batch-1-2',
          members: args.members,
        });
        return {
          built: true,
          branch: 'merge-queue/batch-1-2',
          headSha: 'e'.repeat(40),
          members: args.members,
          pullNumber,
          note: 'ledger rows name the batch',
        };
      },
    });
    assert.equal(built[0].mainSha, MAIN);
    assert.deepEqual(writes(client), ['POST pulls']);
    assert.match(log.at(-1), /batch #90 opened for #1, #2 \(ledger rows name the batch\)/);
    const body = client.calls.find(([m]) => m === 'POST')[2];
    assert.equal(body.head, 'merge-queue/batch-1-2');
    assert.equal(body.base, 'main');
    assert.match(body.title, /#1, #2/);
    assert.match(body.body, /merge-queue-batch \{"base":"1{40}","members":\[\{"number":1/);
  });

  test('a batch that cannot be built, for any reason, lets the head go alone in the same run', async () => {
    for (const outcome of [
      { built: false, reason: 'fewer than two members merge together' },
      { built: false, retry: true, reason: 'fetch failed' },
      { built: false, retry: true, branch: 'merge-queue/batch-1-2', reason: 'no pull request' },
    ]) {
      const client = fakeClient();
      await advance(client, {
        read: reader([green(1, A), green(2, B)]),
        sleep: noSleep,
        makeBatch: async () => outcome,
      });
      assert.deepEqual(writes(client), [
        ...(outcome.branch ? ['DELETE git/refs/heads/merge-queue/batch-1-2'] : []),
        'PUT pulls/1/update-branch',
      ]);
    }
  });

  test("an open batch is dropped when a member stops being ready or its body is not the queue's", () => {
    const entries = [green(1, A), green(2, B)];
    for (const over of [{ draft: true }, { unresolvedThreads: 1 }, { ci: 'failure' }]) {
      const action = decide(state([green(1, A), green(2, B, over)], { batches: [batch()] }));
      assert.equal(action.type, 'drop-batch', JSON.stringify(over));
    }
    const invalid = decide(
      state(entries, {
        batches: [{ number: 95, headRef: 'merge-queue/batch-x', invalid: true, members: [] }],
      }),
    );
    assert.deepEqual([invalid.type, invalid.number], ['drop-batch', 95]);
  });

  test('a batch whose CI failed on its first attempt has its failed jobs re-run once, then is failed', async () => {
    const entries = [green(1, A), green(2, B)];
    const failed = (attempt) => batch({ ci: 'failure', ciRun: { id: 777, attempt } });
    const first = decide(state(entries, { batches: [failed(1)] }));
    assert.deepEqual([first.type, first.number, first.runId], ['rerun-batch', 90, 777]);
    assert.equal(decide(state(entries, { batches: [failed(2)] })).type, 'fail-batch');
    assert.deepEqual(newestRun([{ id: 5, run_attempt: 2 }, { id: 9 }]), { id: 9, attempt: 1 });
    assert.equal(newestRun([]), null);

    const ok = fakeClient({ 'POST actions/runs/777/rerun-failed-jobs': 201 });
    const log = await advance(ok, {
      read: reader(entries, { batches: [failed(1)] }),
      sleep: noSleep,
    });
    assert.deepEqual(writes(ok), ['POST actions/runs/777/rerun-failed-jobs']);
    assert.match(log.at(-1), /re-ran the failed jobs/);

    const transient = fakeClient({ 'POST actions/runs/777/rerun-failed-jobs': 503 });
    await advance(transient, { read: reader(entries, { batches: [failed(1)] }), sleep: noSleep });
    assert.deepEqual(writes(transient), ['POST actions/runs/777/rerun-failed-jobs']);

    // refused because an earlier run of the queue already started the re-run: wait, close nothing
    const under = fakeClient(
      { 'POST actions/runs/777/rerun-failed-jobs': 403 },
      { 'actions/runs/777': { status: 'queued', run_attempt: 2 } },
    );
    await advance(under, { read: reader(entries, { batches: [failed(1)] }), sleep: noSleep });
    assert.deepEqual(writes(under), ['POST actions/runs/777/rerun-failed-jobs']);

    // refused outright (a token without Actions write): the batch is failed as before
    const refused = fakeClient(
      { 'POST actions/runs/777/rerun-failed-jobs': 403 },
      { 'actions/runs/777': { status: 'completed', run_attempt: 1 }, 'pulls/90': { body: 'b' } },
    );
    let reads = 0;
    await advance(refused, {
      read: async () => state(entries, { batches: (reads += 1) === 1 ? [failed(1)] : [] }),
      sleep: noSleep,
    });
    assert.deepEqual(writes(refused).slice(0, 4), [
      'POST actions/runs/777/rerun-failed-jobs',
      'PATCH pulls/90',
      'POST issues/90/comments',
      'DELETE git/refs/heads/merge-queue/batch-1-2',
    ]);
  });

  test('a batch is not merged when main moved after the read, and a refusal retries or fails it', async () => {
    const moved = fakeClient({}, { 'branches/main': { commit: { sha: 'n'.repeat(40) } } });
    await advance(moved, {
      read: reader([green(1, A), green(2, B)], { batches: [batch({ ci: 'success' })] }),
      sleep: noSleep,
    });
    assert.deepEqual(writes(moved), []);
    const transient = fakeClient({ 'PUT pulls/90/merge': 503 });
    await advance(transient, {
      read: reader([green(1, A), green(2, B)], { batches: [batch({ ci: 'success' })] }),
      sleep: noSleep,
    });
    assert.deepEqual(writes(transient), ['PUT pulls/90/merge']);
  });

  test('a merged batch waits for GitHub to mark members merged, never closes one, and notes each', async () => {
    let reads = 0;
    const client = fakeClient(
      { 'PUT pulls/90/merge': { status: 200, body: { sha: 'f'.repeat(40) } } },
      {
        'pulls/1': { merged: true, state: 'closed', head: { sha: A } },
        get 'pulls/2'() {
          reads += 1;
          return { merged: reads >= 3, state: reads >= 3 ? 'closed' : 'open', head: { sha: B } };
        },
      },
    );
    const log = await advance(client, {
      read: reader([green(1, A), green(2, B)], { batches: [batch({ ci: 'success' })] }),
      sleep: noSleep,
    });
    assert.deepEqual(writes(client), [
      'PUT pulls/90/merge',
      'DELETE issues/1/labels/queue',
      'POST issues/1/comments',
      'DELETE issues/2/labels/queue',
      'POST issues/2/comments',
      'DELETE git/refs/heads/merge-queue/batch-1-2',
    ]);
    assert.equal(reads, 3);
    assert.deepEqual(client.calls.find(([, p]) => p === 'pulls/90/merge')[2], {
      merge_method: 'merge',
      sha: 'e'.repeat(40),
    });
    assert.match(
      client.calls.find(([m, p]) => m === 'POST' && p === 'issues/1/comments')[2].body,
      /merged into main with batch #90 \(merge commit f{40}\), tested together with #2/,
    );
    assert.equal(log[1], 'merged batch #90');
  });

  test('a member never marked merged, or pushed to meanwhile, is left open with a note', async () => {
    const client = fakeClient(
      { 'PUT pulls/90/merge': { status: 200, body: { sha: 'f'.repeat(40) } } },
      {
        'pulls/1': { merged: false, state: 'open', head: { sha: A } },
        'pulls/2': { merged: false, state: 'open', head: { sha: D } },
      },
    );
    await advance(client, {
      read: reader([green(1, A), green(2, B)], { batches: [batch({ ci: 'success' })] }),
      sleep: noSleep,
    });
    assert.ok(!writes(client).some((w) => w.startsWith('PATCH')));
    const note = (n) =>
      client.calls.find(([m, p]) => m === 'POST' && p === `issues/${n}/comments`)[2].body;
    assert.match(note(1), /has not marked it merged yet/);
    assert.match(note(2), /pushed to after that, so the newer commits did not/);
  });

  test('a failed batch is closed with the failure recorded, then the head goes alone', async () => {
    const client = fakeClient({}, { 'pulls/90': { body: 'members' } });
    let closed = false;
    const read = async (c) => {
      closed ||= c.calls.some(([m, p]) => m === 'PATCH' && p === 'pulls/90');
      return state([green(1, A), green(2, B)], {
        batches: closed ? [] : [batch({ ci: 'failure' })],
        failedBatch: closed ? { members: batch().members } : null,
      });
    };
    await advance(client, { read, sleep: noSleep });
    assert.deepEqual(writes(client), [
      'PATCH pulls/90',
      'POST issues/90/comments',
      'DELETE git/refs/heads/merge-queue/batch-1-2',
      'PUT pulls/1/update-branch',
    ]);
    const patch = client.calls.find(([m]) => m === 'PATCH')[2];
    assert.equal(patch.state, 'closed');
    assert.ok(patch.body.includes(FAILED_MARKER));
  });

  test('readState finds the open batch and the last failed one, and never queues a batch', async () => {
    const body = batchBody({
      members: [
        { number: 1, headSha: A },
        { number: 2, headSha: B },
      ],
      baseSha: MAIN,
    });
    const batchPull = {
      number: 90,
      body,
      created_at: '2026-12-01T11:50:00Z',
      labels: [{ name: 'queue' }],
      base: { repo: { full_name: 'o/r' } },
      head: { sha: C, ref: 'merge-queue/batch-1-2', repo: { full_name: 'o/r' } },
    };
    const table = {
      'pulls?state=open&base=main&per_page=100&page=1': [batchPull],
      'pulls?state=closed&base=main&sort=updated&direction=desc&per_page=50': [
        { ...batchPull, number: 80, body: `${body}\n${FAILED_MARKER}` },
      ],
      'branches/main': { commit: { sha: MAIN } },
      [`actions/workflows/ci.yml/runs?head_sha=${MAIN}&event=push&per_page=100`]: {
        workflow_runs: [{ id: 5, status: 'completed', conclusion: 'success' }],
      },
      [`actions/workflows/ci.yml/runs?head_sha=${C}&event=pull_request&per_page=100`]: {
        workflow_runs: [{ id: 6, status: 'in_progress' }],
      },
    };
    const read = await readState(
      {
        get: async (path) => {
          if (!(path in table)) throw new Error(`unexpected GET ${path}`);
          return table[path];
        },
      },
      NOW,
    );
    assert.deepEqual(read.entries, []);
    assert.equal(read.batches.length, 1);
    assert.deepEqual(read.batches[0].members, [
      { number: 1, headSha: A },
      { number: 2, headSha: B },
    ]);
    assert.equal(read.batches[0].ci, 'pending');
    assert.deepEqual(read.batches[0].ciRun, { id: 6, attempt: 1 });
    assert.equal(read.failedBatch.failed, true);
    assert.equal(read.main, 'success');
  });
});
