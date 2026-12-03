/**
 * FIX-DEP-004, decision D14 (AC-03, AC-05): every rule of `rules.mjs` caught by a deliberate
 * violation on a copy of `deploy/cloudflare/development.json` or on an in-memory Cloudflare zone;
 * the zone guard refusing before any other call; a 403 on every read a `CLOUDFLARE_SCOPE` finding,
 * never a pass; the plan and apply order of `apply.mjs` (settings, the cache rule, one DNS batch);
 * records and rules this script did not write never changed, the owner's `www` record included; the
 * WAF translator built and tested offline against decided fixtures, while the real baseline writes
 * nothing; and no token, TXT value or record target in any output. Every Cloudflare call goes to an
 * in-memory fake behind an injected `fetch`, and every Railway call to a fake CLI: the tests never
 * call either. The token is assembled at runtime (`secret-samples.mjs`). FIX-DEP-002 (D7, D8):
 * `deploy/cloudflare/staging.json` on the same zone, each environment binding under its own owner
 * decision, and one zone holding two configurations: a run for one never deletes, rewrites or
 * reports the other's records or cache rule, both build the identical cache phase, and a sibling
 * that would break that (`CLOUDFLARE_ZONE_SHARED`) refuses before any Cloudflare call.
 */
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import { contentFindings } from '../secret-patterns.mjs';
import { SAMPLES } from '../test-support/secret-samples.mjs';
import {
  STAGING_HOSTS,
  boundStagingEdge,
  unboundStagingEdge,
} from '../test-support/staging-binding.mjs';
import { createRunner, linkDirOf } from '../railway/apply.mjs';
import { main, pathLabel, withoutToken } from './apply.mjs';
import {
  BASELINE_PATH,
  CLOUDFLARE_CODES,
  FREE_MANAGED_RULESET_ID,
  INTERIM_CONTROLS,
  PHASES,
  RECORD_COMMENT,
  TLS_SETTINGS,
  checkConfig,
  checkLiveDns,
  checkPhases,
  checkZoneShared,
  corsValue,
  desiredRecords,
  expressionMatchesHost,
  hostNames,
  loadEdgeContext,
  patternMatchesHost,
  planDns,
  routingNameKind,
  siblingNames,
  surfaceExpression,
  translateCache,
  translateWaf,
  zoneCacheRules,
} from './rules.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const configText = readFileSync(join(repoRoot, 'deploy/cloudflare/development.json'), 'utf8');
const baselineText = readFileSync(join(repoRoot, BASELINE_PATH), 'utf8');
const railwayManifest = JSON.parse(
  readFileSync(join(repoRoot, 'deploy/railway/development.json'), 'utf8'),
);
const context = loadEdgeContext(repoRoot);

const TOKEN = SAMPLES['Cloudflare API token'];
const ZONE = 'nawazcoded.me';
const ZONE_ID = '07734747d69fc7e33b6fdf915539436b';
const API_HOST = `fixora-api.${ZONE}`;
const IDS = Object.freeze({
  project: railwayManifest.project.id,
  environment: railwayManifest.environment.id,
});

const copyConfig = () => JSON.parse(configText);
const copyBaseline = () => JSON.parse(baselineText);
const bound = () => Object.entries(copyConfig().hosts).filter(([, host]) => host !== null);
/** The committed Staging configuration: the approved binding, applied live (FIX-DEP-002 D7). */
const stagingText = readFileSync(join(repoRoot, 'deploy/cloudflare/staging.json'), 'utf8');
const copyStaging = () => JSON.parse(stagingText);
/** Staging as it was before the binding, derived from the committed file: nothing bound. */
const unboundStaging = () => unboundStagingEdge(copyStaging());

/** Railway's route target and ownership token of a host: values that must never be printed. */
const targetOf = (host) => `${host.split('.')[0]}-tgt9q.up.railway.app`;
const tokenOf = (host) => `rv-${host.split('.')[0]}-never-printed`;
const verifyHostOf = (host) =>
  host === ZONE ? '_railway-verify' : `_railway-verify.${host.slice(0, -(ZONE.length + 1))}`;

/** Railway's `domain status --json` answer for a bound host (CLI 5.71.0 shape). */
function railwayStatus(host, { acme = false } = {}) {
  const records = [
    {
      recordType: 'DNS_RECORD_TYPE_CNAME',
      name: host === ZONE ? '@' : host.split('.')[0],
      fqdn: host,
      requiredValue: targetOf(host),
      currentValue: '',
      status: 'DNS_RECORD_STATUS_REQUIRES_UPDATE',
      zone: ZONE,
      purpose: 'DNS_RECORD_PURPOSE_TRAFFIC_ROUTE',
    },
  ];
  if (acme) {
    records.push({
      recordType: 'DNS_RECORD_TYPE_CNAME',
      name: `_acme-challenge.${host.split('.')[0]}`,
      fqdn: `_acme-challenge.${host}`,
      requiredValue: `${host.split('.')[0]}.acme-tgt.up.railway.app`,
      currentValue: '',
      status: 'DNS_RECORD_STATUS_REQUIRES_UPDATE',
      zone: ZONE,
      purpose: 'DNS_RECORD_PURPOSE_ACME_DNS01_CHALLENGE',
    });
  }
  return {
    domain: {
      id: `dom-${host}`,
      domain: host,
      type: 'custom',
      targetPort: 3000,
      syncStatus: 'ACTIVE',
      dnsRecords: records,
      verification: { verified: false, dnsHost: verifyHostOf(host), token: tokenOf(host) },
    },
  };
}

// ---------------------------------------------------------------------------------------------
// A fake Railway CLI: link, status and domain status, nothing else.
// ---------------------------------------------------------------------------------------------

const configDir = mkdtempSync(join(tmpdir(), 'fixora-cloudflare-test-'));
after(() => rmSync(configDir, { recursive: true, force: true }));
let configFiles = 0;

function fakeRailway({
  statuses,
  missing = [],
  linked = IDS,
  recordDir = repoRoot,
  names = { project: railwayManifest.project.name, environment: railwayManifest.environment.name },
} = {}) {
  configFiles += 1;
  const configPath = join(configDir, `railway-${String(configFiles)}.json`);
  writeFileSync(configPath, JSON.stringify({ projects: {} }));
  const answers = statuses ?? new Map(bound().map(([, host]) => [host, railwayStatus(host)]));
  const calls = [];
  const ok = (value) => ({ status: 0, stdout: JSON.stringify(value) });
  const runner = (args) => {
    calls.push(args);
    if (args[0] === 'link') {
      writeFileSync(
        configPath,
        JSON.stringify({
          projects: { [recordDir]: { project: linked.project, environment: linked.environment } },
        }),
      );
      return ok({});
    }
    if (args[0] === 'status') {
      return ok({
        id: linked.project,
        name: names.project,
        workspaceId: railwayManifest.workspace.id,
        environments: { edges: [{ node: { id: linked.environment, name: names.environment } }] },
      });
    }
    if (args[0] === 'domain' && args[1] === 'status') {
      const host = args[2];
      const role = args[args.indexOf('--service') + 1];
      if (missing.includes(role) || !answers.has(host)) {
        return { status: 1, stdout: `Domain '${host}' not found` };
      }
      return ok(answers.get(host));
    }
    throw new Error(`unexpected railway call: ${args.join(' ')}`);
  };
  return { runner, calls, configPath };
}

// ---------------------------------------------------------------------------------------------
// A fake Cloudflare API behind `fetch`, state in memory.
// ---------------------------------------------------------------------------------------------

const WWW = Object.freeze({
  id: 'f'.repeat(32),
  type: 'CNAME',
  name: `www.${ZONE}`,
  content: 'owner-site.example.net',
  proxied: false,
  ttl: 1,
  comment: null,
});

const FREE_DEFAULT = Object.freeze({
  id: 'e'.repeat(32),
  action: 'execute',
  expression: 'true',
  action_parameters: { id: FREE_MANAGED_RULESET_ID },
  description: 'Cloudflare Free Managed Ruleset',
  enabled: true,
});

/** The zone before this requirement: the owner's `www` record and Cloudflare's defaults. */
function freshZone() {
  return {
    zone: { id: ZONE_ID, name: ZONE, status: 'active', plan: { name: 'Free Website' } },
    records: [structuredClone(WWW)],
    settings: {
      ssl_automatic_mode: 'auto',
      ssl: 'flexible',
      always_use_https: 'off',
      min_tls_version: '1.0',
      security_level: 'medium',
    },
    bot: { fight_mode: false },
    phases: { [PHASES.wafManaged]: [structuredClone(FREE_DEFAULT)] },
    pageRules: [],
    workerRoutes: [],
  };
}

let recordIds = 0;

/**
 * The zone after a clean apply of the committed configurations: Development's records, Staging's
 * (bound live, FIX-DEP-002 D7) and the shared cache phase with both bypass rules (D8). With
 * `staging: false`, the zone as Development alone left it, before Staging was bound.
 */
function appliedZone({ staging = true } = {}) {
  const zone = freshZone();
  for (const [name, value] of TLS_SETTINGS) zone.settings[name] = value;
  const entries = [{ fileName: 'development.json', config: copyConfig(), pad: 'a' }];
  if (staging) entries.push({ fileName: 'staging.json', config: copyStaging(), pad: 'c' });
  zone.phases[PHASES.cache] = zoneCacheRules(context.baseline, entries).map((rule) => ({
    id: `rule-${rule.ref}`,
    ...rule,
  }));
  for (const { config, pad } of entries) {
    for (const [role, host] of Object.entries(config.hosts)) {
      if (host === null) continue;
      for (const record of desiredRecords(role, host, railwayStatus(host), ZONE).records) {
        recordIds += 1;
        zone.records.push({
          id: String(recordIds).padStart(32, pad),
          type: record.type,
          name: record.name,
          content: record.type === 'TXT' ? `"${record.content}"` : record.content,
          proxied: record.proxied,
          ttl: 1,
          comment: RECORD_COMMENT,
        });
      }
    }
  }
  return zone;
}

function fakeCloudflare(
  state = freshZone(),
  { forbidden = () => false, failWrite = () => false } = {},
) {
  const requests = [];
  const writes = [];
  const reply = (status, body) => ({ status, json: async () => body });
  const ok = (result, extra = {}) => reply(200, { success: true, errors: [], result, ...extra });
  const fetch = async (url, init = {}) => {
    requests.push({ url, init });
    const parsed = new URL(url);
    const path = parsed.pathname.replace(/^\/client\/v4/, '');
    const method = init.method ?? 'GET';
    const body = init.body === undefined ? undefined : JSON.parse(init.body);
    if (forbidden(method, path)) {
      return reply(403, { success: false, errors: [{ code: 10000, message: `denied ${TOKEN}` }] });
    }
    if (method !== 'GET') {
      writes.push({ method, path, body });
      if (failWrite(method, path)) {
        return reply(500, { success: false, errors: [{ message: `boom ${targetOf(API_HOST)}` }] });
      }
    }
    const zonePath = `/zones/${state.zone.id}`;
    if (!path.startsWith('/zones/')) return reply(404, { success: false });
    if (path === `/zones/${ZONE_ID}` && method === 'GET') {
      return state.zone.id === ZONE_ID ? ok(state.zone) : reply(404, { success: false });
    }
    if (path === `${zonePath}/dns_records` && method === 'GET') {
      const perPage = Number(parsed.searchParams.get('per_page'));
      const page = Number(parsed.searchParams.get('page'));
      const result = state.records.slice((page - 1) * perPage, page * perPage);
      return ok(structuredClone(result), {
        result_info: {
          page,
          per_page: perPage,
          total_pages: Math.max(1, Math.ceil(state.records.length / perPage)),
        },
      });
    }
    if (path === `${zonePath}/dns_records/batch` && method === 'POST') {
      for (const { id } of body.deletes ?? []) {
        const record = state.records.find((entry) => entry.id === id);
        if (record?.comment !== RECORD_COMMENT)
          throw new Error('deleted a record that is not ours');
        state.records = state.records.filter((entry) => entry.id !== id);
      }
      for (const patch of body.patches ?? []) {
        const record = state.records.find((entry) => entry.id === patch.id);
        if (record?.comment !== RECORD_COMMENT)
          throw new Error('patched a record that is not ours');
        Object.assign(record, patch);
      }
      for (const post of body.posts ?? []) {
        recordIds += 1;
        state.records.push({ id: String(recordIds).padStart(32, 'b'), ...post });
      }
      return ok({});
    }
    const setting = new RegExp(`^${zonePath}/settings/([a-z_]+)$`).exec(path);
    if (setting !== null) {
      if (method === 'PATCH') state.settings[setting[1]] = body.value;
      return ok({ id: setting[1], value: state.settings[setting[1]] });
    }
    if (path === `${zonePath}/bot_management`) return ok(state.bot);
    const phase = new RegExp(`^${zonePath}/rulesets/phases/([a-z_]+)/entrypoint$`).exec(path);
    if (phase !== null) {
      if (method === 'PUT') {
        state.phases[phase[1]] = body.rules;
        return ok({ rules: body.rules });
      }
      const rules = state.phases[phase[1]];
      return rules === undefined
        ? reply(404, { success: false })
        : ok({ rules: structuredClone(rules) });
    }
    if (path === `${zonePath}/pagerules`) return ok(state.pageRules);
    if (path === `${zonePath}/workers/routes`) return ok(state.workerRoutes);
    return reply(404, { success: false });
  };
  return { fetch, requests, writes, state };
}

/** Runs `apply.mjs <mode>` against the fakes; collects every output line. */
async function run(
  mode,
  {
    config = copyConfig(),
    baseline,
    cloudflare = fakeCloudflare(),
    railway = fakeRailway(),
    env = { CLOUDFLARE_API_TOKEN: TOKEN },
    validate = () => [],
    root = repoRoot,
    makeRunner,
    args = [],
    siblings,
    railwayManifest: railwayFor = railwayManifest,
  } = {},
) {
  const lines = [];
  const code = await main([mode, ...args], {
    fetch: cloudflare.fetch,
    env,
    runner: makeRunner === undefined ? railway.runner : undefined,
    makeRunner,
    out: (line) => lines.push(line),
    root,
    config,
    baseline,
    validate,
    railwayManifest: railwayFor,
    railwayConfig: railway.configPath,
    siblings,
  });
  return { code, lines, output: lines.join('\n'), cloudflare, railway };
}

/** No value that must stay private appears in the output. */
function assertNoValues(output) {
  assert.equal(output.includes(TOKEN), false, 'the token');
  assert.equal(output.includes('up.railway.app'), false, 'a record target');
  assert.equal(output.includes('never-printed'), false, 'a TXT value');
  assert.equal(output.includes('owner-site.example.net'), false, "the www record's target");
  for (const line of output.split('\n')) assert.deepEqual(contentFindings(line), [], line);
}

const findingsOf = (config, baseline = context.baseline) =>
  checkConfig(config, { ...context, baseline }).map((item) => `${item.code} ${item.subject}`);

// ---------------------------------------------------------------------------------------------
// The configuration
// ---------------------------------------------------------------------------------------------

describe('deploy/cloudflare/development.json', () => {
  test('satisfies every rule', () => {
    assert.deepEqual(findingsOf(copyConfig()), []);
  });

  test('records the owner answers: the temporary zone, the apex for homeowner-web, Operations and Management behind Access (OD-W8-13)', () => {
    const config = copyConfig();
    assert.deepEqual(
      { name: config.zone.name, id: config.zone.id, dedicated: config.zone.dedicatedNonProduction },
      { name: ZONE, id: ZONE_ID, dedicated: true },
    );
    assert.deepEqual(config.hosts, {
      'homeowner-web': ZONE,
      'technician-web': `fixora-technician.${ZONE}`,
      'operations-web': `fixora-operations.${ZONE}`,
      'contractor-web': `fixora-contractor.${ZONE}`,
      'management-web': `fixora-management.${ZONE}`,
      'fixora-api': API_HOST,
    });
    assert.deepEqual(
      config.foreignRecords.map((record) => record.name),
      [`www.${ZONE}`],
    );
    assert.deepEqual(config.interimAcceptance.controls, [...INTERIM_CONTROLS]);
    assert.equal(config.interimAcceptance.environment, 'development');
  });

  test('holds no account ID, token or secret-shaped string', () => {
    for (const line of configText.split('\n')) assert.deepEqual(contentFindings(line), [], line);
    const keys = [];
    const walk = (value) => {
      if (value === null || typeof value !== 'object') return;
      for (const [key, inner] of Object.entries(value)) {
        keys.push(key);
        walk(inner);
      }
    };
    walk(copyConfig());
    for (const key of keys) assert.doesNotMatch(key, /account|token|secret|key/i, key);
  });

  test('gives the CORS origins of the three bound web roles', () => {
    assert.equal(
      corsValue(copyConfig(), context.publicRoles),
      `https://${ZONE},https://fixora-technician.${ZONE},https://fixora-contractor.${ZONE}`,
    );
  });

  const set = (path, value) => (config) => {
    const parts = path.split('.');
    let target = config;
    for (const part of parts.slice(0, -1)) target = target[part];
    if (value === undefined) Reflect.deleteProperty(target, parts.at(-1));
    else target[parts.at(-1)] = value;
  };
  const violations = [
    ['a malformed zone id', set('zone.id', 'ADB68D29'), 'CLOUDFLARE_IDS zone'],
    ['an id without a name', set('zone.name', null), 'CLOUDFLARE_IDS zone'],
    ["the progress site's zone", set('zone.name', 'plaidware.com'), 'CLOUDFLARE_IDS zone'],
    ['an account ID in the zone', set('zone.accountId', 'a'.repeat(32)), 'CLOUDFLARE_IDS zone'],
    ['a token field', set('token', 'x'), 'CLOUDFLARE_IDS configuration'],
    [
      'dedicatedNonProduction not a boolean',
      set('zone.dedicatedNonProduction', 'yes'),
      'CLOUDFLARE_ZONE zone',
    ],
    [
      'a production configuration',
      set('environment', 'production'),
      'CLOUDFLARE_ENVIRONMENT environment',
    ],
    [
      'another baseline',
      set('baseline', 'deploy/cloudflare/waf.json'),
      'CLOUDFLARE_BASELINE baseline',
    ],
    [
      'a name two labels below the zone',
      set('hosts.fixora-api', `api.dev.${ZONE}`),
      'CLOUDFLARE_HOST fixora-api',
    ],
    [
      'a name outside the zone',
      set('hosts.fixora-api', 'fixora-api.example.com'),
      'CLOUDFLARE_HOST fixora-api',
    ],
    [
      'a name under up.railway.app',
      set('hosts.fixora-api', 'fixora.up.railway.app'),
      'CLOUDFLARE_HOST fixora-api',
    ],
    [
      'a duplicated name',
      set('hosts.contractor-web', `fixora-technician.${ZONE}`),
      'CLOUDFLARE_HOST contractor-web',
    ],
    [
      'a hostname on fixora-worker',
      set('hosts.fixora-worker', `worker.${ZONE}`),
      'CLOUDFLARE_HOST fixora-worker',
    ],
    ['a hostname on postgres', set('hosts.postgres', `db.${ZONE}`), 'CLOUDFLARE_HOST postgres'],
    [
      'a public role missing',
      set('hosts.technician-web', undefined),
      'CLOUDFLARE_HOST technician-web',
    ],
    ['a host in upper case', set('hosts.fixora-api', `API.${ZONE}`), 'CLOUDFLARE_HOST fixora-api'],
    ['ssl strict', set('tls.ssl', 'strict'), 'CLOUDFLARE_TLS tls'],
    ['ssl flexible', set('tls.ssl', 'flexible'), 'CLOUDFLARE_TLS tls'],
    ['min_tls_version 1.0', set('tls.min_tls_version', '1.0'), 'CLOUDFLARE_TLS tls'],
    ['Automatic SSL/TLS left on', set('tls.ssl_automatic_mode', 'auto'), 'CLOUDFLARE_TLS tls'],
    ['no cache bypass for the API', set('cache', []), 'CLOUDFLARE_CACHE cache'],
    [
      'a cache rule for a web host',
      set('cache', [
        { role: 'fixora-api', mode: 'bypass' },
        { role: 'homeowner-web', mode: 'bypass' },
      ]),
      'CLOUDFLARE_CACHE cache',
    ],
    [
      'a foreign record on a routing name',
      set('foreignRecords', [{ name: API_HOST, type: 'A' }]),
      `CLOUDFLARE_DNS ${API_HOST}`,
    ],
    [
      'a binding without an interim acceptance',
      set('interimAcceptance', undefined),
      'CLOUDFLARE_UNRESOLVED fixora-api',
    ],
    [
      'an acceptance in a staging configuration',
      set('environment', 'staging'),
      'CLOUDFLARE_INTERIM interimAcceptance',
    ],
    [
      'an acceptance naming another decision',
      set('interimAcceptance.decision', 'OD-DEP-004-04'),
      'CLOUDFLARE_INTERIM interimAcceptance',
    ],
    [
      'an acceptance for staging',
      set('interimAcceptance.environment', 'staging'),
      'CLOUDFLARE_INTERIM interimAcceptance',
    ],
    [
      'an acceptance missing a control',
      (config) =>
        (config.interimAcceptance.controls = config.interimAcceptance.controls.filter(
          (c) => c !== 'rateLimit',
        )),
      'CLOUDFLARE_INTERIM interimAcceptance',
    ],
    [
      'an acceptance missing a surface',
      (config) =>
        (config.interimAcceptance.surfaces = config.interimAcceptance.surfaces.filter(
          (s) => s !== 'api-manage',
        )),
      'CLOUDFLARE_INTERIM interimAcceptance',
    ],
    [
      "a Development acceptance naming Staging's decision",
      set('interimAcceptance.decision', 'OD-DEP-002-01'),
      'CLOUDFLARE_INTERIM interimAcceptance',
    ],
    [
      'an acceptance in a production configuration',
      (config) => {
        config.environment = 'production';
        config.interimAcceptance.environment = 'production';
      },
      'CLOUDFLARE_INTERIM interimAcceptance',
    ],
    [
      'an acceptance naming accessMechanism',
      (config) => config.interimAcceptance.controls.push('accessMechanism'),
      'CLOUDFLARE_INTERIM interimAcceptance',
    ],
  ];

  for (const role of ['operations-web', 'management-web']) {
    test(`catches a hostname on ${role} while its access mechanism is open (OD-SEC-002-06)`, () => {
      const baseline = copyBaseline();
      baseline.roles.find((entry) => entry.role === role).accessMechanism = {
        unresolved: 'OD-SEC-002-06',
      };
      assert.ok(
        findingsOf(copyConfig(), baseline).includes(`CLOUDFLARE_ACCESS_UNRESOLVED ${role}`),
      );
    });
  }

  test('the baseline decides the staff roles: Cloudflare Access, with the origin check of ADR-0015', () => {
    for (const role of ['operations-web', 'management-web']) {
      const entry = context.baseline.roles.find((candidate) => candidate.role === role);
      assert.deepEqual(entry.accessMechanism, {
        value: 'cloudflare-access',
        decided: 'OD-SEC-002-06',
      });
      assert.deepEqual(entry.originLock, {
        value: 'cloudflare-access-jwt',
        decided: 'OD-SEC-002-07',
      });
    }
  });

  for (const [label, mutate, expected] of violations) {
    test(`catches ${label}`, () => {
      const config = copyConfig();
      mutate(config);
      const found = findingsOf(config);
      assert.ok(found.includes(expected), `${expected} in ${found.join('; ')}`);
    });
  }

  test('the acceptance covers exactly the controls and surfaces the bindings leave open', () => {
    const config = copyConfig();
    for (const role of Object.keys(config.hosts)) {
      if (role !== 'homeowner-web') config.hosts[role] = null;
    }
    config.cache = [];
    config.interimAcceptance.controls = [
      'originLock',
      'originTlsUnauthenticated',
      'managedWaf',
      'browserIntegrityCheck',
    ];
    config.interimAcceptance.surfaces = ['homeowner-site'];
    assert.deepEqual(findingsOf(config), []);
    config.interimAcceptance.surfaces = [];
    assert.ok(findingsOf(config).includes('CLOUDFLARE_INTERIM interimAcceptance'));
  });

  test('a binding without acceptance names each open control and its decision', () => {
    const config = copyConfig();
    delete config.interimAcceptance;
    const message = checkConfig(config, context).find(
      (item) => item.code === 'CLOUDFLARE_UNRESOLVED' && item.subject === 'fixora-api',
    ).message;
    for (const part of [
      'originLock (OD-SEC-002-07)',
      'rateLimit (OD-SEC-002-01)',
      'bodyLimit (OD-SEC-002-14)',
      'healthExposure (OD-SEC-002-05)',
      'secureHeaders (OD-SEC-002-15)',
    ]) {
      assert.ok(message.includes(part), part);
    }
  });

  test('with every host null nothing is bound and nothing needs an acceptance', () => {
    const config = copyConfig();
    for (const role of Object.keys(config.hosts)) config.hosts[role] = null;
    config.cache = [];
    delete config.interimAcceptance;
    assert.deepEqual(findingsOf(config), []);
    assert.equal(corsValue(config, context.publicRoles), 'none');
  });

  test('routing names: the apex or one label below the zone', () => {
    assert.equal(routingNameKind(ZONE, ZONE), 'apex');
    assert.equal(routingNameKind(API_HOST, ZONE), 'label');
    assert.equal(routingNameKind(`a.b.${ZONE}`, ZONE), undefined);
    assert.equal(routingNameKind(`x${ZONE}`, ZONE), undefined);
    assert.equal(routingNameKind(`-a.${ZONE}`, ZONE), undefined);
  });

  test('every finding code is exercised by a violation here or below', () => {
    const exercised = new Set(violations.map(([, , expected]) => expected.split(' ')[0]));
    const elsewhere = [
      'CLOUDFLARE_SCOPE',
      'CLOUDFLARE_CHALLENGE',
      'CLOUDFLARE_FOREIGN_RULE',
      'CLOUDFLARE_PLAN_LIMIT',
      'CLOUDFLARE_ORIGIN_UNLOCKED',
      // FIX-SEC-005 Part 3b: exercised by the tests of a staff role's open access mechanism above
      'CLOUDFLARE_ACCESS_UNRESOLVED',
      // FIX-DEP-002 D8: a property of two configurations, exercised in "one zone, two configurations".
      'CLOUDFLARE_ZONE_SHARED',
    ];
    for (const code of CLOUDFLARE_CODES) {
      assert.ok(exercised.has(code) || elsewhere.includes(code), code);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Translation (D10, D11)
// ---------------------------------------------------------------------------------------------

/** Evaluates the subset of Cloudflare's rule language the translator writes. */
function evaluate(expression, host, path) {
  const js = expression
    .replace(/http\.host eq ("[^"]*")/g, 'host === $1')
    .replace(/http\.request\.uri\.path eq ("[^"]*")/g, 'path === $1')
    .replace(/starts_with\(http\.request\.uri\.path, ("[^"]*")\)/g, 'path.startsWith($1)')
    .replace(/ends_with\(http\.request\.uri\.path, ("[^"]*")\)/g, 'path.endsWith($1)')
    .replaceAll(' and ', ' && ')
    .replaceAll(' or ', ' || ');
  return new Function('host', 'path', `return ${js};`)(host, path);
}

describe('the expression builder', () => {
  test('a prefix covers itself and every path below it by whole segments, never a sibling', () => {
    const expression = surfaceExpression(API_HOST, { prefix: '/api/v1/ops' });
    for (const path of ['/api/v1/ops', '/api/v1/ops/', '/api/v1/ops/cases/1']) {
      assert.equal(evaluate(expression, API_HOST, path), true, path);
    }
    for (const path of ['/api/v1/opsx', '/api/v1', '/api/v1/manage/ops']) {
      assert.equal(evaluate(expression, API_HOST, path), false, path);
    }
    assert.equal(evaluate(expression, ZONE, '/api/v1/ops'), false, 'another host');
  });

  test('a lastSegment matcher covers only paths below its prefix ending in that segment', () => {
    const expression = surfaceExpression(API_HOST, {
      prefix: '/api/v1',
      lastSegment: 'upload-requests',
    });
    for (const path of [
      '/api/v1/jobs/1/upload-requests',
      '/api/v1/upload-requests',
      '/api/v1/jobs/1/upload-requests/',
    ]) {
      assert.equal(evaluate(expression, API_HOST, path), true, path);
    }
    for (const path of [
      '/upload-requests',
      '/api/v2/upload-requests',
      '/api/v1/jobs/x-upload-requests',
      '/api/v1/upload-requests/1',
    ]) {
      assert.equal(evaluate(expression, API_HOST, path), false, path);
    }
  });

  test('every baseline surface on its bound host matches its own representative paths', () => {
    const config = copyConfig();
    for (const role of context.baseline.roles) {
      const host = config.hosts[role.role] ?? `${role.role}.${ZONE}`;
      for (const surface of role.surfaces) {
        const expression = surfaceExpression(host, surface.match);
        const base = surface.match.prefix === '/' ? '' : surface.match.prefix;
        const sample =
          surface.match.lastSegment === undefined
            ? `${base}/x`
            : `${base}/x/${surface.match.lastSegment}`;
        assert.equal(evaluate(expression, host, sample), true, `${surface.id} ${sample}`);
        assert.equal(evaluate(expression, `other.${ZONE}`, sample), false, surface.id);
      }
    }
  });
});

/** A copy of the baseline with every WAF field and the plan decided. */
function decidedBaseline({ plan = 'pro', action = 'block', sensitivity = 'default' } = {}) {
  const baseline = copyBaseline();
  baseline.plan = { value: plan, decided: 'OD-SEC-002-03' };
  for (const role of baseline.roles) {
    for (const surface of role.surfaces) {
      surface.waf.action = { value: action, decided: 'OD-SEC-002-02' };
      surface.waf.sensitivity = { value: sensitivity, decided: 'OD-SEC-002-02' };
    }
  }
  return baseline;
}

describe('translation', () => {
  test('the real baseline writes no WAF rule and names the open decisions', () => {
    assert.deepEqual(translateWaf(context.baseline, copyConfig(), context.publicRoles), {
      unresolved: ['OD-SEC-002-02', 'OD-SEC-002-03'],
      findings: [],
      rules: [],
    });
  });

  test('one cache bypass rule on the API host, none on the web hosts', () => {
    const rules = translateCache(context.baseline, copyConfig());
    assert.deepEqual(rules, [
      {
        ref: 'fixora-cache-bypass-fixora-api',
        description: `${RECORD_COMMENT} cache bypass fixora-api`,
        expression: `(http.host eq "${API_HOST}")`,
        action: 'set_cache_settings',
        action_parameters: { cache: false },
        enabled: true,
      },
    ]);
  });

  test('a decided Pro baseline translates to one managed rule per bound surface, API rules overridden to block', () => {
    const { rules, findings, unresolved } = translateWaf(
      decidedBaseline(),
      copyConfig(),
      context.publicRoles,
    );
    assert.deepEqual(findings, []);
    assert.deepEqual(unresolved, []);
    assert.equal(rules.length, 13);
    for (const rule of rules) {
      assert.ok(rule.ref.startsWith('fixora-waf-cloudflare-'), rule.ref);
      assert.equal(rule.action, 'execute');
      assert.deepEqual(rule.action_parameters.overrides, { action: 'block' });
    }
    const ops = rules.find((rule) => rule.ref.endsWith('-api-ops'));
    assert.equal(evaluate(ops.expression, API_HOST, '/api/v1/ops/x'), true);
  });

  test('more rules, or an override, than the decided plan offers is CLOUDFLARE_PLAN_LIMIT', () => {
    const free = translateWaf(decidedBaseline({ plan: 'free' }), copyConfig(), context.publicRoles);
    assert.ok(free.findings.some((item) => item.code === 'CLOUDFLARE_PLAN_LIMIT'));
    assert.deepEqual(free.rules, []);
    const log = translateWaf(decidedBaseline({ action: 'log' }), copyConfig(), context.publicRoles);
    assert.ok(log.findings.some((item) => item.code === 'CLOUDFLARE_PLAN_LIMIT'));
    const config = copyConfig();
    for (const role of [
      'technician-web',
      'operations-web',
      'contractor-web',
      'management-web',
      'fixora-api',
    ])
      config.hosts[role] = null;
    const many = translateWaf(
      decidedBaseline({ plan: 'free', action: 'default' }),
      config,
      context.publicRoles,
    );
    assert.equal(many.rules.length, 1, 'one web host fits the Free plan');
    const all = translateWaf(
      decidedBaseline({ plan: 'free', action: 'default' }),
      copyConfig(),
      context.publicRoles,
    );
    assert.ok(
      all.findings.some(
        (item) => item.code === 'CLOUDFLARE_PLAN_LIMIT' && item.subject === PHASES.wafManaged,
      ),
    );
  });

  test('a challenge on an API-host rule is refused; an undecided sensitivity mapping stays open', () => {
    const challenge = translateWaf(
      decidedBaseline({ action: 'managed_challenge' }),
      copyConfig(),
      context.publicRoles,
    );
    assert.ok(
      challenge.findings.some(
        (item) => item.code === 'CLOUDFLARE_CHALLENGE' && item.subject.startsWith('fixora-api/'),
      ),
    );
    const high = translateWaf(
      decidedBaseline({ sensitivity: 'high' }),
      copyConfig(),
      context.publicRoles,
    );
    assert.ok(high.unresolved.includes('OD-SEC-002-02'));
    assert.deepEqual(high.rules, []);
  });
});

// ---------------------------------------------------------------------------------------------
// The guards
// ---------------------------------------------------------------------------------------------

describe('the guards', () => {
  test('a baseline the validator refuses stops everything with exit 2', async () => {
    const baseline = copyBaseline();
    baseline.roles[0].surfaces[0].rateLimit.requests = 100;
    const validate = (value) =>
      typeof value.roles[0].surfaces[0].rateLimit.requests === 'number'
        ? [
            {
              code: 'EDGE_THRESHOLD_INVENTED',
              path: '#/roles/0/surfaces/0/rateLimit/requests',
              message: 'x',
            },
          ]
        : [];
    const result = await run('verify', { baseline, validate });
    assert.equal(result.code, 2);
    assert.match(
      result.output,
      /FAIL CLOUDFLARE_BASELINE #\/roles\/0\/surfaces\/0\/rateLimit\/requests: EDGE_THRESHOLD_INVENTED/,
    );
    assert.equal(result.cloudflare.requests.length, 0);
  });

  test('an unbuilt @fixora/platform-security refuses with exit 2', async () => {
    const root = mkdtempSync(join(tmpdir(), 'fixora-cloudflare-root-'));
    try {
      for (const rel of [
        'docs/06-build/railway-cloudflare-deployment-manifest.yaml',
        BASELINE_PATH,
      ]) {
        mkdirSync(dirname(join(root, rel)), { recursive: true });
        copyFileSync(join(repoRoot, rel), join(root, rel));
      }
      const lines = [];
      const fake = fakeCloudflare();
      const code = await main(['plan'], {
        fetch: fake.fetch,
        env: { CLOUDFLARE_API_TOKEN: TOKEN },
        out: (line) => lines.push(line),
        root,
        config: copyConfig(),
      });
      assert.equal(code, 2);
      assert.match(
        lines.join('\n'),
        /REFUSED CLOUDFLARE_BASELINE baseline: @fixora\/platform-security is not built/,
      );
      assert.equal(fake.requests.length, 0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('a configuration that breaks a rule calls nothing', async () => {
    const config = copyConfig();
    delete config.interimAcceptance;
    const result = await run('apply', { config });
    assert.equal(result.code, 1);
    assert.match(result.output, /FAIL CLOUDFLARE_UNRESOLVED fixora-api/);
    assert.match(result.output, /nothing was called/);
    assert.equal(result.cloudflare.requests.length, 0);
    assert.equal(result.railway.calls.length, 0);
  });

  test('no token: exit 2 and no call', async () => {
    for (const env of [{}, { CLOUDFLARE_API_TOKEN: '  ' }]) {
      const result = await run('plan', { env });
      assert.equal(result.code, 2);
      assert.match(result.output, /REFUSED CLOUDFLARE_API_TOKEN is not set/);
      assert.equal(result.cloudflare.requests.length, 0);
    }
  });

  for (const [label, change, expected] of [
    [
      'another zone name',
      (state) => (state.zone.name = 'example.com'),
      /CLOUDFLARE_ZONE zone: the zone ID does not answer the configured name/,
    ],
    [
      'an inactive zone',
      (state) => (state.zone.status = 'pending'),
      /CLOUDFLARE_ZONE nawazcoded\.me: the zone is not active/,
    ],
    [
      'an unknown zone ID',
      (state) => (state.zone.id = '0'.repeat(32)),
      /CLOUDFLARE_ZONE zone: GET zones\/\{zone\} answered 404/,
    ],
  ]) {
    test(`the zone guard refuses ${label} with exit 2 before any other call`, async () => {
      const state = freshZone();
      change(state);
      const cloudflare = fakeCloudflare(state);
      const result = await run('apply', { cloudflare });
      assert.equal(result.code, 2);
      assert.match(result.output, expected);
      assert.equal(cloudflare.requests.length, 1);
      assert.equal(result.railway.calls.length, 0);
    });
  }

  test('--allow-pending prepares a pending zone with plan and apply, never with verify', async () => {
    for (const mode of ['plan', 'apply']) {
      const state = freshZone();
      state.zone.status = 'pending';
      const result = await run(mode, {
        cloudflare: fakeCloudflare(state),
        args: ['--allow-pending'],
      });
      assert.doesNotMatch(result.output, /the zone is not active/, mode);
      assert.ok(result.cloudflare.requests.length > 1, mode);
    }
    const pending = freshZone();
    pending.zone.status = 'pending';
    const verify = await run('verify', {
      cloudflare: fakeCloudflare(pending),
      args: ['--allow-pending'],
    });
    assert.equal(verify.code, 2);
    assert.match(verify.output, /the zone is not active/);
    for (const status of ['moved', 'deactivated', 'initializing']) {
      const state = freshZone();
      state.zone.status = status;
      const result = await run('apply', {
        cloudflare: fakeCloudflare(state),
        args: ['--allow-pending'],
      });
      assert.equal(result.code, 2, status);
      assert.match(result.output, /the zone is not active/, status);
    }
  });

  test('Page Rules unreadable with an account token (1011) is an owner confirmation, not a pass or a stop', async () => {
    const state = freshZone();
    const base = fakeCloudflare(state);
    const cloudflare = {
      ...base,
      fetch: async (url, init) => {
        if (String(url).endsWith('/pagerules')) {
          base.requests.push({ method: init?.method ?? 'GET', path: '/pagerules' });
          return new Response(
            JSON.stringify({
              success: false,
              errors: [
                {
                  code: 1011,
                  message: 'Page Rules endpoint does not support account owned tokens.',
                },
              ],
            }),
            { status: 400, headers: { 'content-type': 'application/json' } },
          );
        }
        return base.fetch(url, init);
      },
    };
    const result = await run('plan', { cloudflare });
    assert.doesNotMatch(result.output, /answered 400/);
    assert.match(
      result.output,
      /OWNER-CONFIRM pagerules: an account-owned token cannot read Page Rules/,
    );
  });

  test('a 403 on the zone read is CLOUDFLARE_SCOPE, exit 2', async () => {
    const cloudflare = fakeCloudflare(freshZone(), {
      forbidden: (method, path) => path === `/zones/${ZONE_ID}`,
    });
    const result = await run('verify', { cloudflare });
    assert.equal(result.code, 2);
    assert.match(result.output, /REFUSED CLOUDFLARE_SCOPE zone/);
    assertNoValues(result.output);
  });

  test('the Railway link guard runs before any domain status, and a mismatch refuses', async () => {
    const railway = fakeRailway({ linked: { project: 'prj-other', environment: IDS.environment } });
    const result = await run('plan', { railway });
    assert.equal(result.code, 2);
    assert.match(result.output, /differ from the manifest/);
    assert.equal(
      railway.calls.some((args) => args[0] === 'domain'),
      false,
    );
  });

  test('the token goes only in the Authorization header, never in a URL or body', async () => {
    const result = await run('apply');
    assert.equal(result.code, 0, result.output);
    for (const { url, init } of result.cloudflare.requests) {
      assert.equal(url.includes(TOKEN), false);
      assert.equal(String(init.body ?? '').includes(TOKEN), false);
      assert.equal(init.headers.Authorization, `Bearer ${TOKEN}`);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// plan and apply
// ---------------------------------------------------------------------------------------------

describe('plan and apply', () => {
  test('plan on the fresh zone lists the settings in order, the cache rule and one DNS batch, and only reads', async () => {
    const result = await run('plan');
    assert.equal(result.code, 0, result.output);
    assert.ok(result.cloudflare.writes.length === 0, 'plan only reads');
    const planned = result.lines.filter((line) => line.includes(' PLAN '));
    assert.deepEqual(
      planned.slice(0, 4).map((line) => line.replace(/^cloudflare-apply PLAN /, '')),
      TLS_SETTINGS.map(
        ([name, value]) => `PATCH zones/${ZONE}/settings/${name} ${JSON.stringify(value)}`,
      ),
    );
    assert.match(
      planned[4],
      new RegExp(
        `PUT zones/${ZONE}/rulesets/phases/http_request_cache_settings/entrypoint rules: fixora-cache-bypass-fixora-api`,
      ),
    );
    assert.match(planned[5], /POST zones\/nawazcoded\.me\/dns_records\/batch /);
    for (const [, host] of bound()) {
      assert.ok(planned[5].includes(`post CNAME ${host} proxied`), host);
      assert.ok(planned[5].includes(`post TXT ${verifyHostOf(host)}.${ZONE} DNS only`), host);
    }
    assert.match(result.output, /plan: 6 call\(s\)/);
    assert.match(result.output, /STANDING CLOUDFLARE_ORIGIN_UNLOCKED fixora-api/);
    assert.match(
      result.output,
      /STOPPED CLOUDFLARE_UNRESOLVED waf: no WAF rule is written while OD-SEC-002-02, OD-SEC-002-03 are open/,
    );
    assert.match(result.output, /NOTE provider default: Cloudflare Free Managed Ruleset/);
    assertNoValues(result.output);
  });

  test('apply writes the settings first, then the cache rule, then one DNS batch; verify then passes', async () => {
    const result = await run('apply');
    assert.equal(result.code, 0, result.output);
    const { writes, state } = result.cloudflare;
    assert.deepEqual(
      writes.map((entry) => `${entry.method} ${pathLabel(entry.path)}`),
      [
        ...TLS_SETTINGS.map(([name]) => `PATCH zones/{zone}/settings/${name}`),
        'PUT zones/{zone}/rulesets/phases/http_request_cache_settings/entrypoint',
        'POST zones/{zone}/dns_records/batch',
      ],
    );
    const batch = writes.at(-1).body;
    assert.deepEqual(batch.deletes, []);
    assert.deepEqual(batch.patches, []);
    for (const post of batch.posts) {
      assert.equal(post.comment, RECORD_COMMENT);
      assert.equal(post.ttl, 1);
      assert.equal(post.proxied, post.type === 'CNAME' && !post.name.startsWith('_'));
    }
    const apex = batch.posts.find((post) => post.name === ZONE);
    assert.deepEqual([apex.type, apex.proxied, apex.content], ['CNAME', true, targetOf(ZONE)]);
    assert.ok(
      state.records.some((record) => record.id === WWW.id && record.content === WWW.content),
      'www untouched',
    );
    assert.equal(
      writes.some((entry) => /firewall/.test(entry.path)),
      false,
      'no WAF phase is written',
    );
    assert.deepEqual(
      state.phases[PHASES.wafManaged],
      [FREE_DEFAULT],
      'the provider default is kept',
    );
    assertNoValues(result.output);

    const verified = await run('verify', { cloudflare: fakeCloudflare(state) });
    assert.equal(verified.code, 0, verified.output);
    assert.match(verified.output, /verify: pass \(6 bound host\(s\)\)/);
    assert.match(verified.output, /STANDING CLOUDFLARE_ORIGIN_UNLOCKED/);
    const again = await run('plan', { cloudflare: fakeCloudflare(state) });
    assert.match(again.output, /plan: 0 call\(s\)/);
  });

  test("Railway's ownership TXT and ACME record are support names, DNS only", async () => {
    const statuses = new Map(
      bound().map(([, host]) => [host, railwayStatus(host, { acme: true })]),
    );
    const result = await run('apply', { railway: fakeRailway({ statuses }) });
    assert.equal(result.code, 0, result.output);
    const records = result.cloudflare.state.records;
    const acme = records.find((record) => record.name === `_acme-challenge.${API_HOST}`);
    assert.deepEqual([acme.type, acme.proxied], ['CNAME', false]);
    const txt = records.find((record) => record.name === `_railway-verify.fixora-api.${ZONE}`);
    assert.deepEqual(
      [txt.type, txt.proxied, txt.content],
      ['TXT', false, `railway-verify=${tokenOf(API_HOST)}`],
    );
    const verified = await run('verify', {
      cloudflare: fakeCloudflare(result.cloudflare.state),
      railway: fakeRailway({ statuses }),
    });
    assert.equal(verified.code, 0, verified.output);
  });

  test('a host whose Railway custom domain does not exist yet waits; the rest is applied', async () => {
    const result = await run('apply', { railway: fakeRailway({ missing: ['contractor-web'] }) });
    assert.equal(result.code, 1);
    assert.match(result.output, /WAITING contractor-web: no Railway custom domain yet/);
    assert.match(result.output, /INCOMPLETE contractor-web/);
    assert.equal(
      result.cloudflare.state.records.some((record) => record.name === `fixora-contractor.${ZONE}`),
      false,
    );
    const verified = await run('verify', {
      cloudflare: fakeCloudflare(result.cloudflare.state),
      railway: fakeRailway({ missing: ['contractor-web'] }),
    });
    assert.match(
      verified.output,
      /FAIL CLOUDFLARE_DNS contractor-web: has no Railway custom domain yet/,
    );
  });

  for (const role of ['fixora-api', 'homeowner-web']) {
    test(`a bound host (${role}) whose Railway status cannot be read keeps its records: nothing is written`, async () => {
      const host = copyConfig().hosts[role];
      const names = hostNames(host, ZONE);
      const before = appliedZone().records.filter((record) => names.includes(record.name));
      assert.ok(before.length >= 2, 'the applied zone holds the route and ownership records');
      for (const mode of ['plan', 'apply']) {
        const cloudflare = fakeCloudflare(appliedZone());
        const ids = new Set(cloudflare.state.records.map((record) => record.id));
        const result = await run(mode, { cloudflare, railway: fakeRailway({ missing: [role] }) });
        assert.equal(result.code, 1, result.output);
        assert.match(
          result.output,
          new RegExp(
            `FAIL CLOUDFLARE_DNS ${role}: Railway gave no status for its custom domain, but the zone holds its records; they are kept and nothing was written`,
          ),
        );
        assert.equal(/APPLY|PLAN .*delete/.test(result.output), false, result.output);
        assert.deepEqual(cloudflare.writes, []);
        assert.deepEqual(new Set(cloudflare.state.records.map((record) => record.id)), ids);
        assertNoValues(result.output);
      }
    });
  }

  test('planDns never deletes a record on a kept name, and deletes a stale duplicate of ours', () => {
    // Development's records alone: Staging's names are a sibling's (the D8 tests below).
    const zone = appliedZone({ staging: false });
    const ours = zone.records.filter((record) => record.comment === RECORD_COMMENT);
    const contractor = `fixora-contractor.${ZONE}`;
    const keep = hostNames(contractor, ZONE);
    const desired = bound()
      .filter(([, host]) => host !== contractor)
      .flatMap(([role, host]) => desiredRecords(role, host, railwayStatus(host), ZONE).records);
    assert.deepEqual(planDns(ours, desired, ZONE, { keep }).deletes, []);
    assert.deepEqual(
      planDns(ours, desired, ZONE)
        .deletes.map((entry) => entry.label)
        .sort(),
      [`CNAME ${contractor}`, `TXT _railway-verify.fixora-contractor.${ZONE}`],
    );
    const all = bound().flatMap(
      ([role, host]) => desiredRecords(role, host, railwayStatus(host), ZONE).records,
    );
    const ownership = ours.find((record) => record.name === `_railway-verify.fixora-api.${ZONE}`);
    const stale = { ...ownership, id: '6'.repeat(32), content: '"railway-verify=rv-old-token"' };
    const planned = planDns([...ours, stale], all, ZONE);
    assert.deepEqual(planned.deletes, [
      { id: stale.id, label: `TXT _railway-verify.fixora-api.${ZONE}` },
    ]);
    assert.deepEqual([planned.patches, planned.posts, planned.findings], [[], [], []]);
    assert.deepEqual(checkLiveDns(ours, all, copyConfig()), []);
    assert.deepEqual(
      checkLiveDns([...ours, stale], all, copyConfig()).map(
        (item) => `${item.code} ${item.subject}: ${item.message}`,
      ),
      [
        `CLOUDFLARE_DNS _railway-verify.fixora-api.${ZONE}: a TXT record of ours matches no declared record (a stale duplicate)`,
      ],
    );
  });

  test('a record without the comment on a routing name is never changed: apply writes nothing', async () => {
    const state = freshZone();
    state.records.push({
      id: 'c'.repeat(32),
      type: 'A',
      name: ZONE,
      content: '192.0.2.1',
      proxied: true,
      comment: null,
    });
    const cloudflare = fakeCloudflare(state);
    const result = await run('apply', { cloudflare });
    assert.equal(result.code, 1);
    assert.match(
      result.output,
      /FAIL CLOUDFLARE_DNS nawazcoded\.me: holds a A record without the "fixora FIX-DEP-004" comment/,
    );
    assert.match(result.output, /nothing was written/);
    assert.deepEqual(cloudflare.writes, []);
    assert.equal(result.output.includes('192.0.2.1'), false);
  });

  test("the owner's MX and TXT records at the apex stay beside the flattened CNAME, untouched", async () => {
    const state = freshZone();
    const mx = {
      id: '7'.repeat(32),
      type: 'MX',
      name: ZONE,
      content: 'mx.example.net',
      priority: 10,
      proxied: false,
      comment: null,
    };
    const spf = {
      id: '8'.repeat(32),
      type: 'TXT',
      name: ZONE,
      content: '"v=spf1 -all"',
      proxied: false,
      comment: null,
    };
    state.records.push(structuredClone(mx), structuredClone(spf));
    const result = await run('apply', { cloudflare: fakeCloudflare(state) });
    assert.equal(result.code, 0, result.output);
    assert.deepEqual(
      result.cloudflare.state.records.find((record) => record.id === mx.id),
      mx,
    );
    assert.deepEqual(
      result.cloudflare.state.records.find((record) => record.id === spf.id),
      spf,
    );
    const verified = await run('verify', { cloudflare: fakeCloudflare(result.cloudflare.state) });
    assert.equal(verified.code, 0, verified.output);
    const blocked = freshZone();
    blocked.records.push({
      id: '9'.repeat(32),
      type: 'CNAME',
      name: `fixora-api.${ZONE}`,
      content: 'x.example.net',
      proxied: false,
      comment: null,
    });
    const refused = await run('apply', { cloudflare: fakeCloudflare(blocked) });
    assert.match(
      refused.output,
      /FAIL CLOUDFLARE_DNS fixora-api\.nawazcoded\.me: holds a CNAME record without/,
    );
  });

  test('a record of ours with a stale value is patched, one on a name no longer declared is deleted', async () => {
    const state = appliedZone();
    const route = state.records.find((record) => record.name === API_HOST);
    route.content = 'old-target.up.railway.app';
    route.proxied = false;
    state.records.push({
      id: 'd'.repeat(32),
      type: 'CNAME',
      name: `fixora-old.${ZONE}`,
      content: 'x.up.railway.app',
      proxied: true,
      comment: RECORD_COMMENT,
    });
    const result = await run('apply', { cloudflare: fakeCloudflare(state) });
    assert.equal(result.code, 0, result.output);
    const batch = result.cloudflare.writes.at(-1).body;
    assert.deepEqual(batch.deletes, [{ id: 'd'.repeat(32) }]);
    assert.deepEqual(
      batch.patches.map((patch) => [patch.id, patch.proxied]),
      [[route.id, true]],
    );
    assert.match(result.output, /APPLY dns patch CNAME fixora-api\.nawazcoded\.me proxied/);
    assertNoValues(result.output);
  });

  test('zone-wide writes need dedicatedNonProduction: true', async () => {
    const config = copyConfig();
    config.zone.dedicatedNonProduction = false;
    // Alone on its zone: with Staging beside it the difference is CLOUDFLARE_ZONE_SHARED first.
    const result = await run('apply', { config, siblings: [] });
    assert.equal(result.code, 1);
    assert.match(
      result.output,
      /FAIL CLOUDFLARE_ZONE nawazcoded\.me: zone-wide writes need dedicatedNonProduction: true/,
    );
    assert.deepEqual(result.cloudflare.writes, []);
  });

  test('a hand-made rule in the cache phase stops the PUT, and nothing is written', async () => {
    const state = freshZone();
    state.phases[PHASES.cache] = [
      {
        id: '1',
        expression: '(http.host eq "other.example")',
        action: 'set_cache_settings',
        action_parameters: { cache: false },
      },
    ];
    const cloudflare = fakeCloudflare(state);
    const result = await run('apply', { cloudflare });
    assert.equal(result.code, 1);
    assert.match(
      result.output,
      /FAIL CLOUDFLARE_FOREIGN_RULE http_request_cache_settings: holds 1 rule\(s\) this script did not write/,
    );
    assert.deepEqual(cloudflare.writes, []);
  });

  test('a failed write stops apply and prints the path, never the answer', async () => {
    const cloudflare = fakeCloudflare(freshZone(), {
      failWrite: (method, path) => path.endsWith('/dns_records/batch'),
    });
    const result = await run('apply', { cloudflare });
    assert.equal(result.code, 1);
    assert.match(
      result.output,
      /FAIL POST zones\/\{zone\}\/dns_records\/batch answered 500; nothing after it was written/,
    );
    assertNoValues(result.output);
  });

  test('a 403 on a write is CLOUDFLARE_SCOPE', async () => {
    const cloudflare = fakeCloudflare(freshZone(), {
      forbidden: (method, path) => method === 'PATCH' && path.endsWith('/ssl_automatic_mode'),
    });
    const result = await run('apply', { cloudflare });
    assert.equal(result.code, 1);
    assert.match(
      result.output,
      /FAIL CLOUDFLARE_SCOPE zones\/\{zone\}\/settings\/ssl_automatic_mode: the token cannot write it/,
    );
    assertNoValues(result.output);
  });
});

// ---------------------------------------------------------------------------------------------
// verify
// ---------------------------------------------------------------------------------------------

describe('verify', () => {
  const unchanged = () => undefined;
  const verifyWith = async (change, options = {}) => {
    const state = appliedZone();
    change(state);
    const cloudflare = fakeCloudflare(state, options);
    const result = await run('verify', { cloudflare });
    assert.equal(cloudflare.writes.length, 0, 'verify only reads');
    assertNoValues(result.output);
    return result;
  };

  test('passes on the applied zone, with the owner www record and the provider default present', async () => {
    const result = await verifyWith(unchanged);
    assert.equal(result.code, 0, result.output);
    const echoed = await verifyWith((s) => {
      // Cloudflare may echo defaults it adds to a rule; they are not drift.
      for (const rule of s.phases[PHASES.cache]) {
        rule.action_parameters = { ...rule.action_parameters, origin_error_page_passthru: false };
        rule.version = '1';
      }
    });
    assert.equal(echoed.code, 0, echoed.output);
    assert.match(result.output, /NOTE provider default/);
  });

  const reads = [
    ['dns_records', (method, path) => path.endsWith('/dns_records')],
    ['settings/ssl', (method, path) => path.endsWith('/settings/ssl')],
    ['bot_management', (method, path) => path.endsWith('/bot_management')],
    ['pagerules', (method, path) => path.endsWith('/pagerules')],
    ['workers/routes', (method, path) => path.endsWith('/workers/routes')],
    ...Object.values(PHASES).map((phase) => [
      `rulesets/${phase}`,
      (method, path) => path.includes(`/phases/${phase}/`),
    ]),
  ];
  for (const [what, forbidden] of reads) {
    test(`a 403 on ${what} is CLOUDFLARE_SCOPE, never a pass`, async () => {
      const result = await verifyWith(unchanged, { forbidden });
      assert.equal(result.code, 1);
      assert.match(
        result.output,
        new RegExp(`FAIL CLOUDFLARE_SCOPE ${what.replace('/', '\\/')}: the token cannot read it`),
      );
    });
  }

  const liveViolations = [
    ['ssl flexible', (s) => (s.settings.ssl = 'flexible'), 'CLOUDFLARE_TLS ssl'],
    ['ssl strict', (s) => (s.settings.ssl = 'strict'), 'CLOUDFLARE_TLS ssl'],
    [
      'min_tls_version 1.0',
      (s) => (s.settings.min_tls_version = '1.0'),
      'CLOUDFLARE_TLS min_tls_version',
    ],
    [
      'Automatic SSL/TLS',
      (s) => (s.settings.ssl_automatic_mode = 'auto'),
      'CLOUDFLARE_TLS ssl_automatic_mode',
    ],
    [
      'a Configuration Rule setting ssl on a bound host',
      (s) =>
        (s.phases[PHASES.config] = [
          {
            id: '1',
            ref: 'mine',
            expression: `(http.host eq "${ZONE}")`,
            action: 'set_config',
            action_parameters: { ssl: 'flexible' },
          },
        ]),
      `CLOUDFLARE_TLS ${PHASES.config}/mine`,
    ],
    [
      'the route CNAME unproxied',
      (s) => (s.records.find((r) => r.name === API_HOST).proxied = false),
      `CLOUDFLARE_DNS ${API_HOST}`,
    ],
    [
      'a record on an undeclared name',
      (s) =>
        s.records.push({
          id: '9'.repeat(32),
          type: 'A',
          name: `stray.${ZONE}`,
          content: '192.0.2.9',
          proxied: true,
          comment: null,
        }),
      `CLOUDFLARE_DNS stray.${ZONE}`,
    ],
    [
      'a route record without the comment',
      (s) => (s.records.find((r) => r.name === API_HOST).comment = 'hand-made'),
      `CLOUDFLARE_DNS ${API_HOST}`,
    ],
    [
      'a cache-everything rule on the API host',
      (s) =>
        s.phases[PHASES.cache].push({
          id: '2',
          expression: `(http.host eq "${API_HOST}")`,
          action: 'set_cache_settings',
          action_parameters: { cache: true },
        }),
      `CLOUDFLARE_CACHE ${PHASES.cache}/2`,
    ],
    [
      'a cache-everything Page Rule on the API host',
      (s) =>
        s.pageRules.push({
          id: '3'.repeat(32),
          status: 'active',
          targets: [{ target: 'url', constraint: { operator: 'matches', value: `${API_HOST}/*` } }],
          actions: [{ id: 'cache_level', value: 'cache_everything' }],
        }),
      `CLOUDFLARE_CACHE pagerules/${'3'.repeat(32)}`,
    ],
    [
      'the bypass rule missing',
      (s) => (s.phases[PHASES.cache] = []),
      `CLOUDFLARE_CACHE ${PHASES.cache}`,
    ],
    [
      'security_level under_attack',
      (s) => (s.settings.security_level = 'under_attack'),
      'CLOUDFLARE_CHALLENGE security_level',
    ],
    ['Bot Fight Mode', (s) => (s.bot.fight_mode = true), 'CLOUDFLARE_CHALLENGE bot_management'],
    [
      'a challenge on the API host',
      (s) =>
        (s.phases[PHASES.wafCustom] = [
          {
            id: '4',
            expression: `(http.host eq "${API_HOST}" and http.request.uri.path eq "/api/v1/auth")`,
            action: 'managed_challenge',
          },
        ]),
      `CLOUDFLARE_CHALLENGE ${PHASES.wafCustom}/4`,
    ],
    [
      'a zone-wide challenge rule',
      (s) =>
        (s.phases[PHASES.wafCustom] = [
          { id: '5', expression: '(cf.threat_score gt 10)', action: 'js_challenge' },
        ]),
      `CLOUDFLARE_CHALLENGE ${PHASES.wafCustom}/5`,
    ],
    [
      'a Configuration Rule raising security_level',
      (s) =>
        (s.phases[PHASES.config] = [
          {
            id: '6',
            expression: `ends_with(http.host, ".${ZONE}")`,
            action: 'set_config',
            action_parameters: { security_level: 'under_attack' },
          },
        ]),
      `CLOUDFLARE_CHALLENGE ${PHASES.config}/6`,
    ],
    [
      'a foreign Origin Rule on a bound host',
      (s) =>
        (s.phases[PHASES.origin] = [
          {
            id: '7',
            expression: `(http.host eq "${API_HOST}")`,
            action: 'route',
            action_parameters: { host_header: 'x' },
          },
        ]),
      `CLOUDFLARE_FOREIGN_RULE ${PHASES.origin}/7`,
    ],
    [
      'a foreign redirect on a bound host',
      (s) =>
        (s.phases[PHASES.redirect] = [
          { id: '8', expression: `(http.host eq "${ZONE}")`, action: 'redirect' },
        ]),
      `CLOUDFLARE_FOREIGN_RULE ${PHASES.redirect}/8`,
    ],
    [
      'a Worker route on a bound host',
      (s) => s.workerRoutes.push({ id: 'w', pattern: `${ZONE}/*`, script: 'placeholder' }),
      'CLOUDFLARE_FOREIGN_RULE workers/routes',
    ],
    [
      'a forwarding Page Rule on a bound host',
      (s) =>
        s.pageRules.push({
          id: '6'.repeat(32),
          status: 'active',
          targets: [{ target: 'url', constraint: { operator: 'matches', value: `*${ZONE}/*` } }],
          actions: [
            { id: 'forwarding_url', value: { url: 'https://example.com', status_code: 301 } },
          ],
        }),
      `CLOUDFLARE_FOREIGN_RULE pagerules/${'6'.repeat(32)}`,
    ],
  ];
  for (const [label, change, expected] of liveViolations) {
    test(`catches ${label}`, async () => {
      const result = await verifyWith(change);
      assert.equal(result.code, 1);
      assert.ok(result.output.includes(`FAIL ${expected}`), `${expected} in ${result.output}`);
    });
  }

  test('rules on other hosts, disabled rules and our own rules are not findings', async () => {
    const result = await verifyWith((s) => {
      s.phases[PHASES.origin] = [
        { id: '1', expression: `(http.host eq "www.${ZONE}")`, action: 'route' },
      ];
      s.phases[PHASES.redirect] = [
        { id: '2', expression: `(http.host eq "${API_HOST}")`, action: 'redirect', enabled: false },
      ];
      s.pageRules.push({
        id: '1'.repeat(32),
        status: 'active',
        targets: [{ target: 'url', constraint: { operator: 'matches', value: `www.${ZONE}/*` } }],
        actions: [{ id: 'forwarding_url', value: {} }],
      });
      s.workerRoutes.push({ id: 'w', pattern: `www.${ZONE}/*`, script: 'owner' });
    });
    assert.equal(result.code, 0, result.output);
  });

  test('host matching fails closed', () => {
    assert.equal(expressionMatchesHost('(cf.threat_score gt 10)', API_HOST), true);
    assert.equal(expressionMatchesHost(`ends_with(http.host, ".${ZONE}")`, API_HOST), true);
    assert.equal(expressionMatchesHost(`ends_with(http.host, ".${ZONE}")`, ZONE), false);
    assert.equal(expressionMatchesHost('http.host matches "^f.*"', ZONE), true);
    assert.equal(expressionMatchesHost(`(http.host eq "${API_HOST}")`, ZONE), false);
    assert.equal(expressionMatchesHost(`http.host in {"www.${ZONE}" "${API_HOST}"}`, ZONE), false);
    assert.equal(
      expressionMatchesHost(`http.host in {"www.${ZONE}" "${API_HOST}"}`, API_HOST),
      true,
    );
    assert.equal(
      expressionMatchesHost(
        `http.host eq "www.${ZONE}" and http.request.uri.path eq "/x"`,
        API_HOST,
      ),
      false,
    );
    // An apex literal is not a subdomain's host.
    assert.equal(expressionMatchesHost(`http.host eq "${ZONE}"`, API_HOST), false);
    // Negation, disjunction, wildcard, the full URI and a path-only test all apply to the host.
    for (const expression of [
      `http.host ne "www.${ZONE}"`,
      `http.host != "www.${ZONE}"`,
      `not http.host eq "www.${ZONE}"`,
      `not (http.host in {"www.${ZONE}"})`,
      `!(http.host eq "www.${ZONE}")`,
      `http.host wildcard "*.${ZONE}"`,
      `http.host strict wildcard "*.NAWAZCODED.me"`,
      `http.host eq "www.${ZONE}" or http.request.uri.path eq "/x"`,
      `http.host eq "www.${ZONE}" || http.request.uri.path eq "/x"`,
      `starts_with(http.request.full_uri, "https://${API_HOST}/")`,
      'http.request.full_uri wildcard "https://*/*"',
      'http.request.uri contains "/api/v1"',
      `lower(http.host) eq "${API_HOST}"`,
    ]) {
      assert.equal(expressionMatchesHost(expression, API_HOST), true, expression);
    }
    // A literal holding an operator word or "!" is not an operator.
    assert.equal(expressionMatchesHost(`http.host eq "not-or!.example"`, API_HOST), false);
    assert.equal(patternMatchesHost(`*${ZONE}/*`, API_HOST), true);
    assert.equal(patternMatchesHost(`https://${ZONE}/x*`, ZONE), true);
    assert.equal(patternMatchesHost(`www.${ZONE}/*`, ZONE), false);
  });
});

// ---------------------------------------------------------------------------------------------
// No value leaves the process
// ---------------------------------------------------------------------------------------------

describe('foreign rules written with negation or a path-only test (D10)', () => {
  test('a Configuration Rule setting ssl through "ne" is CLOUDFLARE_TLS on every bound host', () => {
    const hosts = bound().map(([, host]) => host);
    const rule = {
      id: 'r1',
      expression: `http.host ne "www.${ZONE}"`,
      action: 'set_config',
      action_parameters: { ssl: 'flexible' },
    };
    const findings = checkPhases({ [PHASES.config]: [rule] }, hosts, API_HOST);
    assert.deepEqual(
      findings.map((item) => item.code),
      ['CLOUDFLARE_TLS'],
    );
    for (const host of hosts) assert.ok(findings[0].message.includes(host), host);
  });

  test('an Origin Rule and a managed challenge on a path-only test reach the API host', () => {
    const expression = 'http.request.uri contains "/api/v1"';
    const findings = checkPhases(
      {
        [PHASES.origin]: [{ id: 'o', expression, action: 'route' }],
        [PHASES.wafCustom]: [{ id: 'w', expression, action: 'managed_challenge' }],
      },
      [API_HOST, ZONE],
      API_HOST,
    );
    assert.deepEqual(
      findings.map((item) => item.code),
      ['CLOUDFLARE_FOREIGN_RULE', 'CLOUDFLARE_CHALLENGE'],
    );
  });
});

describe('the token stays in this process (D16)', () => {
  test('the Railway runner is built with an environment that lacks the token', async () => {
    const railway = fakeRailway();
    const built = [];
    const result = await run('plan', {
      railway,
      env: { CLOUDFLARE_API_TOKEN: TOKEN, PATH: '/usr/bin', HOME: '/home/someone' },
      makeRunner: (cwd, options) => {
        built.push({ cwd, options });
        return railway.runner;
      },
    });
    assert.equal(result.code, 0, result.output);
    assert.equal(built.length, 1);
    assert.deepEqual(built[0].options.env, { PATH: '/usr/bin', HOME: '/home/someone' });
    assert.ok(railway.calls.length > 0);
  });

  test('a Railway CLI child started with that environment does not see the token', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fixora-cloudflare-env-'));
    try {
      const stub = join(dir, 'railway');
      writeFileSync(
        stub,
        '#!/bin/sh\nif [ -n "${CLOUDFLARE_API_TOKEN+x}" ]; then echo seen; else echo unseen; fi\n',
      );
      chmodSync(stub, 0o755);
      const env = { CLOUDFLARE_API_TOKEN: TOKEN, PATH: `${dir}:/usr/bin:/bin` };
      assert.equal(createRunner(dir, { env: withoutToken(env) })([]).stdout.trim(), 'unseen');
      // the stub does report an inherited token, so the check above means something
      assert.equal(createRunner(dir, { env })([]).stdout.trim(), 'seen');
      assert.equal(withoutToken(env).CLOUDFLARE_API_TOKEN, undefined);
      assert.equal(env.CLOUDFLARE_API_TOKEN, TOKEN, 'the caller keeps its own copy');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the output guard', () => {
  test('no token, TXT value or record target appears in any mode, nor in a refusal', async () => {
    for (const mode of ['plan', 'apply', 'verify']) {
      const result = await run(mode, {
        cloudflare: fakeCloudflare(mode === 'verify' ? appliedZone() : freshZone()),
      });
      assertNoValues(result.output);
    }
    const forbidden = await run('verify', {
      cloudflare: fakeCloudflare(appliedZone(), {
        forbidden: (method, path) => path.endsWith('/pagerules'),
      }),
    });
    assertNoValues(forbidden.output);
  });

  test('a thrown error from an unreachable Cloudflare carries no value', async () => {
    const result = await run('plan', {
      cloudflare: {
        requests: [],
        fetch: async () => {
          throw new Error(`network down ${TOKEN}`);
        },
      },
    });
    assert.equal(result.code, 1);
    assert.match(result.output, /FAIL GET zones\/\{zone\} could not reach Cloudflare/);
    assertNoValues(result.output);
  });

  test("Railway's answer for another domain or a service domain is refused, never printed", () => {
    const status = railwayStatus(API_HOST);
    status.domain.domain = `other.${ZONE}`;
    assert.equal(
      desiredRecords('fixora-api', API_HOST, status, ZONE).findings[0].code,
      'CLOUDFLARE_DNS',
    );
    const service = railwayStatus(API_HOST);
    service.domain.type = 'service';
    assert.match(
      desiredRecords('fixora-api', API_HOST, service, ZONE).findings[0].message,
      /service domain/,
    );
    const flat = railwayStatus(API_HOST).domain;
    assert.deepEqual(
      desiredRecords('fixora-api', API_HOST, flat, ZONE),
      desiredRecords('fixora-api', API_HOST, railwayStatus(API_HOST), ZONE),
      'a flat answer reads as the wrapped one',
    );
    assert.equal(desiredRecords('fixora-api', API_HOST, flat, ZONE).findings.length, 0);
    const inZoneTarget = railwayStatus(API_HOST);
    inZoneTarget.domain.dnsRecords[0].requiredValue = `loop.${ZONE}`;
    const refused = desiredRecords('fixora-api', API_HOST, inZoneTarget, ZONE);
    assert.equal(refused.records.length, 0);
    assert.equal(JSON.stringify(refused.findings).includes('loop.'), false);
  });
});

// ---------------------------------------------------------------------------------------------
// Fixora Staging (FIX-DEP-002 D7)
// ---------------------------------------------------------------------------------------------

/** The approved binding, derived from the unbound state: the committed file must equal it. */
const stagingBound = () => boundStagingEdge(unboundStaging(), copyConfig());
const stagingRailway = JSON.parse(
  readFileSync(join(repoRoot, 'deploy/railway/staging.json'), 'utf8'),
);
const STAGING_IDS = Object.freeze({ project: 'prj-staging', environment: 'env-staging' });
/** The Staging Railway manifest as provisioning will fill it in. */
const stagingRailwayWithIds = () => {
  const manifest = structuredClone(stagingRailway);
  manifest.project.id = STAGING_IDS.project;
  manifest.environment.id = STAGING_IDS.environment;
  return manifest;
};
/** A fake Railway for Staging: linked in `.railway-link/staging`, answering its bound hosts. */
const stagingRailwayFake = () =>
  fakeRailway({
    linked: STAGING_IDS,
    recordDir: linkDirOf(repoRoot, 'staging'),
    names: { project: stagingRailway.project.name, environment: stagingRailway.environment.name },
    statuses: new Map(Object.values(STAGING_HOSTS).map((host) => [host, railwayStatus(host)])),
  });

describe('deploy/cloudflare/staging.json (FIX-DEP-002)', () => {
  test('the committed file is the approved binding: six hosts, the Staging cache rule, CORS the three unrestricted web origins', () => {
    const config = copyStaging();
    assert.deepEqual(findingsOf(config), []);
    assert.deepEqual(config, stagingBound());
    assert.equal(config.environment, 'staging');
    assert.deepEqual(
      Object.fromEntries(Object.entries(config.hosts).filter(([, host]) => host !== null)),
      { ...STAGING_HOSTS },
    );
    assert.deepEqual(Object.keys(config.hosts), Object.keys(copyConfig().hosts));
    assert.equal(config.hosts['operations-web'], STAGING_HOSTS['operations-web']);
    assert.equal(config.hosts['management-web'], STAGING_HOSTS['management-web']);
    assert.deepEqual(
      [config.interimAcceptance.decision, config.interimAcceptance.environment],
      ['OD-DEP-002-01', 'staging'],
    );
    assert.deepEqual(config.cache, [{ role: 'fixora-api', mode: 'bypass' }]);
    assert.deepEqual(
      translateCache(context.baseline, config).map((rule) => rule.ref),
      ['fixora-cache-bypass-staging-fixora-api'],
    );
    assert.equal(
      corsValue(config, context.publicRoles),
      ['homeowner-web', 'technician-web', 'contractor-web']
        .map((role) => `https://${STAGING_HOSTS[role]}`)
        .join(','),
    );
    assert.equal(
      config.requirement,
      'FIX-DEP-004',
      'the tooling and record comment are FIX-DEP-004',
    );
  });

  test('unbound, it satisfies every rule and binds nothing: no record, no cache rule, CORS none', () => {
    const config = unboundStaging();
    assert.deepEqual(findingsOf(config), []);
    assert.equal(config.environment, 'staging');
    assert.ok(Object.values(config.hosts).every((host) => host === null));
    assert.deepEqual(Object.keys(config.hosts), Object.keys(copyConfig().hosts));
    assert.equal(Object.hasOwn(config, 'interimAcceptance'), false);
    assert.deepEqual(config.cache, []);
    assert.deepEqual(translateCache(context.baseline, config), []);
    assert.equal(corsValue(config, context.publicRoles), 'none');
    assert.equal(
      config.requirement,
      'FIX-DEP-004',
      'the tooling and record comment are FIX-DEP-004',
    );
  });

  test("shares Development's zone, TLS settings and foreign records", () => {
    const [staging, development] = [copyStaging(), copyConfig()];
    assert.deepEqual(
      [staging.zone.id, staging.zone.name, staging.zone.dedicatedNonProduction],
      [development.zone.id, development.zone.name, development.zone.dedicatedNonProduction],
    );
    assert.deepEqual(staging.tls, development.tls);
    assert.deepEqual(
      staging.foreignRecords.map((record) => [record.name, record.type]),
      development.foreignRecords.map((record) => [record.name, record.type]),
    );
  });

  test('holds no account ID, token or secret-shaped string', () => {
    for (const line of stagingText.split('\n')) assert.deepEqual(contentFindings(line), [], line);
  });

  test('the approved binding passes under OD-DEP-002-01, its own decision', () => {
    const config = stagingBound();
    assert.deepEqual(findingsOf(config), []);
    assert.equal(
      corsValue(config, context.publicRoles),
      ['homeowner-web', 'technician-web', 'contractor-web']
        .map((role) => `https://${STAGING_HOSTS[role]}`)
        .join(','),
    );
    for (const host of Object.values(STAGING_HOSTS)) {
      assert.equal(routingNameKind(host, ZONE), 'label', host);
    }
  });

  const set = (mutate) => () => {
    const config = stagingBound();
    mutate(config);
    return findingsOf(config);
  };
  const stagingViolations = [
    [
      'a Staging binding without an acceptance',
      set((config) => delete config.interimAcceptance),
      'CLOUDFLARE_UNRESOLVED fixora-api',
    ],
    [
      "a Staging acceptance naming Development's decision (OD-DEP-004-05)",
      set((config) => (config.interimAcceptance.decision = 'OD-DEP-004-05')),
      'CLOUDFLARE_INTERIM interimAcceptance',
    ],
    [
      'a Staging acceptance for development',
      set((config) => (config.interimAcceptance.environment = 'development')),
      'CLOUDFLARE_INTERIM interimAcceptance',
    ],
    [
      'a Staging acceptance missing a surface',
      set((config) => config.interimAcceptance.surfaces.pop()),
      'CLOUDFLARE_INTERIM interimAcceptance',
    ],
    [
      'a binding without the API cache bypass',
      set((config) => (config.cache = [])),
      'CLOUDFLARE_CACHE cache',
    ],
  ];
  test('catches a Staging hostname on operations-web while its access mechanism is open (OD-SEC-002-06)', () => {
    const baseline = copyBaseline();
    baseline.roles.find((entry) => entry.role === 'operations-web').accessMechanism = {
      unresolved: 'OD-SEC-002-06',
    };
    assert.ok(
      findingsOf(stagingBound(), baseline).includes('CLOUDFLARE_ACCESS_UNRESOLVED operations-web'),
    );
  });

  for (const [label, findings, expected] of stagingViolations) {
    test(`catches ${label}`, () => {
      const found = findings();
      assert.ok(found.includes(expected), `${expected} in ${found.join('; ')}`);
    });
  }

  test("Staging's cache ref carries the environment; Development's stays as it is live", () => {
    assert.deepEqual(
      translateCache(context.baseline, stagingBound()).map((rule) => [rule.ref, rule.description]),
      [
        [
          'fixora-cache-bypass-staging-fixora-api',
          `${RECORD_COMMENT} cache bypass staging fixora-api`,
        ],
      ],
    );
    assert.deepEqual(
      translateCache(context.baseline, copyConfig()).map((rule) => [rule.ref, rule.description]),
      [['fixora-cache-bypass-fixora-api', `${RECORD_COMMENT} cache bypass fixora-api`]],
    );
  });

  test('--environment selects the configuration; an unknown or mismatched one is refused', async () => {
    for (const args of [
      ['--environment', 'prod'],
      ['--environment', 'staging', '--config', 'deploy/cloudflare/staging.json'],
    ]) {
      const result = await run('plan', { args });
      assert.equal(result.code, 2, args.join(' '));
      assert.deepEqual(result.cloudflare.requests, [], args.join(' '));
    }
    const mismatched = await run('plan', { args: ['--environment', 'staging'] });
    assert.equal(mismatched.code, 2);
    assert.match(mismatched.output, /the configuration's environment is not staging/);
    assert.deepEqual(mismatched.cloudflare.requests, []);
  });
});

// ---------------------------------------------------------------------------------------------
// One zone, two configurations (FIX-DEP-002 D8)
// ---------------------------------------------------------------------------------------------

describe('one zone, two configurations (FIX-DEP-002 D8)', () => {
  const DEV_SIBLING = () => [{ fileName: 'development.json', config: copyConfig() }];
  const STAGING_SIBLING = () => [{ fileName: 'staging.json', config: stagingBound() }];
  const ids = (records) => records.map((record) => record.id).sort();

  /** The zone with both applied, as the committed pair leaves it (`appliedZone`). */
  const bothApplied = () => appliedZone();
  /** The zone as Development alone left it, before Staging was bound. */
  const developmentApplied = () => appliedZone({ staging: false });

  const runStaging = (mode, cloudflare, options = {}) =>
    run(mode, {
      config: stagingBound(),
      cloudflare,
      railway: stagingRailwayFake(),
      railwayManifest: stagingRailwayWithIds(),
      siblings: DEV_SIBLING(),
      ...options,
    });
  const runDevelopment = (mode, cloudflare, options = {}) =>
    run(mode, { cloudflare, siblings: STAGING_SIBLING(), ...options });

  test('both configurations build the identical cache phase, files by name, roles in order', () => {
    const forDevelopment = zoneCacheRules(context.baseline, [
      ...STAGING_SIBLING(),
      { fileName: 'development.json', config: copyConfig() },
    ]);
    const forStaging = zoneCacheRules(context.baseline, [
      ...DEV_SIBLING(),
      { fileName: 'staging.json', config: stagingBound() },
    ]);
    assert.deepEqual(forDevelopment, forStaging);
    assert.deepEqual(
      forStaging.map((rule) => rule.ref),
      ['fixora-cache-bypass-fixora-api', 'fixora-cache-bypass-staging-fixora-api'],
    );
    // The committed pair builds that phase.
    assert.deepEqual(
      zoneCacheRules(context.baseline, [
        { fileName: 'staging.json', config: copyStaging() },
        { fileName: 'development.json', config: copyConfig() },
      ]),
      forStaging,
    );
    // With Staging unbound, the phase is Development's alone, exactly as before FIX-DEP-002.
    assert.deepEqual(
      zoneCacheRules(context.baseline, [
        { fileName: 'staging.json', config: unboundStaging() },
        { fileName: 'development.json', config: copyConfig() },
      ]),
      translateCache(context.baseline, copyConfig()),
    );
  });

  test('the committed pair shares the zone without a refusal', () => {
    assert.deepEqual(
      checkZoneShared(copyConfig(), [{ fileName: 'staging.json', config: copyStaging() }], context),
      [],
    );
    assert.deepEqual(checkZoneShared(copyStaging(), DEV_SIBLING(), context), []);
    assert.deepEqual(
      checkZoneShared(
        copyConfig(),
        [{ fileName: 'staging.json', config: unboundStaging() }],
        context,
      ),
      [],
    );
    assert.deepEqual(checkZoneShared(stagingBound(), DEV_SIBLING(), context), []);
  });

  const sharedViolations = [
    [
      'a host bound in both',
      (staging) => (staging.hosts['fixora-api'] = API_HOST),
      `CLOUDFLARE_ZONE_SHARED ${API_HOST}`,
    ],
    [
      'different tls settings',
      (staging) => (staging.tls.min_tls_version = '1.3'),
      'CLOUDFLARE_ZONE_SHARED staging.json',
    ],
    [
      'a different dedicatedNonProduction',
      (staging) => (staging.zone.dedicatedNonProduction = false),
      'CLOUDFLARE_ZONE_SHARED staging.json',
    ],
    [
      'a sibling that breaks its own rules',
      (staging) => delete staging.interimAcceptance,
      'CLOUDFLARE_ZONE_SHARED staging.json',
    ],
    [
      'a sibling declaring the same environment',
      (staging) => {
        staging.environment = 'development';
        staging.interimAcceptance.environment = 'development';
        staging.interimAcceptance.decision = 'OD-DEP-004-05';
      },
      'CLOUDFLARE_ZONE_SHARED staging.json',
    ],
  ];
  for (const [label, mutate, expected] of sharedViolations) {
    test(`catches ${label}`, () => {
      const staging = stagingBound();
      mutate(staging);
      const found = checkZoneShared(
        copyConfig(),
        [{ fileName: 'staging.json', config: staging }],
        context,
      ).map((item) => `${item.code} ${item.subject}`);
      assert.ok(found.includes(expected), `${expected} in ${found.join('; ')}`);
    });
  }

  test('a run while a sibling would break the shared zone refuses (exit 2) before any Cloudflare call', async () => {
    for (const [, mutate] of sharedViolations) {
      const staging = stagingBound();
      mutate(staging);
      const result = await run('plan', {
        siblings: [{ fileName: 'staging.json', config: staging }],
      });
      assert.equal(result.code, 2, result.output);
      assert.match(result.output, /REFUSED CLOUDFLARE_ZONE_SHARED zone: \d+ refusal\(s\)/);
      assert.deepEqual(result.cloudflare.requests, [], 'no Cloudflare call');
      assert.deepEqual(result.railway.calls, [], 'no Railway call');
    }
  });

  test('a configuration on another zone is not a sibling', async () => {
    const other = stagingBound();
    other.zone.id = '0'.repeat(32);
    other.hosts['fixora-api'] = API_HOST;
    const result = await run('plan', {
      cloudflare: fakeCloudflare(developmentApplied()),
      siblings: [{ fileName: 'staging.json', config: other }],
    });
    assert.equal(result.code, 0, result.output);
    assert.match(result.output, /plan: 0 call\(s\)/);
  });

  test("Staging's plan and apply keep every Development record and its cache rule; verify then passes both ways", async () => {
    const cloudflare = fakeCloudflare(developmentApplied());
    const developmentRecords = ids(cloudflare.state.records);
    const planned = await runStaging('plan', cloudflare);
    assert.equal(planned.code, 0, planned.output);
    const batch = planned.lines.find((line) => line.includes('dns_records/batch'));
    assert.equal(/ delete /.test(batch), false, batch);
    assert.match(
      planned.output,
      /PUT zones\/nawazcoded\.me\/rulesets\/phases\/http_request_cache_settings\/entrypoint rules: fixora-cache-bypass-fixora-api, fixora-cache-bypass-staging-fixora-api/,
    );
    // No settings change: Development already wrote the zone-wide TLS settings.
    assert.equal(
      planned.lines.some((line) => line.includes('/settings/')),
      false,
    );

    const applied = await runStaging('apply', cloudflare);
    assert.equal(applied.code, 0, applied.output);
    for (const id of developmentRecords) {
      assert.ok(
        cloudflare.state.records.some((record) => record.id === id),
        id,
      );
    }
    assert.deepEqual(
      cloudflare.state.phases[PHASES.cache].map((rule) => rule.ref),
      ['fixora-cache-bypass-fixora-api', 'fixora-cache-bypass-staging-fixora-api'],
    );
    for (const host of Object.values(STAGING_HOSTS)) {
      assert.ok(
        cloudflare.state.records.some((record) => record.name === host),
        host,
      );
    }
    assertNoValues(applied.output);

    const stagingVerify = await runStaging('verify', cloudflare);
    assert.equal(stagingVerify.code, 0, stagingVerify.output);
    const developmentVerify = await runDevelopment('verify', cloudflare);
    assert.equal(developmentVerify.code, 0, developmentVerify.output);
    const developmentPlan = await runDevelopment('plan', cloudflare);
    assert.equal(developmentPlan.code, 0, developmentPlan.output);
    assert.match(developmentPlan.output, /plan: 0 call\(s\)/);
    const stagingPlan = await runStaging('plan', cloudflare);
    assert.match(stagingPlan.output, /plan: 0 call\(s\)/);
  });

  test("Development's apply keeps every Staging record and the Staging bypass", async () => {
    const cloudflare = fakeCloudflare(bothApplied());
    const before = structuredClone(cloudflare.state);
    const applied = await runDevelopment('apply', cloudflare);
    assert.equal(applied.code, 0, applied.output);
    assert.deepEqual(cloudflare.writes, [], 'nothing to write');
    assert.deepEqual(ids(cloudflare.state.records), ids(before.records));
    assert.deepEqual(cloudflare.state.phases[PHASES.cache], before.phases[PHASES.cache]);
  });

  test('the hold: without the Staging configuration, a Development run would delete its records and bypass', async () => {
    // Why no Development Cloudflare apply runs from a checkout without D8 and the bound staging.json
    // while Staging is bound before the merge (FIX-DEP-002 D8 hold).
    const cloudflare = fakeCloudflare(bothApplied());
    const blind = await runDevelopment('plan', cloudflare, { siblings: [] });
    assert.equal(blind.code, 0, blind.output);
    const batch = blind.lines.find((line) => line.includes('dns_records/batch'));
    for (const host of Object.values(STAGING_HOSTS)) {
      assert.ok(batch.includes(`delete CNAME ${host}`), host);
    }
    assert.match(blind.output, /entrypoint rules: fixora-cache-bypass-fixora-api$/m);
    assert.deepEqual(cloudflare.writes, [], 'plan only reads');
  });

  test("verify skips a sibling's names completely, and reports them without the sibling", () => {
    const zone = bothApplied();
    const desired = bound().flatMap(
      ([role, host]) => desiredRecords(role, host, railwayStatus(host), ZONE).records,
    );
    const names = siblingNames(STAGING_SIBLING(), ZONE);
    for (const host of Object.values(STAGING_HOSTS)) {
      assert.ok(names.includes(host), host);
      assert.ok(names.includes(`_acme-challenge.${host}`), host);
    }
    assert.deepEqual(checkLiveDns(zone.records, desired, copyConfig(), { siblings: names }), []);
    const blind = checkLiveDns(zone.records, desired, copyConfig()).map(
      (item) => `${item.code} ${item.subject}`,
    );
    assert.ok(blind.includes(`CLOUDFLARE_DNS ${STAGING_HOSTS['fixora-api']}`), blind.join('; '));
  });

  test('planDns keeps every sibling name, and still replaces a stale record of its own', () => {
    const zone = bothApplied();
    const desired = bound().flatMap(
      ([role, host]) => desiredRecords(role, host, railwayStatus(host), ZONE).records,
    );
    const keep = siblingNames(STAGING_SIBLING(), ZONE);
    assert.deepEqual(planDns(zone.records, desired, ZONE, { keep }).deletes, []);
    const stale = zone.records.find((record) => record.name === API_HOST);
    stale.content = 'stale-target.example.net';
    const plan = planDns(zone.records, desired, ZONE, { keep });
    assert.deepEqual(plan.deletes, []);
    assert.deepEqual(
      plan.patches.map((entry) => entry.id),
      [stale.id],
    );
  });

  test("Staging's Railway reads run in its own link directory, never the repository root", async () => {
    const railway = stagingRailwayFake();
    const built = [];
    const result = await run('plan', {
      config: stagingBound(),
      cloudflare: fakeCloudflare(developmentApplied()),
      railway,
      railwayManifest: stagingRailwayWithIds(),
      siblings: DEV_SIBLING(),
      makeRunner: (cwd) => {
        built.push(cwd);
        return railway.runner;
      },
    });
    assert.equal(result.code, 0, result.output);
    assert.deepEqual(built, [linkDirOf(repoRoot, 'staging')]);
    const domainCalls = railway.calls.filter((args) => args[0] === 'domain');
    assert.equal(domainCalls.length, Object.keys(STAGING_HOSTS).length);
    for (const args of domainCalls) {
      assert.equal(args[args.indexOf('--project') + 1], STAGING_IDS.project);
      assert.equal(args[args.indexOf('--environment') + 1], STAGING_IDS.environment);
    }
  });

  test('--config names a file of any name, which replaces its environment file and is never its sibling', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fixora-cloudflare-config-'));
    try {
      const path = join(dir, 'development.edited.json');
      copyFileSync(join(repoRoot, 'deploy/cloudflare/development.json'), path);
      const cloudflare = fakeCloudflare(appliedZone());
      const railway = fakeRailway();
      const lines = [];
      const code = await main(['plan', '--config', path], {
        fetch: cloudflare.fetch,
        env: { CLOUDFLARE_API_TOKEN: TOKEN },
        runner: railway.runner,
        out: (line) => lines.push(line),
        root: repoRoot,
        validate: () => [],
        railwayManifest,
        railwayConfig: railway.configPath,
      });
      assert.equal(code, 0, lines.join('\n'));
      assert.equal(lines.join('\n').includes('CLOUDFLARE_ZONE_SHARED'), false);
      assert.ok(cloudflare.requests.length > 0, 'the run reached Cloudflare');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the real CLI's runner creates the link directory at its first call, for Staging only", async () => {
    const built = [];
    for (const [config, railway, railwayFor, siblings] of [
      [copyConfig(), fakeRailway(), railwayManifest, STAGING_SIBLING()],
      [stagingBound(), stagingRailwayFake(), stagingRailwayWithIds(), DEV_SIBLING()],
    ]) {
      const result = await run('plan', {
        config,
        cloudflare: fakeCloudflare(appliedZone()),
        railway,
        railwayManifest: railwayFor,
        siblings,
        makeRunner: (cwd, options) => {
          built.push([cwd, options.createDir]);
          return railway.runner;
        },
      });
      assert.equal(result.code, 0, result.output);
    }
    assert.deepEqual(built, [
      [repoRoot, false],
      [linkDirOf(repoRoot, 'staging'), true],
    ]);
  });
});

// ---------------------------------------------------------------------------------------------
// deploy/cloudflare/production.json (FIX-DEP-003 Part 1, D-7; AC-1, AC-2)
// ---------------------------------------------------------------------------------------------

describe('deploy/cloudflare/production.json (FIX-DEP-003)', () => {
  const productionText = readFileSync(join(repoRoot, 'deploy/cloudflare/production.json'), 'utf8');
  const copyProduction = () => JSON.parse(productionText);
  const productionContext = loadEdgeContext(repoRoot, { environment: 'production' });
  const productionFindings = (config) =>
    checkConfig(config, productionContext).map((item) => `${item.code} ${item.subject}`);
  const withZone = (config, name = 'example-product.com', id = 'a'.repeat(32)) => {
    config.zone.name = name;
    config.zone.id = id;
    return config;
  };

  test('passes every rule with no zone and every host null; binds nothing and accepts nothing', () => {
    const config = copyProduction();
    assert.deepEqual(productionFindings(config), []);
    assert.equal(config.environment, 'production');
    assert.equal(config.zone.name, null);
    assert.equal(config.zone.id, null);
    assert.equal(config.zone.dedicatedNonProduction, false);
    assert.ok(Object.values(config.hosts).every((host) => host === null));
    assert.equal(Object.hasOwn(config, 'interimAcceptance'), false);
    assert.deepEqual(config.cache, []);
  });

  test('refuses a bound host while the edge baseline does not cover Production (hand-off H-2)', () => {
    const config = withZone(copyProduction());
    config.hosts['fixora-api'] = 'api.example-product.com';
    assert.ok(productionFindings(config).includes('CLOUDFLARE_ENVIRONMENT environment'));
  });

  test('refuses a Production zone marked dedicated to non-production', () => {
    const config = copyProduction();
    config.zone.dedicatedNonProduction = true;
    assert.ok(productionFindings(config).includes('CLOUDFLARE_ZONE zone'));
  });

  test('refuses an interim acceptance (no Development-only acceptance in Production)', () => {
    const config = copyProduction();
    config.interimAcceptance = structuredClone(copyConfig().interimAcceptance);
    config.interimAcceptance.environment = 'production';
    assert.ok(productionFindings(config).includes('CLOUDFLARE_INTERIM interimAcceptance'));
  });

  test("refuses the test environments' zone (shared zone, differing dedicatedNonProduction)", () => {
    const config = withZone(copyProduction(), ZONE, copyConfig().zone.id);
    const shared = checkZoneShared(
      config,
      [{ fileName: 'development.json', config: copyConfig() }],
      productionContext,
    ).map((item) => `${item.code} ${item.subject}`);
    assert.ok(
      shared.some((item) => item.startsWith('CLOUDFLARE_ZONE_SHARED')),
      shared.join('; '),
    );
  });

  for (const mode of ['plan', 'apply', 'verify']) {
    test(`${mode} refuses Production (exit 2, no call) while no zone is configured (AC-2)`, async () => {
      const result = await run(mode, {
        config: copyProduction(),
        args: ['--environment', 'production'],
      });
      assert.equal(result.code, 2, result.output);
      assert.match(result.output, /no zone is configured; nothing was run/);
      assert.deepEqual(result.cloudflare.requests, []);
    });
  }
});
