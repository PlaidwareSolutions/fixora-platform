import { strict as assert } from 'node:assert';
import test from 'node:test';
import { applyEdits, insertChangeLogRow, syncClaims } from './reconcile.mjs';

const SHA = 'a'.repeat(40);
const METRICS = {
  main: { sha: SHA },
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
  '| As of `main` commit | `' + 'b'.repeat(40) + '` |',
  '| Prepared on | old text |',
  '<!-- progress-metrics',
  'main_sha: ' + 'b'.repeat(40),
  'total_done: 1',
  'done: FIX-A-001',
  'in_progress: none',
  'awaiting_merge: none',
  'blocked: none',
  'next: FIX-B-002',
  'last_completed: FIX-A-001',
  '-->',
  '| Current wave | old cell |',
  'anchor line here',
  '| 2026-11-01 | first entry |',
  '| 2026-11-02 | second entry |',
  'closing line',
].join('\n');

test('syncClaims rewrites every claims field and the As-of row from evidence', () => {
  const out = syncClaims(REPORT, METRICS);
  assert.match(out, new RegExp(`^main_sha: ${SHA}$`, 'm'));
  assert.match(out, /^total_done: 2$/m);
  assert.match(out, /^done: FIX-A-001,FIX-B-002$/m);
  assert.match(out, /^in_progress: FIX-C-003$/m);
  assert.match(out, /^awaiting_merge: none$/m);
  assert.match(out, /^next: FIX-D-004$/m);
  assert.match(out, /^last_completed: FIX-B-002$/m);
  assert.ok(out.includes('| As of `main` commit | `' + SHA + '` |'));
});

test('syncClaims refuses a report missing a claims line', () => {
  assert.throws(() => syncClaims(REPORT.replace('next: FIX-B-002\n', ''), METRICS), /"next:"/);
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
