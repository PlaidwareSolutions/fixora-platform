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
  FIXTURE_SECTIONS,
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
  const text = readFileSync(join(repoRoot, REPORT_PATH), 'utf8');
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

  test('the hosting-spend block names the monitored Railway budget of the Fixora projects', () => {
    const { spend } = result.model;
    assert.ok(spend, 'the report carries the hosting-spend block');
    assert.equal(spend.provider, 'Railway');
    // one project, or every project sharing the budget (FIX-DEP-002)
    assert.match(spend.project, /^Fixora Development( and Fixora Staging)?$/);
    assert.equal(spend.budget, 50);
    assert.equal(spend.enforcement, 'monitored');
  });

  test('the identity table carries every required row', () => {
    const labels = result.model.identity.map((row) => row.label.toLowerCase());
    for (const required of REQUIRED_IDENTITY_ROWS)
      assert.ok(labels.includes(required.toLowerCase()), required);
    const lastUpdated = result.model.identity.find((row) => row.label === 'Last updated');
    assert.match(lastUpdated.text, /^\d{4}-\d{2}-\d{2}$/);
  });

  test('the derived visuals trace to the report tables and the claims block', () => {
    const { board, timeline, progress, completed } = result.model.visuals;
    const { claims } = result.model;
    // The ledger covers the first wave with work left, or a completed wave whose successor has no
    // ledger yet; which wave that is changes as the build moves on, so it is derived, not fixed.
    const wave = board.wave;
    assert.ok(wave === progress.current || completed?.wave === wave, `ledger wave ${wave}`);
    const merged = progress.waves.find((entry) => entry.wave === wave).done;
    assert.equal(board.items.length, claims.waveTotals[wave]);
    assert.equal(board.total, claims.waveTotals[wave]);
    assert.equal(board.counts.DONE, merged);
    if (wave === 0) assert.equal(board.counts.DONE, claims.wave0Done);
    assert.ok(board.items.every((item, index) => item.order === index + 1));
    assert.ok(board.items.every((item) => item.title.length > 0));
    // the timeline spans the whole plan: every ledger's merges, out of the whole catalog
    void merged;
    assert.equal(timeline.total, claims.catalogTotal);
    assert.equal(timeline.final, claims.done.length);
    assert.equal(timeline.merges.length, claims.done.length);
    assert.ok(timeline.ledgers >= 1);
    assert.equal(
      timeline.end,
      result.model.identity.find((row) => row.label === 'Last updated').text,
    );
    assert.equal(timeline.steps.length === 0, merged === 0);
    assert.ok(
      timeline.merges.every((merge) => merge.date >= timeline.start && merge.date <= timeline.end),
    );
    assert.equal(timeline.steps.at(-1)?.cumulative ?? 0, timeline.final);
    assert.ok(timeline.spanDays >= 0);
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
      nextStep: null,
    });
    assert.deepEqual(
      result.model.sections.map((section) => [section.kind, section.label, section.id]).slice(0, 2),
      [
        ['numbered', '1', 'section-1-current-development-snapshot'],
        ['numbered', '2', 'section-2-founder-decisions-required'],
      ],
    );
    assert.deepEqual(result.model.sections.at(-1).id, 'appendix-b-glossary-and-vocabulary-map');
  });

  test('derives the board and the timeline from the fixture tables', () => {
    const { visuals } = parseReport(makeReport()).model;
    assert.deepEqual(
      visuals.board.items.map((item) => [item.seq, item.id, item.status]),
      [
        ['01', 'FIX-REPO-001', 'DONE'],
        ['02', 'FIX-REPO-003', 'DONE'],
        ['03', 'FIX-REPO-002', 'NOT STARTED'],
        ['04', 'FIX-REPO-004', 'NOT STARTED'],
      ],
    );
    assert.deepEqual(visuals.board.counts, {
      DONE: 2,
      'IN PROGRESS': 0,
      'NOT STARTED': 2,
      BLOCKED: 0,
    });
    assert.equal(visuals.board.total, 4);
    assert.equal(visuals.board.items[0].title, 'Initialize the monorepo');
    assert.deepEqual(visuals.timeline.steps, [
      { date: '2026-09-27', merged: 1, cumulative: 1, ids: ['FIX-REPO-001'] },
      { date: '2026-09-28', merged: 1, cumulative: 2, ids: ['FIX-REPO-003'] },
    ]);
    assert.deepEqual(
      visuals.timeline.merges.map((merge) => [merge.id, merge.pullRequest, merge.date]),
      [
        ['FIX-REPO-001', 1, '2026-09-27'],
        ['FIX-REPO-003', 2, '2026-09-28'],
      ],
    );
    assert.ok(visuals.timeline.merges.every((merge) => typeof merge.line === 'number'));
    assert.equal(visuals.timeline.start, '2026-09-27');
    assert.equal(visuals.timeline.end, '2026-09-28');
    assert.equal(visuals.timeline.final, 2);
    assert.equal(visuals.timeline.total, 10, 'the whole catalog, not the wave');
    assert.equal(visuals.timeline.spanDays, 1);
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
    expectCodes({ append: '## 19. Development Metrics\n\nAgain.' }, ['SITE_STRUCTURE_INVALID']));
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

describe('derived visuals fail closed with stable codes', () => {
  const GATE = [
    '',
    '| Exit criterion | Requirements |',
    '|---|---|',
    '| One deterministic monorepo | FIX-REPO-001, FIX-REPO-003 |',
    '| Deployables and domains build | FIX-REPO-002, FIX-REPO-004 |',
  ];
  // The Current Wave Detail ledger with its Evidence column, plus the fixture's gate table.
  const ledger = (...rows) =>
    [
      '## 6. Current Wave Detail: Wave 0, Platform Foundation',
      '',
      '| Seq | Requirement | Title | Status | Evidence |',
      '|---:|---|---|---|---|',
      ...rows,
      ...GATE,
    ].join('\n');
  const ROW_001 =
    '| 01 | FIX-REPO-001 | Initialize the monorepo | DONE | merged via pull request #1 on 2026-09-27; implementation record on `main` |';
  const ROW_003 =
    '| 02 | FIX-REPO-003 | Create shared packages | DONE | merged via pull request #2 on 2026-09-28; implementation record on `main` |';
  const ROW_002 =
    '| 03 | FIX-REPO-002 | Create eight deployable app workspaces | NOT STARTED | next in sequence |';
  const ROW_004 = '| 04 | FIX-REPO-004 | Domain package skeletons | NOT STARTED | none yet |';
  const waveDetail = (rows, heading = '## 6. Current Wave Detail: Wave 0, Platform Foundation') =>
    [heading, '', '| Seq | Requirement | Title | Status |', '|---:|---|---|---|', ...rows].join(
      '\n',
    );
  const SEQUENCE = [
    '| 01 | FIX-REPO-001 | Initialize the monorepo | DONE |',
    '| 02 | FIX-REPO-003 | Create shared packages | DONE |',
    '| 03 | FIX-REPO-002 | Create eight deployable app workspaces | NOT STARTED |',
    '| 04 | FIX-REPO-004 | Domain package skeletons | NOT STARTED |',
  ];
  const expectCodes = (options, expected, extra) => {
    const result = parseReport(makeReport(options));
    assert.equal(result.model, null, 'model must be null whenever there are findings');
    for (const code of expected)
      assert.ok(codes(result).includes(code), `${code} in ${codes(result)}`);
    extra?.(result);
  };
  const lineOf = (options, needle) =>
    makeReport(options)
      .split('\n')
      .findIndex((line) => line.includes(needle)) + 1;

  test('a DONE row without a dated merge', () => {
    const options = {
      sections: {
        waveDetail: ledger(
          '| 01 | FIX-REPO-001 | Initialize the monorepo | DONE | implementation record on `main` |',
          ROW_003,
          ROW_002,
          ROW_004,
        ),
      },
    };
    expectCodes(options, ['SITE_EVIDENCE_DATE_MISSING'], (result) => {
      const finding = result.findings.find((entry) => entry.code === 'SITE_EVIDENCE_DATE_MISSING');
      assert.ok(finding.message.includes('FIX-REPO-001'));
      assert.equal(finding.line, lineOf(options, '| DONE | implementation record on `main` |'));
    });
  });

  test('an impossible, future or ambiguous merge date', () => {
    const invalid = ROW_001.replace('2026-09-27', '2026-02-30');
    expectCodes({ sections: { waveDetail: ledger(invalid, ROW_003, ROW_002, ROW_004) } }, [
      'SITE_EVIDENCE_DATE_INVALID',
    ]);
    const future = ROW_001.replace('2026-09-27', '2026-09-29');
    expectCodes({ sections: { waveDetail: ledger(future, ROW_003, ROW_002, ROW_004) } }, [
      'SITE_EVIDENCE_DATE_INVALID',
    ]);
    const twice = ROW_001.replace(
      'implementation record',
      'merged via pull request #9 on 2026-09-28; implementation record',
    );
    expectCodes({ sections: { waveDetail: ledger(twice, ROW_003, ROW_002, ROW_004) } }, [
      'SITE_EVIDENCE_DATE_INVALID',
    ]);
    expectCodes(
      {
        identity:
          '| Report identity | |\n|---|---|\n| Last updated | October 2026 |\n| Authoritative view | x |\n| As of `main` commit | `' +
          FIXTURE_SHA +
          '` |\n| Evidence | x |',
      },
      ['SITE_EVIDENCE_DATE_INVALID'],
    );
  });

  test('the DONE rows of the ledger must match the claims block', () => {
    const demoted = ROW_003.replace('| DONE |', '| NOT STARTED |');
    expectCodes(
      { sections: { waveDetail: ledger(ROW_001, demoted, ROW_002, ROW_004) } },
      ['SITE_TIMELINE_INCOMPLETE'],
      (result) => {
        const finding = result.findings.find((entry) => entry.code === 'SITE_TIMELINE_INCOMPLETE');
        assert.ok(finding.message.includes('missing [FIX-REPO-003]'));
      },
    );
    const stranger = ROW_002.replace('FIX-REPO-002', 'FIX-REPO-009').replace(
      '| NOT STARTED | next in sequence |',
      '| DONE | merged via pull request #7 on 2026-09-28 |',
    );
    expectCodes({ sections: { waveDetail: ledger(ROW_001, ROW_003, stranger, ROW_004) } }, [
      'SITE_TIMELINE_INCOMPLETE',
    ]);
    expectCodes({ sections: { waveDetail: ledger(ROW_001, ROW_003, ROW_003, ROW_004) } }, [
      'SITE_TIMELINE_INCOMPLETE',
    ]);
  });

  test('a completing pull request\'s "completed by pull request #N on DATE" is dated evidence', () => {
    // Owner decision of 2026-11-29: the completing pull request writes its own DONE row before
    // its merge exists, so the row names the pull request and the date it set DONE, never a merge.
    const completed = ROW_003.replace('merged via pull request #2', 'completed by pull request #2');
    const result = parseReport(
      makeReport({ sections: { waveDetail: ledger(ROW_001, completed, ROW_002, ROW_004) } }),
    );
    assert.deepEqual(result.findings, []);
    assert.deepEqual(
      result.model.visuals.timeline.merges.map((merge) => [
        merge.id,
        merge.pullRequest,
        merge.date,
      ]),
      [
        ['FIX-REPO-001', 1, '2026-09-27'],
        ['FIX-REPO-003', 2, '2026-09-28'],
      ],
    );
    // Both forms in one row are two dated entries, which stays ambiguous.
    const both = completed.replace(
      'implementation record',
      'merged via pull request #2 on 2026-09-28; implementation record',
    );
    expectCodes({ sections: { waveDetail: ledger(ROW_001, both, ROW_002, ROW_004) } }, [
      'SITE_EVIDENCE_DATE_INVALID',
    ]);
    // A wording that is neither form is no evidence.
    const vague = ROW_003.replace('merged via pull request #2 on 2026-09-28', 'completed by #2');
    expectCodes({ sections: { waveDetail: ledger(ROW_001, vague, ROW_002, ROW_004) } }, [
      'SITE_EVIDENCE_DATE_MISSING',
    ]);
  });

  test('a non-DONE row with a dated pull request is ignored, same-day merges share a step', () => {
    const dated002 = ROW_002.replace(
      'next in sequence',
      'merged via pull request #9 on 2026-09-28 with status IN_PROGRESS on `main`',
    );
    const result = parseReport(
      makeReport({ sections: { waveDetail: ledger(ROW_001, ROW_003, dated002, ROW_004) } }),
    );
    assert.deepEqual(result.findings, []);
    assert.equal(result.model.visuals.timeline.final, 2);
    const sameDay = ROW_001.replace('2026-09-27', '2026-09-28');
    const merged = parseReport(
      makeReport({ sections: { waveDetail: ledger(sameDay, ROW_003, ROW_002, ROW_004) } }),
    );
    assert.deepEqual(merged.findings, []);
    assert.deepEqual(merged.model.visuals.timeline.steps, [
      { date: '2026-09-28', merged: 2, cumulative: 2, ids: ['FIX-REPO-001', 'FIX-REPO-003'] },
    ]);
    assert.equal(merged.model.visuals.timeline.spanDays, 0);
  });

  test('a sequence table that disagrees with the claims block or itself', () => {
    expectCodes({ sections: { waveDetail: waveDetail(SEQUENCE.slice(0, 3)) } }, [
      'SITE_BOARD_CLAIMS_MISMATCH',
    ]);
    const demoted = [...SEQUENCE];
    demoted[1] = demoted[1].replace('| DONE |', '| NOT STARTED |');
    expectCodes({ sections: { waveDetail: waveDetail(demoted) } }, ['SITE_BOARD_CLAIMS_MISMATCH']);
    const promoted = [...SEQUENCE];
    promoted[2] = promoted[2].replace('| NOT STARTED |', '| IN PROGRESS |');
    expectCodes({ sections: { waveDetail: waveDetail(promoted) } }, ['SITE_BOARD_CLAIMS_MISMATCH']);
    const gap = [...SEQUENCE];
    gap[3] = gap[3].replace('| 04 |', '| 05 |');
    expectCodes({ sections: { waveDetail: waveDetail(gap) } }, ['SITE_BOARD_SEQUENCE_INVALID']);
    const duplicate = [...SEQUENCE];
    duplicate[3] = duplicate[3].replace('FIX-REPO-004', 'FIX-REPO-002');
    expectCodes({ sections: { waveDetail: waveDetail(duplicate) } }, [
      'SITE_BOARD_SEQUENCE_INVALID',
    ]);
    const qualified = [...SEQUENCE];
    qualified[0] = qualified[0].replace('| DONE |', '| DONE, baseline |');
    expectCodes({ sections: { waveDetail: waveDetail(qualified) } }, ['SITE_BOARD_ROW_INVALID']);
    expectCodes(
      {
        sections: {
          waveDetail: waveDetail(SEQUENCE, '## 10. Current Wave Detail: Platform Foundation'),
        },
      },
      ['SITE_BOARD_TABLE_MISSING'],
    );
    expectCodes(
      {
        sections: {
          waveDetail: '## 10. Current Wave Detail: Wave 0, Platform Foundation\n\nNo table.',
        },
      },
      ['SITE_BOARD_TABLE_MISSING'],
    );
    expectCodes({ sections: { waveDetail: waveDetail(SEQUENCE) } }, [
      'SITE_TIMELINE_TABLE_MISSING',
    ]);
    expectCodes({ sections: { recent: null } }, ['SITE_SECTION_MISSING']);
  });
});

describe('exit gate, wave progress and decision runway', () => {
  const gateTable = (rows) =>
    [
      '## 10. Current Wave Detail: Wave 0, Platform Foundation',
      '',
      '| Seq | Requirement | Title | Status |',
      '|---:|---|---|---|',
      '| 01 | FIX-REPO-001 | Initialize the monorepo | DONE |',
      '| 02 | FIX-REPO-003 | Create shared packages | DONE |',
      '| 03 | FIX-REPO-002 | Create eight deployable app workspaces | NOT STARTED |',
      '| 04 | FIX-REPO-004 | Domain package skeletons | NOT STARTED |',
      '',
      '| Exit criterion | Requirements |',
      '|---|---|',
      ...rows,
    ].join('\n');
  const findingCodes = (options) => parseReport(makeReport(options)).findings.map((f) => f.code);

  test('the fixture derives a gate, per-wave progress and a runway', () => {
    const { visuals } = parseReport(makeReport()).model;
    assert.deepEqual(
      visuals.gate.criteria.map((entry) => [entry.criterion, entry.done, entry.total, entry.met]),
      [
        ['One deterministic monorepo', 2, 2, true],
        ['Deployables and domains build', 0, 2, false],
      ],
    );
    assert.deepEqual(visuals.gate.criteria[1].pending, ['FIX-REPO-002', 'FIX-REPO-004']);
    assert.equal(visuals.gate.met, 1);
    assert.equal(visuals.gate.total, 2);
    assert.deepEqual(visuals.progress.waves, [
      {
        wave: 0,
        total: 4,
        done: 2,
        remaining: 2,
        scope: 'Platform Foundation',
        outcome: 'The engineering base',
      },
      {
        wave: 1,
        total: 6,
        done: 0,
        remaining: 6,
        scope: 'Identity',
        outcome: 'Accounts and households',
      },
    ]);
    assert.equal(visuals.progress.current, 0);
    assert.deepEqual(
      visuals.runway.open.map((entry) => [entry.id, entry.wave, entry.runway]),
      [['FD-01', 1, 2]],
    );
    assert.deepEqual(visuals.runway.closed, []);
  });

  test('the real report maps every requirement of its ledger wave to exactly one criterion', () => {
    const text = readFileSync(join(repoRoot, REPORT_PATH), 'utf8');
    const { visuals, claims } = parseReport(text).model;
    const { board, gate, progress, runway } = visuals;
    assert.equal(gate.wave, board.wave);
    const mapped = gate.criteria.flatMap((entry) => entry.ids);
    assert.equal(mapped.length, claims.waveTotals[board.wave]);
    assert.equal(new Set(mapped).size, mapped.length);
    const current = progress.waves.find((entry) => entry.wave === board.wave);
    assert.equal(
      gate.criteria.reduce((total, entry) => total + entry.done, 0),
      current.done,
    );
    assert.equal(current.done, board.counts.DONE);
    const wave0 = progress.waves.find((entry) => entry.wave === 0);
    assert.equal(wave0.done, claims.wave0Done);
    // Every wave before the ledger wave is complete, so a decision first needed by the wave after
    // it is exactly the ledger wave's remaining requirements away.
    for (const entry of runway.open) {
      if (entry.wave === board.wave + 1) assert.equal(entry.runway, current.remaining);
    }
  });

  test('whole-wave criteria after the gate table are read apart and never counted', () => {
    assert.equal(parseReport(makeReport()).model.visuals.gate.waveEnd, null);
    const { gate } = parseReport(
      makeReport({
        sections: {
          waveDetail: [
            FIXTURE_SECTIONS.waveDetail,
            '',
            "**Checked at the wave's final reconciliation.** Two more:",
            '',
            '- The smoke check passes.',
            '- Decisions are recorded.',
          ].join('\n'),
        },
      }),
    ).model.visuals;
    assert.deepEqual(gate.waveEnd, {
      lead: "Checked at the wave's final reconciliation. Two more:",
      checks: ['The smoke check passes.', 'Decisions are recorded.'],
    });
    assert.equal(gate.met, 1);
    assert.equal(gate.total, 2);
  });

  test('gate rows that are unknown, unmapped or repeated fail closed', () => {
    assert.ok(
      findingCodes({
        sections: {
          waveDetail: gateTable([
            '| A | FIX-REPO-001, FIX-REPO-003 |',
            '| B | FIX-REPO-002, FIX-REPO-009 |',
          ]),
        },
      }).includes('SITE_GATE_ROW_INVALID'),
    );
    assert.ok(
      findingCodes({
        sections: { waveDetail: gateTable(['| A | FIX-REPO-001, FIX-REPO-003 |']) },
      }).includes('SITE_GATE_COVERAGE'),
    );
    assert.ok(
      findingCodes({
        sections: {
          waveDetail: gateTable([
            '| A | FIX-REPO-001, FIX-REPO-003, FIX-REPO-002 |',
            '| B | FIX-REPO-002, FIX-REPO-004 |',
          ]),
        },
      }).includes('SITE_GATE_COVERAGE'),
    );
    const lead = "**Checked at the wave's final reconciliation.** One more.";
    assert.ok(
      findingCodes({
        sections: {
          waveDetail: gateTable([
            '| A | FIX-REPO-001, FIX-REPO-003, FIX-REPO-002, FIX-REPO-004 |',
            '',
            lead,
          ]),
        },
      }).includes('SITE_GATE_WAVE_END_INVALID'),
    );
    const noGate = gateTable([]).split('\n').slice(0, 8).join('\n');
    assert.ok(
      findingCodes({ sections: { waveDetail: noGate } }).includes('SITE_GATE_TABLE_MISSING'),
    );
  });

  test('a roadmap that disagrees with the claims block fails closed', () => {
    const roadmap = (rows) =>
      [
        '## 9. Full Development Roadmap: Wave 0 through Wave 1',
        '',
        '| Wave | Scope | Requirements | Status | What the business gets |',
        '|---|---|---|---|---|',
        ...rows,
      ].join('\n');
    assert.ok(
      findingCodes({
        sections: {
          roadmap: roadmap([
            '| 0 | Platform Foundation | 4 | IN PROGRESS, 3 / 4 DONE | x |',
            '| 1 | Identity | 6 | NOT STARTED, 0 / 6 | y |',
          ]),
        },
      }).includes('SITE_ROADMAP_MISMATCH'),
    );
    assert.ok(
      findingCodes({
        sections: {
          roadmap: roadmap([
            '| 0 | Platform Foundation | 4 | IN PROGRESS | x |',
            '| 1 | Identity | 6 | NOT STARTED, 0 / 6 | y |',
          ]),
        },
      }).includes('SITE_ROADMAP_ROW_INVALID'),
    );
    assert.ok(
      findingCodes({
        sections: {
          roadmap: roadmap(['| 0 | Platform Foundation | 4 | IN PROGRESS, 2 / 4 DONE | x |']),
        },
      }).includes('SITE_ROADMAP_MISMATCH'),
    );
  });

  test('decision rows are validated and ordered by runway; closed ones are kept apart', () => {
    const decisions = (rows) =>
      [
        '## 15. Founder Decisions Required',
        '',
        '| ID | Decision | Register timing | Earliest wave affected | Status |',
        '|---|---|---|---|---|',
        ...rows,
      ].join('\n');
    const runway = parseReport(
      makeReport({
        sections: {
          founderDecisions: decisions([
            '| FD-17 | Funding path | Later gate | after pilot | OPEN |',
            '| FD-02 | Trades | Before MVP | Wave 1 | OPEN |',
            '| FD-01 | Corridor | Before pilot | Wave 0 | OPEN |',
            '| FD-05 | Contractor model | Before supply | Wave 1 | DECIDED |',
          ]),
        },
      }),
    ).model.visuals.runway;
    assert.deepEqual(
      runway.open.map((entry) => [entry.id, entry.runway]),
      [
        ['FD-01', 0],
        ['FD-02', 2],
        ['FD-17', null],
      ],
    );
    assert.deepEqual(
      runway.closed.map((entry) => [entry.id, entry.status]),
      [['FD-05', 'DECIDED']],
    );
    assert.ok(
      findingCodes({
        sections: { founderDecisions: decisions(['| X-1 | Bad | t | Wave 1 | OPEN |']) },
      }).includes('SITE_DECISIONS_ROW_INVALID'),
    );
    assert.ok(
      findingCodes({
        sections: { founderDecisions: decisions(['| FD-01 | Corridor | t | Wave 7 | OPEN |']) },
      }).includes('SITE_DECISIONS_ROW_INVALID'),
    );
    assert.ok(
      findingCodes({
        sections: { founderDecisions: '## 15. Founder Decisions Required\n\nNo table.' },
      }).includes('SITE_DECISIONS_TABLE_MISSING'),
    );
  });
});
