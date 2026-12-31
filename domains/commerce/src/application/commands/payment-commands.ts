import { type Money, basisPoints, fromWire, isMoneyError } from '@fixora/money';
import type { Transaction } from '@fixora/platform-database';
import { AppError, isAppError } from '@fixora/platform-errors';
import { isNoActiveVersion } from '@fixora/platform-policy';

import type {
  IntentCommand,
  IntentFeePolicy,
  NewProviderCallIntent,
  Payment,
  ProviderCallIntent,
  Refund,
} from '../../domain/aggregates/model.js';
import {
  COMMERCE_PARTIES_UNAVAILABLE,
  COMMERCE_PAYEE_NOT_READY,
  COMMERCE_PAYMENT_METHOD_NOT_READY,
  COMMERCE_POLICY_NOT_CONFIGURED,
} from '../../domain/errors/commerce-application-errors.js';
import { type TransitionRecord, precondition } from '../../domain/state-machines/common.js';
import {
  latestHold,
  outsideTotal,
  retryDeclinedCapture,
  preparePayment,
  prepareRefund,
  requestAuthorization,
  requestCapture,
} from '../../domain/state-machines/payment-operations.js';
import { isProviderReference } from '../../domain/value-objects/checks.js';
import { PLATFORM_FEE_POLICY_NAME } from '../../policies/platform-fee.js';
import { REFUND_POLICY_NAME } from '../../policies/refund.js';
import { type PaymentDto, toPaymentDto } from '../queries/dto.js';
import { readPaymentFacts } from '../queries/facts.js';
import { listMoneyItems } from './customer-items.js';
import { isCaptureAttempt, readCaptureStanding } from './capture-attempts.js';
import { closeItem } from './advance.js';
import { isEndedPaymentCharged, isEverSaidCharged } from './ended-payments.js';
import {
  isHoldAnswerInConflict,
  requestInTheWay,
  requireNoEarlierRequest,
} from './earlier-requests.js';
import { dealtWithRefusedDispute, isGivenBack, returnedOf } from './given-back.js';
import {
  isDisputeOnlyReported,
  refundsNotCounted,
  requireNoOutsideRecord,
} from './refund-attempts.js';
import { needsActivePayee, prepareHoldRaise } from './hold-raise.js';
import { endOpenDecision } from './kept-hold-end.js';
import { requireEarlierRefundsChecked } from './refund-checks.js';
import { stillTellsOfOtherRequest } from './provider-record.js';
import { isRefundCovered, refundsNotPaidOf } from './refund-cover.js';
import { openOwedItems } from './refund-owed-again.js';
import { reasonText } from './reason-text.js';
import { untakenHoldsNeedReview } from './untaken-holds.js';
import { isPayeeActive } from './payee-status.js';
import {
  type CommandResult,
  type CommerceRuntime,
  type UserActor,
  approvedPriceFrom,
  approvedPriceOf,
  approvedScopeOf,
  partiesOf,
  auditPayment,
  claimOperation,
  handOver,
  personActor,
  loadPayment,
  notParticipant,
  observed,
  personOf,
  portUnavailable,
  readId,
  requestInvalid,
  requireExpectedVersion,
  requireSeenScope,
  requireProviders,
  userActor,
} from './runtime.js';

/**
 * The ask step of the Part 1 commands (FIX-COM-002 plan section 3, D-2, D-3): each runs in the
 * route's request transaction, reads every other domain's fact through a port before its first write,
 * runs the FIX-COM-003 operation, saves the minted change (the save compares the version read), writes
 * the children under the version the save returned, records the intent under a fresh operation id in
 * `commerce.aggregate_operations` and `commerce.provider_call_intents`, and audits. It never calls
 * the provider: it names the intent as the follow-up the route runs after the commit.
 */

export interface PaymentCommandData {
  readonly payment: PaymentDto;
  /** The provider call the command asked for, when it asked for one. */
  readonly request?: { readonly operation_id: string; readonly status: 'WAITING' };
  readonly [record: string]: unknown;
}

export async function respond(
  runtime: CommerceRuntime,
  tx: Transaction,
  outcome: CommandResult<unknown>['outcome'],
  paymentId: string,
  intent?: ProviderCallIntent,
  extra: Readonly<Record<string, unknown>> = {},
  paymentMethodReference?: string,
): Promise<CommandResult<PaymentCommandData>> {
  const facts = await readPaymentFacts(runtime, tx, paymentId);
  return Object.freeze({
    outcome,
    aggregateId: paymentId,
    data: Object.freeze({
      payment: toPaymentDto(facts),
      ...(intent === undefined
        ? {}
        : {
            request: Object.freeze({
              operation_id: intent.operationId,
              status: 'WAITING' as const,
            }),
          }),
      ...extra,
    }),
    ...(intent === undefined
      ? {}
      : {
          followUp: Object.freeze({
            operationId: intent.operationId,
            read: false,
            ...(paymentMethodReference === undefined ? {} : { paymentMethodReference }),
          }),
        }),
  });
}

/** Records the intent under a fresh operation id, in the command's transaction (ADR-0019 PC-4). */
export async function recordIntent(
  runtime: CommerceRuntime,
  tx: Transaction,
  input: Omit<NewProviderCallIntent, 'operationId' | 'askedAt'> & {
    readonly command: IntentCommand;
  },
): Promise<ProviderCallIntent> {
  const operationId = runtime.newId();
  // a fresh id is never a replay; a collision is a defect and fails loudly in the claim
  await claimOperation(runtime, tx, input.paymentId, operationId, input.command);
  return runtime.intents.recordIntent(tx, { ...input, operationId, askedAt: runtime.clock() });
}

// CreatePayment ---------------------------------------------------------------------------------

export interface CreatePaymentInput {
  readonly actor: unknown;
  readonly workOrderId: unknown;
}

/**
 * `CreatePayment` (plan D-7, D-8, D-10; OD-COM-002-01 placeholder A): the request's creator creates
 * the payment of a work order whose current scope version has an approved price; the payee is the
 * contractor company of the work order's own assignment, live or ended by the completion. At most one live payment per work order (the rule,
 * then the partial unique index under a race). No provider call.
 */
export async function createPaymentCommand(
  runtime: CommerceRuntime,
  tx: Transaction,
  input: CreatePaymentInput,
): Promise<CommandResult<PaymentCommandData>> {
  const name = 'CreatePayment';
  const actor = userActor(input.actor, name);
  const workOrderId = readId(input.workOrderId, 'work_order_id');
  return observed(runtime, name, undefined, async () => {
    const scope = await approvedScopeOf(runtime, workOrderId);
    if (scope === undefined) throw notParticipant();
    const parties = await partiesOf(runtime, scope);
    // the actor first: a non-payer learns nothing about the price or the payee
    if (parties?.payerUserId !== actor.userId) throw notParticipant();
    const price = approvedPriceFrom(scope);
    if (parties.payeeOrganizationId === null) throw new AppError(COMMERCE_PARTIES_UNAVAILABLE);
    const providers = requireProviders(runtime);
    const existing = await runtime.payments.listPaymentsForWorkOrder(tx, workOrderId);
    // G-COM-005-16: a charge beside the live payment is given back whole before another card is asked for
    const givenBack: string[] = [];
    for (const beside of existing.filter((p) => p.besideLive)) {
      if (await isGivenBack(runtime, tx, beside)) givenBack.push(beside.id);
    }
    const prepared = preparePayment(
      {
        id: runtime.newId(),
        workOrderId,
        payerUserId: parties.payerUserId,
        payeeOrganizationId: parties.payeeOrganizationId,
        provider: providers.provider,
        currency: price.amount.currency,
      },
      existing,
      new Set(givenBack),
    );
    // G-COM-002-14: the earlier payment ended, but its hold may still be made
    await requireNoEarlierRequest(runtime, tx, 'authorize', { workOrderId });
    const payment = await runtime.payments.createPayment(tx, prepared);
    // FIX-COM-004 D-3: PAYMENT_CREATED in the transaction of the creation
    await handOver(runtime, tx, name, [], personActor(actor), [
      { kind: 'PAYMENT_CREATED', paymentId: payment.id },
    ]);
    await auditPayment(runtime, tx, {
      actor,
      action: 'payment.create',
      before: { id: payment.id, state: payment.state, version: 0 },
      after: payment,
      extra: { work_order_id: workOrderId },
    });
    return respond(runtime, tx, 'created', payment.id);
  });
}

// AuthorizePayment ------------------------------------------------------------------------------

export interface PaymentCommandInput {
  readonly actor: unknown;
  readonly paymentId: unknown;
  /** The body's `expected_version` (FIX-API-004). */
  readonly expectedVersion?: unknown;
}

/**
 * A hold is asked for by a person who saw what they approve: the body's `scope_version_id`. Never optional, so
 * that no caller forgets it (G-COM-005-33).
 */
export interface HoldCommandInput extends PaymentCommandInput {
  readonly scopeVersionId: unknown;
}

export interface AuthorizePaymentInput extends HoldCommandInput {
  /** The provider's opaque reference of the method entered on its own page (never card data). */
  readonly paymentMethodReference: unknown;
}

/** The payer only (OD-W6-18 option A): anyone else answers as a non-participant. */
function requirePayerActor(payment: Payment, actor: UserActor): void {
  if (payment.payerUserId !== actor.userId) throw notParticipant();
}

/**
 * `AuthorizePayment` (plan D-7, D-9; OD-W6-03, OD-W6-04 A, OD-W6-18 A; FIX-SVC-006 D-6): the payer
 * asks for a hold of exactly the approved price of the current scope version, read from Service
 * Execution; the client sends no amount. `CREATED -> AUTHORIZATION_PENDING`; the provider is asked
 * after the commit.
 */
export async function authorizePaymentCommand(
  runtime: CommerceRuntime,
  tx: Transaction,
  input: AuthorizePaymentInput,
): Promise<CommandResult<PaymentCommandData>> {
  const name = 'AuthorizePayment';
  const actor = userActor(input.actor, name);
  const paymentId = readId(input.paymentId, 'payment_id');
  return observed(runtime, name, paymentId, async () => {
    if (!isProviderReference(input.paymentMethodReference)) {
      throw requestInvalid(['payment_method_reference']);
    }
    const providers = requireProviders(runtime);
    const payment = await loadPayment(runtime, tx, paymentId);
    requirePayerActor(payment, actor);
    const price = await approvedPriceOf(runtime, payment.workOrderId, payment.currency);
    if (payment.provider !== providers.provider)
      throw new AppError(COMMERCE_PAYMENT_METHOD_NOT_READY);
    // G-COM-002-1 (ADR-0021 SC-2 A): the payer's customer on the payee's account
    const profile = await runtime.profiles.loadProfileReference(
      tx,
      payment.payerUserId,
      payment.provider,
      payment.payeeOrganizationId,
    );
    if (profile === undefined) throw new AppError(COMMERCE_PAYMENT_METHOD_NOT_READY);
    requireExpectedVersion(payment.version, input.expectedVersion);
    requireSeenScope(payment, price, input.scopeVersionId);
    // the card entry is refused before this; a card entered earlier is refused here
    if (await untakenHoldsNeedReview(runtime, tx, payment)) {
      throw precondition('EARLIER_HOLDS_NEED_REVIEW');
    }
    const asked = requestAuthorization(payment, { actor: personOf(actor), approvedPrice: price });
    await requireNoEarlierRequest(runtime, tx, 'authorize', payment);
    // G-COM-002-7: before anything is saved, so the payment stays CREATED and the payer can try again.
    // `askBeforeFirstHold` asked the provider and told a person; only a FIRST hold is stopped here
    if ((await isPayeeActive(runtime, tx, payment)) !== true) {
      throw new AppError(COMMERCE_PAYEE_NOT_READY);
    }
    const saved = await runtime.payments.savePayment(tx, asked.change);
    const intent = await recordIntent(runtime, tx, {
      paymentId,
      command: name,
      amount: asked.hold.amount,
      scopeVersionId: asked.hold.scopeVersionId,
      askedByUserId: actor.userId,
    });
    await handOver(runtime, tx, name, asked.transitions, personActor(actor));
    await auditPayment(runtime, tx, {
      actor,
      action: 'payment.authorize',
      before: payment,
      after: saved,
      extra: { operation_id: intent.operationId, scope_version_id: asked.hold.scopeVersionId },
    });
    return respond(runtime, tx, 'changed', paymentId, intent, {}, input.paymentMethodReference);
  });
}

// AdjustAuthorization ---------------------------------------------------------------------------

export interface AdjustAuthorizationInput extends HoldCommandInput {
  /** Another card the payer entered on the provider's page: its opaque reference (never card data). */
  readonly paymentMethodReference?: unknown;
}

/**
 * `AdjustAuthorization` (FIX-COM-003 D-7; OD-W6-03: the hold rises on approved extra work): the
 * payer asks for a hold of the approved price of a newer scope version, strictly higher than the
 * latest hold. The payment stays `AUTHORIZED`; the root is saved under the version read.
 *
 * ADR-0023 RH-11 (G-HO-013-H5-1): where the hold cannot be raised, was declined to be raised, or ran out, and
 * always with another card, a new hold is asked for instead. The one it replaces is freed once the new one is
 * confirmed (`applyFact`).
 */
export async function adjustAuthorizationCommand(
  runtime: CommerceRuntime,
  tx: Transaction,
  input: AdjustAuthorizationInput,
): Promise<CommandResult<PaymentCommandData>> {
  const name = 'AdjustAuthorization';
  const actor = userActor(input.actor, name);
  const paymentId = readId(input.paymentId, 'payment_id');
  return observed(runtime, name, paymentId, async () => {
    const card = input.paymentMethodReference;
    if (card !== undefined && !isProviderReference(card)) {
      throw requestInvalid(['payment_method_reference']);
    }
    requireProviders(runtime);
    const payment = await loadPayment(runtime, tx, paymentId);
    requirePayerActor(payment, actor);
    const otherCard = card !== undefined;
    const asked = await prepareHoldRaise(runtime, tx, {
      payment,
      actor,
      expectedVersion: input.expectedVersion,
      seenScopeVersionId: input.scopeVersionId,
      otherCard,
    });
    // G-COM-002-7: before anything is saved; `askBeforeFirstHold` asked the provider and told a person
    if (needsActivePayee(asked) && (await isPayeeActive(runtime, tx, payment)) !== true) {
      throw new AppError(COMMERCE_PAYEE_NOT_READY);
    }
    const saved = await runtime.payments.savePayment(tx, asked.change);
    const intent = await recordIntent(runtime, tx, {
      paymentId,
      command: name,
      amount: asked.hold.amount,
      scopeVersionId: asked.hold.scopeVersionId,
      paymentAuthorizationId: asked.held.id,
      askedByUserId: actor.userId,
      ...(asked.replacement === undefined ? {} : { replacesHold: { otherCard } }),
    });
    await auditPayment(runtime, tx, {
      actor,
      action: 'payment.authorization.adjust',
      before: payment,
      after: saved,
      extra: {
        operation_id: intent.operationId,
        scope_version_id: asked.hold.scopeVersionId,
        replaces_hold: asked.replacement !== undefined,
      },
    });
    return respond(runtime, tx, 'changed', paymentId, intent, {}, card);
  });
}

// policy ----------------------------------------------------------------------------------------

const policyNotConfigured = (policy: string): AppError =>
  new AppError(COMMERCE_POLICY_NOT_CONFIGURED, { details: { policy } });

/**
 * Evaluates a Commerce policy through Trust & Risk (plan D-11, D-12; ADR-0010 PE-22): no active
 * version, a `deny`, a `review` or an answer about another policy is "not configured" (nothing is
 * changed); any other failure is the retryable port error, never a pass (S6). Returns the decided
 * version's number and values on an allow.
 */
export async function decidePolicy(
  runtime: CommerceRuntime,
  policyName: string,
  payment: Payment,
  actor: UserActor,
): Promise<{
  readonly policyVersion: number;
  readonly values: Readonly<Record<string, unknown>>;
}> {
  if (runtime.policy === undefined) throw policyNotConfigured(policyName);
  let decision;
  try {
    decision = await runtime.policy.evaluate({
      policyName,
      subject: { type: 'payment', id: payment.id },
      scope: { geography: {} },
      context: { payment_id: payment.id },
      operationId: runtime.newId(),
      actor: { type: 'user', id: actor.userId },
    });
  } catch (error) {
    if (isAppError(error) && error.code === 'POLICY_UNRESOLVED' && isNoActiveVersion(error)) {
      throw policyNotConfigured(policyName);
    }
    throw portUnavailable();
  }
  if (decision.policyName !== policyName) throw portUnavailable();
  if (decision.outcome !== 'allow') throw policyNotConfigured(policyName);
  const version = /^v([1-9][0-9]*)$/.exec(decision.policyVersion)?.[1];
  if (version === undefined) throw portUnavailable();
  let values;
  try {
    values = await runtime.policy.valuesOf(decision);
  } catch {
    throw portUnavailable();
  }
  return { policyVersion: Number(version), values };
}

/** OD-W6-05: the rate of the active fee policy version, or "not configured"; never a default. */
export async function feePolicyOf(
  runtime: CommerceRuntime,
  payment: Payment,
  actor: UserActor,
): Promise<IntentFeePolicy> {
  const decided = await decidePolicy(runtime, PLATFORM_FEE_POLICY_NAME, payment, actor);
  const rate = decided.values.feeRateBps;
  if (typeof rate !== 'number' || !Number.isSafeInteger(rate) || rate < 0 || rate > 10_000) {
    throw policyNotConfigured(PLATFORM_FEE_POLICY_NAME);
  }
  return Object.freeze({
    policyName: PLATFORM_FEE_POLICY_NAME,
    policyVersion: decided.policyVersion,
    rate: basisPoints(rate),
  });
}

// CapturePayment --------------------------------------------------------------------------------

export interface CapturePaymentInput extends PaymentCommandInput {
  /** G-COM-005-1 (OD-W6-08 option A): why the person charges, recorded in the audit only. */
  readonly reason: unknown;
}

/**
 * ADR-0023 RH-14: no charge while a new hold for the payment may still be made, or while an open item tells of
 * another hold beside the one that counts (G-COM-005-60). (Once anything says that a
 * hold of it was charged, also one that a new hold took the place of, the caller refused it already.)
 */
async function requireOneHold(
  runtime: CommerceRuntime,
  tx: Transaction,
  payment: Payment,
): Promise<void> {
  if (payment.state !== 'AUTHORIZED') return;
  for (const intent of await runtime.intents.listIntentsForPayment(tx, payment.id)) {
    // of the first hold only an open contradiction counts: the payment is held, so the request itself is settled
    if (
      intent.providerOperation === 'authorize' &&
      (await isHoldAnswerInConflict(runtime, tx, intent))
    ) {
      throw precondition('EARLIER_ANSWER_IN_CONFLICT');
    }
    if (intent.providerOperation !== 'replaceAuthorization') continue;
    const reason = await requestInTheWay(runtime, tx, intent);
    if (reason !== undefined) throw precondition(reason);
  }
}

/**
 * `CapturePayment` (FIX-COM-003 D-8; OD-W6-03 option D: a named staff member presses charge;
 * OD-COM-001-01: exactly the held approved price; OD-W6-05: refused with no active fee policy, BEFORE
 * any write and before the provider is asked). `AUTHORIZED -> CAPTURE_PENDING`; the fee policy
 * version and rate are stored with the intent, and the split after the capture is computed from them.
 */
export async function capturePaymentCommand(
  runtime: CommerceRuntime,
  tx: Transaction,
  input: CapturePaymentInput,
): Promise<CommandResult<PaymentCommandData>> {
  const name = 'CapturePayment';
  const actor = userActor(input.actor, name);
  const paymentId = readId(input.paymentId, 'payment_id');
  return observed(runtime, name, paymentId, async () => {
    const reason = reasonText(input.reason);
    requireProviders(runtime);
    const payment = await loadPayment(runtime, tx, paymentId);
    requireExpectedVersion(payment.version, input.expectedVersion);
    const price = await approvedPriceOf(runtime, payment.workOrderId, payment.currency);
    const fee = await feePolicyOf(runtime, payment, actor);
    // G-COM-005-24: an ended payment of this job was charged after all: this one would be the second
    if (await isEndedPaymentCharged(runtime, tx, payment)) throw precondition('CHARGE_REPORTED');
    // G-COM-005-24: this hold was said to be charged. A report locks the payment too: it is seen here, or
    // comes after this ask, and then the claim of the call sees it
    await runtime.payments.lockPayment(tx, paymentId);
    if (await isEverSaidCharged(runtime, tx, payment)) throw precondition('CHARGE_REPORTED');
    await requireOneHold(runtime, tx, payment);
    const authorizations = await runtime.payments.listAuthorizations(tx, paymentId);
    const held = latestHold(authorizations);
    const asked = requestCapture(payment, {
      actor: personOf(actor),
      authorizations,
      currentApprovedPrice: price,
      // the person charges exactly the held approved price (OD-COM-001-01); no client amount
      amount: held?.amount ?? price.amount,
    });
    const saved = await runtime.payments.savePayment(tx, asked.change);
    // the work was completed, so the agreed price is charged and no decision about the hold is needed
    await endOpenDecision(runtime, tx, paymentId);
    const intent = await recordIntent(runtime, tx, {
      paymentId,
      command: name,
      amount: asked.capture.amount,
      paymentAuthorizationId: asked.capture.paymentAuthorizationId,
      feePolicy: fee,
      askedByUserId: actor.userId,
    });
    await handOver(runtime, tx, name, asked.transitions, personActor(actor));
    await auditPayment(runtime, tx, {
      actor,
      action: 'payment.capture',
      before: payment,
      after: saved,
      reason,
      extra: {
        operation_id: intent.operationId,
        fee_policy_name: fee.policyName,
        fee_policy_version: fee.policyVersion,
      },
    });
    return respond(runtime, tx, 'changed', paymentId, intent);
  });
}

// RetryDeclinedCapture --------------------------------------------------------------------------

/** The attempt a retry follows: the last one asked. */
function latestOf(attempts: readonly ProviderCallIntent[]): string | null {
  const order = (i: ProviderCallIntent) => [i.askedAt.getTime(), i.createdAt.getTime()] as const;
  let latest: ProviderCallIntent | undefined;
  for (const attempt of attempts) {
    if (latest === undefined) latest = attempt;
    else {
      const [asked, created] = order(attempt);
      const [lastAsked, lastCreated] = order(latest);
      if (asked > lastAsked || (asked === lastAsked && created > lastCreated)) latest = attempt;
    }
  }
  return latest?.operationId ?? null;
}

/**
 * `RetryDeclinedCapture` (FIX-COM-005; owner's answer of 2026-12-24, OD-COM-003-03; test money): a
 * staff member asks for the same charge again, with a reason, after the provider proved that every
 * earlier attempt took no money. Everything `CapturePayment` checks is checked again. A new ask under
 * a new operation id; the earlier ones keep their own. The open item of the declined attempt is
 * closed by this person: a declined retry opens its own. No job retries.
 *
 * The locks: the earlier asks, then the payment, as a report and an advance take them. The version is
 * compared under the payment's lock, so of two presses at once one is refused.
 */
export async function retryDeclinedCaptureCommand(
  runtime: CommerceRuntime,
  tx: Transaction,
  input: CapturePaymentInput,
): Promise<CommandResult<PaymentCommandData>> {
  const name = 'RetryDeclinedCapture';
  const actor = userActor(input.actor, name);
  const paymentId = readId(input.paymentId, 'payment_id');
  return observed(runtime, name, paymentId, async () => {
    const reason = reasonText(input.reason);
    requireProviders(runtime);
    const read = await loadPayment(runtime, tx, paymentId);
    requireExpectedVersion(read.version, input.expectedVersion);
    const price = await approvedPriceOf(runtime, read.workOrderId, read.currency);
    const fee = await feePolicyOf(runtime, read, actor);
    const attempts: ProviderCallIntent[] = [];
    for (const intent of await runtime.intents.listIntentsForPayment(tx, paymentId)) {
      if (!isCaptureAttempt(intent)) continue;
      const locked = await runtime.intents.lockIntent(tx, intent.operationId);
      if (locked !== undefined) attempts.push(locked);
    }
    const payment = await runtime.payments.lockPayment(tx, paymentId);
    if (payment === undefined) throw new Error(`${name}: the payment vanished`);
    // an ask added since the list was read moved the version (its command saved the payment)
    requireExpectedVersion(payment.version, input.expectedVersion);
    if (await isEndedPaymentCharged(runtime, tx, payment)) throw precondition('CHARGE_REPORTED');
    const authorizations = await runtime.payments.listAuthorizations(tx, paymentId);
    const held = latestHold(authorizations);
    const asked = retryDeclinedCapture(payment, {
      actor: personOf(actor),
      authorizations,
      currentApprovedPrice: price,
      amount: held?.amount ?? price.amount,
      standing: await readCaptureStanding(runtime, tx, payment, attempts, actor.userId),
      now: runtime.clock(),
    });
    // the items just checked: the payment's lock keeps a new one about it from being saved meanwhile
    const items = await listMoneyItems(runtime, tx, paymentId);
    // the one that says that the hold stays is not about the charge: it stays until the card was charged
    const toldOfOther = await stillTellsOfOtherRequest(runtime, tx, payment);
    const closed = items.filter(
      (i) => i.status === 'OPEN' && i.kind !== 'HOLD_NOT_RELEASED' && !toldOfOther.has(i.id),
    );
    for (const item of closed) await closeItem(runtime, tx, item.id, actor.userId);
    const saved = await runtime.payments.savePayment(tx, asked.change);
    // a decided charge that was declined, or a newer proposal: nobody is told that amount any more
    await endOpenDecision(runtime, tx, paymentId);
    const intent = await recordIntent(runtime, tx, {
      paymentId,
      command: 'CapturePayment',
      amount: asked.capture.amount,
      paymentAuthorizationId: asked.capture.paymentAuthorizationId,
      feePolicy: fee,
      askedByUserId: actor.userId,
    });
    await auditPayment(runtime, tx, {
      actor,
      action: 'payment.capture.retry',
      before: payment,
      after: saved,
      reason,
      extra: {
        operation_id: intent.operationId,
        retried_operation_id: latestOf(attempts),
        attempt: attempts.length + 1,
        closed_reconciliation_item_id: closed.at(-1)?.id ?? null,
        fee_policy_name: fee.policyName,
        fee_policy_version: fee.policyVersion,
      },
    });
    return respond(runtime, tx, 'changed', paymentId, intent);
  });
}

// RefundPayment ---------------------------------------------------------------------------------

export interface RefundPaymentInput extends PaymentCommandInput {
  /** The ADR-0018 wire amount the staff member refunds. */
  readonly amount: unknown;
  /** OD-COM-002-02 placeholder: a reason text, recorded in the audit only. */
  readonly reason: unknown;
}

export function wireAmount(value: unknown, field: string): Money {
  try {
    return fromWire(value);
  } catch (error) {
    if (isMoneyError(error)) throw requestInvalid([field]);
    throw error;
  }
}

/** The amount that a second person had on the screen; `undefined` when the request does not say it. */
export const amountSeen = (value: unknown): Money | undefined =>
  value === undefined ? undefined : wireAmount(value, 'amount');

/** That person confirms the stored amount, so another one on the screen is refused. Never what is charged. */
export function requireAmountAsSeen(seen: Money | undefined, stored: Money): void {
  if (seen === undefined) return;
  if (seen.amountMinor !== stored.amountMinor || seen.currency !== stored.currency) {
    throw precondition('AMOUNT_NOT_AS_SEEN');
  }
}

/**
 * `RefundPayment` (FIX-COM-003 D-9; OD-W6-06 placeholder: a staff person only, audited, with a
 * reason, nothing automatic): refused with no active `commerce.refund` version. The refund row is
 * written `REQUESTED` under the version the save returned, and the intent names it, so the refund's
 * completion is checked against its own recorded ask (the FIX-COM-006 final-check hand-off).
 */
export async function refundPaymentCommand(
  runtime: CommerceRuntime,
  tx: Transaction,
  input: RefundPaymentInput,
): Promise<CommandResult<PaymentCommandData>> {
  const name = 'RefundPayment';
  const actor = userActor(input.actor, name);
  const paymentId = readId(input.paymentId, 'payment_id');
  return observed(runtime, name, paymentId, async () => {
    const amount = wireAmount(input.amount, 'amount');
    const reason = reasonText(input.reason);
    requireProviders(runtime);
    const payment = await loadPayment(runtime, tx, paymentId);
    requireExpectedVersion(payment.version, input.expectedVersion);
    // FIX-COM-005 F-1 (section 14): the decision's policy name and version go on the audit row
    const decided = await decidePolicy(runtime, REFUND_POLICY_NAME, payment, actor);
    // everything below is read, asked for and closed in one order with what others write (G-COM-005-49)
    const locked = await runtime.payments.lockPayment(tx, paymentId);
    if (locked === undefined) throw new Error(`${name}: the payment vanished`);
    requireExpectedVersion(locked.version, input.expectedVersion);
    // G-COM-005-2, G-COM-002-26: no refund leaves a DISPUTED payment, but for a recorded charge whose disputes
    // have ended (`returnedOf`). This one does not read so, but
    // the provider reported a dispute of it, and that waits to be joined or for a person
    if (await isDisputeOnlyReported(runtime, tx, payment)) {
      throw precondition('DISPUTE_REPORTED');
    }
    if (await dealtWithRefusedDispute(runtime, tx, payment, actor.userId)) {
      throw precondition('SECOND_PERSON_NEEDED');
    }
    const captures = await runtime.payments.listCaptures(tx, paymentId);
    const refunds = await runtime.payments.listRefunds(tx, paymentId);
    // G-COM-002-23: one that ended without reaching the provider does not block its own repeat
    // RS-16: nor does a declined one that paid ones gave back, or give back together with this one
    const { tookNothing, givenBack } = await refundsNotCounted(runtime, tx, paymentId, refunds, {
      asking: amount.amountMinor,
      userId: actor.userId,
    });
    const now = runtime.clock();
    const asked = prepareRefund(payment, {
      actor: personOf(actor),
      captures,
      refunds: refunds.filter(({ id }) => !tookNothing.has(id) && !givenBack.has(id)),
      amount,
      requestedAt: now,
      ...(await returnedOf(runtime, tx, payment)),
      outside: outsideTotal(payment.currency, refunds),
    });
    await requireNoEarlierRequest(runtime, tx, 'refund', payment);
    await requireEarlierRefundsChecked(runtime, tx, payment, actor.userId);
    const intents = await runtime.intents.listIntentsForPayment(tx, paymentId);
    const standing = { refunds, ...(await refundsNotPaidOf(runtime, tx, intents)) };
    const saved = await runtime.payments.savePayment(tx, asked.change);
    // a record is written under the payment's lock too (G-COM-005-40)
    await requireNoOutsideRecord(runtime, tx, payment);
    const { refund } = await runtime.payments.requestRefund(tx, paymentId, saved.version, {
      id: runtime.newId(),
      amount: asked.refund.amount,
      requestedAt: asked.refund.requestedAt,
    });
    const intent = await recordIntent(runtime, tx, {
      paymentId,
      command: name,
      amount: refund.amount,
      refundId: refund.id,
      askedByUserId: actor.userId,
    });
    // after the request, so that an item closed here was closed because this one covers its refund
    const covered = await closeOwedRefundItems(
      runtime,
      tx,
      paymentId,
      (owed) => isRefundCovered(owed, standing, { asking: amount.amountMinor }),
      actor.userId,
    );
    await openOwedItems(runtime, tx, paymentId, personActor(actor));
    // FIX-COM-004 D-3: REFUND_REQUESTED in the transaction of the request
    await handOver(runtime, tx, name, [], personActor(actor), [
      { kind: 'REFUND_REQUESTED', paymentId, refundId: refund.id },
    ]);
    const after = await loadPayment(runtime, tx, paymentId);
    await auditPayment(runtime, tx, {
      actor,
      action: 'payment.refund',
      before: payment,
      after,
      reason,
      extra: {
        operation_id: intent.operationId,
        refund_id: refund.id,
        refund_policy_name: REFUND_POLICY_NAME,
        refund_policy_version: decided.policyVersion,
        ...(tookNothing.size === 0
          ? {}
          : { refunds_that_took_nothing: [...tookNothing].join(',') }),
        ...(givenBack.size === 0 ? {} : { declined_refunds_given_back: [...givenBack].join(',') }),
        ...(covered.length === 0 ? {} : { closed_reconciliation_item_ids: covered.join(',') }),
      },
    });
    return respond(runtime, tx, 'changed', paymentId, intent, { refund_id: refund.id });
  });
}

/**
 * Closes the items that say that a refund is still owed because its request never arrived (`confirmNotTaken`),
 * once a refund that covers it is asked for. The new one has items of its own.
 */
export async function closeOwedRefundItems(
  runtime: CommerceRuntime,
  tx: Transaction,
  paymentId: string,
  isCovered: (refund: Refund) => boolean,
  userId: string,
): Promise<readonly string[]> {
  const refunds = await runtime.payments.listRefunds(tx, paymentId);
  const closed: string[] = [];
  for (const intent of await runtime.intents.listIntentsForPayment(tx, paymentId)) {
    const refund = refunds.find((r) => r.id === intent.refundId);
    if (intent.notTakenAt === null || refund === undefined || !isCovered(refund)) continue;
    for (const item of await runtime.reconciliation.listItemsOfOperation(tx, intent.operationId)) {
      if (item.status !== 'OPEN' || item.kind !== 'PROVIDER_NOT_APPLIED') continue;
      await closeItem(runtime, tx, item.id, userId);
      closed.push(item.id);
    }
  }
  return Object.freeze(closed);
}

/** Re-exported for the composition's typing of every command's records. */
export type { TransitionRecord };
