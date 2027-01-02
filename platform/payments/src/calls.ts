import { type Money, isMoney } from '@fixora/money';
import {
  type ProviderCallContext,
  type ProviderFailureCode,
  isProviderFailure,
  isProviderLabel,
} from '@fixora/platform-adapters';
import {
  AFTER_OUTSIDE,
  type Database,
  type QueryParam,
  type QueryRow,
  type Transaction,
  isInsideTransaction,
} from '@fixora/platform-database';
import { isWebhookProvider } from '@fixora/platform-webhooks';
import { isAppError } from '@fixora/platform-errors';
import { isRecord } from '@fixora/shared-types';

import {
  isProviderReference,
  readCustomerReferenceAnswer,
  readMoneyCallAnswer,
  readPayeeOnboardingAnswer,
  readPaymentEntry,
  readReleaseAuthorizationAnswer,
} from './answers.js';
import { keepOwnAnswer, readUncomparedAnswer } from './call-answers.js';
import { hasUncomparedRecord, keepRecordAnswer } from './record-answers.js';
import {
  MONEY_OPERATION_SUBJECT,
  type MoneyCallAnswer,
  type MutatingAnswers,
  type MutatingOperation,
  type ReleaseAuthorizationAnswer,
  type StatusReadScope,
  isMoneyOperation,
  isMutatingOperation,
  isRecordOperation,
} from './ports.js';
import { type RegisteredPaymentProviders, assertRegistered } from './providers.js';
import { readBoundStatus } from './reads.js';
import {
  type CallRow,
  type CallStandingRow,
  type PaymentCallResult,
  type PaymentCallState,
  amountsOf,
  isOpen,
  recordAmount,
  resultOf,
  sameMoney,
} from './record.js';
import {
  type PaymentCallRequest,
  namesTheAskedHold,
  paymentCallFingerprint,
} from './request-fingerprint.js';
import {
  COMPLETE_CALL_SQL,
  CONFIRM_OWN_ANSWER_SQL,
  INSERT_CLAIM_SQL,
  LOCK_CALL_SQL,
  READ_CALL_SQL,
  IN_REPEAT_WINDOW_SQL,
  LOCK_REFERENCE_SQL,
  REFERENCE_HELD_SQL,
  READ_CALL_STANDING_SQL,
  RECLAIM_SQL,
  RECLAIM_UNCLEAR_SQL,
  SETTLE_OPEN_CALL_SQL,
} from './sql.js';

export type { PaymentCallResult, PaymentCallState } from './record.js';
export { type PaymentCallRequest, paymentCallFingerprint } from './request-fingerprint.js';

/**
 * The provider-call protocol of ADR-0019 (Accepted 2026-11-25; OD-W6-24), FIX-COM-006 plan D-5, made structural
 * by the review (C5): `callPaymentProvider(database, providers, call, context)` is the one exported
 * way to call a provider. It runs, in this order and in transactions of its own,
 *
 * 1. the claim, committed before anything is sent (PC-3);
 * 2. the dispatch, with no transaction open (PC-4);
 * 3. the completion, committed whatever the owning domain later decides (PC-4, review A5/A6).
 *
 * The owning domain never shares these transactions (ADR-0011 T1 unchanged): it applies the fact the
 * result carries in its own later transaction, and after a crash it reads the same result back with
 * `readPaymentCall` (PC-8). An unknown outcome is settled only by `resolvePaymentCall`, from a status
 * read bound to that operation (PC-5). The step functions below are exported for this package's own
 * tests only; the package entry does not export them.
 */

/**
 * ADR-0019 PC-6: the claim's lease on the database clock, an engineering margin over the longest
 * adapter deadline (Part 2 asserts the deadline is shorter) and below the reconciliation cadence.
 * Safety never depends on it: a lapsed lease never re-sends anything; it only sends the call to
 * reconciliation.
 */
export const PAYMENT_CALL_LEASE_SECONDS = 120;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A claimed call, ready to dispatch. Only `claimPaymentCall` creates one. */
export interface PaymentCallClaim {
  readonly operationId: string;
  readonly operation: MutatingOperation;
  readonly provider: string;
  readonly attempt: number;
  readonly call: PaymentCallRequest;
  /** An earlier attempt's outcome is unknown, so a "not taken" now does not settle the call. */
  readonly afterUnclear: boolean;
}

export type ClaimOutcome =
  | { readonly kind: 'DISPATCH'; readonly claim: PaymentCallClaim }
  /** The same request was answered before: nothing is sent, the record answers (PC-8). */
  | { readonly kind: 'RECORDED'; readonly result: PaymentCallResult }
  /** Another request under the same operation id: a caller defect; nothing is sent. */
  | { readonly kind: 'MISMATCH' }
  /** The call is in flight within its lease. */
  | { readonly kind: 'IN_PROGRESS' }
  /** Unknown, or in flight past its lease: read the provider first, never retry (PC-5). */
  | { readonly kind: 'RECONCILE'; readonly result: PaymentCallResult };

/**
 * Options of `callPaymentProvider`. `beforeSend` runs inside the claim's transaction, only when the
 * claim will be dispatched (a new id, or the next attempt of a call the provider did not take), after
 * the claim's row is written and before it commits. It receives a read-only handle (a plain SELECT
 * only, sealed once it returns): it may read and lock the calling domain's own row and writes
 * nothing (ADR-0011 T1 is unchanged); it calls no provider. It throws to withhold the send: the claim is
 * rolled back, nothing is recorded or sent, and the error reaches the caller. Because the claim and
 * that check commit together, a domain that closes its ask under the same lock either sees the
 * claim (and leaves the ask open for the call's answer) or makes the check throw (FIX-COM-002 P3-7).
 */
export interface PaymentCallOptions {
  readonly beforeSend?: (tx: Transaction) => Promise<void>;
  /**
   * G-COM-002-9 (ADR-0019, amendment 2026-12-24, part B): a person asked for this call to be sent
   * again although its outcome is unknown. Only for a customer or a payee record, which move no money,
   * under the same id and with the same content, and only while the provider still remembers the id
   * (`PAYMENT_CALL_REPEAT_WINDOW_SECONDS`): otherwise the answer is `RECONCILE`, as without it.
   */
  readonly repeatUnclear?: boolean;
}

/** A statement `beforeSend` may run: a plain SELECT (a row lock included), never `SELECT ... INTO`. */
const READ_ONLY_SQL = /^\s*SELECT\b/i;
const SELECT_INTO_SQL = /\bINTO\b/i;
// One statement only: with no parameters the driver runs every statement in the string
const SECOND_STATEMENT_SQL = /;\s*\S/;

/**
 * ADR-0019 PC-4 amendment (2026-12-01): the handle `beforeSend` receives. It runs only a plain
 * SELECT on the claim's transaction (reading and locking rows), so the hook writes nothing; a
 * data-modifying statement, a `WITH` (which may hide one) or `SELECT ... INTO` is refused before it
 * reaches the connection, and the handle is sealed once the hook returns.
 */
export function readOnlyHandle(tx: Transaction): {
  readonly handle: Transaction;
  readonly seal: () => void;
} {
  let sealed = false;
  const handle: Transaction = Object.freeze({
    query<Row extends QueryRow = QueryRow>(sql: string, params?: readonly QueryParam[]) {
      if (sealed) {
        return Promise.reject(new TypeError('beforeSend: the claim handle is sealed'));
      }
      if (
        typeof sql !== 'string' ||
        !READ_ONLY_SQL.test(sql) ||
        SELECT_INTO_SQL.test(sql) ||
        SECOND_STATEMENT_SQL.test(sql)
      ) {
        return Promise.reject(
          new TypeError('beforeSend: only a SELECT may run in the claim; it writes nothing'),
        );
      }
      return tx.query<Row>(sql, params);
    },
  });
  return {
    handle,
    seal: () => {
      sealed = true;
    },
  };
}

/** What `callPaymentProvider` returns: the recorded result, or why nothing was sent. */
export type CallOutcome =
  | {
      readonly kind: 'RESULT';
      readonly result: PaymentCallResult;
      /**
       * True when the result was answered from the record rather than written now: a repeated call
       * of an answered operation, a completion retried after a commit that did land, or a row
       * settled meanwhile. `answer` is then `null`.
       */
      readonly replayed: boolean;
      /** The answer disagrees with a settlement the record received meanwhile: to a person. */
      readonly conflict: boolean;
      /**
       * G-COM-002-9: only for a repeat of an unclear call that the provider did not take, or refused.
       * The result stays `UNKNOWN`, because this says nothing about the earlier request.
       */
      readonly repeat?: 'NOT_TAKEN' | 'REFUSED';
    }
  | { readonly kind: 'MISMATCH' }
  | { readonly kind: 'IN_PROGRESS' }
  | { readonly kind: 'RECONCILE'; readonly result: PaymentCallResult };

const CLAIMS = new WeakSet<object>();
const DISPATCHED = new WeakSet<object>();

/** A transaction handle: it runs statements and is not a `Database` (FIX-COM-004 Part 3 review m-8). */
function isTransaction(value: unknown): value is Transaction {
  return (
    isRecord(value) && typeof value.query === 'function' && typeof value.transaction !== 'function'
  );
}

export function assertTransaction(tx: unknown, where: string): asserts tx is Transaction {
  if (!isTransaction(tx)) throw new TypeError(`${where}: tx must be a Transaction`);
}

export function assertDatabase(database: unknown, where: string): asserts database is Database {
  if (!isRecord(database) || typeof database.transaction !== 'function') {
    throw new TypeError(`${where}: database must be a Database`);
  }
}

function askedAmount(call: PaymentCallRequest): Money | null {
  return isMoneyOperation(call.operation)
    ? (call.input as { readonly amount: Money }).amount
    : null;
}

function checkRequest(provider: unknown, call: unknown, where: string): PaymentCallRequest {
  if (!isWebhookProvider(provider) || !isProviderLabel(provider)) {
    throw new TypeError(`${where}: provider must be a lower-case provider label`);
  }
  if (!isRecord(call) || !isMutatingOperation(call.operation) || !isRecord(call.input)) {
    throw new TypeError(`${where}: call must be { operation, input } of a mutating operation`);
  }
  if (typeof call.input.operationId !== 'string' || !UUID.test(call.input.operationId)) {
    throw new TypeError(`${where}: call.input.operationId must be a lower-case uuid`);
  }
  // G-COM-002-1 (ADR-0021 SC-3 item 1): the customer is created on the payee's account
  if (
    call.operation === 'createCustomerReference' &&
    !isProviderReference(call.input.payeeReference)
  ) {
    throw new TypeError(`${where}: createCustomerReference names the payee's provider reference`);
  }
  if (isMoneyOperation(call.operation)) {
    const amount = call.input.amount;
    if (!isMoney(amount) || amount.amountMinor < 1n) {
      throw new TypeError(`${where}: a money call asks for a positive Money amount`);
    }
    // FIX-COM-006 P2-D3 (ADR-0021 SC-3 item 3): a capture carries Commerce's platform fee
    if (call.operation === 'capture') {
      const fee = call.input.platformFee;
      if (
        !isMoney(fee) ||
        fee.currency !== amount.currency ||
        fee.amountMinor < 0n ||
        fee.amountMinor > amount.amountMinor
      ) {
        throw new TypeError(
          `${where}: a capture names its platform fee, in the amount's currency, from zero to the amount`,
        );
      }
    }
  }
  return call as unknown as PaymentCallRequest;
}

function mintClaim(
  row: CallRow,
  provider: string,
  call: PaymentCallRequest,
  afterUnclear = false,
): PaymentCallClaim {
  const claim = Object.freeze({
    operationId: row.operation_id,
    operation: call.operation,
    provider,
    attempt: row.attempt,
    call,
    afterUnclear,
  });
  CLAIMS.add(claim);
  return claim;
}

const MISMATCH = Object.freeze({ kind: 'MISMATCH' as const });
const IN_PROGRESS = Object.freeze({ kind: 'IN_PROGRESS' as const });

/**
 * PC-3 (internal step). Claims an operation id in the given transaction, which must commit before the
 * dispatch. A new id is inserted `IN_FLIGHT` with its lease and the asked amount; an existing id is
 * answered from its row without dispatching, except a `PROVIDER_UNAVAILABLE` row, which is claimed
 * again as the next attempt, and, when `repeatUnclear` asks for it, a customer or payee call whose
 * outcome is unknown, inside the window.
 */
export async function claimPaymentCall(
  tx: Transaction,
  input: {
    readonly provider: string;
    readonly call: PaymentCallRequest;
    readonly repeatUnclear?: boolean;
  },
): Promise<ClaimOutcome> {
  assertTransaction(tx, 'claimPaymentCall');
  if (!isRecord(input)) throw new TypeError('claimPaymentCall: input must be an object');
  const call = checkRequest(input.provider, input.call, 'claimPaymentCall');
  const provider = input.provider;
  const { operationId } = call.input;
  const fingerprint = paymentCallFingerprint(provider, call);
  const inserted = await tx.query(INSERT_CLAIM_SQL, [
    operationId,
    call.operation,
    provider,
    fingerprint,
    PAYMENT_CALL_LEASE_SECONDS,
  ]);
  const row = (await tx.query<CallRow>(LOCK_CALL_SQL, [operationId])).rows[0];
  if (row === undefined) throw new Error('claimPaymentCall: the claimed row is not readable');
  if (inserted.rowCount === 1) {
    const asked = askedAmount(call);
    if (asked !== null) await recordAmount(tx, operationId, 'ASKED', asked);
    return Object.freeze({ kind: 'DISPATCH', claim: mintClaim(row, provider, call) });
  }
  if (
    row.request_fingerprint !== fingerprint ||
    row.operation !== call.operation ||
    row.provider !== provider
  ) {
    return MISMATCH;
  }
  if (row.state === 'IN_FLIGHT' && !row.lease_lapsed) return IN_PROGRESS;
  if (isOpen(row)) {
    if (input.repeatUnclear === true && isRecordOperation(call.operation)) {
      const repeated = await tx.query<{ attempt: number }>(RECLAIM_UNCLEAR_SQL, [
        operationId,
        row.attempt,
        PAYMENT_CALL_LEASE_SECONDS,
        PAYMENT_CALL_REPEAT_WINDOW_SECONDS,
      ]);
      const attempt = repeated.rows[0]?.attempt;
      if (attempt !== undefined) {
        return Object.freeze({
          kind: 'DISPATCH',
          claim: mintClaim({ ...row, attempt }, provider, call, true),
        });
      }
    }
    return Object.freeze({ kind: 'RECONCILE', result: await resultOf(tx, row, null) });
  }
  if (row.state === 'NOT_APPLIED' && row.failure_code === 'PROVIDER_UNAVAILABLE') {
    const again = await tx.query<{ attempt: number }>(RECLAIM_SQL, [
      operationId,
      row.attempt,
      PAYMENT_CALL_LEASE_SECONDS,
    ]);
    const attempt = again.rows[0]?.attempt;
    if (attempt === undefined) throw new Error('claimPaymentCall: the locked row did not move');
    return Object.freeze({
      kind: 'DISPATCH',
      claim: mintClaim({ ...row, attempt }, provider, call),
    });
  }
  return Object.freeze({ kind: 'RECORDED', result: await resultOf(tx, row, null) });
}

/** A dispatched call: the validated answer, or the provider failure code. Only dispatch creates one. */
export type DispatchedPaymentCall =
  | {
      readonly claim: PaymentCallClaim;
      readonly kind: 'ANSWER';
      readonly answer: MutatingAnswers[MutatingOperation];
    }
  | {
      readonly claim: PaymentCallClaim;
      readonly kind: 'FAILURE';
      readonly code: ProviderFailureCode;
    };

function invoke(
  providers: RegisteredPaymentProviders,
  call: PaymentCallRequest,
  context: ProviderCallContext,
): Promise<unknown> {
  switch (call.operation) {
    case 'createCustomerReference':
      return providers.gateway.createCustomerReference(call.input, context);
    case 'createPaymentEntry':
      return providers.gateway.createPaymentEntry(call.input, context);
    case 'authorize':
      return providers.gateway.authorize(call.input, context);
    case 'adjustAuthorization':
      return providers.gateway.adjustAuthorization(call.input, context);
    case 'replaceAuthorization':
      return providers.gateway.replaceAuthorization(call.input, context);
    case 'releaseAuthorization':
      return providers.gateway.releaseAuthorization(call.input, context);
    case 'capture':
      return providers.gateway.capture(call.input, context);
    case 'refund':
      return providers.gateway.refund(call.input, context);
    case 'onboardPayee':
      return providers.payouts.onboardPayee(call.input, context);
    case 'createPayout':
      return providers.payouts.createPayout(call.input, context);
  }
}

function readAnswer(
  operation: MutatingOperation,
  value: unknown,
): MutatingAnswers[MutatingOperation] {
  switch (operation) {
    case 'createCustomerReference':
      return readCustomerReferenceAnswer(value);
    case 'createPaymentEntry':
      return readPaymentEntry(value);
    case 'onboardPayee':
      return readPayeeOnboardingAnswer(value);
    case 'releaseAuthorization':
      return readReleaseAuthorizationAnswer(value);
    default:
      return readMoneyCallAnswer(value);
  }
}

function mintDispatched(value: DispatchedPaymentCall): DispatchedPaymentCall {
  const frozen = Object.freeze(value);
  DISPATCHED.add(frozen);
  return frozen;
}

/**
 * PC-4 (internal step). Calls the provider for a claim and validates the answer. Never throws for the
 * provider's sake (review minor): a provider failure is returned as its code; any answer that does
 * not pass validation, for whatever reason, is `PROVIDER_INVALID_RESPONSE`; any other thrown value is
 * `PROVIDER_OUTCOME_UNKNOWN`, because the call may have been sent. A cancellation already signalled
 * before dispatch sends nothing and is `PROVIDER_UNAVAILABLE` (not sent), so the same operation id may
 * be claimed again. One claim is dispatched once.
 */
export async function dispatchPaymentCall(
  providers: RegisteredPaymentProviders,
  claim: PaymentCallClaim,
  context: ProviderCallContext,
): Promise<DispatchedPaymentCall> {
  if (!CLAIMS.has(claim)) {
    throw new TypeError('dispatchPaymentCall: claim must be one claimPaymentCall returned');
  }
  assertRegistered(providers, 'dispatchPaymentCall');
  if (providers.provider !== claim.provider) {
    throw new TypeError('dispatchPaymentCall: providers must be the ports of the claimed provider');
  }
  CLAIMS.delete(claim);
  if (context.cancellation.aborted) {
    return mintDispatched({ claim, kind: 'FAILURE', code: 'PROVIDER_UNAVAILABLE' });
  }
  let raw: unknown;
  try {
    raw = await invoke(providers, claim.call, context);
  } catch (error) {
    const code: ProviderFailureCode = isProviderFailure(error)
      ? (error.code as ProviderFailureCode)
      : 'PROVIDER_OUTCOME_UNKNOWN';
    return mintDispatched({ claim, kind: 'FAILURE', code });
  }
  try {
    const answer = readAnswer(claim.operation, raw);
    // an answer about another hold is no answer about this one (`namesTheAskedHold`)
    if (
      claim.call.operation === 'releaseAuthorization' &&
      (answer as ReleaseAuthorizationAnswer).providerReference !==
        claim.call.input.authorizationReference
    ) {
      return mintDispatched({ claim, kind: 'FAILURE', code: 'PROVIDER_INVALID_RESPONSE' });
    }
    return mintDispatched({ claim, kind: 'ANSWER', answer });
  } catch {
    return mintDispatched({ claim, kind: 'FAILURE', code: 'PROVIDER_INVALID_RESPONSE' });
  }
}

function settledState(dispatched: DispatchedPaymentCall): {
  state: PaymentCallState;
  code: ProviderFailureCode | null;
  reference: string | null;
  occurredAt: Date | null;
  answered: Money | null;
} {
  if (dispatched.kind === 'FAILURE') {
    const notApplied =
      dispatched.code === 'PROVIDER_UNAVAILABLE' || dispatched.code === 'PROVIDER_REJECTED';
    // G-COM-002-9: "not taken" is about this attempt only; the earlier one may have made the record,
    // so the call stays unknown and can never be claimed again without the window
    const stillUnclear = notApplied && dispatched.claim.afterUnclear;
    return {
      state: notApplied && !stillUnclear ? 'NOT_APPLIED' : 'UNKNOWN',
      code: stillUnclear ? 'PROVIDER_OUTCOME_UNKNOWN' : dispatched.code,
      reference: null,
      occurredAt: null,
      answered: null,
    };
  }
  const answer = dispatched.answer as unknown as Record<string, unknown>;
  switch (dispatched.claim.operation) {
    case 'createCustomerReference':
      return {
        state: 'SUCCEEDED',
        code: null,
        reference: answer.customerReference as string,
        occurredAt: answer.occurredAt as Date,
        answered: null,
      };
    case 'createPaymentEntry':
      return {
        state: 'SUCCEEDED',
        code: null,
        reference: answer.entryReference as string,
        occurredAt: null,
        answered: null,
      };
    case 'onboardPayee':
      return {
        state: 'SUCCEEDED',
        code: null,
        reference: answer.payeeReference as string,
        occurredAt: answer.occurredAt as Date,
        answered: null,
      };
    default: {
      const m = dispatched.answer as MoneyCallAnswer;
      return {
        state: m.status,
        code: null,
        reference: m.providerReference,
        occurredAt: m.occurredAt,
        answered: m.amount,
      };
    }
  }
}

/** ADR-0023 RH-9: what a release's answer said of the hold; `null` for every other dispatched call. */
function holdAlreadyEnded(dispatched: DispatchedPaymentCall): boolean | null {
  if (dispatched.kind !== 'ANSWER' || dispatched.claim.operation !== 'releaseAuthorization') {
    return null;
  }
  return (dispatched.answer as ReleaseAuthorizationAnswer).holdAlreadyEnded ?? null;
}

/**
 * PC-4 (internal step). Records a dispatched call's answer by compare-and-set on the row's state and
 * attempt and returns what the record now says. A repeated completion (a retry after the completing
 * transaction failed: review A6) and a completion whose row has moved meanwhile write nothing and
 * return the recorded result; so the dispatched answer is never consumed here.
 */
export async function completePaymentCall(
  tx: Transaction,
  dispatched: DispatchedPaymentCall,
): Promise<PaymentCallResult> {
  return (await completeWithConflict(tx, dispatched)).result;
}

/**
 * G-COM-002-9: whether an answered customer or payee call names a reference that another call holds
 * too. Its first answer said so once; a caller that stopped there must hear it again.
 */
async function isHeldElsewhere(
  database: Database,
  call: PaymentCallRequest,
  provider: string,
  result: PaymentCallResult,
): Promise<boolean> {
  if (!isRecordOperation(call.operation) || result.status !== 'SUCCEEDED') return false;
  const { rows } = await database.transaction((tx) =>
    tx.query(REFERENCE_HELD_SQL, [provider, result.providerReference, call.input.operationId]),
  );
  return rows.length > 0;
}

/** How a repeat of an unclear call ended when the provider did nothing with it (G-COM-002-9). */
function repeatEnd(dispatched: DispatchedPaymentCall): 'NOT_TAKEN' | 'REFUSED' | undefined {
  if (dispatched.kind !== 'FAILURE' || !dispatched.claim.afterUnclear) return undefined;
  if (dispatched.code === 'PROVIDER_UNAVAILABLE') return 'NOT_TAKEN';
  return dispatched.code === 'PROVIDER_REJECTED' ? 'REFUSED' : undefined;
}

/**
 * Second review m3: when the compare-and-set misses because the row was settled meanwhile (a joined
 * webhook or a bound read), the dispatched answer is compared with the record: a different state,
 * reference or amount is a conflict, which reaches a person (ADR-0019 PC-9 fallback).
 */
function answerConflicts(
  dispatched: DispatchedPaymentCall,
  row: CallRow,
  answered: Money | null,
): boolean {
  const settled = settledState(dispatched);
  // G-COM-002-28: a refusal of a customer or payee call names no second record
  if (isRecordOperation(dispatched.claim.operation) && settled.reference === null) return false;
  // G-COM-002-9: a repeat of an unclear call answered first; the earlier attempt's late answer names
  // another record, so the provider made two
  if (row.settled_by === 'ANSWER' && row.attempt !== dispatched.claim.attempt) {
    return settled.reference !== null && settled.reference !== row.provider_reference;
  }
  if (row.settled_by !== 'READ' && row.settled_by !== 'EVENT' && row.settled_by !== 'EARLY_EVENT') {
    return false;
  }
  // third review minor 2: an answer that itself is unknown cannot disagree with anything
  if (settled.state === 'UNKNOWN') return false;
  // FIX-COM-002 Part 14 (P14-D4; ADR-0019 PC-9, clarification 2026-12-24): "pending" is no result yet,
  // so it does not disagree with one unless it names another reference or another amount
  const pending = settled.state === 'PENDING';
  if (!pending && settled.state !== row.state) return true;
  if (settled.reference !== null && settled.reference !== row.provider_reference) return true;
  if (settled.answered === null || (pending && answered === null)) return false;
  return !sameMoney(answered, settled.answered);
}

/** Internal step (exported for this package's tests): the completion with its conflict check. */
export async function completeWithConflict(
  tx: Transaction,
  dispatched: DispatchedPaymentCall,
): Promise<{
  readonly result: PaymentCallResult;
  readonly conflict: boolean;
  readonly applied: boolean;
}> {
  assertTransaction(tx, 'completePaymentCall');
  if (!DISPATCHED.has(dispatched)) {
    throw new TypeError('completePaymentCall: dispatched must be one dispatchPaymentCall returned');
  }
  const { claim } = dispatched;
  const settled = settledState(dispatched);
  // G-COM-002-9: a person may have confirmed this very record for another call (its mark at the
  // provider can be edited). The call keeps its own answer, and a person hears of both
  let heldElsewhere = false;
  if (isRecordOperation(claim.operation) && settled.reference !== null) {
    await tx.query(LOCK_REFERENCE_SQL, [claim.provider, settled.reference]);
    const held = await tx.query(REFERENCE_HELD_SQL, [
      claim.provider,
      settled.reference,
      claim.operationId,
    ]);
    heldElsewhere = held.rows.length > 0;
  }
  const updated = await tx.query(COMPLETE_CALL_SQL, [
    claim.operationId,
    claim.attempt,
    settled.state,
    settled.code,
    settled.reference,
    settled.occurredAt,
    holdAlreadyEnded(dispatched),
  ]);
  if (updated.rowCount === 1 && settled.answered !== null) {
    await recordAmount(tx, claim.operationId, 'ANSWERED', settled.answered);
  }
  const row = (await tx.query<CallRow>(READ_CALL_SQL, [claim.operationId])).rows[0];
  if (row === undefined) throw new Error('completePaymentCall: the claimed row is missing');
  const answer = updated.rowCount === 1 && dispatched.kind === 'ANSWER' ? dispatched.answer : null;
  const conflict =
    heldElsewhere ||
    (updated.rowCount !== 1 &&
      answerConflicts(dispatched, row, (await amountsOf(tx, claim.operationId)).answered));
  // G-COM-002-13: kept with the completion, so nothing that fails after it can lose the answer
  await keepOwnAnswer(tx, claim, settled, conflict);
  // G-COM-002-28: a second, different customer or payee reference is kept too
  await keepRecordAnswer(tx, claim, settled.reference, row.provider_reference, conflict);
  if (updated.rowCount !== 1 && !conflict) {
    // G-COM-002-14: the answer says what the early webhook said, so the call has answered for itself.
    // The statement compares the state: an unknown or a pending answer says no such thing
    await tx.query(CONFIRM_OWN_ANSWER_SQL, [claim.operationId, claim.attempt, settled.state]);
  }
  return { result: await resultOf(tx, row, answer), conflict, applied: updated.rowCount === 1 };
}

/**
 * Second review m2: how many times the completion, which is idempotent (a compare-and-set), is tried
 * in-process before giving up to the lease (the row then reaches reconciliation). An engineering
 * constant of this package, not a business value.
 */
export const COMPLETION_ATTEMPTS = 3;

/** The database failures a completion is retried after (`@fixora/platform-database` codes). */
const RETRYABLE_COMPLETION_CODES: ReadonlySet<string> = new Set([
  'DATABASE_UNAVAILABLE',
  'DATABASE_COMMIT_UNKNOWN',
  'DATABASE_SERIALIZATION_FAILURE',
  // final check: DATABASE_STATEMENT_FAILED is deterministic for the same statement: not retried
]);

function isRetryableCompletionFailure(error: unknown): boolean {
  return isAppError(error) && RETRYABLE_COMPLETION_CODES.has(error.code);
}

function isCallContext(value: unknown): value is ProviderCallContext {
  return (
    isRecord(value) &&
    typeof value.correlationId === 'string' &&
    isRecord(value.cancellation) &&
    typeof value.cancellation.aborted === 'boolean'
  );
}

/**
 * The one exported way to call the payment provider (ADR-0019 PC-3, PC-4; review C5): claim in a
 * committed transaction of its own, dispatch with no transaction open, complete in another committed
 * transaction of its own, in that order. A repeated call of an answered operation answers from the
 * record without sending (`replayed`). The owning domain applies the result's fact in its own later
 * transaction; if that fails, `readPaymentCall` returns the same result.
 */
export async function callPaymentProvider(
  database: Database,
  providers: RegisteredPaymentProviders,
  call: PaymentCallRequest,
  context: ProviderCallContext,
  options: PaymentCallOptions = {},
): Promise<CallOutcome> {
  assertDatabase(database, 'callPaymentProvider');
  assertRegistered(providers, 'callPaymentProvider');
  // second review m4: a malformed context is refused before anything is claimed
  if (!isCallContext(context)) {
    throw new TypeError('callPaymentProvider: context must be a ProviderCallContext');
  }
  // second review m1: never inside a caller's transaction (PC-4: no transaction open across a call)
  if (isInsideTransaction()) {
    throw new TypeError("callPaymentProvider: must not run inside a caller's transaction");
  }
  const beforeSend = options.beforeSend;
  if (beforeSend !== undefined && typeof beforeSend !== 'function') {
    throw new TypeError('callPaymentProvider: beforeSend must be a function');
  }
  const claimed = await database.transaction(async (tx) => {
    const outcome = await claimPaymentCall(tx, {
      provider: providers.provider,
      call,
      repeatUnclear: options.repeatUnclear === true,
    });
    // advance race (FIX-COM-002 P3-7): the caller's last word before a send, in the claim's own
    // transaction; a throw rolls the claim back, so nothing is recorded and nothing is sent
    if (outcome.kind === 'DISPATCH' && beforeSend !== undefined) {
      const narrowed = readOnlyHandle(tx);
      try {
        await beforeSend(narrowed.handle);
      } finally {
        narrowed.seal();
      }
    }
    if (outcome.kind !== 'RECORDED') return outcome;
    // G-COM-002-13: a contradiction saved by an advance that stopped before anyone compared it
    const saved = isRecordOperation(call.operation)
      ? await hasUncomparedRecord(tx, outcome.result.operationId)
      : (await readUncomparedAnswer(tx, outcome.result.operationId))?.conflict === true;
    return Object.freeze({ ...outcome, conflict: saved });
  });
  if (claimed.kind === 'RECORDED') {
    return Object.freeze({
      kind: 'RESULT',
      result: claimed.result,
      replayed: true,
      conflict:
        claimed.conflict ||
        (await isHeldElsewhere(database, call, providers.provider, claimed.result)),
    });
  }
  if (claimed.kind !== 'DISPATCH') return claimed;
  const dispatched = await dispatchPaymentCall(providers, claimed.claim, context);
  let failure: unknown;
  for (let attempt = 1; attempt <= COMPLETION_ATTEMPTS; attempt += 1) {
    try {
      const { result, conflict, applied } = await database.transaction(
        (tx) => completeWithConflict(tx, dispatched),
        AFTER_OUTSIDE,
      );
      // final check m4: a completion whose update missed (a retry after a commit that did land, or
      // a row settled meanwhile) answers from the record, without the answer's unstored values
      const repeat = repeatEnd(dispatched);
      return Object.freeze({
        kind: 'RESULT',
        result,
        replayed: !applied,
        conflict,
        ...(repeat === undefined || !applied ? {} : { repeat }),
      });
    } catch (error) {
      failure = error;
      // third review minor 4: only a database failure is worth another try; a defect is not
      if (!isRetryableCompletionFailure(error)) throw error;
    }
  }
  // the row stays in flight; its lease lapses into reconciliation (PC-5), nothing is re-sent
  throw failure;
}

export type ResolveOutcome =
  /** A bound read settled the call; the fact's origin is `PROVIDER_READ` (ADR-0019 PC-5, A4). */
  | { readonly kind: 'RESOLVED'; readonly result: PaymentCallResult }
  /** The read did not settle it (not found, pending, another subject, reference or amount). */
  | { readonly kind: 'UNRESOLVED' }
  /** Only a money call can be resolved by a read; another stays with a person (PC-5). */
  | { readonly kind: 'NOT_RESOLVABLE' }
  /** The row is not open to resolution (settled, or in flight within its lease): its result. */
  | { readonly kind: 'NOT_OPEN'; readonly result: PaymentCallResult };

const UNRESOLVED = Object.freeze({ kind: 'UNRESOLVED' as const });

/**
 * PC-5 (review C3). Resolves an unknown money call from a status read BOUND to that operation: by the
 * provider reference the record already holds, or else by the operation id. Only a read that finds
 * the operation's own subject `SUCCEEDED` with exactly the asked amount, or `DECLINED`, settles the
 * record (in a transaction of its own, by compare-and-set); absence, `PENDING`, another subject,
 * another reference, another hold than the one a release asked to end, or another amount leave it
 * unknown for a person (OD-W6-25). A read-resolved fact
 * carries origin `PROVIDER_READ`, which the owning domain applies only after a person confirms it
 * (ADR-0019 PC-5a option B).
 *
 * FIX-COM-006 P2-D3 (ADR-0021 SC-7): a read by operation id carries `notBefore`, the record's own
 * claim time, and the caller's `scope`: the payee's account the call was made on and, for a refund,
 * the payment it refunds or, for a release, the hold it releases, each a reference the owning domain
 * recorded.
 */
export async function resolvePaymentCall(
  database: Database,
  providers: RegisteredPaymentProviders,
  operationId: string,
  context: ProviderCallContext,
  scope: StatusReadScope = {},
): Promise<ResolveOutcome> {
  assertDatabase(database, 'resolvePaymentCall');
  assertRegistered(providers, 'resolvePaymentCall');
  if (typeof operationId !== 'string' || !UUID.test(operationId)) {
    throw new TypeError('resolvePaymentCall: operationId must be a lower-case uuid');
  }
  // FIX-COM-004 Part 3 review m-1: a bound read is a provider call (PC-4, ADR-0011 T1)
  if (isInsideTransaction()) {
    throw new TypeError("resolvePaymentCall: must not run inside a caller's transaction");
  }
  const row = await database.transaction(async (tx) => {
    const found = (await tx.query<CallRow>(READ_CALL_SQL, [operationId])).rows[0];
    if (found === undefined) {
      throw new TypeError('resolvePaymentCall: no call is recorded under this id');
    }
    return found;
  });
  if (row.provider !== providers.provider) {
    throw new TypeError('resolvePaymentCall: the providers are not those of the call');
  }
  if (!isOpen(row)) {
    return Object.freeze({
      kind: 'NOT_OPEN',
      result: await database.transaction((tx) => resultOf(tx, row, null)),
    });
  }
  if (!isMoneyOperation(row.operation)) return Object.freeze({ kind: 'NOT_RESOLVABLE' });
  const subject = MONEY_OPERATION_SUBJECT[row.operation];
  const answer = await readBoundStatus(
    providers,
    subject,
    row.provider_reference === null
      ? // P2-D3 (ADR-0021 SC-7): the caller's recorded scope, and the claim time from the record
        { operationId, ...scope, notBefore: row.claimed_at }
      : { providerReference: row.provider_reference },
    context,
  );
  return database.transaction(async (tx) => {
    const asked = (await amountsOf(tx, operationId)).asked;
    if (
      !answer.found ||
      answer.subject !== subject ||
      answer.status === 'PENDING' ||
      !isProviderReference(answer.providerReference) ||
      (row.provider_reference !== null && row.provider_reference !== answer.providerReference) ||
      !namesTheAskedHold(row, asked, answer.providerReference) ||
      (answer.status === 'SUCCEEDED' && (asked === null || !sameMoney(answer.amount, asked)))
    ) {
      return UNRESOLVED;
    }
    const settled = await tx.query(SETTLE_OPEN_CALL_SQL, [
      operationId,
      answer.status,
      answer.providerReference,
      answer.occurredAt,
      'READ',
      null,
      null,
      false,
      answer.holdAlreadyEnded ?? null,
    ]);
    if (settled.rowCount === 1 && answer.amount !== null) {
      await recordAmount(tx, operationId, 'ANSWERED', answer.amount);
    }
    const now = (await tx.query<CallRow>(READ_CALL_SQL, [operationId])).rows[0];
    if (now === undefined) throw new Error('resolvePaymentCall: the row is missing');
    if (settled.rowCount !== 1) {
      return Object.freeze({ kind: 'NOT_OPEN', result: await resultOf(tx, now, null) });
    }
    return Object.freeze({ kind: 'RESOLVED', result: await resultOf(tx, now, null) });
  }, AFTER_OUTSIDE);
}

/**
 * The recorded result of an operation id, or `undefined` when none is recorded (PC-8): what the owning
 * domain reads back, in its own transaction, to apply a completed call's fact after a crash.
 */
export async function readPaymentCall(
  tx: Transaction,
  operationId: string,
): Promise<PaymentCallResult | undefined> {
  assertTransaction(tx, 'readPaymentCall');
  if (typeof operationId !== 'string' || !UUID.test(operationId)) {
    throw new TypeError('readPaymentCall: operationId must be a lower-case uuid');
  }
  const row = (await tx.query<CallRow>(READ_CALL_SQL, [operationId])).rows[0];
  return row === undefined ? undefined : resultOf(tx, row, null);
}

/** What a recorded call has said for itself (G-COM-002-14). */
export interface PaymentCallStanding {
  /**
   * The call's own answer, or `null` while there is none: in flight, unknown, or settled only by a
   * webhook or a read. A webhook's news becomes the call's own answer once the call answers the same.
   * `PENDING` is an answer, but not a result.
   */
  readonly ownAnswer: 'SUCCEEDED' | 'DECLINED' | 'PENDING' | 'NOT_APPLIED' | null;
  /**
   * The call may still answer: it is in flight, or only an early webhook settled it, and its caller is
   * within the lease. `false` once the caller answered or recorded an unknown outcome, also when a
   * later webhook or a read then settled the call, and once an answer that says something else than
   * the early webhook is kept (G-COM-002-13). One case errs on the side of waiting, to the end of
   * the lease: a webhook recorded while the call ran, which settled it only after the caller gave up.
   */
  readonly answerExpected: boolean;
  /**
   * Until when the latest attempt could answer (database clock): the end of its lease, or the earlier
   * moment it had answered or given up. What a person saw before this moment may have been too early.
   */
  readonly answerPossibleUntil: Date;
  /**
   * How many times the call was claimed: 1, and one more each time it was tried again: after
   * `PROVIDER_UNAVAILABLE`, or because a person asked to repeat an unclear one (`repeatUnclear`).
   * `ownAnswer` is the answer to the latest attempt only.
   */
  readonly attempts: number;
  /**
   * A status read, or a webhook after the answer was lost, settled the call. The owning domain applies
   * such an outcome only when a named person confirms it (ADR-0019 PC-5a).
   */
  readonly settledAfterLoss: boolean;
}

/**
 * G-COM-002-14: whether a call answered for itself. `readPaymentCall` cannot say it: a webhook that
 * beat the answer reads there as the call's own result, although the call may still answer something
 * else. The owning domain asks this before it sends another request of the same kind. `undefined` when
 * the operation id was never claimed. A read; it changes nothing.
 */
export async function readPaymentCallStanding(
  tx: Transaction,
  operationId: string,
): Promise<PaymentCallStanding | undefined> {
  assertTransaction(tx, 'readPaymentCallStanding');
  if (typeof operationId !== 'string' || !UUID.test(operationId)) {
    throw new TypeError('readPaymentCallStanding: operationId must be a lower-case uuid');
  }
  const row = (await tx.query<CallStandingRow>(READ_CALL_STANDING_SQL, [operationId])).rows[0];
  if (row === undefined) return undefined;
  const { state } = row;
  let ownAnswer: PaymentCallStanding['ownAnswer'] = null;
  if (state === 'NOT_APPLIED') ownAnswer = state;
  else if (state !== 'IN_FLIGHT' && state !== 'UNKNOWN' && row.settled_by === 'ANSWER') {
    ownAnswer = state;
  }
  return Object.freeze({
    ownAnswer,
    answerExpected: row.answer_expected,
    answerPossibleUntil: row.answer_until,
    attempts: row.attempt,
    settledAfterLoss: row.settled_by === 'READ' || row.settled_by === 'EVENT',
  });
}

/**
 * FIX-COM-004 Part 3 (plan P3-D7; G-COM-004-4): true only for a call recorded `IN_FLIGHT` whose
 * lease has not lapsed on the database clock. `readPaymentCall` answers such a call `UNKNOWN` like
 * one whose caller crashed; the owning domain asks this first, so a call still within its lease is
 * waited for rather than handed to a person. A read; it changes nothing.
 */
export async function isPaymentCallInLease(tx: Transaction, operationId: string): Promise<boolean> {
  assertTransaction(tx, 'isPaymentCallInLease');
  if (typeof operationId !== 'string' || !UUID.test(operationId)) {
    throw new TypeError('isPaymentCallInLease: operationId must be a lower-case uuid');
  }
  const row = (await tx.query<CallRow>(READ_CALL_SQL, [operationId])).rows[0];
  return row?.state === 'IN_FLIGHT' && !row.lease_lapsed;
}

/**
 * G-COM-005-9 (ADR-0019, amendment 2026-12-24, part A): how long after the FIRST claim of an operation
 * id the same request may be sent again when nobody knows more than that the provider did not take it.
 * The provider remembers the id for at least 24 hours; ending one hour earlier is engineering's choice.
 */
export const PAYMENT_CALL_REPEAT_WINDOW_SECONDS = 23 * 60 * 60;

/**
 * True while a recorded call is inside that window, on the database clock. A repeat does not restart it.
 * A read (it may run in `beforeSend`, the last moment before the send); it changes nothing.
 */
export async function isPaymentCallInRepeatWindow(
  tx: Transaction,
  operationId: string,
): Promise<boolean> {
  assertTransaction(tx, 'isPaymentCallInRepeatWindow');
  if (typeof operationId !== 'string' || !UUID.test(operationId)) {
    throw new TypeError('isPaymentCallInRepeatWindow: operationId must be a lower-case uuid');
  }
  const { rows } = await tx.query<{ in_window: boolean } & QueryRow>(IN_REPEAT_WINDOW_SQL, [
    operationId,
    PAYMENT_CALL_REPEAT_WINDOW_SECONDS,
  ]);
  return rows[0]?.in_window === true;
}
