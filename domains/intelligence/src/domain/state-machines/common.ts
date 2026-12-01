import { AppError } from '@fixora/platform-errors';

import { INTELLIGENCE_INVALID_STATE_TRANSITION } from '../errors/intelligence-rule-errors.js';
import { assertThat, isDate, isRecord, isUuid, isVersionNumber } from '../value-objects/checks.js';
import { type MachineDefinition, targetOf } from './transitions.js';

/**
 * Helpers shared by the operations (FIX-INT-003 plan section 4). Pure: no clock, no database, no
 * environment.
 */

/**
 * What an operation did, for FIX-INT-002's audit and FIX-INT-004's events: closed values and ids of
 * Intelligence records only, never a user id, a case id or a source event id.
 */
export interface TransitionRecord {
  readonly aggregate: string;
  readonly operation: string;
  readonly aggregateId: string;
  /** The version the operation read (the compare-and-set of the save). */
  readonly versionRead: number;
  readonly from: string;
  readonly to: string;
}

/** The first check of every operation: a pair the table does not hold is refused, nothing is written. */
export function moveTarget<State extends string, Operation extends string>(
  machine: MachineDefinition<State, Operation>,
  from: State,
  operation: Operation,
): State {
  const to = targetOf(machine, from, operation);
  if (to === undefined) {
    throw new AppError(INTELLIGENCE_INVALID_STATE_TRANSITION, {
      details: { aggregate: machine.aggregate, from, operation },
    });
  }
  return to;
}

/** Callers pass loaded aggregates; anything else is a programming error (the `TypeError` pattern). */
export function assertLoadedRoot(
  value: unknown,
  operation: string,
  name: string,
  isState: (state: unknown) => boolean,
): void {
  assertThat(isRecord(value), operation, name, `a loaded ${name}`);
  const root = value as Record<string, unknown>;
  assertThat(isUuid(root.id), operation, `${name}.id`, 'a lowercase uuid');
  assertThat(isVersionNumber(root.version), operation, `${name}.version`, 'a version');
  assertThat(isState(root.state), operation, `${name}.state`, 'a known state');
  assertThat(isDate(root.stateChangedAt), operation, `${name}.stateChangedAt`, 'a valid Date');
}

export interface Moved<State extends string> {
  readonly change: {
    readonly id: string;
    readonly expectedVersion: number;
    readonly expectedState: State;
    readonly state: State;
  };
  readonly transition: TransitionRecord;
}

export function record(
  machine: MachineDefinition<string, string>,
  operation: string,
  subject: { readonly id: string; readonly version: number },
  from: string,
  to: string,
): TransitionRecord {
  return Object.freeze({
    aggregate: machine.aggregate,
    operation,
    aggregateId: subject.id,
    versionRead: subject.version,
    from,
    to,
  });
}
