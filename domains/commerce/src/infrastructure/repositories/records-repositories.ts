import { randomUUID } from 'node:crypto';

import type { QueryRow, Transaction } from '@fixora/platform-database';
import {
  NEXT_EVENT_ORDER_SQL,
  checkPlaceSql,
  eventOrderSql,
  isCounted,
  isStartUnknownSql,
} from '@fixora/platform-payments';

import {
  type CustomerPaymentProfileReference,
  type CustomerPaymentProfileRepository,
  FACT_AWAITING_REASONS,
  type FactAwaitingReason,
  FACT_SWEEP_OUTCOMES,
  PROVIDER_DISPUTE_STAGES,
  PROVIDER_EVENT_DISPOSITIONS,
  type PayoutRequestReport,
  type ProviderDisputeStage,
  type ProviderEvent,
  type ProviderEventFact,
  type StoredEventFact,
  type ProviderEventFactSweep,
  type ProviderEventRepository,
  type SweepFact,
  type ReconciliationItem,
  type ReconciliationItemSubject,
  type ReconciliationRepository,
  type RecordedFoundRefund,
  type RefundsShown,
} from '../../domain/aggregates/model.js';
import { COMMERCE_RECONCILIATION_ITEM_NOT_FOUND } from '../../domain/errors/commerce-errors.js';
import {
  assertThat,
  isAmount,
  isCode,
  isDate,
  isOrder,
  isProvider,
  isProviderReference,
  isRecord,
  isUuid,
  isPositiveAmount,
  isVersionNumber,
  optional,
} from '../../domain/value-objects/checks.js';
import {
  type DisputeCheckFinding,
  type ReconciliationItemStatus,
  isDisputeCheckFinding,
} from '../../domain/value-objects/vocabulary.js';
import { REQUESTS_NAMED, amountOf, assertTransaction, insertOne, saveVersioned } from './sql.js';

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
  resolved_at, version, created_at, updated_at,
  ${eventOrderSql('reconciliation_items.opened_no', 'reconciliation_items.created_at')} AS opened_order,
  CASE WHEN status = 'RESOLVED'
    THEN ${eventOrderSql('reconciliation_items.closed_no', 'reconciliation_items.updated_at')} END AS closed_order,
  (SELECT st.stated_by_user_id FROM commerce.item_settlements st
    WHERE st.reconciliation_item_id = reconciliation_items.id
      AND st.status = 'CONFIRMED') AS stated_by_user_id`;
/** Whether the user `$2` closed the item `i`, or stated what another person closed it with. Both judged it. */
const JUDGED_BY_USER = `(i.resolved_by_user_id = $2 OR EXISTS (
    SELECT 1 FROM commerce.item_settlements st
     WHERE st.reconciliation_item_id = i.id AND st.status = 'CONFIRMED'
       AND st.stated_by_user_id = $2))`;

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
  readonly opened_order: number;
  readonly closed_order: number | null;
  readonly stated_by_user_id: string | null;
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
    statedByUserId: row.stated_by_user_id,
    resolvedAt: row.resolved_at,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    openedOrder: row.opened_order,
    closedOrder: row.closed_order,
  });

const SELECT_ITEM_SQL = `SELECT ${ITEM_COLUMNS} FROM commerce.reconciliation_items WHERE id = $1`;
// `updated_at` is the start of the transaction, as everywhere; `closed_at` is the moment of the act, and only
// `CLOSED_SINCE_REPEAT` reads it. A trigger writes `closed_no` (migration `0195`)
const RESOLVE_ITEM_SQL = `UPDATE commerce.reconciliation_items SET status = 'RESOLVED',
  resolved_by_user_id = $2, resolved_at = $3, closed_at = clock_timestamp(),
  updated_at = now(), version = version + 1
  WHERE id = $1 AND version = $4 RETURNING version`;
/**
 * G-COM-004-9 (plan D-3): `i`, an item about no payment, covers the report `f` of the event `e`: it is
 * the report's own, or about the same provider object and either open or opened after the report was
 * recorded.
 */
const COVERS_REPORT = `i.payment_id IS NULL AND (i.provider_event_id = e.id OR (
    e.provider_object_reference IS NOT NULL
    AND ie.provider = e.provider AND ie.provider_object_reference = e.provider_object_reference
    AND (i.status = 'OPEN' OR f.recorded_at <= i.detected_at)))`;
/** Whether a person already has, or had, the item of the dispute report `e`, `f`. */
const DISPUTE_TOLD = `EXISTS (SELECT 1 FROM commerce.reconciliation_items i
  JOIN commerce.provider_events ie ON ie.id = i.provider_event_id
  WHERE i.kind = 'UNMATCHED_DISPUTE' AND ${COVERS_REPORT})`;
/** The capture that holds the charge a report names; its payment's payout is refused from then on. */
const CAPTURE_RECORDED = `EXISTS (SELECT 1 FROM commerce.payment_captures c
  JOIN commerce.payments p ON p.id = c.payment_id
  WHERE c.provider_reference = f.disputed_reference AND p.provider = e.provider)`;
/** Whether Fixora knows which payment the dispute report `e`, `f` is about. */
const DISPUTE_JOINED = `(e.payment_id IS NOT NULL OR ${CAPTURE_RECORDED}
  OR EXISTS (SELECT 1 FROM commerce.disputes d
    WHERE d.provider = e.provider AND d.provider_reference = e.provider_object_reference))`;
/**
 * G-COM-005-23: whether a person's act came after a repeat of a release was asked for. `param` is the
 * repeat's id, or null for "at any time". On the database's clock: the act has the moment it was written,
 * the repeat the start of its transaction. An act written before that start was seen by the repeat's
 * checks, or was not committed yet: an item that held the payout was then still open to them, and they
 * refused. They read the release conditions first and the people after them, so a closing that made the
 * conditions hold is always among the acts they see.
 *
 * An id that no repeat has (`NEXT_REPEAT`) stands for a repeat that is not asked for yet: only an act without
 * a moment counts as after it.
 */
const SINCE_REPEAT = (instant: string, param: string): string =>
  `(${param}::uuid IS NULL OR ${instant} >= COALESCE((
    SELECT p.created_at FROM commerce.payout_release_repeats p WHERE p.id = ${param}::uuid), 'infinity'))`;
/** The same for the closing of the item `i`. One closed by an older version has no moment: it counts as after. */
const CLOSED_SINCE_REPEAT = (param: string): string =>
  SINCE_REPEAT("COALESCE(i.closed_at, 'infinity')", param);
const assertRepeatId = (operation: string, id: string | undefined): void => {
  assertThat(id === undefined || isUuid(id), operation, 'sinceRepeatId', 'a lowercase uuid');
};
/** The company of each payout report that the item `item` is about: its own, or of the same payout. */
const COMPANIES_OF_REPORT = (item: string): string => `SELECT DISTINCT p.payee_organization_id
  FROM commerce.provider_events own
  JOIN commerce.provider_events e ON e.id = own.id OR (e.provider = own.provider
    AND e.provider_object_reference = own.provider_object_reference)
  JOIN commerce.provider_event_facts f ON f.provider_event_id = e.id
  JOIN commerce.payee_provider_references p ON p.id = f.payee_provider_reference_id
 WHERE own.id = ${item}.provider_event_id AND ${item}.kind = 'UNMATCHED_PAYOUT'
 UNION
 SELECT p.payee_organization_id FROM commerce.found_payouts l
  JOIN commerce.payee_provider_references p ON p.id = l.payee_provider_reference_id
 WHERE l.reconciliation_item_id = ${item}.id AND ${item}.kind = 'UNMATCHED_PAYOUT'`;
const ITEM_VERSION_SQL = 'SELECT version FROM commerce.reconciliation_items WHERE id = $1';

/** Whether a check of payment `$1`, whichever, listed a loss or found something that does not rule one out. */
const POSSIBLE_LOSS = `EXISTS (
             SELECT 1 FROM commerce.dispute_checks l
               LEFT JOIN commerce.dispute_check_returns lr ON lr.check_id = l.id
              WHERE l.payment_id = $1
                AND (l.finding IN ('LOST', 'OPEN', 'UNKNOWN_DISPUTE')
                  OR (l.finding = 'MISSING_DISPUTE' AND COALESCE(lr.amount_minor, 1) > 0)))`;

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

    async recordItemOperation(tx: Transaction, reconciliationItemId, operationId) {
      const operation = 'recordItemOperation';
      assertTransaction(tx, operation);
      assertThat(isUuid(reconciliationItemId), operation, 'reconciliationItemId', 'a uuid');
      assertThat(isUuid(operationId), operation, 'operationId', 'a lowercase uuid');
      await insertOne(
        tx,
        operation,
        `INSERT INTO commerce.reconciliation_item_operations (reconciliation_item_id, operation_id)
         VALUES ($1, $2) RETURNING reconciliation_item_id`,
        [reconciliationItemId, operationId],
      );
    },

    async operationOfItem(tx: Transaction, reconciliationItemId) {
      const operation = 'operationOfItem';
      assertTransaction(tx, operation);
      assertThat(isUuid(reconciliationItemId), operation, 'reconciliationItemId', 'a uuid');
      const row = (
        await tx.query<{ operation_id: string } & QueryRow>(
          `SELECT operation_id FROM commerce.reconciliation_item_operations
            WHERE reconciliation_item_id = $1`,
          [reconciliationItemId],
        )
      ).rows[0];
      return row?.operation_id;
    },

    async listItemsOfOperation(tx: Transaction, operationId) {
      const operation = 'listItemsOfOperation';
      assertTransaction(tx, operation);
      assertThat(isUuid(operationId), operation, 'operationId', 'a lowercase uuid');
      const { rows } = await tx.query<ItemRow>(
        `SELECT ${ITEM_COLUMNS} FROM commerce.reconciliation_items
          WHERE id IN (
            SELECT reconciliation_item_id FROM commerce.provider_call_intents WHERE operation_id = $1
            UNION ALL
            SELECT reconciliation_item_id FROM commerce.reconciliation_item_operations
             WHERE operation_id = $1)
          ORDER BY detected_at, id`,
        [operationId],
      );
      return Object.freeze(rows.map(toItem));
    },

    async findOpenItemOfOperation(tx: Transaction, operationId, kind) {
      const operation = 'findOpenItemOfOperation';
      assertTransaction(tx, operation);
      assertThat(isUuid(operationId), operation, 'operationId', 'a lowercase uuid');
      const kinds = typeof kind === 'string' ? [kind] : kind;
      assertThat(kinds.every(isCode), operation, 'kind', 'an upper-case code');
      const row = (
        await tx.query<{ id: string } & QueryRow>(
          `SELECT open.id FROM unnest($2::text[]) WITH ORDINALITY AS wanted (kind, place)
             CROSS JOIN LATERAL (SELECT i.id FROM commerce.reconciliation_items i
               JOIN commerce.reconciliation_item_operations o ON o.reconciliation_item_id = i.id
              WHERE o.operation_id = $1 AND i.kind = wanted.kind AND i.status = 'OPEN'
              ORDER BY i.detected_at, i.id LIMIT 1) open
            ORDER BY wanted.place LIMIT 1`,
          [operationId, kinds],
        )
      ).rows[0];
      return row?.id;
    },

    async reportJoinedItem(tx: Transaction, itemId, providerEventId) {
      const operation = 'reportJoinedItem';
      assertTransaction(tx, operation);
      assertThat(isUuid(itemId), operation, 'itemId', 'a lowercase uuid');
      assertThat(isUuid(providerEventId), operation, 'providerEventId', 'a lowercase uuid');
      const { rows } = await tx.query(
        `SELECT 1 FROM commerce.reconciliation_items WHERE id = $1 AND status = 'OPEN' FOR UPDATE`,
        [itemId],
      );
      if (rows.length === 0) return false;
      await tx.query(
        `UPDATE commerce.reconciliation_items i SET version = version + 1, updated_at = now()
          WHERE i.id = $1 AND i.status = 'OPEN'
            AND i.provider_event_id IS DISTINCT FROM $2::uuid
            AND NOT EXISTS (SELECT 1 FROM commerce.provider_event_facts f
                             WHERE f.provider_event_id = $2 AND f.reconciliation_item_id = i.id)`,
        [itemId, providerEventId],
      );
      return true;
    },

    async hasItemOfOperation(tx: Transaction, operationId, kind) {
      const operation = 'hasItemOfOperation';
      assertTransaction(tx, operation);
      assertThat(isUuid(operationId), operation, 'operationId', 'a lowercase uuid');
      assertThat(isCode(kind), operation, 'kind', 'an upper-case code');
      const { rows } = await tx.query(
        `SELECT 1 FROM commerce.reconciliation_items i
           JOIN commerce.reconciliation_item_operations o ON o.reconciliation_item_id = i.id
          WHERE o.operation_id = $1 AND i.kind = $2 LIMIT 1`,
        [operationId, kind],
      );
      return rows.length > 0;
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

    async listItemSubjectsForPayment(tx: Transaction, paymentId) {
      const operation = 'listItemSubjectsForPayment';
      assertTransaction(tx, operation);
      assertThat(isUuid(paymentId), operation, 'paymentId', 'a lowercase uuid');
      const { rows } = await tx.query<
        {
          readonly id: string;
          readonly about: ReconciliationItemSubject;
          readonly refund_id: string | null;
          readonly record_held: boolean;
        } & QueryRow
      >(
        `SELECT i.id, EXISTS (SELECT 1 FROM commerce.reconciliation_item_operations o
              JOIN commerce.customer_reference_intents c ON c.operation_id = o.operation_id
              JOIN commerce.customer_payment_profile_references r
                ON r.payer_user_id = c.payer_user_id AND r.provider = c.provider
               AND r.payee_organization_id = c.payee_organization_id
              WHERE o.reconciliation_item_id = i.id) AS record_held, CASE
            WHEN EXISTS (SELECT 1 FROM commerce.reconciliation_item_operations o
                JOIN commerce.customer_reference_intents c ON c.operation_id = o.operation_id
                WHERE o.reconciliation_item_id = i.id) THEN 'CUSTOMER_RECORD'
            WHEN i.payout_id IS NOT NULL
              OR EXISTS (SELECT 1 FROM commerce.reconciliation_item_operations o
                JOIN commerce.payout_release_intents p ON p.operation_id = o.operation_id
                WHERE o.reconciliation_item_id = i.id) THEN 'PAYOUT'
            ELSE 'PAYMENT' END AS about,
          (SELECT r.refund_id FROM commerce.provider_call_intents r
            WHERE r.refund_id IS NOT NULL AND (r.reconciliation_item_id = i.id
              OR r.operation_id = (SELECT o.operation_id
                FROM commerce.reconciliation_item_operations o
                WHERE o.reconciliation_item_id = i.id))
            ORDER BY r.created_at DESC, r.operation_id LIMIT 1) AS refund_id
           FROM commerce.reconciliation_items i WHERE i.payment_id = $1`,
        [paymentId],
      );
      return new Map(
        rows.map((row) => [
          row.id,
          { about: row.about, refundId: row.refund_id, recordHeld: row.record_held },
        ]),
      );
    },

    async listOpenReconciliationItems(tx: Transaction, limit, after = null) {
      const operation = 'listOpenReconciliationItems';
      assertTransaction(tx, operation);
      assertThat(
        Number.isSafeInteger(limit) && limit >= 1 && limit <= 51,
        operation,
        'limit',
        'an integer from 1 to 51',
      );
      assertThat(after === null || isUuid(after), operation, 'after', 'a lowercase uuid or null');
      const { rows } = await tx.query<
        ItemRow & {
          readonly payee_organization_id: string | null;
          readonly record_held: boolean;
          readonly record_reference: string | null;
          readonly record_occurred_at: Date | null;
          readonly record_currency: string | null;
          readonly record_amount_minor: string | null;
          readonly later_count: number | null;
          readonly later_outcome: ProviderEventFact['outcome'];
          readonly later_occurred_at: Date;
          readonly later_currency: string | null;
          readonly later_amount_minor: string | null;
        }
      >(
        `WITH open_items AS (SELECT i.*, coalesce(e.provider_object_reference, l.provider_reference) AS record_reference,
                coalesce(e.occurred_at, l.provider_occurred_at) AS record_occurred_at,
                coalesce(a.currency, l.currency) AS record_currency,
                coalesce(a.amount_minor, l.amount_minor)::text AS record_amount_minor
           FROM (SELECT ${ITEM_COLUMNS},
                COALESCE(
                  (SELECT n.payee_organization_id
                     FROM commerce.reconciliation_item_operations o
                     JOIN commerce.payee_onboarding_intents n ON n.operation_id = o.operation_id
                    WHERE o.reconciliation_item_id = reconciliation_items.id),
                  (SELECT s.payee_organization_id FROM commerce.payee_status_items s
                    WHERE s.reconciliation_item_id = reconciliation_items.id),
                  (${COMPANIES_OF_REPORT('reconciliation_items')} ORDER BY 1 LIMIT 1)
                ) AS payee_organization_id,
                EXISTS (SELECT 1 FROM commerce.reconciliation_item_operations o
                  JOIN commerce.payee_onboarding_intents n ON n.operation_id = o.operation_id
                  JOIN commerce.payee_provider_references r
                    ON r.payee_organization_id = n.payee_organization_id AND r.provider = n.provider
                  WHERE o.reconciliation_item_id = reconciliation_items.id) AS record_held
           FROM commerce.reconciliation_items WHERE status = 'OPEN'
            -- the place of an item never changes, also once it is closed, so a page starts where the last one ended
            AND ($2::uuid IS NULL OR (detected_at, id) >
              (SELECT last.detected_at, last.id FROM commerce.reconciliation_items last WHERE last.id = $2))
          ORDER BY detected_at, id LIMIT $1) i
           LEFT JOIN commerce.provider_events e ON e.id = i.provider_event_id
           LEFT JOIN commerce.provider_event_fact_amounts a ON a.provider_event_id = e.id
           LEFT JOIN commerce.found_payouts l ON l.reconciliation_item_id = i.id),
         later AS (SELECT DISTINCT ON (o.id) o.id, count(*) OVER (PARTITION BY o.id)::int AS later_count,
                f.outcome AS later_outcome, e.occurred_at AS later_occurred_at,
                a.currency AS later_currency, a.amount_minor::text AS later_amount_minor
           FROM open_items o
           JOIN commerce.provider_events own ON own.id = o.provider_event_id
           JOIN commerce.provider_event_facts own_fact ON own_fact.provider_event_id = own.id
           JOIN commerce.provider_events e ON e.provider = own.provider
            AND e.provider_object_reference = own.provider_object_reference
           JOIN commerce.provider_event_facts f ON f.provider_event_id = e.id
            AND split_part(f.subject, '_', 1) = split_part(own_fact.subject, '_', 1)
            AND ${eventOrderSql('f.stored_no', 'f.created_at')}
              > ${eventOrderSql('own_fact.stored_no', 'own_fact.created_at')}
           LEFT JOIN commerce.provider_event_fact_amounts a ON a.provider_event_id = e.id
          ORDER BY o.id, ${eventOrderSql('f.stored_no', 'f.created_at')} DESC, e.id)
         SELECT o.*, later_count, later_outcome, later_occurred_at, later_currency, later_amount_minor
           FROM open_items o LEFT JOIN later l ON l.id = o.id
          ORDER BY o.detected_at, o.id`,
        [limit, after],
      );
      return Object.freeze(
        rows.map((row) =>
          Object.freeze({
            item: toItem(row),
            payeeOrganizationId: row.payee_organization_id,
            recordHeld: row.record_held,
            // G-COM-004-9: for staff, who look the record up at the provider
            providerRecord:
              row.record_occurred_at === null
                ? null
                : Object.freeze({
                    reference: row.record_reference,
                    amount:
                      row.record_amount_minor === null || row.record_currency === null
                        ? null
                        : amountOf(row.record_amount_minor, row.record_currency),
                    occurredAt: row.record_occurred_at,
                    later:
                      row.later_count === null
                        ? null
                        : Object.freeze({
                            count: row.later_count,
                            outcome: row.later_outcome,
                            amount:
                              row.later_amount_minor === null || row.later_currency === null
                                ? null
                                : amountOf(row.later_amount_minor, row.later_currency),
                            occurredAt: row.later_occurred_at,
                          }),
                  }),
          }),
        ),
      );
    },

    async hasUnmatchedDispute(tx: Transaction) {
      const operation = 'hasUnmatchedDispute';
      assertTransaction(tx, operation);
      const { rows } = await tx.query<{ found: boolean } & QueryRow>(
        `SELECT EXISTS (SELECT 1 FROM commerce.provider_event_facts f
            JOIN commerce.provider_events e ON e.id = f.provider_event_id
            WHERE f.subject = 'DISPUTE' AND NOT ${DISPUTE_JOINED} AND (
              EXISTS (SELECT 1 FROM commerce.reconciliation_items i
                WHERE i.provider_event_id = e.id AND i.kind = 'UNMATCHED_DISPUTE'
                  AND i.status = 'OPEN')
              OR (f.outcome <> 'DECLINED' AND NOT ${DISPUTE_TOLD}
                -- the sweep concludes a report with the item that tells of it: once that is closed, no other opens
                AND NOT EXISTS (SELECT 1 FROM commerce.provider_event_fact_sweeps s
                  WHERE s.provider_event_id = e.id)))) AS found`,
      );
      return rows[0]?.found === true;
    },

    async listOpenItemsAboutHolds(tx: Transaction, input) {
      const operation = 'listOpenItemsAboutHolds';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isProvider(input.provider), operation, 'provider', 'a provider key');
      assertThat(
        input.holdReferences.every(isProviderReference),
        operation,
        'holdReferences',
        'opaque provider references',
      );
      if (input.holdReferences.length === 0) return Object.freeze([]);
      const { rows } = await tx.query<{ id: string } & QueryRow>(
        `SELECT i.id FROM commerce.reconciliation_items i
             JOIN commerce.provider_events e ON e.id = i.provider_event_id
             JOIN commerce.provider_event_facts f ON f.provider_event_id = e.id
            WHERE i.status = 'OPEN' AND i.payment_id IS NULL AND i.payout_id IS NULL
              AND i.kind IN ('UNMATCHED_AUTHORIZATION', 'UNMATCHED_CAPTURE', 'UNMATCHED_DISPUTE')
              AND e.provider = $1
              AND (e.provider_object_reference = ANY($2::text[])
                OR f.disputed_reference = ANY($2::text[])
                -- a later report of the same dispute shares the item, and may be the first to name its charge
                OR (i.kind = 'UNMATCHED_DISPUTE' AND EXISTS (
                  SELECT 1 FROM commerce.provider_events le
                    JOIN commerce.provider_event_facts lf ON lf.provider_event_id = le.id
                   WHERE le.provider = e.provider AND lf.subject = 'DISPUTE'
                     AND le.provider_object_reference = e.provider_object_reference
                     AND lf.disputed_reference = ANY($2::text[]))))
            ORDER BY i.detected_at, i.id LIMIT 50`,
        [input.provider, [...input.holdReferences]],
      );
      return Object.freeze(rows.map(({ id }) => id));
    },

    async lockDisputeReports(tx: Transaction, by) {
      const operation = 'lockDisputeReports';
      assertTransaction(tx, operation);
      const lock = by === 'REPORT' ? 'pg_advisory_xact_lock_shared' : 'pg_advisory_xact_lock';
      await tx.query(`SELECT ${lock}(hashtextextended('commerce.dispute-reports', 0))`);
    },

    async lockProviderObject(tx: Transaction, provider, providerReference) {
      const operation = 'lockProviderObject';
      assertTransaction(tx, operation);
      assertThat(isProvider(provider), operation, 'provider', 'a provider key');
      assertThat(isProviderReference(providerReference), operation, 'providerReference', 'a ref');
      // no row exists to lock before the first item; released when the transaction ends
      await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        `commerce.unmatched-item:${provider}:${providerReference}`,
      ]);
    },

    async findUnmatchedItemFor(tx: Transaction, providerEventId, kind) {
      const operation = 'findUnmatchedItemFor';
      assertTransaction(tx, operation);
      assertThat(isUuid(providerEventId), operation, 'providerEventId', 'a lowercase uuid');
      assertThat(isCode(kind), operation, 'kind', 'an upper-case code');
      const row = (
        await tx.query<{ id: string } & QueryRow>(
          `SELECT i.id FROM commerce.provider_events e
             JOIN commerce.provider_event_facts f ON f.provider_event_id = e.id
             JOIN commerce.reconciliation_items i ON i.kind = $2
             JOIN commerce.provider_events ie ON ie.id = i.provider_event_id
            WHERE e.id = $1 AND ${COVERS_REPORT}
            ORDER BY i.status, i.detected_at DESC, i.id LIMIT 1`,
          [providerEventId, kind],
        )
      ).rows[0];
      return row?.id;
    },

    async closedDisputeItem(tx: Transaction, paymentId, userId, sinceRepeatId) {
      const operation = 'closedDisputeItem';
      assertTransaction(tx, operation);
      assertThat(isUuid(paymentId), operation, 'paymentId', 'a lowercase uuid');
      assertThat(isUuid(userId), operation, 'userId', 'a lowercase uuid');
      assertRepeatId(operation, sinceRepeatId);
      const { rows } = await tx.query<{ found: boolean } & QueryRow>(
        `SELECT EXISTS (
             SELECT 1 FROM commerce.reconciliation_items i
               LEFT JOIN commerce.provider_event_facts f ON f.provider_event_id = i.provider_event_id
              WHERE ${JUDGED_BY_USER} AND ${CLOSED_SINCE_REPEAT('$3')}
                AND ((i.payment_id = $1
                    AND (i.kind IN ('DISPUTE_OPENED', 'DISPUTE_CLOSED', 'DISPUTE_NOT_RECORDED')
                      OR (i.kind = 'PROVIDER_FACT_REFUSED' AND f.subject = 'DISPUTE')))
                  OR (i.kind = 'UNMATCHED_DISPUTE'
                    AND i.provider_event_id IN (${EVENTS_OF_PAYMENT})))
           ) OR EXISTS (
             SELECT 1 FROM commerce.dispute_checks k
              WHERE k.payment_id = $1 AND k.asked_by_user_id = $2
                AND ${SINCE_REPEAT('k.created_at', '$3')}
           ) AS found`,
        [paymentId, userId, sinceRepeatId ?? null],
      );
      return rows[0]?.found === true;
    },

    async closedRefundItem(tx: Transaction, paymentId, userId, sinceRepeatId) {
      const operation = 'closedRefundItem';
      assertTransaction(tx, operation);
      assertThat(isUuid(paymentId), operation, 'paymentId', 'a lowercase uuid');
      assertThat(isUuid(userId), operation, 'userId', 'a lowercase uuid');
      assertRepeatId(operation, sinceRepeatId);
      const { rows } = await tx.query<{ found: boolean } & QueryRow>(
        `SELECT EXISTS (
             SELECT 1 FROM commerce.provider_call_intents r
               LEFT JOIN commerce.reconciliation_item_operations o ON o.operation_id = r.operation_id
               JOIN commerce.reconciliation_items i
                 ON i.id IN (r.reconciliation_item_id, o.reconciliation_item_id)
              WHERE r.payment_id = $1 AND ${JUDGED_BY_USER} AND ${CLOSED_SINCE_REPEAT('$3')}
                AND i.kind IN ('PROVIDER_ANSWER_CONFLICT', 'CONFIRMATION_REQUIRED')
                -- an item about a refund that Fixora never asked for can stand under any request of the payment
                AND (r.refund_id IS NOT NULL OR EXISTS (
                  SELECT 1 FROM commerce.found_refund_records fr WHERE fr.payment_id = r.payment_id))
           ) OR EXISTS (
             SELECT 1 FROM commerce.provider_event_facts f
               JOIN commerce.provider_events e ON e.id = f.provider_event_id
               JOIN commerce.payments p ON p.id = $1 AND p.provider = e.provider
               LEFT JOIN commerce.provider_event_fact_sweeps s
                 ON s.provider_event_id = f.provider_event_id
               JOIN commerce.reconciliation_items i
                 ON i.id = coalesce(s.reconciliation_item_id, f.reconciliation_item_id)
              WHERE i.kind = 'UNMATCHED_REFUND' AND ${JUDGED_BY_USER} AND ${CLOSED_SINCE_REPEAT('$3')}
                AND ${UNPLACED_REFUND_REPORT}
                AND EXISTS (
                  SELECT 1 FROM commerce.refunds held
                   WHERE held.payment_id = p.id AND held.requested_at <= i.resolved_at)
           ) OR EXISTS (
             SELECT 1 FROM (
               SELECT c.confirmed_by_user_id, c.confirmed_at FROM commerce.refund_confirmations c
                WHERE c.payment_id = $1
               UNION ALL
               SELECT t.confirmed_by_user_id, t.confirmed_at FROM commerce.refund_take_backs t
                WHERE t.payment_id = $1
               UNION ALL
               SELECT fr.confirmed_by_user_id, fr.recorded_at FROM commerce.found_refund_records fr
                WHERE fr.payment_id = $1
               UNION ALL
               SELECT b.confirmed_by_user_id, b.confirmed_at FROM commerce.found_refund_take_backs b
                WHERE b.payment_id = $1
               UNION ALL
               SELECT n.confirmed_by_user_id, n.confirmed_at FROM commerce.not_taken_confirmations n
                 JOIN commerce.provider_call_intents r ON r.operation_id = n.operation_id
                WHERE r.payment_id = $1 AND r.refund_id IS NOT NULL
             ) judged
              WHERE judged.confirmed_by_user_id = $2 AND ${SINCE_REPEAT('judged.confirmed_at', '$3')}
           ) AS found`,
        [paymentId, userId, sinceRepeatId ?? null],
      );
      return rows[0]?.found === true;
    },

    async closedItemOfOperation(tx: Transaction, operationId, userId, sinceRepeatId) {
      const operation = 'closedItemOfOperation';
      assertTransaction(tx, operation);
      assertThat(isUuid(operationId), operation, 'operationId', 'a lowercase uuid');
      assertThat(isUuid(userId), operation, 'userId', 'a lowercase uuid');
      assertRepeatId(operation, sinceRepeatId);
      const { rows } = await tx.query(
        `SELECT 1 FROM commerce.reconciliation_items i
           JOIN commerce.reconciliation_item_operations o ON o.reconciliation_item_id = i.id
          WHERE o.operation_id = $1 AND ${JUDGED_BY_USER} AND ${CLOSED_SINCE_REPEAT('$3')} LIMIT 1`,
        [operationId, userId, sinceRepeatId ?? null],
      );
      return rows.length > 0;
    },

    async companiesOfPayoutReport(tx: Transaction, reconciliationItemId) {
      const operation = 'companiesOfPayoutReport';
      assertTransaction(tx, operation);
      assertThat(
        isUuid(reconciliationItemId),
        operation,
        'reconciliationItemId',
        'a lowercase uuid',
      );
      const { rows } = await tx.query<{ readonly payee_organization_id: string } & QueryRow>(
        `SELECT c.payee_organization_id FROM commerce.reconciliation_items i
          CROSS JOIN LATERAL (${COMPANIES_OF_REPORT('i')}) c WHERE i.id = $1`,
        [reconciliationItemId],
      );
      return Object.freeze(rows.map((row) => row.payee_organization_id));
    },

    async closedPayoutConflict(tx: Transaction, payoutId, userId, sinceRepeatId) {
      const operation = 'closedPayoutConflict';
      assertTransaction(tx, operation);
      assertThat(isUuid(payoutId), operation, 'payoutId', 'a lowercase uuid');
      assertThat(isUuid(userId), operation, 'userId', 'a lowercase uuid');
      assertRepeatId(operation, sinceRepeatId);
      const { rows } = await tx.query<{ found: boolean } & QueryRow>(
        `SELECT EXISTS (
             SELECT 1 FROM commerce.reconciliation_items i
              WHERE i.kind = 'PROVIDER_ANSWER_CONFLICT' AND ${JUDGED_BY_USER} AND ${CLOSED_SINCE_REPEAT('$3')}
                AND (i.payout_id = $1 OR EXISTS (
                  SELECT 1 FROM commerce.payout_release_intents r
                    LEFT JOIN commerce.reconciliation_item_operations o
                      ON o.operation_id = r.operation_id
                   WHERE r.payout_id = $1
                     AND i.id IN (r.reconciliation_item_id, o.reconciliation_item_id)))
           ) AS found`,
        [payoutId, userId, sinceRepeatId ?? null],
      );
      return rows[0]?.found === true;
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

// provider event fact (FIX-COM-004 Part 2, plan P2-D2; migration 0092) ----------------------------

const FACT_SUBJECTS: readonly string[] = Object.freeze([
  'AUTHORIZATION',
  'AUTHORIZATION_ADJUSTMENT',
  'AUTHORIZATION_REPLACEMENT',
  'AUTHORIZATION_RELEASE',
  'CAPTURE',
  'REFUND',
  'DISPUTE',
  'PAYOUT_RELEASE',
  'PAYOUT_PAID',
]);
const FACT_OUTCOMES: readonly string[] = Object.freeze(['CONFIRMED', 'DECLINED', 'UNKNOWN']);

const FACT_COLUMNS = `f.provider_event_id, f.subject, f.outcome, a.currency,
  a.amount_minor::text AS amount_minor, f.echoed_operation_id, f.ask_kind, f.ask_operation_id,
  f.ask_operation_echoed, f.named_request, f.payee_provider_reference_id, f.dispute_stage, f.disputed_reference, f.needs_confirmation,
  f.disposition, f.reconciliation_item_id,
  f.recorded_at, ${eventOrderSql('f.stored_no', 'f.created_at')} AS stored_order`;
/** The report names the payout request: by its call, by the echoed key, or in the payout's own data. */
const NAMES_REQUEST = (fact: string, request: string): string =>
  `(${request}.operation_id IN (${fact}.ask_operation_id, ${fact}.echoed_operation_id)
    OR ${request}.operation_id::text = ${fact}.named_request)`;
/** The report names two payout requests: its key's, and another or no clear one in the payout's own data. */
const NAMES_TWO = (fact: string): string =>
  `(${fact}.echoed_operation_id IS NOT NULL AND ${fact}.named_request IS NOT NULL
    AND ${fact}.named_request <> ${fact}.echoed_operation_id::text)`;
/** The order of a payout that only the provider's list showed (`l`): that of the item (`i`) which told of it. */
const FOUND_ORDER = eventOrderSql('i.opened_no', 'i.created_at');
const FACT_FROM = `commerce.provider_event_facts f
  LEFT JOIN commerce.provider_event_fact_amounts a ON a.provider_event_id = f.provider_event_id`;

interface FactRow extends QueryRow {
  readonly provider_event_id: string;
  readonly subject: string;
  readonly outcome: ProviderEventFact['outcome'];
  readonly currency: string | null;
  readonly amount_minor: string | null;
  readonly echoed_operation_id: string | null;
  readonly ask_kind: ProviderEventFact['ask']['kind'];
  readonly ask_operation_id: string | null;
  readonly ask_operation_echoed: boolean | null;
  readonly named_request: string | null;
  readonly payee_provider_reference_id: string | null;
  readonly dispute_stage: ProviderDisputeStage | null;
  readonly disputed_reference: string | null;
  readonly needs_confirmation: boolean;
  readonly disposition: ProviderEventFact['disposition'];
  readonly reconciliation_item_id: string | null;
  readonly recorded_at: Date;
  readonly stored_order: number;
}

function toEventFact(row: FactRow): StoredEventFact {
  const ask: ProviderEventFact['ask'] =
    row.ask_kind === 'RECORDED' && row.ask_operation_id !== null
      ? Object.freeze({
          kind: 'RECORDED',
          operationId: row.ask_operation_id,
          echoed: row.ask_operation_echoed,
        })
      : Object.freeze({ kind: row.ask_kind === 'NONE' ? 'NONE' : 'HELD' });
  return Object.freeze({
    providerEventId: row.provider_event_id,
    subject: row.subject,
    outcome: row.outcome,
    amount:
      row.amount_minor === null || row.currency === null
        ? null
        : amountOf(row.amount_minor, row.currency),
    echoedOperationId: row.echoed_operation_id,
    namedRequest: row.named_request,
    payeeProviderReferenceId: row.payee_provider_reference_id,
    ask,
    dispute:
      row.dispute_stage === null
        ? null
        : Object.freeze({ stage: row.dispute_stage, disputedReference: row.disputed_reference }),
    needsConfirmation: row.needs_confirmation,
    disposition: row.disposition,
    reconciliationItemId: row.reconciliation_item_id,
    recordedAt: row.recorded_at,
    storedOrder: row.stored_order,
  });
}

function assertEventFact(input: ProviderEventFact, operation: string): void {
  assertThat(isRecord(input), operation, 'input', 'an object');
  assertThat(isUuid(input.providerEventId), operation, 'providerEventId', 'a lowercase uuid');
  assertThat(FACT_SUBJECTS.includes(input.subject), operation, 'subject', 'a fact subject');
  assertThat(FACT_OUTCOMES.includes(input.outcome), operation, 'outcome', 'a fact outcome');
  assertThat(
    input.amount === null || isPositiveAmount(input.amount),
    operation,
    'amount',
    'a positive amount or null',
  );
  // ADR-0019 PC-7: a confirmed fact always carries the provider's amount
  assertThat(
    input.outcome !== 'CONFIRMED' || input.amount !== null,
    operation,
    'amount',
    "the provider's amount of a confirmed fact",
  );
  assertThat(
    isOptionalUuid(input.echoedOperationId),
    operation,
    'echoedOperationId',
    'a lowercase uuid or null',
  );
  assertThat(
    input.namedRequest === null ||
      ((input.subject === 'PAYOUT_RELEASE' || input.subject === 'PAYOUT_PAID') &&
        (input.namedRequest === 'UNCLEAR' || isUuid(input.namedRequest))),
    operation,
    'namedRequest',
    'on a payout fact a lowercase uuid or UNCLEAR, or null',
  );
  assertThat(
    input.payeeProviderReferenceId === null ||
      ((input.subject === 'PAYOUT_RELEASE' || input.subject === 'PAYOUT_PAID') &&
        isUuid(input.payeeProviderReferenceId)),
    operation,
    'payeeProviderReferenceId',
    'on a payout fact a lowercase uuid, or null',
  );
  assertThat(isRecord(input.ask), operation, 'ask', 'an ask');
  if (input.ask.kind === 'RECORDED') {
    assertThat(isUuid(input.ask.operationId), operation, 'ask.operationId', 'a lowercase uuid');
    const echoed: unknown = input.ask.echoed;
    assertThat(
      echoed === undefined || echoed === null || typeof echoed === 'boolean',
      operation,
      'ask.echoed',
      'a boolean or null',
    );
  } else {
    const kind: unknown = input.ask.kind;
    assertThat(kind === 'HELD' || kind === 'NONE', operation, 'ask.kind', 'RECORDED, HELD or NONE');
  }
  const dispute: unknown = input.dispute;
  assertThat(
    dispute === null ||
      (input.subject === 'DISPUTE' &&
        isRecord(dispute) &&
        (PROVIDER_DISPUTE_STAGES as readonly unknown[]).includes(dispute.stage) &&
        (dispute.disputedReference === null || isProviderReference(dispute.disputedReference))),
    operation,
    'dispute',
    "a dispute's stage and disputed charge, or null",
  );
  assertThat(
    typeof input.needsConfirmation === 'boolean',
    operation,
    'needsConfirmation',
    'a boolean',
  );
  assertThat(
    (PROVIDER_EVENT_DISPOSITIONS as readonly unknown[]).includes(input.disposition),
    operation,
    'disposition',
    'a disposition',
  );
  assertThat(
    isOptionalUuid(input.reconciliationItemId),
    operation,
    'reconciliationItemId',
    'a lowercase uuid or null',
  );
  assertThat(isDate(input.recordedAt), operation, 'recordedAt', 'a valid Date');
}

// provider fact sweep (FIX-COM-004 Part 3, plan P3-D4, P3-D8; migration 0113) ------------------

const SWEEP_COLUMNS = `provider_event_id, restored_ask_kind, restored_operation_id,
  needs_confirmation, settlement, outcome, awaiting_code, reconciliation_item_id, swept_at`;

interface SweepRow extends QueryRow {
  readonly provider_event_id: string;
  readonly restored_ask_kind: 'RECORDED' | 'HELD' | 'NONE' | null;
  readonly restored_operation_id: string | null;
  readonly needs_confirmation: boolean | null;
  readonly settlement: ProviderEventFactSweep['settlement'];
  readonly outcome: ProviderEventFactSweep['outcome'];
  readonly awaiting_code: ProviderEventFactSweep['reason'];
  readonly reconciliation_item_id: string | null;
  readonly swept_at: Date;
}

function toSweep(row: SweepRow): ProviderEventFactSweep {
  return Object.freeze({
    providerEventId: row.provider_event_id,
    restored:
      row.restored_ask_kind === null
        ? null
        : Object.freeze({
            askKind: row.restored_ask_kind,
            operationId: row.restored_operation_id,
            needsConfirmation: row.needs_confirmation === true,
          }),
    settlement: row.settlement,
    outcome: row.outcome,
    reason: row.awaiting_code,
    reconciliationItemId: row.reconciliation_item_id,
    sweptAt: row.swept_at,
  });
}

/** The event row's columns under `e.`, and the fact's, and whether a sweep record exists. */
const SWEEP_FACT_SELECT = `SELECT e.id AS e_id, e.provider AS e_provider,
  e.provider_event_id AS e_provider_event_id, e.event_kind AS e_event_kind,
  e.provider_object_reference AS e_provider_object_reference, e.payment_id AS e_payment_id,
  e.payout_id AS e_payout_id, e.occurred_at AS e_occurred_at, e.received_at AS e_received_at,
  e.created_at AS e_created_at, ${FACT_COLUMNS},
  (s.provider_event_id IS NOT NULL) AS swept
  FROM ${FACT_FROM}
  JOIN commerce.provider_events e ON e.id = f.provider_event_id
  LEFT JOIN commerce.provider_event_fact_sweeps s ON s.provider_event_id = f.provider_event_id`;

/** G-COM-005-2: a kept dispute that names the charge it disputes, and whether a capture holds it. */
const NAMES_A_CHARGE = `(f.disposition = 'KEPT' AND f.disputed_reference IS NOT NULL)`;

/** The kept disputes recorded before `$1` whose charge no capture holds, not concluded. */
const UNJOINED_DISPUTES = `FROM commerce.provider_event_facts f
  JOIN commerce.provider_events e ON e.id = f.provider_event_id
  LEFT JOIN commerce.provider_event_fact_sweeps s ON s.provider_event_id = f.provider_event_id
  WHERE s.provider_event_id IS NULL AND ${NAMES_A_CHARGE} AND f.recorded_at < $1
    AND NOT ${CAPTURE_RECORDED}`;

/** `f` with its sweep `s`: a refund reported as anything but declined, of no request Fixora knows. */
const UNPLACED_REFUND_REPORT = `f.subject = 'REFUND' AND f.outcome <> 'DECLINED'
              AND NOT EXISTS (
                SELECT 1 FROM commerce.provider_call_intents known
                 WHERE known.operation_id IN
                   (f.ask_operation_id, f.echoed_operation_id, s.restored_operation_id))`;

/** `f`, `e` and `s`: a hold reported as anything but declined, of no request and no hold Fixora knows. */
const UNPLACED_HOLD_REPORT = `f.subject IN
                ('AUTHORIZATION', 'AUTHORIZATION_ADJUSTMENT', 'AUTHORIZATION_REPLACEMENT')
              AND f.outcome <> 'DECLINED'
              AND NOT EXISTS (
                SELECT 1 FROM commerce.provider_call_intents known
                 WHERE known.operation_id IN
                   (f.ask_operation_id, f.echoed_operation_id, s.restored_operation_id))
              AND NOT EXISTS (
                SELECT 1 FROM commerce.payment_authorizations a
                  JOIN commerce.payments p ON p.id = a.payment_id
                 WHERE p.provider = e.provider
                   AND a.provider_reference = e.provider_object_reference)`;

/** The refunds that two people recorded from the provider's list, with the look that found each. */
const FOUND_RECORDS = `SELECT r.refund_id, r.payment_id, r.provider_reference, c.operation_id,
    ${eventOrderSql('c.started_no', 'c.started_at')} AS started_order,
    (SELECT max(${eventOrderSql('k.kept_no', 'k.created_at')}) FROM commerce.found_refund_looks l
       JOIN commerce.refund_checks k ON k.id = l.refund_check_id
      WHERE l.refund_id = r.refund_id AND l.shown <> 'NOT_FAILED') AS not_shown_paid_order,
    EXISTS (SELECT 1 FROM commerce.found_refund_take_backs t
      WHERE t.refund_id = r.refund_id) AS is_taken_out
  FROM commerce.found_refund_records r
  JOIN commerce.found_refunds f ON f.id = r.found_refund_id
  JOIN commerce.refund_checks c ON c.id = f.refund_check_id`;
interface FoundRecordRow extends QueryRow {
  readonly refund_id: string;
  readonly payment_id: string;
  readonly provider_reference: string;
  readonly operation_id: string;
  readonly started_order: number;
  readonly not_shown_paid_order: number | null;
  readonly is_taken_out: boolean;
}
const toFoundRecord = (
  row: FoundRecordRow,
): RecordedFoundRefund & { readonly isTakenOut: boolean } =>
  Object.freeze({
    refundId: row.refund_id,
    paymentId: row.payment_id,
    providerReference: row.provider_reference,
    operationId: row.operation_id,
    startedOrder: row.started_order,
    notShownPaidOrder: row.not_shown_paid_order,
    isTakenOut: row.is_taken_out,
  });

/** The captures whose charge a dispute's webhook named, of the same provider. */
const DISPUTE_OF_CAPTURE = `commerce.payment_captures c
  JOIN commerce.payments p ON p.id = c.payment_id
  JOIN commerce.provider_event_facts f ON f.disputed_reference = c.provider_reference
  JOIN commerce.provider_events e ON e.id = f.provider_event_id AND e.provider = p.provider`;
/**
 * The events a dispute of the payment `$1` can be reported by: those recorded for the payment, those
 * that name one of its charges, and those about a dispute recorded for it.
 */
const EVENTS_OF_PAYMENT = `SELECT e.id FROM commerce.provider_events e WHERE e.payment_id = $1
  UNION
  SELECT f.provider_event_id FROM ${DISPUTE_OF_CAPTURE} WHERE c.payment_id = $1
  UNION
  SELECT e.id FROM commerce.disputes d
    JOIN commerce.provider_events e ON e.provider = d.provider
     AND e.provider_object_reference = d.provider_reference
   WHERE d.payment_id = $1`;
/** The item a person has for the report: the recorder's, or the provider sweep's. */
const DISPUTE_ITEM = `LEFT JOIN commerce.provider_event_fact_sweeps s
    ON s.provider_event_id = f.provider_event_id
  LEFT JOIN commerce.reconciliation_items i
    ON i.id = COALESCE(s.reconciliation_item_id, f.reconciliation_item_id)`;
/** A report the provider declined is no dispute; one whose item a person closed is dealt with. */
const DISPUTE_NOT_DEALT_WITH = `f.subject = 'DISPUTE' AND f.outcome <> 'DECLINED'
  AND (i.id IS NULL OR i.status = 'OPEN')`;

interface SweepFactRow extends FactRow {
  readonly e_id: string;
  readonly e_provider: string;
  readonly e_provider_event_id: string;
  readonly e_event_kind: string;
  readonly e_provider_object_reference: string | null;
  readonly e_payment_id: string | null;
  readonly e_payout_id: string | null;
  readonly e_occurred_at: Date;
  readonly e_received_at: Date;
  readonly e_created_at: Date;
  readonly swept: boolean;
}

const toSweepFact = (row: SweepFactRow): SweepFact =>
  Object.freeze({
    event: toEvent({
      id: row.e_id,
      provider: row.e_provider,
      provider_event_id: row.e_provider_event_id,
      event_kind: row.e_event_kind,
      provider_object_reference: row.e_provider_object_reference,
      payment_id: row.e_payment_id,
      payout_id: row.e_payout_id,
      occurred_at: row.e_occurred_at,
      received_at: row.e_received_at,
      created_at: row.e_created_at,
    }),
    fact: toEventFact(row),
    swept: row.swept,
  });

const SETTLEMENTS: readonly unknown[] = Object.freeze(['SETTLED', 'NOT_OPEN', 'NONE']);
const RESTORED_ASKS: readonly unknown[] = Object.freeze(['RECORDED', 'HELD', 'NONE']);

function assertSweep(input: ProviderEventFactSweep, operation: string): void {
  assertThat(isRecord(input), operation, 'input', 'an object');
  assertThat(isUuid(input.providerEventId), operation, 'providerEventId', 'a lowercase uuid');
  const restored: unknown = input.restored;
  if (restored !== null) {
    assertThat(isRecord(restored), operation, 'restored', 'an object or null');
    assertThat(
      RESTORED_ASKS.includes(input.restored?.askKind),
      operation,
      'restored.askKind',
      'RECORDED, HELD or NONE',
    );
    assertThat(
      isOptionalUuid(input.restored?.operationId),
      operation,
      'restored.operationId',
      'a lowercase uuid or null',
    );
    assertThat(
      typeof input.restored?.needsConfirmation === 'boolean',
      operation,
      'restored.needsConfirmation',
      'a boolean',
    );
  }
  assertThat(
    input.settlement === null || SETTLEMENTS.includes(input.settlement),
    operation,
    'settlement',
    'SETTLED, NOT_OPEN, NONE or null',
  );
  assertThat(
    (FACT_SWEEP_OUTCOMES as readonly unknown[]).includes(input.outcome),
    operation,
    'outcome',
    'a sweep outcome',
  );
  assertThat(
    input.reason === null || (FACT_AWAITING_REASONS as readonly unknown[]).includes(input.reason),
    operation,
    'reason',
    'an awaiting reason or null',
  );
  assertThat(
    isOptionalUuid(input.reconciliationItemId),
    operation,
    'reconciliationItemId',
    'a lowercase uuid or null',
  );
  assertThat(isDate(input.sweptAt), operation, 'sweptAt', 'a valid Date');
}

const isLimit = (value: unknown): boolean =>
  Number.isSafeInteger(value) && (value as number) >= 1 && (value as number) <= 1000;

/**
 * Every report that says anything but "declined" about the refund asked under `$1`, applied or not,
 * joined or not; `$2` holds the provider objects its call named.
 */
const REPORTS_OF_REFUND = `FROM commerce.provider_event_facts f
             JOIN commerce.provider_events e ON e.id = f.provider_event_id
             LEFT JOIN commerce.provider_event_fact_sweeps s
               ON s.provider_event_id = f.provider_event_id
            WHERE f.subject = 'REFUND' AND f.outcome <> 'DECLINED'
              -- G-COM-005-37: two people took the record back that this report spoke of. A report about
              -- another refund at the provider still counts: that money may have gone out as well
              AND NOT EXISTS (SELECT 1 FROM commerce.refund_take_backs t
                                JOIN commerce.refunds tr ON tr.id = t.refund_id
                               WHERE t.operation_id = $1 AND ${eventOrderSql('f.stored_no', 'f.created_at')}
                                   < ${eventOrderSql('t.read_no', 't.read_at')}
                                 AND e.provider_object_reference = tr.provider_reference)
              AND (f.ask_operation_id = $1 OR f.echoed_operation_id = $1
                OR s.restored_operation_id = $1
                OR ((e.provider_object_reference = ANY($2::text[])
                    OR e.provider_object_reference IN (
                      SELECT named.provider_object_reference
                        FROM commerce.provider_event_facts other
                        JOIN commerce.provider_events named ON named.id = other.provider_event_id
                        LEFT JOIN commerce.provider_event_fact_sweeps swept
                          ON swept.provider_event_id = other.provider_event_id
                       WHERE other.subject = 'REFUND'
                         AND (other.ask_operation_id = $1 OR other.echoed_operation_id = $1
                           OR swept.restored_operation_id = $1)))
                  AND e.provider = (SELECT p.provider FROM commerce.provider_call_intents i
                                      JOIN commerce.payments p ON p.id = i.payment_id
                                     WHERE i.operation_id = $1)))`;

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

    async recordProviderEventFact(tx: Transaction, input) {
      const operation = 'recordProviderEventFact';
      assertTransaction(tx, operation);
      assertEventFact(input, operation);
      await insertOne(
        tx,
        operation,
        `INSERT INTO commerce.provider_event_facts
           (provider_event_id, subject, outcome, echoed_operation_id, ask_kind, ask_operation_id,
            needs_confirmation, disposition, reconciliation_item_id, recorded_at,
            ask_operation_echoed, dispute_stage, disputed_reference, named_request,
            payee_provider_reference_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) RETURNING provider_event_id`,
        [
          input.providerEventId,
          input.subject,
          input.outcome,
          input.echoedOperationId,
          input.ask.kind,
          input.ask.kind === 'RECORDED' ? input.ask.operationId : null,
          input.needsConfirmation,
          input.disposition,
          input.reconciliationItemId,
          input.recordedAt,
          input.ask.kind === 'RECORDED' ? (input.ask.echoed ?? null) : null,
          input.dispute?.stage ?? null,
          input.dispute?.disputedReference ?? null,
          input.namedRequest,
          input.payeeProviderReferenceId,
        ],
      );
      if (input.amount !== null) {
        await insertOne(
          tx,
          operation,
          `INSERT INTO commerce.provider_event_fact_amounts (provider_event_id, currency, amount_minor)
           VALUES ($1, $2, $3) RETURNING provider_event_id`,
          [input.providerEventId, input.amount.currency, input.amount.amountMinor.toString()],
        );
      }
      const row = (
        await tx.query<FactRow>(
          `SELECT ${FACT_COLUMNS} FROM ${FACT_FROM} WHERE f.provider_event_id = $1`,
          [input.providerEventId],
        )
      ).rows[0];
      if (row === undefined) throw new Error(`${operation}: the inserted row cannot be read`);
      return toEventFact(row);
    },

    async hasAppliedConfirmation(tx: Transaction, operationId) {
      const operation = 'hasAppliedConfirmation';
      assertTransaction(tx, operation);
      assertThat(isUuid(operationId), operation, 'operationId', 'a lowercase uuid');
      const rows = await tx.query(
        `SELECT 1 FROM commerce.provider_event_facts f
           LEFT JOIN commerce.provider_event_fact_sweeps s
             ON s.provider_event_id = f.provider_event_id
          WHERE f.outcome = 'CONFIRMED'
            AND ((f.ask_operation_id = $1 AND f.disposition = 'APPLIED')
              OR (s.restored_operation_id = $1 AND s.outcome = 'APPLIED')) LIMIT 1`,
        [operationId],
      );
      return rows.rows.length > 0;
    },

    async hasReportedRefund(tx: Transaction, input) {
      const operation = 'hasReportedRefund';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isUuid(input.operationId), operation, 'operationId', 'a lowercase uuid');
      assertThat(
        input.references.every(isProviderReference),
        operation,
        'references',
        'opaque provider references',
      );
      const { rows } = await tx.query<{ found: boolean } & QueryRow>(
        `SELECT EXISTS (
           SELECT 1 ${REPORTS_OF_REFUND}
              AND NOT coalesce(e.provider_object_reference = ANY($3::text[]), false)
         ) AS found`,
        [input.operationId, [...input.references], [...(input.except ?? [])]],
      );
      return rows[0]?.found === true;
    },

    async itemsAboutOtherRefunds(tx: Transaction, input) {
      const operation = 'itemsAboutOtherRefunds';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isUuid(input.operationId), operation, 'operationId', 'a lowercase uuid');
      assertThat(
        isProviderReference(input.providerReference),
        operation,
        'providerReference',
        'an opaque provider reference',
      );
      const { rows } = await tx.query<{ item_id: string | null } & QueryRow>(
        `SELECT DISTINCT coalesce(s.reconciliation_item_id, f.reconciliation_item_id) AS item_id
           ${REPORTS_OF_REFUND}
              AND e.provider_object_reference <> $3`,
        [input.operationId, [input.providerReference], input.providerReference],
      );
      return new Set(rows.flatMap((row) => (row.item_id === null ? [] : [row.item_id])));
    },

    async refundsSetAside(tx: Transaction, operationId) {
      const operation = 'refundsSetAside';
      assertTransaction(tx, operation);
      assertThat(isUuid(operationId), operation, 'operationId', 'a lowercase uuid');
      const { rows } = await tx.query<{ provider_reference: string } & QueryRow>(
        `SELECT r.provider_reference
           FROM commerce.not_taken_confirmations c
           JOIN commerce.provider_call_intents i ON i.operation_id = c.operation_id
           JOIN commerce.refunds r ON r.payment_id = i.payment_id AND r.id <> i.refund_id
          WHERE c.operation_id = $1 AND r.provider_reference IS NOT NULL
            AND (r.status = 'COMPLETED' OR EXISTS (
              SELECT 1 FROM commerce.found_refund_take_backs t WHERE t.refund_id = r.id))`,
        [operationId],
      );
      return Object.freeze(rows.map((row) => row.provider_reference));
    },

    async latestRefundDecline(tx: Transaction, input) {
      const operation = 'latestRefundDecline';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isProvider(input.provider), operation, 'provider', 'a provider key');
      assertThat(
        isProviderReference(input.providerReference),
        operation,
        'providerReference',
        'an opaque provider reference',
      );
      const { rows } = await tx.query<{ last: number | null } & QueryRow>(
        `SELECT max(${eventOrderSql('f.stored_no', 'f.created_at')}) AS last
           FROM commerce.provider_event_facts f
           JOIN commerce.provider_events e ON e.id = f.provider_event_id
          WHERE f.subject = 'REFUND' AND f.outcome = 'DECLINED'
            AND e.provider = $1 AND e.provider_object_reference = $2`,
        [input.provider, input.providerReference],
      );
      return rows[0]?.last ?? null;
    },

    async refundReportStanding(tx: Transaction, input) {
      const operation = 'refundReportStanding';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isUuid(input.operationId), operation, 'operationId', 'a lowercase uuid');
      assertThat(
        input.references.every(isProviderReference),
        operation,
        'references',
        'opaque provider references',
      );
      const { rows } = await tx.query<
        {
          unsettled: boolean | null;
          settled_at: Date | null;
          settled_order: number | null;
        } & QueryRow
      >(
        `SELECT bool_or(item.status IS DISTINCT FROM 'RESOLVED') AS unsettled,
                max(item.updated_at) FILTER (WHERE item.status = 'RESOLVED') AS settled_at,
                max(${eventOrderSql('item.closed_no', 'item.updated_at')})
                  FILTER (WHERE item.status = 'RESOLVED') AS settled_order
           FROM (SELECT coalesce(s.reconciliation_item_id, f.reconciliation_item_id) AS item_id
                   ${REPORTS_OF_REFUND}
                    AND f.disposition NOT IN ('APPLIED', 'ALREADY_APPLIED')
                    AND (s.outcome IS NULL OR s.outcome NOT IN ('APPLIED', 'ALREADY_APPLIED'))
                ) report
           LEFT JOIN commerce.reconciliation_items item ON item.id = report.item_id`,
        [input.operationId, [...input.references]],
      );
      return Object.freeze({
        unsettled: rows[0]?.unsettled === true,
        settledAt: rows[0]?.settled_at ?? null,
        settledOrder: rows[0]?.settled_order ?? null,
      });
    },

    async reportedDeclineReferences(tx: Transaction, operationId) {
      const operation = 'reportedDeclineReferences';
      assertTransaction(tx, operation);
      assertThat(isUuid(operationId), operation, 'operationId', 'a lowercase uuid');
      const { rows } = await tx.query<{ readonly reference: string | null } & QueryRow>(
        `SELECT DISTINCT e.provider_object_reference AS reference
           FROM commerce.provider_event_facts f
           JOIN commerce.provider_events e ON e.id = f.provider_event_id
           LEFT JOIN commerce.provider_event_fact_sweeps s
             ON s.provider_event_id = f.provider_event_id
          WHERE f.outcome = 'DECLINED'
            AND (f.ask_operation_id = $1 OR s.restored_operation_id = $1)`,
        [operationId],
      );
      return Object.freeze(rows.map((row) => row.reference));
    },

    async hasReportedCharge(tx: Transaction, input) {
      const operation = 'hasReportedCharge';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isUuid(input.paymentId), operation, 'paymentId', 'a lowercase uuid');
      assertThat(isProvider(input.provider), operation, 'provider', 'a provider key');
      assertThat(input.operationIds.every(isUuid), operation, 'operationIds', 'lowercase uuids');
      assertThat(
        input.holdReferences.every(isProviderReference),
        operation,
        'holdReferences',
        'opaque provider references',
      );
      assertThat(
        input.otherHolds.every(isProviderReference),
        operation,
        'otherHolds',
        'opaque provider references',
      );
      assertThat(
        input.since === null || isOrder(input.since),
        operation,
        'since',
        'an order or null',
      );
      const { rows } = await tx.query<{ found: boolean } & QueryRow>(
        `SELECT EXISTS (
           SELECT 1 FROM commerce.provider_event_facts f
             JOIN commerce.provider_events e ON e.id = f.provider_event_id
            WHERE f.subject = 'CAPTURE' AND f.outcome <> 'DECLINED'
              AND (e.provider = $3 AND e.provider_object_reference = ANY($6::text[])) IS NOT TRUE
              AND ($5::float8 IS NULL OR ${eventOrderSql('f.stored_no', 'f.created_at')} >= $5)
              AND (e.payment_id = $1
                OR f.ask_operation_id = ANY($2::uuid[])
                OR f.echoed_operation_id = ANY($2::uuid[])
                OR (e.provider = $3 AND e.provider_object_reference = ANY($4::text[])))
         ) AS found`,
        [
          input.paymentId,
          [...input.operationIds],
          input.provider,
          [...input.holdReferences],
          input.since,
          [...input.otherHolds],
        ],
      );
      return rows[0]?.found === true;
    },

    async isDisputedCharge(tx: Transaction, input) {
      const operation = 'isDisputedCharge';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isProvider(input.provider), operation, 'provider', 'a provider key');
      assertThat(
        input.references.every(isProviderReference),
        operation,
        'references',
        'opaque provider references',
      );
      const { rows } = await tx.query<{ found: boolean } & QueryRow>(
        `SELECT EXISTS (
           SELECT 1 FROM commerce.provider_event_facts f
             JOIN commerce.provider_events e ON e.id = f.provider_event_id
            WHERE f.subject = 'DISPUTE' AND f.outcome <> 'DECLINED'
              AND e.provider = $1 AND f.disputed_reference = ANY($2::text[])
         ) AS found`,
        [input.provider, [...input.references]],
      );
      return rows[0]?.found === true;
    },

    async hasReportOfCall(tx: Transaction, operationId, since) {
      const operation = 'hasReportOfCall';
      assertTransaction(tx, operation);
      assertThat(isUuid(operationId), operation, 'operationId', 'a lowercase uuid');
      assertThat(since === undefined || isOrder(since), operation, 'since', 'an order');
      const rows = await tx.query(
        `SELECT 1 FROM commerce.provider_event_facts f
          WHERE (f.ask_operation_id = $1 OR f.echoed_operation_id = $1)
            AND ($2::float8 IS NULL OR ${eventOrderSql('f.stored_no', 'f.created_at')} >= $2) LIMIT 1`,
        [operationId, since ?? null],
      );
      return rows.rows.length > 0;
    },

    async loadProviderEventFact(tx: Transaction, providerEventId) {
      const operation = 'loadProviderEventFact';
      assertTransaction(tx, operation);
      assertThat(isUuid(providerEventId), operation, 'providerEventId', 'a lowercase uuid');
      const row = (
        await tx.query<FactRow>(
          `SELECT ${FACT_COLUMNS} FROM ${FACT_FROM} WHERE f.provider_event_id = $1`,
          [providerEventId],
        )
      ).rows[0];
      return row === undefined ? undefined : toEventFact(row);
    },

    async listSweepFacts(tx: Transaction, input) {
      const operation = 'listSweepFacts';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isDate(input.recordedBefore), operation, 'recordedBefore', 'a valid Date');
      assertThat(isLimit(input.limit), operation, 'limit', 'an integer from 1 to 1000');
      // P3-D4, P2-D9: a held fact at once (it should join within one run), any other kept fact once
      // the margin passed; oldest provider time first (provider_event_facts_open_idx narrows HELD
      // and KEPT; the recorder's other dispositions need only the settlement checked again).
      // G-COM-005-2: a kept dispute that names its charge waits, unlisted, until a capture holds it
      const { rows } = await tx.query<SweepFactRow>(
        `${SWEEP_FACT_SELECT}
          WHERE s.provider_event_id IS NULL
            AND CASE WHEN ${NAMES_A_CHARGE} THEN ${CAPTURE_RECORDED}
                     ELSE f.disposition = 'HELD' OR f.recorded_at < $1 END
          ORDER BY e.occurred_at, e.id
          LIMIT $2`,
        [input.recordedBefore, input.limit],
      );
      return Object.freeze(rows.map(toSweepFact));
    },

    async listRequestReports(tx: Transaction, input) {
      const operation = 'listRequestReports';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isProvider(input.provider), operation, 'provider', 'a provider key');
      assertThat(input.operationIds.every(isUuid), operation, 'operationIds', 'lowercase uuids');
      assertThat(
        input.providerReference === null || isProviderReference(input.providerReference),
        operation,
        'providerReference',
        'an opaque provider reference or null',
      );
      const { rows } = await tx.query<
        FactRow & {
          readonly report_reference: string | null;
          readonly stored_at: Date;
          readonly stored_order: number;
        }
      >(
        `SELECT ${FACT_COLUMNS}, e.provider_object_reference AS report_reference,
                f.created_at AS stored_at, ${eventOrderSql('f.stored_no', 'f.created_at')} AS stored_order
           FROM ${FACT_FROM}
           JOIN commerce.provider_events e ON e.id = f.provider_event_id
          WHERE e.provider = $1 AND f.subject = $4
            AND (f.ask_operation_id = ANY($2::uuid[]) OR f.echoed_operation_id = ANY($2::uuid[])
              OR e.provider_object_reference = $3)
          ORDER BY stored_order, f.provider_event_id`,
        [input.provider, [...input.operationIds], input.providerReference, input.subject],
      );
      return Object.freeze(
        rows.map((row) => {
          const { outcome, amount } = toEventFact(row);
          return Object.freeze({
            outcome,
            amount,
            providerReference: row.report_reference,
            storedAt: row.stored_at,
            storedOrder: row.stored_order,
          });
        }),
      );
    },

    async listUnappliedPayoutReports(tx: Transaction, input) {
      const operation = 'listUnappliedPayoutReports';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isProvider(input.provider), operation, 'provider', 'a provider key');
      assertThat(isUuid(input.operationId), operation, 'operationId', 'a lowercase uuid');
      assertThat(
        isProviderReference(input.providerReference),
        operation,
        'providerReference',
        'an opaque provider reference',
      );
      const { rows } = await tx.query<FactRow>(
        `SELECT ${FACT_COLUMNS} FROM ${FACT_FROM}
           JOIN commerce.provider_events e ON e.id = f.provider_event_id
           LEFT JOIN commerce.provider_event_fact_sweeps s
             ON s.provider_event_id = f.provider_event_id
          WHERE e.provider = $1 AND f.subject IN ('PAYOUT_RELEASE', 'PAYOUT_PAID')
            AND (f.ask_operation_id = $2 OR e.provider_object_reference = $3)
            AND f.disposition NOT IN ('APPLIED', 'ALREADY_APPLIED')
            AND (s.outcome IS NULL OR s.outcome NOT IN ('APPLIED', 'ALREADY_APPLIED'))
          ORDER BY f.recorded_at, f.provider_event_id`,
        [input.provider, input.operationId, input.providerReference],
      );
      return Object.freeze(rows.map(toEventFact));
    },

    async payoutReportsOfCall(tx: Transaction, input) {
      const operation = 'payoutReportsOfCall';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isProvider(input.provider), operation, 'provider', 'a provider key');
      assertThat(isUuid(input.operationId), operation, 'operationId', 'a lowercase uuid');
      assertThat(Array.isArray(input.providerReferences), operation, 'references', 'an array');
      /** About a payout that another report of this call, found by `condition`, named. */
      const sameReferenceAs = (condition: string): string =>
        `e.provider_object_reference IN (
           SELECT known.provider_object_reference
             FROM commerce.provider_event_facts other
             JOIN commerce.provider_events known ON known.id = other.provider_event_id
            WHERE known.provider = $1 AND other.subject IN ('PAYOUT_RELEASE', 'PAYOUT_PAID')
              AND ${condition})`;
      const held = `(f.ask_operation_id = $2 OR f.echoed_operation_id = $2
        OR e.provider_object_reference = ANY ($3::text[])
        OR ${sameReferenceAs('(other.ask_operation_id = $2 OR other.echoed_operation_id = $2)')})`;
      const { rows } = await tx.query<
        {
          readonly reference: string | null;
          readonly outcome: string;
          readonly held: boolean;
          readonly names_two: boolean;
          readonly stored_order: number;
        } & QueryRow
      >(
        // a plain SELECT: the check in the claim of a send runs nothing else
        `SELECT e.provider_object_reference AS reference, f.outcome, (${held}) IS TRUE AS held,
                ${NAMES_TWO('f')} AS names_two,
                ${eventOrderSql('f.stored_no', 'f.created_at')} AS stored_order
           FROM commerce.provider_event_facts f
           JOIN commerce.provider_events e ON e.id = f.provider_event_id
          WHERE e.provider = $1 AND f.subject IN ('PAYOUT_RELEASE', 'PAYOUT_PAID')
            AND (${held} OR f.named_request = $2::uuid::text
              OR ${sameReferenceAs('other.named_request = $2::uuid::text')})
         UNION ALL
         -- one that only the provider's whole list showed (FIX-COM-005 box 4): named in the payout's own data
         SELECT l.provider_reference, l.shown, false, false, ${FOUND_ORDER}
           FROM commerce.found_payouts l
           JOIN commerce.reconciliation_items i ON i.id = l.reconciliation_item_id
          WHERE l.provider = $1 AND l.operation_id = $2::uuid`,
        [input.provider, input.operationId, input.providerReferences],
      );
      return Object.freeze(
        rows.map((row) =>
          Object.freeze({
            providerReference: row.reference,
            declined: row.outcome === 'DECLINED',
            namedOnly: !row.held,
            namesTwo: row.names_two,
            storedOrder: row.stored_order,
          }),
        ),
      );
    },

    async listPayoutRequestReports(tx: Transaction, payoutId, named) {
      const operation = 'listPayoutRequestReports';
      assertTransaction(tx, operation);
      assertThat(isUuid(payoutId), operation, 'payoutId', 'a lowercase uuid');
      const { rows } = await tx.query<
        {
          readonly operation_id: string | null;
          readonly reference: string | null;
          readonly subject: PayoutRequestReport['subject'];
          readonly outcome: PayoutRequestReport['outcome'];
          readonly names_two: boolean;
        } & QueryRow
      >(
        // a plain SELECT: the check in the claim of a send runs nothing else
        `SELECT known.operation_id, known.reference, known.subject, known.outcome, known.names_two FROM (
         SELECT COALESCE(r.operation_id, n.operation_id) AS operation_id,
                e.provider_object_reference AS reference, f.subject, f.outcome, ${NAMES_TWO('f')} AS names_two,
                e.occurred_at, f.created_at, f.provider_event_id AS id
           FROM commerce.provider_event_facts f
           JOIN commerce.provider_events e ON e.id = f.provider_event_id
           LEFT JOIN commerce.payout_release_intents r
             ON r.payout_id = $1 AND ${NAMES_REQUEST('f', 'r')}
           LEFT JOIN (
             SELECT i.operation_id, i.provider, k.reference
               FROM unnest($2::uuid[], $3::text[]) AS k (operation_id, reference)
               JOIN commerce.payout_release_intents i
                 ON i.payout_id = $1 AND i.operation_id = k.operation_id
             UNION
             SELECT i.operation_id, i.provider, oe.provider_object_reference
               FROM commerce.payout_release_intents i
               JOIN commerce.provider_event_facts o
                 ON ${NAMES_REQUEST('o', 'i')}
               JOIN commerce.provider_events oe
                 ON oe.id = o.provider_event_id AND oe.provider = i.provider
              WHERE i.payout_id = $1 AND o.subject IN ('PAYOUT_RELEASE', 'PAYOUT_PAID')
           ) n ON r.operation_id IS NULL
             AND n.provider = e.provider AND n.reference = e.provider_object_reference
          WHERE f.subject IN ('PAYOUT_RELEASE', 'PAYOUT_PAID')
            AND (e.payout_id = $1 OR r.operation_id IS NOT NULL OR n.operation_id IS NOT NULL)
         UNION ALL
         -- one that only the provider's whole list showed (FIX-COM-005 box 4), by when it was made:
         -- as the provider's own reports of one that was made and of one that was paid
         SELECT l.operation_id, l.provider_reference,
                CASE l.shown WHEN 'SUCCEEDED' THEN 'PAYOUT_PAID' ELSE 'PAYOUT_RELEASE' END,
                'CONFIRMED', false, l.provider_occurred_at, l.created_at, l.id
           FROM commerce.found_payouts l
           JOIN commerce.payout_release_intents i ON i.operation_id = l.operation_id
          WHERE i.payout_id = $1) known
          ORDER BY known.occurred_at, known.created_at, known.id`,
        [payoutId, named.map((n) => n.operationId), named.map((n) => n.providerReference)],
      );
      return Object.freeze(
        rows.map((row) =>
          Object.freeze({
            operationId: row.operation_id,
            providerReference: row.reference,
            subject: row.subject,
            outcome: row.outcome,
            namesTwo: row.names_two,
          }),
        ),
      );
    },

    async findHoldRequestOfReference(tx: Transaction, input) {
      const operation = 'findHoldRequestOfReference';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isProvider(input.provider), operation, 'provider', 'a provider key');
      const { rows } = await tx.query<{ readonly operation_id: string } & QueryRow>(
        `SELECT known.operation_id FROM (
           SELECT i.operation_id, f.created_at, f.provider_event_id AS id
             FROM commerce.provider_events e
             JOIN commerce.provider_event_facts f ON f.provider_event_id = e.id
             JOIN commerce.provider_call_intents i
               ON i.operation_id IN (f.ask_operation_id, f.echoed_operation_id)
            WHERE e.provider = $1 AND e.provider_object_reference = $2
              AND f.subject IN ('AUTHORIZATION', 'AUTHORIZATION_REPLACEMENT')
              AND i.provider_operation IN ('authorize', 'replaceAuthorization')
           UNION ALL
           -- only the homeowner's list ever named it (G-COM-005-15)
           SELECT r.operation_id, r.created_at, r.id
             FROM commerce.not_taken_read_holds h
             JOIN commerce.not_taken_reads r ON r.id = h.read_id
             JOIN commerce.payments p ON p.id = r.payment_id
            WHERE p.provider = $1 AND h.provider_reference = $2
         ) known ORDER BY known.created_at, known.id LIMIT 1`,
        [input.provider, input.providerReference],
      );
      return rows[0]?.operation_id;
    },

    async hasUnplacedRefundReport(tx: Transaction, provider) {
      const operation = 'hasUnplacedRefundReport';
      assertTransaction(tx, operation);
      assertThat(isProvider(provider), operation, 'provider', 'a provider key');
      const { rows } = await tx.query<{ found: boolean } & QueryRow>(
        `SELECT EXISTS (
           SELECT 1 FROM commerce.provider_event_facts f
             JOIN commerce.provider_events e ON e.id = f.provider_event_id
             LEFT JOIN commerce.provider_event_fact_sweeps s
               ON s.provider_event_id = f.provider_event_id
             LEFT JOIN commerce.reconciliation_items item
               ON item.id = coalesce(s.reconciliation_item_id, f.reconciliation_item_id)
            WHERE e.provider = $1 AND ${UNPLACED_REFUND_REPORT}
              AND item.status IS DISTINCT FROM 'RESOLVED'
         ) AS found`,
        [provider],
      );
      return rows[0]?.found === true;
    },

    async latestUnplacedRefundReport(tx: Transaction, provider) {
      const operation = 'latestUnplacedRefundReport';
      assertTransaction(tx, operation);
      assertThat(isProvider(provider), operation, 'provider', 'a provider key');
      const { rows } = await tx.query<{ readonly last: number | null } & QueryRow>(
        `SELECT max(${eventOrderSql('f.stored_no', 'f.created_at')}) AS last
           FROM commerce.provider_event_facts f
           JOIN commerce.provider_events e ON e.id = f.provider_event_id
           LEFT JOIN commerce.provider_event_fact_sweeps s
             ON s.provider_event_id = f.provider_event_id
          WHERE e.provider = $1 AND ${UNPLACED_REFUND_REPORT}`,
        [provider],
      );
      return rows[0]?.last ?? null;
    },

    async hasUnplacedHoldReport(tx: Transaction, input) {
      const operation = 'hasUnplacedHoldReport';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isProvider(input.provider), operation, 'provider', 'a provider key');
      assertThat(isOrder(input.since), operation, 'since', 'an order');
      assertThat(
        input.except.every(isProviderReference),
        operation,
        'except',
        'opaque provider references',
      );
      const { rows } = await tx.query<{ found: boolean } & QueryRow>(
        `SELECT EXISTS (
           SELECT 1 FROM commerce.provider_event_facts f
             JOIN commerce.provider_events e ON e.id = f.provider_event_id
             LEFT JOIN commerce.provider_event_fact_sweeps s
               ON s.provider_event_id = f.provider_event_id
            WHERE e.provider = $1 AND ${eventOrderSql('f.stored_no', 'f.created_at')} >= $2
              AND ${UNPLACED_HOLD_REPORT}
              AND (e.provider_object_reference = ANY($3::text[])) IS NOT TRUE
         ) AS found`,
        [input.provider, input.since, [...input.except]],
      );
      return rows[0]?.found === true;
    },

    async recordRefundCheck(tx: Transaction, input) {
      const operation = 'recordRefundCheck';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      for (const field of ['paymentId', 'operationId', 'readByUserId'] as const) {
        assertThat(isUuid(input[field]), operation, field, 'a lowercase uuid');
      }
      assertThat(
        input.providerReadId === null || isUuid(input.providerReadId),
        operation,
        'providerReadId',
        'a lowercase uuid or null',
      );
      assertThat(typeof input.clear === 'boolean', operation, 'clear', 'true or false');
      assertThat(
        ['AS_RECORDED', 'DIFFERENT', 'NOT_WHOLE'].includes(input.refundsShown),
        operation,
        'refundsShown',
        'a known result',
      );
      assertThat(isDate(input.startedAt), operation, 'startedAt', 'a valid Date');
      assertThat(isCounted(input.startedOrder), operation, 'startedOrder', 'a counted order');
      const check = await insertOne<{ readonly id: string } & QueryRow>(
        tx,
        operation,
        `INSERT INTO commerce.refund_checks
           (provider_read_id, payment_id, operation_id, read_by_user_id, clear, refunds_shown,
            started_at, started_no)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
        [
          input.providerReadId,
          input.paymentId,
          input.operationId,
          input.readByUserId,
          input.clear,
          input.refundsShown,
          input.startedAt,
          input.startedOrder,
        ],
      );
      for (const { providerReference, amount } of input.found) {
        await insertOne(
          tx,
          operation,
          `INSERT INTO commerce.found_refunds
             (id, refund_check_id, payment_id, read_by_user_id, provider_reference, currency,
              amount_minor)
           VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
          [
            randomUUID(),
            check.id,
            input.paymentId,
            input.readByUserId,
            providerReference,
            amount.currency,
            amount.amountMinor,
          ],
        );
      }
      for (const { refundId, shown } of input.notShownPaid) {
        assertThat(isUuid(refundId), operation, 'notShownPaid', 'refunds by a lowercase uuid');
        await insertOne(
          tx,
          operation,
          `INSERT INTO commerce.found_refund_looks
             (refund_check_id, payment_id, read_by_user_id, refund_id, shown)
           VALUES ($1, $2, $3, $4, $5) RETURNING refund_id`,
          [check.id, input.paymentId, input.readByUserId, refundId, shown],
        );
      }
      for (const refundId of input.paidOnceMore) {
        assertThat(isUuid(refundId), operation, 'paidOnceMore', 'refunds by a lowercase uuid');
        await insertOne(
          tx,
          operation,
          `INSERT INTO commerce.found_refund_looks
             (refund_check_id, payment_id, read_by_user_id, refund_id, shown)
           VALUES ($1, $2, $3, $4, 'NOT_FAILED') RETURNING refund_id`,
          [check.id, input.paymentId, input.readByUserId, refundId],
        );
      }
      if (input.platformFee === null) return;
      const { taken, returned } = input.platformFee;
      await insertOne(
        tx,
        operation,
        `INSERT INTO commerce.refund_fee_readings
           (refund_check_id, currency, taken_minor, returned_minor)
         VALUES ($1, $2, $3, $4) RETURNING refund_check_id`,
        [check.id, taken.currency, taken.amountMinor, returned.amountMinor],
      );
    },

    async latestPlatformFee(tx: Transaction, paymentId) {
      const operation = 'latestPlatformFee';
      assertTransaction(tx, operation);
      assertThat(isUuid(paymentId), operation, 'paymentId', 'a lowercase uuid');
      const { rows } = await tx.query<
        {
          readonly taken: string;
          readonly returned: string;
          readonly currency: string;
          readonly started_at: Date;
        } & QueryRow
      >(
        `SELECT f.taken_minor::text AS taken, f.returned_minor::text AS returned, f.currency,
                c.started_at
           FROM commerce.refund_fee_readings f
           JOIN commerce.refund_checks c ON c.id = f.refund_check_id
          WHERE c.payment_id = $1
          ORDER BY ${checkPlaceSql('c')} DESC, c.id DESC LIMIT 1`,
        [paymentId],
      );
      const [row] = rows;
      return row === undefined
        ? undefined
        : Object.freeze({
            taken: amountOf(row.taken, row.currency),
            returned: amountOf(row.returned, row.currency),
            readAt: row.started_at,
          });
    },

    async listFoundRefunds(tx: Transaction, paymentId) {
      const operation = 'listFoundRefunds';
      assertTransaction(tx, operation);
      assertThat(isUuid(paymentId), operation, 'paymentId', 'a lowercase uuid');
      // the look at the provider that began last; one that proved nothing says nothing against an earlier one
      const { rows } = await tx.query<
        {
          readonly id: string;
          readonly operation_id: string;
          readonly provider_reference: string;
          readonly currency: string;
          readonly amount_minor: string;
          readonly read_by_user_id: string;
          readonly started_at: Date;
          readonly started_order: number;
        } & QueryRow
      >(
        `SELECT f.id, c.operation_id, f.provider_reference, f.currency,
                f.amount_minor::text AS amount_minor, f.read_by_user_id, c.started_at,
                ${eventOrderSql('c.started_no', 'c.started_at')} AS started_order
           FROM commerce.found_refunds f
           JOIN commerce.refund_checks c ON c.id = f.refund_check_id
          WHERE NOT ${isStartUnknownSql('c')} AND c.id = (
              SELECT last.id FROM commerce.refund_checks last
               WHERE last.payment_id = $1 AND last.refunds_shown <> 'NOT_WHOLE'
               ORDER BY ${checkPlaceSql('last')} DESC, last.id DESC LIMIT 1)
            AND NOT EXISTS (
              SELECT 1 FROM commerce.refunds r
               WHERE r.payment_id = f.payment_id AND r.provider_reference = f.provider_reference)
          ORDER BY f.provider_reference`,
        [paymentId],
      );
      return Object.freeze(
        rows.map((row) =>
          Object.freeze({
            id: row.id,
            operationId: row.operation_id,
            providerReference: row.provider_reference,
            amount: amountOf(row.amount_minor, row.currency),
            readByUserId: row.read_by_user_id,
            startedAt: row.started_at,
            startedOrder: row.started_order,
          }),
        ),
      );
    },

    async listFailedFoundLooks(tx: Transaction, paymentId) {
      const operation = 'listFailedFoundLooks';
      assertTransaction(tx, operation);
      assertThat(isUuid(paymentId), operation, 'paymentId', 'a lowercase uuid');
      // any newer check counts, also one that proved nothing: whoever confirms has seen the last word
      const { rows } = await tx.query<
        {
          readonly id: string;
          readonly refund_id: string;
          readonly operation_id: string;
          readonly provider_reference: string;
          readonly read_by_user_id: string;
          readonly recorded_by_user_id: string;
          readonly started_at: Date;
          readonly started_order: number;
        } & QueryRow
      >(
        `SELECT l.id, l.refund_id, c.operation_id, r.provider_reference, l.read_by_user_id,
                r.confirmed_by_user_id AS recorded_by_user_id,
                c.started_at, ${eventOrderSql('c.started_no', 'c.started_at')} AS started_order
           FROM commerce.found_refund_looks l
           JOIN commerce.refund_checks c ON c.id = l.refund_check_id
           JOIN commerce.found_refund_records r ON r.refund_id = l.refund_id
          WHERE l.shown = 'FAILED' AND NOT ${isStartUnknownSql('c')}
            AND c.id = (
              SELECT last.id FROM commerce.refund_checks last WHERE last.payment_id = $1
               ORDER BY ${checkPlaceSql('last')} DESC, last.id DESC LIMIT 1)
            AND NOT EXISTS (
              SELECT 1 FROM commerce.found_refund_take_backs t WHERE t.refund_id = l.refund_id)
          ORDER BY r.recorded_at, l.refund_id`,
        [paymentId],
      );
      return Object.freeze(
        rows.map((row) =>
          Object.freeze({
            id: row.id,
            refundId: row.refund_id,
            operationId: row.operation_id,
            providerReference: row.provider_reference,
            readByUserId: row.read_by_user_id,
            recordedByUserId: row.recorded_by_user_id,
            startedAt: row.started_at,
            startedOrder: row.started_order,
          }),
        ),
      );
    },

    async isFoundRefundShownFailed(tx: Transaction, paymentId) {
      const operation = 'isFoundRefundShownFailed';
      assertTransaction(tx, operation);
      assertThat(isUuid(paymentId), operation, 'paymentId', 'a lowercase uuid');
      // the same list as in `listFoundRefunds`, which offers nothing when it is not known when that one began
      const { rows } = await tx.query(
        `SELECT 1 FROM commerce.found_refund_looks l
          WHERE l.shown = 'FAILED'
            AND l.refund_check_id = (
              SELECT last.id FROM commerce.refund_checks last
               WHERE last.payment_id = $1 AND last.refunds_shown <> 'NOT_WHOLE'
               ORDER BY ${checkPlaceSql('last')} DESC, last.id DESC LIMIT 1)
            AND NOT EXISTS (
              SELECT 1 FROM commerce.found_refund_take_backs t WHERE t.refund_id = l.refund_id)
          LIMIT 1`,
        [paymentId],
      );
      return rows.length > 0;
    },

    async listPaidOnceMore(tx: Transaction, paymentId) {
      const operation = 'listPaidOnceMore';
      assertTransaction(tx, operation);
      assertThat(isUuid(paymentId), operation, 'paymentId', 'a lowercase uuid');
      const { rows } = await tx.query<
        {
          readonly refund_id: string;
          readonly provider_reference: string;
          readonly operation_id: string;
        } & QueryRow
      >(
        `SELECT r.refund_id, r.provider_reference, c.operation_id
           FROM commerce.found_refund_records r
           JOIN commerce.found_refunds found ON found.id = r.found_refund_id
           JOIN commerce.refund_checks c ON c.id = found.refund_check_id
           JOIN commerce.found_refund_take_backs t ON t.refund_id = r.refund_id
          CROSS JOIN LATERAL (SELECT greatest(
              (SELECT max(${eventOrderSql('f.stored_no', 'f.created_at')})
                 FROM commerce.provider_event_facts f
                 JOIN commerce.provider_events e ON e.id = f.provider_event_id
                WHERE e.provider = r.provider AND e.provider_object_reference = r.provider_reference
                  AND f.subject = 'REFUND' AND f.outcome <> 'DECLINED'),
              (SELECT max(${eventOrderSql('k.kept_no', 'k.created_at')})
                 FROM commerce.found_refund_looks l
                 JOIN commerce.refund_checks k ON k.id = l.refund_check_id
                WHERE l.refund_id = r.refund_id AND l.shown = 'NOT_FAILED')) AS place) paid
          WHERE r.payment_id = $1 AND paid.place IS NOT NULL
            AND NOT EXISTS (
              SELECT 1 FROM commerce.refund_checks since
               WHERE since.payment_id = r.payment_id AND since.refunds_shown <> 'NOT_WHOLE'
                 AND NOT ${isStartUnknownSql('since')}
                 AND ${eventOrderSql('since.started_no', 'since.started_at')} > paid.place)
          ORDER BY r.recorded_at, r.refund_id`,
        [paymentId],
      );
      return Object.freeze(
        rows.map((row) =>
          Object.freeze({
            refundId: row.refund_id,
            providerReference: row.provider_reference,
            operationId: row.operation_id,
          }),
        ),
      );
    },

    async listFoundRefundRecords(tx: Transaction, paymentId) {
      const operation = 'listFoundRefundRecords';
      assertTransaction(tx, operation);
      assertThat(isUuid(paymentId), operation, 'paymentId', 'a lowercase uuid');
      const { rows } = await tx.query<FoundRecordRow>(
        `${FOUND_RECORDS} WHERE r.payment_id = $1 ORDER BY r.recorded_at, r.refund_id`,
        [paymentId],
      );
      return Object.freeze(rows.map(toFoundRecord).filter((one) => !one.isTakenOut));
    },

    async findFoundRefundOfReference(tx: Transaction, input) {
      const operation = 'findFoundRefundOfReference';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isProvider(input.provider), operation, 'provider', 'a provider key');
      const { rows } = await tx.query<FoundRecordRow>(
        `${FOUND_RECORDS} WHERE r.provider = $1 AND r.provider_reference = $2`,
        [input.provider, input.providerReference],
      );
      return rows[0] === undefined ? undefined : toFoundRecord(rows[0]);
    },

    async isProviderRefundKnown(tx: Transaction, input) {
      const operation = 'isProviderRefundKnown';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isProvider(input.provider), operation, 'provider', 'a provider key');
      const { rows } = await tx.query(
        `SELECT 1 FROM commerce.refunds r JOIN commerce.payments p ON p.id = r.payment_id
          WHERE p.provider = $1 AND r.provider_reference = $2 LIMIT 1`,
        [input.provider, input.providerReference],
      );
      return rows.length > 0;
    },

    async isRefundReported(tx: Transaction, as, input) {
      const operation = 'isRefundReported';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isProvider(input.provider), operation, 'provider', 'a provider key');
      assertThat(isOrder(input.since), operation, 'since', 'an order');
      const { rows } = await tx.query(
        `SELECT 1 FROM commerce.provider_event_facts f
           JOIN commerce.provider_events e ON e.id = f.provider_event_id
          WHERE e.provider = $1 AND e.provider_object_reference = $2 AND f.subject = 'REFUND'
            AND (f.outcome = 'DECLINED') = $4
            AND ${eventOrderSql('f.stored_no', 'f.created_at')} >= $3 LIMIT 1`,
        [input.provider, input.providerReference, input.since, as === 'FAILED'],
      );
      return rows.length > 0;
    },

    async loadRefundCheckOfRead(tx: Transaction, providerReadId) {
      const operation = 'loadRefundCheckOfRead';
      assertTransaction(tx, operation);
      assertThat(isUuid(providerReadId), operation, 'providerReadId', 'a lowercase uuid');
      const { rows } = await tx.query<
        { readonly refunds_shown: RefundsShown; readonly read_by_user_id: string } & QueryRow
      >(
        `SELECT refunds_shown, read_by_user_id FROM commerce.refund_checks
          WHERE provider_read_id = $1`,
        [providerReadId],
      );
      const [row] = rows;
      return row === undefined
        ? undefined
        : Object.freeze({ refundsShown: row.refunds_shown, readByUserId: row.read_by_user_id });
    },

    async listRefundChecks(tx: Transaction, paymentId) {
      const operation = 'listRefundChecks';
      assertTransaction(tx, operation);
      assertThat(isUuid(paymentId), operation, 'paymentId', 'a lowercase uuid');
      const { rows } = await tx.query<
        {
          readonly operation_id: string;
          readonly clear: boolean;
          readonly refunds_shown: RefundsShown;
          readonly started_at: Date;
          readonly created_at: Date;
          readonly started_order: number | null;
          readonly kept_order: number;
          readonly read_by_user_id: string;
        } & QueryRow
      >(
        `SELECT operation_id, clear, refunds_shown, started_at, created_at, read_by_user_id,
                CASE WHEN NOT ${isStartUnknownSql('refund_checks')}
                  THEN ${eventOrderSql('started_no', 'started_at')} END AS started_order,
                ${eventOrderSql('kept_no', 'created_at')} AS kept_order
           FROM commerce.refund_checks WHERE payment_id = $1 ORDER BY id`,
        [paymentId],
      );
      return Object.freeze(
        rows.map((row) =>
          Object.freeze({
            operationId: row.operation_id,
            clear: row.clear,
            refundsShown: row.refunds_shown,
            startedAt: row.started_at,
            keptAt: row.created_at,
            startedOrder: row.started_order,
            keptOrder: row.kept_order,
            readByUserId: row.read_by_user_id,
          }),
        ),
      );
    },

    async findRefundRequestOfReference(tx: Transaction, input) {
      const operation = 'findRefundRequestOfReference';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isProvider(input.provider), operation, 'provider', 'a provider key');
      const { rows } = await tx.query<{ readonly operation_id: string } & QueryRow>(
        `SELECT i.operation_id
           FROM commerce.provider_events e
           JOIN commerce.provider_event_facts f ON f.provider_event_id = e.id
           LEFT JOIN commerce.provider_event_fact_sweeps s
             ON s.provider_event_id = f.provider_event_id
           JOIN commerce.provider_call_intents i
             ON i.operation_id IN (f.ask_operation_id, f.echoed_operation_id, s.restored_operation_id)
          WHERE e.provider = $1 AND e.provider_object_reference = $2
            AND f.subject = 'REFUND' AND i.refund_id IS NOT NULL
          ORDER BY f.created_at, f.provider_event_id LIMIT 1`,
        [input.provider, input.providerReference],
      );
      return rows[0]?.operation_id;
    },

    async listUnplacedPayoutReports(tx: Transaction, input) {
      const operation = 'listUnplacedPayoutReports';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isProvider(input.provider), operation, 'provider', 'a provider key');
      assertThat(
        isUuid(input.payeeProviderReferenceId),
        operation,
        'payeeProviderReferenceId',
        'a lowercase uuid',
      );
      assertThat(isDate(input.since), operation, 'since', 'a valid date');
      assertRepeatId(operation, input.sinceRepeatId);
      const { rows } = await tx.query<
        {
          readonly reference: string | null;
          readonly open: boolean;
          readonly closed: boolean;
          readonly closed_by: readonly string[] | null;
          readonly stated_by: readonly string[] | null;
        } & QueryRow
      >(
        // a plain SELECT: the check in the claim of a send runs nothing else
        `SELECT e.provider_object_reference AS reference,
                bool_or(i.status = 'OPEN') IS TRUE AS open,
                bool_or(i.status = 'RESOLVED') IS TRUE AS closed,
                array_agg(DISTINCT i.resolved_by_user_id::text)
                  FILTER (WHERE i.status = 'RESOLVED'
                    AND ${CLOSED_SINCE_REPEAT('$4')}) AS closed_by,
                array_agg(DISTINCT st.stated_by_user_id::text)
                  FILTER (WHERE i.status = 'RESOLVED' AND st.id IS NOT NULL
                    AND ${CLOSED_SINCE_REPEAT('$4')}) AS stated_by
           FROM commerce.provider_event_facts f
           JOIN commerce.provider_events e ON e.id = f.provider_event_id
           LEFT JOIN commerce.provider_event_fact_sweeps s
             ON s.provider_event_id = f.provider_event_id
           LEFT JOIN (commerce.reconciliation_items i
             JOIN commerce.provider_events ie ON ie.id = i.provider_event_id)
             ON i.kind = 'UNMATCHED_PAYOUT' AND ${COVERS_REPORT}
           LEFT JOIN commerce.item_settlements st
             ON st.reconciliation_item_id = i.id AND st.status = 'CONFIRMED'
          WHERE e.provider = $1 AND f.payee_provider_reference_id = $2 AND e.occurred_at >= $3
            AND f.subject IN ('PAYOUT_RELEASE', 'PAYOUT_PAID') AND f.outcome <> 'DECLINED'
            AND f.ask_kind = 'HELD' AND s.restored_operation_id IS NULL
            AND NOT EXISTS (SELECT 1 FROM commerce.payout_release_intents r
              WHERE r.provider = e.provider AND ${NAMES_REQUEST('f', 'r')})
          GROUP BY f.provider_event_id, e.provider_object_reference
         UNION ALL
         -- one that only the provider's whole list showed (FIX-COM-005 box 4)
         SELECT l.provider_reference, i.status = 'OPEN', i.status = 'RESOLVED',
                CASE WHEN i.status = 'RESOLVED' AND ${CLOSED_SINCE_REPEAT('$4')}
                  THEN ARRAY[i.resolved_by_user_id::text] END,
                CASE WHEN i.status = 'RESOLVED' AND ${CLOSED_SINCE_REPEAT('$4')}
                  THEN (SELECT array_agg(st.stated_by_user_id::text) FROM commerce.item_settlements st
                         WHERE st.reconciliation_item_id = i.id AND st.status = 'CONFIRMED') END
           FROM commerce.found_payouts l
           JOIN commerce.reconciliation_items i ON i.id = l.reconciliation_item_id
          WHERE l.provider = $1 AND l.payee_provider_reference_id = $2 AND l.operation_id IS NULL
            AND l.provider_occurred_at >= $3
          ORDER BY reference`,
        [input.provider, input.payeeProviderReferenceId, input.since, input.sinceRepeatId ?? null],
      );
      return Object.freeze(
        rows.map((row) =>
          Object.freeze({
            providerReference: row.reference,
            waits: row.open || !row.closed,
            closedByUserIds: Object.freeze([
              ...new Set([...(row.closed_by ?? []), ...(row.stated_by ?? [])]),
            ]),
          }),
        ),
      );
    },

    async findPayoutRequestOfReference(tx: Transaction, input) {
      const operation = 'findPayoutRequestOfReference';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isProvider(input.provider), operation, 'provider', 'a provider key');
      const { rows } = await tx.query<{ readonly operation_id: string } & QueryRow>(
        `SELECT r.operation_id
           FROM commerce.provider_events e
           JOIN commerce.provider_event_facts f ON f.provider_event_id = e.id
           JOIN commerce.payout_release_intents r
             ON r.provider = e.provider AND ${NAMES_REQUEST('f', 'r')}
          WHERE e.provider = $1 AND e.provider_object_reference = $2
            AND f.subject IN ('PAYOUT_RELEASE', 'PAYOUT_PAID')
          ORDER BY f.created_at, f.provider_event_id LIMIT 1`,
        [input.provider, input.providerReference],
      );
      return rows[0]?.operation_id;
    },

    async payoutClaims(tx: Transaction, input) {
      const operation = 'payoutClaims';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isProvider(input.provider), operation, 'provider', 'a provider key');
      // a plain SELECT: the check in the claim of a send runs nothing else
      const { rows } = await tx.query<
        { readonly operation_id: string; readonly named_last: number } & QueryRow
      >(
        `SELECT r.operation_id, max(n.named) AS named_last FROM (
           SELECT names.operation_id, ${eventOrderSql('f.stored_no', 'f.created_at')} AS named
             FROM commerce.provider_events e
             JOIN commerce.provider_event_facts f ON f.provider_event_id = e.id
            CROSS JOIN LATERAL ${REQUESTS_NAMED('f')} AS names (operation_id)
            WHERE e.provider = $1 AND e.provider_object_reference = $2
              AND f.subject IN ('PAYOUT_RELEASE', 'PAYOUT_PAID')
           UNION ALL
           SELECT l.operation_id, ${FOUND_ORDER} FROM commerce.found_payouts l
             JOIN commerce.reconciliation_items i ON i.id = l.reconciliation_item_id
            WHERE l.provider = $1 AND l.provider_reference = $2
           UNION ALL
           -- found for it in the provider's list and confirmed by two people, when no report ever named it. It is no
           -- news, so it is older than every report
           SELECT v.operation_id, 0 FROM commerce.payout_outcome_reviews v
            WHERE v.paid_reference = $2 AND v.finding = 'PAID' AND v.confirmed_at IS NOT NULL) n
           JOIN commerce.payout_release_intents r
             ON r.operation_id = n.operation_id AND r.provider = $1
          GROUP BY r.operation_id`,
        [input.provider, input.providerReference],
      );
      const orders = rows.map((row) => row.named_last);
      return Object.freeze({
        operationIds: Object.freeze(rows.map((row) => row.operation_id)),
        namedLast: orders.length === 0 ? null : Math.max(...orders),
      });
    },

    async listPayoutRequestsOfReference(tx: Transaction, input) {
      const operation = 'listPayoutRequestsOfReference';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isProvider(input.provider), operation, 'provider', 'a provider key');
      const { rows } = await tx.query<{ readonly operation_id: string } & QueryRow>(
        // from the reports of this payout to the requests they name, never from every request: a company's
        // requests grow, and this is read for each report
        `WITH named AS MATERIALIZED (
           SELECT names.operation_id
             FROM commerce.provider_events e
             JOIN commerce.provider_event_facts f ON f.provider_event_id = e.id
             LEFT JOIN commerce.provider_event_fact_sweeps s ON s.provider_event_id = e.id
            CROSS JOIN LATERAL (SELECT operation_id FROM ${REQUESTS_NAMED('f')} AS r (operation_id)
                                 UNION ALL SELECT s.restored_operation_id) AS names
            WHERE e.provider = $1 AND e.provider_object_reference = $2
              AND f.subject IN ('PAYOUT_RELEASE', 'PAYOUT_PAID')
           UNION
           SELECT l.operation_id FROM commerce.found_payouts l
            WHERE l.provider = $1 AND l.provider_reference = $2)
         SELECT r.operation_id FROM named n
           JOIN commerce.payout_release_intents r
             ON r.operation_id = n.operation_id AND r.provider = $1
          ORDER BY r.asked_at, r.created_at, r.operation_id`,
        [input.provider, input.providerReference],
      );
      return Object.freeze(rows.map((row) => row.operation_id));
    },

    async appliedPayoutReferences(tx: Transaction, input) {
      const operation = 'appliedPayoutReferences';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isProvider(input.provider), operation, 'provider', 'a provider key');
      assertThat(isUuid(input.operationId), operation, 'operationId', 'a lowercase uuid');
      const { rows } = await tx.query<{ readonly reference: string | null } & QueryRow>(
        `SELECT DISTINCT e.provider_object_reference AS reference
           FROM commerce.provider_event_facts f
           JOIN commerce.provider_events e ON e.id = f.provider_event_id
           LEFT JOIN commerce.provider_event_fact_sweeps s
             ON s.provider_event_id = f.provider_event_id
          WHERE e.provider = $1 AND f.subject IN ('PAYOUT_RELEASE', 'PAYOUT_PAID')
            AND ((f.ask_operation_id = $2 AND f.disposition = 'APPLIED')
              OR (s.restored_operation_id = $2 AND s.outcome = 'APPLIED'))`,
        [input.provider, input.operationId],
      );
      return Object.freeze(rows.map((row) => row.reference));
    },

    async hasAppliedPayoutFailure(tx: Transaction, input) {
      const operation = 'hasAppliedPayoutFailure';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isProvider(input.provider), operation, 'provider', 'a provider key');
      assertThat(isUuid(input.operationId), operation, 'operationId', 'a lowercase uuid');
      const { rows } = await tx.query(
        `SELECT 1
           FROM commerce.provider_event_facts f
           JOIN commerce.provider_events e ON e.id = f.provider_event_id
          WHERE e.provider = $1 AND f.subject = 'PAYOUT_PAID' AND f.outcome = 'DECLINED'
            AND f.ask_operation_id = $2 AND f.disposition = 'APPLIED'
            AND e.provider_object_reference = $3 LIMIT 1`,
        [input.provider, input.operationId, input.providerReference],
      );
      return rows.length > 0;
    },

    async countUnjoinedDisputes(tx: Transaction, input) {
      const operation = 'countUnjoinedDisputes';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isDate(input.recordedBefore), operation, 'recordedBefore', 'a valid Date');
      const { rows } = await tx.query<{ n: number } & QueryRow>(
        `SELECT count(*)::int AS n ${UNJOINED_DISPUTES}`,
        [input.recordedBefore],
      );
      return rows[0]?.n ?? 0;
    },

    async listUntoldDisputes(tx: Transaction, input) {
      const operation = 'listUntoldDisputes';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isDate(input.recordedBefore), operation, 'recordedBefore', 'a valid Date');
      assertThat(isLimit(input.limit), operation, 'limit', 'an integer from 1 to 1000');
      const { rows } = await tx.query<{ id: string } & QueryRow>(
        `SELECT e.id ${UNJOINED_DISPUTES}
            AND NOT ${DISPUTE_TOLD}
          ORDER BY e.occurred_at, e.id
          LIMIT $2`,
        [input.recordedBefore, input.limit],
      );
      return Object.freeze(rows.map((row) => row.id));
    },

    async hasReportedDispute(tx: Transaction, paymentId) {
      const operation = 'hasReportedDispute';
      assertTransaction(tx, operation);
      assertThat(isUuid(paymentId), operation, 'paymentId', 'a lowercase uuid');
      // by the event's payment (joined at receipt), or by the charge a capture of it now holds
      const { rows } = await tx.query<{ found: boolean } & QueryRow>(
        `SELECT EXISTS (
             SELECT 1 FROM commerce.provider_events e
               JOIN commerce.provider_event_facts f ON f.provider_event_id = e.id
               ${DISPUTE_ITEM}
              WHERE e.payment_id = $1 AND ${DISPUTE_NOT_DEALT_WITH}
           ) OR EXISTS (
             SELECT 1 FROM ${DISPUTE_OF_CAPTURE}
               ${DISPUTE_ITEM}
              WHERE c.payment_id = $1 AND (${DISPUTE_NOT_DEALT_WITH}
                -- kept before its charge was recorded and not joined yet: whoever closed its item then
                -- looked at the charge, not at the dispute (G-COM-005-16)
                OR (f.subject = 'DISPUTE' AND f.outcome <> 'DECLINED' AND f.disposition = 'KEPT'
                  AND e.payment_id IS NULL AND s.provider_event_id IS NULL))
           ) AS found`,
        [paymentId],
      );
      return rows[0]?.found === true;
    },

    async listDisputeReports(tx: Transaction, paymentId) {
      const operation = 'listDisputeReports';
      assertTransaction(tx, operation);
      assertThat(isUuid(paymentId), operation, 'paymentId', 'a lowercase uuid');
      const { rows } = await tx.query<
        {
          readonly id: string;
          readonly stage: ProviderDisputeStage | null;
          readonly provider_reference: string | null;
          readonly occurred_at: Date;
          readonly recorded: boolean;
          readonly confirmed: boolean;
          readonly item_open: boolean;
          readonly received_at: Date;
          readonly currency: string | null;
          readonly amount_minor: string | null;
        } & QueryRow
      >(
        `SELECT e.id, f.dispute_stage AS stage, e.provider_object_reference AS provider_reference,
                e.occurred_at, e.created_at AS received_at,
                a.currency, a.amount_minor::text AS amount_minor,
                CASE
                  WHEN f.disposition IN ('APPLIED', 'ALREADY_APPLIED') THEN true
                  WHEN f.disposition <> 'KEPT' THEN false
                  WHEN s.outcome IS NULL THEN e.payment_id IS NOT NULL
                  ELSE s.outcome IN ('APPLIED', 'ALREADY_APPLIED')
                END AS recorded,
                f.outcome <> 'DECLINED' AS confirmed,
                EXISTS (SELECT 1 FROM commerce.reconciliation_items i
                  WHERE i.status = 'OPEN' AND (i.provider_event_id = e.id
                    OR i.id IN (f.reconciliation_item_id, s.reconciliation_item_id))) AS item_open
           FROM (
             ${EVENTS_OF_PAYMENT}
           ) held
           JOIN commerce.provider_events e ON e.id = held.id
           JOIN commerce.provider_event_facts f
             ON f.provider_event_id = e.id AND f.subject = 'DISPUTE'
           LEFT JOIN commerce.provider_event_fact_amounts a ON a.provider_event_id = e.id
           LEFT JOIN commerce.provider_event_fact_sweeps s ON s.provider_event_id = e.id
          ORDER BY e.occurred_at, e.id`,
        [paymentId],
      );
      return Object.freeze(
        rows.map((row) =>
          Object.freeze({
            id: row.id,
            stage: row.stage,
            providerReference: row.provider_reference,
            amount:
              row.amount_minor === null || row.currency === null
                ? null
                : amountOf(row.amount_minor, row.currency),
            occurredAt: row.occurred_at,
            recorded: row.recorded,
            confirmed: row.confirmed,
            itemOpen: row.item_open,
            receivedAt: row.received_at,
          }),
        ),
      );
    },

    async providerAskStart(tx: Transaction) {
      const operation = 'providerAskStart';
      assertTransaction(tx, operation);
      const { rows } = await tx.query<{ at: Date; no: number } & QueryRow>(
        `SELECT clock_timestamp() AS at, ${NEXT_EVENT_ORDER_SQL} AS no`,
      );
      const row = rows[0];
      if (row === undefined) throw new Error(`${operation}: no database time`);
      return Object.freeze({ startedAt: row.at, startedOrder: row.no });
    },

    async recordDisputeCheck(tx: Transaction, input) {
      const operation = 'recordDisputeCheck';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isUuid(input.paymentId), operation, 'paymentId', 'a lowercase uuid');
      assertThat(isUuid(input.askedByUserId), operation, 'askedByUserId', 'a lowercase uuid');
      assertThat(isDisputeCheckFinding(input.finding), operation, 'finding', 'a check finding');
      assertThat(isDate(input.startedAt), operation, 'startedAt', 'a valid Date');
      assertThat(isCounted(input.startedOrder), operation, 'startedOrder', 'a counted order');
      assertThat(
        Number.isInteger(input.knownReports) && input.knownReports >= 0,
        operation,
        'knownReports',
        'a count',
      );
      const { id } = await insertOne<{ id: string } & QueryRow>(
        tx,
        operation,
        `INSERT INTO commerce.dispute_checks
           (payment_id, asked_by_user_id, finding, started_at, known_reports, started_no)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [
          input.paymentId,
          input.askedByUserId,
          input.finding,
          input.startedAt,
          input.knownReports,
          input.startedOrder,
        ],
      );
      // of a list that lacks a known dispute the row holds the most that can have been given back
      const kept = input.returned ?? input.most;
      if (kept === null) return;
      await insertOne(
        tx,
        operation,
        `INSERT INTO commerce.dispute_check_returns (check_id, currency, amount_minor)
         VALUES ($1, $2, $3) RETURNING check_id`,
        [id, kept.currency, kept.amountMinor],
      );
    },

    async latestDisputeCheck(tx: Transaction, paymentId) {
      const operation = 'latestDisputeCheck';
      assertTransaction(tx, operation);
      assertThat(isUuid(paymentId), operation, 'paymentId', 'a lowercase uuid');
      const { rows } = await tx.query<
        {
          readonly finding: DisputeCheckFinding;
          readonly started_at: Date;
          readonly known_reports: number;
          readonly currency: string | null;
          readonly amount_minor: string | null;
        } & QueryRow
      >(
        // an empty list gives nothing back only while no other check may have shown a loss: also one that was
        // saved after it, because the two overlapped (G-COM-005-34)
        `SELECT CASE WHEN ${isStartUnknownSql('k')} THEN 'NOT_READ' ELSE k.finding END AS finding, k.started_at, k.known_reports, r.currency, r.amount_minor::text AS amount_minor
           FROM commerce.dispute_checks k
           LEFT JOIN commerce.dispute_check_returns r ON r.check_id = k.id AND NOT ${isStartUnknownSql('k')}
                AND NOT (k.finding = 'MISSING_DISPUTE' AND r.amount_minor = 0 AND ${POSSIBLE_LOSS})
          WHERE k.payment_id = $1
          ORDER BY ${checkPlaceSql('k')} DESC, k.id DESC LIMIT 1`,
        [paymentId],
      );
      const row = rows[0];
      if (row === undefined) return null;
      const kept =
        row.amount_minor === null || row.currency === null
          ? null
          : amountOf(row.amount_minor, row.currency);
      const isMost = row.finding === 'MISSING_DISPUTE' && kept !== null && kept.amountMinor > 0n;
      return Object.freeze({
        finding: row.finding,
        startedAt: row.started_at,
        knownReports: row.known_reports,
        returned: isMost ? null : kept,
        most: isMost ? kept : null,
      });
    },

    async hasCheckOfPossibleLoss(tx: Transaction, paymentId) {
      const operation = 'hasCheckOfPossibleLoss';
      assertTransaction(tx, operation);
      assertThat(isUuid(paymentId), operation, 'paymentId', 'a lowercase uuid');
      const { rows } = await tx.query<{ found: boolean } & QueryRow>(
        `SELECT ${POSSIBLE_LOSS} AS found`,
        [paymentId],
      );
      return rows[0]?.found === true;
    },

    async hasCheckBeyondReports(tx: Transaction, paymentId) {
      const operation = 'hasCheckBeyondReports';
      assertTransaction(tx, operation);
      assertThat(isUuid(paymentId), operation, 'paymentId', 'a lowercase uuid');
      const { rows } = await tx.query<{ found: boolean } & QueryRow>(
        `SELECT EXISTS (
           SELECT 1 FROM commerce.dispute_checks l
             LEFT JOIN commerce.dispute_check_returns lr ON lr.check_id = l.id
            WHERE l.payment_id = $1 AND l.finding <> 'NOT_READ'
              AND (l.finding <> 'MISSING_DISPUTE' OR lr.check_id IS NULL)) AS found`,
        [paymentId],
      );
      return rows[0]?.found === true;
    },

    async recordSweepFailure(tx: Transaction, input) {
      const operation = 'recordSweepFailure';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isUuid(input.providerEventId), operation, 'providerEventId', 'a lowercase uuid');
      assertThat(
        typeof input.errorCode === 'string' && /^[A-Z][A-Z0-9_]{0,99}$/.test(input.errorCode),
        operation,
        'errorCode',
        'a stable code',
      );
      assertThat(isDate(input.failedAt), operation, 'failedAt', 'a valid Date');
      assertThat(
        Number.isSafeInteger(input.spacingMs) && input.spacingMs >= 0,
        operation,
        'spacingMs',
        'a whole number of milliseconds',
      );
      // the caller holds the fact's lock, so two runs number their failures one after the other
      const counted = (
        await tx.query<{ attempt: number; failed_at: Date } & QueryRow>(
          `SELECT attempt, failed_at FROM commerce.provider_event_fact_sweep_failures
            WHERE provider_event_id = $1 ORDER BY attempt DESC`,
          [input.providerEventId],
        )
      ).rows;
      const last = counted[0];
      // near ANY counted one, before or after it: two workers whose clocks disagree must not count
      // faster than one, and a failure recorded by a clock once far ahead must not stop the count
      const near = counted.some(
        (row) => Math.abs(input.failedAt.getTime() - row.failed_at.getTime()) < input.spacingMs,
      );
      if (last !== undefined && near) return last.attempt;
      const row = await insertOne<{ attempt: number } & QueryRow>(
        tx,
        operation,
        `INSERT INTO commerce.provider_event_fact_sweep_failures
           (provider_event_id, attempt, error_code, failed_at)
         VALUES ($1, $2, $3, $4) RETURNING attempt`,
        [input.providerEventId, (last?.attempt ?? 0) + 1, input.errorCode, input.failedAt],
      );
      return row.attempt;
    },

    async loadSweepFact(tx: Transaction, providerEventId, options = {}) {
      const operation = 'loadSweepFact';
      assertTransaction(tx, operation);
      assertThat(isUuid(providerEventId), operation, 'providerEventId', 'a lowercase uuid');
      const lock = options.lock === true;
      const row = (
        await tx.query<SweepFactRow>(
          `${SWEEP_FACT_SELECT} WHERE f.provider_event_id = $1${lock ? ' FOR UPDATE OF f' : ''}`,
          [providerEventId],
        )
      ).rows[0];
      if (row === undefined) return undefined;
      if (!lock || row.swept) return toSweepFact(row);
      // review m-7: under READ COMMITTED a row lock that waited re-checks the locked fact only, not
      // the joined sweep record; a statement of its own, after the lock, sees a sweep another run
      // committed while this one waited
      const swept =
        (
          await tx.query<{ swept: boolean } & QueryRow>(
            'SELECT EXISTS (SELECT 1 FROM commerce.provider_event_fact_sweeps WHERE provider_event_id = $1) AS swept',
            [providerEventId],
          )
        ).rows[0]?.swept === true;
      return toSweepFact(swept ? { ...row, swept } : row);
    },

    async recordFactSweep(tx: Transaction, input) {
      const operation = 'recordFactSweep';
      assertTransaction(tx, operation);
      assertSweep(input, operation);
      const row = await insertOne<SweepRow>(
        tx,
        operation,
        `INSERT INTO commerce.provider_event_fact_sweeps
           (provider_event_id, restored_ask_kind, restored_operation_id, needs_confirmation,
            settlement, outcome, awaiting_code, reconciliation_item_id, swept_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING ${SWEEP_COLUMNS}`,
        [
          input.providerEventId,
          input.restored?.askKind ?? null,
          input.restored?.operationId ?? null,
          input.restored?.needsConfirmation ?? null,
          input.settlement,
          input.outcome,
          input.reason,
          input.reconciliationItemId,
          input.sweptAt,
        ],
      );
      return toSweep(row);
    },

    async listFactsAwaitingPerson(tx: Transaction, input) {
      const operation = 'listFactsAwaitingPerson';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isLimit(input.limit), operation, 'limit', 'an integer from 1 to 1000');
      assertThat(isDate(input.unmatchedBefore), operation, 'unmatchedBefore', 'a valid Date');
      const { rows } = await tx.query<
        {
          readonly provider_event_id: string;
          readonly reason: FactAwaitingReason;
          readonly since: Date;
        } & QueryRow
      >(
        `SELECT provider_event_id, awaiting_code AS reason, swept_at AS since
           FROM commerce.provider_event_fact_sweeps WHERE outcome = 'AWAITING_PERSON'
          UNION ALL
         SELECT f.provider_event_id, 'DISPUTE', f.recorded_at ${UNJOINED_DISPUTES}
          ORDER BY since, provider_event_id
          LIMIT $2`,
        [input.unmatchedBefore, input.limit],
      );
      return Object.freeze(
        rows.map((row) =>
          Object.freeze({
            providerEventId: row.provider_event_id,
            reason: row.reason,
            since: row.since,
          }),
        ),
      );
    },
  });
}

// customer payment profile reference ------------------------------------------------------------

const PROFILE_COLUMNS =
  'id, payer_user_id, provider, payee_organization_id, provider_customer_reference, created_at';

interface ProfileRow extends QueryRow {
  readonly id: string;
  readonly payer_user_id: string;
  readonly provider: string;
  readonly payee_organization_id: string;
  readonly provider_customer_reference: string;
  readonly created_at: Date;
}

const toProfile = (row: ProfileRow): CustomerPaymentProfileReference =>
  Object.freeze({
    id: row.id,
    payerUserId: row.payer_user_id,
    provider: row.provider,
    payeeOrganizationId: row.payee_organization_id,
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
        isUuid(input.payeeOrganizationId),
        operation,
        'payeeOrganizationId',
        'a lowercase uuid',
      );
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
           (id, payer_user_id, provider, payee_organization_id, provider_customer_reference)
         VALUES ($1, $2, $3, $4, $5) RETURNING ${PROFILE_COLUMNS}`,
        [
          id,
          input.payerUserId,
          input.provider,
          input.payeeOrganizationId,
          input.providerCustomerReference,
        ],
      );
      return toProfile(row);
    },

    async loadProfileReference(tx: Transaction, payerUserId, provider, payeeOrganizationId) {
      const operation = 'loadProfileReference';
      assertTransaction(tx, operation);
      assertThat(isUuid(payerUserId), operation, 'payerUserId', 'a lowercase uuid');
      assertThat(isProvider(provider), operation, 'provider', 'a provider key');
      assertThat(isUuid(payeeOrganizationId), operation, 'payeeOrganizationId', 'a lowercase uuid');
      const row = (
        await tx.query<ProfileRow>(
          `SELECT ${PROFILE_COLUMNS} FROM commerce.customer_payment_profile_references
           WHERE payer_user_id = $1 AND provider = $2 AND payee_organization_id = $3`,
          [payerUserId, provider, payeeOrganizationId],
        )
      ).rows[0];
      return row === undefined ? undefined : toProfile(row);
    },

    async loadProfileByReference(tx: Transaction, provider, providerCustomerReference) {
      const operation = 'loadProfileByReference';
      assertTransaction(tx, operation);
      assertThat(isProvider(provider), operation, 'provider', 'a provider key');
      assertThat(
        isProviderReference(providerCustomerReference),
        operation,
        'providerCustomerReference',
        'a provider reference',
      );
      const row = (
        await tx.query<ProfileRow>(
          `SELECT ${PROFILE_COLUMNS} FROM commerce.customer_payment_profile_references
           WHERE provider = $1 AND provider_customer_reference = $2`,
          [provider, providerCustomerReference],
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
