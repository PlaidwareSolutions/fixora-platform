import type { MetricValueKind } from './vocabulary.js';

/**
 * The initial metric list (FIX-INT-002 plan D-3; OD-W9-13 A, adopted by the lead and reported in
 * founder round 27: "a short list drawn from those sources whose inputs are registered events, with
 * no target, band or colour"). Each entry is one numbered definition version: the metric key, its
 * kind, and the canonical event types it counts (a `COUNT` counts its numerator events; a `RATIO`
 * is the count of its numerator events over the count of its denominator events, in one period and
 * place). `DefineMetric` records a version only when this list holds it, so a stored definition
 * version always names a reviewed meaning (invariant 3: a changed meaning is a new entry with the
 * next version, never an edit of a published one). FIX-INT-004's `ComputeMetrics` reads the events
 * from here.
 *
 * What is deliberately absent: a target, band, colour or threshold (FD-16, Wave 11); a metric that
 * counts distinct households or people (lead item G-INT-001-1: no household key exists); a backlog
 * or age gauge already given by the owning domains under the FIX-OBS-003 workflow-health convention
 * (`<domain>.<aggregate>.<state>` count and oldest age: cases stuck, requests waiting, scope-change
 * pending age, open claims and complaints, credential expirations); a metric whose event carries the
 * fact only in its payload (the AI failure rate and the critical notification failures of Initial
 * Deployment Specification section 48: no event type says "failed" or "critical", and the list
 * counts event types only); and the Commerce failure metrics (no payment provider is composed,
 * OD-W6-17). `metric-catalog.test.ts` holds every event type to the registered events of
 * `contracts/events/registry.json` and every entry to this shape.
 */
export interface MetricCatalogEntry {
  readonly metricKey: string;
  readonly definitionVersion: number;
  readonly valueKind: MetricValueKind;
  /** The canonical event types counted: a `COUNT`'s count, a `RATIO`'s numerator. */
  readonly numeratorEvents: readonly string[];
  /** A `RATIO`'s denominator event types; `null` for a `COUNT`. */
  readonly denominatorEvents: readonly string[] | null;
  /** Where the metric is named: Initial Deployment Specification section 48, or the business plan. */
  readonly source: 'INITIAL_DEPLOYMENT_SPECIFICATION_48' | 'MASTER_BUSINESS_PLAN';
}

const entry = (value: MetricCatalogEntry): MetricCatalogEntry =>
  Object.freeze({
    ...value,
    numeratorEvents: Object.freeze([...value.numeratorEvents]),
    denominatorEvents:
      value.denominatorEvents === null ? null : Object.freeze([...value.denominatorEvents]),
  });

export const METRIC_CATALOG: readonly MetricCatalogEntry[] = Object.freeze([
  // section 48 "safety escalation count"
  entry({
    metricKey: 'SAFETY_ESCALATIONS',
    definitionVersion: 1,
    valueKind: 'COUNT',
    numeratorEvents: ['fixora.diagnosis_ai.safety_escalated'],
    denominatorEvents: null,
    source: 'INITIAL_DEPLOYMENT_SPECIFICATION_48',
  }),
  // section 48 "human review rate": reviews requested per completed AI analysis
  entry({
    metricKey: 'HUMAN_REVIEW_RATE',
    definitionVersion: 1,
    valueKind: 'RATIO',
    numeratorEvents: ['fixora.diagnosis_ai.human_review_requested'],
    denominatorEvents: ['fixora.diagnosis_ai.ai_analysis_completed'],
    source: 'INITIAL_DEPLOYMENT_SPECIFICATION_48',
  }),
  // section 48 "no-tech-available count", as the event that records it: a request matching could
  // not place and handed to a person
  entry({
    metricKey: 'MANUAL_DISPATCHES',
    definitionVersion: 1,
    valueKind: 'COUNT',
    numeratorEvents: ['fixora.marketplace_fulfillment.manual_dispatch_required'],
    denominatorEvents: null,
    source: 'INITIAL_DEPLOYMENT_SPECIFICATION_48',
  }),
  // section 48 "job-offer acceptance rate" (the business plan's "acceptance")
  entry({
    metricKey: 'JOB_OFFER_ACCEPTANCE_RATE',
    definitionVersion: 1,
    valueKind: 'RATIO',
    numeratorEvents: ['fixora.marketplace_fulfillment.job_accepted'],
    denominatorEvents: ['fixora.marketplace_fulfillment.job_offered'],
    source: 'INITIAL_DEPLOYMENT_SPECIFICATION_48',
  }),
  // the business plan's "booking conversion": service requests per diagnostic result delivered, as
  // event counts in one period (not a per-household funnel: G-INT-001-1)
  entry({
    metricKey: 'BOOKING_CONVERSION_RATE',
    definitionVersion: 1,
    valueKind: 'RATIO',
    numeratorEvents: ['fixora.marketplace_fulfillment.service_requested'],
    denominatorEvents: ['fixora.diagnosis_ai.diagnostic_result_ready'],
    source: 'MASTER_BUSINESS_PLAN',
  }),
]);

/** The catalogue entry of one metric key and definition version, if the list holds it. */
export function catalogEntry(
  metricKey: string,
  definitionVersion: number,
): MetricCatalogEntry | undefined {
  return METRIC_CATALOG.find(
    (e) => e.metricKey === metricKey && e.definitionVersion === definitionVersion,
  );
}

/** Whether the list names the metric key at all. */
export function isCatalogMetric(metricKey: string): boolean {
  return METRIC_CATALOG.some((e) => e.metricKey === metricKey);
}
