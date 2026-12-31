import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import {
  type PaymentProviderFact,
  latestSilentPayoutRead,
  markAnswerCompared,
  readPaymentCall,
} from '@fixora/platform-payments';

import type { Payout, PayoutReleaseIntent } from '../../domain/aggregates/model.js';
import {
  COMMERCE_INTENT_NOT_FOUND,
  COMMERCE_RECONCILIATION_NOT_APPLICABLE,
} from '../../domain/errors/commerce-application-errors.js';
import {
  type AlreadyApplied,
  type FactSource,
  precondition,
} from '../../domain/state-machines/common.js';
import {
  type PayoutResult,
  type ProviderMoveInput,
  confirmFailedPayoutPaid,
  confirmPayoutPaid,
  confirmPayoutRelease,
  failPaidPayout,
  failPayoutRelease,
  failPendingPayout,
  failReleasedPayout,
  releasePaidPayout,
} from '../../domain/state-machines/payout-operations.js';
import { RECONCILIATION_KINDS, asksReconciliation, closeItem, isWriteConflict } from './advance.js';
import { keepConfirmer } from './confirmers.js';
import { reasonText } from './reason-text.js';
import { openItem, openItemForRelease } from './payout-advance.js';
import { requestsOfPayout } from './payout-claims.js';
import {
  type PayoutCommandResult,
  type PayoutRuntime,
  auditPayout,
  loadPayoutForStaff,
  toPayoutDto,
} from './payout-commands.js';
import { type PayoutReadWay, isNewestRead, readWayOf, requestOfState } from './payout-outcome.js';
import { openSilenceItem, recordPaid, reportDisagreesWith } from './payout-silence.js';
import { lockReleaseRequests, undecidedRequests } from './payout-start-again.js';
import { openItemOfRelease, readStands, resolveApplied } from './payout-stuck.js';
import {
  type UserActor,
  handOver,
  notParticipant,
  observed,
  organizationsOf,
  personActor,
  personOf,
  readId,
  requestInvalid,
  requireExpectedVersion,
  requireProviders,
  userActor,
} from './runtime.js';

/**
 * `ReconcilePayout` (FIX-COM-002 Part 8, plan P8-D1 to P8-D6; G-COM-002-8; ADR-0019 PC-5, PC-5a
 * option B; OD-W6-08 option A, OD-W6-25 option A): the payout half of `ReconcilePayment`, for one
 * release's provider call. Staff only, a power action (the route). Nobody sets a state by hand and
 * nothing is sent:
 *
 * - `READ`: audited here; after the commit the provider's own record of that call is read, bound to
 *   it (`advancePayoutRelease` with `read`). A fact a read settles always needs a person.
 * - `CONFIRM`: the fact the call record holds, when it needs a person, is applied by the FIX-COM-003
 *   rules with this person as the confirmer: a confirmed release moves the payout to `RELEASED`, a
 *   declined one to `FAILED`. The intent is resolved and its item closed by that person. A fact the
 *   rules refuse moves nothing and hands the intent over (`RECONCILIATION`).
 *
 * G-COM-002-10 (ADR-0019 PC-5, amendment 2026-12-24): both also serve a payout the provider accepted
 * and never reported on, its release handed to a person or already `RELEASED`. `READ` keeps what the
 * provider shows; `CONFIRM` applies what the LATEST read found (paid: released if it was not, then
 * paid; failed: failed), unless a report says otherwise (`REPORT_DISAGREES`). That `CONFIRM` names the
 * read (`provider_read_id`); one replaced since is refused (`READ_REPLACED`).
 *
 * G-COM-005-9: both also serve a stuck payout whose answers disagree or do not fit. `READ` asks the
 * provider about every payout it named for the request; `CONFIRM` applies the finding (exactly one
 * paid: released, then paid; all failed: failed) and closes the request's items. A report or a
 * reference recorded since the read refuses it (`REPORT_SINCE_READ`): the person reads again.
 *
 * G-COM-005-19, G-COM-005-26: and a request whose reports contradict each other, also of a payout that is
 * `PAID` or `FAILED`, and one that a later request replaced. `READ` is kept with the person who asked;
 * `CONFIRM` needs another one (`SECOND_PERSON_NEEDED`), the newest read of any request of the payout, and
 * for "paid" that no other request of it can have paid (`OTHER_REQUEST_UNDECIDED`). The payout then says what the provider shows,
 * the request's items are closed, and nothing is sent. When nobody named a payout for the request, or fewer
 * than it was sent, the account's whole payout list is read, also for a stuck payout: two people again.
 *
 * Never the payer of the payment and never a member of the company being paid. `expected_version`
 * is the payout's.
 */
export interface ReconcilePayoutInput {
  readonly actor: unknown;
  readonly payoutId: unknown;
  readonly operationId: unknown;
  readonly action: unknown;
  readonly reason: unknown;
  /** CONFIRM of a payout never reported on: the id of the read being confirmed (review M3). */
  readonly providerReadId?: unknown;
  readonly expectedVersion?: unknown;
}

const notApplicable = (reason: string): AppError =>
  new AppError(COMMERCE_RECONCILIATION_NOT_APPLICABLE, { details: { reason } });

async function intentOf(
  runtime: PayoutRuntime,
  tx: Transaction,
  payoutId: string,
  operationId: string,
): Promise<{
  readonly intent: PayoutReleaseIntent;
  readonly payout: Payout;
  /** How the provider is asked about it, when that is not the read of an unanswered call. */
  readonly about: PayoutReadWay | undefined;
}> {
  // every request of the payout, oldest first: a confirmation judges them all
  await lockReleaseRequests(runtime, tx, payoutId);
  // FOR UPDATE, as every advance, the webhook recorder and the sweeps lock it
  const intent = await runtime.releaseIntents.lockReleaseIntent(tx, operationId);
  if (intent?.payoutId !== payoutId) throw new AppError(COMMERCE_INTENT_NOT_FOUND);
  // under that lock, so a report applied meanwhile is seen
  const payout = await loadPayoutForStaff(runtime, tx, payoutId);
  const about = await readWayOf(runtime, tx, payout, intent);
  if (intent.resolution !== null && about === undefined) throw notApplicable('RESOLVED');
  return { intent, payout, about };
}

/**
 * The source of the fact to confirm: a provider read keeps the item as its source; a verified
 * webhook is confirmed only with Commerce's own record of that event for this payout's payment.
 */
async function sourceOf(
  runtime: PayoutRuntime,
  tx: Transaction,
  fact: PaymentProviderFact,
  paymentId: string,
  itemId: string,
): Promise<{ readonly source: FactSource; readonly providerEventId: string | null }> {
  const origin = fact.origin;
  if (origin.kind === 'PROVIDER_READ') {
    return {
      source: { kind: 'RECONCILIATION', reconciliationItemId: itemId },
      providerEventId: null,
    };
  }
  if (origin.kind !== 'PROVIDER_EVENT' || !origin.source.startsWith('payments.')) {
    throw notApplicable('NOT_CONFIRMABLE');
  }
  const provider = origin.source.slice('payments.'.length);
  const event = await runtime.providerEvents.loadProviderEvent(tx, provider, origin.eventId);
  if (event?.paymentId !== paymentId) throw notApplicable('EVENT_NOT_RECORDED');
  return {
    source: { kind: 'PROVIDER_EVENT', providerEventId: event.id, eventId: event.providerEventId },
    providerEventId: event.id,
  };
}

/**
 * What a confirmed finding does to the payout, or `undefined` when its state says so already: the failure
 * of a request that a later one replaced, or a payment the payout already shows.
 */
async function moveOf(
  runtime: PayoutRuntime,
  tx: Transaction,
  payout: Payout,
  intent: PayoutReleaseIntent,
  way: PayoutReadWay['way'],
  move: ProviderMoveInput & { readonly fact: { readonly evidence: PaymentProviderFact } },
): Promise<PayoutResult | AlreadyApplied | undefined> {
  const paid = move.fact.evidence.outcome === 'CONFIRMED';
  const { state } = payout;
  if (way !== 'OUTCOME') {
    const pending = intent.resolution === null || way === 'STUCK';
    if (pending) return paid ? releasePaidPayout(payout, move) : failPendingPayout(payout, move);
    return paid ? confirmPayoutPaid(payout, move) : failReleasedPayout(payout, move);
  }
  const ofState = (await requestOfState(runtime, tx, payout)) === intent.operationId;
  if (paid) {
    // only one request can have paid: any other one must be proven not to have. One that carries the
    // payout now is not, and only this line says so. One that may still be sent is not either:
    // `undecidedRequests` says so too
    const requests = await runtime.releaseIntents.listReleaseIntents(tx, payout.id);
    const carried = !ofState && (state === 'RELEASED' || state === 'PAID');
    const sendable = requests.some(
      (one) => one.resolution === null && one.operationId !== intent.operationId,
    );
    const others = await undecidedRequests(runtime, tx, {
      payoutId: payout.id,
      judged: intent.operationId,
    });
    if (carried || sendable || others.operationIds.size > 0 || others.unexplained) {
      throw notApplicable('OTHER_REQUEST_UNDECIDED');
    }
    if (state === 'PAID') {
      // the record names another payout than the one found paid: refused as for a released payout, so its
      // item stays open for a person
      if (move.fact.evidence.providerReference !== payout.providerPayoutReference)
        throw precondition('PROVIDER_REFERENCE_MISMATCH');
      return undefined;
    }
    if (state === 'RELEASE_PENDING') return releasePaidPayout(payout, move);
    if (state === 'FAILED') return confirmFailedPayoutPaid(payout, move);
    return confirmPayoutPaid(payout, move);
  }
  if (!ofState || state === 'FAILED') return undefined;
  if (state === 'PAID') return failPaidPayout(payout, move);
  if (state === 'RELEASED') return failReleasedPayout(payout, move);
  // still open, or stuck and read on the account's whole list
  return failPendingPayout(payout, move);
}

/**
 * CONFIRM of a payout never reported on (G-COM-002-10), of a stuck one (G-COM-005-9) or of a request whose
 * outcome is undecided (G-COM-005-19): what the latest read found, applied by this person under the
 * requests' locks. A rule refusal here is this person's answer and moves nothing.
 */
async function confirmRead(
  runtime: PayoutRuntime,
  tx: Transaction,
  input: {
    readonly actor: UserActor;
    readonly payout: Payout;
    readonly intent: PayoutReleaseIntent;
    readonly reason: string;
    readonly providerReadId: string | null;
    readonly about: PayoutReadWay;
  },
): Promise<PayoutCommandResult> {
  const name = 'ReconcilePayout';
  const { actor, payout, intent, about } = input;
  const { basis } = about;
  const operationId = intent.operationId;
  const read = await latestSilentPayoutRead(tx, operationId);
  const fact = read?.fact ?? null;
  if (read === undefined || fact === null) throw notApplicable('NOTHING_TO_CONFIRM');
  // review M3: the person confirms the read they saw, never one a colleague made since
  if (input.providerReadId === null) throw requestInvalid(['provider_read_id']);
  // nor one that a newer read of another request of this payout may have overtaken
  if (input.providerReadId !== read.id || !(await isNewestRead(runtime, tx, payout.id, read))) {
    throw notApplicable('READ_REPLACED');
  }
  if (basis === undefined) {
    if (await reportDisagreesWith(runtime, tx, payout, intent, fact)) {
      throw notApplicable('REPORT_DISAGREES');
    }
  } else if (read.basis === null) {
    // one person's read that a report contradicted since: the provider is asked again, for two people
    throw notApplicable('REPORT_DISAGREES');
  } else if (!readStands(read, basis)) {
    throw notApplicable('REPORT_SINCE_READ');
  }
  if (about.way === 'OUTCOME') {
    const review = (await runtime.payoutReviews.listReads(tx, payout.id)).find(
      (one) => one.providerReadId === read.id,
    );
    // a read made while the payout was still stuck: nobody is recorded for it, so it is asked again
    if (review === undefined) throw notApplicable('READ_REPLACED');
    if (review.readByUserId === actor.userId) throw notApplicable('SECOND_PERSON_NEEDED');
  }
  // after the requests and before the item, as for a report: of two people who confirm one provider payout for
  // two payouts of Fixora, the second one sees the first
  const { provider } = intent;
  if (fact.providerReference !== null) {
    await runtime.reconciliation.lockProviderObject(tx, provider, fact.providerReference);
  }
  const itemId =
    (basis === undefined
      ? await openSilenceItem(runtime, tx, intent)
      : await openItemOfRelease(runtime, tx, operationId)) ??
    (await openItemForRelease(runtime, tx, { intent, payout }, 'CONFIRMATION_REQUIRED', {
      actor: personActor(actor),
      fact,
    }));
  const move = {
    fact: {
      evidence: fact,
      source: { kind: 'RECONCILIATION' as const, reconciliationItemId: itemId },
    },
    askedUnder: operationId,
    confirmer: personOf(actor),
  };
  const applied = await moveOf(runtime, tx, payout, intent, about.way, move);
  if (applied?.outcome === 'ALREADY_APPLIED') throw notApplicable('RESOLVED');
  if (about.way === 'OUTCOME') {
    // the schema holds the two people too, and that a read is confirmed once
    const at = { userId: actor.userId, at: runtime.clock() };
    if (!(await runtime.payoutReviews.confirmRead(tx, read.id, at)))
      throw notApplicable('RESOLVED');
  }
  if (intent.resolution === null) {
    await resolveApplied(runtime, tx, intent);
  }
  // G-COM-002-13: this person has compared the call's own answer with the provider's record, so the
  // sweep does not ask about it again. An answer that contradicts the call record keeps no mark
  const answer = await readPaymentCall(tx, operationId);
  if (answer !== undefined) {
    await markAnswerCompared(tx, operationId, { result: answer, conflict: false });
  }
  // the payout already said so: the finding is recorded and its items are closed
  const result = applied === undefined ? ('ALREADY_APPLIED' as const) : ('APPLIED' as const);
  let after = payout;
  if (applied !== undefined) {
    // G-COM-005-55: a provider payout is recorded for one payout of Fixora only
    if (await isRecordedElsewhere(runtime, tx, payout, provider, fact.providerReference)) {
      throw notApplicable('REPORT_DISAGREES');
    }
    after = await runtime.payoutRecords.savePayout(tx, applied.change);
    await handOver(runtime, tx, name, applied.transitions, personActor(actor));
    if (after.state === 'RELEASED') {
      after = await recordPaid(runtime, tx, after, move, name, personActor(actor));
    }
  }
  await closeItem(runtime, tx, itemId, actor.userId);
  if (basis !== undefined) await closeItemsOf(runtime, tx, operationId, actor.userId);
  await auditPayout(runtime, tx, {
    actor,
    action: 'payout.reconcile.confirm',
    before: payout,
    after,
    reason: input.reason,
    extra: {
      operation_id: operationId,
      reconciliation_item_id: itemId,
      confirmed_by_user_id: actor.userId,
      provider_read: read.finding,
      provider_read_id: read.id,
      provider_read_at: read.readAt.toISOString(),
      result,
    },
  });
  return Object.freeze({
    outcome: applied === undefined ? ('unchanged' as const) : ('changed' as const),
    aggregateId: payout.id,
    data: Object.freeze({ payout: toPayoutDto(after), result }),
  });
}

/** Whether another payout of Fixora already has this provider payout. */
async function isRecordedElsewhere(
  runtime: PayoutRuntime,
  tx: Transaction,
  payout: Payout,
  provider: string,
  providerReference: string | null,
): Promise<boolean> {
  if (providerReference === null) return false;
  const { requests } = await requestsOfPayout(runtime, tx, { provider, providerReference });
  for (const payoutId of new Set(requests.map((request) => request.payoutId))) {
    if (payoutId === payout.id) continue;
    const other = await runtime.payoutRecords.loadPayout(tx, payoutId);
    if (other?.providerPayoutReference === providerReference) return true;
  }
  return false;
}

/** Before the provider is asked: one open item shows the request until its outcome is recorded. */
async function showUndecided(
  runtime: PayoutRuntime,
  tx: Transaction,
  release: { readonly intent: PayoutReleaseIntent; readonly payout: Payout },
  actor: UserActor,
): Promise<void> {
  const { operationId } = release.intent;
  if ((await openItemOfRelease(runtime, tx, operationId)) !== undefined) return;
  await openItemForRelease(runtime, tx, release, 'PROVIDER_ANSWER_CONFLICT', {
    actor: personActor(actor),
  });
}

/** Every open item of a request that was read: the confirmed finding answers them all. */
async function closeItemsOf(
  runtime: PayoutRuntime,
  tx: Transaction,
  operationId: string,
  userId: string,
): Promise<void> {
  for (const kind of RECONCILIATION_KINDS) {
    for (;;) {
      const open = await runtime.reconciliation.findOpenItemOfOperation(tx, operationId, kind);
      if (open === undefined) break;
      await closeItem(runtime, tx, open, userId);
    }
  }
}

export async function reconcilePayoutCommand(
  runtime: PayoutRuntime,
  tx: Transaction,
  input: ReconcilePayoutInput,
): Promise<PayoutCommandResult> {
  const name = 'ReconcilePayout';
  const actor = userActor(input.actor, name);
  const payoutId = readId(input.payoutId, 'payout_id');
  const work = async () => {
    const operationId = readId(input.operationId, 'operation_id');
    const action = input.action;
    if (action !== 'READ' && action !== 'CONFIRM') throw requestInvalid(['action']);
    const reason = reasonText(input.reason);
    const providerReadId =
      input.providerReadId === undefined ? null : readId(input.providerReadId, 'provider_read_id');
    // only a confirmation names a read
    if (action === 'READ' && providerReadId !== null) throw requestInvalid(['provider_read_id']);
    requireProviders(runtime);
    const payout = await loadPayoutForStaff(runtime, tx, payoutId);
    requireExpectedVersion(payout.version, input.expectedVersion);
    // never a member of the company being paid, and never the payer, read before the first write
    if ((await organizationsOf(runtime, actor.userId)).includes(payout.payeeOrganizationId)) {
      throw notParticipant();
    }
    const payment = await runtime.payments.loadPayment(tx, payout.paymentId);
    if (payment === undefined) throw new Error('ReconcilePayout: the payout names no payment');
    if (actor.userId === payment.payerUserId) throw notParticipant();
    const { intent, payout: current, about } = await intentOf(runtime, tx, payoutId, operationId);

    if (action === 'READ') {
      if (about?.way === 'OUTCOME')
        await showUndecided(runtime, tx, { intent, payout: current }, actor);
      await auditPayout(runtime, tx, {
        actor,
        action: 'payout.reconcile.read',
        before: payout,
        after: payout,
        reason,
        extra: { operation_id: operationId },
      });
      return Object.freeze({
        outcome: 'unchanged' as const,
        aggregateId: payoutId,
        data: Object.freeze({
          payout: toPayoutDto(payout),
          request: Object.freeze({ operation_id: operationId, status: 'WAITING' as const }),
        }),
        followUp: Object.freeze({ operationId, read: true }),
      });
    }

    if (about !== undefined) {
      // a report applied since the payout was read above moved it: the person looks again
      requireExpectedVersion(current.version, input.expectedVersion);
      return confirmRead(runtime, tx, {
        actor,
        payout: current,
        intent,
        reason,
        providerReadId,
        about,
      });
    }
    // a read was named and there is none to confirm any more
    if (providerReadId !== null) throw notApplicable('READ_REPLACED');

    // CONFIRM: PC-5a option B. The recorded result, from the call record (PC-8)
    const result = await readPaymentCall(tx, operationId);
    if (result === undefined) throw notApplicable('NOTHING_TO_CONFIRM');
    if (result.status === 'UNKNOWN') throw notApplicable('OPEN');
    if (result.status !== 'SUCCEEDED' && result.status !== 'DECLINED') {
      throw notApplicable('NOTHING_TO_CONFIRM');
    }
    const fact = result.fact;
    if (fact?.needsConfirmation !== true) throw notApplicable('NOTHING_TO_CONFIRM');
    let itemId = intent.reconciliationItemId;
    if (itemId === null) {
      const opened = await openItem(runtime, tx, intent, payout, 'CONFIRMATION_REQUIRED', {
        resolve: false,
        actor: personActor(actor),
        fact,
      });
      itemId = opened.kind === 'RECONCILIATION' ? opened.reconciliationItemId : null;
    }
    if (itemId === null) throw new Error('ReconcilePayout: no reconciliation item to resolve');
    const { source, providerEventId } = await sourceOf(runtime, tx, fact, payout.paymentId, itemId);
    const moveInput = {
      fact: { evidence: fact, source },
      askedUnder: operationId,
      confirmer: personOf(actor),
    };
    let applied;
    let kind: 'APPLIED' | 'ALREADY_APPLIED' | 'RECONCILIATION';
    let after = payout;
    try {
      applied =
        fact.outcome === 'DECLINED'
          ? failPayoutRelease(payout, moveInput)
          : confirmPayoutRelease(payout, moveInput);
    } catch (error) {
      if (isWriteConflict(error) || !asksReconciliation(error)) throw error;
      applied = undefined;
    }
    if (applied === undefined) {
      // the rules refused the confirmed fact: nothing moves, the intent is handed over with its item
      await runtime.releaseIntents.resolveReleaseIntent(tx, operationId, {
        resolution: 'RECONCILIATION',
        resolvedAt: runtime.clock(),
      });
      kind = 'RECONCILIATION';
    } else {
      await resolveApplied(runtime, tx, intent);
      if (applied.outcome === 'ALREADY_APPLIED') {
        kind = 'ALREADY_APPLIED';
      } else {
        after = await runtime.payoutRecords.savePayout(tx, applied.change);
        await handOver(runtime, tx, name, applied.transitions, personActor(actor));
        kind = 'APPLIED';
      }
      await closeItem(runtime, tx, itemId, actor.userId);
    }
    await auditPayout(runtime, tx, {
      actor,
      action: 'payout.reconcile.confirm',
      before: payout,
      after,
      reason,
      extra: {
        operation_id: operationId,
        reconciliation_item_id: itemId,
        confirmed_by_user_id: actor.userId,
        ...(providerEventId === null ? {} : { provider_event_id: providerEventId }),
        result: kind,
      },
    });
    return Object.freeze({
      outcome: kind === 'APPLIED' ? ('changed' as const) : ('unchanged' as const),
      aggregateId: payoutId,
      data: Object.freeze({ payout: toPayoutDto(after), result: kind }),
    });
  };
  const { action, operationId } = input;
  return observed(runtime, name, payoutId, () =>
    keepConfirmer(runtime, tx, { action, operationId, userId: actor.userId }, work),
  );
}
