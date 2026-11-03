/**
 * Fixture builder shared by the workspace validator tests. It produces the smallest workspace
 * that satisfies every validator rule (FIX-REPO-001 layout and pins, FIX-REPO-003 package
 * contract, FIX-REPO-002 deployables, FIX-REPO-004 domains and manifests); tests then mutate one
 * aspect and assert the matching stable code.
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import {
  APPROVED_DEPLOYABLES,
  APPROVED_DOMAINS,
  APPROVED_WORKSPACE_GLOBS,
  DEPLOYABLE_TSCONFIG_PRESET,
  DOMAIN_ALLOWED_DEPENDENCIES,
  DOMAIN_CONTRACT_ENTRIES,
  DOMAIN_OPTIONAL_CONTRACT_ENTRIES,
  DOMAIN_FORBIDDEN_DEPENDENCIES,
  DOMAIN_LAYERS,
  DOMAIN_MANIFEST_VERSION,
  EVENT_REGISTRY_PATH,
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

/** Repository-relative paths of the thirteen domains, in the validator's sorted order. */
export const DOMAIN_PATHS = APPROVED_DOMAINS.map((domain) => `domains/${domain.dir}`).sort();

/** The fixture registry holds one event per domain, owned by that domain. */
export const fixtureEvent = (domain) =>
  `${domain.dir.toUpperCase().replaceAll('-', '_')}_FIXTURE_EVENT`;

/** A canonical event registry in the shape of docs/05-platform/canonical-event-registry.yaml. */
export function fixtureRegistry(
  events = APPROVED_DOMAINS.map((domain) => ({
    constant: fixtureEvent(domain),
    owner: domain.dir,
  })),
) {
  return `version: 1\nevents:\n${events
    .map(
      ({ constant, owner }) =>
        `- constant: ${constant}\n  event_type: fixora.${owner.replaceAll('-', '_')}.${constant.toLowerCase()}\n  owner: ${owner}\n  version: 1\n  classification: business_fact\n`,
    )
    .join('')}`;
}

/** A complete, valid domain package manifest under the FIX-REPO-004 contract. */
export function domainPackage(domain) {
  return {
    name: domain.name,
    version: '0.0.0',
    private: true,
    type: 'module',
    exports: Object.fromEntries(
      requiredContractEntries().map(([subpath, file]) => [
        subpath,
        { types: `./dist/contracts/${file}.d.ts`, default: `./dist/contracts/${file}.js` },
      ]),
    ),
    scripts: {
      build: 'tsc -p tsconfig.build.json',
      typecheck: 'tsc -p tsconfig.json --noEmit',
      lint: 'eslint .',
    },
    devDependencies: {
      '@fixora/eslint-config': 'workspace:*',
      '@fixora/tsconfig': 'workspace:*',
      eslint: 'catalog:',
      typescript: 'catalog:',
    },
  };
}

/** Minimal block-style YAML emitter for fixture manifests: maps, lists of strings, quoted scalars. */
export function toYaml(value, indent = 0) {
  const pad = ' '.repeat(indent);
  if (Array.isArray(value)) {
    return value.length === 0
      ? ' []\n'
      : `\n${value.map((item) => `${pad}- ${scalar(item)}`).join('\n')}\n`;
  }
  if (value && typeof value === 'object') {
    return `${indent === 0 ? '' : '\n'}${Object.entries(value)
      .map(([key, item]) => {
        const nested = toYaml(item, indent + 2);
        return `${pad}${key}:${nested.startsWith('\n') || nested.startsWith(' []') ? nested : ` ${nested}`}`;
      })
      .join('')}`;
  }
  return `${scalar(value)}\n`;
}
const scalar = (value) =>
  typeof value === 'number' ? String(value) : `'${String(value).replaceAll("'", "''")}'`;

/**
 * A complete, valid manifest object for `domain`; `overrides` replaces top-level keys (a key set
 * to `undefined` is removed).
 */
export function domainManifest(domain, overrides = {}) {
  const consumes =
    domain.dir === APPROVED_DOMAINS[0].dir ? [] : [fixtureEvent(APPROVED_DOMAINS[0])];
  const manifest = {
    domain: domain.dir,
    version: DOMAIN_MANIFEST_VERSION,
    spec: domain.spec,
    purpose: `Fixture purpose for ${domain.title}.`,
    owns: { schema: domain.schema, entities: ['FixtureEntity'] },
    operations: { commands: ['DoFixture'], queries: ['GetFixture'], jobs: ['FixtureJob'] },
    publishes: [fixtureEvent(domain)],
    consumes,
    sync_dependencies: ['Fixture dependency statement.'],
    allowed_dependencies: [...DOMAIN_ALLOWED_DEPENDENCIES],
    forbidden_dependencies: [...DOMAIN_FORBIDDEN_DEPENDENCIES],
    consistency: ['Fixture consistency statement.'],
    failure_mode: ['Fixture failure statement.'],
    data_classification: ['Fixture sensitivity statement.'],
    manual_fallback: ['Fixture fallback statement.'],
    observability: { domain: domain.dir },
    future_extraction: ['Fixture extraction statement.'],
    ...overrides,
  };
  return Object.fromEntries(Object.entries(manifest).filter(([, value]) => value !== undefined));
}

/** Writes the domain package files for `domain` into the fixture; `overrides` adjust the manifest. */
export function writeDomain(root, domain, overrides = {}) {
  const rel = `domains/${domain.dir}`;
  write(root, `${rel}/package.json`, JSON.stringify(domainPackage(domain), null, 2));
  write(root, `${rel}/tsconfig.json`, '{ "extends": "@fixora/tsconfig/library.json" }\n');
  write(root, `${rel}/manifest.yaml`, toYaml(domainManifest(domain, overrides)));
  for (const layer of Object.keys(DOMAIN_LAYERS)) write(root, `${rel}/src/${layer}/.gitkeep`, '');
  for (const [, file] of requiredContractEntries())
    write(root, `${rel}/src/contracts/${file}.ts`, 'export {};\n');
}

/** The contract entries every domain package exposes; the optional `./application` is left out. */
function requiredContractEntries() {
  return Object.entries(DOMAIN_CONTRACT_ENTRIES).filter(
    ([subpath]) => !DOMAIN_OPTIONAL_CONTRACT_ENTRIES.includes(subpath),
  );
}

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
  write(root, EVENT_REGISTRY_PATH, fixtureRegistry());
  for (const domain of APPROVED_DOMAINS) writeDomain(root, domain);
  mutate?.(root);
  return root;
}
