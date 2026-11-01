#!/usr/bin/env node
/**
 * FIX-DEP-004, decisions D3 to D16 - apply and verify Fixora's non-production Cloudflare edge from
 * `deploy/cloudflare/<environment>.json`.
 *
 *   node scripts/cloudflare/apply.mjs plan   [--environment <name> | --config <path>] [--root <dir>]
 *   node scripts/cloudflare/apply.mjs apply  [--environment <name> | --config <path>] [--root <dir>]
 *   node scripts/cloudflare/apply.mjs verify [--environment <name> | --config <path>] [--root <dir>]
 *
 * `--environment` is `development` (the default) or `staging`. Exit codes: 0 ok, 1 findings (or an
 * incomplete apply), 2 usage error or guard refusal.
 *
 * One zone, several configurations (FIX-DEP-002 D8): every other `deploy/cloudflare/*.json` on the
 * same zone ID is a sibling. Its own rules must pass and it must agree on `tls` and
 * `dedicatedNonProduction` and bind no host of this one, else `CLOUDFLARE_ZONE_SHARED`, exit 2,
 * before any Cloudflare call. Its records are kept by `apply` and skipped by `verify`, and the cache
 * phase is the union of every configuration's rules in one fixed order, so a run for one
 * configuration never deletes or reports the other's.
 *
 * Before anything reaches Cloudflare: the edge baseline must validate with `validateEdgeBaseline`
 * from the built `@fixora/platform-security` (zero findings, else `CLOUDFLARE_BASELINE`, exit 2; an
 * unbuilt package refuses), and the configuration must pass every rule of `rules.mjs` (exit 1,
 * nothing called). The token is read from `CLOUDFLARE_API_TOKEN` only, sent only in the
 * `Authorization` header and never printed, logged, written or put in an error message.
 *
 * Zone guard, before any other Cloudflare call: `GET /zones/{id}` must answer exactly the configured
 * zone name, `status: active`, else exit 2 (`CLOUDFLARE_ZONE`; a 403 is `CLOUDFLARE_SCOPE`). No
 * token-verify call is made. Zone-wide writes (the D7 settings and the cache phase) need
 * `zone.dedicatedNonProduction: true`.
 *
 * For each bound host the records come from Railway's own answer, `railway domain status <host>
 * --service <role> --project <id> --environment <id> --json`, read under the FIX-DEP-001 link guard
 * in the environment's link directory (FIX-DEP-002 D3; the repository root for Development) and
 * parsed in memory: the route CNAME proxied, the ownership TXT and any ACME record DNS only (D6).
 * A host whose Railway custom domain does not exist yet waits for `scripts/railway/apply.mjs apply`.
 *
 * `plan` reads and prints the calls `apply` would make; `apply` makes them in order: the four TLS
 * settings (D7), the cache bypass rule (D10), then one DNS batch. It never changes or deletes a DNS
 * record without the `fixora FIX-DEP-004` comment, never replaces a phase holding a rule it did not
 * write (Cloudflare's own Free Managed Ruleset rule excepted, and kept), and writes no WAF rule
 * while OD-SEC-002-02 or -03 is open (D11). `verify` is read-only and applies the rules to the live
 * zone: TLS, DNS, per-host overrides, challenges, foreign rules; a 403 on any read is a
 * `CLOUDFLARE_SCOPE` finding, never a pass. Origin lock-down (`CLOUDFLARE_ORIGIN_UNLOCKED`) and the
 * open WAF decisions are standing findings, reported but not failing while the owner's interim
 * acceptance covers them.
 *
 * Every Cloudflare call goes through an injectable `fetch` and every Railway call through an
 * injectable runner, so the tests never call either. The Railway CLI runs with an environment that
 * holds no `CLOUDFLARE_API_TOKEN` (D16: the token stays in this one process). Output is limited to hostnames, record types,
 * setting names, phases, rule references and finding codes; never a token, TXT value or target.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { RAILWAY_CONFIG_PATH, createRunner, linkDirOf, linkGuard } from '../railway/apply.mjs';
import {
  BASELINE_PATH,
  CLOUDFLARE_CODES,
  ENVIRONMENTS,
  PHASES,
  RECORD_COMMENT,
  TLS_SETTINGS,
  boundHosts,
  canonicalName,
  checkConfig,
  checkLiveDns,
  checkLiveSettings,
  checkPageRules,
  checkPhases,
  checkWorkerRoutes,
  checkZoneShared,
  configPathOf,
  desiredRecords,
  finding,
  foreignInPhase,
  formatFinding,
  hostNames,
  isProviderDefault,
  loadEdgeContext,
  loadZoneConfigs,
  pendingSettings,
  planDns,
  samePhaseRules,
  siblingNames,
  standingFindings,
  translateWaf,
  zoneCacheRules,
  zoneSiblings,
} from './rules.mjs';

const TAG = 'cloudflare-apply';
const MODES = Object.freeze(['plan', 'apply', 'verify']);
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

export const API_BASE = 'https://api.cloudflare.com/client/v4';
export const TOKEN_ENV = 'CLOUDFLARE_API_TOKEN';
export const VALIDATOR_PATH = 'platform/security/dist/index.js';

/** The settings `verify` reads besides the D7 ones (D10). */
const EXTRA_SETTINGS = Object.freeze(['security_level']);

class Refusal extends Error {
  constructor(message, exitCode) {
    super(message);
    this.exitCode = exitCode;
  }
}

/** A path as printed: the zone ID and record IDs replaced, never a query value. */
export function pathLabel(path) {
  return path
    .split('?')[0]
    .replace(/^\/zones\/[^/]+/, 'zones/{zone}')
    .replace(/\/dns_records\/[0-9a-f]{32}/, '/dns_records/{record}');
}

/**
 * The Cloudflare client: method, path and body in, `{ status, json }` out. The token goes in the
 * `Authorization` header only; a failure to reach Cloudflare is reported by method and path label.
 */
export function createClient(fetchImpl, token) {
  return async (method, path, body) => {
    let response;
    try {
      response = await fetchImpl(`${API_BASE}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      throw new Refusal(`${method} ${pathLabel(path)} could not reach Cloudflare`, 1);
    }
    let json;
    try {
      json = await response.json();
    } catch {
      json = undefined;
    }
    return { status: response.status, json };
  };
}

/** A read: the result, `null` for a 404 where allowed, `undefined` (and a finding) for a 403. */
async function read(client, path, what, scope, { allow404 = false } = {}) {
  const { status, json } = await client('GET', path);
  if (status === 403) {
    scope.push(
      finding('CLOUDFLARE_SCOPE', what, 'the token cannot read it (403); never a pass (D16)'),
    );
    return undefined;
  }
  if (status === 404 && allow404) return null;
  if (status < 200 || status >= 300 || json?.success !== true) {
    throw new Refusal(`GET ${pathLabel(path)} answered ${String(status)}`, 1);
  }
  return json.result;
}

/** A write: passes on 2xx with `success: true`; a 403 is a `CLOUDFLARE_SCOPE` failure. */
async function write(client, method, path, body) {
  const { status, json } = await client(method, path, body);
  if (status === 403) {
    throw new Refusal(
      `CLOUDFLARE_SCOPE ${pathLabel(path)}: the token cannot write it (403); nothing after it was written`,
      1,
    );
  }
  if (status < 200 || status >= 300 || json?.success !== true) {
    throw new Refusal(
      `${method} ${pathLabel(path)} answered ${String(status)}; nothing after it was written`,
      1,
    );
  }
  return json.result;
}

/**
 * D5: the zone ID answers exactly the configured name and is active; exit 2 otherwise. With
 * `allowPending` (plan and apply only, `--allow-pending`) a pending zone is accepted too, so a zone
 * being moved between accounts is prepared before its nameservers change; any other status refuses.
 */
export async function zoneGuard(client, zone, { allowPending = false } = {}) {
  const path = `/zones/${zone.id}`;
  const { status, json } = await client('GET', path);
  if (status === 403) {
    throw new Refusal(
      'CLOUDFLARE_SCOPE zone: the token cannot read the zone (403); nothing was run',
      2,
    );
  }
  if (status < 200 || status >= 300 || json?.success !== true) {
    throw new Refusal(
      `CLOUDFLARE_ZONE zone: GET zones/{zone} answered ${String(status)}; nothing was run`,
      2,
    );
  }
  const result = json.result ?? {};
  if (result.id !== zone.id || result.name !== zone.name) {
    throw new Refusal(
      'CLOUDFLARE_ZONE zone: the zone ID does not answer the configured name; nothing was run',
      2,
    );
  }
  if (result.status !== 'active' && !(allowPending && result.status === 'pending')) {
    throw new Refusal(`CLOUDFLARE_ZONE ${zone.name}: the zone is not active; nothing was run`, 2);
  }
}

/** Every DNS record of the zone, page by page. */
async function readRecords(client, zoneId, scope) {
  const records = [];
  for (let page = 1; page <= 100; page += 1) {
    const { status, json } = await client(
      'GET',
      `/zones/${zoneId}/dns_records?per_page=100&page=${String(page)}`,
    );
    if (status === 403) {
      scope.push(
        finding(
          'CLOUDFLARE_SCOPE',
          'dns_records',
          'the token cannot read it (403); never a pass (D16)',
        ),
      );
      return undefined;
    }
    if (status < 200 || status >= 300 || json?.success !== true || !Array.isArray(json.result)) {
      throw new Refusal(`GET zones/{zone}/dns_records answered ${String(status)}`, 1);
    }
    records.push(...json.result);
    const pages = json.result_info?.total_pages ?? 1;
    if (page >= pages) return records;
  }
  throw new Refusal('GET zones/{zone}/dns_records has more than 100 pages', 1);
}

/**
 * The live zone with read-only calls (D10, D16): DNS records, the D7 and D10 settings, Bot Fight
 * Mode, the rule phases, Page Rules and Worker routes. A 403 leaves that part `undefined` and adds a
 * `CLOUDFLARE_SCOPE` finding.
 */
export async function readZone(client, zoneId) {
  const scope = [];
  const zone = `/zones/${zoneId}`;
  const records = await readRecords(client, zoneId, scope);
  const settings = new Map();
  for (const name of [...TLS_SETTINGS.map(([setting]) => setting), ...EXTRA_SETTINGS]) {
    const result = await read(client, `${zone}/settings/${name}`, `settings/${name}`, scope);
    if (result !== undefined) settings.set(name, result?.value);
  }
  const bot = await read(client, `${zone}/bot_management`, 'bot_management', scope);
  const phases = {};
  for (const phase of Object.values(PHASES)) {
    const result = await read(
      client,
      `${zone}/rulesets/phases/${phase}/entrypoint`,
      `rulesets/${phase}`,
      scope,
      { allow404: true },
    );
    phases[phase] = result === undefined ? undefined : (result?.rules ?? []);
  }
  // Account-owned tokens cannot read Page Rules (Cloudflare error 1011): never a pass, an owner
  // confirmation instead; any other failure still stops the run.
  const pageRulesAnswer = await client('GET', `${zone}/pagerules`);
  const unreadable =
    pageRulesAnswer.status === 400 &&
    (pageRulesAnswer.json?.errors ?? []).some((error) => error?.code === 1011);
  const pageRules = unreadable ? [] : await read(client, `${zone}/pagerules`, 'pagerules', scope);
  const workerRoutes = await read(client, `${zone}/workers/routes`, 'workers/routes', scope);
  return {
    records,
    settings,
    botFightMode: bot?.fight_mode,
    phases,
    pageRules,
    pageRulesUnreadable: unreadable,
    workerRoutes,
    scope,
  };
}

/**
 * Railway's status of each bound host's custom domain (one read-only call per host), parsed in
 * memory and never printed. A host whose call fails is `missing`: its custom domain is created by
 * `scripts/railway/apply.mjs apply` first. A failure may also be transient, so a missing host's
 * records already in the zone are never deleted, and they stop apply (`changes`).
 */
export function railwayStatuses(runner, ids, hosts) {
  const statuses = new Map();
  const missing = [];
  for (const [role, host] of hosts) {
    const result = runner(
      [
        'domain',
        'status',
        host,
        '--service',
        role,
        '--project',
        ids.project,
        '--environment',
        ids.environment,
        '--json',
      ],
      { input: '' },
    );
    if (result.status !== 0) {
      missing.push(role);
      continue;
    }
    try {
      statuses.set(role, JSON.parse(result.stdout));
    } catch {
      throw new Refusal(`railway domain status (${role}) returned output that is not JSON`, 1);
    }
  }
  return { statuses, missing };
}

/** The records every bound host needs, and the refusals Railway's answers raise. */
function desiredAll(hosts, statuses, zoneName) {
  const records = [];
  const findings = [];
  for (const [role, host] of hosts) {
    if (!statuses.has(role)) continue;
    const result = desiredRecords(role, host, statuses.get(role), zoneName);
    records.push(...result.records);
    findings.push(...result.findings);
  }
  return { records, findings };
}

/** The validator of the built `@fixora/platform-security`; refuses when the package is not built. */
async function loadValidator(root) {
  try {
    const module = await import(pathToFileURL(join(root, VALIDATOR_PATH)).href);
    if (typeof module.validateEdgeBaseline !== 'function') throw new Error('no validator');
    return module.validateEdgeBaseline;
  } catch {
    throw new Refusal(
      `CLOUDFLARE_BASELINE baseline: @fixora/platform-security is not built (${VALIDATOR_PATH}); run pnpm --filter @fixora/platform-security build first`,
      2,
    );
  }
}

/** The lines every mode reports without failing: standing findings and provider defaults. */
function standingLines(baseline, config, waf, live) {
  const lines = standingFindings(baseline, config).map((item) => `STANDING ${formatFinding(item)}`);
  if (waf.unresolved.length > 0) {
    lines.push(
      `STOPPED CLOUDFLARE_UNRESOLVED waf: no WAF rule is written while ${waf.unresolved.join(', ')} ${waf.unresolved.length === 1 ? 'is' : 'are'} open (D11)`,
    );
  }
  if (live?.pageRulesUnreadable === true) {
    lines.push(
      'OWNER-CONFIRM pagerules: an account-owned token cannot read Page Rules (Cloudflare 1011); confirm in the dashboard that the zone has none on a bound host',
    );
  }
  const managed = live?.phases?.[PHASES.wafManaged] ?? [];
  if (managed.some(isProviderDefault)) {
    lines.push(
      'NOTE provider default: Cloudflare Free Managed Ruleset deployed by Cloudflare; reported as present, never an OD-SEC-002-02 answer',
    );
  }
  return lines;
}

/** Per-host overrides, foreign rules and zone-wide challenges on the bound hosts (D10). */
function overrideFindings(live, hosts, apiHost) {
  const readable = Object.fromEntries(
    Object.entries(live.phases).filter(([, rules]) => rules !== undefined),
  );
  return [
    ...checkPhases(readable, hosts, apiHost),
    ...checkPageRules(live.pageRules, hosts),
    ...checkWorkerRoutes(live.workerRoutes, hosts),
  ];
}

async function verifyMode(state, out) {
  const { config, baseline, live, hosts, apiHost, desired, missing, waf, cacheRules } = state;
  const findings = [
    ...live.scope,
    ...desired.findings,
    ...missing.map((role) =>
      finding(
        'CLOUDFLARE_DNS',
        role,
        'has no Railway custom domain yet; run scripts/railway/apply.mjs apply first',
      ),
    ),
    ...(live.records === undefined
      ? []
      : checkLiveDns(live.records, desired.records, config, { siblings: state.siblingNames })),
    ...checkLiveSettings(live.settings, { botFightMode: live.botFightMode }),
    ...overrideFindings(live, [...hosts.values()], apiHost),
    ...waf.findings,
  ];
  const cachePhase = live.phases[PHASES.cache];
  if (cachePhase !== undefined && !samePhaseRules(cachePhase, cacheRules)) {
    findings.push(
      finding(
        'CLOUDFLARE_CACHE',
        PHASES.cache,
        "the fixora cache rule(s) differ from the baseline's bypass for the bound hosts (D10)",
      ),
    );
  }
  for (const line of standingLines(baseline, config, waf, live)) out(`${TAG} ${line}`);
  for (const item of findings) out(`${TAG} FAIL ${formatFinding(item)}`);
  out(
    findings.length === 0
      ? `${TAG} verify: pass (${String(hosts.size)} bound host(s))`
      : `${TAG} verify: ${String(findings.length)} finding(s)`,
  );
  return findings.length === 0 ? 0 : 1;
}

/** The environment of a Railway CLI child: the caller's, without the Cloudflare token (D16). */
export function withoutToken(env) {
  return Object.fromEntries(Object.entries(env).filter(([name]) => name !== TOKEN_ENV));
}

/**
 * The names of each bound host whose Railway status could not be read, and the refusals for those
 * that already hold records of ours: a failed status read may be transient, so their records are
 * kept and nothing is written until Railway answers (D5: only names no longer declared lose
 * records).
 */
function missingHeld(state) {
  const { config, live, hosts, missing } = state;
  const keep = [];
  const refusals = [];
  for (const role of missing) {
    const names = hostNames(hosts.get(role), config.zone.name);
    keep.push(...names);
    const held = (live.records ?? []).some(
      (record) => record?.comment === RECORD_COMMENT && names.includes(canonicalName(record.name)),
    );
    if (held) {
      refusals.push(
        finding(
          'CLOUDFLARE_DNS',
          role,
          'Railway gave no status for its custom domain, but the zone holds its records; they are kept and nothing was written; retry once railway domain status answers',
        ),
      );
    }
  }
  return { keep, refusals };
}

/** Everything apply would write, and every refusal that stops it. */
function changes(state) {
  const { config, live, hosts, apiHost, desired, cacheRules } = state;
  const held = missingHeld(state);
  const refusals = [...live.scope, ...desired.findings, ...held.refusals];
  const settings = pendingSettings(live.settings);
  const cachePhase = live.phases[PHASES.cache];
  const cacheChanges = cachePhase !== undefined && !samePhaseRules(cachePhase, cacheRules);
  if (cacheChanges) refusals.push(...foreignInPhase(PHASES.cache, cachePhase));
  if ((settings.length > 0 || cacheChanges) && config.zone.dedicatedNonProduction !== true) {
    refusals.push(
      finding(
        'CLOUDFLARE_ZONE',
        config.zone.name,
        'zone-wide writes need dedicatedNonProduction: true (D5); nothing was written',
      ),
    );
  }
  refusals.push(
    ...overrideFindings(live, [...hosts.values()], apiHost),
    ...checkLiveSettings(live.settings, { botFightMode: live.botFightMode }).filter(
      (item) => item.code === 'CLOUDFLARE_CHALLENGE',
    ),
    ...state.waf.findings,
  );
  const dns =
    live.records === undefined
      ? { deletes: [], patches: [], posts: [], findings: [] }
      : planDns(live.records, desired.records, config.zone.name, {
          keep: [...held.keep, ...state.siblingNames],
        });
  refusals.push(...dns.findings);
  return { refusals, settings, cacheChanges, cachePhase, dns };
}

function planLines(state, planned) {
  const zone = `zones/${state.config.zone.name}`;
  const lines = planned.settings.map(
    ([name, value]) => `PATCH ${zone}/settings/${name} ${JSON.stringify(value)}`,
  );
  if (planned.cacheChanges) {
    lines.push(
      `PUT ${zone}/rulesets/phases/${PHASES.cache}/entrypoint rules: ${state.cacheRules.map((rule) => rule.ref).join(', ') || '(none of ours)'}`,
    );
  }
  const { deletes, patches, posts } = planned.dns;
  if (deletes.length + patches.length + posts.length > 0) {
    const parts = [
      ...deletes.map((entry) => `delete ${entry.label}`),
      ...patches.map((entry) => `patch ${entry.label}`),
      ...posts.map((entry) => `post ${entry.label}`),
    ];
    lines.push(`POST ${zone}/dns_records/batch ${parts.join('; ')}`);
  }
  return lines;
}

async function applyOrPlan(mode, state, client, out) {
  const planned = changes(state);
  for (const line of standingLines(state.baseline, state.config, state.waf, state.live))
    out(`${TAG} ${line}`);
  for (const role of state.missing) {
    out(
      `${TAG} WAITING ${role}: no Railway custom domain yet; run scripts/railway/apply.mjs apply first`,
    );
  }
  if (planned.refusals.length > 0) {
    for (const item of planned.refusals) out(`${TAG} FAIL ${formatFinding(item)}`);
    out(`${TAG} ${String(planned.refusals.length)} refusal(s); nothing was written`);
    return 1;
  }
  const lines = planLines(state, planned);
  if (mode === 'plan') {
    for (const line of lines) out(`${TAG} PLAN ${line}`);
    out(`${TAG} plan: ${String(lines.length)} call(s)`);
    return 0;
  }
  const zone = `/zones/${state.config.zone.id}`;
  for (const [name, value] of planned.settings) {
    await write(client, 'PATCH', `${zone}/settings/${name}`, { value });
    out(`${TAG} APPLY settings/${name} ${JSON.stringify(value)}`);
  }
  if (planned.cacheChanges) {
    const kept = planned.cachePhase.filter(isProviderDefault);
    await write(client, 'PUT', `${zone}/rulesets/phases/${PHASES.cache}/entrypoint`, {
      rules: [...kept, ...state.cacheRules],
    });
    out(`${TAG} APPLY ${PHASES.cache}: ${state.cacheRules.map((rule) => rule.ref).join(', ')}`);
  }
  const { deletes, patches, posts } = planned.dns;
  if (deletes.length + patches.length + posts.length > 0) {
    await write(client, 'POST', `${zone}/dns_records/batch`, {
      deletes: deletes.map((entry) => ({ id: entry.id })),
      patches: patches.map((entry) => ({ id: entry.id, ...entry.body })),
      posts: posts.map((entry) => entry.body),
    });
    for (const [verb, list] of [
      ['delete', deletes],
      ['patch', patches],
      ['post', posts],
    ]) {
      for (const entry of list) out(`${TAG} APPLY dns ${verb} ${entry.label}`);
    }
  }
  if (state.missing.length > 0) {
    out(
      `${TAG} INCOMPLETE ${state.missing.join(', ')}: waiting for the Railway custom domain; run apply again after scripts/railway/apply.mjs apply`,
    );
    return 1;
  }
  out(`${TAG} apply: done; run verify`);
  return 0;
}

/**
 * Runs one mode; resolves to the exit code. `fetch`, `runner`, `makeRunner`, `env`, `config`,
 * `baseline`, `validate`, `railwayManifest` and `siblings` (the other configurations on the zone,
 * `[{ fileName, config }]`; read from `deploy/cloudflare/` unless given) are injected by the tests;
 * `out` is the only output channel.
 */
export async function main(
  argv,
  {
    fetch: fetchImpl = globalThis.fetch,
    env = process.env,
    runner: injectedRunner,
    makeRunner = createRunner,
    out = console.log,
    root = REPO_ROOT,
    config: injectedConfig,
    baseline: injectedBaseline,
    validate,
    railwayManifest: injectedRailway,
    railwayConfig = RAILWAY_CONFIG_PATH,
    siblings: injectedSiblings,
  } = {},
) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        config: { type: 'string' },
        environment: { type: 'string' },
        root: { type: 'string' },
        'allow-pending': { type: 'boolean' },
      },
    });
  } catch (error) {
    out(`${TAG} ERROR ${error.message}`);
    return 2;
  }
  const [mode, ...rest] = parsed.positionals;
  const { config: configArg, environment: environmentArg } = parsed.values;
  if (
    !MODES.includes(mode) ||
    rest.length > 0 ||
    (configArg !== undefined && environmentArg !== undefined)
  ) {
    out(
      `${TAG} ERROR usage: apply.mjs ${MODES.join('|')} [--environment <name> | --config <path>] [--root <dir>]`,
    );
    return 2;
  }
  if (environmentArg !== undefined && !ENVIRONMENTS.includes(environmentArg)) {
    out(`${TAG} ERROR --environment must be ${ENVIRONMENTS.join(' or ')}`);
    return 2;
  }
  const base = resolve(parsed.values.root ?? root);
  const configPath = configArg ?? configPathOf(environmentArg ?? 'development');
  let config;
  try {
    config =
      injectedConfig === undefined
        ? JSON.parse(readFileSync(resolve(base, configPath), 'utf8'))
        : structuredClone(injectedConfig);
  } catch {
    out(`${TAG} ERROR the configuration cannot be read as JSON`);
    return 2;
  }
  // The file this run stands for among the zone's configurations, by its environment: a --config
  // file, whatever its name, or an injected one, replaces that environment's own file and is never
  // its sibling (FIX-DEP-002 D8).
  const fileName = `${String(config?.environment)}.json`;
  try {
    if (environmentArg !== undefined && config?.environment !== environmentArg) {
      throw new Refusal(
        `the configuration's environment is not ${environmentArg}; nothing was run`,
        2,
      );
    }
    let context;
    try {
      context = loadEdgeContext(base, {
        environment: config.environment,
        config,
        baseline: injectedBaseline === undefined ? undefined : structuredClone(injectedBaseline),
      });
    } catch (error) {
      throw new Refusal(`the repository references cannot be read: ${error.message}`, 2);
    }
    const validator = validate ?? (await loadValidator(base));
    const baselineFindings = validator(context.baseline);
    if (baselineFindings.length > 0) {
      for (const item of baselineFindings) {
        out(`${TAG} FAIL CLOUDFLARE_BASELINE ${String(item.path)}: ${String(item.code)}`);
      }
      throw new Refusal(
        `CLOUDFLARE_BASELINE ${BASELINE_PATH}: the edge baseline does not validate; nothing was run (D3)`,
        2,
      );
    }
    const configFindings = checkConfig(config, context);
    if (configFindings.length > 0) {
      for (const item of configFindings) out(`${TAG} FAIL ${formatFinding(item)}`);
      out(
        `${TAG} the configuration breaks ${String(configFindings.length)} rule(s); nothing was called`,
      );
      return 1;
    }
    if (config.zone.id === null) {
      throw new Refusal(
        'CLOUDFLARE_IDS zone: no zone is configured; nothing was run (OD-DEP-004-01)',
        2,
      );
    }
    let entries;
    try {
      entries = injectedSiblings === undefined ? loadZoneConfigs(base) : injectedSiblings;
    } catch (error) {
      throw new Refusal(`${error.message}; nothing was run`, 2);
    }
    const siblings = zoneSiblings(entries, config, fileName);
    const shared = checkZoneShared(config, siblings, context);
    if (shared.length > 0) {
      for (const item of shared) out(`${TAG} FAIL ${formatFinding(item)}`);
      throw new Refusal(
        `CLOUDFLARE_ZONE_SHARED zone: ${String(shared.length)} refusal(s) from the configurations sharing the zone; nothing was run (FIX-DEP-002 D8)`,
        2,
      );
    }
    const token = env[TOKEN_ENV];
    if (typeof token !== 'string' || token.trim() === '') {
      throw new Refusal(`${TOKEN_ENV} is not set; nothing was run (D16)`, 2);
    }
    const client = createClient(fetchImpl, token.trim());
    // verify always needs an active zone; plan and apply may prepare a pending one on request
    const allowPending = parsed.values['allow-pending'] === true && mode !== 'verify';
    await zoneGuard(client, config.zone, { allowPending });

    const hosts = boundHosts(config);
    let statuses = new Map();
    let missing = [];
    if (hosts.size > 0) {
      // The Railway link of this environment (FIX-DEP-002 D3): the root for Development only.
      const linkDir = linkDirOf(base, config.environment);
      // The real CLI's runner creates the directory at its first call, never on a refusal before.
      const runner =
        injectedRunner ??
        makeRunner(linkDir, { env: withoutToken(env), createDir: linkDir !== base });
      let railwayManifest = injectedRailway;
      if (railwayManifest === undefined) {
        try {
          railwayManifest = JSON.parse(
            readFileSync(join(base, `deploy/railway/${config.environment}.json`), 'utf8'),
          );
        } catch {
          throw new Refusal(
            `deploy/railway/${config.environment}.json cannot be read; nothing was run`,
            2,
          );
        }
      }
      const ids = linkGuard(railwayManifest, runner, {
        root: linkDir,
        configPath: railwayConfig,
        protect: linkDir === base ? undefined : base,
      });
      ({ statuses, missing } = railwayStatuses(runner, ids, hosts));
    }
    const live = await readZone(client, config.zone.id);
    const state = {
      config,
      baseline: context.baseline,
      live,
      hosts,
      apiHost: hosts.get('fixora-api'),
      desired: desiredAll(hosts, statuses, config.zone.name),
      missing,
      waf: translateWaf(context.baseline, config, context.publicRoles),
      cacheRules: zoneCacheRules(context.baseline, [...siblings, { fileName, config }]),
      siblingNames: siblingNames(siblings, config.zone.name),
    };
    if (mode === 'verify') return await verifyMode(state, out);
    return await applyOrPlan(mode, state, client, out);
  } catch (error) {
    if (typeof error?.exitCode !== 'number') throw error;
    out(`${TAG} ${error.exitCode === 2 ? 'REFUSED' : 'FAIL'} ${error.message}`);
    return error.exitCode;
  }
}

/** Every finding code the rules and this script may report (re-exported for the tests). */
export { CLOUDFLARE_CODES };

const invokedDirectly =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) process.exitCode = await main(process.argv.slice(2));
