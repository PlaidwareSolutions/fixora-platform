/**
 * The patterns behind the FIX-INT-001 D-14 tests, shared by the static scan of the migration text
 * (`forbidden-columns.test.ts`) and the live scan of `information_schema`
 * (`schema.integration.test.ts`). Test-only.
 */

/**
 * The names media, a transcript, free text, contact data, an address or a location (OD-W9-14;
 * Intelligence section 18; OD-W9-15 placeholder), a household, a target, band, colour, threshold
 * or minimum group size (OD-W9-13 A, OD-W9-15), money, a score, a forecast or a geospatial cell
 * (OD-W9-16 A) would hide behind.
 */
export const FORBIDDEN_NAME =
  /(^|_)(media|photo|image|video|audio|recording|transcript|transcripts|text|note|notes|comment|comments|description|summary|narrative|reason|body|content|message|payload|label|title|name|email|phone|sms|address|contact|street|postal|zip|community|household|property|location|lat|lng|latitude|longitude|geo|geom|cell|consent|consents|preference|preferences|target|band|colour|color|threshold|goal|minimum|min|suppressed|suppression|anonymity|amount|price|fee|currency|revenue|cost|score|rank|rating|forecast|forecasts|demand|supply|feature)(_|$)/;

/**
 * The one column name allowed past `FORBIDDEN_NAME`: the instant of the live consent read at evaluation
 * time (OD-W9-14 placeholder; decision D-11). It holds a time, never a consent record.
 */
export const ALLOWED_NAMES: ReadonlySet<string> = new Set([
  'model_evaluations.consent_checked_at',
  // FIX-INT-004 D-8: the same instant on a link, written only after a granted read
  'evaluation_links.consent_checked_at',
]);

/**
 * Column types that could carry a free-form document, a blob, a list or money. `numeric` is
 * refused except on the one confidence column (`ALLOWED_NUMERIC`).
 */
export const FORBIDDEN_TYPE =
  /^(numeric|money|bigint|real|double precision|json|jsonb|bytea|ARRAY|character varying|varchar|xml|tsvector|point|geometry|geography)\b|\[\]$/;

/** The model confidence, as Diagnosis & AI records it (a number from 0 to 1; decision D-11). */
export const ALLOWED_NUMERIC: ReadonlySet<string> = new Set([
  'model_evaluations.prediction_confidence',
]);

/**
 * The exact columns of the eleven `intelligence` tables (nine of FIX-INT-001, two of FIX-INT-004) and their types as the migration writes them
 * (FIX-INT-001 plan section 3, D-5 to D-13; the FIX-ECO-001 review D1 pin). Both tests hold the
 * schema equal to this list, so any later column (a note, a contact address, a threshold, a
 * location) fails until it is reviewed and added here on purpose.
 */
export const EXPECTED_COLUMNS: Readonly<Record<string, readonly (readonly [string, string])[]>> = {
  event_projections: [
    ['id', 'uuid'],
    ['projection_key', 'text'],
    ['state', 'text'],
    ['state_changed_at', 'timestamptz'],
    ['last_source_event_id', 'uuid'],
    ['last_source_occurred_at', 'timestamptz'],
    ['version', 'integer'],
    ['created_at', 'timestamptz'],
    ['updated_at', 'timestamptz'],
  ],
  analytics_facts: [
    ['id', 'uuid'],
    ['event_projection_id', 'uuid'],
    ['fact_type', 'text'],
    ['source_event_id', 'uuid'],
    ['source_event_type', 'text'],
    ['occurred_at', 'timestamptz'],
    ['market_id', 'uuid'],
    ['service_region_id', 'uuid'],
    ['created_at', 'timestamptz'],
  ],
  metric_definitions: [
    ['id', 'uuid'],
    ['metric_key', 'text'],
    ['definition_version', 'integer'],
    ['value_kind', 'text'],
    ['created_at', 'timestamptz'],
  ],
  metric_values: [
    ['id', 'uuid'],
    ['metric_definition_id', 'uuid'],
    ['event_projection_id', 'uuid'],
    ['period_start', 'timestamptz'],
    ['period_end', 'timestamptz'],
    ['market_id', 'uuid'],
    ['service_region_id', 'uuid'],
    ['numerator', 'integer'],
    ['denominator', 'integer'],
    ['computed_at', 'timestamptz'],
    ['created_at', 'timestamptz'],
  ],
  metric_value_sources: [
    ['metric_value_id', 'uuid'],
    ['source_event_id', 'uuid'],
  ],
  experiments: [
    ['id', 'uuid'],
    ['experiment_key', 'text'],
    ['experiment_version', 'integer'],
    ['state', 'text'],
    ['state_changed_at', 'timestamptz'],
    ['version', 'integer'],
    ['created_at', 'timestamptz'],
    ['updated_at', 'timestamptz'],
  ],
  experiment_assignments: [
    ['id', 'uuid'],
    ['experiment_id', 'uuid'],
    ['subject_user_id', 'uuid'],
    ['variant_code', 'text'],
    ['assigned_at', 'timestamptz'],
  ],
  model_evaluations: [
    ['id', 'uuid'],
    ['diagnostic_case_id', 'uuid'],
    ['subject_user_id', 'uuid'],
    ['consent_checked_at', 'timestamptz'],
    ['prediction_outcome', 'text'],
    ['prediction_classification', 'text'],
    ['prediction_confidence', 'numeric'],
    ['model_version_id', 'uuid'],
    ['prompt_version_id', 'uuid'],
    ['rule_version_id', 'uuid'],
    ['prediction_source_event_id', 'uuid'],
    ['predicted_at', 'timestamptz'],
    ['review_outcome', 'text'],
    ['review_source_event_id', 'uuid'],
    ['reviewed_at', 'timestamptz'],
    ['technician_finding_code', 'text'],
    ['technician_source_event_id', 'uuid'],
    ['technician_observed_at', 'timestamptz'],
    ['final_outcome_code', 'text'],
    ['outcome_source_event_id', 'uuid'],
    ['outcome_recorded_at', 'timestamptz'],
    ['created_at', 'timestamptz'],
    ['updated_at', 'timestamptz'],
  ],
  aggregate_operations: [
    ['aggregate_type', 'text'],
    ['aggregate_id', 'uuid'],
    ['operation_id', 'uuid'],
    ['command', 'text'],
    ['recorded_at', 'timestamptz'],
  ],
  // FIX-INT-004 D-8, D-9 (migration `_intelligence-evaluation-links-and-erasure.sql`)
  evaluation_links: [
    ['id', 'uuid'],
    ['link_kind', 'text'],
    ['reference_id', 'uuid'],
    ['diagnostic_case_id', 'uuid'],
    ['subject_user_id', 'uuid'],
    ['source_event_id', 'uuid'],
    ['consent_checked_at', 'timestamptz'],
    ['created_at', 'timestamptz'],
  ],
  // FIX-INT-004 D-13 (ADR-0017; the FIX-ENG-004 and FIX-GROW-004 tombstone)
  erasure_intents: [
    ['id', 'uuid'],
    ['user_id', 'uuid'],
    ['account_intent_id', 'uuid'],
    ['generation', 'integer'],
    ['phase', 'text'],
    ['requested_at', 'timestamptz'],
    ['erasable_from', 'timestamptz'],
    ['decided_at', 'timestamptz'],
    ['deleted_at', 'timestamptz'],
    ['version', 'integer'],
    ['created_at', 'timestamptz'],
    ['updated_at', 'timestamptz'],
  ],
};

/**
 * Invariant 5 (decision D-11): the four stages of a model evaluation, each its own columns: a code,
 * the canonical event it came from and its instant (the prediction adds its classification,
 * confidence and AI versions). No column is shared between two stages.
 */
export const EVALUATION_STAGE_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  AI_PREDICTION: [
    'prediction_outcome',
    'prediction_classification',
    'prediction_confidence',
    'model_version_id',
    'prompt_version_id',
    'rule_version_id',
    'prediction_source_event_id',
    'predicted_at',
  ],
  HUMAN_REVIEW: ['review_outcome', 'review_source_event_id', 'reviewed_at'],
  TECHNICIAN_CONFIRMATION: [
    'technician_finding_code',
    'technician_source_event_id',
    'technician_observed_at',
  ],
  FINAL_OUTCOME: ['final_outcome_code', 'outcome_source_event_id', 'outcome_recorded_at'],
};

/** The `information_schema.columns.data_type` spelling of a migration type. */
export const INFORMATION_SCHEMA_TYPE: Readonly<Record<string, string>> = {
  uuid: 'uuid',
  text: 'text',
  integer: 'integer',
  numeric: 'numeric',
  timestamptz: 'timestamp with time zone',
};

/** `table.column type` lines, sorted, for one comparison of the whole schema. */
export function columnLines(entries: readonly (readonly [string, string, string])[]): string[] {
  return entries.map(([table, column, type]) => `${table}.${column} ${type}`).sort();
}

export const EXPECTED_COLUMN_LINES: readonly string[] = columnLines(
  Object.entries(EXPECTED_COLUMNS).flatMap(([table, columns]) =>
    columns.map(([column, type]) => [table, column, type] as const),
  ),
);
