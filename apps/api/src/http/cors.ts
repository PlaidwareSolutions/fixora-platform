import { type AppEnvironment, ConfigError } from '@fixora/platform-config';
import { IDEMPOTENCY_KEY_HEADER } from '@fixora/platform-idempotency';
import { CORRELATION_HEADERS } from '@fixora/platform-observability';

import { CLIENT_HEADERS } from './client-headers.js';
import type { HeaderGetter } from './headers.js';
import { API_PREFIX } from './router.js';

/**
 * The cross-origin policy of the API (FIX-SEC-002, decisions D8 and D9; the owner's scope addition of
 * 2026-10-31). Pure parsing and evaluation: the pipeline decides when it applies and writes the
 * headers. It applies to `/api/v1` only; `/health` and `/webhooks` are not called from a browser and
 * keep their behaviour. A browser origin is never authority: it only decides whether the browser may
 * read an answer, and every request is still authenticated and authorised as before (D7).
 */

/** The configured origins: exact serialised origins, or none at all (`none`). Frozen. */
export interface CorsPolicy {
  readonly origins: ReadonlySet<string>;
}

/** The policy that allows no origin: what `none` loads to, and what the pipeline applies without one. */
export const NO_CORS_ORIGINS: CorsPolicy = Object.freeze({
  origins: Object.freeze(new Set<string>()),
});

/** The configuration value that allows no origin (an explicit deny, never a default). */
export const CORS_NONE = 'none';

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

/** The requirement that owns the setting: the field of the `api` section names it too. */
export const CORS_OWNER = 'FIX-SEC-002';

function refuse(message: string): never {
  throw new ConfigError([
    {
      code: 'CONFIG_INVALID',
      section: 'api',
      key: 'API_CORS_ALLOWED_ORIGINS',
      message,
      owner: CORS_OWNER,
    },
  ]);
}

/**
 * Parses `API_CORS_ALLOWED_ORIGINS` (decision D8): the literal `none`, or a comma-separated list of
 * exact serialised origins (`new URL(o).origin === o`: scheme, lower-case host, port only when not the
 * default; no path, trailing slash, query, fragment or userinfo). `*`, `null` and a duplicate are
 * refused; an origin is `https`, except an `http` loopback origin when `APP_ENV` is `development`.
 * Space around a comma is ignored. A refusal is a `ConfigError` naming the key and the item's position,
 * never a value, so a start-up failure does not print configuration.
 */
export function parseCorsOrigins(raw: string, environment: AppEnvironment): CorsPolicy {
  if (typeof raw !== 'string') refuse('must be text');
  if (raw.trim() === CORS_NONE) return NO_CORS_ORIGINS;
  const origins = new Set<string>();
  for (const [index, item] of raw.split(',').entries()) {
    const candidate = item.trim();
    const position = `item ${String(index + 1)}`;
    if (candidate === CORS_NONE) {
      refuse(`"none" stands alone; ${position} combines it with origins`);
    }
    if (candidate === '*' || candidate === 'null') {
      refuse(`${position} is a wildcard or the null origin; name each origin`);
    }
    let url: URL;
    try {
      url = new URL(candidate);
    } catch {
      refuse(`${position} is not an origin (scheme://host[:port])`);
    }
    if (url.username !== '' || url.password !== '') {
      refuse(`${position} carries userinfo; an origin has none`);
    }
    // new URL keeps '*' in a host, so a wildcard host would start the API with an entry no browser sends
    if (url.hostname.includes('*')) {
      refuse(`${position} is a wildcard or the null origin; name each origin`);
    }
    if (url.origin !== candidate) {
      refuse(
        `${position} is not an exact serialised origin (lower-case scheme://host[:port], no path, trailing slash, query or fragment)`,
      );
    }
    const loopbackHttp =
      url.protocol === 'http:' && environment === 'development' && LOOPBACK_HOSTS.has(url.hostname);
    if (url.protocol !== 'https:' && !loopbackHttp) {
      refuse(
        `${position} must be https (http only for a loopback origin when APP_ENV is development)`,
      );
    }
    if (origins.has(candidate)) refuse(`${position} is a duplicate`);
    origins.add(candidate);
  }
  return Object.freeze({ origins: Object.freeze(origins) });
}

/**
 * The request headers a preflight may ask for (decision D9): exactly the headers the API reads, from
 * the constants that name them, so a header added to the API without being added here is caught by
 * the drift test. Lower case, as Node exposes header names.
 */
export const CORS_ALLOWED_REQUEST_HEADERS: readonly string[] = Object.freeze([
  'authorization',
  'content-type',
  IDEMPOTENCY_KEY_HEADER,
  ...Object.values(CORRELATION_HEADERS),
  ...Object.values(CLIENT_HEADERS),
  // a fetch-based status-stream client resends it on reconnect; the stream ignores its value
  'last-event-id',
]);

/** The response headers a browser script may read beyond the safelisted ones (decision D9). */
export const CORS_EXPOSED_HEADERS: readonly string[] = Object.freeze([
  ...Object.values(CORRELATION_HEADERS),
  'idempotency-replayed',
  'retry-after',
]);

/** A cached answer depends on the origin, so every `/api/v1` response says so. */
export const VARY_ORIGIN = 'Origin';
/** A preflight answer also depends on what it asked for. */
export const PREFLIGHT_VARY =
  'Origin, Access-Control-Request-Method, Access-Control-Request-Headers';

/** Whether the cross-origin policy applies to a request path: `/api/v1` and below, nothing else. */
export function corsApplies(pathname: string): boolean {
  return pathname === API_PREFIX || pathname.startsWith(`${API_PREFIX}/`);
}

/** A preflight: `OPTIONS` with an `Origin` and an `Access-Control-Request-Method` (Fetch standard). */
export function isPreflight(method: string, header: HeaderGetter): boolean {
  return (
    method === 'OPTIONS' &&
    header('origin') !== undefined &&
    header('access-control-request-method') !== undefined
  );
}

export function isAllowedOrigin(policy: CorsPolicy, origin: string | undefined): boolean {
  return origin !== undefined && policy.origins.has(origin);
}

/**
 * The CORS headers of an actual (non-preflight) `/api/v1` response: an allowed origin is echoed with
 * the exposed headers; any other origin, or none, is served normally without them (no blanket
 * refusal). `Vary: Origin` either way. Never `Allow-Credentials`: the API takes a bearer header, no
 * cookie.
 */
export function actualCorsHeaders(
  policy: CorsPolicy,
  origin: string | undefined,
): Readonly<Record<string, string>> {
  if (origin === undefined || !isAllowedOrigin(policy, origin)) return { vary: VARY_ORIGIN };
  return {
    'access-control-allow-origin': origin,
    'access-control-expose-headers': CORS_EXPOSED_HEADERS.join(', '),
    vary: VARY_ORIGIN,
  };
}

/** Why a preflight was refused, for `details.reason` and the log line. */
export type PreflightRefusal = 'origin' | 'not-found' | 'method' | 'headers';

export type PreflightDecision =
  | { readonly kind: 'allowed'; readonly headers: Readonly<Record<string, string>> }
  | { readonly kind: 'refused'; readonly reason: PreflightRefusal };

/**
 * The header names a preflight asks for: `Access-Control-Request-Headers` split on commas, trimmed
 * and lower-cased; empty items dropped. `null` when a name is not an HTTP token.
 */
function requestedHeaders(raw: string | undefined): string[] | null {
  if (raw === undefined) return [];
  const names = raw
    .split(',')
    .map((name) => name.trim().toLowerCase())
    .filter((name) => name !== '');
  return names.every((name) => /^[!#$%&'*+.^_`|~0-9a-z-]+$/.test(name)) ? names : null;
}

/**
 * Evaluates a preflight (decision D9) in order: the origin, the path (`methods` is `null` when no
 * route has it), the requested method (`HEAD` answered by `GET` unless the path refuses it), the
 * requested headers. Allowed answers echo the origin, list the path's methods and the requested
 * headers; there is no `Max-Age` (left to the first web-app API requirement) and no
 * `Allow-Credentials`.
 */
export function evaluatePreflight(
  policy: CorsPolicy,
  header: HeaderGetter,
  methods: readonly string[] | null,
): PreflightDecision {
  const origin = header('origin');
  if (origin === undefined || !isAllowedOrigin(policy, origin)) {
    return { kind: 'refused', reason: 'origin' };
  }
  if (methods === null) return { kind: 'refused', reason: 'not-found' };
  const method = header('access-control-request-method');
  if (method === undefined || !methods.includes(method)) {
    return { kind: 'refused', reason: 'method' };
  }
  const names = requestedHeaders(header('access-control-request-headers'));
  if (names === null || names.some((name) => !CORS_ALLOWED_REQUEST_HEADERS.includes(name))) {
    return { kind: 'refused', reason: 'headers' };
  }
  const headers: Record<string, string> = {
    'access-control-allow-origin': origin,
    'access-control-allow-methods': methods.join(', '),
    vary: PREFLIGHT_VARY,
  };
  if (names.length > 0) headers['access-control-allow-headers'] = [...new Set(names)].join(', ');
  return { kind: 'allowed', headers: Object.freeze(headers) };
}
