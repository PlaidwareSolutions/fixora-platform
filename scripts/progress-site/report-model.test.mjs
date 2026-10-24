/**
 * Tests for the report model: the real report satisfies every structural rule the site relies
 * on, and each rule fails closed with its stable code when a fixture breaks it.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import {
  FIXTURE_CLAIMS,
  FIXTURE_SHA,
  makeReport,
} from '../test-support/progress-report-fixture.mjs';
import {
  REPORT_PATH,
  REPORT_SECTIONS,
  REQUIRED_CLAIMS,
  REQUIRED_IDENTITY_ROWS,
  parseReport,
  plainText,
  slugify,
} from './report-model.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');

const codes = (result) => result.findings.map((finding) => finding.code);

describe('the authoritative report satisfies the model', () => {
  // The build reads the report with its newlines normalised; a CRLF checkout must parse the same.
  const text = readFileSync(join(repoRoot, REPORT_PATH), 'utf8').replace(/\r\n?/g, '\n');
  const result = parseReport(text);

  test('parses with zero findings and a complete model', () => {
    assert.deepEqual(result.findings, []);
    assert.ok(result.model);
    assert.match(result.model.title, /Fixora/);
    assert.match(result.model.claims.mainSha, /^[0-9a-f]{40}$/);
    assert.ok(result.model.claims.catalogTotal > 0);
    assert.ok(result.model.claims.waveTotals[0] > 0);
    assert.equal(result.model.claims.done.length, result.model.claims.totalDone);
  });

  test('every section the site relies on is present exactly once, with a unique id', () => {
    const keys = result.model.sections.map((section) => section.key).filter(Boolean);
    for (const spec of REPORT_SECTIONS) {
      assert.equal(keys.filter((key) => key === spec.key).length, 1, spec.key);
    }
    const ids = result.model.sections.map((section) => section.id);
    assert.equal(new Set(ids).size, ids.length);
    for (const id of ids) assert.match(id, /^(?:section|appendix)-[a-z0-9-]+$/);
    assert.ok(result.model.sections.find((section) => section.key === 'snapshot').snapshotTable);
  });

  test('the identity table carries every required row', () => {
    const labels = result.model.identity.map((row) => row.label.toLowerCase());
    for (const required of REQUIRED_IDENTITY_ROWS)
      assert.ok(labels.includes(required.toLowerCase()), required);
    const lastUpdated = result.model.identity.find((row) => row.label === 'Last updated');
    assert.match(lastUpdated.text, /^\d{4}-\d{2}-\d{2}$/);
  });
});

describe('the fixture mirrors the real structure', () => {
  test('parses clean and exposes the claims as typed values', () => {
    const result = parseReport(makeReport());
    assert.deepEqual(result.findings, []);
    assert.deepEqual(result.model.claims, {
      mainSha: FIXTURE_SHA,
      catalogTotal: 10,
      waveTotals: { 0: 4, 1: 6 },
      wave0Done: 2,
      totalDone: 2,
      done: ['FIX-REPO-001', 'FIX-REPO-003'],
      inProgress: [],
      awaitingMerge: [],
      blocked: [],
      next: 'FIX-REPO-002',
      lastCompleted: 'FIX-REPO-003',
    });
    assert.deepEqual(
      result.model.sections.map((section) => [section.kind, section.label, section.id]).slice(0, 2),
      [
        ['numbered', '1', 'section-1-executive-development-dashboard'],
        ['numbered', '2', 'section-2-current-development-snapshot'],
      ],
    );
    assert.deepEqual(result.model.sections.at(-1).id, 'appendix-a-glossary-and-vocabulary-map');
  });

  test('helpers strip inline markers and slugify deterministically', () => {
    assert.equal(plainText('As of `main` commit **now**'), 'As of main commit now');
    assert.equal(slugify('Risks, Blockers & Dependencies!'), 'risks-blockers-dependencies');
  });
});

describe('structural rules fail closed with stable codes', () => {
  const expectCodes = (options, expected, extra) => {
    const result = parseReport(typeof options === 'string' ? options : makeReport(options));
    assert.equal(result.model, null, 'model must be null whenever there are findings');
    for (const code of expected)
      assert.ok(codes(result).includes(code), `${code} in ${codes(result)}`);
    extra?.(result);
  };

  test('missing title', () => expectCodes({ title: null }, ['SITE_TITLE_MISSING']));
  test('second level-1 heading', () =>
    expectCodes({ append: '# Another title' }, ['SITE_STRUCTURE_INVALID']));
  test('sub-heading before any section', () =>
    expectCodes({ preamble: '### Early' }, ['SITE_STRUCTURE_INVALID']));
  test('missing claims block', () => expectCodes({ claims: null }, ['SITE_CLAIMS_BLOCK_MISSING']));
  test('missing claims key', () => {
    const { next, ...claims } = FIXTURE_CLAIMS;
    assert.ok(next);
    expectCodes({ claims }, ['SITE_CLAIMS_KEY_MISSING'], (result) => {
      assert.ok(result.findings.some((finding) => finding.message.includes('"next"')));
    });
    assert.deepEqual(REQUIRED_CLAIMS.includes('next'), true);
  });
  test('non-numeric count', () =>
    expectCodes({ claims: { ...FIXTURE_CLAIMS, wave_0_done: 'two' } }, [
      'SITE_CLAIMS_VALUE_INVALID',
    ]));
  test('short commit SHA', () =>
    expectCodes({ claims: { ...FIXTURE_CLAIMS, main_sha: 'e94903f' } }, [
      'SITE_CLAIMS_VALUE_INVALID',
    ]));
  test('total_done disagreeing with the done list', () =>
    expectCodes({ claims: { ...FIXTURE_CLAIMS, total_done: '3' } }, ['SITE_CLAIMS_VALUE_INVALID']));
  test('wave totals not adding up to the catalog total', () =>
    expectCodes({ claims: { ...FIXTURE_CLAIMS, wave_totals: '0=4,1=7' } }, [
      'SITE_CLAIMS_VALUE_INVALID',
    ]));
  test('malformed requirement id in a list', () =>
    expectCodes({ claims: { ...FIXTURE_CLAIMS, done: 'FIX-REPO-001,nope' } }, [
      'SITE_CLAIMS_VALUE_INVALID',
    ]));
  test('missing required section', () =>
    expectCodes({ sections: { risks: null } }, ['SITE_SECTION_MISSING'], (result) => {
      assert.ok(
        result.findings.some((finding) =>
          finding.message.includes('Risks, Blockers and Dependencies'),
        ),
      );
    }));
  test('duplicated required section', () =>
    expectCodes({ append: '## 19. Completed Work\n\nAgain.' }, ['SITE_STRUCTURE_INVALID']));
  test('missing identity table', () =>
    expectCodes({ identity: null }, ['SITE_IDENTITY_TABLE_MISSING']));
  test('missing identity row', () =>
    expectCodes(
      { identity: '| Report identity | |\n|---|---|\n| Last updated | 2026-09-28 |' },
      ['SITE_IDENTITY_ROW_MISSING'],
      (result) => {
        const rows = result.findings.filter(
          (finding) => finding.code === 'SITE_IDENTITY_ROW_MISSING',
        );
        assert.equal(rows.length, REQUIRED_IDENTITY_ROWS.length - 1);
        assert.ok(rows.every((finding) => typeof finding.line === 'number'));
      },
    ));
  test('snapshot section without its table', () =>
    expectCodes(
      { sections: { snapshot: '## 2. Current Development Snapshot\n\nNo table here.' } },
      ['SITE_SNAPSHOT_TABLE_MISSING'],
    ));
  test('unsupported Markdown surfaces the renderer code and line', () => {
    const text = makeReport({ append: 'See [the plan](docs/plan.md).' });
    const line = text.split('\n').findIndex((candidate) => candidate.includes('[the plan]')) + 1;
    expectCodes(text, ['SITE_UNSUPPORTED_MARKDOWN'], (result) => {
      assert.equal(result.findings.length, 1);
      assert.equal(result.findings[0].line, line);
    });
  });
  test('malformed table surfaces the table code and line', () => {
    const text = makeReport({ append: '| a | b |\n|---|---|\n| only one |' });
    expectCodes(text, ['SITE_TABLE_MALFORMED'], (result) => {
      assert.equal(result.findings[0].line, text.split('\n').length - 1);
    });
  });
});
