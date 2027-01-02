import type { Money } from '@fixora/money';
import {
  PROVIDER_OUTCOME_UNKNOWN,
  type ProviderCallContext,
  isProviderFailure,
  providerFailure,
} from '@fixora/platform-adapters';
import { AFTER_OUTSIDE, type Database, type Transaction } from '@fixora/platform-database';
import { isRecord } from '@fixora/shared-types';

import {
  InvalidAnswer,
  invalidResponse,
  isProviderReference,
  isValidInstant,
  readDisputeListAnswer,
  readPayeeStatusAnswer,
  readPayoutListAnswer,
  readRefundListAnswer,
  readStatusAnswer,
} from './answers.js';
import {
  type PaymentFactAsk,
  type PaymentProviderFact,
  isPaymentProviderFact,
  mintPaymentFact,
} from './facts.js';
import {
  type DisputeListAnswer,
  FIXORA_INITIATED_SUBJECT_OPERATION,
  type PayeeStatusAnswer,
  type PaymentFactSubject,
  type PayoutListAnswer,
  type RefundListAnswer,
  type StatusAnswer,
  type StatusQuery,
  isFixoraInitiatedSubject,
} from './ports.js';
import { type RegisteredPaymentProviders, assertRegistered } from './providers.js';
import { type CallRow, amountsOf, needsConfirmationFor } from './record.js';
import { namesTheAskedHold } from './request-fingerprint.js';
import { JOIN_BY_REFERENCE_SQL, READ_CALL_SQL } from './sql.js';

/**
 * Provider status reads (ADR-0019 PC-5, PC-7): the reconciliation's view of the provider's own record.
 * A read changes nothing at the provider, so it carries no operation id and makes no call record. It
 * takes only registered providers (review C2), so an object shaped like a provider can never yield a
 * fact. A provider failure is thrown unchanged; an unusable answer is `PROVIDER_INVALID_RESPONSE`; any
 * other thrown value is `PROVIDER_OUTCOME_UNKNOWN`.
 */
const PAYOUT_SUBJECTS: readonly PaymentFactSubject[] = Object.freeze([
  'PAYOUT_RELEASE',
  'PAYOUT_PAID',
]);

/** One request to a port method whose answer is only validated. */
export async function guarded<T>(
  provider: string,
  operation: string,
  run: () => Promise<unknown>,
  read: (value: unknown) => T,
): Promise<T> {
  let raw: unknown;
  try {
    raw = await run();
  } catch (error) {
    if (isProviderFailure(error)) throw error;
    throw providerFailure(PROVIDER_OUTCOME_UNKNOWN, { provider, operation, cause: error });
  }
  try {
    return read(raw);
  } catch (error) {
    if (error instanceof InvalidAnswer) throw invalidResponse(provider, operation);
    throw error;
  }
}

function checkQuery(query: unknown, where: string): StatusQuery {
  if (
    !isRecord(query) ||
    !(
      isProviderReference(query.providerReference) ||
      (typeof query.operationId === 'string' && query.operationId !== '')
    )
  ) {
    throw new TypeError(`${where}: a read is bound to an operation id or a provider reference`);
  }
  // FIX-COM-006 P2-D3: what narrows a read by operation id is a recorded reference or instant
  for (const key of ['accountReference', 'paymentReference', 'customerReference'] as const) {
    if (query[key] !== undefined && !isProviderReference(query[key])) {
      throw new TypeError(`${where}: ${key} must be a provider reference`);
    }
  }
  if (query.notBefore !== undefined && !isValidInstant(query.notBefore)) {
    throw new TypeError(`${where}: notBefore must be a valid Date`);
  }
  return query as unknown as StatusQuery;
}

/**
 * Internal: a status read of one subject, bound to an operation id or a provider reference (review
 * C3). The query is kept in the read: the answer must be about that subject.
 */
export function readBoundStatus(
  providers: RegisteredPaymentProviders,
  subject: PaymentFactSubject,
  query: StatusQuery,
  context: ProviderCallContext,
): Promise<StatusAnswer> {
  assertRegistered(providers, 'readBoundStatus');
  const bound = checkQuery(query, 'readBoundStatus');
  if (PAYOUT_SUBJECTS.includes(subject)) {
    return guarded(
      providers.provider,
      'getPayoutStatus',
      () => providers.payouts.getPayoutStatus(bound, context),
      (value) => readStatusAnswer(value, PAYOUT_SUBJECTS),
    );
  }
  return guarded(
    providers.provider,
    'getPaymentStatus',
    () =>
      providers.gateway.getPaymentStatus(
        { ...bound, subject: subject as 'AUTHORIZATION' },
        context,
      ),
    (value) => readStatusAnswer(value, [subject]),
  );
}

/** What the provider's record shows of a succeeded capture's fees (G-COM-002-6). */
export interface CaptureFeeReading {
  /** The amount captured, as the provider's record shows it now. */
  readonly amount: Money;
  /** The provider's own card processing fee of that capture. */
  readonly processingFee: Money;
}

/**
 * G-COM-002-6 (ADR-0021 SC-3 item 4): the provider's card processing fee of a capture Fixora already
 * recorded, read by the capture's provider reference. It moves no money, settles no call record and
 * mints no fact: the fee is the provider's number, which the owning domain records beside a capture
 * it has applied. `null` when the record is absent, not a succeeded capture of that reference, or
 * does not show the fee yet; the caller reads again later. A provider failure throws, as any read.
 */
export async function readCaptureProcessingFee(
  providers: RegisteredPaymentProviders,
  query: { readonly providerReference: string },
  context: ProviderCallContext,
): Promise<CaptureFeeReading | null> {
  assertRegistered(providers, 'readCaptureProcessingFee');
  if (!isRecord(query) || !isProviderReference(query.providerReference)) {
    throw new TypeError('readCaptureProcessingFee: query needs the capture provider reference');
  }
  const answer = await readBoundStatus(
    providers,
    'CAPTURE',
    { providerReference: query.providerReference },
    context,
  );
  if (
    !answer.found ||
    answer.status !== 'SUCCEEDED' ||
    answer.providerReference !== query.providerReference ||
    answer.amount === null ||
    answer.processingFee === null ||
    answer.processingFee === undefined
  ) {
    return null;
  }
  return Object.freeze({ amount: answer.amount, processingFee: answer.processingFee });
}

/**
 * What the provider's record shows of one hold now (G-COM-006-1). `endsAt`: until when it keeps the hold, `null`
 * when it does not say so. `NOT_SHOWN`: its record says neither that the hold stands, nor that it ended.
 */
export type HoldReading =
  | { readonly shown: 'HELD'; readonly endsAt: Date | null }
  | { readonly shown: 'ENDED' | 'CHARGED' | 'NOT_SHOWN' };

/**
 * One hold by its own reference, read as the charge that it may have become. It moves no money, settles no call
 * record and mints no fact. A provider failure throws, as any read.
 */
export async function readHold(
  providers: RegisteredPaymentProviders,
  query: { readonly providerReference: string },
  context: ProviderCallContext,
): Promise<HoldReading> {
  assertRegistered(providers, 'readHold');
  if (!isRecord(query) || !isProviderReference(query.providerReference)) {
    throw new TypeError('readHold: query needs the reference of the hold');
  }
  const { providerReference } = query;
  const answer = await readBoundStatus(providers, 'CAPTURE', { providerReference }, context);
  if (!answer.found) {
    return answer.holdStands === true
      ? Object.freeze({ shown: 'HELD', endsAt: answer.holdEndsAt ?? null })
      : Object.freeze({ shown: 'NOT_SHOWN' });
  }
  // an answer about another object says nothing about this one, and a charge under way has not ended
  if (answer.providerReference !== providerReference || answer.status === 'PENDING') {
    return Object.freeze({ shown: 'NOT_SHOWN' });
  }
  return Object.freeze({ shown: answer.status === 'SUCCEEDED' ? 'CHARGED' : 'ENDED' });
}

/**
 * Every dispute of one captured charge, as the provider's record shows them now (G-COM-005-5,
 * G-COM-005-8). It moves no money, settles no call record and mints no fact: the owning domain keeps
 * what it concludes. A provider failure throws, as any read.
 */
export async function readChargeDisputes(
  providers: RegisteredPaymentProviders,
  query: { readonly disputedReference: string },
  context: ProviderCallContext,
): Promise<DisputeListAnswer> {
  assertRegistered(providers, 'readChargeDisputes');
  if (!isRecord(query) || !isProviderReference(query.disputedReference)) {
    throw new TypeError('readChargeDisputes: query needs the disputed charge reference');
  }
  return await guarded(
    providers.provider,
    'listDisputes',
    () => providers.gateway.listDisputes({ disputedReference: query.disputedReference }, context),
    readDisputeListAnswer,
  );
}

/**
 * Every refund of one captured charge, as the provider's record shows them now (G-COM-005-13). A refund
 * whose request the provider refused may exist there under no name Fixora knows, so a read of that one
 * request is not enough. It moves no money and mints no fact. A provider failure throws, as any read.
 */
export async function readChargeRefunds(
  providers: RegisteredPaymentProviders,
  query: { readonly captureReference: string },
  context: ProviderCallContext,
): Promise<RefundListAnswer> {
  assertRegistered(providers, 'readChargeRefunds');
  if (!isRecord(query) || !isProviderReference(query.captureReference)) {
    throw new TypeError('readChargeRefunds: query needs the reference of the charge');
  }
  return await guarded(
    providers.provider,
    'listRefunds',
    () => providers.gateway.listRefunds({ captureReference: query.captureReference }, context),
    readRefundListAnswer,
  );
}

/**
 * Every payout of one payee account since `notBefore`, as the provider's record shows them now
 * (G-COM-005-19). It moves no money and mints no fact. A provider failure throws, as any read.
 */
export async function readAccountPayouts(
  providers: RegisteredPaymentProviders,
  query: { readonly payeeReference: string; readonly notBefore: Date },
  context: ProviderCallContext,
): Promise<PayoutListAnswer> {
  assertRegistered(providers, 'readAccountPayouts');
  if (
    !isRecord(query) ||
    !isProviderReference(query.payeeReference) ||
    !isValidInstant(query.notBefore)
  ) {
    throw new TypeError('readAccountPayouts: query needs the account and the start of the time');
  }
  const { payeeReference, notBefore } = query;
  return await guarded(
    providers.provider,
    'listPayouts',
    () => providers.payouts.listPayouts({ payeeReference, notBefore }, context),
    readPayoutListAnswer,
  );
}

/** Reads a payee's onboarding status (`getPayeeStatus`); not a money fact. */
export async function readPayeeStatus(
  providers: RegisteredPaymentProviders,
  input: { readonly payeeReference: string },
  context: ProviderCallContext,
): Promise<PayeeStatusAnswer> {
  assertRegistered(providers, 'readPayeeStatus');
  return await guarded(
    providers.provider,
    'getPayeeStatus',
    () => providers.payouts.getPayeeStatus(input, context),
    readPayeeStatusAnswer,
  );
}

/**
 * The subjects whose object shares the provider reference of the call that created another object of
 * the same payment (a raised or a released hold keeps the authorization's reference; a partial capture
 * may keep it too): a reference alone cannot tell which call a fact is about, so these are joined by the echoed
 * operation id only (second review Maj2).
 */
const OPERATION_ID_ONLY: ReadonlySet<PaymentFactSubject> = new Set([
  'AUTHORIZATION_ADJUSTMENT',
  'AUTHORIZATION_RELEASE',
  'CAPTURE',
]);

/** What a join found: the ask, and the joined row (whether it is still open to settlement). */
export interface JoinedAsk {
  readonly ask: PaymentFactAsk;
  readonly row: CallRow | null;
}

/**
 * The ask a fact about `subject` joins to (review A1; second review B1, M3, Maj2): for an object
 * Fixora asked for, the one provider-call record of that object's creating operation, found by the
 * operation id the provider echoed, or else (except for a raise, a release or a capture) by the provider
 * reference the record holds. A record of another provider or operation, a record holding another
 * reference, a release of another hold than the one named, none, or more than one is `HELD`. A dispute has no ask. A plain read on the caller's
 * transaction: it locks and writes nothing.
 */
export async function joinAsk(
  tx: Transaction,
  provider: string,
  subject: PaymentFactSubject,
  providerReference: string | null,
  operationId: string | null = null,
  /** What the object's own data names (`namedRequestOf` of the delivery); it never joins a fact. */
  named: string | null = null,
): Promise<JoinedAsk> {
  const joined = await joinByKeyOrReference(tx, provider, subject, providerReference, operationId);
  // ADR-0021 SC-5, amendment 2026-12-25: a report whose data disagrees is joined to nothing
  return joined.ask.kind === 'RECORDED' && named !== null && named !== joined.ask.operationId
    ? { ask: { kind: 'HELD' }, row: null }
    : joined;
}

async function joinByKeyOrReference(
  tx: Transaction,
  provider: string,
  subject: PaymentFactSubject,
  providerReference: string | null,
  operationId: string | null = null,
): Promise<JoinedAsk> {
  if (!isFixoraInitiatedSubject(subject)) return { ask: { kind: 'NONE' }, row: null };
  const operation = FIXORA_INITIATED_SUBJECT_OPERATION[subject];
  let row: CallRow | null = null;
  let joinedBy: 'OPERATION_ID' | 'REFERENCE' = 'REFERENCE';
  if (operationId !== null) {
    joinedBy = 'OPERATION_ID';
    const found = (await tx.query<CallRow>(READ_CALL_SQL, [operationId])).rows[0];
    row =
      found?.provider === provider &&
      found.operation === operation &&
      (found.provider_reference === null ||
        providerReference === null ||
        found.provider_reference === providerReference)
        ? found
        : null;
  } else if (providerReference !== null && !OPERATION_ID_ONLY.has(subject)) {
    const rows = (
      await tx.query<CallRow>(JOIN_BY_REFERENCE_SQL, [provider, providerReference, [operation]])
    ).rows;
    row = rows.length === 1 ? (rows[0] ?? null) : null;
  }
  if (row === null) return { ask: { kind: 'HELD' }, row: null };
  const asked = (await amountsOf(tx, row.operation_id)).asked;
  // a release names its hold: news of another hold is not about this call, whatever key it carries
  if (asked === null || !namesTheAskedHold(row, asked, providerReference)) {
    return { ask: { kind: 'HELD' }, row: null };
  }
  return {
    ask: { kind: 'RECORDED', operationId: row.operation_id, amount: asked, joinedBy },
    row,
  };
}

/** The echoed operation id a held webhook fact carried (kept beside it, not in its public shape). */
export const HELD_OPERATION = new WeakMap<PaymentProviderFact, string>();
/** What a held payout fact's own data named, so joining it again judges it the same way. */
export const HELD_NAMED = new WeakMap<PaymentProviderFact, string>();

/**
 * Joins a `HELD` fact again (second review M3): the owning domain calls it, in its own transaction,
 * for a fact it kept, once the call's completion may have committed. Returns the fact re-minted with
 * the ask it now joins, or the same fact while it still joins nothing. A fact already joined, or about
 * a dispute, is returned unchanged. Only the subject, reference and origin of the fact are used to
 * join, so an echoed operation id the fact never carried cannot be invented here.
 */
export async function rejoinPaymentFact(
  tx: Transaction,
  fact: PaymentProviderFact,
): Promise<PaymentProviderFact> {
  if (!isPaymentProviderFact(fact)) {
    throw new TypeError('rejoinPaymentFact: fact must be one this package minted');
  }
  if (fact.ask.kind !== 'HELD') return fact;
  const provider =
    fact.origin.kind === 'PROVIDER_EVENT' ? fact.origin.source.replace(/^payments\./, '') : null;
  if (provider === null) return fact;
  const joined = await joinAsk(
    tx,
    provider,
    fact.subject,
    fact.providerReference,
    HELD_OPERATION.get(fact) ?? null,
    HELD_NAMED.get(fact) ?? null,
  );
  if (joined.ask.kind !== 'RECORDED') return fact;
  return mintPaymentFact({
    subject: fact.subject,
    outcome: fact.outcome,
    providerReference: fact.providerReference,
    amount: fact.amount,
    ask: joined.ask,
    occurredAt: fact.occurredAt,
    origin: fact.origin,
    // third review Maj1: recomputed from the row it now joins, never copied from the held fact
    needsConfirmation: needsConfirmationFor(joined.row, joined.ask.joinedBy === 'OPERATION_ID'),
  });
}

/**
 * A reconciliation read of one object by its provider reference (ADR-0019 PC-5, PC-7): the fact the
 * provider's own record establishes, joined to the ask of the call that created the object, or
 * `null` when the read found nothing or a pending object. Origin `PROVIDER_READ`: the owning domain
 * applies it only after a person confirms it (ADR-0019 PC-5a option B). Changes no call record; an
 * unknown call is settled by `resolvePaymentCall`.
 */
export async function observeProviderFact(
  database: Database,
  providers: RegisteredPaymentProviders,
  query: { readonly subject: PaymentFactSubject; readonly providerReference: string },
  context: ProviderCallContext,
): Promise<PaymentProviderFact | null> {
  assertRegistered(providers, 'observeProviderFact');
  if (!isRecord(query) || !isProviderReference(query.providerReference)) {
    throw new TypeError('observeProviderFact: query needs a subject and a provider reference');
  }
  const answer = await readBoundStatus(
    providers,
    query.subject,
    { providerReference: query.providerReference },
    context,
  );
  if (
    !answer.found ||
    answer.status === 'PENDING' ||
    answer.providerReference !== query.providerReference
  ) {
    return null;
  }
  const { ask } = await database.transaction(
    (tx) => joinAsk(tx, providers.provider, answer.subject, answer.providerReference),
    AFTER_OUTSIDE,
  );
  return mintPaymentFact({
    subject: answer.subject,
    outcome: answer.status === 'SUCCEEDED' ? 'CONFIRMED' : 'DECLINED',
    providerReference: answer.providerReference,
    amount: answer.amount,
    ask,
    occurredAt: answer.occurredAt,
    origin: {
      kind: 'PROVIDER_READ',
      operationId: ask.kind === 'RECORDED' ? ask.operationId : null,
    },
    // ADR-0019 PC-5a option B: a read is applied only with a person's confirmation
    needsConfirmation: true,
  });
}
