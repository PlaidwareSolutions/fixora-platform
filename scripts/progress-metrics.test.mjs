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
  CATALOG_PATH,
  LIFECYCLE,
  checkReport,
  classify,
  compute,
  dashboardStatus,
  dependencyMet,
  evaluate,
  implementationCommits,
  isBareDone,
  isMainRun,
  mergedWithoutClosure,
  notImplementationCommits,
  parseAdrStatus,
  parseCatalog,
  parseNotImplementation,
  parseReportClaims,
  parseRequirementStatus,
  parseRollbacks,
  REPORT_PATH,
  ledgerRows,
  parseSequence,
  pullRequestOf,
  rolledBackCommits,
  selectCurrentWave,
  selectNext,
  sequencePath,
} from './progress-metrics.mjs';
import { sync } from './reconcile.mjs';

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
    // The catalog's own spelling uses a space; the parser normalises it (seen live on
    // FIX-FUL-002's Part A merge, where `IN PROGRESS` parsed as `IN` and falsely flagged
    // MERGED_COMMIT_WITHOUT_DONE_STATUS on a green main).
    assert.equal(parseRequirementStatus('**Status:** IN PROGRESS  \n**Wave:** 4'), 'IN_PROGRESS');
    assert.equal(
      parseRequirementStatus('**Status:** IN PROGRESS (Part A merged; Part B pending)'),
      'IN_PROGRESS',
    );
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

  test('parseSequence reads the Wave 1 table, ADR dependencies included', () => {
    // The Wave 1 sequence (PR #146) has the same four columns as Wave 0 and adds ADR-NNNN
    // dependencies; the Parallel Lanes table below it is not a sequence row.
    const rows = parseSequence(
      [
        '| Seq | Requirement | Title | Dependencies |',
        '|---:|---|---|---|',
        '| 01 | `FIX-ID-001` | Customer & Identity: schema | FIX-PLAT-004, FIX-API-001, ADR-0012 |',
        '| 02 | `FIX-DATA-007` | Retention registry | FIX-DATA-002, FIX-ID-001, ADR-0012 |',
        '',
        '| Lane | Requirements, in order | Owner |',
        '|---|---|---|',
        '| P - Platform | FIX-DATA-007 | data |',
      ].join('\n'),
    );
    assert.deepEqual(rows, [
      {
        sequence: 1,
        id: 'FIX-ID-001',
        title: 'Customer & Identity: schema',
        deps: ['FIX-PLAT-004', 'FIX-API-001', 'ADR-0012'],
      },
      {
        sequence: 2,
        id: 'FIX-DATA-007',
        title: 'Retention registry',
        deps: ['FIX-DATA-002', 'FIX-ID-001', 'ADR-0012'],
      },
    ]);
    assert.equal(sequencePath(1), 'docs/execution/wave-1/execution-sequence.md');
  });

  test('parseSequence and dependencyMet accept a requirement ID with a letter suffix', () => {
    const rows = parseSequence('| 17 | `FIX-EVT-003B` | Lost-job redispatch | FIX-EVT-003 |');
    assert.deepEqual(
      rows.map((row) => row.id),
      ['FIX-EVT-003B'],
    );
    assert.equal(dependencyMet('FIX-EVT-003B', new Set(['FIX-EVT-003B']), new Set()), true);
    assert.equal(dependencyMet('FIX-EVT-003B', new Set(['FIX-EVT-003']), new Set()), false);
  });

  test('parseAdrStatus reads the leading status word, case-insensitively', () => {
    assert.equal(parseAdrStatus('# ADR-0010\n\n**Status:** Accepted\n'), 'accepted');
    assert.equal(parseAdrStatus('**Status:** Proposed (founder review, PR #147)'), 'proposed');
    assert.equal(parseAdrStatus('**Status:** ACCEPTED'), 'accepted');
    assert.equal(parseAdrStatus('no status'), null);
  });
});

describe('next-requirement selection', () => {
  const done = new Set(['FIX-A-001']);
  const accepted = new Set(['ADR-0011']);
  const notStarted = () => LIFECYCLE.NOT_STARTED;

  test('a FIX dependency is met when DONE, an ADR only when accepted, anything else never', () => {
    assert.equal(dependencyMet('FIX-A-001', done, accepted), true);
    assert.equal(dependencyMet('FIX-A-002', done, accepted), false);
    assert.equal(dependencyMet('ADR-0011', done, accepted), true);
    assert.equal(dependencyMet('ADR-0010', done, accepted), false, 'a Proposed ADR is unmet');
    assert.equal(dependencyMet('Identity provider founder round', done, accepted), false);
  });

  test('next is the first eligible row in sequence order; none when no row is eligible', () => {
    const rows = [
      { sequence: 2, id: 'FIX-B-002', title: '', deps: ['FIX-A-001', 'ADR-0011'] },
      { sequence: 1, id: 'FIX-B-001', title: '', deps: ['FIX-A-001', 'ADR-0010'] },
      { sequence: 3, id: 'FIX-B-003', title: '', deps: [] },
    ];
    assert.equal(selectNext(rows, notStarted, done, accepted), 'FIX-B-002');
    assert.equal(selectNext(rows, notStarted, done, new Set(['ADR-0010'])), 'FIX-B-001');
    // A row already in progress is never next (the Wave 0 rule is unchanged).
    const lifecycle = (id) => (id === 'FIX-B-002' ? LIFECYCLE.IN_PROGRESS : LIFECYCLE.NOT_STARTED);
    assert.equal(selectNext(rows, lifecycle, done, accepted), 'FIX-B-003');
    assert.equal(selectNext(rows.slice(0, 2), notStarted, new Set(), accepted), null);
    assert.equal(selectNext([], notStarted, done, accepted), null);
  });

  test('the current wave is the lowest sequenced wave with a requirement not DONE', () => {
    const catalog = [
      { id: 'FIX-A-001', wave: 0 },
      { id: 'FIX-B-001', wave: 1 },
      { id: 'FIX-C-001', wave: 2 },
    ];
    const wave0 = { wave: 0, rows: [{ sequence: 1, id: 'FIX-A-001', deps: [] }] };
    const wave1 = { wave: 1, rows: [{ sequence: 1, id: 'FIX-B-001', deps: [] }] };
    // Wave 0 complete, no Wave 1 sequence: no current wave.
    assert.equal(selectCurrentWave([wave0], catalog, done), null);
    // Wave 0 complete, Wave 1 sequenced: Wave 1, whatever order the sequences are listed in.
    assert.equal(selectCurrentWave([wave1, wave0], catalog, done), 1);
    // Wave 0 not complete: Wave 0 stays current even when Wave 1 is sequenced.
    assert.equal(selectCurrentWave([wave0, wave1], catalog, new Set()), 0);
    // A wave with catalog rows but no sequence is never current.
    assert.equal(selectCurrentWave([wave0], catalog, new Set(['FIX-A-001'])), null);
  });
});

describe('lifecycle classification', () => {
  const commit = [{ sha: 'abc', subject: 'FIX-X-001 do it' }];
  test('DONE needs a DONE status in the checked tree and a reachable implementation commit', () => {
    assert.equal(classify({ status: 'DONE', mergedCommits: commit }), LIFECYCLE.DONE);
    assert.equal(classify({ status: 'DONE', mergedCommits: [] }), LIFECYCLE.AWAITING_MERGE);
    assert.equal(classify({ status: 'READY', mergedCommits: commit }), LIFECYCLE.NOT_STARTED);
    assert.equal(classify({ status: null, mergedCommits: [] }), LIFECYCLE.NOT_STARTED);
  });
  test('IN_PROGRESS, BLOCKED and READY map as expected', () => {
    assert.equal(classify({ status: 'IN_PROGRESS', mergedCommits: [] }), LIFECYCLE.IN_PROGRESS);
    assert.equal(classify({ status: 'BLOCKED', mergedCommits: commit }), LIFECYCLE.BLOCKED);
    assert.equal(classify({ status: 'READY', mergedCommits: [] }), LIFECYCLE.NOT_STARTED);
  });
  test('dashboard collapses the lifecycle to four statuses', () => {
    assert.equal(dashboardStatus(LIFECYCLE.AWAITING_MERGE), 'IN PROGRESS');
    assert.equal(dashboardStatus(LIFECYCLE.IN_PROGRESS), 'IN PROGRESS');
    assert.equal(dashboardStatus(LIFECYCLE.NOT_STARTED), 'NOT STARTED');
    assert.equal(dashboardStatus(LIFECYCLE.DONE), 'DONE');
  });
  test('a bare DONE status and the pull request of a merge subject', () => {
    assert.equal(isBareDone('# X\n\n**Status:** DONE  \n**Wave:** 1'), true);
    assert.equal(isBareDone('**Status:** DONE (Part 1 merged; Part 2 pending)'), false);
    assert.equal(isBareDone('**Status:** IN PROGRESS'), false);
    assert.equal(isBareDone('no status'), false);
    assert.equal(pullRequestOf('Merge pull request #497 from org/req/FIX-PLAT-009'), 497);
    assert.equal(pullRequestOf('FIX-A-001: squash title (#12)'), 12);
    assert.equal(pullRequestOf('Merge origin/main into req/FIX-A-001'), null);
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

describe('a commit declared as not implementation', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'fixora-pm-notimpl-'));
  after(() => rmSync(tmp, { recursive: true, force: true }));
  const commit = (file, message) => {
    mkdirSync(dirname(join(tmp, file)), { recursive: true });
    writeFileSync(join(tmp, file), message);
    gitIn(tmp, 'add', '-A');
    gitIn(tmp, 'commit', '-q', '-m', message);
    return gitIn(tmp, 'rev-parse', 'HEAD').trim();
  };

  test('excludes a documents-only commit, and refuses to hide code or a commit off main', () => {
    gitIn(tmp, 'init', '-q', '-b', 'main');
    const note = commit('docs/requirements/FIX-A-001.md', 'FIX-A-001 requirement: a note');
    const code = commit('src/a.ts', 'FIX-A-002 implement');
    gitIn(tmp, 'checkout', '-q', '-b', 'side');
    const side = commit('docs/side.md', 'FIX-A-003 note');
    gitIn(tmp, 'checkout', '-q', 'main');

    const result = notImplementationCommits(tmp, 'main', [note, code, side]);
    assert.deepEqual([...result.excluded], [note]);
    assert.deepEqual(
      result.invalid.map((item) => item.sha),
      [code, side],
    );
    assert.deepEqual(implementationCommits(tmp, 'main', 'FIX-A-001', result.excluded), []);
    assert.equal(implementationCommits(tmp, 'main', 'FIX-A-002', result.excluded).length, 1);

    assert.deepEqual(parseNotImplementation('none'), []);
    assert.deepEqual(parseNotImplementation(undefined), []);
    assert.deepEqual(parseNotImplementation(`${note}, ${code}`), [note, code]);
    assert.throws(() => parseNotImplementation('abc1234'), /invalid not_implementation entry/);
  });
});

describe('compute reads the plan from the working tree and the evidence from main', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'fixora-pm-plan-'));
  after(() => rmSync(tmp, { recursive: true, force: true }));
  const put = (file, text) => {
    mkdirSync(dirname(join(tmp, file)), { recursive: true });
    writeFileSync(join(tmp, file), text);
  };
  const commitAll = (message) => {
    gitIn(tmp, 'add', '-A');
    gitIn(tmp, 'commit', '-q', '-m', message);
  };
  const catalogRow = (id, wave) => `- id: ${id}\n  title: ${id} title\n  wave: ${wave}\n`;
  const requirement = (id, status) => `# ${id}\n\n**Status:** ${status}\n**Wave:** x\n`;
  const sequence = (rows) =>
    [
      '| Seq | Requirement | Title | Dependencies |',
      '|---:|---|---|---|',
      ...rows.map(([seq, id, deps]) => `| ${seq} | \`${id}\` | ${id} title | ${deps} |`),
      '',
    ].join('\n');
  const adr = (status) => `# ADR-0010 Policy engine\n\n**Status:** ${status}\n`;

  test('Wave 0 complete and no Wave 1 folder: no current wave, next is none', () => {
    gitIn(tmp, 'init', '-q', '-b', 'main');
    put(
      'docs/06-build/master-requirements-catalog.yaml',
      `requirements:\n${catalogRow('FIX-A-001', 0)}${catalogRow('FIX-B-001', 1)}`,
    );
    put('docs/requirements/wave-0/FIX-A-001.md', requirement('FIX-A-001', 'DONE'));
    put('docs/execution/wave-0/execution-sequence.md', sequence([['01', 'FIX-A-001', '-']]));
    put('docs/implementation/FIX-A-001-plan.md', '# FIX-A-001 plan\n');
    put('src/platform.ts', 'export {};\n');
    commitAll('FIX-A-001 implement the platform');
    const metrics = compute(tmp, { rollbacks: [] });
    assert.deepEqual(metrics.discrepancies, []);
    assert.deepEqual(metrics.done, ['FIX-A-001']);
    assert.equal(metrics.catalogTotal, 2);
    assert.equal(metrics.currentWave, null);
    assert.equal(metrics.next, null);
  });

  test('a catalog row added in the tree with its requirement file is counted, not NOT_IN_CATALOG', () => {
    // The tree (an uncommitted pull request) adds FIX-B-002 to the catalog with its file and the
    // Wave 1 sequence; main has neither.
    put(
      'docs/06-build/master-requirements-catalog.yaml',
      `requirements:\n${catalogRow('FIX-A-001', 0)}${catalogRow('FIX-B-001', 1)}${catalogRow('FIX-B-002', 1)}`,
    );
    put('docs/requirements/wave-1/FIX-B-001.md', requirement('FIX-B-001', 'READY'));
    put('docs/requirements/wave-1/FIX-B-002.md', requirement('FIX-B-002', 'READY'));
    put(
      'docs/execution/wave-1/execution-sequence.md',
      sequence([
        ['01', 'FIX-B-001', 'FIX-A-001, ADR-0010'],
        ['02', 'FIX-B-002', 'FIX-B-001'],
      ]),
    );
    const metrics = compute(tmp, { rollbacks: [] });
    assert.deepEqual(metrics.discrepancies, []);
    assert.equal(metrics.catalogTotal, 3);
    assert.equal(metrics.waves[1].total, 2);
    assert.equal(metrics.waves[1].notStarted, 2);
    assert.equal(metrics.currentWave, 1, 'Wave 0 is complete and Wave 1 is sequenced');
    assert.equal(metrics.next, null, 'ADR-0010 does not exist on main');
  });

  test('an ADR dependency is met only when the ADR is Accepted on main', () => {
    put('docs/adr/ADR-0010-policy-engine.md', adr('Proposed'));
    commitAll('Wave 1 plan and ADR-0010 proposed');
    assert.equal(compute(tmp, { rollbacks: [] }).next, null, 'Proposed is not met');
    // Accepted in the tree only (an unmerged acceptance) is not evidence.
    put('docs/adr/ADR-0010-policy-engine.md', adr('Accepted'));
    assert.equal(compute(tmp, { rollbacks: [] }).next, null, 'acceptance not on main');
    commitAll('ADR-0010 accepted');
    const metrics = compute(tmp, { rollbacks: [] });
    assert.deepEqual(metrics.acceptedAdrs, ['ADR-0010']);
    assert.equal(metrics.next, 'FIX-B-001');
    // Two files with one number are ambiguous: not accepted.
    put('docs/adr/ADR-0010-duplicate.md', adr('Accepted'));
    commitAll('duplicate ADR number');
    assert.equal(compute(tmp, { rollbacks: [] }).next, null);
    gitIn(tmp, 'rm', '-q', 'docs/adr/ADR-0010-duplicate.md');
    commitAll('remove duplicate');
  });

  test('Wave 0 stays current while it has a requirement not DONE', () => {
    put('docs/requirements/wave-0/FIX-A-001.md', requirement('FIX-A-001', 'IN_PROGRESS'));
    commitAll('FIX-A-001 reopened');
    const metrics = compute(tmp, { rollbacks: [] });
    assert.equal(metrics.currentWave, 0);
    assert.equal(metrics.next, null, 'FIX-A-001 is in progress, so it is not next');
    put('docs/requirements/wave-0/FIX-A-001.md', requirement('FIX-A-001', 'DONE'));
    put('src/platform.ts', 'export const reopened = true;\n');
    commitAll('FIX-A-001 closed again');
    assert.equal(compute(tmp, { rollbacks: [] }).currentWave, 1);
  });

  test('evidence stays on main: tree DONE is awaiting merge, a moved file keeps its evidence, a deleted DONE file is flagged', () => {
    put('docs/requirements/wave-1/FIX-B-001.md', requirement('FIX-B-001', 'DONE'));
    let metrics = compute(tmp, { rollbacks: [] });
    assert.deepEqual(metrics.awaitingMerge, ['FIX-B-001']);
    assert.ok(!metrics.done.includes('FIX-B-001'));
    put('docs/requirements/wave-1/FIX-B-001.md', requirement('FIX-B-001', 'READY'));

    // Moving FIX-A-001 to another wave folder in the tree keeps its DONE evidence from main.
    gitIn(
      tmp,
      'mv',
      'docs/requirements/wave-0/FIX-A-001.md',
      'docs/requirements/wave-1/FIX-A-001.md',
    );
    metrics = compute(tmp, { rollbacks: [] });
    assert.deepEqual(metrics.done, ['FIX-A-001']);
    assert.deepEqual(metrics.discrepancies, []);

    // Deleting it from the tree cannot make merged evidence disappear silently.
    rmSync(join(tmp, 'docs/requirements/wave-1/FIX-A-001.md'));
    metrics = compute(tmp, { rollbacks: [] });
    assert.deepEqual(
      metrics.discrepancies.map((item) => `${item.code} ${item.id}`),
      ['DONE_REQUIREMENT_FILE_MISSING FIX-A-001'],
    );

    // Two files for one ID in the tree are a discrepancy, not a double count.
    put('docs/requirements/wave-0/FIX-A-001.md', requirement('FIX-A-001', 'DONE'));
    put('docs/requirements/wave-1/FIX-A-001.md', requirement('FIX-A-001', 'DONE'));
    metrics = compute(tmp, { rollbacks: [] });
    assert.deepEqual(
      metrics.discrepancies.map((item) => item.code),
      ['DUPLICATE_REQUIREMENT_FILE'],
    );
  });
});

describe('a requirement file deleted in the tree is still checked against main', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'fixora-pm-deleted-'));
  after(() => rmSync(tmp, { recursive: true, force: true }));
  const put = (file, text) => {
    mkdirSync(dirname(join(tmp, file)), { recursive: true });
    writeFileSync(join(tmp, file), text);
  };
  const commitAll = (message) => {
    gitIn(tmp, 'add', '-A');
    gitIn(tmp, 'commit', '-q', '-m', message);
  };
  const catalogRow = (id) => `- id: ${id}\n  title: ${id} title\n  wave: 0\n`;
  const requirement = (id, status) => `# ${id}\n\n**Status:** ${status}\n`;
  const ids = ['FIX-A-001', 'FIX-A-002', 'FIX-A-003', 'FIX-A-004'];
  const catalog = (list) =>
    put(
      'docs/06-build/master-requirements-catalog.yaml',
      `requirements:\n${list.map(catalogRow).join('')}`,
    );
  const codes = (metrics) => metrics.discrepancies.map((item) => `${item.code} ${item.id}`).sort();

  test('merged-but-unclosed, BLOCKED and IN_PROGRESS on main survive a deletion; READY is a clean removal', () => {
    gitIn(tmp, 'init', '-q', '-b', 'main');
    catalog(ids);
    put('docs/requirements/wave-0/FIX-A-001.md', requirement('FIX-A-001', 'READY'));
    put('docs/requirements/wave-0/FIX-A-002.md', requirement('FIX-A-002', 'READY'));
    put('docs/requirements/wave-0/FIX-A-003.md', requirement('FIX-A-003', 'BLOCKED'));
    put('docs/requirements/wave-0/FIX-A-004.md', requirement('FIX-A-004', 'IN_PROGRESS'));
    put(
      'docs/execution/wave-0/execution-sequence.md',
      [
        '| Seq | Requirement | Title | Dependencies |',
        '|---:|---|---|---|',
        ...ids.map((id, index) => `| 0${index + 1} | \`${id}\` | ${id} title | - |`),
        '',
      ].join('\n'),
    );
    commitAll('plan');
    put('impl.txt', 'x');
    commitAll('FIX-A-002 impl');
    const baseline = compute(tmp, { rollbacks: [] });
    assert.deepEqual(codes(baseline), ['MERGED_COMMIT_WITHOUT_DONE_STATUS FIX-A-002']);
    assert.deepEqual(baseline.blocked, ['FIX-A-003']);
    assert.deepEqual(baseline.inProgress, ['FIX-A-004']);
    assert.equal(baseline.next, 'FIX-A-001');

    // The tree deletes every requirement file and keeps the catalog rows.
    for (const id of ids) rmSync(join(tmp, `docs/requirements/wave-0/${id}.md`));
    let metrics = compute(tmp, { rollbacks: [] });
    assert.deepEqual(codes(metrics), [
      'MERGED_COMMIT_WITHOUT_DONE_STATUS FIX-A-002',
      'REQUIREMENT_FILE_MISSING FIX-A-002',
      'REQUIREMENT_FILE_MISSING FIX-A-003',
      'REQUIREMENT_FILE_MISSING FIX-A-004',
    ]);
    assert.deepEqual(metrics.blocked, ['FIX-A-003']);
    assert.deepEqual(metrics.inProgress, ['FIX-A-004']);
    assert.equal(metrics.next, 'FIX-A-001', 'FIX-A-002 has merged code and is never next');

    // Removing the catalog rows as well changes nothing about the evidence.
    catalog([]);
    metrics = compute(tmp, { rollbacks: [] });
    assert.deepEqual(codes(metrics), [
      'MERGED_COMMIT_WITHOUT_DONE_STATUS FIX-A-002',
      'REQUIREMENT_FILE_MISSING FIX-A-002',
      'REQUIREMENT_FILE_MISSING FIX-A-003',
      'REQUIREMENT_FILE_MISSING FIX-A-004',
    ]);
    assert.deepEqual(metrics.blocked, ['FIX-A-003']);

    // Only a requirement READY on main with no implementation commit may be removed silently.
    catalog(['FIX-A-002', 'FIX-A-003', 'FIX-A-004']);
    for (const id of ids.slice(1))
      put(
        `docs/requirements/wave-0/${id}.md`,
        requirement(
          id,
          id === 'FIX-A-002' ? 'READY' : id === 'FIX-A-003' ? 'BLOCKED' : 'IN_PROGRESS',
        ),
      );
    metrics = compute(tmp, { rollbacks: [] });
    assert.deepEqual(codes(metrics), ['MERGED_COMMIT_WITHOUT_DONE_STATUS FIX-A-002']);
    assert.equal(metrics.catalogTotal, 3);
  });
});

describe('a pull request that completes its own requirement (owner decision 2026-11-29)', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'fixora-pm-completing-'));
  after(() => rmSync(tmp, { recursive: true, force: true }));
  const TODAY = new Date().toISOString().slice(0, 10);
  const put = (file, text) => {
    mkdirSync(dirname(join(tmp, file)), { recursive: true });
    writeFileSync(join(tmp, file), text);
  };
  const read = (file) => readFileSync(join(tmp, file), 'utf8');
  const git = (...args) => gitIn(tmp, ...args);
  const commitAll = (message) => {
    git('add', '-A');
    git('commit', '-q', '-m', message);
    return git('rev-parse', 'HEAD');
  };
  const REPORT = 'docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md';
  const requirementPath = (id) =>
    `docs/requirements/wave-${id.startsWith('FIX-B') ? 1 : 0}/${id}.md`;
  const setStatus = (id, status) =>
    put(requirementPath(id), `# ${id}\n\n**Status:** ${status}\n**Wave:** x\n`);
  const setLedger = (id, status, evidence) => {
    const text = read(REPORT).replace(
      new RegExp(`^\\| (\\d+) \\| ${id} \\| ([^|]*) \\| [^|]* \\| [^|]* \\|$`, 'm'),
      (_, seq, title) => `| ${seq} | ${id} | ${title.trim()} | ${status} | ${evidence} |`,
    );
    put(REPORT, text);
  };
  const failing = () => evaluate(tmp).failures.map((failure) => failure.code);
  const codes = (metrics) => metrics.discrepancies.map((item) => `${item.code} ${item.id}`).sort();
  let beforeA;

  test('setup: a consistent report on main', () => {
    git('init', '-q', '-b', 'main');
    put(
      'docs/06-build/master-requirements-catalog.yaml',
      [
        'requirements:',
        ...['FIX-A-001', 'FIX-A-002', 'FIX-B-001'].map(
          (id) => `- id: ${id}\n  title: ${id} title\n  wave: ${id.startsWith('FIX-B') ? 1 : 0}`,
        ),
        '',
      ].join('\n'),
    );
    for (const id of ['FIX-A-001', 'FIX-A-002', 'FIX-B-001']) {
      setStatus(id, 'READY');
      put(`docs/implementation/${id}-plan.md`, `# ${id} plan\n`);
    }
    put(
      'docs/execution/wave-0/execution-sequence.md',
      '| Seq | Requirement | Title | Dependencies |\n|---:|---|---|---|\n| 01 | `FIX-A-001` | one | - |\n| 02 | `FIX-A-002` | two | - |\n',
    );
    commitAll('init: plan without a report');
    const first = git('rev-parse', 'HEAD');
    put(
      REPORT,
      [
        '# Report',
        '',
        '| Report identity | |',
        '|---|---|',
        '| Last updated | 2026-11-01 |',
        `| As of \`main\` commit | \`${first}\` |`,
        '',
        '<!-- progress-metrics',
        `main_sha: ${first}`,
        ...[
          'catalog_total',
          'wave_totals',
          'wave_0_done',
          'total_done',
          'done',
          'in_progress',
          'awaiting_merge',
          'blocked',
          'next',
          'last_completed',
        ].map((key) => `${key}: none`),
        'rollbacks: none',
        'not_implementation: none',
        '-->',
        '',
        '## 3. Executive Development Dashboard',
        '',
        '| Area / Wave | Status | Progress | Current Focus | Next Milestone |',
        '|---|---|---|---|---|',
        '| Wave 0: Foundation | IN PROGRESS | 9 / 9 | a | b |',
        '| Wave 1: Identity | NOT STARTED | 9 / 9 | a | b |',
        '',
        '## 5. Full Development Roadmap',
        '',
        '| Wave | Scope | Requirements | Status | What |',
        '|---|---|---|---|---|',
        '| 0 | Foundation | 9 | IN PROGRESS, 9 / 9 | base |',
        '| 1 | Identity | 9 | NOT STARTED, 9 / 9 | accounts |',
        '',
        '## 6. Current Wave Detail',
        '',
        '| Seq | Requirement | Title | Status | Evidence |',
        '|---:|---|---|---|---|',
        '| 01 | FIX-A-001 | one | NOT STARTED | - |',
        '| 02 | FIX-A-002 | two | NOT STARTED | - |',
        '',
      ].join('\n'),
    );
    commitAll('plan');
    // A placeholder SHA is never a valid base.
    const zeros = '0'.repeat(40);
    const placeholder = read(REPORT).split(first).join(zeros);
    assert.ok(
      checkReport(placeholder, compute(tmp)).some((f) => f.code === 'PROGRESS_BASE_INVALID'),
    );
    sync(tmp, { today: TODAY });
    assert.match(read(REPORT), /\| Wave 0: Foundation \| NOT STARTED \| 0 \/ 2 \|/);
    assert.match(read(REPORT), /\| 1 \| Identity \| 1 \| NOT STARTED, 0 \/ 1 \|/);
    beforeA = commitAll('docs: report synchronised');
    assert.deepEqual(failing(), []);
  });

  test('the completing branch is DONE in its own tree, and the merge needs no reconciliation', () => {
    git('checkout', '-q', '-b', 'feat-a');
    put('src/a.ts', 'export const a = 1;\n');
    commitAll('FIX-A-001 implement');
    // Implementation without the status: the branch itself fails, before any merge.
    assert.deepEqual(codes(compute(tmp)), ['MERGED_COMMIT_WITHOUT_DONE_STATUS FIX-A-001']);
    setStatus('FIX-A-001', 'DONE');
    setLedger('FIX-A-001', 'DONE', `completed by pull request #11 on ${TODAY}`);
    // Status flipped, report not synced: the check names exactly what to run.
    assert.ok(failing().includes('PROGRESS_DONE_MISMATCH'));
    sync(tmp, { today: TODAY });
    commitAll('FIX-A-001: DONE in the completing pull request');
    let metrics = compute(tmp);
    assert.deepEqual(metrics.done, ['FIX-A-001']);
    assert.equal(metrics.lastCompleted, 'FIX-A-001');
    assert.equal(metrics.completions['FIX-A-001'].pending, true, 'no merge commit exists yet');
    assert.equal(metrics.completions['FIX-A-001'].sha, null, 'and none is invented');
    assert.deepEqual(failing(), []);
    const branchReport = read(REPORT);

    git('checkout', '-q', 'main');
    git('merge', '-q', '--no-ff', '-m', 'Merge pull request #11 from org/feat-a', 'feat-a');
    assert.equal(read(REPORT), branchReport, 'the merge carries the report unchanged');
    metrics = compute(tmp);
    assert.equal(metrics.onMain, true);
    assert.deepEqual(failing(), [], 'main is consistent at the merge: no reconciliation step');
    assert.equal(metrics.completions['FIX-A-001'].pullRequest, 11);
    assert.equal(metrics.completions['FIX-A-001'].sha, git('rev-parse', 'HEAD'));
    assert.match(metrics.completions['FIX-A-001'].date, /^\d{4}-\d{2}-\d{2}$/);
  });

  test('a pull request that changes no status passes after a completing merge, untouched', () => {
    git('checkout', '-q', '-b', 'feat-unrelated');
    put('src/unrelated.ts', 'export {};\n');
    commitAll('chore: unrelated code');
    assert.deepEqual(failing(), []);
    git('checkout', '-q', 'main');
  });

  test('two completing pull requests in a row: the second conflicts, --sync resolves it', () => {
    git('checkout', '-q', '-b', 'feat-b', beforeA);
    put('src/b.ts', 'export const b = 2;\n');
    commitAll('FIX-A-002 implement');
    setStatus('FIX-A-002', 'DONE');
    setLedger('FIX-A-002', 'DONE', `completed by pull request #12 on ${TODAY}`);
    sync(tmp, { today: TODAY });
    commitAll('FIX-A-002: DONE in the completing pull request');
    assert.deepEqual(failing(), [], 'consistent with its own base');
    // Main moved: the report conflicts, so the stale block cannot merge silently.
    assert.throws(() => git('merge', '-q', '--no-edit', 'main'));
    assert.match(read(REPORT), /^<<<<<<< /m);
    sync(tmp, { today: TODAY });
    const text = read(REPORT);
    assert.doesNotMatch(text, /^(<{7}|={7}|>{7})/m);
    assert.match(text, /^done: FIX-A-001,FIX-A-002$/m);
    assert.match(text, /^total_done: 2$/m);
    assert.match(text, /\| 01 \| FIX-A-001 \| one \| DONE \| completed by pull request #11 on /);
    assert.match(text, /\| 02 \| FIX-A-002 \| two \| DONE \| completed by pull request #12 on /);
    commitAll('Merge main into feat-b; report resynchronised');
    assert.deepEqual(failing(), []);
    assert.equal(compute(tmp).lastCompleted, 'FIX-A-002');
    git('checkout', '-q', 'main');
    git('merge', '-q', '--no-ff', '-m', 'Merge pull request #12 from org/feat-b', 'feat-b');
    assert.deepEqual(failing(), []);
    const metrics = compute(tmp);
    assert.equal(metrics.lastCompleted, 'FIX-A-002');
    assert.equal(metrics.completions['FIX-A-002'].pullRequest, 12);
    assert.equal(metrics.completions['FIX-A-001'].pullRequest, 11);
  });

  test('drift on main fails main, is inherited by other branches, and --sync repairs it', () => {
    put(
      REPORT,
      read(REPORT).replace(
        '| Wave 1: Identity | NOT STARTED | 0 / 1 |',
        '| Wave 1: Identity | NOT STARTED | 1 / 1 |',
      ),
    );
    const drift = commitAll('docs: a hand edit of a count');
    assert.deepEqual(failing(), ['PROGRESS_COUNT_MISMATCH'], 'main fails on its own drift');
    git('checkout', '-q', '-b', 'feat-c');
    put('src/c.ts', 'export {};\n');
    commitAll('chore: more unrelated code');
    let result = evaluate(tmp);
    assert.deepEqual(result.failures, [], "not this branch's finding");
    assert.deepEqual(
      result.inherited.map((finding) => finding.code),
      ['PROGRESS_COUNT_MISMATCH'],
    );
    // A fresh finding of its own still fails the branch.
    setStatus('FIX-B-001', 'IN_PROGRESS');
    assert.deepEqual(failing(), ['PROGRESS_STATUS_MISMATCH', 'PROGRESS_WAVE_STATUS_CONTRADICTION']);
    sync(tmp, { today: TODAY });
    result = evaluate(tmp);
    assert.deepEqual(result.failures, []);
    assert.deepEqual(result.inherited, [], "the sync repaired main's drift too");
    setStatus('FIX-B-001', 'READY');
    sync(tmp, { today: TODAY });
    git('checkout', '-q', '--', '.');
    git('checkout', '-q', 'main');
    git('reset', '-q', '--hard', `${drift}^`);
    assert.deepEqual(failing(), []);
  });

  test('what still refuses a false DONE on a branch', () => {
    git('checkout', '-q', '-b', 'feat-guards');
    setStatus('FIX-B-001', 'DONE');
    assert.deepEqual(codes(compute(tmp)), ['DONE_WITHOUT_REACHABLE_COMMIT FIX-B-001']);
    commitAll('FIX-B-001 a note that touches only documents');
    assert.deepEqual(codes(compute(tmp)), ['DONE_WITHOUT_CODE_COMMIT FIX-B-001']);
    put('src/b1.ts', 'export {};\n');
    commitAll('FIX-B-001 implement');
    assert.deepEqual(codes(compute(tmp)), []);
    setStatus('FIX-B-001', 'DONE (Part 1 merged; Part 2 pending)');
    assert.deepEqual(codes(compute(tmp)), ['DONE_STATUS_QUALIFIED FIX-B-001']);
    setStatus('FIX-B-001', 'DONE');
    rmSync(join(tmp, 'docs/implementation/FIX-B-001-plan.md'));
    assert.deepEqual(codes(compute(tmp)), ['DONE_WITHOUT_PLAN_RECORD FIX-B-001']);
    git('checkout', '-q', '--', '.');
    // Historic DONE rows are not re-judged: on main FIX-A-001's DONE is not "this change".
    assert.ok(!compute(tmp).requirements.find((r) => r.id === 'FIX-A-001').completedHere);
    git('checkout', '-q', 'main');
    git('branch', '-q', '-D', 'feat-guards');
    // A closed, unmerged pull request leaves nothing on main.
    assert.equal(compute(tmp).requirements.find((r) => r.id === 'FIX-B-001').status, 'READY');
  });

  test('the report-level rules: base, As-of row, visible counts and the ledger pull request', () => {
    const text = read(REPORT);
    const metrics = compute(tmp);
    assert.deepEqual(checkReport(text, metrics), []);
    git('checkout', '-q', '-b', 'side');
    put('side.txt', 'x');
    const side = commitAll('side commit never merged');
    git('checkout', '-q', 'main');
    const swap = (from, to) => text.split(from).join(to);
    const base = parseReportClaims(text).main_sha;
    const only = (report) => checkReport(report, metrics).map((failure) => failure.code);
    assert.deepEqual(only(swap(base, side)), ['PROGRESS_BASE_INVALID']);
    assert.deepEqual(
      only(
        text.replace(
          `| As of \`main\` commit | \`${base}\` |`,
          `| As of \`main\` commit | \`${beforeA}\` |`,
        ),
      ),
      ['PROGRESS_AS_OF_MISMATCH'],
    );
    assert.deepEqual(
      only(
        text
          .replace('| 0 | Foundation | 2 | DONE, 2 / 2 |', '| 0 | Foundation | 2 | DONE, 1 / 2 |')
          .replace(
            '| 0 | Foundation | 2 | IN PROGRESS, 2 / 2 |',
            '| 0 | Foundation | 2 | IN PROGRESS, 1 / 2 |',
          ),
      ),
      ['PROGRESS_COUNT_MISMATCH'],
    );
    assert.deepEqual(
      only(text.replace('| Wave 0: Foundation | DONE |', '| Wave 0: Foundation | NOT STARTED |')),
      ['PROGRESS_WAVE_STATUS_CONTRADICTION'],
    );
    assert.deepEqual(
      only(text.replace(/^(\| Last updated .*)$/m, '$1\n| Prepared on | a branch at 1 of 9 |')),
      ['PROGRESS_PREPARED_ON_STALE'],
    );
    assert.deepEqual(
      only(text.replace('completed by pull request #12 on', 'completed by pull request #13 on')),
      ['PROGRESS_COMPLETION_PR_MISMATCH'],
    );
  });

  const addRequirement = (id, title) => {
    put(
      'docs/06-build/master-requirements-catalog.yaml',
      `${read('docs/06-build/master-requirements-catalog.yaml')}- id: ${id}\n  title: ${id} title\n  wave: 1\n`,
    );
    setStatus(id, 'READY');
    put(`docs/implementation/${id}-plan.md`, `# ${id} plan\n`);
    put(
      REPORT,
      read(REPORT).replace(
        /(\| 02 \| FIX-A-002 \|[^\n]*\n)/,
        `$1| ${id.slice(-2)} | ${id} | ${title} | NOT STARTED | - |\n`,
      ),
    );
  };

  test('a batch: two requirements made DONE on a batch branch merge as one pull request', () => {
    addRequirement('FIX-B-002', 'b two');
    put(REPORT, read(REPORT).replace('| 02 | FIX-A-002 |', '| 02 | FIX-A-002 |'));
    put(
      REPORT,
      read(REPORT).replace(
        /(\| 02 \| FIX-A-002 \|[^\n]*\n)/,
        '$1| 01 | FIX-B-001 | b one | NOT STARTED | - |\n',
      ),
    );
    sync(tmp, { today: TODAY });
    commitAll('docs: FIX-B-002 planned');
    assert.deepEqual(failing(), []);
    const start = git('rev-parse', 'HEAD');
    for (const [id, own] of [
      ['FIX-B-001', 21],
      ['FIX-B-002', 22],
    ]) {
      git('checkout', '-q', '-b', `req-${id}`, start);
      put(`src/${id}.ts`, 'export {};\n');
      commitAll(`${id} implement`);
      setStatus(id, 'DONE');
      setLedger(id, 'DONE', `completed by pull request #${own} on ${TODAY}`);
      sync(tmp, { today: TODAY });
      commitAll(`${id}: DONE in its own pull request`);
      assert.deepEqual(failing(), []);
    }
    git('checkout', '-q', '-b', 'batch', start);
    git('merge', '-q', '--no-ff', '-m', 'Merge pull request #21 into batch', 'req-FIX-B-001');
    assert.throws(() =>
      git('merge', '-q', '--no-ff', '-m', 'Merge pull request #22 into batch', 'req-FIX-B-002'),
    );
    // The batch assembler resolves and writes the batch pull request's number on both rows.
    sync(tmp, { today: TODAY, pr: 30 });
    commitAll('Batch: FIX-B-001 and FIX-B-002 (pull request #30)');
    let text = read(REPORT);
    assert.match(text, /\| FIX-B-001 \| b one \| DONE \| completed by pull request #30 on /);
    assert.match(text, /\| FIX-B-002 \| b two \| DONE \| completed by pull request #30 on /);
    assert.deepEqual(failing(), [], 'green on the batch branch');
    git('checkout', '-q', 'main');
    git('merge', '-q', '--no-ff', '-m', 'Merge pull request #30 from org/batch', 'batch');
    assert.deepEqual(failing(), [], 'green on main: the ledger names the pull request that merged');
    const metrics = compute(tmp);
    assert.equal(metrics.completions['FIX-B-001'].pullRequest, 30);
    assert.equal(metrics.completions['FIX-B-002'].pullRequest, 30);
    // the requirement's own number on the row would be the mismatch the rule refuses
    text = read(REPORT);
    assert.deepEqual(
      checkReport(
        text.replace('completed by pull request #30 on', 'completed by pull request #21 on'),
        metrics,
      ).map((f) => f.code),
      ['PROGRESS_COMPLETION_PR_MISMATCH'],
    );
  });

  test('--sync succeeds while main carries an inherited ledger finding; a later branch is not blocked', () => {
    const clean = git('rev-parse', 'HEAD');
    put(
      REPORT,
      read(REPORT).replace(
        '| FIX-B-001 | b one | DONE | completed by pull request #30 on',
        '| FIX-B-001 | b one | DONE | completed by pull request #31 on',
      ),
    );
    commitAll('docs: a wrong pull request number lands on main');
    assert.deepEqual(failing(), ['PROGRESS_COMPLETION_PR_MISMATCH'], 'main fails on it');
    git('checkout', '-q', '-b', 'feat-after-drift');
    addRequirement('FIX-B-003', 'b three');
    const lines = [];
    assert.doesNotThrow(() => sync(tmp, { today: TODAY, log: (line) => lines.push(line) }));
    assert.ok(lines.some((line) => line.includes('INHERITED PROGRESS_COMPLETION_PR_MISMATCH')));
    commitAll('docs: FIX-B-003 planned');
    const result = evaluate(tmp);
    assert.deepEqual(result.failures, []);
    assert.deepEqual(
      result.inherited.map((finding) => finding.code),
      ['PROGRESS_COMPLETION_PR_MISMATCH'],
    );
    git('checkout', '-q', 'main');
    git('reset', '-q', '--hard', clean);
    git('branch', '-q', '-D', 'feat-after-drift');
  });

  test("a later pull request cannot flip a multi-part requirement to DONE on Part 1's code alone", () => {
    addRequirement('FIX-B-003', 'b three');
    sync(tmp, { today: TODAY });
    commitAll('docs: FIX-B-003 planned');
    git('checkout', '-q', '-b', 'part-1');
    put('src/b3.ts', 'export {};\n');
    setStatus('FIX-B-003', 'IN_PROGRESS');
    sync(tmp, { today: TODAY });
    commitAll('FIX-B-003 Part 1');
    git('checkout', '-q', 'main');
    git('merge', '-q', '--no-ff', '-m', 'Merge pull request #40 from org/part-1', 'part-1');
    assert.deepEqual(failing(), []);
    git('checkout', '-q', '-b', 'flip');
    setStatus('FIX-B-003', 'DONE');
    commitAll('FIX-B-003: DONE (documents only)');
    assert.deepEqual(codes(compute(tmp)), ['DONE_WITHOUT_CODE_COMMIT FIX-B-003']);
    put('src/b3.ts', 'export const partTwo = 2;\n');
    commitAll('FIX-B-003 Part 2');
    assert.deepEqual(codes(compute(tmp)), []);
  });

  test('the ledger form of a requirement made DONE: present, dated, not in the future, not after the merge', () => {
    // still on the branch "flip": FIX-B-003 DONE with code, report not yet synced
    assert.ok(failing().includes('PROGRESS_LEDGER_EVIDENCE_MISSING'), 'no completed-by row yet');
    assert.throws(() => sync(tmp, { today: TODAY }), /PROGRESS_LEDGER_EVIDENCE_MISSING[\s\S]*--pr/);
    // The row is written three days before the merge: its date is the pull request's own date.
    const written = new Date(Date.now() - 3 * 86400000).toISOString().slice(0, 10);
    sync(tmp, { today: written, pr: 41 });
    assert.deepEqual(failing(), []);
    const text = read(REPORT);
    assert.ok(text.includes(`completed by pull request #41 on ${written}`));
    put(
      REPORT,
      text.replace(
        `completed by pull request #41 on ${written}`,
        'completed by pull request #41 on 2999-01-01',
      ),
    );
    assert.deepEqual(failing(), ['PROGRESS_LEDGER_DATE_INVALID']);
    put(
      REPORT,
      text.replace(
        `completed by pull request #41 on ${written}`,
        'completed by pull request #41 on 2026-02-30',
      ),
    );
    assert.deepEqual(failing(), ['PROGRESS_LEDGER_DATE_INVALID']);
    put(REPORT, text);
    commitAll('FIX-B-003: DONE in the completing pull request');
    git('checkout', '-q', 'main');
    git('merge', '-q', '--no-ff', '-m', 'Merge pull request #41 from org/flip', 'flip');
    // merged three days after the row's date: green on main
    assert.deepEqual(failing(), [], 'a merge days after the row was written is fine');
    // a row dated after the merge that set DONE is refused
    const metrics = compute(tmp);
    const earlier = new Date(Date.now() - 5 * 86400000).toISOString().slice(0, 10);
    const backdated = {
      ...metrics,
      completions: {
        ...metrics.completions,
        'FIX-B-003': { ...metrics.completions['FIX-B-003'], date: earlier },
      },
    };
    assert.deepEqual(
      checkReport(text, backdated).map((f) => f.code),
      ['PROGRESS_LEDGER_DATE_INVALID'],
    );
    assert.deepEqual(checkReport(text, metrics), []);
  });

  test('a cited sync point that is not a commit: the comparison point becomes the lower bound', () => {
    const clean = git('rev-parse', 'HEAD');
    const zeros = '0'.repeat(40);
    const cited = parseReportClaims(read(REPORT)).main_sha;
    put(REPORT, read(REPORT).split(cited).join(zeros));
    const broken = commitAll('docs: a placeholder sync point lands on main');
    assert.ok(failing().includes('PROGRESS_BASE_INVALID'), 'main fails on it');
    git('checkout', '-q', '-b', 'repair');
    // an older real commit is no lower bound now: refused
    put(REPORT, read(REPORT).split(zeros).join(cited));
    assert.ok(
      checkReport(read(REPORT), compute(tmp)).some((f) => f.code === 'PROGRESS_BASE_INVALID'),
    );
    // the repairing sync writes the comparison point itself, which passes
    put(REPORT, read(REPORT).split(cited).join(broken));
    assert.deepEqual(
      checkReport(read(REPORT), compute(tmp)).map((f) => f.code),
      [],
    );
    git('checkout', '-q', '--', '.');
    git('checkout', '-q', 'main');
    git('branch', '-q', '-D', 'repair');
    git('reset', '-q', '--hard', clean);
  });

  test('which run is main: the CI event for the checked-out repository, else a clean tracked tree', () => {
    const at = (env, extra = {}) =>
      isMainRun({ env, headIsMain: true, workingTree: true, mergeHead: null, root: tmp, ...extra });
    const ci = { GITHUB_ACTIONS: 'true', GITHUB_WORKSPACE: tmp };
    assert.equal(at({ ...ci, GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/heads/main' }), true);
    assert.equal(
      at({ ...ci, GITHUB_EVENT_NAME: 'pull_request', GITHUB_REF: 'refs/pull/9/merge' }),
      false,
    );
    assert.equal(at({ ...ci, GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/heads/other' }), false);
    // the event decides even when the tree has untracked or changed files
    put('untracked-by-a-test.log', 'x');
    assert.equal(at({ ...ci, GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/heads/main' }), true);
    // a scratch repository inside a CI job is judged locally, never by the job's event
    assert.equal(
      at({
        GITHUB_ACTIONS: 'true',
        GITHUB_WORKSPACE: '/elsewhere',
        GITHUB_EVENT_NAME: 'pull_request',
      }),
      true,
    );
    // locally: untracked files are ignored, a tracked change or a merge in progress is a change
    assert.equal(at({}), true);
    assert.equal(compute(tmp, { env: {} }).onMain, true);
    put(REPORT, `${read(REPORT)}\n`);
    assert.equal(at({}), false);
    assert.equal(compute(tmp, { env: {} }).onMain, false);
    git('checkout', '-q', '--', '.');
    assert.equal(at({}, { mergeHead: 'abc' }), false);
    assert.equal(at({}, { headIsMain: false }), false);
    rmSync(join(tmp, 'untracked-by-a-test.log'));
  });

  test('main_sha never moves back past the sync point of the comparison point', () => {
    const text = read(REPORT);
    const metrics = compute(tmp);
    const cited = parseReportClaims(text).main_sha;
    assert.notEqual(cited, beforeA);
    const older = text.split(cited).join(beforeA);
    assert.ok(
      checkReport(older, metrics)
        .map((f) => f.code)
        .includes('PROGRESS_BASE_INVALID'),
    );
  });
});

describe('real repository evidence', () => {
  const metrics = compute(repoRoot);

  test('catalog totals agree with the catalog in the tree; Wave 0 has 41', () => {
    // Asserted against the parsed catalog, not literals, so this holds before and after a pull
    // request that changes the catalog (PR #146 adds FIX-HOME-006 and FIX-DATA-007).
    const catalog = parseCatalog(readFileSync(join(repoRoot, CATALOG_PATH), 'utf8'));
    const expected = {};
    for (const entry of catalog) expected[entry.wave] = (expected[entry.wave] ?? 0) + 1;
    assert.ok(catalog.length > 0);
    assert.equal(metrics.catalogTotal, catalog.length);
    assert.equal(metrics.waves[0].total, 41, 'Wave 0 is complete and fixed at 41');
    assert.deepEqual(
      Object.fromEntries(
        Object.entries(metrics.waves).map(([wave, bucket]) => [wave, bucket.total]),
      ),
      expected,
    );
    assert.equal(new Set(catalog.map((entry) => entry.id)).size, catalog.length, 'unique IDs');
  });

  test('DONE is exactly: DONE status on main plus a reachable implementation commit', () => {
    // State-independent (post-FIX-REPO-002 reconciliation): the earlier literal "FIX-REPO-002 is
    // not DONE" described the repository before pull request #5 merged and became false the moment
    // it did. The durable rule is the two-part evidence test of Operating Manual section 24,
    // applied to every requirement in whatever state the repository is in.
    const byId = new Map(metrics.requirements.map((requirement) => [requirement.id, requirement]));
    for (const requirement of metrics.requirements) {
      const merged = requirement.status === 'DONE' && requirement.mergedCommits.length > 0;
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
    // Since 2026-11-29 the evidence is the checked commit's own; the run on main enforces every
    // discrepancy, and on a branch one that main's own state also has is inherited, not failed
    // (the "committed report" test below asserts the full check).
    if (metrics.onMain)
      assert.deepEqual(
        metrics.discrepancies,
        [],
        'main must carry no DONE/commit evidence mismatch',
      );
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
    // Since Wave 1 the sequence is the current wave's, and an ADR dependency counts only when
    // that ADR is accepted on main.
    const byId = new Map(metrics.requirements.map((requirement) => [requirement.id, requirement]));
    const lifecycleOf = (id) => byId.get(id)?.lifecycle ?? LIFECYCLE.NOT_STARTED;
    if (metrics.currentWave === null) {
      assert.equal(metrics.next, null);
      return;
    }
    const sequence = parseSequence(
      readFileSync(join(repoRoot, sequencePath(metrics.currentWave)), 'utf8'),
    );
    const candidates = sequence.filter(
      (row) =>
        lifecycleOf(row.id) === LIFECYCLE.NOT_STARTED &&
        row.deps.every((dep) =>
          dep.startsWith('ADR-') ? metrics.acceptedAdrs.includes(dep) : metrics.done.includes(dep),
        ),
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
    // A requirement this tree makes DONE (a completing pull request, owner decision 2026-11-29)
    // needs its ledger row in any report; carry the committed report's rows for exactly those, so
    // the truthful control holds on a completing branch as well as on main.
    const committed = readFileSync(join(repoRoot, REPORT_PATH), 'utf8').split('\n');
    const completing = new Set(
      metrics.requirements.filter((r) => r.completedHere).map((r) => r.id),
    );
    const ledger = ledgerRows(committed.join('\n'))
      .filter((row) => completing.has(row.id))
      .map((row) => committed[row.index]);
    const report = (claims) =>
      `# Report\n\n| As of \`main\` commit | \`${claims.main_sha}\` |\n\n<!-- progress-metrics\n${Object.entries(
        claims,
      )
        .map(([key, value]) => `${key}: ${value}`)
        .join(
          '\n',
        )}\n-->\n\n| Wave 0 | IN PROGRESS | ${claims.wave_0_done} / ${metrics.waves[0].total} DONE |\n${
        ledger.length
          ? `\n| Seq | Requirement | Title | Status | Evidence |\n|---|---|---|---|---|\n${ledger.join('\n')}\n`
          : ''
      }`;
    const truthful = {
      main_sha: metrics.base.sha,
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

  test('the committed report agrees with a fresh computation of this tree (owner decision 2026-11-29)', () => {
    // The CI gate of the new rule: the claims block, the As-of row and the section 3 and 5 wave
    // counts equal a fresh computation, and no evidence discrepancy stands. On a pull request a
    // finding that main's own state also has is inherited (main's push run fails on it); repair
    // with `node scripts/reconcile.mjs --sync`.
    const { failures, inherited } = evaluate(repoRoot);
    assert.deepEqual(
      failures.map((failure) => `${failure.code} ${failure.message}`),
      [],
      'run node scripts/reconcile.mjs --sync and commit the report',
    );
    if (metrics.onMain) assert.deepEqual(inherited, []);
  });
});
