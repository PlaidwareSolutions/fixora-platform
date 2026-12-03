/**
 * FIX-DEP-004, decisions D2 to D14 - the one rule set for Fixora's non-production Cloudflare edge.
 *
 * `deploy/cloudflare/<environment>.json` (the configuration) and the live zone read by
 * `scripts/cloudflare/apply.mjs verify` are checked by the rules here, so the repository cannot
 * describe one edge while Cloudflare runs another. The rules take their references from the
 * repository, never from a copy:
 *
 *   - the public roles, their type and access level from the Deployment Manifest YAML;
 *   - every edge control from `platform/security/edge/baseline.json` (FIX-SEC-002), read and never
 *     forked: an `unresolved` threshold stops the part it governs, and no provider default is
 *     written in its place (D3);
 *   - the records a bound host needs from Railway's own answer (`railway domain status --json`),
 *     read at run time and never written into the repository (D6).
 *
 * FIX-DEP-002 (D7, D8): one zone may hold several configurations (`nawazcoded.me` holds Development
 * and Staging). Zone-wide state is then the union of every `deploy/cloudflare/*.json` on the same
 * zone ID: the other configurations' names are kept by `planDns` and skipped by `checkLiveDns`; the
 * cache phase is built from every configuration's rules, files sorted by name and roles in
 * configuration order, so each run builds the same list; and `checkZoneShared` refuses a host bound
 * twice, differing `tls` or `dedicatedNonProduction`, or a sibling that breaks its own rules
 * (`CLOUDFLARE_ZONE_SHARED`). Each non-production environment binds under its own owner decision
 * (`INTERIM_DECISIONS`).
 *
 * A finding names a role, a hostname, a record type, a setting, a phase, a rule reference or a
 * configuration file; it never carries a token, a TXT value or a record target. Dependency-free, like
 * every script here.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { parseYamlSubset } from '../manifest-yaml.mjs';

export const CONFIG_DIR = 'deploy/cloudflare';
export const BASELINE_PATH = 'platform/security/edge/baseline.json';
export const DEPLOYMENT_YAML_PATH = 'docs/06-build/railway-cloudflare-deployment-manifest.yaml';

/** The configuration of one environment. */
export const configPathOf = (environment) => `${CONFIG_DIR}/${environment}.json`;

/**
 * The environments a configuration may target (D1; FIX-DEP-003 D-7 adds `production`, which binds
 * nothing until the edge baseline covers it and the owner records the zone, OD-W11-04).
 */
export const ENVIRONMENTS = Object.freeze(['development', 'staging', 'production']);

/** Every DNS record this requirement writes carries exactly this comment (D5). */
export const RECORD_COMMENT = 'fixora FIX-DEP-004';

/** Every ruleset rule this requirement writes has a `ref` with this prefix (D5). */
export const RULE_REF_PREFIX = 'fixora-';

/**
 * The owner decision an interim acceptance names, by the environment it covers (D13): Development's
 * OD-DEP-004-05, and Staging's OD-DEP-002-01 (option A, 2026-11-01: the same controls, while Staging
 * holds synthetic data only). Production has none and is refused.
 */
export const INTERIM_DECISIONS = Object.freeze({
  development: 'OD-DEP-004-05',
  staging: 'OD-DEP-002-01',
});

/**
 * The controls an interim acceptance may name (D13): each one runs on a provider default (or a
 * provider constraint) while a role is bound and its decision is open. `accessMechanism` is never
 * one of them (D9).
 */
export const INTERIM_CONTROLS = Object.freeze([
  'originLock',
  'originTlsUnauthenticated',
  'managedWaf',
  'rateLimit',
  'bodyLimit',
  'healthExposure',
  'secureHeaders',
  'browserIntegrityCheck',
]);

/**
 * The zone settings of D7, in the order `apply` writes them: Automatic SSL/TLS off first, so
 * Cloudflare cannot move the zone to Full (strict) (526 against a Railway origin); then Full, always
 * https, and TLS 1.2 at least on the visitor hop (an engineering choice, OD-DEP-004-06).
 */
export const TLS_SETTINGS = Object.freeze([
  Object.freeze(['ssl_automatic_mode', 'custom']),
  Object.freeze(['ssl', 'full']),
  Object.freeze(['always_use_https', 'on']),
  Object.freeze(['min_tls_version', '1.2']),
]);

/** Zones never managed here: the progress site's, and Railway's own domains (D4). */
export const REFUSED_ZONES = Object.freeze(['plaidware.com', 'railway.app', 'up.railway.app']);

/**
 * Cloudflare's managed WAF rulesets by the name the translator uses (D11). The Free Managed
 * Ruleset is what Cloudflare deploys by itself on a Free zone: a provider default, recognised by
 * its ID, never counted as foreign and never claimed as an OD-SEC-002-02 answer.
 */
export const MANAGED_RULESETS = Object.freeze({
  free: '77454fe2d30c4220b5701f6fdfb893ba',
  cloudflare: 'efb7b8c949ac4650a09736fc376e9aee',
});
export const FREE_MANAGED_RULESET_ID = MANAGED_RULESETS.free;

/**
 * What each Cloudflare plan offers the WAF translation (D11), from Cloudflare's plan documentation;
 * confirmed when OD-SEC-002-03 is decided. `rules`: rules per phase; `rulesets`: the managed
 * rulesets the plan can deploy; `overrides`: whether a deployed ruleset's action can be overridden;
 * `actions`: the override actions the plan offers (`log` is Enterprise only).
 */
export const PLAN_ENTITLEMENTS = Object.freeze({
  free: Object.freeze({ rules: 5, rulesets: ['free'], overrides: false, actions: [] }),
  pro: Object.freeze({
    rules: 20,
    rulesets: ['cloudflare'],
    overrides: true,
    actions: ['block', 'managed_challenge', 'js_challenge', 'challenge'],
  }),
  business: Object.freeze({
    rules: 100,
    rulesets: ['cloudflare'],
    overrides: true,
    actions: ['block', 'managed_challenge', 'js_challenge', 'challenge'],
  }),
  enterprise: Object.freeze({
    rules: 1000,
    rulesets: ['cloudflare'],
    overrides: true,
    actions: ['block', 'log', 'managed_challenge', 'js_challenge', 'challenge'],
  }),
});

/** Actions that put an interactive or managed challenge in front of a caller (D10). */
export const CHALLENGE_ACTIONS = Object.freeze(['challenge', 'js_challenge', 'managed_challenge']);

/** The phases `verify` reads (D10, D11), and the one phase `apply` may write (the cache rule). */
export const PHASES = Object.freeze({
  cache: 'http_request_cache_settings',
  config: 'http_config_settings',
  origin: 'http_request_origin',
  redirect: 'http_request_dynamic_redirect',
  wafManaged: 'http_request_firewall_managed',
  wafCustom: 'http_request_firewall_custom',
});

/** Stable finding codes (D14); a finding never quotes a token, a TXT value or a record target. */
export const CLOUDFLARE_CODES = Object.freeze([
  'CLOUDFLARE_IDS',
  'CLOUDFLARE_ZONE',
  'CLOUDFLARE_SCOPE',
  'CLOUDFLARE_ENVIRONMENT',
  'CLOUDFLARE_HOST',
  'CLOUDFLARE_BASELINE',
  'CLOUDFLARE_UNRESOLVED',
  'CLOUDFLARE_INTERIM',
  'CLOUDFLARE_ACCESS_UNRESOLVED',
  'CLOUDFLARE_TLS',
  'CLOUDFLARE_DNS',
  'CLOUDFLARE_CACHE',
  'CLOUDFLARE_CHALLENGE',
  'CLOUDFLARE_FOREIGN_RULE',
  'CLOUDFLARE_PLAN_LIMIT',
  'CLOUDFLARE_ORIGIN_UNLOCKED',
  'CLOUDFLARE_ZONE_SHARED',
]);

export function finding(code, subject, message) {
  return { code, subject, message };
}

/** One finding as a line: code, subject and message; never a value. */
export function formatFinding({ code, subject, message }) {
  return `${code} ${subject}: ${message}`;
}

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isUnresolved = (threshold) => isObject(threshold) && 'unresolved' in threshold;
const isDecided = (threshold) =>
  isObject(threshold) && 'decided' in threshold && 'value' in threshold;

// ---------------------------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------------------------

const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** A lower-case DNS name of at least two labels, each letters, digits and inner hyphens. */
export function isDomainName(name) {
  if (typeof name !== 'string' || name.length > 253) return false;
  const labels = name.split('.');
  return (
    labels.length >= 2 && labels.every((label) => LABEL.test(label)) && /[a-z]/.test(labels.at(-1))
  );
}

/** A name safe to print: a domain name, or a support name whose first labels start with `_`. */
export function isPrintableName(name) {
  if (typeof name !== 'string' || name.length > 253) return false;
  const labels = name.split('.');
  return (
    labels.length >= 2 &&
    labels.every((label) => LABEL.test(label) || /^_[a-z0-9-]{1,62}$/.test(label))
  );
}

/** The name as printed: itself when it is a printable name, otherwise a placeholder. */
export const shownName = (name) =>
  isPrintableName(name) ? name : '(a name that is not a hostname)';

/** True when `name` is `zone` or below it. */
export const inZone = (name, zone) =>
  typeof name === 'string' &&
  typeof zone === 'string' &&
  (name === zone || name.endsWith(`.${zone}`));

/** A routing name (D4, revised by the owner's OD-DEP-004-02 answer): the apex or one label below. */
export function routingNameKind(host, zone) {
  if (!isDomainName(host) || !isDomainName(zone)) return undefined;
  if (host === zone) return 'apex';
  if (!host.endsWith(`.${zone}`)) return undefined;
  const label = host.slice(0, -(zone.length + 1));
  return LABEL.test(label) ? 'label' : undefined;
}

const refusedZone = (name) =>
  REFUSED_ZONES.some((zone) => name === zone || name.endsWith(`.${zone}`));

/** A record name or content as Cloudflare compares it: lower case, no trailing dot. */
export const canonicalName = (name) =>
  typeof name === 'string' ? name.trim().toLowerCase().replace(/\.$/, '') : name;

/** TXT content without the surrounding quotes Cloudflare may return. */
export const canonicalTxt = (content) =>
  typeof content === 'string' ? content.replace(/^"(.*)"$/s, '$1') : content;

// ---------------------------------------------------------------------------------------------
// Repository references
// ---------------------------------------------------------------------------------------------

/** The public roles of the Deployment Manifest YAML: name to `{ type, access }`. */
export function publicRolesFrom(services) {
  return new Map(
    services
      .filter((service) => service.public === true)
      .map((service) => [
        service.name,
        { type: service.type, access: service.access ?? 'unrestricted' },
      ]),
  );
}

/**
 * Everything the configuration rules compare against, read from the repository once: the
 * configuration of `environment` (or the injected one), the baseline JSON and the public roles.
 * Throws when a reference cannot be read: the rules never pass a configuration they could not check.
 */
export function loadEdgeContext(root, { environment = 'development', config, baseline } = {}) {
  const read = (rel) => JSON.parse(readFileSync(join(root, rel), 'utf8'));
  const yaml = parseYamlSubset(readFileSync(join(root, DEPLOYMENT_YAML_PATH), 'utf8'));
  return {
    config: config ?? read(configPathOf(environment)),
    baseline: baseline ?? read(BASELINE_PATH),
    publicRoles: publicRolesFrom(yaml.services),
  };
}

/** The baseline entry of `role`, or `undefined`. */
export const baselineRole = (baseline, role) =>
  Array.isArray(baseline?.roles) ? baseline.roles.find((entry) => entry.role === role) : undefined;

/** Roles bound to a hostname, in the configuration's order: role to hostname. */
export function boundHosts(config) {
  const hosts = isObject(config?.hosts) ? config.hosts : {};
  return new Map(Object.entries(hosts).filter(([, host]) => typeof host === 'string'));
}

/**
 * The exact `https://<host>` origins of the bound web roles that call the API or the object store
 * from a browser (D12), in the configuration's order. A restricted role (the two staff applications)
 * is not one: its browser calls only its own origin, the backend-for-frontend calls the API from the
 * server (FIX-SEC-005 D12, Part 3b), so it has no CORS entry on the API or on the bucket.
 */
export function webOrigins(config, publicRoles) {
  return [...boundHosts(config)]
    .filter(([role]) => {
      const entry = publicRoles.get(role);
      return entry?.type === 'web' && entry.access === 'unrestricted';
    })
    .map(([, host]) => `https://${host}`);
}

/** The `API_CORS_ALLOWED_ORIGINS` value of an environment (D12): its web origins, or `none`. */
export function corsValue(config, publicRoles) {
  const origins = webOrigins(config, publicRoles);
  return origins.length === 0 ? 'none' : origins.join(',');
}

// ---------------------------------------------------------------------------------------------
// What a binding leaves on a provider default (D13)
// ---------------------------------------------------------------------------------------------

/**
 * The controls of one role that would run on a provider default (or a provider constraint) if it
 * were bound now, each with the decisions that keep it open: control to decision IDs. The
 * unauthenticated Full hop and Browser Integrity Check have no baseline field; they are Railway's
 * constraint (D7) and Cloudflare's default, so they always need the owner's acceptance.
 */
export function openControls(baseline, role) {
  const entry = baselineRole(baseline, role);
  const open = new Map([
    ['originTlsUnauthenticated', ['D7 (Railway origin: Full, not Full (strict))']],
    ['browserIntegrityCheck', ['D13 (Cloudflare default)']],
  ]);
  const add = (control, threshold) => {
    if (!isUnresolved(threshold)) return;
    const list = open.get(control) ?? [];
    if (!list.includes(threshold.unresolved)) list.push(threshold.unresolved);
    open.set(control, list);
  };
  if (entry === undefined) return open;
  add('originLock', entry.originLock);
  add('bodyLimit', entry.bodyLimit);
  add('secureHeaders', entry.secureHeaders);
  for (const surface of entry.surfaces ?? []) {
    add('managedWaf', surface.waf?.sensitivity);
    add('managedWaf', surface.waf?.action);
    if (surface.waf?.managed === 'required') add('managedWaf', baseline.plan);
    for (const field of ['requests', 'period', 'characteristic', 'action']) {
      if (surface.rateLimit !== undefined) add('rateLimit', surface.rateLimit[field]);
    }
    add('healthExposure', surface.exposure);
  }
  return open;
}

/** The surface IDs of a role in the baseline. */
export const surfaceIds = (baseline, role) =>
  (baselineRole(baseline, role)?.surfaces ?? []).map((surface) => surface.id);

/** Every control and surface an acceptance must name to cover the bound roles (D13). */
export function requiredAcceptance(baseline, config) {
  const controls = new Set();
  const surfaces = new Set();
  for (const role of boundHosts(config).keys()) {
    for (const control of openControls(baseline, role).keys()) controls.add(control);
    for (const id of surfaceIds(baseline, role)) surfaces.add(id);
  }
  return { controls, surfaces };
}

// ---------------------------------------------------------------------------------------------
// The configuration rules
// ---------------------------------------------------------------------------------------------

const TOP_FIELDS = Object.freeze([
  'requirement',
  'description',
  'environment',
  'baseline',
  'zone',
  'hosts',
  'foreignRecords',
  'tls',
  'cache',
  'interimAcceptance',
]);
const ZONE_FIELDS = Object.freeze(['name', 'id', 'dedicatedNonProduction', 'note']);
const ACCEPTANCE_FIELDS = Object.freeze(['decision', 'environment', 'controls', 'surfaces']);
const ZONE_ID = /^[0-9a-f]{32}$/;

function checkZone(config, fail) {
  const zone = config.zone;
  if (!isObject(zone)) {
    fail(
      'CLOUDFLARE_IDS',
      'zone',
      'zone must be an object with name, id and dedicatedNonProduction',
    );
    return undefined;
  }
  for (const key of Object.keys(zone)) {
    if (!ZONE_FIELDS.includes(key)) {
      fail(
        'CLOUDFLARE_IDS',
        'zone',
        `${key} is not a field of the zone (no account ID or token, D4)`,
      );
    }
  }
  const { name, id } = zone;
  if ((name === null) !== (id === null)) {
    fail('CLOUDFLARE_IDS', 'zone', 'name and id are set together or both null');
  }
  if (id !== null && (typeof id !== 'string' || !ZONE_ID.test(id))) {
    fail('CLOUDFLARE_IDS', 'zone', 'id is not 32 lower-case hexadecimal characters');
  }
  if (name !== null && !isDomainName(name)) {
    fail('CLOUDFLARE_IDS', 'zone', 'name is not a lower-case registrable domain name');
  } else if (name !== null && refusedZone(name)) {
    fail('CLOUDFLARE_IDS', 'zone', `${name} is never managed by this tooling (D4)`);
  }
  if (typeof zone.dedicatedNonProduction !== 'boolean') {
    fail('CLOUDFLARE_ZONE', 'zone', 'dedicatedNonProduction must be true or false (D4)');
  }
  return typeof name === 'string' && isDomainName(name) && !refusedZone(name) ? name : undefined;
}

function checkHosts(config, context, zone, fail) {
  const { publicRoles, baseline } = context;
  const hosts = config.hosts;
  if (!isObject(hosts)) {
    fail('CLOUDFLARE_HOST', 'hosts', 'hosts must map every public role to a hostname or null');
    return;
  }
  for (const role of publicRoles.keys()) {
    if (!Object.hasOwn(hosts, role)) {
      fail('CLOUDFLARE_HOST', role, 'has no entry in hosts (null while unbound)');
    }
  }
  const seen = new Map();
  for (const [role, host] of Object.entries(hosts)) {
    if (!publicRoles.has(role)) {
      fail(
        'CLOUDFLARE_HOST',
        role,
        'is not a public role of the Deployment Manifest; it gets no hostname',
      );
      continue;
    }
    if (host === null) continue;
    if (typeof host !== 'string' || !isDomainName(host)) {
      fail('CLOUDFLARE_HOST', role, 'its hostname is not a lower-case DNS name');
      continue;
    }
    if (refusedZone(host)) {
      fail('CLOUDFLARE_HOST', role, `${host} lies under a zone this tooling never manages`);
      continue;
    }
    if (zone === undefined) {
      fail('CLOUDFLARE_HOST', role, 'is bound while the zone is not set');
    } else if (routingNameKind(host, zone) === undefined) {
      fail(
        'CLOUDFLARE_HOST',
        role,
        `${host} is not the zone apex or exactly one label below ${zone} (Universal SSL, D4)`,
      );
    }
    if (seen.has(host)) {
      fail('CLOUDFLARE_HOST', role, `${host} is also bound to ${seen.get(host)}`);
    }
    seen.set(host, role);
    const entry = baselineRole(baseline, role);
    if (
      entry !== undefined &&
      isObject(entry.accessMechanism) &&
      !isDecided(entry.accessMechanism)
    ) {
      fail(
        'CLOUDFLARE_ACCESS_UNRESOLVED',
        role,
        `a restricted role gets no hostname while its access mechanism is open (${String(entry.accessMechanism.unresolved)}, D9)`,
      );
    }
  }
}

function checkForeignRecords(config, zone, fail) {
  const list = config.foreignRecords;
  if (list === undefined) return;
  if (!Array.isArray(list)) {
    fail('CLOUDFLARE_DNS', 'foreignRecords', 'must be a list of { name, type }');
    return;
  }
  const routing = new Set(boundHosts(config).values());
  for (const [index, record] of list.entries()) {
    const at = `foreignRecords[${String(index)}]`;
    if (
      !isObject(record) ||
      Object.keys(record).some((key) => !['name', 'type', 'note'].includes(key))
    ) {
      fail('CLOUDFLARE_DNS', at, 'is not { name, type } (with an optional note)');
      continue;
    }
    if (!isPrintableName(record.name) || zone === undefined || !inZone(record.name, zone)) {
      fail('CLOUDFLARE_DNS', at, 'is not a name in the zone');
      continue;
    }
    if (typeof record.type !== 'string' || !/^[A-Z]{1,10}$/.test(record.type)) {
      fail('CLOUDFLARE_DNS', at, 'type is not an upper-case record type');
    }
    const routingClash = [...routing].some(
      (host) => record.name === host || record.name === `_acme-challenge.${host}`,
    );
    if (routingClash) {
      fail('CLOUDFLARE_DNS', record.name, 'a routing or support name cannot hold a foreign record');
    }
  }
}

function checkTls(config, fail) {
  const tls = config.tls;
  if (!isObject(tls)) {
    fail('CLOUDFLARE_TLS', 'tls', 'tls must hold the four D7 settings');
    return;
  }
  const names = TLS_SETTINGS.map(([name]) => name);
  for (const key of Object.keys(tls)) {
    if (!names.includes(key)) fail('CLOUDFLARE_TLS', 'tls', `${key} is not a D7 setting`);
  }
  for (const [name, value] of TLS_SETTINGS) {
    if (tls[name] !== value) fail('CLOUDFLARE_TLS', 'tls', `${name} is not "${value}" (D7)`);
  }
}

/** The cache rules the baseline asks for on the bound roles (D10): only `bypass` needs a rule. */
export function expectedCache(baseline, config) {
  const rules = [];
  for (const role of boundHosts(config).keys()) {
    const surfaces = baselineRole(baseline, role)?.surfaces ?? [];
    const bypass = surfaces.filter((surface) => surface.cache === 'bypass');
    if (bypass.length === 0) continue;
    rules.push(
      bypass.length === surfaces.length
        ? { role, mode: 'bypass' }
        : { role, mode: 'bypass', surfaces: bypass.map((surface) => surface.id) },
    );
  }
  return rules;
}

function checkCacheDeclaration(config, baseline, fail) {
  const expected = expectedCache(baseline, config);
  if (JSON.stringify(config.cache ?? []) !== JSON.stringify(expected)) {
    fail(
      'CLOUDFLARE_CACHE',
      'cache',
      `cache must list exactly the bypass rule(s) the baseline gives the bound roles: ${expected.map((rule) => rule.role).join(', ') || 'none'} (D10)`,
    );
  }
}

function checkAcceptance(config, baseline, fail) {
  const bound = boundHosts(config);
  const acceptance = config.interimAcceptance;
  const required = requiredAcceptance(baseline, config);
  if (acceptance === undefined) {
    for (const role of bound.keys()) {
      const open = openControls(baseline, role);
      if (open.size === 0) continue;
      const parts = [...open].map(([control, decisions]) => `${control} (${decisions.join(', ')})`);
      fail(
        'CLOUDFLARE_UNRESOLVED',
        role,
        `is bound while these controls would run on a provider default, with no decision and no interim acceptance: ${parts.join('; ')} (D13)`,
      );
    }
    return;
  }
  const at = 'interimAcceptance';
  if (!isObject(acceptance)) {
    fail('CLOUDFLARE_INTERIM', at, 'must be { decision, environment, controls, surfaces }');
    return;
  }
  const decision = Object.hasOwn(INTERIM_DECISIONS, config.environment)
    ? INTERIM_DECISIONS[config.environment]
    : undefined;
  if (decision === undefined) {
    fail(
      'CLOUDFLARE_INTERIM',
      at,
      `an interim acceptance covers ${Object.keys(INTERIM_DECISIONS).join(' and ')} only, each under its own owner decision (D13, FIX-DEP-002 D7)`,
    );
  }
  for (const key of Object.keys(acceptance)) {
    if (!ACCEPTANCE_FIELDS.includes(key))
      fail('CLOUDFLARE_INTERIM', at, `${key} is not a field of it`);
  }
  if (decision !== undefined && acceptance.decision !== decision) {
    fail(
      'CLOUDFLARE_INTERIM',
      at,
      `decision is not ${decision}, the owner decision for ${String(config.environment)}`,
    );
  }
  if (acceptance.environment !== config.environment) {
    fail('CLOUDFLARE_INTERIM', at, "environment is not the configuration's own");
  }
  const controls = Array.isArray(acceptance.controls) ? acceptance.controls : [];
  const surfaces = Array.isArray(acceptance.surfaces) ? acceptance.surfaces : [];
  if (!Array.isArray(acceptance.controls) || !Array.isArray(acceptance.surfaces)) {
    fail('CLOUDFLARE_INTERIM', at, 'controls and surfaces must be lists');
  }
  if (controls.includes('accessMechanism')) {
    fail('CLOUDFLARE_INTERIM', at, 'accessMechanism can never be accepted this way (D9)');
  }
  for (const control of controls) {
    if (control !== 'accessMechanism' && !INTERIM_CONTROLS.includes(control)) {
      fail('CLOUDFLARE_INTERIM', at, `${String(control)} is not a control of D13`);
    }
  }
  const known = new Set((baseline?.roles ?? []).flatMap((role) => surfaceIds(baseline, role.role)));
  for (const id of surfaces) {
    if (!known.has(id)) fail('CLOUDFLARE_INTERIM', at, `${String(id)} is not a baseline surface`);
  }
  for (const [label, list] of [
    ['controls', controls],
    ['surfaces', surfaces],
  ]) {
    if (new Set(list).size !== list.length)
      fail('CLOUDFLARE_INTERIM', at, `${label} lists an entry twice`);
  }
  const missingControls = [...required.controls].filter((control) => !controls.includes(control));
  const missingSurfaces = [...required.surfaces].filter((id) => !surfaces.includes(id));
  if (missingControls.length > 0) {
    fail(
      'CLOUDFLARE_INTERIM',
      at,
      `does not name the open control(s) ${missingControls.join(', ')}`,
    );
  }
  if (missingSurfaces.length > 0) {
    fail(
      'CLOUDFLARE_INTERIM',
      at,
      `does not name the exposed surface(s) ${missingSurfaces.join(', ')}`,
    );
  }
}

/**
 * Every rule against a configuration (D4, D7, D9, D10, D13). `context` holds the baseline JSON and
 * the public roles (`loadEdgeContext`). An empty list means the configuration may be applied.
 */
export function checkConfig(config, context) {
  const findings = [];
  const fail = (code, subject, message) => findings.push(finding(code, subject, message));
  if (!isObject(config)) {
    fail('CLOUDFLARE_IDS', 'configuration', 'is not a JSON object');
    return findings;
  }
  for (const key of Object.keys(config)) {
    if (!TOP_FIELDS.includes(key)) {
      fail(
        'CLOUDFLARE_IDS',
        'configuration',
        `${key} is not a field of it (no account ID, token or secret, D4)`,
      );
    }
  }
  if (config.requirement !== 'FIX-DEP-004') {
    fail('CLOUDFLARE_IDS', 'configuration', 'requirement is not FIX-DEP-004');
  }
  const { baseline } = context;
  if (!ENVIRONMENTS.includes(config.environment)) {
    fail('CLOUDFLARE_ENVIRONMENT', 'environment', `is not one of ${ENVIRONMENTS.join(', ')} (D1)`);
  } else if (
    !Array.isArray(baseline?.environments) ||
    !baseline.environments.includes(config.environment)
  ) {
    // FIX-DEP-003 D-7: the edge baseline covers Development and Staging only (FIX-SEC-002 D1). A
    // Production configuration that binds nothing passes; binding a Production host needs the
    // baseline to name Production first, a FIX-SEC-002 decision (hand-off H-2).
    if (config.environment !== 'production' || boundHosts(config).size > 0) {
      fail(
        'CLOUDFLARE_ENVIRONMENT',
        'environment',
        config.environment === 'production'
          ? 'binds a Production host while the edge baseline does not cover Production (FIX-SEC-002 D1; FIX-DEP-003 hand-off H-2)'
          : 'is not an environment of the edge baseline',
      );
    }
  }
  if (config.environment === 'production' && config.zone?.dedicatedNonProduction !== false) {
    fail(
      'CLOUDFLARE_ZONE',
      'zone',
      'a Production zone is never dedicated to non-production (FIX-DEP-003 D-7)',
    );
  }
  if (config.baseline !== BASELINE_PATH) {
    fail('CLOUDFLARE_BASELINE', 'baseline', `is not ${BASELINE_PATH} (read, never forked, D3)`);
  }
  const zone = checkZone(config, fail);
  checkHosts(config, context, zone, fail);
  checkForeignRecords(config, zone, fail);
  checkTls(config, fail);
  checkCacheDeclaration(config, baseline, fail);
  checkAcceptance(config, baseline, fail);
  return findings;
}

// ---------------------------------------------------------------------------------------------
// Translation: cache and WAF (D10, D11)
// ---------------------------------------------------------------------------------------------

const quote = (text) => JSON.stringify(text);

/**
 * The expression of one surface on one host (D11): whole segments, so a prefix `P` covers `P` and
 * every path below it, never `Px`; a `lastSegment` matcher covers only the paths below its prefix
 * that end in that segment, with or without one trailing slash.
 */
export function surfaceExpression(host, match) {
  const hostTest = `http.host eq ${quote(host)}`;
  const path = 'http.request.uri.path';
  const prefix = match.prefix;
  if (match.lastSegment !== undefined) {
    const below = prefix === '/' ? '/' : `${prefix}/`;
    const segment = match.lastSegment;
    return `(${hostTest} and starts_with(${path}, ${quote(below)}) and (ends_with(${path}, ${quote(`/${segment}`)}) or ends_with(${path}, ${quote(`/${segment}/`)})))`;
  }
  if (prefix === '/') return `(${hostTest})`;
  return `(${hostTest} and (${path} eq ${quote(prefix)} or starts_with(${path}, ${quote(`${prefix}/`)})))`;
}

/**
 * The cache rule(s) of `http_request_cache_settings` for the bound roles (D10). The refs of an
 * environment other than `development` carry it (`fixora-cache-bypass-staging-fixora-api`), so two
 * configurations on one zone never share a ref and Development's live refs stay as they are
 * (FIX-DEP-002 D8).
 */
export function translateCache(baseline, config) {
  const hosts = boundHosts(config);
  const scope = config?.environment === 'development' ? '' : `${String(config?.environment)}-`;
  const rules = [];
  for (const entry of expectedCache(baseline, config)) {
    const host = hosts.get(entry.role);
    const expression =
      entry.surfaces === undefined
        ? `(http.host eq ${quote(host)})`
        : (baselineRole(baseline, entry.role)?.surfaces ?? [])
            .filter((surface) => entry.surfaces.includes(surface.id))
            .map((surface) => surfaceExpression(host, surface.match))
            .join(' or ');
    rules.push({
      ref: `${RULE_REF_PREFIX}cache-bypass-${scope}${entry.role}`,
      description: `${RECORD_COMMENT} cache bypass ${scope.replace('-', ' ')}${entry.role}`,
      expression,
      action: 'set_cache_settings',
      action_parameters: { cache: false },
      enabled: true,
    });
  }
  return rules;
}

/**
 * The managed WAF rules for the bound roles (D11), or why there are none. The decided values the
 * translator reads (the contract it offers OD-SEC-002-02 and -03): `plan` one of the
 * `PLAN_ENTITLEMENTS` names; `waf.action` `default` or an override action; `waf.sensitivity`
 * `default` (what any other sensitivity means at Cloudflare is part of OD-SEC-002-02). An API-host
 * rule always carries an action override, block or log, never a challenge.
 * Returns `{ unresolved, findings, rules }`: `unresolved` lists the open decisions (nothing is
 * written then), `findings` any `CLOUDFLARE_PLAN_LIMIT` or `CLOUDFLARE_BASELINE` refusal.
 */
export function translateWaf(baseline, config, publicRoles) {
  const hosts = boundHosts(config);
  const unresolved = new Set();
  const findings = [];
  const note = (threshold) => {
    if (isUnresolved(threshold)) unresolved.add(threshold.unresolved);
  };
  note(baseline.plan);
  for (const role of hosts.keys()) {
    for (const surface of baselineRole(baseline, role)?.surfaces ?? []) {
      note(surface.waf?.sensitivity);
      note(surface.waf?.action);
    }
  }
  if (unresolved.size > 0) return { unresolved: [...unresolved].sort(), findings, rules: [] };

  const planName = baseline.plan.value;
  const plan = PLAN_ENTITLEMENTS[planName];
  if (plan === undefined) {
    findings.push(
      finding('CLOUDFLARE_BASELINE', 'plan', 'the decided plan is not one the translator knows'),
    );
    return { unresolved: [], findings, rules: [] };
  }
  const rules = [];
  let needed = 0;
  for (const [role, host] of hosts) {
    const isApi = publicRoles.get(role)?.type === 'api';
    needed +=
      (baselineRole(baseline, role)?.surfaces ?? []).filter(
        (surface) => surface.waf?.managed === 'required',
      ).length * plan.rulesets.length;
    for (const surface of baselineRole(baseline, role)?.surfaces ?? []) {
      if (surface.waf?.managed !== 'required') continue;
      const action = surface.waf.action.value;
      const sensitivity = surface.waf.sensitivity.value;
      const subject = `${role}/${surface.id}`;
      if (sensitivity !== 'default') {
        unresolved.add('OD-SEC-002-02');
        findings.push(
          finding(
            'CLOUDFLARE_UNRESOLVED',
            subject,
            'a sensitivity other than default has no Cloudflare mapping yet (OD-SEC-002-02)',
          ),
        );
        continue;
      }
      if (isApi && CHALLENGE_ACTIONS.includes(action)) {
        findings.push(
          finding(
            'CLOUDFLARE_CHALLENGE',
            subject,
            'an API-host rule overrides its action to block or log, never a challenge (D11)',
          ),
        );
        continue;
      }
      if (isApi && action === 'default') {
        findings.push(
          finding(
            'CLOUDFLARE_BASELINE',
            subject,
            'an API-host rule needs a decided block or log action to override with (D11)',
          ),
        );
        continue;
      }
      if (action !== 'default' && !['block', 'log', ...CHALLENGE_ACTIONS].includes(action)) {
        findings.push(
          finding(
            'CLOUDFLARE_BASELINE',
            subject,
            'the decided WAF action is not one the translator knows',
          ),
        );
        continue;
      }
      if (action !== 'default' && (!plan.overrides || !plan.actions.includes(action))) {
        findings.push(
          finding(
            'CLOUDFLARE_PLAN_LIMIT',
            subject,
            `the ${planName} plan cannot override a managed ruleset's action to ${action}`,
          ),
        );
        continue;
      }
      for (const ruleset of plan.rulesets) {
        rules.push({
          ref: `${RULE_REF_PREFIX}waf-${ruleset}-${surface.id}`,
          description: `${RECORD_COMMENT} waf ${surface.id}`,
          expression: surfaceExpression(host, surface.match),
          action: 'execute',
          action_parameters: {
            id: MANAGED_RULESETS[ruleset],
            ...(action === 'default' ? {} : { overrides: { action } }),
          },
          enabled: true,
        });
      }
    }
  }
  if (needed > plan.rules) {
    findings.push(
      finding(
        'CLOUDFLARE_PLAN_LIMIT',
        PHASES.wafManaged,
        `the translation needs ${String(needed)} rules; the ${planName} plan allows ${String(plan.rules)}`,
      ),
    );
  }
  return { unresolved: [...unresolved].sort(), findings, rules: findings.length > 0 ? [] : rules };
}

// ---------------------------------------------------------------------------------------------
// DNS (D6)
// ---------------------------------------------------------------------------------------------

/** `DNS_RECORD_TYPE_CNAME` (Railway's enum) or `CNAME` to `CNAME`. */
export const recordTypeOf = (raw) =>
  typeof raw === 'string' ? raw.replace(/^DNS_RECORD_TYPE_/, '').toUpperCase() : undefined;

/** `DNS_RECORD_PURPOSE_TRAFFIC_ROUTE` to `TRAFFIC_ROUTE`. */
export const purposeOf = (raw) =>
  typeof raw === 'string' ? raw.replace(/^DNS_RECORD_PURPOSE_/, '').toUpperCase() : undefined;

/**
 * The records one bound host needs, from Railway's `domain status --json` answer (parsed in memory,
 * never printed): the `TRAFFIC_ROUTE` CNAME at the host, proxied; the ownership TXT at Railway's
 * `verification.dnsHost` (relative to the zone unless it already ends in it), DNS only; any
 * `ACME_DNS01_CHALLENGE` record at `_acme-challenge.<host>`, DNS only. Returns `{ records,
 * findings }`; a record Railway asks for that the plan does not cover is a `CLOUDFLARE_DNS` finding.
 */
export function desiredRecords(role, host, status, zone) {
  const findings = [];
  const fail = (message) => findings.push(finding('CLOUDFLARE_DNS', host, message));
  // Railway wraps the status as `{ domain: {...} }`; a flat answer carries `domain` as the hostname
  // string, so the wrapper is taken only when it is an object.
  const domain = isObject(status?.domain) ? status.domain : status;
  if (!isObject(domain) || canonicalName(domain.domain) !== host) {
    fail(`Railway's answer is not the status of this custom domain (${role})`);
    return { records: [], findings };
  }
  if (domain.type !== undefined && domain.type !== 'custom') {
    fail('Railway reports it as a service domain, not a custom domain');
    return { records: [], findings };
  }
  const records = [];
  const routes = [];
  for (const record of Array.isArray(domain.dnsRecords) ? domain.dnsRecords : []) {
    const type = recordTypeOf(record?.recordType);
    const purpose = purposeOf(record?.purpose);
    const name = canonicalName(record?.fqdn);
    const content = typeof record?.requiredValue === 'string' ? record.requiredValue.trim() : '';
    if (content === '') {
      fail(`Railway asks for a ${String(type)} record with no value`);
      continue;
    }
    if (purpose === 'TRAFFIC_ROUTE') {
      if (type !== 'CNAME' || name !== host) {
        fail('Railway asks for a route record that is not a CNAME at the host itself (D6)');
        continue;
      }
      if (!isDomainName(canonicalName(content)) || inZone(canonicalName(content), zone)) {
        fail('the route target Railway names is not a hostname outside the zone');
        continue;
      }
      routes.push({ type, name, content: canonicalName(content), proxied: true, purpose: 'route' });
    } else if (purpose === 'ACME_DNS01_CHALLENGE') {
      if (name !== `_acme-challenge.${host}` || !['CNAME', 'TXT'].includes(type)) {
        fail('Railway asks for an ACME record outside _acme-challenge.<host> (D6)');
        continue;
      }
      records.push({
        type,
        name,
        content: type === 'CNAME' ? canonicalName(content) : content,
        proxied: false,
        purpose: 'acme',
      });
    } else {
      fail(`Railway asks for a ${String(type)} record of a purpose the plan does not cover`);
    }
  }
  if (routes.length !== 1) {
    fail(`Railway names ${String(routes.length)} route records; exactly one is expected`);
    return { records: [], findings };
  }
  const verification = domain.verification;
  if (
    isObject(verification) &&
    typeof verification.token === 'string' &&
    verification.token !== ''
  ) {
    const raw = canonicalName(verification.dnsHost ?? '');
    const name = raw === '' || raw === '@' ? zone : inZone(raw, zone) ? raw : `${raw}.${zone}`;
    if (!isPrintableName(name) || !inZone(name, zone)) {
      fail("Railway's ownership record lies outside the zone");
    } else {
      const token = verification.token.trim();
      records.push({
        type: 'TXT',
        name,
        content: token.startsWith('railway-verify=') ? token : `railway-verify=${token}`,
        proxied: false,
        purpose: 'ownership',
      });
    }
  }
  return { records: [routes[0], ...records], findings };
}

const isOurs = (record) => record?.comment === RECORD_COMMENT;

/**
 * The names a bound host's records sit on, as Railway names them (D6): the host itself (the route
 * CNAME), the ownership TXT at `_railway-verify.<label>` (`_railway-verify` at the apex) and
 * `_acme-challenge.<host>`. Used to keep the records of a host whose Railway status could not be
 * read: a failed read is never taken to mean "nothing is wanted here".
 */
export function hostNames(host, zone) {
  const label = host === zone ? '' : `.${host.slice(0, -(zone.length + 1))}`;
  return [host, `_railway-verify${label}.${zone}`, `_acme-challenge.${host}`];
}

const sameContent = (live, desired) =>
  desired.type === 'TXT'
    ? canonicalTxt(live.content) === desired.content
    : canonicalName(live.content) === desired.content;

/** The label of a desired record as printed: type, name and proxy status; never its value. */
export const recordLabel = (record) =>
  `${record.type} ${shownName(record.name)} ${record.proxied ? 'proxied' : 'DNS only'}`;

/**
 * The DNS changes that bring the zone to `desired` (every bound host's records), as the batch
 * body's `deletes`, `patches` and `posts`, plus refusals (D5, D6). Only records carrying
 * `RECORD_COMMENT` are ever changed or deleted; a record without it on a name this needs is a
 * `CLOUDFLARE_DNS` refusal, and nothing is written. Every record of ours that no desired record uses
 * is deleted: one on a name no longer declared, and a stale duplicate beside the record a declared
 * name keeps. A record on a name in `keep` (the names of a bound host whose Railway status could
 * not be read) is never deleted. `zone` is the apex name, where only an A, AAAA or CNAME clashes
 * with the flattened CNAME.
 */
export function planDns(liveRecords, desired, zone, { keep = [] } = {}) {
  const kept = new Set(keep);
  const findings = [];
  const deletes = [];
  const patches = [];
  const posts = [];
  const used = new Set();
  for (const want of desired) {
    const atName = liveRecords.filter((record) => canonicalName(record.name) === want.name);
    const foreign = atName.filter((record) => !isOurs(record));
    // A CNAME cannot share its name with any other record, except at the apex, where Cloudflare
    // flattens it and the zone's own MX, TXT, NS or CAA records stay beside it; a TXT may sit
    // beside a foreign TXT.
    const routing = ['A', 'AAAA', 'CNAME'];
    const clash =
      want.type === 'CNAME'
        ? foreign.filter((record) => want.name !== zone || routing.includes(record.type))
        : foreign.filter((record) => record.type === 'CNAME');
    if (clash.length > 0) {
      findings.push(
        finding(
          'CLOUDFLARE_DNS',
          shownName(want.name),
          `holds a ${clash.map((record) => record.type).join(', ')} record without the "${RECORD_COMMENT}" comment; it is never changed or deleted, remove it by hand first`,
        ),
      );
      continue;
    }
    const ours = atName.filter(
      (record) => isOurs(record) && record.type === want.type && !used.has(record.id),
    );
    const exact = ours.find(
      (record) => sameContent(record, want) && record.proxied === want.proxied,
    );
    if (exact !== undefined) {
      used.add(exact.id);
      continue;
    }
    if (ours.length > 0) {
      used.add(ours[0].id);
      patches.push({ id: ours[0].id, label: recordLabel(want), body: recordBody(want) });
      continue;
    }
    posts.push({ label: recordLabel(want), body: recordBody(want) });
  }
  for (const record of liveRecords.filter(isOurs)) {
    const name = canonicalName(record.name);
    if (used.has(record.id) || kept.has(name)) continue;
    deletes.push({ id: record.id, label: `${record.type} ${shownName(name)}` });
  }
  return { deletes, patches, posts, findings };
}

/** A record as Cloudflare's batch body takes it: automatic TTL, the ownership comment. */
export function recordBody(record) {
  return {
    type: record.type,
    name: record.name,
    content: record.content,
    proxied: record.proxied,
    ttl: 1,
    comment: RECORD_COMMENT,
  };
}

/**
 * The live DNS against the declared names (D6, D14): every desired record present exactly; no
 * routing-type record (A, AAAA, CNAME) on a name that is not declared (a bound host, a support name
 * or a declared foreign record); no record of ours left on an undeclared name, nor a stale
 * duplicate of ours beside the record a declared name keeps. A name in `siblings` (another
 * configuration's on the same zone, `siblingNames`, FIX-DEP-002 D8) that this configuration does
 * not declare is skipped completely: that configuration's own `verify` judges it.
 */
export function checkLiveDns(liveRecords, desired, config, { siblings = [] } = {}) {
  const sibling = new Set(siblings);
  const findings = [];
  const fail = (subject, message) => findings.push(finding('CLOUDFLARE_DNS', subject, message));
  const matched = new Set();
  for (const want of desired) {
    const atName = liveRecords.filter(
      (record) => canonicalName(record.name) === want.name && record.type === want.type,
    );
    const match =
      atName.find((record) => sameContent(record, want) && !matched.has(record.id)) ??
      atName.find((record) => sameContent(record, want));
    if (match === undefined) {
      fail(shownName(want.name), `has no ${want.type} record with the value Railway asks for`);
      continue;
    }
    matched.add(match.id);
    if (match.proxied !== want.proxied) {
      fail(
        shownName(want.name),
        want.proxied
          ? `its ${want.type} is DNS only; the route record is proxied (D6)`
          : `its ${want.type} is proxied; a support record is DNS only (D6)`,
      );
    }
    if (!isOurs(match))
      fail(shownName(want.name), `its ${want.type} lacks the "${RECORD_COMMENT}" comment`);
  }
  const declared = new Set([
    ...desired.map((record) => record.name),
    ...(config.foreignRecords ?? []).map((record) => record.name),
  ]);
  for (const record of liveRecords) {
    const name = canonicalName(record.name);
    if (sibling.has(name) && !declared.has(name)) continue;
    if (declared.has(name)) {
      if (isOurs(record) && !matched.has(record.id)) {
        fail(
          shownName(name),
          `a ${record.type} record of ours matches no declared record (a stale duplicate)`,
        );
      }
      continue;
    }
    if (isOurs(record)) {
      fail(shownName(name), `a ${record.type} record of ours sits on a name no longer declared`);
    } else if (['A', 'AAAA', 'CNAME'].includes(record.type)) {
      fail(
        shownName(name),
        `a ${record.type} record on a name that is not declared (routing, support or foreignRecords)`,
      );
    }
  }
  return findings;
}

// ---------------------------------------------------------------------------------------------
// Zone settings and rules (D7, D10)
// ---------------------------------------------------------------------------------------------

/** Settings that differ from D7, as `[name, value]` in write order. */
export function pendingSettings(live) {
  return TLS_SETTINGS.filter(([name, value]) => live.get(name) !== value).map(([name, value]) => [
    name,
    value,
  ]);
}

/** D7 and the zone-wide parts of D10 against the live settings (`name` to value). */
export function checkLiveSettings(live, { botFightMode } = {}) {
  const findings = [];
  for (const [name, value] of TLS_SETTINGS) {
    if (!live.has(name)) continue; // unreadable: a CLOUDFLARE_SCOPE finding already
    if (live.get(name) !== value) {
      findings.push(finding('CLOUDFLARE_TLS', name, `is not "${value}" (D7)`));
    }
  }
  if (live.get('security_level') === 'under_attack') {
    findings.push(
      finding(
        'CLOUDFLARE_CHALLENGE',
        'security_level',
        'is under_attack, which challenges every caller (D10)',
      ),
    );
  }
  if (botFightMode === true) {
    findings.push(
      finding(
        'CLOUDFLARE_CHALLENGE',
        'bot_management',
        'Bot Fight Mode is on, which challenges machine callers zone-wide (D10)',
      ),
    );
  }
  return findings;
}

/** Quoted string literals of a rule expression. */
const literals = (expression) =>
  [...String(expression).matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((match) => match[1].toLowerCase());

const QUOTED = /"(?:[^"\\]|\\.)*"/g;

/** A field naming the host: `http.host`, `http.request.host` or the full URI (scheme and host). */
const HOST_FIELD = /\bhttp\.host\b|\bhttp\.request\.host\b|\bhttp\.request\.full_uri\b/;

/** Negation (`not`, `!`, `!=`, `ne`) or disjunction (`or`, `||`, `xor`, `^^`), outside literals. */
const NOT_A_CONJUNCTION = /\bnot\b|!|\bne\b|\bor\b|\|\||\bxor\b|\^\^/;

/** The plain positive tests of `http.host`, each with whether it accepts `host`. */
const HOST_TESTS = [
  [/\bhttp\.host\s*(?:==|\beq\b)\s*"((?:[^"\\]|\\.)*)"/g, (host, [value]) => host === value],
  [/\bhttp\.host\s+contains\s+"((?:[^"\\]|\\.)*)"/g, (host, [value]) => host.includes(value)],
  [
    /\bstarts_with\(\s*http\.host\s*,\s*"((?:[^"\\]|\\.)*)"\s*\)/g,
    (host, [value]) => host.startsWith(value),
  ],
  [
    /\bends_with\(\s*http\.host\s*,\s*"((?:[^"\\]|\\.)*)"\s*\)/g,
    (host, [value]) => host.endsWith(value),
  ],
  [
    /\bhttp\.host\s+in\s*\{((?:\s*"(?:[^"\\]|\\.)*")+\s*)\}/g,
    (host, [set]) => literals(set).includes(host),
  ],
];

/**
 * Whether a rule expression may apply to `host`, failing closed. It applies unless it provably
 * cannot: the expression is a conjunction (no `not`, `!`, `ne`, `!=`, `or`, `||`, `xor`, `^^`
 * outside its literals) holding a plain positive test of `http.host` (`eq`, `==`, `in {...}`,
 * `contains`, `starts_with`, `ends_with`) that `host` fails. Any other test of the host (`wildcard`,
 * `strict wildcard`, `matches`, `lower(...)`, a list, the full URI) is taken to match; a test of
 * `http.request.uri` alone (path and query) does not name the host and matches every host.
 */
export function expressionMatchesHost(expression, host) {
  const text = String(expression ?? '');
  const bare = text.replace(QUOTED, '""');
  if (!HOST_FIELD.test(bare) || NOT_A_CONJUNCTION.test(bare)) return true;
  const target = host.toLowerCase();
  for (const [pattern, accepts] of HOST_TESTS) {
    for (const match of text.matchAll(pattern)) {
      if (
        !accepts(
          target,
          match.slice(1).map((value) => value.toLowerCase()),
        )
      )
        return false;
    }
  }
  return true;
}

/** Whether a URL pattern (`*example.com/*`, `api.example.com/path*`) may match `host`. */
export function patternMatchesHost(pattern, host) {
  if (typeof pattern !== 'string') return true;
  const withoutScheme = pattern.replace(/^\*?https?:\/\//, '').replace(/^\*:\/\//, '');
  const hostPart = withoutScheme.split('/')[0].split(':')[0];
  const regex = new RegExp(
    `^${hostPart
      .split('*')
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('.*')}$`,
    'i',
  );
  return regex.test(host);
}

const isOurRule = (rule) => typeof rule?.ref === 'string' && rule.ref.startsWith(RULE_REF_PREFIX);

/** Cloudflare's own default execute rule for the Free Managed Ruleset (D3, D5). */
export const isProviderDefault = (rule) =>
  rule?.action === 'execute' &&
  rule?.action_parameters?.id === FREE_MANAGED_RULESET_ID &&
  !isOurRule(rule);

const ENABLED = (rule) => rule?.enabled !== false;

/**
 * Per-host overrides in the rule phases (D10, D11), for every bound host. `phases` maps a phase name
 * to its rules (absent when unreadable). `apiHost` is the `fixora-api` hostname, if bound.
 */
export function checkPhases(phases, hosts, apiHost) {
  const findings = [];
  const fail = (code, subject, message) => findings.push(finding(code, subject, message));
  const ruleName = (phase, rule) =>
    `${phase}/${typeof rule?.ref === 'string' && /^[\w-]{1,64}$/.test(rule.ref) ? rule.ref : (rule?.id ?? 'rule')}`;
  for (const [phase, rules] of Object.entries(phases)) {
    for (const rule of rules ?? []) {
      if (!ENABLED(rule) || isOurRule(rule) || isProviderDefault(rule)) continue;
      const matched = hosts.filter((host) => expressionMatchesHost(rule.expression, host));
      if (matched.length === 0) continue;
      const subject = ruleName(phase, rule);
      const on = matched.map(shownName).join(', ');
      const params = rule.action_parameters ?? {};
      if (phase === PHASES.config) {
        if (Object.hasOwn(params, 'ssl') || Object.hasOwn(params, 'min_tls_version')) {
          fail('CLOUDFLARE_TLS', subject, `a Configuration Rule sets TLS on ${on} (D10)`);
        }
        if (['high', 'under_attack'].includes(params.security_level)) {
          fail(
            'CLOUDFLARE_CHALLENGE',
            subject,
            `a Configuration Rule raises security_level on ${on} (D10)`,
          );
        }
        if (params.bic === true && apiHost !== undefined && matched.includes(apiHost)) {
          fail(
            'CLOUDFLARE_CHALLENGE',
            subject,
            'a Configuration Rule turns Browser Integrity Check on for the API host',
          );
        }
      } else if (phase === PHASES.cache) {
        if (params.cache === true) {
          fail('CLOUDFLARE_CACHE', subject, `a cache rule makes ${on} cache everything (D10)`);
        } else {
          fail(
            'CLOUDFLARE_FOREIGN_RULE',
            subject,
            `a cache rule this script did not write applies to ${on}`,
          );
        }
      } else if (phase === PHASES.origin || phase === PHASES.redirect) {
        fail(
          'CLOUDFLARE_FOREIGN_RULE',
          subject,
          `an ${phase === PHASES.origin ? 'Origin Rule' : 'redirect'} applies to ${on} (D10)`,
        );
      } else if (phase === PHASES.wafManaged || phase === PHASES.wafCustom) {
        const onApi = apiHost !== undefined && matched.includes(apiHost);
        const action =
          phase === PHASES.wafManaged ? (params.overrides?.action ?? rule.action) : rule.action;
        if (onApi && CHALLENGE_ACTIONS.includes(action)) {
          fail(
            'CLOUDFLARE_CHALLENGE',
            subject,
            'a WAF rule challenges callers of the API host (D10)',
          );
        }
      }
    }
  }
  return findings;
}

/** Legacy Page Rules on a bound host (D10). */
export function checkPageRules(pageRules, hosts) {
  const findings = [];
  for (const rule of pageRules ?? []) {
    if (rule?.status === 'disabled') continue;
    const pattern = rule?.targets?.[0]?.constraint?.value;
    const matched = hosts.filter((host) => patternMatchesHost(pattern, host));
    if (matched.length === 0) continue;
    const subject = `pagerules/${typeof rule.id === 'string' && /^[0-9a-f]{32}$/.test(rule.id) ? rule.id : 'rule'}`;
    const on = matched.map(shownName).join(', ');
    for (const action of rule.actions ?? []) {
      if (action?.id === 'forwarding_url') {
        findings.push(
          finding(
            'CLOUDFLARE_FOREIGN_RULE',
            subject,
            `a forwarding Page Rule applies to ${on} (D10)`,
          ),
        );
      } else if (action?.id === 'cache_level' && action.value === 'cache_everything') {
        findings.push(
          finding('CLOUDFLARE_CACHE', subject, `a Page Rule caches everything on ${on} (D10)`),
        );
      } else if (action?.id === 'ssl') {
        findings.push(finding('CLOUDFLARE_TLS', subject, `a Page Rule sets TLS on ${on} (D10)`));
      } else if (
        action?.id === 'security_level' &&
        ['high', 'under_attack'].includes(action.value)
      ) {
        findings.push(
          finding(
            'CLOUDFLARE_CHALLENGE',
            subject,
            `a Page Rule raises security_level on ${on} (D10)`,
          ),
        );
      }
    }
  }
  return findings;
}

/** Worker routes on a bound host (D10): a Worker in front of a service is a foreign route. */
export function checkWorkerRoutes(routes, hosts) {
  const findings = [];
  for (const route of routes ?? []) {
    const matched = hosts.filter((host) => patternMatchesHost(route?.pattern, host));
    if (matched.length === 0) continue;
    findings.push(
      finding(
        'CLOUDFLARE_FOREIGN_RULE',
        'workers/routes',
        `a Worker route applies to ${matched.map(shownName).join(', ')} (D10)`,
      ),
    );
  }
  return findings;
}

/**
 * Whether `apply` may replace a phase: refused (`CLOUDFLARE_FOREIGN_RULE`) when it holds a rule this
 * script did not write, other than Cloudflare's own default execute rule (D5).
 */
export function foreignInPhase(phase, rules) {
  const foreign = (rules ?? []).filter((rule) => !isOurRule(rule) && !isProviderDefault(rule));
  return foreign.length === 0
    ? []
    : [
        finding(
          'CLOUDFLARE_FOREIGN_RULE',
          phase,
          `holds ${String(foreign.length)} rule(s) this script did not write; a PUT would replace them, so nothing is written`,
        ),
      ];
}

/** True when every field of `wanted` is in `held` with the same value (Cloudflare may add defaults). */
function holds(held, wanted) {
  if (!isObject(wanted)) return JSON.stringify(held) === JSON.stringify(wanted);
  return isObject(held) && Object.entries(wanted).every(([key, value]) => holds(held[key], value));
}

/**
 * True when our rules in a phase already equal `desired`: the same refs in order, each with the same
 * expression, action and enabled state, and the action parameters `desired` sets (fields Cloudflare
 * adds by default are not drift).
 */
export function samePhaseRules(liveRules, desired) {
  const ours = (liveRules ?? []).filter(isOurRule);
  return (
    ours.length === desired.length &&
    desired.every((rule, index) => {
      const live = ours[index];
      return (
        live.ref === rule.ref &&
        live.expression === rule.expression &&
        live.action === rule.action &&
        (live.enabled !== false) === (rule.enabled !== false) &&
        holds(live.action_parameters, rule.action_parameters)
      );
    })
  );
}

/** The standing findings of a bound environment (D13): reported, never a failure. */
export function standingFindings(baseline, config) {
  const findings = [];
  for (const role of boundHosts(config).keys()) {
    const lock = baselineRole(baseline, role)?.originLock;
    if (!isDecided(lock)) {
      findings.push(
        finding(
          'CLOUDFLARE_ORIGIN_UNLOCKED',
          role,
          `reachable around Cloudflare through Railway's edge until origin lock-down is decided (${String(lock?.unresolved ?? 'OD-SEC-002-07')}); accepted for ${String(config.interimAcceptance?.environment ?? 'no environment')} by ${String(config.interimAcceptance?.decision ?? 'no decision')}`,
        ),
      );
    }
  }
  return findings;
}

// ---------------------------------------------------------------------------------------------
// One zone, several configurations (FIX-DEP-002 D8)
// ---------------------------------------------------------------------------------------------

/**
 * Every configuration of `deploy/cloudflare/` (the top level only; `r2/` is FIX-DEP-005's) as
 * `[{ fileName, config }]`, sorted by file name. Throws, naming the file, when one cannot be read.
 */
export function loadZoneConfigs(root) {
  const dir = join(root, CONFIG_DIR);
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
    .map((entry) => entry.name)
    .sort()
    .map((fileName) => {
      try {
        return { fileName, config: JSON.parse(readFileSync(join(dir, fileName), 'utf8')) };
      } catch {
        throw new Error(`${CONFIG_DIR}/${fileName} cannot be read as JSON`);
      }
    });
}

/** The other configurations on the zone of `config` (`entries` from `loadZoneConfigs`). */
export function zoneSiblings(entries, config, fileName) {
  const zoneId = config?.zone?.id;
  if (typeof zoneId !== 'string') return [];
  return entries.filter(
    (entry) => entry.fileName !== fileName && entry.config?.zone?.id === zoneId,
  );
}

/**
 * The refusals of a run for `config` while `siblings` share its zone (`CLOUDFLARE_ZONE_SHARED`): a
 * sibling breaking its own rules (its records and cache rules are part of this run), one declaring
 * the same environment, `tls` or `dedicatedNonProduction` differing, and a host bound in both.
 * `context` is the edge context the configuration rules take.
 */
export function checkZoneShared(config, siblings, context) {
  const findings = [];
  const fail = (subject, message) =>
    findings.push(finding('CLOUDFLARE_ZONE_SHARED', subject, message));
  const hosts = boundHosts(config);
  for (const { fileName, config: other } of siblings) {
    const own = checkConfig(other, context);
    if (own.length > 0) {
      fail(
        fileName,
        `shares the zone and breaks ${String(own.length)} rule(s) of its own; its records and cache rules are part of every run on this zone (FIX-DEP-002 D8)`,
      );
    }
    if (other?.environment === config.environment) {
      fail(fileName, 'shares the zone and declares the same environment');
    }
    const settings = (value) =>
      JSON.stringify(TLS_SETTINGS.map(([name]) => (isObject(value) ? value[name] : undefined)));
    if (settings(other?.tls) !== settings(config.tls)) {
      fail(fileName, 'shares the zone with different tls settings, which are zone-wide');
    }
    if (other?.zone?.dedicatedNonProduction !== config.zone?.dedicatedNonProduction) {
      fail(fileName, 'shares the zone with a different dedicatedNonProduction');
    }
    for (const [role, host] of boundHosts(other)) {
      if ([...hosts.values()].includes(host)) {
        fail(shownName(host), `is bound here and to ${String(role)} in ${fileName}`);
      }
    }
  }
  return findings;
}

/**
 * The names the sibling configurations hold in the zone: each bound host's routing and support
 * names (`hostNames`) and their declared foreign records. `planDns` keeps them; `checkLiveDns`
 * skips them.
 */
export function siblingNames(siblings, zone) {
  const names = new Set();
  for (const { config } of siblings) {
    for (const host of boundHosts(config).values()) {
      if (inZone(host, zone)) for (const name of hostNames(host, zone)) names.add(name);
    }
    for (const record of Array.isArray(config?.foreignRecords) ? config.foreignRecords : []) {
      if (typeof record?.name === 'string') names.add(canonicalName(record.name));
    }
  }
  return [...names];
}

/**
 * The cache phase of a zone shared by `entries` (`[{ fileName, config }]`, this configuration
 * included): every configuration's bypass rules, files sorted by name and roles in configuration
 * order, so every configuration's run builds the identical list (`samePhaseRules` compares refs in
 * order).
 */
export function zoneCacheRules(baseline, entries) {
  return [...entries]
    .sort((a, b) => (a.fileName < b.fileName ? -1 : a.fileName > b.fileName ? 1 : 0))
    .flatMap((entry) => translateCache(baseline, entry.config));
}
