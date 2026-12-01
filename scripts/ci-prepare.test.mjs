/** CI preparation: the scope fails toward the full gate; the cache prune removes idle entries only. */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { mkdtempSync, mkdirSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  AFFECTED_APPS,
  CACHE_MAX_IDLE_MS,
  changedPaths,
  isDocumentationOnly,
  isDocumentationPath,
  isMediaPath,
  pruneCache,
  isAffectedScopePath,
  pushedPaths,
  suiteScope,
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

describe('the media tools scope (FIX-DIAG-009)', () => {
  test('a change to the AI worker or the three packages its real-binary suites run through needs FFmpeg; nothing else does', () => {
    for (const path of [
      'apps/ai-worker/src/media/toolkit/ffmpeg-toolkit.ts',
      'apps/ai-worker/src/media/pipeline.test.ts',
      'apps/ai-worker/src/processing.ts',
      'apps/ai-worker/src/analysis/orchestrator.ts',
      'apps/ai-worker/src/bootstrap.ts',
      'apps/ai-worker/src/main.ts',
      'apps/ai-worker/src/test-support/test-media.ts',
      'domains/diagnosis-ai/src/application/commands/worker-commands.ts',
      'platform/storage/src/r2.ts',
      'platform/queues/src/topology.ts',
      'scripts/ci-media-tools.mjs',
    ]) {
      assert.equal(isMediaPath(path), true, path);
    }
    for (const path of [
      'apps/api/src/media/x.ts',
      'domains/marketplace-supply/src/x.ts',
      'platform/database/src/x.ts',
      'docs/implementation/FIX-DIAG-009-plan.md',
      '',
    ]) {
      assert.equal(isMediaPath(path), false, path);
    }
  });

  test('a push is judged by its own commit; anything else, or an unreadable diff, gives none', () => {
    const calls = [];
    const run = (command, args) => {
      calls.push([command, ...args]);
      return 'apps/ai-worker/src/media/x.ts\n';
    };
    assert.deepEqual(pushedPaths({ GITHUB_EVENT_NAME: 'push' }, run), [
      'apps/ai-worker/src/media/x.ts',
    ]);
    assert.deepEqual(calls, [['git', 'diff', '--name-only', '--no-renames', 'HEAD^1', 'HEAD']]);
    assert.equal(pushedPaths({ GITHUB_EVENT_NAME: 'pull_request' }, run), undefined);
    assert.equal(
      pushedPaths({ GITHUB_EVENT_NAME: 'push' }, () => {
        throw new Error('no parent');
      }),
      undefined,
    );
  });
});

describe('the suite scope (CI speed, 2026-12)', () => {
  test('a pull request diff lists both paths of a move (--no-renames)', () => {
    const calls = [];
    const reading = (cmd, args) => {
      calls.push(args);
      return 'platform/x/a.ts\ndomains/c/a.ts\n';
    };
    const paths = changedPaths(
      { GITHUB_EVENT_NAME: 'pull_request', GITHUB_BASE_REF: 'main' },
      reading,
    );
    assert.deepEqual(calls, [['diff', '--name-only', '--no-renames', 'origin/main...HEAD']]);
    assert.equal(suiteScope(paths), 'full');
  });

  test('documentation only is docs; nothing, or an unreadable diff, is full', () => {
    assert.equal(suiteScope(['docs/a.md', 'apps/api/README.md']), 'docs');
    assert.equal(suiteScope(undefined), 'full');
    assert.equal(suiteScope([]), 'full');
  });

  test('domain packages and the five web apps, with documentation, are affected', () => {
    assert.equal(
      suiteScope([
        'domains/commerce/src/domain/order.ts',
        'domains/operations/vitest.integration.config.ts',
        'apps/homeowner/src/app/page.tsx',
        'apps/operations/e2e/specs/a.spec.ts',
        'docs/implementation/x-plan.md',
      ]),
      'affected',
    );
    for (const app of AFFECTED_APPS)
      assert.equal(isAffectedScopePath(`apps/${app}/src/x.ts`), true);
  });

  test('shared code, migrations, the API, workers, tests, scripts, the gate and root files are full', () => {
    for (const path of [
      'apps/api/src/main.ts',
      'apps/worker/src/main.ts',
      'apps/ai-worker/src/main.ts',
      'platform/database/migrations/0104_x.sql',
      'platform/outbox/src/index.ts',
      'packages/ui/src/button.tsx',
      'contracts/api/openapi.yaml',
      'tests/e2e/src/harness/servers.ts',
      'tests/architecture/src/a.test.ts',
      'scripts/ci-suites.mjs',
      '.github/workflows/ci.yml',
      'pnpm-lock.yaml',
      'package.json',
      'turbo.json',
      'domains/commerce/package.json',
      'apps/homeowner/package.json',
      'domains/README.md.ts',
      'domains/x',
      'apps/unknown/src/a.ts',
    ]) {
      assert.equal(isAffectedScopePath(path), false, path);
      assert.equal(suiteScope(['domains/commerce/src/a.ts', path]), 'full', path);
    }
  });
});
