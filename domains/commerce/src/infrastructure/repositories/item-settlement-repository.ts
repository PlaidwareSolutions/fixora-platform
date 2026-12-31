import type { QueryRow, Transaction } from '@fixora/platform-database';
import { checkPlaceSql, eventOrderSql } from '@fixora/platform-payments';

import {
  ITEM_FINDINGS,
  type ItemSettlement,
  type ItemSettlementRepository,
} from '../../domain/aggregates/model.js';
import { assertThat, isDate, isRecord, isUuid } from '../../domain/value-objects/checks.js';
import { assertTransaction, write } from './sql.js';

/**
 * How an alert about money ends outside Fixora: what one person stated, and who confirmed it (FIX-COM-005
 * box 4; migration `0198`). Also what Fixora knows about the case at a moment, to see whether anything came since.
 */

const COLUMNS = `id, reconciliation_item_id, finding, evidence, status, stated_by_user_id, stated_at,
  confirmed_by_user_id`;

interface SettlementRow extends QueryRow {
  readonly id: string;
  readonly reconciliation_item_id: string;
  readonly finding: ItemSettlement['finding'];
  readonly evidence: string;
  readonly status: ItemSettlement['status'];
  readonly stated_by_user_id: string;
  readonly stated_at: Date;
  readonly confirmed_by_user_id: string | null;
}

const toSettlement = (row: SettlementRow): ItemSettlement =>
  Object.freeze({
    id: row.id,
    reconciliationItemId: row.reconciliation_item_id,
    finding: row.finding,
    evidence: row.evidence,
    status: row.status,
    statedByUserId: row.stated_by_user_id,
    statedAt: row.stated_at,
    confirmedByUserId: row.confirmed_by_user_id,
  });

const PAYOUTS = 'SELECT id FROM commerce.payouts WHERE payment_id = $1';
/** The number and the state of every request of the payment and of its payouts. */
const REQUESTS = `SELECT operation_id, resolution FROM commerce.provider_call_intents WHERE payment_id = $1
  UNION ALL
  SELECT operation_id, resolution FROM commerce.payout_release_intents WHERE payout_id IN (${PAYOUTS})
  UNION ALL
  SELECT operation_id, resolution FROM commerce.customer_reference_intents WHERE payment_id = $1`;

/**
 * One line for everything that is known: each report, item, request and amount by itself, and of the checks at the
 * provider what the newest one found. Asking the provider again and finding the same is no news.
 */
const EVIDENCE_OF_PAYMENT_SQL = `WITH requests AS (${REQUESTS})
  SELECT 'report:' || f.provider_event_id AS known
    FROM commerce.provider_event_facts f
    JOIN commerce.provider_events e ON e.id = f.provider_event_id
    LEFT JOIN commerce.provider_event_fact_sweeps s ON s.provider_event_id = f.provider_event_id
   WHERE e.payment_id = $1 OR e.payout_id IN (${PAYOUTS})
      OR f.ask_operation_id IN (SELECT operation_id FROM requests)
      OR f.echoed_operation_id IN (SELECT operation_id FROM requests)
      OR s.restored_operation_id IN (SELECT operation_id FROM requests)
      OR f.named_request IN (SELECT operation_id::text FROM requests)
  UNION ALL
  SELECT 'item:' || id FROM commerce.reconciliation_items
   WHERE payment_id = $1 OR payout_id IN (${PAYOUTS})
  UNION ALL
  SELECT 'request:' || operation_id || ':' || coalesce(resolution, 'OPEN') FROM requests
  UNION ALL
  SELECT 'payment:' || version FROM commerce.payments WHERE id = $1
  UNION ALL
  SELECT 'payout:' || id || ':' || version FROM commerce.payouts WHERE payment_id = $1
  UNION ALL
  SELECT 'outside:' || o.id || ':' || coalesce(d.outcome, 'WAITS') FROM commerce.refund_outside_records o
    LEFT JOIN commerce.refund_outside_decisions d ON d.record_id = o.id WHERE o.payment_id = $1
  UNION ALL
  SELECT 'refund-check:' || c.operation_id || ':' || c.clear || ':' || c.refunds_shown FROM (
    SELECT DISTINCT ON (operation_id) operation_id, clear, refunds_shown FROM commerce.refund_checks
     WHERE payment_id = $1
     ORDER BY operation_id, ${eventOrderSql('kept_no', 'created_at')} DESC, id) c
  UNION ALL
  SELECT 'found-refund:' || l.refund_id || ':' || l.shown FROM (
    SELECT DISTINCT ON (look.refund_id) look.refund_id, look.shown FROM commerce.found_refund_looks look
      JOIN commerce.refund_checks k ON k.id = look.refund_check_id
     WHERE look.payment_id = $1
     ORDER BY look.refund_id, ${eventOrderSql('k.kept_no', 'k.created_at')} DESC, k.id) l
  UNION ALL
  SELECT 'not-taken:' || c.operation_id || ':' || c.nothing_taken || ':' || c.hold_gone || ':' || coalesce((
      SELECT string_agg(h.provider_reference, ' ' ORDER BY h.provider_reference)
        FROM commerce.not_taken_read_holds h WHERE h.read_id = c.id), '') FROM (
    SELECT DISTINCT ON (operation_id) id, operation_id, nothing_taken, hold_gone
      FROM commerce.not_taken_reads WHERE payment_id = $1
     ORDER BY operation_id, ${eventOrderSql('kept_no', 'created_at')} DESC, id) c
  UNION ALL
  SELECT 'dispute-check:' || c.finding FROM (
    SELECT finding FROM commerce.dispute_checks WHERE payment_id = $1
     ORDER BY ${checkPlaceSql('dispute_checks')} DESC, id LIMIT 1) c`;

/**
 * A report is kept before the sweep adds it to the open item, and until then the page of whoever has the item open does
 * not show it. The item's version changes when it is added, so what was stated without having seen it falls then.
 */
const EVIDENCE_OF_REPORT_SQL = `WITH own AS (
    SELECT e.id, e.provider, e.provider_object_reference FROM commerce.reconciliation_items i
      JOIN commerce.provider_events e ON e.id = i.provider_event_id WHERE i.id = $1
    UNION ALL
    SELECT NULL, provider, provider_reference FROM commerce.found_payouts
     WHERE reconciliation_item_id = $1),
  same AS (
    SELECT e.id FROM commerce.provider_events e JOIN own ON e.id = own.id
      OR (e.provider = own.provider AND e.provider_object_reference = own.provider_object_reference))
  SELECT 'report:' || f.provider_event_id || ':' || coalesce(s.restored_operation_id::text, '') AS known
    FROM commerce.provider_event_facts f
    LEFT JOIN commerce.provider_event_fact_sweeps s ON s.provider_event_id = f.provider_event_id
   WHERE f.provider_event_id IN (SELECT id FROM same)
  UNION ALL
  SELECT 'item:' || id || ':' || version FROM commerce.reconciliation_items
   WHERE provider_event_id IN (SELECT id FROM same)`;

/**
 * Whoever asked for the money that the request `$1` moved, or recorded what became of it. For a payout every
 * request of it counts, because the alert may be about a payout that went out twice. The same for a hold
 * or a charge: a report names only the hold, so everybody counts who asked for a hold or a charge of the payment,
 * decided what to charge of a kept hold, or confirmed what was charged. The same for a refund: one that was not paid
 * is asked for once more, by `RetryDeclinedRefund` or as a new one, and then both may be paid. And whoever confirmed
 * what became of any of these requests, or sent one of them again (`request_confirmers`). An alert about a refund that
 * Fixora never asked for names the request that was asked about, so whoever recorded such a refund, or took its record
 * back, counts for the payment too. So does whoever wrote down, confirmed or withdrew that money was given back another
 * way: it changes which refunds one made by hand covers (G-COM-005-47).
 */
const ACTORS_SQL = `WITH release AS (
    SELECT o.operation_id, o.asked_by_user_id FROM commerce.payout_release_intents r
      JOIN commerce.payout_release_intents o ON o.payout_id = r.payout_id WHERE r.operation_id = $1),
  refund AS (
    SELECT o.operation_id, o.refund_id, o.asked_by_user_id FROM commerce.provider_call_intents i
      JOIN commerce.provider_call_intents o ON o.payment_id = i.payment_id AND o.refund_id IS NOT NULL
     WHERE i.operation_id = $1 AND i.refund_id IS NOT NULL),
  card AS (
    SELECT o.operation_id, o.payment_id, o.asked_by_user_id, o.kept_hold_decision_id FROM commerce.provider_call_intents i
      JOIN commerce.provider_call_intents o ON o.payment_id = i.payment_id AND o.refund_id IS NULL
     WHERE i.operation_id = $1 AND i.refund_id IS NULL),
  requests AS (
    SELECT operation_id FROM release
    UNION SELECT operation_id FROM card
    UNION SELECT operation_id FROM refund)
  SELECT asked_by_user_id AS user_id FROM refund
  UNION SELECT asked_by_user_id FROM card
  UNION SELECT confirmed_by_user_id FROM commerce.request_confirmers
         WHERE operation_id IN (SELECT operation_id FROM requests)
  UNION SELECT d.person FROM commerce.kept_hold_decisions k
         CROSS JOIN LATERAL (VALUES (k.proposed_by_user_id), (k.decided_by_user_id)) d (person)
         WHERE k.id IN (SELECT kept_hold_decision_id FROM card)
  UNION SELECT r.confirmed_by_user_id FROM commerce.provider_call_intents i
          JOIN commerce.found_refund_records r ON r.payment_id = i.payment_id
         WHERE i.operation_id = $1 AND i.provider_operation IN ('refund', 'capture')
  UNION SELECT t.confirmed_by_user_id FROM commerce.provider_call_intents i
          JOIN commerce.found_refund_take_backs t ON t.payment_id = i.payment_id
         WHERE i.operation_id = $1 AND i.provider_operation IN ('refund', 'capture')
  UNION SELECT o.proposed_by_user_id FROM commerce.provider_call_intents i
          JOIN commerce.refund_outside_records o ON o.payment_id = i.payment_id
         WHERE i.operation_id = $1 AND i.provider_operation IN ('refund', 'capture')
  UNION SELECT d.decided_by_user_id FROM commerce.provider_call_intents i
          JOIN commerce.refund_outside_records o ON o.payment_id = i.payment_id
          JOIN commerce.refund_outside_decisions d ON d.record_id = o.id
         WHERE i.operation_id = $1 AND i.provider_operation IN ('refund', 'capture')
  UNION SELECT confirmed_by_user_id FROM commerce.false_charge_reviews
         WHERE payment_id IN (SELECT payment_id FROM card)
  UNION SELECT asked_by_user_id FROM release
  UNION SELECT asked_by_user_id FROM commerce.payout_release_repeats
         WHERE operation_id IN (SELECT operation_id FROM release)
  UNION SELECT confirmed_by_user_id FROM commerce.payout_outcome_reviews
         WHERE operation_id IN (SELECT operation_id FROM release)
  UNION SELECT confirmed_by_user_id FROM commerce.refund_confirmations
         WHERE refund_id IN (SELECT refund_id FROM refund)
  UNION SELECT confirmed_by_user_id FROM commerce.refund_take_backs
         WHERE refund_id IN (SELECT refund_id FROM refund)`;

const assertId = (tx: Transaction, operation: string, id: string): void => {
  assertTransaction(tx, operation);
  assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
};

const knownOf = async (tx: Transaction, sql: string, id: string): Promise<readonly string[]> =>
  (await tx.query<{ readonly known: string } & QueryRow>(sql, [id])).rows.map((row) => row.known);

export const itemSettlementRepository: ItemSettlementRepository =
  Object.freeze<ItemSettlementRepository>({
    async lockItem(tx: Transaction, itemId) {
      assertId(tx, 'lockItem', itemId);
      await tx.query('SELECT id FROM commerce.reconciliation_items WHERE id = $1 FOR UPDATE', [
        itemId,
      ]);
    },

    async record(tx: Transaction, input) {
      const operation = 'recordItemSettlement';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      for (const field of ['id', 'reconciliationItemId', 'statedByUserId'] as const) {
        assertThat(isUuid(input[field]), operation, field, 'a lowercase uuid');
      }
      assertThat(ITEM_FINDINGS.includes(input.finding), operation, 'finding', 'a known finding');
      assertThat(/^[0-9a-f]{64}$/.test(input.evidence), operation, 'evidence', 'a digest');
      assertThat(isDate(input.statedAt), operation, 'statedAt', 'a valid Date');
      await write(
        tx,
        `INSERT INTO commerce.item_settlements
           (id, reconciliation_item_id, finding, evidence, stated_by_user_id, stated_at)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          input.id,
          input.reconciliationItemId,
          input.finding,
          input.evidence,
          input.statedByUserId,
          input.statedAt,
        ],
      );
    },

    async recordConfirmer(tx: Transaction, input) {
      const operation = 'recordConfirmer';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isUuid(input.operationId), operation, 'operationId', 'a lowercase uuid');
      assertThat(isUuid(input.confirmedByUserId), operation, 'confirmedByUserId', 'a uuid');
      assertThat(isDate(input.confirmedAt), operation, 'confirmedAt', 'a valid Date');
      await write(
        tx,
        `INSERT INTO commerce.request_confirmers (operation_id, confirmed_by_user_id, confirmed_at)
         VALUES ($1, $2, $3)`,
        [input.operationId, input.confirmedByUserId, input.confirmedAt],
      );
    },

    async waiting(tx: Transaction, itemIds) {
      const operation = 'waitingItemSettlements';
      assertTransaction(tx, operation);
      assertThat(itemIds.every(isUuid), operation, 'itemIds', 'lowercase uuids');
      const { rows } = await tx.query<SettlementRow>(
        `SELECT ${COLUMNS} FROM commerce.item_settlements
          WHERE reconciliation_item_id = ANY($1::uuid[]) AND status = 'STATED'`,
        [itemIds],
      );
      return new Map(rows.map((row) => [row.reconciliation_item_id, toSettlement(row)]));
    },

    async end(tx: Transaction, id, input) {
      const operation = 'endItemSettlement';
      assertId(tx, operation, id);
      assertThat(isDate(input.at), operation, 'at', 'a valid Date');
      const confirmedBy = input.status === 'CONFIRMED' ? input.confirmedByUserId : null;
      assertThat(confirmedBy === null || isUuid(confirmedBy), operation, 'userId', 'a uuid');
      const { rowCount } = await write(
        tx,
        `UPDATE commerce.item_settlements
            SET status = $2, confirmed_by_user_id = $3, ended_at = $4
          WHERE id = $1 AND status = 'STATED'`,
        [id, input.status, confirmedBy, input.at],
      );
      return rowCount === 1;
    },

    async knownOfPayment(tx: Transaction, paymentId) {
      assertId(tx, 'knownOfPayment', paymentId);
      return knownOf(tx, EVIDENCE_OF_PAYMENT_SQL, paymentId);
    },

    async knownOfReport(tx: Transaction, itemId) {
      assertId(tx, 'knownOfReport', itemId);
      return knownOf(tx, EVIDENCE_OF_REPORT_SQL, itemId);
    },

    async reportedObjectOf(tx: Transaction, itemId) {
      assertId(tx, 'reportedObjectOf', itemId);
      const { rows } = await tx.query<
        { readonly provider: string; readonly reference: string | null } & QueryRow
      >(
        `SELECT e.provider, e.provider_object_reference AS reference
           FROM commerce.reconciliation_items i
           JOIN commerce.provider_events e ON e.id = i.provider_event_id WHERE i.id = $1
         UNION ALL
         SELECT provider, provider_reference FROM commerce.found_payouts
          WHERE reconciliation_item_id = $1`,
        [itemId],
      );
      const { provider, reference = null } = rows[0] ?? {};
      return provider === undefined || reference === null ? null : { provider, reference };
    },

    async actorsOf(tx: Transaction, operationId) {
      assertId(tx, 'actorsOf', operationId);
      const { rows } = await tx.query<{ readonly user_id: string | null } & QueryRow>(ACTORS_SQL, [
        operationId,
      ]);
      return rows.flatMap((row) => (row.user_id === null ? [] : [row.user_id]));
    },

    async lastSettledOf(tx: Transaction, operationId) {
      assertId(tx, 'lastSettledOf', operationId);
      const { rows } = await tx.query<{ readonly last: number | null } & QueryRow>(
        `SELECT max(${eventOrderSql('i.closed_no', 'i.updated_at')}) AS last
           FROM commerce.reconciliation_item_operations o
           JOIN commerce.reconciliation_items i ON i.id = o.reconciliation_item_id
           JOIN commerce.item_settlements s ON s.reconciliation_item_id = i.id
          WHERE i.status = 'RESOLVED' AND s.status = 'CONFIRMED'
            AND (o.operation_id = $1
              OR (i.kind = 'PROVIDER_ANSWER_CONFLICT' AND o.operation_id IN (
                SELECT other.operation_id FROM commerce.payout_release_intents r
                  JOIN commerce.payout_release_intents other ON other.payout_id = r.payout_id
                 WHERE r.operation_id = $1)))`,
        [operationId],
      );
      return rows[0]?.last ?? null;
    },

    async latestRefundReport(tx: Transaction, operationId) {
      assertId(tx, 'latestRefundReport', operationId);
      const { rows } = await tx.query<{ readonly last: number | null } & QueryRow>(
        `SELECT max(${eventOrderSql('f.stored_no', 'f.created_at')}) AS last
           FROM commerce.provider_event_facts f
           LEFT JOIN commerce.provider_event_fact_sweeps s
             ON s.provider_event_id = f.provider_event_id
          WHERE f.subject = 'REFUND'
            AND $1 IN (f.ask_operation_id, f.echoed_operation_id, s.restored_operation_id)`,
        [operationId],
      );
      return rows[0]?.last ?? null;
    },
  });
