import { type Money, moneyFromMinorText } from '@fixora/money';
import {
  PROVIDER_INVALID_RESPONSE,
  type ProviderCallContext,
  isProviderFailure,
} from '@fixora/platform-adapters';
import {
  AFTER_OUTSIDE,
  type Database,
  type Transaction,
  isInsideTransaction,
} from '@fixora/platform-database';

import { isProviderReference } from './answers.js';
import { assertDatabase, assertTransaction } from './calls.js';
import type { EventOrder } from './event-order.js';
import { type PaymentProviderFact, mintPaymentFact } from './facts.js';
import type { StatusAnswer, StatusReadScope } from './ports.js';
import { type RegisteredPaymentProviders, assertRegistered } from './providers.js';
import { readBoundStatus } from './reads.js';
import { type CallRow, amountsOf, sameMoney } from './record.js';
import {
  CLOSED_CALL_DOUBTS_SQL,
  CLOSED_CALL_LAST_SHOWN_SQL,
  CLOSED_CALL_PENDING_REFERENCE_SQL,
  CLOSED_CALL_READ_REPLACED_SQL,
  CLOSED_CALL_SHOWED_CHARGE_SQL,
  INSERT_CLOSED_CALL_CHARGE_SQL,
  INSERT_CLOSED_CALL_FEE_SQL,
  INSERT_CLOSED_CALL_READ_SQL,
  LATEST_CLOSED_CALL_READ_SQL,
  LIST_CLOSED_CALL_READS_SQL,
  READ_CALL_SQL,
  READ_STARTED_SQL,
} from './sql.js';

/**
 * ADR-0019 PC-5, second amendment of 2026-12-24 (G-COM-005-13): a person asks what the provider's own
 * record shows about a refund whose request Fixora already closed without a result, for example one
 * that was declined and later reported as paid. What the provider shows is kept in a record of its own
 * (`platform.payment_closed_call_reads`), never on the call's row, which keeps the first answer.
 *
 * Third amendment of 2026-12-24 (G-COM-005-12): the same for a charge whose request was declined, sent
 * more than once or never answered. The provider keeps no object of its own for a charge that did not
 * work, so the hold it was asked on is read. A provider charges one hold at most once, so a hold that
 * shows exactly the asked amount as charged means this payment was charged, whichever request did it.
 *
 * Fourth amendment, 2026-12-25 (G-COM-005-15): the same for the request of a hold that the provider made
 * for another amount than asked. Only one thing is looked for: that this hold is gone. The provider
 * reads a cancelled hold as one that was not charged, so the same read answers it.
 *
 * The same, 2026-12-28 (G-COM-004-1): for the request to free a hold that the provider refused. It is read
 * to see that the hold is gone, or that exactly the held amount was charged (FIX-COM-005 box 4): the
 * provider refuses a release for that reason, and a hold is charged at most once.
 *
 * The same, 2026-12-28 (FIX-COM-005 box 4): for a hold that was reported as charged. The read also keeps that
 * the hold is still on the card, or that it was charged and with which amount, which may be less than the hold.
 * For the request of a charge, or to free a hold, it keeps a charge of another amount than asked in the same way.
 *
 * The same, 2026-12-29 (G-COM-005-17): the read of a refund keeps the amount when the provider paid another one
 * than asked. That is no finding either: two people of the owning domain confirm it.
 *
 * Whether the request may be asked about, and who asks, is the owning domain's to decide before it
 * calls this.
 *
 * The same, 2026-12-30 (G-COM-002-16): for a raise that the provider answered with "pending", or whose answer was
 * lost. The provider keeps no object of its own for a raise, so the hold is read: when it keeps exactly the new
 * amount, the raise was made. Nothing else of that hold is a finding here, and nothing of it is kept as shown:
 * the old amount says nothing while the raise is pending, and a hold that is gone has a way of its own
 * (`readNothingTaken`).
 *
 * The same day (G-COM-005-44): for the request of a hold that the provider answered with "pending". It is read for
 * what became of that very hold (`pendingHold`), and the status it was seen in is kept (`HoldShown`). That it was
 * made is never the finding `SUCCEEDED`: for a hold that would say "charged".
 *
 * The same day (G-COM-002-33): a refund that is read by its operation id and not found is asked for once more by
 * the reference that an earlier "still pending" read of it showed.
 */

/**
 * What a read established: the refund paid or the hold charged; the refund not paid or the hold
 * cancelled; or nothing that counts. For the request of a hold only `DECLINED` counts: the hold is gone. For
 * one to free it, `SUCCEEDED` says that the hold was charged instead. For a raise only `SUCCEEDED` counts: the hold
 * names this raise and keeps exactly its amount.
 */
export const CLOSED_CALL_FINDINGS = Object.freeze(['SUCCEEDED', 'DECLINED', 'NOTHING'] as const);
export type ClosedCallFinding = (typeof CLOSED_CALL_FINDINGS)[number];

/**
 * An answer that establishes nothing, and is not "not done": done, but for another amount or under
 * another reference; not over yet; or one that cannot be read, or is about something else, which says
 * nothing about the call either way. `CHARGED`: that hold was charged; for the request of a hold whatever the
 * amount, for a charge or a release another amount than asked. For the request of a hold only: `HELD`, it is
 * still on the card and was not charged.
 */
export type ClosedCallShown = 'PAID_OTHERWISE' | 'PENDING' | 'UNREADABLE' | 'CHARGED' | 'HELD';

/**
 * In which status a hold was seen that the provider had answered with "pending" (G-COM-005-44). `MADE`: it stands
 * with exactly the asked amount and names no raise. `CANCELED`, and `UNFINISHED` (it waits for a card, for the
 * bank's check or to be confirmed, which only Fixora's server can do): no hold.
 */
export type HoldShown = 'MADE' | 'CANCELED' | 'UNFINISHED';

export type ClosedCallReadOutcome =
  /** No refund, charge or hold is recorded under this id: nothing was read. */
  { readonly kind: 'NOT_RECORDED' } | KeptClosedCallRead;

export interface KeptClosedCallRead {
  readonly kind: 'READ';
  /** The kept read's own id. */
  readonly readId: string;
  readonly finding: ClosedCallFinding;
  /**
   * What the provider showed when that establishes nothing and is not "not done"; else `null`. The
   * finding is `NOTHING`, as when it showed nothing at all; the owning domain tells a person.
   */
  readonly showed: ClosedCallShown | null;
  readonly holdShown: HoldShown | null;
  /** The stable code of a read the provider did not answer; `null` when it answered. */
  readonly failureCode: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function assertOperationId(operationId: unknown, where: string): void {
  if (typeof operationId !== 'string' || !UUID.test(operationId)) {
    throw new TypeError(`${where}: operationId must be a lower-case uuid`);
  }
}

const NOT_RECORDED: ClosedCallReadOutcome = Object.freeze({ kind: 'NOT_RECORDED' });

/** The calls a closed read serves, and what the provider shows for each. */
const READ_SUBJECT = Object.freeze({
  refund: 'REFUND',
  capture: 'CAPTURE',
  // the provider's answer about the first hold itself says nothing once the hold is cancelled
  authorize: 'CAPTURE',
  replaceAuthorization: 'CAPTURE',
  releaseAuthorization: 'CAPTURE',
  // the hold itself, for the amount that it keeps
  adjustAuthorization: 'CAPTURE',
} as const);

type ReadOperation = keyof typeof READ_SUBJECT;

/** What a fact of such a read is about: a raise is read by its hold, and the fact is the raise. */
const factSubject = (operation: ReadOperation) =>
  operation === 'adjustAuthorization' ? 'AUTHORIZATION_ADJUSTMENT' : READ_SUBJECT[operation];

/** Read only to see that the hold is gone. */
const isReadForGone = (operation: string): boolean =>
  operation === 'authorize' || operation === 'replaceAuthorization';

const isReadOperation = (operation: string | undefined): operation is ReadOperation =>
  operation !== undefined && Object.hasOwn(READ_SUBJECT, operation);

/**
 * What a read is bound to: `StatusReadScope` for a refund, and for a charge or a hold the provider's
 * reference of the hold. The owning domain recorded each. `refundReference`: the refund that it recorded as
 * paid; then exactly that one is read (G-COM-005-37), not the one that the call's row names.
 */
export interface ClosedCallScope extends StatusReadScope {
  readonly holdReference?: string;
  readonly refundReference?: string;
  /**
   * The request of a hold that the provider answered with "pending": what became of that hold is looked for, by the
   * reference of that answer.
   */
  readonly pendingHold?: true;
}

interface Shown {
  readonly finding: 'SUCCEEDED' | 'DECLINED';
  readonly reference: string;
  readonly occurredAt: Date;
}

/**
 * An answer that counts: that refund or that hold, done or not done, under the reference it was read
 * by (a refund found by its operation id has none). Done counts only with exactly the asked amount and
 * currency; "not done" may carry no amount, and never another one, except a refund that is recorded as paid:
 * it may have been paid with another amount before it failed (G-COM-005-37), and it took nothing either way.
 */
function shownResult(
  answer: StatusAnswer,
  subject: 'REFUND' | 'CAPTURE',
  readBy: string | null,
  asked: Money,
  isRecorded: boolean,
): Shown | null {
  if (!answer.found || answer.subject !== subject || answer.status === 'PENDING') return null;
  if (!isProviderReference(answer.providerReference)) return null;
  if (readBy !== null && answer.providerReference !== readBy) return null;
  const exact = sameMoney(answer.amount, asked);
  if (!exact && (answer.status === 'SUCCEEDED' || (answer.amount !== null && !isRecorded))) {
    return null;
  }
  return {
    finding: answer.status,
    reference: answer.providerReference,
    occurredAt: answer.occurredAt,
  };
}

/**
 * A raise that was made: the hold it was asked on stands, names this very raise, and keeps exactly the asked
 * amount, the new total. The amount alone could come from another raise (G-HO-013-H5-2). The provider gives no
 * time for that, so it is the time (Fixora's) at which it was seen.
 */
function shownRaised(
  answer: StatusAnswer,
  holdReference: string | null,
  operationId: string,
  asked: Money,
  seenAt: Date,
): Shown | null {
  if (answer.found || answer.holdStands !== true || holdReference === null) return null;
  if (answer.raisedBy !== operationId || !sameMoney(answer.heldAmount ?? null, asked)) return null;
  return { finding: 'SUCCEEDED', reference: holdReference, occurredAt: seenAt };
}

/** The hold of a request that was answered with "pending" stands exactly as it was asked for. */
const isHoldMade = (answer: StatusAnswer, asked: Money): boolean =>
  !answer.found &&
  answer.holdStands === true &&
  (answer.raisedBy ?? null) === null &&
  sameMoney(answer.heldAmount ?? null, asked);

/** What an answer that does not count showed all the same (`ClosedCallShown`). */
function shownOtherwise(
  answer: StatusAnswer,
  subject: 'REFUND' | 'CAPTURE',
  failureCode: string | null,
): ClosedCallShown | null {
  if (failureCode === PROVIDER_INVALID_RESPONSE.code) return 'UNREADABLE';
  if (!answer.found || answer.status === 'DECLINED') return null;
  if (answer.subject !== subject) return 'UNREADABLE';
  return answer.status === 'PENDING' ? 'PENDING' : 'PAID_OTHERWISE';
}

/** What an answer read by the reference of a hold showed of that very hold, or `null`. */
function shownOfHold(answer: StatusAnswer, readBy: string | null): 'CHARGED' | 'HELD' | null {
  if (!answer.found) return answer.holdStands === true ? 'HELD' : null;
  return answer.subject === 'CAPTURE' &&
    answer.status === 'SUCCEEDED' &&
    answer.amount !== null &&
    answer.amount.amountMinor > 0n &&
    answer.providerReference === readBy
    ? 'CHARGED'
    : null;
}

/** A refund of another amount than asked, under the reference it was read by: its amount can be kept. */
const isRefundOfOtherAmount = (
  answer: StatusAnswer,
  readBy: string | null,
  asked: Money,
): boolean =>
  answer.found &&
  answer.subject === 'REFUND' &&
  answer.status === 'SUCCEEDED' &&
  answer.amount !== null &&
  answer.amount.currency === asked.currency &&
  answer.amount.amountMinor > 0n &&
  isProviderReference(answer.providerReference) &&
  (readBy === null || answer.providerReference === readBy);

/** The platform fee of that very charge, when the answer names it (G-COM-005-21). */
const feeOfHold = (answer: StatusAnswer, readBy: string | null): Money | null =>
  answer.found && shownOfHold(answer, readBy) === 'CHARGED' ? (answer.platformFee ?? null) : null;

/** The provider's reference in an answer that does not count, when it has the form of one. */
const referenceShown = (answer: StatusAnswer): string | null =>
  answer.found && isProviderReference(answer.providerReference) ? answer.providerReference : null;

/**
 * Reads the provider's record of a refund, charge or hold Fixora asked for and keeps the answer. A charge
 * and a hold are bound to the hold's reference. A refund is bound to the reference the call's row holds,
 * which names the account; else to the operation id on the account and payment of `scope`, both recorded by
 * the owning domain, from the time the call was made. Sends nothing that moves money. Outside any
 * transaction (PC-4). A failed or unclear read, and every answer that does not count, is kept as `NOTHING`,
 * so it replaces an earlier finding.
 *
 * `whenKept` is the owning domain's step in the transaction that keeps the read, for example the alert
 * that tells a person about it: both are saved, or neither.
 */
export async function readClosedCall(
  database: Database,
  providers: RegisteredPaymentProviders,
  operationId: string,
  context: ProviderCallContext,
  scope: ClosedCallScope = {},
  whenKept: (tx: Transaction, read: KeptClosedCallRead) => Promise<void> = () => Promise.resolve(),
): Promise<ClosedCallReadOutcome> {
  const where = 'readClosedCall';
  assertDatabase(database, where);
  assertRegistered(providers, where);
  assertOperationId(operationId, where);
  if (isInsideTransaction()) {
    throw new TypeError(`${where}: must not run inside a caller's transaction`);
  }
  const begun = await database.transaction(async (tx) => {
    const row = (await tx.query<CallRow>(READ_CALL_SQL, [operationId])).rows[0];
    if (row === undefined || !isReadOperation(row.operation)) return undefined;
    const asked = (await amountsOf(tx, operationId)).asked;
    if (asked === null) throw new Error(`${where}: the call has no recorded ask`);
    const started = (await tx.query<{ started_at: string; started_no: number }>(READ_STARTED_SQL))
      .rows[0];
    if (started === undefined) throw new Error(`${where}: no database time`);
    const pending = (
      await tx.query<{ showed_reference: string }>(CLOSED_CALL_PENDING_REFERENCE_SQL, [operationId])
    ).rows[0];
    return {
      row,
      pendingReference: pending?.showed_reference ?? null,
      operation: row.operation,
      subject: READ_SUBJECT[row.operation],
      asked,
      startedAt: started.started_at,
      startedNo: started.started_no,
    };
  });
  if (begun === undefined) return NOT_RECORDED;
  const { row, pendingReference, operation, subject, asked, startedAt, startedNo } = begun;
  if (row.provider !== providers.provider) {
    throw new TypeError(`${where}: the providers are not those of the call`);
  }
  const { holdReference, refundReference, pendingHold, ...account } = scope;
  if (subject === 'CAPTURE' && !isProviderReference(holdReference)) {
    throw new TypeError(`${where}: a charge or a hold is read by the reference of its hold`);
  }
  if (
    pendingHold === true &&
    (!isReadForGone(operation) ||
      row.state !== 'PENDING' ||
      holdReference !== row.provider_reference)
  ) {
    throw new TypeError(`${where}: only a hold that was answered with "pending" is looked for`);
  }
  if (refundReference !== undefined && !isProviderReference(refundReference)) {
    throw new TypeError(`${where}: a recorded refund is read by its reference`);
  }
  let readBy =
    subject === 'CAPTURE' ? (holdReference ?? null) : (refundReference ?? row.provider_reference);
  let answer: StatusAnswer = Object.freeze({ found: false });
  let failureCode: string | null = null;
  let neverCompleted = false;
  try {
    answer = await readBoundStatus(
      providers,
      subject,
      readBy === null
        ? { operationId, ...account, notBefore: row.claimed_at }
        : { providerReference: readBy },
      context,
    );
    if (subject === 'REFUND' && readBy === null && !answer.found && pendingReference !== null) {
      // G-COM-002-33: not found by its operation id, and the provider named it before
      readBy = pendingReference;
      answer = await readBoundStatus(providers, subject, { providerReference: readBy }, context);
    }
    if (pendingHold === true && readBy !== null && !answer.found && answer.holdStands !== true) {
      // no charge, no hold and not cancelled: whether it was ever completed is asked of the hold itself
      const hold = await readBoundStatus(
        providers,
        'AUTHORIZATION',
        { providerReference: readBy },
        context,
      );
      neverCompleted =
        hold.found && hold.status === 'DECLINED' && hold.providerReference === readBy;
      if (neverCompleted) answer = hold;
    }
  } catch (error) {
    if (!isProviderFailure(error)) throw error;
    failureCode = error.code;
  }
  const isRaise = operation === 'adjustAuthorization';
  const found = isRaise
    ? shownRaised(answer, readBy, operationId, asked, new Date(startedAt))
    : neverCompleted && answer.found && readBy !== null
      ? { finding: 'DECLINED' as const, reference: readBy, occurredAt: answer.occurredAt }
      : shownResult(answer, subject, readBy, asked, refundReference !== undefined);
  // a hold that was charged is not gone, whatever the amount
  const shown = isReadForGone(operation) && found?.finding === 'SUCCEEDED' ? null : found;
  const finding = shown?.finding ?? 'NOTHING';
  const held = shownOfHold(answer, readBy);
  // for a charge and a release, a charge of exactly the asked amount is a finding: only another one is shown
  const otherCharge = !isRaise && found === null && held === 'CHARGED';
  const ofHold = isReadForGone(operation) || otherCharge ? held : null;
  const otherwise = found === null ? shownOtherwise(answer, subject, failureCode) : null;
  const holdShown: HoldShown | null =
    pendingHold !== true
      ? null
      : finding === 'DECLINED'
        ? neverCompleted
          ? 'UNFINISHED'
          : 'CANCELED'
        : isHoldMade(answer, asked)
          ? 'MADE'
          : null;
  const showed = isRaise ? (otherwise === 'UNREADABLE' ? otherwise : null) : (ofHold ?? otherwise);
  return database.transaction(async (tx) => {
    const kept = await tx.query<{ read_id: string }>(INSERT_CLOSED_CALL_READ_SQL, [
      operationId,
      finding,
      shown?.reference ?? null,
      shown?.occurredAt ?? null,
      startedAt,
      finding === 'NOTHING' ? (showed ?? 'NONE') : null,
      showed === 'PAID_OTHERWISE' || showed === 'PENDING' || showed === 'CHARGED'
        ? referenceShown(answer)
        : null,
      startedNo,
      holdShown,
    ]);
    const readId = kept.rows[0]?.read_id;
    if (readId === undefined) throw new Error(`${where}: the read was not kept`);
    const keepsAmount =
      showed === 'CHARGED' ||
      (showed === 'PAID_OTHERWISE' && isRefundOfOtherAmount(answer, readBy, asked));
    if (keepsAmount && answer.found && answer.amount !== null) {
      await tx.query(INSERT_CLOSED_CALL_CHARGE_SQL, [
        readId,
        answer.providerReference,
        answer.amount.currency,
        answer.amount.amountMinor,
        answer.occurredAt,
      ]);
    }
    const fee = isRaise ? null : feeOfHold(answer, readBy);
    if (fee !== null) {
      await tx.query(INSERT_CLOSED_CALL_FEE_SQL, [readId, fee.currency, fee.amountMinor]);
    }
    const read = Object.freeze({
      kind: 'READ' as const,
      readId,
      finding,
      showed,
      holdShown,
      failureCode,
    });
    await whenKept(tx, read);
    return read;
  }, AFTER_OUTSIDE);
}

export interface ClosedCallRead {
  /** The read's own id: what a person confirms names it. */
  readonly id: string;
  readonly finding: ClosedCallFinding;
  /** When the read was made (Fixora's time). */
  readonly readAt: Date;
  /** What came first, whatever the clock says (G-COM-005-39): the order of a report or an answer compares with it. */
  readonly readOrder: EventOrder;
  /**
   * What it established, for a person to confirm (PC-5a option B: a read is never applied without
   * one); `null` when it established nothing, and when it shows that a hold is gone which was asked for or was
   * to be freed: that is no fact about what was asked, so the owning domain goes by `finding`.
   */
  readonly fact: PaymentProviderFact | null;
  /** What it showed of the hold (`ClosedCallShown`); `null` when it showed neither, or was about something else. */
  readonly ofHold: 'CHARGED' | 'HELD' | null;
  /** The charge of that hold, with the amount the provider showed, for a person to confirm. */
  readonly holdCharge: PaymentProviderFact | null;
  readonly holdShown: HoldShown | null;
  /**
   * G-COM-005-44: the hold that was made after a "pending", for a person to confirm. Never in `fact`: whoever reads
   * that one of a hold looks for a charge.
   */
  readonly holdMade: PaymentProviderFact | null;
  /** A refund the provider paid for another amount than asked, with that amount, for two people to confirm. */
  readonly otherRefund: PaymentProviderFact | null;
  /**
   * G-COM-005-21: the platform fee that the provider's record names on that charge; `null` when it named none.
   * Evidence of which request charged, for the owning domain to compare with what each one asked.
   */
  readonly platformFee: Money | null;
}

interface ReadRow {
  readonly read_id: string;
  readonly finding: ClosedCallFinding;
  readonly provider_reference: string | null;
  readonly provider_occurred_at: Date | null;
  readonly started_at: Date;
  readonly started_order: number;
  readonly showed: string | null;
  readonly hold_shown: HoldShown | null;
  readonly charge_reference: string | null;
  readonly charge_currency: string | null;
  readonly charge_minor: string | null;
  readonly charge_occurred_at: Date | null;
  readonly fee_currency: string | null;
  readonly fee_minor: string | null;
  readonly [column: string]: unknown;
}

/**
 * The latest kept read of a refund, charge or hold, on the caller's transaction; `undefined` when nobody asked.
 * The fact is rebuilt from Fixora's own rows (as PC-8 replays an answer): the amount is the asked one,
 * which a finding only ever equals.
 */
export async function latestClosedCallRead(
  tx: Transaction,
  operationId: string,
): Promise<ClosedCallRead | undefined> {
  const where = 'latestClosedCallRead';
  assertTransaction(tx, where);
  assertOperationId(operationId, where);
  const read = (await tx.query<ReadRow>(LATEST_CLOSED_CALL_READ_SQL, [operationId])).rows[0];
  if (read === undefined) return undefined;
  const asked = (await amountsOf(tx, operationId)).asked;
  const call = (await tx.query<CallRow>(READ_CALL_SQL, [operationId])).rows[0];
  if (asked === null || call === undefined || !isReadOperation(call.operation)) {
    throw new Error(`${where}: a kept read names no refund, charge or hold with a recorded ask`);
  }
  const ask = { kind: 'RECORDED' as const, operationId, amount: asked };
  const shown =
    read.charge_minor === null || read.charge_currency === null
      ? null
      : mintPaymentFact({
          subject: READ_SUBJECT[call.operation],
          outcome: 'CONFIRMED',
          providerReference: read.charge_reference,
          amount: moneyFromMinorText(read.charge_minor, read.charge_currency),
          ask,
          occurredAt: read.charge_occurred_at,
          origin: { kind: 'PROVIDER_READ', operationId },
          needsConfirmation: true,
        });
  return Object.freeze({
    id: read.read_id,
    finding: read.finding,
    readAt: read.started_at,
    readOrder: read.started_order,
    fact:
      read.finding === 'NOTHING' ||
      isReadForGone(call.operation) ||
      (call.operation === 'releaseAuthorization' && read.finding === 'DECLINED')
        ? null
        : mintPaymentFact({
            subject: factSubject(call.operation),
            outcome: read.finding === 'SUCCEEDED' ? 'CONFIRMED' : 'DECLINED',
            providerReference: read.provider_reference,
            amount: asked,
            ask,
            occurredAt: read.provider_occurred_at,
            origin: { kind: 'PROVIDER_READ', operationId },
            needsConfirmation: true,
          }),
    ofHold: read.showed === 'CHARGED' || read.showed === 'HELD' ? read.showed : null,
    holdCharge: call.operation === 'refund' ? null : shown,
    holdShown: read.hold_shown,
    holdMade:
      read.hold_shown !== 'MADE' || !isReadForGone(call.operation)
        ? null
        : mintPaymentFact({
            subject: call.operation === 'authorize' ? 'AUTHORIZATION' : 'AUTHORIZATION_REPLACEMENT',
            outcome: 'CONFIRMED',
            providerReference: call.provider_reference,
            amount: asked,
            ask,
            // when the provider made it, by its answer: how long it stands counts from then, not from the read
            occurredAt: call.provider_occurred_at ?? read.started_at,
            origin: { kind: 'PROVIDER_READ', operationId },
            needsConfirmation: true,
          }),
    otherRefund: call.operation === 'refund' ? shown : null,
    platformFee:
      read.fee_minor === null || read.fee_currency === null
        ? null
        : moneyFromMinorText(read.fee_minor, read.fee_currency),
  });
}

/**
 * What the provider's record last showed about this call, over all its kept reads: a read that failed or
 * found nothing says nothing against an earlier one, and neither does one that shows ANOTHER object of
 * the provider as not done: only "not done" about the same reference takes back "done". `null` when none ever showed anything. A plain
 * `SELECT`, so the claim of another call may ask it too. It is no fact: only `latestClosedCallRead`
 * answers something a person can confirm. `except`: objects of the provider the owning domain knows to be
 * about another call; what a read showed of them does not count.
 */
export async function closedCallLastShown(
  tx: Transaction,
  operationId: string,
  except: readonly string[] = [],
): Promise<'SUCCEEDED' | 'DECLINED' | null> {
  const where = 'closedCallLastShown';
  assertTransaction(tx, where);
  assertOperationId(operationId, where);
  const { rows } = await tx.query<{ readonly finding: 'SUCCEEDED' | 'DECLINED' | null }>(
    CLOSED_CALL_LAST_SHOWN_SQL,
    [operationId, [...except]],
  );
  return rows[0]?.finding ?? null;
}

/**
 * Whether the provider's record showed the hold of this request as charged, for exactly what was asked or for
 * another amount, and no newer read of the request showed that hold gone. A read that failed or found nothing
 * takes nothing back. `since`: only reads that began then or later. For a charge, a hold, or a request to free
 * one, never for a refund. `holdReference`: only what a read of that hold showed, when the request made more than
 * one. A plain `SELECT`, so the claim of another call may ask it too.
 */
export async function closedCallShowedCharge(
  tx: Transaction,
  operationId: string,
  since: EventOrder | null = null,
  holdReference: string | null = null,
): Promise<boolean> {
  const where = 'closedCallShowedCharge';
  assertTransaction(tx, where);
  assertOperationId(operationId, where);
  const { rows } = await tx.query<{ readonly charged: boolean }>(CLOSED_CALL_SHOWED_CHARGE_SQL, [
    operationId,
    since,
    holdReference,
  ]);
  return rows[0]?.charged === true;
}

/** One kept read of a request, and the object of the provider that it was about. */
export interface ClosedCallReadOfObject {
  readonly id: string;
  /** The hold that it showed as gone or as charged; `null` when it showed neither. */
  readonly reference: string | null;
  readonly gone: boolean;
  readonly charged: boolean;
  readonly readAt: Date;
  /** When the provider was asked, among everything that was kept (G-COM-005-39). */
  readonly readOrder: EventOrder;
}

/**
 * Every kept read of the request for a hold, the newest first, each with the hold it was about: a request can have
 * made more than one, and one that is gone says nothing about the other. A plain `SELECT`.
 */
export async function listHoldReads(
  tx: Transaction,
  operationId: string,
): Promise<readonly ClosedCallReadOfObject[]> {
  const where = 'listHoldReads';
  assertTransaction(tx, where);
  assertOperationId(operationId, where);
  const { rows } = await tx.query<{
    readonly read_id: string;
    /** The finding, or nothing when nobody knows when the read began: then it takes nothing back. */
    readonly proven: ClosedCallFinding;
    readonly finding: ClosedCallFinding;
    readonly showed: string | null;
    readonly reference: string | null;
    readonly started_at: Date;
    readonly started_order: number;
  }>(LIST_CLOSED_CALL_READS_SQL, [operationId]);
  return Object.freeze(
    rows.map((row) =>
      Object.freeze({
        id: row.read_id,
        reference: row.reference,
        gone: row.proven === 'DECLINED',
        charged: row.finding === 'SUCCEEDED' || row.showed === 'CHARGED',
        readAt: row.started_at,
        readOrder: row.started_order,
      }),
    ),
  );
}

/**
 * Whether one of these requests was read again after this read began, whatever that one found. Requests about
 * the same hold are read one by one, and only the newest answer about it may be confirmed.
 */
export async function isClosedCallReadReplaced(
  tx: Transaction,
  readId: string,
  operationIds: readonly string[],
): Promise<boolean> {
  const where = 'isClosedCallReadReplaced';
  assertTransaction(tx, where);
  assertOperationId(readId, where);
  for (const id of operationIds) assertOperationId(id, where);
  const { rows } = await tx.query<{ readonly replaced: boolean }>(CLOSED_CALL_READ_REPLACED_SQL, [
    readId,
    [...operationIds],
  ]);
  return rows[0]?.replaced === true;
}

/** `UNKNOWN`: the read is older than the column that says what it showed (migration 0166). */
export type ClosedCallDoubt = ClosedCallShown | 'UNKNOWN';

/**
 * What the kept reads of this call showed that established nothing and that no newer read has cleared: a
 * refund paid for another amount, one still pending, or an answer nobody could read. Empty: they leave no
 * doubt, which says nothing about "paid" (`closedCallLastShown`). `except`: as there. A plain `SELECT`.
 */
export async function closedCallDoubts(
  tx: Transaction,
  operationId: string,
  except: readonly string[] = [],
): Promise<readonly ClosedCallDoubt[]> {
  const where = 'closedCallDoubts';
  assertTransaction(tx, where);
  assertOperationId(operationId, where);
  const { rows } = await tx.query<{ readonly showed: ClosedCallDoubt }>(CLOSED_CALL_DOUBTS_SQL, [
    operationId,
    [...except],
  ]);
  return Object.freeze(rows.map((row) => row.showed));
}
