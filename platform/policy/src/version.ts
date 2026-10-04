import { isRecord } from '@fixora/shared-types';

import type { ParameterKind, ParameterSpec, PolicyDefinition } from './definition.js';

/**
 * A governed placeholder (Architecture Constitution section 13.6; Operating Manual section 6): a
 * parameter whose value awaits an open founder, legal or commercial decision, named by its
 * reference, for example `FD-09` of the Founder Decision Register. It is never replaced by a
 * default; evaluation that meets one fails closed with `POLICY_UNRESOLVED` (FIX-PLAT-006 D-3).
 */
export interface UnresolvedValue {
  readonly kind: 'unresolved';
  readonly decision: string;
}

/** A decision reference: upper-case tokens joined by hyphens, for example `FD-09`. */
const DECISION_REFERENCE = /^[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+$/;
const MAX_DECISION_REFERENCE_LENGTH = 64;

function isDecisionReference(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= MAX_DECISION_REFERENCE_LENGTH &&
    DECISION_REFERENCE.test(value)
  );
}

/** Creates a governed placeholder naming the decision the value waits for. */
export function unresolved(decision: string): UnresolvedValue {
  if (!isDecisionReference(decision)) {
    throw new TypeError(
      'unresolved: decision must be a reference such as FD-09 (upper-case tokens joined by hyphens)',
    );
  }
  return Object.freeze({ kind: 'unresolved', decision });
}

/**
 * True for exactly `{ kind: 'unresolved', decision }` with a valid reference, whether built with
 * `unresolved` or read from stored version data by a source adapter.
 */
export function isUnresolved(value: unknown): value is UnresolvedValue {
  try {
    return (
      isRecord(value) &&
      Object.keys(value).length === 2 &&
      value.kind === 'unresolved' &&
      isDecisionReference(value.decision)
    );
  } catch {
    return false;
  }
}

export type ParameterValue = number | boolean | string | readonly string[];

/**
 * The version data a `PolicySource` supplies (FIX-PLAT-006 D-6): which policy, which immutable
 * version, and the value of every declared parameter. Scope, effective dating and lifecycle state
 * are the source's concern and are not modelled here.
 */
export interface PolicyVersion {
  readonly policy: string;
  readonly version: string;
  readonly values: Readonly<Record<string, ParameterValue | UnresolvedValue>>;
}

const MAX_VERSION_LENGTH = 64;
const MAX_STRING_VALUE_LENGTH = 1000;
const MAX_LIST_LENGTH = 1000;
const CONTROL_CHARACTER = /\p{Cc}/u;

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_STRING_VALUE_LENGTH;
}

function matchesKind(value: unknown, kind: ParameterKind): boolean {
  switch (kind) {
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'integer':
      return typeof value === 'number' && Number.isSafeInteger(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'string':
      return isText(value);
    case 'string-list':
      return Array.isArray(value) && value.length <= MAX_LIST_LENGTH && value.every(isText);
  }
}

/** The outcome of reading a version against its definition. */
export type VersionReading =
  | {
      readonly kind: 'resolved';
      readonly version: string;
      readonly values: Readonly<Record<string, ParameterValue>>;
    }
  | { readonly kind: 'unresolved'; readonly version: string; readonly decisions: readonly string[] }
  | { readonly kind: 'invalid'; readonly reason: string };

/**
 * Reads what a source returned against the policy's definition. A value that is not exactly a
 * version of this policy with every declared parameter of the declared kind, and nothing else, is
 * `invalid`; a version holding any governed placeholder is `unresolved` and lists the decision
 * references; otherwise the values are copied and frozen. Never throws.
 */
export function readVersion<P extends ParameterSpec>(
  value: unknown,
  definition: PolicyDefinition<P>,
): VersionReading {
  try {
    if (!isRecord(value)) return { kind: 'invalid', reason: 'is not an object' };
    if (value.policy !== definition.name) {
      return { kind: 'invalid', reason: 'is a version of another policy' };
    }
    const version: unknown = value.version;
    if (
      typeof version !== 'string' ||
      version.trim() === '' ||
      version.length > MAX_VERSION_LENGTH ||
      CONTROL_CHARACTER.test(version)
    ) {
      return { kind: 'invalid', reason: 'has no valid version identifier' };
    }
    const values: unknown = value.values;
    if (!isRecord(values)) return { kind: 'invalid', reason: 'has no values object' };
    const declaredNames = Object.keys(definition.parameters);
    const suppliedNames = Object.keys(values);
    if (
      suppliedNames.length !== declaredNames.length ||
      !declaredNames.every((name) => suppliedNames.includes(name))
    ) {
      return { kind: 'invalid', reason: 'does not supply exactly the declared parameters' };
    }
    const decisions: string[] = [];
    const resolved: Record<string, ParameterValue> = {};
    for (const name of declaredNames) {
      const supplied: unknown = values[name];
      if (isUnresolved(supplied)) {
        decisions.push(supplied.decision);
        continue;
      }
      const kind = definition.parameters[name];
      if (kind === undefined || !matchesKind(supplied, kind)) {
        return { kind: 'invalid', reason: `has a value of the wrong kind for "${name}"` };
      }
      resolved[name] = Array.isArray(supplied)
        ? Object.freeze([...(supplied as string[])])
        : (supplied as ParameterValue);
    }
    if (decisions.length > 0) return { kind: 'unresolved', version, decisions };
    return { kind: 'resolved', version, values: Object.freeze(resolved) };
  } catch {
    return { kind: 'invalid', reason: 'could not be read' };
  }
}
