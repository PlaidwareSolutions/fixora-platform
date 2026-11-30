/**
 * The shape of an Operations state machine (FIX-OPS-003 plan D-1, the FIX-ENG-003 shape). A table
 * row is one drawn or amended arrow; a stay is an operation that is allowed in a state without moving
 * it (a reassignment, a note). Pure: no clock, no database, no IO.
 */

export interface Transition<State extends string, Operation extends string> {
  readonly from: State;
  readonly operation: Operation;
  readonly to: State;
}

export interface Stay<State extends string, Operation extends string> {
  readonly operation: Operation;
  readonly in: readonly State[];
}

export interface MachineDefinition<State extends string, Operation extends string> {
  readonly aggregate: 'OpsCase' | 'ManualAction';
  readonly states: readonly State[];
  readonly operations: readonly Operation[];
  /** The state a new row starts in (the insert's default); no row enters it. */
  readonly initial: State;
  /** States no row leaves. Declared, not derived, so a new state must be placed on purpose. */
  readonly terminal: readonly State[];
  readonly transitions: readonly Transition<State, Operation>[];
  readonly stays: readonly Stay<State, Operation>[];
}

export const row = <State extends string, Operation extends string>(
  from: State,
  operation: Operation,
  to: State,
): Transition<State, Operation> => Object.freeze({ from, operation, to });

/** One row per source state of an operation with a single target. */
export const rows = <State extends string, Operation extends string>(
  from: readonly State[],
  operation: Operation,
  to: State,
): Transition<State, Operation>[] => from.map((f) => row(f, operation, to));

/**
 * The state `operation` leaves `from` in: the row's target, `from` itself for a stay, or `undefined`
 * when the machine has neither (the operation is refused).
 */
export function outcomeOf<State extends string, Operation extends string>(
  machine: MachineDefinition<State, Operation>,
  from: State,
  operation: Operation,
): State | undefined {
  const target = machine.transitions.find((t) => t.from === from && t.operation === operation)?.to;
  if (target !== undefined) return target;
  return machine.stays.some((s) => s.operation === operation && s.in.includes(from))
    ? from
    : undefined;
}
