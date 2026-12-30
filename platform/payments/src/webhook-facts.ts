import { type Money, fromWire, isMoney } from '@fixora/money';
import { type Database, type Transaction, isInsideTransaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import {
  type VerifiedWebhook,
  WEBHOOK_EVENT_ID_PATTERN,
  WEBHOOK_PAYLOAD_INVALID,
  isVerifiedWebhook,
  isWebhookProvider,
  webhookSource,
} from '@fixora/platform-webhooks';
import { isRecord } from '@fixora/shared-types';

import { isProviderReference } from './answers.js';
import { assertTransaction } from './calls.js';
import {
  FACT_OUTCOMES,
  type PaymentFactOutcome,
  type PaymentProviderFact,
  isPaymentProviderFact,
  mintPaymentFact,
} from './facts.js';
import {
  MONEY_OPERATION_SUBJECT,
  PAYMENT_DISPUTE_STAGES,
  PAYMENT_FACT_SUBJECTS,
  type PaymentDisputeDetail,
  type PaymentDisputeStage,
  type PaymentFactSubject,
  isMoneyOperation,
} from './ports.js';
import { HELD_NAMED, HELD_OPERATION, joinAsk } from './reads.js';
import { type CallRow, needsConfirmationFor, recordAmount, sameMoney } from './record.js';
import {
  READ_CALL_SQL,
  READ_WEBHOOK_RECEIPT_SQL,
  SETTLE_OPEN_CALL_SQL,
  WEBHOOK_RECEIPT_OPERATION_PREFIX,
} from './sql.js';

/**
 * Payment webhooks become provider facts here (FIX-COM-006 plan D-6, D-9; ADR-0019 PC-7, PC-9). The
 * provider's adapter verifies a delivery and normalises its payload into the shape below; the API
 * pipeline registers the verified event (`verifyDelivery` of `@fixora/platform-webhooks`, review C2)
 * and deduplicates it by the provider's event id (`receiveOnce`); the route handler then calls
 * `readPaymentWebhook`, its one production caller (a source scan holds it), and hands the fact to the
 * owning domain's record.
 *
 * The normalised payload, snake case as JSON:
 *
 * ```json
 * { "subject": "CAPTURE", "outcome": "CONFIRMED", "provider_reference": "ch_1",
 *   "amount": { "amount_minor": 12550, "currency": "USD" }, "occurred_at": "2026-11-25T10:00:00.000Z",
 *   "operation_id": null }
 * ```
 *
 * `operation_id` is the Fixora operation id, when the provider echoes the idempotency key Fixora sent
 * (whether it does is an OD-W6-17 criterion); it lets a webhook join a record whose call never
 * learned the provider's reference.
 *
 * Review A1: a fact about an object Fixora asked for is joined to the provider-call record that holds
 * its provider reference and carries that record's ask; one that cannot be joined yet is `HELD` and
 * not applicable now (the owning domain joins it again later, `rejoinPaymentFact`). A joined webhook
 * about the record's own subject settles a record left unknown (PC-5), when it declines or confirms
 * exactly the asked amount. The join is a plain read on the receipt's transaction; the settlement is
 * written after the receipt commits, in a transaction of this package's own, never in the domain's
 * (ADR-0011 T1 unchanged; second review B1).
 *
 * A malformed payload is `WEBHOOK_PAYLOAD_INVALID` (nothing is recorded; the provider may resend). A
 * well-formed `CONFIRMED` payload without the provider's amount is ambiguous: an `UNKNOWN` fact, which
 * moves nothing and asks for reconciliation, rather than a refusal the provider would retry forever.
 */
export const PAYMENT_WEBHOOK_OUTCOMES = Object.freeze(['CONFIRMED', 'DECLINED'] as const);

export interface PaymentWebhookFact {
  /** The provider's own event id, which the receipt deduplicated on. */
  readonly eventId: string;
  readonly fact: PaymentProviderFact;
  /**
   * G-COM-002-20 (ADR-0021 SC-5, amendment 2026-12-25): what a payout's own data names, apart from
   * the echoed key. It can be edited at the provider, so it never joins or settles anything; the
   * owning domain may only refuse to send again because of it, and show it. `null`: it names nothing.
   */
  readonly named: NamedPayoutRequest | null;
  /**
   * G-COM-002-20 part 3: the provider's account a payout report came from, whatever its data names; the
   * domain knows whose account it is. `null` for every other subject, or when the adapter does not say.
   */
  readonly payoutAccount: string | null;
}

/** The request of a `NamedPayoutRequest` whose data names none that can be trusted at all. */
export const NAMED_REQUEST_UNCLEAR = 'UNCLEAR';

export interface NamedPayoutRequest {
  /**
   * A Fixora operation id; `UNCLEAR` when the data is not one, or disagrees with the echoed key or
   * with the call that holds the payout's reference. Such a report is joined to nothing.
   */
  readonly request: string;
  /** The provider's account the event came from; the domain compares it with the payee's own. */
  readonly account: string;
}

const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;

function refuse(): never {
  throw new AppError(WEBHOOK_PAYLOAD_INVALID);
}

function instant(value: unknown): Date {
  if (typeof value !== 'string' || !ISO_INSTANT.test(value)) return refuse();
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time) : refuse();
}

function amountOf(value: unknown): Money | null {
  if (value === null || value === undefined) return null;
  try {
    return fromWire(value);
  } catch {
    return refuse();
  }
}

interface Normalised {
  readonly subject: PaymentFactSubject;
  readonly outcome: 'CONFIRMED' | 'DECLINED';
  readonly providerReference: string | null;
  readonly amount: Money | null;
  readonly occurredAt: Date;
  readonly operationId: string | null;
  readonly dispute: PaymentDisputeDetail | undefined;
  readonly named: NamedPayoutRequest | null;
  readonly payoutAccount: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const isNamedRequest = (value: unknown): value is string =>
  typeof value === 'string' && (value === NAMED_REQUEST_UNCLEAR || UUID.test(value));

/**
 * On a payout only: the account it came from, and what its data names. A name without the account is
 * refused, because nobody could tell whose it is. One that is not the echoed key's is `UNCLEAR`.
 */
function namedOf(
  payload: Readonly<Record<string, unknown>>,
  subject: string,
  echoed: string | null,
): Pick<Normalised, 'named' | 'payoutAccount'> {
  const request = payload.named_request ?? null;
  const account = payload.provider_account ?? null;
  if (request === null && account === null) return { named: null, payoutAccount: null };
  if (
    (subject !== 'PAYOUT_RELEASE' && subject !== 'PAYOUT_PAID') ||
    !(request === null || isNamedRequest(request)) ||
    !isProviderReference(account)
  ) {
    return refuse();
  }
  if (request === null) return { named: null, payoutAccount: account };
  const disagrees = echoed !== null && echoed !== request;
  return {
    named: Object.freeze({ request: disagrees ? NAMED_REQUEST_UNCLEAR : request, account }),
    payoutAccount: account,
  };
}

function normalised(payload: unknown): Normalised {
  if (!isRecord(payload)) return refuse();
  const subject = payload.subject;
  if (
    typeof subject !== 'string' ||
    !(PAYMENT_FACT_SUBJECTS as readonly string[]).includes(subject)
  ) {
    return refuse();
  }
  const outcome = payload.outcome;
  if (outcome !== 'CONFIRMED' && outcome !== 'DECLINED') return refuse();
  const reference = payload.provider_reference;
  if (reference !== null && reference !== undefined && !isProviderReference(reference)) {
    return refuse();
  }
  const operationId = payload.operation_id;
  if (
    operationId !== null &&
    operationId !== undefined &&
    !(typeof operationId === 'string' && UUID.test(operationId))
  ) {
    return refuse();
  }
  // FIX-COM-006 P2-D3 (ADR-0021 SC-3 item 6): a dispute may state its stage and the disputed charge;
  // no other subject may, and an unknown stage is not read as a known one
  const stage = payload.dispute_stage;
  const disputed = payload.disputed_reference;
  const stated = stage !== null && stage !== undefined;
  if (stated && !(PAYMENT_DISPUTE_STAGES as readonly unknown[]).includes(stage)) return refuse();
  if (disputed !== null && disputed !== undefined && !isProviderReference(disputed)) {
    return refuse();
  }
  if (
    subject !== 'DISPUTE'
      ? stated || (disputed ?? null) !== null
      : !stated && (disputed ?? null) !== null
  ) {
    return refuse();
  }
  return {
    ...namedOf(payload, subject, operationId ?? null),
    dispute: stated
      ? { stage: stage as PaymentDisputeStage, disputedReference: disputed ?? null }
      : undefined,
    operationId: operationId ?? null,
    subject: subject as PaymentFactSubject,
    outcome,
    providerReference: reference ?? null,
    amount: amountOf(payload.amount),
    occurredAt: instant(payload.occurred_at),
  };
}

const READ_EVENTS = new WeakSet<object>();

/**
 * The fact of a verified payment webhook (second review B1). `tx` is the webhook receipt's own
 * transaction: the join to the provider-call record is a plain read on it, so a delivery never waits
 * for a second pool connection. `event` must be one `verifyDelivery` returned, and is read once (a
 * second read of the same event is a `TypeError`, review m6); `provider` is the composed provider
 * label (the path segment of `/webhooks/payments/<provider>`).
 *
 * A fact joined to a call whose answer was lost (an `UNKNOWN` row, or one in flight past its lease)
 * needs a person's confirmation before the domain applies it (ADR-0019 PC-5a, option B); the
 * settlement of that call record is not written here but by `settleCallFromWebhook`, after the
 * receipt has committed. A fact joined to a call that was answered (the ordinary pending-then-final
 * flow) needs no person: it is not a correction.
 */
export async function readPaymentWebhook(
  tx: Transaction,
  event: VerifiedWebhook,
  provider: string,
): Promise<PaymentWebhookFact> {
  if (!isWebhookProvider(provider)) {
    throw new TypeError('readPaymentWebhook: provider must be a lower-case provider label');
  }
  if (!isRecord(tx) || typeof tx.query !== 'function') {
    throw new TypeError("readPaymentWebhook: tx must be the receipt's Transaction");
  }
  if (!isVerifiedWebhook(event)) {
    throw new TypeError('readPaymentWebhook: event must be one verifyDelivery returned');
  }
  if (READ_EVENTS.has(event)) {
    throw new TypeError('readPaymentWebhook: this verified event was read already');
  }
  READ_EVENTS.add(event);
  const parsed = normalised(event.payload);
  const source = webhookSource('payments', provider);
  // FIX-COM-004 Part 2 review MINOR-1 and re-review MINOR-C: an amount of zero or below is no amount
  // a money fact can carry (every asked amount is positive, ADR-0018 M-6). On a confirmation it makes
  // the fact unclear, like a missing amount, not a refusal the provider would retry forever (ADR-0019
  // PC-7: a webhook without a usable provider amount is an unclear fact, which reaches a person). On a
  // decline, which providers commonly report with zero, the amount is dropped and the decline kept.
  // The raw value is kept nowhere: a person reads it on the provider's side.
  const nonPositive = parsed.amount !== null && parsed.amount.amountMinor <= 0n;
  const amount = nonPositive ? null : parsed.amount;
  // ambiguous: the provider's time and reference are still its statement, kept for the event record
  const outcome = parsed.outcome === 'CONFIRMED' && amount === null ? 'UNKNOWN' : parsed.outcome;
  const joined = await joinAsk(
    tx,
    provider,
    parsed.subject,
    parsed.providerReference,
    parsed.operationId,
    parsed.named?.request ?? null,
  );
  const row = joined.row;
  const fact = mintPaymentFact({
    subject: parsed.subject,
    outcome,
    providerReference: parsed.providerReference,
    amount,
    ask: joined.ask,
    occurredAt: parsed.occurredAt,
    origin: { kind: 'PROVIDER_EVENT', source, eventId: event.eventId },
    ...(parsed.dispute === undefined ? {} : { dispute: parsed.dispute }),
    // third review Maj1: open, or settled other than by its own answer, needs a person
    needsConfirmation:
      joined.ask.kind === 'RECORDED' &&
      needsConfirmationFor(row, joined.ask.joinedBy === 'OPERATION_ID'),
  });
  if (joined.ask.kind === 'HELD' && parsed.operationId !== null) {
    HELD_OPERATION.set(fact, parsed.operationId);
  }
  const named =
    parsed.named !== null && joined.disagrees === true
      ? Object.freeze({ ...parsed.named, request: NAMED_REQUEST_UNCLEAR })
      : parsed.named;
  if (joined.ask.kind === 'HELD' && named !== null) HELD_NAMED.set(fact, named.request);
  const delivery: PaymentWebhookFact = Object.freeze({
    eventId: event.eventId,
    fact,
    named,
    payoutAccount: parsed.payoutAccount,
  });
  return delivery;
}

/**
 * The operation id a `HELD` webhook fact carried, when the provider echoed Fixora's key; `null`
 * otherwise (FIX-COM-004 Part 2, plan P2-D3). Commerce keeps it with its record of the webhook
 * (ADR-0019 PC-7), because a held capture or raise can re-join by it only. A read; it mints nothing.
 */
export function heldOperationIdOf(fact: PaymentProviderFact): string | null {
  if (!isPaymentProviderFact(fact)) {
    throw new TypeError('heldOperationIdOf: fact must be one this package minted');
  }
  return fact.ask.kind === 'HELD' ? (HELD_OPERATION.get(fact) ?? null) : null;
}

export type WebhookSettlementOutcome = 'NONE' | 'SETTLED' | 'NOT_OPEN';

/**
 * ADR-0019 PC-5 (second review B1, third review Maj3): writes the settlement a webhook fact brings to
 * a call whose answer was lost, in a transaction of this package's own, by compare-and-set on the row
 * still being open. Idempotent, and given only the fact, so the API route's after-commit step and a
 * later sweep over Commerce's recorded provider events (FIX-COM-004) can both run it: a lost
 * after-commit step is redone by the sweep. A fact that settles nothing (not an event, not joined,
 * not its call's own subject, another amount, no reference on a confirmation) is `NONE`; a row
 * settled meanwhile is `NOT_OPEN`.
 */
export async function settleFromRecordedEvent(
  database: Database,
  fact: PaymentProviderFact,
): Promise<WebhookSettlementOutcome> {
  if (!isRecord(database) || typeof database.transaction !== 'function') {
    throw new TypeError('settleFromRecordedEvent: database must be a Database');
  }
  if (!isPaymentProviderFact(fact)) {
    throw new TypeError('settleFromRecordedEvent: fact must be one this package minted');
  }
  // FIX-COM-004 Part 3 review m-1: the settlement commits in this package's own transaction
  // (ADR-0011 T1, ADR-0019 PC-4), never inside a caller's
  if (isInsideTransaction()) {
    throw new TypeError("settleFromRecordedEvent: must not run inside a caller's transaction");
  }
  const origin = fact.origin;
  if (
    origin.kind !== 'PROVIDER_EVENT' ||
    fact.ask.kind !== 'RECORDED' ||
    (fact.outcome !== 'CONFIRMED' && fact.outcome !== 'DECLINED') ||
    fact.occurredAt === null ||
    (fact.outcome === 'CONFIRMED' &&
      (fact.providerReference === null || !sameMoney(fact.amount, fact.ask.amount)))
  ) {
    return 'NONE';
  }
  const { operationId, joinedBy } = fact.ask;
  const occurredAt = fact.occurredAt;
  return database.transaction(async (tx) => {
    const row = (await tx.query<CallRow>(READ_CALL_SQL, [operationId])).rows[0];
    if (
      row === undefined ||
      !isMoneyOperation(row.operation) ||
      MONEY_OPERATION_SUBJECT[row.operation] !== fact.subject ||
      `payments.${row.provider}` !== origin.source
    ) {
      return 'NONE';
    }
    // final check: a webhook naming the call's operation id that needed no person is the ordinary
    // flow (its news beat the call's own answer): it settles the call even while in flight, as an
    // early event; the answer arriving afterwards is compared with it (a difference is a conflict).
    // Otherwise it settles only a call whose answer was lost, and a person confirms (PC-5a).
    const early = joinedBy === 'OPERATION_ID' && !fact.needsConfirmation;
    const settled = await tx.query(SETTLE_OPEN_CALL_SQL, [
      operationId,
      fact.outcome === 'CONFIRMED' ? 'SUCCEEDED' : 'DECLINED',
      fact.providerReference,
      occurredAt,
      early ? 'EARLY_EVENT' : 'EVENT',
      origin.source,
      origin.eventId,
      early,
      // ADR-0023 RH-9: a release joins by its own echoed operation id only, so this call ended the hold
      row.operation === 'releaseAuthorization' && fact.outcome === 'CONFIRMED' ? false : null,
    ]);
    if (settled.rowCount !== 1) return 'NOT_OPEN';
    if (fact.amount !== null) await recordAmount(tx, operationId, 'ANSWERED', fact.amount);
    return 'SETTLED';
  });
}

/** The API route's after-commit step: `settleFromRecordedEvent` on the delivery's fact. */
export function settleCallFromWebhook(
  database: Database,
  delivery: PaymentWebhookFact,
): Promise<WebhookSettlementOutcome> {
  return settleFromRecordedEvent(database, delivery.fact);
}

/**
 * What the owning domain kept of a verified payment webhook (FIX-COM-004 Part 3, plan P3-D2): the
 * provider's statements only, as the webhook carried them. Never the match it was given at receipt
 * and never whether it needed a person: those are recomputed here.
 */
export interface RecordedWebhookFact {
  /** The composed provider label the webhook arrived under (`/webhooks/payments/<provider>`). */
  readonly provider: string;
  /** The provider's own event id, which the receipt deduplicated on. */
  readonly eventId: string;
  readonly subject: PaymentFactSubject;
  readonly outcome: PaymentFactOutcome;
  readonly providerReference: string | null;
  /** The provider's amount as kept; `null` when it reported none (or none usable). */
  readonly amount: Money | null;
  /** The provider's own time of the fact (`provider_events.occurred_at`). */
  readonly occurredAt: Date;
  /** The Fixora operation id the provider echoed in the webhook, when it did. */
  readonly echoedOperationId: string | null;
  /** What the payout's own data named, as the domain kept it: an operation id, `UNCLEAR` or `null`. */
  readonly namedRequest: string | null;
  /** What a dispute's webhook stated about it (G-COM-005-2); `null` for any other fact. */
  readonly dispute: PaymentDisputeDetail | null;
}

function checkRecorded(record: unknown): RecordedWebhookFact {
  const where = 'restoreRecordedWebhookFact';
  if (!isRecord(record)) throw new TypeError(`${where}: record must be an object`);
  const fail = (field: string): never => {
    throw new TypeError(`${where}: record.${field} is not what a recorded webhook fact holds`);
  };
  if (!isWebhookProvider(record.provider)) fail('provider');
  if (typeof record.eventId !== 'string' || !WEBHOOK_EVENT_ID_PATTERN.test(record.eventId)) {
    fail('eventId');
  }
  if (
    typeof record.subject !== 'string' ||
    !(PAYMENT_FACT_SUBJECTS as readonly string[]).includes(record.subject)
  ) {
    fail('subject');
  }
  if (
    typeof record.outcome !== 'string' ||
    !(FACT_OUTCOMES as readonly string[]).includes(record.outcome)
  ) {
    fail('outcome');
  }
  if (record.providerReference !== null && !isProviderReference(record.providerReference)) {
    fail('providerReference');
  }
  // the recorder keeps no amount of zero or below (Part 2 review MINOR-1 and re-review MINOR-C)
  if (record.amount !== null && !(isMoney(record.amount) && record.amount.amountMinor > 0n)) {
    fail('amount');
  }
  if (!(record.occurredAt instanceof Date) || !Number.isFinite(record.occurredAt.getTime())) {
    fail('occurredAt');
  }
  if (
    record.echoedOperationId !== null &&
    !(typeof record.echoedOperationId === 'string' && UUID.test(record.echoedOperationId))
  ) {
    fail('echoedOperationId');
  }
  if (record.namedRequest !== null && !isNamedRequest(record.namedRequest)) fail('namedRequest');
  const dispute: unknown = record.dispute;
  if (
    dispute !== null &&
    !(
      record.subject === 'DISPUTE' &&
      isRecord(dispute) &&
      (PAYMENT_DISPUTE_STAGES as readonly unknown[]).includes(dispute.stage) &&
      (dispute.disputedReference === null || isProviderReference(dispute.disputedReference))
    )
  ) {
    fail('dispute');
  }
  // a confirmation without the provider's amount was kept UNKNOWN; anything else is not a record
  if (record.outcome === 'CONFIRMED' && record.amount === null) fail('amount');
  return record as unknown as RecordedWebhookFact;
}

/**
 * ADR-0019 PC-7, amended 2026-12-01 (founder round 34; FIX-COM-004 Part 3, plan P3-D2): rebuilds the
 * fact of a verified payment webhook from the owning domain's stored record of it, as the same
 * source as that webhook, on the caller's transaction (plain reads only; it writes nothing). Its one
 * production caller is Commerce's provider sweep (a source scan holds it). The four conditions:
 *
 * 1. the platform webhook receipt for `(payments.<provider>, event id)` must exist: without it
 *    nothing is rebuilt and `null` is returned;
 * 2. the match to the provider-call record is run again (`joinAsk`, the code `rejoinPaymentFact`
 *    runs) and whether a person must confirm is recomputed from the row it joins now; the stored
 *    match and flag are never taken;
 * 3. the origin is `PROVIDER_EVENT` with the source `payments.<provider>` and the original event id;
 * 4. one production caller.
 *
 * A fact still unjoined keeps the operation id the provider echoed (`heldOperationIdOf`).
 */
export async function restoreRecordedWebhookFact(
  tx: Transaction,
  record: RecordedWebhookFact,
): Promise<PaymentProviderFact | null> {
  assertTransaction(tx, 'restoreRecordedWebhookFact');
  const kept = checkRecorded(record);
  const source = webhookSource('payments', kept.provider);
  const receipt = await tx.query<{ found: number }>(READ_WEBHOOK_RECEIPT_SQL, [
    `${WEBHOOK_RECEIPT_OPERATION_PREFIX}${source}`,
    kept.eventId,
  ]);
  if (receipt.rows.length === 0) return null;
  const joined = await joinAsk(
    tx,
    kept.provider,
    kept.subject,
    kept.providerReference,
    kept.echoedOperationId,
    kept.namedRequest,
  );
  const fact = mintPaymentFact({
    subject: kept.subject,
    outcome: kept.outcome,
    providerReference: kept.providerReference,
    amount: kept.amount,
    ask: joined.ask,
    occurredAt: new Date(kept.occurredAt.getTime()),
    origin: { kind: 'PROVIDER_EVENT', source, eventId: kept.eventId },
    needsConfirmation:
      joined.ask.kind === 'RECORDED' &&
      needsConfirmationFor(joined.row, joined.ask.joinedBy === 'OPERATION_ID'),
    ...(kept.dispute === null ? {} : { dispute: kept.dispute }),
  });
  if (joined.ask.kind === 'HELD' && kept.echoedOperationId !== null) {
    HELD_OPERATION.set(fact, kept.echoedOperationId);
  }
  if (joined.ask.kind === 'HELD' && kept.namedRequest !== null) {
    HELD_NAMED.set(fact, kept.namedRequest);
  }
  return fact;
}
