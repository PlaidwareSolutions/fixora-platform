import type { Money } from '@fixora/money';
import { type ProviderCallContext, isProviderFailure } from '@fixora/platform-adapters';
import { type Database, type Transaction, isInsideTransaction } from '@fixora/platform-database';

import { isProviderReference, readHoldListAnswer } from './answers.js';
import {
  PAYMENT_CALL_REPEAT_WINDOW_SECONDS,
  assertDatabase,
  assertTransaction,
  isPaymentCallInLease,
} from './calls.js';
import {
  type HoldListAnswer,
  MONEY_OPERATION_SUBJECT,
  type ProviderReference,
  type StatusAnswer,
  type StatusReadScope,
} from './ports.js';
import { type RegisteredPaymentProviders, assertRegistered } from './providers.js';
import { guarded, readBoundStatus } from './reads.js';
import { type CallRow, amountsOf, sameMoney } from './record.js';
import { READ_CALL_SQL, READ_STARTED_SQL, REPEATABLE_UNTIL_SQL } from './sql.js';

/**
 * Whether the provider's own record shows that a request never arrived (FIX-COM-005 box 2; G-COM-002-16),
 * when Fixora does not know what became of it. "Not found" alone proves nothing, so each kind has a proof of
 * its own:
 *
 * - a first hold: no hold of the customer since the request was made carries its id, in a list that was read
 *   to its end (never a search, which can lag behind); or the only one that does is cancelled and was never
 *   charged, so the request keeps nothing on the card (`holdGone`, G-COM-005-46);
 * - a refund: the same for the refunds of the charge. One that carries its id and failed or was cancelled proves
 *   it too, and so does one the owning domain recorded for another refund (`recordedElsewhere`);
 * - a charge: the hold is still on the card and was not charged. A hold is charged at most once;
 * - a raise: the hold still has the amount it had before; or it is gone and was never charged, so the raise
 *   keeps nothing on the card, whether it arrived or not (`holdGone`).
 *
 * Nothing is kept here, nothing moves, and no fact comes of it: the owning domain decides who may ask, keeps
 * the answer, and has another person confirm it. It counts only for a request that cannot arrive any more
 * (`paymentCallRepeatableUntil`), which the owning domain checks with `startedAt`.
 */
export interface NotTakenScope extends StatusReadScope {
  /** A charge or a raise: the hold it was asked on. */
  readonly holdReference?: ProviderReference;
  /** A raise: the amount of that hold before it. */
  readonly heldAmount?: Money;
  /** A refund: what the owning domain recorded as other refunds of the charge. */
  readonly recordedElsewhere?: readonly ProviderReference[];
}

export interface NotTakenRead {
  readonly nothingTaken: boolean;
  /** The provider shows the hold as gone, and never charged: that of a raise, or the one the request itself made. */
  readonly holdGone: boolean;
  /** The hold that the request itself made and that is gone, by reference; else `null`. */
  readonly goneHold: ProviderReference | null;
  /**
   * The provider shows something that the request may have done. Without it, a read that is no proof says
   * nothing either way.
   */
  readonly showsRequest: boolean;
  /** The database's clock, before the provider was asked. */
  readonly startedAt: Date;
  /** The stable code of a read the provider did not answer; `null` when it answered. */
  readonly failureCode: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function assertOperationId(operationId: unknown, where: string): void {
  if (typeof operationId !== 'string' || !UUID.test(operationId)) {
    throw new TypeError(`${where}: operationId must be a lower-case uuid`);
  }
}

async function databaseTime(tx: Transaction, where: string): Promise<Date> {
  const started = (await tx.query<{ started_at: string }>(READ_STARTED_SQL)).rows[0];
  if (started === undefined) throw new Error(`${where}: no database time`);
  return new Date(started.started_at);
}

/** Asks for the one thing that proves it; `undefined` for a request this does not serve. */
function proofOf(
  row: CallRow,
  asked: Money,
  scope: NotTakenScope,
  where: string,
):
  | {
      readonly ask: (
        providers: RegisteredPaymentProviders,
        context: ProviderCallContext,
      ) => Promise<StatusAnswer>;
      readonly proves: (answer: StatusAnswer) => boolean;
      readonly showsRequest: (answer: StatusAnswer) => boolean;
    }
  | undefined {
  const { holdReference, heldAmount, recordedElsewhere = [], ...byId } = scope;
  if (
    row.operation === 'authorize' ||
    row.operation === 'replaceAuthorization' ||
    row.operation === 'refund'
  ) {
    const subject = MONEY_OPERATION_SUBJECT[row.operation] as
      'AUTHORIZATION' | 'AUTHORIZATION_REPLACEMENT' | 'REFUND';
    const query = { operationId: row.operation_id, ...byId, notBefore: row.claimed_at };
    const proves = (answer: StatusAnswer): boolean =>
      answer.found
        ? // an id on two refunds is an answer nobody can read, so this is the only one
          row.operation === 'refund' &&
          answer.subject === 'REFUND' &&
          (answer.status === 'DECLINED' ||
            (answer.status === 'SUCCEEDED' && recordedElsewhere.includes(answer.providerReference)))
        : answer.nothingTaken === true || goneHoldOf(row, answer) !== null;
    return {
      ask: (providers, context) => readBoundStatus(providers, subject, query, context),
      proves,
      showsRequest: (answer) => answer.found && !proves(answer),
    };
  }
  if (row.operation !== 'capture' && row.operation !== 'adjustAuthorization') return undefined;
  if (!isProviderReference(holdReference)) {
    throw new TypeError(`${where}: a charge or a raise is read by the reference of its hold`);
  }
  // the hold itself, as a charge of it is read: it also says how much a hold keeps that was raised before
  const ask = (providers: RegisteredPaymentProviders, context: ProviderCallContext) =>
    readBoundStatus(providers, 'CAPTURE', { providerReference: holdReference }, context);
  const charged = (answer: StatusAnswer) => answer.found && answer.status !== 'DECLINED';
  if (row.operation === 'capture') {
    return {
      ask,
      proves: (answer) => !answer.found && answer.holdStands === true,
      showsRequest: charged,
    };
  }
  if (heldAmount === undefined || sameMoney(heldAmount, asked)) {
    throw new TypeError(`${where}: a raise is read against another amount held before it`);
  }
  const keeps = (answer: StatusAnswer) =>
    !answer.found && answer.holdStands === true ? (answer.heldAmount ?? null) : null;
  // the hold names this very raise: it did arrive, whatever amount is shown (G-HO-013-H5-2)
  const named = (answer: StatusAnswer) => !answer.found && answer.raisedBy === row.operation_id;
  return {
    ask,
    proves: (answer) => {
      const now = keeps(answer);
      return (
        isHoldGone(answer, holdReference) ||
        (now !== null && sameMoney(now, heldAmount) && !named(answer))
      );
    },
    showsRequest: (answer) => {
      const now = keeps(answer);
      return charged(answer) || named(answer) || (now !== null && !sameMoney(now, heldAmount));
    },
  };
}

/** The hold that this very request made, when the provider shows it as gone (G-COM-005-46). */
const goneHoldOf = (
  { operation }: Pick<CallRow, 'operation'>,
  answer: StatusAnswer,
): ProviderReference | null =>
  (operation === 'authorize' || operation === 'replaceAuthorization') && !answer.found
    ? (answer.holdGone ?? null)
    : null;

/** A hold that was cancelled or ran out before it was charged: the provider's answer about its charge. */
const isHoldGone = (answer: StatusAnswer, holdReference: ProviderReference | undefined): boolean =>
  answer.found &&
  answer.subject === 'CAPTURE' &&
  answer.status === 'DECLINED' &&
  answer.providerReference === holdReference;

/** `undefined`: no such call is recorded, it is still out, or it is of a kind this does not serve. */
export async function readNothingTaken(
  database: Database,
  providers: RegisteredPaymentProviders,
  operationId: string,
  context: ProviderCallContext,
  scope: NotTakenScope = {},
): Promise<NotTakenRead | undefined> {
  const where = 'readNothingTaken';
  assertDatabase(database, where);
  assertRegistered(providers, where);
  assertOperationId(operationId, where);
  if (isInsideTransaction()) {
    throw new TypeError(`${where}: must not run inside a caller's transaction`);
  }
  const begun = await database.transaction(async (tx) => {
    const row = (await tx.query<CallRow>(READ_CALL_SQL, [operationId])).rows[0];
    if (row === undefined || (await isPaymentCallInLease(tx, operationId))) return undefined;
    const { asked } = await amountsOf(tx, operationId);
    if (asked === null) throw new Error(`${where}: the call has no recorded ask`);
    return { row, asked, startedAt: await databaseTime(tx, where) };
  });
  if (begun === undefined) return undefined;
  const { row, asked, startedAt } = begun;
  if (row.provider !== providers.provider) {
    throw new TypeError(`${where}: the providers are not those of the call`);
  }
  const proof = proofOf(row, asked, scope, where);
  if (proof === undefined) return undefined;
  try {
    const answer = await proof.ask(providers, context);
    const goneHold = goneHoldOf(row, answer);
    return Object.freeze({
      nothingTaken: proof.proves(answer),
      holdGone:
        goneHold !== null ||
        (row.operation === 'adjustAuthorization' && isHoldGone(answer, scope.holdReference)),
      goneHold,
      showsRequest: proof.showsRequest(answer),
      startedAt,
      failureCode: null,
    });
  } catch (error) {
    if (!isProviderFailure(error)) throw error;
    return Object.freeze({
      nothingTaken: false,
      holdGone: false,
      goneHold: null,
      showsRequest: false,
      startedAt,
      failureCode: error.code,
    });
  }
}

export interface HoldsRead {
  /** Every hold of the customer since the request; not complete when the provider did not answer. */
  readonly listed: HoldListAnswer;
  /** The database's clock, before the provider was asked. */
  readonly startedAt: Date;
  /** The stable code of a read the provider did not answer; `null` when it answered. */
  readonly failureCode: string | null;
}

/**
 * Every hold that the provider keeps of one customer since this request for a hold, a first or a new one, was made
 * (FIX-COM-005 box 4; G-COM-005-15), for a request about which more than one hold, or none that can be read, was
 * named. Nothing moves, and no fact comes of it: the owning domain judges the list. `undefined`: no such
 * call for a hold is recorded, or it is still out.
 */
export async function readHoldsSinceRequest(
  database: Database,
  providers: RegisteredPaymentProviders,
  operationId: string,
  context: ProviderCallContext,
  customerReference: ProviderReference,
): Promise<HoldsRead | undefined> {
  const where = 'readHoldsSinceRequest';
  assertDatabase(database, where);
  assertRegistered(providers, where);
  assertOperationId(operationId, where);
  if (!isProviderReference(customerReference)) {
    throw new TypeError(`${where}: the holds are read by the reference of their customer`);
  }
  if (isInsideTransaction()) {
    throw new TypeError(`${where}: must not run inside a caller's transaction`);
  }
  const begun = await database.transaction(async (tx) => {
    const row = (await tx.query<CallRow>(READ_CALL_SQL, [operationId])).rows[0];
    if (row?.operation !== 'authorize' && row?.operation !== 'replaceAuthorization') {
      return undefined;
    }
    if (await isPaymentCallInLease(tx, operationId)) {
      return undefined;
    }
    return { row, startedAt: await databaseTime(tx, where) };
  });
  if (begun === undefined) return undefined;
  const { row, startedAt } = begun;
  if (row.provider !== providers.provider) {
    throw new TypeError(`${where}: the providers are not those of the call`);
  }
  try {
    const listed = await guarded(
      providers.provider,
      'listHolds',
      () => providers.gateway.listHolds({ customerReference, notBefore: row.claimed_at }, context),
      readHoldListAnswer,
    );
    return Object.freeze({ listed, startedAt, failureCode: null });
  } catch (error) {
    if (!isProviderFailure(error)) throw error;
    return Object.freeze({
      listed: Object.freeze({ complete: false as const }),
      startedAt,
      failureCode: error.code,
    });
  }
}

/**
 * Until when the request may be sent again (`PAYMENT_CALL_REPEAT_WINDOW_SECONDS` from its first claim, on the
 * database's clock); `undefined` when no call is recorded. After it nothing of Fixora sends it any more.
 */
export async function paymentCallRepeatableUntil(
  tx: Transaction,
  operationId: string,
): Promise<Date | undefined> {
  const where = 'paymentCallRepeatableUntil';
  assertTransaction(tx, where);
  assertOperationId(operationId, where);
  const { rows } = await tx.query<{ readonly until: Date }>(REPEATABLE_UNTIL_SQL, [
    operationId,
    PAYMENT_CALL_REPEAT_WINDOW_SECONDS,
  ]);
  return rows[0]?.until;
}
