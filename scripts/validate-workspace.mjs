#!/usr/bin/env node
/**
 * Fixora workspace validator (FIX-REPO-001, extended by FIX-REPO-003 and FIX-REPO-002).
 *
 * Validates the monorepo structure and toolchain pins against the Repository & Workspace
 * Specification (docs/06-build/repository-workspace-specification.md) and the approved layout,
 * every workspace package's manifest against the shared package contract (private ESM,
 * exports map, workspace/catalog dependency protocols, shared tsconfig, required scripts), and
 * apps/ against the eight approved deployables (identity, closed exports, preset per kind,
 * environment template, never a dependency), and domains/ against the thirteen approved logical
 * domains (identity, layer layout, closed public boundary, manifest transcribed from the domain
 * specification and consistent with the canonical event registry, no dependency between domains).
 * It is intentionally dependency-free so it can run before any workspace package exists.
 *
 *   node scripts/validate-workspace.mjs [--root <dir>] [--json]
 *
 * Exit codes: 0 valid, 1 findings, 2 usage or unexpected error.
 * Every finding carries a stable machine-readable code (see scripts/README.md).
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { parseYamlSubset } from './manifest-yaml.mjs';

export const REQUIREMENT = 'FIX-REPO-001';

/** Only these globs may appear in pnpm-workspace.yaml (specification section 2). */
export const APPROVED_WORKSPACE_GLOBS = Object.freeze([
  'apps/*',
  'domains/*',
  'platform/*',
  'packages/*',
  'contracts/*',
  'tests/*',
]);

/** Top-level directories that must exist (specification section 2). */
export const REQUIRED_TOP_LEVEL_DIRS = Object.freeze([
  'apps',
  'domains',
  'platform',
  'contracts',
  'packages',
  'docs',
  'tests',
  'scripts',
]);

export const REQUIRED_ROOT_FILES = Object.freeze([
  'package.json',
  'pnpm-workspace.yaml',
  'pnpm-lock.yaml',
  'turbo.json',
  '.nvmrc',
  '.gitignore',
]);

/**
 * Root command contract (specification section 9) restricted to the commands FIX-REPO-001
 * implements plus those later requirements have delivered: `db:migrate` and `db:validate`
 * (FIX-DATA-002), `secrets:scan` and `bundles:check` (FIX-SEC-001), `contracts:validate`
 * (FIX-API-002). `events:validate` (FIX-EVT-001) is an implemented root command that this list does
 * not yet require.
 */
export const REQUIRED_ROOT_SCRIPTS = Object.freeze([
  'lint',
  'lint:root',
  'format',
  'format:check',
  'typecheck',
  'test',
  'test:architecture',
  'test:integration',
  'test:contract',
  'test:e2e',
  'build',
  'dev',
  'db:migrate',
  'db:validate',
  'workspace:validate',
  'workspace:test',
  'secrets:scan',
  'bundles:check',
  'contracts:validate',
]);

export const REQUIRED_PNPM_SETTINGS = Object.freeze({
  engineStrict: 'true',
  saveExact: 'true',
  catalogMode: 'strict',
});

/** Environment files must never be committed; templates must stay committable. */
export const REQUIRED_GITIGNORE_PATTERNS = Object.freeze(['.env', '.env.*', '!.env.example']);

export const PACKAGE_SCOPE = '@fixora/';
export const DOMAIN_PACKAGE_PREFIX = '@fixora/domain-';

/** Build/test tooling packages: allowed in devDependencies only, never at runtime (FIX-REPO-003). */
export const TOOLING_PACKAGES = Object.freeze([
  '@fixora/tsconfig',
  '@fixora/eslint-config',
  '@fixora/test-utils',
]);

/** Every workspace package must define these scripts; `build`, `typecheck` and `test` are conditional. */
export const REQUIRED_PACKAGE_SCRIPTS = Object.freeze(['lint']);

export const WORKSPACE_PROTOCOL = 'workspace:*';
export const TSCONFIG_PRESET_PREFIX = '@fixora/tsconfig/';

/**
 * The eight approved deployable applications (Architecture Constitution section 27, Claude Build
 * System Reference section 3, Railway + Cloudflare Deployment Manifest section 13), FIX-REPO-002.
 * A new deployable is a material architecture change that requires an ADR (Constitution section
 * 31) and is added here only once approved. `service` is the Railway service the directory
 * deploys to; `kind` selects the TypeScript preset the application must extend.
 */
export const APPROVED_DEPLOYABLES = Object.freeze(
  [
    { dir: 'homeowner', name: '@fixora/homeowner-web', service: 'homeowner-web', kind: 'web' },
    { dir: 'technician', name: '@fixora/technician-web', service: 'technician-web', kind: 'web' },
    { dir: 'operations', name: '@fixora/operations-web', service: 'operations-web', kind: 'web' },
    { dir: 'contractor', name: '@fixora/contractor-web', service: 'contractor-web', kind: 'web' },
    { dir: 'management', name: '@fixora/management-web', service: 'management-web', kind: 'web' },
    { dir: 'api', name: '@fixora/api', service: 'fixora-api', kind: 'api' },
    { dir: 'worker', name: '@fixora/worker', service: 'fixora-worker', kind: 'worker' },
    { dir: 'ai-worker', name: '@fixora/ai-worker', service: 'fixora-ai-worker', kind: 'worker' },
  ].map(Object.freeze),
);

/** TypeScript preset per deployable kind: web clients build with Next.js, processes with tsc. */
export const DEPLOYABLE_TSCONFIG_PRESET = Object.freeze({
  web: '@fixora/tsconfig/next.json',
  api: '@fixora/tsconfig/node.json',
  worker: '@fixora/tsconfig/node.json',
});

/**
 * The thirteen approved logical domains (Architecture Constitution section 4, Repository &
 * Workspace Specification sections 2, 4 and 5, Data Architecture section 3), FIX-REPO-004. They
 * are ownership boundaries inside the modular monolith, never thirteen deployables. `schema` is
 * the owning PostgreSQL schema and `spec` the domain architecture specification the manifest is
 * transcribed from. Changing domain ownership requires an ADR (Constitution section 31).
 */
export const APPROVED_DOMAINS = Object.freeze(
  [
    {
      dir: 'customer-identity',
      title: 'Customer & Identity',
      schema: 'identity',
      spec: 'docs/04-domains/01-customer-identity.md',
    },
    {
      dir: 'home-intelligence',
      title: 'Home Intelligence',
      schema: 'home',
      spec: 'docs/04-domains/02-home-intelligence.md',
    },
    {
      dir: 'diagnosis-ai',
      title: 'Diagnosis & AI',
      schema: 'diagnosis',
      spec: 'docs/04-domains/03-diagnosis-ai.md',
    },
    {
      dir: 'marketplace-supply',
      title: 'Marketplace Supply',
      schema: 'supply',
      spec: 'docs/04-domains/04-marketplace-supply.md',
    },
    {
      dir: 'marketplace-fulfillment',
      title: 'Marketplace Fulfillment',
      schema: 'fulfillment',
      spec: 'docs/04-domains/05-marketplace-fulfillment.md',
    },
    {
      dir: 'service-execution',
      title: 'Service Execution',
      schema: 'service',
      spec: 'docs/04-domains/06-service-execution.md',
    },
    {
      dir: 'commerce',
      title: 'Commerce',
      schema: 'commerce',
      spec: 'docs/04-domains/07-commerce.md',
    },
    {
      dir: 'trust-risk',
      title: 'Trust & Risk',
      schema: 'risk',
      spec: 'docs/04-domains/08-trust-risk.md',
    },
    {
      dir: 'engagement',
      title: 'Engagement',
      schema: 'engagement',
      spec: 'docs/04-domains/09-engagement.md',
    },
    {
      dir: 'growth',
      title: 'Growth & Demand Orchestration',
      schema: 'growth',
      spec: 'docs/04-domains/10-growth.md',
    },
    {
      dir: 'operations',
      title: 'Operations',
      schema: 'operations',
      spec: 'docs/04-domains/11-operations.md',
    },
    {
      dir: 'intelligence',
      title: 'Intelligence Platform',
      schema: 'intelligence',
      spec: 'docs/04-domains/12-intelligence.md',
    },
    {
      dir: 'ecosystem',
      title: 'Ecosystem Platform',
      schema: 'ecosystem',
      spec: 'docs/04-domains/13-ecosystem.md',
    },
  ].map((domain) => Object.freeze({ ...domain, name: `${DOMAIN_PACKAGE_PREFIX}${domain.dir}` })),
);

/**
 * Domain package internals (specification section 5) live under `src/`. A file inside a layer
 * must sit in one of that layer's leaf directories; `contracts/` holds the two entry points.
 */
export const DOMAIN_LAYERS = Object.freeze({
  domain: Object.freeze(['aggregates', 'entities', 'value-objects', 'state-machines', 'errors']),
  application: Object.freeze(['commands', 'queries', 'ports']),
  infrastructure: Object.freeze(['repositories', 'projections']),
});

/**
 * The optional flat directory of a domain's code policy definitions (ADR-0010 PE-17, FIX-RISK-002
 * decision D17): `src/policies/` holds `.ts` modules directly, no subdirectory, checked by the
 * architecture rules `ARCH_POLICY_PURITY` and `ARCH_POLICY_DEFINITION_SNAPSHOT`. It is not a layer,
 * so it is never required. The Repository & Workspace Specification sentence is open decision
 * OD-RISK-002-02.
 */
export const DOMAIN_POLICY_DIRECTORY = 'policies';
const POLICY_MODULE = /^[a-z0-9][a-z0-9.-]*\.ts$/;

/**
 * The only entry points a domain package exposes: exports subpath -> file under src/contracts/.
 * `.` (the public facade) and `./events` are required. `./application` is optional (FIX-ID-002
 * decision D5, owner-visible as OD-ID-002-04): the composition-root entry whose commands run in the
 * caller's request transaction, importable only from the source of a deployable under `apps/`
 * (`ARCH_DOMAIN_APPLICATION_IMPORT`).
 */
export const DOMAIN_CONTRACT_ENTRIES = Object.freeze({
  '.': 'public',
  './events': 'events',
  './application': 'application',
});

/** The entries of `DOMAIN_CONTRACT_ENTRIES` a domain package may leave out. */
export const DOMAIN_OPTIONAL_CONTRACT_ENTRIES = Object.freeze(['./application']);

/** Domains compile as libraries; `node.json` is allowed once Node-dependent infrastructure exists. */
export const DOMAIN_TSCONFIG_PRESETS = Object.freeze([
  '@fixora/tsconfig/library.json',
  '@fixora/tsconfig/node.json',
]);

/** Manifest dependency vocabulary: specification section 6 and Constitution section 14, verbatim intent. */
export const DOMAIN_ALLOWED_DEPENDENCIES = Object.freeze([
  'own-internals',
  'other-domain-public-interface',
  'platform-abstractions',
]);
export const DOMAIN_FORBIDDEN_DEPENDENCIES = Object.freeze([
  'other-domain-repository',
  'other-domain-infrastructure',
  'other-domain-tables',
  'vendor-sdk',
]);

export const DOMAIN_MANIFEST_VERSION = 1;

/**
 * Canonical event registry the manifests are checked against. It stays the identity catalog; since
 * FIX-EVT-001 the machine-readable `contracts/events/registry.json` mirrors it (equality enforced by
 * `scripts/event-registry-mirror.test.mjs`) and adds registration status and contract files.
 */
export const EVENT_REGISTRY_PATH = 'docs/05-platform/canonical-event-registry.yaml';

const DOMAIN_DIRS = new Set(APPROVED_DOMAINS.map((domain) => domain.dir));
const EVENT_CONSTANT = /^[A-Z][A-Z0-9_]*$/;
const LAYER_PLACEHOLDERS = new Set(['.gitkeep', 'README.md']);

/**
 * Manifest keys with their expected shape: the Day-4 Target Architecture section 57 fields plus
 * `spec` (the specification transcribed) and `consumes_statement` (verbatim consumption-by-policy
 * text). A key ending in `?` may be absent; any other key is rejected.
 */
const MANIFEST_SHAPE = Object.freeze({
  domain: 'string',
  version: 'number',
  spec: 'string',
  purpose: 'string',
  owns: 'object',
  operations: 'object',
  publishes: 'list',
  consumes: 'list',
  consumes_statement: 'string?',
  sync_dependencies: 'list',
  allowed_dependencies: 'list',
  forbidden_dependencies: 'list',
  consistency: 'list',
  failure_mode: 'list',
  data_classification: 'list',
  manual_fallback: 'list',
  observability: 'object',
  future_extraction: 'list',
  ports: 'ports?',
});

/**
 * ADR-0011 Verification, "Declared ports" (FIX-HOME-006 decision D9): the optional manifest key
 * `ports` lists the synchronous cross-domain calls a domain makes, each `{ port, provider,
 * operation, kind }`, in the consumer's vocabulary (S2). The provider is an approved domain other
 * than the declaring one, and the operation is one of the provider manifest's queries (`kind:
 * query`) or commands (`kind: command`). A synchronous command is allowed only on this list, which
 * cites ADR-0011 S3: in Wave 1 it holds Trust & Risk `EvaluatePolicy` alone; the S3 manual-action
 * amendment (2026-12-01, FIX-OPS-002 Part 2) adds three owning-domain staff commands that only
 * Operations (`consumer`) may declare; the forwarded opt-out amendment (2026-12-02, FIX-ENG-007
 * Part B) adds Customer & Identity `RecordMarketingOptOut` for Engagement only. That Trust & Risk
 * declares no port, and that the declared port graph is acyclic (S4), are `ARCH_DOMAIN_CYCLE`'s.
 */
export const PORT_COMMAND_ALLOWLIST = Object.freeze([
  Object.freeze({ provider: 'trust-risk', operation: 'EvaluatePolicy', adr: 'ADR-0011 S3' }),
  // ADR-0011 amendment 2026-12-01 (FIX-OPS-002 Part 2): the manual-action execution, Operations
  // only, each the one owning-domain staff command of a declared manual-action kind (OD-W8-17 A)
  ...[
    ['marketplace-fulfillment', 'TakeOverServiceRequest'],
    ['service-execution', 'ConfirmRejectionPath'],
    ['service-execution', 'CloseWorkOrderAfterAssignmentEnded'],
  ].map(([provider, operation]) =>
    Object.freeze({
      consumer: 'operations',
      provider,
      operation,
      adr: 'ADR-0011 S3 manual-action amendment',
    }),
  ),
  // ADR-0011 amendment 2026-12-02 (FIX-ENG-007 Part B, plan D-11): the opt-out an unsubscribe link
  // asked for, forwarded by Engagement's job to Customer & Identity's own command; Engagement only
  Object.freeze({
    consumer: 'engagement',
    provider: 'customer-identity',
    operation: 'RecordMarketingOptOut',
    adr: 'ADR-0011 S3 forwarded opt-out amendment',
  }),
]);
export const PORT_KINDS = Object.freeze(['query', 'command']);
const PORT_KEYS = Object.freeze(['port', 'provider', 'operation', 'kind']);
const PORT_NAME = /^[A-Z][A-Za-z0-9]*$/;

const APP_PACKAGE_NAMES = new Set(APPROVED_DEPLOYABLES.map((app) => app.name));

const DEPENDENCY_FIELDS = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'optionalDependencies',
];
const CATALOG_PROTOCOL = /^catalog:[\w.-]*$/;
const TEST_FILE = /\.test\.(?:ts|mts|cts|js|mjs|cjs)$/;

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  '.turbo',
  'dist',
  'build',
  'coverage',
  '.next',
]);

/**
 * Directories the walkers never enter: the ignored names above, every dot-directory (tool state such
 * as `.turbo`, `.next` or Claude Code's isolated worktrees under `.claude/worktrees`) and any nested
 * git checkout, which is another repository, never part of this workspace (FIX-EVT-003 supporting fix).
 */
function isIgnoredDir(parent, name) {
  return IGNORED_DIRS.has(name) || name.startsWith('.') || existsSync(join(parent, name, '.git'));
}
const EXACT_VERSION = /^(\d+)\.(\d+)\.(\d+)$/;
const PNPM_EXACT_PIN = /^pnpm@\d+\.\d+\.\d+$/;

function readText(root, rel) {
  return readFileSync(join(root, rel), 'utf8');
}

function readJson(root, rel) {
  return JSON.parse(readText(root, rel));
}

function isDir(path) {
  return existsSync(path) && statSync(path).isDirectory();
}

/**
 * Minimal reader for pnpm-workspace.yaml: the `packages:` block list and top-level scalar
 * settings. It deliberately supports only the shape this repository uses.
 */
export function parseWorkspaceYaml(text) {
  const packages = [];
  const settings = {};
  let inPackages = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\s+#.*$/, '').trimEnd();
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    if (/^packages:\s*$/.test(line)) {
      inPackages = true;
      continue;
    }
    if (inPackages && /^\s+-\s+/.test(line)) {
      packages.push(line.replace(/^\s+-\s+/, '').replace(/^["']|["']$/g, ''));
      continue;
    }
    inPackages = false;
    const match = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    if (match) settings[match[1]] = match[2].replace(/^["']|["']$/g, '');
  }
  return { packages, settings };
}

/** Yields repository-relative paths of every package.json below `dir`, skipping ignored dirs. */
function* walkPackageJsons(root, dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!isIgnoredDir(dir, entry.name)) yield* walkPackageJsons(root, full);
    } else if (entry.name === 'package.json') {
      yield full
        .slice(root.length + 1)
        .split('\\')
        .join('/');
    }
  }
}

/** True when any test file exists below `dir`, skipping ignored directories. */
function hasTestFiles(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!isIgnoredDir(dir, entry.name) && hasTestFiles(join(dir, entry.name))) return true;
    } else if (TEST_FILE.test(entry.name)) {
      return true;
    }
  }
  return false;
}

/**
 * FIX-REPO-003 package contract, applied to every workspace package manifest:
 * private ES module with an exports map, internal dependencies via `workspace:*`, tooling
 * packages in devDependencies only, external dependencies via the pnpm catalog, a tsconfig that
 * extends the shared presets, and the scripts the root task graph relies on.
 */
function validateWorkspacePackage(root, rel, pkg, fail) {
  const manifest = `${rel}/package.json`;
  const pkgDir = join(root, rel);

  if (pkg.private !== true) {
    fail(
      'REPO_PACKAGE_NOT_PRIVATE',
      'workspace packages are never published and must set "private": true',
      manifest,
    );
  }
  if (pkg.type !== 'module') {
    fail(
      'REPO_PACKAGE_TYPE_MODULE',
      'workspace packages are ES modules and must set "type": "module"',
      manifest,
    );
  }
  if (pkg.exports === undefined || pkg.exports === null || typeof pkg.exports === 'boolean') {
    fail(
      'REPO_PACKAGE_EXPORTS_MISSING',
      'workspace packages must declare an "exports" map; consumers use public entry points only',
      manifest,
    );
  }

  for (const field of DEPENDENCY_FIELDS) {
    const deps = pkg[field];
    if (!deps || typeof deps !== 'object') continue;
    for (const [name, spec] of Object.entries(deps)) {
      if (name.startsWith(PACKAGE_SCOPE)) {
        if (spec !== WORKSPACE_PROTOCOL) {
          fail(
            'REPO_PACKAGE_INTERNAL_DEP_PROTOCOL',
            `${field}.${name} must use "${WORKSPACE_PROTOCOL}" (found ${JSON.stringify(spec)})`,
            manifest,
          );
        }
        if (APP_PACKAGE_NAMES.has(name)) {
          fail(
            'REPO_APP_AS_DEPENDENCY',
            `${field}.${name} names a deployable application; applications are never dependencies of another workspace`,
            manifest,
          );
        }
        if (TOOLING_PACKAGES.includes(name) && field !== 'devDependencies') {
          fail(
            'REPO_PACKAGE_TOOLING_DEP_NOT_DEV',
            `${name} is build/test tooling and may only appear in devDependencies (found in ${field})`,
            manifest,
          );
        }
      } else if (typeof spec !== 'string' || !CATALOG_PROTOCOL.test(spec)) {
        fail(
          'REPO_PACKAGE_EXTERNAL_DEP_PROTOCOL',
          `${field}.${name} must reference the pnpm catalog ("catalog:") so one version exists repository-wide (found ${JSON.stringify(spec)})`,
          manifest,
        );
      }
    }
  }

  const scripts = pkg.scripts ?? {};
  const required = [...REQUIRED_PACKAGE_SCRIPTS];
  if (isDir(join(pkgDir, 'src'))) required.push('build', 'typecheck');
  if (hasTestFiles(pkgDir)) required.push('test');
  for (const name of required) {
    if (typeof scripts[name] !== 'string' || !scripts[name].trim()) {
      fail(
        'REPO_PACKAGE_SCRIPT_MISSING',
        `workspace package must define a "${name}" script`,
        manifest,
      );
    }
  }

  const tsconfigPath = join(pkgDir, 'tsconfig.json');
  if (existsSync(tsconfigPath)) {
    const tsconfigRel = `${rel}/tsconfig.json`;
    try {
      const tsconfig = JSON.parse(readFileSync(tsconfigPath, 'utf8'));
      const extendsPreset =
        typeof tsconfig.extends === 'string' && tsconfig.extends.startsWith(TSCONFIG_PRESET_PREFIX);
      if (pkg.name !== '@fixora/tsconfig' && !extendsPreset) {
        fail(
          'REPO_PACKAGE_TSCONFIG_EXTENDS',
          `tsconfig.json must extend a preset from ${TSCONFIG_PRESET_PREFIX} (found ${JSON.stringify(tsconfig.extends)})`,
          tsconfigRel,
        );
      }
    } catch (error) {
      fail(
        'REPO_PACKAGE_TSCONFIG_INVALID',
        `tsconfig.json is not valid JSON: ${error.message}`,
        tsconfigRel,
      );
    }
  }
}

/** Repository-relative paths of every file below `dir` (ignored directories skipped). */
function* walkFiles(root, dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!isIgnoredDir(dir, entry.name)) yield* walkFiles(root, full);
    } else {
      yield full
        .slice(root.length + 1)
        .split('\\')
        .join('/');
    }
  }
}

const isStringList = (value) =>
  Array.isArray(value) && value.every((item) => typeof item === 'string' && item.trim() !== '');
const duplicates = (items) => items.filter((item, index) => items.indexOf(item) !== index);

/**
 * Reads the canonical event registry the domain manifests are checked against. Returns
 * `{ owners: Map<constant, owner> }` or `null` after reporting the failure.
 */
function readEventRegistry(root, fail) {
  const path = join(root, EVENT_REGISTRY_PATH);
  if (!existsSync(path)) {
    fail(
      'REPO_DOMAIN_EVENT_REGISTRY',
      'canonical event registry is missing; domain manifests cannot be checked',
      EVENT_REGISTRY_PATH,
    );
    return null;
  }
  try {
    const registry = parseYamlSubset(readFileSync(path, 'utf8'));
    if (!Array.isArray(registry?.events)) throw new Error('top-level "events" list is missing');
    const owners = new Map();
    // FIX-SVC-006 (the first second-version entry, contracts/events/README.md): a constant may
    // appear once per version; every version of a constant has the same owner
    const versions = new Set();
    for (const event of registry.events) {
      if (typeof event?.constant !== 'string' || typeof event.owner !== 'string')
        throw new Error('every registry entry needs "constant" and "owner"');
      const version = Number(event.version ?? 1);
      if (!Number.isInteger(version) || version < 1)
        throw new Error(`constant ${event.constant} has no valid version`);
      const key = `${event.constant}@${String(version)}`;
      if (versions.has(key))
        throw new Error(`duplicate constant ${event.constant} version ${String(version)}`);
      versions.add(key);
      if (owners.has(event.constant) && owners.get(event.constant) !== event.owner)
        throw new Error(`constant ${event.constant} has versions with different owners`);
      owners.set(event.constant, event.owner);
    }
    return { owners };
  } catch (error) {
    fail(
      'REPO_DOMAIN_EVENT_REGISTRY',
      `canonical event registry is not readable: ${error.message}`,
      EVENT_REGISTRY_PATH,
    );
    return null;
  }
}

/**
 * FIX-REPO-004 manifest contract: every Day-4 section 57 field present with the expected shape,
 * identity fields equal to the approved domain table, published events equal to the registry's
 * events for this owner, consumed events registered, dependency vocabulary exact.
 */
function validateDomainManifest(domain, manifest, registry, fail) {
  const path = `domains/${domain.dir}/manifest.yaml`;
  const invalid = (message) => fail('REPO_DOMAIN_MANIFEST_INVALID', message, path);

  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    invalid('manifest must be a YAML map');
    return;
  }
  for (const key of Object.keys(manifest)) {
    if (!Object.hasOwn(MANIFEST_SHAPE, key)) invalid(`unknown key "${key}"`);
  }
  let shapeOk = true;
  for (const [key, shape] of Object.entries(MANIFEST_SHAPE)) {
    const optional = shape.endsWith('?');
    const kind = shape.replace('?', '');
    const value = manifest[key];
    if (value === undefined) {
      if (!optional) {
        invalid(`required key "${key}" is missing`);
        shapeOk = false;
      }
      continue;
    }
    const ok =
      kind === 'string'
        ? typeof value === 'string' && value.trim() !== ''
        : kind === 'number'
          ? typeof value === 'number'
          : kind === 'list'
            ? isStringList(value)
            : kind === 'ports'
              ? Array.isArray(value)
              : typeof value === 'object' && value !== null && !Array.isArray(value);
    if (!ok) {
      invalid(
        `"${key}" must be a ${kind === 'list' ? 'list of non-empty strings' : kind === 'ports' ? 'list of ports' : kind}`,
      );
      shapeOk = false;
    }
  }
  if (!shapeOk) return;

  if (manifest.version !== DOMAIN_MANIFEST_VERSION)
    invalid(
      `"version" must be ${DOMAIN_MANIFEST_VERSION} (found ${JSON.stringify(manifest.version)})`,
    );
  const { owns, operations, observability } = manifest;
  if (typeof owns.schema !== 'string' || !isStringList(owns.entities) || owns.entities.length === 0)
    invalid('"owns" must contain "schema" (string) and a non-empty "entities" list');
  for (const key of ['commands', 'queries', 'jobs']) {
    if (!isStringList(operations[key]))
      invalid(`"operations.${key}" must be a list of non-empty strings`);
    else if (key !== 'jobs' && operations[key].length === 0)
      invalid(`"operations.${key}" must not be empty`);
  }
  if (typeof observability.domain !== 'string') invalid('"observability.domain" must be a string');
  for (const key of [
    'sync_dependencies',
    'consistency',
    'failure_mode',
    'data_classification',
    'manual_fallback',
    'future_extraction',
  ]) {
    if (manifest[key].length === 0) invalid(`"${key}" must not be empty`);
  }
  for (const [key, values] of [
    ['owns.entities', owns.entities],
    ['operations.commands', operations.commands],
    ['operations.queries', operations.queries],
    ['operations.jobs', operations.jobs],
  ]) {
    if (Array.isArray(values)) {
      for (const dupe of new Set(duplicates(values)))
        invalid(`"${key}" lists ${dupe} more than once`);
    }
  }

  const identity = (field, actual, expected) => {
    if (actual !== expected)
      fail(
        'REPO_DOMAIN_MANIFEST_IDENTITY',
        `"${field}" must be ${JSON.stringify(expected)} for domains/${domain.dir} (found ${JSON.stringify(actual)})`,
        path,
      );
  };
  identity('domain', manifest.domain, domain.dir);
  identity('spec', manifest.spec, domain.spec);
  identity('owns.schema', owns.schema, domain.schema);
  identity('observability.domain', observability.domain, domain.dir);

  const eventFail = (message) => fail('REPO_DOMAIN_MANIFEST_EVENT', message, path);
  for (const [key, values] of [
    ['publishes', manifest.publishes],
    ['consumes', manifest.consumes],
  ]) {
    for (const constant of values) {
      if (!EVENT_CONSTANT.test(constant))
        eventFail(
          `"${key}" entry ${JSON.stringify(constant)} is not an UPPER_SNAKE_CASE event constant`,
        );
    }
    for (const dupe of new Set(duplicates(values)))
      eventFail(`"${key}" lists ${dupe} more than once`);
  }
  if (registry) {
    const owned = new Set();
    for (const [constant, owner] of registry.owners) if (owner === domain.dir) owned.add(constant);
    for (const constant of manifest.publishes) {
      if (!registry.owners.has(constant))
        eventFail(
          `"publishes" names ${constant}, which the canonical event registry does not contain`,
        );
      else if (registry.owners.get(constant) !== domain.dir)
        eventFail(
          `"publishes" names ${constant}, which the registry assigns to ${registry.owners.get(constant)}, not ${domain.dir}`,
        );
    }
    for (const constant of owned) {
      if (!manifest.publishes.includes(constant))
        eventFail(`the registry assigns ${constant} to ${domain.dir} but "publishes" omits it`);
    }
    for (const constant of manifest.consumes) {
      if (!registry.owners.has(constant))
        eventFail(
          `"consumes" names ${constant}, which the canonical event registry does not contain`,
        );
    }
  }

  const vocabulary = (key, expected) => {
    const actual = manifest[key];
    const same =
      actual.length === expected.length && expected.every((item) => actual.includes(item));
    if (!same)
      fail(
        'REPO_DOMAIN_MANIFEST_DEPENDENCY',
        `"${key}" must be exactly [${expected.join(', ')}] (found [${actual.join(', ')}])`,
        path,
      );
  };
  vocabulary('allowed_dependencies', DOMAIN_ALLOWED_DEPENDENCIES);
  vocabulary('forbidden_dependencies', DOMAIN_FORBIDDEN_DEPENDENCIES);
}

/**
 * FIX-REPO-004 domain package rules: domains/ holds exactly the thirteen approved domains, each
 * with its approved package name, the layer layout under src/, a closed public boundary (the two
 * contract entry points only), a library preset, no dependency on another domain package, and a
 * valid manifest.
 */
function validateDomains(root, fail) {
  const domainsDir = join(root, 'domains');
  if (isDir(domainsDir)) {
    for (const entry of readdirSync(domainsDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || isIgnoredDir(domainsDir, entry.name)) continue;
      if (!DOMAIN_DIRS.has(entry.name)) {
        fail(
          'REPO_DOMAIN_UNAPPROVED',
          `domains/${entry.name} is not one of the thirteen approved domains [${[...DOMAIN_DIRS].join(', ')}]; a new or renamed domain requires an ADR`,
          `domains/${entry.name}`,
        );
      }
    }
  }

  const registry = readEventRegistry(root, fail);
  const manifests = new Map();

  for (const domain of APPROVED_DOMAINS) {
    const rel = `domains/${domain.dir}`;
    const pkgDir = join(root, rel);
    if (!existsSync(join(pkgDir, 'package.json'))) {
      fail(
        'REPO_DOMAIN_MISSING',
        `approved domain ${domain.title} (${domain.name}) is missing`,
        `${rel}/package.json`,
      );
      continue;
    }
    let pkg;
    try {
      pkg = readJson(root, `${rel}/package.json`);
    } catch {
      continue; // already reported as REPO_PACKAGE_JSON_INVALID
    }
    if (pkg.name !== domain.name) {
      fail(
        'REPO_DOMAIN_NAME',
        `${rel} must be the package "${domain.name}" (found ${JSON.stringify(pkg.name)})`,
        `${rel}/package.json`,
      );
    }

    // Closed public boundary: the required contract entry points and, optionally, the application
    // entry, each compiled from src/contracts/; nothing else.
    const exportsOk =
      typeof pkg.exports === 'object' &&
      pkg.exports !== null &&
      !Array.isArray(pkg.exports) &&
      Object.keys(pkg.exports).every((subpath) =>
        Object.hasOwn(DOMAIN_CONTRACT_ENTRIES, subpath),
      ) &&
      Object.entries(DOMAIN_CONTRACT_ENTRIES).every(([subpath, file]) => {
        const entry = pkg.exports[subpath];
        if (entry === undefined && DOMAIN_OPTIONAL_CONTRACT_ENTRIES.includes(subpath)) return true;
        return (
          typeof entry === 'object' &&
          entry !== null &&
          entry.types === `./dist/contracts/${file}.d.ts` &&
          entry.default === `./dist/contracts/${file}.js`
        );
      });
    if (!exportsOk) {
      const describe = ([subpath, file]) => `"${subpath}" -> ./dist/contracts/${file}.js`;
      const entries = Object.entries(DOMAIN_CONTRACT_ENTRIES);
      fail(
        'REPO_DOMAIN_EXPORTS',
        `"exports" must expose exactly ${entries
          .filter(([subpath]) => !DOMAIN_OPTIONAL_CONTRACT_ENTRIES.includes(subpath))
          .map(describe)
          .join(' and ')}, and optionally ${entries
          .filter(([subpath]) => DOMAIN_OPTIONAL_CONTRACT_ENTRIES.includes(subpath))
          .map(describe)
          .join(' and ')}; domain internals are never importable`,
        `${rel}/package.json`,
      );
    }
    const exported =
      typeof pkg.exports === 'object' && pkg.exports !== null ? Object.keys(pkg.exports) : [];

    // No package-level dependency between domain packages (FIX-REPO-004; FIX-REPO-005 decides
    // how public-interface calls between modules are wired).
    for (const field of DEPENDENCY_FIELDS) {
      for (const name of Object.keys(pkg[field] ?? {})) {
        if (name.startsWith(DOMAIN_PACKAGE_PREFIX)) {
          fail(
            'REPO_DOMAIN_DEPENDENCY',
            `${field}.${name}: a domain package never depends on another domain package`,
            `${rel}/package.json`,
          );
        }
      }
    }

    const tsconfigRel = `${rel}/tsconfig.json`;
    if (!existsSync(join(root, tsconfigRel))) {
      fail(
        'REPO_DOMAIN_TSCONFIG_PRESET',
        `domain package has no tsconfig.json; it must extend one of ${DOMAIN_TSCONFIG_PRESETS.join(' or ')}`,
        tsconfigRel,
      );
    } else {
      try {
        const tsconfig = JSON.parse(readText(root, tsconfigRel));
        if (!DOMAIN_TSCONFIG_PRESETS.includes(tsconfig.extends)) {
          fail(
            'REPO_DOMAIN_TSCONFIG_PRESET',
            `domain package must extend one of ${DOMAIN_TSCONFIG_PRESETS.join(' or ')} (found ${JSON.stringify(tsconfig.extends)})`,
            tsconfigRel,
          );
        }
      } catch {
        // already reported as REPO_PACKAGE_TSCONFIG_INVALID
      }
    }

    // Layer layout under src/ (specification section 5).
    const layoutFail = (message, path) => fail('REPO_DOMAIN_LAYOUT', message, path);
    for (const layer of Object.keys(DOMAIN_LAYERS)) {
      if (!isDir(join(pkgDir, 'src', layer)))
        layoutFail(`layer directory src/${layer}/ is missing`, `${rel}/src/${layer}`);
    }
    if (!isDir(join(pkgDir, 'src', 'contracts')))
      layoutFail('layer directory src/contracts/ is missing', `${rel}/src/contracts`);
    for (const [subpath, file] of Object.entries(DOMAIN_CONTRACT_ENTRIES)) {
      if (DOMAIN_OPTIONAL_CONTRACT_ENTRIES.includes(subpath) && !exported.includes(subpath))
        continue;
      if (!existsSync(join(pkgDir, 'src', 'contracts', `${file}.ts`)))
        layoutFail(
          `contract entry src/contracts/${file}.ts is missing`,
          `${rel}/src/contracts/${file}.ts`,
        );
    }
    if (isDir(join(pkgDir, 'src'))) {
      for (const file of walkFiles(root, join(pkgDir, 'src'))) {
        const parts = file.slice(`${rel}/src/`.length).split('/');
        const [layer, second] = parts;
        if (layer === DOMAIN_POLICY_DIRECTORY) {
          if (parts.length !== 2 || !(POLICY_MODULE.test(second) || LAYER_PLACEHOLDERS.has(second)))
            layoutFail(
              `src/${DOMAIN_POLICY_DIRECTORY}/ holds flat lower-case .ts modules only, no subdirectory (ADR-0010 PE-17)`,
              file,
            );
          continue;
        }
        if (!Object.hasOwn(DOMAIN_LAYERS, layer)) {
          if (layer !== 'contracts')
            layoutFail(
              `src/${layer}/ is not a domain layer; use ${[...Object.keys(DOMAIN_LAYERS), 'contracts'].join(', ')}`,
              file,
            );
          continue;
        }
        if (parts.length === 2 && LAYER_PLACEHOLDERS.has(second)) continue;
        if (parts.length < 3 || !DOMAIN_LAYERS[layer].includes(second))
          layoutFail(
            `files in src/${layer}/ belong in one of [${DOMAIN_LAYERS[layer].join(', ')}]/`,
            file,
          );
      }
    }

    // Manifest.
    const manifestRel = `${rel}/manifest.yaml`;
    if (!existsSync(join(root, manifestRel))) {
      fail(
        'REPO_DOMAIN_MANIFEST_MISSING',
        'every domain commits a manifest.yaml (Repository & Workspace Specification section 5, Day-4 Target Architecture section 57)',
        manifestRel,
      );
      continue;
    }
    let manifest;
    try {
      manifest = parseYamlSubset(readText(root, manifestRel));
    } catch (error) {
      fail(
        'REPO_DOMAIN_MANIFEST_INVALID',
        `manifest.yaml is not readable: ${error.message}`,
        manifestRel,
      );
      continue;
    }
    validateDomainManifest(domain, manifest, registry, fail);
    manifests.set(domain.dir, manifest);
  }
  validateDomainPorts(manifests, fail);
}

/**
 * ADR-0011 Verification, "Declared ports" (`REPO_DOMAIN_MANIFEST_PORT`; FIX-HOME-006 D9): each
 * declared port is a map of exactly `port`, `provider`, `operation` and `kind`; the port name is
 * PascalCase and unique in its manifest; the provider is an approved domain other than the
 * declaring one; the operation is in the provider manifest's queries or commands, by kind; and a
 * `kind: command` port is on `PORT_COMMAND_ALLOWLIST`.
 */
function validateDomainPorts(manifests, fail) {
  for (const [dir, manifest] of manifests) {
    if (!manifest || typeof manifest !== 'object' || !Array.isArray(manifest.ports)) continue;
    const path = `domains/${dir}/manifest.yaml`;
    const portFail = (message) => fail('REPO_DOMAIN_MANIFEST_PORT', message, path);
    const names = new Set();
    manifest.ports.forEach((entry, index) => {
      const at = `ports[${String(index)}]`;
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        portFail(`${at} must be a map of ${PORT_KEYS.join(', ')}`);
        return;
      }
      const keys = Object.keys(entry);
      if (keys.length !== PORT_KEYS.length || !PORT_KEYS.every((key) => keys.includes(key))) {
        portFail(`${at} must have exactly the keys ${PORT_KEYS.join(', ')}`);
        return;
      }
      const { port, provider, operation, kind } = entry;
      if (typeof port !== 'string' || !PORT_NAME.test(port)) {
        portFail(`${at}.port must be a PascalCase name`);
      } else if (names.has(port)) {
        portFail(`${at}.port ${port} is declared more than once`);
      } else {
        names.add(port);
      }
      if (!PORT_KINDS.includes(kind)) {
        portFail(`${at}.kind must be one of ${PORT_KINDS.join(', ')}`);
        return;
      }
      if (typeof provider !== 'string' || !DOMAIN_DIRS.has(provider)) {
        portFail(`${at}.provider must be an approved domain (APPROVED_DOMAINS)`);
        return;
      }
      if (provider === dir) {
        portFail(`${at}.provider names the declaring domain; a port crosses to another domain`);
        return;
      }
      const providerManifest = manifests.get(provider);
      const operations =
        providerManifest && typeof providerManifest.operations === 'object'
          ? providerManifest.operations[kind === 'query' ? 'queries' : 'commands']
          : undefined;
      if (
        typeof operation !== 'string' ||
        !Array.isArray(operations) ||
        !operations.includes(operation)
      ) {
        portFail(
          `${at}.operation must be one of ${provider}'s ${kind === 'query' ? 'queries' : 'commands'} in its manifest`,
        );
        return;
      }
      if (
        kind === 'command' &&
        !PORT_COMMAND_ALLOWLIST.some(
          (allowed) =>
            allowed.provider === provider &&
            allowed.operation === operation &&
            (allowed.consumer === undefined || allowed.consumer === dir),
        )
      ) {
        portFail(
          `${at} is a synchronous command (kind: command) that is not on the ADR-0011 S3 allowlist (${PORT_COMMAND_ALLOWLIST.map((allowed) => `${allowed.provider} ${allowed.operation}`).join(', ')})`,
        );
      }
    });
  }
}

/**
 * Validate the workspace rooted at `rootInput`.
 * @returns {{ requirement: string, ok: boolean, root: string, rules: number,
 *            packages: string[], findings: {code: string, message: string, path?: string}[],
 *            context: {node: string, platform: string} }}
 */
export function validateWorkspace(rootInput) {
  const root = resolve(rootInput);
  const findings = [];
  const packages = [];
  let rules = 0;
  const fail = (code, message, path) => {
    findings.push(path ? { code, message, path } : { code, message });
  };

  // Rule: required root files exist.
  rules += 1;
  for (const file of REQUIRED_ROOT_FILES) {
    if (!existsSync(join(root, file)))
      fail('REPO_ROOT_FILE_MISSING', 'required root file is missing', file);
  }

  // Rule: required top-level directories exist.
  rules += 1;
  for (const dir of REQUIRED_TOP_LEVEL_DIRS) {
    if (!isDir(join(root, dir)))
      fail('REPO_TOP_LEVEL_DIR_MISSING', 'required top-level directory is missing', dir);
  }

  let pkg = null;
  if (existsSync(join(root, 'package.json'))) {
    try {
      pkg = readJson(root, 'package.json');
    } catch (error) {
      fail(
        'REPO_ROOT_FILE_INVALID',
        `package.json is not valid JSON: ${error.message}`,
        'package.json',
      );
    }
  }

  let turbo = null;
  if (existsSync(join(root, 'turbo.json'))) {
    try {
      turbo = readJson(root, 'turbo.json');
    } catch (error) {
      fail(
        'REPO_ROOT_FILE_INVALID',
        `turbo.json is not valid JSON: ${error.message}`,
        'turbo.json',
      );
    }
  }

  if (pkg) {
    // Rule: the root is private and never publishable.
    rules += 1;
    if (pkg.private !== true) {
      fail('REPO_ROOT_NOT_PRIVATE', 'root package.json must set "private": true', 'package.json');
    }

    // Rule: pnpm is pinned to an exact version.
    rules += 1;
    if (typeof pkg.packageManager !== 'string' || !PNPM_EXACT_PIN.test(pkg.packageManager)) {
      fail(
        'REPO_PACKAGE_MANAGER_PIN',
        `packageManager must be an exact pin of the form pnpm@x.y.z (found ${JSON.stringify(pkg.packageManager)})`,
        'package.json',
      );
    }

    // Rule: Node is pinned once in .nvmrc and mirrored exactly by engines and devEngines.
    rules += 1;
    if (existsSync(join(root, '.nvmrc'))) {
      const nvmrc = readText(root, '.nvmrc').trim();
      const version = EXACT_VERSION.exec(nvmrc);
      if (!version) {
        fail(
          'REPO_NODE_PIN',
          `.nvmrc must contain an exact Node version x.y.z (found ${JSON.stringify(nvmrc)})`,
          '.nvmrc',
        );
      } else {
        const expectedRange = `>=${nvmrc} <${Number(version[1]) + 1}`;
        const engines = pkg.engines?.node;
        if (engines !== expectedRange) {
          fail(
            'REPO_NODE_PIN',
            `engines.node must be ${JSON.stringify(expectedRange)} to match .nvmrc (found ${JSON.stringify(engines)})`,
            'package.json',
          );
        }
        const runtime = pkg.devEngines?.runtime;
        const runtimeOk =
          runtime &&
          runtime.name === 'node' &&
          runtime.version === nvmrc &&
          runtime.onFail === 'download';
        if (!runtimeOk) {
          fail(
            'REPO_NODE_PIN',
            `devEngines.runtime must be { "name": "node", "version": "${nvmrc}", "onFail": "download" } to match .nvmrc`,
            'package.json',
          );
        }
      }
    }

    // Rule: the root command contract is present.
    rules += 1;
    const scripts = pkg.scripts ?? {};
    for (const name of REQUIRED_ROOT_SCRIPTS) {
      if (typeof scripts[name] !== 'string' || !scripts[name].trim()) {
        fail(
          'REPO_ROOT_SCRIPT_MISSING',
          `root script "${name}" from the root command contract is missing`,
          'package.json',
        );
      }
    }

    // Rule: every root script that delegates to Turborepo names a task turbo.json defines.
    if (turbo) {
      rules += 1;
      const tasks = turbo.tasks ?? {};
      for (const [name, command] of Object.entries(scripts)) {
        for (const match of String(command).matchAll(/\bturbo run ([\w:.-]+)/g)) {
          if (!Object.hasOwn(tasks, match[1])) {
            fail(
              'REPO_TURBO_TASK_MISSING',
              `root script "${name}" runs turbo task "${match[1]}" which turbo.json does not define`,
              'turbo.json',
            );
          }
        }
      }
    }
  }

  if (existsSync(join(root, 'pnpm-workspace.yaml'))) {
    const { packages: globs, settings } = parseWorkspaceYaml(readText(root, 'pnpm-workspace.yaml'));

    // Rule: workspace globs are exactly the approved set.
    rules += 1;
    const expected = [...APPROVED_WORKSPACE_GLOBS].sort();
    const actual = [...globs].sort();
    if (JSON.stringify(expected) !== JSON.stringify(actual)) {
      fail(
        'REPO_WORKSPACE_GLOBS',
        `pnpm-workspace.yaml packages must be exactly [${APPROVED_WORKSPACE_GLOBS.join(', ')}] (found [${globs.join(', ')}])`,
        'pnpm-workspace.yaml',
      );
    }

    // Rule: strict, exact dependency settings are on.
    rules += 1;
    for (const [key, value] of Object.entries(REQUIRED_PNPM_SETTINGS)) {
      if (settings[key] !== value) {
        fail(
          'REPO_PNPM_SETTING',
          `pnpm-workspace.yaml must set ${key}: ${value} (found ${JSON.stringify(settings[key])})`,
          'pnpm-workspace.yaml',
        );
      }
    }
  }

  if (existsSync(join(root, '.gitignore'))) {
    // Rule: environment files are ignored, templates are not.
    rules += 1;
    const lines = new Set(
      readText(root, '.gitignore')
        .split(/\r?\n/)
        .map((line) => line.trim()),
    );
    for (const pattern of REQUIRED_GITIGNORE_PATTERNS) {
      if (!lines.has(pattern))
        fail(
          'REPO_GITIGNORE_PATTERN_MISSING',
          `.gitignore must contain the pattern "${pattern}"`,
          '.gitignore',
        );
    }
  }

  // Rule: every package.json lives exactly at <approved-dir>/<name>/package.json and uses the scope.
  rules += 1;
  // Rules (FIX-REPO-003): package manifest contract, dependency protocols, tooling dev-only,
  // required scripts, shared tsconfig preset.
  rules += 5;
  // Rule (FIX-REPO-002): deployable applications are never dependencies of another workspace.
  rules += 1;
  const approvedDirs = [...new Set(APPROVED_WORKSPACE_GLOBS.map((glob) => glob.split('/')[0]))];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || isIgnoredDir(root, entry.name)) continue;
    const top = entry.name;
    const topPath = join(root, top);

    if (!approvedDirs.includes(top)) {
      for (const nested of walkPackageJsons(root, topPath)) {
        fail(
          'REPO_PACKAGE_OUTSIDE_WORKSPACE',
          `package.json found outside the approved workspace directories [${approvedDirs.join(', ')}]`,
          nested,
        );
      }
      continue;
    }

    if (existsSync(join(topPath, 'package.json'))) {
      fail(
        'REPO_PACKAGE_OUTSIDE_WORKSPACE',
        `package.json may not sit directly in ${top}/; workspace packages live at ${top}/<name>/package.json`,
        `${top}/package.json`,
      );
    }

    for (const child of readdirSync(topPath, { withFileTypes: true })) {
      if (!child.isDirectory() || isIgnoredDir(topPath, child.name)) continue;
      const rel = `${top}/${child.name}`;
      const pkgDir = join(topPath, child.name);
      if (!existsSync(join(pkgDir, 'package.json'))) {
        for (const nested of walkPackageJsons(root, pkgDir)) {
          fail(
            'REPO_PACKAGE_OUTSIDE_WORKSPACE',
            `package.json found at an unsupported depth; workspace packages live exactly at ${top}/<name>/package.json`,
            nested,
          );
        }
        continue;
      }
      packages.push(rel);
      try {
        const workspacePkg = readJson(root, `${rel}/package.json`);
        if (typeof workspacePkg.name !== 'string' || !workspacePkg.name) {
          fail(
            'REPO_PACKAGE_NAME_MISSING',
            'workspace package has no "name"',
            `${rel}/package.json`,
          );
        } else if (!workspacePkg.name.startsWith(PACKAGE_SCOPE)) {
          fail(
            'REPO_PACKAGE_SCOPE',
            `workspace package name "${workspacePkg.name}" must use the ${PACKAGE_SCOPE} scope`,
            `${rel}/package.json`,
          );
        }
        validateWorkspacePackage(root, rel, workspacePkg, fail);
      } catch (error) {
        fail(
          'REPO_PACKAGE_JSON_INVALID',
          `package.json is not valid JSON: ${error.message}`,
          `${rel}/package.json`,
        );
      }
    }
  }

  // Rules (FIX-REPO-002): apps/ holds exactly the eight approved deployables, each with its
  // approved package identity, closed exports, the TypeScript preset for its kind and a
  // committed environment template.
  rules += 6;
  const appsDir = join(root, 'apps');
  if (isDir(appsDir)) {
    const approvedDirs = APPROVED_DEPLOYABLES.map((app) => app.dir);
    for (const entry of readdirSync(appsDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || isIgnoredDir(appsDir, entry.name)) continue;
      if (!approvedDirs.includes(entry.name)) {
        fail(
          'REPO_APP_UNAPPROVED',
          `apps/${entry.name} is not one of the eight approved deployables [${approvedDirs.join(', ')}]; a new deployable requires an ADR`,
          `apps/${entry.name}`,
        );
      }
    }
  }
  for (const app of APPROVED_DEPLOYABLES) {
    const rel = `apps/${app.dir}`;
    if (!existsSync(join(root, rel, 'package.json'))) {
      fail(
        'REPO_APP_MISSING',
        `approved deployable ${app.name} (Railway service ${app.service}) is missing`,
        `${rel}/package.json`,
      );
      continue;
    }
    let appPkg;
    try {
      appPkg = readJson(root, `${rel}/package.json`);
    } catch {
      continue; // already reported as REPO_PACKAGE_JSON_INVALID
    }
    if (appPkg.name !== app.name) {
      fail(
        'REPO_APP_NAME',
        `apps/${app.dir} must be the package "${app.name}" (found ${JSON.stringify(appPkg.name)})`,
        `${rel}/package.json`,
      );
    }
    const closed =
      typeof appPkg.exports === 'object' &&
      appPkg.exports !== null &&
      !Array.isArray(appPkg.exports) &&
      Object.keys(appPkg.exports).length === 0;
    if (!closed) {
      fail(
        'REPO_APP_EXPORTS_OPEN',
        'deployable applications are never imported; "exports" must be the empty object {}',
        `${rel}/package.json`,
      );
    }
    const preset = DEPLOYABLE_TSCONFIG_PRESET[app.kind];
    const tsconfigRel = `${rel}/tsconfig.json`;
    if (!existsSync(join(root, tsconfigRel))) {
      fail(
        'REPO_APP_TSCONFIG_PRESET',
        `${app.kind} deployable has no tsconfig.json; it must extend "${preset}"`,
        tsconfigRel,
      );
    } else {
      try {
        const tsconfig = JSON.parse(readText(root, tsconfigRel));
        if (tsconfig.extends !== preset) {
          fail(
            'REPO_APP_TSCONFIG_PRESET',
            `${app.kind} deployable must extend "${preset}" (found ${JSON.stringify(tsconfig.extends)})`,
            tsconfigRel,
          );
        }
      } catch {
        // already reported as REPO_PACKAGE_TSCONFIG_INVALID
      }
    }
    if (!existsSync(join(root, rel, '.env.example'))) {
      fail(
        'REPO_APP_ENV_TEMPLATE_MISSING',
        'every deployable commits a header-only .env.example (Repository & Workspace Specification section 8)',
        `${rel}/.env.example`,
      );
    }
  }

  // Rules (FIX-REPO-004): domains/ holds exactly the thirteen approved domains, each with its
  // approved package name, closed public boundary, library preset, no dependency on another
  // domain, the layer layout under src/, and a manifest that agrees with the approved domain table
  // and the canonical event registry.
  rules += 11;
  validateDomains(root, fail);

  return {
    requirement: REQUIREMENT,
    ok: findings.length === 0,
    root,
    rules,
    packages: packages.sort(),
    findings,
    context: { node: process.version, platform: process.platform },
  };
}

function usage() {
  return [
    `${REQUIREMENT} workspace validator`,
    '',
    'Usage: node scripts/validate-workspace.mjs [--root <dir>] [--json]',
    '',
    '  --root <dir>  repository root to validate (default: current directory)',
    '  --json        print the full result as JSON instead of human-readable lines',
    '  --help        show this message',
  ].join('\n');
}

export function main(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      root: { type: 'string', default: process.cwd() },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
    strict: true,
  });
  if (values.help) {
    console.log(usage());
    return 0;
  }

  const result = validateWorkspace(values.root);
  if (values.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    for (const finding of result.findings) {
      const where = finding.path ? `[${finding.path}] ` : '';
      console.error(`${REQUIREMENT} FAIL ${finding.code} ${where}${finding.message}`);
    }
    if (result.ok) {
      console.log(
        `${REQUIREMENT} OK workspace structure valid (${result.rules} rules, ${result.packages.length} workspace packages, node ${result.context.node})`,
      );
    } else {
      console.error(`${REQUIREMENT} FAIL ${result.findings.length} finding(s) in ${result.root}`);
    }
  }
  return result.ok ? 0 : 1;
}

const invokedDirectly =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(`${REQUIREMENT} ERROR ${error.message}`);
    console.error(usage());
    process.exitCode = 2;
  }
}
