/**
 * The closed vocabularies of the `intelligence` schema (FIX-INT-001 decisions D-5, D-7, D-9, D-11,
 * D-13). Each list is held equal to its named CHECK constraint of the `_intelligence-foundation.sql`
 * migration by the schema suite. The projection and experiment states are those of Intelligence
 * specification section 5; the moves between them are FIX-INT-003's. A value no source defines is
 * not here: projection keys, fact types, metric keys, experiment keys, variant codes and the codes
 * of an evaluation stage stay opaque upper-case codes.
 */

/** Specification section 5, `Projection`. */
export const PROJECTION_STATES = Object.freeze([
  'PENDING',
  'CURRENT',
  'STALE',
  'REBUILDING',
] as const);
export type ProjectionState = (typeof PROJECTION_STATES)[number];

/**
 * The one projection state in which its derived rows (facts and metric values) may be deleted, so
 * a rebuild can clear and re-derive them (invariant 6; decision D-5).
 */
export const CLEARABLE_PROJECTION_STATE = 'REBUILDING' satisfies ProjectionState;

/** Specification section 5, `Experiment`. */
export const EXPERIMENT_STATES = Object.freeze([
  'DRAFT',
  'RUNNING',
  'PAUSED',
  'COMPLETED',
] as const);
export type ExperimentState = (typeof EXPERIMENT_STATES)[number];

/**
 * OD-W9-11 A (founder round 27): no experiment runs on real people. `RUNNING` is refused by its
 * own named CHECK (`experiments_running_gated_check`) until the founder approves a live experiment
 * and an expand migration drops that constraint.
 */
export const GATED_EXPERIMENT_STATES = Object.freeze([
  'RUNNING',
] as const satisfies readonly ExperimentState[]);

/** Decision D-7: the shape of a metric value: a count, or a ratio of two counts. */
export const METRIC_VALUE_KINDS = Object.freeze(['COUNT', 'RATIO'] as const);
export type MetricValueKind = (typeof METRIC_VALUE_KINDS)[number];

/**
 * Decision D-11 (invariant 5; Day-4 section 19.1): the four stages a model evaluation keeps apart,
 * in the order of the evaluation loop.
 */
export const EVALUATION_STAGES = Object.freeze([
  'AI_PREDICTION',
  'HUMAN_REVIEW',
  'TECHNICIAN_CONFIRMATION',
  'FINAL_OUTCOME',
] as const);
export type EvaluationStage = (typeof EVALUATION_STAGES)[number];

/** The aggregates an operation id is recorded against (decision D-13). */
export const OPERATION_AGGREGATES = Object.freeze([
  'EventProjection',
  'MetricDefinition',
  'MetricValue',
  'Experiment',
  'ModelEvaluation',
] as const);
export type OperationAggregate = (typeof OPERATION_AGGREGATES)[number];

const member =
  <T extends string>(values: readonly T[]) =>
  (value: unknown): value is T =>
    typeof value === 'string' && (values as readonly string[]).includes(value);

export const isProjectionState = member(PROJECTION_STATES);
export const isExperimentState = member(EXPERIMENT_STATES);
export const isMetricValueKind = member(METRIC_VALUE_KINDS);
export const isOperationAggregate = member(OPERATION_AGGREGATES);
