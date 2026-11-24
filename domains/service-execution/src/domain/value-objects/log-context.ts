import { isUuid } from './checks.js';
import { OPERATION_AGGREGATES, type OperationAggregate } from './vocabulary.js';

/**
 * The log context a Service Execution operation carries (domain specification section 19;
 * FIX-SVC-001 decision D-20). The repositories take no logger and log nothing: the
 * `database.transaction` summary of FIX-DATA-003 is their record. The commands of FIX-SVC-002 add
 * this context to their own lines. It holds the domain and the aggregate, never a user id, a
 * technician id, a finding's text or an object key.
 */
export const SERVICE_DOMAIN = 'service-execution';

export type AggregateType = OperationAggregate;

export interface ServiceLogContext {
  readonly domain: typeof SERVICE_DOMAIN;
  readonly aggregate_type: AggregateType;
  readonly aggregate_id: string;
}

export function serviceLogContext(
  aggregateType: AggregateType,
  aggregateId: string,
): ServiceLogContext {
  if (!OPERATION_AGGREGATES.includes(aggregateType)) {
    throw new TypeError('serviceLogContext: unknown aggregate type');
  }
  if (!isUuid(aggregateId)) {
    throw new TypeError('serviceLogContext: aggregateId must be a lowercase uuid');
  }
  return Object.freeze({
    domain: SERVICE_DOMAIN,
    aggregate_type: aggregateType,
    aggregate_id: aggregateId,
  });
}
