import { isUuid } from './checks.js';
import { OPERATIONS_AGGREGATES, type OperationsAggregate } from './vocabulary.js';

/**
 * The log context an Operations operation carries (domain specification section 19; FIX-OPS-001
 * decision D-19). The repositories take no logger and log nothing: the `database.transaction`
 * summary of FIX-DATA-003 is their record. The commands of FIX-OPS-002 add this context to their own
 * lines. It holds the domain and the aggregate, never a user id, a subject id or note text
 * (specification section 18: logs avoid unnecessary sensitive data).
 */
export const OPERATIONS_DOMAIN = 'operations';

export interface OperationsLogContext {
  readonly domain: typeof OPERATIONS_DOMAIN;
  readonly aggregate_type: OperationsAggregate;
  readonly aggregate_id: string;
}

export function operationsLogContext(
  aggregateType: OperationsAggregate,
  aggregateId: string,
): OperationsLogContext {
  if (!OPERATIONS_AGGREGATES.includes(aggregateType)) {
    throw new TypeError('operationsLogContext: unknown aggregate type');
  }
  if (!isUuid(aggregateId)) {
    throw new TypeError('operationsLogContext: aggregateId must be a lowercase uuid');
  }
  return Object.freeze({
    domain: OPERATIONS_DOMAIN,
    aggregate_type: aggregateType,
    aggregate_id: aggregateId,
  });
}
