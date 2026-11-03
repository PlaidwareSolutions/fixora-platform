import { isRecord } from '@fixora/shared-types';

/**
 * A canonical text of a plain JSON value (FIX-RISK-002 decision D10): object keys sorted by code
 * unit at every depth, arrays kept in their order, numbers and strings as `JSON.stringify` writes
 * them. `EvaluatePolicy` compares a repeated request's scope and context with the stored decision's
 * through it, because PostgreSQL `jsonb` returns object keys in its own order. Two values with the
 * same canonical text hold the same facts. A value that is not plain JSON (a function, a symbol, a
 * non-finite number, `undefined`, a cycle) is a `TypeError`; the snapshots it compares were
 * checked as plain JSON before.
 */
export function canonicalJson(value: unknown): string {
  return write(value, new Set<object>());
}

function write(value: unknown, seen: Set<object>): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('canonicalJson: numbers must be finite');
    return JSON.stringify(value);
  }
  if (typeof value !== 'object') {
    throw new TypeError('canonicalJson: the value must be plain JSON');
  }
  if (seen.has(value)) throw new TypeError('canonicalJson: the value must not hold a cycle');
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return `[${(value as unknown[]).map((item) => write(item, seen)).join(',')}]`;
    }
    if (!isRecord(value)) throw new TypeError('canonicalJson: the value must be plain JSON');
    const keys = Object.keys(value).sort((left, right) =>
      left < right ? -1 : left > right ? 1 : 0,
    );
    return `{${keys.map((key) => `${JSON.stringify(key)}:${write(value[key], seen)}`).join(',')}}`;
  } finally {
    seen.delete(value);
  }
}

/** True when both values have the same canonical text. */
export function sameCanonicalJson(left: unknown, right: unknown): boolean {
  return canonicalJson(left) === canonicalJson(right);
}
