import { toWire } from '@fixora/money';
import type { Transaction } from '@fixora/platform-database';
import { AppError, isAppError } from '@fixora/platform-errors';
import {
  type SilentPayoutFinding,
  type SilentPayoutRead,
  latestSilentPayoutRead,
  readPaymentCall,
  readUncomparedAnswer,
} from '@fixora/platform-payments';
import { isNoActiveVersion } from '@fixora/platform-policy';

import type {
  ConsumedFactRepository,
  PayeeReferenceRepository,
  Payout,
  PayoutOutcomeReviewRepository,
  PayoutReleaseIntent,
  PayoutReleaseIntentRepository,
  PayoutRepository,
} from '../../domain/aggregates/model.js';
import { COMMERCE_PAYOUT_NOT_FOUND } from '../../domain/errors/commerce-errors.js';
import {
  type EligibilityResult,
  type PayoutEligibilityFacts,
  type PayoutReleaseRule,
  evaluatePayoutEligibility,
  markPayoutEligible,
  placePayoutHold,
  requestPayoutRelease,
  retryPayoutRelease,
  startPayoutAgain,
  usableReleaseRule,
} from '../../domain/state-machines/payout-operations.js';
import { PAYOUT_RELEASE_POLICY_NAME } from '../../policies/payout-release.js';
import { moveTarget, precondition } from '../../domain/state-machines/common.js';
import { PAYOUT_MACHINE } from '../../domain/state-machines/transitions.js';
import type { CommercePolicyDecision, CommercePolicyPort, PayoutRiskPort } from '../ports/ports.js';
import { type ProviderAnswerDto, providerAnswerOf } from '../queries/provider-answer.js';
import { isPayeeActive } from './payee-status.js';
import { answerDisagrees } from './payout-advance.js';
import { outcomeStep, requestOutcome } from './payout-outcome.js';
import { mayRepeat } from './payout-repeat.js';
import {
  closeItemsOfReplaced,
  lockReleaseRequests,
  mayStartAgain,
  newRequestRefusal,
} from './payout-start-again.js';
import { payoutFailureInDoubt, stuckReadStep } from './payout-stuck.js';
import { reasonText } from './reason-text.js';
import { refundsThatMayTakeMoney } from './refund-unpaid.js';
import {
  type CommandResult,
  type CommerceRuntime,
  type UserActor,
  handOver,
  notParticipant,
  observed,
  organizationsOf,
  personActor,
  personOf,
  portUnavailable,
  readId,
  requireExpectedVersion,
  requireProviders,
  userActor,
} from './runtime.js';

/**
 * FIX-COM-002 Part 3 (plan P3-D2 to P3-D7; OD-W6-07 option A, founder round 34): the evaluation of a
 * payout's eligibility and a person's release. Both run in the route's request transaction, read
 * every other domain's fact through a port before their first write (the payee's eligibility blocks,
 * on the decision pool), read Commerce's own facts in the transaction, and never call a provider:
 * the release records its intent and names it as the follow-up the route runs after the commit
 * (ADR-0019 PC-4; T1). **Nothing here releases on its own**: `releasePayoutCommand` is the only
 * caller of `requestPayoutRelease`, and it takes an authenticated person (P3-D8).
 */

/** What the payout commands need beyond the payment runtime. */
export interface PayoutRuntime extends CommerceRuntime {
  readonly payoutRecords: PayoutRepository;
  readonly consumedFacts: ConsumedFactRepository;
  readonly payeeReferences: PayeeReferenceRepository;
  readonly releaseIntents: PayoutReleaseIntentRepository;
  /** Who read what became of a payout with contradicting reports, and who confirmed it. */
  readonly payoutReviews: PayoutOutcomeReviewRepository;
  /** Trust & Risk's eligibility-block read; absent: the risk hold is unknown (never eligible). */
  readonly riskHolds: PayoutRiskPort | undefined;
  /** Trust & Risk's open-claim read; absent: the claim status is unknown (never eligible). */
}

// the staff view ---------------------------------------------------------------------------------

export interface PayoutDto {
  readonly id: string;
  readonly payment_id: string;
  readonly payment_capture_id: string;
  readonly payee_organization_id: string;
  readonly payee_share: ReturnType<typeof toWire>;
  readonly processing_fee: ReturnType<typeof toWire>;
  readonly amount: ReturnType<typeof toWire>;
  readonly state: string;
  readonly version: number;
  readonly state_changed_at: string;
  readonly created_at: string;
}

export interface PayoutReleaseRequestDto {
  readonly operation_id: string;
  /** Who asked first, as a payment's requests say it; whoever asked cannot also send it again. */
  readonly asked_by_user_id: string;
  readonly asked_at: string;
  readonly resolution: string | null;
  readonly resolved_at: string | null;
  readonly reconciliation_item_id: string | null;
  /**
   * G-COM-002-10: what the provider showed when a person last asked about this payout, for a person
   * to confirm; `null` when nobody asked.
   */
  readonly provider_read: {
    readonly id: string;
    readonly found: SilentPayoutFinding;
    readonly read_at: string;
    /** Who asked, when another person must confirm it (G-COM-005-19); `null` when nobody has to. */
    readonly read_by_user_id: string | null;
    /**
     * G-COM-005-19: how many payouts of the company's account name no request and did not fail, so somebody
     * may have made them by hand. Only when the whole list was read and shows one.
     */
    readonly unnamed_payouts?: number;
    /** The whole list was asked for too soon after the last attempt, so it settled nothing: ask again then. */
    readonly too_early_until?: string;
  } | null;
  /**
   * G-COM-005-19: the reports about this request contradict each other, and only the provider's own
   * record settles it (`ReconcilePayout`): one person asks the provider (`ASK_PROVIDER`), another one
   * confirms what it showed (`CONFIRM_FOUND`). `null` when that is not so, or not possible.
   */
  readonly outcome_step: 'ASK_PROVIDER' | 'CONFIRM_FOUND' | null;
  /** Which request paid the company and which did not; `null` while that is not certain. */
  readonly outcome: 'PAID' | 'NOT_PAID' | null;
  /** FIX-OPSW-008: what the provider answered to this request. */
  readonly provider_answer: ProviderAnswerDto;
}

export type StuckStep = 'START_NEW' | 'ASK_PROVIDER' | 'CONFIRM_FOUND';

export interface StaffPayoutDto extends PayoutDto {
  readonly release_requests: readonly PayoutReleaseRequestDto[];
  /**
   * G-COM-005-9: `RepeatPayoutRelease` can move this payout, which is stuck in `RELEASE_PENDING`. A
   * hint about the payout, not about the reader: the command checks everything again.
   */
  readonly way_out: 'SEND_SAME_AGAIN' | null;
  /**
   * G-COM-005-23: why nobody is offered `way_out`: whoever released the payout closed an item about it before
   * closings kept their moment. `null` otherwise.
   */
  readonly way_out_refused: 'JUDGED_AT_UNKNOWN_TIME' | null;
  /**
   * The same hint for what else moves a stuck payout: `StartPayoutAgain` (`START_NEW`), or
   * `ReconcilePayout` (`ASK_PROVIDER`: it can be read; `CONFIRM_FOUND`: what the latest read found can
   * be confirmed too). A field of its own: a published list of values does not grow (FIX-API-002).
   */
  readonly stuck_step: StuckStep | null;
  /**
   * G-COM-005-7: a dispute the provider reported matches no payment, and nobody has looked at it: its
   * item is open, or not opened yet (that takes some minutes). False again once a payment has the dispute.
   * It may be about this payout's job, and Fixora cannot tell, so no payout is
   * released or sent while it is true.
   */
  readonly unmatched_dispute_open: boolean;
  /** OD-COM-002-06: who had a hand in setting up the company's account. None of them sends this payout. */
  readonly set_up_by_user_ids: readonly string[];
}

/** Ids, amounts, states and Fixora times: never a provider or payee reference. */
export function toPayoutDto(payout: Payout): PayoutDto {
  return Object.freeze({
    id: payout.id,
    payment_id: payout.paymentId,
    payment_capture_id: payout.paymentCaptureId,
    payee_organization_id: payout.payeeOrganizationId,
    payee_share: toWire(payout.payeeShare),
    processing_fee: toWire(payout.processingFee),
    amount: toWire(payout.amount),
    state: payout.state,
    version: payout.version,
    state_changed_at: payout.stateChangedAt.toISOString(),
    created_at: payout.createdAt.toISOString(),
  });
}

export function toReleaseRequestDto(
  intent: PayoutReleaseIntent,
  read: SilentPayoutRead | undefined,
  answer: ProviderAnswerDto,
  outcome: {
    readonly step: PayoutReleaseRequestDto['outcome_step'];
    readonly readByUserId: string | null;
    readonly outcome: PayoutReleaseRequestDto['outcome'];
  },
): PayoutReleaseRequestDto {
  return Object.freeze({
    operation_id: intent.operationId,
    asked_by_user_id: intent.askedByUserId,
    asked_at: intent.askedAt.toISOString(),
    resolution: intent.resolution,
    resolved_at: intent.resolvedAt === null ? null : intent.resolvedAt.toISOString(),
    reconciliation_item_id: intent.reconciliationItemId,
    provider_read:
      read === undefined
        ? null
        : Object.freeze({
            id: read.id,
            found: read.finding,
            read_at: read.readAt.toISOString(),
            read_by_user_id: outcome.readByUserId,
            ...((read.unnamedPayouts ?? 0) > 0 && { unnamed_payouts: read.unnamedPayouts ?? 0 }),
            ...(read.tooEarlyUntil && { too_early_until: read.tooEarlyUntil.toISOString() }),
          }),
    outcome_step: outcome.step,
    outcome: outcome.outcome,
    provider_answer: answer,
  });
}

/** Each command's own rule answers, asked without a person. */
async function waysOut(
  runtime: PayoutRuntime,
  tx: Transaction,
  payout: Payout,
  last: PayoutReleaseIntent | undefined,
): Promise<Pick<StaffPayoutDto, 'way_out' | 'way_out_refused' | 'stuck_step'>> {
  const again = await mayRepeat(runtime, tx, payout, last);
  if (!('refusal' in again)) {
    return { way_out: 'SEND_SAME_AGAIN', way_out_refused: null, stuck_step: null };
  }
  const way_out_refused =
    again.refusal === 'JUDGED_AT_UNKNOWN_TIME' ? ('JUDGED_AT_UNKNOWN_TIME' as const) : null;
  const startNew = await mayStartAgain(runtime, tx, payout, last);
  const stuck_step = startNew ? 'START_NEW' : await stuckReadStep(runtime, tx, payout, last);
  return { way_out: null, way_out_refused, stuck_step };
}

export async function getPayoutAsStaff(
  runtime: PayoutRuntime,
  payoutId: string,
): Promise<StaffPayoutDto> {
  const id = readId(payoutId, 'payout_id');
  if (runtime.database === undefined) throw portUnavailable();
  return runtime.database.transaction(async (tx) => {
    const payout = await runtime.payoutRecords.loadPayout(tx, id);
    if (payout === undefined) throw new AppError(COMMERCE_PAYOUT_NOT_FOUND);
    const intents = await runtime.releaseIntents.listReleaseIntents(tx, id);
    const requests: PayoutReleaseRequestDto[] = [];
    const reviews = await runtime.payoutReviews.listReads(tx, id);
    for (const intent of intents) {
      const read = await latestSilentPayoutRead(tx, intent.operationId);
      requests.push(
        toReleaseRequestDto(
          intent,
          read,
          await providerAnswerOf(tx, {
            operationId: intent.operationId,
            operation: 'createPayout',
            amount: intent.amount,
            resolved: intent.resolution !== null,
          }),
          {
            step: await outcomeStep(runtime, tx, payout, intent),
            readByUserId:
              reviews.find((one) => one.providerReadId === read?.id)?.readByUserId ?? null,
            outcome: await requestOutcome(runtime, tx, payout, intent),
          },
        ),
      );
    }
    return Object.freeze({
      ...toPayoutDto(payout),
      release_requests: Object.freeze(requests),
      ...(await waysOut(runtime, tx, payout, intents.at(-1))),
      unmatched_dispute_open: await runtime.reconciliation.hasUnmatchedDispute(tx),
      set_up_by_user_ids: await runtime.payeeReferences.listPayeeSetupPeople(tx, payout),
    });
  });
}

// the rule and the facts -------------------------------------------------------------------------

/**
 * P3-D2: the active `commerce.payout-release` version as the rule FIX-COM-003 takes, or `null`: no
 * active version, a `deny`, a `review`, an answer about another policy or unusable values are "not
 * configured", never a default. Any other failure is the retryable port error, never a pass (S6).
 */
export async function releaseRuleOf(
  runtime: PayoutRuntime,
  payout: Payout,
  actor: UserActor | { readonly type: 'system'; readonly id: string },
): Promise<PayoutReleaseRule | null> {
  if (runtime.policy === undefined) return null;
  let decision;
  try {
    decision = await runtime.policy.evaluate({
      ...releaseQuestionOf(payout),
      operationId: runtime.newId(),
      actor: 'userId' in actor ? { type: 'user', id: actor.userId } : actor,
    });
  } catch (error) {
    if (isAppError(error) && error.code === 'POLICY_UNRESOLVED' && isNoActiveVersion(error)) {
      return null;
    }
    throw portUnavailable();
  }
  return ruleOf(runtime.policy, decision);
}

/** The rule an answer names: `null` unless it allows; an answer nobody can read is the port error. */
async function ruleOf(
  policy: CommercePolicyPort,
  decision: Omit<CommercePolicyDecision, 'decisionId'>,
): Promise<PayoutReleaseRule | null> {
  if (decision.policyName !== PAYOUT_RELEASE_POLICY_NAME) throw portUnavailable();
  if (decision.outcome !== 'allow') return null;
  const version = /^v([1-9][0-9]*)$/.exec(decision.policyVersion)?.[1];
  if (version === undefined) throw portUnavailable();
  let values;
  try {
    values = await policy.valuesOf(decision);
  } catch {
    throw portUnavailable();
  }
  return usableReleaseRule({
    policyName: PAYOUT_RELEASE_POLICY_NAME,
    policyVersion: Number(version),
    requireCustomerSignoff: values.requireCustomerSignoff,
    reviewPeriodSeconds: values.reviewPeriodSeconds,
  });
}

/** What is asked about the release rule: the same with and without a record. */
function releaseQuestionOf(payout: Payout) {
  return {
    policyName: PAYOUT_RELEASE_POLICY_NAME,
    subject: { type: 'payout', id: payout.id },
    scope: { geography: {} },
    context: { payout_id: payout.id },
  };
}

/**
 * G-COM-004-11: the rule as it stands now, read without a decision record, for the job's question
 * "would this payout be held?". "Not yet" keeps no record because it decides nothing: the payout
 * stays as it is and is looked at again (ADR-0010 PE-22 asks for a record of a decision that gates a
 * change). Whoever moves a payout asks `releaseRuleOf`, which records the decision. A call that
 * fails is the port error, as there; `undefined` only where no preview is composed.
 */
export async function standingReleaseRuleOf(
  runtime: PayoutRuntime,
  payout: Payout,
): Promise<PayoutReleaseRule | null | undefined> {
  if (runtime.policy?.preview === undefined) return undefined;
  try {
    return await ruleOf(runtime.policy, await runtime.policy.preview(releaseQuestionOf(payout)));
  } catch (error) {
    if (isAppError(error) && error.code === 'POLICY_UNRESOLVED' && isNoActiveVersion(error)) {
      return null;
    }
    throw portUnavailable();
  }
}

/**
 * P3-D3: the risk hold, read through Trust & Risk's block state of the payee (G-COM-004-2): `CLEAR`
 * is no hold, `BLOCKED` a hold; `UNKNOWN`, a failure or no port is unknown (never eligible).
 */
async function riskHoldOf(runtime: PayoutRuntime, payout: Payout): Promise<boolean | null> {
  if (runtime.riskHolds === undefined) return null;
  let state: unknown;
  try {
    state = await runtime.riskHolds.payeeBlockState(payout.payeeOrganizationId);
  } catch {
    return null;
  }
  if (state === 'CLEAR') return false;
  if (state === 'BLOCKED') return true;
  return null;
}

/**
 * G-COM-004-3: a claim is open when Commerce's own record of the claim events holds the work order OR
 * Trust & Risk says so. Commerce's record misses a claim whose event never reached it, so its silence
 * is not enough: only Trust & Risk's `NONE` is "no claim"; `UNKNOWN`, a failure or no port is unknown.
 */
async function claimOpenOf(
  runtime: PayoutRuntime,
  tx: Transaction,
  workOrderId: string,
): Promise<boolean | null> {
  if ((await runtime.consumedFacts.openClaimHoldsOf(tx, workOrderId)).length > 0) return true;
  if (runtime.workOrderClaims === undefined) return null;
  let state: unknown;
  try {
    state = await runtime.workOrderClaims.openClaimState(workOrderId);
  } catch {
    return null;
  }
  if (state === 'NONE') return false;
  if (state === 'OPEN') return true;
  return null;
}

/**
 * P3-D3: the inputs of invariant 5 as OD-W6-07 option A names them, read fresh. Commerce's own
 * records are read in `tx`; the risk hold and Trust & Risk's open claims through their ports (each its
 * own transaction on the decision pool). A missing completion or sign-off fact is unknown, never "not completed" (G-COM-004-3).
 */
export async function eligibilityFactsOf(
  runtime: PayoutRuntime,
  tx: Transaction,
  payout: Payout,
): Promise<PayoutEligibilityFacts> {
  // the other domain's fact first, before anything is written (as every command reads its ports)
  const riskHold = await riskHoldOf(runtime, payout);
  const payment = await runtime.payments.loadPayment(tx, payout.paymentId);
  if (payment === undefined) throw new Error('payout: the payout names no payment');
  // G-COM-005-28: one that provably took nothing changes no share
  const refunds = await refundsThatMayTakeMoney(runtime, tx, payment);
  const disputes = await runtime.payments.listDisputes(tx, payment.id);
  const disputeReported = await runtime.providerEvents.hasReportedDispute(tx, payment.id);
  const disputeReports = await runtime.providerEvents.listDisputeReports(tx, payment.id);
  const disputeCheck = await runtime.providerEvents.latestDisputeCheck(tx, payment.id);
  const serviceFacts = await runtime.consumedFacts.serviceFactsOf(tx, payment.workOrderId);
  const completed = serviceFacts.find((f) => f.kind === 'WORK_COMPLETED');
  const signedOff = serviceFacts.find((f) => f.kind === 'CUSTOMER_SIGNED_OFF');
  const claimOpen = await claimOpenOf(runtime, tx, payment.workOrderId);
  const payeeActive = await isPayeeActive(runtime, tx, payout);
  return Object.freeze({
    paymentRecords: Object.freeze({
      payment,
      refunds,
      disputes,
      disputeReported,
      disputeReports,
      disputeCheck,
    }),
    workCompletion: completed === undefined ? null : { completedAt: completed.occurredAt },
    customerSignoff: signedOff === undefined ? null : { signedOffAt: signedOff.occurredAt },
    claimOpen,
    riskHold,
    // G-COM-002-7: only a recent answer of the provider itself says that the company can be paid
    payeeActive,
  });
}

/**
 * FIX-COM-002 Part 14 (P14-D3): whether a person still has to reconcile two answers of the provider
 * about any request of this payout. Until then nothing is sent for it: the money may have left.
 */
export async function earlierAnswerInConflict(
  runtime: PayoutRuntime,
  tx: Transaction,
  payoutId: string,
): Promise<boolean> {
  for (const release of await runtime.releaseIntents.listReleaseIntents(tx, payoutId)) {
    if (await isAnswerInConflict(runtime, tx, release)) return true;
  }
  return false;
}

/** The same for one request of the payout. */
export async function isAnswerInConflict(
  runtime: PayoutRuntime,
  tx: Transaction,
  release: PayoutReleaseIntent,
  itemsAside = false,
): Promise<boolean> {
  const { operationId, payoutId } = release;
  // G-COM-005-9: a confirmed failure that a later report denies stays in conflict, also once its
  // item is closed: the payout may have been paid
  if (await payoutFailureInDoubt(runtime, tx, release, itemsAside)) return true;
  const open = await runtime.reconciliation.findOpenItemOfOperation(
    tx,
    operationId,
    'PROVIDER_ANSWER_CONFLICT',
  );
  if (open !== undefined && !itemsAside) return true;
  return savedAnswerDisagrees(runtime, tx, payoutId, operationId);
}

/**
 * G-COM-002-13: whether an answer from before answers were kept was saved before its request was
 * closed. Both times are the database's, and `updated_at` of a closed request is its latest closing: only a
 * repeat (G-COM-005-9) opens one again, and a person had been told of the earlier answer by then. A server clock (`resolved_at`) that runs behind would judge a settled answer again.
 */
export const closedAfterAnswer = (
  request: { readonly resolution: string | null; readonly updatedAt: Date },
  answer: { readonly carriedOver: boolean; readonly savedAt: Date },
): boolean =>
  answer.carriedOver && request.resolution !== null && request.updatedAt >= answer.savedAt;

/**
 * G-COM-002-13: the provider's own answer is saved, but the step that compares it and opens the item was
 * lost or has not run yet. It is judged here, from the record, so a contradiction holds the retry
 * before anyone was told, and an answer that agrees delays nobody. The sweep opens the item.
 */
async function savedAnswerDisagrees(
  runtime: PayoutRuntime,
  tx: Transaction,
  payoutId: string,
  operationId: string,
): Promise<boolean> {
  const saved = await readUncomparedAnswer(tx, operationId);
  if (saved === undefined) return false;
  if (saved.conflict) return true;
  const intent = await runtime.releaseIntents.loadReleaseIntent(tx, operationId);
  const payout = await runtime.payoutRecords.loadPayout(tx, payoutId);
  const result = await readPaymentCall(tx, operationId);
  if (intent?.resolution !== 'APPLIED' || payout === undefined || result === undefined)
    return false;
  // answered before the request was closed: what closed it was compared with this answer then
  if (closedAfterAnswer(intent, saved)) return false;
  return answerDisagrees(runtime, tx, { intent, payout }, result);
}

export async function loadPayoutForStaff(
  runtime: PayoutRuntime,
  tx: Transaction,
  id: string,
): Promise<Payout> {
  const payout = await runtime.payoutRecords.loadPayout(tx, id);
  if (payout === undefined) throw new AppError(COMMERCE_PAYOUT_NOT_FOUND);
  return payout;
}

const eligibilityDto = (result: EligibilityResult) =>
  Object.freeze({
    eligible: result.eligible,
    reasons: [...result.reasons],
    rule:
      result.rule === null
        ? null
        : { policy_name: result.rule.policyName, policy_version: result.rule.policyVersion },
  });

export async function auditPayout(
  runtime: PayoutRuntime,
  tx: Transaction,
  input: {
    readonly actor: UserActor;
    readonly action: string;
    readonly before: Payout;
    readonly after: Payout;
    readonly extra: Readonly<Record<string, string | number | boolean | null>>;
    readonly reason?: string;
  },
): Promise<void> {
  await runtime.audit(tx, {
    actor: { type: 'user', id: input.actor.userId },
    action: input.action,
    resource: { type: 'payout', id: input.before.id },
    ...(input.reason === undefined ? {} : { reason: input.reason }),
    before: { state: input.before.state, version: input.before.version },
    after: { state: input.after.state, version: input.after.version, ...input.extra },
  });
}

// EvaluatePayoutEligibility ----------------------------------------------------------------------

export interface PayoutCommandInput {
  readonly actor: unknown;
  readonly payoutId: unknown;
  readonly expectedVersion?: unknown;
}

export interface PayoutCommandData {
  readonly payout: PayoutDto;
  readonly eligibility?: ReturnType<typeof eligibilityDto>;
  /** The provider call the release asked for. */
  readonly request?: { readonly operation_id: string; readonly status: 'WAITING' };
  /** `ReconcilePayout` CONFIRM: what the confirmed fact did. */
  readonly result?: 'APPLIED' | 'ALREADY_APPLIED' | 'RECONCILIATION';
}

/** The follow-up of a release: the intent the route advances after the commit. */
export interface PayoutFollowUp {
  readonly operationId: string;
  /** Part 8: a person's READ; nothing is sent, the provider's record of the call is read. */
  readonly read?: boolean;
}

export interface PayoutCommandResult {
  readonly outcome: CommandResult<unknown>['outcome'];
  readonly aggregateId: string;
  readonly data: PayoutCommandData;
  readonly followUp?: PayoutFollowUp;
}

/**
 * `EvaluatePayoutEligibility` (P3-D5; FIX-COM-003 D-11, D-12): a staff member evaluates one payout
 * still `NOT_ELIGIBLE`. Eligible: `ELIGIBLE` then `HOLD` in this transaction, each move handed to the
 * outbox writer as it is saved (`PAYOUT_ELIGIBLE`, `PAYOUT_HELD`). Not eligible: nothing moves and the
 * reasons are answered. One audit row either way.
 */
export async function evaluatePayoutEligibilityCommand(
  runtime: PayoutRuntime,
  tx: Transaction,
  input: PayoutCommandInput,
): Promise<PayoutCommandResult> {
  const name = 'EvaluatePayoutEligibility';
  const actor = userActor(input.actor, name);
  const payoutId = readId(input.payoutId, 'payout_id');
  return observed(runtime, name, payoutId, async () => {
    const payout = await loadPayoutForStaff(runtime, tx, payoutId);
    requireExpectedVersion(payout.version, input.expectedVersion);
    // only a payout not yet evaluated is evaluated; the release re-evaluates a held one itself
    moveTarget(PAYOUT_MACHINE, payout.state, 'markPayoutEligible');
    const rule = await releaseRuleOf(runtime, payout, actor);
    const facts = await eligibilityFactsOf(runtime, tx, payout);
    const now = runtime.clock();
    const evaluated = evaluatePayoutEligibility(payout, facts, rule, now);
    let after = payout;
    if (evaluated.eligible) {
      const marked = markPayoutEligible(payout, { facts, rule, now });
      const eligible = await runtime.payoutRecords.savePayout(tx, marked.change);
      await handOver(runtime, tx, name, marked.transitions, personActor(actor));
      const held = placePayoutHold(eligible);
      after = await runtime.payoutRecords.savePayout(tx, held.change);
      await handOver(runtime, tx, name, held.transitions, personActor(actor));
    }
    await auditPayout(runtime, tx, {
      actor,
      action: 'payout.eligibility.evaluate',
      before: payout,
      after,
      extra: {
        eligible: evaluated.eligible,
        reasons: evaluated.reasons.join(','),
        rule_policy_name: evaluated.rule?.policyName ?? null,
        rule_policy_version: evaluated.rule?.policyVersion ?? null,
      },
    });
    return Object.freeze({
      outcome: evaluated.eligible ? ('changed' as const) : ('unchanged' as const),
      aggregateId: payoutId,
      data: Object.freeze({ payout: toPayoutDto(after), eligibility: eligibilityDto(evaluated) }),
    });
  });
}

// ReleasePayout ----------------------------------------------------------------------------------

export interface ReleasePayoutInput extends PayoutCommandInput {
  /** A reason text, recorded in the audit only (as a refund's, OD-COM-002-02). */
  readonly reason: unknown;
}

/**
 * `ReleasePayout`, the ask (P3-D6; OD-W6-07 option A: a person releases each eligible payout). No
 * provider composed refuses before any write; a member of the payee company is refused (the
 * OD-COM-002-03 placeholder, as a confirmation's, ADR-0019 PC-5a); the rule and the facts are read
 * again and the rule refuses anything not eligible (`COMMERCE_PAYOUT_NOT_ELIGIBLE`); a person who
 * closed an item about a dispute of the payment is refused (G-COM-005-4). `HOLD ->
 * RELEASE_PENDING`, the intent recorded with a fresh operation id BEFORE any call (PC-4), audited.
 */
export async function releasePayoutCommand(
  runtime: PayoutRuntime,
  tx: Transaction,
  input: ReleasePayoutInput,
): Promise<PayoutCommandResult> {
  return askRelease(runtime, tx, input, RELEASE);
}

/**
 * `RetryFailedPayout` (owner decision 2026-12-02, OD-COM-003-03; plan P10-D1 to P10-D7): a staff
 * member asks again for a payout whose release failed, with a reason. Everything a release checks
 * is checked again: the provider composed, not a member of the payee company, the rule and the
 * facts read afresh. `FAILED -> RELEASE_PENDING` with a new release request under a new operation
 * id, so the provider sees a new payout and the failed attempt keeps its own record. Refused while
 * two answers about an earlier request wait for a person (Part 14). Nothing
 * retries on its own: this command is the only caller of `retryPayoutRelease`.
 */
export async function retryFailedPayoutCommand(
  runtime: PayoutRuntime,
  tx: Transaction,
  input: ReleasePayoutInput,
): Promise<PayoutCommandResult> {
  return askRelease(runtime, tx, input, RETRY);
}

/**
 * `StartPayoutAgain` (G-COM-005-9, rules C and D of 2026-12-24; test money only): a staff member asks
 * for a payout again that the provider clearly refused, once its cause is fixed (C), or that Fixora
 * itself withheld and never sent (D). The payout stays `RELEASE_PENDING`; everything a release checks
 * is checked again, and a new request is recorded under a new operation id. Refused unless every
 * earlier request is closed and provably moved nothing that still stands (`earlierRequestsRefuse`).
 * The replaced request's item is closed under this person. Nothing starts a payout again on its own.
 */
export async function startPayoutAgainCommand(
  runtime: PayoutRuntime,
  tx: Transaction,
  input: ReleasePayoutInput,
): Promise<PayoutCommandResult> {
  return askRelease(runtime, tx, input, START_AGAIN);
}

interface ReleaseAsk {
  readonly name: 'ReleasePayout' | 'RetryFailedPayout' | 'StartPayoutAgain';
  readonly action: 'payout.release' | 'payout.release.retry' | 'payout.release.start-again';
}
const RELEASE: ReleaseAsk = Object.freeze({ name: 'ReleasePayout', action: 'payout.release' });
const RETRY: ReleaseAsk = Object.freeze({
  name: 'RetryFailedPayout',
  action: 'payout.release.retry',
});
const START_AGAIN: ReleaseAsk = Object.freeze({
  name: 'StartPayoutAgain',
  action: 'payout.release.start-again',
});

/**
 * OD-COM-002-06 (test money; the safe answer): whoever had a hand in setting up the company's account may have
 * entered its bank account, so another person sends the money. The schema refuses it too. The lock is the one of
 * `recordSetupPerson`, so a setup by the same person is seen here or refused there.
 */
export async function requireNotSetUpBy(
  runtime: PayoutRuntime,
  tx: Transaction,
  { payeeOrganizationId, provider }: Payout,
  { userId }: UserActor,
): Promise<void> {
  await runtime.payeeReferences.lockPayeePeople(tx, { payeeOrganizationId, provider });
  if (
    await runtime.payeeReferences.isPayeeSetupPerson(tx, { payeeOrganizationId, provider, userId })
  ) {
    throw precondition('PAYEE_SET_UP_BY_YOU');
  }
}

/** The same just before the send, for the one who released and the one who repeated: `true` sends nothing. */
export async function wasSetUpBySender(
  runtime: Pick<PayoutRuntime, 'payeeReferences'>,
  tx: Transaction,
  { payeeOrganizationId, provider, askedByUserId, repeat }: PayoutReleaseIntent,
): Promise<boolean> {
  const people = await runtime.payeeReferences.listPayeeSetupPeople(tx, {
    payeeOrganizationId,
    provider,
  });
  return [askedByUserId, repeat?.askedByUserId].some(
    (userId) => userId !== undefined && people.includes(userId),
  );
}

/**
 * G-COM-005-7 (option C, 2026-12-30): while a reported dispute matches no payment, it may be about any payout,
 * so none is asked for. It ends when a person closes the dispute's item, or a payment gets the dispute. The
 * claim of the send asks once more, under the lock (`payout-advance.ts`).
 */
export async function requireNoUnmatchedDispute(
  runtime: PayoutRuntime,
  tx: Transaction,
): Promise<void> {
  if (await runtime.reconciliation.hasUnmatchedDispute(tx)) {
    throw precondition('UNMATCHED_DISPUTE_OPEN');
  }
}

/** The ask of a release, a retry and a start again: the same checks, the same record before any call. */
async function askRelease(
  runtime: PayoutRuntime,
  tx: Transaction,
  input: ReleasePayoutInput,
  ask: ReleaseAsk,
): Promise<PayoutCommandResult> {
  const name = ask.name;
  const actor = userActor(input.actor, name);
  const payoutId = readId(input.payoutId, 'payout_id');
  return observed(runtime, name, payoutId, async () => {
    const reason = reasonText(input.reason);
    const providers = requireProviders(runtime);
    const payout = await loadPayoutForStaff(runtime, tx, payoutId);
    requireExpectedVersion(payout.version, input.expectedVersion);
    if ((await organizationsOf(runtime, actor.userId)).includes(payout.payeeOrganizationId)) {
      throw notParticipant();
    }
    // nor the homeowner who pays for the job, as in ReconcilePayout
    if ((await runtime.payments.loadPayment(tx, payout.paymentId))?.payerUserId === actor.userId) {
      throw notParticipant();
    }
    await requireNotSetUpBy(runtime, tx, payout, actor);
    if (payout.provider !== providers.provider) {
      throw new TypeError(`${name}: the composed provider is not the payout provider`);
    }
    const rule = await releaseRuleOf(runtime, payout, actor);
    const facts = await eligibilityFactsOf(runtime, tx, payout);
    const asked =
      ask === RETRY
        ? retryPayoutRelease(payout, {
            facts,
            rule,
            now: runtime.clock(),
            actor: personOf(actor),
          })
        : ask === START_AGAIN
          ? startPayoutAgain(payout, {
              facts,
              rule,
              now: runtime.clock(),
              actor: personOf(actor),
            })
          : requestPayoutRelease(payout, {
              facts,
              rule,
              now: runtime.clock(),
              actor: personOf(actor),
            });
    // the attempts before this one: a later ask names the last, and none may still be open
    const retried = ask === RELEASE ? undefined : await lockReleaseRequests(runtime, tx, payoutId);
    if (ask === RETRY && retried?.resolution === null) {
      throw new Error('RetryFailedPayout: a failed payout with a release request still open');
    }
    // G-COM-005-9: an open request may still be sent, and an applied one is not this command's
    if (ask === START_AGAIN && retried?.resolution !== 'RECONCILIATION') {
      throw precondition('EARLIER_REQUEST_UNDECIDED');
    }
    const refused = await newRequestRefusal(runtime, tx, payout, retried, actor.userId);
    if (refused !== undefined) throw precondition(refused);
    await requireNoUnmatchedDispute(runtime, tx);
    // eligible means the rule is configured and the company's account answered as active
    const usedRule = asked.eligibility.rule;
    const reference = await runtime.payeeReferences.loadPayeeReference(
      tx,
      payout.payeeOrganizationId,
      payout.provider,
    );
    if (usedRule === null || reference === undefined) {
      throw new Error(`${name}: an eligible payout without its rule or payee reference`);
    }
    const saved = await runtime.payoutRecords.savePayout(tx, asked.change);
    const closedItems =
      ask === START_AGAIN && retried !== undefined
        ? await closeItemsOfReplaced(runtime, tx, retried.operationId, actor.userId)
        : [];
    const operationId = runtime.newId();
    const { recorded } = await runtime.operations.recordOperation(
      tx,
      { type: 'Payout', id: payoutId },
      operationId,
      name,
    );
    // a fresh id is never a replay; a collision is a defect
    if (!recorded) throw new Error(`${name}: a fresh operation id was already recorded`);
    const intent = await runtime.releaseIntents.recordReleaseIntent(tx, {
      operationId,
      payoutId,
      amount: payout.amount,
      payeeOrganizationId: payout.payeeOrganizationId,
      provider: payout.provider,
      payeeProviderReferenceId: reference.id,
      rule: usedRule,
      askedByUserId: actor.userId,
      askedAt: runtime.clock(),
    });
    await handOver(runtime, tx, name, asked.transitions, personActor(actor));
    await auditPayout(runtime, tx, {
      actor,
      action: ask.action,
      before: payout,
      after: saved,
      reason,
      extra: {
        operation_id: intent.operationId,
        ...(retried === undefined ? {} : { retry_of_operation_id: retried.operationId }),
        ...(ask === START_AGAIN ? { closed_reconciliation_items: closedItems.join(',') } : {}),
        rule_policy_name: usedRule.policyName,
        rule_policy_version: usedRule.policyVersion,
      },
    });
    return Object.freeze({
      outcome: 'changed' as const,
      aggregateId: payoutId,
      data: Object.freeze({
        payout: toPayoutDto(saved),
        eligibility: eligibilityDto(asked.eligibility),
        request: Object.freeze({ operation_id: intent.operationId, status: 'WAITING' as const }),
      }),
      followUp: Object.freeze({ operationId: intent.operationId }),
    });
  });
}
