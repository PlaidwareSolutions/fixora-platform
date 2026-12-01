import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import {
  ECOSYSTEM_INTEGRATION_NOT_FOUND,
  ECOSYSTEM_PARTNER_NOT_FOUND,
  ECOSYSTEM_WEBHOOK_DELIVERY_NOT_FOUND,
} from '../../domain/errors/ecosystem-errors.js';
import {
  INTEGRATION_CATALOG_REFERENCE_NOT_FOUND,
  INTEGRATION_EXTERNAL_IDENTIFIER_NOT_FOUND,
} from '../../domain/errors/integration-errors.js';
import { isExternalToken, isLabel, isUuid } from '../../domain/value-objects/checks.js';
import { type EcosystemRuntime, requestInvalid } from '../commands/runtime.js';
import {
  type AttentionItemDto,
  type CatalogReferenceDto,
  type EntitlementDto,
  type ExternalIdentifierDto,
  type IntegrationStatusDto,
  type IntegrationSummaryDto,
  type PageDto,
  type PartnerDto,
  type PartnerSummaryDto,
  type WebhookDeliveryDto,
  toAttentionItemDto,
  toCatalogReferenceDto,
  toEntitlementDto,
  toExternalIdentifierDto,
  toIntegrationStatusDto,
  toIntegrationSummaryDto,
  toPage,
  toPartnerDto,
  toPartnerSummaryDto,
  toWebhookDeliveryDto,
} from './dto.js';

/**
 * The queries of FIX-ECO-002 (plan section 4; specification section 8 and the A-5 list queries).
 * Each runs in its own transaction (the composition opens it), reads only `ecosystem` and returns a
 * purpose-built DTO that passed `assertNoSecretDisclosure`. Authorization is the route's (ADR-0011
 * S5). A record of another partner or integration answers exactly as an unknown one.
 */

/** The largest page a list query returns. */
export const LIST_LIMIT = 50;

export interface PageRequest {
  readonly limit: number;
  readonly after?: string;
}

function readPage(page: PageRequest): PageRequest {
  if (!Number.isSafeInteger(page.limit) || page.limit < 1 || page.limit > LIST_LIMIT) {
    throw requestInvalid(['limit']);
  }
  if (page.after !== undefined && !isUuid(page.after)) throw requestInvalid(['after']);
  return page;
}

export async function listPartners(
  runtime: EcosystemRuntime,
  tx: Transaction,
  page: PageRequest,
): Promise<PageDto<PartnerSummaryDto>> {
  const request = readPage(page);
  const partners = await runtime.partners.listPartners(tx, request);
  if (partners === undefined) throw requestInvalid(['after']);
  return toPage(partners.map(toPartnerSummaryDto), request.limit);
}

export async function getPartner(
  runtime: EcosystemRuntime,
  tx: Transaction,
  partnerId: string,
): Promise<PartnerDto> {
  if (!isUuid(partnerId)) throw requestInvalid(['partner_id']);
  const partner = await runtime.partners.loadPartner(tx, partnerId);
  if (partner === undefined) throw new AppError(ECOSYSTEM_PARTNER_NOT_FOUND);
  return toPartnerDto(partner, await runtime.partners.listOrganizations(tx, partnerId));
}

export async function getPartnerEntitlements(
  runtime: EcosystemRuntime,
  tx: Transaction,
  partnerId: string,
): Promise<{ readonly items: readonly EntitlementDto[] }> {
  if (!isUuid(partnerId)) throw requestInvalid(['partner_id']);
  if ((await runtime.partners.loadPartner(tx, partnerId)) === undefined) {
    throw new AppError(ECOSYSTEM_PARTNER_NOT_FOUND);
  }
  const entitlements = await runtime.entitlements.listEntitlements(tx, partnerId);
  return Object.freeze({ items: Object.freeze(entitlements.map(toEntitlementDto)) });
}

export async function resolveExternalIdentifier(
  runtime: EcosystemRuntime,
  tx: Transaction,
  request: {
    readonly partnerId: string;
    readonly externalSource: string | null;
    readonly externalId: string | null;
  },
): Promise<ExternalIdentifierDto> {
  const { partnerId, externalSource, externalId } = request;
  const invalid: string[] = [];
  if (!isUuid(partnerId)) invalid.push('partner_id');
  if (!isLabel(externalSource)) invalid.push('external_source');
  if (!isExternalToken(externalId)) invalid.push('external_id');
  if (invalid.length > 0 || !isLabel(externalSource) || !isExternalToken(externalId)) {
    throw requestInvalid(invalid);
  }
  const identifier = await runtime.identifiers.resolveExternalIdentifier(
    tx,
    partnerId,
    externalSource,
    externalId,
  );
  if (identifier === undefined) throw new AppError(INTEGRATION_EXTERNAL_IDENTIFIER_NOT_FOUND);
  return toExternalIdentifierDto(identifier);
}

export async function getCatalogReference(
  runtime: EcosystemRuntime,
  tx: Transaction,
  partnerId: string,
  referenceId: string,
): Promise<CatalogReferenceDto> {
  const invalid: string[] = [];
  if (!isUuid(partnerId)) invalid.push('partner_id');
  if (!isUuid(referenceId)) invalid.push('reference_id');
  if (invalid.length > 0) throw requestInvalid(invalid);
  const reference = await runtime.catalog.loadCatalogReference(tx, referenceId);
  if (reference?.partnerId !== partnerId) {
    throw new AppError(INTEGRATION_CATALOG_REFERENCE_NOT_FOUND);
  }
  return toCatalogReferenceDto(reference);
}

export async function listIntegrations(
  runtime: EcosystemRuntime,
  tx: Transaction,
  page: PageRequest & { readonly partnerId?: string },
): Promise<PageDto<IntegrationSummaryDto>> {
  const request = readPage(page);
  if (page.partnerId !== undefined && !isUuid(page.partnerId)) {
    throw requestInvalid(['partner_id']);
  }
  const integrations = await runtime.integrations.listIntegrations(tx, {
    ...request,
    ...(page.partnerId === undefined ? {} : { partnerId: page.partnerId }),
  });
  if (integrations === undefined) throw requestInvalid(['after']);
  return toPage(integrations.map(toIntegrationSummaryDto), request.limit);
}

export async function getIntegrationStatus(
  runtime: EcosystemRuntime,
  tx: Transaction,
  integrationId: string,
): Promise<IntegrationStatusDto> {
  if (!isUuid(integrationId)) throw requestInvalid(['integration_id']);
  const integration = await runtime.integrations.loadIntegration(tx, integrationId);
  if (integration === undefined) throw new AppError(ECOSYSTEM_INTEGRATION_NOT_FOUND);
  return toIntegrationStatusDto(
    integration,
    await runtime.integrations.listWebhookEndpoints(tx, integrationId),
    await runtime.integrations.listCredentialReferences(tx, integrationId),
  );
}

export async function getWebhookDelivery(
  runtime: EcosystemRuntime,
  tx: Transaction,
  integrationId: string,
  deliveryId: string,
): Promise<WebhookDeliveryDto> {
  const invalid: string[] = [];
  if (!isUuid(integrationId)) invalid.push('integration_id');
  if (!isUuid(deliveryId)) invalid.push('delivery_id');
  if (invalid.length > 0) throw requestInvalid(invalid);
  const delivery = await runtime.deliveries.loadDelivery(tx, deliveryId);
  if (delivery?.integrationId !== integrationId) {
    throw new AppError(ECOSYSTEM_WEBHOOK_DELIVERY_NOT_FOUND);
  }
  return toWebhookDeliveryDto(delivery);
}

/**
 * `ListAttentionItems` (FIX-ECO-005 plan section 4, D-8; OD-W10-14 A): the items needing a person in
 * one state (`OPEN` by default), keyset paged. An unknown state or cursor is a request refusal.
 */
export async function listAttentionItems(
  runtime: EcosystemRuntime,
  tx: Transaction,
  request: PageRequest & { readonly state?: unknown },
): Promise<PageDto<AttentionItemDto>> {
  const page = readPage(request);
  const state = request.state ?? 'OPEN';
  if (state !== 'OPEN' && state !== 'RESOLVED') throw requestInvalid(['state']);
  const items = await runtime.attention.listAttentionItems(tx, { ...page, state });
  if (items === undefined) throw requestInvalid(['after']);
  return toPage(items.map(toAttentionItemDto), page.limit);
}
