import type { QueryRow, Transaction } from '@fixora/platform-database';

import type {
  EmailSendClaimRepository,
  EmailSendClaimResult,
} from '../../domain/aggregates/model.js';
import { assertThat, isDate, isRecord } from '../../domain/value-objects/checks.js';
import { assertTransaction, write } from './sql.js';

/**
 * The email spend guard's ledger (FIX-ENG-006 plan D-9; migration `engagement-delivery-channels`).
 * One claim per idempotency key, counted against the owner's limits of the current UTC day and UTC
 * month under one transaction advisory lock, so two concurrent hand-offs cannot both take the last
 * place. A key already claimed answers `ALREADY_CLAIMED` and is not counted again. The limits are the
 * caller's (configuration); no number is chosen here.
 */
const LOCK_SQL = `SELECT pg_advisory_xact_lock(hashtext('engagement.email_send_claims'))`;
const FOUND_SQL = 'SELECT 1 AS found FROM engagement.email_send_claims WHERE idempotency_key = $1';
const COUNT_SQL = `SELECT count(*) FILTER (WHERE claimed_at >= $1)::integer AS day,
    count(*)::integer AS month
  FROM engagement.email_send_claims WHERE claimed_at >= $2`;
const INSERT_SQL =
  'INSERT INTO engagement.email_send_claims (idempotency_key, claimed_at) VALUES ($1, $2)';

const KEY = /^[\x21-\x7e]{1,256}$/;
const whole = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 1;

interface CountRow extends QueryRow {
  readonly day: number;
  readonly month: number;
}

export function createEmailSendClaimRepository(): EmailSendClaimRepository {
  return Object.freeze({
    async claim(
      tx: Transaction,
      input: Parameters<EmailSendClaimRepository['claim']>[1],
    ): Promise<EmailSendClaimResult> {
      const operation = 'claimEmailSend';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(
        typeof input.idempotencyKey === 'string' && KEY.test(input.idempotencyKey),
        operation,
        'idempotencyKey',
        'a key',
      );
      assertThat(isDate(input.at), operation, 'at', 'a valid Date');
      assertThat(
        isRecord(input.limits) && whole(input.limits.daily) && whole(input.limits.monthly),
        operation,
        'limits',
        'positive whole daily and monthly limits',
      );
      await tx.query(LOCK_SQL);
      if ((await tx.query(FOUND_SQL, [input.idempotencyKey])).rows.length > 0) {
        return 'ALREADY_CLAIMED';
      }
      const at = input.at;
      const dayStart = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
      const monthStart = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1));
      const counted = (await tx.query<CountRow>(COUNT_SQL, [dayStart, monthStart])).rows[0];
      const day = counted?.day ?? 0;
      const month = counted?.month ?? 0;
      if (day + 1 > input.limits.daily) return 'DAILY_LIMIT_REACHED';
      if (month + 1 > input.limits.monthly) return 'MONTHLY_LIMIT_REACHED';
      await write(tx, INSERT_SQL, [input.idempotencyKey, at]);
      return 'CLAIMED';
    },
  });
}

export const emailSendClaimRepository: EmailSendClaimRepository = createEmailSendClaimRepository();
