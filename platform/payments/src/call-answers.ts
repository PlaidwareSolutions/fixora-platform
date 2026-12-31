import { type Money, money } from '@fixora/money';
import type { Transaction } from '@fixora/platform-database';

import type { EventOrder } from './event-order.js';
import { type MoneyOperation, isMoneyOperation } from './ports.js';
import type { PaymentCallResult, PaymentCallState } from './record.js';
import {
  FIND_CALL_OF_ANSWER_SQL,
  LIST_CALLS_OF_ANSWER_SQL,
  LIST_CALLS_SHARING_ANSWER_SQL,
  INSERT_CALL_ANSWER_AMOUNT_SQL,
  INSERT_CALL_ANSWER_SQL,
  LIST_CALL_ANSWERS_SQL,
  LIST_UNCOMPARED_ANSWERS_SQL,
  MARK_ANSWER_COMPARED_SQL,
  READ_CALL_ANSWER_SQL,
} from './sql.js';

/**
 * G-COM-002-13 (ADR-0019 PC-9, clarification 2026-12-24): the owning domain compares the provider's own
 * answer with what it recorded, in a step after the answer was saved. That step can be lost: the
 * process stops, or the database fails while an item is opened. So this package keeps each own answer
 * of a money call with the completion, one that contradicts a settled row included, and the owning
 * domain marks it in the transaction in which it dealt with it. Its sweep takes every answer without a
 * mark.
 *
 * Unlike the claim and the completion, the mark is written on the owning domain's transaction, as an
 * outbox or an audit row is: only then does it say exactly what that transaction did.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function checkTransaction(tx: unknown, where: string): void {
  if (
    typeof tx !== 'object' ||
    tx === null ||
    typeof (tx as Transaction).query !== 'function' ||
    'transaction' in tx
  ) {
    throw new TypeError(`${where}: tx must be a Transaction`);
  }
}

export function checkOperationId(operationId: unknown, where: string): void {
  if (typeof operationId !== 'string' || !UUID.test(operationId)) {
    throw new TypeError(`${where}: operationId must be a lower-case uuid`);
  }
}

/**
 * Internal, for the completion: keeps the provider's own answer to an attempt, once. An unknown outcome
 * is no answer. A completion tried again after a commit that did land finds its row and changes nothing.
 */
export async function keepOwnAnswer(
  tx: Transaction,
  call: { readonly operationId: string; readonly attempt: number; readonly operation: string },
  answer: {
    readonly state: PaymentCallState;
    readonly reference: string | null;
    readonly answered: Money | null;
  },
  conflict: boolean,
): Promise<void> {
  if (!isMoneyOperation(call.operation) || answer.state === 'UNKNOWN') return;
  await tx.query(INSERT_CALL_ANSWER_SQL, [
    call.operationId,
    call.attempt,
    answer.state,
    conflict,
    answer.reference,
  ]);
  if (answer.answered === null) return;
  await tx.query(INSERT_CALL_ANSWER_AMOUNT_SQL, [
    call.operationId,
    call.attempt,
    answer.answered.currency,
    answer.answered.amountMinor.toString(),
  ]);
}

/** An own answer of the provider that the owning domain has not compared yet. */
export interface UncomparedAnswer {
  readonly operationId: string;
  /** The answer contradicts what settled the call; the call's recorded result does not show it. */
  readonly conflict: boolean;
  /** Recorded before answers were kept, so it may have been dealt with and never marked. */
  readonly carriedOver: boolean;
  /** When the answer was saved (database clock). */
  readonly savedAt: Date;
}

interface AnswerRow {
  readonly operation_id: string;
  readonly conflict: boolean;
  readonly carried_over: boolean;
  readonly saved_at: Date;
  readonly compared: boolean;
  readonly [column: string]: unknown;
}

const uncompared = (row: AnswerRow): UncomparedAnswer =>
  Object.freeze({
    operationId: row.operation_id,
    conflict: row.conflict,
    carriedOver: row.carried_over,
    savedAt: row.saved_at,
  });

const latest = async (tx: Transaction, operationId: string): Promise<AnswerRow | undefined> =>
  (await tx.query<AnswerRow>(READ_CALL_ANSWER_SQL, [operationId])).rows[0];

/**
 * The own answer to the call's latest answered attempt, when nobody compared it yet; `undefined`
 * otherwise. One plain `SELECT`, so it also runs in the claim's `beforeSend`.
 */
export async function readUncomparedAnswer(
  tx: Transaction,
  operationId: string,
): Promise<UncomparedAnswer | undefined> {
  checkTransaction(tx, 'readUncomparedAnswer');
  checkOperationId(operationId, 'readUncomparedAnswer');
  const row = await latest(tx, operationId);
  return row === undefined || row.compared ? undefined : uncompared(row);
}

/**
 * Marks an own answer as compared, on the caller's transaction and under the caller's lock on its own
 * request. With `outcome`, only the answer that outcome carries is marked, never one that arrived
 * since the caller read it. `MARKED`: this transaction deals with the answer. `SEEN`: another did, so
 * nothing is compared again. `NONE`: the outcome carries no own answer (a report or a read settled the
 * call, or another answer arrived), so nothing is marked.
 */
export async function markAnswerCompared(
  tx: Transaction,
  operationId: string,
  outcome?: { readonly result: PaymentCallResult; readonly conflict: boolean },
): Promise<'MARKED' | 'SEEN' | 'NONE'> {
  checkTransaction(tx, 'markAnswerCompared');
  checkOperationId(operationId, 'markAnswerCompared');
  const marked = await tx.query(MARK_ANSWER_COMPARED_SQL, [
    operationId,
    outcome?.conflict ?? null,
    outcome?.result.status ?? null,
  ]);
  if (marked.rowCount === 1) return 'MARKED';
  return (await latest(tx, operationId))?.compared === true ? 'SEEN' : 'NONE';
}

/** What the call itself answered to one attempt, and the provider object and amount it named. */
export interface OwnAnswer {
  readonly state: PaymentCallState;
  /** The answer contradicts what had settled the call. */
  readonly conflict: boolean;
  readonly providerReference: string | null;
  /** `null` when it named none, or was saved before amounts were kept. */
  readonly amount: Money | null;
  /** When the answer was saved (database clock). */
  readonly savedAt: Date;
  /** What came first, whatever the clock says (G-COM-005-39). */
  readonly savedOrder: EventOrder;
}

/**
 * Every own answer of the call that was kept, by attempt, compared or not, and also one that
 * contradicts what settled the call (G-COM-002-19): the call's record does not show that one.
 */
export async function listOwnAnswers(
  tx: Transaction,
  operationId: string,
): Promise<readonly OwnAnswer[]> {
  checkTransaction(tx, 'listOwnAnswers');
  checkOperationId(operationId, 'listOwnAnswers');
  const { rows } = await tx.query<{
    readonly state: PaymentCallState;
    readonly conflict: boolean;
    readonly provider_reference: string | null;
    readonly saved_at: Date;
    readonly amount_minor: string | null;
    readonly currency: string | null;
    readonly saved_order: number;
    readonly [column: string]: unknown;
  }>(LIST_CALL_ANSWERS_SQL, [operationId]);
  return Object.freeze(
    rows.map((row) =>
      Object.freeze({
        state: row.state,
        conflict: row.conflict,
        providerReference: row.provider_reference,
        amount:
          row.amount_minor === null || row.currency === null
            ? null
            : money(BigInt(row.amount_minor), row.currency),
        savedAt: row.saved_at,
        savedOrder: row.saved_order,
      }),
    ),
  );
}

/**
 * The money call one of whose own answers named this provider object, the earliest; `undefined` when
 * none did. It also finds an answer that contradicts what settled the call (G-COM-002-20).
 */
export async function findCallOfAnswer(
  tx: Transaction,
  input: {
    readonly provider: string;
    readonly operation: MoneyOperation;
    readonly providerReference: string;
  },
): Promise<string | undefined> {
  const where = 'findCallOfAnswer';
  checkTransaction(tx, where);
  if (!isMoneyOperation(input.operation)) {
    throw new TypeError(`${where}: operation must name a money call`);
  }
  const { rows } = await tx.query<{
    readonly operation_id: string;
    readonly [column: string]: unknown;
  }>(FIND_CALL_OF_ANSWER_SQL, [input.provider, input.operation, input.providerReference]);
  return rows[0]?.operation_id;
}

/**
 * Every money call one of whose own answers named this provider object, the earliest first. The provider names one
 * object for one request, so two calls here contradict each other (G-COM-005-56).
 */
export async function listCallsOfAnswer(
  tx: Transaction,
  input: Parameters<typeof findCallOfAnswer>[1],
): Promise<readonly string[]> {
  const where = 'listCallsOfAnswer';
  checkTransaction(tx, where);
  if (!isMoneyOperation(input.operation)) {
    throw new TypeError(`${where}: operation must name a money call`);
  }
  return operationIds(tx, LIST_CALLS_OF_ANSWER_SQL, [
    input.provider,
    input.operation,
    input.providerReference,
  ]);
}

/** The calls of this operation whose own answers named an object that an own answer to another one named too. */
export async function listCallsSharingAnswer(
  tx: Transaction,
  operation: MoneyOperation,
): Promise<readonly string[]> {
  const where = 'listCallsSharingAnswer';
  checkTransaction(tx, where);
  if (!isMoneyOperation(operation)) {
    throw new TypeError(`${where}: operation must name a money call`);
  }
  return operationIds(tx, LIST_CALLS_SHARING_ANSWER_SQL, [operation]);
}

async function operationIds(
  tx: Transaction,
  sql: string,
  values: readonly string[],
): Promise<readonly string[]> {
  const { rows } = await tx.query<{
    readonly operation_id: string;
    readonly [column: string]: unknown;
  }>(sql, values);
  return Object.freeze(rows.map((row) => row.operation_id));
}

/** Where a page of `listUncomparedAnswers` ended. */
export interface UncomparedAnswersPage {
  readonly answers: readonly UncomparedAnswer[];
  /** Pass it to read the next page; `null` when this page was the last. */
  readonly next: string | null;
}

/**
 * The own answers nobody compared, saved at or before `savedBefore`, oldest first, for the owning
 * domain's sweep. A page starts after the last row of the one before it, so a row that keeps failing
 * does not hide the others.
 */
export async function listUncomparedAnswers(
  tx: Transaction,
  input: {
    readonly operations: readonly MoneyOperation[];
    readonly savedBefore: Date;
    readonly limit: number;
    readonly after?: string | null;
  },
): Promise<UncomparedAnswersPage> {
  const where = 'listUncomparedAnswers';
  checkTransaction(tx, where);
  if (input.operations.length === 0 || !input.operations.every((o) => isMoneyOperation(o))) {
    throw new TypeError(`${where}: operations must name money calls`);
  }
  return readAnswersPage(tx, LIST_UNCOMPARED_ANSWERS_SQL, input.operations, input, where);
}

/** Internal: one page of a list statement, for `listUncomparedAnswers` and `listUncomparedRecords`. */
export async function readAnswersPage(
  tx: Transaction,
  sql: string,
  operations: readonly string[],
  input: { readonly savedBefore: Date; readonly limit: number; readonly after?: string | null },
  where: string,
): Promise<UncomparedAnswersPage> {
  if (!Number.isInteger(input.limit) || input.limit < 1) {
    throw new TypeError(`${where}: limit must be a positive integer`);
  }
  // the cursor keeps the database's own text of the instant: a Date would drop its microseconds
  const [savedAt = null, operationId = null] = input.after?.split('|') ?? [];
  const { rows } = await tx.query<AnswerRow & { readonly cursor: string }>(sql, [
    operations,
    input.savedBefore,
    savedAt,
    operationId,
    input.limit,
  ]);
  return Object.freeze({
    answers: rows.map(uncompared),
    next: rows.length < input.limit ? null : (rows.at(-1)?.cursor ?? null),
  });
}
