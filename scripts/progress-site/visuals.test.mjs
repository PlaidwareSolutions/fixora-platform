/**
 * Tests for the derived visuals' rendering and the repository links: the board lists every
 * requirement with its status and flags the next one, the timeline is a deterministic sparkline
 * with a text alternative, pull-request mentions and commit SHAs become repository links, and no
 * link can point anywhere but the repository.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import * as fixtureModule from '../test-support/progress-report-fixture.mjs';
import { makeReport } from '../test-support/progress-report-fixture.mjs';
import { dateOfDay, dayNumber, dayOf, deriveMovement, isCalendarDate } from './derive.mjs';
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
  renderLanes,
  LANES_PANEL_ID,
  renderSequenceBoard,
  renderMovement,
  renderOwnerItems,
  renderWaveExits,
  WAVE_EXITS_PANEL_ID,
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
    const order = [...html.matchAll(/<code class="req">(FIX-[A-Z]+-\d+[A-Z]?)<\/code>/g)].map(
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

  test('is a status tile labelled "Delivery timeline": count, sparkline, hidden list, dates', () => {
    assert.ok(
      longHtml.startsWith(
        `<figure class="tile timeline-figure" id="${TIMELINE_ID}" aria-labelledby="${TIMELINE_ID}-heading">\n<p class="tile-label" id="${TIMELINE_ID}-heading">Delivery timeline</p>\n<p class="tile-value">21 of 41</p>\n<svg class="timeline"`,
      ),
    );
    assert.ok(
      longHtml.endsWith(
        '</ol>\n<figcaption class="tile-hint">Whole plan, all waves: 2026-09-27 to 2026-10-31</figcaption>\n</figure>',
      ),
    );
    assert.ok(!longHtml.includes('<h3'));
    assert.ok(
      !/grid-column|style=/.test(longHtml),
      'the stylesheet, not the markup, sets the span',
    );
    assert.ok(!longHtml.includes('<text'), 'no SVG text: labels are HTML and never scale');
  });

  test('is a wide step sparkline whose geometry comes from the timeline only', () => {
    assertSafe(longHtml);
    assert.ok(
      longHtml.includes(
        '<svg class="timeline" viewBox="0 0 400 72" role="img" aria-labelledby="delivery-timeline-title delivery-timeline-desc">',
      ),
    );
    assert.ok(
      longHtml.includes(
        '<title id="delivery-timeline-title">Cumulative requirements merged across the whole plan, 2026-09-27 to 2026-10-31</title>',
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
    // Plot: 393 x 65 inside a 400 x 72 view box with padding 5/5/2/2; baseline at y=70. The
    // vertical scale tops out at the merged count (21), not the plan total (41).
    assert.equal(path, 'M2 70 V63.8 H13.6 V54.5 H25.1 V42.1 H129.1 V39 H395 V5 H395');
    assert.ok(/^[MVH0-9 .-]+$/.test(path));
    assert.ok(longHtml.includes(`<path class="timeline-area" d="${path} V70 Z"></path>`));
    assert.ok(longHtml.includes('<circle class="timeline-point" cx="395" cy="5" r="3"></circle>'));
    assert.ok(longHtml.includes('<line class="timeline-axis" x1="2" x2="395" y1="70" y2="70">'));
    assert.equal(longHtml.match(/<line class="timeline-axis"/g).length, 1);
    assert.ok(
      longHtml.includes('<rect class="timeline-hit" x="2" y="5" width="11.6" height="65">'),
    );
    assert.equal(longHtml.match(/<rect class="timeline-hit"/g).length, long.steps.length);
    assert.ok(
      longHtml.includes(
        '<title>2026-09-28: 3 merged (FIX-REPO-002, FIX-REPO-004, FIX-REPO-005); 5 of 41</title>',
      ),
    );
    assert.ok(longHtml.includes('<ol class="visually-hidden timeline-steps">'));
    assert.equal(longHtml.match(/<li>/g).length, long.steps.length);
    assert.ok(longHtml.includes('<li>2026-10-31: 11 merged (FIX-PLAT-008); 21 of 41</li>'));
    assert.ok(!longHtml.includes('<table'));
    assert.equal(renderDeliveryTimeline(long), longHtml);
  });

  test('a one-day span still spans the plot from the first to the last date', () => {
    assertSafe(fixtureHtml);
    assert.ok(fixtureHtml.includes('<p class="tile-value">2 of 10</p>'));
    assert.ok(
      fixtureHtml.includes('>Whole plan, all waves: 2026-09-27 to 2026-09-28</figcaption>'),
    );
    assert.ok(fixtureHtml.includes('<circle class="timeline-point" cx="395" cy="5" r="3">'));
    assert.ok(fixtureHtml.includes('Step chart rising from 0 to 2 of 10 across 2 merge dates'));
    const path = /<path class="timeline-line" d="([^"]+)"/.exec(fixtureHtml)[1];
    assert.equal(path, 'M2 70 V37.5 H395 V5 H395');
  });

  test('an empty wave still renders a flat baseline', () => {
    const empty = {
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
    assert.ok(html.includes('<p class="tile-value">0 of 23</p>'));
    assert.ok(html.includes('across 0 merge dates'));
    assert.ok(!html.includes('<rect class="timeline-hit"'));
    assert.ok(html.includes('<path class="timeline-line" d="M2 70 H2"></path>'));
    assert.ok(
      html.includes('>Whole plan, all waves: 2026-11-01</figcaption>'),
      'one date, not "x to x"',
    );
    assert.ok(html.includes('merged across the whole plan, 2026-11-01</title>'));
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

describe('the lanes panel', () => {
  const LANES_MARKDOWN = [
    '### Lanes in flight',
    '',
    'One lane per work stream.',
    '',
    '| Lane | Stage as of this copy | Where |',
    '|---|---|---|',
    '| FIX-VS-002 Part 2 | Unblocked; `inference_geo` pinned to `us` | Not yet branched |',
    '| FIX-VS-004 Part 2 | Merged via pull request #361; Part 2 next | Checklist in plan section 8 |',
    '| This round record | Being applied | Branch `docs/founder-round-17` |',
  ].join('\n');
  const { FIXTURE_SECTIONS } = fixtureModule;
  const withLanes = (lanesMarkdown = LANES_MARKDOWN) =>
    parseReport(
      makeReport({
        sections: { snapshot: `${FIXTURE_SECTIONS.snapshot}\n\n${lanesMarkdown}` },
      }),
    );

  test('derives one entry per row, in order, when the table is well-formed', () => {
    const { model: parsed, findings } = withLanes();
    assert.deepEqual(findings, []);
    const lanes = parsed.visuals.lanes;
    assert.equal(lanes.lanes.length, 3);
    assert.deepEqual(
      lanes.lanes.map((lane) => lane.lane),
      ['FIX-VS-002 Part 2', 'FIX-VS-004 Part 2', 'This round record'],
    );
  });

  test('a report without the sub-heading has no panel and no finding', () => {
    const { model: parsed, findings } = parseReport(makeReport());
    assert.deepEqual(findings, []);
    assert.equal(parsed.visuals.lanes, null);
  });

  test('the sub-heading without its table fails closed', () => {
    const { model: parsed, findings } = withLanes('### Lanes in flight\n\nProse only.');
    assert.equal(parsed, null);
    assert.ok(findings.some((finding) => finding.code === 'SITE_LANES_TABLE_MISSING'));
  });

  test('wrong columns fail closed', () => {
    const { model: parsed, findings } = withLanes(
      '### Lanes in flight\n\n| Lane | Stage | Where |\n|---|---|---|\n| a | b | c |',
    );
    assert.equal(parsed, null);
    assert.ok(findings.some((finding) => finding.code === 'SITE_LANES_TABLE_INVALID'));
  });

  test('an empty cell fails closed', () => {
    const { model: parsed, findings } = withLanes(
      [
        '### Lanes in flight',
        '',
        '| Lane | Stage as of this copy | Where |',
        '|---|---|---|',
        '| FIX-VS-002 Part 2 |  | Not yet branched |',
      ].join('\n'),
    );
    assert.equal(parsed, null);
    assert.ok(findings.some((finding) => finding.code === 'SITE_LANES_ROW_INVALID'));
  });

  test('renders one row per lane with code spans and repository pull-request links only', () => {
    const { model: parsed } = withLanes();
    const html = renderLanes(parsed.visuals.lanes);
    assertSafe(html);
    assert.equal(html.match(/<li class="lane">/g).length, 3);
    assert.ok(html.includes(`id="${LANES_PANEL_ID}"`));
    assert.ok(html.includes('>Lanes in flight</p>'));
    assert.ok(html.includes('<code>inference_geo</code>'));
    assert.ok(html.includes(`${REPOSITORY_URL}/pull/361`));
  });

  test('renders nothing without lanes', () => {
    assert.equal(renderLanes(null), '');
  });
});

describe('the wave-exits panel', () => {
  const EXITS_MARKDOWN = [
    '### Wave exits',
    '',
    'Why the open waves have not exited.',
    '',
    '| Wave | Exit proof | What remains | Waiting on |',
    '|---|---|---|---|',
    '| Wave 2 | FIX-VS-002 Part 2 | The real-provider run | The review fix round |',
    '| Wave 3 | FIX-VS-003 Part 2b | The Staging journey | Runs after Wave 2 (see pull request #343) |',
  ].join('\n');
  const { FIXTURE_SECTIONS: SECTIONS } = fixtureModule;
  const withExits = (markdown = EXITS_MARKDOWN) =>
    parseReport(makeReport({ sections: { snapshot: `${SECTIONS.snapshot}\n\n${markdown}` } }));

  test('derives one entry per row when the table is well-formed', () => {
    const { model: parsed, findings } = withExits();
    assert.deepEqual(findings, []);
    assert.deepEqual(
      parsed.visuals.waveExits.exits.map((exit) => exit.wave),
      ['Wave 2', 'Wave 3'],
    );
  });

  test('a report without the sub-heading has no panel and no finding', () => {
    const { model: parsed, findings } = parseReport(makeReport());
    assert.deepEqual(findings, []);
    assert.equal(parsed.visuals.waveExits, null);
  });

  test('the sub-heading without its table fails closed', () => {
    const { model: parsed, findings } = withExits('### Wave exits\n\nProse only.');
    assert.equal(parsed, null);
    assert.ok(findings.some((finding) => finding.code === 'SITE_WAVE_EXITS_TABLE_MISSING'));
  });

  test('wrong columns fail closed', () => {
    const { model: parsed, findings } = withExits(
      '### Wave exits\n\n| Wave | Proof | Remains | Waiting |\n|---|---|---|---|\n| Wave 2 | a | b | c |',
    );
    assert.equal(parsed, null);
    assert.ok(findings.some((finding) => finding.code === 'SITE_WAVE_EXITS_TABLE_INVALID'));
  });

  test('a row whose wave cell is not "Wave N" fails closed', () => {
    const { model: parsed, findings } = withExits(
      [
        '### Wave exits',
        '',
        '| Wave | Exit proof | What remains | Waiting on |',
        '|---|---|---|---|',
        '| Two | FIX-VS-002 Part 2 | a | b |',
      ].join('\n'),
    );
    assert.equal(parsed, null);
    assert.ok(findings.some((finding) => finding.code === 'SITE_WAVE_EXITS_ROW_INVALID'));
  });

  test('renders one row per wave with repository pull-request links only', () => {
    const { model: parsed } = withExits();
    const html = renderWaveExits(parsed.visuals.waveExits);
    assertSafe(html);
    assert.equal(html.match(/<li class="lane">/g).length, 2);
    assert.ok(html.includes(`id="${WAVE_EXITS_PANEL_ID}"`));
    assert.ok(html.includes('>Wave exits</p>'));
    assert.ok(html.includes('Wave 2 · FIX-VS-002 Part 2'));
    assert.ok(html.includes(`${REPOSITORY_URL}/pull/343`));
  });

  test('renders nothing without a table', () => {
    assert.equal(renderWaveExits(null), '');
  });
});

describe('the movement panel', () => {
  const timeline = {
    start: '2026-11-01',
    end: '2026-12-02',
    total: 20,
    final: 8,
    steps: [
      { date: '2026-11-04', merged: 1, ids: ['FIX-A-001'], cumulative: 1 },
      { date: '2026-11-20', merged: 2, ids: ['FIX-A-002', 'FIX-A-003'], cumulative: 3 },
      { date: '2026-11-28', merged: 1, ids: ['FIX-A-004'], cumulative: 4 },
      {
        date: '2026-12-01',
        merged: 3,
        ids: ['FIX-A-005', 'FIX-A-006', 'FIX-A-007'],
        cumulative: 7,
      },
      { date: '2026-12-02', merged: 1, ids: ['FIX-A-008'], cumulative: 8 },
    ],
  };

  test('counts the last seven days and the weekly pace from dated merges', () => {
    const movement = deriveMovement(timeline);
    assert.equal(movement.latest.from, '2026-11-26');
    assert.equal(movement.latest.to, '2026-12-02');
    assert.equal(movement.latest.count, 5);
    assert.deepEqual(
      movement.weeks.map((week) => week.count),
      [0, 0, 2, 5],
    );
    assert.equal(movement.remaining, 12);
  });

  test('forecasts from the slowest and fastest week and labels it an estimate', () => {
    const movement = deriveMovement(timeline);
    assert.equal(movement.forecast.fastest, 5);
    assert.equal(movement.forecast.slowest, 2);
    assert.equal(movement.forecast.earliest, '2026-12-19');
    assert.equal(movement.forecast.latest, '2027-01-13');
    const html = renderMovement(movement);
    assert.ok(html.includes('not a commitment'));
    assert.ok(html.includes('FIX-A-008'));
  });

  test('no merges in the window gives no estimate, and a finished catalog says so', () => {
    const idle = deriveMovement({ ...timeline, steps: [], final: 0 });
    assert.equal(idle.forecast, null);
    assert.ok(renderMovement(idle).includes('no estimate'));
    const done = deriveMovement({ ...timeline, total: 8 });
    assert.ok(renderMovement(done).includes('Every requirement'));
  });

  test('dateOfDay inverts dayOf', () => {
    for (const date of ['1970-01-01', '2024-02-29', '2026-12-02', '2100-03-01']) {
      assert.equal(dateOfDay(dayOf(date)), date);
    }
  });
});

describe('the open items by owner panel', () => {
  const OWNER_MARKDOWN = [
    '### Open items by owner',
    '',
    '| Owner | Item | Blocks | Since | Needed by |',
    '|---|---|---|---|---|',
    '| Build | Fix the queue | Merges | 2026-12-02 | Today |',
    '| Owner | Set the secret | Payments | 2026-12-01 | Before the test run |',
  ].join('\n');
  const { FIXTURE_SECTIONS } = fixtureModule;
  const withItems = (markdown = OWNER_MARKDOWN) =>
    parseReport(
      makeReport({ sections: { snapshot: `${FIXTURE_SECTIONS.snapshot}\n\n${markdown}` } }),
    );

  test('derives the rows and counts per owner', () => {
    const { model: parsed, findings } = withItems();
    assert.deepEqual(findings, []);
    assert.equal(parsed.visuals.ownerItems.items.length, 2);
    assert.deepEqual(parsed.visuals.ownerItems.counts, { Owner: 1, Build: 1, Counsel: 0 });
  });

  test('renders the owner first, oldest first, with a count summary', () => {
    const { model: parsed } = withItems();
    const html = renderOwnerItems(parsed.visuals.ownerItems);
    assert.ok(html.indexOf('Set the secret') < html.indexOf('Fix the queue'));
    assert.ok(html.includes('1 Owner · 1 Build'));
  });

  test('a report without the sub-heading has no panel and no finding', () => {
    const { model: parsed, findings } = parseReport(makeReport());
    assert.deepEqual(findings, []);
    assert.equal(parsed.visuals.ownerItems, null);
  });

  test('a missing table, wrong columns and a bad row fail closed', () => {
    const cases = [
      ['### Open items by owner\n\nProse only.', 'SITE_OWNER_ITEMS_TABLE_MISSING'],
      [
        '### Open items by owner\n\n| Who | Item | Blocks | Since | Needed by |\n|---|---|---|---|---|\n| a | b | c | d | e |',
        'SITE_OWNER_ITEMS_TABLE_INVALID',
      ],
      [
        '### Open items by owner\n\n| Owner | Item | Blocks | Since | Needed by |\n|---|---|---|---|---|\n| Nobody | b | c | 2026-12-02 | e |',
        'SITE_OWNER_ITEMS_ROW_INVALID',
      ],
      [
        '### Open items by owner\n\n| Owner | Item | Blocks | Since | Needed by |\n|---|---|---|---|---|\n| Owner | b | c | soon | e |',
        'SITE_OWNER_ITEMS_ROW_INVALID',
      ],
    ];
    for (const [markdown, code] of cases) {
      const { model: parsed, findings } = withItems(markdown);
      assert.equal(parsed, null);
      assert.ok(
        findings.some((finding) => finding.code === code),
        code,
      );
    }
  });
});
