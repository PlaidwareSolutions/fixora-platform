import { SecretValue } from '@fixora/platform-config';
import { isRecord } from '@fixora/shared-types';

import { type LogObject, type LogValue, isReservedLogKey } from './record.js';

/**
 * Internal normalisation and redaction of everything a log line carries besides its structural
 * fields (approved decisions S-7, S-10 and S-11). Two jobs:
 *
 * 1. Make any runtime value JSON-safe without ever throwing: a JavaScript caller or an unsafe
 *    cast may hand the logger anything, including circular structures, throwing getters and
 *    hostile proxies. The public contract steers TypeScript callers to `LogValue`; this walker is
 *    the defence beneath it.
 * 2. Defence in depth against secrets: `SecretValue` never reveals, keys that name credentials are
 *    redacted at any depth, and strings lose URL user-info and `Bearer`/`Basic` authorization
 *    values. This is not permission to log sensitive content: callers must keep secrets,
 *    credentials, RESTRICTED data, raw provider payloads, media and documents out of logs
 *    (Architecture Constitution section 20.7; Initial Deployment Specification section 46;
 *    Data Architecture section 9).
 *
 * The bounds below are implementation safety bounds on resource consumption, not business,
 * security or product policy. Anything cut is marked in place so the omission is observable.
 */
export const REDACTED = '[REDACTED]';
const TRUNCATED = '[truncated]';
const CIRCULAR = '[circular]';
const UNSERIALIZABLE = '[unserializable]';

/** Nesting depth beyond which a container is replaced by `[truncated]`; the fields object is depth 0. */
export const MAX_DEPTH = 8;
/** Characters kept of one string; the rest is replaced by `[truncated]`. */
export const MAX_STRING_LENGTH = 4096;
/** Entries kept of one array or object; the rest is replaced by one `[truncated]` marker. */
export const MAX_ITEMS = 200;

/**
 * Keys whose value is redacted wherever they appear, compared case-insensitively after `-` is
 * normalised to `_`. The vocabulary is that of Initial Deployment Specification section 29 and
 * the `Authorization` header of API & Contract Specification section 4. `_key` alone is not a
 * suffix because `object_key` and `idempotency_key` are ordinary identifiers. A boolean or
 * `null` under such a key passes, because one bit cannot carry a credential and flags such as
 * `secret: true` in the startup configuration summary are exactly that.
 */
export const REDACTED_KEYS: readonly string[] = Object.freeze([
  'password',
  'passwd',
  'secret',
  'client_secret',
  'token',
  'access_token',
  'refresh_token',
  'id_token',
  'jwt',
  'api_key',
  'apikey',
  'authorization',
  'proxy_authorization',
  'cookie',
  'set_cookie',
  'private_key',
  'credential',
  'credentials',
  'dsn',
]);

const REDACTED_KEY_SUFFIXES: readonly string[] = Object.freeze([
  '_secret',
  '_token',
  '_password',
  '_passwd',
  '_private_key',
  '_secret_key',
  '_access_key',
  '_api_key',
  '_credential',
  '_credentials',
  '_dsn',
]);

const REDACTED_KEY_SET: ReadonlySet<string> = new Set(REDACTED_KEYS);

export function isRedactedKey(key: string): boolean {
  const normalised = key.toLowerCase().replaceAll('-', '_');
  return (
    REDACTED_KEY_SET.has(normalised) ||
    REDACTED_KEY_SUFFIXES.some((suffix) => normalised.endsWith(suffix))
  );
}

/** `scheme://user:password@host` and `scheme://user@host` lose the user-info part. */
const URL_USERINFO = /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi;
/** `Bearer <token>` and `Basic <credentials>` lose the value. */
const AUTHORIZATION_VALUE = /\b(Bearer|Basic)\s+[A-Za-z0-9\-._~+/]+=*/g;

/** Redacts credential patterns in a string and bounds its length. Never throws. */
export function normalizeString(value: string): string {
  const redacted = value
    .replace(URL_USERINFO, `$1${REDACTED}@`)
    .replace(AUTHORIZATION_VALUE, `$1 ${REDACTED}`);
  return redacted.length > MAX_STRING_LENGTH
    ? `${redacted.slice(0, MAX_STRING_LENGTH)}${TRUNCATED}`
    : redacted;
}

function safeString(value: unknown): string {
  try {
    return normalizeString(String(value));
  } catch {
    return UNSERIALIZABLE;
  }
}

/** `Object.keys` on a value whose traps or getters throw must not take the log line down. */
function ownKeys(value: object): string[] | undefined {
  try {
    return Object.keys(value);
  } catch {
    return undefined;
  }
}

function readProperty(value: object, key: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: (value as Record<string, unknown>)[key] };
  } catch {
    return { ok: false };
  }
}

function isSecretValue(value: unknown): boolean {
  try {
    return value instanceof SecretValue;
  } catch {
    return false;
  }
}

function isError(value: unknown): value is Error {
  try {
    return value instanceof Error;
  } catch {
    return false;
  }
}

function isDate(value: unknown): value is Date {
  try {
    return value instanceof Date;
  } catch {
    return false;
  }
}

function normalizeArray(
  items: readonly unknown[],
  depth: number,
  ancestors: Set<object>,
): LogValue {
  const out: LogValue[] = [];
  const limit = Math.min(items.length, MAX_ITEMS);
  for (let index = 0; index < limit; index += 1) {
    out.push(normalizeValue(items[index], depth + 1, ancestors) ?? null);
  }
  if (items.length > MAX_ITEMS) out.push(TRUNCATED);
  return out;
}

function normalizeEntries(
  entries: Iterable<readonly [string, unknown]>,
  depth: number,
  ancestors: Set<object>,
): LogObject {
  const out: Record<string, LogValue> = {};
  let kept = 0;
  let dropped = 0;
  for (const [key, raw] of entries) {
    // Reserved structural keys are structural at the top level only (depth 0); a nested
    // object may legitimately carry a `message` or `level` of its own.
    if (depth === 0 && isReservedLogKey(key)) continue;
    if (kept >= MAX_ITEMS) {
      dropped += 1;
      continue;
    }
    if (isRedactedKey(key) && typeof raw !== 'boolean' && raw !== null) {
      out[key] = REDACTED;
      kept += 1;
      continue;
    }
    const value = normalizeValue(raw, depth + 1, ancestors);
    if (value === undefined) continue;
    out[key] = value;
    kept += 1;
  }
  if (dropped > 0) out[TRUNCATED] = dropped;
  return out;
}

function objectEntries(value: object): (readonly [string, unknown])[] | undefined {
  const keys = ownKeys(value);
  if (keys === undefined) return undefined;
  const entries: (readonly [string, unknown])[] = [];
  for (const key of keys) {
    const read = readProperty(value, key);
    entries.push([key, read.ok ? read.value : UNSERIALIZABLE]);
  }
  return entries;
}

/**
 * The own enumerable entries of a value for the logger's merge step, read without letting a
 * throwing getter or a hostile proxy escape: a property that throws reads as `[unserializable]`
 * and a value whose keys cannot be listed, or that is not an object, contributes nothing.
 */
export function safeEntries(value: unknown): readonly (readonly [string, unknown])[] {
  if (!isRecord(value)) return [];
  return objectEntries(value) ?? [];
}

/**
 * Normalises one value. `undefined` means "omit": a caller's `undefined`, a function or a symbol
 * leaves no key in an object and becomes `null` inside an array, as JSON would have it.
 */
export function normalizeValue(
  value: unknown,
  depth: number,
  ancestors = new Set<object>(),
): LogValue | undefined {
  switch (typeof value) {
    case 'string':
      return normalizeString(value);
    case 'number':
      return Number.isFinite(value) ? value : String(value);
    case 'boolean':
      return value;
    case 'bigint':
      return value.toString();
    case 'undefined':
    case 'function':
    case 'symbol':
      return undefined;
    case 'object':
      break;
    default:
      return UNSERIALIZABLE;
  }
  if (value === null) return null;
  if (isSecretValue(value)) return REDACTED;
  if (isError(value)) return { name: safeString(value.name) };
  if (isDate(value)) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (depth > MAX_DEPTH) return TRUNCATED;
  if (ancestors.has(value)) return CIRCULAR;
  ancestors.add(value);
  try {
    if (Array.isArray(value)) return normalizeArray(value, depth, ancestors);
    if (value instanceof Map) {
      return normalizeEntries(
        [...value.entries()].map(([key, entry]) => [safeString(key), entry] as const),
        depth,
        ancestors,
      );
    }
    if (value instanceof Set) return normalizeArray([...value], depth, ancestors);
    const toJSON = readProperty(value, 'toJSON');
    if (toJSON.ok && typeof toJSON.value === 'function') {
      let serialised: unknown;
      try {
        serialised = (toJSON.value as (this: object) => unknown).call(value);
      } catch {
        return UNSERIALIZABLE;
      }
      return serialised === value ? UNSERIALIZABLE : normalizeValue(serialised, depth, ancestors);
    }
    const entries = objectEntries(value);
    return entries === undefined ? UNSERIALIZABLE : normalizeEntries(entries, depth, ancestors);
  } catch {
    return UNSERIALIZABLE;
  } finally {
    ancestors.delete(value);
  }
}

/**
 * Normalises the fields of one log line. Anything that is not an object contributes nothing: a
 * per-call fields argument is an object by contract, and a JavaScript caller's mistake must not
 * take the line down. Reserved structural keys are dropped here as well, so a record's identity
 * can never be overridden from below.
 */
export function normalizeFields(value: unknown, roots: readonly unknown[] = []): LogObject {
  if (!isRecord(value)) return {};
  const entries = objectEntries(value);
  if (entries === undefined) return {};
  // The logger merges several source objects into one; the sources count as ancestors so a
  // reference back to one of them is marked as circular at the first level, not one level later.
  const ancestors = new Set<object>([value]);
  for (const root of roots) if (typeof root === 'object' && root !== null) ancestors.add(root);
  return normalizeEntries(entries, 0, ancestors);
}
