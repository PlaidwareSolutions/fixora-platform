import { getContext } from './async-context.js';
import { type LogContextValue, bindingProblems } from './context.js';
import { type ServiceIdentity, isServiceIdentity } from './identity.js';
import { LOG_LEVELS, type LogLevel, isLogLevel, levelRank } from './levels.js';
import { normalizeFields, normalizeString, safeEntries } from './normalize.js';
import { type LogFields, type LogRecord, type LogValue, isReservedLogKey } from './record.js';
import type { LogSink } from './sinks.js';

/**
 * Static identifiers bound to a logger or a child, for example `{ domain: 'commerce' }` or
 * `{ work_order_id }`. Scalars only; never a reserved structural key.
 */
export type LogBindings = Readonly<Record<string, LogContextValue | undefined>>;

export interface LoggerOptions {
  /** The process identity on every record; `serviceIdentityFrom(config.runtime)`. */
  readonly identity: ServiceIdentity;
  readonly sink: LogSink;
  /** Minimum level emitted; `info` by default. An injected option, not configuration read here. */
  readonly level?: LogLevel;
  /** Bindings of the root logger. */
  readonly bindings?: LogBindings;
  /** The clock; `() => new Date()` by default. Injected for deterministic tests. */
  readonly now?: () => Date;
  /**
   * Told when the sink throws. Optional; a hook that throws is contained too, so logging can
   * never become an application failure.
   */
  readonly onSinkError?: (error: unknown) => void;
}

export interface Logger {
  readonly level: LogLevel;
  isEnabled(level: LogLevel): boolean;
  /** A logger with these bindings added to the parent's; shares sink, level, identity and clock. */
  child(bindings: LogBindings): Logger;
  debug(message: string, fields?: LogFields): void;
  info(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
  error(message: string, fields?: LogFields): void;
}

interface LoggerCore {
  readonly identity: ServiceIdentity;
  readonly sink: LogSink;
  readonly level: LogLevel;
  readonly now: () => Date;
  readonly onSinkError: ((error: unknown) => void) | undefined;
}

function assertBindings(value: unknown, where: string): LogBindings {
  const problems = bindingProblems(value);
  if (problems.length > 0) throw new TypeError(`${where}: ${problems.join('; ')}`);
  return value as LogBindings;
}

function freezeBindings(bindings: LogBindings): LogBindings {
  const copy: Record<string, LogContextValue> = {};
  for (const [key, value] of Object.entries(bindings)) {
    if (value !== undefined) copy[key] = value;
  }
  return Object.freeze(copy);
}

function timestamp(now: () => Date): string {
  try {
    const instant = now();
    if (instant instanceof Date && !Number.isNaN(instant.getTime())) return instant.toISOString();
  } catch {
    // an injected clock that throws is a programming error; the line still gets a timestamp
  }
  return new Date().toISOString();
}

/** Bindings, then the ambient context, then the call's fields; a later source wins (S-8). */
function mergeSources(
  bindings: LogBindings,
  fields: LogFields | undefined,
): { merged: Record<string, unknown>; sources: readonly unknown[] } {
  const sources: readonly unknown[] = [bindings, getContext(), fields];
  const merged: Record<string, unknown> = {};
  for (const source of sources) {
    for (const [key, value] of safeEntries(source)) {
      if (value !== undefined) merged[key] = value;
    }
  }
  return { merged, sources };
}

function buildRecord(
  core: LoggerCore,
  bindings: LogBindings,
  level: LogLevel,
  message: string,
  fields: LogFields | undefined,
): LogRecord {
  const { merged, sources } = mergeSources(bindings, fields);
  const body = normalizeFields(merged, sources);
  const record: Record<string, LogValue | undefined> = {
    timestamp: timestamp(core.now),
    level,
    message: normalizeString(typeof message === 'string' ? message : String(message)),
    service_name: core.identity.service_name,
    service_version: core.identity.service_version,
    environment: core.identity.environment,
  };
  for (const [key, value] of Object.entries(body)) {
    if (!isReservedLogKey(key)) record[key] = value;
  }
  return Object.freeze(record) as LogRecord;
}

function reportSinkError(core: LoggerCore, error: unknown): void {
  if (core.onSinkError === undefined) return;
  try {
    core.onSinkError(error);
  } catch {
    // a throwing hook is contained: logging never becomes an application failure (S-14)
  }
}

function createLoggerFrom(core: LoggerCore, bindings: LogBindings): Logger {
  const emit = (level: LogLevel, message: string, fields: LogFields | undefined): void => {
    try {
      if (levelRank(level) < levelRank(core.level)) return;
      const record = buildRecord(core, bindings, level, message, fields);
      try {
        core.sink.write(record);
      } catch (error) {
        reportSinkError(core, error);
      }
    } catch {
      // a log call never throws, whatever it was handed
    }
  };
  const logger: Logger = {
    level: core.level,
    isEnabled: (level) => isLogLevel(level) && levelRank(level) >= levelRank(core.level),
    child: (extra) =>
      createLoggerFrom(
        core,
        freezeBindings({ ...bindings, ...assertBindings(extra, 'logger.child') }),
      ),
    debug: (message, fields) => {
      emit('debug', message, fields);
    },
    info: (message, fields) => {
      emit('info', message, fields);
    },
    warn: (message, fields) => {
      emit('warn', message, fields);
    },
    error: (message, fields) => {
      emit('error', message, fields);
    },
  };
  return Object.freeze(logger);
}

/**
 * Creates the root logger of a process. Construction fails fast on a bad identity, sink, level,
 * clock or bindings, because those are programming errors of the bootstrap; from then on no log
 * call throws (approved decision S-14). Nothing is wired: the bootstrap that owns the process
 * (FIX-API-001 for the API) composes the identity from its loaded configuration, picks the sink
 * and passes the minimum level.
 */
export function createLogger(options: LoggerOptions): Logger {
  if (typeof options !== 'object') throw new TypeError('createLogger: options must be an object');
  if (!isServiceIdentity(options.identity)) {
    throw new TypeError(
      'createLogger: identity must carry service_name, service_version and a valid environment; use serviceIdentityFrom(config.runtime)',
    );
  }
  const sink: unknown = options.sink;
  if (typeof sink !== 'object' || sink === null || typeof (sink as LogSink).write !== 'function') {
    throw new TypeError('createLogger: sink must have a write(record) method');
  }
  const level = options.level ?? 'info';
  if (!isLogLevel(level)) {
    throw new TypeError(`createLogger: level must be one of ${LOG_LEVELS.join(', ')}`);
  }
  const now = options.now ?? ((): Date => new Date());
  if (typeof now !== 'function') throw new TypeError('createLogger: now must be a function');
  if (options.onSinkError !== undefined && typeof options.onSinkError !== 'function') {
    throw new TypeError('createLogger: onSinkError must be a function');
  }
  const bindings = freezeBindings(assertBindings(options.bindings ?? {}, 'createLogger'));
  const core: LoggerCore = Object.freeze({
    identity: Object.freeze({ ...options.identity }),
    sink: options.sink,
    level,
    now,
    onSinkError: options.onSinkError,
  });
  return createLoggerFrom(core, bindings);
}
