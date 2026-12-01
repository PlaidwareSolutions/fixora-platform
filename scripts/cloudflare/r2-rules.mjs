/**
 * FIX-DEP-005, decisions D1 to D13 - the one rule set for Fixora's environment-isolated private R2.
 *
 * `deploy/cloudflare/r2/<environment>.json` (the configuration) and the live bucket read by
 * `scripts/cloudflare/r2.mjs verify` are checked by the rules here, so the repository cannot
 * describe one bucket while Cloudflare holds another. The references come from the repository,
 * never from a copy: the CORS origins are derived from the environment's bound web roles in
 * `deploy/cloudflare/<environment>.json` with `webOrigins` of FIX-DEP-004 (D6), and are never
 * written in the R2 file.
 *
 * What the rules enforce: one private bucket per environment, named for it (D2); no token, key or
 * secret in the file, and no field the plan does not name (D3); no public path (D5); one CORS rule
 * for the bound web origins, `PUT` and `GET`, the two signed headers (D6); no lifecycle expiry of any
 * kind, and on the live bucket nothing but Cloudflare's default multipart abort (D7); the default
 * jurisdiction and Standard storage, the location hint information only (D8); and the classification
 * of every answer Cloudflare and R2 give (D4, D13).
 *
 * A finding names a field, an environment, a bucket of this configuration, a method, a header, an
 * origin or a rule reference; it never carries a token, a key, a signed link or another bucket's
 * name. Dependency-free, like every script here.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { parseYamlSubset } from '../manifest-yaml.mjs';
import { contentFindings } from '../secret-patterns.mjs';
import {
  DEPLOYMENT_YAML_PATH,
  ENVIRONMENTS,
  boundHosts,
  configPathOf,
  finding,
  isDomainName,
  publicRolesFrom,
  webOrigins,
} from './rules.mjs';

export const R2_CONFIG_DIR = 'deploy/cloudflare/r2';

/** The R2 configuration of one environment. */
export const r2ConfigPathOf = (environment) => `${R2_CONFIG_DIR}/${environment}.json`;

/**
 * The environments an R2 configuration may target (D1; FIX-DEP-003 D-8 adds `production`: its own
 * account, never a test environment's, and refused by `r2.mjs` while its account or location is unset).
 */
export const R2_ENVIRONMENTS = ENVIRONMENTS;

/** Stable finding codes (D12); a finding never quotes a token, a key, a link or another bucket. */
export const R2_CODES = Object.freeze([
  'R2_ENVIRONMENT',
  'R2_IDS',
  'R2_BUCKET',
  'R2_NOT_ENABLED',
  'R2_SCOPE',
  'R2_PUBLIC',
  'R2_CORS',
  'R2_LIFECYCLE',
  'R2_LOCATION',
  'R2_ISOLATION',
  'R2_PROOF',
]);

/** The CORS rule of D6: the methods and request headers a browser's signed upload and read need. */
export const CORS_METHODS = Object.freeze(['GET', 'PUT']);
export const CORS_HEADERS = Object.freeze(['content-type', 'if-none-match']);

/** D8: the jurisdiction and storage class every bucket here has; the hint is information only. */
export const JURISDICTION = 'default';
export const STORAGE_CLASS = 'Standard';
export const LOCATION_HINTS = Object.freeze(['apac', 'eeur', 'enam', 'oc', 'weur', 'wnam']);

/** Cloudflare's default abort of incomplete multipart uploads (D7): seven days. */
export const MULTIPART_ABORT_SECONDS = 604_800;

/**
 * Cloudflare API v4 error codes the tooling classifies (D4). Codes marked unconfirmed in the plan are
 * checked at the first live run and amended here, never assumed: an answer that matches none of them
 * is never a pass.
 */
export const CF_ERRORS = Object.freeze({
  /** The bucket does not exist. */
  noSuchBucket: 10006,
  /** R2 is not enabled on the account; purchase it through the dashboard (unconfirmed). */
  r2NotEnabled: 10042,
  /** The bucket has no CORS configuration (unconfirmed). */
  noCors: 10059,
});

/** Authentication and permission codes: the token is missing, invalid or lacks the permission. */
export const AUTH_ERROR_CODES = Object.freeze([6003, 6111, 9103, 9106, 9109, 10000]);

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

// ---------------------------------------------------------------------------------------------
// The configuration rules
// ---------------------------------------------------------------------------------------------

const TOP_FIELDS = Object.freeze([
  'requirement',
  'description',
  'environment',
  'account',
  'bucket',
  'cors',
  'lifecycle',
]);
const ACCOUNT_FIELDS = Object.freeze(['id', 'note']);
const BUCKET_FIELDS = Object.freeze(['name', 'locationHint', 'jurisdiction', 'storageClass']);
const CORS_FIELDS = Object.freeze(['methods', 'headers', 'maxAgeSeconds']);
const ACCOUNT_ID = /^[0-9a-f]{32}$/;
const BUCKET_NAME = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;
const CREDENTIAL_FIELD = /key|secret|token|password|credential/i;
const HEX_64 = /[0-9a-f]{64}/i;
const HEX_32 = /[0-9a-f]{32}/i;

/** True when `name` is an R2 bucket name: 3 to 63 lower-case letters, digits or inner hyphens. */
export const isBucketName = (name) => typeof name === 'string' && BUCKET_NAME.test(name);

/** Every field name and string value of the file, with its dotted path. */
function walk(value, path, visit) {
  if (Array.isArray(value)) {
    value.forEach((item, index) => walk(item, `${path}[${String(index)}]`, visit));
    return;
  }
  if (isObject(value)) {
    for (const [key, inner] of Object.entries(value)) {
      const at = path === '' ? key : `${path}.${key}`;
      visit({ kind: 'field', path: at, key });
      walk(inner, at, visit);
    }
    return;
  }
  if (typeof value === 'string') visit({ kind: 'string', path, value });
}

/** D3: no credential-shaped field or value anywhere, and only `account.id` may be 32 hex. */
function checkCredentials(config, fail) {
  walk(config, '', (item) => {
    if (item.kind === 'field') {
      if (CREDENTIAL_FIELD.test(item.key)) {
        fail(
          'R2_IDS',
          item.path,
          'a field named like a key, secret or token is never written here',
        );
      }
      return;
    }
    if (HEX_64.test(item.value)) {
      fail(
        'R2_IDS',
        item.path,
        'holds 64 hexadecimal characters (the shape of an R2 secret access key)',
      );
    } else if (item.path !== 'account.id' && HEX_32.test(item.value)) {
      fail(
        'R2_IDS',
        item.path,
        'holds 32 hexadecimal characters outside account.id (the shape of an R2 access key id)',
      );
    }
    for (const { name } of contentFindings(item.value)) {
      fail('R2_IDS', item.path, `matches the governed secret pattern "${name}"`);
    }
  });
}

function unknownFields(value, allowed, subject, code, fail) {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) fail(code, subject, `${key} is not a field of ${subject} (D3)`);
  }
}

function checkAccount(config, fail) {
  const account = config.account;
  if (!isObject(account)) {
    fail('R2_IDS', 'account', 'account must be an object with id (null until OD-DEP-005-01)');
    return;
  }
  unknownFields(account, ACCOUNT_FIELDS, 'account', 'R2_IDS', fail);
  if (!Object.hasOwn(account, 'id')) {
    fail('R2_IDS', 'account.id', 'is missing (null until OD-DEP-005-01)');
  } else if (
    account.id !== null &&
    (typeof account.id !== 'string' || !ACCOUNT_ID.test(account.id))
  ) {
    fail('R2_IDS', 'account.id', 'is neither null nor 32 lower-case hexadecimal characters');
  }
  if (Object.hasOwn(account, 'note') && typeof account.note !== 'string') {
    fail('R2_IDS', 'account.note', 'must be text');
  }
}

/**
 * The one bucket name an environment may use (D2, amended after review): `fixora-<environment>-private`.
 * Pinning the whole name keeps `apply` from adopting a bucket of another project in a shared account
 * (it would turn that bucket's r2.dev domain off and write Fixora's CORS rule on it).
 */
export const bucketNameOf = (environment) => `fixora-${environment}-private`;

/**
 * D2: exactly `fixora-<environment>-private`; the environment's name as a whole label, no other
 * environment's name, no `prod`.
 */
export function bucketNameFindings(name, environment) {
  const found = [];
  const fail = (message) => found.push(finding('R2_BUCKET', 'bucket.name', message));
  if (!isBucketName(name)) {
    fail(
      'is not an R2 bucket name (3 to 63 lower-case letters, digits or hyphens, starting and ending with a letter or digit)',
    );
    return found;
  }
  if (R2_ENVIRONMENTS.includes(environment) && name !== bucketNameOf(environment)) {
    fail(
      `must be ${bucketNameOf(environment)}: a name outside fixora-<environment>-private could adopt another project's bucket in the shared account (D2)`,
    );
  }
  if (R2_ENVIRONMENTS.includes(environment) && !name.split('-').includes(environment)) {
    fail(`does not carry "${environment}" as a whole hyphen-delimited label (D2)`);
  }
  for (const other of R2_ENVIRONMENTS) {
    if (other !== environment && name.includes(other)) {
      fail(`carries another environment's name ("${other}"); one bucket per environment (D2)`);
    }
  }
  if (environment !== 'production' && name.includes('prod')) {
    fail(
      'carries "prod" or "production"; only Production\'s own bucket does (D1, FIX-DEP-003 D-8)',
    );
  }
  return found;
}

function checkBucket(config, fail) {
  const bucket = config.bucket;
  if (!isObject(bucket)) {
    fail(
      'R2_BUCKET',
      'bucket',
      'bucket must be an object with name, locationHint, jurisdiction and storageClass',
    );
    return;
  }
  unknownFields(bucket, BUCKET_FIELDS, 'bucket', 'R2_IDS', fail);
  for (const item of bucketNameFindings(bucket.name, config.environment)) {
    fail(item.code, item.subject, item.message);
  }
  // FIX-DEP-003 D-8: Production's location is null until the owner decides where it lives (OD-W11-03)
  const unsetInProduction = config.environment === 'production' && bucket.locationHint === null;
  if (!unsetInProduction && !LOCATION_HINTS.includes(bucket.locationHint)) {
    fail('R2_LOCATION', 'bucket.locationHint', `must be one of ${LOCATION_HINTS.join(', ')} (D8)`);
  }
  if (bucket.jurisdiction !== JURISDICTION) {
    fail(
      'R2_LOCATION',
      'bucket.jurisdiction',
      `must be "${JURISDICTION}": a jurisdiction is a permanent data-residency guarantee and the owner's choice (D8)`,
    );
  }
  if (bucket.storageClass !== STORAGE_CLASS) {
    fail('R2_LOCATION', 'bucket.storageClass', `must be "${STORAGE_CLASS}" (D8, OD-DEP-005-02)`);
  }
}

const sameSet = (a, b) => a.length === b.length && a.every((item) => b.includes(item));

function checkCorsDeclaration(config, fail) {
  const cors = config.cors;
  if (!isObject(cors)) {
    fail('R2_CORS', 'cors', 'cors must be an object with methods, headers and maxAgeSeconds');
    return;
  }
  if (Object.hasOwn(cors, 'origins')) {
    fail(
      'R2_CORS',
      'cors.origins',
      'origins are derived from the bound web roles of the zone file, never written (D6)',
    );
  }
  unknownFields(
    Object.fromEntries(Object.entries(cors).filter(([key]) => key !== 'origins')),
    CORS_FIELDS,
    'cors',
    'R2_IDS',
    fail,
  );
  const methods = Array.isArray(cors.methods) ? cors.methods : [];
  for (const method of methods) {
    if (!CORS_METHODS.includes(method)) {
      fail(
        'R2_CORS',
        'cors.methods',
        `${String(method)} is not one of ${CORS_METHODS.join(', ')} (D6)`,
      );
    }
  }
  if (!Array.isArray(cors.methods) || !sameSet([...new Set(methods)], [...CORS_METHODS])) {
    fail('R2_CORS', 'cors.methods', `must be exactly ${CORS_METHODS.join(' and ')} (D6)`);
  }
  const headers = Array.isArray(cors.headers) ? cors.headers : [];
  for (const header of headers) {
    if (!CORS_HEADERS.includes(header)) {
      fail(
        'R2_CORS',
        'cors.headers',
        `${String(header)} is not one of ${CORS_HEADERS.join(', ')} (D6)`,
      );
    }
  }
  if (!Array.isArray(cors.headers) || !sameSet([...new Set(headers)], [...CORS_HEADERS])) {
    fail('R2_CORS', 'cors.headers', `must be exactly ${CORS_HEADERS.join(' and ')} (D6)`);
  }
  if (
    !Number.isSafeInteger(cors.maxAgeSeconds) ||
    cors.maxAgeSeconds < 1 ||
    cors.maxAgeSeconds > 86_400
  ) {
    fail('R2_CORS', 'cors.maxAgeSeconds', 'must be an integer from 1 to 86400');
  }
}

function checkLifecycleDeclaration(config, fail) {
  const lifecycle = config.lifecycle;
  if (!isObject(lifecycle)) {
    fail('R2_LIFECYCLE', 'lifecycle', 'lifecycle must be { "expiry": [] } (D7)');
    return;
  }
  for (const key of Object.keys(lifecycle)) {
    if (key !== 'expiry') {
      fail('R2_LIFECYCLE', 'lifecycle', `${key}: no lifecycle rule of any kind is written (D7)`);
    }
  }
  if (!Array.isArray(lifecycle.expiry)) {
    fail('R2_LIFECYCLE', 'lifecycle.expiry', 'must be exactly [] (D7)');
  } else if (lifecycle.expiry.length > 0) {
    fail(
      'R2_LIFECYCLE',
      'lifecycle.expiry',
      'holds an entry; no owner decision on an object-age rule exists, whatever it cites (D7, FD-14)',
    );
  }
}

/**
 * Every rule of one R2 configuration, with no Cloudflare call. `fileName`, when given, is the
 * basename the configuration was read from; it must be `<environment>.json`.
 */
export function checkR2Config(config, { fileName } = {}) {
  const findings = [];
  const fail = (code, subject, message) => findings.push(finding(code, subject, message));
  if (!isObject(config)) {
    fail('R2_IDS', 'configuration', 'is not a JSON object');
    return findings;
  }
  if (!R2_ENVIRONMENTS.includes(config.environment)) {
    fail('R2_ENVIRONMENT', 'environment', `must be ${R2_ENVIRONMENTS.join(' or ')} (D1)`);
  } else if (fileName !== undefined && fileName !== `${config.environment}.json`) {
    fail('R2_ENVIRONMENT', 'environment', `the file is not named ${config.environment}.json`);
  }
  unknownFields(config, TOP_FIELDS, 'the configuration', 'R2_IDS', fail);
  for (const field of ['requirement', 'description']) {
    if (Object.hasOwn(config, field) && typeof config[field] !== 'string') {
      fail('R2_IDS', field, 'must be text');
    }
  }
  checkCredentials(config, fail);
  checkAccount(config, fail);
  checkBucket(config, fail);
  checkCorsDeclaration(config, fail);
  checkLifecycleDeclaration(config, fail);
  return findings;
}

/**
 * The rules across every environment's file (D2): one environment per file, one bucket name per
 * environment. `entries` is `[{ fileName, config }]`. Findings name the files, never a bucket.
 */
export function checkR2Set(entries) {
  const findings = [];
  const byEnvironment = new Map();
  const byBucket = new Map();
  for (const { fileName, config } of entries) {
    const environment = config?.environment;
    if (typeof environment === 'string') {
      byEnvironment.set(environment, [...(byEnvironment.get(environment) ?? []), fileName]);
    }
    const name = config?.bucket?.name;
    if (typeof name === 'string') byBucket.set(name, [...(byBucket.get(name) ?? []), fileName]);
  }
  for (const [environment, files] of byEnvironment) {
    if (files.length > 1) {
      findings.push(
        finding(
          'R2_ENVIRONMENT',
          files.join(', '),
          `each declares ${environment}; one file per environment`,
        ),
      );
    }
  }
  // FIX-DEP-003 D-8: Production's account is never the account of a test environment
  const production = entries.filter(({ config }) => config?.environment === 'production');
  for (const { fileName, config } of production) {
    const account = config?.account?.id;
    if (typeof account !== 'string') continue;
    const shared = entries
      .filter((entry) => entry.config?.environment !== 'production')
      .filter((entry) => entry.config?.account?.id === account)
      .map((entry) => entry.fileName);
    if (shared.length > 0) {
      findings.push(
        finding(
          'R2_ISOLATION',
          [fileName, ...shared].join(', '),
          'Production shares a Cloudflare account with a test environment; Production has its own (FIX-DEP-003 D-8)',
        ),
      );
    }
  }
  for (const files of byBucket.values()) {
    if (files.length > 1) {
      findings.push(
        finding(
          'R2_BUCKET',
          files.join(', '),
          'declare the same bucket; one bucket per environment (D2)',
        ),
      );
    }
  }
  return findings;
}

// ---------------------------------------------------------------------------------------------
// CORS (D6)
// ---------------------------------------------------------------------------------------------

/**
 * The CORS origins of an environment, derived from its zone file and the Deployment Manifest's
 * public roles: the `https://<host>` of each bound web role. No zone file is no bound role.
 */
export function corsOriginsOf(root, environment, { zoneConfig } = {}) {
  const zonePath = join(root, configPathOf(environment));
  if (zoneConfig === undefined && !existsSync(zonePath)) return { origins: [], zoneFile: false };
  const zone = zoneConfig ?? JSON.parse(readFileSync(zonePath, 'utf8'));
  if (boundHosts(zone).size === 0) return { origins: [], zoneFile: true };
  const yaml = parseYamlSubset(readFileSync(join(root, DEPLOYMENT_YAML_PATH), 'utf8'));
  return { origins: webOrigins(zone, publicRolesFrom(yaml.services)), zoneFile: true };
}

/** An origin a CORS rule may name: `https://` and a lower-case domain name, nothing else. */
export function isAllowedOrigin(origin) {
  if (typeof origin !== 'string' || !origin.startsWith('https://')) return false;
  return isDomainName(origin.slice('https://'.length));
}

/** The derived origins themselves must be https hostnames, never `*` (D6). */
export function checkOrigins(origins) {
  const findings = [];
  for (const origin of origins) {
    if (origin === '*') {
      findings.push(finding('R2_CORS', 'cors.origins', 'a "*" origin is never allowed (D6)'));
    } else if (!isAllowedOrigin(origin)) {
      findings.push(
        finding(
          'R2_CORS',
          'cors.origins',
          'an origin that is not https and a hostname is never allowed (D6)',
        ),
      );
    }
  }
  return findings;
}

/**
 * The CORS rules the bucket must hold (D6): none while no web role is bound, otherwise exactly one,
 * in the shape `PUT /accounts/{id}/r2/buckets/{name}/cors` takes.
 */
export function desiredCors(config, origins) {
  if (origins.length === 0) return [];
  return [
    {
      allowed: {
        origins: [...origins],
        methods: [...config.cors.methods],
        headers: [...config.cors.headers],
      },
      maxAgeSeconds: config.cors.maxAgeSeconds,
    },
  ];
}

const sortedSet = (values, fold) =>
  [...new Set((Array.isArray(values) ? values : []).map((value) => fold(String(value))))].sort();

/** A CORS rule as compared: case-normalised sets, the server-assigned `id` ignored. */
export function normaliseCorsRule(rule) {
  const allowed = isObject(rule?.allowed) ? rule.allowed : {};
  return {
    origins: sortedSet(allowed.origins, (origin) => origin.toLowerCase().replace(/\/$/, '')),
    methods: sortedSet(allowed.methods, (method) => method.toUpperCase()),
    headers: sortedSet(allowed.headers, (header) => header.toLowerCase()),
    exposeHeaders: sortedSet(rule?.exposeHeaders, (header) => header.toLowerCase()),
    maxAgeSeconds: rule?.maxAgeSeconds,
  };
}

const sameRule = (a, b) =>
  JSON.stringify(normaliseCorsRule(a)) === JSON.stringify(normaliseCorsRule(b));

/** True when the live rules are the desired ones, as normalised sets. */
export const sameCors = (live, desired) =>
  live.length === desired.length && desired.every((rule, index) => sameRule(live[index], rule));

/**
 * The live CORS rules against the derived one (D6). `*`, a non-https origin and an origin not bound
 * in the zone file are named; any other difference is one drift finding.
 */
export function checkLiveCors(live, desired, origins, environment) {
  const findings = [];
  const bound = new Set(origins.map((origin) => origin.toLowerCase()));
  for (const rule of live) {
    for (const origin of normaliseCorsRule(rule).origins) {
      if (origin === '*') {
        findings.push(finding('R2_CORS', 'cors', 'a live rule allows the "*" origin (D6)'));
      } else if (!isAllowedOrigin(origin)) {
        findings.push(
          finding(
            'R2_CORS',
            'cors',
            'a live rule allows an origin that is not https and a hostname (D6)',
          ),
        );
      } else if (!bound.has(origin)) {
        findings.push(
          finding(
            'R2_CORS',
            'cors',
            `a live rule allows ${origin}, which deploy/cloudflare/${environment}.json does not bind (D6)`,
          ),
        );
      }
    }
  }
  if (!sameCors(live, desired)) {
    findings.push(
      finding(
        'R2_CORS',
        'cors',
        desired.length === 0
          ? `the bucket holds ${String(live.length)} CORS rule(s) while no web role is bound; none is expected (D6)`
          : 'the live CORS rules differ from the one derived from the bound web roles (D6)',
      ),
    );
  }
  return findings;
}

/**
 * Whether `apply` may replace the live CORS set with the desired one (D4: it never deletes a rule it
 * did not write): the live set is empty, or is one rule with this file's methods, headers and
 * preflight cache (only its origins differ, as when the zone moves).
 */
export function corsReplaceable(live, desired) {
  if (live.length === 0) return desired.length > 0;
  if (live.length !== 1 || desired.length !== 1) return false;
  const a = normaliseCorsRule(live[0]);
  const b = normaliseCorsRule(desired[0]);
  return (
    JSON.stringify([a.methods, a.headers, a.exposeHeaders, a.maxAgeSeconds]) ===
    JSON.stringify([b.methods, b.headers, b.exposeHeaders, b.maxAgeSeconds])
  );
}

// ---------------------------------------------------------------------------------------------
// Lifecycle (D7)
// ---------------------------------------------------------------------------------------------

const emptyList = (value) =>
  value === undefined || value === null || (Array.isArray(value) && value.length === 0);

/**
 * Cloudflare's default rule, by shape: enabled, an empty prefix, only an abort of incomplete
 * multipart uploads after 604800 s, no delete and no storage-class transition. Its `id` is ignored.
 */
export function isMultipartAbortDefault(rule) {
  if (!isObject(rule) || rule.enabled !== true) return false;
  const prefix = rule.conditions?.prefix;
  if (!(prefix === undefined || prefix === '')) return false;
  const known = [
    'id',
    'enabled',
    'conditions',
    'abortMultipartUploadsTransition',
    'deleteObjectsTransition',
    'storageClassTransitions',
  ];
  if (Object.keys(rule).some((key) => !known.includes(key))) return false;
  if (isObject(rule.conditions) && Object.keys(rule.conditions).some((key) => key !== 'prefix'))
    return false;
  if (!(rule.deleteObjectsTransition === undefined || rule.deleteObjectsTransition === null))
    return false;
  if (!emptyList(rule.storageClassTransitions)) return false;
  const condition = rule.abortMultipartUploadsTransition?.condition;
  return condition?.type === 'Age' && condition?.maxAge === MULTIPART_ABORT_SECONDS;
}

/** The live lifecycle rules (D7): none, or the multipart-abort default once; anything else refused. */
export function checkLiveLifecycle(rules) {
  const findings = [];
  let defaults = 0;
  for (const rule of rules) {
    if (isMultipartAbortDefault(rule)) {
      defaults += 1;
      if (defaults === 1) continue;
    }
    findings.push(
      finding(
        'R2_LIFECYCLE',
        'lifecycle',
        'a live rule other than the multipart-abort default (a delete, a storage-class transition, a prefix or another age); no retention value is approved (D7)',
      ),
    );
  }
  return findings;
}

// ---------------------------------------------------------------------------------------------
// Bucket, public paths and Cloudflare answers (D4, D5, D8)
// ---------------------------------------------------------------------------------------------

/**
 * The live bucket against the file (D8): jurisdiction and storage class strictly (`R2_LOCATION`),
 * the location as information only, compared without case.
 */
export function checkLiveBucket(live, config) {
  const findings = [];
  const notes = [];
  const jurisdiction = live?.jurisdiction ?? JURISDICTION;
  if (jurisdiction !== config.bucket.jurisdiction) {
    findings.push(
      finding(
        'R2_LOCATION',
        config.bucket.name,
        `the live jurisdiction is ${String(jurisdiction)}, the file says ${config.bucket.jurisdiction}; a jurisdiction never changes, nothing was written (D8)`,
      ),
    );
  }
  if (live?.storage_class !== config.bucket.storageClass) {
    findings.push(
      finding(
        'R2_LOCATION',
        config.bucket.name,
        `the live storage class is ${String(live?.storage_class)}, the file says ${config.bucket.storageClass} (D8)`,
      ),
    );
  }
  const location = typeof live?.location === 'string' ? live.location : 'unknown';
  notes.push(
    location.toLowerCase() === config.bucket.locationHint
      ? `location ${location}, as hinted (${config.bucket.locationHint}); information only (D8)`
      : `location ${location}, hint ${config.bucket.locationHint}; a hint is best effort, information only (D8)`,
  );
  return { findings, notes };
}

/** D5: the r2.dev managed domain off and no custom domain; R2 has no bucket policy or ACL. */
export function checkPublic(managed, custom) {
  const findings = [];
  if (managed !== undefined && managed?.enabled !== false) {
    findings.push(
      finding('R2_PUBLIC', 'domains/managed', 'the r2.dev managed domain is enabled (D5)'),
    );
  }
  const domains = Array.isArray(custom?.domains) ? custom.domains : [];
  if (custom !== undefined && domains.length > 0) {
    findings.push(
      finding(
        'R2_PUBLIC',
        'domains/custom',
        `${String(domains.length)} custom domain(s) serve the bucket; apply never removes one, the owner does (D5)`,
      ),
    );
  }
  return findings;
}

/**
 * The class of a Cloudflare API v4 answer (D4): `ok`; `no-bucket` (404 with the bucket-not-found
 * code); `no-cors` (404 with the no-CORS code); `not-enabled` (the R2-not-enabled code); `scope` (401
 * or 403 with an authentication or permission code); `other` for anything else, which is never a pass.
 */
export function classifyAnswer(status, json) {
  const codes = (Array.isArray(json?.errors) ? json.errors : [])
    .map((error) => error?.code)
    .filter((code) => Number.isInteger(code));
  if (status >= 200 && status < 300 && json?.success === true) return 'ok';
  if (status >= 400 && status < 500 && codes.includes(CF_ERRORS.r2NotEnabled)) return 'not-enabled';
  if ((status === 401 || status === 403) && codes.some((code) => AUTH_ERROR_CODES.includes(code))) {
    return 'scope';
  }
  if (status === 404 && codes.includes(CF_ERRORS.noSuchBucket)) return 'no-bucket';
  if (status === 404 && codes.includes(CF_ERRORS.noCors)) return 'no-cors';
  return 'other';
}

// ---------------------------------------------------------------------------------------------
// The live proof (D13)
// ---------------------------------------------------------------------------------------------

/** A refusal is any 4xx other than 404 and 412 (D13). */
export const isRefusal = (status) =>
  Number.isInteger(status) && status >= 400 && status < 500 && status !== 404 && status !== 412;

/**
 * A foreign credential's answer on the other environment's bucket (D13): `refused` for a refusal;
 * `authorised` for a 2xx, 404 or 412 (R2 looked for the object, so the request was let in);
 * `inconclusive` for anything else (a 5xx or no answer), never a pass.
 */
export function classifyForeign(status) {
  if (isRefusal(status)) return 'refused';
  if (
    Number.isInteger(status) &&
    ((status >= 200 && status < 300) || status === 404 || status === 412)
  ) {
    return 'authorised';
  }
  return 'inconclusive';
}

/** The margin by which R2's own clock must be past an expired link's expiry (D13). */
export const EXPIRY_MARGIN_MS = 15_000;

/**
 * How long to wait before sending an expired link (D13): until R2's clock, estimated as the local
 * clock plus the skew read from R2's `Date` header, is the margin past the expiry, plus one second
 * because `Date` is truncated to the second.
 */
export function expiryWaitMs({ expiresAtMs, nowMs, skewMs = 0 }) {
  return Math.max(0, expiresAtMs + EXPIRY_MARGIN_MS + 1000 - (nowMs + skewMs));
}

/** True when R2's own `Date` on the expired request shows the margin passed (D13). */
export function expiryShown(dateHeader, expiresAtMs) {
  const server = Date.parse(dateHeader ?? '');
  return Number.isFinite(server) && server >= expiresAtMs + EXPIRY_MARGIN_MS;
}
