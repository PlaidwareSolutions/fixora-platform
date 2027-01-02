import { type Money, compare, equals, isZero, money, subtract } from '@fixora/money';
import { NEVER_CANCELLED, PROVIDER_REJECTED, isProviderFailure } from '@fixora/platform-adapters';
import { AFTER_OUTSIDE, type Transaction, isInsideTransaction } from '@fixora/platform-database';
import { isAppError } from '@fixora/platform-errors';
import { getContext, runWithContext } from '@fixora/platform-observability';
import {
  type CaptureFeeReading,
  type RegisteredPaymentProviders,
  readCaptureProcessingFee,
} from '@fixora/platform-payments';

import type { Payment, PaymentCapture, ReconciliationItem } from '../../domain/aggregates/model.js';
import type { CommerceEventActor } from '../ports/ports.js';
import { RECONCILE_PROVIDER_FACTS_ACTOR } from './actors.js';
import { type ReconciliationKind, closeItem } from './advance.js';
import type { PayoutRuntime } from './payout-commands.js';
import { type UserActor, handOver, personActor, requireDatabase } from './runtime.js';

/**
 * G-COM-002-6 (FIX-COM-002 Part 4; ADR-0021 SC-3 item 4; Commerce section 14): the step after a
 * confirmed capture that records the provider's card processing fee and creates the payout
 * `NOT_ELIGIBLE`. A sweep, not a hook on one path, because a capture is applied on four paths (the
 * call's own answer, a webhook, the provider sweep, a person's confirmation) and the provider's
 * fee record can lag the capture; one finder serves them all.
 *
 * Per capture that carries a provider reference and no processing fee yet:
 *
 * 1. outside any transaction, the provider's record of the capture is read by that reference
 *    (`readCaptureProcessingFee`); it moves no money and settles no call record;
 * 2. in ONE transaction of Commerce's own, and only when the record shows the amount Commerce
 *    recorded for the capture: the fee is recorded (one per capture, the database's key) and the
 *    payout is created from the capture's recorded payee share, `NOT_ELIGIBLE`. Nothing here makes
 *    a payout eligible or releases one (OD-W6-07 A: a person releases).
 *
 * Fail closed, each case one `PAYOUT_NOT_CREATED` reconciliation item for a person and no payout:
 * the provider's record shows another amount or currency; the payee share does not exceed the fee
 * (who carries that loss is FD-11 follow-up F-6, open; the fee is still recorded, it is a fact); the
 * fee stays unreadable beyond `giveUpAfterMs`.
 *
 * **G-COM-005-9, rule E (test money; `docs/implementation/G-COM-005-9-fee-read-again-plan.md`):** a
 * capture handed over only because its fee could not be read is read again on every run, after the
 * captures without an item, until its payout is set up. The item is closed by a staff member, never
 * here; one closed too early is opened again by the next read that fails. An item that shows a
 * difference stays with a person: no run reads that capture again. Only a staff member can ask for one
 * more read (`capture-check.ts`), and its payout is set up when the amounts then match. The payment is locked first, so two sweeps set up one payout and a failed
 * read never opens an item for a payout another sweep has just set up.
 *
 * No amount, reference or id is logged; the summary holds counts only.
 */
export const CREATE_CAPTURE_PAYOUTS_SETTINGS = Object.freeze({
  /** Captures per pass of a run (engineering constant). */
  captureBatch: 100,
  /**
   * How long after the capture an unreadable fee is retried before a person gets it (engineering
   * constant: the provider's record of a fee normally exists with the capture).
   */
  giveUpAfterMs: 24 * 60 * 60 * 1000,
});

export interface PayoutCreationRun {
  /** The instant the give-up margin is measured from (the job's clock). */
  readonly now?: Date;
  /** Stops between captures (the runner's signal and bound). */
  readonly shouldStop?: () => boolean;
  readonly captureBatch?: number;
  readonly giveUpAfterMs?: number;
}

export interface PayoutCreationSummary {
  readonly captures: number;
  /** Counts by outcome; never an id. */
  readonly outcomes: Readonly<Record<string, number>>;
  /** False when no provider is composed: nothing was read. */
  readonly providerComposed: boolean;
  readonly interrupted: boolean;
}

export type CaptureOutcome =
  | 'created'
  | 'already_recorded'
  | 'not_readable_yet'
  | 'handed_unreadable'
  | 'handed_amount_differs'
  | 'handed_share_not_above_fee'
  | 'already_with_person';

export const PAYOUT_NOT_CREATED = 'PAYOUT_NOT_CREATED' satisfies ReconciliationKind;
const OPERATION = 'CreateCapturePayout';
const ACTOR = RECONCILE_PROVIDER_FACTS_ACTOR;

/** Where the walk over the captures with an unreadable fee stopped (a capture id, or none). */
interface Walk {
  afterId: string | undefined;
}

/**
 * The job of one process. A run never rejects for one capture; a capture that fails is counted and
 * read again later. It keeps where its second pass stopped, in memory only: a restart or another
 * replica starts from the first capture again, which repeats a read and changes nothing.
 */
export function createCapturePayoutsJob(
  runtime: PayoutRuntime,
): (run?: PayoutCreationRun) => Promise<PayoutCreationSummary> {
  const walk: Walk = { afterId: undefined };
  return (run: PayoutCreationRun = {}) =>
    getContext() !== undefined
      ? sweep(runtime, run, walk)
      : runWithContext({ correlation_id: runtime.newId() }, () => sweep(runtime, run, walk));
}

async function sweep(
  runtime: PayoutRuntime,
  run: PayoutCreationRun,
  walk: Walk,
): Promise<PayoutCreationSummary> {
  if (isInsideTransaction()) {
    throw new TypeError(
      'createCapturePayouts: runs outside any transaction (ADR-0011 T1, ADR-0019 PC-4)',
    );
  }
  const outcomes: Record<string, number> = {};
  const count = (key: string): void => {
    outcomes[key] = (outcomes[key] ?? 0) + 1;
  };
  const providers = runtime.providers;
  const summary = (captures: number, interrupted: boolean): PayoutCreationSummary =>
    Object.freeze({
      captures,
      outcomes: Object.freeze(outcomes),
      providerComposed: providers !== undefined,
      interrupted,
    });
  if (providers === undefined) return summary(0, false);
  if (run.shouldStop?.() === true) return summary(0, true);
  const database = requireDatabase(runtime);
  const now = run.now ?? runtime.clock();
  const giveUpAfterMs = run.giveUpAfterMs ?? CREATE_CAPTURE_PAYOUTS_SETTINGS.giveUpAfterMs;
  const limit = run.captureBatch ?? CREATE_CAPTURE_PAYOUTS_SETTINGS.captureBatch;
  const from = walk.afterId;
  const { fresh, unreadable } = await database.transaction(async (tx) => ({
    fresh: await runtime.payments.listCapturesAwaitingProcessingFee(tx, {
      provider: providers.provider,
      limit,
    }),
    // G-COM-005-9, rule E: the ones a person already has, only because their fee was unreadable;
    // listed now, so a capture handed over by this run is not read twice in it
    unreadable: await runtime.payments.listCapturesWithUnreadableFee(tx, {
      provider: providers.provider,
      ...(from === undefined ? {} : { afterId: from }),
      limit,
    }),
  }));
  const codes = new Set<string>();
  let captures = 0;
  /**
   * Reads each capture; `givesUp`: an unreadable fee reaches a person; `withPerson`: a person already
   * has these. False when it was stopped.
   */
  const read = async (
    list: readonly PaymentCapture[],
    givesUp: (capture: PaymentCapture) => boolean,
    examined: (capture: PaymentCapture) => void = () => undefined,
    withPerson = false,
  ): Promise<boolean> => {
    for (const capture of list) {
      if (run.shouldStop?.() === true) return false;
      captures += 1;
      examined(capture);
      const overdue = givesUp(capture);
      try {
        count(await createForCapture(runtime, providers, capture, now, overdue));
      } catch (error) {
        codes.add(isAppError(error) ? error.code : 'INTERNAL');
        count('failed');
        // G-COM-002-31: the provider gave no answer, told apart from a fault of Fixora's own, and a
        // refusal (perhaps of this one capture) told apart from silence
        if (isProviderFailure(error)) {
          count(
            error.code !== PROVIDER_REJECTED.code
              ? 'fee_read_failed'
              : withPerson
                ? 'fee_read_refused_with_person'
                : 'fee_read_refused',
          );
        }
        if (!overdue) continue;
        // past the margin a capture that still fails goes to a person, so it cannot head every batch
        try {
          count(
            await database.transaction((tx) =>
              handToPerson(runtime, tx, capture, now, 'handed_unreadable'),
            ),
          );
        } catch {
          count('handoff_failed');
        }
      }
    }
    return true;
  };
  const finished =
    (await read(
      fresh,
      (capture) => now.getTime() - capture.capturedAt.getTime() >= giveUpAfterMs,
    )) &&
    (await read(
      unreadable,
      () => true,
      (capture) => {
        walk.afterId = capture.id;
      },
      true,
    ));
  // the end was reached: the next run starts from the first of them again
  if (finished && unreadable.length < limit) walk.afterId = undefined;
  if (codes.size > 0) {
    runtime.logger.warn('commerce payout creation: captures failed and stay for the next run', {
      error_codes: [...codes].sort().join(','),
    });
  }
  return summary(captures, !finished);
}

async function createForCapture(
  runtime: PayoutRuntime,
  providers: RegisteredPaymentProviders,
  capture: PaymentCapture,
  now: Date,
  overdue: boolean,
): Promise<CaptureOutcome> {
  if (capture.providerReference === null) throw new Error('payout creation: no reference');
  const database = requireDatabase(runtime);
  const reading = await readCaptureProcessingFee(
    providers,
    { providerReference: capture.providerReference },
    {
      correlationId: getContext()?.correlation_id ?? runtime.newId(),
      cancellation: NEVER_CANCELLED,
    },
  );
  if (reading === null) {
    if (!overdue) return 'not_readable_yet';
    return database.transaction(
      (tx) => handToPerson(runtime, tx, capture, now, 'handed_unreadable'),
      AFTER_OUTSIDE,
    );
  }
  return database.transaction((tx) => record(runtime, tx, capture, reading, now), AFTER_OUTSIDE);
}

/** The provider's number less Fixora's, when both are one currency; zero otherwise. */
function differenceOf(reported: Money, recorded: Money): Money {
  if (reported.currency !== recorded.currency) return money(0n, recorded.currency);
  return subtract(reported, recorded);
}

async function record(
  runtime: PayoutRuntime,
  tx: Transaction,
  capture: PaymentCapture,
  reading: CaptureFeeReading,
  now: Date,
): Promise<CaptureOutcome> {
  const { payment, items, settled } = await lockForCapture(runtime, tx, capture);
  if (settled !== undefined) return settled;
  return apply(runtime, tx, { capture, reading, now, payment, items, actor: ACTOR });
}

/**
 * The same for a read a staff member asked for although an item shows a difference (G-COM-005-9,
 * `capture-check.ts`). Once the amounts are equal, the open items about the missing payout are closed
 * under that person; while they differ, one open item shows the difference as it is now.
 *
 * `known`: the items there were when the read began. A difference opened since then comes from another
 * read that this one may be older than, so nothing is saved and the item stays: the person asks again.
 */
export async function recordForPerson(
  runtime: PayoutRuntime,
  tx: Transaction,
  capture: PaymentCapture,
  reading: CaptureFeeReading,
  now: Date,
  person: UserActor,
  known: readonly string[],
): Promise<CaptureOutcome> {
  const { payment, items, settled } = await lockForCapture(runtime, tx, capture);
  if (settled === 'already_recorded') return settled;
  if (items.some((item) => !isZero(item.difference) && !known.includes(item.id))) {
    return 'already_with_person';
  }
  return apply(runtime, tx, {
    capture,
    reading,
    now,
    payment,
    items,
    actor: personActor(person),
    closer: person.userId,
  });
}

interface Reading {
  readonly capture: PaymentCapture;
  readonly reading: CaptureFeeReading;
  readonly now: Date;
  readonly payment: Payment;
  readonly items: readonly ReconciliationItem[];
  readonly actor: CommerceEventActor;
  /** The person whose read closes the open items once the amounts are equal. */
  readonly closer?: string;
}

async function apply(
  runtime: PayoutRuntime,
  tx: Transaction,
  { capture, reading, now, payment, items, actor, closer }: Reading,
): Promise<CaptureOutcome> {
  if (
    !equals(reading.amount, capture.amount) ||
    reading.processingFee.currency !== capture.amount.currency
  ) {
    // the provider's record is not the capture Commerce recorded: nothing is recorded from it
    return openItem(
      runtime,
      tx,
      capture,
      items,
      now,
      'handed_amount_differs',
      differenceOf(reading.amount, capture.amount),
      actor,
    );
  }
  let left = items;
  if (closer !== undefined) {
    for (const item of items) await closeItem(runtime, tx, item.id, closer);
    left = [];
  }
  const split = (await runtime.payments.listFeeSplits(tx, payment.id)).find(
    (candidate) => candidate.payeeAmount.paymentCaptureId === capture.id,
  );
  if (split === undefined) throw new Error('payout creation: the capture has no payee share');
  const share = split.payeeAmount;
  const recorded = await runtime.payments.recordProcessingFee(tx, payment.id, payment.version, {
    paymentCaptureId: capture.id,
    amount: reading.processingFee,
    recordedAt: now,
  });
  if (compare(share.amount, reading.processingFee) <= 0) {
    // F-6 (open): nothing is paid out and nobody is charged; the recorded fee stays as a fact
    return openItem(
      runtime,
      tx,
      capture,
      left,
      now,
      'handed_share_not_above_fee',
      subtract(share.amount, reading.processingFee),
      actor,
    );
  }
  const payout = await runtime.payoutRecords.createPayout(tx, {
    id: runtime.newId(),
    payeeAmountId: share.id,
    processingFeeId: recorded.processingFee.id,
    paymentId: payment.id,
    paymentCaptureId: capture.id,
    payeeOrganizationId: share.payeeOrganizationId,
    payeeShare: share.amount,
    processingFee: reading.processingFee,
    provider: payment.provider,
  });
  await runtime.audit(tx, {
    actor: { type: actor.type, id: actor.id },
    action: 'payout.create',
    resource: { type: 'payout', id: payout.id },
    after: { state: payout.state, version: payout.version, payment_id: payment.id },
  });
  return 'created';
}

/**
 * The payment locked before anything is decided or written (the order of G-COM-005-3), then what
 * another sweep or a person settled meanwhile: a recorded fee ends the capture's reading, and so does
 * an item that shows a difference.
 */
async function lockForCapture(
  runtime: PayoutRuntime,
  tx: Transaction,
  capture: PaymentCapture,
): Promise<{
  readonly payment: Payment;
  readonly items: readonly ReconciliationItem[];
  readonly settled: 'already_recorded' | 'already_with_person' | undefined;
}> {
  const payment = await runtime.payments.lockPayment(tx, capture.paymentId);
  if (payment === undefined) throw new Error('payout creation: the capture names no payment');
  const fees = await runtime.payments.listProcessingFees(tx, payment.id);
  const items = (
    await runtime.reconciliation.listReconciliationItemsForPayment(tx, payment.id)
  ).filter((item) => item.kind === PAYOUT_NOT_CREATED);
  const settled = fees.some((fee) => fee.paymentCaptureId === capture.id)
    ? 'already_recorded'
    : items.some((item) => !isZero(item.difference))
      ? 'already_with_person'
      : undefined;
  return { payment, items, settled };
}

/** A fee that could not be read: one open `PAYOUT_NOT_CREATED` item, opened again once closed. */
async function handToPerson(
  runtime: PayoutRuntime,
  tx: Transaction,
  capture: PaymentCapture,
  now: Date,
  outcome: CaptureOutcome,
): Promise<CaptureOutcome> {
  const { items, settled } = await lockForCapture(runtime, tx, capture);
  if (settled !== undefined) return settled;
  return openItem(
    runtime,
    tx,
    capture,
    items,
    now,
    outcome,
    money(0n, capture.amount.currency),
    ACTOR,
  );
}

/**
 * One `PAYOUT_NOT_CREATED` item. One that shows no difference says nothing an open one does not say
 * already (a fee exactly as large as the share, or a record in another currency), so it is not doubled;
 * nor is one that shows the same difference as an open one.
 */
async function openItem(
  runtime: PayoutRuntime,
  tx: Transaction,
  capture: PaymentCapture,
  items: readonly ReconciliationItem[],
  now: Date,
  outcome: CaptureOutcome,
  difference: Money,
  actor: CommerceEventActor,
): Promise<CaptureOutcome> {
  const open = items.filter((item) => item.status === 'OPEN');
  if (open.some((item) => isZero(difference) || equals(item.difference, difference))) {
    return 'already_with_person';
  }
  const item = await runtime.reconciliation.createReconciliationItem(tx, {
    id: runtime.newId(),
    kind: PAYOUT_NOT_CREATED,
    paymentId: capture.paymentId,
    difference,
    detectedAt: now,
  });
  await handOver(runtime, tx, OPERATION, [], actor, [
    { kind: 'RECONCILIATION_ITEM_OPENED', reconciliationItemId: item.id },
  ]);
  return outcome;
}
