import type { Transaction } from '@fixora/platform-database';

import {
  type UncomparedAnswersPage,
  checkOperationId,
  checkTransaction,
  readAnswersPage,
} from './call-answers.js';
import { type RecordOperation, isRecordOperation } from './ports.js';
import {
  INSERT_CALL_ANSWER_SQL,
  KEEP_LISTED_RECORD_SQL,
  LIST_UNCOMPARED_RECORDS_SQL,
  LOCK_CALL_SQL,
  MARK_RECORDS_COMPARED_SQL,
  UNCOMPARED_RECORD_SQL,
} from './sql.js';

/**
 * G-COM-002-28 (ADR-0019 PC-9): the provider named a second, different customer record or payee account
 * for one request. The owning domain tells a person, in a step after this package saved its result, and
 * that step can be lost: the process stops, or the database fails. So the second reference is kept in
 * the transaction that saw it, beside the answers of the money calls (`call-answers.ts`), and the owning
 * domain's sweep finds what it did not deal with.
 *
 * Only what differs is kept: an ordinary answer is on the call's record already. An answer that came
 * while the same request was on its way again is kept too, and is a contradiction only once the call is
 * settled with another reference. Unlike a money call, an earlier attempt's answer counts as much as
 * the latest one's: each attempt may have made a record of its own.
 */

/** Internal, for the completion: keeps an answered reference the call's record does not show. */
export async function keepRecordAnswer(
  tx: Transaction,
  call: { readonly operationId: string; readonly attempt: number; readonly operation: string },
  reference: string | null,
  recorded: string | null,
  conflict: boolean,
): Promise<void> {
  if (!isRecordOperation(call.operation) || reference === null) return;
  if (!conflict && reference === recorded) return;
  await tx.query(INSERT_CALL_ANSWER_SQL, [
    call.operationId,
    call.attempt,
    'SUCCEEDED',
    conflict,
    reference,
  ]);
}

/**
 * Internal, for a confirmation: the provider listed this record for a request that was answered with
 * another one meanwhile. It is the answer to no attempt, so it takes the number after the last; a
 * settled call is never sent again. The call's row is locked, so two of them get two numbers.
 */
export async function keepListedRecord(
  tx: Transaction,
  operationId: string,
  reference: string,
): Promise<void> {
  await tx.query(LOCK_CALL_SQL, [operationId]);
  await tx.query(KEEP_LISTED_RECORD_SQL, [operationId, reference]);
}

/** Whether a second, different reference is kept for the call and nobody dealt with it. One `SELECT`. */
export async function hasUncomparedRecord(tx: Transaction, operationId: string): Promise<boolean> {
  checkTransaction(tx, 'hasUncomparedRecord');
  checkOperationId(operationId, 'hasUncomparedRecord');
  return (await tx.query(UNCOMPARED_RECORD_SQL, [operationId])).rows.length > 0;
}

/**
 * Marks every different reference of the call as dealt with, on the caller's transaction and under the
 * caller's lock on its own request: the transaction in which a person was told.
 */
export async function markRecordsCompared(tx: Transaction, operationId: string): Promise<void> {
  checkTransaction(tx, 'markRecordsCompared');
  checkOperationId(operationId, 'markRecordsCompared');
  await tx.query(MARK_RECORDS_COMPARED_SQL, [operationId]);
}

/** The different references nobody dealt with, as `listUncomparedAnswers` gives those of money calls. */
export async function listUncomparedRecords(
  tx: Transaction,
  input: {
    readonly operation: RecordOperation;
    readonly savedBefore: Date;
    readonly limit: number;
    readonly after?: string | null;
  },
): Promise<UncomparedAnswersPage> {
  const where = 'listUncomparedRecords';
  checkTransaction(tx, where);
  if (!isRecordOperation(input.operation)) {
    throw new TypeError(`${where}: operation must name a customer or a payee call`);
  }
  return readAnswersPage(tx, LIST_UNCOMPARED_RECORDS_SQL, [input.operation], input, where);
}
