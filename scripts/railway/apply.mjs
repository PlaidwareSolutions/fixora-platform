#!/usr/bin/env node
/**
 * FIX-DEP-001, decisions D1, D2, D4, D5, D8, D12 and D13 - apply and verify the Fixora Development
 * project on Railway from `deploy/railway/development.json`.
 *
 *   node scripts/railway/apply.mjs plan   [--manifest <path>] [--root <dir>]
 *   node scripts/railway/apply.mjs apply  [--manifest <path>] [--root <dir>]
 *   node scripts/railway/apply.mjs verify [--manifest <path>] [--root <dir>]
 *
 * Exit codes: 0 ok, 1 findings (or an incomplete apply), 2 usage error or guard refusal.
 *
 * Link guard (D1), before anything else: the workspace, project and environment IDs of the manifest
 * must all be set; then `railway link --workspace --project --environment` runs and
 * `railway status --json` must return exactly those IDs. Several CLI commands (`railway add`,
 * `railway environment config`) act only on the linked project, and this directory has been linked
 * to another client's project before; a null, mismatched or unreadable ID refuses with exit 2.
 *
 * `plan` reads the live project and prints the CLI calls `apply` would make; `apply` makes them in
 * order: the workspace hard limit (read back), missing resources (database templates as shipped,
 * empty services), the region, then one service's settings read back from
 * `railway environment config --json` to confirm the stored types before the rest, then the sources:
 * the web clients and `fixora-api` first, the two workers only once `fixora-api`'s latest deployment
 * succeeded (D8; run `apply` again after it does). `apply` never deletes, never unsets a setting and
 * never creates a domain or a TCP proxy. `verify` runs read-only commands only and applies the D13
 * rules (`rules.mjs`) to the live state.
 *
 * Every CLI call goes through an injectable runner, so the tests never call Railway. The script
 * never prints a variable value or raw CLI output: it parses in memory and prints service names,
 * setting paths, variable keys and pass or fail.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import {
  MANIFEST_PATH,
  SETTING_PATHS,
  checkManifest,
  checkService,
  checkServiceSet,
  formatFinding,
  getPath,
  loadContext,
  manifestIds,
  missingIds,
} from './rules.mjs';

const TAG = 'railway-apply';
const MODES = Object.freeze(['plan', 'apply', 'verify']);
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Connected only after `fixora-api`'s first healthy deployment has run the migrations (D8). */
export const AFTER_API = Object.freeze(['fixora-worker', 'fixora-ai-worker']);

/** The runner of the real CLI: argv in, exit status and stdout out; stderr is never read. */
export function createRunner() {
  return (args) => {
    const result = spawnSync('railway', args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 32 * 1024 * 1024,
    });
    return { status: result.status ?? 1, stdout: result.stdout ?? '' };
  };
}

class Refusal extends Error {
  constructor(message, exitCode) {
    super(message);
    this.exitCode = exitCode;
  }
}

/** The argv as printed: every variable value replaced, every argument with a space quoted. */
export function displayArgs(args) {
  const shown = [];
  for (let index = 0; index < args.length; index += 1) {
    shown.push(args[index]);
    if (args[index] === '--service-config' && index + 3 < args.length) {
      const [service, path, value] = args.slice(index + 1, index + 4);
      shown.push(service, path, path.startsWith('variables.') ? '<redacted>' : value);
      index += 3;
    }
  }
  return ['railway', ...shown].map((arg) => (/[\s"]/.test(arg) ? JSON.stringify(arg) : arg));
}

/** A label for a failed call: its leading command words and the service, never a value. */
function callLabel(args) {
  const words = [];
  for (const arg of args) {
    if (arg.startsWith('-') || !/^[\w-]+$/.test(arg) || words.length === 3) break;
    words.push(arg);
  }
  const at = args.findIndex((arg) => arg === '--service' || arg === '--service-config');
  return at === -1 ? words.join(' ') : `${words.join(' ')} (${args[at + 1]})`;
}

/** Calls the runner and parses JSON stdout in memory; a failure throws without the output. */
function runJson(runner, args) {
  const result = runner(args);
  if (result.status !== 0) {
    throw new Refusal(`${callLabel(args)} exited ${String(result.status)}`, 1);
  }
  try {
    return JSON.parse(result.stdout);
  } catch {
    throw new Refusal(`${callLabel(args)} returned output that is not JSON`, 1);
  }
}

function runQuiet(runner, args) {
  const result = runner(args);
  if (result.status !== 0) {
    throw new Refusal(`${callLabel(args)} exited ${String(result.status)}`, 1);
  }
  return result.stdout;
}

const firstString = (...values) => values.find((value) => typeof value === 'string' && value);

/**
 * The linked IDs in `railway status --json`. Several shapes are accepted (the project at the top or
 * under `project`; the workspace as `workspace` or the older `team`); an ID that cannot be found is
 * `undefined`, and the guard refuses.
 */
export function linkedIds(json) {
  const project = json?.project ?? json;
  return {
    workspace: firstString(
      json?.workspace?.id,
      json?.workspaceId,
      json?.team?.id,
      json?.teamId,
      project?.workspace?.id,
      project?.workspaceId,
      project?.team?.id,
      project?.teamId,
    ),
    project: firstString(json?.project?.id, json?.projectId, json?.project ? undefined : json?.id),
    environment: firstString(
      json?.environment?.id,
      json?.environmentId,
      json?.linkedEnvironment?.id,
      project?.environment?.id,
    ),
  };
}

/** D1: refuses (exit 2) unless the IDs are set and the linked project is exactly them. */
export function linkGuard(manifest, runner) {
  const missing = missingIds(manifest);
  if (missing.length > 0) {
    throw new Refusal(
      `the manifest's ${missing.join(', ')} ID(s) are not set; nothing was run (D1)`,
      2,
    );
  }
  const ids = manifestIds(manifest);
  const link = runner([
    'link',
    '--workspace',
    ids.workspace,
    '--project',
    ids.project,
    '--environment',
    ids.environment,
  ]);
  if (link.status !== 0) throw new Refusal('railway link failed (D1)', 2);
  const status = runner(['status', '--json']);
  let linked;
  try {
    if (status.status !== 0) throw new Error('status failed');
    linked = linkedIds(JSON.parse(status.stdout));
  } catch {
    throw new Refusal('railway status --json is unreadable (D1)', 2);
  }
  const wrong = Object.keys(ids).filter((field) => linked[field] !== ids[field]);
  if (wrong.length > 0) {
    throw new Refusal(`the linked ${wrong.join(', ')} ID(s) differ from the manifest (D1)`, 2);
  }
  return ids;
}

// ---------------------------------------------------------------------------------------------
// Reading the live project
// ---------------------------------------------------------------------------------------------

/** `{ id, name }` entries of `railway service list --json`, in its array or wrapped shapes. */
export function serviceEntries(json) {
  const list = Array.isArray(json)
    ? json
    : (json?.services?.edges ?? json?.services ?? json?.edges);
  if (!Array.isArray(list)) throw new Refusal('service list is not a list', 1);
  return list
    .map((entry) => entry?.node ?? entry?.service ?? entry)
    .filter((entry) => typeof entry?.id === 'string' && typeof entry?.name === 'string')
    .map(({ id, name }) => ({ id, name }));
}

/** The number of entries a `domain list`/`tcp-proxy list` JSON reports. */
export function listCount(json) {
  if (Array.isArray(json)) return json.length;
  if (json === null || typeof json !== 'object') throw new Refusal('list output is not JSON', 1);
  const arrays = Object.values(json).filter(Array.isArray);
  if (arrays.length > 0) return arrays.reduce((sum, list) => sum + list.length, 0);
  return Object.keys(json).length === 0 ? 0 : 1;
}

/** Entries of a networking map (`{ host: {...} }`) or list. */
function networkingCount(value) {
  if (value === undefined || value === null) return 0;
  if (Array.isArray(value)) return value.length;
  return typeof value === 'object' ? Object.keys(value).length : 1;
}

/** Regions with at least one replica in `deploy.multiRegionConfig`. */
export function liveRegions(config) {
  const regions = getPath(config, 'deploy.multiRegionConfig') ?? {};
  return Object.entries(regions)
    .filter(([, value]) => (value?.numReplicas ?? 0) > 0)
    .map(([region]) => region);
}

/** A variable as stored: a string, or `{ value }`. */
function variableValue(stored) {
  if (typeof stored === 'string') return stored;
  return typeof stored?.value === 'string' ? stored.value : undefined;
}

function normaliseSetting(path, value) {
  if (path === 'deploy.preDeployCommand' && Array.isArray(value) && value.length === 1) {
    return value[0];
  }
  return value ?? null;
}

function sameSetting(path, live, desired) {
  const a = normaliseSetting(path, live);
  if (Array.isArray(desired)) {
    return Array.isArray(a) && a.length === desired.length && desired.every((x) => a.includes(x));
  }
  return a === desired;
}

/**
 * Reads the live project with read-only commands: the service list, the environment configuration
 * and, per existing service, its domains and TCP proxies; and the workspace limit.
 */
export function readLive(runner, ids) {
  const scope = ['--project', ids.project, '--environment', ids.environment];
  const services = serviceEntries(runJson(runner, ['service', 'list', ...scope, '--json']));
  const config = runJson(runner, [
    'environment',
    'config',
    '--environment',
    ids.environment,
    '--json',
  ]);
  const byName = new Map();
  for (const { id, name } of services) {
    const settings = config?.services?.[id] ?? {};
    const domains =
      networkingCount(settings?.networking?.serviceDomains) +
      networkingCount(settings?.networking?.customDomains) +
      listCount(runJson(runner, ['domain', 'list', '--service', name, ...scope, '--json']));
    const tcpProxies =
      networkingCount(settings?.networking?.tcpProxies) +
      listCount(runJson(runner, ['tcp-proxy', 'list', '--service', name, ...scope, '--json']));
    byName.set(name, { id, settings, domains, tcpProxies });
  }
  const limit = runJson(runner, [
    'usage',
    'limit',
    'status',
    '--workspace',
    ids.workspace,
    '--target',
    'workspace',
    '--json',
  ]);
  return {
    services: byName,
    names: services.map((service) => service.name),
    hardLimit: hardLimitOf(limit),
  };
}

/** The hard limit in dollars in `usage limit status --json`, wherever it is nested. */
export function hardLimitOf(json) {
  if (json === null || typeof json !== 'object') return undefined;
  for (const [key, value] of Object.entries(json)) {
    if (/^hard(?:Limit)?$/i.test(key) && typeof value === 'number') return value;
  }
  for (const value of Object.values(json)) {
    const found = typeof value === 'object' ? hardLimitOf(value) : undefined;
    if (found !== undefined) return found;
  }
  return undefined;
}

/** A live service in the manifest's shape, so `checkService` judges it exactly as the manifest. */
export function normaliseLive(entry, desired) {
  const { settings } = entry;
  const regions = liveRegions(settings);
  const service = {
    name: desired.name,
    type: desired.type,
    region: regions.length === 1 ? regions[0] : regions.join(','),
    domains: Array.from({ length: entry.domains }, (_, index) => `domain ${String(index + 1)}`),
    tcpProxies: Array.from(
      { length: entry.tcpProxies },
      (_, index) => `proxy ${String(index + 1)}`,
    ),
    deploy: { sleepApplication: settings?.deploy?.sleepApplication ?? false },
  };
  if (desired.template !== undefined) return { ...service, template: desired.template };
  const variables = {};
  for (const [key, stored] of Object.entries(settings?.variables ?? {})) {
    variables[key] = variableValue(stored);
  }
  const read = (path) => normaliseSetting(path, getPath(settings, path));
  return {
    ...service,
    // The repository-only facts; Railway records the repository root, not the application path.
    path: desired.path,
    package: desired.package,
    source: {
      repo: getPath(settings, 'source.repo'),
      branch: getPath(settings, 'source.branch'),
      checkSuites: getPath(settings, 'source.checkSuites'),
      rootDirectory: getPath(settings, 'source.rootDirectory'),
    },
    build: { buildCommand: read('build.buildCommand'), watchPatterns: read('build.watchPatterns') },
    deploy: Object.fromEntries(
      SETTING_PATHS.filter((path) => path.startsWith('deploy.')).map((path) => [
        path.slice('deploy.'.length),
        read(path),
      ]),
    ),
    variables,
  };
}

/** The differences the per-service rules do not pin exactly: values, the branch, retries. */
function drift(live, desired) {
  const findings = [];
  const fail = (message) =>
    findings.push({ code: 'RAILWAY_DRIFT', service: desired.name, message });
  if (desired.template !== undefined) return findings;
  for (const path of ['source.repo', 'source.branch', 'deploy.restartPolicyMaxRetries']) {
    if (getPath(live, path) !== getPath(desired, path)) fail(`${path} differs from the manifest`);
  }
  for (const [key, value] of Object.entries(desired.variables)) {
    if (!Object.hasOwn(live.variables, key)) fail(`variable ${key} is missing`);
    else if (live.variables[key] !== value) fail(`variable ${key} differs from the manifest`);
  }
  for (const key of Object.keys(live.variables)) {
    if (!Object.hasOwn(desired.variables, key)) fail(`variable ${key} is not in the manifest`);
  }
  return findings;
}

/** D13 against the live project. */
export function verifyLive(live, manifest, context) {
  const scoped = { ...context, environment: manifest.environment.name };
  const findings = checkServiceSet(live.names, scoped);
  for (const desired of manifest.services) {
    const entry = live.services.get(desired.name);
    if (entry === undefined) continue;
    const normalised = normaliseLive(entry, desired);
    findings.push(...checkService(normalised, scoped), ...drift(normalised, desired));
  }
  for (const name of live.names) {
    if (!scoped.declared.has(name)) {
      findings.push({
        code: 'RAILWAY_SERVICE_SET',
        service: name,
        message: 'is not in the manifest',
      });
    }
  }
  if (live.hardLimit !== manifest.usageLimit.hardDollars) {
    findings.push({
      code: 'RAILWAY_USAGE_LIMIT',
      service: 'workspace',
      message: `the hard limit is not ${String(manifest.usageLimit.hardDollars)} dollars`,
    });
  }
  return findings;
}

// ---------------------------------------------------------------------------------------------
// Planning
// ---------------------------------------------------------------------------------------------

/** A setting as one `--service-config` value: strings as is, everything else as JSON. */
function configValue(value) {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

function usageActions(live, ids, manifest) {
  if (live.hardLimit === manifest.usageLimit.hardDollars) return [];
  return [
    [
      'usage',
      'limit',
      'set',
      '--workspace',
      ids.workspace,
      '--target',
      'workspace',
      '--hard',
      String(manifest.usageLimit.hardDollars),
      '--json',
    ],
  ];
}

function createActions(live, manifest) {
  return manifest.services
    .filter((service) => !live.services.has(service.name))
    .map((service) =>
      service.template === undefined
        ? ['add', '--service', service.name, '--json']
        : ['add', '--database', service.template, '--json'],
    );
}

function regionActions(live, ids, manifest) {
  const actions = [];
  for (const service of manifest.services) {
    const regions = liveRegions(live.services.get(service.name)?.settings);
    if (regions.length === 1 && regions[0] === service.region) continue;
    const others = regions.filter((region) => region !== service.region).map((r) => `${r}=0`);
    actions.push([
      'scale',
      '--project',
      ids.project,
      '--environment',
      ids.environment,
      '--service',
      service.name,
      `${service.region}=1`,
      ...others,
    ]);
  }
  return actions;
}

/** `[path, value]` pairs a service still needs, settings first, then variables. */
export function pendingSettings(service, settings, paths) {
  const pending = [];
  for (const path of paths) {
    const desired = getPath(service, path);
    // `null` means "unset"; apply never unsets, `verify` reports a stray value.
    if (desired === null || desired === undefined) continue;
    if (!sameSetting(path, getPath(settings, path), desired)) pending.push([path, desired]);
  }
  for (const [key, value] of Object.entries(service.variables ?? {})) {
    if (variableValue(settings?.variables?.[key]) !== value) {
      pending.push([`variables.${key}.value`, value]);
    }
  }
  return pending;
}

function editAction(ids, name, pending) {
  return [
    'environment',
    'edit',
    '--project',
    ids.project,
    '--environment',
    ids.environment,
    ...pending.flatMap(([path, value]) => ['--service-config', name, path, configValue(value)]),
    '--message',
    `FIX-DEP-001 apply ${name}`,
    '--json',
  ];
}

const DEPLOY_PATHS = SETTING_PATHS.filter((path) => !path.startsWith('source.'));
const SOURCE_PATHS = SETTING_PATHS.filter((path) => path.startsWith('source.'));

function settingActions(live, ids, manifest) {
  return manifest.services
    .filter((service) => service.template === undefined)
    .map((service) => ({
      name: service.name,
      pending: pendingSettings(service, live.services.get(service.name)?.settings, DEPLOY_PATHS),
    }))
    .filter(({ pending }) => pending.length > 0)
    .map(({ name, pending }) => ({ name, pending, args: editAction(ids, name, pending) }));
}

function sourceActions(live, ids, manifest) {
  const actions = [];
  for (const service of manifest.services.filter((entry) => entry.template === undefined)) {
    const settings = live.services.get(service.name)?.settings;
    const steps = [];
    let after = settings;
    if (getPath(settings, 'source.repo') !== service.source.repo) {
      steps.push([
        'service',
        'source',
        'connect',
        '--repo',
        service.source.repo,
        '--branch',
        service.source.branch,
        '--service',
        service.name,
        '--project',
        ids.project,
        '--environment',
        ids.environment,
        '--json',
      ]);
      after = { source: { repo: service.source.repo, branch: service.source.branch } };
    }
    const pending = pendingSettings({ ...service, variables: {} }, after, SOURCE_PATHS);
    if (pending.length > 0) steps.push(editAction(ids, service.name, pending));
    if (steps.length > 0) actions.push({ name: service.name, steps });
  }
  return actions;
}

// ---------------------------------------------------------------------------------------------
// Modes
// ---------------------------------------------------------------------------------------------

function planMode(live, ids, manifest, out) {
  const calls = [
    ...usageActions(live, ids, manifest),
    ...createActions(live, manifest),
    ...regionActions(live, ids, manifest),
    ...settingActions(live, ids, manifest).map((action) => action.args),
  ];
  const lines = calls.map((args) => displayArgs(args).join(' '));
  for (const action of sourceActions(live, ids, manifest)) {
    const note = AFTER_API.includes(action.name)
      ? "  # after fixora-api's first healthy deployment (D8)"
      : '';
    for (const step of action.steps) lines.push(`${displayArgs(step).join(' ')}${note}`);
  }
  for (const line of lines) out(`${TAG} PLAN ${line}`);
  out(`${TAG} plan: ${String(lines.length)} call(s)`);
  return 0;
}

/** The type of a stored setting matches the manifest's (arrays, numbers, booleans, strings). */
function storedTypeMatches(path, stored, desired) {
  const value = normaliseSetting(path, stored);
  if (Array.isArray(desired)) return Array.isArray(value);
  return typeof value === typeof desired;
}

function apiHealthy(runner, ids) {
  const json = runJson(runner, [
    'deployment',
    'list',
    '--service',
    'fixora-api',
    '--project',
    ids.project,
    '--environment',
    ids.environment,
    '--limit',
    '1',
    '--json',
  ]);
  const list = Array.isArray(json) ? json : (json?.deployments ?? []);
  return list[0]?.status === 'SUCCESS';
}

/** Renames a database template's service (`Postgres`) to the manifest's name (`postgres`). */
function renameService(runner, id, name) {
  runQuiet(runner, [
    'api',
    'mutation ($id: String!, $name: String!) { serviceUpdate(id: $id, input: { name: $name }) { id } }',
    '--raw-var',
    `id=${id}`,
    '--raw-var',
    `name=${name}`,
    '--compact',
  ]);
}

function applyMode(runner, ids, manifest, out) {
  const reread = () => readLive(runner, ids);
  let live = reread();

  for (const args of usageActions(live, ids, manifest)) {
    runQuiet(runner, args);
    out(`${TAG} APPLY workspace hard limit set`);
  }
  live = reread();
  if (live.hardLimit !== manifest.usageLimit.hardDollars) {
    throw new Refusal('the workspace hard limit did not read back as the manifest cap', 1);
  }

  for (const service of manifest.services.filter((entry) => !live.services.has(entry.name))) {
    const before = new Set(live.names);
    if (service.template === undefined) {
      runQuiet(runner, ['add', '--service', service.name, '--json']);
    } else {
      runQuiet(runner, ['add', '--database', service.template, '--json']);
      const created = serviceEntries(
        runJson(runner, [
          'service',
          'list',
          '--project',
          ids.project,
          '--environment',
          ids.environment,
          '--json',
        ]),
      ).filter((entry) => !before.has(entry.name));
      if (created.length !== 1) {
        throw new Refusal(`${service.name}: the new template service could not be identified`, 1);
      }
      if (created[0].name !== service.name) renameService(runner, created[0].id, service.name);
    }
    out(`${TAG} APPLY created ${service.name}`);
    live = reread();
  }
  const missing = manifest.services.filter((service) => !live.services.has(service.name));
  if (missing.length > 0) {
    throw new Refusal(`missing after creation: ${missing.map((s) => s.name).join(', ')}`, 1);
  }

  for (const args of regionActions(live, ids, manifest)) {
    runQuiet(runner, args);
    out(`${TAG} APPLY region set on ${args[args.indexOf('--service') + 1]}`);
  }

  const edits = settingActions(live, ids, manifest);
  const ordered = [
    ...edits.filter((edit) => edit.name === 'fixora-api'),
    ...edits.filter((edit) => edit.name !== 'fixora-api'),
  ];
  for (const [index, edit] of ordered.entries()) {
    runQuiet(runner, edit.args);
    out(`${TAG} APPLY ${String(edit.pending.length)} setting(s) on ${edit.name}`);
    if (index === 0) {
      // Stage one service, then confirm Railway stored the types before touching the rest.
      live = reread();
      const stored = live.services.get(edit.name).settings;
      const wrong = edit.pending
        .filter(([path]) => !path.startsWith('variables.'))
        .filter(([path, value]) => !storedTypeMatches(path, getPath(stored, path), value))
        .map(([path]) => path);
      const absent = edit.pending
        .filter(([path]) => path.startsWith('variables.'))
        .filter(
          ([path]) => variableValue(getPath(stored, path.slice(0, -'.value'.length))) === undefined,
        )
        .map(([path]) => path);
      if (wrong.length + absent.length > 0) {
        throw new Refusal(
          `${edit.name}: stored types differ for ${[...wrong, ...absent].join(', ')}; the other services were not changed`,
          1,
        );
      }
      out(`${TAG} APPLY stored types confirmed on ${edit.name}`);
    }
  }

  live = reread();
  let healthy;
  const pending = [];
  for (const action of sourceActions(live, ids, manifest)) {
    if (AFTER_API.includes(action.name)) {
      healthy ??= apiHealthy(runner, ids);
      if (!healthy) {
        pending.push(action.name);
        continue;
      }
    }
    for (const step of action.steps) runQuiet(runner, step);
    out(`${TAG} APPLY source of ${action.name} connected`);
  }
  if (pending.length > 0) {
    out(
      `${TAG} INCOMPLETE ${pending.join(', ')}: source waits for fixora-api's first healthy deployment (D8); run apply again`,
    );
    return 1;
  }
  out(`${TAG} apply: done; run verify`);
  return 0;
}

function verifyMode(runner, ids, manifest, context, out) {
  const findings = verifyLive(readLive(runner, ids), manifest, context);
  for (const item of findings) out(`${TAG} FAIL ${formatFinding(item)}`);
  out(
    findings.length === 0
      ? `${TAG} verify: pass (${String(manifest.services.length)} services)`
      : `${TAG} verify: ${String(findings.length)} finding(s)`,
  );
  return findings.length === 0 ? 0 : 1;
}

/**
 * Runs one mode; returns the exit code. `runner` is the CLI and `manifest` an already parsed manifest
 * (both injected by the tests), `out` the only output channel.
 */
export function main(
  argv,
  { runner = createRunner(), out = console.log, root = REPO_ROOT, manifest: injected } = {},
) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: { manifest: { type: 'string' }, root: { type: 'string' } },
    });
  } catch (error) {
    out(`${TAG} ERROR ${error.message}`);
    return 2;
  }
  const [mode, ...rest] = parsed.positionals;
  if (!MODES.includes(mode) || rest.length > 0) {
    out(`${TAG} ERROR usage: apply.mjs ${MODES.join('|')} [--manifest <path>] [--root <dir>]`);
    return 2;
  }
  const base = resolve(parsed.values.root ?? root);
  let manifest;
  try {
    manifest =
      injected === undefined
        ? JSON.parse(readFileSync(resolve(base, parsed.values.manifest ?? MANIFEST_PATH), 'utf8'))
        : structuredClone(injected);
  } catch {
    out(`${TAG} ERROR the manifest cannot be read as JSON`);
    return 2;
  }
  try {
    // D1 first: no CLI call, and no other work, before the IDs are set and the link is proven.
    const ids = linkGuard(manifest, runner);
    let context;
    try {
      context = loadContext(base);
    } catch (error) {
      throw new Refusal(`the repository references cannot be read: ${error.message}`, 2);
    }
    const findings = checkManifest(manifest, context);
    if (findings.length > 0) {
      for (const item of findings) out(`${TAG} FAIL ${formatFinding(item)}`);
      out(`${TAG} the manifest breaks ${String(findings.length)} rule(s); nothing was changed`);
      return 1;
    }
    if (mode === 'verify') return verifyMode(runner, ids, manifest, context, out);
    if (mode === 'plan') return planMode(readLive(runner, ids), ids, manifest, out);
    return applyMode(runner, ids, manifest, out);
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    out(`${TAG} ${error.exitCode === 2 ? 'REFUSED' : 'FAIL'} ${error.message}`);
    return error.exitCode;
  }
}

const invokedDirectly =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) process.exitCode = main(process.argv.slice(2));
