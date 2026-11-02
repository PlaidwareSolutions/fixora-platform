import { AppError } from '@fixora/platform-errors';

import { type PolicyVersionState, isPolicyVersionState } from '../aggregates/policy-version.js';
import { POLICY_VERSION_TRANSITION_INVALID } from '../errors/risk-errors.js';

/**
 * The `PolicyVersion` state machine of ADR-0010 PE-12 (FIX-RISK-003 decision D2), as data: a frozen
 * list of the legal (state, operation) pairs, so a test enumerates it and its complement. `RETIRED`
 * is terminal: a rollback is a new version, never a reactivation (PE-13). `ACTIVE` is reached only
 * from `APPROVED`, so an `ACTIVE` version always carries an approval. Retire and abandon are
 * distinct operations because their guards differ (PE-7(b) for retire, never `ACTIVE` for
 * abandon). Migration `0013` refuses the same state pairs in the database
 * (`policy_versions_transition_check`).
 */

/** The PE-12 operations, in lifecycle order. */
export const POLICY_VERSION_OPERATIONS = Object.freeze([
  'create',
  'edit',
  'validate',
  'approve',
  'activate',
  'retire',
  'abandon',
] as const);

export type PolicyVersionOperation = (typeof POLICY_VERSION_OPERATIONS)[number];

export function isPolicyVersionOperation(value: unknown): value is PolicyVersionOperation {
  return (
    typeof value === 'string' && (POLICY_VERSION_OPERATIONS as readonly string[]).includes(value)
  );
}

/** One legal transition; `from` is `null` for the creation of a version. */
export interface PolicyVersionTransitionRule {
  readonly from: PolicyVersionState | null;
  readonly operation: PolicyVersionOperation;
  readonly to: PolicyVersionState;
}

const rule = (
  from: PolicyVersionState | null,
  operation: PolicyVersionOperation,
  to: PolicyVersionState,
): PolicyVersionTransitionRule => Object.freeze({ from, operation, to });

/** Every legal transition (the requirement's "State Transitions" table); every other pair is illegal. */
export const POLICY_VERSION_TRANSITIONS: readonly PolicyVersionTransitionRule[] = Object.freeze([
  rule(null, 'create', 'DRAFT'),
  rule('DRAFT', 'edit', 'DRAFT'),
  rule('DRAFT', 'validate', 'VALIDATED'),
  rule('VALIDATED', 'approve', 'APPROVED'),
  rule('APPROVED', 'activate', 'ACTIVE'),
  rule('ACTIVE', 'retire', 'RETIRED'),
  rule('DRAFT', 'abandon', 'RETIRED'),
  rule('VALIDATED', 'abandon', 'RETIRED'),
  rule('APPROVED', 'abandon', 'RETIRED'),
]);

function legalRule(
  from: PolicyVersionState | null,
  operation: PolicyVersionOperation,
): PolicyVersionTransitionRule | undefined {
  return POLICY_VERSION_TRANSITIONS.find(
    (candidate) => candidate.from === from && candidate.operation === operation,
  );
}

/** True when `operation` is a legal transition from `from` (`null`: no version yet). */
export function isPolicyVersionTransition(
  from: PolicyVersionState | null,
  operation: PolicyVersionOperation,
): boolean {
  return legalRule(from, operation) !== undefined;
}

/**
 * The state `operation` leads to from `from`. A pair outside the table is
 * `POLICY_VERSION_TRANSITION_INVALID` with `details { from, operation }`, both from closed sets.
 * Only `create` applies when there is no version (`from` `null`); any other operation there, an
 * unknown state or an unknown operation is a `TypeError` (a caller fault, fail closed).
 */
export function nextPolicyVersionState(
  from: PolicyVersionState | null,
  operation: PolicyVersionOperation,
): PolicyVersionState {
  if (!isPolicyVersionOperation(operation)) {
    throw new TypeError('nextPolicyVersionState: unknown operation');
  }
  if (from !== null && !isPolicyVersionState(from)) {
    throw new TypeError('nextPolicyVersionState: unknown state');
  }
  const found = legalRule(from, operation);
  if (found !== undefined) return found.to;
  if (from === null) {
    throw new TypeError(`nextPolicyVersionState: ${operation} needs an existing version`);
  }
  throw new AppError(POLICY_VERSION_TRANSITION_INVALID, { details: { from, operation } });
}
