/**
 * @fixora/domain-intelligence - public application contract (`contracts/public.ts`).
 *
 * FIX-INT-001: the closed vocabularies, as constants and types only. No DTO is published: the
 * queries that return them, and so their shape, are FIX-INT-002's. This file is the domain's sole
 * public entry point ("." in the exports map): other domains and applications can import nothing
 * else from this package. No repository, row, SQL, `Transaction` or persistence type is exported,
 * and nothing in `intelligence` is read by a transactional decision (invariant 1); the contract test
 * holds the runtime export list.
 */
export {
  EVALUATION_STAGES,
  EXPERIMENT_STATES,
  GATED_EXPERIMENT_STATES,
  METRIC_VALUE_KINDS,
  PROJECTION_STATES,
} from '../domain/value-objects/vocabulary.js';
export type {
  EvaluationStage,
  ExperimentState,
  MetricValueKind,
  ProjectionState,
} from '../domain/value-objects/vocabulary.js';
