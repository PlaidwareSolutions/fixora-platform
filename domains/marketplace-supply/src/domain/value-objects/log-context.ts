import { isUuid } from './checks.js';

/**
 * The log context a Marketplace Supply operation carries (domain specification section 19;
 * FIX-SUP-001 decision D-20). The repositories take no logger and log nothing: the
 * `database.transaction` summary of FIX-DATA-003 is their record. The commands of FIX-SUP-002 add
 * this context to their own lines. It holds the domain and the aggregate, never a licence, a policy
 * number, a name, an object key or a signed link.
 */
export const SUPPLY_DOMAIN = 'marketplace-supply';

export const AGGREGATE_TYPES = Object.freeze([
  'Contractor',
  'Technician',
  'Credential',
  'ServiceZone',
] as const);
export type AggregateType = (typeof AGGREGATE_TYPES)[number];

export interface SupplyLogContext {
  readonly domain: typeof SUPPLY_DOMAIN;
  readonly aggregate_type: AggregateType;
  readonly aggregate_id: string;
}

export function supplyLogContext(
  aggregateType: AggregateType,
  aggregateId: string,
): SupplyLogContext {
  if (!AGGREGATE_TYPES.includes(aggregateType)) {
    throw new TypeError('supplyLogContext: unknown aggregate type');
  }
  if (!isUuid(aggregateId)) {
    throw new TypeError('supplyLogContext: aggregateId must be a lowercase uuid');
  }
  return Object.freeze({
    domain: SUPPLY_DOMAIN,
    aggregate_type: aggregateType,
    aggregate_id: aggregateId,
  });
}
