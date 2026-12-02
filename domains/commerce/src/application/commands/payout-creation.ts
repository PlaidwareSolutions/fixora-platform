import { type Money, compare, equals, money, subtract } from '@fixora/money';
import { NEVER_CANCELLED } from '@fixora/platform-adapters';
import { type Transaction, isInsideTransaction } from '@fixora/platform-database';
import { isAppError } from '@fixora/platform-errors';
import { getContext, runWithContext } from '@fixora/platform-observability';
import {
  type CaptureFeeReading,
  type RegisteredPaymentProviders,
  readCaptureProcessingFee,
} from '@fixora/platform-payments';

import type { PaymentCapture } from '../../domain/aggregates/model.js';
import { RECONCILE_PROVIDER_FACTS_ACTOR } from './actors.js';
import type { ReconciliationKind } from './advance.js';
import type { PayoutRuntime } from './payout-commands.js';
import { handOver, requireDatabase } from './runtime.js';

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
 * fee stays unreadable beyond `giveUpAfterMs`. A capture whose payment holds such an item is not
 * read again. No amount, reference or id is logged; the summary holds counts only.
 */
export const CREATE_CAPTURE_PAYOUTS_SETTINGS = Object.freeze({
  /** Captures per run (engineering constant). */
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

type CaptureOutcome =
  | 'created'
  | 'already_recorded'
  | 'not_readable_yet'
  | 'handed_unreadable'
  | 'handed_amount_differs'
  | 'handed_share_not_above_fee'
  | 'already_with_person';

const KIND: ReconciliationKind = 'PAYOUT_NOT_CREATED';
const OPERATION = 'CreateCapturePayout';
const ACTOR = RECONCILE_PROVIDER_FACTS_ACTOR;

/** One run. Never rejects for one capture; a capture that fails is counted and read again later. */
export async function createCapturePayoutsSweep(
  runtime: PayoutRuntime,
  run: PayoutCreationRun = {},
): Promise<PayoutCreationSummary> {
  if (getContext() !== undefined) return sweep(runtime, run);
  return runWithContext({ correlation_id: runtime.newId() }, () => sweep(runtime, run));
}

async function sweep(
  runtime: PayoutRuntime,
  run: PayoutCreationRun,
): Promise<PayoutCreationSummary> {
  if (isInsideTransaction()) {
    throw new TypeError(
      'createCapturePayoutsSweep: runs outside any transaction (ADR-0011 T1, ADR-0019 PC-4)',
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
  const candidates = await database.transaction((tx) =>
    runtime.payments.listCapturesAwaitingProcessingFee(tx, {
      provider: providers.provider,
      limit: run.captureBatch ?? CREATE_CAPTURE_PAYOUTS_SETTINGS.captureBatch,
    }),
  );
  const codes = new Set<string>();
  let captures = 0;
  let interrupted = false;
  for (const capture of candidates) {
    if (run.shouldStop?.() === true) {
      interrupted = true;
      break;
    }
    captures += 1;
    const overdue = now.getTime() - capture.capturedAt.getTime() >= giveUpAfterMs;
    try {
      count(await createForCapture(runtime, providers, capture, now, overdue));
    } catch (error) {
      codes.add(isAppError(error) ? error.code : 'INTERNAL');
      count('failed');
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
  if (codes.size > 0) {
    runtime.logger.warn('commerce payout creation: captures failed and stay for the next run', {
      error_codes: [...codes].sort().join(','),
    });
  }
  return summary(captures, interrupted);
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
    return database.transaction((tx) =>
      handToPerson(runtime, tx, capture, now, 'handed_unreadable'),
    );
  }
  return database.transaction((tx) => record(runtime, tx, capture, reading, now));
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
  const payment = await runtime.payments.loadPayment(tx, capture.paymentId);
  if (payment === undefined) throw new Error('payout creation: the capture names no payment');
  const fees = await runtime.payments.listProcessingFees(tx, payment.id);
  if (fees.some((fee) => fee.paymentCaptureId === capture.id)) return 'already_recorded';
  if (
    !equals(reading.amount, capture.amount) ||
    reading.processingFee.currency !== capture.amount.currency
  ) {
    // the provider's record is not the capture Commerce recorded: nothing is recorded from it
    return handToPerson(
      runtime,
      tx,
      capture,
      now,
      'handed_amount_differs',
      differenceOf(reading.amount, capture.amount),
    );
  }
  const split = (await runtime.payments.listFeeSplits(tx, payment.id)).find(
    (candidate) => candidate.payeeAmount.paymentCaptureId === capture.id,
  );
  if (split === undefined) throw new Error('payout creation: the capture has no payee share');
  const share = split.payeeAmount;
  // a stale version is a write conflict: the transaction rolls back and the next run reads again
  const recorded = await runtime.payments.recordProcessingFee(tx, payment.id, payment.version, {
    paymentCaptureId: capture.id,
    amount: reading.processingFee,
    recordedAt: now,
  });
  if (compare(share.amount, reading.processingFee) <= 0) {
    // F-6 (open): nothing is paid out and nobody is charged; the recorded fee stays as a fact
    return handToPerson(
      runtime,
      tx,
      capture,
      now,
      'handed_share_not_above_fee',
      subtract(share.amount, reading.processingFee),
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
    actor: { type: ACTOR.type, id: ACTOR.id },
    action: 'payout.create',
    resource: { type: 'payout', id: payout.id },
    after: { state: payout.state, version: payout.version, payment_id: payment.id },
  });
  return 'created';
}

/** One `PAYOUT_NOT_CREATED` item per payment: a payment already holding one keeps it. */
async function handToPerson(
  runtime: PayoutRuntime,
  tx: Transaction,
  capture: PaymentCapture,
  now: Date,
  outcome: CaptureOutcome,
  difference: Money = money(0n, capture.amount.currency),
): Promise<CaptureOutcome> {
  const items = await runtime.reconciliation.listReconciliationItemsForPayment(
    tx,
    capture.paymentId,
  );
  if (items.some((item) => item.kind === KIND)) return 'already_with_person';
  const item = await runtime.reconciliation.createReconciliationItem(tx, {
    id: runtime.newId(),
    kind: KIND,
    paymentId: capture.paymentId,
    difference,
    detectedAt: now,
  });
  await handOver(runtime, tx, OPERATION, [], ACTOR, [
    { kind: 'RECONCILIATION_ITEM_OPENED', reconciliationItemId: item.id },
  ]);
  return outcome;
}
