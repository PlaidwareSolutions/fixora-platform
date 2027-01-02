import type { webcrypto } from 'node:crypto';

import { ConfigError, defineSection, field } from '@fixora/platform-config';
import { configFindingsOf, factsOf } from '@fixora/platform-observability/error-line';

type CryptoKey = webcrypto.CryptoKey;

/**
 * `@fixora/platform-security/edge-access` (FIX-SEC-005 Part 3; ADR-0015 decisions 2 and 3): the
 * origin's check that a request to a staff application came through the edge's identity gate. The
 * edge signs an assertion (a JWT) for every request it lets through; the origin verifies it on every
 * request and refuses a request without a valid one, so a request that goes around the edge, straight
 * to the hosting platform's address, is answered with nothing. This is defence in depth in front of,
 * never instead of, the application's own sign-in, second factor and session rules.
 *
 * A vendor-neutral port (`EdgeAccessVerifier`) with the Cloudflare Access adapter on an injected
 * `fetch` and Node's Web Crypto: no SDK and no JWT library. Server-only. It logs nothing, and no
 * part of an assertion, a key or an identity leaves it: a refusal is one of a closed set of reasons.
 */

/** Why an assertion was not accepted. Closed: nothing of the assertion itself is ever reported. */
export const EDGE_ACCESS_REFUSALS = [
  'missing',
  'malformed',
  'algorithm',
  'unknown_key',
  'signature',
  'issuer',
  'audience',
  'expired',
  'not_yet_valid',
  'keys_unavailable',
  'not_configured',
] as const;
export type EdgeAccessRefusal = (typeof EDGE_ACCESS_REFUSALS)[number];

export type EdgeAccessVerdict =
  { readonly kind: 'allowed' } | { readonly kind: 'refused'; readonly reason: EdgeAccessRefusal };

export interface EdgeAccessVerifier {
  /** A short label for diagnostics; never a branching key. */
  readonly name: string;
  /** The request header the edge puts its assertion in, lower case. */
  readonly header: string;
  /** Never throws: every failure is a refusal. */
  verify(assertion: string | null | undefined): Promise<EdgeAccessVerdict>;
}

const refused = (reason: EdgeAccessRefusal): EdgeAccessVerdict => ({ kind: 'refused', reason });
const ALLOWED: EdgeAccessVerdict = Object.freeze({ kind: 'allowed' });

// the Cloudflare Access adapter --------------------------------------------------------------------

export const CLOUDFLARE_ACCESS_HEADER = 'cf-access-jwt-assertion';
/** A team domain as Cloudflare names it: one label under `cloudflareaccess.com`, nothing else. */
export const CLOUDFLARE_TEAM_DOMAIN_PATTERN =
  /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.cloudflareaccess\.com$/;
/** An Access application's audience tag. */
export const CLOUDFLARE_AUDIENCE_PATTERN = /^[0-9a-f]{64}$/;

/**
 * Implementation bounds, not policy. An assertion longer than this is not parsed. The signing keys
 * are read again after an hour, and at most once a minute when an assertion names a key that is not
 * held (the edge rotates its keys and publishes the next one ahead of use). Keys that could not be
 * read again stay in use: an outage of the key endpoint does not close the application to staff
 * whose assertions the held keys still verify. Sixty seconds of clock difference are tolerated.
 */
export const MAX_ASSERTION_LENGTH = 8192;
export const KEYS_MAX_AGE_MS = 60 * 60 * 1000;
export const KEYS_MIN_REFETCH_MS = 60 * 1000;
/** While no key is held at all (a failed first read), the next read is tried sooner. */
export const KEYS_EMPTY_RETRY_MS = 5 * 1000;
export const KEYS_FETCH_TIMEOUT_MS = 5000;
export const MAX_KEYS = 16;
export const CLOCK_TOLERANCE_SECONDS = 60;

export interface CloudflareAccessOptions {
  /** `<team>.cloudflareaccess.com`: where the signing keys are published and who issues. */
  readonly teamDomain: string;
  /** The audience tag of this application's Access application. */
  readonly audience: string;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const BASE64URL = /^[A-Za-z0-9_-]+$/;

function jsonOf(segment: string): Readonly<Record<string, unknown>> | undefined {
  if (!BASE64URL.test(segment)) return undefined;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

const isSeconds = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;

const RSA = Object.freeze({ name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' });

async function importKeys(body: unknown): Promise<Map<string, CryptoKey>> {
  const keys = new Map<string, CryptoKey>();
  const listed = isRecord(body) && Array.isArray(body.keys) ? body.keys : [];
  for (const jwk of listed.slice(0, MAX_KEYS)) {
    if (!isRecord(jwk)) continue;
    const { kid, kty, n, e, alg, use } = jwk;
    if (typeof kid !== 'string' || kid === '' || kty !== 'RSA') continue;
    if (typeof n !== 'string' || typeof e !== 'string') continue;
    if ((alg !== undefined && alg !== 'RS256') || (use !== undefined && use !== 'sig')) continue;
    try {
      keys.set(
        kid,
        await crypto.subtle.importKey('jwk', { kty: 'RSA', n, e, alg: 'RS256' }, RSA, false, [
          'verify',
        ]),
      );
    } catch {
      // a key that cannot be imported is not a key
    }
  }
  return keys;
}

/**
 * The verifier of Cloudflare Access assertions for one application: RS256 only, a signature by a
 * key the team's own endpoint publishes, the team as issuer, this application's audience tag, and
 * the assertion's own validity window. Throws on a team domain or an audience that is not one,
 * naming the option and never its value.
 */
export function createCloudflareAccessVerifier(
  options: CloudflareAccessOptions,
): EdgeAccessVerifier {
  const { teamDomain, audience } = options;
  if (!CLOUDFLARE_TEAM_DOMAIN_PATTERN.test(teamDomain)) {
    throw new TypeError('createCloudflareAccessVerifier: teamDomain is not a team domain');
  }
  if (!CLOUDFLARE_AUDIENCE_PATTERN.test(audience)) {
    throw new TypeError('createCloudflareAccessVerifier: audience is not an audience tag');
  }
  const fetchImpl = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const issuer = `https://${teamDomain}`;
  const keysUrl = `${issuer}/cdn-cgi/access/certs`;

  let keys = new Map<string, CryptoKey>();
  let readAt: number | undefined;
  let triedAt: number | undefined;
  let reading: Promise<void> | undefined;

  async function read(): Promise<void> {
    triedAt = now();
    try {
      const response = await fetchImpl(keysUrl, {
        redirect: 'error',
        // never a cached answer: a rotated key set is read from the edge itself
        cache: 'no-store',
        signal: AbortSignal.timeout(KEYS_FETCH_TIMEOUT_MS),
        headers: { accept: 'application/json' },
      });
      if (!response.ok) return;
      const next = await importKeys(await response.json());
      // an answer with no usable key never replaces keys that are held
      if (next.size === 0) return;
      keys = next;
      readAt = now();
    } catch {
      // the held keys stay
    }
  }

  /** One read at a time, shared by every request that waits for it. */
  function readOnce(): Promise<void> {
    reading ??= read().finally(() => {
      reading = undefined;
    });
    return reading;
  }

  async function keyOf(kid: string): Promise<CryptoKey | undefined> {
    const at = now();
    const stale = readAt === undefined || at - readAt >= KEYS_MAX_AGE_MS;
    if (stale || !keys.has(kid)) {
      // a read in flight is waited for by every request that needs one (a cold start answers its
      // first requests together); only the start of a new read is bounded
      const wait = keys.size === 0 ? KEYS_EMPTY_RETRY_MS : KEYS_MIN_REFETCH_MS;
      if (reading !== undefined) await reading;
      else if (triedAt === undefined || at - triedAt >= wait) await readOnce();
    }
    return keys.get(kid);
  }

  return Object.freeze({
    name: 'cloudflare-access',
    header: CLOUDFLARE_ACCESS_HEADER,
    async verify(assertion: string | null | undefined): Promise<EdgeAccessVerdict> {
      try {
        if (assertion === null || assertion === undefined || assertion === '') {
          return refused('missing');
        }
        if (assertion.length > MAX_ASSERTION_LENGTH) return refused('malformed');
        const parts = assertion.split('.');
        const [head, body, signature] = parts;
        if (parts.length !== 3 || head === undefined || body === undefined) {
          return refused('malformed');
        }
        if (signature === undefined || !BASE64URL.test(signature)) return refused('malformed');
        const header = jsonOf(head);
        const claims = jsonOf(body);
        if (header === undefined || claims === undefined) return refused('malformed');
        if (header.alg !== 'RS256') return refused('algorithm');
        if (typeof header.kid !== 'string' || header.kid === '') return refused('malformed');

        const key = await keyOf(header.kid);
        if (key === undefined) return refused(keys.size === 0 ? 'keys_unavailable' : 'unknown_key');
        const signed = await crypto.subtle.verify(
          RSA,
          key,
          Buffer.from(signature, 'base64url'),
          Buffer.from(`${head}.${body}`, 'utf8'),
        );
        if (!signed) return refused('signature');

        // only a signed assertion's claims are read
        if (claims.iss !== issuer) return refused('issuer');
        const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
        if (!audiences.includes(audience)) return refused('audience');
        const seconds = Math.floor(now() / 1000);
        if (!isSeconds(claims.exp)) return refused('malformed');
        if (claims.exp + CLOCK_TOLERANCE_SECONDS <= seconds) return refused('expired');
        for (const from of [claims.nbf, claims.iat]) {
          if (from === undefined) continue;
          if (!isSeconds(from)) return refused('malformed');
          if (from - CLOCK_TOLERANCE_SECONDS > seconds) return refused('not_yet_valid');
        }
        return ALLOWED;
      } catch {
        return refused('malformed');
      }
    },
  });
}

// configuration ------------------------------------------------------------------------------------

const OWNER = 'FIX-SEC-005';

/** The two server-only keys of a staff application's edge check. Never browser-bound; not secrets. */
export const staffEdgeAccessSection = defineSection('staff_edge_access', {
  STAFF_EDGE_ACCESS_TEAM_DOMAIN: field
    .string({
      description:
        'The Cloudflare Zero Trust team domain (<team>.cloudflareaccess.com) whose Access gate stands in front of this staff application (ADR-0015). Set together with STAFF_EDGE_ACCESS_AUDIENCE; required on every deployed service',
      owner: OWNER,
    })
    .optional(),
  STAFF_EDGE_ACCESS_AUDIENCE: field
    .string({
      description:
        "The audience tag (64 hexadecimal characters) of this application's own Cloudflare Access application: an assertion issued for another application is refused. Set together with STAFF_EDGE_ACCESS_TEAM_DOMAIN",
      owner: OWNER,
    })
    .optional(),
});

export interface StaffEdgeAccessKeys {
  readonly STAFF_EDGE_ACCESS_TEAM_DOMAIN?: string | undefined;
  readonly STAFF_EDGE_ACCESS_AUDIENCE?: string | undefined;
}

/**
 * What the origin does with a request:
 * - `verify`: both keys are set; every request needs a valid assertion.
 * - `closed`: no key is set where one is required; every request is refused. This is every deployed
 *   service, and every environment but Development, so a staff application that reaches the hosting
 *   platform without its edge gate answers nobody.
 * - `open`: no key is set on a local machine in Development (the browser suite, a developer).
 */
export type StaffEdgeAccessSettings =
  | { readonly mode: 'verify'; readonly teamDomain: string; readonly audience: string }
  | { readonly mode: 'closed' }
  | { readonly mode: 'open' };

export interface StaffEdgeAccessContext {
  readonly appEnv: 'development' | 'staging' | 'production';
  /** Whether the process runs on the hosting platform (its own runtime marker). */
  readonly deployed: boolean;
}

const settingRefused = (
  key: keyof StaffEdgeAccessKeys,
  code: 'CONFIG_MISSING' | 'CONFIG_INVALID',
  message: string,
): ConfigError =>
  new ConfigError([{ code, section: staffEdgeAccessSection.name, key, message, owner: OWNER }]);

/** Throws a `ConfigError`, naming keys and never values, when one key is set without the other or is not well formed. */
export function staffEdgeAccessSettingsFrom(
  keys: StaffEdgeAccessKeys,
  context: StaffEdgeAccessContext,
): StaffEdgeAccessSettings {
  const teamDomain = keys.STAFF_EDGE_ACCESS_TEAM_DOMAIN;
  const audience = keys.STAFF_EDGE_ACCESS_AUDIENCE;
  const hasTeam = teamDomain !== undefined && teamDomain !== '';
  const hasAudience = audience !== undefined && audience !== '';
  if (hasTeam !== hasAudience) {
    throw settingRefused(
      hasTeam ? 'STAFF_EDGE_ACCESS_AUDIENCE' : 'STAFF_EDGE_ACCESS_TEAM_DOMAIN',
      'CONFIG_MISSING',
      'and the other STAFF_EDGE_ACCESS_* key are set together or not at all',
    );
  }
  if (!hasTeam || !hasAudience) {
    return context.appEnv === 'development' && !context.deployed
      ? { mode: 'open' }
      : { mode: 'closed' };
  }
  if (!CLOUDFLARE_TEAM_DOMAIN_PATTERN.test(teamDomain)) {
    throw settingRefused(
      'STAFF_EDGE_ACCESS_TEAM_DOMAIN',
      'CONFIG_INVALID',
      'is not a <team>.cloudflareaccess.com domain',
    );
  }
  if (!CLOUDFLARE_AUDIENCE_PATTERN.test(audience)) {
    throw settingRefused('STAFF_EDGE_ACCESS_AUDIENCE', 'CONFIG_INVALID', 'is not an audience tag');
  }
  return { mode: 'verify', teamDomain, audience };
}

// the request guard --------------------------------------------------------------------------------

export interface StaffEdgeAccessGuardOptions {
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
  /** Told the closed reason of every refusal, for a log line or a counter. Never the assertion. */
  readonly onRefused?: (reason: EdgeAccessRefusal) => void;
}

/** The answer to a request without a valid assertion; `undefined` lets the request through. */
export type StaffEdgeAccessGuard = (headers: Headers) => Promise<Response | undefined>;

function refusal(status: 403 | 503): Response {
  return new Response(status === 403 ? 'Forbidden' : 'Service Unavailable', {
    status,
    headers: {
      'cache-control': 'no-store',
      'content-type': 'text/plain; charset=utf-8',
      'x-content-type-options': 'nosniff',
    },
  });
}

/**
 * The guard a staff application's request hook runs first on every request. A refusal says nothing
 * of why: 403, or 503 when the signing keys could not be read at all (the request may be good).
 */
export function createStaffEdgeAccessGuard(
  settings: StaffEdgeAccessSettings,
  options: StaffEdgeAccessGuardOptions = {},
): StaffEdgeAccessGuard {
  if (settings.mode === 'open') return () => Promise.resolve(undefined);
  const report = (reason: EdgeAccessRefusal): void => {
    try {
      options.onRefused?.(reason);
    } catch {
      // a reporter that throws never lets a request through or changes its answer
    }
  };
  if (settings.mode === 'closed') {
    return () => {
      report('not_configured');
      return Promise.resolve(refusal(403));
    };
  }
  const verifier = createCloudflareAccessVerifier({
    teamDomain: settings.teamDomain,
    audience: settings.audience,
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  return async (headers) => {
    const verdict = await verifier.verify(headers.get(verifier.header));
    if (verdict.kind === 'allowed') return undefined;
    report(verdict.reason);
    return refusal(verdict.reason === 'keys_unavailable' ? 503 : 403);
  };
}

interface HeldGuard {
  readonly guard: StaffEdgeAccessGuard;
}

const APP_NAME = /^[a-z][a-z0-9-]{0,31}$/;

/**
 * The process-wide guard of one application, built on first use and kept on `globalThis` so every
 * bundle of the process shares its signing keys. A build that throws (a misconfiguration) is not
 * kept: the caller answers that request closed and the next one tries again.
 */
export function heldStaffEdgeAccessGuard(
  appName: string,
  build: () => StaffEdgeAccessGuard,
): StaffEdgeAccessGuard {
  if (!APP_NAME.test(appName)) {
    throw new TypeError('heldStaffEdgeAccessGuard: appName must be a short name');
  }
  const key = Symbol.for(`fixora.${appName}.staff-edge-access`);
  const holder = globalThis as unknown as Record<symbol, HeldGuard | undefined>;
  const held = holder[key] ?? { guard: build() };
  holder[key] = held;
  return held.guard;
}

/** Test seam: forgets an application's held guard, so the next request builds it again. */
export function dropHeldStaffEdgeAccessGuard(appName: string): void {
  const holder = globalThis as unknown as Record<symbol, HeldGuard | undefined>;
  holder[Symbol.for(`fixora.${appName}.staff-edge-access`)] = undefined;
}

/**
 * A reporter that writes one structured warning per refusal reason at most every ten seconds, with
 * how many requests it stands for, so a flood of refused requests is not a flood of log lines. The
 * line holds the service, the closed reason and a count: nothing of any request. The count held
 * since the last line is written with the next refusal of that reason, not on a timer: a burst
 * followed by silence is reported by its first line alone.
 */
export const REFUSAL_LOG_INTERVAL_MS = 10_000;
export function createRefusalLog(
  service: string,
  write: (line: string) => void,
  now: () => number = Date.now,
): (reason: EdgeAccessRefusal) => void {
  const seen = new Map<EdgeAccessRefusal, { at: number; held: number }>();
  return (reason) => {
    const at = now();
    const last = seen.get(reason);
    if (last !== undefined && at - last.at < REFUSAL_LOG_INTERVAL_MS) {
      last.held += 1;
      return;
    }
    seen.set(reason, { at, held: 0 });
    write(
      JSON.stringify({
        level: 'warn',
        event: 'staff_edge_access_refused',
        service,
        reason,
        requests: 1 + (last?.held ?? 0),
      }),
    );
  };
}

/** The answer of a request hook whose guard could not be built: closed, with no detail. */
export const staffEdgeAccessMisconfigured = (): Response => refusal(403);

/**
 * A reporter of a guard that could not be built (one key without the other, a value that is not
 * one): one structured error line at most every ten seconds. It names the error's class and, for a
 * configuration error, the code and the key of each finding; never the error's own text.
 */
export function createMisconfigurationLog(
  service: string,
  write: (line: string) => void,
  now: () => number = Date.now,
): (error: unknown) => void {
  let last: number | undefined;
  return (error) => {
    const at = now();
    if (last !== undefined && at - last < REFUSAL_LOG_INTERVAL_MS) return;
    last = at;
    write(
      JSON.stringify({
        level: 'error',
        event: 'staff_edge_access_misconfigured',
        service,
        ...factsOf(error),
        ...configFindingsOf(error),
      }),
    );
  };
}
