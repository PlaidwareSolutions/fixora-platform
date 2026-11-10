import { isUuid } from './checks.js';

/**
 * The log context a Marketplace Fulfillment operation carries (domain specification section 19;
 * FIX-FUL-001 decision D-20). The repositories take no logger and log nothing: the
 * `database.transaction` summary of FIX-DATA-003 is their record. The commands of FIX-FUL-002 add
 * this context to their own lines. It holds the domain and the aggregate, never a position, an
 * address, a user id or a technician id.
 */
export const FULFILLMENT_DOMAIN = 'marketplace-fulfillment';

export const AGGREGATE_TYPES = Object.freeze([
  'ServiceRequest',
  'JobOffer',
  'Assignment',
  'Appointment',
] as const);
export type AggregateType = (typeof AGGREGATE_TYPES)[number];

export interface FulfillmentLogContext {
  readonly domain: typeof FULFILLMENT_DOMAIN;
  readonly aggregate_type: AggregateType;
  readonly aggregate_id: string;
}

export function fulfillmentLogContext(
  aggregateType: AggregateType,
  aggregateId: string,
): FulfillmentLogContext {
  if (!AGGREGATE_TYPES.includes(aggregateType)) {
    throw new TypeError('fulfillmentLogContext: unknown aggregate type');
  }
  if (!isUuid(aggregateId)) {
    throw new TypeError('fulfillmentLogContext: aggregateId must be a lowercase uuid');
  }
  return Object.freeze({
    domain: FULFILLMENT_DOMAIN,
    aggregate_type: aggregateType,
    aggregate_id: aggregateId,
  });
}
