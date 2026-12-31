import type { QueryRow, Transaction } from '@fixora/platform-database';

import {
  HOLD_LOOKS_SHOWN,
  HOLD_NOTICES,
  type HoldLookRepository,
} from '../../domain/aggregates/model.js';
import {
  assertThat,
  isDate,
  isProvider,
  isRecord,
  isUuid,
} from '../../domain/value-objects/checks.js';
import { assertTransaction, write } from './sql.js';

/**
 * The looks at the card holds that stand and are not charged yet (G-COM-006-1; migration `0200`). The order of two
 * looks is that of their numbers. Times only say when a look is due, and until when the provider keeps a hold.
 */
// $1: the provider. `h` is the hold that counts now, also when it was raised; `l` is what the looks at it showed
const STANDING = `commerce.payments p
    CROSS JOIN LATERAL (
      SELECT a.id, a.provider_reference FROM commerce.payment_authorizations a
       WHERE a.payment_id = p.id ORDER BY a.sequence_number DESC LIMIT 1) h
    CROSS JOIN LATERAL (
      SELECT min(a.authorized_at) AS made_at FROM commerce.payment_authorizations a
       WHERE a.payment_id = p.id AND a.provider_reference = h.provider_reference) m
    CROSS JOIN LATERAL (
      SELECT coalesce(max(k.looked_at) FILTER (WHERE k.shown <> 'NOT_SHOWN'), '-infinity') AS last_shown,
             coalesce(max(k.looked_at) FILTER (WHERE k.shown = 'NOT_SHOWN'), '-infinity') AS last_failed,
             (array_agg(k.ends_at ORDER BY k.looked_no DESC) FILTER (WHERE k.ends_at IS NOT NULL))[1]
               AS ends_at,
             coalesce(bool_or(k.told = 'ENDS_SOON'), false) AS told_soon,
             coalesce(bool_or(k.shown IN ('ENDED', 'CHARGED') OR k.told = 'LAPSED'), false) AS settled
        FROM commerce.hold_looks k
        JOIN commerce.payment_authorizations a ON a.id = k.payment_authorization_id
       WHERE a.payment_id = p.id AND a.provider_reference = h.provider_reference) l
   WHERE p.provider = $1 AND p.state IN ('AUTHORIZED', 'CAPTURE_PENDING')
     AND h.provider_reference IS NOT NULL AND NOT l.settled`;

const isMs = (value: unknown): boolean => Number.isSafeInteger(value) && Number(value) >= 0;

export const holdLookRepository: HoldLookRepository = Object.freeze<HoldLookRepository>({
  async listHoldsToLookAt(tx: Transaction, input) {
    const operation = 'listHoldsToLookAt';
    assertTransaction(tx, operation);
    assertThat(isRecord(input), operation, 'input', 'an object');
    assertThat(isProvider(input.provider), operation, 'provider', 'a provider key');
    for (const field of ['now', 'shownBefore', 'failedBefore'] as const) {
      assertThat(isDate(input[field]), operation, field, 'a valid date');
    }
    for (const field of ['shortestMs', 'noticeMs'] as const) {
      assertThat(isMs(input[field]), operation, field, 'whole milliseconds');
    }
    assertThat(
      Number.isSafeInteger(input.limit) && input.limit >= 1 && input.limit <= 100,
      operation,
      'limit',
      'an integer from 1 to 100',
    );
    const { rows } = await tx.query<
      { readonly payment_id: string; readonly provider_reference: string } & QueryRow
    >(
      `SELECT p.id AS payment_id, h.provider_reference FROM ${STANDING}
          AND l.last_failed < $4
          AND (l.last_shown < $3
            -- its end passed since the last look
            OR (l.ends_at <= $2 AND l.last_shown < l.ends_at)
            -- the time to tell of the end that comes
            OR (NOT l.told_soon AND EXISTS (SELECT 1 FROM (VALUES (coalesce(l.ends_at,
                  m.made_at + $5 * interval '1 millisecond') - $6 * interval '1 millisecond')) n (due)
                 WHERE n.due <= $2 AND l.last_shown < n.due)))
        ORDER BY greatest(l.last_shown, l.last_failed), p.id LIMIT $7`,
      [
        input.provider,
        input.now,
        input.shownBefore,
        input.failedBefore,
        input.shortestMs,
        input.noticeMs,
        input.limit,
      ],
    );
    return Object.freeze(
      rows.map((row) =>
        Object.freeze({ paymentId: row.payment_id, providerReference: row.provider_reference }),
      ),
    );
  },

  async countNotShown(tx: Transaction, input) {
    const operation = 'countNotShown';
    assertTransaction(tx, operation);
    assertThat(isRecord(input), operation, 'input', 'an object');
    assertThat(isProvider(input.provider), operation, 'provider', 'a provider key');
    assertThat(isDate(input.shownBefore), operation, 'shownBefore', 'a valid date');
    const { rows } = await tx.query<{ readonly waiting: number } & QueryRow>(
      `SELECT count(*)::int AS waiting FROM ${STANDING} AND m.made_at < $2 AND l.last_shown < $2`,
      [input.provider, input.shownBefore],
    );
    return rows[0]?.waiting ?? 0;
  },

  async listHoldNotices(tx: Transaction, input) {
    const operation = 'listHoldNotices';
    assertTransaction(tx, operation);
    assertThat(isRecord(input), operation, 'input', 'an object');
    assertThat(isUuid(input.paymentId), operation, 'paymentId', 'a lowercase uuid');
    const { rows } = await tx.query<{ readonly told: 'ENDS_SOON' | 'LAPSED' } & QueryRow>(
      `SELECT k.told FROM commerce.hold_looks k
         JOIN commerce.payment_authorizations a ON a.id = k.payment_authorization_id
        WHERE a.payment_id = $1 AND a.provider_reference = $2 AND k.told IS NOT NULL
        ORDER BY k.looked_no`,
      [input.paymentId, input.providerReference],
    );
    return Object.freeze(rows.map((row) => row.told));
  },

  async recordHoldLook(tx: Transaction, look) {
    const operation = 'recordHoldLook';
    assertTransaction(tx, operation);
    assertThat(isRecord(look), operation, 'look', 'an object');
    assertThat(isUuid(look.paymentAuthorizationId), operation, 'hold', 'a lowercase uuid');
    assertThat(HOLD_LOOKS_SHOWN.includes(look.shown), operation, 'shown', 'a known word');
    assertThat(look.endsAt === null || isDate(look.endsAt), operation, 'endsAt', 'a date or null');
    assertThat(isDate(look.lookedAt), operation, 'lookedAt', 'a valid date');
    const { told } = look;
    assertThat(
      told === null || (HOLD_NOTICES.includes(told.notice) && isUuid(told.reconciliationItemId)),
      operation,
      'told',
      'a notice and its item, or null',
    );
    await write(
      tx,
      `INSERT INTO commerce.hold_looks
         (payment_authorization_id, shown, ends_at, looked_at, told, reconciliation_item_id)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        look.paymentAuthorizationId,
        look.shown,
        look.endsAt,
        look.lookedAt,
        told?.notice ?? null,
        told?.reconciliationItemId ?? null,
      ],
    );
  },
});
