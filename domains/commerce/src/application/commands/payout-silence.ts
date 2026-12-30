import { type Money, equals } from '@fixora/money';
import type { Transaction } from '@fixora/platform-database';
import {
  type PaymentProviderFact,
  readPaymentCall,
  standingPayoutFindings,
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
 * Condition 1 of the amendment, as corrected on 2026-12-24: the payout's latest attempt, no paid or
 * failed result applied (the payout's state says so), and either (a) the release still open, its call
 * `PENDING`, and handed to a person, or (b) the payout `RELEASED` and its call holding the provider's
 * reference, however that call was settled.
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
  const status = (await readPaymentCall(tx, intent.operationId))?.status;
  return status === 'PENDING' || (releasedOnly && status === 'SUCCEEDED');
}

/**
 * Condition 6: whether a paid or failed report disagrees with what the latest read found and nobody
 * confirmed yet, also a read that the version before the counter kept during a deploy (G-COM-005-39). Such a report moves nothing: a person reconciles the two (PC-9).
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
  const found = await standingPayoutFindings(tx, intent.operationId);
  return found.some((finding) => finding !== reported);
}

/**
 * Review H1: whether a failure of this payout was reported and not applied (it disagreed with a read,
 * or is still held). A paid report arriving after it is older news or a contradiction, so it never
 * applies by itself: `PAID` is final. A failure after a paid report is the ordinary order.
 */
export async function failureAwaits(
  runtime: PayoutRuntime,
  tx: Transaction,
  payout: Payout,
  intent: PayoutReleaseIntent,
  fact: PaymentProviderFact,
): Promise<boolean> {
  if (resultOf(fact) !== 'PAID' || fact.providerReference === null) return false;
  if (payout.state !== 'RELEASE_PENDING' && payout.state !== 'RELEASED') return false;
  const reports = await runtime.providerEvents.listUnappliedPayoutReports(tx, {
    provider: intent.provider,
    operationId: intent.operationId,
    providerReference: fact.providerReference,
  });
  return reports.some((report) => resultOf(report) === 'FAILED');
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
  return reportContradicts(runtime, tx, payout, intent, {
    findings: [resultOf(read)],
    providerReference: read.providerReference,
  });
}

/**
 * The same for everything that the kept reads of this accepted payout showed and no later one took back, also a read
 * that the version before the counter kept during a deploy (G-COM-005-39).
 */
export async function reportDisagreesWithStanding(
  runtime: PayoutRuntime,
  tx: Transaction,
  payout: Payout,
  intent: PayoutReleaseIntent,
): Promise<boolean> {
  const findings = await standingPayoutFindings(tx, intent.operationId);
  const call = await readPaymentCall(tx, intent.operationId);
  // such a read is of the payout that the call itself names
  if (call?.status !== 'PENDING' && call?.status !== 'SUCCEEDED') return false;
  const { providerReference } = call;
  return reportContradicts(runtime, tx, payout, intent, { findings, providerReference });
}

async function reportContradicts(
  runtime: PayoutRuntime,
  tx: Transaction,
  payout: Payout,
  intent: PayoutReleaseIntent,
  shown: {
    readonly findings: readonly ('PAID' | 'FAILED' | null)[];
    readonly providerReference: string;
  },
): Promise<boolean> {
  if (shown.findings.length === 0) return false;
  const reports = await runtime.providerEvents.listUnappliedPayoutReports(tx, {
    provider: intent.provider,
    operationId: intent.operationId,
    providerReference: shown.providerReference,
  });
  return reports.some((report) => {
    const reported = resultOf(report);
    if (reported === null) return false;
    if (reported === 'PAID' && !sameAmount(report.amount, payout.amount)) return true;
    return shown.findings.some((found) => found !== reported);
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

/**
 * The open item a person's read joins and their confirmation closes: the release's own, whatever its
 * kind (review L1: never a second one beside it), else the one that says the outcome is not known.
 */
export async function openSilenceItem(
  runtime: PayoutRuntime,
  tx: Transaction,
  intent: PayoutReleaseIntent,
): Promise<string | undefined> {
  const { operationId, reconciliationItemId } = intent;
  if (reconciliationItemId !== null) {
    const own = await runtime.reconciliation.loadReconciliationItem(tx, reconciliationItemId);
    if (own?.status === 'OPEN') return own.id;
  }
  return (
    (await runtime.reconciliation.findOpenItemOfOperation(
      tx,
      operationId,
      'PROVIDER_OUTCOME_UNKNOWN',
    )) ??
    (await runtime.reconciliation.findOpenItemOfOperation(tx, operationId, 'CONFIRMATION_REQUIRED'))
  );
}
