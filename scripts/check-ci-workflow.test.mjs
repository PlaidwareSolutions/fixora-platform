/**
 * FIX-DEP-006: the CI workflow satisfies its contract, and a deliberately weakened workflow does
 * not (AC-03).
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import {
  MEDIA_TOOLS_COMMAND,
  PREPARE_COMMAND,
  REQUIRED_COMMANDS,
  WORKFLOW_PATH,
  checkWorkflow,
  main,
  runCommands,
} from './check-ci-workflow.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const workflow = readFileSync(join(repoRoot, WORKFLOW_PATH), 'utf8');
const codes = (text) => checkWorkflow(text).map((finding) => finding.code);
// Composed from parts so that no tracked line is itself a connection URL with a password; the
// repository's secret scanner (`pnpm secrets:scan`) reads the git index and would, rightly, refuse it.
const WITH_PASSWORD = ['postgres://fixora', 'hunter2@localhost:5432/fixora_test'].join(':');
/** A credentialed Redis URL assembled from parts, so no complete credential URL is in the source. */
const REDIS_WITH_PASSWORD = ['redis://user', 'secret@localhost:6379/0'].join(':');

describe('the CI workflow', () => {
  test('satisfies the contract: triggers, read-only token, frozen install, ordered commands, no credential', () => {
    assert.deepEqual(checkWorkflow(workflow), []);
    assert.deepEqual(
      runCommands(workflow).filter(
        (command) =>
          command.startsWith('pnpm ') &&
          command !== PREPARE_COMMAND &&
          command !== MEDIA_TOOLS_COMMAND,
      ),
      [...REQUIRED_COMMANDS],
    );
    assert.equal(main([]), 0);
  });

  test('the required list starts with a frozen install and ends with the integration and browser suites', () => {
    assert.equal(REQUIRED_COMMANDS[0], 'pnpm install --frozen-lockfile');
    assert.deepEqual(REQUIRED_COMMANDS.slice(-3), [
      'pnpm test:integration --concurrency=4 && pnpm test:integration:recovery',
      'pnpm e2e:install',
      'pnpm test:e2e',
    ]);
    assert.ok(REQUIRED_COMMANDS.includes('pnpm test:architecture'), 'the architecture gate runs');
  });
});

describe('a weakened workflow is caught (AC-03)', () => {
  test('the integration step without the restore drill rehearsal, or with another concurrency (FIX-DATA-006)', () => {
    const line =
      '      - run: pnpm test:integration --concurrency=4 && pnpm test:integration:recovery\n';
    assert.ok(workflow.includes(line));
    for (const weakened of [
      '      - run: pnpm test:integration --concurrency=4\n',
      '      - run: pnpm test:integration && pnpm test:integration:recovery\n',
      '      - run: pnpm test:integration --concurrency=8 && pnpm test:integration:recovery\n',
      '      - run: pnpm test:integration:recovery && pnpm test:integration --concurrency=4\n',
    ]) {
      assert.ok(codes(workflow.replace(line, weakened)).includes('CI_COMMANDS_MISMATCH'), weakened);
    }
  });

  test('the concurrent integration step without per-package Redis isolation (CI run time, 2026-11)', () => {
    const line = "          FIXORA_INTEGRATION_REDIS_ISOLATION: '1'\n";
    assert.ok(workflow.includes(line));
    assert.ok(codes(workflow.replace(line, '')).includes('CI_REDIS_ISOLATION_MISSING'));
    // present in the file but not in the integration step's env block: still missing
    const e2eEnv =
      "      - run: pnpm test:e2e\n        if: steps.scope.outputs.docs_only != 'true'\n        env:\n";
    assert.ok(workflow.includes(e2eEnv));
    const onBrowserStep = workflow.replace(line, '').replace(e2eEnv, e2eEnv + line);
    assert.ok(onBrowserStep.includes(line));
    assert.ok(codes(onBrowserStep).includes('CI_REDIS_ISOLATION_MISSING'));
    const onService = workflow
      .replace(line, '')
      .replace('          POSTGRES_USER: fixora\n', `          POSTGRES_USER: fixora\n${line}`);
    assert.ok(onService.includes(line));
    assert.ok(codes(onService).includes('CI_REDIS_ISOLATION_MISSING'));
    // the line where it belongs passes
    assert.equal(codes(workflow).includes('CI_REDIS_ISOLATION_MISSING'), false);
    assert.ok(
      codes(workflow.replace(line, "          FIXORA_INTEGRATION_REDIS_ISOLATION: '0'\n")).includes(
        'CI_REDIS_ISOLATION_MISSING',
      ),
    );
  });

  test('a missing or reordered command', () => {
    const without = workflow.replace('      - run: pnpm test:architecture\n', '');
    assert.ok(codes(without).includes('CI_COMMANDS_MISMATCH'));
    const reordered = workflow
      .replace('      - run: pnpm lint\n', '')
      .replace('      - run: pnpm build\n', '      - run: pnpm build\n      - run: pnpm lint\n');
    assert.ok(codes(reordered).includes('CI_COMMANDS_MISMATCH'));
  });

  test('an unfrozen install, a foreign step or a tolerated failure', () => {
    assert.ok(
      codes(workflow.replace('pnpm install --frozen-lockfile', 'pnpm install')).includes(
        'CI_COMMANDS_MISMATCH',
      ),
    );
    assert.ok(
      codes(
        workflow.replace(
          '      - run: pnpm lint\n',
          '      - run: pnpm lint\n      - run: curl https://example.com\n',
        ),
      ).includes('CI_FOREIGN_RUN_STEP'),
    );
    assert.ok(
      codes(
        workflow.replace(
          '      - run: pnpm lint\n',
          '      - run: pnpm lint\n        continue-on-error: true\n',
        ),
      ).includes('CI_CONTINUE_ON_ERROR'),
    );
  });

  test('a write permission, a secret, a password or a missing trigger', () => {
    assert.ok(
      codes(workflow.replace('contents: read', 'contents: write')).includes(
        'CI_PERMISSIONS_NOT_READ_ONLY',
      ),
    );
    assert.ok(
      codes(workflow.replace('  pull_request:\n', '')).includes('CI_TRIGGER_PULL_REQUEST_MISSING'),
    );
    assert.ok(
      codes(workflow.replace('      - main\n', '      - develop\n')).includes(
        'CI_TRIGGER_PUSH_MAIN_MISSING',
      ),
    );
    assert.ok(
      codes(workflow.replace('persist-credentials: false', 'persist-credentials: true')).includes(
        'CI_CHECKOUT_PERSISTS_CREDENTIALS',
      ),
    );
    assert.ok(
      codes(
        workflow.replace(
          'DATABASE_URL: postgres://fixora@localhost:5432/fixora_test',
          'DATABASE_URL: ${{ secrets.DATABASE_URL }}',
        ),
      ).includes('CI_READS_SECRET'),
    );
    assert.ok(
      codes(
        workflow.replace(
          'DATABASE_URL: postgres://fixora@localhost:5432/fixora_test',
          `DATABASE_URL: ${WITH_PASSWORD}`,
        ),
      ).includes('CI_DATABASE_URL_MISSING_OR_CREDENTIALED'),
    );
    assert.ok(
      codes(workflow.replace('REDIS_URL: redis://localhost:6379/0', '')).includes(
        'CI_REDIS_URL_MISSING_OR_CREDENTIALED',
      ),
    );
    assert.ok(
      codes(
        workflow.replace(
          'REDIS_URL: redis://localhost:6379/0',
          `REDIS_URL: ${REDIS_WITH_PASSWORD}`,
        ),
      ).includes('CI_REDIS_URL_MISSING_OR_CREDENTIALED'),
    );
    assert.ok(
      codes(
        workflow.replace('POSTGRES_HOST_AUTH_METHOD: trust', 'POSTGRES_PASSWORD: hunter2'),
      ).includes('CI_DATABASE_CREDENTIAL'),
    );
  });

  test('an unreadable path is an error, not a pass', () => {
    assert.equal(main(['.github/workflows/does-not-exist.yml']), 2);
  });
});

describe('the documentation-only scope (2026-11-01)', () => {
  test('only code-only steps are skippable; lint, format:check and test always run', () => {
    for (const always of ['pnpm lint', 'pnpm format:check', 'pnpm test']) {
      const weakened = workflow.replace(
        `      - run: ${always}\n`,
        `      - run: ${always}\n        if: steps.scope.outputs.docs_only != 'true'\n`,
      );
      assert.ok(codes(weakened).includes('CI_CONDITION_NOT_ALLOWED'), always);
    }
    const otherCondition = workflow.replace(
      "      - run: pnpm build\n        if: steps.scope.outputs.docs_only != 'true'\n",
      "      - run: pnpm build\n        if: github.event_name == 'push'\n",
    );
    assert.ok(codes(otherCondition).includes('CI_CONDITION_NOT_ALLOWED'));
  });

  test('the preparation step runs once, right after the install', () => {
    const moved = workflow
      .replace('      - run: pnpm ci:prepare\n        id: scope\n', '')
      .replace(
        '      - run: pnpm build\n',
        '      - run: pnpm ci:prepare\n        id: scope\n      - run: pnpm build\n',
      );
    assert.ok(codes(moved).includes('CI_PREPARE_MISPLACED'));
    const withoutId = workflow.replace('        id: scope\n', '');
    assert.ok(codes(withoutId).includes('CI_CONDITION_NOT_ALLOWED'));
  });

  test('FIX-DIAG-009: the FFmpeg step runs right after the preparation, only on a media change, and nowhere else', () => {
    assert.ok(
      workflow.includes(
        `- run: ${MEDIA_TOOLS_COMMAND}\n        if: steps.scope.outputs.media_tools == 'true'\n`,
      ),
    );
    const unconditional = workflow.replace(
      "      - run: pnpm ci:media-tools\n        if: steps.scope.outputs.media_tools == 'true'\n",
      '      - run: pnpm ci:media-tools\n        if: always()\n',
    );
    assert.ok(codes(unconditional).includes('CI_CONDITION_NOT_ALLOWED'));
    const moved = workflow
      .replace(
        "      - run: pnpm ci:media-tools\n        if: steps.scope.outputs.media_tools == 'true'\n",
        '',
      )
      .replace(
        '      - run: pnpm build\n',
        "      - run: pnpm ci:media-tools\n        if: steps.scope.outputs.media_tools == 'true'\n      - run: pnpm build\n",
      );
    assert.ok(codes(moved).includes('CI_PREPARE_MISPLACED'));
  });
});
