/**
 * Tests for the hosting spend: the optional `<!-- hosting-spend -->` block parses into
 * `model.spend` (null when absent, so older reports keep building), every interface rule fails
 * closed with a stable SITE_SPEND_* code, the status view's live row gains a "Hosting spend"
 * tile, last and outside the Worker's slot, with a visible warning when the spend is projected
 * over or over its monitored budget, and the claims parser that progress-metrics --check uses
 * never sees the second block.
 */
import { rmSync } from 'node:fs';
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  FIXTURE_CLAIMS,
  FIXTURE_SPEND,
  makeReport,
  spendBlock,
  writeReportFixture,
} from '../test-support/progress-report-fixture.mjs';
import { parseReportClaims } from '../progress-metrics.mjs';
import { generate } from './build.mjs';
import { STATUS_LIVE_ID, locateLiveSlot } from './live-slot.mjs';
import { STATUS_ID, renderSite } from './render.mjs';
import { SPEND_KEYS, SPEND_STATUSES, parseReport } from './report-model.mjs';

const codes = (result) => result.findings.map((finding) => finding.code);

const WITHIN = Object.freeze({
  ...FIXTURE_SPEND,
  status: 'within-budget',
  spent_dollars: '3.10',
  projected_dollars: '14.20',
  period_start: '2026-10-27',
  period_end: '2026-11-27',
  read_at: '2026-11-01T14:05Z',
});

const parseSpend = (spend) => parseReport(makeReport({ spend }));

function expectSpendCode(spend, code, keyInMessage) {
  const result = parseReport(typeof spend === 'string' ? spend : makeReport({ spend }));
  assert.equal(result.model, null, 'model must be null whenever there are findings');
  assert.ok(codes(result).includes(code), `${code} in ${codes(result)}`);
  if (keyInMessage) {
    assert.ok(
      result.findings.some((finding) => finding.message.includes(keyInMessage)),
      `${keyInMessage} named in ${result.findings.map((finding) => finding.message)}`,
    );
  }
}

/** The status view of a rendered page: from the Status section to the details layout. */
const statusOf = (html) =>
  html.slice(html.indexOf(`id="${STATUS_ID}"`), html.indexOf('<div class="layout">'));

const SPEND_LABEL = '<p class="tile-label">Hosting spend</p>';

/**
 * The live row of a status view (from its opening tag to the status tiles row), the live-status
 * slot's offsets within it, and the status tiles row up to the wave strip.
 */
function liveRowOf(status) {
  const rowStart = status.indexOf('<div class="status-live-row">');
  const tilesStart = status.indexOf('<div class="status-tiles">');
  assert.ok(rowStart !== -1 && rowStart < tilesStart, 'the live row precedes the status tiles');
  const row = status.slice(rowStart, tilesStart);
  const slot = locateLiveSlot(row, STATUS_LIVE_ID);
  assert.ok(slot, 'the live-status slot sits in the live row');
  const tiles = status.slice(tilesStart, status.indexOf('<ol class="wave-strip"'));
  return { row, slot, tiles };
}

/** The one section labelled "Hosting spend" inside a status view, or null. */
function spendTileOf(status) {
  const start = status.indexOf(`<div class="tile-part">\n${SPEND_LABEL}`);
  if (start === -1) return null;
  return status.slice(start, status.indexOf('</div>', start) + '</div>'.length);
}

const tileFor = (spend) => {
  const { model, findings } = parseSpend(spend);
  assert.deepEqual(findings, []);
  return spendTileOf(statusOf(renderSite(model)));
};

describe('the hosting-spend block parses into model.spend', () => {
  test('absent: model.spend is null and the report still builds', () => {
    const { model, findings } = parseReport(makeReport());
    assert.deepEqual(findings, []);
    assert.equal(model.spend, null);
  });

  test('not provisioned: names and budget, every reading null', () => {
    const { model, findings } = parseSpend(FIXTURE_SPEND);
    assert.deepEqual(findings, []);
    assert.deepEqual(model.spend, {
      provider: 'Railway',
      project: 'Fixora Development',
      budget: 50,
      enforcement: 'monitored',
      status: 'not-provisioned',
      spent: null,
      projected: null,
      periodStart: null,
      periodEnd: null,
      readAt: null,
    });
  });

  test('within budget: dollars as numbers, dates and time as text', () => {
    const { model, findings } = parseSpend(WITHIN);
    assert.deepEqual(findings, []);
    assert.deepEqual(model.spend, {
      provider: 'Railway',
      project: 'Fixora Development',
      budget: 50,
      enforcement: 'monitored',
      status: 'within-budget',
      spent: 3.1,
      projected: 14.2,
      periodStart: '2026-10-27',
      periodEnd: '2026-11-27',
      readAt: '2026-11-01T14:05Z',
    });
  });

  test('fewer than 24 hours observed: projected may be none', () => {
    const { model, findings } = parseSpend({ ...WITHIN, projected_dollars: 'none' });
    assert.deepEqual(findings, []);
    assert.equal(model.spend.projected, null);
  });

  test('projected over, over budget and a two-place budget parse when the figures agree', () => {
    const projected = parseSpend({
      ...WITHIN,
      status: 'projected-over',
      projected_dollars: '50.01',
    });
    assert.deepEqual(projected.findings, []);
    assert.equal(projected.model.spend.status, 'projected-over');
    const over = parseSpend({ ...WITHIN, status: 'over-budget', spent_dollars: '50.00' });
    assert.deepEqual(over.findings, []);
    assert.equal(over.model.spend.spent, 50);
    const budget = parseSpend({ ...WITHIN, budget_dollars: '50.50' });
    assert.deepEqual(budget.findings, []);
    assert.equal(budget.model.spend.budget, 50.5);
  });

  test('key order is not required', () => {
    const reversed = Object.fromEntries(Object.entries(WITHIN).reverse());
    assert.deepEqual(parseSpend(reversed).findings, []);
  });

  test('the exported key list and states match the shared interface', () => {
    assert.deepEqual(Object.keys(FIXTURE_SPEND), [...SPEND_KEYS]);
    assert.deepEqual(
      [...SPEND_STATUSES],
      ['not-provisioned', 'within-budget', 'projected-over', 'over-budget'],
    );
  });
});

describe('a malformed hosting-spend block fails closed with stable codes', () => {
  test('a second block', () => {
    const text = makeReport({ spend: FIXTURE_SPEND, append: spendBlock(FIXTURE_SPEND) });
    expectSpendCode(text, 'SITE_SPEND_DUPLICATE');
  });

  test('a repeated key', () => {
    const text = makeReport({ spend: FIXTURE_SPEND }).replace(
      'status: not-provisioned\n',
      'status: not-provisioned\nstatus: not-provisioned\n',
    );
    expectSpendCode(text, 'SITE_SPEND_DUPLICATE', '"status"');
  });

  test('each missing key', () => {
    for (const key of SPEND_KEYS) {
      const spend = Object.fromEntries(Object.entries(WITHIN).filter(([name]) => name !== key));
      expectSpendCode(spend, 'SITE_SPEND_KEY_MISSING', `"${key}"`);
    }
  });

  test('an empty value counts as missing', () =>
    expectSpendCode({ ...WITHIN, provider: '' }, 'SITE_SPEND_KEY_MISSING', '"provider"'));

  test('an unknown key or a line that is not key: value', () => {
    expectSpendCode({ ...WITHIN, limit_dollars: '50' }, 'SITE_SPEND_KEY_UNKNOWN', 'limit_dollars');
    const text = makeReport({ spend: WITHIN }).replace('read_at:', 'read_at\nnot a pair\nread_at:');
    expectSpendCode(text, 'SITE_SPEND_KEY_UNKNOWN', 'not a pair');
  });

  const invalid = [
    ['provider none', { provider: 'none' }, 'provider'],
    ['budget not a number', { budget_dollars: 'fifty' }, 'budget_dollars'],
    ['budget with one decimal place', { budget_dollars: '50.5' }, 'budget_dollars'],
    ['budget zero', { budget_dollars: '0' }, 'budget_dollars'],
    ['enforcement other than monitored', { enforcement: 'hard-limit' }, 'enforcement'],
    ['unknown status', { status: 'fine' }, 'status'],
    ['spent without two decimal places', { spent_dollars: '3.1' }, 'spent_dollars'],
    ['spent with a dollar sign', { spent_dollars: '$3.10' }, 'spent_dollars'],
    ['negative projection', { projected_dollars: '-1.00' }, 'projected_dollars'],
    ['period start not a calendar date', { period_start: '2026-02-30' }, 'period_start'],
    ['period end as a timestamp', { period_end: '2026-11-27T02:54:18Z' }, 'period_end'],
    ['period end not after its start', { period_end: '2026-10-27' }, 'period_end'],
    ['read time with seconds', { read_at: '2026-11-01T14:05:00Z' }, 'read_at'],
    ['read time without the Z', { read_at: '2026-11-01T14:05' }, 'read_at'],
    ['read time hour 24', { read_at: '2026-11-01T24:00Z' }, 'read_at'],
    ['provisioned without spent', { spent_dollars: 'none' }, 'spent_dollars'],
    ['provisioned without a period', { period_start: 'none' }, 'period_start'],
    ['provisioned without a read time', { read_at: 'none' }, 'read_at'],
    ['within budget when the projection is over', { projected_dollars: '50.01' }, 'status'],
    ['within budget when spent reached the budget', { spent_dollars: '50.00' }, 'status'],
    [
      'projected over when the projection is not',
      { status: 'projected-over', projected_dollars: '50.00' },
      'status',
    ],
    [
      'projected over when spent is already over',
      { status: 'projected-over', spent_dollars: '51.00', projected_dollars: '90.00' },
      'status',
    ],
    ['over budget when spent is under', { status: 'over-budget' }, 'status'],
  ];
  for (const [name, change, key] of invalid) {
    test(name, () =>
      expectSpendCode({ ...WITHIN, ...change }, 'SITE_SPEND_VALUE_INVALID', `hosting-spend ${key}`),
    );
  }

  test('not provisioned with any reading present', () => {
    for (const key of [
      'spent_dollars',
      'projected_dollars',
      'period_start',
      'period_end',
      'read_at',
    ]) {
      expectSpendCode(
        { ...FIXTURE_SPEND, [key]: WITHIN[key] },
        'SITE_SPEND_VALUE_INVALID',
        `hosting-spend ${key}`,
      );
    }
  });
});

describe('the status view shows the hosting spend', () => {
  test('no block, no tile', () => {
    const { model } = parseReport(makeReport());
    assert.equal(spendTileOf(statusOf(renderSite(model))), null);
  });

  test('not provisioned: the budget and that it is monitored, no bar', () => {
    const tile = tileFor(FIXTURE_SPEND);
    assert.ok(tile.includes('<p class="tile-value">Not yet provisioned</p>'));
    assert.ok(tile.includes('<p class="tile-hint">Budget $50 a month on Railway, monitored</p>'));
    assert.ok(!tile.includes('<progress'));
  });

  test('is the last section of the next-up tile, after the founder decisions, once', () => {
    const { model } = parseSpend(FIXTURE_SPEND);
    const html = renderSite(model);
    const { row, tiles } = liveRowOf(statusOf(html));
    const tile = spendTileOf(tiles);
    assert.ok(tile);
    assert.equal(html.split(SPEND_LABEL).length, 2, 'once in the page');
    assert.ok(!row.includes(SPEND_LABEL), 'not in the live row');
    // owner request of 2026-11-08: it closes the next up and founder decisions tile, and only
    // the Worker-filled "Now" slot follows that tile in the row
    const owner = tiles.lastIndexOf('<div class="tile tile-combined', tiles.indexOf(tile));
    assert.ok(
      tiles
        .slice(owner)
        .startsWith(
          '<div class="tile tile-combined" role="group" aria-label="Next up, founder decisions and hosting spend">',
        ),
    );
    const after = tiles.slice(tiles.indexOf(tile) + tile.length);
    assert.ok(after.startsWith('\n</div>\n<section class="live" id="live-now"'), 'last section');
    assert.ok(after.endsWith('</section>\n</div>\n'));
    const decisions = tiles.lastIndexOf('Founder decisions');
    assert.ok(decisions === -1 || decisions < tiles.indexOf(tile), 'after the founder decisions');
  });

  test('no block: the status tiles row has no spend tile', () => {
    const { model } = parseReport(makeReport());
    const { tiles } = liveRowOf(statusOf(renderSite(model)));
    assert.ok(!tiles.includes(SPEND_LABEL));
  });

  test('within budget: spend of budget, a bar, the period, projection and read time', () => {
    const tile = tileFor(WITHIN);
    assert.ok(tile.includes('<p class="tile-value">$3.10 of $50</p>'));
    assert.ok(
      tile.includes(
        '<progress class="bar" value="3.1" max="50" aria-label="$3.10 of the $50 budget"></progress>',
      ),
    );
    assert.ok(
      tile.includes(
        '<p class="tile-hint">Railway, this billing period (2026-10-27 to 2026-11-27); on course for about $14.20; read 2026-11-01 14:05 UTC</p>',
      ),
    );
    assert.ok(!tile.includes('badge'));
  });

  test('too early to project', () => {
    const tile = tileFor({ ...WITHIN, projected_dollars: 'none' });
    assert.ok(tile.includes('(2026-10-27 to 2026-11-27); too early to project; read'));
  });

  test('projected over budget: a warning badge and bar, the text carries the meaning', () => {
    const tile = tileFor({ ...WITHIN, status: 'projected-over', projected_dollars: '62.00' });
    assert.ok(tile.includes('<span class="badge badge-open">Projected over budget</span>'));
    assert.ok(tile.includes('<progress class="bar bar-warn" value="3.1" max="50"'));
    assert.ok(tile.includes('on course for about $62.00'));
  });

  test('over budget: the bar is full, the label keeps the real figure', () => {
    const tile = tileFor({
      ...WITHIN,
      status: 'over-budget',
      spent_dollars: '61.25',
      projected_dollars: '90.00',
    });
    assert.ok(tile.includes('<p class="tile-value">$61.25 of $50</p>'));
    assert.ok(tile.includes('<span class="badge badge-blocked">Over budget</span>'));
    assert.ok(
      tile.includes(
        '<progress class="bar bar-over" value="50" max="50" aria-label="$61.25 of the $50 budget"></progress>',
      ),
    );
  });

  test('a two-place budget is shown with its cents', () => {
    assert.ok(tileFor({ ...WITHIN, budget_dollars: '50.50' }).includes('$3.10 of $50.50'));
  });

  test('provider and project text is escaped', () => {
    const tile = tileFor({ ...FIXTURE_SPEND, provider: 'Rail <b>way</b> & co' });
    assert.ok(tile.includes('on Rail &lt;b&gt;way&lt;/b&gt; &amp; co, monitored'));
  });
});

describe('the full build with a hosting-spend block', () => {
  const roots = [];
  after(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });
  const build = (spend) => {
    const fixture = writeReportFixture({ spend });
    roots.push(fixture.root);
    return generate({ root: fixture.root });
  };

  for (const [name, spend] of [
    ['not provisioned', FIXTURE_SPEND],
    ['over budget', { ...WITHIN, status: 'over-budget', spent_dollars: '61.25' }],
  ]) {
    test(`${name}: passes the output guard and never leaks the block`, () => {
      const result = build(spend);
      assert.deepEqual(result.findings, []);
      const html = result.files['index.html'];
      assert.ok(html.includes('<p class="tile-label">Hosting spend</p>'));
      assert.ok(!html.includes('hosting-spend'));
      for (const key of SPEND_KEYS) assert.ok(!html.includes(`${key}:`), key);
    });
  }

  test('a malformed block stops the build and produces no files', () => {
    const result = build({ ...WITHIN, status: 'over-budget' });
    assert.equal(result.ok, false);
    assert.equal(result.files, null);
    assert.ok(codes(result).includes('SITE_SPEND_VALUE_INVALID'));
  });
});

describe('progress-metrics reads only its own claims block', () => {
  test('the hosting-spend block adds no claim and changes none', () => {
    const claims = parseReportClaims(makeReport({ spend: WITHIN }));
    assert.deepEqual(claims, { ...FIXTURE_CLAIMS });
    for (const key of SPEND_KEYS) assert.equal(Object.hasOwn(claims, key), false, key);
  });
});
