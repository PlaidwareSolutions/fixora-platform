/**
 * Log levels (FIX-PLAT-002 approved decision S-5). No authoritative source names a level set;
 * these four are the minimum a structured log needs and the only ones this package emits. The
 * minimum level a logger emits is an injected construction option, never configuration this
 * package reads: a bootstrap or deployment requirement decides how an operator sets it.
 */
export const LOG_LEVELS = Object.freeze(['debug', 'info', 'warn', 'error'] as const);

export type LogLevel = (typeof LOG_LEVELS)[number];

export function isLogLevel(value: unknown): value is LogLevel {
  return LOG_LEVELS.some((level) => level === value);
}

/** Severity rank of a level; a record is emitted when its rank is at or above the logger's minimum. */
export function levelRank(level: LogLevel): number {
  return LOG_LEVELS.indexOf(level);
}
