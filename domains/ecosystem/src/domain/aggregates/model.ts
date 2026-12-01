import type { Transaction } from '@fixora/platform-database';

import type {
  AttentionKind,
  CredentialPurpose,
  EntitlementKey,
  ExternalSubjectType,
  IntegrationState,
  IntegrationTestOutcome,
  OperationAggregate,
  WebhookDeliveryState,
} from '../value-objects/vocabulary.js';

/**
 * The aggregates and repository interfaces of the Ecosystem Platform (FIX-ECO-001 decisions D-1 to
 * D-14). Domain-private: `contracts/public.ts` exports vocabularies only. Every repository method
 * takes the caller's `Transaction` and opens none; a call outside one is a `TypeError`. The
 * repositories write no audit row and no event, evaluate no policy and decide no state move:
 * commands do (FIX-ECO-002, FIX-ECO-003, FIX-ECO-004). A root save is a compare-and-set on
 * `version`, and EVERY child write of an integration (a webhook endpoint; a credential reference
 * and its retirement) compares and bumps the integration's version in the same transaction.
 *
 * No secret exists anywhere here (invariant 5): a credential reference holds the NAME of the
 * Railway variable that holds the secret (OD-W10-06 A). No record names a homeowner, a home or a
 * job (OD-W10-04 A); the only ids of other domains are the staff users on an entitlement and the
 * canonical event a delivery carries, both opaque lower-case uuids.
 */

/** A keyset page request of the FIX-ECO-002 list queries (a limit from 1 to 100). */
export interface ListPage {
  readonly limit: number;
  /** The id of the last record of the previous page. */
  readonly after?: string;
}

// partner aggregate: the root and its organizations, both append only (decisions D-2, D-4, D-5) -

export interface Partner {
  readonly id: string;
  /** The label of `/webhooks/integrations/<partnerKey>`. */
  readonly partnerKey: string;
  readonly displayName: string;
  readonly createdAt: Date;
}

export interface NewPartner {
  readonly id?: string;
  readonly partnerKey: string;
  readonly displayName: string;
}

export interface PartnerOrganization {
  readonly id: string;
  readonly partnerId: string;
  readonly displayName: string;
  readonly createdAt: Date;
}

export interface NewPartnerOrganization {
  readonly id?: string;
  readonly displayName: string;
}

export interface PartnerRepository {
  createPartner(tx: Transaction, input: NewPartner): Promise<Partner>;
  loadPartner(tx: Transaction, id: string): Promise<Partner | undefined>;
  findPartnerByKey(tx: Transaction, partnerKey: string): Promise<Partner | undefined>;
  /**
   * FIX-ECO-002: a keyset page ordered by creation, oldest first; `undefined` when `after` names no
   * partner (the caller's unknown cursor).
   */
  listPartners(tx: Transaction, page: ListPage): Promise<readonly Partner[] | undefined>;
  /** `ECOSYSTEM_PARTNER_NOT_FOUND` for an unknown partner, before any write. */
  addOrganization(
    tx: Transaction,
    partnerId: string,
    input: NewPartnerOrganization,
  ): Promise<PartnerOrganization>;
  listOrganizations(tx: Transaction, partnerId: string): Promise<readonly PartnerOrganization[]>;
}

// integration aggregate: the root, its webhook endpoints and credential references (D-6 to D-8) -

export interface Integration {
  readonly id: string;
  readonly partnerId: string;
  readonly adapterKey: string;
  readonly state: IntegrationState;
  readonly stateChangedAt: Date;
  readonly version: number;
  /** FIX-ECO-002 D-5: the classified answer of the last connection test, or `null` before one. */
  readonly lastTestOutcome: IntegrationTestOutcome | null;
  readonly lastTestedAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface NewIntegration {
  readonly id?: string;
  readonly partnerId: string;
  /** Which partner adapter (FIX-ECO-006) the connection uses; an opaque label. */
  readonly adapterKey: string;
}

/** A state save at the version the caller read; which moves are legal is FIX-ECO-003's. */
export interface IntegrationStateChange {
  readonly id: string;
  readonly state: IntegrationState;
  readonly version: number;
}

export interface WebhookEndpoint {
  readonly id: string;
  readonly integrationId: string;
  readonly url: string;
  /** FIX-ECO-002 D-14: written once by `RetireWebhookEndpoint`. */
  readonly retiredAt: Date | null;
  readonly createdAt: Date;
}

export interface NewWebhookEndpoint {
  readonly id?: string;
  /** A storage-valid https address; the destination guard is FIX-ECO-006's. */
  readonly url: string;
}

export interface CredentialReference {
  readonly id: string;
  readonly integrationId: string;
  readonly purpose: CredentialPurpose;
  /** Present exactly for `OUTBOUND_SIGNING` (a per-endpoint secret, OD-W10-09 A). */
  readonly webhookEndpointId: string | null;
  /** The NAME of the Railway variable holding the secret, never the secret. */
  readonly variableName: string;
  readonly registeredAt: Date;
  readonly retiredAt: Date | null;
  readonly createdAt: Date;
}

export interface NewCredentialReference {
  readonly id?: string;
  readonly purpose: CredentialPurpose;
  readonly webhookEndpointId: string | null;
  readonly variableName: string;
  readonly registeredAt: Date;
}

export interface IntegrationChildWrite<T> {
  readonly value: T;
  /** The integration's version after the write. */
  readonly integrationVersion: number;
}

export interface IntegrationRepository {
  createIntegration(tx: Transaction, input: NewIntegration): Promise<Integration>;
  loadIntegration(tx: Transaction, id: string): Promise<Integration | undefined>;
  saveIntegrationState(tx: Transaction, change: IntegrationStateChange): Promise<Integration>;
  registerWebhookEndpoint(
    tx: Transaction,
    integrationId: string,
    expectedVersion: number,
    input: NewWebhookEndpoint,
  ): Promise<IntegrationChildWrite<WebhookEndpoint>>;
  listWebhookEndpoints(tx: Transaction, integrationId: string): Promise<readonly WebhookEndpoint[]>;
  addCredentialReference(
    tx: Transaction,
    integrationId: string,
    expectedVersion: number,
    input: NewCredentialReference,
  ): Promise<IntegrationChildWrite<CredentialReference>>;
  /**
   * Writes the retirement once. A reference of another integration is
   * `ECOSYSTEM_CREDENTIAL_REFERENCE_NOT_FOUND`, checked before the integration version is touched.
   */
  retireCredentialReference(
    tx: Transaction,
    integrationId: string,
    expectedVersion: number,
    referenceId: string,
    retiredAt: Date,
  ): Promise<IntegrationChildWrite<CredentialReference>>;
  listCredentialReferences(
    tx: Transaction,
    integrationId: string,
  ): Promise<readonly CredentialReference[]>;
  /** FIX-ECO-002: a keyset page, optionally of one partner; `undefined` for an unknown cursor. */
  listIntegrations(
    tx: Transaction,
    page: ListPage & { readonly partnerId?: string },
  ): Promise<readonly Integration[] | undefined>;
  /**
   * FIX-ECO-004: every operating (`ACTIVE`, `DEGRADED`) integration, optionally of one partner,
   * oldest first, at most `limit`, after the `after` integration of a previous page when given (by
   * its stored `(created_at, id)`, never a value that went through a JS `Date`, which drops the
   * microseconds and would read a row twice).
   */
  listOperatingIntegrations(
    tx: Transaction,
    query: {
      readonly partnerId?: string;
      readonly limit: number;
      readonly after?: { readonly id: string };
    },
  ): Promise<readonly Integration[]>;
  /** FIX-ECO-002 D-5: stores the last test's outcome under the version the command read. */
  recordIntegrationTest(
    tx: Transaction,
    integrationId: string,
    expectedVersion: number,
    test: { readonly outcome: IntegrationTestOutcome; readonly testedAt: Date },
  ): Promise<Integration>;
  /**
   * FIX-ECO-002 D-14: writes the endpoint's retirement once under the integration version; an
   * endpoint of another integration is `INTEGRATION_WEBHOOK_ENDPOINT_NOT_FOUND` before the version
   * is touched.
   */
  retireWebhookEndpoint(
    tx: Transaction,
    integrationId: string,
    expectedVersion: number,
    endpointId: string,
    retiredAt: Date,
  ): Promise<IntegrationChildWrite<WebhookEndpoint>>;
}

// partner entitlement aggregate (decision D-10) -------------------------------------------------

export interface PartnerEntitlement {
  readonly id: string;
  readonly partnerId: string;
  readonly entitlementKey: EntitlementKey;
  readonly grantedByUserId: string;
  readonly grantReasonCode: string;
  readonly grantedAt: Date;
  readonly revokedByUserId: string | null;
  readonly revokeReasonCode: string | null;
  readonly revokedAt: Date | null;
  readonly version: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface NewPartnerEntitlement {
  readonly id?: string;
  readonly partnerId: string;
  readonly entitlementKey: EntitlementKey;
  readonly grantedByUserId: string;
  readonly grantReasonCode: string;
  readonly grantedAt: Date;
}

export interface EntitlementRevocation {
  readonly id: string;
  readonly version: number;
  readonly revokedByUserId: string;
  readonly revokeReasonCode: string;
  readonly revokedAt: Date;
}

export interface EntitlementRepository {
  grantEntitlement(tx: Transaction, input: NewPartnerEntitlement): Promise<PartnerEntitlement>;
  loadEntitlement(tx: Transaction, id: string): Promise<PartnerEntitlement | undefined>;
  /**
   * FIX-ECO-004 plan D-8: `{ lock: 'share' }` reads the row `FOR SHARE`, so a revocation either
   * committed before the read (the row is not current) or waits for the caller's transaction.
   */
  findCurrentEntitlement(
    tx: Transaction,
    partnerId: string,
    entitlementKey: EntitlementKey,
    options?: { readonly lock?: 'share' },
  ): Promise<PartnerEntitlement | undefined>;
  revokeEntitlement(
    tx: Transaction,
    revocation: EntitlementRevocation,
  ): Promise<PartnerEntitlement>;
  /** FIX-ECO-002 `GetPartnerEntitlements`: every entitlement of a partner, current and revoked. */
  listEntitlements(tx: Transaction, partnerId: string): Promise<readonly PartnerEntitlement[]>;
}

// webhook delivery aggregate (decision D-9) -----------------------------------------------------

export interface WebhookDelivery {
  /** The stable delivery id the receiver deduplicates by. */
  readonly id: string;
  readonly partnerId: string;
  readonly integrationId: string;
  readonly webhookEndpointId: string;
  readonly partnerEntitlementId: string;
  readonly eventType: EntitlementKey;
  readonly sourceEventId: string;
  readonly state: WebhookDeliveryState;
  readonly stateChangedAt: Date;
  readonly version: number;
  /** FIX-ECO-004 plan D-9: attempts made, the first included; a pre-send refusal is not one. */
  readonly attemptsMade: number;
  readonly lastAttemptedAt: Date | null;
  /** Set exactly while `RETRYING`: when the retry is due. */
  readonly nextAttemptAt: Date | null;
  /** FIX-ECO-004 plan D-7: what the partner body is rebuilt from (`null` only on a legacy row). */
  readonly subjectIntegrationId: string | null;
  readonly sourceOccurredAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface NewWebhookDelivery {
  readonly id?: string;
  readonly partnerId: string;
  readonly integrationId: string;
  readonly webhookEndpointId: string;
  readonly partnerEntitlementId: string;
  readonly eventType: EntitlementKey;
  readonly sourceEventId: string;
  /** The integration of the same partner the event is about (composite key). */
  readonly subjectIntegrationId: string;
  readonly sourceOccurredAt: Date;
}

export interface WebhookDeliveryStateChange {
  readonly id: string;
  readonly state: WebhookDeliveryState;
  readonly version: number;
}

/** The states a delivery is due for an attempt in (FIX-ECO-004). */
export type DueDeliveryState = Extract<WebhookDeliveryState, 'PENDING' | 'RETRYING'>;

export interface WebhookDeliveryRepository {
  /**
   * Idempotent by `(webhookEndpointId, sourceEventId)`: a second create for the same event and
   * endpoint writes nothing and returns the first delivery with `created: false`; the transaction
   * stays usable.
   */
  createDeliveryForEvent(
    tx: Transaction,
    input: NewWebhookDelivery,
  ): Promise<{ readonly delivery: WebhookDelivery; readonly created: boolean }>;
  loadDelivery(tx: Transaction, id: string): Promise<WebhookDelivery | undefined>;
  /**
   * A minted change at the version read. FIX-ECO-004: a move into `RETRYING` needs
   * `schedule.nextAttemptAt`; any other move clears it, in the same statement.
   */
  saveDeliveryState(
    tx: Transaction,
    change: WebhookDeliveryStateChange,
    schedule?: { readonly nextAttemptAt: Date },
  ): Promise<WebhookDelivery>;
  /** FIX-ECO-004 plan D-9: counts one attempt under the version read (no state moves). */
  recordDeliveryAttempt(
    tx: Transaction,
    deliveryId: string,
    expectedVersion: number,
    attemptedAt: Date,
  ): Promise<WebhookDelivery>;
  /**
   * FIX-ECO-004: deliveries due for an attempt: `PENDING` ones, or the `RETRYING` ones whose retry is
   * due at `now`, of integrations whose adapter is one of `adapterKeys` (D-11), fair per integration
   * (OD-W10-16 A): at most `perIntegration` rows of each, every integration's first row before any
   * integration's second, oldest first, at most `limit` in all.
   */
  listDueDeliveries(
    tx: Transaction,
    query: {
      readonly state: DueDeliveryState;
      readonly now: Date;
      readonly limit: number;
      readonly perIntegration: number;
      readonly adapterKeys: readonly string[];
    },
  ): Promise<readonly WebhookDelivery[]>;
}

// external records written by syncs (decisions D-11 to D-13) ------------------------------------

export interface ExternalIdentifier {
  readonly id: string;
  readonly partnerId: string;
  readonly externalSource: string;
  readonly externalId: string;
  readonly sourceVersion: string;
  readonly lastSyncedAt: Date;
  readonly subjectType: ExternalSubjectType;
  /** Present exactly when `subjectType` is `PARTNER_ORGANIZATION`. */
  readonly partnerOrganizationId: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface NewExternalIdentifier {
  readonly id?: string;
  readonly partnerId: string;
  readonly externalSource: string;
  readonly externalId: string;
  readonly sourceVersion: string;
  readonly lastSyncedAt: Date;
  readonly subjectType: ExternalSubjectType;
  readonly partnerOrganizationId: string | null;
}

/** A re-sync: applied only when `lastSyncedAt` is strictly later than the stored one. */
export interface ExternalSync {
  readonly id: string;
  readonly sourceVersion: string;
  readonly lastSyncedAt: Date;
}

export interface SyncOutcome<T> {
  readonly applied: boolean;
  readonly value: T;
}

export interface ExternalIdentifierRepository {
  mapExternalIdentifier(tx: Transaction, input: NewExternalIdentifier): Promise<ExternalIdentifier>;
  /** FIX-ECO-004: the outbox writer reads the saved mapping. */
  loadExternalIdentifier(tx: Transaction, id: string): Promise<ExternalIdentifier | undefined>;
  /**
   * FIX-ECO-004 plan D-16: every identifier whose Fixora subject (the partner, or one organization)
   * is mapped by more than one external id of the same source, at most `limit`.
   */
  listDuplicateMappings(
    tx: Transaction,
    query: { readonly limit: number },
  ): Promise<readonly DuplicateMapping[]>;
  resolveExternalIdentifier(
    tx: Transaction,
    partnerId: string,
    externalSource: string,
    externalId: string,
  ): Promise<ExternalIdentifier | undefined>;
  /** `undefined` for an unknown id; otherwise whether the sync was newer and the stored row. */
  recordIdentifierSync(
    tx: Transaction,
    sync: ExternalSync,
  ): Promise<SyncOutcome<ExternalIdentifier> | undefined>;
}

export interface ExternalCatalogReference {
  readonly id: string;
  readonly partnerId: string;
  readonly externalSource: string;
  readonly externalId: string;
  readonly sourceVersion: string;
  readonly lastSyncedAt: Date;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface CatalogReferenceSync {
  readonly id?: string;
  readonly partnerId: string;
  readonly externalSource: string;
  readonly externalId: string;
  readonly sourceVersion: string;
  readonly lastSyncedAt: Date;
}

export interface CatalogReferenceRepository {
  /**
   * Inserts the reference, or moves the stored one's version and sync time when the sync is
   * strictly later; an equal or older sync is reported `applied: false` and writes nothing.
   */
  recordCatalogReference(
    tx: Transaction,
    input: CatalogReferenceSync,
  ): Promise<SyncOutcome<ExternalCatalogReference>>;
  loadCatalogReference(tx: Transaction, id: string): Promise<ExternalCatalogReference | undefined>;
  findCatalogReference(
    tx: Transaction,
    partnerId: string,
    externalSource: string,
    externalId: string,
  ): Promise<ExternalCatalogReference | undefined>;
}

export interface SyncCheckpoint {
  readonly id: string;
  readonly integrationId: string;
  readonly syncKey: string;
  readonly cursorPosition: string | null;
  readonly syncedAt: Date;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface CheckpointRecord {
  readonly integrationId: string;
  readonly syncKey: string;
  readonly cursorPosition: string | null;
  readonly syncedAt: Date;
}

export interface SyncCheckpointRepository {
  /** Inserts the feed's checkpoint, or moves it when the sync is strictly later. */
  recordCheckpoint(tx: Transaction, input: CheckpointRecord): Promise<SyncOutcome<SyncCheckpoint>>;
  loadCheckpoint(
    tx: Transaction,
    integrationId: string,
    syncKey: string,
  ): Promise<SyncCheckpoint | undefined>;
  /** FIX-ECO-004: every feed of one integration (the feeds `CatalogSync` continues). */
  listCheckpoints(tx: Transaction, integrationId: string): Promise<readonly SyncCheckpoint[]>;
}

// idempotency key (decision D-14) ---------------------------------------------------------------

export interface OperationAggregateRef {
  readonly type: OperationAggregate;
  readonly id: string;
}

export interface OperationRepository {
  recordOperation(
    tx: Transaction,
    aggregate: OperationAggregateRef,
    operationId: string,
    command: string,
  ): Promise<{ readonly recorded: boolean }>;
  commandOf(
    tx: Transaction,
    aggregate: OperationAggregateRef,
    operationId: string,
  ): Promise<string | undefined>;
  /** FIX-ECO-002 D-16: deletes up to `limit` keys recorded at or before `cutoff`; returns how many. */
  expireOperations(tx: Transaction, cutoff: Date, limit: number): Promise<number>;
  /** FIX-ECO-002 D-16: the oldest key recorded at or before `cutoff`, or `null`. */
  oldestOverdueOperation(tx: Transaction, cutoff: Date): Promise<Date | null>;
}

// attention item (FIX-ECO-004 plan D-14; OD-W10-14 A) --------------------------------------------

export interface AttentionItem {
  readonly id: string;
  readonly kind: AttentionKind;
  readonly partnerId: string;
  readonly integrationId: string | null;
  readonly subjectId: string;
  readonly reasonCode: string;
  readonly raisedAt: Date;
  readonly createdAt: Date;
  /** FIX-ECO-005 plan D-3: the resolution, written once by staff; all three or none. */
  readonly resolvedAt: Date | null;
  readonly resolvedBy: string | null;
  readonly resolutionCode: string | null;
}

/** FIX-ECO-005 plan D-8: which items a list reads. */
export type AttentionItemState = 'OPEN' | 'RESOLVED';

export interface NewAttentionItem {
  readonly kind: AttentionKind;
  readonly partnerId: string;
  readonly integrationId: string | null;
  readonly subjectId: string;
  readonly reasonCode: string;
  readonly raisedAt: Date;
}

export interface AttentionItemRepository {
  /**
   * Raises the item once per kind, subject and reason: a second raise writes nothing and returns the open
   * item with `raised: false`; the transaction stays usable.
   */
  raiseAttentionItem(
    tx: Transaction,
    input: NewAttentionItem,
  ): Promise<{ readonly item: AttentionItem; readonly raised: boolean }>;
  /**
   * FIX-ECO-005 plan D-8: the items in one state, keyset paged by `(created_at, id)`; `undefined`
   * when `after` names no item (an unknown cursor).
   */
  listAttentionItems(
    tx: Transaction,
    query: {
      readonly limit: number;
      readonly after?: string;
      readonly state: AttentionItemState;
    },
  ): Promise<readonly AttentionItem[] | undefined>;
  /**
   * FIX-ECO-005 plan D-3, D-7: writes the resolution once, by compare-and-set on an open item.
   * `NOT_FOUND` when no item has the id, `RESOLVED` when it was resolved already (nothing written).
   */
  resolveAttentionItem(
    tx: Transaction,
    input: {
      readonly id: string;
      readonly resolvedBy: string;
      readonly resolutionCode: string;
    },
  ): Promise<
    | { readonly outcome: 'resolved'; readonly item: AttentionItem }
    | { readonly outcome: 'NOT_FOUND' | 'RESOLVED' }
  >;
}

/** FIX-ECO-004 plan D-16: a Fixora subject mapped by more than one external id of one source. */
export interface DuplicateMapping {
  readonly identifierId: string;
  readonly partnerId: string;
}
