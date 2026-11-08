import { AppError, type ErrorDefinition } from '@fixora/platform-errors';
import type { JsonObject } from '@fixora/shared-types';

import {
  IDENTITY_STATE_INVALID,
  IDENTITY_TRANSITION_NOT_ALLOWED,
} from '../errors/identity-errors.js';

/**
 * The shape every FIX-ID-003 transition shares (decision D2). A transition is a pure function of
 * the aggregate state and its input, with an explicit `now` where time matters: no I/O, no clock,
 * no logging. It returns the new state with the before and after summaries FIX-ID-002 audits, or a
 * refusal. Every pair outside the D1 table is refused with `IDENTITY_TRANSITION_NOT_ALLOWED`, a
 * same-state request included; `alreadyInState` marks the refusal of a request whose target is the
 * current state, so a repeat is recognisable and writes nothing.
 */

/** State names and ids only: never personal data (requirement, Audit Requirements). */
export type AuditSummary = Readonly<Record<string, string | null>>;

export interface Changed<S> {
  readonly outcome: 'changed';
  readonly state: S;
  readonly audit: { readonly before: AuditSummary; readonly after: AuditSummary };
}

export interface Refused {
  readonly outcome: 'refused';
  readonly error: AppError;
  readonly alreadyInState: boolean;
}

export type TransitionResult<S> = Changed<S> | Refused;

/** The machine names `details.machine` carries. */
export type MachineName =
  | 'account'
  | 'household_invitation'
  | 'organization_invitation'
  | 'consent'
  | 'property_access_grant'
  | 'role_assignment'
  | 'household_membership'
  | 'household_role';

export function changed<S>(state: S, before: AuditSummary, after: AuditSummary): Changed<S> {
  return Object.freeze({
    outcome: 'changed' as const,
    state,
    audit: Object.freeze({
      before: Object.freeze({ ...before }),
      after: Object.freeze({ ...after }),
    }),
  });
}

export function refusal(
  definition: ErrorDefinition,
  details?: JsonObject,
  alreadyInState = false,
): Refused {
  const error =
    details === undefined ? new AppError(definition) : new AppError(definition, { details });
  return Object.freeze({ outcome: 'refused' as const, error, alreadyInState });
}

/** The D2 refusal of a pair outside the table; `alreadyInState` when `current` is the target. */
export function notAllowed(
  machine: MachineName,
  operation: string,
  current: string,
  target: string,
): Refused {
  return refusal(
    IDENTITY_TRANSITION_NOT_ALLOWED,
    { machine, operation, current_state: current },
    current === target,
  );
}

/** Fails closed on a state outside its closed set (D5, D10): an internal error, never a default. */
export function stateInvalid(): never {
  throw new AppError(IDENTITY_STATE_INVALID);
}

/** One row of a D1 table: the states an operation leaves from and the state it reaches. */
export interface TransitionRule<S extends string> {
  readonly from: readonly S[];
  readonly to: S;
}

/** The rule of `operation` in `table`; an operation outside the table is a programming error. */
export function ruleFor<O extends string, S extends string>(
  table: Readonly<Record<O, TransitionRule<S>>>,
  operation: O,
  caller: string,
): TransitionRule<S> {
  if (!Object.hasOwn(table, operation)) {
    throw new TypeError(`${caller}: unknown operation ${operation}`);
  }
  return table[operation];
}

/** The target of `operation` from `current`, or the D2 refusal. */
export function applyRule<S extends string>(
  machine: MachineName,
  operation: string,
  rule: TransitionRule<S>,
  current: S,
): { readonly to: S } | Refused {
  if (rule.from.includes(current)) return { to: rule.to };
  return notAllowed(machine, operation, current, rule.to);
}

export function isRefused(value: object): value is Refused {
  return (value as { outcome?: unknown }).outcome === 'refused';
}
