import {
  EXPERIMENT_STATES,
  PROJECTION_STATES,
  type ExperimentState,
  type ProjectionState,
} from '../value-objects/vocabulary.js';

/**
 * The transition tables of FIX-INT-003 (plan section 3). They are the only place a state move is
 * listed: every operation looks its target up here, and tests hold each table EQUAL to the arrows
 * of Intelligence specification section 5 plus its dated amendment of 2026-12-01 (decision D-3),
 * to the plan, and to every state pair. A pair the tables do not list is refused with
 * `INTELLIGENCE_INVALID_STATE_TRANSITION`.
 *
 * A definition holds states and operations only: no threshold, target or band (FD-16 is Wave 11;
 * Constitution section 13 rule 5).
 *
 * `Projection`: `PENDING` is initial; no state is terminal (a current projection can go stale and
 * be rebuilt any number of times). `Experiment`: `DRAFT` is initial, `COMPLETED` terminal, and the
 * one edge into `RUNNING` is refused by its operation while OD-W9-11 A stands (decision D-5). The
 * `Forecast` machine is not built (OD-W9-16 A; decision D-6).
 */

export interface Transition<State extends string, Operation extends string> {
  readonly from: State;
  readonly operation: Operation;
  readonly to: State;
}

export const PROJECTION_OPERATIONS = Object.freeze([
  'completeBuild',
  'markStale',
  'startRebuild',
  'completeRebuild',
] as const);
export type ProjectionOperation = (typeof PROJECTION_OPERATIONS)[number];

export const EXPERIMENT_OPERATIONS = Object.freeze([
  'startExperiment',
  'pauseExperiment',
  'completeExperiment',
] as const);
export type ExperimentOperation = (typeof EXPERIMENT_OPERATIONS)[number];

const row = <State extends string, Operation extends string>(
  from: State,
  operation: Operation,
  to: State,
): Transition<State, Operation> => Object.freeze({ from, operation, to });

export const PROJECTION_TRANSITIONS: readonly Transition<ProjectionState, ProjectionOperation>[] =
  Object.freeze([
    // the sure arrows of specification section 5
    row('PENDING', 'completeBuild', 'CURRENT'),
    row('STALE', 'startRebuild', 'REBUILDING'),
    row('REBUILDING', 'completeRebuild', 'CURRENT'),
    // the amendment of 2026-12-01 resolves the indented branch (decision D-3): from CURRENT only
    row('CURRENT', 'markStale', 'STALE'),
  ]);

export const EXPERIMENT_TRANSITIONS: readonly Transition<ExperimentState, ExperimentOperation>[] =
  Object.freeze([
    // the chain of specification section 5, as drawn (decision D-4: no resume, no other end)
    row('DRAFT', 'startExperiment', 'RUNNING'),
    row('RUNNING', 'pauseExperiment', 'PAUSED'),
    row('PAUSED', 'completeExperiment', 'COMPLETED'),
  ]);

export interface MachineDefinition<State extends string, Operation extends string> {
  readonly aggregate: string;
  readonly states: readonly State[];
  /** The state a new row starts in (the insert's default); no row enters it. */
  readonly initial: State;
  /** States no row leaves. Declared, not derived, so a new state must be placed on purpose. */
  readonly terminal: readonly State[];
  readonly transitions: readonly Transition<State, Operation>[];
}

export const PROJECTION_MACHINE: MachineDefinition<ProjectionState, ProjectionOperation> =
  Object.freeze({
    aggregate: 'EventProjection',
    states: PROJECTION_STATES,
    initial: 'PENDING',
    terminal: Object.freeze([] as const),
    transitions: PROJECTION_TRANSITIONS,
  });

export const EXPERIMENT_MACHINE: MachineDefinition<ExperimentState, ExperimentOperation> =
  Object.freeze({
    aggregate: 'Experiment',
    states: EXPERIMENT_STATES,
    initial: 'DRAFT',
    terminal: Object.freeze(['COMPLETED'] as const),
    transitions: EXPERIMENT_TRANSITIONS,
  });

export const MACHINES = Object.freeze([PROJECTION_MACHINE, EXPERIMENT_MACHINE] as const);

/** The one projection state that may be served as current (the requirement's business rule). */
export const SERVABLE_PROJECTION_STATE = 'CURRENT' satisfies ProjectionState;

/** The one experiment state in which a subject may be assigned (FIX-INT-001 D-10). */
export const ASSIGNING_EXPERIMENT_STATE = 'RUNNING' satisfies ExperimentState;

/** The one target of a (state, operation) pair, or `undefined` when the table has no such row. */
export function targetOf<State extends string, Operation extends string>(
  machine: MachineDefinition<State, Operation>,
  from: State,
  operation: Operation,
): State | undefined {
  return machine.transitions.find((t) => t.from === from && t.operation === operation)?.to;
}

/** True when some operation moves `from` to `to` directly. */
export function isLegalMove<State extends string, Operation extends string>(
  machine: MachineDefinition<State, Operation>,
  from: State,
  to: State,
): boolean {
  return machine.transitions.some((t) => t.from === from && t.to === to);
}
