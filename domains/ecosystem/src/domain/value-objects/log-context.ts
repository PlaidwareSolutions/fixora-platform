import { isUuid } from './checks.js';
import { OPERATION_AGGREGATES, type OperationAggregate } from './vocabulary.js';

/**
 * The log context an Ecosystem operation carries (domain specification section 19; FIX-ECO-001
 * decision D-19). The repositories take no logger and log nothing: the `database.transaction`
 * summary of FIX-DATA-003 is their record. The commands of FIX-ECO-002 add this context to their
 * own lines. It holds the domain and the aggregate, never a variable name, an endpoint URL or an
 * external id (specification section 18: logs avoid secrets and unnecessary sensitive data).
 */
export const ECOSYSTEM_DOMAIN = 'ecosystem';

export type AggregateType = OperationAggregate;

export interface EcosystemLogContext {
  readonly domain: typeof ECOSYSTEM_DOMAIN;
  readonly aggregate_type: AggregateType;
  readonly aggregate_id: string;
}

export function ecosystemLogContext(
  aggregateType: AggregateType,
  aggregateId: string,
): EcosystemLogContext {
  if (!OPERATION_AGGREGATES.includes(aggregateType)) {
    throw new TypeError('ecosystemLogContext: unknown aggregate type');
  }
  if (!isUuid(aggregateId)) {
    throw new TypeError('ecosystemLogContext: aggregateId must be a lowercase uuid');
  }
  return Object.freeze({
    domain: ECOSYSTEM_DOMAIN,
    aggregate_type: aggregateType,
    aggregate_id: aggregateId,
  });
}
