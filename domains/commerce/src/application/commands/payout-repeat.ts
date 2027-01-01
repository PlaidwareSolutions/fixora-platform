import type { Transaction } from '@fixora/platform-database';
import {
  type PaymentCallResult,
  isPaymentCallInRepeatWindow,
  readPaymentCall,
  readPaymentCallStanding,
} from '@fixora/platform-payments';

import type {
  Payout,
  PayoutReleaseIntent,
  PayoutReleaseRepeat,
} from '../../domain/aggregates/model.js';
import { type Precondition, precondition } from '../../domain/state-machines/common.js';
import { requireEligiblePayout } from '../../domain/state-machines/payout-operations.js';
import { reportsAboutPayout } from './earlier-payouts.js';
import {
  type PayoutCommandResult,
  type PayoutRuntime,
  type ReleasePayoutInput,
  auditPayout,
  earlierAnswerInConflict,
  eligibilityFactsOf,
  loadPayoutForStaff,
  releaseRuleOf,
  requireNoUnmatchedDispute,
  requireNotSetUpBy,
  toPayoutDto,
} from './payout-commands.js';
import { earlierRequestsRefuse } from './payout-start-again.js';
import { closedItemHoldingPayout } from './refund-unpaid.js';
import { isStuck } from './payout-stuck.js';
import { reasonText } from './reason-text.js';
import {
  notParticipant,
  observed,
  organizationsOf,
  readId,
  requireExpectedVersion,
  requireProviders,
  userActor,
} from './runtime.js';

/**
 * `RepeatPayoutRelease` (G-COM-005-9; owner decision 2026-12-24, test money only; ADR-0019, amendment
 * 2026-12-24, part A): a second staff member asks the provider again for a payout it was too busy to
 * take or could not be reached for. The SAME request goes out under the SAME operation id, and only
 * while the provider still remembers that id, so if the first one did arrive, the provider answers
 * with that payout instead of making another. Nothing repeats on its own.
 */

/**
 * A repeat that nobody asked for yet, in the place of a repeat's id (G-COM-005-23). After it comes only what
 * says no moment: an item that a version before `closed_at` closed. No repeat has this id.
 */
const NEXT_REPEAT = '00000000-0000-0000-0000-000000000000';

/**
 * Why the request may not be sent again, from Fixora's own payment records only, or `null`. Asked by
 * the command and once more inside the claim, the last moment before the send; it runs plain reads.
 * `asked` is who asks for the repeat: the person at the button; or nobody yet, when the staff view asks
 * (`mayRepeat`); or, before the send, the recorded repeat.
 */
export async function repeatRefusal(
  runtime: PayoutRuntime,
  tx: Transaction,
  release: PayoutReleaseIntent,
  payout: Payout,
  asked: { readonly askedByUserId: string | undefined; readonly id?: string },
): Promise<Precondition | null> {
  const { operationId } = release;
  // the item says so until a person or a report says otherwise
  const item = await runtime.reconciliation.findOpenItemOfOperation(
    tx,
    operationId,
    'PROVIDER_NOT_APPLIED',
  );
  if (payout.state !== 'RELEASE_PENDING' || item === undefined) return 'REPEAT_NOT_APPLICABLE';
  // a report of any kind about this request, also one that names only its payout (G-COM-002-20): the
  // provider may know the payout after all. One about an earlier request, whose failure let this one be
  // asked, says nothing about it: `earlierRequestsRefuse` judges it below (G-COM-005-26). One that names no
  // request (`null`) is never an earlier one's
  const requests = await runtime.releaseIntents.listReleaseIntents(tx, payout.id);
  const earlier = new Set<string | null>(
    requests.map((one) => one.operationId).filter((id) => id !== operationId),
  );
  const reports = await reportsAboutPayout(runtime, tx, payout.id);
  if (reports.some((one) => !earlier.has(one.operationId))) {
    return 'PROVIDER_REPORTED';
  }
  if (await earlierAnswerInConflict(runtime, tx, payout.id)) return 'EARLIER_ANSWER_IN_CONFLICT';
  const { reconciliation } = runtime;
  // Whoever asks for the repeat decides that the money goes out, so they must have judged nothing about
  // the payout, ever. Whoever released may have judged something since (G-COM-005-23): the repeat is then
  // another person's decision, made after it. What the releaser does after the repeat was asked for is
  // news to that person, so it stops the send, and somebody has to ask again. An item of theirs that says no
  // moment would stop every repeat just before the send, so none is offered or taken
  const people: readonly {
    readonly userId: string | undefined;
    readonly sinceRepeatId?: string;
    readonly judged: Precondition;
  }[] = [
    { userId: asked.askedByUserId, judged: 'SECOND_PERSON_NEEDED' },
    {
      userId: release.askedByUserId,
      sinceRepeatId: asked.id ?? NEXT_REPEAT,
      judged: asked.id === undefined ? 'JUDGED_AT_UNKNOWN_TIME' : 'SECOND_PERSON_NEEDED',
    },
  ];
  // G-COM-005-4, G-COM-005-28 and OD-COM-002-04. `earlierRequestsRefuse` asks about a conflict only when
  // there is an earlier request
  for (const { userId, sinceRepeatId, judged } of people) {
    if (
      userId !== undefined &&
      ((await closedItemHoldingPayout(runtime, tx, payout.paymentId, userId, sinceRepeatId)) ||
        (await reconciliation.closedPayoutConflict(tx, payout.id, userId, sinceRepeatId)))
    ) {
      return judged;
    }
  }
  // G-COM-002-19, G-COM-005-9 (C, D): the rules of a retry and of a start again, for the requests
  // before this one; also when nobody asks yet
  for (const { userId, sinceRepeatId, judged } of people) {
    const inTheWay = await earlierRequestsRefuse(runtime, tx, {
      payoutId: payout.id,
      except: operationId,
      // only a request that was sent is ever repeated
      resent: true,
      userId,
      ...(sinceRepeatId === undefined ? {} : { sinceRepeatId }),
    });
    if (inTheWay !== undefined) return inTheWay === 'SECOND_PERSON_NEEDED' ? judged : inTheWay;
  }
  return (await isPaymentCallInRepeatWindow(tx, operationId)) ? null : 'REPEAT_WINDOW_OVER';
}

/**
 * Whether a call was sent more than once and the answer to the latest attempt is a "no": refused, or
 * declined without making a payout. It speaks about that attempt only; an earlier one may have arrived
 * and may still pay. So the payout never becomes `FAILED` from it (a retry sends a new id), the
 * request stays open, and a later report of the payout does not contradict it.
 */
export async function isLaterAttemptTurnedDown(
  tx: Transaction,
  operationId: string,
  answer: PaymentCallResult | undefined,
): Promise<boolean> {
  if (answer === undefined) return false;
  const no =
    answer.status === 'NOT_APPLIED'
      ? !answer.retryable
      : answer.status === 'DECLINED' &&
        answer.fact.origin.kind === 'PROVIDER_RESPONSE' &&
        answer.fact.providerReference === null;
  if (!no) return false;
  return ((await readPaymentCallStanding(tx, operationId))?.attempts ?? 0) > 1;
}

/** Whether the open repeat's own request went out: the call was claimed again after it was asked. */
export async function isRepeatSent(
  tx: Transaction,
  repeat: PayoutReleaseRepeat,
  operationId: string,
): Promise<boolean> {
  const standing = await readPaymentCallStanding(tx, operationId);
  return (standing?.attempts ?? 0) > repeat.afterAttempt;
}

/**
 * Inside the claim, which already counts the attempt about to go out: true when it is this repeat's
 * first. One "send again" sends once, so an advance that overlaps a repeat already sent sends nothing.
 */
export async function isRepeatsOwnAttempt(
  tx: Transaction,
  repeat: PayoutReleaseRepeat,
  operationId: string,
): Promise<boolean> {
  const standing = await readPaymentCallStanding(tx, operationId);
  return standing?.attempts === repeat.afterAttempt + 1;
}

/**
 * Whether the last release request of this payout may be sent again. The command asks with the person
 * who presses, under the request's lock; the staff view asks without a person (`way_out`), so what a
 * page offers and what the command accepts are one rule. The release conditions are not part of it:
 * they can change at any time, and the command names each one that does not hold.
 */
export async function mayRepeat(
  runtime: PayoutRuntime,
  tx: Transaction,
  payout: Payout,
  release: PayoutReleaseIntent | undefined,
  userId?: string,
): Promise<{ readonly refusal: Precondition } | { readonly attempts: number }> {
  const refused = (refusal: Precondition) => Object.freeze({ refusal });
  if (release === undefined || !(await isStuck(runtime, tx, payout, release))) {
    return refused('REPEAT_NOT_APPLICABLE');
  }
  // only "too busy" and "could not be reached": the one result a call may be sent again after
  const call = await readPaymentCall(tx, release.operationId);
  const standing = await readPaymentCallStanding(tx, release.operationId);
  if (call?.status !== 'NOT_APPLIED' || !call.retryable || standing === undefined) {
    return refused('REPEAT_NOT_APPLICABLE');
  }
  // the owner's rule: whoever released does not also repeat (the schema refuses it too)
  if (release.askedByUserId === userId) return refused('SECOND_PERSON_NEEDED');
  const refusal = await repeatRefusal(runtime, tx, release, payout, {
    askedByUserId: userId,
  });
  return refusal === null ? Object.freeze({ attempts: standing.attempts }) : refused(refusal);
}

export async function repeatPayoutReleaseCommand(
  runtime: PayoutRuntime,
  tx: Transaction,
  input: ReleasePayoutInput,
): Promise<PayoutCommandResult> {
  const name = 'RepeatPayoutRelease';
  const actor = userActor(input.actor, name);
  const payoutId = readId(input.payoutId, 'payout_id');
  return observed(runtime, name, payoutId, async () => {
    const reason = reasonText(input.reason);
    const providers = requireProviders(runtime);
    const asked = await loadPayoutForStaff(runtime, tx, payoutId);
    requireExpectedVersion(asked.version, input.expectedVersion);
    // never a member of the company being paid, and never the payer
    if ((await organizationsOf(runtime, actor.userId)).includes(asked.payeeOrganizationId)) {
      throw notParticipant();
    }
    const payment = await runtime.payments.loadPayment(tx, asked.paymentId);
    if (payment === undefined) throw new Error(`${name}: the payout names no payment`);
    if (actor.userId === payment.payerUserId) throw notParticipant();
    await requireNotSetUpBy(runtime, tx, asked, actor);
    if (asked.provider !== providers.provider) {
      throw new TypeError(`${name}: the composed provider is not the payout provider`);
    }
    // the release rule, read again as for a release
    const rule = await releaseRuleOf(runtime, asked, actor);
    const facts = await eligibilityFactsOf(runtime, tx, asked);

    const last = (await runtime.releaseIntents.listReleaseIntents(tx, payoutId)).at(-1);
    // the request's lock, as every advance, report and sweep takes it; read again under it
    const release =
      last === undefined
        ? undefined
        : await runtime.releaseIntents.lockReleaseIntent(tx, last.operationId);
    const payout = await loadPayoutForStaff(runtime, tx, payoutId);
    requireExpectedVersion(payout.version, input.expectedVersion);
    const verdict = await mayRepeat(runtime, tx, payout, release, actor.userId);
    if ('refusal' in verdict || release === undefined) {
      throw precondition('refusal' in verdict ? verdict.refusal : 'REPEAT_NOT_APPLICABLE');
    }
    requireEligiblePayout(payout, facts, rule, runtime.clock());
    await requireNoUnmatchedDispute(runtime, tx);

    const repeated = await runtime.releaseIntents.recordReleaseRepeat(tx, release.operationId, {
      askedByUserId: actor.userId,
      askedAt: runtime.clock(),
      afterAttempt: verdict.attempts,
    });
    await auditPayout(runtime, tx, {
      actor,
      action: 'payout.release.repeat',
      before: payout,
      after: payout,
      reason,
      extra: {
        operation_id: release.operationId,
        repeat_id: repeated.repeat?.id ?? null,
        released_by_user_id: release.askedByUserId,
      },
    });
    return Object.freeze({
      outcome: 'changed' as const,
      aggregateId: payoutId,
      data: Object.freeze({
        payout: toPayoutDto(payout),
        request: Object.freeze({ operation_id: release.operationId, status: 'WAITING' as const }),
      }),
      followUp: Object.freeze({ operationId: release.operationId }),
    });
  });
}
