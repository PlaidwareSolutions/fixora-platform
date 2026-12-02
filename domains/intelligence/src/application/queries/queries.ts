import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import type {
  AnalyticsCatalogView,
  CatalogMetricView,
  DashboardProjectionView,
  DashboardValueView,
  GeoDensityView,
  MetricReadValueView,
  MetricValueView,
  MetricVersionView,
  MetricView,
  ModelEvaluationAgreementView,
  ModelEvaluationView,
  RegionDensityView,
} from '../../domain/aggregates/dto.js';
import type {
  CodedStage,
  EventProjection,
  MetricDefinition,
  MetricValueFilter,
  MetricValueSummary,
  ModelEvaluation,
} from '../../domain/aggregates/model.js';
import { INTELLIGENCE_METRIC_NOT_IN_CATALOG } from '../../domain/errors/intelligence-application-errors.js';
import {
  INTELLIGENCE_EVENT_PROJECTION_NOT_FOUND,
  INTELLIGENCE_METRIC_DEFINITION_NOT_FOUND,
  INTELLIGENCE_MODEL_EVALUATION_NOT_FOUND,
} from '../../domain/errors/intelligence-errors.js';
import { servedAsCurrent } from '../../domain/state-machines/projection-operations.js';
import { isCode, isUuid, isVersionNumber } from '../../domain/value-objects/checks.js';
import { OPERATIONAL_EVENT_COUNTS } from '../../contracts/events.js';
import {
  METRIC_CATALOG,
  catalogEntry,
  isCatalogMetric,
} from '../../domain/value-objects/metric-catalog.js';
import {
  type DisplayedValue,
  displayedValue,
  withheld,
} from '../../domain/value-objects/suppression.js';
import { metricDefinitionView } from '../commands/metric-commands.js';
import {
  type IntelligenceRuntime,
  type UserActor,
  iso,
  observed,
  requestInvalid,
} from '../commands/runtime.js';

/**
 * The Intelligence queries (FIX-INT-002 plan D-6 to D-9; specification section 8). Each runs in a
 * transaction the composition opens, reads only `intelligence` and answers a purpose-built DTO.
 * None is used by a transactional decision (invariant 1): only staff routes call them.
 *
 * - **Small groups (OD-W9-15).** Every count, rate or density is a `DisplayedValue`: withheld while
 *   the owner has not named the minimum group size (`null` on main: every value withheld), and once
 *   named, withheld when any count it is made of is below it. Nothing finer than a service region
 *   exists to return (FIX-INT-001 D-6).
 * - **Not current is never current (FIX-INT-003 D-7).** A value is shown only when its projection
 *   passes `servedAsCurrent`; otherwise it is withheld as `PROJECTION_NOT_CURRENT`, and a dashboard
 *   projection that is not `CURRENT` lists no value at all, with its state.
 * - **Only the metric list (OD-W9-13 A).** A metric key outside `METRIC_CATALOG` is 404.
 */
export const VALUE_PAGE_DEFAULT = 50;
export const VALUE_PAGE_LIMIT = 100;

function pageSize(limit: number | undefined): number {
  if (limit === undefined) return VALUE_PAGE_DEFAULT;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > VALUE_PAGE_LIMIT) {
    throw requestInvalid(['limit']);
  }
  return limit;
}

export interface MetricQuery {
  readonly definitionVersion?: number;
  readonly limit?: number;
}

function versionView(definition: MetricDefinition): MetricVersionView {
  const view = metricDefinitionView(
    definition,
    catalogEntry(definition.metricKey, definition.definitionVersion),
  );
  return Object.freeze({
    definition_version: view.definition_version,
    value_kind: view.value_kind,
    defined_at: view.defined_at,
    numerator_events: view.numerator_events,
    denominator_events: view.denominator_events,
  });
}

function valueView(summary: MetricValueSummary, value: DisplayedValue): MetricValueView {
  return Object.freeze({
    period_start: iso(summary.periodStart),
    period_end: iso(summary.periodEnd),
    market_id: summary.marketId,
    service_region_id: summary.serviceRegionId,
    computed_at: iso(summary.computedAt),
    value,
  });
}

/** Whether the projection may be served as current (FIX-INT-003 `servedAsCurrent`). */
function isServedAsCurrent(projection: EventProjection): boolean {
  try {
    servedAsCurrent(projection);
    return true;
  } catch (error) {
    if (error instanceof AppError) return false;
    throw error;
  }
}

/** Loads each projection once per read; a value always names one (a foreign key). */
function projectionLoader(runtime: IntelligenceRuntime, tx: Transaction) {
  const loaded = new Map<string, EventProjection>();
  return async (id: string): Promise<EventProjection> => {
    const cached = loaded.get(id);
    if (cached !== undefined) return cached;
    const projection = await runtime.projections.loadProjection(tx, id);
    if (projection === undefined) throw new Error('a metric value names no projection');
    loaded.set(id, projection);
    return projection;
  };
}

/** The value of a summary under the composed minimum, withheld when its projection is not current. */
function shown(
  runtime: IntelligenceRuntime,
  summary: MetricValueSummary,
  projection: EventProjection,
): DisplayedValue {
  if (!isServedAsCurrent(projection)) return withheld('PROJECTION_NOT_CURRENT');
  return displayedValue(summary, runtime.minimumGroupSize);
}

/** The definition a metric read lists: the version asked for, or the newest. */
async function selectedDefinition(
  runtime: IntelligenceRuntime,
  tx: Transaction,
  metricKey: unknown,
  query: MetricQuery,
): Promise<{
  readonly selected: MetricDefinition;
  readonly versions: readonly MetricDefinition[];
}> {
  if (!isCode(metricKey)) throw requestInvalid(['metric_key']);
  if (query.definitionVersion !== undefined && !isVersionNumber(query.definitionVersion)) {
    throw requestInvalid(['definition_version']);
  }
  if (!isCatalogMetric(metricKey)) throw new AppError(INTELLIGENCE_METRIC_NOT_IN_CATALOG);
  const versions = await runtime.metrics.listMetricVersions(tx, metricKey);
  const selected =
    query.definitionVersion === undefined
      ? versions.at(-1)
      : versions.find((v) => v.definitionVersion === query.definitionVersion);
  if (selected === undefined) throw new AppError(INTELLIGENCE_METRIC_DEFINITION_NOT_FOUND);
  return { selected, versions };
}

async function readValues(
  runtime: IntelligenceRuntime,
  tx: Transaction,
  filter: MetricValueFilter,
  limit: number,
): Promise<{
  readonly values: readonly MetricReadValueView[];
  readonly hasMore: boolean;
}> {
  const page = await runtime.metrics.listValueSummaries(tx, filter, limit + 1);
  const projectionOf = projectionLoader(runtime, tx);
  const values: MetricReadValueView[] = [];
  for (const summary of page.slice(0, limit)) {
    const projection = await projectionOf(summary.eventProjectionId);
    values.push(
      Object.freeze({
        ...valueView(summary, shown(runtime, summary, projection)),
        projection_key: projection.projectionKey,
        projection_state: projection.state,
      }),
    );
  }
  return { values: Object.freeze(values), hasMore: page.length > limit };
}

/** `GetMetric`: the versions the list holds for the key, and the values of one version. */
export async function getMetric(
  runtime: IntelligenceRuntime,
  tx: Transaction,
  metricKey: unknown,
  query: MetricQuery = {},
): Promise<MetricView> {
  return observed(
    runtime,
    'GetMetric',
    { type: 'MetricDefinition', id: () => undefined },
    async () => {
      const limit = pageSize(query.limit);
      const { selected, versions } = await selectedDefinition(runtime, tx, metricKey, query);
      const { values, hasMore } = await readValues(
        runtime,
        tx,
        { metricDefinitionId: selected.id },
        limit,
      );
      return Object.freeze({
        metric_key: selected.metricKey,
        definition_version: selected.definitionVersion,
        value_kind: selected.valueKind,
        minimum_group_size: runtime.minimumGroupSize,
        versions: Object.freeze(versions.map(versionView)),
        values,
        has_more: hasMore,
      });
    },
  );
}

/**
 * `GetGeoDensity`: the values of one version per service region only (OD-W9-15: "counts only per
 * service region or market, never per ZIP, community or cell"), each under the minimum.
 */
export async function getGeoDensity(
  runtime: IntelligenceRuntime,
  tx: Transaction,
  metricKey: unknown,
  query: MetricQuery = {},
): Promise<GeoDensityView> {
  return observed(
    runtime,
    'GetGeoDensity',
    { type: 'MetricDefinition', id: () => undefined },
    async () => {
      const limit = pageSize(query.limit);
      const { selected } = await selectedDefinition(runtime, tx, metricKey, query);
      const { values, hasMore } = await readValues(
        runtime,
        tx,
        { metricDefinitionId: selected.id, serviceRegionOnly: true },
        limit,
      );
      return Object.freeze({
        metric_key: selected.metricKey,
        definition_version: selected.definitionVersion,
        level: 'SERVICE_REGION' as const,
        minimum_group_size: runtime.minimumGroupSize,
        regions: values as readonly RegionDensityView[],
        has_more: hasMore,
      });
    },
  );
}

/**
 * `GetDashboardProjection`: a projection's state and, only while it is served as current, the
 * values computed from it, each under the minimum.
 */
export async function getDashboardProjection(
  runtime: IntelligenceRuntime,
  tx: Transaction,
  projectionKey: unknown,
  query: { readonly limit?: number } = {},
): Promise<DashboardProjectionView> {
  let projectionId: string | undefined;
  return observed(
    runtime,
    'GetDashboardProjection',
    { type: 'EventProjection', id: () => projectionId },
    async () => {
      const limit = pageSize(query.limit);
      if (!isCode(projectionKey)) throw requestInvalid(['projection_key']);
      const projection = await runtime.projections.findProjection(tx, projectionKey);
      if (projection === undefined) throw new AppError(INTELLIGENCE_EVENT_PROJECTION_NOT_FOUND);
      projectionId = projection.id;
      const current = isServedAsCurrent(projection);
      const values: DashboardValueView[] = [];
      let hasMore = false;
      if (current) {
        const page = await runtime.metrics.listValueSummaries(
          tx,
          { eventProjectionId: projection.id },
          limit + 1,
        );
        hasMore = page.length > limit;
        const definitions = new Map<string, MetricDefinition>();
        for (const summary of page.slice(0, limit)) {
          let definition = definitions.get(summary.metricDefinitionId);
          if (definition === undefined) {
            definition = await runtime.metrics.loadMetricDefinition(tx, summary.metricDefinitionId);
            if (definition === undefined) throw new Error('a metric value names no definition');
            definitions.set(definition.id, definition);
          }
          values.push(
            Object.freeze({
              ...valueView(summary, shown(runtime, summary, projection)),
              metric_key: definition.metricKey,
              definition_version: definition.definitionVersion,
            }),
          );
        }
      }
      return Object.freeze({
        projection_key: projection.projectionKey,
        state: projection.state,
        served_as_current: current,
        state_changed_at: iso(projection.stateChangedAt),
        version: projection.version,
        minimum_group_size: runtime.minimumGroupSize,
        values: Object.freeze(values),
        has_more: hasMore,
      });
    },
  );
}

/** The projections the code feeds (FIX-INT-004 D-1: one). */
export const KNOWN_PROJECTION_KEYS: readonly string[] = Object.freeze([OPERATIONAL_EVENT_COUNTS]);

/**
 * `ListAnalyticsCatalog` (FIX-MGMT-011 D-2): the metric list in code with the instant each version
 * was recorded (or `null`), and the known projections with their state (or `null` while the worker
 * has made no row). It answers what a staff screen may ask the other reads for, so the screen types
 * no key. It reads no fact and no value, so it carries no count, rate or density at all.
 */
export async function listAnalyticsCatalog(
  runtime: IntelligenceRuntime,
  tx: Transaction,
): Promise<AnalyticsCatalogView> {
  return observed(
    runtime,
    'ListAnalyticsCatalog',
    { type: 'MetricDefinition', id: () => undefined },
    async () => {
      const metrics: CatalogMetricView[] = [];
      for (const metricKey of [...new Set(METRIC_CATALOG.map((e) => e.metricKey))]) {
        const recorded = await runtime.metrics.listMetricVersions(tx, metricKey);
        const entries = METRIC_CATALOG.filter((e) => e.metricKey === metricKey).sort(
          (a, b) => a.definitionVersion - b.definitionVersion,
        );
        const [first] = entries;
        if (first === undefined) continue;
        metrics.push(
          Object.freeze({
            metric_key: metricKey,
            source: first.source,
            versions: Object.freeze(
              entries.map((e) => {
                const stored = recorded.find((r) => r.definitionVersion === e.definitionVersion);
                return Object.freeze({
                  definition_version: e.definitionVersion,
                  value_kind: e.valueKind,
                  numerator_events: [...e.numeratorEvents],
                  denominator_events:
                    e.denominatorEvents === null ? null : [...e.denominatorEvents],
                  defined_at: stored === undefined ? null : iso(stored.createdAt),
                });
              }),
            ),
          }),
        );
      }
      const projections = [];
      for (const projectionKey of KNOWN_PROJECTION_KEYS) {
        const projection = await runtime.projections.findProjection(tx, projectionKey);
        projections.push(
          Object.freeze({
            projection_key: projectionKey,
            state: projection?.state ?? null,
            state_changed_at: projection === undefined ? null : iso(projection.stateChangedAt),
            version: projection?.version ?? null,
          }),
        );
      }
      return Object.freeze({
        minimum_group_size: runtime.minimumGroupSize,
        metrics: Object.freeze(metrics),
        projections: Object.freeze(projections),
      });
    },
  );
}

const stageView = (stage: CodedStage | null) =>
  stage === null ? null : Object.freeze({ code: stage.code, recorded_at: iso(stage.at) });

function evaluationView(evaluation: ModelEvaluation): ModelEvaluationView {
  const p = evaluation.prediction;
  return Object.freeze({
    id: evaluation.id,
    consent_checked_at: iso(evaluation.consentCheckedAt),
    prediction: Object.freeze({
      outcome: p.outcome,
      classification: p.classification,
      confidence: p.confidence,
      model_version_id: p.modelVersionId,
      prompt_version_id: p.promptVersionId,
      rule_version_id: p.ruleVersionId,
      predicted_at: iso(p.at),
    }),
    human_review: stageView(evaluation.humanReview),
    technician_confirmation: stageView(evaluation.technicianConfirmation),
    final_outcome: stageView(evaluation.finalOutcome),
    created_at: iso(evaluation.createdAt),
    updated_at: iso(evaluation.updatedAt),
  });
}

/**
 * `GetModelEvaluation`: one evaluation record, structured stage codes only, without the person or
 * any source event id. A person-linked record (OD-W9-14), so every read is audited with its viewer
 * in the read's transaction (the FIX-OPS-002 `GetOpsCase` rule).
 */
export async function getModelEvaluation(
  runtime: IntelligenceRuntime,
  tx: Transaction,
  viewer: UserActor,
  evaluationId: unknown,
): Promise<ModelEvaluationView> {
  let id: string | undefined;
  return observed(
    runtime,
    'GetModelEvaluation',
    { type: 'ModelEvaluation', id: () => id },
    async () => {
      if (!isUuid(evaluationId)) throw requestInvalid(['evaluation_id']);
      const evaluation = await runtime.evaluations.loadEvaluation(tx, evaluationId);
      if (evaluation === undefined) throw new AppError(INTELLIGENCE_MODEL_EVALUATION_NOT_FOUND);
      id = evaluation.id;
      await runtime.audit(tx, {
        actor: { type: 'user', id: viewer.userId },
        action: 'intelligence.model-evaluation.read',
        resource: { type: 'model_evaluation', id: evaluation.id },
      });
      return evaluationView(evaluation);
    },
  );
}

export interface AgreementQuery {
  readonly modelVersionId: unknown;
  readonly promptVersionId: unknown;
  readonly ruleVersionId: unknown;
}

/**
 * `GetModelEvaluationAgreement` (FIX-INT-006): for one exact AI version set, the evaluations
 * recorded, how many of those reviewed had a prediction outcome equal to the review's, and how many
 * a technician confirmed. Counts of what is stored now (a withdrawn or erased person's records are
 * gone), each a `DisplayedValue` under the composed minimum (OD-W9-15; `null` on main, so every
 * figure is withheld). Not audited as a person-linked read: it returns no person, case, evaluation
 * or event identifier, and a set with no evaluation is indistinguishable from any small group.
 * Only the exact set is read, so the groups of two reads at one instant never overlap. The counts
 * are live: the same set read at two instants can differ by one household (G-INT-006-1, part of
 * OD-W9-15, as are the differences between the figures of one answer).
 */
export async function getModelEvaluationAgreement(
  runtime: IntelligenceRuntime,
  tx: Transaction,
  query: AgreementQuery,
): Promise<ModelEvaluationAgreementView> {
  return observed(
    runtime,
    'GetModelEvaluationAgreement',
    { type: 'ModelEvaluation', id: () => undefined },
    async () => {
      const { modelVersionId, promptVersionId, ruleVersionId } = query;
      if (!isUuid(modelVersionId) || !isUuid(promptVersionId) || !isUuid(ruleVersionId)) {
        throw requestInvalid([
          ...(isUuid(modelVersionId) ? [] : ['model_version_id']),
          ...(isUuid(promptVersionId) ? [] : ['prompt_version_id']),
          ...(isUuid(ruleVersionId) ? [] : ['rule_version_id']),
        ]);
      }
      const counts = await runtime.evaluations.countAgreement(tx, {
        modelVersionId,
        promptVersionId,
        ruleVersionId,
      });
      const minimum = runtime.minimumGroupSize;
      // the remainder that disagreed is as much a group as the part that agreed (plan D-3)
      const disagreed = counts.reviewed - counts.agreedWithReview;
      const agreement =
        minimum !== null && disagreed < minimum
          ? withheld('BELOW_MINIMUM_GROUP_SIZE')
          : displayedValue(
              { numerator: counts.agreedWithReview, denominator: counts.reviewed },
              minimum,
            );
      return Object.freeze({
        model_version_id: modelVersionId,
        prompt_version_id: promptVersionId,
        rule_version_id: ruleVersionId,
        minimum_group_size: minimum,
        evaluations: displayedValue({ numerator: counts.evaluations, denominator: null }, minimum),
        review_agreement: agreement,
        technician_confirmed: displayedValue(
          { numerator: counts.technicianConfirmed, denominator: null },
          minimum,
        ),
      });
    },
  );
}
