/**
 * Tests for the live-activity renderer: the fragment passes the output guard, keeps the
 * placeholder's shell, escapes everything GitHub supplied, links only into the repository, never
 * uses a lifecycle status word of its own, and renders every failure as a stable code.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  EVIDENCE_SHA,
  EVIL_URL,
  FIXTURE_TOKEN,
  NOW_MS,
  XSS_TITLE,
  fakeGitHub,
  fixturePayloads,
} from '../test-support/github-fixture.mjs';
import { createGitHubClient, fetchLiveSnapshot } from './live-github.mjs';
import { buildLiveModel } from './live-model.mjs';
import {
  LIVE_NOTE,
  durationText,
  renderLiveSection,
  renderLiveUnavailable,
  repoHref,
} from './live-render.mjs';
import { LIVE_ID, liveSectionOpenTag, locateLiveSlot } from './live-slot.mjs';
import { escapeHtml } from './markdown.mjs';
import { guardHtmlFragment } from './output-guard.mjs';
import { REPOSITORY_URL } from './repository.mjs';

const LIFECYCLE_WORDS = /\b(?:DONE|IN PROGRESS|NOT STARTED|BLOCKED|OPEN)\b/;

async function modelFor(options = {}, fetchOptions = {}) {
  const github = fakeGitHub({ payloads: fixturePayloads(options), ...fetchOptions });
  const client = createGitHubClient({ fetchImpl: github.fetchImpl, token: FIXTURE_TOKEN });
  const snapshot = await fetchLiveSnapshot(client, { evidenceSha: EVIDENCE_SHA });
  return buildLiveModel(
    { ...snapshot, fetchedAtMs: NOW_MS - 20_000 },
    { nowMs: NOW_MS, evidenceSha: EVIDENCE_SHA },
  );
}

function assertSafeFragment(html) {
  assert.deepEqual(guardHtmlFragment(html), []);
  assert.ok(html.startsWith(liveSectionOpenTag(EVIDENCE_SHA)));
  assert.ok(html.endsWith('</section>'));
  assert.ok(html.includes(`<h2 id="${LIVE_ID}-heading">Live activity</h2>`));
  assert.ok(html.includes(`<p class="live-note">${LIVE_NOTE}`));
  for (const anchor of html.match(/<a\b[^>]*>/g) ?? []) {
    if (anchor === '<a href="#decision-runway">') continue;
    assert.match(anchor, new RegExp(`^<a href="${REPOSITORY_URL}/[^"]*" rel="noopener">$`), anchor);
  }
  assert.ok(!html.includes(EVIL_URL));
  assert.ok(!html.includes('@'));
  assert.ok(!/<script|onerror|javascript:/i.test(html));
  const slot = locateLiveSlot(html);
  assert.equal(slot.evidenceSha, EVIDENCE_SHA);
  assert.equal(slot.end, html.length);
}

describe('momentum verdict', () => {
  test('names the limit when stalled and says nothing without a threshold', async () => {
    const model = await modelFor();
    const stalled = renderLiveSection({
      ...model,
      momentum: { ...model.momentum, stalled: true, idleMs: 5 * 3_600_000 },
    });
    assertSafeFragment(stalled);
    assert.ok(
      stalled.includes('stalled</span> No activity for more than 4 hours, the agreed limit.'),
    );
    const none = renderLiveSection({
      ...model,
      momentum: { ...model.momentum, stalled: null, thresholdMs: null },
    });
    assert.ok(!none.includes('stalled') && !none.includes('moving'));
  });

  test('durationText words whole hours and minutes', () => {
    assert.equal(durationText(4 * 3_600_000), '4 hours');
    assert.equal(durationText(3_600_000), '1 hour');
    assert.equal(durationText(90 * 60_000), '90 minutes');
    assert.equal(durationText(60_000), '1 minute');
    assert.equal(durationText(null), 'the limit');
  });
});

describe('renderLiveSection', () => {
  test('renders the four panels from a healthy model and passes the guard', async () => {
    const model = await modelFor();
    const html = renderLiveSection(model);
    assertSafeFragment(html);
    assert.ok(
      html.includes(
        '<p class="live-value">Last activity <time datetime="2026-10-31T17:56:00Z">4 min ago</time></p>',
      ),
    );
    assert.ok(
      html.includes(
        '3 open pull requests; oldest <a href="https://github.com/PlaidwareSolutions/fixora-platform/pull/74" rel="noopener">#74</a> (draft), opened',
      ),
    );
    assert.ok(html.includes('moving</span> Activity within the agreed limit of 4 hours.'));
    assert.ok(!html.includes('stalled'));
    for (const key of ['waiting', 'momentum', 'freshness', 'ci', 'in-flight', 'feed']) {
      assert.ok(html.includes(`aria-labelledby="live-${key}-heading"`), key);
    }
    assert.ok(html.indexOf('live-waiting-heading') < html.indexOf('live-freshness-heading'));
    assert.ok(html.includes('2 items waiting on you, oldest first'));
    assert.ok(html.includes('labelled needs-owner, opened <time'));
    assert.ok(html.includes('review requested from fixture-owner, opened <time'));
    assert.ok(html.includes('<a href="#decision-runway">founder decision runway</a>'));
    assert.ok(html.includes('<code>main</code> is 2 commits ahead of the report'));
    assert.ok(html.includes('Reconciliation pending'));
    assert.ok(html.includes(`href="${REPOSITORY_URL}/compare/${EVIDENCE_SHA}...main"`));
    assert.ok(html.includes('<span class="badge badge-pass">CI passed</span>'));
    assert.ok(html.includes('took 5 min 15 s'));
    assert.ok(html.includes('<code class="req">FIX-DATA-005</code>'));
    assert.ok(html.includes(`<a href="${REPOSITORY_URL}/pull/77" rel="noopener">#77</a>`));
    assert.ok(html.includes('<span class="badge badge-fail">CI failed</span>'));
    assert.ok(html.includes('review: approved'));
    assert.ok(html.includes('<span class="badge badge-draft">draft</span>'));
    assert.ok(html.includes('<span class="live-kind">reconciliation PR</span>'));
    assert.ok(html.includes('<span class="badge badge-running">CI running</span>'));
    assert.ok(html.includes('<ol class="live-feed">'));
    assert.ok(html.includes('<span class="live-kind">PR merged</span>'));
    assert.ok(html.includes('Fetched <time datetime="'));
    assert.ok(html.includes('>20 s ago</time>') || html.includes('>just now</time>'));
    assert.ok(html.includes('<time datetime="2026-10-31T17:48:00Z">12 min ago</time>'));
  });

  test('escapes hostile GitHub text and never uses GitHub-supplied links', async () => {
    const model = await modelFor();
    const html = renderLiveSection(model);
    assert.ok(html.includes(escapeHtml(XSS_TITLE)));
    assert.ok(
      html.includes(
        '&lt;script&gt;alert(1)&lt;/script&gt; &quot;quoted&quot; &amp; &lt;b&gt;bold&lt;/b&gt;',
      ),
    );
    assert.ok(html.includes('docs: reconcile &lt;b&gt;after&lt;/b&gt; FIX-DATA-005'));
    assert.ok(!html.includes('<b>'));
    assertSafeFragment(html);
  });

  test('uses no requirement lifecycle status word of its own', async () => {
    const html = renderLiveSection(await modelFor());
    assert.ok(!LIFECYCLE_WORDS.test(html), html.match(LIFECYCLE_WORDS)?.[0]);
    assert.ok(!LIFECYCLE_WORDS.test(LIVE_NOTE));
  });

  test('is deterministic for one model and time', async () => {
    const model = await modelFor();
    assert.equal(renderLiveSection(model), renderLiveSection(model));
  });

  test('renders a matching report, a diverged one and empty states', async () => {
    const match = renderLiveSection(await modelFor({ compareStatus: 'identical' }));
    assertSafeFragment(match);
    assert.ok(match.includes('Report matches <code>main</code>'));
    assert.ok(match.includes('Nothing is waiting for a reconciliation'));
    const diverged = renderLiveSection(await modelFor({ compareStatus: 'diverged' }));
    assert.ok(diverged.includes('Report evidence commit is not on <code>main</code>'));
    assert.ok(diverged.includes('as diverged relative to'));

    const quiet = {
      ...fixturePayloads(),
      '/pulls?state=open&sort=updated&direction=desc&per_page=10': [],
      '/pulls?state=closed&sort=updated&direction=desc&per_page=10': [],
      '/commits?sha=main&per_page=15': [],
      '/actions/runs?per_page=20&exclude_pull_requests=true': { total_count: 0, workflow_runs: [] },
    };
    const github = fakeGitHub({ payloads: quiet });
    const client = createGitHubClient({ fetchImpl: github.fetchImpl, token: FIXTURE_TOKEN });
    const snapshot = await fetchLiveSnapshot(client, { evidenceSha: EVIDENCE_SHA });
    const html = renderLiveSection(
      buildLiveModel(snapshot, { nowMs: NOW_MS, evidenceSha: EVIDENCE_SHA }),
    );
    assertSafeFragment(html);
    assert.ok(html.includes('<p class="live-empty">No open pull requests.</p>'));
    assert.ok(html.includes('<p class="live-value">Nothing is waiting on you.</p>'));
    assert.ok(html.includes('<p class="live-empty">No recent activity returned.</p>'));
    assert.ok(html.includes('No workflow run on <code>main</code> among the last 20 runs.'));
    assert.ok(!html.includes('Fetched <time'), 'no fetch time without a stamp');
  });

  test('shows a code per failed panel and keeps the others', async () => {
    const model = await modelFor(
      {},
      {
        fail: {
          '/pulls?state=open&sort=updated&direction=desc&per_page=10': { status: 500 },
          [`/compare/${EVIDENCE_SHA}...main`]: { status: 404 },
        },
      },
    );
    const html = renderLiveSection(model);
    assertSafeFragment(html);
    assert.ok(html.includes('Unavailable right now: <code>LIVE_GITHUB_HTTP_500</code>'));
    assert.ok(html.includes('Unavailable right now: <code>LIVE_EVIDENCE_SHA_UNKNOWN</code>'));
    assert.ok(html.includes('<span class="badge badge-pass">CI passed</span>'));
    assert.ok(html.includes('<ol class="live-feed">'));
  });
});

describe('renderLiveUnavailable and repoHref', () => {
  test('renders every code safely with the placeholder shell', () => {
    for (const code of [
      'LIVE_TOKEN_MISSING',
      'LIVE_GITHUB_HTTP_403',
      'LIVE_GITHUB_RATE_LIMITED',
      'LIVE_GITHUB_TIMEOUT',
      'LIVE_GITHUB_NETWORK',
      'LIVE_GITHUB_INVALID_JSON',
      'LIVE_FRAGMENT_REJECTED',
      'LIVE_INTERNAL',
    ]) {
      const html = renderLiveUnavailable(code, EVIDENCE_SHA);
      assertSafeFragment(html);
      assert.ok(html.includes(`Live activity is unavailable right now: <code>${code}</code>.`));
      assert.ok(html.includes('The report below is unaffected.'));
    }
    assert.ok(renderLiveUnavailable('<x>', EVIDENCE_SHA).includes('<code>&lt;x&gt;</code>'));
    assert.throws(() => renderLiveUnavailable('LIVE_INTERNAL', 'short'), TypeError);
  });

  test('repoHref is the last gate before a link is written', () => {
    assert.equal(repoHref(`${REPOSITORY_URL}/pull/1`), `${REPOSITORY_URL}/pull/1`);
    assert.throws(() => repoHref(EVIL_URL), TypeError);
    assert.throws(
      () => repoHref('https://github.com/PlaidwareSolutions/fixora-platform.evil/'),
      TypeError,
    );
    assert.throws(() => repoHref(null), TypeError);
  });
});
