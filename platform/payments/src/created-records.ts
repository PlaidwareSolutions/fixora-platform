import { type ProviderCallContext, isProviderFailure } from '@fixora/platform-adapters';
import {
  AFTER_OUTSIDE,
  type Database,
  type Transaction,
  isInsideTransaction,
} from '@fixora/platform-database';
import { isRecord } from '@fixora/shared-types';

import { isProviderReference } from './answers.js';
import {
  type PaymentCallRequest,
  assertDatabase,
  paymentCallFingerprint,
  readOnlyHandle,
} from './calls.js';
import { type CreatedRecord, type RecordOperation, isRecordOperation } from './ports.js';
import { type RegisteredPaymentProviders, assertRegistered } from './providers.js';
import { keepListedRecord } from './record-answers.js';
import { type CallRow, type PaymentCallResult, isOpen, resultOf } from './record.js';
import {
  LOCK_REFERENCE_SQL,
  READ_CALL_SQL,
  REFERENCE_HELD_SQL,
  SETTLE_CREATED_RECORD_SQL,
} from './sql.js';

/**
 * G-COM-002-9 (ADR-0019, amendment 2026-12-24, part B, rule 1): a customer or a payee account was asked
 * for and the answer was lost. A person looks for the record that carries the operation id, and
 * confirms it when there is exactly one. Allowed at any time. Nobody types a reference: the one that is
 * confirmed is the one the provider lists again at that moment.
 *
 * The caller names the whole request, not only its id: the record keeps a fingerprint of it, so a
 * search on another payee's account is refused.
 */
export type RecordCallRequest = Extract<
  PaymentCallRequest,
  { readonly operation: RecordOperation }
>;

export type CreatedRecordSearch =
  /** Exactly one record carries the operation id: a person may confirm it. */
  | { readonly kind: 'FOUND'; readonly reference: string; readonly occurredAt: Date }
  /** None does. Never proof that none was made. */
  | { readonly kind: 'NONE' }
  /**
   * One does, but its reference is already recorded for another call, or the caller holds a record that
   * excludes it (`isHeld`). The mark on the provider's record can be edited by whoever holds the
   * account, so it does not outweigh Fixora's own record.
   */
  | { readonly kind: 'TAKEN' }
  /** More than one does: it stays with a person, and nothing changes. */
  | { readonly kind: 'SEVERAL' }
  /** The provider could not be read to the end: nothing is known. */
  | { readonly kind: 'UNREADABLE' }
  /** Another request is recorded under this id. */
  | { readonly kind: 'MISMATCH' }
  /**
   * The call is settled, or still in flight within its lease: its result. `conflict`: another call
   * holds the reference it answered with, or the provider lists another record under this id, so a
   * person decides.
   */
  | { readonly kind: 'NOT_OPEN'; readonly result: PaymentCallResult; readonly conflict: boolean };

export type ConfirmRecordOutcome =
  | { readonly kind: 'RECORDED'; readonly result: PaymentCallResult }
  /** The record looked for is not the one the provider lists now: nothing changed. */
  | { readonly kind: 'NOT_CONFIRMED'; readonly search: CreatedRecordSearch };

export interface CreatedRecordOptions {
  /**
   * Whether the caller's own tables hold this reference for someone else, or another one for the same
   * customer or payee: a record may be stored there without a provider call, which this package cannot
   * see. Asked on a read-only handle, and again just before the call is settled.
   */
  readonly isHeld?: (tx: Transaction, reference: string) => Promise<boolean>;
}

async function askHeld(
  tx: Transaction,
  { isHeld }: CreatedRecordOptions,
  reference: string,
): Promise<boolean> {
  if (isHeld === undefined) return false;
  const narrowed = readOnlyHandle(tx);
  try {
    return await isHeld(narrowed.handle, reference);
  } finally {
    narrowed.seal();
  }
}

/** The listed records, or `undefined` when the provider listed something that is not a record. */
function readRecords(value: unknown): readonly CreatedRecord[] | undefined {
  if (
    !Array.isArray(value) ||
    !value.every(
      (item: unknown) =>
        isRecord(item) &&
        isProviderReference(item.reference) &&
        item.occurredAt instanceof Date &&
        Number.isFinite(item.occurredAt.getTime()),
    )
  ) {
    return undefined;
  }
  return value as readonly CreatedRecord[];
}

const isTaken = async (
  tx: Transaction,
  provider: string,
  reference: string,
  operationId: string,
): Promise<boolean> =>
  (await tx.query(REFERENCE_HELD_SQL, [provider, reference, operationId])).rows.length > 0;

async function notOpen(tx: Transaction, row: CallRow, listed?: string) {
  const result = await resultOf(tx, row, null);
  const conflict =
    result.status === 'SUCCEEDED' &&
    ((listed !== undefined && listed !== result.providerReference) ||
      (await isTaken(tx, row.provider, result.providerReference, row.operation_id)));
  return Object.freeze({ kind: 'NOT_OPEN' as const, result, conflict });
}

/** Looks for the record a lost customer or payee call may have made. Changes nothing. */
export async function findCreatedRecord(
  database: Database,
  providers: RegisteredPaymentProviders,
  call: RecordCallRequest,
  context: ProviderCallContext,
  options: CreatedRecordOptions = {},
): Promise<CreatedRecordSearch> {
  return (await searchRecords(database, providers, call, context, options, false)).search;
}

/** The search, and every reference the provider listed. `settledToo`: also when the call has its answer. */
async function searchRecords(
  database: Database,
  providers: RegisteredPaymentProviders,
  call: RecordCallRequest,
  context: ProviderCallContext,
  options: CreatedRecordOptions,
  settledToo: boolean,
): Promise<{ readonly search: CreatedRecordSearch; readonly listed: readonly string[] }> {
  const ended = (search: CreatedRecordSearch, listed: readonly string[] = []) =>
    Object.freeze({ search: Object.freeze(search), listed });
  assertDatabase(database, 'findCreatedRecord');
  assertRegistered(providers, 'findCreatedRecord');
  if (!isRecordOperation(call.operation)) {
    throw new TypeError('findCreatedRecord: only a customer or a payee record can be looked for');
  }
  if (isInsideTransaction()) {
    throw new TypeError("findCreatedRecord: must not run inside a caller's transaction");
  }
  const { operationId } = call.input;
  const row = await database.transaction(
    async (tx) => (await tx.query<CallRow>(READ_CALL_SQL, [operationId])).rows[0],
  );
  if (row === undefined) {
    throw new TypeError('findCreatedRecord: no call is recorded under this id');
  }
  if (row.request_fingerprint !== paymentCallFingerprint(providers.provider, call)) {
    return ended({ kind: 'MISMATCH' });
  }
  if (!isOpen(row) && !(settledToo && row.state === 'SUCCEEDED')) {
    return ended(await database.transaction((tx) => notOpen(tx, row)));
  }
  const query = { operationId, notBefore: row.claimed_at };
  let records: readonly CreatedRecord[] | undefined;
  try {
    records = readRecords(
      call.operation === 'createCustomerReference'
        ? await providers.gateway.findCustomerReferences(
            { ...query, payeeReference: call.input.payeeReference },
            context,
          )
        : await providers.payouts.findPayees(query, context),
    );
  } catch (error) {
    // a defect of Fixora's own still throws
    if (!isProviderFailure(error)) throw error;
    return ended({ kind: 'UNREADABLE' });
  }
  if (records === undefined) return ended({ kind: 'UNREADABLE' });
  const listed = records.map((record) => record.reference);
  const [only] = records;
  if (only === undefined) return ended({ kind: 'NONE' });
  if (records.length > 1) return ended({ kind: 'SEVERAL' }, listed);
  const { reference } = only;
  const taken = await database.transaction(
    async (tx) =>
      (await isTaken(tx, row.provider, reference, operationId)) ||
      (await askHeld(tx, options, reference)),
    AFTER_OUTSIDE,
  );
  if (taken) return ended({ kind: 'TAKEN' }, listed);
  return ended({ kind: 'FOUND', reference, occurredAt: only.occurredAt }, listed);
}

/**
 * Records the one record a person confirmed, after looking again: only when the provider still lists
 * exactly one, created when the person was told (`seenAt`; a reference is never shown to anyone). By
 * compare-and-set, so an answer that arrived meanwhile stays, and never a reference that another call
 * holds, also when both are recorded at the same moment.
 *
 * When the call has its own answer, before the search or since, the provider is still asked: the person
 * saw a record, and it may be another one. Every listed record that differs from the answer is kept
 * (`record-answers.ts`, G-COM-002-28), and the outcome says `conflict`.
 */
export async function confirmCreatedRecord(
  database: Database,
  providers: RegisteredPaymentProviders,
  call: RecordCallRequest,
  seenAt: Date,
  context: ProviderCallContext,
  options: CreatedRecordOptions = {},
): Promise<ConfirmRecordOutcome> {
  const { search, listed } = await searchRecords(database, providers, call, context, options, true);
  if (search.kind !== 'FOUND' || search.occurredAt.getTime() !== seenAt.getTime()) {
    const settledAs = await database.transaction(async (tx) => {
      const now = (await tx.query<CallRow>(READ_CALL_SQL, [call.input.operationId])).rows[0];
      if (now?.state !== 'SUCCEEDED' || search.kind === 'MISMATCH') return undefined;
      // nothing is known about what the person saw: the answer is not taken as if it were that record
      if (search.kind === 'UNREADABLE') return search;
      const others = listed.filter((reference) => reference !== now.provider_reference);
      for (const reference of others) await keepListedRecord(tx, now.operation_id, reference);
      return notOpen(tx, now, others[0]);
    }, AFTER_OUTSIDE);
    return Object.freeze({ kind: 'NOT_CONFIRMED', search: settledAs ?? search });
  }
  const { operationId } = call.input;
  return database.transaction(async (tx) => {
    // a statement of its own: the settlement then sees what the holder of the lock before it wrote
    await tx.query(LOCK_REFERENCE_SQL, [providers.provider, search.reference]);
    const settled =
      !(await askHeld(tx, options, search.reference)) &&
      (
        await tx.query(SETTLE_CREATED_RECORD_SQL, [
          operationId,
          search.reference,
          search.occurredAt,
        ])
      ).rowCount === 1;
    const now = (await tx.query<CallRow>(READ_CALL_SQL, [operationId])).rows[0];
    if (now === undefined) throw new Error('confirmCreatedRecord: the row is missing');
    if (!settled && isOpen(now)) {
      return Object.freeze({
        kind: 'NOT_CONFIRMED' as const,
        search: Object.freeze({ kind: 'TAKEN' as const }),
      });
    }
    // G-COM-002-28: the caller tells a person in a later step, which can be lost
    if (!settled) await keepListedRecord(tx, operationId, search.reference);
    return Object.freeze(
      settled
        ? { kind: 'RECORDED' as const, result: await resultOf(tx, now, null) }
        : { kind: 'NOT_CONFIRMED' as const, search: await notOpen(tx, now, search.reference) },
    );
  }, AFTER_OUTSIDE);
}
