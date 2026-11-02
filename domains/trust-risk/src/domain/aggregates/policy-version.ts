import type { SystemActorRegistry } from '@fixora/platform-events';
import { type ParameterValue, type UnresolvedValue, isUnresolved } from '@fixora/platform-policy';

import { type ActorReference, actorReference } from '../value-objects/actor-reference.js';
import { isParameterName, isUuid, validDate } from '../value-objects/identifiers.js';
import { PolicyScope } from '../value-objects/policy-scope.js';

/**
 * The Policy version aggregate (FIX-RISK-001, decisions D2 to D7 and D10): a version of one policy
 * at one exact scope with its effective window and lifecycle state, in `risk.policy_versions`, and
 * its parameter values, the `PolicyCondition` entity, in `risk.policy_conditions`. The identifier
 * is `v<n>`, a per-policy number across all scopes that is never reused (PE-14). Once the version
 * leaves `DRAFT` its policy, number, scope, values and creator are fixed and it never returns to
 * `DRAFT` (PE-13); after its first activation `effective_from` is fixed and `effective_to` may only
 * be shortened (PE-13, PE-16). The database enforces both. Which transitions are legal, who may
 * approve and the authoring-time scope conflict check are FIX-RISK-003's; this aggregate stores
 * the states.
 */

/** ADR-0010 PE-12, in lifecycle order; refused by `policy_versions_state_check` too. */
export const POLICY_VERSION_STATES = Object.freeze([
  'DRAFT',
  'VALIDATED',
  'APPROVED',
  'ACTIVE',
  'RETIRED',
] as const);

export type PolicyVersionState = (typeof POLICY_VERSION_STATES)[number];

export function isPolicyVersionState(value: unknown): value is PolicyVersionState {
  return typeof value === 'string' && (POLICY_VERSION_STATES as readonly string[]).includes(value);
}

/**
 * A stored parameter value: a parameter value or a governed placeholder `{ kind: 'unresolved',
 * decision }` stored as itself and never replaced by a default (Constitution section 13.6). Whether
 * a value matches the kind its definition declares is FIX-RISK-003's (PE-15).
 */
export type ConditionValue = ParameterValue | UnresolvedValue;

/** The version's values by parameter name. */
export type PolicyConditions = Readonly<Record<string, ConditionValue>>;

/** The `platform/policy` text and list bounds of a parameter value (implementation safety bounds). */
export const MAX_CONDITION_STRING_LENGTH = 1000;
export const MAX_CONDITION_LIST_LENGTH = 1000;

const VERSION_LABEL = /^v([1-9][0-9]*)$/;

/** The `v<n>` label of a version number; throws a `TypeError` for a number that is not one. */
export function policyVersionLabel(versionNumber: number): string {
  if (!Number.isSafeInteger(versionNumber) || versionNumber < 1) {
    throw new TypeError('a policy version number must be a positive safe integer');
  }
  return `v${String(versionNumber)}`;
}

/** The version number of a `v<n>` label, or `undefined` when the text is not one. */
export function parsePolicyVersionLabel(label: unknown): number | undefined {
  if (typeof label !== 'string') return undefined;
  const match = VERSION_LABEL.exec(label);
  if (match?.[1] === undefined) return undefined;
  const versionNumber = Number(match[1]);
  return Number.isSafeInteger(versionNumber) ? versionNumber : undefined;
}

function isConditionString(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_CONDITION_STRING_LENGTH;
}

/**
 * True for a value the `policy_conditions_value_check` and the `platform/policy` kinds admit: a
 * finite number, a boolean, a string of at most 1,000 characters, a list of at most 1,000 such
 * strings, or exactly a governed placeholder (`isUnresolved`). Any other object is refused, so a
 * placeholder can never carry an extra field such as a default.
 */
export function isConditionValue(value: unknown): value is ConditionValue {
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value === 'boolean') return true;
  if (typeof value === 'string') return isConditionString(value);
  if (Array.isArray(value)) {
    return value.length <= MAX_CONDITION_LIST_LENGTH && value.every(isConditionString);
  }
  return isUnresolved(value);
}

function conditionValueCopy(value: ConditionValue): ConditionValue {
  if (Array.isArray(value)) return Object.freeze([...(value as readonly string[])]);
  if (isUnresolved(value)) return Object.freeze({ kind: 'unresolved', decision: value.decision });
  return value;
}

/**
 * Checks a version's values and returns a frozen copy: each name in the `definePolicy` grammar,
 * each value a `ConditionValue`, a placeholder kept as itself. Throws a `TypeError` naming the
 * parameter, never the value.
 */
export function policyConditions(input: unknown): PolicyConditions {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new TypeError('policy version conditions must be an object of parameter values');
  }
  const copy: Record<string, ConditionValue> = {};
  for (const [name, value] of Object.entries(input as Record<string, unknown>)) {
    if (!isParameterName(name)) {
      throw new TypeError('a policy parameter name must be camel case of at most 64 characters');
    }
    if (!isConditionValue(value)) {
      throw new TypeError(
        `parameter "${name}" must be a number, boolean, string, string list or governed placeholder`,
      );
    }
    copy[name] = conditionValueCopy(value);
  }
  return Object.freeze(copy);
}

/** The aggregate as the repository reads it. */
export interface PolicyVersionAggregate {
  readonly id: string;
  readonly policyDefinitionId: string;
  /** The definition's name, read by join. */
  readonly policyName: string;
  readonly versionNumber: number;
  /** `v<n>`, generated from the number (`policy_versions.policy_version`). */
  readonly label: string;
  readonly scope: PolicyScope;
  readonly state: PolicyVersionState;
  readonly effectiveFrom: Date | null;
  readonly effectiveTo: Date | null;
  readonly conditions: PolicyConditions;
  readonly createdBy: ActorReference;
  readonly approvedBy: ActorReference | null;
  readonly approvedAt: Date | null;
  readonly stateChangedAt: Date;
  readonly activatedAt: Date | null;
  readonly retiredAt: Date | null;
  /** The optimistic-concurrency version (FIX-API-004 `versionedUpdate`). */
  readonly version: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** What `createDraft` inserts: the number is allocated by the repository, the state is `DRAFT`. */
export interface NewPolicyVersionDraft {
  readonly id?: string;
  readonly policyDefinitionId: string;
  readonly scope: PolicyScope;
  readonly conditions: PolicyConditions;
  readonly effectiveFrom: Date | null;
  readonly effectiveTo: Date | null;
  readonly createdBy: ActorReference;
}

export interface NewPolicyVersionDraftInput {
  readonly id?: string;
  readonly policyDefinitionId: string;
  /** A scope input or a `PolicyScope`; validated again with `PolicyScope.create`. */
  readonly scope: unknown;
  readonly conditions: Readonly<Record<string, unknown>>;
  readonly effectiveFrom?: Date | null;
  readonly effectiveTo?: Date | null;
  readonly createdBy: ActorReference;
}

/**
 * Checks the effective window `policy_versions_effective_window_check` admits: an end needs a start
 * and is not before it. An empty window (end equal to start) is allowed, so PE-16 can close a
 * predecessor scheduled at the same instant.
 */
export function effectiveWindow(
  effectiveFrom: Date | null | undefined,
  effectiveTo: Date | null | undefined,
): { readonly effectiveFrom: Date | null; readonly effectiveTo: Date | null } {
  const from =
    effectiveFrom === undefined || effectiveFrom === null
      ? null
      : validDate(effectiveFrom, 'effectiveFrom');
  const to =
    effectiveTo === undefined || effectiveTo === null
      ? null
      : validDate(effectiveTo, 'effectiveTo');
  if (to !== null && (from === null || to.getTime() < from.getTime())) {
    throw new TypeError('effectiveTo needs an effectiveFrom and must not be before it');
  }
  return Object.freeze({ effectiveFrom: from, effectiveTo: to });
}

/**
 * Checks a new draft before any statement: the scope with `PolicyScope.create`
 * (`POLICY_SCOPE_INVALID`, PE-2), the values with `policyConditions`, the window, the policy
 * definition id, and the creating actor with `actorViolation` (`registry` defaults to
 * `SYSTEM_ACTORS`). Every other fault is a `TypeError` naming the field, never the value.
 */
export function newPolicyVersionDraft(
  input: NewPolicyVersionDraftInput,
  registry?: SystemActorRegistry,
): NewPolicyVersionDraft {
  const scope = PolicyScope.create(input.scope);
  if (input.id !== undefined && !isUuid(input.id)) throw new TypeError('id must be a uuid');
  if (!isUuid(input.policyDefinitionId)) throw new TypeError('policyDefinitionId must be a uuid');
  const conditions = policyConditions(input.conditions);
  const window = effectiveWindow(input.effectiveFrom, input.effectiveTo);
  const createdBy = actorReference(input.createdBy, 'createdBy', registry);
  return Object.freeze({
    ...(input.id === undefined ? {} : { id: input.id.toLowerCase() }),
    policyDefinitionId: input.policyDefinitionId.toLowerCase(),
    scope,
    conditions,
    effectiveFrom: window.effectiveFrom,
    effectiveTo: window.effectiveTo,
    createdBy,
  });
}

/** The approving actor and time, stored together (`policy_versions_approved_by_check`). */
export interface PolicyVersionApproval {
  readonly approvedBy: ActorReference;
  readonly approvedAt: Date;
}

/**
 * Checks an approval before it is saved: the approving actor through `actorViolation` and a valid
 * time. Whether this actor may approve this version (separation of duties, OD-0010-1) is
 * FIX-RISK-003's.
 */
export function policyVersionApproval(
  input: { readonly approvedBy: ActorReference; readonly approvedAt: Date },
  registry?: SystemActorRegistry,
): PolicyVersionApproval {
  return Object.freeze({
    approvedBy: actorReference(input.approvedBy, 'approvedBy', registry),
    approvedAt: validDate(input.approvedAt, 'approvedAt'),
  });
}
