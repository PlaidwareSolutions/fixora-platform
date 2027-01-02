/**
 * What a backend process does with an error nobody caught: one line in the log format, then the end
 * (`docs/implementation/uncaught-error-output-plan.md`).
 *
 * Without a listener Node prints the error itself on standard error: message, stack, cause and every
 * property, any of which can hold a customer's words. This module installs the listeners and writes
 * only values from closed lists: the kind, a class name, a known code, and positions in files that
 * exist in this repository's own code.
 *
 * It is an entry point of its own and imports nothing but Node, because it is the first import of
 * every `main.ts`: it has to stand before the modules whose loading can fail, the logger included.
 */
import { existsSync, readFileSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface UncaughtHandlerOptions {
  /** The service name, a constant of the entry point: the configuration may not be loaded yet. */
  readonly service: string;
  /** `process.env`: `SERVICE_VERSION` and `APP_ENV` are read from it, and nothing else. */
  readonly source: Readonly<Record<string, string | undefined>>;
}

export interface UncaughtReporter {
  reportError(error: unknown, options: { readonly operation: string }): void;
}

export interface UncaughtHandler {
  /**
   * The error reporter, once there is one (`Telemetry` fits). It is told that an error ended the
   * process, with an empty error in place of the real one.
   */
  readonly reportTo: (reporter: UncaughtReporter) => void;
  /** The same safe line for a start or a stop that failed with an error the entry point caught. */
  readonly writeFailure: (
    what: 'failed to start' | 'failed while stopping',
    error: unknown,
  ) => void;
}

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

const MAX_POSITIONS = 3;
/** The frames end the text, after a message of any length, so its end is looked at. */
const MAX_STACK = 20_000;
/** No frame of ours is near it, and the pattern below takes long on a long line that imitates one. */
const MAX_FRAME_LENGTH = 500;
/** Frames looked at: a stack is ten frames unless somebody raised the limit. */
const MAX_FRAMES = 50;
const VERSION = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;
const ENVIRONMENTS: readonly string[] = ['development', 'staging', 'production'];
/** A file of our own code below the repository root, as built (`dist`) or as written (`src`). */
const OWN_FRAME =
  /(?:^|[\s(/])((?:apps|domains|packages|platform)\/[a-z0-9-]+\/(?:dist|src)\/(?:[A-Za-z0-9_][A-Za-z0-9_.-]*\/)*[A-Za-z0-9_][A-Za-z0-9_.-]*\.[jt]s):(\d{1,6}):\d{1,6}\)?$/;
/** `platform/observability/<dist or src>/uncaught.js`, so the repository is three levels up. */
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

/** A property of an object or a function (a class is one), a hostile getter or proxy included. */
function read(value: unknown, key: string): unknown {
  try {
    if ((typeof value !== 'object' && typeof value !== 'function') || value === null) {
      return undefined;
    }
    return (value as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
}

const listed = (list: readonly string[], value: unknown): string | undefined =>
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

/**
 * Up to three places in our own code, nearest first, as `<file>:<line>`. A stack is text and starts
 * with the message, so nothing in it is believed: a place is written only when the file is there and
 * has that line. A text that imitates a frame can therefore name a real place, and say nothing else.
 */
function positionsOf(error: unknown): string[] {
  const stack = read(error, 'stack');
  if (typeof stack !== 'string') return [];
  const found: string[] = [];
  let looked = 0;
  for (const text of stack.slice(-MAX_STACK).split('\n')) {
    if (found.length === MAX_POSITIONS || looked === MAX_FRAMES) break;
    if (text.length > MAX_FRAME_LENGTH || !/^ {1,8}at /.test(text)) continue;
    looked += 1;
    const [, file, line] = OWN_FRAME.exec(text) ?? [];
    if (file === undefined || line === undefined) continue;
    const number = Number(line);
    const place = `${file}:${String(number)}`;
    if (!found.includes(place) && hasLine(file, number)) found.push(place);
  }
  return found;
}

function hasLine(file: string, line: number): boolean {
  try {
    const path = join(ROOT, file);
    return line > 0 && existsSync(path) && readFileSync(path, 'utf8').split('\n').length >= line;
  } catch {
    return false;
  }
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

function writeLine(text: string): void {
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

/** Ends with code 1 whatever happens, and runs no other code on the way out. */
function endNow(): void {
  try {
    // an `exit` listener that throws would make Node print that error
    process.removeAllListeners('exit');
    process.exit(1);
  } catch {
    // below
  }
  process.kill(process.pid, 'SIGKILL');
}

/**
 * Installs the listeners for an uncaught exception and for a rejected promise nobody handled. Each
 * writes its line, tells the reporter and ends the process at once with code 1: what the process
 * holds in memory is not known any more, so no application code runs after it, the orderly stop
 * included.
 */
export function installUncaughtHandler(options: UncaughtHandlerOptions): UncaughtHandler {
  const version = options.source.SERVICE_VERSION ?? '';
  const identity = {
    service_name: options.service,
    service_version: VERSION.test(version) ? version : 'unknown',
    environment: listed(ENVIRONMENTS, options.source.APP_ENV) ?? 'unknown',
  };
  let reporter: UncaughtReporter | undefined;
  let ending = false;

  const write = (message: string, error: unknown): void => {
    const code =
      listed(CODES, read(error, 'code')) ?? listed(CODES, read(read(error, 'cause'), 'code'));
    const own = listed(APP_CODES, read(error, 'code'));
    writeLine(
      JSON.stringify({
        timestamp: new Date().toISOString(),
        level: 'error',
        message,
        ...identity,
        error_class: classOf(error),
        ...(own === undefined ? {} : { error_code: own }),
        ...(code === undefined ? {} : { cause_code: code }),
        positions: positionsOf(error),
      }),
    );
  };

  const end = (message: string, error: unknown): void => {
    if (ending) {
      endNow();
      return;
    }
    ending = true;
    try {
      write(message, error);
    } catch {
      // the end below comes first
    }
    try {
      reporter?.reportError(new Error(), { operation: 'process.uncaught' });
    } catch {
      // a reporter never changes how the process ends
    }
    endNow();
  };

  process.on('uncaughtException', (error: unknown) => {
    end(`${options.service} ended by an uncaught exception`, error);
  });
  process.on('unhandledRejection', (reason: unknown) => {
    end(`${options.service} ended by an unhandled rejection`, reason);
  });

  return Object.freeze({
    reportTo(next: UncaughtReporter) {
      reporter = next;
    },
    writeFailure(what: 'failed to start' | 'failed while stopping', error: unknown) {
      write(`${options.service} ${what}`, error);
    },
  });
}
