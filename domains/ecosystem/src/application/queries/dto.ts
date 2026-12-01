import type {
  AttentionItem,
  CredentialReference,
  ExternalCatalogReference,
  ExternalIdentifier,
  Integration,
  Partner,
  PartnerEntitlement,
  PartnerOrganization,
  WebhookDelivery,
  WebhookEndpoint,
} from '../../domain/aggregates/model.js';
import {
  assertNoSecretDisclosure,
  credentialReferenceView,
} from '../../domain/state-machines/invariant-rules.js';
import type {
  AttentionKind,
  CredentialPurpose,
  EntitlementKey,
  ExternalSubjectType,
  IntegrationState,
  IntegrationTestOutcome,
  WebhookDeliveryState,
} from '../../domain/value-objects/vocabulary.js';

/**
 * The purpose-built read models of FIX-ECO-002 (plan section 4; specification section 8: "return
 * purpose-built DTOs rather than persistence entities"). Every one is built here and passed through
 * `assertNoSecretDisclosure` before it leaves (invariant 5; plan D-9): no DTO holds a credential
 * variable name or anything in its format, and the staff ids on an entitlement are not returned.
 * Instants are ISO 8601 UTC strings. The key names avoid the scanner's words on purpose
 * (`references`, never a key naming a credential or a secret).
 */

const iso = (value: Date): string => value.toISOString();
const isoOrNull = (value: Date | null): string | null => (value === null ? null : iso(value));

function checked<T>(dto: T, name: string): T {
  assertNoSecretDisclosure(dto, name);
  return Object.freeze(dto);
}

export interface PartnerSummaryDto {
  readonly id: string;
  readonly partner_key: string;
  readonly display_name: string;
  readonly created_at: string;
}

export interface PartnerOrganizationDto {
  readonly id: string;
  readonly display_name: string;
  readonly created_at: string;
}

export interface PartnerDto extends PartnerSummaryDto {
  readonly organizations: readonly PartnerOrganizationDto[];
}

const partnerSummary = (partner: Partner): PartnerSummaryDto => ({
  id: partner.id,
  partner_key: partner.partnerKey,
  display_name: partner.displayName,
  created_at: iso(partner.createdAt),
});

export const toPartnerSummaryDto = (partner: Partner): PartnerSummaryDto =>
  checked(partnerSummary(partner), 'PartnerSummaryDto');

export const toPartnerDto = (
  partner: Partner,
  organizations: readonly PartnerOrganization[],
): PartnerDto =>
  checked(
    {
      ...partnerSummary(partner),
      organizations: organizations.map((o) =>
        Object.freeze({ id: o.id, display_name: o.displayName, created_at: iso(o.createdAt) }),
      ),
    },
    'PartnerDto',
  );

export interface IntegrationLastTestDto {
  readonly outcome: IntegrationTestOutcome;
  readonly tested_at: string;
}

export interface IntegrationSummaryDto {
  readonly id: string;
  readonly partner_id: string;
  readonly adapter_key: string;
  readonly state: IntegrationState;
  readonly state_changed_at: string;
  readonly version: number;
  readonly last_test: IntegrationLastTestDto | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface WebhookEndpointDto {
  readonly id: string;
  /**
   * The partner's address, redacted (plan D-10): the scheme and host (with any port) followed by
   * `/…`, always, whatever the stored path. A path, query or fragment can carry a partner token, so
   * the full address stays with the transport and is never returned, snapshotted, audited or logged.
   */
  readonly url: string;
  readonly retired_at: string | null;
  readonly created_at: string;
}

/** A credential reference as an ordinary read shows it (`credentialReferenceView`): never the name. */
export interface ReferenceDto {
  readonly id: string;
  readonly purpose: CredentialPurpose;
  readonly webhook_endpoint_id: string | null;
  readonly registered_at: string;
  readonly retired_at: string | null;
}

export interface IntegrationStatusDto extends IntegrationSummaryDto {
  readonly endpoints: readonly WebhookEndpointDto[];
  readonly references: readonly ReferenceDto[];
}

const integrationSummary = (integration: Integration): IntegrationSummaryDto => ({
  id: integration.id,
  partner_id: integration.partnerId,
  adapter_key: integration.adapterKey,
  state: integration.state,
  state_changed_at: iso(integration.stateChangedAt),
  version: integration.version,
  last_test:
    integration.lastTestOutcome === null || integration.lastTestedAt === null
      ? null
      : Object.freeze({
          outcome: integration.lastTestOutcome,
          tested_at: iso(integration.lastTestedAt),
        }),
  created_at: iso(integration.createdAt),
  updated_at: iso(integration.updatedAt),
});

export const toIntegrationSummaryDto = (integration: Integration): IntegrationSummaryDto =>
  checked(integrationSummary(integration), 'IntegrationSummaryDto');

/** The marker that stands for the withheld path; present on every redacted address. */
export const REDACTED_PATH = '/…';

/**
 * The redacted form of an endpoint address (plan D-10): `<scheme>//<host>[:port]/…`. User info,
 * path, query and fragment are dropped; an address that does not parse shows nothing of itself.
 */
export function redactEndpointUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.protocol}//${parsed.host}${REDACTED_PATH}`;
  } catch {
    return REDACTED_PATH;
  }
}

export const toEndpointDto = (endpoint: WebhookEndpoint): WebhookEndpointDto =>
  checked(
    {
      id: endpoint.id,
      url: redactEndpointUrl(endpoint.url),
      retired_at: isoOrNull(endpoint.retiredAt),
      created_at: iso(endpoint.createdAt),
    },
    'WebhookEndpointDto',
  );

export function toReferenceDto(reference: CredentialReference): ReferenceDto {
  const view = credentialReferenceView(reference);
  return checked(
    {
      id: view.id,
      purpose: view.purpose,
      webhook_endpoint_id: view.webhookEndpointId,
      registered_at: iso(view.registeredAt),
      retired_at: isoOrNull(view.retiredAt),
    },
    'ReferenceDto',
  );
}

export const toIntegrationStatusDto = (
  integration: Integration,
  endpoints: readonly WebhookEndpoint[],
  references: readonly CredentialReference[],
): IntegrationStatusDto =>
  checked(
    {
      ...integrationSummary(integration),
      endpoints: endpoints.map(toEndpointDto),
      references: references.map(toReferenceDto),
    },
    'IntegrationStatusDto',
  );

export interface EntitlementDto {
  readonly id: string;
  readonly partner_id: string;
  readonly entitlement_key: EntitlementKey;
  readonly current: boolean;
  readonly grant_reason_code: string;
  readonly granted_at: string;
  readonly revoke_reason_code: string | null;
  readonly revoked_at: string | null;
  readonly version: number;
}

export const toEntitlementDto = (entitlement: PartnerEntitlement): EntitlementDto =>
  checked(
    {
      id: entitlement.id,
      partner_id: entitlement.partnerId,
      entitlement_key: entitlement.entitlementKey,
      current: entitlement.revokedAt === null,
      grant_reason_code: entitlement.grantReasonCode,
      granted_at: iso(entitlement.grantedAt),
      revoke_reason_code: entitlement.revokeReasonCode,
      revoked_at: isoOrNull(entitlement.revokedAt),
      version: entitlement.version,
    },
    'EntitlementDto',
  );

export interface ExternalIdentifierDto {
  readonly id: string;
  readonly partner_id: string;
  readonly external_source: string;
  readonly external_id: string;
  readonly source_version: string;
  readonly last_synced_at: string;
  readonly subject_type: ExternalSubjectType;
  readonly partner_organization_id: string | null;
}

export const toExternalIdentifierDto = (identifier: ExternalIdentifier): ExternalIdentifierDto =>
  checked(
    {
      id: identifier.id,
      partner_id: identifier.partnerId,
      external_source: identifier.externalSource,
      external_id: identifier.externalId,
      source_version: identifier.sourceVersion,
      last_synced_at: iso(identifier.lastSyncedAt),
      subject_type: identifier.subjectType,
      partner_organization_id: identifier.partnerOrganizationId,
    },
    'ExternalIdentifierDto',
  );

export interface CatalogReferenceDto {
  readonly id: string;
  readonly partner_id: string;
  readonly external_source: string;
  readonly external_id: string;
  readonly source_version: string;
  readonly last_synced_at: string;
}

export const toCatalogReferenceDto = (reference: ExternalCatalogReference): CatalogReferenceDto =>
  checked(
    {
      id: reference.id,
      partner_id: reference.partnerId,
      external_source: reference.externalSource,
      external_id: reference.externalId,
      source_version: reference.sourceVersion,
      last_synced_at: iso(reference.lastSyncedAt),
    },
    'CatalogReferenceDto',
  );

export interface WebhookDeliveryDto {
  readonly id: string;
  readonly integration_id: string;
  readonly webhook_endpoint_id: string;
  readonly event_type: EntitlementKey;
  readonly state: WebhookDeliveryState;
  readonly state_changed_at: string;
  readonly version: number;
  readonly created_at: string;
}

export const toWebhookDeliveryDto = (delivery: WebhookDelivery): WebhookDeliveryDto =>
  checked(
    {
      id: delivery.id,
      integration_id: delivery.integrationId,
      webhook_endpoint_id: delivery.webhookEndpointId,
      event_type: delivery.eventType,
      state: delivery.state,
      state_changed_at: iso(delivery.stateChangedAt),
      version: delivery.version,
      created_at: iso(delivery.createdAt),
    },
    'WebhookDeliveryDto',
  );

/**
 * FIX-ECO-005 plan section 4 (OD-W10-14 A): an item needing a person. Ids, closed kinds and codes,
 * instants only; the resolving staff user's id is not returned (as on an entitlement).
 */
export interface AttentionItemDto {
  readonly id: string;
  readonly kind: AttentionKind;
  readonly partner_id: string;
  readonly integration_id: string | null;
  readonly subject_id: string;
  readonly reason_code: string;
  readonly raised_at: string;
  readonly state: 'OPEN' | 'RESOLVED';
  readonly resolved_at: string | null;
  readonly resolution_code: string | null;
}

export const toAttentionItemDto = (item: AttentionItem): AttentionItemDto =>
  checked(
    {
      id: item.id,
      kind: item.kind,
      partner_id: item.partnerId,
      integration_id: item.integrationId,
      subject_id: item.subjectId,
      reason_code: item.reasonCode,
      raised_at: iso(item.raisedAt),
      state: item.resolvedAt === null ? 'OPEN' : 'RESOLVED',
      resolved_at: isoOrNull(item.resolvedAt),
      resolution_code: item.resolutionCode,
    },
    'AttentionItemDto',
  );

export interface PageDto<T> {
  readonly items: readonly T[];
  readonly next_after: string | null;
}

export function toPage<T extends { readonly id: string }>(
  items: readonly T[],
  limit: number,
): PageDto<T> {
  const last = items[items.length - 1];
  return Object.freeze({
    items: Object.freeze([...items]),
    next_after: items.length === limit && last !== undefined ? last.id : null,
  });
}

/** The answer of `TestIntegration` (plan D-6): the integration after the test and the outcome. */
export interface IntegrationTestDto {
  readonly outcome: IntegrationTestOutcome;
  readonly integration: IntegrationSummaryDto;
}

/** The answer of `SyncExternalCatalog`: counts only; the partner's cursor is never returned. */
export interface CatalogSyncDto {
  readonly integration_id: string;
  readonly recorded: number;
  readonly unchanged: number;
  readonly more: boolean;
}
