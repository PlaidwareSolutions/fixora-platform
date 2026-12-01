/**
 * FIX-DEP-005, decision D12 (AC-03, AC-05): every rule of `r2-rules.mjs` caught by a deliberate
 * violation on a copy of `deploy/cloudflare/r2/<environment>.json` or on an in-memory Cloudflare
 * account; the account guard reading only the configured bucket and classifying each answer; a 401
 * or 403 with an authentication code on every admin read an `R2_SCOPE` finding, never a pass; the
 * plan and apply order of `r2.mjs` (create, CORS, the managed domain off) with no list call, no
 * lifecycle write and no delete; the live proof's positive path, negatives, expired-link wait,
 * preflight and two-way isolation against an in-memory R2 endpoint; and no token, key or signed link
 * in any output. Every Cloudflare and R2 call goes to an in-memory fake behind an injected `fetch`,
 * and the storage functions are a test stand-in (the tests run before the build): the tests never
 * call either. Credentials are random at run time; the token is assembled (`secret-samples.mjs`).
 */
import { createHmac, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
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
import {
  API_BASE,
  R2_CODES,
  UNBOUND_ORIGIN,
  credentialEnv,
  main,
  pathLabel,
  tamperedUrl,
} from './r2.mjs';
import {
  CF_ERRORS,
  MULTIPART_ABORT_SECONDS,
  bucketNameFindings,
  checkLiveBucket,
  checkLiveCors,
  checkLiveLifecycle,
  checkOrigins,
  checkPublic,
  checkR2Config,
  checkR2Set,
  classifyAnswer,
  classifyForeign,
  corsOriginsOf,
  corsReplaceable,
  desiredCors,
  expiryShown,
  expiryWaitMs,
  isMultipartAbortDefault,
  r2ConfigPathOf,
  sameCors,
} from './r2-rules.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const fileText = (environment) => readFileSync(join(repoRoot, r2ConfigPathOf(environment)), 'utf8');
const copyConfig = (environment = 'development') => JSON.parse(fileText(environment));

const TOKEN = SAMPLES['Cloudflare API token'];
const ACCOUNT = copyConfig().account.id;
const DEV_BUCKET = 'fixora-development-private';
const STAGING_BUCKET = 'fixora-staging-private';
const ZONE = 'nawazcoded.me';
const DEV_ORIGINS = Object.freeze([
  `https://${ZONE}`,
  `https://fixora-technician.${ZONE}`,
  `https://fixora-contractor.${ZONE}`,
]);
/** The bound Staging web roles' origins (FIX-DEP-002 D7, applied live). */
const STAGING_ORIGINS = Object.freeze(
  ['homeowner-web', 'technician-web', 'contractor-web'].map(
    (role) => `https://${STAGING_HOSTS[role]}`,
  ),
);
/** A Cloudflare zone configuration of `deploy/cloudflare/`, as committed. */
const zoneFile = (environment) =>
  JSON.parse(readFileSync(join(repoRoot, `deploy/cloudflare/${environment}.json`), 'utf8'));
/** Staging's zone configuration as it was before the binding: no web role bound, no origin. */
const UNBOUND_STAGING_ZONES = Object.freeze({ staging: unboundStagingEdge(zoneFile('staging')) });

/** Runtime credentials of the two environments: random, never in the repository. */
const KEYS = Object.freeze({
  development: Object.freeze({
    accessKey: randomBytes(16).toString('hex'),
    secretKey: randomBytes(32).toString('hex'),
  }),
  staging: Object.freeze({
    accessKey: randomBytes(16).toString('hex'),
    secretKey: randomBytes(32).toString('hex'),
  }),
});
const credentialVars = (environment) => {
  const names = credentialEnv(environment);
  return {
    [names.accessKey]: KEYS[environment].accessKey,
    [names.secretKey]: KEYS[environment].secretKey,
  };
};
const PROVE_ENV = Object.freeze({ ...credentialVars('development'), ...credentialVars('staging') });

/** Every finding code a test has seen; the last test checks that each code was exercised. */
const exercised = new Set();
const codesIn = (output) => {
  for (const match of output.matchAll(/\b(R2_[A-Z_]+)\b/g)) {
    if (R2_CODES.includes(match[1])) exercised.add(match[1]);
  }
};

// ---------------------------------------------------------------------------------------------
// The storage stand-in: the shape of `@fixora/platform-storage` and `@fixora/platform-config`, with
// a test-local HMAC signer that the fake R2 below checks. The real signer is FIX-DATA-004's.
// ---------------------------------------------------------------------------------------------

class FakeSecret {
  #value;
  constructor(value) {
    this.#value = value;
  }
  reveal() {
    return this.#value;
  }
  toString() {
    return '[REDACTED]';
  }
  toJSON() {
    return '[REDACTED]';
  }
}

const byKey = ([a], [b]) => (a < b ? -1 : a > b ? 1 : 0);

function canonical(method, path, params, headers) {
  const query = [...params]
    .filter(([name]) => name !== 'X-Amz-Signature')
    .sort(byKey)
    .map(([name, value]) => `${name}=${value}`)
    .join('&');
  const lines = Object.entries(headers)
    .sort(byKey)
    .map(([name, value]) => `${name}:${value}`);
  return [method, path, query, ...lines].join('\n');
}

function fakePresign(input) {
  const headers = input.headers ?? {};
  const params = new URLSearchParams({
    ...input.query,
    'X-Amz-Credential': input.accessKeyId,
    'X-Amz-Date': String(input.now.getTime()),
    'X-Amz-Expires': String(input.expiresInSeconds),
    'X-Amz-SignedHeaders': Object.keys(headers).sort().join(';'),
  });
  const signature = createHmac('sha256', input.secretAccessKey)
    .update(canonical(input.method, input.path, params, headers))
    .digest('hex');
  params.set('X-Amz-Signature', signature);
  return params.toString();
}

function fakeCreateStore({ settings, fetch, now }) {
  const host = `${settings.accountId}.r2.cloudflarestorage.com`;
  const sign = (method, key, ttl, headers) => {
    const path = `/${settings.bucket}/${key}`;
    const query = fakePresign({
      method,
      host,
      path,
      accessKeyId: settings.accessKeyId.reveal(),
      secretAccessKey: settings.secretAccessKey.reveal(),
      expiresInSeconds: ttl,
      now: now(),
      headers,
    });
    return `https://${host}${path}?${query}`;
  };
  return {
    bucket: settings.bucket,
    signUpload({ key, contentType, contentLength, expiresInSeconds }) {
      const ttl = expiresInSeconds ?? settings.signedUrlTtlSeconds;
      const headers = {
        'content-type': contentType,
        'content-length': String(contentLength),
        'if-none-match': '*',
      };
      const issued = now().getTime();
      return {
        method: 'PUT',
        url: new FakeSecret(sign('PUT', key, ttl, headers)),
        headers,
        expiresAt: new Date(issued + ttl * 1000),
      };
    },
    signRead({ key, expiresInSeconds }) {
      const ttl = expiresInSeconds ?? settings.signedUrlTtlSeconds;
      const issued = now().getTime();
      return {
        method: 'GET',
        url: new FakeSecret(sign('GET', key, ttl, {})),
        expiresAt: new Date(issued + ttl * 1000),
      };
    },
    async inspect(key) {
      const response = await fetch(sign('HEAD', key, 60, {}), { method: 'HEAD' });
      if (response.status === 404) return { exists: false };
      if (response.status !== 200) {
        throw Object.assign(new Error('rejected'), { code: 'PROVIDER_REJECTED' });
      }
      return {
        exists: true,
        sizeBytes: Number(response.headers.get('content-length')),
        contentType: response.headers.get('content-type') ?? undefined,
        etag: response.headers.get('etag') ?? undefined,
      };
    },
  };
}

async function fakeVerifyUpload(store, expected, context) {
  const stored = await store.inspect(expected.key, context);
  if (!stored.exists) return { outcome: 'missing' };
  const fields = [];
  if (stored.sizeBytes !== expected.sizeBytes) fields.push('size_bytes');
  if (stored.contentType !== expected.contentType) fields.push('content_type');
  return fields.length === 0
    ? { outcome: 'verified', etag: stored.etag }
    : { outcome: 'mismatch', fields };
}

const STORAGE = Object.freeze({
  createR2ObjectStore: fakeCreateStore,
  verifyUpload: fakeVerifyUpload,
  presignQuery: fakePresign,
  SecretValue: FakeSecret,
});

// ---------------------------------------------------------------------------------------------
// A fake Cloudflare account (the R2 API v4) and a fake R2 S3 endpoint, sharing one world.
// ---------------------------------------------------------------------------------------------

const DEFAULT_RULE = Object.freeze({
  id: 'Default Multipart Abort Rule',
  enabled: true,
  conditions: { prefix: '' },
  abortMultipartUploadsTransition: {
    condition: { maxAge: MULTIPART_ABORT_SECONDS, type: 'Age' },
  },
});

function bucketState(name, { cors, lifecycle = [structuredClone(DEFAULT_RULE)] } = {}) {
  return {
    name,
    creation_date: '2026-11-01T12:00:00.000Z',
    location: 'ENAM',
    storage_class: 'Standard',
    jurisdiction: 'default',
    cors,
    lifecycle,
    managed: { bucketId: `id-${name}`, domain: `pub-${name}.r2.dev`, enabled: false },
    custom: [],
    objects: new Map(),
  };
}

/** The live rule Cloudflare returns for the derived one: a server id, other case. */
const liveCorsOf = (origins) => [
  {
    id: 'server-assigned-1',
    allowed: {
      origins: origins.map((origin) => origin.toUpperCase().replace('HTTPS', 'https')),
      methods: ['get', 'put'],
      headers: ['Content-Type', 'If-None-Match'],
    },
    exposeHeaders: [],
    maxAgeSeconds: 3600,
  },
];

function freshWorld() {
  return {
    clock: { t: Date.parse('2026-11-01T12:00:00Z') },
    account: ACCOUNT,
    r2Enabled: true,
    buckets: new Map(),
    credentials: new Map([
      [KEYS.development.accessKey, { ...KEYS.development, bucket: DEV_BUCKET }],
      [KEYS.staging.accessKey, { ...KEYS.staging, bucket: STAGING_BUCKET }],
    ]),
  };
}

/**
 * Both buckets as a clean apply of the committed configurations leaves them, each with the CORS
 * rule of its bound web roles; Staging without the default lifecycle rule.
 */
function appliedWorld() {
  const world = freshWorld();
  world.buckets.set(DEV_BUCKET, bucketState(DEV_BUCKET, { cors: liveCorsOf(DEV_ORIGINS) }));
  world.buckets.set(
    STAGING_BUCKET,
    bucketState(STAGING_BUCKET, { lifecycle: [], cors: liveCorsOf(STAGING_ORIGINS) }),
  );
  return world;
}

function fakeNet(world, { api = {}, r2 = {} } = {}) {
  const { forbidden = () => false, failWrite = () => false } = api;
  const requests = [];
  const writes = [];
  const reply = (status, body) => ({ status, json: async () => body });
  const ok = (result) => reply(200, { success: true, errors: [], messages: [], result });
  const error = (status, code) =>
    reply(status, {
      success: false,
      errors: [{ code, message: `error ${String(code)} for ${TOKEN}` }],
      result: null,
    });

  const handleApi = (url, init) => {
    const path = new URL(url).pathname.replace(/^\/client\/v4/, '');
    const method = init.method ?? 'GET';
    const body = init.body === undefined ? undefined : JSON.parse(init.body);
    if (method !== 'GET') writes.push({ method, path, body });
    if (forbidden(method, path)) return error(403, 10000);
    if (method !== 'GET' && failWrite(method, path)) return error(500, 10001);
    const prefix = `/accounts/${world.account}/r2/buckets`;
    if (!path.startsWith(prefix)) return error(404, 7003);
    if (!world.r2Enabled) return error(403, CF_ERRORS.r2NotEnabled);
    if (path === prefix && method === 'POST') {
      const created = bucketState(body.name);
      created.location = body.locationHint.toUpperCase();
      created.storage_class = body.storageClass;
      world.buckets.set(body.name, created);
      return ok({ name: created.name, location: created.location });
    }
    if (path === prefix) return error(405, 10000 + 405);
    const match = /^\/([a-z0-9-]+)(\/.*)?$/.exec(path.slice(prefix.length));
    const bucket = match === null ? undefined : world.buckets.get(match[1]);
    if (bucket === undefined) return error(404, CF_ERRORS.noSuchBucket);
    const rest = match[2] ?? '';
    if (rest === '' && method === 'GET') {
      const { name, creation_date, location, storage_class, jurisdiction } = bucket;
      return ok({ name, creation_date, location, storage_class, jurisdiction });
    }
    if (rest === '/cors') {
      if (method === 'PUT') {
        bucket.cors = body.rules.map((rule, index) => ({
          id: `server-${String(index)}`,
          ...structuredClone(rule),
        }));
        return ok({});
      }
      if (method === 'GET') {
        return bucket.cors === undefined || bucket.cors.length === 0
          ? error(404, CF_ERRORS.noCors)
          : ok({ rules: structuredClone(bucket.cors) });
      }
    }
    if (rest === '/lifecycle' && method === 'GET') {
      return ok({ rules: structuredClone(bucket.lifecycle) });
    }
    if (rest === '/domains/managed') {
      if (method === 'PUT') bucket.managed.enabled = body.enabled;
      return ok(structuredClone(bucket.managed));
    }
    if (rest === '/domains/custom' && method === 'GET') {
      return ok({ domains: structuredClone(bucket.custom) });
    }
    return error(405, 10000 + 405);
  };

  const {
    publicRead = false,
    ignoreSignature = false,
    leaky = false,
    listStatus = 403,
    skewMs = 0,
    noDate = false,
    foreignStatus,
    corsDelayMs = 0,
    putStatus,
  } = r2;
  const appliedAt = world.clock.t;
  const handleR2 = (url, init) => {
    const parsed = new URL(url);
    const method = init.method ?? 'GET';
    const serverNow = world.clock.t + skewMs;
    const base = noDate ? {} : { date: new Date(serverNow).toUTCString() };
    const headersIn = Object.fromEntries(
      Object.entries(init.headers ?? {}).map(([name, value]) => [name.toLowerCase(), value]),
    );
    const respond = (status, body = null, extra = {}) =>
      new Response(method === 'HEAD' ? null : body, {
        status,
        headers: { ...base, ...extra },
      });
    const segments = parsed.pathname.split('/').slice(1);
    const bucketName = segments[0];
    const key = segments.slice(1).join('/');
    const bucket = world.buckets.get(bucketName);
    if (method === 'OPTIONS') {
      const origin = headersIn.origin;
      const asked = headersIn['access-control-request-method'];
      const live = world.clock.t - appliedAt >= corsDelayMs;
      const allowed =
        live &&
        (bucket?.cors ?? []).some(
          (rule) =>
            rule.allowed.origins.map((item) => item.toLowerCase()).includes(origin) &&
            rule.allowed.methods.map((item) => item.toUpperCase()).includes(asked),
        );
      return respond(
        allowed ? 200 : 403,
        null,
        allowed ? { 'access-control-allow-origin': origin } : {},
      );
    }
    const params = parsed.searchParams;
    const accessKey = params.get('X-Amz-Credential');
    const object = bucket?.objects.get(key);
    if (accessKey === null) {
      if (publicRead && method === 'GET' && object !== undefined) return respond(200, object.body);
      return respond(403, '<Error><Code>AccessDenied</Code></Error>');
    }
    const credential = world.credentials.get(accessKey.split('/')[0]);
    if (credential === undefined) return respond(403);
    if (!ignoreSignature) {
      const signedNames = (params.get('X-Amz-SignedHeaders') ?? '').split(';').filter(Boolean);
      const headers = Object.fromEntries(
        signedNames.map((name) => [
          name,
          name === 'content-length' ? String(init.body?.length ?? 0) : headersIn[name],
        ]),
      );
      const expected = createHmac('sha256', credential.secretKey)
        .update(canonical(method, parsed.pathname, params, headers))
        .digest('hex');
      if (expected !== params.get('X-Amz-Signature')) return respond(403);
      const expiry = Number(params.get('X-Amz-Date')) + Number(params.get('X-Amz-Expires')) * 1000;
      if (serverNow > expiry) return respond(403);
    }
    if (parsed.pathname === '/') {
      if (listStatus !== 200) return respond(listStatus);
      const names = [...world.buckets.keys()].map((name) => `<Name>${name}</Name>`).join('');
      return respond(200, `<ListAllMyBucketsResult>${names}</ListAllMyBucketsResult>`);
    }
    if (params.has('cors')) return respond(403);
    if (credential.bucket !== bucketName) {
      if (foreignStatus !== undefined) return respond(foreignStatus);
      if (!leaky) return respond(403);
    }
    if (bucket === undefined) return respond(404);
    if (method === 'PUT') {
      if (putStatus !== undefined) return respond(putStatus);
      if (headersIn['if-none-match'] === '*' && object !== undefined) return respond(412);
      bucket.objects.set(key, { body: Buffer.from(init.body), type: headersIn['content-type'] });
      return respond(200, null, { etag: '"etag-1"' });
    }
    if (object === undefined) return respond(404);
    return respond(200, object.body, {
      'content-type': object.type,
      'content-length': String(object.body.length),
      etag: '"etag-1"',
    });
  };

  const fetch = async (url, init = {}) => {
    requests.push({ url, init });
    if (url.startsWith(API_BASE)) return handleApi(url, init);
    if (new URL(url).host.endsWith('.r2.cloudflarestorage.com')) return handleR2(url, init);
    throw new Error(`unexpected host in ${url}`);
  };
  return { fetch, requests, writes };
}

let uuids = 0;
const nextUuid = () => {
  uuids += 1;
  return `00000000-0000-4000-8000-${String(uuids).padStart(12, '0')}`;
};

/** Runs `r2.mjs` against the fakes; collects every output line. */
async function run(
  argv,
  {
    world = freshWorld(),
    env = { CLOUDFLARE_R2_API_TOKEN: TOKEN },
    configs,
    zoneConfigs,
    storage = STORAGE,
    api,
    r2,
    root = repoRoot,
    net = fakeNet(world, { api, r2 }),
  } = {},
) {
  const lines = [];
  const code = await main(argv, {
    fetch: net.fetch,
    env,
    out: (line) => lines.push(line),
    root,
    configs,
    zoneConfigs,
    storage,
    now: () => new Date(world.clock.t),
    sleep: async (ms) => {
      world.clock.t += ms;
    },
    uuid: nextUuid,
  });
  const output = lines.join('\n');
  codesIn(output);
  return { code, lines, output, net, world };
}

/** No value that must stay private appears in the output. */
function assertNoValues(output) {
  assert.equal(output.includes(TOKEN), false, 'the token');
  for (const { accessKey, secretKey } of Object.values(KEYS)) {
    assert.equal(output.includes(accessKey), false, 'an access key id');
    assert.equal(output.includes(secretKey), false, 'a secret access key');
  }
  assert.doesNotMatch(output, /X-Amz-|cloudflarestorage\.com/, 'a signed link');
  for (const line of output.split('\n')) assert.deepEqual(contentFindings(line), [], line);
}

const codesOf = (findings) => findings.map((item) => `${item.code} ${item.subject}`);
const ruleCodes = (config, options) => {
  const found = checkR2Config(config, options);
  for (const item of found) exercised.add(item.code);
  return found.map((item) => item.code);
};
const mutate = (change, environment = 'development') => {
  const config = copyConfig(environment);
  change(config);
  return config;
};

// ---------------------------------------------------------------------------------------------
// The configuration files
// ---------------------------------------------------------------------------------------------

describe('deploy/cloudflare/r2', () => {
  test('development.json and staging.json satisfy every rule, alone and together', () => {
    assert.deepEqual(checkR2Config(copyConfig(), { fileName: 'development.json' }), []);
    assert.deepEqual(checkR2Config(copyConfig('staging'), { fileName: 'staging.json' }), []);
    assert.deepEqual(
      checkR2Set([
        { fileName: 'development.json', config: copyConfig() },
        { fileName: 'staging.json', config: copyConfig('staging') },
      ]),
      [],
    );
  });

  test('every file of deploy/cloudflare/r2 passes every rule under its own name; only the three exist', () => {
    const dir = join(repoRoot, 'deploy/cloudflare/r2');
    const names = readdirSync(dir)
      .filter((name) => name.endsWith('.json'))
      .sort();
    assert.deepEqual(names, ['development.json', 'production.json', 'staging.json']);
    for (const name of names) {
      const config = JSON.parse(readFileSync(join(dir, name), 'utf8'));
      assert.deepEqual(checkR2Config(config, { fileName: name }), [], name);
    }
  });

  test("records the owner's answers: the account, one bucket per environment, enam, default, Standard, no expiry", () => {
    for (const [environment, name] of [
      ['development', DEV_BUCKET],
      ['staging', STAGING_BUCKET],
    ]) {
      const config = copyConfig(environment);
      assert.equal(config.environment, environment);
      assert.equal(config.account.id, 'db356ac44b40bc2b194b6838d03eb84b');
      assert.deepEqual(config.bucket, {
        name,
        locationHint: 'enam',
        jurisdiction: 'default',
        storageClass: 'Standard',
      });
      assert.deepEqual(config.cors, {
        methods: ['PUT', 'GET'],
        headers: ['content-type', 'if-none-match'],
        maxAgeSeconds: 3600,
      });
      assert.deepEqual(config.lifecycle, { expiry: [] });
    }
  });

  test('passes with account.id null too (OD-DEP-005-01 unanswered is an accepted state)', () => {
    assert.deepEqual(checkR2Config(mutate((config) => (config.account.id = null))), []);
  });

  test('holds no token, key or secret-shaped string, and no field named like one', () => {
    for (const environment of ['development', 'staging']) {
      for (const line of fileText(environment).split('\n')) {
        assert.deepEqual(contentFindings(line), [], line);
      }
      const keys = [];
      const walk = (value) => {
        if (value === null || typeof value !== 'object') return;
        for (const [key, inner] of Object.entries(value)) {
          keys.push(key);
          walk(inner);
        }
      };
      walk(copyConfig(environment));
      for (const key of keys) assert.doesNotMatch(key, /token|secret|key/i, key);
      assert.doesNotMatch(fileText(environment), /[0-9a-f]{64}/i);
    }
  });

  test('CORS origins come from the bound web roles: three in Development, three in Staging, none unbound', () => {
    assert.deepEqual(corsOriginsOf(repoRoot, 'development'), {
      origins: [...DEV_ORIGINS],
      zoneFile: true,
    });
    // The committed deploy/cloudflare/staging.json binds its three web roles (applied live).
    assert.deepEqual(corsOriginsOf(repoRoot, 'staging'), {
      origins: [...STAGING_ORIGINS],
      zoneFile: true,
    });
    // It is exactly the approved binding of the unbound file, which gives no origin.
    assert.deepEqual(
      corsOriginsOf(repoRoot, 'staging', {
        zoneConfig: boundStagingEdge(UNBOUND_STAGING_ZONES.staging, zoneFile('development')),
      }),
      { origins: [...STAGING_ORIGINS], zoneFile: true },
    );
    assert.deepEqual(
      corsOriginsOf(repoRoot, 'staging', { zoneConfig: UNBOUND_STAGING_ZONES.staging }),
      { origins: [], zoneFile: true },
    );
    assert.deepEqual(desiredCors(copyConfig('staging'), []), []);
    assert.deepEqual(desiredCors(copyConfig('staging'), STAGING_ORIGINS)[0].allowed.origins, [
      ...STAGING_ORIGINS,
    ]);
    const rule = desiredCors(copyConfig(), DEV_ORIGINS)[0];
    assert.deepEqual(rule.allowed.origins, [...DEV_ORIGINS]);
    assert.deepEqual(rule.allowed.methods, ['PUT', 'GET']);
    assert.equal(Object.hasOwn(rule, 'exposeHeaders'), false);
  });
});

// ---------------------------------------------------------------------------------------------
// The configuration rules, each by a deliberate violation (AC-03)
// ---------------------------------------------------------------------------------------------

describe('the configuration rules (AC-03)', () => {
  const violations = [
    ['an unknown environment', (config) => (config.environment = 'prod'), 'R2_ENVIRONMENT'],
    [
      "Production with a test environment's bucket",
      (config) => (config.environment = 'production'),
      'R2_BUCKET',
    ],
    ['an unknown environment', (config) => (config.environment = 'qa'), 'R2_ENVIRONMENT'],
    [
      'an account id in upper case',
      (config) => (config.account.id = ACCOUNT.toUpperCase()),
      'R2_IDS',
    ],
    ['an account id too short', (config) => (config.account.id = ACCOUNT.slice(1)), 'R2_IDS'],
    ['a field named like a key', (config) => (config.bucket.accessKeyId = 'x'), 'R2_IDS'],
    ['a field named like a token', (config) => (config.token = 'x'), 'R2_IDS'],
    ['a field named like a secret', (config) => (config.account.secret = 'x'), 'R2_IDS'],
    [
      'a 64-hex value (a secret access key)',
      (config) => (config.account.note = randomBytes(32).toString('hex')),
      'R2_IDS',
    ],
    [
      'a 32-hex run outside account.id (an access key in the note)',
      (config) => (config.account.note = `key ${randomBytes(16).toString('hex')}`),
      'R2_IDS',
    ],
    ['a governed secret pattern', (config) => (config.description = `token ${TOKEN}`), 'R2_IDS'],
    ['an unknown top-level field', (config) => (config.endpoint = 'x'), 'R2_IDS'],
    ['an unknown account field', (config) => (config.account.plan = 'free'), 'R2_IDS'],
    ['no account', (config) => Reflect.deleteProperty(config, 'account'), 'R2_IDS'],
    [
      'a bucket name in upper case',
      (config) => (config.bucket.name = 'Fixora-development-private'),
      'R2_BUCKET',
    ],
    ['a bucket name too short', (config) => (config.bucket.name = 'fx'), 'R2_BUCKET'],
    [
      'a bucket name ending in a hyphen',
      (config) => (config.bucket.name = 'fixora-development-'),
      'R2_BUCKET',
    ],
    ['no environment label', (config) => (config.bucket.name = 'fixora-private'), 'R2_BUCKET'],
    [
      'the environment not a whole label',
      (config) => (config.bucket.name = 'fixora-developmentprivate'),
      'R2_BUCKET',
    ],
    [
      "another environment's name",
      (config) => (config.bucket.name = 'fixora-development-staging'),
      'R2_BUCKET',
    ],
    ['prod in the name', (config) => (config.bucket.name = 'fixora-development-prod'), 'R2_BUCKET'],
    [
      "another project's bucket that carries the label",
      (config) => (config.bucket.name = 'plaidware-development'),
      'R2_BUCKET',
    ],
    ['a near-miss prefix', (config) => (config.bucket.name = 'fixorata-development'), 'R2_BUCKET'],
    ['no -private suffix', (config) => (config.bucket.name = 'fixora-development'), 'R2_BUCKET'],
    [
      'an extra label',
      (config) => (config.bucket.name = 'fixora-development-media-private'),
      'R2_BUCKET',
    ],
    ['an origin written in the file', (config) => (config.cors.origins = ['*']), 'R2_CORS'],
    ['a DELETE method', (config) => config.cors.methods.push('DELETE'), 'R2_CORS'],
    ['GET missing', (config) => (config.cors.methods = ['PUT']), 'R2_CORS'],
    ['a header outside the two', (config) => config.cors.headers.push('x-custom'), 'R2_CORS'],
    ['if-none-match missing', (config) => (config.cors.headers = ['content-type']), 'R2_CORS'],
    ['no preflight cache value', (config) => (config.cors.maxAgeSeconds = 0), 'R2_CORS'],
    ['exposed headers', (config) => (config.cors.exposeHeaders = ['etag']), 'R2_IDS'],
    [
      'an expiry entry citing FD-14',
      (config) =>
        config.lifecycle.expiry.push({ prefix: 'diagnosis/', days: 365, decision: 'FD-14' }),
      'R2_LIFECYCLE',
    ],
    ['an expiry that is not a list', (config) => (config.lifecycle.expiry = {}), 'R2_LIFECYCLE'],
    ['a storage-class transition', (config) => (config.lifecycle.transitions = []), 'R2_LIFECYCLE'],
    ['a jurisdiction', (config) => (config.bucket.jurisdiction = 'eu'), 'R2_LOCATION'],
    [
      'Infrequent Access',
      (config) => (config.bucket.storageClass = 'InfrequentAccess'),
      'R2_LOCATION',
    ],
    ['an unknown location hint', (config) => (config.bucket.locationHint = 'mars'), 'R2_LOCATION'],
  ];

  for (const [name, change, code] of violations) {
    test(`${name} is ${code}`, () => {
      assert.ok(ruleCodes(mutate(change)).includes(code), name);
    });
  }

  test('a file whose name differs from its environment is R2_ENVIRONMENT', () => {
    assert.deepEqual(ruleCodes(copyConfig(), { fileName: 'staging.json' }), ['R2_ENVIRONMENT']);
  });

  test('one bucket in two files, or one environment in two files, is refused', () => {
    const staging = copyConfig('staging');
    staging.bucket.name = DEV_BUCKET;
    const same = checkR2Set([
      { fileName: 'development.json', config: copyConfig() },
      { fileName: 'staging.json', config: staging },
    ]);
    assert.deepEqual(codesOf(same), ['R2_BUCKET development.json, staging.json']);
    assert.equal(JSON.stringify(same).includes(DEV_BUCKET), false, 'never names the bucket');
    const twice = checkR2Set([
      { fileName: 'development.json', config: copyConfig() },
      {
        fileName: 'dev-copy.json',
        config: mutate((c) => (c.bucket.name = 'fixora-development-two')),
      },
    ]);
    assert.deepEqual(codesOf(twice), ['R2_ENVIRONMENT development.json, dev-copy.json']);
    for (const item of [...same, ...twice]) exercised.add(item.code);
  });

  test("bucket names: each environment's label, never another's", () => {
    assert.deepEqual(bucketNameFindings(DEV_BUCKET, 'development'), []);
    assert.deepEqual(bucketNameFindings(STAGING_BUCKET, 'staging'), []);
    assert.equal(bucketNameFindings(STAGING_BUCKET, 'development').length, 3);
    assert.equal(bucketNameFindings('fixora-production-private', 'development').length, 4);
    // FIX-DEP-003 D-8: Production's own bucket carries its name; no test environment's does
    assert.deepEqual(bucketNameFindings('fixora-production-private', 'production'), []);
    assert.equal(bucketNameFindings(DEV_BUCKET, 'production').length, 3);
    assert.deepEqual(codesOf(bucketNameFindings('fixora-prod-private', 'production')), [
      'R2_BUCKET bucket.name',
      'R2_BUCKET bucket.name',
    ]);
    assert.deepEqual(codesOf(bucketNameFindings('plaidware-development', 'development')), [
      'R2_BUCKET bucket.name',
    ]);
  });

  test('a bucket outside fixora-<environment>-private is never adopted: apply calls nothing', async () => {
    for (const name of ['plaidware-development', 'fixorata-development']) {
      const world = freshWorld();
      world.buckets.set(name, bucketState(name));
      world.buckets.get(name).managed.enabled = true;
      const result = await run(['apply'], {
        world,
        configs: { development: mutate((config) => (config.bucket.name = name)) },
      });
      assert.equal(result.code, 1, name);
      assert.match(
        result.output,
        /FAIL R2_BUCKET bucket\.name: must be fixora-development-private/,
      );
      assert.equal(result.net.requests.length, 0, name);
      assert.equal(world.buckets.get(name).managed.enabled, true, 'the r2.dev domain is untouched');
      assert.equal(world.buckets.get(name).cors, undefined, 'no CORS rule is written');
    }
  });

  test('every file of r2/ is checked, not only the target: a broken sibling stops the run', async () => {
    const production = copyConfig();
    production.environment = 'production';
    production.bucket.name = 'fixora-production-private';
    production.account.note = randomBytes(32).toString('hex');
    const cases = [
      [
        {
          staging: mutate((config) => {
            config.apiToken = 'x';
            config.lifecycle.expiry.push({ days: 1 });
          }, 'staging'),
        },
        [
          /FAIL R2_IDS deploy\/cloudflare\/r2\/staging\.json apiToken: a field named like a key/,
          /FAIL R2_LIFECYCLE deploy\/cloudflare\/r2\/staging\.json lifecycle\.expiry: holds an entry/,
        ],
      ],
      [
        { production },
        [
          // FIX-DEP-003 D-8: Production in the test environments' account
          /FAIL R2_ISOLATION .*production\.json.*: Production shares a Cloudflare account/,
          /FAIL R2_IDS deploy\/cloudflare\/r2\/production\.json account\.note: holds 64 hexadecimal/,
        ],
      ],
    ];
    for (const [configs, expected] of cases) {
      for (const mode of ['plan', 'apply', 'verify']) {
        const result = await run([mode], { world: appliedWorld(), configs });
        assert.equal(result.code, 1, `${mode}: ${result.output}`);
        for (const pattern of expected) assert.match(result.output, pattern);
        assert.match(result.output, /nothing was called/);
        assert.equal(result.net.requests.length, 0, mode);
        assert.equal(result.output.includes(production.account.note), false);
      }
    }
  });

  test('a derived origin that is "*" or not https is R2_CORS', () => {
    assert.deepEqual(codesOf(checkOrigins(['*'])), ['R2_CORS cors.origins']);
    assert.deepEqual(codesOf(checkOrigins([`http://${ZONE}`])), ['R2_CORS cors.origins']);
    assert.deepEqual(checkOrigins([...DEV_ORIGINS]), []);
  });

  test('a configuration that breaks a rule calls nothing', async () => {
    const result = await run(['plan'], {
      configs: { development: mutate((config) => config.lifecycle.expiry.push({ days: 30 })) },
    });
    assert.equal(result.code, 1);
    assert.match(result.output, /FAIL R2_LIFECYCLE lifecycle\.expiry/);
    assert.match(result.output, /nothing was called/);
    assert.equal(result.net.requests.length, 0);
  });

  test('a production file is refused before any call', async () => {
    const result = await run(['verify'], {
      configs: { development: mutate((config) => (config.environment = 'production')) },
    });
    assert.equal(result.code, 1);
    assert.match(result.output, /R2_ENVIRONMENT/);
    assert.equal(result.net.requests.length, 0);
  });

  // FIX-DEP-003 D-8 (AC-1, AC-2): Production's own file passes the rules and is refused while its
  // account or location is unset; once set, it may never be a test environment's account
  test('the Production file: refused while its account is null, then while its location is null', async () => {
    for (const mode of ['plan', 'apply', 'verify']) {
      const unset = await run([mode, '--environment', 'production']);
      assert.equal(unset.code, 2, unset.output);
      assert.match(unset.output, /R2_IDS account: no account is configured in production\.json/);
      assert.equal(unset.net.requests.length, 0);
    }
    const production = JSON.parse(
      readFileSync(join(repoRoot, 'deploy/cloudflare/r2/production.json'), 'utf8'),
    );
    production.account.id = 'f'.repeat(32);
    const located = await run(['plan', '--environment', 'production'], {
      configs: { production },
    });
    assert.equal(located.code, 2, located.output);
    assert.match(
      located.output,
      /R2_LOCATION bucket\.locationHint: the Production location is not set/,
    );
    assert.equal(located.net.requests.length, 0);
    const shared = structuredClone(production);
    shared.account.id = copyConfig().account.id;
    shared.bucket.locationHint = 'enam';
    const isolated = await run(['plan', '--environment', 'production'], {
      configs: { production: shared },
    });
    assert.equal(isolated.code, 1, isolated.output);
    assert.match(isolated.output, /R2_ISOLATION/);
    assert.equal(isolated.net.requests.length, 0);
  });
});

// ---------------------------------------------------------------------------------------------
// The guards (D4, D9)
// ---------------------------------------------------------------------------------------------

describe('the guards', () => {
  test('no account configured: exit 2 and no call', async () => {
    const result = await run(['plan'], {
      configs: { development: mutate((config) => (config.account.id = null)) },
    });
    assert.equal(result.code, 2);
    assert.match(result.output, /REFUSED R2_IDS account: no account is configured.*OD-DEP-005-01/);
    assert.equal(result.net.requests.length, 0);
  });

  test("no token: exit 2 and no call; the zone token's variable is never read", async () => {
    for (const env of [{}, { CLOUDFLARE_API_TOKEN: TOKEN }, { CLOUDFLARE_R2_API_TOKEN: ' ' }]) {
      const result = await run(['verify'], { env });
      assert.equal(result.code, 2);
      assert.match(result.output, /CLOUDFLARE_R2_API_TOKEN is not set/);
      assert.equal(result.net.requests.length, 0);
    }
  });

  test('classification of an answer by status and errors[].code', () => {
    const json = (code) => ({ success: false, errors: [{ code }] });
    assert.equal(classifyAnswer(200, { success: true, result: {} }), 'ok');
    assert.equal(classifyAnswer(200, { success: false }), 'other');
    assert.equal(classifyAnswer(404, json(CF_ERRORS.noSuchBucket)), 'no-bucket');
    assert.equal(classifyAnswer(404, json(CF_ERRORS.noCors)), 'no-cors');
    assert.equal(classifyAnswer(403, json(CF_ERRORS.r2NotEnabled)), 'not-enabled');
    assert.equal(classifyAnswer(403, json(10000)), 'scope');
    assert.equal(classifyAnswer(401, json(9109)), 'scope');
    assert.equal(classifyAnswer(403, json(1)), 'other', 'a 403 without an auth code');
    assert.equal(classifyAnswer(404, json(7003)), 'other', 'an unknown account');
    assert.equal(classifyAnswer(404, undefined), 'other');
    assert.equal(classifyAnswer(500, json(10000)), 'other');
  });

  test('R2 not enabled on the account: R2_NOT_ENABLED, exit 2, never R2_SCOPE, nothing written', async () => {
    const world = freshWorld();
    world.r2Enabled = false;
    for (const mode of ['plan', 'apply', 'verify']) {
      const result = await run([mode], { world });
      assert.equal(result.code, 2, mode);
      assert.match(result.output, /REFUSED R2_NOT_ENABLED account: .*OD-DEP-005-02/);
      assert.doesNotMatch(result.output, /R2_SCOPE/);
      assert.equal(result.net.writes.length, 0);
      assert.equal(result.net.requests.length, 1);
    }
  });

  test('a 403 with an authentication code on the guard is R2_SCOPE, exit 2', async () => {
    const result = await run(['apply'], {
      world: appliedWorld(),
      api: { forbidden: () => true },
    });
    assert.equal(result.code, 2);
    assert.match(
      result.output,
      /REFUSED R2_SCOPE fixora-development-private: the token cannot read the bucket \(403\)/,
    );
    assert.equal(result.net.writes.length, 0);
    assertNoValues(result.output);
  });

  test('an answer the guard cannot classify exits 2, never a pass', async () => {
    const world = freshWorld();
    world.account = 'f'.repeat(32);
    const result = await run(['verify'], { world });
    assert.equal(result.code, 2);
    assert.match(
      result.output,
      /REFUSED GET accounts\/\{account\}\/r2\/buckets\/fixora-development-private answered 404; nothing was run/,
    );
  });

  test('a 403 with an authentication code on each admin read is R2_SCOPE, never a pass', async () => {
    for (const part of ['cors', 'lifecycle', 'domains/managed', 'domains/custom']) {
      const result = await run(['verify'], {
        world: appliedWorld(),
        api: { forbidden: (method, path) => method === 'GET' && path.endsWith(`/${part}`) },
      });
      assert.equal(result.code, 1, part);
      assert.match(result.output, new RegExp(`FAIL R2_SCOPE ${part}: the token cannot read it`));
      assert.doesNotMatch(result.output, /verify: pass/);
    }
  });

  test('the guard reads only the configured bucket: no list call, no other bucket', async () => {
    const world = appliedWorld();
    for (const mode of ['plan', 'apply', 'verify']) {
      const result = await run([mode], { world });
      for (const { url } of result.net.requests) {
        const path = new URL(url).pathname.replace(/^\/client\/v4/, '');
        assert.ok(path.startsWith(`/accounts/${ACCOUNT}/r2/buckets/${DEV_BUCKET}`), path);
        assert.equal(url.includes('?'), false, 'no query, no cursor');
      }
      assert.equal(result.output.includes(STAGING_BUCKET), false, "never another bucket's name");
    }
  });

  test('the token goes only in the Authorization header, never in a URL or body', async () => {
    const result = await run(['apply']);
    assert.equal(result.code, 0, result.output);
    for (const { url, init } of result.net.requests) {
      assert.equal(url.includes(TOKEN), false);
      assert.equal(String(init.body ?? '').includes(TOKEN), false);
      assert.equal(init.headers.Authorization, `Bearer ${TOKEN}`);
      assert.equal(init.redirect, 'error');
    }
  });

  test('path labels replace the account', () => {
    assert.equal(
      pathLabel(`/accounts/${ACCOUNT}/r2/buckets/${DEV_BUCKET}/cors?x=1`),
      `accounts/{account}/r2/buckets/${DEV_BUCKET}/cors`,
    );
  });
});

// ---------------------------------------------------------------------------------------------
// plan and apply (D4, D6, D7)
// ---------------------------------------------------------------------------------------------

describe('plan and apply', () => {
  test('plan on an absent bucket lists the creation and the CORS rule, and only reads', async () => {
    const result = await run(['plan']);
    assert.equal(result.code, 0, result.output);
    const plans = result.lines.filter((line) => line.includes(' PLAN '));
    assert.equal(plans.length, 2);
    assert.match(
      plans[0],
      /PLAN POST accounts\/\{account\}\/r2\/buckets name fixora-development-private, locationHint enam, storageClass Standard, default jurisdiction/,
    );
    assert.match(
      plans[1],
      /PLAN PUT .*\/cors 1 rule: origins https:\/\/nawazcoded\.me https:\/\/fixora-technician\.nawazcoded\.me https:\/\/fixora-contractor\.nawazcoded\.me; methods PUT GET; headers content-type if-none-match; maxAgeSeconds 3600/,
    );
    assert.equal(result.net.writes.length, 0);
  });

  test('apply creates the bucket, reads it back, writes CORS; then verify passes and plan is empty', async () => {
    const world = freshWorld();
    const result = await run(['apply'], { world });
    assert.equal(result.code, 0, result.output);
    assert.deepEqual(
      result.net.requests.map(
        ({ url, init }) =>
          `${init.method} ${pathLabel(new URL(url).pathname.replace(/^\/client\/v4/, ''))}`,
      ),
      [
        `GET accounts/{account}/r2/buckets/${DEV_BUCKET}`,
        'POST accounts/{account}/r2/buckets',
        `GET accounts/{account}/r2/buckets/${DEV_BUCKET}`,
        `GET accounts/{account}/r2/buckets/${DEV_BUCKET}/cors`,
        `GET accounts/{account}/r2/buckets/${DEV_BUCKET}/lifecycle`,
        `GET accounts/{account}/r2/buckets/${DEV_BUCKET}/domains/managed`,
        `GET accounts/{account}/r2/buckets/${DEV_BUCKET}/domains/custom`,
        `PUT accounts/{account}/r2/buckets/${DEV_BUCKET}/cors`,
      ],
    );
    assert.deepEqual(result.net.writes[0].body, {
      name: DEV_BUCKET,
      locationHint: 'enam',
      storageClass: 'Standard',
    });
    assert.equal(
      result.net.requests[1].init.headers['cf-r2-jurisdiction'],
      undefined,
      'the default jurisdiction sends no header',
    );
    assert.deepEqual(result.net.writes[1].body, { rules: desiredCors(copyConfig(), DEV_ORIGINS) });
    const verify = await run(['verify'], { world });
    assert.equal(verify.code, 0, verify.output);
    assert.match(verify.output, /verify: pass/);
    assert.match(verify.output, /NOTE location ENAM, as hinted \(enam\)/);
    assert.match(
      verify.output,
      /LIMIT verify proves the absence of public paths, not the absence of other credentials/,
    );
    const plan = await run(['plan'], { world });
    assert.match(plan.output, /plan: 0 call\(s\)/);
  });

  test('apply never deletes, never writes lifecycle, never lists; the default rule is kept, present or absent', async () => {
    for (const lifecycle of [[structuredClone(DEFAULT_RULE)], []]) {
      const world = freshWorld();
      world.buckets.set(DEV_BUCKET, bucketState(DEV_BUCKET, { lifecycle }));
      const result = await run(['apply'], { world });
      assert.equal(result.code, 0, result.output);
      for (const { method, path } of result.net.writes) {
        assert.notEqual(method, 'DELETE');
        assert.equal(path.endsWith('/lifecycle'), false);
      }
      assert.deepEqual(world.buckets.get(DEV_BUCKET).lifecycle, lifecycle);
      assert.equal((await run(['verify'], { world })).code, 0);
    }
  });

  test('Staging unbound: no web role bound, so no CORS rule is written, and verify expects none', async () => {
    const world = freshWorld();
    const zoneConfigs = UNBOUND_STAGING_ZONES;
    const result = await run(['apply', '--environment', 'staging'], { world, zoneConfigs });
    assert.equal(result.code, 0, result.output);
    assert.deepEqual(
      result.net.writes.map(({ method, path }) => `${method} ${pathLabel(path)}`),
      ['POST accounts/{account}/r2/buckets'],
    );
    assert.equal(world.buckets.get(STAGING_BUCKET).cors, undefined);
    const verify = await run(['verify', '--environment', 'staging'], { world, zoneConfigs });
    assert.equal(verify.code, 0, verify.output);
    assert.match(verify.output, /CORS no rule/);
  });

  test('Staging bound: the CORS rule of its three web origins is written, and verify expects it', async () => {
    const world = freshWorld();
    const result = await run(['apply', '--environment', 'staging'], { world });
    assert.equal(result.code, 0, result.output);
    assert.deepEqual(
      result.net.writes.map(({ method, path }) => `${method} ${pathLabel(path)}`),
      [
        'POST accounts/{account}/r2/buckets',
        `PUT accounts/{account}/r2/buckets/${STAGING_BUCKET}/cors`,
      ],
    );
    assert.deepEqual(result.net.writes[1].body, {
      rules: desiredCors(copyConfig('staging'), STAGING_ORIGINS),
    });
    const verify = await run(['verify', '--environment', 'staging'], { world });
    assert.equal(verify.code, 0, verify.output);
    assert.match(verify.output, /verify: pass/);
    const plan = await run(['plan', '--environment', 'staging'], { world });
    assert.match(plan.output, /plan: 0 call\(s\)/);
    // Checked against the unbound configuration, that live rule is drift: R2_CORS, never a pass.
    const unbound = await run(['verify', '--environment', 'staging'], {
      world,
      zoneConfigs: UNBOUND_STAGING_ZONES,
    });
    assert.equal(unbound.code, 1, unbound.output);
    assert.match(unbound.output, /FAIL R2_CORS/);
  });

  test('a live CORS rule with a server id and other case matches; a 404 no-CORS answer is an empty set', async () => {
    const rule = desiredCors(copyConfig(), DEV_ORIGINS);
    assert.ok(sameCors(liveCorsOf(DEV_ORIGINS), rule));
    assert.equal(sameCors([], rule), false);
    const world = appliedWorld();
    world.buckets.get(DEV_BUCKET).cors = undefined;
    const plan = await run(['plan'], { world });
    assert.match(plan.output, /PLAN PUT .*\/cors 1 rule/);
  });

  test('the r2.dev managed domain on is R2_PUBLIC in verify; apply turns it off', async () => {
    const world = appliedWorld();
    world.buckets.get(DEV_BUCKET).managed.enabled = true;
    const verify = await run(['verify'], { world });
    assert.equal(verify.code, 1);
    assert.match(
      verify.output,
      /FAIL R2_PUBLIC domains\/managed: the r2\.dev managed domain is enabled/,
    );
    const apply = await run(['apply'], { world });
    assert.equal(apply.code, 0, apply.output);
    assert.deepEqual(apply.net.writes, [
      {
        method: 'PUT',
        path: `/accounts/${ACCOUNT}/r2/buckets/${DEV_BUCKET}/domains/managed`,
        body: { enabled: false },
      },
    ]);
    assert.equal((await run(['verify'], { world })).code, 0);
  });

  test('apply closes r2.dev before it writes CORS, so a failed CORS write never leaves it open', async () => {
    const world = appliedWorld();
    const bucket = world.buckets.get(DEV_BUCKET);
    bucket.cors = undefined;
    bucket.managed.enabled = true;
    const plan = await run(['plan'], { world });
    const plans = plan.lines.filter((line) => line.includes(' PLAN '));
    assert.equal(plans.length, 2, plan.output);
    assert.match(plans[0], /PLAN PUT .*\/domains\/managed enabled false/);
    assert.match(plans[1], /PLAN PUT .*\/cors 1 rule/);
    const failed = await run(['apply'], {
      world,
      api: { failWrite: (method, path) => path.endsWith('/cors') },
    });
    assert.equal(failed.code, 1);
    assert.match(
      failed.output,
      /FAIL PUT accounts\/\{account\}\/r2\/buckets\/fixora-development-private\/cors answered 500; nothing after it was written/,
    );
    assert.deepEqual(
      failed.net.writes.map(({ method, path }) => `${method} ${pathLabel(path)}`),
      [
        `PUT accounts/{account}/r2/buckets/${DEV_BUCKET}/domains/managed`,
        `PUT accounts/{account}/r2/buckets/${DEV_BUCKET}/cors`,
      ],
    );
    assert.equal(bucket.managed.enabled, false, 'r2.dev is closed although the CORS write failed');
    const verify = await run(['verify'], { world });
    assert.doesNotMatch(verify.output, /R2_PUBLIC/);
  });

  test('a custom domain is R2_PUBLIC: verify fails, apply refuses and never removes it', async () => {
    const world = appliedWorld();
    world.buckets.get(DEV_BUCKET).custom = [{ domain: `files.${ZONE}`, enabled: true }];
    const verify = await run(['verify'], { world });
    assert.match(verify.output, /FAIL R2_PUBLIC domains\/custom: 1 custom domain/);
    const apply = await run(['apply'], { world });
    assert.equal(apply.code, 1);
    assert.match(apply.output, /nothing was written/);
    assert.equal(apply.net.writes.length, 0);
    assert.equal(world.buckets.get(DEV_BUCKET).custom.length, 1);
  });

  test('a live bucket in another jurisdiction or class: R2_LOCATION, exit 2, nothing written', async () => {
    for (const [field, value] of [
      ['jurisdiction', 'eu'],
      ['storage_class', 'InfrequentAccess'],
    ]) {
      const world = appliedWorld();
      world.buckets.get(DEV_BUCKET)[field] = value;
      world.buckets.get(DEV_BUCKET).managed.enabled = true;
      const apply = await run(['apply'], { world });
      assert.equal(apply.code, 2, field);
      assert.match(apply.output, /FAIL R2_LOCATION fixora-development-private/);
      assert.match(apply.output, /REFUSED R2_LOCATION/);
      assert.equal(apply.net.writes.length, 0);
      const verify = await run(['verify'], { world });
      assert.equal(verify.code, 1);
      assert.match(verify.output, /FAIL R2_LOCATION/);
    }
  });

  test('a location other than the hint, or in another case, is information, never refused', () => {
    const config = copyConfig();
    for (const location of ['ENAM', 'enam', 'WNAM', undefined]) {
      const result = checkLiveBucket(
        { name: DEV_BUCKET, location, storage_class: 'Standard', jurisdiction: 'default' },
        config,
      );
      assert.deepEqual(result.findings, [], String(location));
      assert.equal(result.notes.length, 1);
    }
    assert.match(
      checkLiveBucket({ location: 'WNAM', storage_class: 'Standard' }, config).notes[0],
      /hint enam; a hint is best effort/,
    );
  });

  test('a live CORS rule this tool did not write stops apply: nothing is deleted', async () => {
    const world = appliedWorld();
    world.buckets.get(DEV_BUCKET).cors = [
      ...liveCorsOf(DEV_ORIGINS),
      { allowed: { origins: ['https://elsewhere.example'], methods: ['GET'] }, maxAgeSeconds: 60 },
    ];
    const apply = await run(['apply'], { world });
    assert.equal(apply.code, 1);
    assert.match(
      apply.output,
      /FAIL R2_CORS cors: the bucket holds 2 CORS rule\(s\) this tool did not write/,
    );
    assert.equal(apply.net.writes.length, 0);
  });

  test('our rule with stale origins (the zone moved) is replaced by one apply', async () => {
    const world = appliedWorld();
    world.buckets.get(DEV_BUCKET).cors = liveCorsOf(['https://old.example']);
    assert.ok(
      corsReplaceable(world.buckets.get(DEV_BUCKET).cors, desiredCors(copyConfig(), DEV_ORIGINS)),
    );
    const verify = await run(['verify'], { world });
    assert.match(
      verify.output,
      /FAIL R2_CORS cors: a live rule allows https:\/\/old\.example, which deploy\/cloudflare\/development\.json does not bind/,
    );
    const apply = await run(['apply'], { world });
    assert.equal(apply.code, 0, apply.output);
    assert.equal((await run(['verify'], { world })).code, 0);
  });

  test('a failed write stops apply and prints the path, never the answer', async () => {
    const result = await run(['apply'], { api: { failWrite: (method) => method === 'POST' } });
    assert.equal(result.code, 1);
    assert.match(
      result.output,
      /FAIL POST accounts\/\{account\}\/r2\/buckets answered 500; nothing after it was written/,
    );
    assert.equal(result.net.writes.length, 1);
    assertNoValues(result.output);
  });

  test('a 403 with an authentication code on a write is R2_SCOPE', async () => {
    const result = await run(['apply'], {
      world: (() => {
        const world = appliedWorld();
        world.buckets.get(DEV_BUCKET).cors = undefined;
        return world;
      })(),
      api: { forbidden: (method) => method === 'PUT' },
    });
    assert.equal(result.code, 1);
    assert.match(
      result.output,
      /FAIL R2_SCOPE accounts\/\{account\}\/r2\/buckets\/fixora-development-private\/cors: the token cannot write it/,
    );
  });
});

// ---------------------------------------------------------------------------------------------
// verify: the live rules (D5 to D8)
// ---------------------------------------------------------------------------------------------

describe('verify', () => {
  test('an absent bucket is R2_BUCKET', async () => {
    const result = await run(['verify']);
    assert.equal(result.code, 1);
    assert.match(result.output, /FAIL R2_BUCKET fixora-development-private: is absent; run apply/);
  });

  test('live CORS: "*", http, an unbound origin and any other drift are R2_CORS', () => {
    const desired = desiredCors(copyConfig(), DEV_ORIGINS);
    const live = (change) => {
      const rules = liveCorsOf(DEV_ORIGINS);
      change(rules[0]);
      return rules;
    };
    const cases = [
      [live((rule) => rule.allowed.origins.push('*')), /"\*" origin/],
      [live((rule) => rule.allowed.origins.push(`http://${ZONE}`)), /not https/],
      [live((rule) => rule.allowed.origins.push('https://other.example')), /does not bind/],
      [live((rule) => rule.allowed.headers.push('x-custom')), /differ from the one derived/],
      [live((rule) => rule.allowed.methods.push('DELETE')), /differ from the one derived/],
      [live((rule) => (rule.exposeHeaders = ['etag'])), /differ from the one derived/],
      [live((rule) => (rule.maxAgeSeconds = 60)), /differ from the one derived/],
    ];
    for (const [rules, message] of cases) {
      const found = checkLiveCors(rules, desired, DEV_ORIGINS, 'development');
      assert.ok(found.length > 0);
      assert.ok(found.every((item) => item.code === 'R2_CORS'));
      assert.ok(
        found.some((item) => message.test(item.message)),
        String(message),
      );
      for (const item of found) exercised.add(item.code);
    }
    assert.deepEqual(
      checkLiveCors(liveCorsOf(DEV_ORIGINS), desired, DEV_ORIGINS, 'development'),
      [],
    );
    assert.match(
      checkLiveCors(liveCorsOf(DEV_ORIGINS), [], [], 'staging').at(-1).message,
      /while no web role is bound/,
    );
  });

  test('live lifecycle: only the multipart-abort default, once, by shape', () => {
    assert.ok(isMultipartAbortDefault(DEFAULT_RULE));
    assert.ok(isMultipartAbortDefault({ ...structuredClone(DEFAULT_RULE), id: 'another id' }));
    assert.deepEqual(checkLiveLifecycle([]), []);
    assert.deepEqual(checkLiveLifecycle([structuredClone(DEFAULT_RULE)]), []);
    const variant = (change) => {
      const rule = structuredClone(DEFAULT_RULE);
      change(rule);
      return rule;
    };
    const refused = [
      variant(
        (rule) => (rule.deleteObjectsTransition = { condition: { type: 'Age', maxAge: 86_400 } }),
      ),
      variant(
        (rule) =>
          (rule.storageClassTransitions = [
            { condition: { type: 'Age', maxAge: 1 }, storageClass: 'InfrequentAccess' },
          ]),
      ),
      variant((rule) => (rule.conditions.prefix = 'diagnosis/')),
      variant((rule) => (rule.abortMultipartUploadsTransition.condition.maxAge = 86_400)),
      variant((rule) => (rule.enabled = false)),
      variant((rule) => (rule.extra = true)),
    ];
    for (const rule of refused) {
      assert.equal(isMultipartAbortDefault(rule), false);
      assert.deepEqual(codesOf(checkLiveLifecycle([rule])), ['R2_LIFECYCLE lifecycle']);
    }
    assert.equal(checkLiveLifecycle([DEFAULT_RULE, DEFAULT_RULE]).length, 1, 'twice');
  });

  test('a live delete rule fails verify and stops apply', async () => {
    const world = appliedWorld();
    world.buckets.get(DEV_BUCKET).lifecycle.push({
      id: 'expire',
      enabled: true,
      conditions: { prefix: '' },
      deleteObjectsTransition: { condition: { type: 'Age', maxAge: 86_400 } },
    });
    const verify = await run(['verify'], { world });
    assert.equal(verify.code, 1);
    assert.match(verify.output, /FAIL R2_LIFECYCLE lifecycle/);
    const apply = await run(['apply'], { world });
    assert.equal(apply.code, 1);
    assert.equal(apply.net.writes.length, 0);
  });

  test('public paths: managed domain off and no custom domain pass', () => {
    assert.deepEqual(checkPublic({ enabled: false }, { domains: [] }), []);
    assert.equal(checkPublic({ enabled: true }, { domains: [] }).length, 1);
    assert.equal(checkPublic({}, { domains: [] }).length, 1, 'no enabled field is not off');
  });
});

// ---------------------------------------------------------------------------------------------
// prove (D13)
// ---------------------------------------------------------------------------------------------

describe('prove', () => {
  test('passes on the applied Development bucket: PUT, verify, GET, 412, the negatives, preflight', async () => {
    const world = appliedWorld();
    const result = await run(['prove'], { world, env: PROVE_ENV });
    assert.equal(result.code, 0, result.output);
    for (const step of [
      'development signed PUT: answered 200',
      'development verifyUpload: verified',
      'development signed GET: answered 200 with the same bytes',
      'development second PUT to the same key: refused (412',
      'development unsigned GET: refused (403)',
      'development tampered signature: refused (403)',
      'development another content-type: refused (403)',
      'development one byte more than signed: refused (403)',
      'development expired link: refused (403)',
      `development preflight from https://${ZONE}: allowed`,
      'development preflight from an unbound origin: no Access-Control-Allow-Origin',
    ]) {
      assert.ok(result.output.includes(`PASS ${step}`), step);
    }
    assert.match(
      result.output,
      /OBJECT fixora-development-private\/proof\/fix-dep-005\/[0-9a-f-]{36} /,
    );
    assert.match(result.output, /OBSERVE development runtime credential ListBuckets: answered 403/);
    assert.match(
      result.output,
      /OBSERVE development runtime credential GetBucketCors: answered 403/,
    );
    assert.equal(
      world.buckets.get(DEV_BUCKET).objects.size,
      1,
      'one proof object; the negatives wrote none',
    );
    assert.match(result.output, /prove: pass \(13 check\(s\)\)/);
    assertNoValues(result.output);
  });

  test('the proof uses only the runtime credential: no admin call, no token needed', async () => {
    const result = await run(['prove'], {
      world: appliedWorld(),
      env: credentialVars('development'),
    });
    assert.equal(result.code, 0, result.output);
    assert.equal(
      result.net.requests.some(({ url }) => url.startsWith(API_BASE)),
      false,
    );
  });

  test('missing or malformed runtime credentials: exit 2, nothing sent, no value printed', async () => {
    const names = credentialEnv('development');
    const cases = [
      {},
      { [names.accessKey]: KEYS.development.accessKey },
      { ...credentialVars('development'), [names.accessKey]: 'AKIA-not-hex' },
      { ...credentialVars('development'), [names.accessKey]: ACCOUNT },
      { ...credentialVars('development'), [names.secretKey]: KEYS.development.secretKey.slice(2) },
    ];
    for (const env of cases) {
      const result = await run(['prove'], { world: appliedWorld(), env });
      assert.equal(result.code, 2);
      assert.equal(result.net.requests.length, 0);
      assertNoValues(result.output);
    }
  });

  test('an unbuilt @fixora/platform-storage refuses with exit 2', async () => {
    const empty = mkdtempSync(join(tmpdir(), 'fixora-r2-unbuilt-'));
    after(() => rmSync(empty, { recursive: true, force: true }));
    const lines = [];
    const code = await main(['prove'], {
      root: empty,
      configs: { development: copyConfig() },
      zoneConfigs: { development: { hosts: {} } },
      env: PROVE_ENV,
      out: (line) => lines.push(line),
      fetch: async () => {
        throw new Error('no call expected');
      },
    });
    const output = lines.join('\n');
    assert.equal(code, 2, output);
    assert.match(
      output,
      /REFUSED R2_PROOF prove: platform\/storage\/dist\/index\.js is not built; run pnpm build first/,
    );
  });

  test('a built package whose own import is unbuilt refuses with exit 2, never a stack trace', async () => {
    const partial = mkdtempSync(join(tmpdir(), 'fixora-r2-partial-'));
    after(() => rmSync(partial, { recursive: true, force: true }));
    writeFileSync(join(partial, 'package.json'), '{ "type": "module" }\n');
    for (const rel of [
      'platform/storage/dist/index.js',
      'platform/storage/dist/sigv4.js',
      'platform/config/dist/index.js',
    ]) {
      mkdirSync(dirname(join(partial, rel)), { recursive: true });
      writeFileSync(
        join(partial, rel),
        rel === 'platform/storage/dist/index.js'
          ? "export * from '@fixora/platform-adapters-unbuilt';\n"
          : 'export {};\n',
      );
    }
    const lines = [];
    const code = await main(['prove'], {
      root: partial,
      configs: { development: copyConfig() },
      zoneConfigs: { development: { hosts: {} } },
      env: PROVE_ENV,
      out: (line) => lines.push(line),
      fetch: async () => {
        throw new Error('no call expected');
      },
    });
    const output = lines.join('\n');
    assert.equal(code, 2, output);
    assert.match(
      output,
      /REFUSED R2_PROOF prove: platform\/storage\/dist\/index\.js cannot be loaded \(ERR_MODULE_NOT_FOUND\); a package it imports may be unbuilt; run pnpm build first/,
    );
    assert.doesNotMatch(output, /\n\s+at /, 'no stack trace');
    assert.equal(output.includes(partial), false, 'no local path from the error');
  });

  test('a public bucket fails the unsigned GET with R2_PUBLIC', async () => {
    const result = await run(['prove'], {
      world: appliedWorld(),
      env: PROVE_ENV,
      r2: { publicRead: true },
    });
    assert.equal(result.code, 1);
    assert.match(result.output, /FAIL R2_PUBLIC development unsigned GET: answered 200/);
  });

  test('an endpoint that ignores signatures fails every signed negative with R2_PROOF', async () => {
    const result = await run(['prove'], {
      world: appliedWorld(),
      env: PROVE_ENV,
      r2: { ignoreSignature: true },
    });
    assert.equal(result.code, 1);
    for (const step of [
      'tampered signature',
      'another content-type',
      'one byte more than signed',
      'expired link',
    ]) {
      assert.match(
        result.output,
        new RegExp(`FAIL R2_PROOF development ${step}: answered 200`),
        step,
      );
    }
    assert.match(result.output, /OBJECT .* \(written by a failed negative; kept, D13\)/);
  });

  test('a failed first PUT stops the proof', async () => {
    const result = await run(['prove'], {
      world: appliedWorld(),
      env: PROVE_ENV,
      r2: { putStatus: 501 },
    });
    assert.equal(result.code, 1);
    assert.match(
      result.output,
      /FAIL R2_PROOF development signed PUT: answered 501; the rest of the proof needs the object/,
    );
    assert.match(result.output, /prove: 1 of 1 check\(s\) failed/);
  });

  test('the expired-link wait is computed from R2 Date, so a skewed local clock cannot give a false pass', async () => {
    assert.equal(expiryWaitMs({ expiresAtMs: 1000, nowMs: 0 }), 17_000);
    assert.equal(expiryWaitMs({ expiresAtMs: 1000, nowMs: 0, skewMs: 20_000 }), 0);
    assert.equal(expiryWaitMs({ expiresAtMs: 1000, nowMs: 0, skewMs: -20_000 }), 37_000);
    assert.equal(expiryShown(new Date(16_000).toUTCString(), 1000), true);
    assert.equal(expiryShown(new Date(15_000).toUTCString(), 1000), false);
    assert.equal(expiryShown(undefined, 1000), false);
    for (const skewMs of [-20_000, 0, 20_000]) {
      const result = await run(['prove'], {
        world: appliedWorld(),
        env: PROVE_ENV,
        r2: { skewMs },
      });
      assert.equal(result.code, 0, `${String(skewMs)}: ${result.output}`);
      assert.match(
        result.output,
        new RegExp(`clock skew: R2's Date is ${(skewMs / 1000).toFixed(1)} s`),
      );
    }
  });

  test('without R2 Date the expired link is inconclusive: a failure, never a pass', async () => {
    const result = await run(['prove'], {
      world: appliedWorld(),
      env: PROVE_ENV,
      r2: { noDate: true },
    });
    assert.equal(result.code, 1);
    assert.match(result.output, /FAIL R2_PROOF development expired link: inconclusive/);
  });

  test('the preflight retries for up to 30 s after apply, then fails with R2_CORS', async () => {
    const late = await run(['prove'], {
      world: appliedWorld(),
      env: PROVE_ENV,
      r2: { corsDelayMs: 30_000 },
    });
    assert.equal(late.code, 0, late.output);
    const never = appliedWorld();
    never.buckets.get(DEV_BUCKET).cors = [];
    const result = await run(['prove'], { world: never, env: PROVE_ENV });
    assert.equal(result.code, 1);
    assert.match(
      result.output,
      /FAIL R2_CORS development preflight from https:\/\/nawazcoded\.me: no matching Access-Control-Allow-Origin after 30 s/,
    );
  });

  test('a preflight answered for an unbound origin is R2_CORS', async () => {
    const world = appliedWorld();
    world.buckets.get(DEV_BUCKET).cors[0].allowed.origins.push('https://unbound-origin.invalid');
    const result = await run(['prove'], { world, env: PROVE_ENV });
    assert.equal(result.code, 1);
    assert.match(result.output, /FAIL R2_CORS development preflight from an unbound origin/);
  });

  test('an unbound preflight with no answer or a 5xx is inconclusive: R2_PROOF, never a pass', async () => {
    for (const outcome of ['no answer', 503]) {
      const world = appliedWorld();
      const net = fakeNet(world);
      const inner = net.fetch;
      net.fetch = async (url, init = {}) => {
        if (init.method === 'OPTIONS' && init.headers?.Origin === UNBOUND_ORIGIN) {
          if (outcome === 'no answer') throw new Error('dropped');
          return new Response(null, { status: outcome });
        }
        return inner(url, init);
      };
      const result = await run(['prove', '--environment', 'staging'], {
        world,
        env: PROVE_ENV,
        net,
      });
      assert.equal(result.code, 1, result.output);
      assert.match(
        result.output,
        new RegExp(
          `FAIL R2_PROOF staging preflight from an unbound origin: inconclusive: answered ${String(outcome)}`,
        ),
      );
      assert.doesNotMatch(result.output, /PASS staging preflight from an unbound origin/);
      assert.match(result.output, /prove: 1 of \d+ check\(s\) failed/);
    }
  });

  test('the admin-reach observation records a filtered list without naming other buckets', async () => {
    const result = await run(['prove'], {
      world: appliedWorld(),
      env: PROVE_ENV,
      r2: { listStatus: 200 },
    });
    assert.equal(result.code, 0, result.output);
    assert.match(
      result.output,
      /ListBuckets: answered 200, 2 bucket\(s\), its own included, 1 other\(s\) \(names not printed\)/,
    );
    assert.equal(result.output.includes(STAGING_BUCKET), false);
  });

  test('the tampered link differs from the signed one only in its signature', () => {
    const url = 'https://a.example/b/c?X-Amz-Credential=k&X-Amz-Signature=abc0';
    const tampered = new URL(tamperedUrl(url));
    assert.equal(tampered.searchParams.get('X-Amz-Signature'), 'abc1');
    assert.equal(tampered.searchParams.get('X-Amz-Credential'), 'k');
  });
});

describe('prove --isolation (AC-01)', () => {
  test('each credential is refused on the other bucket in both directions', async () => {
    const world = appliedWorld();
    const result = await run(['prove', '--isolation'], { world, env: PROVE_ENV });
    assert.equal(result.code, 0, result.output);
    for (const [from, to] of [
      ['development', 'staging'],
      ['staging', 'development'],
    ]) {
      for (const op of ['GET', 'HEAD', 'PUT']) {
        assert.ok(
          result.output.includes(
            `PASS ${from} credential on the ${to} bucket: ${op}: refused (403)`,
          ),
          `${from} ${op}`,
        );
      }
    }
    assert.equal(world.buckets.get(DEV_BUCKET).objects.size, 1);
    assert.equal(world.buckets.get(STAGING_BUCKET).objects.size, 1);
    assert.match(result.output, /OBJECT fixora-staging-private\/proof\/fix-dep-005\//);
    assertNoValues(result.output);
  });

  test('a credential that reaches the other bucket is R2_ISOLATION', async () => {
    const result = await run(['prove', '--isolation'], {
      world: appliedWorld(),
      env: PROVE_ENV,
      r2: { leaky: true },
    });
    assert.equal(result.code, 1);
    assert.match(
      result.output,
      /FAIL R2_ISOLATION development credential on the staging bucket: GET: answered 200/,
    );
    assert.match(
      result.output,
      /FAIL R2_ISOLATION staging credential on the development bucket: PUT: answered 200/,
    );
    assert.match(
      result.output,
      /\(written by the development credential: an isolation failure; kept, D13\)/,
    );
  });

  test('a 404 or 412 from a foreign credential is R2_ISOLATION; a 5xx is inconclusive', async () => {
    assert.equal(classifyForeign(403), 'refused');
    assert.equal(classifyForeign(400), 'refused');
    assert.equal(classifyForeign(401), 'refused');
    for (const status of [200, 204, 404, 412]) assert.equal(classifyForeign(status), 'authorised');
    for (const status of [500, 503, undefined])
      assert.equal(classifyForeign(status), 'inconclusive');
    const notFound = await run(['prove', '--isolation'], {
      world: appliedWorld(),
      env: PROVE_ENV,
      r2: { foreignStatus: 404 },
    });
    assert.equal(notFound.code, 1);
    assert.match(notFound.output, /FAIL R2_ISOLATION .*: HEAD: answered 404/);
    const down = await run(['prove', '--isolation'], {
      world: appliedWorld(),
      env: PROVE_ENV,
      r2: { foreignStatus: 503 },
    });
    assert.equal(down.code, 1);
    assert.match(down.output, /FAIL R2_PROOF .*: GET: answered 503; isolation is not shown/);
    assert.doesNotMatch(down.output, /R2_ISOLATION/);
  });

  test('isolation needs both credentials and both files; --isolation takes no environment', async () => {
    const missing = await run(['prove', '--isolation'], {
      world: appliedWorld(),
      env: credentialVars('development'),
    });
    assert.equal(missing.code, 2);
    assert.match(
      missing.output,
      /R2_STAGING_ACCESS_KEY and R2_STAGING_SECRET_KEY must both be set/,
    );
    for (const argv of [
      ['plan', '--isolation'],
      ['prove', '--isolation', '--environment', 'staging'],
    ]) {
      const usage = await run(argv);
      assert.equal(usage.code, 2);
      assert.match(usage.output, /ERROR usage/);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Usage and the output guard (D12)
// ---------------------------------------------------------------------------------------------

describe('usage and the output guard', () => {
  test('an unknown mode, an unknown environment or both selectors is a usage error', async () => {
    for (const argv of [
      ['delete'],
      [],
      ['plan', 'extra'],
      ['plan', '--environment', 'prod'],
      ['plan', '--environment', 'staging', '--config', 'x.json'],
      ['plan', '--bogus'],
    ]) {
      const result = await run(argv);
      assert.equal(result.code, 2, argv.join(' '));
      assert.equal(result.net.requests.length, 0);
    }
  });

  test('no token, key or signed link appears in any mode, nor in a refusal', async () => {
    for (const mode of ['plan', 'apply', 'verify']) {
      assertNoValues((await run([mode], { world: appliedWorld() })).output);
      assertNoValues((await run([mode])).output);
    }
    const forbidden = await run(['verify'], {
      world: appliedWorld(),
      api: { forbidden: (method, path) => path.endsWith('/lifecycle') },
    });
    assertNoValues(forbidden.output);
    for (const r2 of [{}, { leaky: true }, { ignoreSignature: true }, { listStatus: 200 }]) {
      assertNoValues((await run(['prove'], { world: appliedWorld(), env: PROVE_ENV, r2 })).output);
      assertNoValues(
        (await run(['prove', '--isolation'], { world: appliedWorld(), env: PROVE_ENV, r2 })).output,
      );
    }
  });

  test('a thrown error from an unreachable Cloudflare or R2 carries no value', async () => {
    const down = {
      requests: [],
      fetch: async () => {
        throw new Error(`network down ${TOKEN} ${KEYS.development.secretKey}`);
      },
    };
    const admin = await run(['plan'], { net: down });
    assert.equal(admin.code, 1);
    assert.match(
      admin.output,
      /FAIL GET accounts\/\{account\}\/r2\/buckets\/fixora-development-private could not reach Cloudflare/,
    );
    assertNoValues(admin.output);
    const proof = await run(['prove'], { net: down, env: PROVE_ENV });
    assert.equal(proof.code, 1);
    assert.match(proof.output, /signed PUT: answered no answer/);
    assertNoValues(proof.output);
  });

  test('every finding code is exercised by a violation above', () => {
    for (const code of R2_CODES) assert.ok(exercised.has(code), code);
  });
});
