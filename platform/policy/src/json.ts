import { type JsonValue, isRecord } from '@fixora/shared-types';

/** Implementation safety bound for a context or scope snapshot, not policy. */
export const MAX_POLICY_SNAPSHOT_BYTES = 16_384;

const MAX_DEPTH = 32;

/**
 * Copies a value that must be plain JSON into a deeply frozen copy, or returns `undefined` when it
 * is not: only plain objects, arrays, strings, finite numbers, booleans and null, without cycles
 * and within a depth bound. Never throws. The copy is what evaluation sees and what the decision
 * record keeps, so neither the caller nor the policy code can change it afterwards.
 */
export function frozenJsonCopy(value: unknown): JsonValue | undefined {
  try {
    return copy(value, 0, new Set());
  } catch {
    return undefined;
  }
}

function copy(value: unknown, depth: number, seen: Set<object>): JsonValue | undefined {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value !== 'object' || depth > MAX_DEPTH || seen.has(value)) return undefined;
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      const items: JsonValue[] = [];
      for (const item of value as unknown[]) {
        const copied = copy(item, depth + 1, seen);
        if (copied === undefined) return undefined;
        items.push(copied);
      }
      return Object.freeze(items);
    }
    if (!isRecord(value) || Object.getPrototypeOf(value) !== Object.prototype) return undefined;
    const object: Record<string, JsonValue> = {};
    for (const [key, item] of Object.entries(value)) {
      const copied = copy(item, depth + 1, seen);
      if (copied === undefined) return undefined;
      object[key] = copied;
    }
    return Object.freeze(object);
  } finally {
    seen.delete(value);
  }
}

/** The serialised size of a JSON value in bytes. */
export function jsonBytes(value: JsonValue): number {
  return Buffer.byteLength(JSON.stringify(value), 'utf8');
}
