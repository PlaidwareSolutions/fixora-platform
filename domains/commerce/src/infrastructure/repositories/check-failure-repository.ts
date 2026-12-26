import type { QueryRow, Transaction } from '@fixora/platform-database';

import {
  COUNTED_CHECKS,
  type CheckFailureRepository,
  type CheckSubject,
} from '../../domain/aggregates/model.js';
import { assertThat, isDate, isRecord, isUuid } from '../../domain/value-objects/checks.js';
import { assertTransaction, write } from './sql.js';

/**
 * G-COM-002-31 (migration `0160`): how often in a row a scheduled check failed. One row per check, and
 * per payout for the check of one payout, so the number survives a restart and is shared by replicas.
 * It holds no amount and decides nothing about money.
 */
function keyOf(subject: CheckSubject, operation: string): readonly [string, string | null] {
  assertThat(
    isRecord(subject) && COUNTED_CHECKS.includes(subject.check),
    operation,
    'check',
    'a counted check',
  );
  if (subject.check !== 'PAYOUT_ELIGIBILITY') return [subject.check, null];
  assertThat(isUuid(subject.payoutId), operation, 'payoutId', 'a lowercase uuid');
  return [subject.check, subject.payoutId];
}

export const checkFailureRepository: CheckFailureRepository = Object.freeze<CheckFailureRepository>(
  {
    async countFailure(tx: Transaction, subject, input) {
      const operation = 'countFailure';
      assertTransaction(tx, operation);
      const [check, payoutId] = keyOf(subject, operation);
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
      // the row first, so the lock below also orders two replicas that both see a first failure
      await write(
        tx,
        `INSERT INTO commerce.check_failures (check_name, payout_id, failures)
         VALUES ($1, $2, 0) ON CONFLICT ON CONSTRAINT check_failures_subject_key DO NOTHING`,
        [check, payoutId],
      );
      const { rows } = await write<{ failures: number; counted_at: Date | null } & QueryRow>(
        tx,
        `SELECT failures, counted_at FROM commerce.check_failures
          WHERE check_name = $1 AND payout_id IS NOT DISTINCT FROM $2::uuid FOR UPDATE`,
        [check, payoutId],
      );
      const known = rows[0];
      if (known === undefined) throw new Error(`${operation}: the row cannot be read`);
      if (
        known.counted_at !== null &&
        // before or after it: a clock that runs ahead must not stop the count for good
        Math.abs(input.failedAt.getTime() - known.counted_at.getTime()) < input.spacingMs
      ) {
        return { failures: known.failures, counted: false };
      }
      await write(
        tx,
        `UPDATE commerce.check_failures
            SET failures = $3, last_error_code = $4, counted_at = $5, updated_at = now()
          WHERE check_name = $1 AND payout_id IS NOT DISTINCT FROM $2::uuid`,
        [check, payoutId, known.failures + 1, input.errorCode, input.failedAt],
      );
      return { failures: known.failures + 1, counted: true };
    },

    async clearFailures(tx: Transaction, subject) {
      const operation = 'clearFailures';
      assertTransaction(tx, operation);
      const { rows } = await write<{ failures: number } & QueryRow>(
        tx,
        `UPDATE commerce.check_failures c
            SET failures = 0, last_error_code = NULL, counted_at = NULL, updated_at = now()
           FROM (SELECT id, failures FROM commerce.check_failures
                  WHERE check_name = $1 AND payout_id IS NOT DISTINCT FROM $2::uuid AND failures > 0
                    FOR UPDATE) was
          WHERE c.id = was.id RETURNING was.failures AS failures`,
        [...keyOf(subject, operation)],
      );
      return rows[0]?.failures ?? 0;
    },
  },
);
