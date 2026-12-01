import type { GrantEntitlementRequest } from '@fixora/api-client';

/**
 * The closed entitlement list (OD-W10-12 A, deny by default; `GrantEntitlementRequest.entitlement_key`
 * in the contract, held equal to this by `ecosystem-api.test.ts`). The grant form offers these keys
 * only, never a typed one (D-7). Each is an event about the partner's own integration; nothing about
 * customers, their homes or their jobs is on the list (OD-W10-04 A).
 */
export type EntitlementKey = GrantEntitlementRequest['entitlement_key'];

export const ENTITLEMENT_KEYS: readonly EntitlementKey[] = Object.freeze([
  'PARTNER_CREATED',
  'INTEGRATION_CONFIGURED',
  'INTEGRATION_ACTIVATED',
  'INTEGRATION_DEGRADED',
  'INTEGRATION_DISABLED',
  'EXTERNAL_IDENTIFIER_MAPPED',
  'WEBHOOK_DELIVERY_FAILED',
  'EXTERNAL_CATALOG_SYNCED',
]);

/** What a grant of each key means, in plain words. */
export const ENTITLEMENT_TEXT: Readonly<Record<EntitlementKey, string>> = Object.freeze({
  PARTNER_CREATED: 'It concerns the creation of the partner record.',
  INTEGRATION_CONFIGURED: 'It concerns the configuration of its integrations.',
  INTEGRATION_ACTIVATED: 'It concerns its integrations becoming active.',
  INTEGRATION_DEGRADED: 'It concerns its integrations being degraded.',
  INTEGRATION_DISABLED: 'It concerns its integrations being disabled.',
  EXTERNAL_IDENTIFIER_MAPPED: 'It concerns its external identifiers being mapped.',
  WEBHOOK_DELIVERY_FAILED: 'It concerns deliveries to it failing.',
  EXTERNAL_CATALOG_SYNCED: 'It concerns its catalogue being synchronised.',
});
