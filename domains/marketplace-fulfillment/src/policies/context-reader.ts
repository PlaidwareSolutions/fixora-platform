import type { JsonValue } from '@fixora/shared-types';

/**
 * Reads a field of a policy context snapshot. The snapshot has already been validated against the
 * policy's committed JSON Schema (ADR-0010 PE-25) before `evaluate` runs; this only narrows the type
 * and answers `undefined` for anything else, which every policy treats as a denial.
 */
export function integerField(context: JsonValue, name: string): number | undefined {
  if (typeof context !== 'object' || context === null || Array.isArray(context)) return undefined;
  const value = (context as { readonly [key: string]: JsonValue })[name];
  return typeof value === 'number' && Number.isInteger(value) ? value : undefined;
}

export function stringField(context: JsonValue, name: string): string | undefined {
  if (typeof context !== 'object' || context === null || Array.isArray(context)) return undefined;
  const value = (context as { readonly [key: string]: JsonValue })[name];
  return typeof value === 'string' ? value : undefined;
}
