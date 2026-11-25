import { createHash } from 'node:crypto';

import { type Money, isMoney, money, toWire } from '@fixora/money';
import {
  PROVIDER_OUTCOME_UNKNOWN,
  type ProviderCallContext,
  type ProviderFailureCode,
  isProviderFailure,
  isProviderLabel,
} from '@fixora/platform-adapters';
import type { Transaction } from '@fixora/platform-database';
import { isWebhookProvider } from '@fixora/platform-webhooks';
import { isRecord } from '@fixora/shared-types';

import {
  InvalidAnswer,
  isProviderReference,
  readCustomerReferenceAnswer,
  readMoneyCallAnswer,
  readPayeeOnboardingAnswer,
  readPaymentEntry,
} from './answers.js';
import { type PaymentProviderFact, mintPaymentFact } from './facts.js';
import {
  MONEY_OPERATION_SUBJECT,
  type MoneyCallAnswer,
  type MoneyOperation,
  type MutatingAnswers,
  type MutatingInputs,
  type MutatingOperation,
  type PaymentProviders,
  isMoneyOperation,
  isMutatingOperation,
} from './ports.js';
import { type PaymentStatusRead, isPaymentStatusRead } from './reads.js';
import {
  COMPLETE_CALL_SQL,
  INSERT_AMOUNT_SQL,
  INSERT_CLAIM_SQL,
  LOCK_CALL_SQL,
  READ_AMOUNTS_SQL,
  READ_CALL_SQL,
  RECLAIM_SQL,
  RESOLVE_CALL_SQL,
} from './sql.js';

/**
 * The provider-call record of ADR-0019 (Proposed; OD-W6-24), FIX-COM-006 plan D-5:
 *
 * 1. `claimPaymentCall(tx, request)` in a transaction that commits BEFORE the call (PC-3);
 * 2. `dispatchPaymentCall(providers, claim, context)` with no transaction open (PC-4);
 * 3. `completePaymentCall(tx, dispatched)` in the transaction that may also apply the owning domain's
 *    effect (PC-4);
 * 4. for an unknown outcome, `resolvePaymentCall(tx, operationId, read)` from a provider status read,
 *    never a retry (PC-5).
 *
 * Every statement runs in the caller's transaction; nothing here opens one, logs, or holds a handle.
 * A claim and a dispatched call are values this module registers, so a call cannot be dispatched
 * without a claim nor completed without having been dispatched. Programming errors are `TypeError`s
 * before any statement; outcomes the record decides are values, never new error codes.
 */

/** ADR-0019 PC-6: the claim's lease on the database clock; an adapter's deadline must be shorter. */
export const PAYMENT_CALL_LEASE_SECONDS = 120;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type PaymentCallRequest = {
  [O in MutatingOperation]: { readonly operation: O; readonly input: MutatingInputs[O] };
}[MutatingOperation];

export interface ClaimPaymentCallInput {
  /** The provider label of the composed port (`PaymentGateway.provider`). */
  readonly provider: string;
  readonly call: PaymentCallRequest;
}

/** A claimed call, ready to dispatch. Only `claimPaymentCall` creates one. */
export interface PaymentCallClaim {
  readonly operationId: string;
  readonly operation: MutatingOperation;
  readonly provider: string;
  readonly attempt: number;
  readonly call: PaymentCallRequest;
}

export type PaymentCallState =
  'IN_FLIGHT' | 'SUCCEEDED' | 'DECLINED' | 'PENDING' | 'NOT_APPLIED' | 'UNKNOWN';

/** What a recorded call says (PC-4, PC-8). Built from the record, so a replay returns the same. */
export type PaymentCallResult =
  | {
      readonly status: 'SUCCEEDED';
      readonly operationId: string;
      readonly operation: MutatingOperation;
      readonly providerReference: string;
      /** The confirmed fact of a money call; `null` for a call that moves no money. */
      readonly fact: PaymentProviderFact | null;
      /**
       * The validated answer, on the completion only. A replay returns `null`: the record keeps no
       * address or token (PC-8), so a caller needing them starts a new operation.
       */
      readonly answer: MutatingAnswers[MutatingOperation] | null;
    }
  | {
      readonly status: 'DECLINED';
      readonly operationId: string;
      readonly operation: MutatingOperation;
      readonly fact: PaymentProviderFact;
    }
  | {
      readonly status: 'PENDING';
      readonly operationId: string;
      readonly operation: MutatingOperation;
      readonly providerReference: string;
    }
  | {
      readonly status: 'NOT_APPLIED';
      readonly operationId: string;
      readonly operation: MutatingOperation;
      readonly code: 'PROVIDER_UNAVAILABLE' | 'PROVIDER_REJECTED';
      /** True for `PROVIDER_UNAVAILABLE`: the same operation id may be claimed again. */
      readonly retryable: boolean;
    }
  | {
      readonly status: 'UNKNOWN';
      readonly operationId: string;
      readonly operation: MutatingOperation;
      /** Why it is unknown; `null` for a row in flight past its lease (the caller never completed). */
      readonly code: 'PROVIDER_OUTCOME_UNKNOWN' | 'PROVIDER_INVALID_RESPONSE' | null;
      /** The unknown fact of a money call, for the owning domain's reconciliation; `null` otherwise. */
      readonly fact: PaymentProviderFact | null;
    };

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

const CLAIMS = new WeakSet<object>();
const DISPATCHED = new WeakSet<object>();

interface CallRow {
  readonly operation_id: string;
  readonly operation: string;
  readonly provider: string;
  readonly request_fingerprint: string;
  readonly state: PaymentCallState;
  readonly attempt: number;
  readonly failure_code: ProviderFailureCode | null;
  readonly provider_reference: string | null;
  readonly provider_occurred_at: Date | null;
  readonly settled_by: 'ANSWER' | 'READ' | null;
  readonly lease_lapsed: boolean;
  readonly [column: string]: unknown;
}

interface AmountRow {
  readonly role: 'ASKED' | 'ANSWERED';
  readonly currency: string;
  readonly amount_minor: string;
  readonly [column: string]: unknown;
}

function isTransaction(value: unknown): value is Transaction {
  return isRecord(value) && typeof value.query === 'function';
}

function assertTransaction(tx: unknown, where: string): asserts tx is Transaction {
  if (!isTransaction(tx)) throw new TypeError(`${where}: tx must be a Transaction`);
}

/** Canonical JSON of a request: keys sorted, `Money` as its wire object, `Date` as ISO text. */
function canonical(value: unknown): string {
  if (isMoney(value)) return canonical(toWire(value));
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (Array.isArray(value)) return `[${value.map((item) => canonical(item)).join(',')}]`;
  if (isRecord(value)) {
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** The SHA-256 of the canonical request: what a repeated claim must match (PC-3). */
export function paymentCallFingerprint(provider: string, call: PaymentCallRequest): string {
  return createHash('sha256')
    .update(canonical({ provider, operation: call.operation, input: call.input }))
    .digest('hex');
}

function askedAmount(call: PaymentCallRequest): Money | null {
  return isMoneyOperation(call.operation)
    ? (call.input as { readonly amount: Money }).amount
    : null;
}

function checkRequest(input: unknown, where: string): ClaimPaymentCallInput {
  if (!isRecord(input)) throw new TypeError(`${where}: input must be an object`);
  if (!isWebhookProvider(input.provider) || !isProviderLabel(input.provider)) {
    throw new TypeError(`${where}: provider must be a lower-case provider label`);
  }
  const call = input.call;
  if (!isRecord(call) || !isMutatingOperation(call.operation) || !isRecord(call.input)) {
    throw new TypeError(`${where}: call must be { operation, input } of a mutating operation`);
  }
  if (typeof call.input.operationId !== 'string' || !UUID.test(call.input.operationId)) {
    throw new TypeError(`${where}: call.input.operationId must be a lower-case uuid`);
  }
  if (isMoneyOperation(call.operation)) {
    const amount = call.input.amount;
    if (!isMoney(amount) || amount.amountMinor < 1n) {
      throw new TypeError(`${where}: a money call asks for a positive Money amount`);
    }
  }
  return input as unknown as ClaimPaymentCallInput;
}

async function amountsOf(
  tx: Transaction,
  operationId: string,
): Promise<{ asked: Money | null; answered: Money | null }> {
  const rows = (await tx.query<AmountRow>(READ_AMOUNTS_SQL, [operationId])).rows;
  const find = (role: AmountRow['role']): Money | null => {
    const row = rows.find((r) => r.role === role);
    return row === undefined ? null : money(BigInt(row.amount_minor), row.currency);
  };
  return { asked: find('ASKED'), answered: find('ANSWERED') };
}

function factOf(
  row: CallRow,
  operation: MoneyOperation,
  outcome: 'CONFIRMED' | 'DECLINED' | 'UNKNOWN',
  amounts: { asked: Money | null; answered: Money | null },
): PaymentProviderFact {
  return mintPaymentFact({
    subject: MONEY_OPERATION_SUBJECT[operation],
    outcome,
    providerReference: outcome === 'UNKNOWN' ? null : row.provider_reference,
    amount: outcome === 'UNKNOWN' ? null : amounts.answered,
    askedAmount: amounts.asked,
    occurredAt: outcome === 'UNKNOWN' ? null : row.provider_occurred_at,
    origin:
      row.settled_by === 'READ'
        ? { kind: 'PROVIDER_READ', operationId: row.operation_id }
        : { kind: 'PROVIDER_RESPONSE', operationId: row.operation_id },
  });
}

/** The result a row records; `answer` is the validated answer on a completion, `null` on a replay. */
async function resultOf(
  tx: Transaction,
  row: CallRow,
  answer: MutatingAnswers[MutatingOperation] | null,
): Promise<PaymentCallResult> {
  const operation = row.operation as MutatingOperation;
  const base = { operationId: row.operation_id, operation };
  const money = isMoneyOperation(operation);
  const amounts = money ? await amountsOf(tx, row.operation_id) : { asked: null, answered: null };
  const frozen = (value: PaymentCallResult): PaymentCallResult => Object.freeze(value);
  switch (row.state) {
    case 'SUCCEEDED':
      return frozen({
        status: 'SUCCEEDED',
        ...base,
        providerReference: row.provider_reference ?? '',
        fact: money ? factOf(row, operation, 'CONFIRMED', amounts) : null,
        answer,
      });
    case 'DECLINED':
      if (!money) throw new Error('resultOf: only a money call can be declined');
      return frozen({
        status: 'DECLINED',
        ...base,
        fact: factOf(row, operation, 'DECLINED', amounts),
      });
    case 'PENDING':
      return frozen({
        status: 'PENDING',
        ...base,
        providerReference: row.provider_reference ?? '',
      });
    case 'NOT_APPLIED': {
      const code =
        row.failure_code === 'PROVIDER_REJECTED' ? 'PROVIDER_REJECTED' : 'PROVIDER_UNAVAILABLE';
      return frozen({
        status: 'NOT_APPLIED',
        ...base,
        code,
        retryable: code === 'PROVIDER_UNAVAILABLE',
      });
    }
    case 'UNKNOWN':
    case 'IN_FLIGHT': {
      const code =
        row.failure_code === 'PROVIDER_OUTCOME_UNKNOWN' ||
        row.failure_code === 'PROVIDER_INVALID_RESPONSE'
          ? row.failure_code
          : null;
      return frozen({
        status: 'UNKNOWN',
        ...base,
        code,
        fact: money ? factOf(row, operation, 'UNKNOWN', amounts) : null,
      });
    }
  }
}

function mintClaim(row: CallRow, input: ClaimPaymentCallInput): PaymentCallClaim {
  const claim = Object.freeze({
    operationId: row.operation_id,
    operation: input.call.operation,
    provider: input.provider,
    attempt: row.attempt,
    call: input.call,
  });
  CLAIMS.add(claim);
  return claim;
}

/**
 * PC-3. Claims an operation id before the call, in the caller's transaction, which must commit before
 * `dispatchPaymentCall`. A new id is inserted `IN_FLIGHT` with its lease and the asked amount; an
 * existing id is answered from its row without dispatching, except a `PROVIDER_UNAVAILABLE` row,
 * which is claimed again as the next attempt.
 */
export async function claimPaymentCall(
  tx: Transaction,
  input: ClaimPaymentCallInput,
): Promise<ClaimOutcome> {
  assertTransaction(tx, 'claimPaymentCall');
  const request = checkRequest(input, 'claimPaymentCall');
  const { operationId } = request.call.input;
  const fingerprint = paymentCallFingerprint(request.provider, request.call);
  const inserted = await tx.query(INSERT_CLAIM_SQL, [
    operationId,
    request.call.operation,
    request.provider,
    fingerprint,
    PAYMENT_CALL_LEASE_SECONDS,
  ]);
  const row = (await tx.query<CallRow>(LOCK_CALL_SQL, [operationId])).rows[0];
  if (row === undefined) throw new Error('claimPaymentCall: the claimed row is not readable');
  if (inserted.rowCount === 1) {
    const asked = askedAmount(request.call);
    if (asked !== null) {
      await tx.query(INSERT_AMOUNT_SQL, [
        operationId,
        'ASKED',
        asked.currency,
        asked.amountMinor.toString(),
      ]);
    }
    return Object.freeze({ kind: 'DISPATCH', claim: mintClaim(row, request) });
  }
  if (
    row.request_fingerprint !== fingerprint ||
    row.operation !== request.call.operation ||
    row.provider !== request.provider
  ) {
    return MISMATCH;
  }
  if (row.state === 'IN_FLIGHT') {
    return row.lease_lapsed
      ? Object.freeze({ kind: 'RECONCILE', result: await resultOf(tx, row, null) })
      : IN_PROGRESS;
  }
  if (row.state === 'UNKNOWN') {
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
    return Object.freeze({ kind: 'DISPATCH', claim: mintClaim({ ...row, attempt }, request) });
  }
  return Object.freeze({ kind: 'RECORDED', result: await resultOf(tx, row, null) });
}

const MISMATCH: ClaimOutcome = Object.freeze({ kind: 'MISMATCH' });
const IN_PROGRESS: ClaimOutcome = Object.freeze({ kind: 'IN_PROGRESS' });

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
  providers: PaymentProviders,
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
 * PC-4. Calls the provider for a claim, with no transaction open, and validates the answer. Never
 * throws for the provider's sake: a provider failure is returned as its code; an answer that does not
 * satisfy the port contract is `PROVIDER_INVALID_RESPONSE`; any other thrown value is
 * `PROVIDER_OUTCOME_UNKNOWN`, because the call may have been sent. A cancellation already signalled
 * before dispatch sends nothing and is returned as `PROVIDER_UNAVAILABLE` (not reached), so the same
 * operation id may be claimed again.
 */
export async function dispatchPaymentCall(
  providers: PaymentProviders,
  claim: PaymentCallClaim,
  context: ProviderCallContext,
): Promise<DispatchedPaymentCall> {
  if (!CLAIMS.has(claim)) {
    throw new TypeError('dispatchPaymentCall: claim must be one claimPaymentCall returned');
  }
  if (
    !isRecord(providers) ||
    !isRecord(providers.gateway) ||
    !isRecord(providers.payouts) ||
    providers.gateway.provider !== claim.provider ||
    providers.payouts.provider !== claim.provider
  ) {
    throw new TypeError('dispatchPaymentCall: providers must be the ports of the claimed provider');
  }
  // one claim, one dispatch: a claim cannot send a second request under its attempt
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
      : (PROVIDER_OUTCOME_UNKNOWN.code as ProviderFailureCode);
    return mintDispatched({ claim, kind: 'FAILURE', code });
  }
  try {
    return mintDispatched({ claim, kind: 'ANSWER', answer: readAnswer(claim.operation, raw) });
  } catch (error) {
    if (!(error instanceof InvalidAnswer)) throw error;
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
    return {
      state: notApplied ? 'NOT_APPLIED' : 'UNKNOWN',
      code: dispatched.code,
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

/**
 * PC-4. Records a dispatched call's answer by compare-and-set on the row's state and attempt, in the
 * caller's transaction (which may also apply the owning domain's effect), and returns what the record
 * now says. A completion whose row has moved (resolved meanwhile) writes nothing and returns the
 * recorded result. The provider's own time and amount are stored; the answered amount of a money
 * call is the provider's, compared with the ask by the owning domain's rules, not here.
 */
export async function completePaymentCall(
  tx: Transaction,
  dispatched: DispatchedPaymentCall,
): Promise<PaymentCallResult> {
  assertTransaction(tx, 'completePaymentCall');
  if (!DISPATCHED.has(dispatched)) {
    throw new TypeError('completePaymentCall: dispatched must be one dispatchPaymentCall returned');
  }
  const { claim } = dispatched;
  const settled = settledState(dispatched);
  const updated = await tx.query(COMPLETE_CALL_SQL, [
    claim.operationId,
    claim.attempt,
    settled.state,
    settled.code,
    settled.reference,
    settled.occurredAt,
  ]);
  if (updated.rowCount === 1) {
    DISPATCHED.delete(dispatched);
    if (settled.answered !== null) {
      await tx.query(INSERT_AMOUNT_SQL, [
        claim.operationId,
        'ANSWERED',
        settled.answered.currency,
        settled.answered.amountMinor.toString(),
      ]);
    }
  }
  const row = (await tx.query<CallRow>(READ_CALL_SQL, [claim.operationId])).rows[0];
  if (row === undefined) throw new Error('completePaymentCall: the claimed row is missing');
  const answer = updated.rowCount === 1 && dispatched.kind === 'ANSWER' ? dispatched.answer : null;
  return resultOf(tx, row, answer);
}

export type ResolveOutcome =
  /** The read settled the call; the result carries the fact (origin `PROVIDER_READ`). */
  | { readonly kind: 'RESOLVED'; readonly result: PaymentCallResult }
  /** The read did not settle it (not found, pending, another subject or reference): still unknown. */
  | { readonly kind: 'UNRESOLVED' }
  /** The row is not open to resolution (settled, or in flight within its lease): its result. */
  | { readonly kind: 'NOT_OPEN'; readonly result: PaymentCallResult };

/**
 * PC-5. Resolves an unknown money call (a row `UNKNOWN`, or `IN_FLIGHT` past its lease) from a status
 * read of that operation, in the caller's transaction. Only a read that finds the operation's own
 * subject `SUCCEEDED` (with its amount) or `DECLINED` resolves it; absence and `PENDING` leave it
 * unknown for a person (OD-W6-25). A read naming another provider reference than one already recorded
 * does not resolve it either.
 */
export async function resolvePaymentCall(
  tx: Transaction,
  operationId: string,
  read: PaymentStatusRead,
): Promise<ResolveOutcome> {
  assertTransaction(tx, 'resolvePaymentCall');
  if (typeof operationId !== 'string' || !UUID.test(operationId)) {
    throw new TypeError('resolvePaymentCall: operationId must be a lower-case uuid');
  }
  if (!isPaymentStatusRead(read)) {
    throw new TypeError(
      'resolvePaymentCall: read must be one readPaymentStatus or readPayoutStatus returned',
    );
  }
  const row = (await tx.query<CallRow>(LOCK_CALL_SQL, [operationId])).rows[0];
  if (row === undefined)
    throw new TypeError('resolvePaymentCall: no call is recorded under this id');
  if (!isMoneyOperation(row.operation)) {
    throw new TypeError('resolvePaymentCall: only a money call is resolved by a status read');
  }
  const open = row.state === 'UNKNOWN' || (row.state === 'IN_FLIGHT' && row.lease_lapsed);
  if (!open) return Object.freeze({ kind: 'NOT_OPEN', result: await resultOf(tx, row, null) });
  if (row.provider !== read.provider) {
    throw new TypeError('resolvePaymentCall: the read must come from the provider of the call');
  }
  const answer = read.answer;
  const subject = MONEY_OPERATION_SUBJECT[row.operation];
  if (
    !answer.found ||
    answer.subject !== subject ||
    answer.status === 'PENDING' ||
    (row.provider_reference !== null && row.provider_reference !== answer.providerReference) ||
    !isProviderReference(answer.providerReference)
  ) {
    return UNRESOLVED;
  }
  await tx.query(RESOLVE_CALL_SQL, [
    operationId,
    answer.status,
    answer.providerReference,
    answer.occurredAt,
  ]);
  if (answer.amount !== null) {
    await tx.query(INSERT_AMOUNT_SQL, [
      operationId,
      'ANSWERED',
      answer.amount.currency,
      answer.amount.amountMinor.toString(),
    ]);
  }
  const resolved = (await tx.query<CallRow>(READ_CALL_SQL, [operationId])).rows[0];
  if (resolved === undefined) throw new Error('resolvePaymentCall: the row is missing');
  return Object.freeze({ kind: 'RESOLVED', result: await resultOf(tx, resolved, null) });
}

const UNRESOLVED: ResolveOutcome = Object.freeze({ kind: 'UNRESOLVED' });

/** The recorded result of an operation id, or `undefined` when none is recorded. */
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
