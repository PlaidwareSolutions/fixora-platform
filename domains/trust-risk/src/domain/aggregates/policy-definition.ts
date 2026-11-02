import { isOwnerLabel, isPolicyName } from '../value-objects/identifiers.js';

/**
 * The Policy definition aggregate (FIX-RISK-001, decision D2): one row per declared policy name in
 * `risk.policy_definitions`. Only the name and the owner label are stored; the logic, the parameters
 * and the reason codes stay in code, declared with `definePolicy` (ADR-0010 PE-17). The name,
 * owner and registration time are fixed once registered (`policy_definitions_immutable`).
 * `lastVersionNumber` is the per-policy version counter (D5): the last `v<n>` allocated across all
 * scopes, `0` before the first version. No definition is ever inserted by a migration or seed
 * (PE-21).
 */
export interface PolicyDefinitionAggregate {
  readonly id: string;
  /** The `definePolicy` name, for example `fixture.sample-limit`. */
  readonly name: string;
  /** The definition's owner label, as `definePolicy` declares it. */
  readonly owner: string;
  readonly lastVersionNumber: number;
  readonly registeredAt: Date;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface NewPolicyDefinition {
  readonly name: string;
  readonly owner: string;
}

/**
 * Checks a registration before any statement and returns a frozen copy: the name in the
 * `definePolicy` grammar (lowercase dotted segments, at most 128 characters) and the owner as
 * non-blank text of at most 64 characters with no control character. Throws a `TypeError` naming
 * the field, never the value.
 */
export function newPolicyDefinition(input: NewPolicyDefinition): NewPolicyDefinition {
  if (!isPolicyName(input.name)) {
    throw new TypeError(
      'policy definition name must be lowercase dotted segments, at least two, of at most 128 characters',
    );
  }
  if (!isOwnerLabel(input.owner)) {
    throw new TypeError('policy definition owner must be non-blank text of at most 64 characters');
  }
  return Object.freeze({ name: input.name, owner: input.owner });
}
