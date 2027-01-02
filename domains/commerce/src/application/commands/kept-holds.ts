import { type Money, compare } from '@fixora/money';
import type { Transaction } from '@fixora/platform-database';
import { isAppError } from '@fixora/platform-errors';

import {
  CHARGED_FOR,
  type ChargedFor,
  type KeptHoldCharge,
  type KeptHoldDecision,
  type Payment,
  type PaymentAuthorization,
  type ProviderCallIntent,
  type ReconciliationItem,
  WORK_RECORD_KINDS,
  type WorkRecordKind,
} from '../../domain/aggregates/model.js';
import { precondition } from '../../domain/state-machines/common.js';
import {
  type CaptureStanding,
  latestHold,
  requestAuthorizationRelease,
  requestKeptHoldCharge,
} from '../../domain/state-machines/payment-operations.js';
import { isRecord } from '../../domain/value-objects/checks.js';
import type { ApprovedScopeView, WorkRecord } from '../ports/ports.js';
import { listMoneyItems } from './customer-items.js';
import { closeItem } from './advance.js';
import {
  isCaptureAttempt,
  neverTaken,
  readCaptureStanding,
  tookNothing,
} from './capture-attempts.js';
import { isEndedPaymentCharged, isEverSaidCharged } from './ended-payments.js';
import { KEPT_HOLD_ITEM } from './kept-hold-end.js';
import { RELEASE_COMMAND, jobEndOf, readReleaseStanding } from './hold-release.js';
import { stillTellsOfOtherRequest } from './provider-record.js';
import {
  type PaymentCommandData,
  type PaymentCommandInput,
  amountSeen,
  feePolicyOf,
  recordIntent,
  requireAmountAsSeen,
  respond,
  wireAmount,
} from './payment-commands.js';
import { reasonText } from './reason-text.js';
import {
  type CommandResult,
  type CommerceRuntime,
  type UserActor,
  approvedScopeOf,
  auditPayment,
  handOver,
  loadPayment,
  notParticipant,
  observed,
  organizationsOf,
  personActor,
  personOf,
  portUnavailable,
  priceUnavailable,
  readId,
  requestInvalid,
  requireExpectedVersion,
  requireProviders,
  userActor,
} from './runtime.js';

/**
 * FIX-COM-005 box 4 (recommended option taken under the part-owner's standing instruction, 2026-12-28;
 * founder directions 3 and 5 of 2026-12-28; test money only). A job ended after work was started and
 * before it was completed, so Fixora does not free the hold by itself (G-COM-004-1). Staff decide:
 *
 * 1. `FreeKeptHold`: nothing is charged and the whole hold is freed. One person, with a reason.
 * 2. `ProposeKeptHoldCharge`, then `ConfirmKeptHoldCharge` by another person: a part or all of the hold is
 *    charged once, for work done and materials used. Never more than the hold, nor than the price the
 *    homeowner approved, and never zero, which is outcome 1. It names a record of the job. An open problem
 *    report or dispute about the job stops it. Everything is asked again when it is confirmed, and again
 *    just before it is sent: once the work is completed the ordinary charge wins (`advance.ts`).
 *
 * The database keeps one open decision for each payment. A lost answer goes the way of every other call:
 * unknown, read at the provider, confirmed by a person, never sent twice.
 */
const WORK_STARTED = 'STARTED';

interface DecisionInput extends PaymentCommandInput {
  readonly reason: unknown;
}

/** Never the payer, and never a member of the company the payment pays. */
export async function requireOutsider(
  runtime: CommerceRuntime,
  payment: Payment,
  actor: UserActor,
): Promise<void> {
  if (actor.userId === payment.payerUserId) throw notParticipant();
  if ((await organizationsOf(runtime, actor.userId)).includes(payment.payeeOrganizationId)) {
    throw notParticipant();
  }
}

/** The open items that say that the hold stays: without one no decision waits. */
async function keptHoldItems(
  runtime: CommerceRuntime,
  tx: Transaction,
  paymentId: string,
): Promise<readonly ReconciliationItem[]> {
  const items = await runtime.reconciliation.listReconciliationItemsForPayment(tx, paymentId);
  return items.filter((item) => item.kind === KEPT_HOLD_ITEM && item.status === 'OPEN');
}

/**
 * The payment's open decision, and whether its charge certainly took nothing, so that another one may follow.
 * A charge whose outcome is unclear keeps its decision open.
 */
export async function openDecisionOf(
  runtime: CommerceRuntime,
  tx: Transaction,
  payment: Payment,
): Promise<{ readonly decision: KeptHoldDecision; readonly tookNothing: boolean } | undefined> {
  const decisions = await runtime.keptHolds.listDecisions(tx, payment.id);
  const open = decisions.find((d) => d.status === 'PROPOSED' || d.status === 'DECIDED');
  if (open === undefined) return undefined;
  if (open.status !== 'DECIDED' || open.charge === null) {
    return { decision: open, tookNothing: false };
  }
  const asked = (await runtime.intents.listIntentsForPayment(tx, payment.id)).find(
    (intent) => intent.keptHoldDecisionId === open.id,
  );
  return {
    decision: open,
    tookNothing:
      payment.state === 'AUTH_FAILED' || (asked !== undefined && (await neverCharged(tx, asked))),
  };
}

const neverCharged = async (tx: Transaction, intent: ProviderCallIntent): Promise<boolean> =>
  intent.resolution === 'RECONCILIATION' &&
  ((await tookNothing(tx, intent)) !== null || (await neverTaken(tx, intent.operationId)));

/** The requests first, then the payment: the order of a claim and of a report. */
async function lockForDecision(
  runtime: CommerceRuntime,
  tx: Transaction,
  paymentId: string,
  expectedVersion: unknown,
): Promise<{ readonly payment: Payment; readonly charges: readonly ProviderCallIntent[] }> {
  const charges: ProviderCallIntent[] = [];
  for (const intent of await runtime.intents.listIntentsForPayment(tx, paymentId)) {
    if (!isCaptureAttempt(intent)) continue;
    const locked = await runtime.intents.lockIntent(tx, intent.operationId);
    if (locked !== undefined) charges.push(locked);
  }
  const payment = await runtime.payments.lockPayment(tx, paymentId);
  if (payment === undefined) throw notParticipant();
  requireExpectedVersion(payment.version, expectedVersion);
  return { payment, charges };
}

const closeAll = async (
  runtime: CommerceRuntime,
  tx: Transaction,
  items: readonly ReconciliationItem[],
  actor: UserActor,
): Promise<string> => {
  for (const item of items) await closeItem(runtime, tx, item.id, actor.userId);
  return items.map((item) => item.id).join(',');
};

// outcome 1 ----------------------------------------------------------------------------------------

export type FreeKeptHoldInput = DecisionInput;

/** Whether the job lets staff free the hold: work was started, or may have been, and is not completed. */
export async function requireFreeable(runtime: CommerceRuntime, payment: Payment): Promise<void> {
  // the hold is gone already, so nothing about the job can make the decision a wrong one
  if (payment.state === 'AUTH_FAILED') return;
  const end = await jobEndOf(runtime, payment.workOrderId);
  if (end === 'COMPLETED_FIRST') throw precondition('WORK_COMPLETED');
  if (end !== 'WORK_MAY_HAVE_STARTED' && end !== 'ENDED') throw precondition('HOLD_NOT_KEPT');
}

/** Commerce's own part of the same question. Under the payment's lock. */
export async function keptHoldOf(
  runtime: CommerceRuntime,
  tx: Transaction,
  payment: Payment,
): Promise<{ readonly items: readonly ReconciliationItem[]; readonly spent: string | null }> {
  const items = await keptHoldItems(runtime, tx, payment.id);
  const holds =
    payment.state === 'AUTHORIZED' ||
    payment.state === 'CAPTURE_PENDING' ||
    payment.state === 'AUTH_FAILED';
  if (!holds || items.length === 0) throw precondition('HOLD_NOT_KEPT');
  const open = await openDecisionOf(runtime, tx, payment);
  if (open !== undefined && !open.tookNothing) throw precondition('DECISION_OPEN');
  return { items, spent: open?.decision.id ?? null };
}

/** The same for a command: the decision whose charge took nothing ends, so that a new one may be written. */
async function requireKeptHold(
  runtime: CommerceRuntime,
  tx: Transaction,
  payment: Payment,
): Promise<readonly ReconciliationItem[]> {
  const { items, spent } = await keptHoldOf(runtime, tx, payment);
  if (spent !== null) {
    await runtime.keptHolds.endDecision(tx, spent, 'NOT_CHARGED', runtime.clock());
  }
  return items;
}

/**
 * `FreeKeptHold`: a staff member decides that nothing is charged. The release goes the ordinary way (one
 * request, `VOID_PENDING`, the provider's answer). When the payment ended without a charge, because the hold
 * ran out meanwhile, the decision is only recorded and closes the case.
 */
export async function freeKeptHoldCommand(
  runtime: CommerceRuntime,
  tx: Transaction,
  input: FreeKeptHoldInput,
): Promise<CommandResult<PaymentCommandData>> {
  const name = 'FreeKeptHold';
  const actor = userActor(input.actor, name);
  const paymentId = readId(input.paymentId, 'payment_id');
  return observed(runtime, name, paymentId, async () => {
    const reason = reasonText(input.reason);
    requireProviders(runtime);
    const read = await loadPayment(runtime, tx, paymentId);
    requireExpectedVersion(read.version, input.expectedVersion);
    await requireOutsider(runtime, read, actor);
    await requireFreeable(runtime, read);
    const { payment } = await lockForDecision(runtime, tx, paymentId, input.expectedVersion);
    if (payment.state !== read.state) throw precondition('HOLD_NOT_KEPT');
    const items = await requireKeptHold(runtime, tx, payment);
    const decide = () =>
      runtime.keptHolds.recordDecision(tx, {
        id: runtime.newId(),
        paymentId,
        currency: payment.currency,
        charge: null,
        proposedByUserId: actor.userId,
        proposedAt: runtime.clock(),
        decided: true,
      });
    const audit = async (
      after: Payment,
      extra: Readonly<Record<string, string | null>>,
    ): Promise<void> => {
      await auditPayment(runtime, tx, {
        actor,
        action: 'payment.kept-hold.free',
        before: payment,
        after,
        reason,
        extra: {
          ...extra,
          closed_reconciliation_item_ids: await closeAll(runtime, tx, items, actor),
        },
      });
    };
    if (payment.state === 'AUTH_FAILED') {
      if (await isEverSaidCharged(runtime, tx, payment)) throw precondition('CHARGE_REPORTED');
      const { id } = await decide();
      await audit(payment, { kept_hold_decision_id: id, operation_id: null });
      return respond(runtime, tx, 'changed', paymentId);
    }
    const release = requestAuthorizationRelease(payment, {
      authorizations: await runtime.payments.listAuthorizations(tx, paymentId),
      standing: await readReleaseStanding(runtime, tx, payment),
    });
    const { id } = await decide();
    const saved = await runtime.payments.savePayment(tx, release.change);
    const intent = await recordIntent(runtime, tx, {
      paymentId,
      command: RELEASE_COMMAND,
      amount: release.hold.amount,
      paymentAuthorizationId: release.hold.id,
      askedByUserId: actor.userId,
      keptHoldDecisionId: id,
    });
    await handOver(runtime, tx, name, release.transitions, personActor(actor));
    await audit(saved, { kept_hold_decision_id: id, operation_id: intent.operationId });
    return respond(runtime, tx, 'changed', paymentId, intent);
  });
}

// outcome 2 ----------------------------------------------------------------------------------------

export interface ProposeKeptHoldChargeInput extends DecisionInput {
  /** The ADR-0018 wire amount. */
  readonly amount: unknown;
  /** The record of the job that shows the work: `{ kind, id }`. */
  readonly evidence: unknown;
  readonly chargedFor: unknown;
}

export interface KeptHoldDecisionInput extends DecisionInput {
  readonly decisionId: unknown;
}

export interface ConfirmKeptHoldChargeInput extends KeptHoldDecisionInput {
  /** What this person had on the screen, as a wire amount. Compared when it is sent; the stored one is charged. */
  readonly amount?: unknown;
  /** Founder round 25 item 3: outside Production one person may do both steps. The composition says so. */
  readonly onePersonAllowed: boolean;
}

/** What the other domains say about the job, read outside any lock and without a write before it. */
interface JobBasis {
  readonly scope: ApprovedScopeView;
  /** The price the homeowner approved last. */
  readonly price: Money;
}

/**
 * Whether the job lets staff charge: it ended, work was started for certain and is not completed, and no
 * problem report about it is open. The scope is read first, so how the job ended is the newer answer.
 */
export async function chargeableJobOf(
  runtime: CommerceRuntime,
  payment: Payment,
): Promise<JobBasis> {
  const scope = await approvedScopeOf(runtime, payment.workOrderId);
  const end = await jobEndOf(runtime, payment.workOrderId);
  if (end === 'COMPLETED_FIRST') throw precondition('WORK_COMPLETED');
  if (scope === undefined || end !== 'WORK_MAY_HAVE_STARTED') throw precondition('HOLD_NOT_KEPT');
  if (scope.workStart !== WORK_STARTED) throw precondition('WORK_START_NOT_KNOWN');
  if (scope.current === null) throw priceUnavailable('SCOPE_NOT_CONFIRMED');
  if (scope.current.total === null) throw priceUnavailable('PRICE_NOT_RECORDED');
  if (scope.current.total.currency !== payment.currency) {
    throw priceUnavailable('CURRENCY_MISMATCH');
  }
  if (runtime.workOrderClaims === undefined) throw portUnavailable();
  let claims;
  try {
    claims = await runtime.workOrderClaims.openClaimState(payment.workOrderId);
  } catch {
    throw portUnavailable();
  }
  if (claims === 'OPEN') throw precondition('PROBLEM_REPORT_OPEN');
  if (claims !== 'NONE') throw portUnavailable();
  return Object.freeze({ scope, price: scope.current.total });
}

export async function workRecordsOf(
  runtime: CommerceRuntime,
  scope: ApprovedScopeView,
): Promise<readonly WorkRecord[]> {
  if (runtime.workRecords === undefined) throw portUnavailable();
  try {
    return await runtime.workRecords.recordsOf({
      workOrderId: scope.workOrderId,
      assignmentId: scope.assignmentId,
    });
  } catch {
    throw portUnavailable();
  }
}

/** The record a charge names must be one of the job's own. */
export function requireEvidence(
  records: readonly WorkRecord[],
  evidence: KeptHoldCharge['evidence'],
): void {
  if (!records.some((r) => r.kind === evidence.kind && r.id === evidence.id)) {
    throw precondition('EVIDENCE_NOT_FOUND');
  }
}

/** The most that may be charged: the hold, or the approved price when that is lower. */
export const chargeLimitOf = (held: Money, price: Money): Money =>
  compare(price, held) < 0 ? price : held;

interface ChargeStanding {
  readonly authorizations: readonly PaymentAuthorization[];
  readonly held: PaymentAuthorization;
  readonly standing: CaptureStanding | null;
}

/**
 * Commerce's own part: nothing says that this hold, or an ended payment of the job, was charged, no raise is
 * undecided, and every earlier charge took nothing. A dispute says that a hold was charged, and a job has no
 * other payment beside this one that did not end (`payments_live_work_order_key`). Under the payment's lock.
 */
export async function chargeStandingOf(
  runtime: CommerceRuntime,
  tx: Transaction,
  payment: Payment,
  charges: readonly ProviderCallIntent[],
  userId?: string,
): Promise<ChargeStanding> {
  if (await isEverSaidCharged(runtime, tx, payment)) throw precondition('CHARGE_REPORTED');
  if (await isEndedPaymentCharged(runtime, tx, payment)) throw precondition('CHARGE_REPORTED');
  if ((await readReleaseStanding(runtime, tx, payment)).earlierRequestUndecided) {
    throw precondition('EARLIER_REQUEST_UNDECIDED');
  }
  const authorizations = await runtime.payments.listAuthorizations(tx, payment.id);
  const held = latestHold(authorizations);
  if (held === undefined) throw precondition('HOLD_NOT_KEPT');
  const standing =
    charges.length === 0
      ? null
      : await readCaptureStanding(runtime, tx, payment, charges, userId, true);
  return { authorizations, held, standing };
}

function readEvidence(value: unknown): KeptHoldCharge['evidence'] {
  const kind = isRecord(value) ? value.kind : undefined;
  if (!isRecord(value) || !WORK_RECORD_KINDS.includes(kind as WorkRecordKind)) {
    throw requestInvalid(['evidence']);
  }
  return Object.freeze({ kind: kind as WorkRecordKind, id: readId(value.id, 'evidence') });
}

/** `ProposeKeptHoldCharge`: the first person. Nothing is sent; the second person sees all of it. */
export async function proposeKeptHoldChargeCommand(
  runtime: CommerceRuntime,
  tx: Transaction,
  input: ProposeKeptHoldChargeInput,
): Promise<CommandResult<PaymentCommandData>> {
  const name = 'ProposeKeptHoldCharge';
  const actor = userActor(input.actor, name);
  const paymentId = readId(input.paymentId, 'payment_id');
  return observed(runtime, name, paymentId, async () => {
    const reason = reasonText(input.reason);
    const amount = wireAmount(input.amount, 'amount');
    const evidence = readEvidence(input.evidence);
    if (!CHARGED_FOR.includes(input.chargedFor as ChargedFor))
      throw requestInvalid(['charged_for']);
    requireProviders(runtime);
    const read = await loadPayment(runtime, tx, paymentId);
    requireExpectedVersion(read.version, input.expectedVersion);
    await requireOutsider(runtime, read, actor);
    const job = await chargeableJobOf(runtime, read);
    requireEvidence(await workRecordsOf(runtime, job.scope), evidence);
    const { payment, charges } = await lockForDecision(
      runtime,
      tx,
      paymentId,
      input.expectedVersion,
    );
    await requireKeptHold(runtime, tx, payment);
    const { authorizations, held, standing } = await chargeStandingOf(
      runtime,
      tx,
      payment,
      charges,
    );
    const limit = chargeLimitOf(held.amount, job.price);
    // the whole rule already, so that nobody proposes what cannot be charged; the change is not saved
    const { capture } = requestKeptHoldCharge(payment, {
      actor: personOf(actor),
      authorizations,
      limit,
      amount,
      standing,
      now: runtime.clock(),
    });
    const id = runtime.newId();
    // the reason is kept in the audit record, where the second person reads it
    const proposedAuditId = await auditPayment(runtime, tx, {
      actor,
      action: 'payment.kept-hold.propose-charge',
      before: payment,
      after: payment,
      reason,
      extra: {
        kept_hold_decision_id: id,
        evidence_kind: evidence.kind,
        evidence_id: evidence.id,
      },
    });
    await runtime.keptHolds.recordDecision(tx, {
      id,
      paymentId,
      currency: payment.currency,
      charge: {
        paymentAuthorizationId: capture.paymentAuthorizationId,
        scopeVersionId: capture.scopeVersionId,
        held: held.amount,
        limit,
        amount,
        evidence,
        chargedFor: input.chargedFor as ChargedFor,
        proposedAuditId,
      },
      proposedByUserId: actor.userId,
      proposedAt: runtime.clock(),
      decided: false,
    });
    return respond(runtime, tx, 'changed', paymentId, undefined, { decision_id: id });
  });
}

/** The proposal the person names, still open. Under the payment's lock. */
async function proposalOf(
  runtime: CommerceRuntime,
  tx: Transaction,
  payment: Payment,
  decisionId: string,
): Promise<KeptHoldDecision & { readonly charge: KeptHoldCharge }> {
  const decision = await runtime.keptHolds.loadDecision(tx, decisionId);
  if (decision?.paymentId !== payment.id || decision.charge === null) {
    throw requestInvalid(['decision_id']);
  }
  if (decision.status !== 'PROPOSED') throw precondition('DECISION_ENDED');
  return { ...decision, charge: decision.charge };
}

/**
 * `ConfirmKeptHoldCharge`: the second person. Everything the proposal was checked for is checked again, and
 * the charge is asked for: `CAPTURE_PENDING`, one request, sent after the commit.
 */
export async function confirmKeptHoldChargeCommand(
  runtime: CommerceRuntime,
  tx: Transaction,
  input: ConfirmKeptHoldChargeInput,
): Promise<CommandResult<PaymentCommandData>> {
  const name = 'ConfirmKeptHoldCharge';
  const actor = userActor(input.actor, name);
  const paymentId = readId(input.paymentId, 'payment_id');
  return observed(runtime, name, paymentId, async () => {
    const reason = reasonText(input.reason);
    const decisionId = readId(input.decisionId, 'decision_id');
    const seen = amountSeen(input.amount);
    requireProviders(runtime);
    const read = await loadPayment(runtime, tx, paymentId);
    requireExpectedVersion(read.version, input.expectedVersion);
    await requireOutsider(runtime, read, actor);
    const proposed = await proposalOf(runtime, tx, read, decisionId);
    const samePerson = proposed.proposedByUserId === actor.userId;
    if (samePerson && !input.onePersonAllowed) throw precondition('SECOND_PERSON_NEEDED');
    requireAmountAsSeen(seen, proposed.charge.amount);
    const job = await chargeableJobOf(runtime, read);
    requireEvidence(await workRecordsOf(runtime, job.scope), proposed.charge.evidence);
    const fee = await feePolicyOf(runtime, read, actor);
    const { payment, charges } = await lockForDecision(
      runtime,
      tx,
      paymentId,
      input.expectedVersion,
    );
    // again under the lock: a colleague may have confirmed it or taken it back meanwhile
    const { charge } = await proposalOf(runtime, tx, payment, decisionId);
    requireAmountAsSeen(seen, charge.amount);
    if ((await keptHoldItems(runtime, tx, paymentId)).length === 0) {
      throw precondition('HOLD_NOT_KEPT');
    }
    const { authorizations, held, standing } = await chargeStandingOf(
      runtime,
      tx,
      payment,
      charges,
      actor.userId,
    );
    if (held.id !== charge.paymentAuthorizationId) throw precondition('HOLD_NOT_KEPT');
    const asked = requestKeptHoldCharge(payment, {
      actor: personOf(actor),
      authorizations,
      limit: chargeLimitOf(held.amount, job.price),
      amount: charge.amount,
      standing,
      now: runtime.clock(),
    });
    // the items of the earlier charges, which are proven to have taken nothing, as another try closes them
    const items = await listMoneyItems(runtime, tx, paymentId);
    // not the one that goes on telling of another request, which this charge does not answer
    const toldOfOther = await stillTellsOfOtherRequest(runtime, tx, payment);
    const closed =
      standing === null
        ? []
        : items.filter(
            (item) =>
              item.status === 'OPEN' && item.kind !== KEPT_HOLD_ITEM && !toldOfOther.has(item.id),
          );
    const confirmed = await runtime.keptHolds.confirmDecision(tx, decisionId, {
      userId: actor.userId,
      at: runtime.clock(),
      onePersonAllowed: samePerson,
    });
    if (!confirmed) throw precondition('DECISION_ENDED');
    const saved = await runtime.payments.savePayment(tx, asked.change);
    const intent = await recordIntent(runtime, tx, {
      paymentId,
      command: 'CapturePayment',
      amount: asked.capture.amount,
      paymentAuthorizationId: asked.capture.paymentAuthorizationId,
      feePolicy: fee,
      askedByUserId: actor.userId,
      keptHoldDecisionId: decisionId,
    });
    await handOver(runtime, tx, name, asked.transitions, personActor(actor));
    await auditPayment(runtime, tx, {
      actor,
      action: 'payment.kept-hold.confirm-charge',
      before: payment,
      after: saved,
      reason,
      extra: {
        kept_hold_decision_id: decisionId,
        proposed_by_user_id: proposed.proposedByUserId,
        one_person: samePerson,
        operation_id: intent.operationId,
        closed_reconciliation_item_ids: await closeAll(runtime, tx, closed, actor),
        fee_policy_name: fee.policyName,
        fee_policy_version: fee.policyVersion,
      },
    });
    return respond(runtime, tx, 'changed', paymentId, intent, { decision_id: decisionId });
  });
}

/** `WithdrawKeptHoldCharge`: any staff member takes a proposal back that nobody confirmed yet. */
export async function withdrawKeptHoldChargeCommand(
  runtime: CommerceRuntime,
  tx: Transaction,
  input: KeptHoldDecisionInput,
): Promise<CommandResult<PaymentCommandData>> {
  const name = 'WithdrawKeptHoldCharge';
  const actor = userActor(input.actor, name);
  const paymentId = readId(input.paymentId, 'payment_id');
  return observed(runtime, name, paymentId, async () => {
    const reason = reasonText(input.reason);
    const decisionId = readId(input.decisionId, 'decision_id');
    const read = await loadPayment(runtime, tx, paymentId);
    await requireOutsider(runtime, read, actor);
    const { payment } = await lockForDecision(runtime, tx, paymentId, input.expectedVersion);
    await proposalOf(runtime, tx, payment, decisionId);
    await runtime.keptHolds.endDecision(tx, decisionId, 'WITHDRAWN', runtime.clock());
    await auditPayment(runtime, tx, {
      actor,
      action: 'payment.kept-hold.withdraw-proposal',
      before: payment,
      after: payment,
      reason,
      extra: { kept_hold_decision_id: decisionId },
    });
    return respond(runtime, tx, 'changed', paymentId, undefined, { decision_id: decisionId });
  });
}

// what staff may decide now ------------------------------------------------------------------------

/** Why an outcome is refused now: the refusal's own code words, or `null`. */
export async function refusalOf(work: () => Promise<unknown>): Promise<string | null> {
  try {
    await work();
    return null;
  } catch (error) {
    // a rule of Commerce; a failure of the database or a defect is not an answer
    if (!isAppError(error) || !error.code.startsWith('COMMERCE_')) throw error;
    const { precondition: named, reason, rule } = error.details ?? {};
    return [named, reason, rule].find((word) => typeof word === 'string') ?? error.code;
  }
}
