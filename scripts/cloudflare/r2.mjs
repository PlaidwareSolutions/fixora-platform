#!/usr/bin/env node
/**
 * FIX-DEP-005, decisions D3 to D13 - plan, apply, verify and prove Fixora's environment-isolated
 * private R2 from `deploy/cloudflare/r2/<environment>.json`.
 *
 *   node scripts/cloudflare/r2.mjs plan   [--environment <name> | --config <path>] [--root <dir>]
 *   node scripts/cloudflare/r2.mjs apply  [--environment <name> | --config <path>] [--root <dir>]
 *   node scripts/cloudflare/r2.mjs verify [--environment <name> | --config <path>] [--root <dir>]
 *   node scripts/cloudflare/r2.mjs prove  [--environment <name> | --config <path>] [--root <dir>]
 *   node scripts/cloudflare/r2.mjs prove  --isolation [--root <dir>]
 *
 * Exit codes: 0 ok, 1 findings (or a failed proof), 2 usage error or guard refusal.
 *
 * Before anything reaches Cloudflare the configuration must pass every rule of `r2-rules.mjs`, across
 * every environment's file (exit 1, nothing called), and name an account (exit 2 while
 * `account.id` is null, OD-DEP-005-01).
 *
 * `plan`, `apply` and `verify` use the administrative token from `CLOUDFLARE_R2_API_TOKEN` only (a
 * name distinct from the zone token's), sent only in the `Authorization` header and never printed,
 * logged, written or put in an error message. The **account guard** comes first and reads only the
 * configured bucket, never the bucket list: `GET /accounts/{id}/r2/buckets/{name}` is present (200),
 * absent (404 with the bucket-not-found code), `R2_NOT_ENABLED` (exit 2, OD-DEP-005-02), `R2_SCOPE`
 * (exit 2) or anything else (exit 2). `apply` creates the bucket only when absent (Standard, the hint,
 * the default jurisdiction), refuses an existing bucket whose jurisdiction or storage class differs
 * (`R2_LOCATION`, exit 2), turns the r2.dev managed domain off when it is on (first, so a failed
 * CORS write never leaves it open), and writes the one CORS rule derived from the bound web roles.
 * It never writes lifecycle, never deletes a bucket, an
 * object, a CORS or lifecycle rule or a custom domain, and never touches another bucket. `verify` is
 * read-only and applies the rules to the live bucket; a 401 or 403 with an authentication code on any
 * read is `R2_SCOPE`, never a pass. `verify` proves the absence of public paths, not the absence of
 * other credentials in the account (D5).
 *
 * `prove` (D13) uses the bucket-scoped runtime credential of the environment, from
 * `R2_<ENVIRONMENT>_ACCESS_KEY` and `R2_<ENVIRONMENT>_SECRET_KEY`, and the built
 * `@fixora/platform-storage` and `@fixora/platform-config` imported by file path (an unbuilt package
 * refuses, exit 2): a signed `PUT` of a proof object under `proof/fix-dep-005/`, `verifyUpload`, a
 * signed `GET` of the same bytes, a second `PUT` refused with 412; the negatives (unsigned, tampered,
 * another type, one byte more, expired against R2's own clock); the admin-reach observation; the
 * CORS preflight. `prove --isolation` writes one proof object per environment with its own credential
 * and then sends each credential's `GET`, `HEAD` and `PUT` to the other bucket: a 2xx, 404 or 412 is
 * `R2_ISOLATION`. Proof objects are kept until their bucket is retired; nothing here deletes.
 *
 * Every call goes through an injectable `fetch`, so the tests never call Cloudflare or R2. Output is
 * limited to environments, this configuration's bucket, paths with the account replaced, statuses,
 * finding codes and proof object keys; never a token, a key, a signed link or raw API output.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { formatFinding, finding } from './rules.mjs';
import {
  R2_CODES,
  R2_CONFIG_DIR,
  R2_ENVIRONMENTS,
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
  isRefusal,
  r2ConfigPathOf,
  sameCors,
} from './r2-rules.mjs';

const TAG = 'cloudflare-r2';
const MODES = Object.freeze(['plan', 'apply', 'verify', 'prove']);
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

export const API_BASE = 'https://api.cloudflare.com/client/v4';
export const TOKEN_ENV = 'CLOUDFLARE_R2_API_TOKEN';

/** The built workspace files `prove` imports by path (D13); no root dependency is added. */
export const STORAGE_DIST = 'platform/storage/dist/index.js';
export const SIGV4_DIST = 'platform/storage/dist/sigv4.js';
export const CONFIG_DIST = 'platform/config/dist/index.js';

/** D13: the proof's own prefix, link lifetime (the proof's only, never an environment's) and body. */
export const PROOF_PREFIX = 'proof/fix-dep-005';
export const PROOF_TTL_SECONDS = 300;
export const PROOF_CONTENT_TYPE = 'text/plain';
export const PROOF_BODY_TEXT =
  'Fixora FIX-DEP-005 proof object. Kept until its bucket is retired.\n';

/** How long `prove` retries the bound-origin preflight after an `apply` (D6: up to 30 s). */
export const PREFLIGHT_RETRY_MS = 30_000;
export const PREFLIGHT_STEP_MS = 5_000;
/** An origin no zone file binds, for the negative preflight (`.invalid` is reserved, RFC 2606). */
export const UNBOUND_ORIGIN = 'https://unbound-origin.invalid';

/** The runtime credential variables of an environment (D10), read only by `prove`. */
export function credentialEnv(environment) {
  const upper = String(environment).toUpperCase();
  return { accessKey: `R2_${upper}_ACCESS_KEY`, secretKey: `R2_${upper}_SECRET_KEY` };
}

class Refusal extends Error {
  constructor(message, exitCode) {
    super(message);
    this.exitCode = exitCode;
  }
}

/** A path as printed: the account replaced, never a query value. */
export function pathLabel(path) {
  return path.split('?')[0].replace(/^\/accounts\/[^/]+/, 'accounts/{account}');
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
        redirect: 'error',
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

const bucketPath = (config) => `/accounts/${config.account.id}/r2/buckets/${config.bucket.name}`;

/**
 * The account guard (D4): reads only the configured bucket. Resolves to the live bucket, or `null`
 * when it is absent; refuses with exit 2 on anything else.
 */
export async function bucketGuard(client, config) {
  const path = bucketPath(config);
  const { status, json } = await client('GET', path);
  const kind = classifyAnswer(status, json);
  if (kind === 'ok') {
    if (json.result?.name !== config.bucket.name) {
      throw new Refusal(
        `R2_BUCKET ${config.bucket.name}: the answer names another bucket; nothing was run`,
        2,
      );
    }
    return json.result;
  }
  if (kind === 'no-bucket') return null;
  if (kind === 'not-enabled') {
    throw new Refusal(
      'R2_NOT_ENABLED account: R2 is not enabled on the account; the owner enables it (OD-DEP-005-02); nothing was run',
      2,
    );
  }
  if (kind === 'scope') {
    throw new Refusal(
      `R2_SCOPE ${config.bucket.name}: the token cannot read the bucket (${String(status)}); nothing was run (D9)`,
      2,
    );
  }
  throw new Refusal(`GET ${pathLabel(path)} answered ${String(status)}; nothing was run`, 2);
}

/** A read after the guard: the result, an empty CORS set, or a `R2_SCOPE` finding. */
async function readPart(client, path, what, scope) {
  const { status, json } = await client('GET', path);
  const kind = classifyAnswer(status, json);
  if (kind === 'ok') return json.result ?? {};
  if (kind === 'no-cors' && what === 'cors') return { rules: [] };
  if (kind === 'scope') {
    scope.push(
      finding('R2_SCOPE', what, `the token cannot read it (${String(status)}); never a pass (D9)`),
    );
    return undefined;
  }
  throw new Refusal(`GET ${pathLabel(path)} answered ${String(status)}`, 1);
}

/** A write: passes on 2xx with `success: true`; an authentication answer is `R2_SCOPE`. */
async function write(client, method, path, body) {
  const { status, json } = await client(method, path, body);
  const kind = classifyAnswer(status, json);
  if (kind === 'ok') return json.result;
  if (kind === 'scope') {
    throw new Refusal(
      `R2_SCOPE ${pathLabel(path)}: the token cannot write it (${String(status)}); nothing after it was written`,
      1,
    );
  }
  throw new Refusal(
    `${method} ${pathLabel(path)} answered ${String(status)}; nothing after it was written`,
    1,
  );
}

/** The live bucket's CORS, lifecycle and public paths, with read-only calls (D5 to D7). */
export async function readBucketState(client, config) {
  const scope = [];
  const path = bucketPath(config);
  const cors = await readPart(client, `${path}/cors`, 'cors', scope);
  const lifecycle = await readPart(client, `${path}/lifecycle`, 'lifecycle', scope);
  const managed = await readPart(client, `${path}/domains/managed`, 'domains/managed', scope);
  const custom = await readPart(client, `${path}/domains/custom`, 'domains/custom', scope);
  const rulesOf = (value) =>
    value === undefined ? undefined : Array.isArray(value.rules) ? value.rules : [];
  return {
    cors: rulesOf(cors),
    lifecycle: rulesOf(lifecycle),
    managed,
    custom,
    scope,
  };
}

const LIMIT_LINE =
  'LIMIT verify proves the absence of public paths, not the absence of other credentials in the account: an account-wide R2 token, an "all buckets" token or a Worker binding can still read the bucket (D5)';

function corsLine(rules) {
  if (rules.length === 0) return 'no rule';
  const rule = rules[0];
  return `1 rule: origins ${rule.allowed.origins.join(' ')}; methods ${rule.allowed.methods.join(' ')}; headers ${rule.allowed.headers.join(' ')}; maxAgeSeconds ${String(rule.maxAgeSeconds)}`;
}

async function verifyMode(state, out) {
  const { config, live, client, desired, origins } = state;
  if (live === null) {
    out(`${TAG} FAIL R2_BUCKET ${config.bucket.name}: is absent; run apply`);
    out(`${TAG} verify: 1 finding(s)`);
    return 1;
  }
  const bucket = checkLiveBucket(live, config);
  const parts = await readBucketState(client, config);
  const findings = [
    ...parts.scope,
    ...bucket.findings,
    ...(parts.cors === undefined
      ? []
      : checkLiveCors(parts.cors, desired, origins, config.environment)),
    ...(parts.lifecycle === undefined ? [] : checkLiveLifecycle(parts.lifecycle)),
    ...checkPublic(parts.managed, parts.custom),
  ];
  for (const note of bucket.notes) out(`${TAG} NOTE ${note}`);
  out(`${TAG} ${LIMIT_LINE}`);
  for (const item of findings) out(`${TAG} FAIL ${formatFinding(item)}`);
  out(
    findings.length === 0
      ? `${TAG} verify: pass (${config.bucket.name}; CORS ${corsLine(desired)})`
      : `${TAG} verify: ${String(findings.length)} finding(s)`,
  );
  return findings.length === 0 ? 0 : 1;
}

/** What `apply` would write on a present bucket, and every refusal that stops it. */
function changes(parts, desired) {
  const refusals = [...parts.scope];
  if (parts.lifecycle !== undefined) refusals.push(...checkLiveLifecycle(parts.lifecycle));
  refusals.push(
    ...checkPublic(undefined, parts.custom).filter((item) => item.subject === 'domains/custom'),
  );
  let putCors = false;
  if (parts.cors !== undefined && !sameCors(parts.cors, desired)) {
    if (corsReplaceable(parts.cors, desired)) putCors = true;
    else {
      refusals.push(
        finding(
          'R2_CORS',
          'cors',
          `the bucket holds ${String(parts.cors.length)} CORS rule(s) this tool did not write, or a rule it would have to delete; apply never deletes one (D4)`,
        ),
      );
    }
  }
  const disableManaged = parts.managed !== undefined && parts.managed?.enabled !== false;
  return { refusals, putCors, disableManaged };
}

function planLines(config, desired, planned, { create = false } = {}) {
  const path = pathLabel(bucketPath(config));
  const lines = [];
  if (create) {
    lines.push(
      `POST ${pathLabel(`/accounts/${config.account.id}/r2/buckets`)} name ${config.bucket.name}, locationHint ${config.bucket.locationHint}, storageClass ${config.bucket.storageClass}, ${config.bucket.jurisdiction} jurisdiction`,
    );
  }
  if (planned.disableManaged) lines.push(`PUT ${path}/domains/managed enabled false`);
  if (planned.putCors) lines.push(`PUT ${path}/cors ${corsLine(desired)}`);
  return lines;
}

async function applyOrPlan(mode, state, out) {
  const { config, client, desired } = state;
  let { live } = state;
  const create = live === null;
  if (!create) {
    const bucket = checkLiveBucket(live, config);
    for (const note of bucket.notes) out(`${TAG} NOTE ${note}`);
    if (bucket.findings.length > 0) {
      for (const item of bucket.findings) out(`${TAG} FAIL ${formatFinding(item)}`);
      throw new Refusal(
        `R2_LOCATION ${config.bucket.name}: the live bucket differs from the file; nothing was written (D8)`,
        2,
      );
    }
  }
  let parts = create ? undefined : await readBucketState(client, config);
  let planned = create
    ? { refusals: [], putCors: desired.length > 0, disableManaged: false }
    : changes(parts, desired);
  if (planned.refusals.length > 0) {
    for (const item of planned.refusals) out(`${TAG} FAIL ${formatFinding(item)}`);
    out(`${TAG} ${String(planned.refusals.length)} refusal(s); nothing was written`);
    return 1;
  }
  if (mode === 'plan') {
    const lines = planLines(config, desired, planned, { create });
    for (const line of lines) out(`${TAG} PLAN ${line}`);
    if (create) {
      out(
        `${TAG} NOTE the new bucket's lifecycle, managed and custom domains are read after creation; r2.dev is turned off if found on, lifecycle is never written`,
      );
    }
    out(`${TAG} plan: ${String(lines.length)} call(s)`);
    return 0;
  }
  if (create) {
    await write(client, 'POST', `/accounts/${config.account.id}/r2/buckets`, {
      name: config.bucket.name,
      locationHint: config.bucket.locationHint,
      storageClass: config.bucket.storageClass,
    });
    out(
      `${TAG} APPLY created ${config.bucket.name} (locationHint ${config.bucket.locationHint}, ${config.bucket.storageClass}, ${config.bucket.jurisdiction} jurisdiction)`,
    );
    live = await bucketGuard(client, config);
    if (live === null) {
      throw new Refusal(
        `R2_BUCKET ${config.bucket.name}: absent right after creation; nothing after it was written`,
        1,
      );
    }
    const bucket = checkLiveBucket(live, config);
    for (const note of bucket.notes) out(`${TAG} NOTE ${note}`);
    if (bucket.findings.length > 0) {
      for (const item of bucket.findings) out(`${TAG} FAIL ${formatFinding(item)}`);
      throw new Refusal(
        `R2_LOCATION ${config.bucket.name}: the created bucket differs from the file; nothing after it was written (D8)`,
        2,
      );
    }
    parts = await readBucketState(client, config);
    planned = changes(parts, desired);
    if (planned.refusals.length > 0) {
      for (const item of planned.refusals) out(`${TAG} FAIL ${formatFinding(item)}`);
      out(
        `${TAG} ${String(planned.refusals.length)} refusal(s); nothing after the creation was written`,
      );
      return 1;
    }
  }
  const path = bucketPath(config);
  // The public path closes first: a CORS write that fails must never keep r2.dev open (D5).
  if (planned.disableManaged) {
    await write(client, 'PUT', `${path}/domains/managed`, { enabled: false });
    out(`${TAG} APPLY domains/managed enabled false`);
  }
  if (planned.putCors) {
    await write(client, 'PUT', `${path}/cors`, { rules: desired });
    out(`${TAG} APPLY cors ${corsLine(desired)}`);
  }
  out(`${TAG} apply: done; run verify`);
  return 0;
}

// ---------------------------------------------------------------------------------------------
// The live proof (D13)
// ---------------------------------------------------------------------------------------------

/** The storage functions of the built workspace packages, imported by file path (D13). */
export async function loadStorage(root) {
  for (const rel of [STORAGE_DIST, SIGV4_DIST, CONFIG_DIST]) {
    if (!existsSync(join(root, rel))) {
      throw new Refusal(
        `R2_PROOF prove: ${rel} is not built; run pnpm build first; nothing was run`,
        2,
      );
    }
  }
  // A built file can still fail to load (a package it imports, such as @fixora/platform-adapters or
  // @fixora/shared-types, is unbuilt): that is the same refusal, never a stack trace.
  const load = async (rel) => {
    try {
      return await import(pathToFileURL(join(root, rel)).href);
    } catch (error) {
      const code =
        typeof error?.code === 'string' && /^[A-Z_]+$/.test(error.code) ? ` (${error.code})` : '';
      throw new Refusal(
        `R2_PROOF prove: ${rel} cannot be loaded${code}; a package it imports may be unbuilt; run pnpm build first; nothing was run`,
        2,
      );
    }
  };
  const [storage, sigv4, config] = await Promise.all([
    load(STORAGE_DIST),
    load(SIGV4_DIST),
    load(CONFIG_DIST),
  ]);
  const loaded = {
    createR2ObjectStore: storage.createR2ObjectStore,
    verifyUpload: storage.verifyUpload,
    presignQuery: sigv4.presignQuery,
    SecretValue: config.SecretValue,
  };
  for (const [name, value] of Object.entries(loaded)) {
    if (typeof value !== 'function') {
      throw new Refusal(
        `R2_PROOF prove: the built packages do not export ${name}; run pnpm build`,
        2,
      );
    }
  }
  return loaded;
}

/** The runtime credential of an environment from its two variables; the values are never printed. */
export function credentialsOf(env, environment, accountId) {
  const names = credentialEnv(environment);
  const accessKey = typeof env[names.accessKey] === 'string' ? env[names.accessKey].trim() : '';
  const secretKey = typeof env[names.secretKey] === 'string' ? env[names.secretKey].trim() : '';
  if (accessKey === '' || secretKey === '') {
    throw new Refusal(
      `${names.accessKey} and ${names.secretKey} must both be set; nothing was run (D10)`,
      2,
    );
  }
  if (!/^[0-9a-f]{32}$/.test(accessKey)) {
    throw new Refusal(
      `${names.accessKey} is not 32 lower-case hexadecimal characters (the value is not printed); nothing was run`,
      2,
    );
  }
  if (accessKey === accountId) {
    throw new Refusal(
      `${names.accessKey} holds the account ID, not an access key id; nothing was run`,
      2,
    );
  }
  if (!/^[0-9a-f]{64}$/.test(secretKey)) {
    throw new Refusal(
      `${names.secretKey} is not 64 lower-case hexadecimal characters (the value is not printed); nothing was run`,
      2,
    );
  }
  return { accessKey, secretKey };
}

function storeFor(ctx, { accountId, bucket, credentials, fetchImpl = ctx.fetch }) {
  return ctx.storage.createR2ObjectStore({
    settings: {
      accountId,
      bucket,
      accessKeyId: new ctx.storage.SecretValue(credentials.accessKey),
      secretAccessKey: new ctx.storage.SecretValue(credentials.secretKey),
      signedUrlTtlSeconds: PROOF_TTL_SECONDS,
    },
    fetch: fetchImpl,
    now: ctx.now,
  });
}

/** One request; an unreachable endpoint is `status: undefined`, and nothing of the error is kept. */
async function send(fetchImpl, url, init) {
  try {
    const response = await fetchImpl(url, { redirect: 'error', ...init });
    return { status: response.status, headers: response.headers, response };
  } catch {
    return { status: undefined, headers: undefined, response: undefined };
  }
}

const statusLabel = (status) => (status === undefined ? 'no answer' : String(status));

/** The headers a client sends with a signed upload: `content-length` is set by `fetch` itself. */
const uploadHeaders = (headers) =>
  Object.fromEntries(Object.entries(headers).filter(([name]) => name !== 'content-length'));

/** The object's address without any query: what an unsigned request is sent to. */
const unsignedUrl = (signedUrl) => {
  const url = new URL(signedUrl);
  return `${url.origin}${url.pathname}`;
};

/** The signed link with its signature's last character changed (D13). */
export function tamperedUrl(signedUrl) {
  const url = new URL(signedUrl);
  const signature = url.searchParams.get('X-Amz-Signature') ?? '';
  const last = signature.slice(-1);
  url.searchParams.set('X-Amz-Signature', `${signature.slice(0, -1)}${last === '0' ? '1' : '0'}`);
  return url.href;
}

const proofKey = (ctx) => `${PROOF_PREFIX}/${ctx.uuid()}`;

function reporter(ctx, results) {
  return {
    pass(subject, message) {
      results.push(true);
      ctx.out(`${TAG} PASS ${subject}: ${message}`);
    },
    fail(code, subject, message) {
      results.push(false);
      ctx.out(`${TAG} FAIL ${code} ${subject}: ${message}`);
    },
  };
}

/** A negative: a refusal passes; anything else fails with `code`. */
function expectRefusal(report, code, subject, status) {
  if (isRefusal(status)) report.pass(subject, `refused (${String(status)})`);
  else
    report.fail(
      code,
      subject,
      `answered ${statusLabel(status)}; a refusal (a 4xx other than 404 and 412) was expected (D13)`,
    );
}

function objectLine(ctx, bucket, key, note) {
  ctx.out(`${TAG} OBJECT ${bucket}/${key} ${note}`);
}

/** The positive path, the negatives, the admin-reach observation and the preflight of one bucket. */
async function proveEnvironment(ctx, target, report) {
  const { config, credentials, origins } = target;
  const env = config.environment;
  const bucket = config.bucket.name;
  const store = storeFor(ctx, { accountId: config.account.id, bucket, credentials });
  const body = Buffer.from(PROOF_BODY_TEXT, 'utf8');
  const key = proofKey(ctx);
  const upload = store.signUpload({
    key,
    contentType: PROOF_CONTENT_TYPE,
    contentLength: body.length,
  });
  const sentAt = ctx.now().getTime();
  const put = await send(ctx.fetch, upload.url.reveal(), {
    method: 'PUT',
    headers: uploadHeaders(upload.headers),
    body,
  });
  const answeredAt = ctx.now().getTime();
  if (put.status !== 200) {
    report.fail(
      'R2_PROOF',
      `${env} signed PUT`,
      `answered ${statusLabel(put.status)}; the rest of the proof needs the object`,
    );
    return;
  }
  objectLine(
    ctx,
    bucket,
    key,
    `(${String(body.length)} bytes, ${PROOF_CONTENT_TYPE}; kept until the bucket is retired, D13)`,
  );
  report.pass(`${env} signed PUT`, 'answered 200');
  const serverDate = Date.parse(put.headers?.get('date') ?? '');
  const skewMs = Number.isFinite(serverDate)
    ? serverDate - Math.round((sentAt + answeredAt) / 2)
    : 0;
  ctx.out(
    Number.isFinite(serverDate)
      ? `${TAG} NOTE clock skew: R2's Date is ${(skewMs / 1000).toFixed(1)} s from the local clock (Date has one-second resolution)`
      : `${TAG} NOTE clock skew: R2 sent no Date header; the expired-link wait assumes none and checks R2's Date afterwards`,
  );

  try {
    const outcome = await ctx.storage.verifyUpload(
      store,
      { key, contentType: PROOF_CONTENT_TYPE, sizeBytes: body.length },
      { correlationId: 'fix-dep-005-prove', cancellation: AbortSignal.timeout(30_000) },
    );
    if (outcome?.outcome === 'verified') {
      report.pass(
        `${env} verifyUpload`,
        `verified (${String(body.length)} bytes, ${PROOF_CONTENT_TYPE}, entity tag ${outcome.etag === undefined ? 'absent' : 'present'})`,
      );
    } else {
      report.fail('R2_PROOF', `${env} verifyUpload`, `returned ${String(outcome?.outcome)}`);
    }
  } catch (error) {
    const code =
      typeof error?.code === 'string' && /^[A-Z_]+$/.test(error.code) ? error.code : 'an error';
    report.fail('R2_PROOF', `${env} verifyUpload`, `raised ${code}`);
  }

  const read = store.signRead({ key });
  const get = await send(ctx.fetch, read.url.reveal(), { method: 'GET' });
  let same = false;
  if (get.status === 200) {
    try {
      same = Buffer.from(await get.response.arrayBuffer()).equals(body);
    } catch {
      same = false;
    }
  }
  if (same) report.pass(`${env} signed GET`, 'answered 200 with the same bytes');
  else
    report.fail(
      'R2_PROOF',
      `${env} signed GET`,
      `answered ${statusLabel(get.status)}${get.status === 200 ? ' with other bytes' : ''}`,
    );

  const again = await send(ctx.fetch, upload.url.reveal(), {
    method: 'PUT',
    headers: uploadHeaders(upload.headers),
    body,
  });
  if (again.status === 412)
    report.pass(`${env} second PUT to the same key`, 'refused (412, if-none-match)');
  else
    report.fail(
      'R2_PROOF',
      `${env} second PUT to the same key`,
      `answered ${statusLabel(again.status)}; 412 was expected (if-none-match)`,
    );

  // Negatives (D13): a refusal is any 4xx other than 404 and 412; a 2xx fails the proof.
  const unsigned = await send(ctx.fetch, unsignedUrl(read.url.reveal()), { method: 'GET' });
  expectRefusal(report, 'R2_PUBLIC', `${env} unsigned GET`, unsigned.status);

  const tampered = await send(ctx.fetch, tamperedUrl(store.signRead({ key }).url.reveal()), {
    method: 'GET',
  });
  expectRefusal(report, 'R2_PROOF', `${env} tampered signature`, tampered.status);

  const typeKey = proofKey(ctx);
  const typed = store.signUpload({
    key: typeKey,
    contentType: PROOF_CONTENT_TYPE,
    contentLength: body.length,
  });
  const wrongType = await send(ctx.fetch, typed.url.reveal(), {
    method: 'PUT',
    headers: { ...uploadHeaders(typed.headers), 'content-type': 'application/octet-stream' },
    body,
  });
  expectRefusal(report, 'R2_PROOF', `${env} another content-type`, wrongType.status);
  if (wrongType.status >= 200 && wrongType.status < 300)
    objectLine(ctx, bucket, typeKey, '(written by a failed negative; kept, D13)');

  const sizeKey = proofKey(ctx);
  const sized = store.signUpload({
    key: sizeKey,
    contentType: PROOF_CONTENT_TYPE,
    contentLength: body.length,
  });
  const longer = await send(ctx.fetch, sized.url.reveal(), {
    method: 'PUT',
    headers: uploadHeaders(sized.headers),
    body: Buffer.concat([body, Buffer.from('+')]),
  });
  expectRefusal(report, 'R2_PROOF', `${env} one byte more than signed`, longer.status);
  if (longer.status >= 200 && longer.status < 300)
    objectLine(ctx, bucket, sizeKey, '(written by a failed negative; kept, D13)');

  const short = store.signRead({ key, expiresInSeconds: 1 });
  const expiresAtMs = short.expiresAt.getTime();
  const waitMs = expiryWaitMs({ expiresAtMs, nowMs: ctx.now().getTime(), skewMs });
  ctx.out(
    `${TAG} NOTE waiting ${String(Math.ceil(waitMs / 1000))} s for a 1 s link to be 15 s past its expiry on R2's clock`,
  );
  await ctx.sleep(waitMs);
  const expired = await send(ctx.fetch, short.url.reveal(), { method: 'GET' });
  if (!expiryShown(expired.headers?.get('date'), expiresAtMs)) {
    report.fail(
      'R2_PROOF',
      `${env} expired link`,
      `inconclusive: R2's Date does not show the link 15 s past its expiry (answered ${statusLabel(expired.status)})`,
    );
  } else {
    expectRefusal(report, 'R2_PROOF', `${env} expired link`, expired.status);
  }

  await observeAdminReach(ctx, target);
  await preflight(ctx, target, unsignedUrl(read.url.reveal()), origins, report);
}

/** D13 observation, never a gate: what the runtime credential gets on `ListBuckets` and `GetBucketCors`. */
async function observeAdminReach(ctx, target) {
  const { config, credentials } = target;
  const host = `${config.account.id}.r2.cloudflarestorage.com`;
  const signed = (path, query) =>
    `https://${host}${path}?${ctx.storage.presignQuery({
      method: 'GET',
      host,
      path,
      region: 'auto',
      service: 's3',
      accessKeyId: credentials.accessKey,
      secretAccessKey: credentials.secretKey,
      expiresInSeconds: 60,
      now: ctx.now(),
      query,
    })}`;
  const env = config.environment;
  const list = await send(ctx.fetch, signed('/', {}), { method: 'GET' });
  if (list.status >= 200 && list.status < 300) {
    let names;
    try {
      const text = await list.response.text();
      names = [...text.matchAll(/<Name>([^<]*)<\/Name>/g)].map((match) => match[1]);
    } catch {
      names = [];
    }
    const own = names.includes(config.bucket.name);
    ctx.out(
      `${TAG} OBSERVE ${env} runtime credential ListBuckets: answered ${String(list.status)}, ${String(names.length)} bucket(s), its own ${own ? 'included' : 'not included'}, ${String(names.length - (own ? 1 : 0))} other(s) (names not printed)`,
    );
  } else {
    ctx.out(
      `${TAG} OBSERVE ${env} runtime credential ListBuckets: answered ${statusLabel(list.status)}`,
    );
  }
  const cors = await send(ctx.fetch, signed(`/${config.bucket.name}`, { cors: '' }), {
    method: 'GET',
  });
  ctx.out(
    `${TAG} OBSERVE ${env} runtime credential GetBucketCors: answered ${statusLabel(cors.status)}`,
  );
}

/** D6: a bound origin's preflight gets `Access-Control-Allow-Origin`; an unbound one does not. */
async function preflight(ctx, target, objectUrl, origins, report) {
  const env = target.config.environment;
  const ask = (origin) =>
    send(ctx.fetch, objectUrl, {
      method: 'OPTIONS',
      headers: {
        Origin: origin,
        'Access-Control-Request-Method': 'PUT',
        'Access-Control-Request-Headers': 'content-type,if-none-match',
      },
    });
  const allowed = (answer) => answer.headers?.get('access-control-allow-origin') ?? null;
  let waited = 0;
  for (const origin of origins) {
    let answer = await ask(origin);
    while (allowed(answer) !== origin && waited < PREFLIGHT_RETRY_MS) {
      await ctx.sleep(PREFLIGHT_STEP_MS);
      waited += PREFLIGHT_STEP_MS;
      answer = await ask(origin);
    }
    if (allowed(answer) === origin) report.pass(`${env} preflight from ${origin}`, 'allowed');
    else
      report.fail(
        'R2_CORS',
        `${env} preflight from ${origin}`,
        `no matching Access-Control-Allow-Origin after ${String(waited / 1000)} s (D6)`,
      );
  }
  if (origins.length === 0)
    ctx.out(
      `${TAG} NOTE ${env}: no web role is bound, so no CORS rule; only the unbound preflight is sent`,
    );
  const other = await ask(UNBOUND_ORIGIN);
  // Judged by the header (D13), but only on a real answer: no answer or a 5xx shows nothing, and an
  // inconclusive step is never a pass.
  const answered = Number.isInteger(other.status) && other.status < 500;
  if (!answered)
    report.fail(
      'R2_PROOF',
      `${env} preflight from an unbound origin`,
      `inconclusive: answered ${statusLabel(other.status)}; the absence of Access-Control-Allow-Origin is not shown`,
    );
  else if (allowed(other) === null)
    report.pass(
      `${env} preflight from an unbound origin`,
      `no Access-Control-Allow-Origin (${String(other.status)})`,
    );
  else
    report.fail(
      'R2_CORS',
      `${env} preflight from an unbound origin`,
      'answered with Access-Control-Allow-Origin (D6)',
    );
}

/** D13 isolation, both directions, on objects that exist in each bucket. */
async function proveIsolation(ctx, targets, report) {
  const objects = new Map();
  const body = Buffer.from(PROOF_BODY_TEXT, 'utf8');
  for (const target of targets) {
    const { config, credentials } = target;
    const store = storeFor(ctx, {
      accountId: config.account.id,
      bucket: config.bucket.name,
      credentials,
    });
    const key = proofKey(ctx);
    const upload = store.signUpload({
      key,
      contentType: PROOF_CONTENT_TYPE,
      contentLength: body.length,
    });
    const put = await send(ctx.fetch, upload.url.reveal(), {
      method: 'PUT',
      headers: uploadHeaders(upload.headers),
      body,
    });
    if (put.status !== 200) {
      report.fail(
        'R2_PROOF',
        `${config.environment} own proof object`,
        `the signed PUT answered ${statusLabel(put.status)}; isolation needs an object in each bucket`,
      );
      return;
    }
    objectLine(
      ctx,
      config.bucket.name,
      key,
      `(${String(body.length)} bytes; written by its own credential for the isolation probe; kept, D13)`,
    );
    objects.set(config.environment, key);
  }
  const judge = (subject, status) => {
    const kind = classifyForeign(status);
    if (kind === 'refused') report.pass(subject, `refused (${String(status)})`);
    else if (kind === 'authorised')
      report.fail(
        'R2_ISOLATION',
        subject,
        `answered ${String(status)}: the request was authorised on the other environment's bucket (AC-01)`,
      );
    else
      report.fail('R2_PROOF', subject, `answered ${statusLabel(status)}; isolation is not shown`);
  };
  for (const [from, to] of [targets, [...targets].reverse()]) {
    const subject = `${from.config.environment} credential on the ${to.config.environment} bucket`;
    const key = objects.get(to.config.environment);
    const foreign = {
      accountId: to.config.account.id,
      bucket: to.config.bucket.name,
      credentials: from.credentials,
    };
    const store = storeFor(ctx, foreign);
    const get = await send(ctx.fetch, store.signRead({ key }).url.reveal(), { method: 'GET' });
    judge(`${subject}: GET`, get.status);
    let headStatus;
    const capture = async (url, init) => {
      const response = await ctx.fetch(url, init);
      headStatus = response.status;
      return response;
    };
    try {
      await storeFor(ctx, { ...foreign, fetchImpl: capture }).inspect(key, {
        correlationId: 'fix-dep-005-isolation',
        cancellation: AbortSignal.timeout(30_000),
      });
    } catch {
      // the status was captured; the adapter's own failure says nothing more here
    }
    judge(`${subject}: HEAD`, headStatus);
    const newKey = proofKey(ctx);
    const upload = store.signUpload({
      key: newKey,
      contentType: PROOF_CONTENT_TYPE,
      contentLength: body.length,
    });
    const put = await send(ctx.fetch, upload.url.reveal(), {
      method: 'PUT',
      headers: uploadHeaders(upload.headers),
      body,
    });
    judge(`${subject}: PUT`, put.status);
    if (put.status >= 200 && put.status < 300) {
      objectLine(
        ctx,
        to.config.bucket.name,
        newKey,
        `(written by the ${from.config.environment} credential: an isolation failure; kept, D13)`,
      );
    }
  }
}

async function proveMode(ctx, targets, isolation) {
  const results = [];
  const report = reporter(ctx, results);
  if (isolation) await proveIsolation(ctx, targets, report);
  else await proveEnvironment(ctx, targets[0], report);
  const failed = results.filter((ok) => !ok).length;
  ctx.out(
    failed === 0
      ? `${TAG} prove: pass (${String(results.length)} check(s))`
      : `${TAG} prove: ${String(failed)} of ${String(results.length)} check(s) failed`,
  );
  return failed === 0 ? 0 : 1;
}

// ---------------------------------------------------------------------------------------------
// Configuration loading and the entry point
// ---------------------------------------------------------------------------------------------

/** Every `deploy/cloudflare/r2/*.json` of the repository, with injected ones in their place. */
function loadSet(base, injected) {
  const dir = join(base, R2_CONFIG_DIR);
  const entries = new Map();
  if (existsSync(dir)) {
    for (const name of readdirSync(dir)
      .filter((file) => file.endsWith('.json'))
      .sort()) {
      try {
        entries.set(name, JSON.parse(readFileSync(join(dir, name), 'utf8')));
      } catch {
        throw new Refusal(`${R2_CONFIG_DIR}/${name} cannot be read as JSON; nothing was run`, 2);
      }
    }
  }
  for (const [environment, config] of Object.entries(injected ?? {})) {
    entries.set(`${environment}.json`, structuredClone(config));
  }
  return entries;
}

/**
 * The rules of the target configuration, of every other file of `r2/` (each named by its file, so a
 * production file, an expiry entry or a key in a file not targeted still stops the run), and of the
 * whole set; resolves to the findings.
 */
function ruleFindings(config, fileName, set, origins) {
  const others = [...set].filter(([name]) => name !== fileName);
  return [
    ...checkR2Config(config, { fileName }),
    ...others.flatMap(([name, entry]) =>
      checkR2Config(entry, { fileName: name }).map((item) =>
        finding(item.code, `${R2_CONFIG_DIR}/${name} ${item.subject}`, item.message),
      ),
    ),
    ...checkR2Set(
      [...others, [fileName, config]].map(([name, entry]) => ({ fileName: name, config: entry })),
    ),
    ...checkOrigins(origins),
  ];
}

/**
 * Runs one mode; resolves to the exit code. `fetch`, `env`, `configs` (by environment),
 * `zoneConfigs` (by environment), `storage`, `now`, `sleep` and `uuid` are injected by the tests;
 * `out` is the only output channel.
 */
export async function main(
  argv,
  {
    fetch: fetchImpl = globalThis.fetch,
    env = process.env,
    out = console.log,
    root = REPO_ROOT,
    configs: injectedConfigs,
    zoneConfigs = {},
    storage: injectedStorage,
    now = () => new Date(),
    sleep = (ms) => new Promise((done) => setTimeout(done, ms)),
    uuid = randomUUID,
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
        isolation: { type: 'boolean' },
      },
    });
  } catch (error) {
    out(`${TAG} ERROR ${error.message}`);
    return 2;
  }
  const [mode, ...rest] = parsed.positionals;
  const usage = `${TAG} ERROR usage: r2.mjs ${MODES.join('|')} [--environment <name> | --config <path>] [--root <dir>]; prove --isolation`;
  const { config: configArg, environment: environmentArg, isolation = false } = parsed.values;
  if (
    !MODES.includes(mode) ||
    rest.length > 0 ||
    (configArg !== undefined && environmentArg !== undefined) ||
    (isolation && (mode !== 'prove' || configArg !== undefined || environmentArg !== undefined))
  ) {
    out(usage);
    return 2;
  }
  if (environmentArg !== undefined && !R2_ENVIRONMENTS.includes(environmentArg)) {
    out(`${TAG} ERROR --environment must be ${R2_ENVIRONMENTS.join(' or ')}`);
    return 2;
  }
  const base = resolve(parsed.values.root ?? root);
  try {
    let set;
    try {
      set = loadSet(base, injectedConfigs);
    } catch (error) {
      if (typeof error?.exitCode === 'number') throw error;
      throw new Refusal('the R2 configurations cannot be read; nothing was run', 2);
    }
    const environments = isolation ? ['development', 'staging'] : [environmentArg ?? 'development'];
    const targets = [];
    for (const environment of environments) {
      let fileName = `${environment}.json`;
      let config;
      if (configArg !== undefined) {
        fileName = basename(configArg);
        try {
          config = JSON.parse(readFileSync(resolve(base, configArg), 'utf8'));
        } catch {
          throw new Refusal('the configuration cannot be read as JSON; nothing was run', 2);
        }
      } else {
        config = set.get(fileName);
        if (config === undefined) {
          throw new Refusal(`${r2ConfigPathOf(environment)} does not exist; nothing was run`, 2);
        }
      }
      let origins = [];
      if (R2_ENVIRONMENTS.includes(config?.environment)) {
        try {
          ({ origins } = corsOriginsOf(base, config.environment, {
            zoneConfig: zoneConfigs[config.environment],
          }));
        } catch {
          throw new Refusal(
            `the zone file or the Deployment Manifest cannot be read for the CORS origins; nothing was run`,
            2,
          );
        }
      }
      const findings = ruleFindings(config, fileName, set, origins);
      if (findings.length > 0) {
        for (const item of findings) out(`${TAG} FAIL ${formatFinding(item)}`);
        out(
          `${TAG} the configuration breaks ${String(findings.length)} rule(s); nothing was called`,
        );
        return 1;
      }
      if (config.account.id === null) {
        throw new Refusal(
          `R2_IDS account: no account is configured in ${fileName}; nothing was run (OD-DEP-005-01)`,
          2,
        );
      }
      if (config.bucket.locationHint === null) {
        throw new Refusal(
          `R2_LOCATION bucket.locationHint: the Production location is not set in ${fileName}; nothing was run (OD-W11-03, FIX-DEP-003 D-8)`,
          2,
        );
      }
      targets.push({ config, origins, desired: desiredCors(config, origins) });
    }
    const label = isolation ? 'development and staging' : targets[0].config.environment;
    out(
      `${TAG} RUN ${mode}${isolation ? ' --isolation' : ''} ${label} at ${now().toISOString()} (record it with the commit hash, D4)`,
    );

    if (mode === 'prove') {
      for (const target of targets) {
        target.credentials = credentialsOf(
          env,
          target.config.environment,
          target.config.account.id,
        );
      }
      const storage = injectedStorage ?? (await loadStorage(base));
      return await proveMode(
        { fetch: fetchImpl, storage, now, sleep, uuid, out },
        targets,
        isolation,
      );
    }

    const token = env[TOKEN_ENV];
    if (typeof token !== 'string' || token.trim() === '') {
      throw new Refusal(`${TOKEN_ENV} is not set; nothing was run (D9)`, 2);
    }
    const [target] = targets;
    const client = createClient(fetchImpl, token.trim());
    const live = await bucketGuard(client, target.config);
    const state = { ...target, client, live };
    if (mode === 'verify') return await verifyMode(state, out);
    return await applyOrPlan(mode, state, out);
  } catch (error) {
    if (typeof error?.exitCode !== 'number') throw error;
    out(`${TAG} ${error.exitCode === 2 ? 'REFUSED' : 'FAIL'} ${error.message}`);
    return error.exitCode;
  }
}

/** Every finding code the rules and this script may report (re-exported for the tests). */
export { R2_CODES };

const invokedDirectly =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) process.exitCode = await main(process.argv.slice(2));
