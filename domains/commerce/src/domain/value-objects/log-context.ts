import { isUuid } from './checks.js';
import { OPERATION_AGGREGATES, type OperationAggregate } from './vocabulary.js';

/**
 * The log context a Commerce operation carries (domain specification section 19; FIX-COM-001
 * decision D-20). The repositories take no logger and log nothing: the `database.transaction`
 * summary of FIX-DATA-003 is their record. The commands of FIX-COM-002 add this context to their own
 * lines. It holds the domain and the aggregate, never a user id, an amount or a provider reference
 * (section 18: never log payment credentials).
 */
export const COMMERCE_DOMAIN = 'commerce';

export type AggregateType = OperationAggregate;

export interface CommerceLogContext {
  readonly domain: typeof COMMERCE_DOMAIN;
  readonly aggregate_type: AggregateType;
  readonly aggregate_id: string;
}

export function commerceLogContext(
  aggregateType: AggregateType,
  aggregateId: string,
): CommerceLogContext {
  if (!OPERATION_AGGREGATES.includes(aggregateType)) {
    throw new TypeError('commerceLogContext: unknown aggregate type');
  }
  if (!isUuid(aggregateId)) {
    throw new TypeError('commerceLogContext: aggregateId must be a lowercase uuid');
  }
  return Object.freeze({
    domain: COMMERCE_DOMAIN,
    aggregate_type: aggregateType,
    aggregate_id: aggregateId,
  });
}
