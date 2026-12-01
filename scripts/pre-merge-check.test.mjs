/**
 * The pre-merge check: exit 0 when the merged report is current, 1 when --sync would change it or
 * the merge has its own findings, 2 when a conflict is still in the report.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import { preMergeCheck } from './pre-merge-check.mjs';
import { sync } from './reconcile.mjs';

const script = resolve(dirname(fileURLToPath(import.meta.url)), 'pre-merge-check.mjs');
const REPORT = 'docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md';

describe('pre-merge-check', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'fixora-premerge-'));
  after(() => rmSync(tmp, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync('git', args, {
      cwd: tmp,
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 't',
        GIT_AUTHOR_EMAIL: 't@example.com',
        GIT_COMMITTER_NAME: 't',
        GIT_COMMITTER_EMAIL: 't@example.com',
      },
    }).trim();
  const put = (file, text) => {
    mkdirSync(dirname(join(tmp, file)), { recursive: true });
    writeFileSync(join(tmp, file), text);
  };
  const commitAll = (message) => {
    git('add', '-A');
    git('commit', '-q', '-m', message);
  };
  const catalog = (ids) =>
    put(
      'docs/06-build/master-requirements-catalog.yaml',
      `requirements:\n${ids.map((id) => `- id: ${id}\n  title: ${id} title\n  wave: 0\n`).join('')}`,
    );
  const run = () => {
    try {
      return {
        status: 0,
        out: execFileSync('node', [script, '--root', tmp], { encoding: 'utf8' }),
      };
    } catch (error) {
      return { status: error.status, out: `${error.stdout}${error.stderr}` };
    }
  };

  test('0 when current, 1 when --sync would change the report, 2 on a conflict', () => {
    git('init', '-q', '-b', 'main');
    catalog(['FIX-A-001']);
    put('docs/requirements/wave-0/FIX-A-001.md', '# FIX-A-001\n\n**Status:** READY\n');
    commitAll('init');
    const first = git('rev-parse', 'HEAD');
    put(
      REPORT,
      [
        '# Report',
        '| Last updated | 2026-11-01 |',
        `| As of \`main\` commit | \`${first}\` |`,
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
        '-->',
        '## 3. Executive Development Dashboard',
        '| Wave 0: Foundation | NOT STARTED | 9 / 9 | a | b |',
        '',
      ].join('\n'),
    );
    sync(tmp, { today: '2026-11-29', log: () => undefined });
    commitAll('report');
    assert.equal(preMergeCheck(tmp).code, 0);
    assert.equal(run().status, 0);

    // main moved: a catalog row arrived without the report following
    catalog(['FIX-A-001', 'FIX-A-002']);
    put('docs/requirements/wave-0/FIX-A-002.md', '# FIX-A-002\n\n**Status:** READY\n');
    commitAll('a catalog row');
    const stale = run();
    assert.equal(stale.status, 1);
    assert.match(stale.out, /run node scripts\/reconcile\.mjs --sync on this merge/);
    assert.match(readFileSync(join(tmp, REPORT), 'utf8'), /^catalog_total: 1$/m, 'nothing written');

    put(
      REPORT,
      `<<<<<<< HEAD\nx\n=======\ny\n>>>>>>> main\n${readFileSync(join(tmp, REPORT), 'utf8')}`,
    );
    const conflict = run();
    assert.equal(conflict.status, 2);
    assert.match(conflict.out, /conflict markers/);
  });
});
