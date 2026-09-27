/**
 * FIX-REPO-001 validator tests: one positive run against the real repository, one positive
 * run against a minimal fixture, and one deliberate structural violation per rule (AC-03).
 * Runs with Node's built-in test runner: `pnpm run workspace:test`.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import {
  APPROVED_WORKSPACE_GLOBS,
  REQUIRED_ROOT_SCRIPTS,
  REQUIRED_TOP_LEVEL_DIRS,
  parseWorkspaceYaml,
  validateWorkspace,
} from './validate-workspace.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');
const validatorPath = join(here, 'validate-workspace.mjs');
const NODE_VERSION = '24.21.0';
const TURBO_TASKS = [
  'lint',
  'typecheck',
  'test',
  'test:architecture',
  'test:integration',
  'test:contract',
  'test:e2e',
  'build',
  'dev',
];

function write(root, rel, content) {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), content);
}

function editJson(root, rel, mutate) {
  const path = join(root, rel);
  const json = JSON.parse(readFileSync(path, 'utf8'));
  mutate(json);
  writeFileSync(path, JSON.stringify(json, null, 2));
}

function workspaceYaml(globs, settings = 'engineStrict: true\nsaveExact: true\n') {
  return `packages:\n${globs.map((glob) => `  - "${glob}"`).join('\n')}\n${settings}`;
}

/** Builds a minimal valid workspace in a temp dir, then applies an optional mutation. */
function makeFixture(mutate = () => {}) {
  const root = mkdtempSync(join(tmpdir(), 'fixora-ws-'));
  const scripts = Object.fromEntries(REQUIRED_ROOT_SCRIPTS.map((name) => [name, 'echo ok']));
  for (const task of TURBO_TASKS) scripts[task] = `turbo run ${task}`;
  scripts.lint = 'pnpm run workspace:validate && turbo run lint';
  scripts.test = 'pnpm run workspace:test && turbo run test';
  write(
    root,
    'package.json',
    JSON.stringify(
      {
        name: 'fixture',
        private: true,
        packageManager: 'pnpm@12.6.0',
        engines: { node: `>=${NODE_VERSION} <25` },
        devEngines: { runtime: { name: 'node', version: NODE_VERSION, onFail: 'download' } },
        scripts,
      },
      null,
      2,
    ),
  );
  write(root, 'pnpm-workspace.yaml', workspaceYaml(APPROVED_WORKSPACE_GLOBS));
  write(
    root,
    'turbo.json',
    JSON.stringify({ tasks: Object.fromEntries(TURBO_TASKS.map((task) => [task, {}])) }),
  );
  write(root, '.nvmrc', `${NODE_VERSION}\n`);
  write(root, '.gitignore', 'node_modules/\n.env\n.env.*\n!.env.example\n');
  write(root, 'pnpm-lock.yaml', "lockfileVersion: '9.0'\n");
  for (const dir of REQUIRED_TOP_LEVEL_DIRS) mkdirSync(join(root, dir), { recursive: true });
  write(
    root,
    'packages/example/package.json',
    JSON.stringify({ name: '@fixora/example', private: true }),
  );
  mutate(root);
  return root;
}

const codes = (result) => result.findings.map((finding) => finding.code);
const paths = (result) => result.findings.map((finding) => finding.path);

describe('FIX-REPO-001 workspace validator', () => {
  const fixtures = [];
  const fixture = (mutate) => {
    const root = makeFixture(mutate);
    fixtures.push(root);
    return root;
  };
  after(() => {
    for (const root of fixtures) rmSync(root, { recursive: true, force: true });
  });

  test('the real repository root passes', () => {
    const result = validateWorkspace(repoRoot);
    assert.deepEqual(result.findings, []);
    assert.equal(result.ok, true);
    assert.equal(result.requirement, 'FIX-REPO-001');
  });

  test('a minimal valid fixture passes and lists its workspace packages', () => {
    const result = validateWorkspace(fixture());
    assert.deepEqual(result.findings, []);
    assert.deepEqual(result.packages, ['packages/example']);
  });

  test('parseWorkspaceYaml reads the packages block and scalar settings, ignoring comments', () => {
    const parsed = parseWorkspaceYaml(
      '# header\npackages:\n  - "apps/*" # inline\n  - domains/*\n\nengineStrict: true # strict\nsaveExact: "true"\n',
    );
    assert.deepEqual(parsed.packages, ['apps/*', 'domains/*']);
    assert.deepEqual(parsed.settings, { engineStrict: 'true', saveExact: 'true' });
  });

  test('a missing packageManager pin is rejected', () => {
    const result = validateWorkspace(
      fixture((root) =>
        editJson(root, 'package.json', (json) => {
          delete json.packageManager;
        }),
      ),
    );
    assert.equal(result.ok, false);
    assert.ok(codes(result).includes('REPO_PACKAGE_MANAGER_PIN'));
  });

  test('a floating packageManager range is rejected', () => {
    const result = validateWorkspace(
      fixture((root) =>
        editJson(root, 'package.json', (json) => {
          json.packageManager = 'pnpm@^12';
        }),
      ),
    );
    assert.ok(codes(result).includes('REPO_PACKAGE_MANAGER_PIN'));
  });

  test('a non-private root is rejected', () => {
    const result = validateWorkspace(
      fixture((root) =>
        editJson(root, 'package.json', (json) => {
          json.private = false;
        }),
      ),
    );
    assert.ok(codes(result).includes('REPO_ROOT_NOT_PRIVATE'));
  });

  test('.nvmrc disagreeing with engines and devEngines is rejected', () => {
    const result = validateWorkspace(fixture((root) => write(root, '.nvmrc', '24.20.0\n')));
    const nodePin = result.findings.filter((finding) => finding.code === 'REPO_NODE_PIN');
    assert.equal(nodePin.length, 2, 'both engines.node and devEngines.runtime should be reported');
  });

  test('a non-exact .nvmrc is rejected', () => {
    const result = validateWorkspace(fixture((root) => write(root, '.nvmrc', 'lts/*\n')));
    assert.ok(codes(result).includes('REPO_NODE_PIN'));
  });

  test('a package.json outside the approved workspace directories is rejected', () => {
    const result = validateWorkspace(
      fixture((root) =>
        write(root, 'tools/rogue/package.json', JSON.stringify({ name: '@fixora/rogue' })),
      ),
    );
    assert.ok(codes(result).includes('REPO_PACKAGE_OUTSIDE_WORKSPACE'));
    assert.ok(paths(result).includes('tools/rogue/package.json'));
  });

  test('a package.json nested too deep under an approved directory is rejected', () => {
    const result = validateWorkspace(
      fixture((root) =>
        write(root, 'apps/group/nested/package.json', JSON.stringify({ name: '@fixora/nested' })),
      ),
    );
    assert.ok(codes(result).includes('REPO_PACKAGE_OUTSIDE_WORKSPACE'));
    assert.ok(paths(result).includes('apps/group/nested/package.json'));
  });

  test('a package.json directly inside an approved directory is rejected', () => {
    const result = validateWorkspace(
      fixture((root) =>
        write(root, 'domains/package.json', JSON.stringify({ name: '@fixora/domains' })),
      ),
    );
    assert.ok(codes(result).includes('REPO_PACKAGE_OUTSIDE_WORKSPACE'));
    assert.ok(paths(result).includes('domains/package.json'));
  });

  test('an unscoped workspace package name is rejected', () => {
    const result = validateWorkspace(
      fixture((root) =>
        write(root, 'packages/example/package.json', JSON.stringify({ name: 'example' })),
      ),
    );
    assert.ok(codes(result).includes('REPO_PACKAGE_SCOPE'));
  });

  test('a workspace package without a name is rejected', () => {
    const result = validateWorkspace(
      fixture((root) =>
        write(root, 'packages/example/package.json', JSON.stringify({ private: true })),
      ),
    );
    assert.ok(codes(result).includes('REPO_PACKAGE_NAME_MISSING'));
  });

  test('an unapproved workspace glob is rejected', () => {
    const result = validateWorkspace(
      fixture((root) =>
        write(root, 'pnpm-workspace.yaml', workspaceYaml([...APPROVED_WORKSPACE_GLOBS, 'libs/*'])),
      ),
    );
    assert.ok(codes(result).includes('REPO_WORKSPACE_GLOBS'));
  });

  test('a missing approved workspace glob is rejected', () => {
    const result = validateWorkspace(
      fixture((root) =>
        write(root, 'pnpm-workspace.yaml', workspaceYaml(APPROVED_WORKSPACE_GLOBS.slice(1))),
      ),
    );
    assert.ok(codes(result).includes('REPO_WORKSPACE_GLOBS'));
  });

  test('a missing pnpm engineStrict setting is rejected', () => {
    const result = validateWorkspace(
      fixture((root) =>
        write(
          root,
          'pnpm-workspace.yaml',
          workspaceYaml(APPROVED_WORKSPACE_GLOBS, 'saveExact: true\n'),
        ),
      ),
    );
    assert.ok(codes(result).includes('REPO_PNPM_SETTING'));
  });

  test('a missing root command from the contract is rejected', () => {
    const result = validateWorkspace(
      fixture((root) =>
        editJson(root, 'package.json', (json) => {
          delete json.scripts.typecheck;
        }),
      ),
    );
    assert.ok(codes(result).includes('REPO_ROOT_SCRIPT_MISSING'));
  });

  test('a root script delegating to an undefined turbo task is rejected', () => {
    const result = validateWorkspace(
      fixture((root) =>
        editJson(root, 'turbo.json', (json) => {
          delete json.tasks.build;
        }),
      ),
    );
    assert.ok(codes(result).includes('REPO_TURBO_TASK_MISSING'));
  });

  test('a .gitignore without environment-file protection is rejected', () => {
    const result = validateWorkspace(
      fixture((root) => write(root, '.gitignore', 'node_modules/\n.env\n')),
    );
    const missing = result.findings.filter(
      (finding) => finding.code === 'REPO_GITIGNORE_PATTERN_MISSING',
    );
    assert.equal(missing.length, 2, '.env.* and !.env.example should both be reported');
  });

  test('a missing required top-level directory is rejected', () => {
    const result = validateWorkspace(
      fixture((root) => rmSync(join(root, 'domains'), { recursive: true })),
    );
    assert.ok(codes(result).includes('REPO_TOP_LEVEL_DIR_MISSING'));
    assert.ok(paths(result).includes('domains'));
  });

  test('a missing required root file is rejected', () => {
    const result = validateWorkspace(fixture((root) => rmSync(join(root, 'pnpm-lock.yaml'))));
    assert.ok(codes(result).includes('REPO_ROOT_FILE_MISSING'));
    assert.ok(paths(result).includes('pnpm-lock.yaml'));
  });

  test('an unparseable package.json is reported, not thrown', () => {
    const result = validateWorkspace(fixture((root) => write(root, 'package.json', '{ not json')));
    assert.ok(codes(result).includes('REPO_ROOT_FILE_INVALID'));
  });

  test('CLI exits 1 and prints stable codes on a violation', () => {
    const root = fixture((dir) =>
      editJson(dir, 'package.json', (json) => {
        delete json.packageManager;
      }),
    );
    const run = spawnSync(process.execPath, [validatorPath, '--root', root], { encoding: 'utf8' });
    assert.equal(run.status, 1);
    assert.match(run.stderr, /FIX-REPO-001 FAIL REPO_PACKAGE_MANAGER_PIN/);
    assert.match(run.stderr, /1 finding\(s\)/);
  });

  test('CLI exits 0 on the real repository and emits JSON with --json', () => {
    const run = spawnSync(process.execPath, [validatorPath, '--root', repoRoot, '--json'], {
      encoding: 'utf8',
    });
    assert.equal(run.status, 0, run.stderr);
    const parsed = JSON.parse(run.stdout);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.requirement, 'FIX-REPO-001');
    assert.deepEqual(parsed.findings, []);
  });

  test('CLI exits 2 on an unknown option', () => {
    const run = spawnSync(process.execPath, [validatorPath, '--bogus'], { encoding: 'utf8' });
    assert.equal(run.status, 2);
    assert.match(run.stderr, /FIX-REPO-001 ERROR/);
  });
});
