#!/usr/bin/env node
/**
 * FIX-DEP-001, decisions D1, D2, D4, D5, D8, D12, D13 and D15 - apply and verify one Fixora project
 * on Railway from `deploy/railway/<environment>.json` (FIX-DEP-002 D3: Fixora Development and Fixora
 * Staging, one toolset with the environment as a parameter).
 *
 *   node scripts/railway/apply.mjs plan   [--environment <name> | --manifest <path>] [--root <dir>]
 *   node scripts/railway/apply.mjs apply  [--environment <name> | --manifest <path>] [--root <dir>]
 *   node scripts/railway/apply.mjs verify [--environment <name> | --manifest <path>] [--root <dir>]
 *
 * `--environment` is `development` (the default), `staging` or `production`; the manifest's own
 * environment must be the one named. Production (FIX-DEP-003) is refused, exit 2, after the IDs
 * check and before anything else while the owner has not set its region, budget or backup posture
 * (`productionUnset`). A `--manifest` file is checked in the place of `deploy/railway/<its
 * environment>.json`, whatever its own name. Exit codes: 0 ok, 1 findings (or an incomplete apply), 2 usage error or guard
 * refusal.
 *
 * Link guard (D1), before any other CLI call: the workspace, project and environment IDs of the
 * manifest must all be set, and the manifest must pass every rule (`rules.mjs`, the rules over all
 * of `deploy/railway/` and the edge configurations included; FIX-DEP-002), before the first call;
 * then `railway link --workspace --project --environment` runs in the environment's link directory,
 * and three things must hold: `railway status --json` names exactly the manifest's project (`id`,
 * and `name` its `project.name`) and workspace (`workspaceId`); the manifest's environment is one of
 * that project's (`environments.edges[].node.id`, its `node.name` the manifest's
 * `environment.name`; status names no linked environment); and the CLI's own link
 * record for exactly the link directory (`projects[<dir>]` in `~/.railway/config.json`, not an
 * ancestor's, which the CLI would otherwise inherit) holds the manifest's project and environment.
 * Several CLI commands (`railway add`, `railway environment config`) act only on the linked project,
 * and this directory has inherited another client's project before; a null, mismatched or
 * unreadable ID refuses with exit 2. Every mode re-links its directory: that changes the local CLI
 * state only, never the Railway project.
 *
 * The link directory (FIX-DEP-002 D3) is the repository root for `development`, so Development's
 * link is untouched, and `.railway-link/<environment>/` (git-ignored, created by the script) for any
 * other environment: a Staging run never re-links the root. For those runs the guard also reads the
 * root's link record before linking and refuses (exit 2) when the link changed it, or wrote no
 * record for the link directory itself (the CLI keyed it elsewhere).
 *
 * The project shares its workspace with other clients' projects, and Railway sets usage limits per
 * workspace, so this script never sets, changes or removes a usage limit and never calls
 * `railway usage` (D1). Cost is bounded by each service's resource ceilings (`limits`, written to
 * `deploy.limitOverride.containers`) and watched against the monitored budget by `spend.mjs` (D15).
 *
 * `plan` reads the live project and prints the CLI calls `apply` would make; `apply` makes them in
 * order: missing resources (database templates as shipped, empty services), then each service's
 * settings, resource ceilings, region and variables as one JSON patch on the stdin of
 * `railway environment edit` (CLI 5.71.0 ignores `--service-config` whenever stdin is not a
 * terminal), one service's read back from `railway environment config --json` to confirm the
 * stored types before the rest (the database templates get their ceilings and region only),
 * then the custom domains FIX-DEP-004 binds (D8 of that requirement: `railway domain <host> --port
 * <targetPort> --service --project --environment --json` on a public service, exactly the hostname
 * `deploy/cloudflare/<environment>.json` binds to its role, with the manifest's declared
 * `targetPort`, which equals the service's literal `PORT` variable written in its patch above; an
 * existing domain whose live target port differs, `null` included, gets `railway domain update
 * <host> --port <targetPort> --service --project --environment --json`; every created or updated
 * domain is read again, and a live target port other than the declared one stops apply, exit 1.
 * Amended at provisioning: Railway left the target port `null` without `--port`), then the
 * sources: the web clients and `fixora-api` first, the two workers only once
 * `fixora-api`'s latest deployment succeeded (D8; run `apply` again after it does). `apply` never
 * deletes, never unsets a setting, never creates a Railway-generated domain or a TCP proxy, and it
 * connects no source while any service has an undeclared domain or a TCP proxy (the database
 * templates ship with one; remove it first, D3). `verify` runs read-only commands only and applies
 * the D13 rules (`rules.mjs`) to the live state, each domain by hostname and kind. A service's
 * `sealedVariables` (FIX-HO-001 D8) are the owner's: never written, read live by presence only (never
 * reported as "not in the manifest"), and each one absent while the service's provider selector holds
 * its sealing value (`SEALED_SELECTORS`: `stytch`, `anthropic` on the AI worker, and
 * `DIAGNOSIS_PROCESSING=on` for the two R2 credentials) is `RAILWAY_DRIFT`; `apply` refuses only to
 * switch `DIAGNOSIS_PROCESSING` on before those two are sealed (FIX-DIAG-009 D-15, review M5).
 *
 * Every CLI call goes through an injectable runner, so the tests never call Railway; each call is
 * given its stdin explicitly (an edit its patch, every other call empty input), so none reads the
 * terminal. The script never prints a variable value or raw CLI output: it parses in memory and
 * prints service names, setting paths, variable keys and pass or fail.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import {
  LIMIT_SETTINGS,
  PRODUCTION,
  RAILWAY_ENVIRONMENTS,
  automaticDeploySettings,
  followsNoBranch,
  productionUnset,
  SEALED_SELECTORS,
  STORAGE_SEALED_NAMES,
  selectorHolds,
  customDomainsOf,
  isPort,
  SETTING_PATHS,
  checkManifest,
  checkService,
  checkServiceSet,
  formatFinding,
  sealedNamesOf,
  getPath,
  loadContext,
  manifestIds,
  manifestPathOf,
  missingIds,
  parseManifest,
  templateOfImage,
} from './rules.mjs';

const TAG = 'railway-apply';
const MODES = Object.freeze(['plan', 'apply', 'verify']);
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Where the Railway CLI keeps its directory links (`projects[<absolute dir>]`). */
export const RAILWAY_CONFIG_PATH = join(homedir(), '.railway', 'config.json');

/** Where an environment other than `development` keeps its CLI link (FIX-DEP-002 D3). */
export const LINK_DIR = '.railway-link';

/**
 * The directory whose CLI link an environment's runs use (FIX-DEP-002 D3): the repository root for
 * `development`, `.railway-link/<environment>/` below it for any other.
 */
export function linkDirOf(root, environment) {
  return environment === 'development' ? root : join(root, LINK_DIR, environment);
}

/** Connected only after `fixora-api`'s first healthy deployment has run the migrations (D8). */
export const AFTER_API = Object.freeze(['fixora-worker', 'fixora-ai-worker']);

/**
 * The runner of the real CLI, in `cwd` (the link directory of `linkDirOf`, which the guard links):
 * argv and stdin text in, exit status and stdout out; stderr is never read. stdin is always a pipe
 * holding `input` (empty unless given), never the terminal: `railway environment edit` reads its
 * patch from a stdin that is not a terminal, and no call may block on or read an inherited one.
 * `env`, when given, is the child's whole environment (the Cloudflare script passes its own without
 * `CLOUDFLARE_API_TOKEN`); otherwise the child inherits this process's. With `createDir`, `cwd`
 * (a link directory of FIX-DEP-002 D3, which the CLI cannot start in while it is missing) is
 * created at the first call, so a run refused before any call leaves nothing on disk.
 */
export function createRunner(cwd, { env, createDir = false } = {}) {
  let ready = !createDir;
  return (args, { input = '' } = {}) => {
    if (!ready) {
      try {
        mkdirSync(cwd, { recursive: true });
      } catch {
        throw new Refusal(
          `the link directory ${basename(cwd)} cannot be created; nothing was run`,
          2,
        );
      }
      ready = true;
    }
    const result = spawnSync('railway', args, {
      cwd,
      ...(env === undefined ? {} : { env }),
      encoding: 'utf8',
      input,
      stdio: ['pipe', 'pipe', 'ignore'],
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

/** The argv as printed, every argument with a space quoted. No argv carries a setting's value. */
export function displayArgs(args) {
  return ['railway', ...args].map((arg) => (/[\s"]/.test(arg) ? JSON.stringify(arg) : arg));
}

/**
 * An edit as printed: its argv, then its stdin patch by service name (never its ID, which a plan on
 * a fresh project does not have yet) and setting path, each value as JSON. Every variable value is
 * `<redacted>`.
 */
export function displayEdit(edit) {
  const settings = edit.pending.map(
    ([path, value]) =>
      `${path} ${path.startsWith('variables.') ? '<redacted>' : JSON.stringify(value)}`,
  );
  return `${displayArgs(edit.args).join(' ')} < patch ${edit.name}: ${settings.join(', ')}`;
}

/** A label for a failed call: its leading command words and the service, never a value. */
function callLabel(args) {
  const words = [];
  for (const arg of args) {
    if (arg.startsWith('-') || !/^[\w-]+$/.test(arg) || words.length === 3) break;
    words.push(arg);
  }
  const at = args.indexOf('--service');
  return at === -1 ? words.join(' ') : `${words.join(' ')} (${args[at + 1]})`;
}

/**
 * Calls the runner with `input` on stdin (empty unless given) and parses JSON stdout in memory; a
 * failure throws without the output.
 */
function runJson(runner, args, { input = '', label = callLabel(args) } = {}) {
  const result = runner(args, { input });
  if (result.status !== 0) {
    throw new Refusal(`${label} exited ${String(result.status)}`, 1);
  }
  try {
    return JSON.parse(result.stdout);
  } catch {
    throw new Refusal(`${label} returned output that is not JSON`, 1);
  }
}

function runQuiet(runner, args) {
  const result = runner(args, { input: '' });
  if (result.status !== 0) {
    throw new Refusal(`${callLabel(args)} exited ${String(result.status)}`, 1);
  }
  return result.stdout;
}

/**
 * The IDs in `railway status --json` (CLI 5.71.0): the project as `id` and its name as `name`, its
 * workspace as `workspaceId` and the project's environments as `environments.edges[].node.id`, each
 * with its `node.name` in `environmentNames`. Status names no linked environment; that is read from
 * the CLI's link record (`linkRecord`). A missing field is `undefined`, and the guard refuses.
 */
export function linkedIds(json) {
  const string = (value) => (typeof value === 'string' && value !== '' ? value : undefined);
  const edges = json?.environments?.edges;
  const nodes = (Array.isArray(edges) ? edges : [])
    .map((edge) => edge?.node)
    .filter((node) => typeof node?.id === 'string');
  return {
    workspace: string(json?.workspaceId),
    project: string(json?.id),
    name: string(json?.name),
    environments: nodes.map((node) => node.id),
    environmentNames: Object.fromEntries(nodes.map((node) => [node.id, string(node.name)])),
  };
}

/**
 * The CLI's link record for exactly `dir` in its config (`projects[<dir>]`, keyed by the absolute
 * directory `railway link` ran in), or `undefined`. An ancestor's record does not count, although
 * the CLI would fall back to it. Only `project` and `environment` are taken; nothing is printed.
 */
export function linkRecord(config, dir) {
  const projects = config?.projects;
  if (projects === null || typeof projects !== 'object') return undefined;
  let real = dir;
  try {
    real = realpathSync(dir);
  } catch {
    // The directory as given.
  }
  const record = Object.hasOwn(projects, dir)
    ? projects[dir]
    : Object.hasOwn(projects, real)
      ? projects[real]
      : undefined;
  if (record === null || typeof record !== 'object') return undefined;
  return { project: record.project, environment: record.environment };
}

/** The link record of `dir`, or `undefined` when there is none or the config cannot be read. */
function recordOf(configPath, dir) {
  try {
    return linkRecord(JSON.parse(readFileSync(configPath, 'utf8')), dir);
  } catch {
    return undefined;
  }
}

/** D1: refuses (exit 2), before any call, while the manifest's IDs are not all set. */
export function requireIds(manifest) {
  const missing = missingIds(manifest);
  if (missing.length > 0) {
    throw new Refusal(
      `the manifest's ${missing.join(', ')} ID(s) are not set; nothing was run (D1)`,
      2,
    );
  }
  return manifestIds(manifest);
}

/**
 * D1: refuses (exit 2) unless the IDs are set, `railway link` succeeds, the linked project and
 * workspace are exactly the manifest's, the linked project carries the manifest's project name and
 * the manifest's environment belongs to it under the manifest's environment name (FIX-DEP-002: an
 * ID pasted into the wrong environment's manifest is refused here, before any change), and the
 * CLI's link record for `root` (the link directory) itself holds the manifest's project and
 * environment. With `protect` (the repository root, for a run linking another directory,
 * FIX-DEP-002 D3), the link record of `protect` must be the same after the link as before it.
 */
export function linkGuard(
  manifest,
  runner,
  { root = REPO_ROOT, configPath = RAILWAY_CONFIG_PATH, protect } = {},
) {
  const ids = requireIds(manifest);
  const guarded = protect !== undefined && resolve(protect) !== resolve(root);
  const where = guarded ? `the link directory ${relative(protect, root)}` : 'the repository root';
  const before = guarded ? JSON.stringify(recordOf(configPath, protect) ?? null) : undefined;
  const link = runner(
    [
      'link',
      '--workspace',
      ids.workspace,
      '--project',
      ids.project,
      '--environment',
      ids.environment,
    ],
    { input: '' },
  );
  if (link.status !== 0) throw new Refusal('railway link failed (D1)', 2);
  const status = runner(['status', '--json'], { input: '' });
  let linked;
  try {
    if (status.status !== 0) throw new Error('status failed');
    linked = linkedIds(JSON.parse(status.stdout));
  } catch {
    throw new Refusal('railway status --json is unreadable (D1)', 2);
  }
  const wrong = ['workspace', 'project'].filter((field) => linked[field] !== ids[field]);
  if (wrong.length > 0) {
    throw new Refusal(`the linked ${wrong.join(', ')} ID(s) differ from the manifest (D1)`, 2);
  }
  if (linked.name !== manifest.project?.name) {
    throw new Refusal(
      "the linked project's name is not the manifest's project.name; the IDs belong to another environment's project (D1)",
      2,
    );
  }
  if (!linked.environments.includes(ids.environment)) {
    throw new Refusal(
      "the manifest's environment ID is not an environment of the linked project (D1)",
      2,
    );
  }
  if (linked.environmentNames[ids.environment] !== manifest.environment?.name) {
    throw new Refusal(
      "the linked environment's name is not the manifest's environment.name (D1)",
      2,
    );
  }
  let config;
  try {
    config = JSON.parse(readFileSync(configPath, 'utf8'));
  } catch {
    throw new Refusal(
      "the Railway CLI's link record (~/.railway/config.json) is unreadable (D1)",
      2,
    );
  }
  if (guarded && JSON.stringify(linkRecord(config, protect) ?? null) !== before) {
    throw new Refusal(
      `linking ${where} changed the repository root's CLI link record; run node scripts/railway/apply.mjs plan from the repository root to re-link it to Fixora Development (FIX-DEP-002 D3)`,
      2,
    );
  }
  const record = linkRecord(config, root);
  if (record === undefined) {
    throw new Refusal(
      `the Railway CLI holds no link for ${where} itself (an ancestor's link does not count) (D1)`,
      2,
    );
  }
  const unlinked = ['project', 'environment'].filter((field) => record[field] !== ids[field]);
  if (unlinked.length > 0) {
    throw new Refusal(
      `${guarded ? `${where}'s` : "the repository root's"} CLI link record differs in its ${unlinked.join(', ')} ID(s) (D1)`,
      2,
    );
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

/** `custom` or `service` from Railway's `type`/`kind`; a domain under Railway's own suffix is a service domain. */
function domainKind(raw, hostname) {
  const kind = typeof raw === 'string' ? raw.toLowerCase() : undefined;
  if (kind === 'custom' || kind === 'service') return kind;
  return typeof hostname === 'string' && /(?:^|\.)railway\.app$/.test(hostname)
    ? 'service'
    : 'unknown';
}

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * One domain entry as `{ hostname, kind, targetPort? }`. A custom domain `domain list` reports
 * (`listed`) always carries `targetPort`, `undefined` when Railway left it out, so apply and verify
 * both treat it as unresolved (D8); an entry only the environment configuration records carries it
 * only when it holds one.
 */
function domainEntry(entry, fallbackKind, { listed = false } = {}) {
  const hostname = typeof entry === 'string' ? entry : (entry?.domain ?? entry?.hostname);
  const result = {
    hostname,
    kind: domainKind(entry?.type ?? entry?.kind ?? fallbackKind, hostname),
  };
  if (
    (listed && result.kind === 'custom') ||
    (isObject(entry) && Object.hasOwn(entry, 'targetPort'))
  ) {
    result.targetPort = isObject(entry) ? entry.targetPort : undefined;
  }
  return result;
}

/**
 * The domains of a `domain list --json` answer as `{ hostname, kind, targetPort? }` (CLI 5.71.0:
 * `{ domains: [{ domain, type: "custom" | "service", targetPort }] }`; a bare list or
 * `{ serviceDomains, customDomains }` also read). Anything else is a refusal.
 */
export function domainEntries(json) {
  const listed = (entry, kind) => domainEntry(entry, kind, { listed: true });
  if (Array.isArray(json)) return json.map((entry) => listed(entry));
  if (json === null || typeof json !== 'object')
    throw new Refusal('domain list output is not JSON', 1);
  if (Array.isArray(json.domains)) return json.domains.map((entry) => listed(entry));
  const entries = [];
  for (const [key, kind] of [
    ['serviceDomains', 'service'],
    ['customDomains', 'custom'],
  ]) {
    if (Array.isArray(json[key])) entries.push(...json[key].map((entry) => listed(entry, kind)));
  }
  if (
    entries.length === 0 &&
    Object.keys(json).length > 0 &&
    !('serviceDomains' in json) &&
    !('customDomains' in json)
  ) {
    throw new Refusal('domain list output is not a list of domains', 1);
  }
  return entries;
}

/** The number of entries a `tcp-proxy list` JSON reports. */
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

/** The domains of a networking map (`{ host: {...} }`) or list, as `{ hostname, kind }`. */
function networkingDomains(value, kind) {
  if (value === undefined || value === null) return [];
  if (Array.isArray(value)) return value.map((entry) => domainEntry(entry, kind));
  if (typeof value === 'object') return Object.keys(value).map((hostname) => ({ hostname, kind }));
  return [{ hostname: undefined, kind: 'unknown' }];
}

/**
 * Domains de-duplicated by hostname, the listed ones first (they carry the kind Railway reports and
 * the target port), then those only the environment configuration records.
 */
export function mergeDomains(...lists) {
  const byHost = new Map();
  const nameless = [];
  for (const entry of lists.flat()) {
    if (typeof entry.hostname !== 'string') nameless.push(entry);
    else if (!byHost.has(entry.hostname)) byHost.set(entry.hostname, entry);
  }
  return [...byHost.values(), ...nameless];
}

/** Where Railway keeps a service's regions: `{ <region key>: { numReplicas } }`. */
const REGION_PATH = 'deploy.multiRegionConfig';

/** Regions with at least one replica in a `deploy.multiRegionConfig` map. */
function replicaRegions(map) {
  return Object.entries(map ?? {})
    .filter(([, value]) => (value?.numReplicas ?? 0) > 0)
    .map(([region]) => region);
}

/** Regions with at least one replica in `deploy.multiRegionConfig`. */
export function liveRegions(config) {
  return replicaRegions(getPath(config, REGION_PATH));
}

/**
 * The `deploy.multiRegionConfig` patch that leaves `service` in exactly its manifest region, or
 * `undefined` when it already is: one replica there and every other region key Railway holds set to
 * `null`, which removes it. A new service starts in the workspace's default region (`sfo` in this
 * map), which this removes. `railway scale` is not used: CLI 5.71.0 rejects `sfo` as a region and
 * misreads `--project` on it.
 */
export function regionPatch(service, settings) {
  const current = getPath(settings, REGION_PATH) ?? {};
  const regions = replicaRegions(current);
  if (regions.length === 1 && regions[0] === service.region) return undefined;
  const others = Object.keys(current).filter((region) => region !== service.region);
  return {
    [service.region]: { numReplicas: 1 },
    ...Object.fromEntries(others.map((region) => [region, null])),
  };
}

/** A variable as stored: a string, or `{ value }`. */
function variableValue(stored) {
  if (typeof stored === 'string') return stored;
  return typeof stored?.value === 'string' ? stored.value : undefined;
}

/**
 * Settings Railway does not store when they equal its own default: a committed patch setting
 * them reads back without them (observed on Fixora Development, 2026-11-01).
 */
export const STORED_DEFAULTS = Object.freeze({
  'deploy.restartPolicyType': 'ON_FAILURE',
  'deploy.restartPolicyMaxRetries': 10,
});

function normaliseSetting(path, value) {
  if (path === 'deploy.preDeployCommand' && Array.isArray(value) && value.length === 1) {
    return value[0];
  }
  if ((value === undefined || value === null) && Object.hasOwn(STORED_DEFAULTS, path)) {
    return STORED_DEFAULTS[path];
  }
  return value ?? null;
}

/**
 * The values Railway may leave out of `environment config --json` rather than store: `false`,
 * `null`, an empty string or list. A setting absent there already has such a desired value.
 */
const isPlatformDefault = (value) =>
  value === false || value === null || value === '' || (Array.isArray(value) && value.length === 0);

function sameSetting(path, live, desired) {
  if ((live === undefined || live === null) && isPlatformDefault(desired)) return true;
  const a = normaliseSetting(path, live);
  if (Array.isArray(desired)) {
    return Array.isArray(a) && a.length === desired.length && desired.every((x) => a.includes(x));
  }
  return a === desired;
}

const scopeOf = (ids) => ['--project', ids.project, '--environment', ids.environment];

/** The `{ id, name }` services of the live project (one read-only call). */
function readServices(runner, ids) {
  return serviceEntries(runJson(runner, ['service', 'list', ...scopeOf(ids), '--json']));
}

/** The environment configuration, settings keyed by service ID (one read-only call). */
function readConfig(runner, ids) {
  return runJson(runner, ['environment', 'config', '--environment', ids.environment, '--json']);
}

/** One service's domains, as `{ hostname, kind, targetPort? }` (one call). */
function listedDomains(runner, ids, name) {
  return domainEntries(
    runJson(runner, ['domain', 'list', '--service', name, ...scopeOf(ids), '--json']),
  );
}

/** One service's domains and TCP proxies from `domain list` and `tcp-proxy list` (two calls). */
function listedIngress(runner, ids, name) {
  const scoped = ['--service', name, ...scopeOf(ids), '--json'];
  return {
    domains: listedDomains(runner, ids, name),
    tcpProxies: listCount(runJson(runner, ['tcp-proxy', 'list', ...scoped])),
  };
}

/**
 * Reads the live project with read-only commands: the service list and the environment
 * configuration. With `ingress`, also each service's domains and TCP proxies through
 * `domain list` and `tcp-proxy list` (two calls per service); without it, only the networking the
 * environment configuration records is read. Each service's `domains` are `{ hostname, kind,
 * targetPort? }`, de-duplicated by hostname (FIX-DEP-004 D8).
 */
export function readLive(runner, ids, { ingress = true } = {}) {
  const services = readServices(runner, ids);
  const config = readConfig(runner, ids);
  const byName = new Map();
  for (const { id, name } of services) {
    const settings = config?.services?.[id] ?? {};
    const listed = ingress ? listedIngress(runner, ids, name) : { domains: [], tcpProxies: 0 };
    byName.set(name, {
      id,
      settings,
      domains: mergeDomains(
        listed.domains,
        networkingDomains(settings?.networking?.customDomains, 'custom'),
        networkingDomains(settings?.networking?.serviceDomains, 'service'),
      ),
      tcpProxies: networkingCount(settings?.networking?.tcpProxies) + listed.tcpProxies,
    });
  }
  return {
    services: byName,
    names: services.map((service) => service.name),
    list: services,
    config,
  };
}

/** The resource ceilings Railway holds, in the manifest's `limits` shape (absent: `undefined`). */
function liveLimits(settings) {
  return Object.fromEntries(
    Object.entries(LIMIT_SETTINGS).map(([key, path]) => [key, getPath(settings, path)]),
  );
}

/** A live service in the manifest's shape, so `checkService` judges it exactly as the manifest. */
export function normaliseLive(entry, desired) {
  const { settings } = entry;
  const regions = liveRegions(settings);
  const service = {
    name: desired.name,
    type: desired.type,
    region: regions.length === 1 ? regions[0] : regions.join(','),
    // In the manifest's `{ hostname, targetPort }` shape; a port Railway did not report (`null`,
    // or a domain only the environment configuration records) is `null`, which `checkPort` refuses.
    customDomains: entry.domains
      .filter((domain) => domain.kind === 'custom')
      .map((domain) => ({ hostname: domain.hostname, targetPort: domain.targetPort ?? null })),
    serviceDomains: entry.domains
      .filter((domain) => domain.kind !== 'custom')
      .map((domain) => domain.hostname),
    tcpProxies: Array.from(
      { length: entry.tcpProxies },
      (_, index) => `proxy ${String(index + 1)}`,
    ),
    limits: liveLimits(settings),
    deploy: { sleepApplication: settings?.deploy?.sleepApplication ?? false },
  };
  if (desired.template !== undefined) {
    // The live facts of a database: its template from the running image, and a repository, build
    // command or start command only when Railway holds one. Its own variables are not read.
    const repo = getPath(settings, 'source.repo');
    const buildCommand = getPath(settings, 'build.buildCommand');
    const startCommand = getPath(settings, 'deploy.startCommand');
    const set = (value) => value !== undefined && value !== null && value !== '';
    return {
      ...service,
      template: templateOfImage(getPath(settings, 'source.image')),
      ...(set(repo) ? { source: { repo } } : {}),
      ...(set(buildCommand) ? { build: { buildCommand } } : {}),
      deploy: { ...service.deploy, ...(set(startCommand) ? { startCommand } : {}) },
    };
  }
  // FIX-HO-001 D8: a sealed variable is the owner's; only its presence is read, never its value
  const sealed = new Set(sealedNamesOf(desired));
  const variables = {};
  const sealedPresent = [];
  for (const [key, stored] of Object.entries(settings?.variables ?? {})) {
    if (sealed.has(key)) sealedPresent.push(key);
    else variables[key] = variableValue(stored);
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
    ...(Object.hasOwn(desired, 'sealedVariables')
      ? { sealedVariables: desired.sealedVariables }
      : {}),
    sealedPresent,
  };
}

/**
 * The differences the per-service rules do not pin exactly: the resource ceilings (every service),
 * then values, the branch and retries (code services).
 */
function drift(live, desired, production) {
  const findings = [];
  const fail = (message) =>
    findings.push({ code: 'RAILWAY_DRIFT', service: desired.name, message });
  for (const key of Object.keys(LIMIT_SETTINGS)) {
    const value = live.limits?.[key];
    // An unset ceiling is already a RAILWAY_LIMITS finding of checkService.
    if (value !== undefined && value !== null && value !== desired.limits?.[key]) {
      fail(`limits.${key} differs from the manifest`);
    }
  }
  if (desired.template !== undefined) return findings;
  for (const path of ['source.repo', 'source.branch', 'deploy.restartPolicyMaxRetries']) {
    const [now, wanted] = [getPath(live, path), getPath(desired, path)];
    // Production's file names no branch, and Railway may answer `null` or leave it out (G-DEP-008-3)
    if (production && path === 'source.branch' && (now ?? null) === (wanted ?? null)) continue;
    if (now !== wanted) fail(`${path} differs from the manifest`);
  }
  for (const [key, value] of Object.entries(desired.variables)) {
    if (!Object.hasOwn(live.variables, key)) fail(`variable ${key} is missing`);
    else if (live.variables[key] !== value) fail(`variable ${key} differs from the manifest`);
  }
  for (const key of Object.keys(live.variables)) {
    if (!Object.hasOwn(desired.variables, key)) fail(`variable ${key} is not in the manifest`);
  }
  // FIX-HO-001 D8: with the provider selected, an absent sealed variable would stop the service.
  // A selector names the sealed variables it needs (FIX-DIAG-009: `DIAGNOSIS_PROCESSING=on` needs
  // the two R2 credentials; `DIAGNOSIS_AI_PROVIDER=anthropic` the provider key) or, without a list,
  // every sealed variable of the service that no other selector names; each name is reported once.
  // A name another selector lists belongs to that selector alone (FIX-ENG-006: with
  // `EMAIL_PROVIDER=none` the API's webhook secret may be absent although `AUTH_PROVIDER` is
  // `stytch`), so a provider still ships merged and off beside one that is on.
  const reported = new Set();
  const namedElsewhere = new Set(SEALED_SELECTORS.flatMap((selector) => selector.names ?? []));
  for (const selected of SEALED_SELECTORS) {
    if (!selectorHolds(selected, desired.variables) && !selectorHolds(selected, live.variables)) {
      continue;
    }
    const names = (
      selected.names ?? sealedNamesOf(desired).filter((name) => !namedElsewhere.has(name))
    ).filter((name) => sealedNamesOf(desired).includes(name));
    for (const name of names) {
      if (reported.has(name) || (live.sealedPresent ?? []).includes(name)) continue;
      reported.add(name);
      const value = selected.value === '*' ? 'set' : selected.value;
      fail(
        `sealed variable ${name} is not set while ${selected.key} is ${value}; the owner sets it (FIX-HO-001 D8)`,
      );
    }
  }
  // A missing or unresolved target port is already a RAILWAY_PORT finding of checkService.
  for (const domain of customDomainsOf(live).filter(Boolean)) {
    const declared = customDomainsOf(desired).find((entry) => entry?.hostname === domain.hostname);
    if (declared !== undefined && isPort(domain.targetPort)) {
      if (domain.targetPort !== declared.targetPort) {
        fail(`custom domain ${domain.hostname} targetPort differs from the manifest`);
      }
    }
  }
  return findings;
}

/**
 * FIX-DIAG-009 D-15 (security review M5): the services this apply would switch processing **on**
 * (`DIAGNOSIS_PROCESSING=on` in the manifest, not yet live) while a sealed R2 credential is absent
 * live, with the absent names (never a value). Nothing else is refused: storage values, settings
 * and the switch at `off` apply at any time, before or after the owner's seal.
 */
export function sealFirstRefusals(live, manifest) {
  const refusals = [];
  for (const desired of manifest.services) {
    if (desired.template !== undefined || desired.variables?.DIAGNOSIS_PROCESSING !== 'on')
      continue;
    const stored = live.services.get(desired.name)?.settings?.variables ?? {};
    if (variableValue(stored.DIAGNOSIS_PROCESSING) === 'on') continue;
    const sealed = sealedNamesOf(desired);
    const absent = STORAGE_SEALED_NAMES.filter(
      (name) => !sealed.includes(name) || !Object.hasOwn(stored, name),
    );
    if (absent.length > 0) refusals.push({ service: desired.name, names: absent });
  }
  return refusals;
}

/** D13 against the live project. */
export function verifyLive(live, manifest, context) {
  const scoped = { ...context, environment: manifest.environment.name };
  const findings = checkServiceSet(live.names, scoped);
  const production = manifest.environment.name === PRODUCTION;
  for (const desired of manifest.services) {
    const entry = live.services.get(desired.name);
    if (entry === undefined) continue;
    const normalised = normaliseLive(entry, desired);
    findings.push(...checkService(normalised, scoped), ...drift(normalised, desired, production));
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
  // the whole live answer, where `checkService` sees only the settings the manifest knows
  for (const { service, message } of selfDeploying(live, manifest)) {
    if (!findings.some((item) => item.service === service && item.message === message)) {
      findings.push({ code: 'RAILWAY_SOURCE', service, message });
    }
  }
  return findings;
}

// ---------------------------------------------------------------------------------------------
// Planning
// ---------------------------------------------------------------------------------------------

/**
 * Services not in the manifest that carry a database template's display name (`Postgres`,
 * `Postgres-1`, compared case-insensitively): left by an `add --database` whose rename did not
 * happen. `apply` adopts one by renaming it instead of adding another billable database.
 */
export function templateOrphans(names, manifest, template) {
  const managed = new Set(manifest.services.map((service) => service.name));
  const pattern = new RegExp(`^${template}(?:-\\d+)?$`, 'i');
  return names.filter((name) => !managed.has(name) && pattern.test(name));
}

/** Renames a database template's service (`Postgres`) to the manifest's name (`postgres`). */
function renameArgs(id, name) {
  return [
    'api',
    'mutation ($id: String!, $name: String!) { serviceUpdate(id: $id, input: { name: $name }) { id } }',
    '--raw-var',
    `id=${id}`,
    '--raw-var',
    `name=${name}`,
    '--compact',
  ];
}

/** The one orphan of `template` among `entries`, `undefined` for none; more than one refuses. */
function soleOrphan(entries, manifest, service) {
  const orphans = templateOrphans(
    entries.map((entry) => entry.name),
    manifest,
    service.template,
  );
  if (orphans.length > 1) {
    throw new Refusal(
      `${service.name}: ${String(orphans.length)} unrenamed ${service.template} template services exist (${orphans.join(', ')}); delete the extra ones in Railway, then run again`,
      1,
    );
  }
  return orphans.length === 0 ? undefined : entries.find((entry) => entry.name === orphans[0]);
}

function createActions(live, manifest) {
  const entries = [...live.services].map(([name, { id }]) => ({ id, name }));
  return manifest.services
    .filter((service) => !live.services.has(service.name))
    .map((service) => {
      if (service.template === undefined) return ['add', '--service', service.name, '--json'];
      const orphan = soleOrphan(entries, manifest, service);
      return orphan === undefined
        ? ['add', '--database', service.template, '--json']
        : renameArgs(orphan.id, service.name);
    });
}

/**
 * `[path, value]` pairs a service still needs: settings first, then its resource ceilings (manifest
 * `limits.<key>` written to `deploy.limitOverride.containers.<key>`), its region (the whole
 * `deploy.multiRegionConfig` patch of `regionPatch`), then variables.
 */
export function pendingSettings(service, settings, paths) {
  const pending = [];
  for (const path of paths) {
    const desired = getPath(service, path);
    // `null` means "unset"; apply never unsets, `verify` reports a stray value.
    if (desired === null || desired === undefined) continue;
    if (!sameSetting(path, getPath(settings, path), desired)) pending.push([path, desired]);
  }
  for (const [key, path] of Object.entries(LIMIT_SETTINGS)) {
    const desired = service.limits?.[key];
    if (desired === null || desired === undefined) continue;
    if (!sameSetting(path, getPath(settings, path), desired)) pending.push([path, desired]);
  }
  if (service.region !== undefined) {
    const region = regionPatch(service, settings);
    if (region !== undefined) pending.push([REGION_PATH, region]);
  }
  const sealed = new Set(sealedNamesOf(service));
  for (const [key, value] of Object.entries(service.variables ?? {})) {
    if (sealed.has(key)) continue; // the owner's sealed variable, never written (FIX-HO-001 D8)
    if (variableValue(settings?.variables?.[key]) !== value) {
      pending.push([`variables.${key}.value`, value]);
    }
  }
  return pending;
}

/** `[path, value]` pairs as the nested object an edit patch holds (`a.b` becomes `{ a: { b } }`). */
export function patchOf(pending) {
  const patch = {};
  for (const [path, value] of pending) {
    const parts = path.split('.');
    let target = patch;
    for (const part of parts.slice(0, -1)) target = target[part] ??= {};
    target[parts.at(-1)] = value;
  }
  return patch;
}

/**
 * One service's edit: `railway environment edit` reads `{ services: { <service ID>: patch } }` on
 * stdin and commits it (no `--stage`). CLI 5.71.0 ignores every `--service-config` flag whenever
 * stdin is not a terminal, so none is passed. `id` is `undefined` for a service a plan has yet to
 * create; such an edit is only displayed, never run. The message names the requirement that owns
 * the manifest (`<requirement> apply <service>`, FIX-DEP-002 D3).
 */
function editAction(ids, name, id, pending, requirement) {
  return {
    name,
    id,
    pending,
    args: [
      'environment',
      'edit',
      '--project',
      ids.project,
      '--environment',
      ids.environment,
      '--message',
      `${requirement} apply ${name}`,
      '--json',
    ],
  };
}

const DEPLOY_PATHS = SETTING_PATHS.filter((path) => !path.startsWith('source.'));
const SOURCE_PATHS = SETTING_PATHS.filter((path) => path.startsWith('source.'));

/**
 * The settings of the code services, and the resource ceilings and region of every service (D4,
 * D5, D15).
 */
function settingActions(live, ids, manifest) {
  return manifest.services
    .map((service) => ({
      name: service.name,
      // A database template keeps its shipped settings (D2); only its ceilings and region are
      // written.
      pending: pendingSettings(
        service,
        live.services.get(service.name)?.settings,
        service.template === undefined ? DEPLOY_PATHS : [],
      ),
    }))
    .filter(({ pending }) => pending.length > 0)
    .map(({ name, pending }) =>
      editAction(ids, name, live.services.get(name)?.id, pending, manifest.requirement),
    );
}

/**
 * Every live Production service that Railway would deploy by itself, or whose answer does not show
 * that it would not (G-DEP-008-3), as `{ service, message }`: the eight code services, the databases,
 * any other service, and one that only the configuration names (the list was read only in part). An answer that cannot be read is a
 * problem, never "nothing found". Empty for any other environment, whose services follow `main` by
 * design (FIX-DEP-007 D1).
 */
function selfDeploying(live, manifest) {
  if (manifest.environment.name !== PRODUCTION) return [];
  // a new, empty project: no service in the list, and none in the configuration
  if (isObject(live.config) && (live.config.services ?? null) === null && live.list.length === 0) {
    return [];
  }
  if (!isObject(live.config) || !isObject(live.config.services)) {
    return [{ service: 'environment', message: 'its configuration cannot be read (G-DEP-008-3)' }];
  }
  const settingsOf = live.config.services;
  const code = new Set(
    manifest.services.filter(({ template }) => template === undefined).map(({ name }) => name),
  );
  const listed = new Set(live.list.map(({ id }) => id));
  const unlisted = Object.keys(settingsOf)
    .filter((id) => !listed.has(id))
    .map((id) => ({
      service: id,
      message: 'is in the configuration and not in the service list (G-DEP-008-3)',
    }));
  return [
    ...live.list.flatMap(({ id, name }) => {
      const settings = settingsOf[id];
      if (!isObject(settings)) {
        return [{ service: name, message: 'its settings cannot be read (G-DEP-008-3)' }];
      }
      return automaticDeploySettings(settings.source, { image: !code.has(name) }).map(
        (problem) => ({ service: name, message: followsNoBranch(problem) }),
      );
    }),
    ...unlisted,
  ];
}

/** Stops `apply` on a Production service that may deploy by itself; `after` says what was written. */
function refuseSelfDeploying(live, manifest, after) {
  const problems = selfDeploying(live, manifest);
  if (problems.length === 0) return;
  throw new Refusal(
    `${problems.map(({ service, message }) => `${service}: ${message}`).join('; ')}. ${SELF_DEPLOYING}; ${after}`,
    1,
  );
}

/**
 * The code services of Production for which Railway shows no repository, or another one. `apply` never connects one:
 * `railway service source connect` also creates a deployment trigger (its own help says so), and a
 * trigger would release without the owner's approval (G-DEP-008-3). A person does it with
 * FIX-DEP-003 Part 2, on the real project.
 */
function sourcesByHand(live, manifest) {
  if (manifest.environment.name !== PRODUCTION) return [];
  return manifest.services
    .filter((service) => service.template === undefined)
    .filter(
      (service) =>
        getPath(live.services.get(service.name)?.settings, 'source.repo') !== service.source.repo,
    )
    .map(({ name }) => name);
}

const BY_HAND =
  'Railway shows no source: in Production apply connects none, because connecting lets Railway deploy by itself; a person first looks in the dashboard whether one is connected, and only if not connects it without a branch trigger, the workers after fixora-api (FIX-DEP-003 Part 2, G-DEP-008-3)';
const SELF_DEPLOYING =
  'A commit could reach Production without the approval: a person disconnects the source (railway service source disconnect --service <name>) or reads what Railway answered, then runs apply again';

function sourceActions(live, ids, manifest) {
  if (manifest.environment.name === PRODUCTION) return [];
  const actions = [];
  for (const service of manifest.services.filter((entry) => entry.template === undefined)) {
    const settings = live.services.get(service.name)?.settings;
    const steps = [];
    let after = settings;
    if (getPath(settings, 'source.repo') !== service.source.repo) {
      steps.push({
        args: [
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
        ],
      });
      after = { source: { repo: service.source.repo, branch: service.source.branch } };
    }
    // The ceilings and the region went in with the settings; only the source paths are written here.
    const pending = pendingSettings(
      { ...service, variables: {}, limits: undefined, region: undefined },
      after,
      SOURCE_PATHS,
    );
    if (pending.length > 0) {
      steps.push(
        editAction(
          ids,
          service.name,
          live.services.get(service.name)?.id,
          pending,
          manifest.requirement,
        ),
      );
    }
    if (steps.length > 0) actions.push({ name: service.name, steps });
  }
  return actions;
}

// ---------------------------------------------------------------------------------------------
// Modes
// ---------------------------------------------------------------------------------------------

/** A step as printed: an edit with its redacted patch, any other call as its argv. */
const displayStep = (step) =>
  step.pending === undefined ? displayArgs(step.args).join(' ') : displayEdit(step);

/**
 * FIX-DEP-004 D8 (amended at provisioning): `railway domain <host> --port <port> --service
 * --project --environment --json` for a bound public service that lacks its custom domain. The port
 * is the manifest's declared `targetPort`, equal to the service's literal `PORT`: without `--port`
 * Railway left the target port `null` (2026-11-01).
 */
export function domainCreateArgs(ids, name, host, port) {
  return ['domain', host, '--port', String(port), '--service', name, ...scopeOf(ids), '--json'];
}

/**
 * `railway domain update <host> --port <port> --service --project --environment --json` for an
 * existing bound custom domain whose live target port is not the declared one (`null` included).
 * Only the bound hostname of a manifest service is ever passed; no other domain is touched.
 */
export function domainUpdateArgs(ids, name, host, port) {
  return [
    'domain',
    'update',
    host,
    '--port',
    String(port),
    '--service',
    name,
    ...scopeOf(ids),
    '--json',
  ];
}

/**
 * The bound hostname of each manifest service that has one (from the edge configuration), with the
 * target port the manifest declares for it (`checkManifest` has passed, so it is a port equal to
 * the service's literal `PORT`).
 */
function boundServices(manifest, context) {
  return manifest.services
    .map((service) => {
      const host = context.edge?.bound?.get(service.name);
      const port = customDomainsOf(service).find((entry) => entry?.hostname === host)?.targetPort;
      return [service.name, host, port];
    })
    .filter(([, host]) => host !== undefined);
}

/** The live custom domain `host` of a service, read with one `domain list`, or `undefined`. */
function liveCustomDomain(runner, ids, name, host) {
  return listedDomains(runner, ids, name).find(
    (domain) => domain.hostname === host && domain.kind === 'custom',
  );
}

/**
 * The domain call a bound service needs, or `undefined`: create a missing domain, update one whose
 * live target port is not the declared one (one `domain list` per bound service that exists).
 */
function domainStep(runner, ids, live, [name, host, port]) {
  if (!live.services.has(name)) return domainCreateArgs(ids, name, host, port);
  const domain = liveCustomDomain(runner, ids, name, host);
  if (domain === undefined) return domainCreateArgs(ids, name, host, port);
  return domain.targetPort === port ? undefined : domainUpdateArgs(ids, name, host, port);
}

/** The domain calls still to make, in manifest order. */
function domainActions(runner, ids, manifest, context, live) {
  return boundServices(manifest, context)
    .map((bound) => domainStep(runner, ids, live, bound))
    .filter((args) => args !== undefined);
}

/** Exported for the tests: `main` refuses Production before it gets here (FIX-DEP-003 H-4). */
export function planMode(runner, live, ids, manifest, context, out) {
  const lines = [
    ...createActions(live, manifest).map((args) => displayArgs(args).join(' ')),
    ...settingActions(live, ids, manifest).map(displayEdit),
    ...domainActions(runner, ids, manifest, context, live).map((args) =>
      displayArgs(args).join(' '),
    ),
  ];
  for (const action of sourceActions(live, ids, manifest)) {
    const note = AFTER_API.includes(action.name)
      ? "  # after fixora-api's first healthy deployment (D8)"
      : '';
    for (const step of action.steps) lines.push(`${displayStep(step)}${note}`);
  }
  for (const line of lines) out(`${TAG} PLAN ${line}`);
  const following = selfDeploying(live, manifest);
  for (const { service, message } of following) out(`${TAG} FAIL ${service}: ${message}`);
  const byHand = sourcesByHand(live, manifest);
  if (byHand.length > 0) out(`${TAG} NOTE ${byHand.join(', ')}: ${BY_HAND}`);
  out(`${TAG} plan: ${String(lines.length)} call(s)`);
  if (following.length > 0) {
    out(`${TAG} ${SELF_DEPLOYING}; apply would stop before its first write`);
    return 1;
  }
  return 0;
}

/**
 * The type of a stored setting matches the manifest's (arrays, numbers, booleans, strings); a
 * setting Railway left out is a match when the manifest's value is the platform default. The
 * memory ceiling must also be stored as a whole number of bytes, and the region map must hold
 * replicas in exactly the regions the patch gave one.
 */
export function storedTypeMatches(path, stored, desired) {
  if (path === REGION_PATH) {
    const wanted = Object.keys(desired).filter((region) => desired[region] !== null);
    const held = replicaRegions(stored);
    return held.length === wanted.length && wanted.every((region) => held.includes(region));
  }
  if ((stored === undefined || stored === null) && isPlatformDefault(desired)) return true;
  const value = normaliseSetting(path, stored);
  if (Array.isArray(desired)) return Array.isArray(value);
  if (path === LIMIT_SETTINGS.memoryBytes) return Number.isSafeInteger(value);
  return typeof value === typeof desired;
}

const NO_CHANGES = 'No changes to apply';

/**
 * Runs one edit with its patch on stdin and trusts only a committed answer: CLI 5.71.0 exits 0 with
 * `{"committed":false,"message":"No changes to apply"}` when it read no patch, so exit 0 alone
 * proves nothing. A change was intended, so anything but `committed: true` fails, naming the service.
 */
function runEdit(runner, edit) {
  if (edit.id === undefined) {
    throw new Refusal(`${edit.name}: has no service ID to key its patch by`, 1);
  }
  const input = JSON.stringify({ services: { [edit.id]: patchOf(edit.pending) } });
  const answer = runJson(runner, edit.args, { input, label: `environment edit (${edit.name})` });
  if (answer?.committed !== true) {
    const reason = answer?.message === NO_CHANGES ? ` ("${NO_CHANGES}")` : '';
    throw new Refusal(
      `${edit.name}: railway environment edit committed nothing${reason}; its settings were not applied`,
      1,
    );
  }
}

/** Runs one source step: an edit, or any other call by its argv. */
function runStep(runner, step) {
  if (step.pending === undefined) runQuiet(runner, step.args);
  else runEdit(runner, step);
}

/**
 * Whether `fixora-api` has had a healthy deployment (D8): any of its recent deployments succeeded.
 * The newest alone is not enough, since a later push leaves it waiting for CI (`checkSuites`).
 */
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
    '20',
    '--json',
  ]);
  const list = Array.isArray(json) ? json : (json?.deployments ?? []);
  return list.some((deployment) => deployment?.status === 'SUCCESS');
}

/** Exported for the tests, as `planMode`. */
export function applyMode(runner, ids, manifest, context, out) {
  // Domains and TCP proxies are read once, before the sources: no other step depends on them.
  const reread = () => readLive(runner, ids, { ingress: false });
  let live = reread();

  // G-DEP-008-3: nothing is written to Production while a commit could reach it by itself
  refuseSelfDeploying(live, manifest, 'nothing was changed');

  // FIX-DIAG-009 D-15 (review M5): the switch is written `on` only once the owner's sealed R2
  // credentials are live; every other change applies as usual
  const unsealed = sealFirstRefusals(live, manifest);
  if (unsealed.length > 0) {
    throw new Refusal(
      `seal first: ${unsealed.map(({ service, names }) => `${service} (${names.join(', ')})`).join('; ')} not set live; the owner seals them before apply switches DIAGNOSIS_PROCESSING on`,
      1,
    );
  }

  // Creation: after each one only the service list is read again, never the whole project.
  let entries = [...live.services].map(([name, { id }]) => ({ id, name }));
  const has = (name) => entries.some((entry) => entry.name === name);
  let created = 0;
  for (const service of manifest.services) {
    if (has(service.name)) continue;
    if (service.template === undefined) {
      runQuiet(runner, ['add', '--service', service.name, '--json']);
      entries = readServices(runner, ids);
    } else {
      // Adopt a template service an earlier run created but did not rename; never add a second.
      let orphan = soleOrphan(entries, manifest, service);
      if (orphan === undefined) {
        runQuiet(runner, ['add', '--database', service.template, '--json']);
        entries = readServices(runner, ids);
        if (!has(service.name)) {
          orphan = soleOrphan(entries, manifest, service);
          if (orphan === undefined) {
            throw new Refusal(
              `${service.name}: the new template service could not be identified`,
              1,
            );
          }
        }
      }
      if (orphan !== undefined) {
        runQuiet(runner, renameArgs(orphan.id, service.name));
        entries = entries.map((entry) =>
          entry.id === orphan.id ? { id: entry.id, name: service.name } : entry,
        );
      }
    }
    out(`${TAG} APPLY created ${service.name}`);
    created += 1;
  }
  if (created > 0) live = reread();
  const missing = manifest.services.filter((service) => !live.services.has(service.name));
  if (missing.length > 0) {
    throw new Refusal(`missing after creation: ${missing.map((s) => s.name).join(', ')}`, 1);
  }

  const edits = settingActions(live, ids, manifest);
  const ordered = [
    ...edits.filter((edit) => edit.name === 'fixora-api'),
    ...edits.filter((edit) => edit.name !== 'fixora-api'),
  ];
  for (const [index, edit] of ordered.entries()) {
    runEdit(runner, edit);
    out(`${TAG} APPLY ${String(edit.pending.length)} setting(s) on ${edit.name}`);
    if (index === 0) {
      // Commit one service first, then confirm Railway stored the types before touching the rest.
      const stored = readConfig(runner, ids)?.services?.[edit.id] ?? {};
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

  // FIX-DEP-004 D8 (amended at provisioning): the bound custom domains, each targeting the port the
  // manifest declares (the literal PORT its patch above wrote). A domain created or updated is read
  // again; its answer is never printed or trusted for the port.
  const mismatched = [];
  for (const [name, host, port] of boundServices(manifest, context)) {
    const step = domainStep(runner, ids, live, [name, host, port]);
    if (step === undefined) continue;
    const created = step[1] !== 'update';
    runQuiet(runner, step);
    out(
      `${TAG} APPLY custom domain ${host} on ${name} ${created ? 'created' : 'updated'} with its declared target port`,
    );
    if (liveCustomDomain(runner, ids, name, host)?.targetPort !== port) {
      mismatched.push(`${name} (${host})`);
    }
  }
  if (mismatched.length > 0) {
    throw new Refusal(
      `${mismatched.join(', ')}: the live custom domain's target port is not the declared one after railway domain --port; nothing was deleted and no source was connected (FIX-DEP-004 D8)`,
      1,
    );
  }

  live = reread();
  // G-DEP-008-3: once more on the last read; what was written above stays
  refuseSelfDeploying(live, manifest, 'this run may already have written settings');
  const sources = sourceActions(live, ids, manifest);
  const connects = sources.some((action) =>
    action.steps.some((step) => step.args[0] === 'service' && step.args[2] === 'connect'),
  );
  const byHand = sourcesByHand(live, manifest);
  if (connects || byHand.length > 0) {
    // D3: no source is connected (no migration runs, no worker starts) while anything undeclared is
    // public. The one read of every service's domains and TCP proxies in apply; a bound custom
    // domain (FIX-DEP-004 D8) is declared.
    const exposed = [...live.services]
      .filter(([name, entry]) => {
        const listed = listedIngress(runner, ids, name);
        const bound = context.edge?.bound?.get(name);
        const declared = context.declared.get(name)?.public === true;
        const undeclared = mergeDomains(listed.domains, entry.domains).filter(
          (domain) => !(declared && domain.kind === 'custom' && domain.hostname === bound),
        );
        return undeclared.length + entry.tcpProxies + listed.tcpProxies > 0;
      })
      .map(([name]) => name);
    if (exposed.length > 0) {
      throw new Refusal(
        `${exposed.join(', ')}: has an undeclared public domain or a TCP proxy; remove it first (railway tcp-proxy list --service <name> --json, then railway tcp-proxy delete <id> --yes; a domain in the Railway dashboard), then run apply again; no source was connected (D3)`,
        1,
      );
    }
  }
  if (byHand.length > 0) {
    out(`${TAG} INCOMPLETE ${byHand.join(', ')}: ${BY_HAND}`);
    return 1;
  }
  let healthy;
  const pending = [];
  for (const action of sources) {
    if (AFTER_API.includes(action.name)) {
      healthy ??= apiHealthy(runner, ids);
      if (!healthy) {
        pending.push(action.name);
        continue;
      }
    }
    for (const step of action.steps) runStep(runner, step);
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
  {
    runner: injectedRunner,
    out = console.log,
    root = REPO_ROOT,
    manifest: injected,
    railwayConfig = RAILWAY_CONFIG_PATH,
    edge = {},
  } = {},
) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        environment: { type: 'string' },
        manifest: { type: 'string' },
        root: { type: 'string' },
      },
    });
  } catch (error) {
    out(`${TAG} ERROR ${error.message}`);
    return 2;
  }
  const [mode, ...rest] = parsed.positionals;
  const { environment: environmentArg, manifest: manifestArg } = parsed.values;
  if (
    !MODES.includes(mode) ||
    rest.length > 0 ||
    (environmentArg !== undefined && manifestArg !== undefined)
  ) {
    out(
      `${TAG} ERROR usage: apply.mjs ${MODES.join('|')} [--environment <name> | --manifest <path>] [--root <dir>]`,
    );
    return 2;
  }
  if (environmentArg !== undefined && !RAILWAY_ENVIRONMENTS.includes(environmentArg)) {
    out(`${TAG} ERROR --environment must be ${RAILWAY_ENVIRONMENTS.join(' or ')}`);
    return 2;
  }
  const base = resolve(parsed.values.root ?? root);
  const manifestPath = manifestArg ?? manifestPathOf(environmentArg ?? 'development');
  let manifest;
  try {
    manifest =
      injected === undefined
        ? parseManifest(readFileSync(resolve(base, manifestPath), 'utf8'), 'the manifest')
        : structuredClone(injected);
  } catch (error) {
    // a file that cannot be opened says so without its path
    const unread = error.code !== undefined;
    out(`${TAG} ERROR ${unread ? 'the manifest cannot be read as JSON' : error.message}`);
    return 2;
  }
  // The environment whose link directory the run uses: the one named, or a --manifest's own.
  const environment =
    environmentArg ?? (manifestArg === undefined ? 'development' : manifest?.environment?.name);
  try {
    if (
      !RAILWAY_ENVIRONMENTS.includes(environment) ||
      manifest?.environment?.name !== environment
    ) {
      throw new Refusal(
        `the manifest's environment is not ${RAILWAY_ENVIRONMENTS.includes(environment) ? environment : RAILWAY_ENVIRONMENTS.join(' or ')}; nothing was run (FIX-DEP-002 D3)`,
        2,
      );
    }
    // D1 first: nothing runs before the IDs are set.
    requireIds(manifest);
    // FIX-DEP-003 D-2 to D-4: nor, for Production, before the owner's region, budget and backups.
    const unset = productionUnset(manifest);
    if (unset.length > 0) {
      throw new Refusal(
        `the Production manifest's ${unset.join(', ')} are not set by the owner (OD-W11-03, OD-W11-05); nothing was run (FIX-DEP-003)`,
        2,
      );
    }
    // Then the rules, every file-only one included, before any CLI call: a manifest holding another
    // environment's IDs, hosts or origins never re-links a directory (FIX-DEP-002). A --manifest
    // file stands in the cross-file rules in the place of its environment's own file.
    let context;
    try {
      context = loadContext(base, { environment, edge });
    } catch (error) {
      throw new Refusal(`the repository references cannot be read: ${error.message}`, 2);
    }
    const findings = checkManifest(manifest, context);
    if (findings.length > 0) {
      for (const item of findings) out(`${TAG} FAIL ${formatFinding(item)}`);
      out(`${TAG} the manifest breaks ${String(findings.length)} rule(s); nothing was changed`);
      return 1;
    }
    // Then the link, proven before any other call.
    const linkDir = linkDirOf(base, environment);
    const runner =
      injectedRunner ?? createRunner(linkDir, { createDir: environment !== 'development' });
    const ids = linkGuard(manifest, runner, {
      root: linkDir,
      configPath: railwayConfig,
      protect: environment === 'development' ? undefined : base,
    });
    if (mode === 'verify') return verifyMode(runner, ids, manifest, context, out);
    if (mode === 'plan') {
      return planMode(
        runner,
        readLive(runner, ids, { ingress: false }),
        ids,
        manifest,
        context,
        out,
      );
    }
    return applyMode(runner, ids, manifest, context, out);
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    out(`${TAG} ${error.exitCode === 2 ? 'REFUSED' : 'FAIL'} ${error.message}`);
    return error.exitCode;
  }
}

const invokedDirectly =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) process.exitCode = main(process.argv.slice(2));
