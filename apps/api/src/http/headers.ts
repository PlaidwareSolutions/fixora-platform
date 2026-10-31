import type { IncomingHttpHeaders } from 'node:http';

/** Reads one request header by its lower-case name; `undefined` when absent or not a single value. */
export type HeaderGetter = (name: string) => string | undefined;

/**
 * The one way the pipeline reads request headers: through a getter over Node's lower-cased header
 * object, as `readCorrelationHeaders` of FIX-PLAT-002 expects. Node presents a repeated header as
 * one joined string for every name but `set-cookie`, which arrives as an array and is never a
 * request header this process reads; an array therefore counts as absent.
 */
export function headerGetter(headers: IncomingHttpHeaders): HeaderGetter {
  return (name) => {
    const value = headers[name.toLowerCase()];
    return typeof value === 'string' ? value : undefined;
  };
}
