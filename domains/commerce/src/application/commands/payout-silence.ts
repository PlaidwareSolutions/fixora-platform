import { type Money, equals } from '@fixora/money';
import type { Transaction } from '@fixora/platform-database';
import {
  type PaymentProviderFact,
  type PendingPayoutFinding,
  latestPendingPayoutRead,
  readPaymentCall,
} from '@fixora/platform-payments';

import type { Payout, PayoutReleaseIntent } from '../../domain/aggregates/model.js';
import {
  type ProviderMoveInput,
  confirmPayoutPaid,
} from '../../domain/state-machines/payout-operations.js';
import type { CommerceEventActor } from '../ports/ports.js';
import type { PayoutRuntime } from './payout-commands.js';
import { handOver } from './runtime.js';

/**
 * G-COM-002-10 (ADR-0019 PC-5, amendment of 2026-12-24): a payout the provider accepted and never
 * reported on. What `ReconcilePayout` and the webhook recorder share about a person's read of it.
 */

/** A paid or failed result, whoever reported it. */
const resultOf = (fact: {
  readonly subject: string;
  readonly outcome: string;
}): 'PAID' | 'FAILED' | null =>
  fact.outcome === 'DECLINED'
    ? 'FAILED'
    : fact.outcome === 'CONFIRMED' && fact.subject === 'PAYOUT_PAID'
      ? 'PAID'
      : null;

const sameAmount = (a: Money | null, b: Money): boolean =>
  a?.currency === b.currency && equals(a, b);

/**
 * Condition 1 of the amendment: the payout's latest attempt, its call answered `PENDING` with the
 * provider's reference, no paid or failed result applied (the payout's state says so), and either
 * the release still open and handed to a person, or the payout `RELEASED`.
 */
export async function mayAskAboutPayout(
  runtime: PayoutRuntime,
  tx: Transaction,
  payout: Payout,
  intent: PayoutReleaseIntent,
): Promise<boolean> {
  const handedOver =
    payout.state === 'RELEASE_PENDING' &&
    intent.resolution === null &&
    intent.reconciliationItemId !== null;
  const releasedOnly = payout.state === 'RELEASED' && intent.resolution === 'APPLIED';
  if (!handedOver && !releasedOnly) return false;
  const attempts = await runtime.releaseIntents.listReleaseIntents(tx, payout.id);
  if (attempts.at(-1)?.operationId !== intent.operationId) return false;
  return (await readPaymentCall(tx, intent.operationId))?.status === 'PENDING';
}

/**
 * Condition 6: whether a paid or failed report disagrees with what the latest read found and nobody
 * confirmed yet. Such a report moves nothing: a person reconciles the two (PC-9).
 */
export async function disagreesWithUnconfirmedRead(
  tx: Transaction,
  payout: Payout,
  intent: PayoutReleaseIntent,
  fact: PaymentProviderFact,
): Promise<boolean> {
  const reported = resultOf(fact);
  if (reported === null) return false;
  if (payout.state !== 'RELEASE_PENDING' && payout.state !== 'RELEASED') return false;
  const found: PendingPayoutFinding | undefined = (
    await latestPendingPayoutRead(tx, intent.operationId)
  )?.finding;
  return found !== undefined && found !== 'NOTHING' && found !== reported;
}

/** Whether an unapplied report about the payout says another result, or another amount paid. */
export async function reportDisagreesWith(
  runtime: PayoutRuntime,
  tx: Transaction,
  payout: Payout,
  intent: PayoutReleaseIntent,
  read: PaymentProviderFact,
): Promise<boolean> {
  if (read.providerReference === null) throw new Error('payout read: a finding names its payout');
  const reports = await runtime.providerEvents.listUnappliedPayoutReports(tx, {
    provider: intent.provider,
    operationId: intent.operationId,
    providerReference: read.providerReference,
  });
  const found = resultOf(read);
  return reports.some((report) => {
    const reported = resultOf(report);
    if (reported === null) return false;
    return (
      reported !== found || (reported === 'PAID' && !sameAmount(report.amount, payout.amount))
    );
  });
}

/**
 * The second move of a payout shown paid before its release was applied (`releasePaidPayout` was the
 * first, saved and handed over in the same transaction): `RELEASED -> PAID`, by the same fact.
 */
export async function recordPaid(
  runtime: PayoutRuntime,
  tx: Transaction,
  released: Payout,
  input: ProviderMoveInput,
  name: string,
  actor: CommerceEventActor,
): Promise<Payout> {
  const paid = confirmPayoutPaid(released, input);
  if (paid.outcome === 'ALREADY_APPLIED') {
    throw new Error('payout: a payout released just now is already paid');
  }
  const saved = await runtime.payoutRecords.savePayout(tx, paid.change);
  await handOver(runtime, tx, name, paid.transitions, actor);
  return saved;
}

/** The open item a person's confirmation closes: the one that says the outcome is not known. */
export async function openSilenceItem(
  runtime: PayoutRuntime,
  tx: Transaction,
  operationId: string,
): Promise<string | undefined> {
  return (
    (await runtime.reconciliation.findOpenItemOfOperation(
      tx,
      operationId,
      'PROVIDER_OUTCOME_UNKNOWN',
    )) ??
    (await runtime.reconciliation.findOpenItemOfOperation(tx, operationId, 'CONFIRMATION_REQUIRED'))
  );
}
