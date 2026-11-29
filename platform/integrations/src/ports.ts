import type { ProviderCallContext } from '@fixora/platform-adapters';
import type { WebhookVerifier } from '@fixora/platform-webhooks';

import type { DeliveryOutcome } from './outcomes.js';
import type { SendInput } from './transport/transport.js';

/**
 * The partner port (FIX-ECO-006 plan D-2): what the Ecosystem domain calls a partner through, so it
 * never imports a partner SDK or opens a socket (Constitution section 14; Ecosystem invariant 1). A
 * concrete partner adapter implements it; the scripted partner (`./scripted`) is the only one that
 * exists (OD-W10-03 A). Every method takes a `ProviderCallContext`; a vendor or network failure of
 * `testConnection` or `fetchCatalogPage` is a `providerFailure(...)`, and an ambiguous one is
 * `PROVIDER_OUTCOME_UNKNOWN`, never success (Constitution section 23).
 *
 * Nothing about homeowners, homes or jobs crosses this port (OD-W10-04 A), and nothing it returns is
 * a fact for a home record (OD-W10-05 A): a catalogue page holds external references only.
 */
export interface PartnerPort {
  /** The adapter's label (FIX-ECO-001 `integrations.adapter_key`), e.g. `scripted-partner`. */
  readonly adapterKey: string;
  /** The partner's inbound scheme, composed into `/webhooks/integrations/<partner>`. */
  readonly inboundVerifier: WebhookVerifier;
  /** A health probe (FIX-ECO-002 `TestIntegration`, FIX-ECO-004 `PartnerHealthCheck`). */
  testConnection(context: ProviderCallContext): Promise<ConnectionTestAnswer>;
  /** One outbound delivery attempt; never throws for a partner or network failure, it answers an outcome. */
  deliver(request: PartnerDeliveryRequest, context: ProviderCallContext): Promise<DeliveryOutcome>;
  /** One page of the partner's catalogue references (FIX-ECO-004 `CatalogSync`). */
  fetchCatalogPage(request: CatalogPageRequest, context: ProviderCallContext): Promise<CatalogPage>;
}

export interface ConnectionTestAnswer {
  /** True when the partner answered the probe as healthy. */
  readonly healthy: boolean;
}

export type PartnerDeliveryRequest = Omit<SendInput, 'context'>;

export interface CatalogPageRequest {
  /** `null` for the first page; otherwise the previous page's `nextCursor`. */
  readonly cursor: string | null;
}

/** A catalogue reference (Ecosystem invariant 2): source id and version only, no partner fact. */
export interface CatalogEntryReference {
  readonly externalId: string;
  readonly sourceVersion: string;
}

export interface CatalogPage {
  readonly entries: readonly CatalogEntryReference[];
  readonly nextCursor: string | null;
}
