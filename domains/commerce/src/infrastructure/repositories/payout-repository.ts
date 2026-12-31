import { randomUUID } from 'node:crypto';

import { subtract } from '@fixora/money';
import type { QueryRow, Transaction } from '@fixora/platform-database';

import type { Payout, PayoutAdjustment, PayoutRepository } from '../../domain/aggregates/model.js';
import {
  COMMERCE_PAYOUT_NOT_FOUND,
  COMMERCE_WRITE_CONFLICT,
} from '../../domain/errors/commerce-errors.js';
import { isMintedChange } from '../../domain/state-machines/changes.js';
import { PAYOUT_MACHINE } from '../../domain/state-machines/transitions.js';
import {
  assertThat,
  isAmount,
  isDate,
  isNonZeroAmount,
  isPositiveAmount,
  isProvider,
  isProviderReference,
  isRecord,
  isUuid,
  isVersionNumber,
  optional,
} from '../../domain/value-objects/checks.js';
import { type PayoutState, isPayoutState } from '../../domain/value-objects/vocabulary.js';
import { amountOf, assertTransaction, bumpPayout, insertOne, saveVersioned } from './sql.js';

/**
 * The Payout repository (FIX-COM-001 decisions D-1, D-2, D-11, D-29). A payout pays one payee share
 * less the processing fee of the same capture to the contractor company (FD-11; founder round 18:
 * the contractor absorbs the card processing fee); the database holds the share, the fee, the
 * payment, the capture and the payee equal to the recorded rows, the amount to their difference,
 * and one payout per share. Saved by compare-and-set; an adjustment is signed, non-zero,
 * append only and written under the payout's version. Eligibility, holds and timing are FIX-COM-003
 * and OD-W6-07's: no column holds a window or a schedule.
 */

const PAYOUT_COLUMNS = `id, payee_amount_id, processing_fee_id, payment_id, payment_capture_id,
  currency, payee_organization_id, payee_share_minor::text AS payee_share_minor,
  processing_fee_minor::text AS processing_fee_minor, amount_minor::text AS amount_minor, provider, provider_payout_reference, state, state_changed_at,
  version, created_at, updated_at`;
const ADJUSTMENT_COLUMNS = `id, payout_id, currency, amount_minor::text AS amount_minor,
  recorded_at, created_at`;

interface PayoutRow extends QueryRow {
  readonly id: string;
  readonly payee_amount_id: string;
  readonly processing_fee_id: string;
  readonly payment_id: string;
  readonly payment_capture_id: string;
  readonly currency: string;
  readonly payee_organization_id: string;
  readonly payee_share_minor: string;
  readonly processing_fee_minor: string;
  readonly amount_minor: string;
  readonly provider: string;
  readonly provider_payout_reference: string | null;
  readonly state: PayoutState;
  readonly state_changed_at: Date;
  readonly version: number;
  readonly created_at: Date;
  readonly updated_at: Date;
}

interface AdjustmentRow extends QueryRow {
  readonly id: string;
  readonly payout_id: string;
  readonly currency: string;
  readonly amount_minor: string;
  readonly recorded_at: Date;
  readonly created_at: Date;
}

const toPayout = (row: PayoutRow): Payout =>
  Object.freeze({
    id: row.id,
    payeeAmountId: row.payee_amount_id,
    processingFeeId: row.processing_fee_id,
    paymentId: row.payment_id,
    paymentCaptureId: row.payment_capture_id,
    payeeOrganizationId: row.payee_organization_id,
    payeeShare: amountOf(row.payee_share_minor, row.currency),
    processingFee: amountOf(row.processing_fee_minor, row.currency),
    amount: amountOf(row.amount_minor, row.currency),
    provider: row.provider,
    providerPayoutReference: row.provider_payout_reference,
    state: row.state,
    stateChangedAt: row.state_changed_at,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });

const toAdjustment = (row: AdjustmentRow): PayoutAdjustment =>
  Object.freeze({
    id: row.id,
    payoutId: row.payout_id,
    amount: amountOf(row.amount_minor, row.currency),
    recordedAt: row.recorded_at,
    createdAt: row.created_at,
  });

const SELECT_SQL = `SELECT ${PAYOUT_COLUMNS} FROM commerce.payouts WHERE id = $1`;
const SAVE_SQL = `UPDATE commerce.payouts SET
  state_changed_at = CASE WHEN state IS DISTINCT FROM $2 THEN now() ELSE state_changed_at END,
  state = $2,
  provider_payout_reference =
    CASE WHEN $6::boolean THEN NULL ELSE coalesce($3, provider_payout_reference) END,
  updated_at = now(), version = version + 1
  WHERE id = $1 AND version = $4 AND state = $5 RETURNING version`;
const VERSION_SQL = 'SELECT version FROM commerce.payouts WHERE id = $1';

/** FIX-TECH-013 (plan D-7): the payee filter keeps a payout to another company off the list. */
const PAYOUT_STATUSES_SQL = `SELECT p.id AS payout_id, m.work_order_id, p.state, p.state_changed_at
  FROM commerce.payouts p JOIN commerce.payments m ON m.id = p.payment_id
  WHERE m.work_order_id = ANY($1::uuid[]) AND p.payee_organization_id = $2
  ORDER BY m.work_order_id, p.created_at, p.id`;

/**
 * FIX-CON-010 (plan D-5, D-6): the payee company's own payouts. The payee filter is the whole
 * authorization of the rows; only the amount paid out is selected (no share, fee or reference).
 */
const PAYOUTS_OF_PAYEE_SQL = `SELECT p.id AS payout_id, m.work_order_id, p.state, p.state_changed_at,
  p.created_at, p.amount_minor::text AS amount_minor, p.currency
  FROM commerce.payouts p JOIN commerce.payments m ON m.id = p.payment_id
  WHERE p.payee_organization_id = $1
  ORDER BY p.created_at DESC, p.id DESC
  LIMIT $2`;

interface PayoutOfPayeeRow extends QueryRow {
  readonly payout_id: string;
  readonly work_order_id: string;
  readonly state: string;
  readonly state_changed_at: Date;
  readonly created_at: Date;
  readonly amount_minor: string;
  readonly currency: string;
}

interface PayoutStatusRow extends QueryRow {
  readonly payout_id: string;
  readonly work_order_id: string;
  readonly state: string;
  readonly state_changed_at: Date;
}

const isOptionalReference = optional(isProviderReference);

export function createPayoutRepository(): PayoutRepository {
  const loadById = async (tx: Transaction, id: string): Promise<Payout | undefined> => {
    const row = (await tx.query<PayoutRow>(SELECT_SQL, [id])).rows[0];
    return row === undefined ? undefined : toPayout(row);
  };

  return Object.freeze<PayoutRepository>({
    async createPayout(tx: Transaction, input) {
      const operation = 'createPayout';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isUuid(input.payeeAmountId), operation, 'payeeAmountId', 'a lowercase uuid');
      assertThat(isUuid(input.processingFeeId), operation, 'processingFeeId', 'a lowercase uuid');
      assertThat(isUuid(input.paymentId), operation, 'paymentId', 'a lowercase uuid');
      assertThat(isUuid(input.paymentCaptureId), operation, 'paymentCaptureId', 'a lowercase uuid');
      assertThat(
        isUuid(input.payeeOrganizationId),
        operation,
        'payeeOrganizationId',
        'a lowercase uuid',
      );
      assertThat(isAmount(input.payeeShare), operation, 'payeeShare', 'a Money');
      assertThat(isAmount(input.processingFee), operation, 'processingFee', 'a Money');
      assertThat(isProvider(input.provider), operation, 'provider', 'a provider key');
      // what is paid out is the share less the processing fee; a non-positive result is not paid
      // out (who carries that loss is FD-11 follow-up F-6, open)
      const amount = subtract(input.payeeShare, input.processingFee);
      assertThat(
        isPositiveAmount(amount),
        operation,
        'payeeShare',
        'larger than the processing fee',
      );
      const row = await insertOne<PayoutRow>(
        tx,
        operation,
        `INSERT INTO commerce.payouts
           (id, payee_amount_id, processing_fee_id, payment_id, payment_capture_id, amount_minor,
            currency, payee_share_minor, processing_fee_minor, payee_organization_id, provider)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING ${PAYOUT_COLUMNS}`,
        [
          id,
          input.payeeAmountId,
          input.processingFeeId,
          input.paymentId,
          input.paymentCaptureId,
          amount.amountMinor,
          amount.currency,
          input.payeeShare.amountMinor,
          input.processingFee.amountMinor,
          input.payeeOrganizationId,
          input.provider,
        ],
      );
      return toPayout(row);
    },

    async loadPayout(tx: Transaction, id) {
      assertTransaction(tx, 'loadPayout');
      assertThat(isUuid(id), 'loadPayout', 'id', 'a lowercase uuid');
      return loadById(tx, id);
    },

    async loadPayoutForPayeeAmount(tx: Transaction, payeeAmountId) {
      const operation = 'loadPayoutForPayeeAmount';
      assertTransaction(tx, operation);
      assertThat(isUuid(payeeAmountId), operation, 'payeeAmountId', 'a lowercase uuid');
      const row = (
        await tx.query<PayoutRow>(
          `SELECT ${PAYOUT_COLUMNS} FROM commerce.payouts WHERE payee_amount_id = $1`,
          [payeeAmountId],
        )
      ).rows[0];
      return row === undefined ? undefined : toPayout(row);
    },

    async loadPayoutOfReference(tx: Transaction, provider, providerReference) {
      const operation = 'loadPayoutOfReference';
      assertTransaction(tx, operation);
      assertThat(isProvider(provider), operation, 'provider', 'a provider key');
      assertThat(isProviderReference(providerReference), operation, 'providerReference', 'a ref');
      const row = (
        await tx.query<PayoutRow>(
          `SELECT ${PAYOUT_COLUMNS} FROM commerce.payouts
             WHERE provider = $1 AND provider_payout_reference = $2`,
          [provider, providerReference],
        )
      ).rows[0];
      return row === undefined ? undefined : toPayout(row);
    },

    async savePayout(tx: Transaction, next) {
      const operation = 'savePayout';
      assertTransaction(tx, operation);
      assertThat(isRecord(next), operation, 'next', 'an object');
      // FIX-COM-003 D-21: only a change a state-machine operation minted, unchanged
      assertThat(
        isMintedChange(next),
        operation,
        'change',
        'a change a state-machine operation returned',
      );
      assertThat(isUuid(next.id), operation, 'id', 'a lowercase uuid');
      assertThat(isPayoutState(next.from), operation, 'from', 'a payout state');
      assertThat(isVersionNumber(next.version), operation, 'version', 'a positive integer');
      assertThat(isPayoutState(next.state), operation, 'state', 'a payout state');
      assertThat(
        isOptionalReference(next.providerPayoutReference),
        operation,
        'providerPayoutReference',
        'a provider reference',
      );
      assertThat(
        next.clearProviderPayoutReference === undefined ||
          next.providerPayoutReference === undefined,
        operation,
        'clearProviderPayoutReference',
        'true with no new reference, or absent',
      );
      await saveVersioned(tx, {
        id: next.id,
        updateSql: SAVE_SQL,
        updateParams: [
          next.id,
          next.state,
          next.providerPayoutReference ?? null,
          next.version,
          next.from,
          next.clearProviderPayoutReference === true,
        ],
        notApplied: COMMERCE_WRITE_CONFLICT,
        currentVersionSql: VERSION_SQL,
        notFound: COMMERCE_PAYOUT_NOT_FOUND,
      });
      const saved = await loadById(tx, next.id);
      if (saved === undefined) throw new Error(`${operation}: the saved row cannot be read`);
      return saved;
    },

    async appendAdjustment(tx: Transaction, payoutId, expectedVersion, input) {
      const operation = 'appendAdjustment';
      assertTransaction(tx, operation);
      assertThat(isUuid(payoutId), operation, 'payoutId', 'a lowercase uuid');
      assertThat(
        isVersionNumber(expectedVersion),
        operation,
        'expectedVersion',
        'a positive integer',
      );
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isNonZeroAmount(input.amount), operation, 'amount', 'a non-zero Money');
      assertThat(isDate(input.recordedAt), operation, 'recordedAt', 'a valid Date');
      const rootVersion = await bumpPayout(tx, payoutId, expectedVersion);
      const row = await insertOne<AdjustmentRow>(
        tx,
        operation,
        `INSERT INTO commerce.payout_adjustments (id, payout_id, amount_minor, currency, recorded_at)
         VALUES ($1, $2, $3, $4, $5) RETURNING ${ADJUSTMENT_COLUMNS}`,
        [randomUUID(), payoutId, input.amount.amountMinor, input.amount.currency, input.recordedAt],
      );
      return Object.freeze({ adjustment: toAdjustment(row), rootVersion });
    },

    async listPayoutStatusesForWorkOrders(tx: Transaction, workOrderIds, payeeOrganizationId) {
      const operation = 'listPayoutStatusesForWorkOrders';
      assertTransaction(tx, operation);
      assertThat(
        Array.isArray(workOrderIds) && Array.from(workOrderIds as unknown[]).every(isUuid),
        operation,
        'workOrderIds',
        'a list of lowercase uuids',
      );
      assertThat(isUuid(payeeOrganizationId), operation, 'payeeOrganizationId', 'a lowercase uuid');
      if (workOrderIds.length === 0) return Object.freeze([]);
      // FIX-TECH-013 D-2: ids, state and time only; no amount, fee, share or reference is selected
      const rows = (
        await tx.query<PayoutStatusRow>(PAYOUT_STATUSES_SQL, [
          [...new Set(workOrderIds)],
          payeeOrganizationId,
        ])
      ).rows;
      return Object.freeze(
        rows.map((row) => {
          if (!isPayoutState(row.state)) {
            throw new TypeError(`${operation}: unknown payout state ${row.state}`);
          }
          return Object.freeze({
            workOrderId: row.work_order_id,
            payoutId: row.payout_id,
            state: row.state,
            stateChangedAt: row.state_changed_at,
          });
        }),
      );
    },

    async listPayoutsAwaitingEvaluation(tx: Transaction, input) {
      const operation = 'listPayoutsAwaitingEvaluation';
      assertTransaction(tx, operation);
      assertThat(
        input.afterId === undefined || isUuid(input.afterId),
        operation,
        'afterId',
        'a lowercase uuid',
      );
      assertThat(
        Number.isSafeInteger(input.limit) && input.limit >= 1 && input.limit <= 500,
        operation,
        'limit',
        'an integer from 1 to 500',
      );
      const rows = (
        await tx.query<PayoutRow>(
          `SELECT ${PAYOUT_COLUMNS} FROM commerce.payouts
           WHERE state = $3 AND ($1::uuid IS NULL OR id > $1::uuid)
           ORDER BY id LIMIT $2`,
          // the state a payout is created in, read from the machine: no state literal here
          [input.afterId ?? null, input.limit, PAYOUT_MACHINE.initial],
        )
      ).rows;
      return Object.freeze(rows.map(toPayout));
    },

    async listPaymentsWithUndecidedPay(tx: Transaction, input) {
      const operation = 'listPaymentsWithUndecidedPay';
      assertTransaction(tx, operation);
      const { waiting, toldBy, limit, afterPaymentId = null } = input;
      assertThat(
        afterPaymentId === null || isUuid(afterPaymentId),
        operation,
        'afterPaymentId',
        'a lowercase uuid',
      );
      assertThat(
        Number.isSafeInteger(limit) && limit >= 1 && limit <= 500,
        operation,
        'limit',
        'an integer from 1 to 500',
      );
      const { rows } = await tx.query<{ readonly payment_id: string } & QueryRow>(
        `SELECT w.payment_id FROM (
           SELECT o.payment_id FROM commerce.payouts o
            WHERE o.state = ANY($1::text[]) AND (
              EXISTS (SELECT 1 FROM commerce.refunds f
                       WHERE f.payment_id = o.payment_id AND f.status = 'COMPLETED')
              OR EXISTS (SELECT 1 FROM commerce.provider_call_intents q
                          WHERE q.payment_id = o.payment_id AND q.refund_id IS NOT NULL
                            AND q.resolution IS NOT NULL)
              OR EXISTS (SELECT 1 FROM commerce.refund_outside_records b
                           JOIN commerce.refund_outside_decisions c ON c.record_id = b.id
                          WHERE b.payment_id = o.payment_id AND c.outcome = 'CONFIRMED')
              OR EXISTS (SELECT 1 FROM commerce.disputes d WHERE d.payment_id = o.payment_id)
              OR EXISTS (SELECT 1 FROM commerce.kept_hold_decisions k
                           JOIN commerce.payments m ON m.id = k.payment_id
                          WHERE k.payment_id = o.payment_id
                            AND k.outcome = 'CHARGE'
                            AND (k.status = 'DECIDED' OR EXISTS (
                              SELECT 1 FROM commerce.platform_fees h
                               WHERE h.payment_id = k.payment_id
                                 AND h.kept_hold_charge_id = k.id))
                            AND NOT EXISTS (
                              SELECT 1 FROM commerce.work_order_service_facts s
                               WHERE s.work_order_id = m.work_order_id
                                 AND s.kind = 'WORK_COMPLETED')))
           UNION
           SELECT r.payment_id FROM commerce.false_charge_reviews r
            WHERE r.result = 'CHARGED' AND r.confirmed_at IS NOT NULL
              AND NOT EXISTS (
                SELECT 1 FROM commerce.platform_fees p WHERE p.payment_id = r.payment_id)) w
          WHERE ($3::uuid IS NULL OR w.payment_id > $3::uuid)
            AND NOT EXISTS (SELECT 1 FROM commerce.reconciliation_items i
                 WHERE i.payment_id = w.payment_id AND i.status = 'OPEN' AND i.kind = ANY($2::text[]))
          ORDER BY w.payment_id LIMIT $4`,
        [[...waiting], [...toldBy], afterPaymentId, limit],
      );
      return Object.freeze(rows.map((row) => row.payment_id));
    },

    async listPayoutsOfPayee(tx: Transaction, payeeOrganizationId, limit) {
      const operation = 'listPayoutsOfPayee';
      assertTransaction(tx, operation);
      assertThat(isUuid(payeeOrganizationId), operation, 'payeeOrganizationId', 'a lowercase uuid');
      assertThat(
        Number.isSafeInteger(limit) && limit >= 1 && limit <= 101,
        operation,
        'limit',
        'an integer from 1 to 101',
      );
      const rows = (
        await tx.query<PayoutOfPayeeRow>(PAYOUTS_OF_PAYEE_SQL, [payeeOrganizationId, limit])
      ).rows;
      return Object.freeze(
        rows.map((row) => {
          if (!isPayoutState(row.state)) {
            throw new TypeError(`${operation}: unknown payout state ${row.state}`);
          }
          return Object.freeze({
            payoutId: row.payout_id,
            workOrderId: row.work_order_id,
            state: row.state,
            stateChangedAt: row.state_changed_at,
            createdAt: row.created_at,
            amount: amountOf(row.amount_minor, row.currency),
          });
        }),
      );
    },

    async listPayoutsOfPayment(tx: Transaction, paymentId, limit) {
      const operation = 'listPayoutsOfPayment';
      assertTransaction(tx, operation);
      assertThat(isUuid(paymentId), operation, 'paymentId', 'a lowercase uuid');
      assertThat(
        Number.isSafeInteger(limit) && limit >= 1 && limit <= 51,
        operation,
        'limit',
        'an integer from 1 to 51',
      );
      const { rows } = await tx.query<PayoutRow>(
        `SELECT ${PAYOUT_COLUMNS} FROM commerce.payouts WHERE payment_id = $1
         ORDER BY created_at, id LIMIT $2`,
        [paymentId, limit],
      );
      return Object.freeze(rows.map(toPayout));
    },

    async listAdjustments(tx: Transaction, payoutId) {
      assertTransaction(tx, 'listAdjustments');
      assertThat(isUuid(payoutId), 'listAdjustments', 'payoutId', 'a lowercase uuid');
      const { rows } = await tx.query<AdjustmentRow>(
        `SELECT ${ADJUSTMENT_COLUMNS} FROM commerce.payout_adjustments WHERE payout_id = $1
         ORDER BY recorded_at, id`,
        [payoutId],
      );
      return Object.freeze(rows.map(toAdjustment));
    },
  });
}

export const payoutRepository: PayoutRepository = createPayoutRepository();
