import type { AppEnvironment } from '@fixora/platform-config';

import type { LogLevel } from './levels.js';

/**
 * The values a caller may place in a log line (approved decision S-7). The public contract is
 * log-safe structured data: scalars, arrays and plain objects of them, nothing else. A thrown
 * value never goes here; it goes through `describeError`, the explicit error path.
 */
export type LogScalar = string | number | boolean | null;
export type LogValue = LogScalar | readonly LogValue[] | LogObject;
export interface LogObject {
  readonly [key: string]: LogValue | undefined;
}

/** Per-call structured data of one log line. */
export type LogFields = LogObject;

/**
 * The structural fields of every record (approved decision S-6). They are set by the logger from
 * its clock, the call and the service identity, and a caller can never override them: a binding
 * that names one is rejected when the logger or child is created, and a per-call field that names
 * one is ignored at emission.
 */
export const RESERVED_LOG_KEYS: ReadonlySet<string> = new Set([
  'timestamp',
  'level',
  'message',
  'service_name',
  'service_version',
  'environment',
]);

export function isReservedLogKey(key: string): boolean {
  return RESERVED_LOG_KEYS.has(key);
}

/**
 * One structured log line: the reserved structural fields first, then the merged bindings,
 * ambient context and per-call fields after normalisation and redaction. The identity triple is
 * the one every deployable must carry (Initial Deployment Specification section 45; Deployment
 * Manifest section 20); the context keys follow Day-4 section 38 and Initial Deployment
 * Specification section 46 where applicable.
 */
export interface LogRecord {
  readonly timestamp: string;
  readonly level: LogLevel;
  readonly message: string;
  readonly service_name: string;
  readonly service_version: string;
  readonly environment: AppEnvironment;
  readonly [key: string]: LogValue | undefined;
}
