/**
 * Tests for the derived visuals' rendering and the repository links: the board lists every
 * requirement with its status and flags the next one, the timeline is a deterministic step chart
 * with a text alternative, pull-request mentions and commit SHAs become repository links, and no
 * link can point anywhere but the repository.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { makeReport } from '../test-support/progress-report-fixture.mjs';
import { dayNumber, dayOf, isCalendarDate } from './derive.mjs';
import { ALLOWED_LINK_TAGS, REQUIRED_RESPONSE_HEADERS, guardOutput } from './output-guard.mjs';
import {
  STATUS_CLASSES,
  TIMELINE_ID,
  externalLink,
  linkCommitSpans,
  linkPullRequests,
  renderDecisionRunway,
  renderDeliveryTimeline,
  renderExitGate,
  renderFeatureDelivery,
  renderSequenceBoard,
} from './render-visuals.mjs';
import { parseReport } from './report-model.mjs';
import { REPOSITORY_URL } from './repository.mjs';

const { model } = parseReport(makeReport());
const SHA = 'e94903f686dd6dc9573a2e4395ebeb7207bf03ee';

/** The visuals are part of the built page, so they are checked with the page guard. */
const asPage = (html) => ({
  'index.html': `<!doctype html>\n<html><head>${ALLOWED_LINK_TAGS[0]}</head><body>${html}</body></html>`,
  'site.css': 'body { color: #000; }',
  '404.html': `<!doctype html>\n<html><head>${ALLOWED_LINK_TAGS[1]}</head><body><p>Not found</p></body></html>`,
  _headers: `/*\n${REQUIRED_RESPONSE_HEADERS.map((header) => `  ${header}: x`).join('\n')}\n`,
});

function assertSafe(html) {
  assert.deepEqual(guardOutput(asPage(html)), []);
  for (const anchor of html.match(/<a\b[^>]*>/g) ?? []) {
    assert.match(anchor, new RegExp(`^<a href="${REPOSITORY_URL}/[^"]*" rel="noopener"`), anchor);
  }
  assert.ok(!/\sstyle=/.test(html));
}

describe('calendar helpers', () => {
  test('dayNumber and dayOf count days with integer arithmetic', () => {
    assert.equal(dayNumber(1970, 1, 1), 0);
    assert.equal(dayNumber(2000, 3, 1), 11017);
    assert.equal(dayOf('2026-10-31') - dayOf('2026-09-27'), 34);
    assert.equal(dayOf('2024-03-01') - dayOf('2024-02-28'), 2);
    assert.equal(dayOf('2026-01-01') - dayOf('2025-12-31'), 1);
  });

  test('isCalendarDate accepts real dates only', () => {
    for (const ok of ['2026-09-27', '2024-02-29', '2026-12-31', '1999-01-01'])
      assert.ok(isCalendarDate(ok), ok);
    for (const bad of [
      '2026-02-30',
      '2026-13-01',
      '2026-00-10',
      '2023-02-29',
      '26-09-27',
      '2026-9-7',
      'today',
      '',
      null,
    ])
      assert.equal(isCalendarDate(bad), false, String(bad));
  });
});

describe('renderSequenceBoard', () => {
  const html = renderSequenceBoard(model.visuals.board, model.claims);

  test('lists every requirement in order with its status, link and title', () => {
    assertSafe(html);
    assert.equal(html.match(/<li class="board-item/g).length, 4);
    assert.ok(
      html.includes(
        '<figure class="board-figure" id="wave-0-board" aria-labelledby="wave-0-board-heading">',
      ),
    );
    assert.ok(html.includes('<h3 id="wave-0-board-heading">Wave 0 execution sequence</h3>'));
    assert.ok(
      html.includes(
        `<a href="${REPOSITORY_URL}/blob/main/docs/requirements/wave-0/FIX-REPO-001.md" rel="noopener" class="board-id"><span class="board-seq">01</span> <code class="req">FIX-REPO-001</code></a> <span class="badge badge-done">DONE</span>`,
      ),
    );
    assert.ok(html.includes('title="Initialize the monorepo"'));
    assert.ok(html.includes('<span class="visually-hidden">, Initialize the monorepo</span>'));
    assert.ok(html.includes('<span class="badge badge-not-started">NOT STARTED</span>'));
    assert.ok(html.includes('4 requirements in execution order'));
    assert.ok(html.includes('2 DONE, 2 NOT STARTED.'));
    assert.ok(html.includes('Next in sequence: FIX-REPO-002.'));
    const order = [...html.matchAll(/<code class="req">(FIX-[A-Z]+-\d+)<\/code>/g)].map(
      (m) => m[1],
    );
    assert.deepEqual(order, ['FIX-REPO-001', 'FIX-REPO-003', 'FIX-REPO-002', 'FIX-REPO-004']);
  });

  test('flags exactly the next requirement and anything awaiting merge', () => {
    assert.equal(html.match(/board-next/g).length, 1);
    assert.equal(html.match(/aria-current="step"/g).length, 1);
    const next = html.slice(html.indexOf('board-next'), html.indexOf('FIX-REPO-004'));
    assert.ok(next.includes('FIX-REPO-002'));
    assert.ok(next.includes('<span class="board-flag board-flag-next">Next</span>'));
    assert.ok(!html.includes('awaiting merge'));
    const claims = { ...model.claims, next: 'FIX-REPO-004', awaitingMerge: ['FIX-REPO-002'] };
    const flagged = renderSequenceBoard(model.visuals.board, claims);
    assert.ok(flagged.includes('<span class="board-flag">awaiting merge</span>'));
    assert.ok(flagged.includes('Next in sequence: FIX-REPO-004.'));
    const none = renderSequenceBoard(model.visuals.board, { ...model.claims, next: 'FIX-ID-001' });
    assert.ok(!none.includes('board-next'));
    assert.ok(!none.includes('Next in sequence'));
    assertSafe(flagged);
  });

  test('status classes match the badge classes the page already uses', () => {
    assert.deepEqual(Object.keys(STATUS_CLASSES), [
      'DONE',
      'IN PROGRESS',
      'NOT STARTED',
      'BLOCKED',
      'OPEN',
    ]);
    assert.equal(renderSequenceBoard(model.visuals.board, model.claims), html);
  });
});

describe('renderDeliveryTimeline', () => {
  const fixtureHtml = renderDeliveryTimeline(model.visuals.timeline);
  const long = {
    wave: 0,
    total: 41,
    start: '2026-09-27',
    end: '2026-10-31',
    final: 21,
    merges: [],
    steps: [
      { date: '2026-09-27', merged: 2, cumulative: 2, ids: ['FIX-REPO-001', 'FIX-REPO-003'] },
      {
        date: '2026-09-28',
        merged: 3,
        cumulative: 5,
        ids: ['FIX-REPO-002', 'FIX-REPO-004', 'FIX-REPO-005'],
      },
      {
        date: '2026-09-29',
        merged: 4,
        cumulative: 9,
        ids: ['FIX-PLAT-001', 'FIX-PLAT-003', 'FIX-PLAT-002', 'FIX-DATA-001'],
      },
      { date: '2026-10-08', merged: 1, cumulative: 10, ids: ['FIX-PLAT-007'] },
      { date: '2026-10-31', merged: 11, cumulative: 21, ids: ['FIX-PLAT-008'] },
    ],
    spanDays: 34,
  };
  const longHtml = renderDeliveryTimeline(long);

  test('is a status tile labelled "Delivery timeline" holding the chart', () => {
    assert.ok(
      longHtml.startsWith(
        `<figure class="tile timeline-figure" id="${TIMELINE_ID}" aria-labelledby="${TIMELINE_ID}-heading">\n<p class="tile-label" id="${TIMELINE_ID}-heading">Delivery timeline</p>\n<svg class="timeline"`,
      ),
    );
    assert.ok(longHtml.endsWith('</figcaption>\n</figure>'));
    assert.ok(!longHtml.includes('<h3'));
  });

  test('is a step chart whose geometry comes from the timeline only', () => {
    assertSafe(longHtml);
    assert.ok(
      longHtml.includes(
        '<svg class="timeline" viewBox="0 0 480 240" role="img" aria-labelledby="delivery-timeline-title delivery-timeline-desc">',
      ),
    );
    assert.ok(
      longHtml.includes(
        '<title id="delivery-timeline-title">Cumulative Wave 0 requirements merged, 2026-09-27 to 2026-10-31</title>',
      ),
    );
    assert.ok(
      longHtml.includes(
        '<desc id="delivery-timeline-desc">Step chart rising from 0 to 21 of 41 across 5 merge dates; the full list follows the chart.</desc>',
      ),
    );
    const path = /<path class="timeline-line" d="([^"]+)"/.exec(longHtml)[1];
    assert.equal(path.match(/V/g).length, long.steps.length);
    assert.equal(path.match(/H/g).length, long.steps.length);
    // Plot: 372 x 184 inside a 480 x 240 view box with padding 16/72/40/36; baseline at y=200.
    assert.equal(path, 'M36 200 V191 H47 V178 H58 V160 H156 V155 H408 V106 H408');
    assert.ok(/^[MVH0-9 .-]+$/.test(path));
    assert.ok(longHtml.includes(`<path class="timeline-area" d="${path} V200 Z"></path>`));
    assert.ok(
      longHtml.includes('<circle class="timeline-point" cx="408" cy="106" r="4.5"></circle>'),
    );
    assert.ok(
      longHtml.includes(
        '<text class="timeline-label timeline-label-final" x="418" y="110" text-anchor="start">21 of 41</text>',
      ),
    );
    assert.ok(longHtml.includes('<line class="timeline-axis" x1="36" x2="408" y1="200" y2="200">'));
    assert.ok(longHtml.includes('<line class="timeline-axis" x1="36" x2="36" y1="16" y2="200">'));
    assert.ok(
      longHtml.includes('<rect class="timeline-hit" x="36" y="16" width="11" height="184">'),
    );
    for (const tick of ['0', '10', '20', '30', '41']) {
      assert.ok(longHtml.includes(`text-anchor="end">${tick}</text>`), tick);
    }
    assert.ok(
      !longHtml.includes('text-anchor="end">40</text>'),
      'the top tick is the total, not a colliding 40',
    );
    assert.equal(longHtml.match(/<line class="timeline-grid"/g).length, 4);
    assert.equal(longHtml.match(/<line class="timeline-axis"/g).length, 2);
    assert.ok(longHtml.includes('text-anchor="start">2026-09-27</text>'));
    assert.ok(longHtml.includes('text-anchor="end">2026-10-31</text>'));
    assert.equal(longHtml.match(/<rect class="timeline-hit"/g).length, long.steps.length);
    assert.ok(
      longHtml.includes(
        '<title>2026-09-28: 3 merged (FIX-REPO-002, FIX-REPO-004, FIX-REPO-005); 5 of 41</title>',
      ),
    );
    assert.ok(longHtml.includes('<ol class="visually-hidden timeline-steps">'));
    assert.equal(longHtml.match(/<li>/g).length, long.steps.length);
    assert.ok(longHtml.includes('<li>2026-10-31: 11 merged (FIX-PLAT-008); 21 of 41</li>'));
    assert.ok(
      longHtml.includes(
        '<figcaption>Wave 0: 21 of 41 merged by 2026-10-31, from the Evidence column of the Current Wave Detail ledger',
      ),
    );
    assert.ok(!longHtml.includes('<table'));
    assert.equal(renderDeliveryTimeline(long), longHtml);
  });

  test('a one-day span still spans the plot, with a date label at each end and small ticks', () => {
    assertSafe(fixtureHtml);
    assert.ok(fixtureHtml.includes('text-anchor="start">2026-09-27</text>'));
    assert.ok(fixtureHtml.includes('text-anchor="end">2026-09-28</text>'));
    assert.ok(!fixtureHtml.includes('text-anchor="middle"'));
    assert.ok(fixtureHtml.includes('<circle class="timeline-point" cx="408" cy="108" r="4.5">'));
    for (const tick of ['0', '2', '4'])
      assert.ok(fixtureHtml.includes(`text-anchor="end">${tick}</text>`), tick);
    assert.ok(fixtureHtml.includes('>2 of 4</text>'));
    assert.ok(fixtureHtml.includes('Step chart rising from 0 to 2 of 4 across 2 merge dates'));
    const path = /<path class="timeline-line" d="([^"]+)"/.exec(fixtureHtml)[1];
    assert.equal(path.match(/V/g).length, 2);
  });

  test('an empty wave still renders a flat baseline', () => {
    const empty = {
      wave: 1,
      total: 23,
      start: '2026-11-01',
      end: '2026-11-01',
      final: 0,
      merges: [],
      steps: [],
      spanDays: 0,
    };
    const html = renderDeliveryTimeline(empty);
    assertSafe(html);
    assert.ok(html.includes('0 of 23 merged by 2026-11-01'));
    assert.ok(html.includes('across 0 merge dates'));
    assert.ok(!html.includes('<rect class="timeline-hit"'));
    assert.ok(html.includes('<path class="timeline-line" d="M36 200 H36"></path>'));
    assert.ok(html.includes('text-anchor="middle">2026-11-01</text>'), 'one date, not "x to x"');
    assert.ok(html.includes('>0 of 23</text>'));
  });
});

describe('repository links', () => {
  test('linkPullRequests links mentions outside code spans without double escaping', () => {
    const html = linkPullRequests(
      'merged via pull request #19 on 2026-09-29; record on <code>main</code>',
    );
    assert.equal(
      html,
      `merged via <a href="${REPOSITORY_URL}/pull/19" rel="noopener">pull request #19</a> on 2026-09-29; record on <code>main</code>`,
    );
    assert.equal(
      linkPullRequests('merged (pull requests #37 to #44)'),
      `merged (pull requests <a href="${REPOSITORY_URL}/pull/37" rel="noopener">#37</a> to <a href="${REPOSITORY_URL}/pull/44" rel="noopener">#44</a>)`,
    );
    assert.equal(
      linkPullRequests('<code>pull request #1</code> stays'),
      '<code>pull request #1</code> stays',
    );
    assert.equal(
      linkPullRequests('Trust &amp; Risk pull request #2'),
      `Trust &amp; Risk <a href="${REPOSITORY_URL}/pull/2" rel="noopener">pull request #2</a>`,
    );
    assert.equal(
      linkPullRequests('pull request #0 is impossible'),
      'pull request #0 is impossible',
    );
    assert.equal(linkPullRequests('no mention'), 'no mention');
    assertSafe(
      linkPullRequests(
        'see pull request #5, pull requests #6 to #7 and <code>pull request #8</code>',
      ),
    );
  });

  test('linkCommitSpans wraps only full commit SHAs', () => {
    assert.equal(
      linkCommitSpans(`<code>${SHA}</code> and <code>e94903f</code>`),
      `<a href="${REPOSITORY_URL}/commit/${SHA}" rel="noopener"><code>${SHA}</code></a> and <code>e94903f</code>`,
    );
    assert.equal(linkCommitSpans('<code>main</code>'), '<code>main</code>');
  });

  test('externalLink refuses anything outside the repository', () => {
    assert.equal(
      externalLink(`${REPOSITORY_URL}/pull/1`, 'x'),
      `<a href="${REPOSITORY_URL}/pull/1" rel="noopener">x</a>`,
    );
    assert.equal(
      externalLink(`${REPOSITORY_URL}/pull/1`, 'x', 'board-id'),
      `<a href="${REPOSITORY_URL}/pull/1" rel="noopener" class="board-id">x</a>`,
    );
    assert.throws(() => externalLink('https://example.test/', 'x'), TypeError);
    assert.throws(
      () => externalLink('https://github.com/PlaidwareSolutions/fixora-platform.evil/', 'x'),
      TypeError,
    );
    assert.throws(() => externalLink('/local', 'x'), TypeError);
  });
});

describe('renderExitGate and renderDecisionRunway', () => {
  test('the gate lists every criterion with its state and links what is still to merge', () => {
    const html = renderExitGate(model.visuals.gate);
    assertSafe(html);
    assert.ok(html.includes('<figure class="gate-figure" id="wave-0-exit-gate"'));
    assert.ok(html.includes('Wave 0 exit gate: 1 of 2 criteria met</h3>'));
    assert.equal(html.match(/<li class="gate-item/g).length, 2);
    assert.ok(
      html.includes(
        '<li class="gate-item gate-met"><span class="gate-criterion">One deterministic monorepo</span> <span class="gate-state gate-state-met">met</span></li>',
      ),
    );
    assert.ok(html.includes('<span class="gate-state">0 of 2 merged</span>'));
    assert.ok(
      html.includes(
        `Still to merge: <a href="${REPOSITORY_URL}/blob/main/docs/requirements/wave-0/FIX-REPO-002.md" rel="noopener"><code class="req">FIX-REPO-002</code></a>`,
      ),
    );
  });

  test('the runway orders open decisions and states each distance in requirements', () => {
    const runway = {
      current: 0,
      open: [
        { id: 'FD-01', decision: 'Corridor & <market>', earliest: 'Wave 0', wave: 0, runway: 0 },
        { id: 'FD-02', decision: 'Trades', earliest: 'Wave 1', wave: 1, runway: 1 },
        { id: 'FD-03', decision: 'AI policy', earliest: 'Wave 2', wave: 2, runway: 17 },
        { id: 'FD-17', decision: 'Funding', earliest: 'after pilot', wave: null, runway: null },
      ],
      closed: [{ id: 'FD-05', status: 'DECIDED' }],
    };
    const html = renderDecisionRunway(runway);
    assertSafe(html);
    assert.ok(html.includes('<figure class="runway-figure" id="decision-runway"'));
    assert.ok(html.includes('4 open founder decisions. The nearest, FD-01, is needed now.'));
    assert.ok(
      html.includes(
        '<li class="runway-item runway-now"><code>FD-01</code> <span class="runway-decision">Corridor &amp; &lt;market&gt;</span>',
      ),
    );
    assert.ok(html.includes('<strong>needed now</strong>: Wave 0 is the current wave'));
    assert.ok(html.includes('needed by Wave 1, <strong>1 requirement</strong> from now'));
    assert.ok(html.includes('needed by Wave 2, <strong>17 requirements</strong> from now'));
    assert.ok(html.includes('needed after pilot; no engineering wave named'));
    assert.ok(html.includes('Not open: FD-05 (DECIDED).'));
    const none = renderDecisionRunway({ current: 0, open: [], closed: [] });
    assert.ok(none.includes('No founder decision is open.'));
    assert.ok(!none.includes('<ol'));
    const fixture = renderDecisionRunway(model.visuals.runway);
    assert.ok(
      fixture.includes('1 open founder decision. The nearest, FD-01, is needed in 2 requirements.'),
    );
  });
});

describe('renderFeatureDelivery', () => {
  test('shows every wave with scope, merged over total and outcome, delivered only when complete', () => {
    const progress = {
      current: 1,
      waves: [
        { wave: 0, total: 4, done: 4, remaining: 0, scope: 'Platform', outcome: 'The base' },
        {
          wave: 1,
          total: 6,
          done: 1,
          remaining: 5,
          scope: 'Identity & <home>',
          outcome: 'Accounts',
        },
        { wave: 2, total: 3, done: 0, remaining: 3, scope: 'Diagnosis', outcome: '' },
      ],
    };
    const html = renderFeatureDelivery(progress);
    assertSafe(html);
    assert.ok(html.includes('<figure class="delivery-figure" id="feature-delivery"'));
    assert.ok(
      html.includes('<p class="delivery-summary">1 of 3 waves delivered. Current wave: 1.</p>'),
    );
    assert.equal(html.match(/<li class="delivery-item/g).length, 3);
    assert.ok(html.includes('<li class="delivery-item delivery-done">'));
    assert.ok(html.includes('<li class="delivery-item delivery-current" aria-current="step">'));
    assert.ok(html.includes('<span class="delivery-state delivery-state-done">delivered</span>'));
    assert.ok(
      html.includes(
        '<span class="delivery-scope">Identity &amp; &lt;home&gt;</span> <span class="delivery-state">1 of 6 merged</span>',
      ),
    );
    assert.ok(
      html.includes('<progress class="bar" value="1" max="6" aria-label="1 of 6"></progress>'),
    );
    assert.ok(html.includes('<p class="delivery-outcome">Accounts</p>'));
    assert.equal(html.match(/delivery-outcome/g).length, 2);
    const fixture = renderFeatureDelivery(model.visuals.progress);
    assert.ok(fixture.includes('0 of 2 waves delivered. Current wave: 0.'));
    assert.ok(fixture.includes('<span class="delivery-scope">Platform Foundation</span>'));
  });
});
