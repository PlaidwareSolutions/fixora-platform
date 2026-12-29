import { AppError } from '@fixora/platform-errors';
import {
  type ParameterSpec,
  isPolicyDefinition,
  isUnresolved,
  readVersion,
  unresolved,
} from '@fixora/platform-policy';

import type { ConditionValue, PolicyVersionAggregate } from '../aggregates/policy-version.js';
import { POLICY_VERSION_VALUES_INVALID } from '../errors/risk-errors.js';
import { PolicyScope } from '../value-objects/policy-scope.js';

/**
 * Validation of a version's values against its policy's code definition (ADR-0010 PE-15;
 * FIX-RISK-003 decision D5). `readVersion` of `@fixora/platform-policy` is the authority for the
 * kinds, so a version is checked by the rule evaluation applies; this module adds what
 * `readVersion` cannot say: which declared parameters are missing or wrongly typed, and how many
 * undeclared ones the draft holds. A governed placeholder passes any kind: a version holding one
 * may be validated, approved and activated, and fails closed at evaluation. ISO 3166 list
 * membership of the scope is not checked (FIX-RISK-001 hand-off H-1). `value-not-allowed` is raised by
 * the commands that validate, approve and activate, from the check a policy is declared with (`wrongValues`).
 */

/** Why values are refused; the closed set of `POLICY_VERSION_VALUES_INVALID` `details.reason`. */
export const POLICY_VALUES_FAULTS = Object.freeze([
  'missing-parameter',
  'extra-parameter',
  'wrong-kind',
  'other-policy',
  // the kind is right and the policy allows no such value (PE-15 as amended 2026-12-29)
  'value-not-allowed',
] as const);

export type PolicyValuesFault = (typeof POLICY_VALUES_FAULTS)[number];

/** A placeholder in a validated version: the declared parameter and the decision it waits for. */
export interface PlaceholderEntry {
  readonly parameter: string;
  readonly decision: string;
}

/**
 * A policy declared in code with `definePolicy`, as the lifecycle reads it: its name and parameters.
 * Any `PolicyDefinition<P>` is one; `validateValues` still requires that `definePolicy` produced it.
 */
export interface DeclaredPolicy {
  readonly name: string;
  readonly parameters: ParameterSpec;
}

/** What validation reads of a version. */
export type ValidatedVersion = Pick<
  PolicyVersionAggregate,
  'policyName' | 'label' | 'scope' | 'conditions'
>;

/**
 * The decision reference a probe puts in place of every other parameter when one parameter is
 * read alone to name a wrongly typed value. It is never stored or returned.
 */
const PROBE = unresolved('PE-15');

function refused(
  reason: PolicyValuesFault,
  extra: { readonly parameters?: readonly string[]; readonly extraCount?: number } = {},
): AppError {
  return new AppError(POLICY_VERSION_VALUES_INVALID, { details: { reason, ...extra } });
}

/**
 * Validates a version against its definition and returns its placeholders, one per placeholder in
 * declaration order, frozen. In this order, the first failing check throws
 * `POLICY_VERSION_VALUES_INVALID`:
 *
 * 1. the definition is another policy's (`other-policy`);
 * 2. the stored scope is re-checked with `PolicyScope.create` (`POLICY_SCOPE_INVALID`, PE-15
 *    "checks the scope form");
 * 3. declared parameters with no value (`missing-parameter`, `details.parameters` the declared
 *    names in declaration order);
 * 4. undeclared parameters (`extra-parameter`, `details.extraCount` only: their names are caller
 *    text from the draft and never leave the domain);
 * 5. `readVersion` reads the version; `invalid` is `wrong-kind`, and each failing declared
 *    parameter is named by reading it alone with every other value replaced by a placeholder.
 *
 * A definition not produced by `definePolicy` is a `TypeError`.
 */
export function validateValues(
  version: ValidatedVersion,
  definition: DeclaredPolicy,
): readonly PlaceholderEntry[] {
  if (!isPolicyDefinition(definition)) {
    throw new TypeError('validateValues: definition must come from definePolicy');
  }
  if (definition.name !== version.policyName) throw refused('other-policy');
  PolicyScope.create(version.scope);

  const declared = Object.keys(definition.parameters);
  const supplied = Object.keys(version.conditions);
  const missing = declared.filter((name) => !Object.hasOwn(version.conditions, name));
  if (missing.length > 0) {
    throw refused('missing-parameter', { parameters: Object.freeze(missing) });
  }
  const extraCount = supplied.filter((name) => !Object.hasOwn(definition.parameters, name)).length;
  if (extraCount > 0) throw refused('extra-parameter', { extraCount });

  const read = (values: PolicyVersionAggregate['conditions']) =>
    readVersion({ policy: definition.name, version: version.label, values }, definition);
  const reading = read(version.conditions);
  if (reading.kind === 'invalid') {
    const wrong = declared.filter((name) => {
      const probe: Record<string, ConditionValue> = {};
      for (const other of declared) {
        probe[other] = other === name ? (version.conditions[other] ?? PROBE) : PROBE;
      }
      return read(probe).kind === 'invalid';
    });
    throw refused('wrong-kind', wrong.length > 0 ? { parameters: Object.freeze(wrong) } : {});
  }

  const placeholders: PlaceholderEntry[] = [];
  for (const name of declared) {
    const value = version.conditions[name];
    if (isUnresolved(value)) {
      placeholders.push(Object.freeze({ parameter: name, decision: value.decision }));
    }
  }
  return Object.freeze(placeholders);
}
