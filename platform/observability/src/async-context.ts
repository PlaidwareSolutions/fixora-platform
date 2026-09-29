import { AsyncLocalStorage } from 'node:async_hooks';

import { isRecord } from '@fixora/shared-types';

import { type LogContext, assertLogContext, freezeContext } from './context.js';

/**
 * The ambient context of the current unit of work, carried across `await`, timers, promises and
 * microtasks by the Node.js runtime's `AsyncLocalStorage` (Architecture Constitution sections
 * 6.11 and 22; Day-4 section 38). Every log line written inside `runWithContext` carries the
 * context without the caller passing it down. Two concurrent units never see each other's
 * context. The mechanism is the runtime's own; no source prescribes one and no vendor is involved.
 */
const storage = new AsyncLocalStorage<LogContext>();

/** Runs `fn` with `context` as the ambient context of the unit of work. Fails fast on an invalid context. */
export function runWithContext<T>(context: LogContext, fn: () => T): T {
  return storage.run(freezeContext(assertLogContext(context, 'runWithContext')), fn);
}

/**
 * Runs `fn` with the ambient context extended by `extra`, for a nested unit such as a command on
 * one aggregate. Keys in `extra` win over the current context; a key whose value is `undefined`
 * is ignored. Outside any context, `extra` must itself be a complete context.
 */
export function extendContext<T>(extra: Partial<LogContext>, fn: () => T): T {
  if (!isRecord(extra)) throw new TypeError('extendContext: extra must be an object');
  const merged: Record<string, unknown> = { ...storage.getStore() };
  for (const [key, value] of Object.entries(extra)) {
    if (value !== undefined) merged[key] = value;
  }
  return storage.run(freezeContext(assertLogContext(merged, 'extendContext')), fn);
}

/** The ambient context of the current unit of work, or `undefined` outside any. */
export function getContext(): LogContext | undefined {
  return storage.getStore();
}
