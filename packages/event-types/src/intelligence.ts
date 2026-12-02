/**
 * The registered Intelligence Platform payloads, version 1 (FIX-INT-004, plan section 4). The
 * machine-readable contracts are `contracts/events/intelligence/*.v1.schema.json`;
 * `@fixora/platform-events` validates a value against them, and these types never make a value
 * trustworthy by themselves. Identifiers of Intelligence records, version record ids, closed codes
 * and instants only: never a person, a diagnostic case id, a source event id, the code of a stage,
 * media or text (Intelligence specification sections 15 and 18; FIX-INT-002 review M-1).
 */

/** The four stages of the evaluation loop (Day-4 section 19.1), never merged (invariant 5). */
export type EvaluationStageV1 =
  'AI_PREDICTION' | 'HUMAN_REVIEW' | 'TECHNICIAN_CONFIRMATION' | 'FINAL_OUTCOME';

export interface ModelEvaluationRecordedPayloadV1 {
  readonly model_evaluation_id: string;
  /** The stage this event announces as written. */
  readonly stage: EvaluationStageV1;
  /** The prediction's version record ids (Diagnosis & AI's), by reference. */
  readonly model_version_id: string | null;
  readonly prompt_version_id: string | null;
  readonly rule_version_id: string | null;
  readonly recorded_at: string;
}

export interface ProjectionRebuiltPayloadV1 {
  readonly event_projection_id: string;
  readonly projection_key: string;
  readonly rebuilt_at: string;
}
