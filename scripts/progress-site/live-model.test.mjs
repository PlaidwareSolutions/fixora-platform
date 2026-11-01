/**
 * Tests for the live-activity model: the GitHub snapshot is read with a fake fetch, every panel
 * derives from it by stable rules, text is cleaned and bounded, links come only from validated
 * identifiers, failures become codes, and no GitHub-supplied URL or address survives.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  AMENDMENT_SHA,
  DATA_005_SHA,
  EVIDENCE_SHA,
  EVIL_URL,
  FIXTURE_TOKEN,
  MAIN_SHA,
  NOW_MS,
  XSS_SHA,
  fakeGitHub,
  fixturePayloads,
} from '../test-support/github-fixture.mjs';
import { createGitHubClient, fetchLiveSnapshot, LiveError, codeOf } from './live-github.mjs';
import {
  buildFeed,
  buildLiveModel,
  ciStateOf,
  cleanText,
  extractRequirementId,
  latestMainRun,
  latestRunFor,
  relativeTime,
  OWNER_LABEL,
  STALL_AFTER_MS,
  momentumOf,
  reviewStateOf,
  waitingOnOwnerOf,
} from './live-model.mjs';
import { REPOSITORY_URL } from './repository.mjs';

async function snapshotFor(options = {}, fetchOptions = {}) {
  const github = fakeGitHub({ payloads: fixturePayloads(options), ...fetchOptions });
  const client = createGitHubClient({ fetchImpl: github.fetchImpl, token: FIXTURE_TOKEN });
  const snapshot = await fetchLiveSnapshot(client, { evidenceSha: EVIDENCE_SHA });
  return { snapshot: { ...snapshot, fetchedAtMs: NOW_MS - 30_000 }, calls: github.calls };
}

describe('the GitHub client', () => {
  test('sends the token only in the Authorization header with the API version and agent', async () => {
    const { calls } = await snapshotFor();
    assert.ok(calls.length > 0);
    for (const call of calls) {
      assert.equal(call.method, 'GET');
      assert.equal(call.headers.Authorization, `Bearer ${FIXTURE_TOKEN}`);
      assert.equal(call.headers['X-GitHub-Api-Version'], '2022-11-28');
      assert.equal(call.headers['User-Agent'], 'fixora-progress-site');
      assert.equal(call.headers.Accept, 'application/vnd.github+json');
      assert.ok(!call.url.includes(FIXTURE_TOKEN));
    }
  });

  test('reads five sources plus two details per open pull request, capped', async () => {
    const { calls } = await snapshotFor();
    assert.equal(calls.length, 5 + 2 * 3);
    const paths = calls.map((call) => new URL(call.url).pathname);
    assert.ok(
      paths.includes(`/repos/PlaidwareSolutions/fixora-platform/compare/${EVIDENCE_SHA}...main`),
    );
    assert.ok(paths.includes('/repos/PlaidwareSolutions/fixora-platform/actions/runs'));
    const github = fakeGitHub();
    const client = createGitHubClient({ fetchImpl: github.fetchImpl, token: FIXTURE_TOKEN });
    await fetchLiveSnapshot(client, { evidenceSha: EVIDENCE_SHA, maxPullDetails: 1 });
    assert.equal(github.calls.length, 5 + 2);
  });

  test('refuses a missing token and maps every failure to a stable code', async () => {
    assert.throws(
      () => createGitHubClient({ fetchImpl: async () => new Response('{}'), token: '' }),
      (error) => error instanceof LiveError && error.code === 'LIVE_TOKEN_MISSING',
    );
    assert.throws(
      () => createGitHubClient({ fetchImpl: async () => new Response('{}'), token: undefined }),
      (error) => error.code === 'LIVE_TOKEN_MISSING',
    );
    const cases = [
      [{ '*': { status: 403 } }, 'LIVE_GITHUB_HTTP_403'],
      [
        { '*': { status: 403, headers: { 'x-ratelimit-remaining': '0' } } },
        'LIVE_GITHUB_RATE_LIMITED',
      ],
      [
        { '*': { status: 429, headers: { 'x-ratelimit-remaining': '0' } } },
        'LIVE_GITHUB_RATE_LIMITED',
      ],
      [{ '*': { status: 500 } }, 'LIVE_GITHUB_HTTP_500'],
      [{ '*': 'network' }, 'LIVE_GITHUB_NETWORK'],
      [{ '*': 'timeout' }, 'LIVE_GITHUB_TIMEOUT'],
    ];
    for (const [fail, code] of cases) {
      const { snapshot } = await snapshotFor({}, { fail });
      for (const source of ['commits', 'compare', 'openPulls', 'closedPulls', 'runs']) {
        assert.equal(snapshot[source].error, code, `${source} ${code}`);
      }
      assert.deepEqual(snapshot.details, {});
    }
    const invalid = fakeGitHub({
      payloads: { ...fixturePayloads(), '/commits?sha=main&per_page=15': 'invalid-json' },
    });
    const client = createGitHubClient({ fetchImpl: invalid.fetchImpl, token: FIXTURE_TOKEN });
    const snapshot = await fetchLiveSnapshot(client, { evidenceSha: EVIDENCE_SHA });
    assert.equal(snapshot.commits.error, 'LIVE_GITHUB_INVALID_JSON');
    assert.equal(snapshot.compare.error, undefined);
    const missing = await fetchLiveSnapshot(client, { evidenceSha: 'f'.repeat(40) });
    assert.equal(missing.compare.error, 'LIVE_EVIDENCE_SHA_UNKNOWN');
    const malformed = await fetchLiveSnapshot(client, { evidenceSha: 'nope' });
    assert.equal(malformed.compare.error, 'LIVE_EVIDENCE_SHA_INVALID');
    assert.equal(codeOf(new Error('x')), 'LIVE_INTERNAL');
  });
});

describe('text and time helpers', () => {
  test('extractRequirementId prefers the title, then the branch, and ignores lower case', () => {
    assert.equal(extractRequirementId('FIX-DATA-005 Redis', 'req/FIX-PLAT-001'), 'FIX-DATA-005');
    assert.equal(
      extractRequirementId('Redis foundation', 'req/FIX-DATA-005-redis'),
      'FIX-DATA-005',
    );
    assert.equal(extractRequirementId('docs: reconcile', 'docs/reconcile-after'), null);
    assert.equal(extractRequirementId('fix-data-005', null, undefined), null);
  });

  test('relativeTime uses coarse buckets and never reports the future', () => {
    const at = (seconds) => new Date(NOW_MS - seconds * 1000).toISOString();
    assert.equal(relativeTime(at(10), NOW_MS), 'just now');
    assert.equal(relativeTime(at(44), NOW_MS), 'just now');
    assert.equal(relativeTime(at(60), NOW_MS), '1 min ago');
    assert.equal(relativeTime(at(5 * 60), NOW_MS), '5 min ago');
    assert.equal(relativeTime(at(89 * 60), NOW_MS), '89 min ago');
    assert.equal(relativeTime(at(3 * 3600), NOW_MS), '3 h ago');
    assert.equal(relativeTime(at(35 * 3600), NOW_MS), '35 h ago');
    assert.equal(relativeTime(at(5 * 86400), NOW_MS), '5 d ago');
    assert.equal(relativeTime(at(30 * 86400), NOW_MS), 'on 2026-10-01');
    assert.equal(relativeTime(at(-3600), NOW_MS), 'just now');
    assert.equal(relativeTime('not a date', NOW_MS), 'at an unknown time');
    assert.equal(relativeTime(null, NOW_MS), 'at an unknown time');
  });

  test('cleanText strips control and direction characters, collapses space and bounds length', () => {
    const nul = String.fromCharCode(0);
    const override = String.fromCharCode(0x202e);
    const isolate = String.fromCharCode(0x2066, 0x2069);
    const bom = String.fromCharCode(0xfeff);
    assert.equal(cleanText(`  a${nul}b${override}c\n\n d  `), 'abc d');
    assert.equal(cleanText(`${isolate[0]}x${isolate[1]} y${bom}`), 'x y');
    assert.equal(cleanText(null), '');
    assert.equal(cleanText(12), '12');
    const long = 'x'.repeat(200);
    assert.equal(cleanText(long).length, 120);
    assert.ok(cleanText(long).endsWith('…'));
    assert.equal(cleanText('short', 10), 'short');
  });
});

describe('CI and review mapping', () => {
  test('ciStateOf covers every status and conclusion with CI wording only', () => {
    const cases = [
      [null, 'none', 'No CI run'],
      [{ status: 'completed', conclusion: 'success' }, 'pass', 'CI passed'],
      [{ status: 'completed', conclusion: 'failure' }, 'fail', 'CI failed'],
      [{ status: 'completed', conclusion: 'timed_out' }, 'fail', 'CI failed'],
      [{ status: 'completed', conclusion: 'startup_failure' }, 'fail', 'CI failed'],
      [{ status: 'completed', conclusion: 'cancelled' }, 'cancelled', 'CI cancelled'],
      [{ status: 'completed', conclusion: 'skipped' }, 'neutral', 'CI skipped'],
      [{ status: 'completed', conclusion: 'action_required' }, 'neutral', 'CI needs action'],
      [{ status: 'completed', conclusion: 'stale' }, 'neutral', 'CI stale'],
      [{ status: 'completed', conclusion: 'something_new' }, 'neutral', 'CI finished'],
      [{ status: 'in_progress', conclusion: null }, 'running', 'CI running'],
      [{ status: 'queued', conclusion: null }, 'queued', 'CI queued'],
      [{ status: 'waiting', conclusion: null }, 'queued', 'CI queued'],
      [{ status: 'pending', conclusion: null }, 'queued', 'CI queued'],
      [{ status: 'requested', conclusion: null }, 'queued', 'CI queued'],
      [{ status: 'mystery', conclusion: null }, 'neutral', 'CI unknown'],
      ['not an object', 'none', 'No CI run'],
    ];
    for (const [run, state, label] of cases) {
      assert.deepEqual(ciStateOf(run), { state, label }, JSON.stringify(run));
      assert.ok(!/\b(?:DONE|IN PROGRESS|NOT STARTED|BLOCKED|OPEN)\b/.test(label));
    }
  });

  test('run selection prefers the CI workflow on main and the newest run per head', () => {
    const runs =
      fixturePayloads()['/actions/runs?per_page=20&exclude_pull_requests=true'].workflow_runs;
    assert.equal(latestMainRun(runs).id, 41226295390);
    assert.equal(latestMainRun(runs, { preferredName: 'Nothing' }).id, 41226295390);
    assert.equal(latestMainRun(runs, { branch: 'nope' }), null);
    assert.equal(latestRunFor(runs, DATA_005_SHA).conclusion, 'failure');
    assert.equal(latestRunFor(runs, XSS_SHA).status, 'in_progress');
    assert.equal(latestRunFor(runs, AMENDMENT_SHA), null);
    assert.equal(latestRunFor(runs, 'short'), null);
    const twice = [
      { head_sha: MAIN_SHA, run_started_at: '2026-10-31T10:00:00Z', id: 1 },
      { head_sha: MAIN_SHA, run_started_at: '2026-10-31T11:00:00Z', id: 2 },
    ];
    assert.equal(latestRunFor(twice, MAIN_SHA).id, 2);
  });

  test('reviewStateOf takes the latest submitted review and ignores pending ones', () => {
    assert.deepEqual(reviewStateOf([]), { state: 'none', label: 'no review yet' });
    assert.deepEqual(reviewStateOf(undefined), {
      state: 'unknown',
      label: 'review state unavailable',
    });
    assert.deepEqual(
      reviewStateOf([
        { state: 'APPROVED', submitted_at: '2026-10-31T10:00:00Z' },
        { state: 'CHANGES_REQUESTED', submitted_at: '2026-10-31T11:00:00Z' },
        { state: 'PENDING', submitted_at: '2026-10-31T12:00:00Z' },
        { state: 'WHATEVER', submitted_at: '2026-10-31T13:00:00Z' },
      ]),
      { state: 'changes_requested', label: 'changes requested' },
    );
    assert.deepEqual(reviewStateOf([{ state: 'DISMISSED', submitted_at: 'x' }]), {
      state: 'dismissed',
      label: 'review dismissed',
    });
  });
});

describe('the feed', () => {
  test('merges sources newest first, drops merge commits that duplicate merged pull requests, caps', async () => {
    const { snapshot } = await snapshotFor();
    const feed = buildFeed(snapshot);
    assert.ok(feed.length <= 15);
    const kinds = feed.map((item) => item.kind);
    assert.ok(kinds.includes('pr_merged'));
    assert.ok(kinds.includes('commit'));
    assert.ok(kinds.includes('pr_opened'));
    assert.ok(kinds.includes('ci_run'));
    assert.ok(!kinds.includes('merge'), 'both merge commits duplicate merged pull requests');
    assert.ok(!feed.some((item) => item.ref === '#73'), 'closed without merge is not an event');
    assert.ok(
      !feed.some(
        (item) => item.kind === 'ci_run' && item.text.includes('reconcile-after-FIX-DATA-005'),
      ),
      'in-progress run is not an event yet',
    );
    for (let index = 1; index < feed.length; index += 1) {
      assert.ok(Date.parse(feed[index - 1].iso) >= Date.parse(feed[index].iso));
    }
    assert.equal(feed[0].kind, 'ci_run', 'the newest fixture event is the completed CI run');
    assert.equal(feed[0].ref, 'run 140');
    const openedIndex = feed.findIndex((item) => item.kind === 'pr_opened' && item.ref === '#79');
    const mergedIndex = feed.findIndex((item) => item.kind === 'pr_merged' && item.ref === '#76');
    assert.ok(
      openedIndex >= 0 && mergedIndex > openedIndex,
      'the opening of #79 precedes the merge of #76',
    );
    for (const item of feed) {
      assert.ok(item.url === null || item.url.startsWith(`${REPOSITORY_URL}/`), item.url);
    }
    assert.equal(buildFeed(snapshot, { cap: 3 }).length, 3);
    const merged = feed.find((item) => item.ref === '#75');
    assert.equal(merged.requirementId, 'FIX-EVT-004');
    assert.equal(merged.url, `${REPOSITORY_URL}/pull/75`);
    const ci = feed.find((item) => item.kind === 'ci_run' && item.outcome === 'fail');
    assert.equal(ci.text, 'CI on req/FIX-DATA-005-redis-foundation: CI failed');
    assert.equal(ci.requirementId, 'FIX-DATA-005');
  });

  test('keeps a merge commit whose pull request is not among the recently merged ones', () => {
    const snapshot = {
      commits: {
        data: [
          {
            sha: MAIN_SHA,
            parents: [{}, {}],
            commit: {
              message: 'Merge pull request #10 from x/y',
              committer: { date: '2026-10-31T10:00:00Z' },
            },
          },
        ],
      },
      closedPulls: { data: [] },
      openPulls: { data: [] },
      runs: { data: { workflow_runs: [] } },
    };
    const feed = buildFeed(snapshot);
    assert.equal(feed.length, 1);
    assert.equal(feed[0].kind, 'merge');
    assert.equal(feed[0].url, `${REPOSITORY_URL}/commit/${MAIN_SHA}`);
  });
});

describe('buildLiveModel', () => {
  test('describes freshness, CI on main, in-flight work and the feed from the snapshot', async () => {
    const { snapshot } = await snapshotFor();
    const model = buildLiveModel(snapshot, { nowMs: NOW_MS, evidenceSha: EVIDENCE_SHA });
    assert.equal(model.evidenceSha, EVIDENCE_SHA);
    assert.equal(model.fetchedIso, new Date(NOW_MS - 30_000).toISOString());
    assert.equal(model.freshness.state, 'ahead');
    assert.equal(model.freshness.aheadBy, 2);
    assert.equal(model.freshness.behindBy, 0);
    assert.equal(model.freshness.headSha, MAIN_SHA);
    assert.equal(model.freshness.compareUrl, `${REPOSITORY_URL}/compare/${EVIDENCE_SHA}...main`);
    assert.equal(model.ci.state, 'pass');
    assert.equal(model.ci.name, 'CI');
    assert.equal(model.ci.durationSec, 315);
    assert.equal(model.ci.headSha, MAIN_SHA);
    assert.equal(model.ci.url, `${REPOSITORY_URL}/actions/runs/41226295390`);
    assert.equal(model.inFlight.error, null);
    assert.deepEqual(
      model.inFlight.items.map((item) => item.number),
      [77, 79, 74],
    );
    const [data005, reconcile, amendment] = model.inFlight.items;
    assert.equal(data005.requirementId, 'FIX-DATA-005');
    assert.equal(data005.branch, 'req/FIX-DATA-005-redis-foundation');
    assert.equal(data005.branchUrl, `${REPOSITORY_URL}/tree/req/FIX-DATA-005-redis-foundation`);
    assert.equal(data005.review.label, 'approved');
    assert.equal(data005.ci.state, 'fail');
    assert.equal(data005.ci.url, `${REPOSITORY_URL}/actions/runs/41226295392`);
    assert.equal(data005.lastCommit.sha7, DATA_005_SHA.slice(0, 7));
    assert.equal(
      data005.lastCommit.subject,
      'FIX-DATA-005 implement Redis namespace, cache and lock foundation',
    );
    assert.equal(data005.draft, false);
    assert.equal(data005.reconciliation, false);
    assert.equal(reconcile.reconciliation, true);
    assert.equal(reconcile.ci.state, 'running');
    assert.equal(reconcile.review.label, 'no review yet');
    assert.equal(amendment.draft, true);
    assert.equal(amendment.review.label, 'changes requested');
    assert.equal(amendment.ci.state, 'none');
    assert.equal(model.feed.error, null);
    assert.ok(model.feed.items.length > 0);
    const serialised = JSON.stringify(model);
    assert.ok(!serialised.includes(EVIL_URL));
    assert.ok(!serialised.includes('@'));
  });

  test('reports a matching report, a diverged one and an unavailable comparison', async () => {
    const identical = buildLiveModel((await snapshotFor({ compareStatus: 'identical' })).snapshot, {
      nowMs: NOW_MS,
      evidenceSha: EVIDENCE_SHA,
    });
    assert.equal(identical.freshness.state, 'match');
    assert.equal(identical.freshness.aheadBy, 0);
    const diverged = buildLiveModel((await snapshotFor({ compareStatus: 'diverged' })).snapshot, {
      nowMs: NOW_MS,
      evidenceSha: EVIDENCE_SHA,
    });
    assert.equal(diverged.freshness.state, 'diverged');
    const compareFails = await snapshotFor(
      {},
      { fail: { [`/compare/${EVIDENCE_SHA}...main`]: { status: 404 } } },
    );
    const unknown = buildLiveModel(compareFails.snapshot, {
      nowMs: NOW_MS,
      evidenceSha: EVIDENCE_SHA,
    });
    assert.equal(unknown.freshness.state, 'unavailable');
    assert.equal(unknown.freshness.error, 'LIVE_EVIDENCE_SHA_UNKNOWN');
    assert.equal(unknown.ci.state, 'pass', 'other panels are unaffected');
  });

  test('carries partial and total failures as codes per panel', async () => {
    const partial = await snapshotFor(
      {},
      {
        fail: {
          '/pulls?state=open&sort=updated&direction=desc&per_page=10': { status: 500 },
          '/actions/runs?per_page=20&exclude_pull_requests=true': 'network',
        },
      },
    );
    const model = buildLiveModel(partial.snapshot, { nowMs: NOW_MS, evidenceSha: EVIDENCE_SHA });
    assert.equal(model.inFlight.error, 'LIVE_GITHUB_HTTP_500');
    assert.deepEqual(model.inFlight.items, []);
    assert.equal(model.ci.state, 'unavailable');
    assert.equal(model.ci.error, 'LIVE_GITHUB_NETWORK');
    assert.equal(model.feed.error, null, 'commits and merged pull requests still feed the list');
    assert.ok(
      model.feed.items.every((item) => item.kind !== 'ci_run' && item.kind !== 'pr_opened'),
    );

    const total = await snapshotFor({}, { fail: { '*': { status: 401 } } });
    const dead = buildLiveModel(total.snapshot, { nowMs: NOW_MS, evidenceSha: EVIDENCE_SHA });
    assert.equal(dead.freshness.error, 'LIVE_GITHUB_HTTP_401');
    assert.equal(dead.ci.error, 'LIVE_GITHUB_HTTP_401');
    assert.equal(dead.inFlight.error, 'LIVE_GITHUB_HTTP_401');
    assert.equal(dead.feed.error, 'LIVE_GITHUB_HTTP_401');
    assert.deepEqual(dead.feed.items, []);
  });

  test('tolerates malformed payload shapes without throwing', () => {
    const snapshot = {
      commits: { data: { not: 'an array' } },
      compare: { data: { status: 'sideways' } },
      openPulls: { data: [{ number: 'x' }, { number: 5, title: null, head: null }] },
      closedPulls: { data: null },
      runs: { data: [] },
      details: { 5: { headCommit: { data: { sha: 'short' } }, reviews: { data: 'nope' } } },
    };
    const model = buildLiveModel(snapshot, { nowMs: NOW_MS, evidenceSha: EVIDENCE_SHA });
    assert.equal(model.freshness.state, 'unavailable');
    assert.equal(model.freshness.error, 'LIVE_GITHUB_SHAPE');
    assert.equal(model.ci.state, 'none');
    assert.equal(model.inFlight.items.length, 1);
    assert.equal(model.inFlight.items[0].title, '');
    assert.equal(model.inFlight.items[0].branchUrl, null);
    assert.equal(model.inFlight.items[0].lastCommit, null);
    assert.equal(model.inFlight.items[0].review.state, 'unknown');
    assert.equal(model.fetchedIso, null);
    assert.throws(
      () => buildLiveModel(null, { nowMs: NOW_MS, evidenceSha: EVIDENCE_SHA }),
      TypeError,
    );
    assert.throws(
      () => buildLiveModel(snapshot, { nowMs: 'now', evidenceSha: EVIDENCE_SHA }),
      TypeError,
    );
  });
});

describe('waiting on the owner', () => {
  test('lists labelled and review-requested pull requests, oldest first', async () => {
    const { snapshot } = await snapshotFor();
    const model = buildLiveModel(snapshot, { nowMs: NOW_MS, evidenceSha: EVIDENCE_SHA });
    assert.equal(model.waiting.error, null);
    assert.deepEqual(
      model.waiting.items.map((item) => [item.number, item.reasons]),
      [
        [74, ['labelled needs-owner']],
        [77, ['review requested from fixture-owner']],
      ],
    );
    assert.equal(model.waiting.items[0].draft, true);
    assert.equal(model.waiting.items[1].requirementId, 'FIX-DATA-005');
    assert.equal(model.waiting.items[1].url, `${REPOSITORY_URL}/pull/77`);
    assert.equal(OWNER_LABEL, 'needs-owner');
  });

  test('ignores review requests on drafts and reports a failed source', async () => {
    const draftOnly = waitingOnOwnerOf({
      openPulls: {
        data: [
          { number: 9, title: 't', draft: true, requested_reviewers: [{ login: 'x' }], labels: [] },
          { number: 10, title: 'u', draft: false, requested_reviewers: [], labels: null },
        ],
      },
    });
    assert.deepEqual(draftOnly, { items: [], error: null });
    const failed = await snapshotFor(
      {},
      { fail: { '/pulls?state=open&sort=updated&direction=desc&per_page=10': { status: 500 } } },
    );
    assert.deepEqual(waitingOnOwnerOf(failed.snapshot), {
      items: [],
      error: 'LIVE_GITHUB_HTTP_500',
    });
  });
});

describe('momentum', () => {
  test('reports the newest event anywhere and the oldest open pull request', async () => {
    const { snapshot } = await snapshotFor();
    const momentum = momentumOf(snapshot, NOW_MS);
    assert.equal(momentum.error, null);
    assert.equal(momentum.latest.iso, '2026-10-31T17:56:00Z');
    assert.equal(momentum.latest.text, 'CI on docs/reconcile-after-FIX-DATA-005');
    assert.equal(momentum.idleMs, 4 * 60 * 1000);
    assert.equal(momentum.openCount, 3);
    assert.equal(momentum.oldest.number, 74);
    assert.equal(momentum.oldest.draft, true);
    assert.equal(momentum.oldest.url, `${REPOSITORY_URL}/pull/74`);
    assert.equal(momentum.thresholdMs, 4 * 60 * 60 * 1000);
    assert.equal(momentum.stalled, false, 'four minutes idle is within the four-hour limit');
    assert.equal(STALL_AFTER_MS, 4 * 60 * 60 * 1000, 'the owner set four hours on 2026-10-31');
    assert.equal(momentumOf(snapshot, NOW_MS, null).stalled, null, 'no threshold, no verdict');
  });

  test('applies a threshold only when one is given', async () => {
    const { snapshot } = await snapshotFor();
    assert.equal(momentumOf(snapshot, NOW_MS, 60_000).stalled, true);
    assert.equal(momentumOf(snapshot, NOW_MS, 60 * 60_000).stalled, false);
    const quiet = momentumOf({ commits: { data: [] }, openPulls: { data: [] } }, NOW_MS, 1);
    assert.equal(quiet.latest, null);
    assert.equal(quiet.stalled, null);
    assert.equal(quiet.oldest, null);
    const dead = await snapshotFor({}, { fail: { '*': { status: 500 } } });
    assert.deepEqual(momentumOf(dead.snapshot, NOW_MS), { error: 'LIVE_GITHUB_HTTP_500' });
  });
});
