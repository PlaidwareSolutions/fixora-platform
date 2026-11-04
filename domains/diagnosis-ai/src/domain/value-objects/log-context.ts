/**
 * The log context a Diagnosis & AI operation carries (domain specification section 19; FIX-DIAG-001
 * decision D-17). The repositories take no logger and log nothing: the `database.transaction`
 * summary of FIX-DATA-003 is their record. The commands of FIX-DIAG-002 add this context to their
 * own lines. It holds the domain and the aggregate, never media, a transcript, an answer, an object
 * key or a signed link.
 */
export const DIAGNOSIS_DOMAIN = 'diagnosis-ai';

export const AGGREGATE_TYPES = Object.freeze([
  'DiagnosticCase',
  'AIAnalysis',
  'HumanReview',
  'Estimate',
  'VersionRecord',
] as const);
export type AggregateType = (typeof AGGREGATE_TYPES)[number];

export interface DiagnosisLogContext {
  readonly domain: typeof DIAGNOSIS_DOMAIN;
  readonly aggregate_type: AggregateType;
  readonly aggregate_id: string;
}

export function diagnosisLogContext(
  aggregateType: AggregateType,
  aggregateId: string,
): DiagnosisLogContext {
  if (!AGGREGATE_TYPES.includes(aggregateType)) {
    throw new TypeError('diagnosisLogContext: unknown aggregate type');
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(aggregateId)) {
    throw new TypeError('diagnosisLogContext: aggregateId must be a lowercase uuid');
  }
  return Object.freeze({
    domain: DIAGNOSIS_DOMAIN,
    aggregate_type: aggregateType,
    aggregate_id: aggregateId,
  });
}
