import { isUuid } from './checks.js';
import { OPERATION_AGGREGATES, type OperationAggregate } from './vocabulary.js';

/**
 * The log context a Growth operation carries (domain specification section 19; FIX-GROW-001
 * decision D-19). The repositories take no logger and log nothing: the `database.transaction`
 * summary of FIX-DATA-003 is their record. The commands of FIX-GROW-002 add this context to their
 * own lines. It holds the domain and the aggregate, never a user id, a property id or a segment
 * value (specification section 18: logs avoid unnecessary sensitive data).
 */
export const GROWTH_DOMAIN = 'growth';

export type AggregateType = OperationAggregate;

export interface GrowthLogContext {
  readonly domain: typeof GROWTH_DOMAIN;
  readonly aggregate_type: AggregateType;
  readonly aggregate_id: string;
}

export function growthLogContext(
  aggregateType: AggregateType,
  aggregateId: string,
): GrowthLogContext {
  if (!OPERATION_AGGREGATES.includes(aggregateType)) {
    throw new TypeError('growthLogContext: unknown aggregate type');
  }
  if (!isUuid(aggregateId)) {
    throw new TypeError('growthLogContext: aggregateId must be a lowercase uuid');
  }
  return Object.freeze({
    domain: GROWTH_DOMAIN,
    aggregate_type: aggregateType,
    aggregate_id: aggregateId,
  });
}
