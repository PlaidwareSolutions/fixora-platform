import { isUuid } from './checks.js';
import { OPERATION_AGGREGATES, type OperationAggregate } from './vocabulary.js';

/**
 * The log context an Intelligence operation carries (domain specification section 19; FIX-INT-001
 * decision D-18). The repositories take no logger and log nothing: the `database.transaction`
 * summary of FIX-DATA-003 is their record. The commands of FIX-INT-002 add this context to their
 * own lines. It holds the domain and the aggregate, never a user id or a case id (specification
 * section 18: logs avoid unnecessary sensitive data). A model evaluation is logged by its own id,
 * which names no person.
 */
export const INTELLIGENCE_DOMAIN = 'intelligence';

export type AggregateType = OperationAggregate;

export interface IntelligenceLogContext {
  readonly domain: typeof INTELLIGENCE_DOMAIN;
  readonly aggregate_type: AggregateType;
  readonly aggregate_id: string;
}

export function intelligenceLogContext(
  aggregateType: AggregateType,
  aggregateId: string,
): IntelligenceLogContext {
  if (!OPERATION_AGGREGATES.includes(aggregateType)) {
    throw new TypeError('intelligenceLogContext: unknown aggregate type');
  }
  if (!isUuid(aggregateId)) {
    throw new TypeError('intelligenceLogContext: aggregateId must be a lowercase uuid');
  }
  return Object.freeze({
    domain: INTELLIGENCE_DOMAIN,
    aggregate_type: aggregateType,
    aggregate_id: aggregateId,
  });
}
