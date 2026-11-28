import { randomUUID } from 'node:crypto';

import type { QueryRow, Transaction } from '@fixora/platform-database';

import type {
  CustomerPaymentProfileReference,
  CustomerPaymentProfileRepository,
  ProviderEvent,
  ProviderEventRepository,
  ReconciliationItem,
  ReconciliationRepository,
} from '../../domain/aggregates/model.js';
import { COMMERCE_RECONCILIATION_ITEM_NOT_FOUND } from '../../domain/errors/commerce-errors.js';
import {
  assertThat,
  isAmount,
  isCode,
  isDate,
  isProvider,
  isProviderReference,
  isRecord,
  isUuid,
  isVersionNumber,
  optional,
} from '../../domain/value-objects/checks.js';
import type { ReconciliationItemStatus } from '../../domain/value-objects/vocabulary.js';
import { amountOf, assertTransaction, insertOne, saveVersioned } from './sql.js';

/**
 * The reconciliation item, provider event and customer payment profile repositories (FIX-COM-001
 * decisions D-1, D-13, D-15). A reconciliation item is saved by compare-and-set and resolved once
 * by a person (OD-W6-25 option A: nothing is corrected automatically). A provider event keeps
 * normalised fields only, never a payload, and is recorded once per `(provider, provider event
 * id)` (invariant 3). A profile reference is the provider's customer identifier only: no payment
 * method is kept (OD-W6-18 option A).
 */

const isOptionalUuid = optional(isUuid);
const isOptionalReference = optional(isProviderReference);

// reconciliation item ---------------------------------------------------------------------------

const ITEM_COLUMNS = `id, kind, payment_id, payout_id, provider_event_id, currency,
  difference_minor::text AS difference_minor, status, detected_at, resolved_by_user_id,
  resolved_at, version, created_at, updated_at`;

interface ItemRow extends QueryRow {
  readonly id: string;
  readonly kind: string;
  readonly payment_id: string | null;
  readonly payout_id: string | null;
  readonly provider_event_id: string | null;
  readonly currency: string;
  readonly difference_minor: string;
  readonly status: ReconciliationItemStatus;
  readonly detected_at: Date;
  readonly resolved_by_user_id: string | null;
  readonly resolved_at: Date | null;
  readonly version: number;
  readonly created_at: Date;
  readonly updated_at: Date;
}

const toItem = (row: ItemRow): ReconciliationItem =>
  Object.freeze({
    id: row.id,
    kind: row.kind,
    paymentId: row.payment_id,
    payoutId: row.payout_id,
    providerEventId: row.provider_event_id,
    difference: amountOf(row.difference_minor, row.currency),
    status: row.status,
    detectedAt: row.detected_at,
    resolvedByUserId: row.resolved_by_user_id,
    resolvedAt: row.resolved_at,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });

const SELECT_ITEM_SQL = `SELECT ${ITEM_COLUMNS} FROM commerce.reconciliation_items WHERE id = $1`;
const RESOLVE_ITEM_SQL = `UPDATE commerce.reconciliation_items SET status = 'RESOLVED',
  resolved_by_user_id = $2, resolved_at = $3, updated_at = now(), version = version + 1
  WHERE id = $1 AND version = $4 RETURNING version`;
const ITEM_VERSION_SQL = 'SELECT version FROM commerce.reconciliation_items WHERE id = $1';

export function createReconciliationRepository(): ReconciliationRepository {
  const loadById = async (tx: Transaction, id: string): Promise<ReconciliationItem | undefined> => {
    const row = (await tx.query<ItemRow>(SELECT_ITEM_SQL, [id])).rows[0];
    return row === undefined ? undefined : toItem(row);
  };

  return Object.freeze<ReconciliationRepository>({
    async createReconciliationItem(tx: Transaction, input) {
      const operation = 'createReconciliationItem';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isCode(input.kind), operation, 'kind', 'an upper-case code');
      assertThat(isOptionalUuid(input.paymentId), operation, 'paymentId', 'a lowercase uuid');
      assertThat(isOptionalUuid(input.payoutId), operation, 'payoutId', 'a lowercase uuid');
      assertThat(
        isOptionalUuid(input.providerEventId),
        operation,
        'providerEventId',
        'a lowercase uuid',
      );
      assertThat(isAmount(input.difference), operation, 'difference', 'a Money');
      assertThat(isDate(input.detectedAt), operation, 'detectedAt', 'a valid Date');
      const row = await insertOne<ItemRow>(
        tx,
        operation,
        `INSERT INTO commerce.reconciliation_items
           (id, kind, payment_id, payout_id, provider_event_id, difference_minor, currency,
            detected_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${ITEM_COLUMNS}`,
        [
          id,
          input.kind,
          input.paymentId ?? null,
          input.payoutId ?? null,
          input.providerEventId ?? null,
          input.difference.amountMinor,
          input.difference.currency,
          input.detectedAt,
        ],
      );
      return toItem(row);
    },

    async loadReconciliationItem(tx: Transaction, id) {
      assertTransaction(tx, 'loadReconciliationItem');
      assertThat(isUuid(id), 'loadReconciliationItem', 'id', 'a lowercase uuid');
      return loadById(tx, id);
    },

    async listReconciliationItemsForPayment(tx: Transaction, paymentId) {
      const operation = 'listReconciliationItemsForPayment';
      assertTransaction(tx, operation);
      assertThat(isUuid(paymentId), operation, 'paymentId', 'a lowercase uuid');
      const { rows } = await tx.query<ItemRow>(
        `SELECT ${ITEM_COLUMNS} FROM commerce.reconciliation_items WHERE payment_id = $1
           ORDER BY detected_at, id`,
        [paymentId],
      );
      return Object.freeze(rows.map(toItem));
    },

    async resolveReconciliationItem(tx: Transaction, input) {
      const operation = 'resolveReconciliationItem';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isUuid(input.id), operation, 'id', 'a lowercase uuid');
      assertThat(isVersionNumber(input.version), operation, 'version', 'a positive integer');
      assertThat(isUuid(input.resolvedByUserId), operation, 'resolvedByUserId', 'a uuid');
      assertThat(isDate(input.resolvedAt), operation, 'resolvedAt', 'a valid Date');
      await saveVersioned(tx, {
        id: input.id,
        updateSql: RESOLVE_ITEM_SQL,
        updateParams: [input.id, input.resolvedByUserId, input.resolvedAt, input.version],
        currentVersionSql: ITEM_VERSION_SQL,
        notFound: COMMERCE_RECONCILIATION_ITEM_NOT_FOUND,
      });
      const saved = await loadById(tx, input.id);
      if (saved === undefined) throw new Error(`${operation}: the saved row cannot be read`);
      return saved;
    },
  });
}

// provider event --------------------------------------------------------------------------------

const EVENT_COLUMNS = `id, provider, provider_event_id, event_kind, provider_object_reference,
  payment_id, payout_id, occurred_at, received_at, created_at`;

interface EventRow extends QueryRow {
  readonly id: string;
  readonly provider: string;
  readonly provider_event_id: string;
  readonly event_kind: string;
  readonly provider_object_reference: string | null;
  readonly payment_id: string | null;
  readonly payout_id: string | null;
  readonly occurred_at: Date;
  readonly received_at: Date;
  readonly created_at: Date;
}

const toEvent = (row: EventRow): ProviderEvent =>
  Object.freeze({
    id: row.id,
    provider: row.provider,
    providerEventId: row.provider_event_id,
    eventKind: row.event_kind,
    providerObjectReference: row.provider_object_reference,
    paymentId: row.payment_id,
    payoutId: row.payout_id,
    occurredAt: row.occurred_at,
    receivedAt: row.received_at,
    createdAt: row.created_at,
  });

export function createProviderEventRepository(): ProviderEventRepository {
  return Object.freeze<ProviderEventRepository>({
    async recordProviderEvent(tx: Transaction, input) {
      const operation = 'recordProviderEvent';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isProvider(input.provider), operation, 'provider', 'a provider key');
      assertThat(
        isProviderReference(input.providerEventId),
        operation,
        'providerEventId',
        'a provider reference',
      );
      assertThat(isCode(input.eventKind), operation, 'eventKind', 'an upper-case code');
      assertThat(
        isOptionalReference(input.providerObjectReference),
        operation,
        'providerObjectReference',
        'a provider reference',
      );
      assertThat(isOptionalUuid(input.paymentId), operation, 'paymentId', 'a lowercase uuid');
      assertThat(isOptionalUuid(input.payoutId), operation, 'payoutId', 'a lowercase uuid');
      assertThat(isDate(input.occurredAt), operation, 'occurredAt', 'a valid Date');
      assertThat(isDate(input.receivedAt), operation, 'receivedAt', 'a valid Date');
      const row = await insertOne<EventRow>(
        tx,
        operation,
        `INSERT INTO commerce.provider_events
           (id, provider, provider_event_id, event_kind, provider_object_reference, payment_id,
            payout_id, occurred_at, received_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING ${EVENT_COLUMNS}`,
        [
          id,
          input.provider,
          input.providerEventId,
          input.eventKind,
          input.providerObjectReference ?? null,
          input.paymentId ?? null,
          input.payoutId ?? null,
          input.occurredAt,
          input.receivedAt,
        ],
      );
      return toEvent(row);
    },

    async loadProviderEvent(tx: Transaction, provider, providerEventId) {
      const operation = 'loadProviderEvent';
      assertTransaction(tx, operation);
      assertThat(isProvider(provider), operation, 'provider', 'a provider key');
      assertThat(
        isProviderReference(providerEventId),
        operation,
        'providerEventId',
        'a provider reference',
      );
      const row = (
        await tx.query<EventRow>(
          `SELECT ${EVENT_COLUMNS} FROM commerce.provider_events
           WHERE provider = $1 AND provider_event_id = $2`,
          [provider, providerEventId],
        )
      ).rows[0];
      return row === undefined ? undefined : toEvent(row);
    },
  });
}

// customer payment profile reference ------------------------------------------------------------

const PROFILE_COLUMNS = 'id, payer_user_id, provider, provider_customer_reference, created_at';

interface ProfileRow extends QueryRow {
  readonly id: string;
  readonly payer_user_id: string;
  readonly provider: string;
  readonly provider_customer_reference: string;
  readonly created_at: Date;
}

const toProfile = (row: ProfileRow): CustomerPaymentProfileReference =>
  Object.freeze({
    id: row.id,
    payerUserId: row.payer_user_id,
    provider: row.provider,
    providerCustomerReference: row.provider_customer_reference,
    createdAt: row.created_at,
  });

export function createCustomerPaymentProfileRepository(): CustomerPaymentProfileRepository {
  return Object.freeze<CustomerPaymentProfileRepository>({
    async recordProfileReference(tx: Transaction, input) {
      const operation = 'recordProfileReference';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isUuid(input.payerUserId), operation, 'payerUserId', 'a lowercase uuid');
      assertThat(isProvider(input.provider), operation, 'provider', 'a provider key');
      assertThat(
        isProviderReference(input.providerCustomerReference),
        operation,
        'providerCustomerReference',
        'a provider reference',
      );
      const row = await insertOne<ProfileRow>(
        tx,
        operation,
        `INSERT INTO commerce.customer_payment_profile_references
           (id, payer_user_id, provider, provider_customer_reference)
         VALUES ($1, $2, $3, $4) RETURNING ${PROFILE_COLUMNS}`,
        [id, input.payerUserId, input.provider, input.providerCustomerReference],
      );
      return toProfile(row);
    },

    async loadProfileReference(tx: Transaction, payerUserId, provider) {
      const operation = 'loadProfileReference';
      assertTransaction(tx, operation);
      assertThat(isUuid(payerUserId), operation, 'payerUserId', 'a lowercase uuid');
      assertThat(isProvider(provider), operation, 'provider', 'a provider key');
      const row = (
        await tx.query<ProfileRow>(
          `SELECT ${PROFILE_COLUMNS} FROM commerce.customer_payment_profile_references
           WHERE payer_user_id = $1 AND provider = $2`,
          [payerUserId, provider],
        )
      ).rows[0];
      return row === undefined ? undefined : toProfile(row);
    },
  });
}

export const reconciliationRepository: ReconciliationRepository = createReconciliationRepository();
export const providerEventRepository: ProviderEventRepository = createProviderEventRepository();
export const customerPaymentProfileRepository: CustomerPaymentProfileRepository =
  createCustomerPaymentProfileRepository();
