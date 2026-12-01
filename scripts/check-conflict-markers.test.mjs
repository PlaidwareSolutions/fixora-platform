/** Conflict markers: side markers always count; a lone separator is a Markdown underline. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';

import { findingsFrom, main, scan } from './check-conflict-markers.mjs';

// Built, never written at the start of a line here, so this file is not itself a finding.
const OURS = `${'<'.repeat(7)} HEAD`;
const SEP = '='.repeat(7);
const THEIRS = `${'>'.repeat(7)} origin/main`;

function repo(files) {
  const dir = mkdtempSync(join(tmpdir(), 'conflict-markers-'));
  const git = (...args) => execFileSync('git', ['-C', dir, ...args], { stdio: 'ignore' });
  git('init', '-q');
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  git('add', '.');
  return dir;
}

describe('findingsFrom', () => {
  test('a whole conflict is three findings', () => {
    assert.deepEqual(findingsFrom([`a.md:3:${OURS}`, `a.md:5:${SEP}`, `a.md:7:${THEIRS}`]), [
      { path: 'a.md', line: 3 },
      { path: 'a.md', line: 5 },
      { path: 'a.md', line: 7 },
    ]);
  });

  test('a separator alone is a heading underline, not a finding', () => {
    assert.deepEqual(findingsFrom([`a.md:2:${SEP}`]), []);
  });

  test('a lone side marker is a finding; paths with colons parse', () => {
    assert.deepEqual(findingsFrom([`dir/x:y.ts:9:${THEIRS}`]), [{ path: 'dir/x:y.ts', line: 9 }]);
  });
});

describe('scan and main', () => {
  test('finds markers in tracked files and ignores underlines and untracked files', () => {
    const dir = repo({
      'conflict.md': `# T\n${OURS}\nmine\n${SEP}\ntheirs\n${THEIRS}\n`,
      'heading.md': `Title\n${SEP}\n\ntext ${OURS} inside a line\n`,
    });
    writeFileSync(join(dir, 'untracked.md'), `${OURS}\n`);
    assert.deepEqual(scan(dir).findings, [
      { path: 'conflict.md', line: 2 },
      { path: 'conflict.md', line: 4 },
      { path: 'conflict.md', line: 6 },
    ]);
    assert.equal(main(['--root', dir]), 1);
  });

  test('a clean repository passes', () => {
    const dir = repo({ 'a.md': `Title\n${SEP}\n` });
    assert.deepEqual(scan(dir).findings, []);
    assert.equal(main(['--root', dir]), 0);
  });

  test('git failing is exit 2, never a pass', () => {
    const fail = () => {
      const error = new Error('fatal: not a git repository');
      error.status = 128;
      throw error;
    };
    assert.equal(main(['--root', '/nowhere'], fail), 2);
  });
});
