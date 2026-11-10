import type { QueryRow, Transaction } from '@fixora/platform-database';

import type {
  DispatchAttempt,
  DispatchAttemptRepository,
  NewDispatchAttempt,
} from '../../domain/aggregates/model.js';
import { assertThat, isCode, isDate, isRecord, isUuid } from '../../domain/value-objects/checks.js';
import { type DispatchMode, isDispatchMode } from '../../domain/value-objects/vocabulary.js';
import { assertTransaction, write } from './sql.js';

/**
 * The DispatchAttempt repository (FIX-FUL-001 decision D-5): append only in the database. The attempt
 * number is taken in the insert (one more than the highest); two concurrent appends meet the unique
 * (request, number) key and the loser is `FULFILLMENT_WRITE_CONFLICT`.
 */

const COLUMNS =
  'id, service_request_id, attempt_number, mode, outcome_code, actor_user_id, attempted_at, created_at';

interface AttemptRow extends QueryRow {
  readonly id: string;
  readonly service_request_id: string;
  readonly attempt_number: number;
  readonly mode: DispatchMode;
  readonly outcome_code: string;
  readonly actor_user_id: string | null;
  readonly attempted_at: Date;
  readonly created_at: Date;
}

const toAttempt = (row: AttemptRow): DispatchAttempt =>
  Object.freeze({
    id: row.id,
    serviceRequestId: row.service_request_id,
    attemptNumber: row.attempt_number,
    mode: row.mode,
    outcomeCode: row.outcome_code,
    actorUserId: row.actor_user_id,
    attemptedAt: row.attempted_at,
    createdAt: row.created_at,
  });

export function createDispatchAttemptRepository(): DispatchAttemptRepository {
  return Object.freeze<DispatchAttemptRepository>({
    async appendAttempt(tx: Transaction, input: NewDispatchAttempt) {
      const operation = 'appendAttempt';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isUuid(input.serviceRequestId), operation, 'serviceRequestId', 'a lowercase uuid');
      assertThat(isDispatchMode(input.mode), operation, 'mode', 'a known mode');
      assertThat(isCode(input.outcomeCode), operation, 'outcomeCode', 'an upper-case code');
      const actor = input.actorUserId ?? null;
      assertThat(actor === null || isUuid(actor), operation, 'actorUserId', 'a uuid or null');
      assertThat(
        (input.mode === 'MANUAL') === (actor !== null),
        operation,
        'actorUserId',
        'present exactly when the mode is MANUAL',
      );
      assertThat(isDate(input.attemptedAt), operation, 'attemptedAt', 'a valid Date');
      const { rows } = await write<AttemptRow>(
        tx,
        `INSERT INTO fulfillment.dispatch_attempts
           (service_request_id, attempt_number, mode, outcome_code, actor_user_id, attempted_at)
         SELECT $1::uuid, COALESCE(MAX(attempt_number), 0) + 1, $2, $3, $4::uuid, $5
         FROM fulfillment.dispatch_attempts WHERE service_request_id = $1::uuid
         RETURNING ${COLUMNS}`,
        [input.serviceRequestId, input.mode, input.outcomeCode, actor, input.attemptedAt],
      );
      const row = rows[0];
      if (row === undefined) throw new Error(`${operation}: the inserted row cannot be read`);
      return toAttempt(row);
    },

    async listAttempts(tx: Transaction, serviceRequestId) {
      assertTransaction(tx, 'listAttempts');
      assertThat(isUuid(serviceRequestId), 'listAttempts', 'serviceRequestId', 'a lowercase uuid');
      const { rows } = await tx.query<AttemptRow>(
        `SELECT ${COLUMNS} FROM fulfillment.dispatch_attempts WHERE service_request_id = $1
         ORDER BY attempt_number`,
        [serviceRequestId],
      );
      return Object.freeze(rows.map(toAttempt));
    },
  });
}

export const dispatchAttemptRepository: DispatchAttemptRepository =
  createDispatchAttemptRepository();
