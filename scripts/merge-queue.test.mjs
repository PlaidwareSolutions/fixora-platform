/** Merge queue: one step at a time, oldest first, never merging a tree CI has not passed. */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  QUEUE_LABEL,
  advance,
  checkState,
  decide,
  gitHub,
  main,
  queueOrder,
  readState,
} from './merge-queue.mjs';

const ready = (over = {}) => ({
  number: 10,
  queuedAt: '2026-12-01T10:00:00Z',
  draft: false,
  baseRef: 'main',
  sameRepo: true,
  mergeableState: 'clean',
  behindBy: 0,
  headSha: 'h'.repeat(40),
  checks: 'success',
  ...over,
});

describe('checkState', () => {
  test('none, pending, success, and every other final conclusion is a failure', () => {
    assert.equal(checkState([]), 'none');
    assert.equal(checkState(undefined), 'none');
    assert.equal(checkState([{ status: 'in_progress' }]), 'pending');
    assert.equal(checkState([{ status: 'queued' }]), 'pending');
    assert.equal(checkState([{ status: 'completed', conclusion: 'success' }]), 'success');
    for (const conclusion of ['failure', 'cancelled', 'skipped', 'timed_out', 'neutral', null]) {
      assert.equal(
        checkState([{ status: 'completed', conclusion }]),
        'failure',
        String(conclusion),
      );
    }
  });

  test('the newest run wins', () => {
    const runs = [
      { status: 'completed', conclusion: 'failure', started_at: '2026-12-01T10:00:00Z' },
      { status: 'completed', conclusion: 'success', started_at: '2026-12-01T11:00:00Z' },
    ];
    assert.equal(checkState(runs), 'success');
    assert.equal(checkState(runs.reverse()), 'success');
  });
});

describe('decide', () => {
  test('an empty queue is idle; a red main pauses a non-empty one', () => {
    assert.equal(decide({ mainRed: false, entries: [] }).type, 'idle');
    assert.equal(decide({ mainRed: true, entries: [] }).type, 'idle');
    assert.equal(decide({ mainRed: true, entries: [ready()] }).type, 'paused');
  });

  test('the oldest label goes first, then the lower number', () => {
    const order = queueOrder([
      ready({ number: 3, queuedAt: '2026-12-01T12:00:00Z' }),
      ready({ number: 9, queuedAt: '2026-12-01T09:00:00Z' }),
      ready({ number: 2, queuedAt: '2026-12-01T12:00:00Z' }),
    ]).map((e) => e.number);
    assert.deepEqual(order, [9, 2, 3]);
    assert.equal(
      decide({
        entries: [ready({ number: 5, queuedAt: 'b' }), ready({ number: 6, queuedAt: 'a' })],
      }).number,
      6,
    );
  });

  test('up to date with main and green merges, pinned to the head it judged', () => {
    const action = decide({ mainRed: false, entries: [ready()] });
    assert.deepEqual([action.type, action.number, action.headSha], ['merge', 10, 'h'.repeat(40)]);
    assert.equal(decide({ entries: [ready({ mergeableState: 'unstable' })] }).type, 'merge');
  });

  test('behind main is updated first, whatever its checks say', () => {
    for (const checks of ['success', 'failure', 'pending', 'none']) {
      assert.equal(decide({ entries: [ready({ behindBy: 2, checks })] }).type, 'update', checks);
    }
  });

  test('a green check on a head behind main never merges', () => {
    assert.notEqual(decide({ entries: [ready({ behindBy: 1 })] }).type, 'merge');
  });

  test('running or missing checks, or unknown mergeability, wait', () => {
    assert.equal(decide({ entries: [ready({ checks: 'pending' })] }).type, 'wait');
    assert.equal(decide({ entries: [ready({ checks: 'none' })] }).type, 'wait');
    assert.equal(decide({ entries: [ready({ mergeableState: 'unknown' })] }).type, 'wait');
    assert.equal(decide({ entries: [ready({ mergeableState: null })] }).type, 'wait');
    assert.equal(decide({ entries: [ready({ behindBy: null })] }).type, 'wait');
  });

  test('draft, another base, a fork, a conflict or failed checks eject', () => {
    for (const over of [
      { draft: true },
      { baseRef: 'release' },
      { sameRepo: false },
      { mergeableState: 'dirty' },
      { checks: 'failure' },
    ]) {
      const action = decide({ entries: [ready(over)] });
      assert.equal(action.type, 'eject', JSON.stringify(over));
      assert.ok(action.reason.length > 0);
    }
  });
});

/** A fake client: records calls; `responses` maps "METHOD path" to a status. */
function fakeClient(responses = {}) {
  const calls = [];
  return {
    calls,
    request: async (method, path, body) => {
      calls.push([method, path, body]);
      return { status: responses[`${method} ${path}`] ?? 200, body: { message: 'm' } };
    },
  };
}

/** A reader over a mutable list: entries leave it when their label is removed. */
function reader(client, entries, mainRed = false) {
  return async () => {
    const removed = new Set(
      client.calls
        .filter(([m, p]) => m === 'DELETE' && p.endsWith(`/labels/${QUEUE_LABEL}`))
        .map(([, p]) => Number(p.split('/')[1])),
    );
    return { mainRed, entries: entries.filter((e) => !removed.has(e.number)) };
  };
}

describe('advance', () => {
  test('ejects failed entries with a comment, then merges the next green one and unlabels it', async () => {
    const client = fakeClient();
    const entries = [
      ready({ number: 1, queuedAt: 'a', checks: 'failure' }),
      ready({ number: 2, queuedAt: 'b' }),
    ];
    await advance(client, reader(client, entries));
    const calls = client.calls.map(([m, p]) => `${m} ${p}`);
    assert.deepEqual(calls, [
      'DELETE issues/1/labels/queue',
      'POST issues/1/comments',
      'PUT pulls/2/merge',
      'DELETE issues/2/labels/queue',
    ]);
    assert.match(client.calls[1][2].body, /removed from the queue/);
    assert.deepEqual(client.calls[2][2], { merge_method: 'merge', sha: 'h'.repeat(40) });
  });

  test('updates a branch behind main and stops', async () => {
    const client = fakeClient();
    await advance(client, reader(client, [ready({ behindBy: 3 })]));
    assert.deepEqual(client.calls, [
      ['PUT', 'pulls/10/update-branch', { expected_head_sha: 'h'.repeat(40) }],
    ]);
  });

  test('a merge refused because the head moved (409) keeps the entry; any other refusal ejects it', async () => {
    const moved = fakeClient({ 'PUT pulls/10/merge': 409 });
    await advance(moved, reader(moved, [ready()]));
    assert.deepEqual(
      moved.calls.map(([m, p]) => `${m} ${p}`),
      ['PUT pulls/10/merge'],
    );

    const refused = fakeClient({ 'PUT pulls/10/merge': 405 });
    await advance(refused, reader(refused, [ready()]));
    assert.deepEqual(
      refused.calls.map(([m, p]) => `${m} ${p}`),
      ['PUT pulls/10/merge', 'DELETE issues/10/labels/queue', 'POST issues/10/comments'],
    );
    assert.match(refused.calls[2][2].body, /405/);
  });

  test('a red main, a wait or an empty queue does nothing', async () => {
    for (const [entries, red] of [
      [[ready()], true],
      [[ready({ checks: 'pending' })], false],
      [[], false],
    ]) {
      const client = fakeClient();
      await advance(client, reader(client, entries, red));
      assert.deepEqual(client.calls, []);
    }
  });
});

describe('readState', () => {
  const sha = 'm'.repeat(40);
  const head = 'h'.repeat(40);
  const routes = (over = {}) => ({
    'pulls?state=open&base=main&per_page=100&page=1': [
      { number: 7, labels: [{ name: 'queue' }] },
      { number: 8, labels: [{ name: 'other' }] },
    ],
    'branches/main': { commit: { sha } },
    'actions/workflows/ci.yml/runs?branch=main&event=push&per_page=10': {
      workflow_runs: [
        { status: 'in_progress' },
        { status: 'completed', conclusion: 'cancelled' },
        { status: 'completed', conclusion: 'success' },
      ],
    },
    'pulls/7': {
      number: 7,
      draft: false,
      created_at: '2026-12-01T08:00:00Z',
      mergeable_state: 'clean',
      base: { ref: 'main', repo: { full_name: 'o/r' } },
      head: { sha: head, repo: { full_name: 'o/r' } },
    },
    'issues/7/events?per_page=100&page=1': [
      { event: 'labeled', label: { name: 'queue' }, created_at: '2026-12-01T09:00:00Z' },
      { event: 'labeled', label: { name: 'queue' }, created_at: '2026-12-01T10:00:00Z' },
      { event: 'labeled', label: { name: 'x' }, created_at: '2026-12-01T11:00:00Z' },
    ],
    [`compare/${sha}...${head}`]: { behind_by: 0 },
    [`commits/${head}/check-runs?check_name=checks&filter=latest&per_page=100`]: {
      check_runs: [{ status: 'completed', conclusion: 'success' }],
    },
    ...over,
  });
  const client = (table) => ({
    get: async (path) => {
      if (!(path in table)) throw new Error(`unexpected GET ${path}`);
      return table[path];
    },
  });

  test('reads only labelled pull requests, the last label time, and ignores a cancelled main run', async () => {
    const state = await readState(client(routes()));
    assert.equal(state.mainRed, false);
    assert.deepEqual(state.entries, [
      {
        number: 7,
        queuedAt: '2026-12-01T10:00:00Z',
        draft: false,
        baseRef: 'main',
        sameRepo: true,
        mergeableState: 'clean',
        behindBy: 0,
        headSha: head,
        checks: 'success',
      },
    ]);
    assert.equal(decide(state).type, 'merge');
  });

  test('a failed main run is red; a fork is not the same repository', async () => {
    const state = await readState(
      client(
        routes({
          'actions/workflows/ci.yml/runs?branch=main&event=push&per_page=10': {
            workflow_runs: [{ status: 'completed', conclusion: 'failure' }],
          },
          'pulls/7': {
            number: 7,
            created_at: '2026-12-01T08:00:00Z',
            base: { ref: 'main', repo: { full_name: 'o/r' } },
            head: { sha: head, repo: { full_name: 'fork/r' } },
          },
        }),
      ),
    );
    assert.equal(state.mainRed, true);
    assert.equal(state.entries[0].sameRepo, false);
    assert.equal(state.entries[0].mergeableState, null);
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
