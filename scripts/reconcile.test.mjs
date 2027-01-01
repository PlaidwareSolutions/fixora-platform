import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  applyEdits,
  applyPullRequest,
  insertChangeLogRow,
  resolveComputedConflicts,
  syncClaims,
  tryGitShow,
} from './reconcile.mjs';

const SHA = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const METRICS = {
  base: { sha: SHA },
  catalogTotal: 5,
  waves: {
    0: { total: 2, done: 2 },
    1: { total: 3, done: 0 },
  },
  totals: { done: 2 },
  done: ['FIX-A-001', 'FIX-B-002'],
  inProgress: ['FIX-C-003'],
  awaitingMerge: [],
  blocked: [],
  next: 'FIX-D-004',
  lastCompleted: 'FIX-B-002',
};

const REPORT = [
  '| Last updated | 2026-11-01 |',
  '| As of `main` commit | `' + OLD + '` |',
  '| Prepared on | old text |',
  '<!-- progress-metrics',
  'main_sha: ' + OLD,
  'catalog_total: 5',
  'wave_totals: 0=2,1=3',
  'wave_0_done: 1',
  'total_done: 1',
  'done: FIX-A-001',
  'in_progress: none',
  'awaiting_merge: none',
  'blocked: none',
  'next: FIX-B-002',
  'next_step: a sentence the lead wrote',
  'last_completed: FIX-A-001',
  '-->',
  '## 3. Executive Development Dashboard',
  '| Wave 0: Platform | IN PROGRESS | 1 / 2 | focus text | milestone |',
  '| Wave 1: Identity | NOT STARTED | 0 / 3 | none | later |',
  '## 4. Recent',
  '| Wave 0: not a dashboard row | x | 9 / 9 | y | z |',
  '## 5. Full Development Roadmap',
  '| 0 | Platform | 2 | IN PROGRESS, 1 / 2 | the base |',
  '| 1 | Identity | 3 | NOT STARTED, 0 / 3 | accounts |',
  '## 6. Current Wave',
  '| Current wave | old cell |',
  'anchor line here',
  '| 2026-11-01 | first entry |',
  '| 2026-11-02 | second entry |',
  'closing line',
].join('\n');

test('syncClaims rewrites every computed field, the As-of row, the wave counts and Last updated', () => {
  const out = syncClaims(REPORT, METRICS, { today: '2026-11-29' });
  assert.match(out, new RegExp(`^main_sha: ${SHA}$`, 'm'));
  assert.match(out, /^wave_0_done: 2$/m);
  assert.match(out, /^total_done: 2$/m);
  assert.match(out, /^done: FIX-A-001,FIX-B-002$/m);
  assert.match(out, /^in_progress: FIX-C-003$/m);
  assert.match(out, /^awaiting_merge: none$/m);
  assert.match(out, /^next: FIX-D-004$/m);
  assert.match(out, /^last_completed: FIX-B-002$/m);
  assert.ok(out.includes('| As of `main` commit | `' + SHA + '` |'));
  assert.ok(out.includes('| Last updated | 2026-11-29 |'));
  assert.ok(out.includes('| Wave 0: Platform | DONE | 2 / 2 | focus text | milestone |'));
  assert.ok(out.includes('| 0 | Platform | 2 | IN PROGRESS, 2 / 2 | the base |'));
  // Narrative stays: the status words, the next step, a row outside sections 3 and 5.
  assert.match(out, /^next_step: a sentence the lead wrote$/m);
  assert.ok(out.includes('| Wave 0: not a dashboard row | x | 9 / 9 | y | z |'));
});

test('syncClaims leaves main_sha, the As-of row and Last updated alone when nothing computed changes', () => {
  const current = syncClaims(REPORT, METRICS, { today: '2026-11-29' });
  const later = { ...METRICS, base: { sha: 'c'.repeat(40) }, isValidBase: () => true };
  assert.equal(syncClaims(current, later, { today: '2026-12-01' }), current);
  // An invalid cited base is replaced even when nothing else changes.
  const invalid = { ...later, isValidBase: () => false };
  assert.match(syncClaims(current, invalid), new RegExp(`^main_sha: ${'c'.repeat(40)}$`, 'm'));
  // Last updated never moves backwards.
  const ahead = REPORT.replace('| Last updated | 2026-11-01 |', '| Last updated | 2026-12-05 |');
  assert.ok(
    syncClaims(ahead, METRICS, { today: '2026-11-29' }).includes('| Last updated | 2026-12-05 |'),
  );
});

test('syncClaims refuses a report missing a claims line', () => {
  assert.throws(() => syncClaims(REPORT.replace('next: FIX-B-002\n', ''), METRICS), /"next:"/);
  assert.throws(
    () => syncClaims(REPORT.replace(/^\| As of .*$/m, ''), METRICS),
    /As of `main` commit/,
  );
});

test('resolveComputedConflicts keeps one side of a computed-only conflict and refuses any other', () => {
  const conflicted = REPORT.replace(
    'total_done: 1\ndone: FIX-A-001',
    [
      '<<<<<<< HEAD',
      'total_done: 2',
      'done: FIX-A-001,FIX-B-002',
      '=======',
      'total_done: 2',
      'done: FIX-A-001,FIX-C-003',
      '>>>>>>> origin/main',
    ].join('\n'),
  ).replace(
    '| Last updated | 2026-11-01 |',
    [
      '<<<<<<< HEAD',
      '| Last updated | 2026-11-28 |',
      '||||||| base',
      '| Last updated | 2026-11-01 |',
      '=======',
      '| Last updated | 2026-11-29 |',
      '>>>>>>> origin/main',
    ].join('\n'),
  );
  const out = resolveComputedConflicts(conflicted);
  assert.ok(!/^(<{7}|={7}|>{7}|\|{7})/m.test(out));
  assert.match(out, /^done: FIX-A-001,FIX-B-002$/m, 'this side, recomputed by --sync afterwards');
  assert.ok(out.includes('| Last updated | 2026-11-29 |'), 'the later date of the two');

  // A wave row whose narrative differs is not computed-only.
  const narrative = REPORT.replace(
    '| Wave 1: Identity | NOT STARTED | 0 / 3 | none | later |',
    [
      '<<<<<<< HEAD',
      '| Wave 1: Identity | NOT STARTED | 0 / 3 | none | later |',
      '=======',
      '| Wave 1: Identity | IN PROGRESS | 1 / 3 | FIX-B-001 merged | later |',
      '>>>>>>> origin/main',
    ].join('\n'),
  );
  assert.throws(() => resolveComputedConflicts(narrative), /not only in computed lines/);
  // Counts-only differences in a wave row are computed.
  const counts = REPORT.replace(
    '| Wave 1: Identity | NOT STARTED | 0 / 3 | none | later |',
    [
      '<<<<<<< HEAD',
      '| Wave 1: Identity | NOT STARTED | 0 / 3 | none | later |',
      '=======',
      '| Wave 1: Identity | NOT STARTED | 1 / 3 | none | later |',
      '>>>>>>> origin/main',
    ].join('\n'),
  );
  assert.doesNotThrow(() => resolveComputedConflicts(counts));
  // A ledger or narrative line in the hunk is refused, with its line number, and so is next_step.
  const ledger = REPORT.replace(
    'anchor line here',
    ['<<<<<<< HEAD', 'anchor line here', '=======', 'anchor line edited', '>>>>>>> x'].join('\n'),
  );
  assert.throws(() => resolveComputedConflicts(ledger), /conflict at line 28 /);
  const step = REPORT.replace(
    'next_step: a sentence the lead wrote',
    ['<<<<<<< HEAD', 'next_step: one', '=======', 'next_step: two', '>>>>>>> x'].join('\n'),
  );
  assert.throws(() => resolveComputedConflicts(step), /not only in computed lines/);
  assert.throws(() => resolveComputedConflicts('a\n=======\nb'), /unbalanced/);
});

test('applyEdits replaces rows, cells and unique substrings, and inserts after anchors', () => {
  const out = applyEdits(REPORT, {
    lastUpdated: '2026-11-08',
    preparedOn: 'new prepared text',
    cells: { 'Current wave': '| Current wave | new cell |' },
    replacements: [{ old: 'closing line', new: 'closing line edited' }],
    insertAfter: [{ anchor: 'anchor line here', lines: ['inserted one', 'inserted two'] }],
  });
  assert.ok(out.includes('| Last updated | 2026-11-08 |'));
  assert.ok(out.includes('| Prepared on | new prepared text |'));
  assert.ok(out.includes('| Current wave | new cell |'));
  assert.ok(out.includes('closing line edited'));
  assert.ok(out.includes('anchor line here\ninserted one\ninserted two'));
});

test('applyEdits refuses ambiguous or missing targets', () => {
  assert.throws(
    () => applyEdits(REPORT, { replacements: [{ old: 'entry', new: 'x' }] }),
    /found 2 times/,
  );
  assert.throws(
    () => applyEdits(REPORT, { insertAfter: [{ anchor: 'no such line', lines: ['x'] }] }),
    /found 0 times/,
  );
  assert.throws(
    () => applyEdits(REPORT, { cells: { 'No Such Row': '| No Such Row | x |' } }),
    /matched 0 times/,
  );
});

test('insertChangeLogRow places the new row under the newest dated row', () => {
  const out = insertChangeLogRow(REPORT, '| 2026-11-08 | third entry |');
  const lines = out.split('\n');
  const index = lines.indexOf('| 2026-11-02 | second entry |');
  assert.equal(lines[index + 1], '| 2026-11-08 | third entry |');
});

test('resolveComputedConflicts keeps the DONE side of each ledger row and refuses two different edits', () => {
  const row = (id, status, evidence) => `| 01 | ${id} | Title | ${status} | ${evidence} |`;
  const hunk = (ours, theirs) =>
    ['<<<<<<< HEAD', ...ours, '=======', ...theirs, '>>>>>>> origin/main'].join('\n');
  const base = [row('FIX-A-001', 'NOT STARTED', '-'), row('FIX-A-002', 'NOT STARTED', '-')].join(
    '\n',
  );
  const both = resolveComputedConflicts(
    hunk(
      [
        row('FIX-A-001', 'NOT STARTED', '-'),
        row('FIX-A-002', 'DONE', 'completed by pull request #12 on 2026-11-29'),
      ],
      [
        row('FIX-A-001', 'DONE', 'completed by pull request #11 on 2026-11-29'),
        row('FIX-A-002', 'NOT STARTED', '-'),
      ],
    ),
    base,
  );
  assert.equal(
    both,
    [
      row('FIX-A-001', 'DONE', 'completed by pull request #11 on 2026-11-29'),
      row('FIX-A-002', 'DONE', 'completed by pull request #12 on 2026-11-29'),
    ].join('\n'),
  );
  assert.throws(
    () =>
      resolveComputedConflicts(
        hunk(
          [row('FIX-A-001', 'DONE', 'completed by pull request #11 on 2026-11-29')],
          [row('FIX-A-001', 'DONE', 'completed by pull request #12 on 2026-11-29')],
        ),
        base,
      ),
    /the ledger row of FIX-A-001 changed on both sides/,
  );
  // main edited the row (a correction, not DONE) while this side made it DONE: main's edit is not
  // dropped, the conflict is refused
  assert.throws(
    () =>
      resolveComputedConflicts(
        hunk(
          [row('FIX-A-001', 'DONE', 'completed by pull request #11 on 2026-11-29')],
          [row('FIX-A-001', 'IN PROGRESS', 'Part 1 merged (#9)')],
        ),
        base,
      ),
    /conflict at line 1: the ledger row of FIX-A-001 changed on both sides/,
  );
  // without the merge-base row the resolution is refused, never guessed
  assert.throws(
    () =>
      resolveComputedConflicts(
        hunk(
          [row('FIX-A-001', 'DONE', 'completed by pull request #11 on 2026-11-29')],
          [row('FIX-A-001', 'NOT STARTED', '-')],
        ),
      ),
    /merge-base row is unknown/,
  );
  // a diff3 hunk carries its own base
  assert.equal(
    resolveComputedConflicts(
      [
        '<<<<<<< HEAD',
        row('FIX-A-001', 'DONE', 'completed by pull request #11 on 2026-11-29'),
        '||||||| base',
        row('FIX-A-001', 'NOT STARTED', '-'),
        '=======',
        row('FIX-A-001', 'NOT STARTED', '-'),
        '>>>>>>> origin/main',
      ].join('\n'),
    ),
    row('FIX-A-001', 'DONE', 'completed by pull request #11 on 2026-11-29'),
  );
});

test('applyPullRequest writes the merging pull request on every row the change makes DONE', () => {
  const report = [
    '| 01 | FIX-A-001 | one | NOT STARTED | - |',
    '| 02 | FIX-A-002 | two | DONE | completed by pull request #7 on 2026-11-20; migration 0090 |',
    '| 03 | FIX-A-003 | three | DONE | merged via pull request #3 on 2026-11-01 |',
  ].join('\n');
  const metrics = {
    requirements: [
      { id: 'FIX-A-001', status: 'DONE', completedHere: true },
      { id: 'FIX-A-002', status: 'DONE', completedHere: true },
      { id: 'FIX-A-003', status: 'DONE', completedHere: false },
    ],
  };
  assert.equal(
    applyPullRequest(report, metrics, 30, '2026-11-29'),
    [
      '| 01 | FIX-A-001 | one | DONE | completed by pull request #30 on 2026-11-29 |',
      '| 02 | FIX-A-002 | two | DONE | completed by pull request #30 on 2026-11-29; migration 0090 |',
      '| 03 | FIX-A-003 | three | DONE | merged via pull request #3 on 2026-11-01 |',
    ].join('\n'),
  );
  assert.throws(() => applyPullRequest(report, metrics, 'x'), /needs a pull request number/);
  // only the Status and Evidence cells change: backticks and spacing elsewhere are kept
  const ticked = '|  01 | `FIX-A-001` | one, with `code` |  NOT STARTED | - |';
  assert.equal(
    applyPullRequest(ticked, { requirements: [metrics.requirements[0]] }, 30, '2026-11-29'),
    '|  01 | `FIX-A-001` | one, with `code` | DONE | completed by pull request #30 on 2026-11-29 |',
  );
  const missing = { requirements: [{ id: 'FIX-B-009', status: 'DONE', completedHere: true }] };
  assert.throws(() => applyPullRequest(report, missing, 30), /has no wave-ledger row/);
});

test('applyPullRequest moves Last updated to the day it writes, never back, and only for a DONE row', () => {
  const row = '| 01 | FIX-A-001 | one | DONE | completed by pull request #7 on 2026-12-29 |';
  const report = (day) => [`| Last updated | ${day} |`, row].join('\n');
  const done = { requirements: [{ id: 'FIX-A-001', status: 'DONE', completedHere: true }] };
  const after = applyPullRequest(report('2026-12-29'), done, 30, '2026-12-30');
  assert.ok(after.includes('completed by pull request #30 on 2026-12-30'));
  assert.ok(after.includes('| Last updated | 2026-12-30 |'));
  const ahead = applyPullRequest(report('2026-12-31'), done, 30, '2026-12-30');
  assert.ok(ahead.includes('| Last updated | 2026-12-31 |'));
  const none = { requirements: [{ id: 'FIX-A-001', status: 'DONE', completedHere: false }] };
  assert.equal(
    applyPullRequest(report('2026-12-29'), none, 30, '2026-12-30'),
    report('2026-12-29'),
  );
});

test('a report over 1 MiB is read whole from git; a missing one is still absent', () => {
  const root = mkdtempSync(join(tmpdir(), 'reconcile-show-'));
  const size = 1_300_000;
  writeFileSync(join(root, 'big.md'), 'x'.repeat(size));
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['add', '.'], { cwd: root });
  assert.equal(tryGitShow(root, ':big.md')?.length, size);
  assert.equal(tryGitShow(root, ':none.md'), null);
});
