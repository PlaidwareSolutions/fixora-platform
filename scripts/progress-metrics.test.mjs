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
  mergedWithoutClosure,
  parseCatalog,
  parseReportClaims,
  parseRequirementStatus,
  parseRollbacks,
  parseSequence,
  rolledBackCommits,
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

describe('a merged commit without closure', () => {
  test('is a discrepancy for READY, never for DONE, IN_PROGRESS or BLOCKED, and never without a commit', () => {
    assert.equal(mergedWithoutClosure('READY', 1), true);
    assert.equal(mergedWithoutClosure('PLANNED', 2), true);
    assert.equal(mergedWithoutClosure('DONE', 1), false);
    assert.equal(mergedWithoutClosure('IN_PROGRESS', 1), false);
    assert.equal(mergedWithoutClosure('BLOCKED', 1), false);
    assert.equal(mergedWithoutClosure('READY', 0), false);
    assert.equal(mergedWithoutClosure(null, 1), false);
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

  test('a declared rollback removes the commits it undid from the evidence', () => {
    // Continues the repository above: main = baseline <- merge(FIX-X-001). Revert the merge, which
    // resets main's tree to the baseline's tree, exactly what PR #59 did to the real main.
    const merge = gitIn(tmp, 'rev-parse', 'HEAD');
    const baseline = gitIn(tmp, 'rev-parse', 'HEAD^1');
    const feature = gitIn(tmp, 'rev-parse', 'HEAD^2');
    gitIn(tmp, 'revert', '--no-edit', '-m', '1', merge);
    const revert = gitIn(tmp, 'rev-parse', 'HEAD');
    assert.equal(
      gitIn(tmp, 'rev-parse', `${revert}^{tree}`),
      gitIn(tmp, 'rev-parse', `${baseline}^{tree}`),
    );

    // Without a declaration the undone commit still looks like evidence.
    assert.equal(implementationCommits(tmp, 'main', 'FIX-X-001').length, 1);

    const valid = rolledBackCommits(tmp, 'main', parseRollbacks(`${revert}=${baseline}`));
    assert.deepEqual(valid.invalid, []);
    assert.deepEqual([...valid.excluded].sort(), [merge, feature].sort());
    assert.deepEqual(implementationCommits(tmp, 'main', 'FIX-X-001', valid.excluded), []);

    // A declaration whose trees differ, or whose revert is not on main, excludes nothing.
    const wrongBase = rolledBackCommits(tmp, 'main', parseRollbacks(`${revert}=${feature}`));
    assert.equal(wrongBase.invalid.length, 1);
    assert.match(wrongBase.invalid[0].reason, /tree/);
    assert.equal(wrongBase.excluded.size, 0);
    const notOnMain = rolledBackCommits(tmp, baseline, parseRollbacks(`${revert}=${baseline}`));
    assert.equal(notOnMain.invalid.length, 1);
    assert.match(notOnMain.invalid[0].reason, /not reachable/);

    // compute() surfaces an invalid declaration as a discrepancy instead of trusting it.
    assert.deepEqual(parseRollbacks('none'), []);
    assert.deepEqual(parseRollbacks(undefined), []);
    assert.throws(() => parseRollbacks('abc'), /invalid rollbacks entry/);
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

  test('DONE is exactly: DONE status on main plus a reachable implementation commit', () => {
    // State-independent (post-FIX-REPO-002 reconciliation): the earlier literal "FIX-REPO-002 is
    // not DONE" described the repository before pull request #5 merged and became false the moment
    // it did. The durable rule is the two-part evidence test of Operating Manual section 24,
    // applied to every requirement in whatever state the repository is in.
    const byId = new Map(metrics.requirements.map((requirement) => [requirement.id, requirement]));
    for (const requirement of metrics.requirements) {
      const merged = requirement.mainStatus === 'DONE' && requirement.mergedCommits.length > 0;
      assert.equal(requirement.lifecycle === LIFECYCLE.DONE, merged, requirement.id);
    }
    assert.deepEqual(
      metrics.done,
      metrics.requirements
        .filter((requirement) => requirement.lifecycle === LIFECYCLE.DONE)
        .map((requirement) => requirement.id),
    );
    assert.equal(
      Object.values(metrics.waves).reduce((sum, bucket) => sum + bucket.done, 0),
      metrics.done.length,
      'wave DONE counts must add up to the DONE set',
    );
    for (const id of metrics.done) {
      assert.ok(
        !metrics.awaitingMerge.includes(id),
        `${id} cannot be both DONE and awaiting merge`,
      );
      assert.ok(!metrics.inProgress.includes(id), `${id} cannot be both DONE and in progress`);
      assert.ok(!metrics.blocked.includes(id), `${id} cannot be both DONE and blocked`);
    }
    assert.deepEqual(metrics.discrepancies, [], 'main must carry no DONE/commit evidence mismatch');
    // The 2026-10-31 rollback (PR #59, revert 427a869 to de82920) is permanent history: the
    // implementation commits it undid stay reachable but are no longer evidence.
    assert.ok(metrics.rollbacks.length >= 1, 'the report declares the governed rollback');
    assert.ok(
      metrics.rolledBackCommits.includes('4d83bd1abe5e9e619a5add6728f8b8892472cec4'),
      'the rolled-back FIX-PLAT-008 implementation commit is excluded from evidence',
    );
    for (const requirement of metrics.requirements) {
      for (const sha of requirement.mergedCommits)
        assert.ok(
          !metrics.rolledBackCommits.includes(sha),
          `${requirement.id} counts a rolled-back commit`,
        );
    }
    // Merged requirements are permanent evidence: main's history cannot lose them, so these
    // anchors never go stale and prove the rule fires on real ancestry, not on an empty set.
    assert.ok(metrics.done.length >= 1);
    assert.equal(byId.get('FIX-REPO-001').lifecycle, LIFECYCLE.DONE);
    assert.ok(byId.get('FIX-REPO-001').mergedCommits.length >= 1);
    assert.equal(byId.get('FIX-REPO-003').lifecycle, LIFECYCLE.DONE);
    assert.equal(byId.get('FIX-REPO-002').lifecycle, LIFECYCLE.DONE);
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
    // None at all is a real state: every unstarted row can wait on one in progress (FIX-DEP-001).
    if (candidates.length === 0) {
      assert.equal(metrics.next, null);
      return;
    }
    assert.equal(metrics.next, candidates[0].id);
    assert.ok(!metrics.done.includes(metrics.next));
    assert.ok(!metrics.inProgress.includes(metrics.next));
  });

  test('a truthful claims block passes the check; one that overstates progress fails it', () => {
    // State-independent (post-FIX-REPO-002 reconciliation): the earlier forgery was a literal
    // "3 DONE including FIX-REPO-002", which stopped being an overstatement the moment pull
    // request #5 merged. Both blocks are now derived from the evidence, so the truthful one is a
    // control that keeps the negative case honest, and the forgery overstates by exactly one
    // requirement whatever the repository's current progress is.
    const list = (ids) => (ids.length ? ids.join(',') : 'none');
    const report = (claims) =>
      `# Report\n\nAs of main commit ${metrics.main.sha}\n\n<!-- progress-metrics\n${Object.entries(
        claims,
      )
        .map(([key, value]) => `${key}: ${value}`)
        .join(
          '\n',
        )}\n-->\n\n| Wave 0 | IN PROGRESS | ${claims.wave_0_done} / ${metrics.waves[0].total} DONE |\n`;
    const truthful = {
      main_sha: metrics.main.sha,
      catalog_total: String(metrics.catalogTotal),
      wave_totals: Object.entries(metrics.waves)
        .map(([wave, bucket]) => `${wave}=${bucket.total}`)
        .join(','),
      wave_0_done: String(metrics.waves[0].done),
      total_done: String(metrics.totals.done),
      done: list(metrics.done),
      in_progress: list(metrics.inProgress),
      awaiting_merge: list(metrics.awaitingMerge),
      blocked: list(metrics.blocked),
      next: metrics.next ?? 'none',
      last_completed: metrics.lastCompleted ?? 'none',
    };
    assert.deepEqual(checkReport(report(truthful), metrics), []);

    // Overstate by one: claim the next unstarted requirement as merged DONE and last completed.
    const unearned = metrics.next ?? 'FIX-NONE-000';
    assert.ok(!metrics.done.includes(unearned));
    const inWave0 =
      metrics.requirements.find((requirement) => requirement.id === unearned)?.wave === 0;
    const forged = report({
      ...truthful,
      wave_0_done: String(metrics.waves[0].done + (inWave0 ? 1 : 0)),
      total_done: String(metrics.totals.done + 1),
      done: list([...metrics.done, unearned]),
      next: 'none',
      last_completed: unearned,
    });
    const codes = checkReport(forged, metrics).map((failure) => failure.code);
    assert.ok(codes.includes('PROGRESS_FALSE_DONE'));
    assert.ok(codes.includes('PROGRESS_DONE_MISMATCH'));
    assert.ok(codes.includes('PROGRESS_COUNT_MISMATCH'));
    assert.ok(codes.includes('PROGRESS_NEXT_MISMATCH'));
    assert.equal(parseReportClaims(forged).last_completed, unearned);
  });
});
