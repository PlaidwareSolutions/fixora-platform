import { isUuid } from './checks.js';
import { OPERATION_AGGREGATES, type OperationAggregate } from './vocabulary.js';

/**
 * The log context an Engagement operation carries (domain specification section 19; FIX-ENG-001
 * decision D-19). The repositories take no logger and log nothing: the `database.transaction`
 * summary of FIX-DATA-003 is their record. The commands of FIX-ENG-002 add this context to their
 * own lines. It holds the domain and the aggregate, never a user id, a provider reference or
 * template wording (specification section 18: minimise sensitive payloads in logs).
 */
export const ENGAGEMENT_DOMAIN = 'engagement';

export type AggregateType = OperationAggregate;

export interface EngagementLogContext {
  readonly domain: typeof ENGAGEMENT_DOMAIN;
  readonly aggregate_type: AggregateType;
  readonly aggregate_id: string;
}

export function engagementLogContext(
  aggregateType: AggregateType,
  aggregateId: string,
): EngagementLogContext {
  if (!OPERATION_AGGREGATES.includes(aggregateType)) {
    throw new TypeError('engagementLogContext: unknown aggregate type');
  }
  if (!isUuid(aggregateId)) {
    throw new TypeError('engagementLogContext: aggregateId must be a lowercase uuid');
  }
  return Object.freeze({
    domain: ENGAGEMENT_DOMAIN,
    aggregate_type: aggregateType,
    aggregate_id: aggregateId,
  });
}
