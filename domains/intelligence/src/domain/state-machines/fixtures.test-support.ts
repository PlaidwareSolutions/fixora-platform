import type {
  EventProjection,
  Experiment,
  MetricDefinition,
  ModelEvaluation,
  NewAnalyticsFact,
  NewMetricValue,
} from '../aggregates/model.js';
import type { ExperimentState, ProjectionState } from '../value-objects/vocabulary.js';
import type { Variant } from './assignment.js';
import type { SourceHead } from './projection-operations.js';

/**
 * Loaded aggregates and inputs for the pure rule tests of FIX-INT-003 (test-only). Fixed ids, so a
 * test reads the same values each run; every rule is pure, so no database is involved.
 */
export const at = new Date('2026-12-01T12:00:00.000Z');
export const later = (minutes: number): Date => new Date(at.getTime() + minutes * 60_000);

export const IDS = Object.freeze({
  projection: '0b6f6a52-0d6c-4d3e-9a51-6f0d6c8a0001',
  experiment: '0b6f6a52-0d6c-4d3e-9a51-6f0d6c8a0002',
  subject: '0b6f6a52-0d6c-4d3e-9a51-6f0d6c8a0003',
  headEvent: '0b6f6a52-0d6c-4d3e-9a51-6f0d6c8a0004',
  olderEvent: '0b6f6a52-0d6c-4d3e-9a51-6f0d6c8a0005',
  definition: '0b6f6a52-0d6c-4d3e-9a51-6f0d6c8a0006',
  evaluation: '0b6f6a52-0d6c-4d3e-9a51-6f0d6c8a0007',
  case: '0b6f6a52-0d6c-4d3e-9a51-6f0d6c8a0008',
  predictionEvent: '0b6f6a52-0d6c-4d3e-9a51-6f0d6c8a0009',
  reviewEvent: '0b6f6a52-0d6c-4d3e-9a51-6f0d6c8a000a',
  technicianEvent: '0b6f6a52-0d6c-4d3e-9a51-6f0d6c8a000b',
  finalEvent: '0b6f6a52-0d6c-4d3e-9a51-6f0d6c8a000c',
  market: '0b6f6a52-0d6c-4d3e-9a51-6f0d6c8a000d',
});

/** The head a complete build must have reached: the newest source event. */
export const HEAD: SourceHead = Object.freeze({
  kind: 'AT',
  eventId: IDS.headEvent,
  occurredAt: later(5),
});
export const EMPTY_HEAD: SourceHead = Object.freeze({ kind: 'EMPTY' });

/**
 * A loaded projection in `state`, by default with its watermark at `HEAD` (so it is complete);
 * `watermark: null` gives an empty one.
 */
export function projection(
  state: ProjectionState,
  watermark: { readonly eventId: string; readonly occurredAt: Date } | null = {
    eventId: IDS.headEvent,
    occurredAt: later(5),
  },
): EventProjection {
  return Object.freeze({
    id: IDS.projection,
    projectionKey: 'REQUESTS_BY_MARKET',
    state,
    stateChangedAt: at,
    lastSourceEventId: watermark?.eventId ?? null,
    lastSourceOccurredAt: watermark?.occurredAt ?? null,
    version: 3,
    createdAt: at,
    updatedAt: at,
  });
}

export function experiment(
  state: ExperimentState,
  overrides: Partial<Experiment> = {},
): Experiment {
  return Object.freeze({
    id: IDS.experiment,
    experimentKey: 'BOOKING_FLOW',
    experimentVersion: 2,
    state,
    stateChangedAt: at,
    version: 4,
    createdAt: at,
    updatedAt: at,
    ...overrides,
  });
}

/** A two-variant list with an illustrative split (a test input, not a decided split). */
export const VARIANTS: readonly Variant[] = Object.freeze([
  Object.freeze({ code: 'CONTROL', weight: 1 }),
  Object.freeze({ code: 'TREATMENT', weight: 1 }),
]);

export function definition(overrides: Partial<MetricDefinition> = {}): MetricDefinition {
  return Object.freeze({
    id: IDS.definition,
    metricKey: 'REQUESTS_SUBMITTED',
    definitionVersion: 2,
    valueKind: 'COUNT',
    createdAt: at,
    ...overrides,
  });
}

export function valueInput(
  overrides: Partial<Omit<NewMetricValue, 'metricDefinitionId'>> = {},
): Omit<NewMetricValue, 'metricDefinitionId'> {
  return {
    eventProjectionId: IDS.projection,
    periodStart: at,
    periodEnd: later(60),
    marketId: IDS.market,
    serviceRegionId: null,
    numerator: 2,
    denominator: null,
    computedAt: later(61),
    sourceEventIds: [IDS.headEvent, IDS.olderEvent],
    ...overrides,
  };
}

export function factInput(overrides: Partial<NewAnalyticsFact> = {}): NewAnalyticsFact {
  return {
    eventProjectionId: IDS.projection,
    factType: 'SERVICE_REQUEST_SUBMITTED',
    sourceEventId: IDS.headEvent,
    sourceEventType: 'SERVICE_REQUEST_SUBMITTED',
    occurredAt: at,
    marketId: IDS.market,
    serviceRegionId: null,
    ...overrides,
  };
}

/** An evaluation with its prediction and a human review recorded. */
export function evaluation(overrides: Partial<ModelEvaluation> = {}): ModelEvaluation {
  return Object.freeze({
    id: IDS.evaluation,
    diagnosticCaseId: IDS.case,
    subjectUserId: IDS.subject,
    consentCheckedAt: at,
    prediction: Object.freeze({
      outcome: 'LIKELY_LEAK',
      classification: null,
      confidence: 0.8125,
      modelVersionId: null,
      promptVersionId: null,
      ruleVersionId: null,
      sourceEventId: IDS.predictionEvent,
      at,
    }),
    humanReview: Object.freeze({ code: 'CONFIRMED', sourceEventId: IDS.reviewEvent, at: later(1) }),
    technicianConfirmation: null,
    finalOutcome: null,
    createdAt: at,
    updatedAt: at,
    ...overrides,
  });
}
