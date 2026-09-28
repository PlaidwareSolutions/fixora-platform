/**
 * FIX-REPO-002 validator tests: the eight deployable application workspaces. One positive run
 * against the repository, one against the fixture, and one deliberate violation per rule (AC-03).
 */
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import {
  APPROVED_DEPLOYABLES,
  DEPLOYABLE_TSCONFIG_PRESET,
  validateWorkspace,
} from './validate-workspace.mjs';
import {
  DEPLOYABLE_PATHS,
  deployablePackage,
  editJson,
  makeFixture,
  write,
} from './test-support/workspace-fixture.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');
const validatorPath = join(here, 'validate-workspace.mjs');

const codes = (result) => result.findings.map((finding) => finding.code);
const findingsFor = (result, code) => result.findings.filter((finding) => finding.code === code);

describe('FIX-REPO-002 deployable application workspaces', () => {
  const fixtures = [];
  const fixture = (mutate) => {
    const root = makeFixture(mutate);
    fixtures.push(root);
    return root;
  };
  after(() => {
    for (const root of fixtures) rmSync(root, { recursive: true, force: true });
  });

  test('the approved deployables are exactly the eight of the Architecture Constitution', () => {
    assert.deepEqual(
      APPROVED_DEPLOYABLES.map((app) => app.service),
      [
        'homeowner-web',
        'technician-web',
        'operations-web',
        'contractor-web',
        'management-web',
        'fixora-api',
        'fixora-worker',
        'fixora-ai-worker',
      ],
    );
    assert.equal(APPROVED_DEPLOYABLES.filter((app) => app.kind === 'web').length, 5);
    assert.equal(APPROVED_DEPLOYABLES.filter((app) => app.kind !== 'web').length, 3);
    assert.ok(Object.isFrozen(APPROVED_DEPLOYABLES));
    assert.ok(APPROVED_DEPLOYABLES.every((app) => app.kind in DEPLOYABLE_TSCONFIG_PRESET));
  });

  test('the repository passes and contains the eight deployables', () => {
    const result = validateWorkspace(repoRoot);
    assert.deepEqual(result.findings, []);
    for (const path of DEPLOYABLE_PATHS) assert.ok(result.packages.includes(path), path);
  });

  test('the fixture passes and lists the eight deployables', () => {
    const result = validateWorkspace(fixture());
    assert.deepEqual(result.findings, []);
    assert.deepEqual(result.packages.slice(0, 8), DEPLOYABLE_PATHS);
  });

  test('a ninth application directory is rejected: a new deployable requires an ADR', () => {
    const result = validateWorkspace(
      fixture((root) => {
        const rogue = deployablePackage({ name: '@fixora/scheduler', kind: 'worker' });
        write(root, 'apps/scheduler/package.json', JSON.stringify(rogue));
        write(root, 'apps/scheduler/tsconfig.json', '{ "extends": "@fixora/tsconfig/node.json" }');
        write(root, 'apps/scheduler/.env.example', '#\n');
      }),
    );
    const unapproved = findingsFor(result, 'REPO_APP_UNAPPROVED');
    assert.equal(unapproved.length, 1);
    assert.equal(unapproved[0].path, 'apps/scheduler');
    assert.match(unapproved[0].message, /requires an ADR/);
  });

  test('a missing approved deployable is rejected', () => {
    const result = validateWorkspace(
      fixture((root) => rmSync(join(root, 'apps/worker'), { recursive: true })),
    );
    const missing = findingsFor(result, 'REPO_APP_MISSING');
    assert.equal(missing.length, 1);
    assert.equal(missing[0].path, 'apps/worker/package.json');
    assert.match(missing[0].message, /@fixora\/worker/);
  });

  test('a deployable with the wrong package name is rejected', () => {
    const result = validateWorkspace(
      fixture((root) =>
        editJson(root, 'apps/homeowner/package.json', (json) => {
          json.name = '@fixora/homeowner-pwa';
        }),
      ),
    );
    const wrong = findingsFor(result, 'REPO_APP_NAME');
    assert.equal(wrong.length, 1);
    assert.match(wrong[0].message, /@fixora\/homeowner-web/);
  });

  test('a deployable that exposes entry points is rejected', () => {
    const result = validateWorkspace(
      fixture((root) =>
        editJson(root, 'apps/api/package.json', (json) => {
          json.exports = { '.': './dist/main.js' };
        }),
      ),
    );
    assert.deepEqual(
      findingsFor(result, 'REPO_APP_EXPORTS_OPEN').map((finding) => finding.path),
      ['apps/api/package.json'],
    );
  });

  test('a deployable without an exports map is rejected by both contracts', () => {
    const result = validateWorkspace(
      fixture((root) =>
        editJson(root, 'apps/api/package.json', (json) => {
          delete json.exports;
        }),
      ),
    );
    assert.ok(codes(result).includes('REPO_PACKAGE_EXPORTS_MISSING'));
    assert.ok(codes(result).includes('REPO_APP_EXPORTS_OPEN'));
  });

  test('a shared package that depends on a deployable is rejected', () => {
    const result = validateWorkspace(
      fixture((root) =>
        editJson(root, 'packages/example/package.json', (json) => {
          json.dependencies = { '@fixora/api': 'workspace:*' };
        }),
      ),
    );
    const dependency = findingsFor(result, 'REPO_APP_AS_DEPENDENCY');
    assert.equal(dependency.length, 1);
    assert.equal(dependency[0].path, 'packages/example/package.json');
    assert.match(dependency[0].message, /dependencies\.@fixora\/api/);
  });

  test('a deployable that depends on another deployable is rejected', () => {
    const result = validateWorkspace(
      fixture((root) =>
        editJson(root, 'apps/worker/package.json', (json) => {
          json.devDependencies['@fixora/homeowner-web'] = 'workspace:*';
        }),
      ),
    );
    assert.deepEqual(
      findingsFor(result, 'REPO_APP_AS_DEPENDENCY').map((finding) => finding.path),
      ['apps/worker/package.json'],
    );
  });

  test('a backend deployable built as a web client is rejected', () => {
    const result = validateWorkspace(
      fixture((root) =>
        write(root, 'apps/api/tsconfig.json', '{ "extends": "@fixora/tsconfig/next.json" }\n'),
      ),
    );
    const preset = findingsFor(result, 'REPO_APP_TSCONFIG_PRESET');
    assert.equal(preset.length, 1);
    assert.match(preset[0].message, /api deployable must extend "@fixora\/tsconfig\/node.json"/);
  });

  test('a web client built as a Node.js process is rejected', () => {
    const result = validateWorkspace(
      fixture((root) =>
        write(
          root,
          'apps/technician/tsconfig.json',
          '{ "extends": "@fixora/tsconfig/node.json" }\n',
        ),
      ),
    );
    const preset = findingsFor(result, 'REPO_APP_TSCONFIG_PRESET');
    assert.equal(preset.length, 1);
    assert.equal(preset[0].path, 'apps/technician/tsconfig.json');
  });

  test('a deployable without a tsconfig is rejected', () => {
    const result = validateWorkspace(
      fixture((root) => rmSync(join(root, 'apps/ai-worker/tsconfig.json'))),
    );
    assert.ok(
      findingsFor(result, 'REPO_APP_TSCONFIG_PRESET').some((f) =>
        f.message.includes('no tsconfig'),
      ),
    );
  });

  test('a deployable without an environment template is rejected', () => {
    const result = validateWorkspace(
      fixture((root) => rmSync(join(root, 'apps/management/.env.example'))),
    );
    assert.deepEqual(
      findingsFor(result, 'REPO_APP_ENV_TEMPLATE_MISSING').map((finding) => finding.path),
      ['apps/management/.env.example'],
    );
  });

  test('CLI exits 1 with the stable code on an unapproved deployable', () => {
    const root = fixture((dir) => {
      write(
        dir,
        'apps/rogue/package.json',
        JSON.stringify(deployablePackage({ name: '@fixora/rogue', kind: 'worker' })),
      );
      write(dir, 'apps/rogue/tsconfig.json', '{ "extends": "@fixora/tsconfig/node.json" }');
      write(dir, 'apps/rogue/.env.example', '#\n');
    });
    const run = spawnSync(process.execPath, [validatorPath, '--root', root], { encoding: 'utf8' });
    assert.equal(run.status, 1);
    assert.match(run.stderr, /FAIL REPO_APP_UNAPPROVED \[apps\/rogue\]/);
  });
});
