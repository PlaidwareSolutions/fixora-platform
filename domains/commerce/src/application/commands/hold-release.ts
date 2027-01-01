import type { Transaction } from '@fixora/platform-database';
import { MAX_LEASE_MS } from '@fixora/platform-idempotency';
import { readPaymentCallStanding } from '@fixora/platform-payments';

import type { Payment, ProviderCallIntent } from '../../domain/aggregates/model.js';
import {
  type ReleaseStanding,
  isHoldReplaced,
  requestAuthorizationRelease,
} from '../../domain/state-machines/payment-operations.js';
import type { ApprovedScopeView, CommerceEventActor } from '../ports/ports.js';
import { WORK_ORDER_STATES_WORK_COMPLETED } from './assignment-standing.js';
import { isCaptureAttempt, isReplacedHoldRelease } from './capture-attempts.js';
import { requestInTheWay } from './earlier-requests.js';
import { isEverSaidCharged } from './ended-payments.js';
import {
  type CommerceRuntime,
  WORK_ORDER_STATES_KNOWN,
  approvedScopeOf,
  handOver,
  portUnavailable,
} from './runtime.js';

/**
 * G-COM-004-1 step 3 (ADR-0023; test money only): the hold of a job that ended before a charge is freed,
 * whole and once, and nothing is charged. This file holds the three questions of a release: did the job
 * end, is the card free of a charge and of an open request, and the ask itself. The call and its answer
 * run through the advance, as every other call.
 */
export const RELEASE_COMMAND = 'ReleaseAuthorization';

/**
 * What became of the job:
 * - `ENDED`: its work order was cancelled, or the job was taken back from the company, and Service
 *   Execution says that no work was started. Only this frees the hold.
 * - `WORK_MAY_HAVE_STARTED`: it ended the same way, but work was started, or nobody can tell. Work and
 *   materials that were authorized may be owed, so a person decides (founder direction 3 of 2026-12-28).
 * - `COMPLETED_FIRST`: it was taken back after the work was completed, so the company may be owed money.
 * - `JUST_TAKEN_BACK`: it was taken back only moments ago and no start is known yet; one may still be on
 *   its way (`TAKEN_BACK_SETTLES_MS`). Nothing is done; the next check looks again.
 * - `RUNNING`: neither happened.
 * - `UNKNOWN`: Commerce does not know the work order, its state or how its assignment ended.
 */
export type JobEnd =
  'ENDED' | 'WORK_MAY_HAVE_STARTED' | 'COMPLETED_FIRST' | 'JUST_TAKEN_BACK' | 'RUNNING' | 'UNKNOWN';

/**
 * How long after a job was taken back a start may still be saved. "Start work" reads the assignment
 * without a lock and saves later, so a request that began before the end can commit after it. The value is
 * the platform's longest lease of a running request: the API may not be set to a request limit above half
 * of it (`API_REQUEST_TIMEOUT_MS`), so it covers every request twice over. A cancelled work order needs no
 * wait: a start is refused under its lock.
 */
export const TAKEN_BACK_SETTLES_MS = MAX_LEASE_MS;

/** Every value but this one counts as started, also one that is missing or not known (`ApprovedScopeView`). */
const NO_WORK_STARTED = 'NOT_STARTED';

async function readJobEnd(
  runtime: CommerceRuntime,
  scope: ApprovedScopeView | undefined,
): Promise<JobEnd> {
  if (scope === undefined || !WORK_ORDER_STATES_KNOWN.has(scope.workOrderState)) return 'UNKNOWN';
  if (runtime.parties === undefined) throw portUnavailable();
  let assignment: string | undefined;
  let endedAt: Date | null;
  try {
    // asked as if the work were not completed: this answer then says how the assignment itself ended
    const parties = await runtime.parties.partiesOfRequest(
      scope.serviceRequestId,
      scope.assignmentId,
      false,
    );
    assignment = parties?.assignmentStanding;
    endedAt = parties?.assignmentEndedAt ?? null;
  } catch {
    throw portUnavailable();
  }
  if (assignment === undefined || assignment === 'UNKNOWN') return 'UNKNOWN';
  const ended = scope.workStart === NO_WORK_STARTED ? 'ENDED' : 'WORK_MAY_HAVE_STARTED';
  if (scope.workOrderState === 'CANCELLED') {
    return assignment === 'COMPLETED' ? 'UNKNOWN' : ended;
  }
  if (assignment !== 'TAKEN_BACK') return 'RUNNING';
  if (WORK_ORDER_STATES_WORK_COMPLETED.has(scope.workOrderState)) return 'COMPLETED_FIRST';
  if (ended !== 'ENDED') return ended;
  if (endedAt === null) return 'UNKNOWN';
  const settled = runtime.clock().getTime() - endedAt.getTime() > TAKEN_BACK_SETTLES_MS;
  return settled ? 'ENDED' : 'JUST_TAKEN_BACK';
}

/**
 * Asked outside any transaction. The work order is read before its assignment, and the work may start or
 * be completed in between, so "taken back" counts only when the whole question gives it again
 * (G-COM-002-22). Throws `COMMERCE_PORT_UNAVAILABLE` when another domain cannot be read.
 */
export async function jobEndOf(runtime: CommerceRuntime, workOrderId: string): Promise<JobEnd> {
  const scope = await approvedScopeOf(runtime, workOrderId);
  const first = await readJobEnd(runtime, scope);
  if (first !== 'ENDED' || scope?.workOrderState === 'CANCELLED') return first;
  return readJobEnd(runtime, await approvedScopeOf(runtime, workOrderId));
}

/** This charge took nothing for certain: closed, and never sent, or not taken at its only attempt. */
export async function chargeTookNothing(
  tx: Transaction,
  intent: ProviderCallIntent,
): Promise<boolean> {
  if (intent.resolution !== 'RECONCILIATION') return false;
  if (intent.notTakenAt !== null) return true;
  const call = await readPaymentCallStanding(tx, intent.operationId);
  return call === undefined || (call.ownAnswer === 'NOT_APPLIED' && call.attempts === 1);
}

/** The caller holds the payment's lock, so no charge and no raise is asked for meanwhile. */
export async function readReleaseStanding(
  runtime: CommerceRuntime,
  tx: Transaction,
  payment: Payment,
): Promise<ReleaseStanding> {
  const intents = await runtime.intents.listIntentsForPayment(tx, payment.id);
  const charges = intents.filter(isCaptureAttempt);
  let chargeRuledOut = !(await isEverSaidCharged(runtime, tx, payment));
  for (const charge of charges) {
    if (!(await chargeTookNothing(tx, charge))) chargeRuledOut = false;
  }
  let earlierRequestUndecided = false;
  for (const intent of intents) {
    if (
      intent.providerOperation !== 'authorize' &&
      intent.providerOperation !== 'adjustAuthorization' &&
      intent.providerOperation !== 'replaceAuthorization'
    ) {
      continue;
    }
    if ((await requestInTheWay(runtime, tx, intent)) !== undefined) earlierRequestUndecided = true;
  }
  return Object.freeze({ chargeRuledOut, earlierRequestUndecided });
}

export type ReleaseAsk =
  | { readonly kind: 'ASKED'; readonly operationId: string }
  /** Nothing to free any more: charged, ended, or a release was asked for already. */
  | { readonly kind: 'NOT_HELD' }
  /** An earlier ask was taken back; the database allows one for each payment, so a person decides. */
  | { readonly kind: 'ASKED_BEFORE' }
  /** A charge was sent, or nobody knows whether one took money. */
  | { readonly kind: 'CHARGE_NOT_RULED_OUT' }
  /** A hold or a raise has no clear answer yet. */
  | { readonly kind: 'REQUEST_UNDECIDED' };

/**
 * Records the ask for the release under the payment's lock, in the caller's transaction (RH-3, RH-7): the
 * payment moves to `VOID_PENDING`, so a charge is refused from here on. Nothing is sent here. The caller
 * found out just before, outside this transaction, that the job ended.
 */
export async function askForRelease(
  runtime: CommerceRuntime,
  tx: Transaction,
  paymentId: string,
  actor: CommerceEventActor,
): Promise<ReleaseAsk> {
  const payment = await runtime.payments.lockPayment(tx, paymentId);
  if (payment?.state !== 'AUTHORIZED' && payment?.state !== 'CAPTURE_PENDING') {
    return Object.freeze({ kind: 'NOT_HELD' });
  }
  const standing = await readReleaseStanding(runtime, tx, payment);
  if (!standing.chargeRuledOut) return Object.freeze({ kind: 'CHARGE_NOT_RULED_OUT' });
  if (standing.earlierRequestUndecided) return Object.freeze({ kind: 'REQUEST_UNDECIDED' });
  const intents = await runtime.intents.listIntentsForPayment(tx, payment.id);
  if (intents.some((intent) => intent.command === RELEASE_COMMAND)) {
    return Object.freeze({ kind: 'ASKED_BEFORE' });
  }
  const authorizations = await runtime.payments.listAuthorizations(tx, payment.id);
  const release = requestAuthorizationRelease(payment, { authorizations, standing });
  const operationId = runtime.newId();
  await runtime.intents.recordIntent(tx, {
    operationId,
    paymentId: payment.id,
    command: RELEASE_COMMAND,
    amount: release.hold.amount,
    paymentAuthorizationId: release.hold.id,
    askedByUserId: null,
    askedAt: runtime.clock(),
  });
  const saved = await runtime.payments.savePayment(tx, release.change);
  await handOver(runtime, tx, RELEASE_COMMAND, release.transitions, actor);
  await runtime.audit(tx, {
    actor: { type: actor.type, id: actor.id },
    action: 'payment.hold-release.ask',
    resource: { type: 'payment', id: payment.id },
    before: { state: payment.state, version: payment.version },
    after: { state: saved.state, version: saved.version, operation_id: operationId },
  });
  return Object.freeze({ kind: 'ASKED', operationId });
}

/**
 * A release that must not be sent: since it was asked, something said that the card was charged, or
 * that a hold or raise is open after all.
 */
export class ReleaseBlocked extends Error {
  constructor(readonly mayBeCharged: boolean) {
    super('advance: the hold may have been charged, so its release may not be sent');
    this.name = 'ReleaseBlocked';
  }
}

/**
 * The claim's check, the last moment before the send, under the payment's lock. A report about a charge
 * locks the payment before it is recorded, so it is seen here or comes after the claim.
 */
export async function requireReleaseStillSafe(
  runtime: CommerceRuntime,
  tx: Transaction,
  operationId: string,
): Promise<void> {
  const intent = await runtime.intents.loadIntent(tx, operationId);
  if (intent?.providerOperation !== 'releaseAuthorization') return;
  const payment = await runtime.payments.lockPayment(tx, intent.paymentId);
  if (isReplacedHoldRelease(intent)) {
    // RH-13: nothing about the job or its charge holds it back, but the hold that counts is never freed so
    const authorizations = await runtime.payments.listAuthorizations(tx, intent.paymentId);
    const [charge] = await runtime.payments.listCaptures(tx, intent.paymentId);
    if (
      !isHoldReplaced(
        authorizations,
        intent.paymentAuthorizationId,
        charge?.providerReference ?? null,
      )
    ) {
      throw new ReleaseBlocked(false);
    }
    return;
  }
  if (payment?.state !== 'VOID_PENDING') throw new ReleaseBlocked(false);
  const standing = await readReleaseStanding(runtime, tx, payment);
  if (!standing.chargeRuledOut || standing.earlierRequestUndecided) {
    throw new ReleaseBlocked(!standing.chargeRuledOut);
  }
}
