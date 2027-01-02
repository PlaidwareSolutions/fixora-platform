import { AFTER_OUTSIDE, type Transaction } from '@fixora/platform-database';
import { NEVER_CANCELLED, isProviderFailure } from '@fixora/platform-adapters';
import { AppError } from '@fixora/platform-errors';
import { getContext } from '@fixora/platform-observability';
import { type DisputeListItem, readChargeDisputes } from '@fixora/platform-payments';

import { COMMERCE_RECONCILIATION_NOT_APPLICABLE } from '../../domain/errors/commerce-application-errors.js';
import { COMMERCE_PAYMENT_NOT_FOUND } from '../../domain/errors/commerce-errors.js';
import {
  checkStands,
  disputeCheckFinding,
  mostOfList,
  receivedBefore,
  returnedByList,
} from '../../domain/state-machines/dispute-result.js';
import type { Payment } from '../../domain/aggregates/model.js';
import type { DisputeCheckFinding } from '../../domain/value-objects/vocabulary.js';
import { type PaymentDto, toPaymentDto } from '../queries/dto.js';
import { paymentFactsNow } from '../queries/one-moment.js';
import { isNoDisputeAnAnswer, isRefusedDisputeToCheck } from './given-back.js';
import { tellOfHeldPayouts } from './held-payouts.js';
import type { PayoutRuntime } from './payout-commands.js';
import { reasonText } from './reason-text.js';
import {
  type CommandResult,
  type CommerceRuntime,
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
 * `CheckPaymentDisputes` (FIX-COM-005; G-COM-005-5, G-COM-005-8; `docs/04-domains/07-commerce.md`,
 * amendment of 2026-12-24 "disputes that the reports cannot settle"), for test money. A staff member
 * asks, with a reason, what the provider shows now for every dispute of a disputed payment. Nothing
 * is sent about a dispute, no money moves, and no state is set: after the commit the provider's list
 * is read outside any transaction, and what it showed is kept as one row, which the payout rule reads
 * (`disputeStands`). Never the payer, never a member of the company being paid; whoever asked cannot
 * release the payout (`closedDisputeItem`).
 */
export interface CheckPaymentDisputesInput {
  readonly actor: unknown;
  readonly paymentId: unknown;
  readonly reason: unknown;
  readonly expectedVersion?: unknown;
}

export interface DisputeCheckFollowUp {
  readonly paymentId: string;
  readonly askedByUserId: string;
}

export interface CheckPaymentDisputesResult extends CommandResult<{
  readonly payment: PaymentDto;
}> {
  readonly checkFollowUp: DisputeCheckFollowUp;
}

export async function checkPaymentDisputesCommand(
  runtime: CommerceRuntime,
  tx: Transaction,
  input: CheckPaymentDisputesInput,
): Promise<CheckPaymentDisputesResult> {
  const name = 'CheckPaymentDisputes';
  const actor = userActor(input.actor, name);
  const paymentId = readId(input.paymentId, 'payment_id');
  return observed(runtime, name, paymentId, async () => {
    const reason = reasonText(input.reason);
    requireProviders(runtime);
    const payment = await runtime.payments.loadPayment(tx, paymentId);
    if (payment === undefined) throw new AppError(COMMERCE_PAYMENT_NOT_FOUND);
    if (actor.userId === payment.payerUserId) throw notParticipant();
    if ((await organizationsOf(runtime, actor.userId)).includes(payment.payeeOrganizationId)) {
      throw notParticipant();
    }
    requireExpectedVersion(payment.version, input.expectedVersion);
    if (!(await isToCheck(runtime, tx, payment))) {
      throw new AppError(COMMERCE_RECONCILIATION_NOT_APPLICABLE, {
        details: { reason: 'NOT_DISPUTED' },
      });
    }
    await auditPayment(runtime, tx, {
      actor,
      action: 'payment.dispute.check',
      before: payment,
      after: payment,
      reason,
      extra: {},
    });
    return Object.freeze({
      outcome: 'unchanged' as const,
      aggregateId: paymentId,
      data: Object.freeze({
        payment: toPaymentDto(await paymentFactsNow(runtime, tx, paymentId)),
      }),
      checkFollowUp: Object.freeze({ paymentId, askedByUserId: actor.userId }),
    });
  });
}

/** A disputed payment, or a charge of which a dispute was reported and refused (G-COM-005-16, G-COM-005-34). */
const isToCheck = async (
  runtime: CommerceRuntime,
  tx: Transaction,
  payment: Payment,
): Promise<boolean> =>
  payment.state === 'DISPUTED' || (await isRefusedDisputeToCheck(runtime, tx, payment));

/** A read the provider did not answer: counted and logged by its stable code, never an id. */
function reportUnread(runtime: CommerceRuntime, code: string): void {
  try {
    runtime.logger.warn('commerce: the disputes of a payment could not be read', {
      operation: 'CheckPaymentDisputes',
      error_code: code,
    });
    runtime.counter.add(1, {
      operation: 'CheckPaymentDisputes',
      result: 'unsettled',
      error_code: code,
    });
  } catch {
    // telemetry never fails the work it observes
  }
}

/**
 * The read itself, once the ask committed (ADR-0019 PC-4). `undefined` when the payment is not
 * disputed. A list that failed, or was not read to its end, is kept as `NOT_READ`, so it replaces an
 * earlier answer. So is a list that shows every dispute won while a report that came in during the read
 * says otherwise: that report was judged before this finding existed, so the finding tells the person.
 * The finding is made under the payment's lock, as every report is recorded.
 */
export async function runDisputeCheck(
  runtime: PayoutRuntime,
  followUp: DisputeCheckFollowUp,
): Promise<DisputeCheckFinding | undefined> {
  const { paymentId, askedByUserId } = followUp;
  const providers = requireProviders(runtime);
  const database = requireDatabase(runtime);
  const begun = await database.transaction(async (tx) => {
    const payment = await runtime.payments.loadPayment(tx, paymentId);
    if (payment === undefined || !(await isToCheck(runtime, tx, payment))) return undefined;
    if (payment.provider !== providers.provider) {
      throw new TypeError('runDisputeCheck: the providers are not those of the payment');
    }
    const captures = await runtime.payments.listCaptures(tx, paymentId);
    const start = await runtime.providerEvents.providerAskStart(tx);
    return { charges: new Set(captures.map((c) => c.providerReference)), ...start };
  });
  if (begun === undefined) return undefined;
  let listed: DisputeListItem[] | null = [];
  try {
    for (const disputedReference of begun.charges) {
      // a capture without a reference cannot be asked about, so the list is not whole
      if (disputedReference === null) {
        listed = null;
        break;
      }
      const answer = await readChargeDisputes(
        providers,
        { disputedReference },
        { correlationId: getContext()?.correlation_id ?? paymentId, cancellation: NEVER_CANCELLED },
      );
      if (!answer.complete) {
        listed = null;
        break;
      }
      listed.push(...answer.disputes);
    }
  } catch (error) {
    if (!isProviderFailure(error)) throw error;
    reportUnread(runtime, error.code);
    listed = null;
  }
  return database.transaction(async (tx) => {
    const payment = await runtime.payments.lockPayment(tx, paymentId);
    if (payment === undefined) throw new Error('runDisputeCheck: the payment vanished');
    const reports = await runtime.providerEvents.listDisputeReports(tx, paymentId);
    const known = reports.flatMap((r) =>
      r.providerReference === null ? [] : [r.providerReference],
    );
    const knownReports = reports.filter((r) => receivedBefore(r, begun.startedAt)).length;
    const found = disputeCheckFinding(listed, new Set(known));
    const finding =
      found === 'ALL_WON' &&
      !checkStands({ finding: found, startedAt: begun.startedAt, knownReports }, reports)
        ? 'NOT_READ'
        : found;
    const returned = returnedByList(
      payment,
      listed,
      finding,
      begun.charges.size > 0 && (await isNoDisputeAnAnswer(runtime, tx, payment)),
    );
    await runtime.providerEvents.recordDisputeCheck(tx, {
      paymentId,
      askedByUserId,
      finding,
      startedAt: begun.startedAt,
      startedOrder: begun.startedOrder,
      knownReports,
      returned,
      most:
        returned === null && begun.charges.size > 0
          ? mostOfList(payment, reports, listed, finding)
          : null,
    });
    // a payout that this answer holds back is shown to a person until it can go
    await tellOfHeldPayouts(runtime, tx, payment, 'CheckPaymentDisputes', {
      type: 'user',
      id: askedByUserId,
    });
    return finding;
  }, AFTER_OUTSIDE);
}
