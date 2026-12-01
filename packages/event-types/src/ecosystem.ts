/**
 * The registered Ecosystem payloads, version 1 (FIX-ECO-004, plan section 3). The machine-readable
 * contracts are `contracts/events/ecosystem/*.v1.schema.json`; `@fixora/platform-events` validates a
 * value against them, and these types never make a value trustworthy by themselves. Payloads carry
 * partner and integration ids, health and sync status and instants (Canonical Event Catalog section
 * 23): never a secret, a credential variable name, an endpoint address, an external id, a display
 * name, a staff reason code, or a user, household, property or work-order identifier.
 */

export interface PartnerCreatedPayloadV1 {
  readonly partner_id: string;
  readonly created_at: string;
}

export interface IntegrationConfiguredPayloadV1 {
  readonly integration_id: string;
  readonly partner_id: string;
  readonly previous_state: 'DRAFT' | 'FAILED' | 'DISABLED';
  readonly configured_at: string;
}

export interface IntegrationActivatedPayloadV1 {
  readonly integration_id: string;
  readonly partner_id: string;
  readonly activated_at: string;
}

export interface IntegrationDegradedPayloadV1 {
  readonly integration_id: string;
  readonly partner_id: string;
  /** Who degraded it; only `STAFF` today (OD-W10-11 A). */
  readonly actor_kind: 'STAFF' | 'AUTOMATION';
  readonly degraded_at: string;
}

export interface IntegrationDisabledPayloadV1 {
  readonly integration_id: string;
  readonly partner_id: string;
  readonly previous_state: 'ACTIVE' | 'DEGRADED';
  readonly disabled_at: string;
}

export interface ExternalIdentifierMappedPayloadV1 {
  readonly external_identifier_id: string;
  readonly partner_id: string;
  readonly subject_type: 'PARTNER' | 'PARTNER_ORGANIZATION';
  /** Set exactly when `subject_type` is `PARTNER_ORGANIZATION`. */
  readonly partner_organization_id: string | null;
  readonly mapped_at: string;
}

export interface ExternalCatalogSyncedPayloadV1 {
  readonly catalog_reference_id: string;
  readonly partner_id: string;
  readonly last_synced_at: string;
}

/** The keys a delivery may carry (FIX-ECO-004 plan D-4). */
export type ExposableEventKeyV1 =
  | 'INTEGRATION_ACTIVATED'
  | 'INTEGRATION_DEGRADED'
  | 'INTEGRATION_DISABLED'
  | 'WEBHOOK_TEST';

export interface WebhookDeliveryFailedPayloadV1 {
  readonly webhook_delivery_id: string;
  readonly partner_id: string;
  readonly integration_id: string;
  readonly event_type: ExposableEventKeyV1;
  readonly final_reason:
    | 'DESTINATION_REFUSED'
    | 'NOT_DELIVERABLE'
    | 'SECRET_UNAVAILABLE'
    | 'PARTNER_REJECTED'
    | 'RETRY_SETTINGS_UNCONFIGURED'
    | 'RETRY_BUDGET_EXHAUSTED';
  readonly attempts_made: number;
  /** Every final failure is flagged for a person (OD-W10-14 A). */
  readonly escalate: true;
  readonly failed_at: string;
}
