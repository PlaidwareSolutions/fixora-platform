/** CI preparation: the scope fails toward the full gate; the cache prune removes idle entries only. */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { mkdtempSync, mkdirSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  CACHE_MAX_IDLE_MS,
  changedPaths,
  isDocumentationOnly,
  isDocumentationPath,
  pruneCache,
} from './ci-prepare.mjs';

describe('the CI scope', () => {
  test('documentation only: paths under docs/ or Markdown files, and at least one', () => {
    assert.equal(isDocumentationOnly(['docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md']), true);
    assert.equal(
      isDocumentationOnly(['docs/execution/wave-0/backlog.md', 'platform/README.md']),
      true,
    );
    assert.equal(isDocumentationOnly([]), false);
  });

  test('anything that can affect code is not documentation', () => {
    for (const path of [
      'platform/observability/src/telemetry.ts',
      'package.json',
      'pnpm-lock.yaml',
      '.github/workflows/ci.yml',
      '.github/PULL_REQUEST_TEMPLATE.md',
      'contracts/api/openapi.yaml',
      'scripts/ci-scope.mjs',
      '',
    ])
      assert.equal(isDocumentationPath(path), false, path);
    assert.equal(isDocumentationOnly(['docs/plan.md', 'apps/api/src/main.ts']), false);
  });

  test('not a pull request, no base, or an unreadable diff: the full gate', () => {
    assert.equal(changedPaths({ GITHUB_EVENT_NAME: 'push', GITHUB_BASE_REF: 'main' }), undefined);
    assert.equal(
      changedPaths({ GITHUB_EVENT_NAME: 'pull_request', GITHUB_BASE_REF: '' }),
      undefined,
    );
    const failing = () => {
      throw new Error('no such ref');
    };
    assert.equal(
      changedPaths({ GITHUB_EVENT_NAME: 'pull_request', GITHUB_BASE_REF: 'main' }, failing),
      undefined,
    );
    const reading = () => 'docs/a.md\ndocs/b.md\n';
    assert.deepEqual(
      changedPaths({ GITHUB_EVENT_NAME: 'pull_request', GITHUB_BASE_REF: 'main' }, reading),
      ['docs/a.md', 'docs/b.md'],
    );
  });
});

describe('the CI cache housekeeping', () => {
  test('removes entries idle longer than a week and keeps the others; a missing directory is fine', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ci-prepare-'));
    const now = Date.now();
    writeFileSync(join(dir, 'fresh.tar.zst'), 'x');
    writeFileSync(join(dir, 'idle.tar.zst'), 'x');
    mkdirSync(join(dir, 'idle-dir'));
    const old = (now - CACHE_MAX_IDLE_MS - 60_000) / 1000;
    utimesSync(join(dir, 'idle.tar.zst'), old, old);
    utimesSync(join(dir, 'idle-dir'), old, old);
    assert.equal(pruneCache(dir, now), 2);
    assert.deepEqual(readdirSync(dir), ['fresh.tar.zst']);
    assert.equal(pruneCache(join(dir, 'absent'), now), 0);
  });
});
