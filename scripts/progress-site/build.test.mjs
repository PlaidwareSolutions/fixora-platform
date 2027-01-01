/**
 * Tests for the site build: the authoritative report builds, the output carries the report's
 * content and navigation, presentation rules hold on a fixture, malformed or unsafe input fails
 * closed without writing, builds are byte-for-byte deterministic and free of clock, git,
 * network and environment influence, the security files and the Wrangler configuration stay
 * minimal, and the workspace validator still sees exactly eight deployables and no package here.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import {
  FIXTURE_CLAIMS,
  FIXTURE_SECTIONS,
  FIXTURE_SHA,
  makeReport,
  writeReportFixture,
} from '../test-support/progress-report-fixture.mjs';
import { APPROVED_DEPLOYABLES, validateWorkspace } from '../validate-workspace.mjs';
import { ALERT_CRON, ALERT_INTERVAL_MS } from './alerts.mjs';
import { STATIC_FILES, generate, writeOutput } from './build.mjs';
import {
  LIVE_ID,
  LIVE_PLACEHOLDER_NOTE,
  NOW_LIVE_ID,
  STATUS_LIVE_ID,
  STATUS_PLACEHOLDER_NOTE,
  locateLiveSlot,
} from './live-slot.mjs';
import { EXPECTED_OUTPUT_FILES, REQUIRED_RESPONSE_HEADERS } from './output-guard.mjs';
import { ABOUT_ID, CONTENT_SECURITY_POLICY, GLANCE_ID, SITE_TITLE, STATUS_ID } from './render.mjs';
import { REPORT_PATH, parseReport } from './report-model.mjs';
import { REPOSITORY_URL } from './repository.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');
const buildPath = join(here, 'build.mjs');
const reportPath = join(repoRoot, REPORT_PATH);

const temps = [];
const temp = (prefix = 'fixora-site-out-') => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
};
after(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

function runBuild(args) {
  return spawnSync(process.execPath, [buildPath, ...args], { encoding: 'utf8' });
}

/**
 * The wave the status view describes, chosen as render.mjs chooses it: a completed wave whose
 * successor has no ledger yet, otherwise the first wave with work left. The real report moves
 * from wave to wave, so its tests derive the wave instead of naming one.
 */
function statusWave(model) {
  const { completed, progress } = model.visuals;
  const wave = completed ? completed.wave : (progress.current ?? 0);
  const entry = progress.waves.find((candidate) => candidate.wave === wave);
  return { wave, scope: entry.scope, done: entry.done, total: model.claims.waveTotals[wave] };
}

/** Comments and trailing commas are valid in wrangler.jsonc but not in JSON.parse. */
const stripJsonc = (text) => text.replace(/^\s*\/\/.*$/gm, '').replace(/,(\s*[}\]])/g, '$1');

describe('the authoritative report builds', () => {
  test('the report exists where the build and the governance tooling expect it', () => {
    assert.ok(existsSync(reportPath), reportPath);
  });

  test('generate() succeeds in memory with exactly the expected files', () => {
    const result = generate();
    assert.deepEqual(result.findings, []);
    assert.ok(result.ok);
    assert.deepEqual(Object.keys(result.files).sort(), [...EXPECTED_OUTPUT_FILES].sort());
    assert.match(result.summary.mainSha, /^[0-9a-f]{40}$/);
    assert.ok(result.summary.sections >= 12);
  });

  test('the CLI writes the static output and reports the result', () => {
    const out = temp();
    const run = runBuild(['--out', out]);
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /^progress-site OK wrote 4 files/);
    for (const name of EXPECTED_OUTPUT_FILES) {
      const path = join(out, name);
      assert.ok(existsSync(path), name);
      assert.ok(readFileSync(path, 'utf8').length > 0, name);
    }
    const json = runBuild(['--out', out, '--json']);
    assert.equal(json.status, 0, json.stderr);
    const parsed = JSON.parse(json.stdout);
    assert.equal(parsed.ok, true);
    assert.deepEqual(parsed.findings, []);
    assert.deepEqual(Object.keys(parsed.summary.bytes).sort(), [...EXPECTED_OUTPUT_FILES].sort());
  });
});

describe('the page carries the report content and navigation', () => {
  const reportText = readFileSync(reportPath, 'utf8');
  const { model } = parseReport(reportText);
  // read from the text itself, not through the model the page is built from
  const blockedLine = /^blocked: (.+)$/m.exec(reportText)[1];
  const blocked = blockedLine === 'none' ? [] : blockedLine.split(',');
  const html = generate().files['index.html'];

  const panelRows = (panelId) => {
    const panel = html.split(`id="${panelId}"`)[1]?.split('</ol>')[0] ?? '';
    return (panel.match(/<li class="lane">/g) ?? []).length;
  };

  test('the status view shows the wave-exits panel with one row per open wave', () => {
    assert.ok(model.visuals.waveExits, 'the real report must carry the "Wave exits" table');
    assert.ok(html.includes('id="wave-exits-panel"'));
    assert.ok(html.indexOf('id="wave-exits-panel"') < html.indexOf('id="lanes-panel"'));
    assert.equal(panelRows('wave-exits-panel'), model.visuals.waveExits.exits.length);
  });

  test('the status view shows the open items by owner, one row per report row', () => {
    assert.ok(
      model.visuals.ownerItems,
      'the real report must carry the "Open items by owner" table',
    );
    assert.equal(panelRows('owner-items-panel'), model.visuals.ownerItems.items.length);
  });

  test('the status view shows the lanes panel with one row per report lane', () => {
    assert.ok(model.visuals.lanes, 'the real report must carry the "Lanes in flight" table');
    assert.ok(html.includes('id="lanes-panel"'));
    assert.equal(panelRows('lanes-panel'), model.visuals.lanes.lanes.length);
  });

  test('title, identity, evidence commit and claims-derived figures appear', () => {
    assert.ok(html.includes(`<title>${SITE_TITLE}</title>`));
    assert.ok(html.includes(`<h1>${model.title}</h1>`));
    const lastUpdated = model.identity.find((row) => row.label === 'Last updated').text;
    assert.ok(html.includes(`<dt>Last updated</dt><dd>${lastUpdated}</dd>`));
    assert.ok(html.includes(`<code>${model.claims.mainSha.slice(0, 7)}</code>`));
    const shown = statusWave(model);
    assert.ok(
      html.includes(
        `<span class="hero-number">${shown.done}</span> <span class="hero-of">of ${shown.total} merged</span>`,
      ),
    );
    assert.ok(
      html.includes(
        `<p class="tile-value">${model.claims.totalDone} of ${model.claims.catalogTotal}</p>`,
      ),
    );
    for (const id of model.claims.done) assert.ok(html.includes(id), id);
    if (model.claims.next)
      assert.ok(html.includes(`<code class="req">${model.claims.next}</code>`));
    assert.ok(html.includes(`id="${GLANCE_ID}"`));
  });

  test('every level-2 section is rendered once and linked from the navigation', () => {
    for (const section of model.sections) {
      assert.equal(
        html.split(`<section class="report-section" id="${section.id}"`).length,
        2,
        section.id,
      );
      assert.ok(html.includes(`<h2 id="${section.id}-heading">`), section.id);
      assert.ok(html.includes(`<li><a href="#${section.id}">`), section.id);
    }
    assert.ok(html.includes(`<li><a href="#${GLANCE_ID}">Progress charts</a></li>`));
    assert.ok(html.includes(`<li><a href="#${STATUS_ID}">Status</a></li>`));
    assert.ok(html.includes(`<li><a href="#${ABOUT_ID}">About this report</a></li>`));
    assert.ok(html.includes('<nav class="toc" aria-label="Page sections">'));
    assert.ok(html.includes('<a class="skip-link" href="#main">'));
    assert.ok(html.includes('<main id="main"'));
  });

  test('every table has a caption, a scroll region and column headers', () => {
    const tables = html.match(/<table>/g)?.length ?? 0;
    assert.ok(tables >= 10);
    assert.equal(html.match(/<caption id="/g)?.length, tables);
    assert.equal(
      html.match(/<div class="table-scroll" role="region" aria-labelledby="/g)?.length,
      tables,
    );
    assert.equal(html.match(/<thead>/g)?.length, tables);
    assert.ok(!/<th\b(?! scope="col")/.test(html));
  });

  test('comments and claims metadata never leak into the page', () => {
    assert.ok(!html.includes('<!--'));
    assert.ok(!html.includes('progress-metrics\n'));
    assert.ok(!html.includes('hosting-spend\n'));
    for (const key of [
      'main_sha:',
      'wave_totals:',
      'total_done:',
      'last_completed:',
      'budget_dollars:',
      'spent_dollars:',
    ]) {
      assert.ok(!html.includes(key), key);
    }
  });

  test('the page declares its security posture and loads only the local stylesheet', () => {
    assert.ok(
      html.includes(
        `<meta http-equiv="Content-Security-Policy" content="${CONTENT_SECURITY_POLICY}">`,
      ),
    );
    assert.ok(html.includes('<meta name="robots" content="noindex, nofollow, noarchive">'));
    assert.equal(html.match(/<link\b/g)?.length, 1);
    assert.ok(html.includes('<link rel="stylesheet" href="./site.css">'));
    assert.ok(!/<script\b/i.test(html));
    for (const url of html.match(/https?:\/\/[^\s"'<>)]*/gi) ?? []) {
      assert.ok(url.startsWith(`${REPOSITORY_URL}/`), url);
    }
    for (const anchor of html.match(/<a\b[^>]*href="https[^>]*>/gi) ?? []) {
      assert.match(anchor, /\srel="noopener"/, anchor);
      assert.ok(!/\starget=/i.test(anchor), anchor);
    }
  });

  test('the live-activity placeholder is emitted once, first in main, with the evidence commit', () => {
    const open = `<section class="live" id="${LIVE_ID}"`;
    assert.equal(html.split(open).length, 2);
    assert.ok(html.includes(`data-evidence-sha="${model.claims.mainSha}"`));
    assert.ok(html.includes(`<h2 id="${LIVE_ID}-heading">Live activity</h2>`));
    assert.ok(html.includes(`<p class="live-note">${LIVE_PLACEHOLDER_NOTE}</p>`));
    const main = html.indexOf('<main id="main"');
    assert.ok(main > 0 && main < html.indexOf(open));
    assert.ok(html.indexOf(open) < html.indexOf(`id="${GLANCE_ID}"`));
    const toc = html.slice(html.indexOf('<ol class="toc-list">'));
    assert.ok(
      toc.startsWith(
        `<ol class="toc-list">\n<li><a href="#${STATUS_ID}">Status</a></li>\n<li><a href="#${LIVE_ID}">Live activity</a></li>`,
      ),
    );
    const slot = locateLiveSlot(html);
    assert.equal(slot.evidenceSha, model.claims.mainSha);
    assert.ok(html.slice(slot.start, slot.end).endsWith('</section>'));
    assert.ok(!html.slice(slot.start, slot.end).includes('<section class="glance"'));
  });

  test('the status view comes first, with the live-status slot, the headline figures and every wave', () => {
    const status = html.slice(
      html.indexOf(`id="${STATUS_ID}"`),
      html.indexOf('<div class="layout">'),
    );
    assert.ok(html.indexOf('<main id="main"') < html.indexOf(`id="${STATUS_ID}"`));
    assert.ok(html.indexOf(`id="${STATUS_ID}"`) < html.indexOf(`id="${LIVE_ID}"`));
    assert.ok(status.includes(`<h2 id="${STATUS_ID}-heading">Status</h2>`));
    const { board, completed, gate } = model.visuals;
    const shown = statusWave(model);
    assert.equal(gate.wave, board.wave);
    assert.equal(shown.wave, board.wave, 'the status view describes the wave the ledger covers');
    // the committed report may name blocked requirements or none; the page says which
    const blockedText =
      blocked.length === 0
        ? 'Nothing is blocked.'
        : `${blocked.length} ${blocked.length === 1 ? 'requirement' : 'requirements'} blocked.`;
    if (completed) {
      // A completed wave whose successor has no ledger yet: the status view describes it and its
      // gate, and names the next step without claiming the next wave starts by itself.
      assert.equal(shown.done, shown.total);
      // the claims name a requirement when an early start is on the next wave's sequence;
      // otherwise the report states the next step in words (claims `next_step`)
      const nextText = model.claims.next
        ? `<code class="req">${model.claims.next}</code>`
        : model.claims.nextStep;
      assert.ok(model.claims.next || !/[<>&]/.test(nextText));
      assert.ok(
        status.includes(
          `<strong>Wave ${shown.wave}, ${shown.scope}:</strong> complete, ${shown.done} of ${shown.total} requirements merged, ${gate.total} of ${gate.total} exit criteria met. Next: ${nextText}. ${blockedText}`,
        ),
      );
      assert.ok(!status.includes(`<strong>Wave ${shown.wave + 1}`));
      assert.ok(status.includes('<p class="tile-hint">Complete: every requirement merged</p>'));
      // the wave after the completed one waits for its plan; when later waves are complete too,
      // the hint names the wave the work continues in instead
      const gateHint =
        completed.next === shown.wave + 1
          ? `Wave ${completed.next} code waits for its approved plan.`
          : `Work continues in Wave ${completed.next}.`;
      assert.ok(
        status.includes(
          `<p class="tile-hint">All criteria met. ${gateHint} <a href="#wave-${shown.wave}-exit-gate">Gate</a>.</p>`,
        ),
      );
    } else {
      // A wave under way: its own count, its gate and the next requirement the claims name, with
      // any whole-wave criteria the report lists after the gate table counted apart.
      assert.ok(shown.done < shown.total);
      const next = model.claims.next ? `Next: <code class="req">${model.claims.next}</code>. ` : '';
      const waveEnd = gate.waveEnd ? gate.waveEnd.checks.length : 0;
      const plus = waveEnd
        ? ` (plus ${waveEnd} criteria checked at the wave’s final reconciliation)`
        : '';
      const another = waveEnd
        ? ` Another ${waveEnd} criteria are checked at the wave’s final reconciliation.`
        : '';
      assert.ok(
        status.includes(
          `<strong>Wave ${shown.wave}, ${shown.scope}:</strong> ${shown.done} of ${shown.total} requirements merged, ${gate.met} of ${gate.total} exit criteria met${plus}. ${next}${blockedText}`,
        ),
      );
      assert.ok(!status.includes('complete,'));
      assert.ok(
        status.includes(
          `<p class="tile-hint">Criteria met; all must be met before Wave ${shown.wave + 1} begins.${another} <a href="#wave-${shown.wave}-exit-gate">Gate</a>.</p>`,
        ),
      );
    }
    assert.ok(!/starts when/.test(status));
    const statusSlot = locateLiveSlot(html, STATUS_LIVE_ID);
    assert.equal(statusSlot.evidenceSha, model.claims.mainSha);
    assert.ok(html.slice(statusSlot.start, statusSlot.end).includes(STATUS_PLACEHOLDER_NOTE));
    assert.ok(statusSlot.end <= html.indexOf(`id="${LIVE_ID}"`));
    for (const label of [
      `Wave ${shown.wave} progress`,
      'Exit gate',
      'Whole plan',
      'Hosting spend',
      'Next up',
      'Founder decisions',
    ]) {
      assert.ok(status.includes(`<p class="tile-label">${label}</p>`), label);
    }
    assert.equal(status.match(/<li class="wave-cell/g).length, model.visuals.progress.waves.length);
    assert.equal(status.match(/aria-current="step"/g).length, 1);
    // The hidden "Now" slot ends the status tiles row, above the wave row (owner request of
    // 2026-11-02).
    const nowSlot = locateLiveSlot(html, NOW_LIVE_ID);
    assert.equal(nowSlot.evidenceSha, model.claims.mainSha);
    const nowHtml = html.slice(nowSlot.start, nowSlot.end);
    assert.ok(nowHtml.startsWith(`<section class="live" id="${NOW_LIVE_ID}"`));
    assert.ok(nowHtml.includes(`data-evidence-sha="${model.claims.mainSha}" hidden>`));
    assert.ok(!nowHtml.includes('status-live-now'));
    assert.ok(html.lastIndexOf('<div class="status-tiles">', nowSlot.start) > statusSlot.end);
    assert.ok(html.slice(nowSlot.end).startsWith('\n</div>\n<ol class="wave-strip"'));
    assert.ok(nowSlot.end <= html.indexOf(`id="${LIVE_ID}"`));
    assert.ok(!html.includes('status-live-now'), 'the build never writes the tile itself');
    const blockedTile = status.split('<p class="tile-label">Blocked</p>').slice(1);
    assert.equal(
      blockedTile.length,
      blocked.length === 0 ? 0 : 1,
      'a tile only when something is blocked',
    );
    if (blocked.length > 0) {
      const tile = blockedTile[0].slice(0, blockedTile[0].indexOf('</div>'));
      assert.ok(tile.includes(`<p class="tile-value">${blocked.length}</p>`), 'its number');
      const named = [...tile.matchAll(/<code class="req">([^<]+)<\/code>/g)].map(([, id]) => id);
      assert.deepEqual(named, blocked, 'its names');
    }
  });

  test('the report identity sits at the bottom, in About this report', () => {
    const about = html.indexOf(`id="${ABOUT_ID}"`);
    const lastSection = html.indexOf(`id="${model.sections.at(-1).id}"`);
    assert.ok(about > lastSection);
    assert.ok(html.indexOf('<dl class="identity">') > about);
    assert.ok(html.includes('<p class="masthead-meta">Updated '));
  });

  test('the delivery timeline ends the live row, outside the live slot, and appears once', () => {
    const rowStart = html.indexOf('<div class="status-live-row">');
    const rowEnd = html.indexOf('</div>\n<div class="status-tiles">', rowStart);
    assert.ok(rowStart > 0 && rowEnd > rowStart);
    const row = html.slice(rowStart, rowEnd);
    const open = '<figure class="tile timeline-figure" id="delivery-timeline"';
    assert.equal(html.split(open).length, 2, 'once in the page');
    assert.equal(html.split('id="delivery-timeline"').length, 2);
    assert.equal(html.match(/<svg class="timeline"/g).length, 1);
    assert.ok(row.includes(open), 'in the live row');
    assert.ok(row.indexOf(open) > row.lastIndexOf('</section>'), 'after the live slot');
    assert.ok(row.trimEnd().endsWith('</figure>'), 'last in the row');
    const figure = row.slice(row.indexOf(open));
    assert.ok(!/tile-hero|grid-column|style=/.test(figure), 'the stylesheet sets the span');
    assert.ok(figure.includes('<desc id="delivery-timeline-desc">Step chart rising from 0 to '));
    assert.ok(figure.includes('<ol class="visually-hidden timeline-steps">'));
    const glance = html.slice(
      html.indexOf(`id="${GLANCE_ID}"`),
      html.indexOf('<div class="preamble">'),
    );
    // the chart's own markup, not the word: a ledger row may name a requirement about a timeline
    assert.ok(
      !/delivery-timeline|timeline-figure|timeline-steps|class="timeline"/.test(glance),
      'gone from the progress charts',
    );
  });

  test('the status tiles row: two combined tiles and the Now slot', () => {
    const tilesStart = html.indexOf('<div class="status-tiles">');
    const tilesEnd = html.indexOf('</div>\n<ol class="wave-strip"', tilesStart);
    assert.ok(tilesStart > 0 && tilesEnd > tilesStart);
    const tiles = html.slice(tilesStart, tilesEnd);
    // Every tile opens with its label; the hero counts as one tile.
    const labels = [...tiles.matchAll(/<p class="tile-label"[^>]*>([^<]+)<\/p>/g)].map(
      (match) => match[1],
    );
    assert.deepEqual(labels.slice(0, 3), [
      `Wave ${model.visuals.completed?.wave ?? model.visuals.progress.current} progress`,
      'Exit gate',
      'Whole plan',
    ]);
    assert.ok(!labels.includes('Delivery timeline'), 'the timeline is in the live row');
    assert.deepEqual(
      labels.slice(4),
      ['Founder decisions', 'Hosting spend', ...(blocked.length === 0 ? [] : ['Blocked'])],
      labels.join(' | '),
    );
    // Owner request of 2026-11-02: the wave, exit gate and whole plan share one tile, and next up
    // and the founder decisions another; each section keeps its own label.
    const combined = [
      ...tiles.matchAll(/<div class="tile tile-combined[^"]*"[^>]*aria-label="([^"]+)">/g),
    ];
    assert.deepEqual(
      combined.map((match) => match[1]),
      ['Progress', 'Next up, founder decisions and hosting spend'],
    );
    // Owner request of 2026-11-07: the Progress tile keeps its two cells on desktop as well.
    const css = readFileSync(join(here, 'site.css'), 'utf8');
    assert.match(
      css,
      /@media \(min-width: 640px\) \{\n\s*\.status-tiles \.tile-hero \{\n\s*grid-column: span 2;/,
    );
    assert.equal(css.match(/\.status-tiles \.tile-hero \{/g).length, 2, 'no later rule narrows it');
    const parts = tiles.match(/<div class="tile-part"/g).length;
    const plain = (tiles.match(/<div class="tile">/g) ?? []).length;
    assert.equal(parts + plain, labels.length, 'one label per section or tile');
    const now = locateLiveSlot(tiles, NOW_LIVE_ID);
    assert.ok(now, 'the Now slot is in the row');
    assert.equal(tiles.slice(now.end), '\n', 'and last in it');
  });

  test('the stylesheet spans the timeline over two live-row cells from tablet width', () => {
    const css = generate().files['site.css'];
    const rules = [...css.matchAll(/([^{}]*\.timeline-figure[^{}]*)\{([^}]*)\}/g)];
    assert.ok(rules.length > 0);
    const spanning = rules.filter(([, , body]) => /grid-column/.test(body));
    assert.equal(spanning.length, 1);
    assert.equal(spanning[0][1].trim(), '.status-live-row > .timeline-figure');
    assert.match(spanning[0][2], /grid-column: span 2;/);
    assert.match(
      css,
      /@media \(min-width: 640px\) \{\n\s*\.status-live-row > \.timeline-figure \{\n\s*grid-column: span 2;/,
    );
    assert.ok(!css.includes('.timeline-label'), 'the large-chart labels are gone');
    assert.ok(!css.includes('.timeline-grid'), 'the large-chart grid lines are gone');
  });

  test('the stylesheet makes the live row one grid that the live slot does not break', () => {
    const css = generate().files['site.css'];
    const body = (selector) => {
      const at = css.indexOf(`${selector} {`);
      assert.ok(at !== -1, selector);
      return css.slice(at, css.indexOf('}', at));
    };
    assert.match(body('.status-live-row'), /display: grid;/);
    assert.match(body('.status-live-row'), /grid-template-columns: repeat\(auto-fill,/);
    assert.match(
      css,
      /\.status-live-row > \.live,\n\s*\.status-live-row \.status-live \{\n\s*display: contents;/,
    );
  });

  test('the sequence board, the delivery timeline and repository links render from the report', () => {
    const { board, timeline } = model.visuals;
    const glance = html.slice(
      html.indexOf(`id="${GLANCE_ID}"`),
      html.indexOf('<div class="preamble">'),
    );
    assert.ok(glance.includes(`<figure class="board-figure" id="wave-${board.wave}-board"`));
    assert.equal(html.match(/<li class="board-item/g).length, board.items.length);
    assert.ok(html.includes('<svg class="timeline" viewBox="0 0 400 72" role="img"'));
    assert.ok(html.includes(`<p class="tile-value">${timeline.final} of ${timeline.total}</p>`));
    // a wave with no merge yet has one date, the report's
    const dates =
      timeline.start === timeline.end ? timeline.end : `${timeline.start} to ${timeline.end}`;
    assert.ok(
      html.includes(`<figcaption class="tile-hint">Whole plan, all waves: ${dates}</figcaption>`),
    );
    assert.equal((html.match(/<rect class="timeline-hit"/g) ?? []).length, timeline.steps.length);
    if (model.claims.next && board.items.some((item) => item.id === model.claims.next)) {
      assert.equal(html.match(/<li class="board-item[^"]*" aria-current="step"/g).length, 1);
    }
    assert.ok(html.includes('<figure class="delivery-figure" id="feature-delivery"'));
    assert.equal(
      html.match(/<li class="delivery-item/g).length,
      Object.keys(model.claims.waveTotals).length,
    );
    assert.ok(html.includes(`<figure class="gate-figure" id="wave-${board.wave}-exit-gate"`));
    assert.ok(html.includes('<figure class="runway-figure" id="decision-runway"'));
    const commit = `<a href="${REPOSITORY_URL}/commit/${model.claims.mainSha}" rel="noopener">`;
    assert.ok(html.includes(`${commit}<code>${model.claims.mainSha}</code></a>`));
    assert.ok(html.includes(`${commit}<code>${model.claims.mainSha.slice(0, 7)}</code></a>`));
    for (const merge of timeline.merges) {
      assert.ok(
        html.includes(
          `<a href="${REPOSITORY_URL}/pull/${merge.pullRequest}" rel="noopener">pull request #${merge.pullRequest}</a>`,
        ),
        merge.id,
      );
    }
    assert.ok(
      html.includes(
        `${REPOSITORY_URL}/blob/main/docs/requirements/wave-${board.wave}/${board.items[0].id}.md`,
      ),
    );
  });
});

describe('presentation rules, proven on a fixture', () => {
  const fixture = writeReportFixture({
    sections: {
      metrics:
        '## 17. Development Metrics\n\n| Metric | Value | Source |\n|---|---|---|\n| Trust & Risk 3 > 2 "quoted" | 2 | `x > y` |',
    },
  });
  const result = generate({ root: fixture.root });
  const html = result.files?.['index.html'] ?? '';

  test('the fixture builds', () => {
    assert.deepEqual(result.findings, []);
  });

  test('status cells become badges that keep their text, progress cells gain bars', () => {
    assert.ok(html.includes('<td><span class="badge badge-done">DONE</span></td>'));
    assert.ok(html.includes('<td><span class="badge badge-done">DONE</span> baseline</td>'));
    assert.ok(
      html.includes('<td><span class="badge badge-in-progress">IN PROGRESS</span> 2 / 4 DONE</td>'),
    );
    assert.ok(html.includes('<span class="badge badge-not-started">NOT STARTED</span>'));
    assert.ok(html.includes('<span class="badge badge-open">OPEN</span>'));
    assert.ok(
      html.includes(
        '<progress class="bar" value="2" max="4" aria-label="2 of 4"></progress><span class="progress-text">2 / 4 DONE</span>',
      ),
    );
    assert.ok(
      html.includes('<progress class="bar" value="0" max="6" aria-label="0 of 6"></progress>'),
    );
    assert.ok(!html.includes('badge">governance'));
  });

  test('the snapshot table is presented as cards and the identity table as a definition list', () => {
    const snapshot = html.slice(
      html.indexOf('id="section-1-current-development-snapshot"'),
      html.indexOf('id="section-2-'),
    );
    assert.ok(snapshot.includes('<dl class="cards">'));
    assert.ok(snapshot.includes('<div class="card"><dt>Current blockers</dt><dd>None</dd></div>'));
    assert.ok(!snapshot.includes('<table>'));
    assert.ok(html.includes('<dl class="identity">'));
    assert.ok(html.includes('<dt>As of main commit</dt>'));
    assert.ok(
      html.includes(
        `<dd><a href="${REPOSITORY_URL}/commit/${FIXTURE_SHA}" rel="noopener"><code>${FIXTURE_SHA}</code></a></dd>`,
      ),
    );
    assert.ok(
      snapshot.includes(`<a href="${REPOSITORY_URL}/pull/2" rel="noopener">pull request #2</a>`),
    );
    assert.ok(
      html.includes(
        `<td>merged via <a href="${REPOSITORY_URL}/pull/1" rel="noopener">pull request #1</a> on 2026-09-27; implementation record on <code>main</code></td>`,
      ),
    );
    assert.ok(
      html.includes('<li class="board-item board-not-started board-next" aria-current="step"'),
    );
  });

  test('report text is HTML-escaped and inline formatting is preserved', () => {
    assert.ok(html.includes('Trust &amp; Risk 3 &gt; 2 &quot;quoted&quot;'));
    assert.ok(html.includes('<code>x &gt; y</code>'));
    assert.ok(html.includes('<strong>Blockers.</strong> None.'));
    assert.ok(html.includes('<li><strong>Open vendor selections.</strong>'));
  });
});

describe('the status view follows the wave the ledger covers', () => {
  const statusOf = (html) =>
    html.slice(html.indexOf(`id="${STATUS_ID}"`), html.indexOf('<div class="layout">'));

  test('a wave still in progress shows its own count, gate and next requirement', () => {
    const fixture = writeReportFixture();
    const result = generate({ root: fixture.root });
    assert.deepEqual(result.findings, []);
    const status = statusOf(result.files['index.html']);
    assert.ok(
      status.includes(
        '<strong>Wave 0, Platform Foundation:</strong> 2 of 4 requirements merged, 1 of 2 exit criteria met. Next: <code class="req">FIX-REPO-002</code>. Nothing is blocked.',
      ),
    );
    assert.ok(!status.includes('complete,'));
    assert.ok(status.includes('<p class="tile-label">Wave 0 progress</p>'));
    assert.ok(
      status.includes(
        '<p class="tile-value"><span class="hero-number">2</span> <span class="hero-of">of 4 merged</span></p>',
      ),
    );
    assert.ok(status.includes('<p class="tile-hint">0 in progress, 2 not started, 0 blocked</p>'));
    assert.ok(
      status.includes(
        '<p class="tile-hint">Criteria met; all must be met before Wave 1 begins. <a href="#wave-0-exit-gate">Gate</a>.</p>',
      ),
    );
    assert.ok(!/starts when/.test(status));
  });

  test('a completed wave whose successor has no ledger yet stays the subject', () => {
    const done = 'FIX-REPO-001,FIX-REPO-002,FIX-REPO-003,FIX-REPO-004';
    const fixture = writeReportFixture({
      claims: {
        ...FIXTURE_CLAIMS,
        wave_0_done: '4',
        total_done: '4',
        done,
        next: 'none',
        last_completed: 'FIX-REPO-004',
      },
      sections: {
        roadmap: FIXTURE_SECTIONS.roadmap.replace(
          '| 4 | IN PROGRESS, 2 / 4 DONE |',
          '| 4 | DONE, 4 / 4 DONE |',
        ),
        waveDetail: FIXTURE_SECTIONS.waveDetail
          .replace(
            '| NOT STARTED | next in sequence |',
            '| DONE | merged via pull request #3 on 2026-09-28 |',
          )
          .replace(
            '| NOT STARTED | none yet |',
            '| DONE | merged via pull request #4 on 2026-09-28 |',
          ),
      },
    });
    const result = generate({ root: fixture.root });
    assert.deepEqual(result.findings, []);
    const status = statusOf(result.files['index.html']);
    assert.ok(
      status.includes(
        '<strong>Wave 0, Platform Foundation:</strong> complete, 4 of 4 requirements merged, 2 of 2 exit criteria met. Next: the Wave 1 plan (founder approval). Nothing is blocked.',
      ),
    );
    assert.ok(!status.includes('<strong>Wave 1'));
    assert.ok(status.includes('<p class="tile-label">Wave 0 progress</p>'));
    assert.ok(
      status.includes(
        '<p class="tile-value"><span class="hero-number">4</span> <span class="hero-of">of 4 merged</span></p>',
      ),
    );
    assert.ok(status.includes('<p class="tile-hint">Complete: every requirement merged</p>'));
    assert.ok(
      status.includes(
        '<p class="tile-hint">All criteria met. Wave 1 code waits for its approved plan. <a href="#wave-0-exit-gate">Gate</a>.</p>',
      ),
    );
    assert.ok(!/starts when/.test(status));
  });

  test('once the next wave is planned, its ledger takes over and the completed one moves aside', () => {
    // Wave 0 complete; Wave 1 has its sequence on `main` and nothing merged yet. Section 6 now
    // carries the Wave 1 ledger, and Wave 0's ledger, with its dated merge evidence, sits in the
    // completed-work appendix, where the site renders it as ordinary report content.
    const wave1 = [
      'FIX-ID-001',
      'FIX-ID-002',
      'FIX-ID-003',
      'FIX-ID-004',
      'FIX-ID-005',
      'FIX-ID-006',
    ];
    const fixture = writeReportFixture({
      claims: {
        ...FIXTURE_CLAIMS,
        wave_0_done: '4',
        total_done: '4',
        done: 'FIX-REPO-001,FIX-REPO-002,FIX-REPO-003,FIX-REPO-004',
        next: 'FIX-ID-001',
        last_completed: 'FIX-REPO-004',
      },
      sections: {
        roadmap: FIXTURE_SECTIONS.roadmap.replace(
          '| 4 | IN PROGRESS, 2 / 4 DONE |',
          '| 4 | DONE, 4 / 4 DONE |',
        ),
        waveDetail: [
          '## 6. Current Wave Detail: Wave 1, Identity',
          '',
          '| Seq | Requirement | Title | Status | Evidence |',
          '|---:|---|---|---|---|',
          ...wave1.map(
            (id, index) =>
              `| 0${index + 1} | ${id} | Identity step ${index + 1} | NOT STARTED | ${index === 0 ? 'eligible now' : 'waits for FIX-ID-001'} |`,
          ),
          '',
          '| Exit criterion | Requirements |',
          '|---|---|',
          '| Identity schema and invariants | FIX-ID-001, FIX-ID-002, FIX-ID-003 |',
          '| Identity events and authorization | FIX-ID-004, FIX-ID-005, FIX-ID-006 |',
          '',
          "**Checked at the wave's final reconciliation.** These check the whole wave:",
          '',
          '- All 6 requirements DONE on `main`.',
          '- The smoke check passes at the last merge.',
        ].join('\n'),
        completed: [
          '## Appendix A. Completed Work in Detail',
          '',
          '### Wave 0, Platform Foundation: ledger and exit gate',
          '',
          FIXTURE_SECTIONS.waveDetail
            .split('\n')
            .slice(2)
            .join('\n')
            .replace(
              '| NOT STARTED | next in sequence |',
              '| DONE | merged via pull request #3 on 2026-09-28 |',
            )
            .replace(
              '| NOT STARTED | none yet |',
              '| DONE | merged via pull request #4 on 2026-09-28 |',
            ),
        ].join('\n'),
      },
    });
    const result = generate({ root: fixture.root });
    assert.deepEqual(result.findings, []);
    const html = result.files['index.html'];
    const status = statusOf(html);
    assert.ok(
      status.includes(
        '<strong>Wave 1, Identity:</strong> 0 of 6 requirements merged, 0 of 2 exit criteria met (plus 2 criteria checked at the wave’s final reconciliation). Next: <code class="req">FIX-ID-001</code>. Nothing is blocked.',
      ),
    );
    assert.ok(!status.includes('complete,'));
    assert.ok(status.includes('<p class="tile-label">Wave 1 progress</p>'));
    assert.ok(
      status.includes(
        '<p class="tile-value"><span class="hero-number">0</span> <span class="hero-of">of 6 merged</span></p>',
      ),
    );
    assert.ok(status.includes('<p class="tile-hint">0 in progress, 6 not started, 0 blocked</p>'));
    assert.ok(
      status.includes(
        '<p class="tile-hint">Criteria met; all must be met before Wave 2 begins. Another 2 criteria are checked at the wave’s final reconciliation. <a href="#wave-1-exit-gate">Gate</a>.</p>',
      ),
    );
    assert.ok(
      html.includes(
        [
          '</ol>',
          '<p class="gate-wave-end-lead">Checked at the wave\'s final reconciliation. These check the whole wave:</p>',
          '<ul class="gate-wave-end">',
          '<li>All 6 requirements DONE on main.</li>',
          '<li>The smoke check passes at the last merge.</li>',
          '</ul>',
        ].join('\n'),
      ),
    );
    // no Wave 1 merge yet, but the timeline covers the whole plan: the completed Wave 0 ledger
    // in the appendix still supplies its four dated merges, out of the whole catalog
    assert.ok(
      html.includes(
        '<figcaption class="tile-hint">Whole plan, all waves: 2026-09-27 to 2026-09-28</figcaption>',
      ),
    );
    assert.ok(html.includes('Step chart rising from 0 to 4 of 10 across 2 merge dates'));
    assert.equal(html.match(/<rect class="timeline-hit"/g).length, 2);
    assert.ok(html.includes('<figure class="board-figure" id="wave-1-board"'));
    assert.ok(html.includes(`${REPOSITORY_URL}/blob/main/docs/requirements/wave-1/FIX-ID-001.md`));
    // the completed wave's ledger stays readable in the appendix, merge evidence included
    assert.ok(
      html.includes(
        `<td>merged via <a href="${REPOSITORY_URL}/pull/4" rel="noopener">pull request #4</a> on 2026-09-28</td>`,
      ),
    );
  });

  const completedFixture = (nextStep) =>
    writeReportFixture({
      claims: {
        ...FIXTURE_CLAIMS,
        wave_0_done: '4',
        total_done: '4',
        done: 'FIX-REPO-001,FIX-REPO-002,FIX-REPO-003,FIX-REPO-004',
        next: 'none',
        last_completed: 'FIX-REPO-004',
        next_step: nextStep,
      },
      sections: {
        roadmap: FIXTURE_SECTIONS.roadmap.replace(
          '| 4 | IN PROGRESS, 2 / 4 DONE |',
          '| 4 | DONE, 4 / 4 DONE |',
        ),
        waveDetail: FIXTURE_SECTIONS.waveDetail
          .replace(
            '| NOT STARTED | next in sequence |',
            '| DONE | merged via pull request #3 on 2026-09-28 |',
          )
          .replace(
            '| NOT STARTED | none yet |',
            '| DONE | merged via pull request #4 on 2026-09-28 |',
          ),
      },
    });

  test('between waves the summary names the next step the report states in words', () => {
    const fixture = completedFixture('the Wave 1 plan (pull request #9), founder approval.');
    const result = generate({ root: fixture.root });
    assert.deepEqual(result.findings, []);
    const status = statusOf(result.files['index.html']);
    assert.ok(
      status.includes(
        'exit criteria met. Next: the Wave 1 plan (pull request #9), founder approval. Nothing is blocked.',
      ),
    );
    assert.ok(!status.includes('Next: the Wave 1 plan (founder approval)'));
  });

  test('a next step that is not plain text fails the build closed', () => {
    const fixture = completedFixture('the <b>Wave 1</b> plan');
    const result = generate({ root: fixture.root });
    assert.ok(
      result.findings.some(
        (finding) =>
          finding.code === 'SITE_CLAIMS_VALUE_INVALID' && finding.message.includes('next_step'),
      ),
      JSON.stringify(result.findings),
    );
  });
});

describe('malformed, missing or unsafe input fails closed and writes nothing', () => {
  test('missing report', () => {
    const root = temp('fixora-site-root-');
    const out = join(root, 'out');
    const run = runBuild(['--root', root, '--out', out]);
    assert.equal(run.status, 1);
    assert.match(run.stderr, /SITE_REPORT_MISSING/);
    assert.ok(!existsSync(out));
  });

  test('unsupported Markdown reports the code and line', () => {
    const text = makeReport({ append: 'Read [the plan](docs/plan.md).' });
    const fixture = writeReportFixture({}, text);
    const out = join(fixture.root, 'out');
    const run = runBuild(['--root', fixture.root, '--out', out]);
    assert.equal(run.status, 1);
    const line = text.split('\n').findIndex((candidate) => candidate.includes('[the plan]')) + 1;
    assert.ok(
      run.stderr.includes(`SITE_UNSUPPORTED_MARKDOWN [line ${line}] link syntax`),
      run.stderr,
    );
    assert.ok(run.stderr.includes('nothing was written'));
    assert.ok(!existsSync(out));
  });

  test('structural findings are all reported together', () => {
    const fixture = writeReportFixture({ claims: null, sections: { risks: null } });
    const run = runBuild(['--root', fixture.root, '--out', join(fixture.root, 'out')]);
    assert.equal(run.status, 1);
    assert.match(run.stderr, /SITE_CLAIMS_BLOCK_MISSING/);
    assert.match(run.stderr, /SITE_SECTION_MISSING/);
  });

  test('an email address, token or key in the report stops the build', () => {
    for (const unsafe of [
      'Contact: person@example.test',
      'CLOUDFLARE_API_TOKEN=abc',
      ['ghp_', 'abcdefghijklmnopqrstuvwxyz0123456789'].join(''),
    ]) {
      const fixture = writeReportFixture({ append: unsafe });
      const result = generate({ root: fixture.root });
      assert.equal(result.ok, false, unsafe);
      assert.equal(result.files, null);
      assert.ok(
        result.findings.every((finding) => finding.code === 'SITE_SOURCE_UNSAFE'),
        unsafe,
      );
      assert.ok(
        result.findings.every((finding) => !finding.message.includes('abc')),
        unsafe,
      );
    }
  });

  test('an output directory holding foreign files is refused and left untouched', () => {
    const out = temp();
    writeFileSync(join(out, 'keep.txt'), 'mine');
    const run = runBuild(['--out', out]);
    assert.equal(run.status, 1);
    assert.match(run.stderr, /SITE_OUTPUT_DIR_UNSAFE/);
    assert.deepEqual(readdirSync(out), ['keep.txt']);
    assert.equal(readFileSync(join(out, 'keep.txt'), 'utf8'), 'mine');
  });

  test('a previous build in the output directory is replaced, dotfiles are kept', () => {
    const out = temp();
    writeOutput(out, generate().files);
    writeFileSync(join(out, '.DS_Store'), '');
    writeFileSync(join(out, 'index.html'), 'stale');
    writeOutput(out, generate().files);
    assert.notEqual(readFileSync(join(out, 'index.html'), 'utf8'), 'stale');
    assert.ok(existsSync(join(out, '.DS_Store')));
  });

  test('unknown options are a usage error', () => {
    const run = runBuild(['--bogus']);
    assert.equal(run.status, 2);
    assert.match(run.stderr, /progress-site ERROR/);
  });
});

describe('determinism and purity', () => {
  test('two builds produce byte-identical files', () => {
    const first = temp();
    const second = temp();
    assert.equal(runBuild(['--out', first]).status, 0);
    assert.equal(runBuild(['--out', second]).status, 0);
    for (const name of EXPECTED_OUTPUT_FILES) {
      assert.ok(readFileSync(join(first, name)).equals(readFileSync(join(second, name))), name);
    }
    assert.deepEqual(generate().files, generate().files);
  });

  test('build sources never consult the clock, randomness, git, the network or the environment', () => {
    const sources = [
      'build.mjs',
      'derive.mjs',
      'live-slot.mjs',
      'markdown.mjs',
      'output-guard.mjs',
      'render.mjs',
      'render-visuals.mjs',
      'report-model.mjs',
      'repository.mjs',
    ];
    const forbidden = [
      /\bnew Date\b/,
      /\bDate\.now\b/,
      /\bMath\.random\b/,
      /\bprocess\.env\b/,
      /\bprocess\.cwd\b/,
      /child_process/,
      /\bfetch\(/,
      /node:https?/,
      /node:net\b/,
      /node:dns/,
      /node:os\b/,
      /\bhostname\b/,
      /\bcrypto\b/,
    ];
    for (const name of sources) {
      const source = readFileSync(join(here, name), 'utf8');
      for (const pattern of forbidden)
        assert.ok(!pattern.test(source), `${name} matches ${pattern}`);
    }
    const model = readFileSync(join(here, 'report-model.mjs'), 'utf8');
    assert.match(model, /import \{ parseReportClaims \} from '\.\.\/progress-metrics\.mjs';/);
    assert.equal(model.match(/progress-metrics\.mjs/g).length, 2);
  });

  test('build sources never import the Worker or its live-activity modules', () => {
    const buildSources = [
      'build.mjs',
      'derive.mjs',
      'live-slot.mjs',
      'markdown.mjs',
      'output-guard.mjs',
      'render.mjs',
      'render-visuals.mjs',
      'report-model.mjs',
      'repository.mjs',
    ];
    for (const name of buildSources) {
      const source = readFileSync(join(here, name), 'utf8');
      assert.ok(!/from '\.\/(?:worker|live-(?:github|model|render|memo))\.mjs'/.test(source), name);
    }
    for (const name of [
      'worker.mjs',
      'live-github.mjs',
      'live-model.mjs',
      'live-render.mjs',
      'live-memo.mjs',
    ]) {
      const source = readFileSync(join(here, name), 'utf8');
      assert.ok(!/\bprocess\.env\b|node:|child_process/.test(source), name);
    }
    assert.match(readFileSync(join(here, 'worker.mjs'), 'utf8'), /from '\.\/output-guard\.mjs'/);
  });

  test('output is independent of the working directory', () => {
    const out = temp();
    const run = spawnSync(process.execPath, [buildPath, '--out', out], {
      cwd: tmpdir(),
      encoding: 'utf8',
    });
    assert.equal(run.status, 0, run.stderr);
    assert.ok(
      readFileSync(join(out, 'index.html')).equals(Buffer.from(generate().files['index.html'])),
    );
  });
});

describe('security files', () => {
  const files = generate().files;

  test('_headers is copied from its source and sets every required header conservatively', () => {
    const headers = files._headers;
    assert.equal(headers, readFileSync(STATIC_FILES._headers, 'utf8').replace(/\r\n?/g, '\n'));
    assert.match(headers, /^\/\*\n/);
    for (const header of REQUIRED_RESPONSE_HEADERS)
      assert.match(headers, new RegExp(`^ {2}${header}: `, 'm'), header);
    assert.match(
      headers,
      /Content-Security-Policy: default-src 'none'; style-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'\n/,
    );
    assert.match(headers, /X-Robots-Tag: noindex, nofollow, noarchive\n/);
    assert.match(headers, /Cache-Control: no-store\n/);
    assert.match(headers, /X-Frame-Options: DENY\n/);
    assert.ok(!/unsafe-inline|unsafe-eval|https?:/.test(headers));
    assert.equal(headers.split('\n').filter((line) => /^ {2}[A-Za-z-]+: /.test(line)).length, 7);
  });

  test('site.css and 404.html are copied verbatim and contain no external references', () => {
    assert.equal(
      files['site.css'],
      readFileSync(STATIC_FILES['site.css'], 'utf8').replace(/\r\n?/g, '\n'),
    );
    assert.equal(
      files['404.html'],
      readFileSync(STATIC_FILES['404.html'], 'utf8').replace(/\r\n?/g, '\n'),
    );
    assert.ok(!/@import|url\(|https?:\/\//i.test(files['site.css']));
    assert.match(files['404.html'], /<link rel="stylesheet" href="\/site\.css" \/?>/);
    assert.ok(!/<script\b|https?:\/\/|<!--/i.test(files['404.html']));
  });
});

describe('Wrangler configuration', () => {
  const config = JSON.parse(stripJsonc(readFileSync(join(here, 'wrangler.jsonc'), 'utf8')));

  test('is a Worker with static assets whose script runs for the page only', () => {
    assert.deepEqual(Object.keys(config).sort(), [
      'assets',
      'compatibility_date',
      'main',
      'name',
      'preview_urls',
      'send_email',
      'send_metrics',
      'triggers',
      'workers_dev',
    ]);
    assert.equal(config.name, 'fixora-progress-site');
    assert.match(config.compatibility_date, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(config.main, './worker.mjs');
    assert.ok(existsSync(join(here, 'worker.mjs')));
    assert.deepEqual(config.assets, {
      directory: './dist',
      binding: 'ASSETS',
      html_handling: 'auto-trailing-slash',
      not_found_handling: '404-page',
      run_worker_first: ['/'],
    });
    for (const pattern of config.assets.run_worker_first) {
      assert.equal(pattern, '/', 'only the page itself may run through the Worker');
    }
  });

  test('carries no account identifier, routes, variables, other bindings or secrets', () => {
    const forbidden = [
      'account_id',
      'route',
      'routes',
      'vars',
      'kv_namespaces',
      'd1_databases',
      'r2_buckets',
      'durable_objects',
      'services',
      'queues',
      'ai',
      'vectorize',
      'hyperdrive',
      'secrets_store_secrets',
      'env',
      'build',
      'site',
      'browser',
      'workflows',
      'dispatch_namespaces',
    ];
    for (const key of forbidden) assert.equal(key in config, false, key);
    assert.equal(config.assets.binding, 'ASSETS');
    assert.ok(
      !/account_id|CLOUDFLARE_|github_pat|gh[pousr]_|Bearer|@|https?:\/\//.test(
        readFileSync(join(here, 'wrangler.jsonc'), 'utf8'),
      ),
    );
  });

  test('runs the email alerts on the cron the alert windows assume, through one email binding', () => {
    assert.deepEqual(config.triggers, { crons: [ALERT_CRON] });
    assert.equal(ALERT_INTERVAL_MS, 30 * 60 * 1000);
    assert.match(ALERT_CRON, /^\*\/30 /);
    assert.deepEqual(config.send_email, [{ name: 'ALERT_EMAIL' }]);
  });

  test('keeps the production and preview exposure conservative', () => {
    assert.equal(config.workers_dev, false);
    assert.equal(config.preview_urls, false);
    assert.equal(config.send_metrics, false);
  });
});

describe('repository integration', () => {
  test('the workspace validator still sees exactly eight deployables and no package under scripts/', () => {
    const result = validateWorkspace(repoRoot);
    assert.deepEqual(result.findings, []);
    assert.equal(APPROVED_DEPLOYABLES.length, 8);
    assert.ok(result.packages.every((path) => !path.startsWith('scripts/')));
    assert.ok(!existsSync(join(here, 'package.json')));
    assert.ok(!existsSync(join(here, 'static', 'package.json')));
  });

  test('root scripts and the pinned deployment tool follow the repository conventions', () => {
    const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));
    assert.equal(pkg.scripts['progress-site:build'], 'node scripts/progress-site/build.mjs');
    assert.equal(
      pkg.scripts['progress-site:test'],
      'node --test "scripts/progress-site/**/*.test.mjs"',
    );
    assert.equal(
      pkg.scripts['progress-site:dry-run'],
      'wrangler deploy --dry-run --config scripts/progress-site/wrangler.jsonc',
    );
    assert.equal(pkg.devDependencies.wrangler, 'catalog:');
    assert.equal('wrangler' in (pkg.dependencies ?? {}), false);
    const workspace = readFileSync(join(repoRoot, 'pnpm-workspace.yaml'), 'utf8');
    assert.match(workspace, /^ {2}wrangler: \d+\.\d+\.\d+$/m);
    const gitignore = readFileSync(join(repoRoot, '.gitignore'), 'utf8').split(/\r?\n/);
    assert.ok(
      gitignore.includes('dist/'),
      'generated output relies on the repository-wide dist/ ignore',
    );
  });

  test('the generated output directory is ignored by git', () => {
    const run = spawnSync('git', ['check-ignore', '-q', 'scripts/progress-site/dist/index.html'], {
      cwd: repoRoot,
    });
    assert.equal(run.status, 0);
  });

  test('the live row never prints: its display contents rule is screen only', () => {
    const css = readFileSync(new URL('./site.css', import.meta.url), 'utf8');
    const rule = css.indexOf('.status-live-row > .live,');
    assert.ok(rule > 0);
    assert.match(css.slice(Math.max(0, rule - 200), rule), /@media screen \{/);
  });
});
