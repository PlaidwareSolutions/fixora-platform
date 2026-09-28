/**
 * Fixture builder shared by the workspace validator tests. It produces the smallest workspace
 * that satisfies every validator rule (FIX-REPO-001 layout and pins, FIX-REPO-003 package
 * contract, FIX-REPO-002 deployables); tests then mutate one aspect and assert the matching
 * stable code.
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import {
  APPROVED_DEPLOYABLES,
  APPROVED_WORKSPACE_GLOBS,
  DEPLOYABLE_TSCONFIG_PRESET,
  REQUIRED_ROOT_SCRIPTS,
  REQUIRED_TOP_LEVEL_DIRS,
} from '../validate-workspace.mjs';

export const NODE_VERSION = '24.21.0';
export const TURBO_TASKS = [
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
export const PNPM_SETTINGS = 'engineStrict: true\nsaveExact: true\ncatalogMode: strict\n';

export function write(root, rel, content) {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), content);
}

export function editJson(root, rel, mutate) {
  const path = join(root, rel);
  const json = JSON.parse(readFileSync(path, 'utf8'));
  mutate(json);
  writeFileSync(path, JSON.stringify(json, null, 2));
}

export function workspaceYaml(globs, settings = PNPM_SETTINGS) {
  return `packages:\n${globs.map((glob) => `  - "${glob}"`).join('\n')}\n${settings}`;
}

/** A complete, valid workspace package manifest under the FIX-REPO-003 contract. */
export function examplePackage(name = '@fixora/example') {
  return {
    name,
    version: '0.0.0',
    private: true,
    type: 'module',
    exports: { '.': { types: './dist/index.d.ts', default: './dist/index.js' } },
    scripts: {
      build: 'tsc -p tsconfig.build.json',
      typecheck: 'tsc -p tsconfig.json --noEmit',
      lint: 'eslint .',
      test: 'vitest run',
    },
    devDependencies: {
      '@fixora/eslint-config': 'workspace:*',
      '@fixora/test-utils': 'workspace:*',
      '@fixora/tsconfig': 'workspace:*',
      eslint: 'catalog:',
      typescript: 'catalog:',
      vitest: 'catalog:',
    },
  };
}

/** A complete, valid deployable application manifest under the FIX-REPO-002 contract. */
export function deployablePackage(app) {
  const web = app.kind === 'web';
  return {
    name: app.name,
    version: '0.0.0',
    private: true,
    type: 'module',
    exports: {},
    scripts: web
      ? {
          dev: 'next dev',
          build: 'next build',
          start: 'next start',
          typecheck: 'next typegen && tsc -p tsconfig.json --noEmit',
          lint: 'eslint .',
        }
      : {
          build: 'tsc -p tsconfig.build.json',
          typecheck: 'tsc -p tsconfig.json --noEmit',
          lint: 'eslint .',
        },
    ...(web
      ? { dependencies: { next: 'catalog:', react: 'catalog:', 'react-dom': 'catalog:' } }
      : {}),
    devDependencies: {
      '@fixora/eslint-config': 'workspace:*',
      '@fixora/tsconfig': 'workspace:*',
      eslint: 'catalog:',
      typescript: 'catalog:',
    },
  };
}

/** Repository-relative paths of the eight deployables, in the validator's sorted order. */
export const DEPLOYABLE_PATHS = APPROVED_DEPLOYABLES.map((app) => `apps/${app.dir}`).sort();

/** Builds a minimal valid workspace in a temp dir, then applies an optional mutation. */
export function makeFixture(mutate) {
  const root = mkdtempSync(join(tmpdir(), 'fixora-ws-'));
  const scripts = Object.fromEntries(REQUIRED_ROOT_SCRIPTS.map((name) => [name, 'echo ok']));
  for (const task of TURBO_TASKS) scripts[task] = `turbo run ${task}`;
  scripts.lint = 'pnpm run workspace:validate && pnpm run lint:root && turbo run lint';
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
  write(root, 'packages/example/package.json', JSON.stringify(examplePackage(), null, 2));
  write(root, 'packages/example/tsconfig.json', '{ "extends": "@fixora/tsconfig/library.json" }\n');
  write(root, 'packages/example/src/index.ts', 'export {};\n');
  write(root, 'packages/example/src/index.test.ts', '// fixture test file\n');
  for (const app of APPROVED_DEPLOYABLES) {
    write(root, `apps/${app.dir}/package.json`, JSON.stringify(deployablePackage(app), null, 2));
    write(
      root,
      `apps/${app.dir}/tsconfig.json`,
      `{ "extends": "${DEPLOYABLE_TSCONFIG_PRESET[app.kind]}" }\n`,
    );
    write(root, `apps/${app.dir}/.env.example`, '# fixture environment template\n');
  }
  mutate?.(root);
  return root;
}
