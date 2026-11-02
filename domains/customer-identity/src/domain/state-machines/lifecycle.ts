import type { MachineName, TransitionResult, TransitionRule } from './transition.js';
import { applyRule, changed, isRefused, stateInvalid } from './transition.js';

/**
 * The (none) -> active -> ended streams of FIX-ID-003 D1: property access grants
 * (`GrantPropertyAccess`, `RevokePropertyAccess`), role assignments (`AssignRole`, `RevokeRole`)
 * and household memberships (ended only inside `CloseAccount`, ADR-0012 R20). A row is created
 * active, ends once, and is never reopened; a new grant is a new row. The state of a stream is
 * `none` (no such row, or none active for a start), `active` or `ended`.
 */

export const LIFECYCLE_STATES = Object.freeze(['none', 'active', 'ended'] as const);

export type LifecycleState = (typeof LIFECYCLE_STATES)[number];

export type LifecycleMachine = Extract<
  MachineName,
  'property_access_grant' | 'role_assignment' | 'household_membership'
>;

/** The operations of each stream: the start, then the end. Memberships start by acceptance. */
export const LIFECYCLE_OPERATIONS: Readonly<
  Record<LifecycleMachine, { readonly start: string; readonly end: string }>
> = Object.freeze({
  property_access_grant: Object.freeze({
    start: 'GrantPropertyAccess',
    end: 'RevokePropertyAccess',
  }),
  role_assignment: Object.freeze({ start: 'AssignRole', end: 'RevokeRole' }),
  household_membership: Object.freeze({
    start: 'AcceptHouseholdInvitation',
    end: 'CloseAccount',
  }),
});

const START: TransitionRule<LifecycleState> = Object.freeze({
  from: Object.freeze(['none'] as const),
  to: 'active',
});
const END: TransitionRule<LifecycleState> = Object.freeze({
  from: Object.freeze(['active'] as const),
  to: 'ended',
});

function known(state: unknown): LifecycleState {
  return typeof state === 'string' && (LIFECYCLE_STATES as readonly string[]).includes(state)
    ? (state as LifecycleState)
    : stateInvalid();
}

/** Start a stream: allowed only when no active row exists (`alreadyInState` when one does). */
export function startLifecycle(
  machine: LifecycleMachine,
  current: LifecycleState,
  id: string | null = null,
): TransitionResult<LifecycleState> {
  const state = known(current);
  const operation = LIFECYCLE_OPERATIONS[machine].start;
  const outcome = applyRule(machine, operation, START, state);
  if (isRefused(outcome)) return outcome;
  return changed(outcome.to, { id, state }, { id, state: outcome.to });
}

/** End a stream: allowed only from `active` (`alreadyInState` when already ended). */
export function endLifecycle(
  machine: LifecycleMachine,
  current: LifecycleState,
  id: string | null = null,
): TransitionResult<LifecycleState> {
  const state = known(current);
  const operation = LIFECYCLE_OPERATIONS[machine].end;
  const outcome = applyRule(machine, operation, END, state);
  if (isRefused(outcome)) return outcome;
  return changed(outcome.to, { id, state }, { id, state: outcome.to });
}
