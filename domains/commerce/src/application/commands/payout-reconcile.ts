import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import {
  type PaymentProviderFact,
  type PayoutReadBasis,
  latestSilentPayoutRead,
  markAnswerCompared,
  readPaymentCall,
} from '@fixora/platform-payments';

import type { Payout, PayoutReleaseIntent } from '../../domain/aggregates/model.js';
import {
  COMMERCE_INTENT_NOT_FOUND,
  COMMERCE_RECONCILIATION_NOT_APPLICABLE,
} from '../../domain/errors/commerce-application-errors.js';
import type { FactSource } from '../../domain/state-machines/common.js';
import {
  confirmPayoutPaid,
  confirmPayoutRelease,
  failPayoutRelease,
  failPendingPayout,
  failReleasedPayout,
  releasePaidPayout,
} from '../../domain/state-machines/payout-operations.js';
import { RECONCILIATION_KINDS, asksReconciliation, closeItem, isWriteConflict } from './advance.js';
import { reasonText } from './reason-text.js';
import { openItem, openItemForRelease } from './payout-advance.js';
import {
  type PayoutCommandResult,
  type PayoutRuntime,
  auditPayout,
  loadPayoutForStaff,
  toPayoutDto,
} from './payout-commands.js';
import {
  mayAskAboutPayout,
  openSilenceItem,
  recordPaid,
  reportDisagreesWith,
} from './payout-silence.js';
import { openItemOfRelease, sameBasis, stuckBasis } from './payout-stuck.js';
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
  readonly silent: boolean;
  /** A stuck payout that can be read: what a read asks about (G-COM-005-9). */
  readonly basis: PayoutReadBasis | undefined;
}> {
  // FOR UPDATE, as every advance, the webhook recorder and the sweeps lock it
  const intent = await runtime.releaseIntents.lockReleaseIntent(tx, operationId);
  if (intent?.payoutId !== payoutId) throw new AppError(COMMERCE_INTENT_NOT_FOUND);
  // under that lock, so a report applied meanwhile is seen
  const payout = await loadPayoutForStaff(runtime, tx, payoutId);
  const silent = await mayAskAboutPayout(runtime, tx, payout, intent);
  const basis = await stuckBasis(runtime, tx, payout, intent);
  if (intent.resolution !== null && !silent && basis === undefined) throw notApplicable('RESOLVED');
  return { intent, payout, silent, basis };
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
 * CONFIRM of a payout never reported on (G-COM-002-10) or of a stuck one (G-COM-005-9): what the latest read found, applied by this
 * person under the release's lock. A rule refusal here is this person's answer and moves nothing.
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
    readonly basis: PayoutReadBasis | undefined;
  },
): Promise<PayoutCommandResult> {
  const name = 'ReconcilePayout';
  const { actor, payout, intent, basis } = input;
  const operationId = intent.operationId;
  const read = await latestSilentPayoutRead(tx, operationId);
  const fact = read?.fact ?? null;
  if (read === undefined || fact === null) throw notApplicable('NOTHING_TO_CONFIRM');
  // review M3: the person confirms the read they saw, never one a colleague made since
  if (input.providerReadId === null) throw requestInvalid(['provider_read_id']);
  if (input.providerReadId !== read.id) throw notApplicable('READ_REPLACED');
  if (basis === undefined) {
    if (await reportDisagreesWith(runtime, tx, payout, intent, fact)) {
      throw notApplicable('REPORT_DISAGREES');
    }
  } else if (read.basis === null || !sameBasis(read.basis, basis)) {
    throw notApplicable('REPORT_SINCE_READ');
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
  const open = intent.resolution === null;
  const pending = open || basis !== undefined;
  const paid = fact.outcome === 'CONFIRMED';
  const applied = pending
    ? paid
      ? releasePaidPayout(payout, move)
      : failPendingPayout(payout, move)
    : paid
      ? confirmPayoutPaid(payout, move)
      : failReleasedPayout(payout, move);
  if (applied.outcome === 'ALREADY_APPLIED') throw notApplicable('RESOLVED');
  if (open) {
    await runtime.releaseIntents.resolveReleaseIntent(tx, operationId, {
      resolution: 'APPLIED',
      resolvedAt: runtime.clock(),
    });
  }
  // G-COM-002-13: this person has compared the call's own answer with the provider's record, so the
  // sweep does not ask about it again. An answer that contradicts the call record keeps no mark
  const result = await readPaymentCall(tx, operationId);
  if (result !== undefined) await markAnswerCompared(tx, operationId, { result, conflict: false });
  let after = await runtime.payoutRecords.savePayout(tx, applied.change);
  await handOver(runtime, tx, name, applied.transitions, personActor(actor));
  if (pending && paid) after = await recordPaid(runtime, tx, after, move, name, personActor(actor));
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
      result: 'APPLIED',
    },
  });
  return Object.freeze({
    outcome: 'changed' as const,
    aggregateId: payout.id,
    data: Object.freeze({ payout: toPayoutDto(after), result: 'APPLIED' as const }),
  });
}

/** Every open item of a stuck request: the confirmed finding answers them all. */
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
  return observed(runtime, name, payoutId, async () => {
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
    const {
      intent,
      payout: current,
      silent,
      basis,
    } = await intentOf(runtime, tx, payoutId, operationId);

    if (action === 'READ') {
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

    if (silent || basis !== undefined) {
      // a report applied since the payout was read above moved it: the person looks again
      requireExpectedVersion(current.version, input.expectedVersion);
      return confirmRead(runtime, tx, {
        actor,
        payout: current,
        intent,
        reason,
        providerReadId,
        basis,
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
      await runtime.releaseIntents.resolveReleaseIntent(tx, operationId, {
        resolution: 'APPLIED',
        resolvedAt: runtime.clock(),
      });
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
  });
}
