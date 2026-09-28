/**
 * Tests for the progress metrics script: pure parsers, lifecycle classification, ancestry-based
 * merged-commit detection in a throwaway git repository, and the real repository's evidence.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import {
  LIFECYCLE,
  SEQUENCE_PATH,
  checkReport,
  classify,
  compute,
  dashboardStatus,
  implementationCommits,
  parseCatalog,
  parseReportClaims,
  parseRequirementStatus,
  parseSequence,
} from './progress-metrics.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');

function gitIn(cwd, ...args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@example.com',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@example.com',
    },
  }).trim();
}

describe('progress metrics parsers', () => {
  test('parseCatalog handles multi-line quoted titles and numeric waves', () => {
    const yaml = [
      'version: 1',
      'requirements:',
      '- id: FIX-A-001',
      '  title: Plain title',
      '  wave: 0',
      "  clients: '-'",
      '  status: PLANNED',
      '- id: FIX-B-002',
      "  title: 'Wrapped: authorization, policy, audit and failure",
      "    tests'",
      '  wave: 9',
      '  status: PLANNED',
      '',
    ].join('\n');
    const entries = parseCatalog(yaml);
    assert.equal(entries.length, 2);
    assert.deepEqual(entries[0], {
      id: 'FIX-A-001',
      title: 'Plain title',
      wave: 0,
      clients: '-',
      status: 'PLANNED',
    });
    assert.equal(entries[1].title, 'Wrapped: authorization, policy, audit and failure tests');
    assert.equal(entries[1].wave, 9);
  });

  test('parseRequirementStatus reads the leading status token only', () => {
    assert.equal(parseRequirementStatus('# X\n\n**Status:** DONE  \n**Wave:** 0'), 'DONE');
    assert.equal(
      parseRequirementStatus('**Status:** IN_PROGRESS (implemented; pending review)'),
      'IN_PROGRESS',
    );
    assert.equal(parseRequirementStatus('**Status:** READY  '), 'READY');
    assert.equal(parseRequirementStatus('no status here'), null);
  });

  test('parseSequence reads ordered rows and dependency lists', () => {
    const rows = parseSequence(
      '| Seq | Requirement | Title | Dependencies |\n|---:|---|---|---|\n| 01 | `FIX-REPO-001` | Init | - |\n| 03 | `FIX-REPO-002` | Apps | FIX-REPO-001, FIX-REPO-003 |\n',
    );
    assert.deepEqual(rows, [
      { sequence: 1, id: 'FIX-REPO-001', title: 'Init', deps: [] },
      { sequence: 3, id: 'FIX-REPO-002', title: 'Apps', deps: ['FIX-REPO-001', 'FIX-REPO-003'] },
    ]);
  });
});

describe('lifecycle classification', () => {
  const commit = [{ sha: 'abc', subject: 'FIX-X-001 do it' }];
  test('DONE needs both a DONE status on main and a reachable implementation commit', () => {
    assert.equal(
      classify({ mainStatus: 'DONE', worktreeStatus: 'DONE', mergedCommits: commit }),
      LIFECYCLE.DONE,
    );
    assert.equal(
      classify({ mainStatus: 'DONE', worktreeStatus: 'DONE', mergedCommits: [] }),
      LIFECYCLE.AWAITING_MERGE,
    );
    assert.equal(
      classify({ mainStatus: 'READY', worktreeStatus: 'DONE', mergedCommits: [] }),
      LIFECYCLE.AWAITING_MERGE,
    );
    assert.equal(
      classify({ mainStatus: null, worktreeStatus: 'DONE', mergedCommits: [] }),
      LIFECYCLE.AWAITING_MERGE,
    );
  });
  test('IN_PROGRESS, BLOCKED and READY map as expected', () => {
    assert.equal(
      classify({ mainStatus: 'READY', worktreeStatus: 'IN_PROGRESS', mergedCommits: [] }),
      LIFECYCLE.IN_PROGRESS,
    );
    assert.equal(
      classify({ mainStatus: 'BLOCKED', worktreeStatus: 'BLOCKED', mergedCommits: [] }),
      LIFECYCLE.BLOCKED,
    );
    assert.equal(
      classify({ mainStatus: 'READY', worktreeStatus: 'READY', mergedCommits: [] }),
      LIFECYCLE.NOT_STARTED,
    );
  });
  test('dashboard collapses the lifecycle to four statuses', () => {
    assert.equal(dashboardStatus(LIFECYCLE.AWAITING_MERGE), 'IN PROGRESS');
    assert.equal(dashboardStatus(LIFECYCLE.IN_PROGRESS), 'IN PROGRESS');
    assert.equal(dashboardStatus(LIFECYCLE.NOT_STARTED), 'NOT STARTED');
    assert.equal(dashboardStatus(LIFECYCLE.DONE), 'DONE');
  });
});

describe('merged-commit detection uses git ancestry', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'fixora-pm-'));
  after(() => rmSync(tmp, { recursive: true, force: true }));

  test('a commit on an unmerged branch is not reachable from main; after merge it is', () => {
    gitIn(tmp, 'init', '-q', '-b', 'main');
    writeFileSync(join(tmp, 'a.txt'), 'a');
    gitIn(tmp, 'add', '.');
    gitIn(tmp, 'commit', '-q', '-m', 'docs: baseline');
    gitIn(tmp, 'checkout', '-q', '-b', 'req/FIX-X-001-thing');
    mkdirSync(join(tmp, 'x'));
    writeFileSync(join(tmp, 'x', 'b.txt'), 'b');
    gitIn(tmp, 'add', '.');
    gitIn(tmp, 'commit', '-q', '-m', 'FIX-X-001 implement the thing');
    assert.deepEqual(
      implementationCommits(tmp, 'main', 'FIX-X-001'),
      [],
      'feature-branch-only commit must not count',
    );
    gitIn(tmp, 'checkout', '-q', 'main');
    gitIn(
      tmp,
      'merge',
      '-q',
      '--no-ff',
      '-m',
      'Merge pull request #9 from org/req/FIX-X-001-thing',
      'req/FIX-X-001-thing',
    );
    const reachable = implementationCommits(tmp, 'main', 'FIX-X-001');
    assert.equal(reachable.length, 1);
    assert.equal(reachable[0].subject, 'FIX-X-001 implement the thing');
    assert.deepEqual(
      implementationCommits(tmp, 'main', 'FIX-X-0010'),
      [],
      'ID prefix must match as a whole token',
    );
  });
});

describe('real repository evidence', () => {
  const metrics = compute(repoRoot);

  test('catalog totals: 208 requirements, Wave 0 has 41', () => {
    assert.equal(metrics.catalogTotal, 208);
    assert.equal(metrics.waves[0].total, 41);
    assert.deepEqual(
      Object.fromEntries(
        Object.entries(metrics.waves).map(([wave, bucket]) => [wave, bucket.total]),
      ),
      { 0: 41, 1: 23, 2: 6, 3: 22, 4: 11, 5: 21, 6: 8, 7: 14, 8: 32, 9: 15, 10: 6, 11: 9 },
    );
  });

  test('FIX-REPO-001 and FIX-REPO-003 are merged DONE; FIX-REPO-002 is not DONE', () => {
    const byId = new Map(metrics.requirements.map((requirement) => [requirement.id, requirement]));
    assert.equal(byId.get('FIX-REPO-001').lifecycle, LIFECYCLE.DONE);
    assert.equal(byId.get('FIX-REPO-003').lifecycle, LIFECYCLE.DONE);
    assert.notEqual(byId.get('FIX-REPO-002').lifecycle, LIFECYCLE.DONE);
    assert.ok(metrics.done.includes('FIX-REPO-001') && metrics.done.includes('FIX-REPO-003'));
    assert.ok(byId.get('FIX-REPO-001').mergedCommits.length >= 1);
  });

  test('next requirement follows the execution sequence and dependency completion', () => {
    // State-independent (FIX-REPO-002): the earlier snapshot assertion of a specific ID broke as
    // soon as a requirement legitimately became IN_PROGRESS. "Next" is the first sequence row
    // that is NOT STARTED and whose dependencies are all merged DONE.
    const byId = new Map(metrics.requirements.map((requirement) => [requirement.id, requirement]));
    const lifecycleOf = (id) => byId.get(id)?.lifecycle ?? LIFECYCLE.NOT_STARTED;
    const sequence = parseSequence(readFileSync(join(repoRoot, SEQUENCE_PATH), 'utf8'));
    const candidates = sequence.filter(
      (row) =>
        lifecycleOf(row.id) === LIFECYCLE.NOT_STARTED &&
        row.deps.every((dep) => metrics.done.includes(dep)),
    );
    assert.ok(candidates.length > 0, 'the Wave 0 sequence still has unstarted, unblocked rows');
    assert.equal(metrics.next, candidates[0].id);
    assert.ok(!metrics.done.includes(metrics.next));
    assert.ok(!metrics.inProgress.includes(metrics.next));
  });

  test('a claims block that overstates progress fails the check', () => {
    const forged = `# Report\n\nAs of main commit ${metrics.main.sha}\n\n<!-- progress-metrics\nmain_sha: ${metrics.main.sha}\ncatalog_total: 208\nwave_totals: ${Object.entries(
      metrics.waves,
    )
      .map(([w, b]) => `${w}=${b.total}`)
      .join(
        ',',
      )}\nwave_0_done: 3\ntotal_done: 3\ndone: FIX-REPO-001,FIX-REPO-002,FIX-REPO-003\nin_progress: none\nawaiting_merge: none\nblocked: none\nnext: FIX-REPO-004\nlast_completed: FIX-REPO-002\n-->\n\n| Wave 0 | IN PROGRESS | 3 / 41 DONE |\n`;
    const codes = checkReport(forged, metrics).map((failure) => failure.code);
    assert.ok(codes.includes('PROGRESS_FALSE_DONE'));
    assert.ok(codes.includes('PROGRESS_COUNT_MISMATCH'));
    assert.ok(codes.includes('PROGRESS_NEXT_MISMATCH'));
    assert.deepEqual(parseReportClaims(forged).next, 'FIX-REPO-004');
  });
});
