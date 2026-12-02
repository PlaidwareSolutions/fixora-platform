import type { DisplayedValue } from '../value-objects/suppression.js';
import type { MetricValueKind, ProjectionState } from '../value-objects/vocabulary.js';

/**
 * The purpose-built answers of the Intelligence commands and queries (FIX-INT-002 plan D-8;
 * specification section 8: "purpose-built DTOs rather than persistence entities"). Snake case,
 * instants as ISO-8601 strings. What none of them carries (the requirement's rule; plan D-9): media,
 * free text, contact data, an address or anything below a service region; a person's user id; the
 * source event ids a value counted (pseudonymous, FIX-INT-001 review M-1). Every count is a
 * `DisplayedValue`: withheld unless the owner's minimum group size is named and met (OD-W9-15).
 * `apps/api`'s contract test holds the published schemas of these shapes to that rule.
 */

/** One definition version as the metric list describes it. */
export interface MetricVersionView {
  readonly definition_version: number;
  readonly value_kind: MetricValueKind;
  readonly defined_at: string;
  readonly numerator_events: readonly string[];
  readonly denominator_events: readonly string[] | null;
}

export interface MetricDefinitionView extends MetricVersionView {
  readonly id: string;
  readonly metric_key: string;
}

/** One stored value: its period and place (a market or service region, or neither) and its value. */
export interface MetricValueView {
  readonly period_start: string;
  readonly period_end: string;
  readonly market_id: string | null;
  readonly service_region_id: string | null;
  readonly computed_at: string;
  readonly value: DisplayedValue;
}

/** A value of a metric read: with the projection it was computed from and that projection's state. */
export interface MetricReadValueView extends MetricValueView {
  readonly projection_key: string;
  readonly projection_state: ProjectionState;
}

/** GetMetric. */
export interface MetricView {
  readonly metric_key: string;
  /** The version whose values are listed: the one asked for, or the newest defined. */
  readonly definition_version: number;
  readonly value_kind: MetricValueKind;
  /** The minimum the metric reads apply to event counts: `null` (G-INT-002-1; every value withheld). */
  readonly minimum_group_size: number | null;
  readonly versions: readonly MetricVersionView[];
  readonly values: readonly MetricReadValueView[];
  readonly has_more: boolean;
}

/** A value of a dashboard projection: the metric and version it is a value of. */
export interface DashboardValueView extends MetricValueView {
  readonly metric_key: string;
  readonly definition_version: number;
}

/** GetDashboardProjection. */
export interface DashboardProjectionView {
  readonly projection_key: string;
  readonly state: ProjectionState;
  /** FIX-INT-003 D-7: only a `CURRENT` projection is served as current; otherwise no value is listed. */
  readonly served_as_current: boolean;
  readonly state_changed_at: string;
  readonly version: number;
  readonly minimum_group_size: number | null;
  readonly values: readonly DashboardValueView[];
  readonly has_more: boolean;
}

/** One service region's value of GetGeoDensity. */
export interface RegionDensityView extends MetricReadValueView {
  readonly service_region_id: string;
}

/** GetGeoDensity: per service region only, never finer (OD-W9-15). */
export interface GeoDensityView {
  readonly metric_key: string;
  readonly definition_version: number;
  readonly level: 'SERVICE_REGION';
  readonly minimum_group_size: number | null;
  readonly regions: readonly RegionDensityView[];
  readonly has_more: boolean;
}

/** Stages 2 to 4 of an evaluation: a code and its instant (invariant 5). */
export interface EvaluationStageView {
  readonly code: string;
  readonly recorded_at: string;
}

/**
 * GetModelEvaluation: structured fields only (OD-W9-14); no person, no source event id and no
 * diagnostic case id (a direct join key to one household's case; review M-1, plan D-9).
 */
export interface ModelEvaluationView {
  readonly id: string;
  readonly consent_checked_at: string;
  readonly prediction: {
    readonly outcome: string;
    readonly classification: string | null;
    readonly confidence: number | null;
    readonly model_version_id: string | null;
    readonly prompt_version_id: string | null;
    readonly rule_version_id: string | null;
    readonly predicted_at: string;
  };
  readonly human_review: EvaluationStageView | null;
  readonly technician_confirmation: EvaluationStageView | null;
  readonly final_outcome: EvaluationStageView | null;
  readonly created_at: string;
  readonly updated_at: string;
}

/**
 * GetModelEvaluationAgreement (FIX-INT-006): the figures of one exact AI version set. It carries no
 * person, case, evaluation or event identifier, only the three version ids the caller sent and
 * three values under the minimum group size.
 */
export interface ModelEvaluationAgreementView {
  readonly model_version_id: string;
  readonly prompt_version_id: string;
  readonly rule_version_id: string;
  /** OD-W9-15: the owner's minimum, in distinct homeowners (10); `null` withholds every value. */
  readonly minimum_group_size: number | null;
  /**
   * Every shown count is rounded down to a multiple of this (the minimum), and the agreement's
   * numerator is its share of the rounded total at the nearest multiple (G-INT-006-1); `null` when
   * no minimum is composed.
   */
  readonly rounded_to: number | null;
  /** The evaluations recorded under the set (a count: no denominator). */
  readonly evaluations: DisplayedValue;
  /**
   * Agreement with the human review: evaluations whose prediction outcome equals the review's
   * outcome, over the evaluations reviewed. Withheld also when the disagreeing remainder is below
   * the minimum (plan D-3).
   */
  readonly review_agreement: DisplayedValue;
  /** The evaluations a technician confirmed (a count, not an agreement: G-INT-004-5). */
  readonly technician_confirmed: DisplayedValue;
}

/** The answer of RebuildProjection: the projection as the command left it. */
export interface ProjectionCommandView {
  readonly projection_key: string;
  readonly state: ProjectionState;
  readonly version: number;
  readonly state_changed_at: string;
}

/** The answer of RecordModelEvaluation (system only): the evaluation and whether this call wrote. */
export interface EvaluationRecordView {
  readonly evaluation_id: string;
  readonly written: boolean;
}

/** One version of the metric list, with the instant it was recorded, or `null` while it is not. */
export interface CatalogVersionView {
  readonly definition_version: number;
  readonly value_kind: MetricValueKind;
  readonly numerator_events: readonly string[];
  readonly denominator_events: readonly string[] | null;
  readonly defined_at: string | null;
}

/** One metric of the metric list and every version the list holds for it. */
export interface CatalogMetricView {
  readonly metric_key: string;
  readonly source: 'INITIAL_DEPLOYMENT_SPECIFICATION_48' | 'MASTER_BUSINESS_PLAN';
  readonly versions: readonly CatalogVersionView[];
}

/** One projection the code knows; its state fields are `null` while no row exists for it yet. */
export interface CatalogProjectionView {
  readonly projection_key: string;
  readonly state: ProjectionState | null;
  readonly state_changed_at: string | null;
  readonly version: number | null;
}

/** ListAnalyticsCatalog (FIX-MGMT-011 D-2): what can be read, with no count, rate or density. */
export interface AnalyticsCatalogView {
  readonly minimum_group_size: number | null;
  readonly metrics: readonly CatalogMetricView[];
  readonly projections: readonly CatalogProjectionView[];
}
