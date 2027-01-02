import { isZero } from '@fixora/money';
import { NEVER_CANCELLED, isProviderFailure } from '@fixora/platform-adapters';
import { AFTER_OUTSIDE, type Transaction, isInsideTransaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { getContext, runWithContext } from '@fixora/platform-observability';
import { type CaptureFeeReading, readCaptureProcessingFee } from '@fixora/platform-payments';

import type { PaymentCapture, ReconciliationItem } from '../../domain/aggregates/model.js';
import { COMMERCE_RECONCILIATION_NOT_APPLICABLE } from '../../domain/errors/commerce-application-errors.js';
import { COMMERCE_PAYMENT_NOT_FOUND } from '../../domain/errors/commerce-errors.js';
import { toPaymentDto } from '../queries/dto.js';
import { paymentFactsNow } from '../queries/one-moment.js';
import { type CaptureOutcome, PAYOUT_NOT_CREATED, recordForPerson } from './payout-creation.js';
import type { PayoutRuntime } from './payout-commands.js';
import { reasonText } from './reason-text.js';
import {
  type CommerceRuntime,
  type UserActor,
  auditPayment,
  notParticipant,
  observed,
  organizationsOf,
  readId,
  requireDatabase,
  requireExpectedVersion,
  requireProviders,
  userActor,
} from './runtime.js';

/**
 * G-COM-005-9 (`docs/implementation/G-COM-005-9-check-capture-again-plan.md`; test money only): a
 * capture whose payout was never set up because the provider showed another amount than Fixora
 * recorded. One staff member asks for the provider's record to be read once more. The payout is set
 * up only when the two amounts are equal. Nobody types an amount, nothing is sent, and a person still
 * releases the payout. Until then the item that shows the difference cannot be closed.
 */

/** The capture whose recorded amount the provider contradicts, while nothing settled it. */
export async function differingCapture(
  runtime: Pick<CommerceRuntime, 'payments' | 'reconciliation'>,
  tx: Transaction,
  paymentId: string,
): Promise<PaymentCapture | undefined> {
  const items = await runtime.reconciliation.listReconciliationItemsForPayment(tx, paymentId);
  if (!items.some(showsDifference)) return undefined;
  // a recorded fee means that the amounts agreed: what is left is a fee as large as the share (F-6)
  const fees = await runtime.payments.listProcessingFees(tx, paymentId);
  return (await runtime.payments.listCaptures(tx, paymentId)).find(
    (capture) =>
      capture.providerReference !== null &&
      !fees.some((fee) => fee.paymentCaptureId === capture.id),
  );
}

/** An item that says the provider and Fixora do not agree about the captured money. */
export const showsDifference = (item: ReconciliationItem): boolean =>
  item.kind === PAYOUT_NOT_CREATED && !isZero(item.difference);

export interface CheckCaptureAgainInput {
  readonly actor: unknown;
  readonly paymentId: unknown;
  readonly reason: unknown;
  readonly expectedVersion?: unknown;
}

/** What the route runs once the ask committed: one read of this capture, under this person. */
export interface CaptureCheck {
  readonly paymentId: string;
  readonly paymentCaptureId: string;
}

export interface CheckCaptureAgainResult {
  readonly outcome: 'unchanged';
  readonly aggregateId: string;
  readonly data: {
    readonly payment: ReturnType<typeof toPaymentDto>;
    readonly request: { readonly payment_capture_id: string; readonly status: 'WAITING' };
  };
  readonly followUp: CaptureCheck;
}

/**
 * `CheckCaptureAgain`: staff with two factors within 15 minutes (the route), a reason, never the payer
 * and never a member of the company being paid. It records the ask; the read follows the commit.
 */
export async function checkCaptureAgainCommand(
  runtime: PayoutRuntime,
  tx: Transaction,
  input: CheckCaptureAgainInput,
): Promise<CheckCaptureAgainResult> {
  const name = 'CheckCaptureAgain';
  const actor = userActor(input.actor, name);
  const paymentId = readId(input.paymentId, 'payment_id');
  return observed(runtime, name, paymentId, async () => {
    const reason = reasonText(input.reason);
    const providers = requireProviders(runtime);
    const payment = await runtime.payments.loadPayment(tx, paymentId);
    if (payment === undefined) throw new AppError(COMMERCE_PAYMENT_NOT_FOUND);
    if (actor.userId === payment.payerUserId) throw notParticipant();
    if ((await organizationsOf(runtime, actor.userId)).includes(payment.payeeOrganizationId)) {
      throw notParticipant();
    }
    requireExpectedVersion(payment.version, input.expectedVersion);
    if (payment.provider !== providers.provider) {
      throw new TypeError(`${name}: the composed provider is not the payment's provider`);
    }
    const capture = await differingCapture(runtime, tx, paymentId);
    if (capture === undefined) {
      throw new AppError(COMMERCE_RECONCILIATION_NOT_APPLICABLE, {
        details: { reason: 'NOTHING_TO_CHECK' },
      });
    }
    await auditPayment(runtime, tx, {
      actor,
      action: 'payment.capture.check-again',
      before: payment,
      after: payment,
      reason,
      extra: { payment_capture_id: capture.id },
    });
    return Object.freeze({
      outcome: 'unchanged' as const,
      aggregateId: paymentId,
      data: Object.freeze({
        payment: toPaymentDto(await paymentFactsNow(runtime, tx, paymentId)),
        request: Object.freeze({ payment_capture_id: capture.id, status: 'WAITING' as const }),
      }),
      followUp: Object.freeze({ paymentId, paymentCaptureId: capture.id }),
    });
  });
}

/** `already_settled`: a colleague's check, or this one repeated, settled the capture before. */
export type CaptureCheckOutcome = CaptureOutcome | 'already_settled' | 'not_read';

/**
 * The read, outside any transaction (ADR-0019 PC-4), then what it established, in one transaction with
 * its audit row. Safe to repeat: a capture settled meanwhile is not read again. A read that fails, or
 * a record without a fee, changes nothing: the item stays open and the person may ask again.
 */
export async function runCaptureCheck(
  runtime: PayoutRuntime,
  check: CaptureCheck,
  userId: string,
): Promise<CaptureCheckOutcome> {
  if (isInsideTransaction()) {
    throw new TypeError('runCaptureCheck: runs outside any transaction (ADR-0019 PC-4)');
  }
  if (getContext() === undefined) {
    return runWithContext({ correlation_id: runtime.newId() }, () =>
      runCaptureCheck(runtime, check, userId),
    );
  }
  const actor = userActor({ type: 'user', userId }, 'runCaptureCheck');
  const providers = requireProviders(runtime);
  const database = requireDatabase(runtime);
  // the differences known before the read: one opened later is newer than what this read will show
  const { capture, known } = await database.transaction(async (tx) => ({
    capture: await differingCapture(runtime, tx, check.paymentId),
    known: (
      await runtime.reconciliation.listReconciliationItemsForPayment(tx, check.paymentId)
    ).map((item) => item.id),
  }));
  if (capture?.id !== check.paymentCaptureId || capture.providerReference === null) {
    return 'already_settled';
  }
  let reading: CaptureFeeReading | null = null;
  let failureCode: string | null = null;
  try {
    reading = await readCaptureProcessingFee(
      providers,
      { providerReference: capture.providerReference },
      {
        correlationId: getContext()?.correlation_id ?? runtime.newId(),
        cancellation: NEVER_CANCELLED,
      },
    );
  } catch (error) {
    if (!isProviderFailure(error)) throw error;
    failureCode = error.code;
  }
  return database.transaction(
    (tx) => settle(runtime, tx, capture, { reading, failureCode, known }, actor),
    AFTER_OUTSIDE,
  );
}

async function settle(
  runtime: PayoutRuntime,
  tx: Transaction,
  capture: PaymentCapture,
  {
    reading,
    failureCode,
    known,
  }: {
    readonly reading: CaptureFeeReading | null;
    readonly failureCode: string | null;
    readonly known: readonly string[];
  },
  actor: UserActor,
): Promise<CaptureCheckOutcome> {
  const before = await runtime.payments.loadPayment(tx, capture.paymentId);
  const outcome =
    reading === null
      ? 'not_read'
      : await recordForPerson(runtime, tx, capture, reading, runtime.clock(), actor, known);
  const after = await runtime.payments.loadPayment(tx, capture.paymentId);
  if (before === undefined || after === undefined) {
    throw new Error('capture check: the capture names no payment');
  }
  await auditPayment(runtime, tx, {
    actor,
    action: 'payment.capture.check-again.result',
    before,
    after,
    extra: { payment_capture_id: capture.id, result: outcome, failure_code: failureCode },
  });
  return outcome;
}
