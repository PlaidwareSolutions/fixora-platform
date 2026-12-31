import type { QueryRow, Transaction } from '@fixora/platform-database';
import { checkPlaceSql, isCounted } from '@fixora/platform-payments';

import type {
  PayoutOutcomeReview,
  PayoutOutcomeReviewRepository,
} from '../../domain/aggregates/model.js';
import { assertThat, isDate, isUuid } from '../../domain/value-objects/checks.js';
import { assertTransaction, write } from './sql.js';

/**
 * Who read at the provider what became of a payout whose reports contradict each other, and who confirmed
 * it (G-COM-005-19, G-COM-005-26). The table holds that they are two people and that a read is confirmed
 * once, also with two staff at once.
 */
interface ReviewRow extends QueryRow {
  readonly provider_read_id: string;
  readonly payout_id: string;
  readonly operation_id: string;
  readonly finding: PayoutOutcomeReview['finding'];
  readonly read_at: Date;
  readonly read_order: number;
  readonly read_by_user_id: string;
  readonly confirmed: boolean;
}

export const payoutOutcomeReviewRepository: PayoutOutcomeReviewRepository = Object.freeze({
  async recordRead(
    tx: Transaction,
    input: Parameters<PayoutOutcomeReviewRepository['recordRead']>[1],
  ) {
    const operation = 'recordRead';
    assertTransaction(tx, operation);
    for (const field of ['providerReadId', 'payoutId', 'operationId', 'readByUserId'] as const) {
      assertThat(isUuid(input[field]), operation, field, 'a lowercase uuid');
    }
    assertThat(isDate(input.readAt), operation, 'readAt', 'a valid Date');
    assertThat(isCounted(input.readOrder), operation, 'readOrder', 'a counted order');
    await write(
      tx,
      `INSERT INTO commerce.payout_outcome_reviews
         (provider_read_id, payout_id, operation_id, finding, paid_reference, read_at,
          read_by_user_id, started_no)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        input.providerReadId,
        input.payoutId,
        input.operationId,
        input.finding,
        input.paidReference,
        input.readAt,
        input.readByUserId,
        input.readOrder,
      ],
    );
  },

  async listReads(tx: Transaction, payoutId: string) {
    const operation = 'listReads';
    assertTransaction(tx, operation);
    assertThat(isUuid(payoutId), operation, 'payoutId', 'a lowercase uuid');
    const { rows } = await tx.query<ReviewRow>(
      `SELECT provider_read_id, payout_id, operation_id, finding, read_at, read_by_user_id,
              ${checkPlaceSql('payout_outcome_reviews', 'read_at')} AS read_order,
              confirmed_at IS NOT NULL AS confirmed
         FROM commerce.payout_outcome_reviews WHERE payout_id = $1
        ORDER BY ${checkPlaceSql('payout_outcome_reviews', 'read_at')} DESC, created_at DESC, provider_read_id`,
      [payoutId],
    );
    return Object.freeze(
      rows.map((row) =>
        Object.freeze<PayoutOutcomeReview>({
          providerReadId: row.provider_read_id,
          payoutId: row.payout_id,
          operationId: row.operation_id,
          finding: row.finding,
          readAt: row.read_at,
          readOrder: row.read_order,
          readByUserId: row.read_by_user_id,
          confirmed: row.confirmed,
        }),
      ),
    );
  },

  async confirmRead(
    tx: Transaction,
    providerReadId: string,
    input: { readonly userId: string; readonly at: Date },
  ) {
    const operation = 'confirmRead';
    assertTransaction(tx, operation);
    assertThat(isUuid(providerReadId), operation, 'providerReadId', 'a lowercase uuid');
    assertThat(isUuid(input.userId), operation, 'userId', 'a lowercase uuid');
    assertThat(isDate(input.at), operation, 'at', 'a valid Date');
    const { rowCount } = await write(
      tx,
      `UPDATE commerce.payout_outcome_reviews SET confirmed_by_user_id = $2, confirmed_at = $3
        WHERE provider_read_id = $1 AND confirmed_at IS NULL`,
      [providerReadId, input.userId, input.at],
    );
    return rowCount === 1;
  },
});
