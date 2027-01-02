/**
 * The parts of a log line about an error that may hold a customer's words: every value comes from a
 * closed list, never from the error. Used for a backend process that ends (`uncaught.ts`) and for the
 * server of a web application (`web-server-errors.ts`, and the edge check of the staff applications in
 * `@fixora/platform-security`). Imports nothing but Node.
 */
import { writeSync } from 'node:fs';

/** The class names a line may carry; the value written is always the entry of this list. */
const CLASSES: readonly string[] = [
  'AggregateError',
  'EvalError',
  'RangeError',
  'ReferenceError',
  'SyntaxError',
  'TypeError',
  'URIError',
  'AssertionError',
  'AbortError',
  'TimeoutError',
  'AppError',
  'ConfigError',
  'DatabaseError',
  'ReplyError',
  'MaxRetriesPerRequestError',
  'UnrecoverableError',
];

/** The codes a line may carry: of the system, of Node, of TLS and of a PostgreSQL connection. */
const CODES: readonly string[] = [
  'EACCES',
  'EADDRINUSE',
  'EADDRNOTAVAIL',
  'EAI_AGAIN',
  'ECONNABORTED',
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTUNREACH',
  'EMFILE',
  'ENETUNREACH',
  'ENOENT',
  'ENOMEM',
  'ENOSPC',
  'ENOTFOUND',
  'EPIPE',
  'ETIMEDOUT',
  'ERR_INVALID_ARG_TYPE',
  'ERR_INVALID_ARG_VALUE',
  'ERR_INVALID_STATE',
  'ERR_MODULE_NOT_FOUND',
  'ERR_STREAM_DESTROYED',
  'ERR_STREAM_WRITE_AFTER_END',
  'ERR_USE_AFTER_CLOSE',
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  '08006',
  '28000',
  '28P01',
  '3D000',
  '42501',
  '53300',
  '57P01',
  '57P02',
  '57P03',
];

/** Our own codes (`AppError`) that can end a start, a run or a stop; `cause_code` says why. */
const APP_CODES: readonly string[] = [
  'AUTH_PROVIDER_UNAVAILABLE',
  'DATABASE_COMMIT_UNKNOWN',
  'DATABASE_MIGRATION_AHEAD',
  'DATABASE_MIGRATION_DRIFT',
  'DATABASE_MIGRATION_INVALID',
  'DATABASE_MIGRATION_PENDING',
  'DATABASE_SCHEMA_MISSING',
  'DATABASE_STATEMENT_FAILED',
  'DATABASE_UNAVAILABLE',
  'EVENT_CONTRACT_VIOLATION',
  'INTERNAL_UNEXPECTED',
  'QUEUE_PUBLISH_FAILED',
  'RATE_LIMIT_UNAVAILABLE',
  'REDIS_COMMAND_FAILED',
  'REDIS_UNAVAILABLE',
];

const VERSION = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;
const ENVIRONMENTS: readonly string[] = ['development', 'staging', 'production'];

/** A property of an object or a function (a class is one), a hostile getter or proxy included. */
export function read(value: unknown, key: string): unknown {
  try {
    if ((typeof value !== 'object' && typeof value !== 'function') || value === null) {
      return undefined;
    }
    return (value as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
}

export const listed = (list: readonly string[], value: unknown): string | undefined =>
  list.find((entry) => entry === value);

function classOf(error: unknown): string {
  const known =
    listed(CLASSES, read(error, 'name')) ??
    listed(CLASSES, read(read(error, 'constructor'), 'name'));
  if (known !== undefined) return known;
  try {
    return error instanceof Error ? 'Error' : 'NotAnError';
  } catch {
    return 'NotAnError';
  }
}

/** What an error is: its class, our own code when it has one, and the code of the system behind it. */
export function factsOf(error: unknown): Readonly<Record<string, string>> {
  const code = read(error, 'code');
  const own = listed(APP_CODES, code);
  const cause = listed(CODES, code) ?? listed(CODES, read(read(error, 'cause'), 'code'));
  return {
    error_class: classOf(error),
    ...(own === undefined ? {} : { error_code: own }),
    ...(cause === undefined ? {} : { cause_code: cause }),
  };
}

const CONFIG_CODE = /^CONFIG_[A-Z_]{1,40}$/;
const CONFIG_KEY = /^(?:\*|[A-Z][A-Z0-9_]{1,79})$/;
const MAX_FINDINGS = 20;

/** Which settings a `ConfigError` is about: code and key, never the message and never a value. */
export function configFindingsOf(
  error: unknown,
): Readonly<{ config_findings?: readonly string[] }> {
  if (read(error, 'name') !== 'ConfigError') return {};
  const findings = read(error, 'findings');
  const shown: string[] = [];
  for (let index = 0; index < MAX_FINDINGS; index += 1) {
    const finding = read(findings, String(index));
    const code = read(finding, 'code');
    const key = read(finding, 'key');
    if (typeof code !== 'string' || typeof key !== 'string') continue;
    if (CONFIG_CODE.test(code) && CONFIG_KEY.test(key)) shown.push(`${code} ${key}`);
  }
  return shown.length === 0 ? {} : { config_findings: shown };
}

/** Who writes, from settings read directly: no configuration may be loaded yet. */
export function identityOf(
  service: string,
  source: Readonly<Record<string, string | undefined>>,
): Readonly<Record<'service_name' | 'service_version' | 'environment', string>> {
  const version = source.SERVICE_VERSION ?? '';
  return {
    service_name: service,
    service_version: VERSION.test(version) ? version : 'unknown',
    environment: listed(ENVIRONMENTS, source.APP_ENV) ?? 'unknown',
  };
}

/** One attempt costs 5 ms, so a reader that stopped reading holds the end for half a second. */
const WRITE_ATTEMPTS = 100;

/** Writes the whole line before it returns: nothing queued in a stream survives `process.exit`. */
function writeNow(descriptor: number, text: string): void {
  let rest = Buffer.from(text, 'utf8');
  for (let attempt = 0; rest.length > 0; attempt += 1) {
    try {
      rest = rest.subarray(writeSync(descriptor, rest));
    } catch (error) {
      if (read(error, 'code') !== 'EAGAIN' || attempt >= WRITE_ATTEMPTS) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    }
  }
}

export function writeLine(text: string): void {
  let before = '';
  try {
    // an earlier line may be half written; this one still gets a line of its own
    if (process.stdout.writableLength > 0) before = '\n';
  } catch {
    // no usable standard output: the write below tells
  }
  try {
    writeNow(1, `${before}${text}\n`);
  } catch {
    try {
      writeNow(2, `${text}\n`);
    } catch {
      // nobody can be told; the exit code still says it
    }
  }
}
