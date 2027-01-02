import {
  type ApiFailure,
  type ApiResult,
  type CheckCaptureAgainResponse,
  type Intent,
  type KeptHoldOptionsResponse,
  type PayeeOnboardingAddressResponse,
  type PayeeOnboardingResponse,
  type PayeeSetupResponse,
  type PaymentCommandResponse,
  type PayoutCommandResponse,
  type ProposeKeptHoldChargeRequest,
  type ReconciliationItemListResponse,
  type UnreadableProviderEventListResponse,
  type RecoverCustomerRecordResponse,
  type RecoverPayeeAccountRequest,
  type RecoverPayeeAccountResponse,
  type ResolveReconciliationItemResponse,
  type ResolveUnmatchedReconciliationItemResponse,
  type SettleReconciliationItemOutsideResponse,
  type StaffPaymentResponse,
  type StaffPayoutResponse,
  createCorrelation,
  createIntent,
} from '@fixora/api-client';
import type { Money } from '@fixora/money';

import {
  type DispatchDeps,
  isExpiredForCommand,
  keyed,
  readCall,
  submitCommand,
} from '../dispatch/dispatch-api';
import type { ActionResult } from '../review/use-action';
import { amountToSend } from './money';
import type { Finding } from './outside';
import {
  type PaymentRefusal,
  mayHaveActed,
  paymentRefusalOf,
  recoveryRefusalOf,
  companySetupReadRefusalOf,
  companySetupRefusalOf,
  setupAddressRefusalOf,
} from './refusals';
import type {
  HeldRefund,
  HeldRelease,
  HeldRequest,
  ReleaseKeys,
  ReleaseKind,
} from './release-keys';

/**
 * Every call the payment screens make (FIX-OPSW-008 D-2, D-3): Commerce's own staff reads and commands,
 * straight from the payment, with the shared mechanics of the staff screens (the generated client only,
 * the credential renewed once, one `Idempotency-Key` per submission, no retry after a person change).
 * No command here names a state, and a refused or unknown answer is never turned into a success.
 */

export type PaymentDeps = DispatchDeps;
export type PaymentResult<T> = ActionResult<T, PaymentRefusal>;

/** A uuid as the contract's `format: uuid` reads it. */
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const isUuid = (text: string): boolean => UUID.test(text);

/** The longest reason the server takes. */
export const REASON_MAX_LENGTH = 500;

/** What is sent for a typed reason: one line (the server refuses control characters), no outer space. */
export const reasonToSend = (typed: string): string => typed.replace(/\p{Cc}+/gu, ' ').trim();

export const isReason = (typed: string): boolean => {
  const { length } = reasonToSend(typed);
  return length > 0 && length <= REASON_MAX_LENGTH;
};

export const paymentScope = (paymentId: string): string => `payment-${paymentId}`;
export const unmatchedScope = (itemId: string): string => `payment-item-${itemId}`;
export const payoutScope = (payoutId: string): string => `payout-${payoutId}`;

// reads -------------------------------------------------------------------------------------------

export const readPayment = (
  deps: PaymentDeps,
  paymentId: string,
): Promise<PaymentResult<StaffPaymentResponse>> =>
  readCall(
    deps,
    (correlationId) => deps.api.call('getPaymentAsStaff', { params: { paymentId }, correlationId }),
    paymentRefusalOf,
  );

export const readPayout = (
  deps: PaymentDeps,
  payoutId: string,
): Promise<PaymentResult<StaffPayoutResponse>> =>
  readCall(
    deps,
    (correlationId) => deps.api.call('getPayoutAsStaff', { params: { payoutId }, correlationId }),
    paymentRefusalOf,
  );

/**
 * The open items, oldest first, 50 a page: the first `pages` of them as one list. The rest of the answer is
 * that of the last page read (`truncated` says more exist; an older server sends no `next_after`). One page
 * that cannot be read fails the whole, so a list with a gap in it is never shown.
 */
export async function readOpenItems(
  deps: PaymentDeps,
  pages = 1,
): Promise<PaymentResult<ReconciliationItemListResponse>> {
  const items: ReconciliationItemListResponse['items'][number][] = [];
  let after: string | undefined;
  for (let page = 1; ; page += 1) {
    const query = { status: 'OPEN' as const, ...(after === undefined ? {} : { after }) };
    const answer = await readCall(
      deps,
      (correlationId) => deps.api.call('listReconciliationItems', { query, correlationId }),
      paymentRefusalOf,
    );
    if (!answer.ok) return answer;
    items.push(...answer.data.items);
    after = answer.data.next_after ?? undefined;
    if (after === undefined || page >= pages) return { ...answer, data: { ...answer.data, items } };
  }
}

/** The reports an item holds that nobody could read, all of them, 50 a page (G-COM-006-3). */
export const readUnreadableReports = (
  deps: PaymentDeps,
  reconciliationItemId: string,
  after: string | null,
): Promise<PaymentResult<UnreadableProviderEventListResponse>> =>
  readCall(
    deps,
    (correlationId) =>
      deps.api.call('listUnreadableProviderEvents', {
        params: { reconciliationItemId },
        ...(after === null ? {} : { query: { after } }),
        correlationId,
      }),
    paymentRefusalOf,
  );

// commands ----------------------------------------------------------------------------------------

const submit = <T>(
  deps: PaymentDeps,
  scope: string,
  body: unknown,
  send: (intent: Intent) => Promise<ApiResult<T>>,
  attempts?: number,
): Promise<PaymentResult<T>> => submitCommand(deps, scope, body, send, paymentRefusalOf, attempts);

/** One press is one request (section 4d, P-4): a lost answer is said, and only a person asks again. */
const ONCE = 1;

/** Asks to charge exactly the amount held on the card; the server takes no amount. */
export function capturePayment(
  deps: PaymentDeps,
  paymentId: string,
  version: number,
  reason: string,
): Promise<PaymentResult<PaymentCommandResponse>> {
  const body = { expected_version: version, reason };
  return submit(deps, `${paymentScope(paymentId)}:capture`, body, (intent) =>
    deps.api.call('capturePaymentV2', { params: { paymentId }, body, ...keyed(intent) }),
  );
}

/** Asks to charge the same card again after a charge the provider did not make; no amount is sent. */
export function retryDeclinedCapture(
  deps: PaymentDeps,
  paymentId: string,
  version: number,
  reason: string,
): Promise<PaymentResult<PaymentCommandResponse>> {
  const body = { expected_version: version, reason };
  return submit(deps, `${paymentScope(paymentId)}:charge-again`, body, (intent) =>
    deps.api.call('retryDeclinedCapture', { params: { paymentId }, body, ...keyed(intent) }),
  );
}

/** Asks to read the provider's record of a charge again whose amount differed; no amount is sent. */
export function checkCaptureAgain(
  deps: PaymentDeps,
  paymentId: string,
  version: number,
  reason: string,
): Promise<PaymentResult<CheckCaptureAgainResponse>> {
  const body = { expected_version: version, reason };
  return submit(deps, `${paymentScope(paymentId)}:check-charge`, body, (intent) =>
    deps.api.call('checkCaptureAgain', { params: { paymentId }, body, ...keyed(intent) }),
  );
}

/**
 * Asks the provider what happened to one request (`READ`), confirms its shown answer or read, or sends a
 * request again that the provider did not take (`SEND_AGAIN`). A question never sends anything.
 * `CONFIRM_NOT_TAKEN` ends a request that never arrived, by naming the read that a colleague asked for.
 * `RECORD_FOUND_REFUND` records a refund that Fixora never asked for, by naming the one that was found.
 * `TAKE_BACK_FOUND_REFUND` takes that record back when a later look shows it as failed, by naming that look.
 */
export function reconcilePayment(
  deps: PaymentDeps,
  paymentId: string,
  version: number,
  operationId: string,
  action:
    | 'READ'
    | 'CONFIRM'
    | 'SEND_AGAIN'
    | 'CONFIRM_NOT_TAKEN'
    | 'RECORD_FOUND_REFUND'
    | 'TAKE_BACK_FOUND_REFUND',
  reason: string,
  providerReadId?: string,
): Promise<PaymentResult<PaymentCommandResponse>> {
  const body = {
    expected_version: version,
    operation_id: operationId,
    action,
    reason,
    ...(providerReadId === undefined ? {} : { provider_read_id: providerReadId }),
  };
  return submit(deps, `${paymentScope(paymentId)}:${action}:${operationId}`, body, (intent) =>
    deps.api.call('reconcilePayment', { params: { paymentId }, body, ...keyed(intent) }),
  );
}

/** Asks to read what the provider shows for every dispute of the payment. */
export function checkPaymentDisputes(
  deps: PaymentDeps,
  paymentId: string,
  version: number,
  reason: string,
): Promise<PaymentResult<PaymentCommandResponse>> {
  const body = { expected_version: version, reason };
  return submit(deps, `${paymentScope(paymentId)}:check-disputes`, body, (intent) =>
    deps.api.call('checkPaymentDisputes', { params: { paymentId }, body, ...keyed(intent) }),
  );
}

/** Sends a refund the provider declined once more. The server reads the amount; none is sent. */
export function sendRefundAgain(
  deps: PaymentDeps,
  paymentId: string,
  refundId: string,
  version: number,
  reason: string,
): Promise<PaymentResult<PaymentCommandResponse>> {
  const body = { expected_version: version, reason };
  return submit(deps, `${paymentScope(paymentId)}:send-again:${refundId}`, body, (intent) =>
    deps.api.call('retryDeclinedRefund', {
      params: { paymentId, refundId },
      body,
      ...keyed(intent),
    }),
  );
}

/** Withdraws a refund that was never sent; the provider is not asked. */
export function withdrawRefund(
  deps: PaymentDeps,
  paymentId: string,
  refundId: string,
  version: number,
  reason: string,
): Promise<PaymentResult<PaymentCommandResponse>> {
  const body = { expected_version: version, reason };
  return submit(deps, `${paymentScope(paymentId)}:withdraw:${refundId}`, body, (intent) =>
    deps.api.call('withdrawUnsentRefund', {
      params: { paymentId, refundId },
      body,
      ...keyed(intent),
    }),
  );
}

/** Money of a refund that the provider did not pay out, which staff gave back another way (G-COM-005-40). */
export interface GivenBackOutside {
  readonly amount: Money;
  /** `YYYY-MM-DD`. */
  readonly givenBackOn: string;
  readonly reference: string;
  readonly reason: string;
}

/** Writes it down; another staff member confirms it, and no money moves. */
export function proposeRefundOutside(
  deps: PaymentDeps,
  paymentId: string,
  refundId: string,
  version: number,
  { amount, givenBackOn, reference, reason }: GivenBackOutside,
): Promise<PaymentResult<PaymentCommandResponse>> {
  const body = {
    expected_version: version,
    amount: amountToSend(amount),
    given_back_on: givenBackOn,
    reference,
    reason,
  };
  return submit(deps, `${paymentScope(paymentId)}:given-back:${refundId}`, body, (intent) =>
    deps.api.call('proposeRefundOutside', {
      params: { paymentId, refundId },
      body,
      ...keyed(intent),
    }),
  );
}

/** Confirms exactly the record that was shown. */
export function confirmRefundOutside(
  deps: PaymentDeps,
  paymentId: string,
  refundId: string,
  recordId: string,
  version: number,
  reason: string,
): Promise<PaymentResult<PaymentCommandResponse>> {
  const body = { expected_version: version, reason };
  return submit(deps, `${paymentScope(paymentId)}:given-back-confirm:${recordId}`, body, (intent) =>
    deps.api.call('confirmRefundOutside', {
      params: { paymentId, refundId, recordId },
      body,
      ...keyed(intent),
    }),
  );
}

/** Takes back exactly the record that was shown, which nobody confirmed yet. */
export function withdrawRefundOutside(
  deps: PaymentDeps,
  paymentId: string,
  refundId: string,
  recordId: string,
  version: number,
  reason: string,
): Promise<PaymentResult<PaymentCommandResponse>> {
  const body = { expected_version: version, reason };
  return submit(
    deps,
    `${paymentScope(paymentId)}:given-back-withdraw:${recordId}`,
    body,
    (intent) =>
      deps.api.call('withdrawRefundOutside', {
        params: { paymentId, refundId, recordId },
        body,
        ...keyed(intent),
      }),
  );
}

/** What staff may decide about a kept hold now, and the proposal that waits (FIX-COM-005). */
export const readKeptHold = (
  deps: PaymentDeps,
  paymentId: string,
): Promise<PaymentResult<KeptHoldOptionsResponse>> =>
  readCall(
    deps,
    (correlationId) =>
      deps.api.call('getKeptHoldOptions', { params: { paymentId }, correlationId }),
    paymentRefusalOf,
  );

/** Decides that nothing is charged for an unfinished job: the whole hold is freed. */
export function freeKeptHold(
  deps: PaymentDeps,
  paymentId: string,
  version: number,
  reason: string,
): Promise<PaymentResult<PaymentCommandResponse>> {
  const body = { expected_version: version, reason };
  return submit(deps, `${paymentScope(paymentId)}:free-kept-hold`, body, (intent) =>
    deps.api.call('freeKeptHold', { params: { paymentId }, body, ...keyed(intent) }),
  );
}

/** Proposes to charge a part of the hold of an unfinished job; nothing is sent to the provider. */
export function proposeKeptHoldCharge(
  deps: PaymentDeps,
  paymentId: string,
  version: number,
  proposal: {
    readonly amount: Money;
    readonly chargedFor: ProposeKeptHoldChargeRequest['charged_for'];
    readonly evidence: ProposeKeptHoldChargeRequest['evidence'];
    readonly reason: string;
  },
): Promise<PaymentResult<PaymentCommandResponse>> {
  const body = {
    expected_version: version,
    amount: amountToSend(proposal.amount),
    charged_for: proposal.chargedFor,
    evidence: proposal.evidence,
    reason: proposal.reason,
  };
  return submit(deps, `${paymentScope(paymentId)}:propose-charge`, body, (intent) =>
    deps.api.call('proposeKeptHoldCharge', { params: { paymentId }, body, ...keyed(intent) }),
  );
}

/** Confirms a proposed charge: the provider is asked for it once. No amount is sent. */
export function confirmKeptHoldCharge(
  deps: PaymentDeps,
  paymentId: string,
  version: number,
  decisionId: string,
  reason: string,
): Promise<PaymentResult<PaymentCommandResponse>> {
  const body = { expected_version: version, decision_id: decisionId, reason };
  return submit(deps, `${paymentScope(paymentId)}:confirm-charge:${decisionId}`, body, (intent) =>
    deps.api.call('confirmKeptHoldCharge', { params: { paymentId }, body, ...keyed(intent) }),
  );
}

/** Takes a proposed charge back; nothing is sent to the provider. */
export function withdrawKeptHoldCharge(
  deps: PaymentDeps,
  paymentId: string,
  version: number,
  decisionId: string,
  reason: string,
): Promise<PaymentResult<PaymentCommandResponse>> {
  const body = { expected_version: version, decision_id: decisionId, reason };
  return submit(deps, `${paymentScope(paymentId)}:withdraw-charge:${decisionId}`, body, (intent) =>
    deps.api.call('withdrawKeptHoldCharge', { params: { paymentId }, body, ...keyed(intent) }),
  );
}

/** Closes one open item at the ITEM's version; it moves no money and no state of the payment. */
export function closeItem(
  deps: PaymentDeps,
  paymentId: string,
  itemId: string,
  itemVersion: number,
  reason: string,
): Promise<PaymentResult<ResolveReconciliationItemResponse>> {
  const body = { expected_version: itemVersion, reason };
  return submit(deps, `${paymentScope(paymentId)}:close:${itemId}`, body, (intent) =>
    deps.api.call('resolveReconciliationItem', {
      params: { paymentId, reconciliationItemId: itemId },
      body,
      ...keyed(intent),
    }),
  );
}

/** Closes the item of a report that matches no payment, at the ITEM's version (G-COM-004-9). */
export function closeUnmatchedItem(
  deps: PaymentDeps,
  itemId: string,
  itemVersion: number,
  reason: string,
): Promise<PaymentResult<ResolveUnmatchedReconciliationItemResponse>> {
  const body = { expected_version: itemVersion, reason };
  return submit(deps, `${unmatchedScope(itemId)}:close`, body, (intent) =>
    deps.api.call('resolveUnmatchedReconciliationItem', {
      params: { reconciliationItemId: itemId },
      body,
      ...keyed(intent),
    }),
  );
}

export type OutsideStep =
  | { readonly action: 'STATE'; readonly finding: Finding }
  | { readonly action: 'CONFIRM' | 'WITHDRAW'; readonly statement_id: string };

/** One step of the two people who end an alert outside Fixora, at the ITEM's version (FIX-COM-005 box 4). */
export function settleOutside(
  deps: PaymentDeps,
  item: { readonly id: string; readonly version: number },
  step: OutsideStep,
  reason: string,
): Promise<PaymentResult<SettleReconciliationItemOutsideResponse>> {
  const body = { expected_version: item.version, reason, ...step };
  return submit(deps, `${unmatchedScope(item.id)}:outside:${step.action}`, body, (intent) =>
    deps.api.call('settleReconciliationItemOutside', {
      params: { reconciliationItemId: item.id },
      body,
      ...keyed(intent),
    }),
  );
}

/** Asks the server to check the payout's conditions; the contract takes no reason (F3). */
export function evaluatePayout(
  deps: PaymentDeps,
  payoutId: string,
  version: number,
): Promise<PaymentResult<PayoutCommandResponse>> {
  const body = { expected_version: version };
  return submit(deps, `${payoutScope(payoutId)}:evaluate`, body, (intent) =>
    deps.api.call('evaluatePayoutEligibility', { params: { payoutId }, body, ...keyed(intent) }),
  );
}

/** Asks the provider about a release, or confirms its answer (naming the read it was shown in). */
export function reconcilePayout(
  deps: PaymentDeps,
  payoutId: string,
  version: number,
  operationId: string,
  action: 'READ' | 'CONFIRM',
  reason: string,
  providerReadId?: string,
): Promise<PaymentResult<PayoutCommandResponse>> {
  const body = {
    expected_version: version,
    operation_id: operationId,
    action,
    reason,
    ...(providerReadId === undefined ? {} : { provider_read_id: providerReadId }),
  };
  return submit(
    deps,
    `${payoutScope(payoutId)}:${action}:${operationId}`,
    body,
    (intent) => deps.api.call('reconcilePayout', { params: { payoutId }, body, ...keyed(intent) }),
    ONCE,
  );
}

/** Who is asking, and where the request code is kept until it is answered for good. */
export interface Asker {
  readonly person: string;
  readonly keys: ReleaseKeys;
}

/**
 * Sends a request that must never be made twice, and keeps it until it is answered for good (D-15).
 * `key` is the code of the kept request being asked again; undefined for a new one.
 */
async function sendKept<T>(
  deps: PaymentDeps,
  asker: Asker,
  record: { readonly id: string; readonly scope: string },
  body: unknown,
  keep: (key: string) => HeldRequest,
  key: string | undefined,
  send: (intent: Intent) => Promise<ApiResult<T>>,
  attempts?: number,
): Promise<PaymentResult<T>> {
  const { id, scope } = record;
  // a kept request is sent again under its own code, whatever this page still remembers
  if (key !== undefined) deps.drafts.forgetIntent(scope);
  const intent = deps.drafts.intentFor(scope, JSON.stringify(body), () =>
    key === undefined ? createIntent() : { ...createIntent(), idempotencyKey: key },
  );
  // kept before it is sent: a page that goes away mid-request can still ask again
  const held = keep(intent.idempotencyKey);
  asker.keys.keep(asker.person, id, held);
  let unanswered = key !== undefined;
  const result = await submit(
    deps,
    scope,
    body,
    async (sent) => {
      const answer = await send(sent);
      if (!answer.ok && mayHaveActed(answer.failure)) unanswered = true;
      return answer;
    },
    attempts,
  );
  // refused before anything started, with no earlier attempt in doubt: nothing is left to ask about
  if (!result.ok && (result.refusal.settled || !unanswered)) asker.keys.remove(id);
  if (result.ok || !unanswered) return result;
  const earlier = held.kind === 'refund' ? 'refund' : 'payout';
  return { ok: false, refusal: { ...result.refusal, earlier } };
}

function sendRefund(
  deps: PaymentDeps,
  asker: Asker,
  paymentId: string,
  held: Omit<HeldRefund, 'key'>,
  key: string | undefined,
): Promise<PaymentResult<PaymentCommandResponse>> {
  const body = { expected_version: held.version, amount: held.amount, reason: held.reason };
  return sendKept(
    deps,
    asker,
    { id: paymentId, scope: `${paymentScope(paymentId)}:refund` },
    body,
    (code) => ({ ...held, key: code }),
    key,
    (sent) => deps.api.call('refundPayment', { params: { paymentId }, body, ...keyed(sent) }),
  ).then((result) => {
    // the server has recorded it: the page shows it and asks the provider about it from here on
    if (result.ok) asker.keys.remove(paymentId);
    return result;
  });
}

/** A new refund. Never called while an earlier one of the payment may be unanswered. */
export const refundPayment = (
  deps: PaymentDeps,
  asker: Asker,
  paymentId: string,
  version: number,
  amount: Money,
  reason: string,
): Promise<PaymentResult<PaymentCommandResponse>> =>
  sendRefund(
    deps,
    asker,
    paymentId,
    { kind: 'refund', version, amount: amountToSend(amount), reason },
    undefined,
  );

/** The same refund again: the same code and the same body, so it is never a second refund (D-15). */
export const askRefundAgain = (
  deps: PaymentDeps,
  asker: Asker,
  paymentId: string,
  held: HeldRefund,
): Promise<PaymentResult<PaymentCommandResponse>> =>
  sendRefund(deps, asker, paymentId, held, held.key);

function sendRelease(
  deps: PaymentDeps,
  asker: Asker,
  payoutId: string,
  held: Omit<HeldRelease, 'key'>,
  key: string | undefined,
): Promise<PaymentResult<PayoutCommandResponse>> {
  const { kind, version, reason } = held;
  const body = { expected_version: version, reason };
  const params = { payoutId };
  return sendKept(
    deps,
    asker,
    { id: payoutId, scope: `${payoutScope(payoutId)}:${kind}` },
    body,
    (code) => ({ ...held, key: code }),
    key,
    (sent) => {
      const call = { params, body, ...keyed(sent) };
      if (kind === 'start') return deps.api.call('startPayoutAgain', call);
      return kind === 'release'
        ? deps.api.call('releasePayout', call)
        : deps.api.call('retryFailedPayout', call);
    },
    kind === 'start' ? ONCE : undefined,
  );
}

/** A new release, retry or start of a stuck payout. Never called while an earlier request of the payout may be unanswered. */
export const releasePayout = (
  deps: PaymentDeps,
  asker: Asker,
  payoutId: string,
  kind: ReleaseKind,
  version: number,
  reason: string,
): Promise<PaymentResult<PayoutCommandResponse>> =>
  sendRelease(deps, asker, payoutId, { kind, version, reason }, undefined);

/**
 * Asks the server to send a payout again that the provider was too busy to take (G-COM-005-9). The
 * payout's version does not move, so the code belongs to this end of the request (`endedAt`): when this
 * try ends as well, another one is a new command and never the stored answer of this one.
 */
export function sendSameAgain(
  deps: PaymentDeps,
  payoutId: string,
  payoutVersion: number,
  endedAt: string | null,
  reason: string,
): Promise<PaymentResult<PayoutCommandResponse>> {
  const body = { expected_version: payoutVersion, reason };
  return submit(deps, `${payoutScope(payoutId)}:same:${endedAt ?? ''}`, body, (intent) =>
    deps.api.call('repeatPayoutRelease', { params: { payoutId }, body, ...keyed(intent) }),
  );
}

/** The same release again: the same code and the same body, so it is never a second release (D-15). */
export const askReleaseAgain = (
  deps: PaymentDeps,
  asker: Asker,
  payoutId: string,
  held: HeldRelease,
): Promise<PaymentResult<PayoutCommandResponse>> =>
  sendRelease(deps, asker, payoutId, held, held.key);

/** One step about a lost record: look for it, confirm the one that was found, or send again (L-2). */
export type Recovery =
  | { readonly action: 'LOOK' | 'REPEAT' }
  /** `createdAt` is the time the last look answered, sent back as it came; null when the request has its answer. */
  | { readonly action: 'CONFIRM'; readonly createdAt: string | null };

const recoveryBody = (
  recovery: Recovery,
  itemVersion: number,
  reason: string,
): RecoverPayeeAccountRequest => ({
  expected_version: itemVersion,
  action: recovery.action,
  reason,
  ...(recovery.action === 'CONFIRM' && recovery.createdAt !== null
    ? { provider_created_at: recovery.createdAt }
    : {}),
});

/**
 * One press is one request (L-4). These operations take no `Idempotency-Key`, so nothing is kept and no
 * lost answer is asked for again by itself: a second send could lose a company's setup address without
 * anyone knowing. Only an expired credential, refused before anything was read, is renewed.
 */
async function askOnce<T>(
  deps: PaymentDeps,
  refusalOf: (failure: ApiFailure) => PaymentRefusal,
  send: (correlationId: string) => Promise<ApiResult<T>>,
): Promise<PaymentResult<T>> {
  const { correlationId } = createCorrelation();
  const answer = await deps.session.withRenewal(() => send(correlationId), isExpiredForCommand);
  return answer.ok
    ? { ok: true, data: answer.data, replayed: false }
    : { ok: false, refusal: refusalOf(answer.failure) };
}

const asCustomer = (failure: ApiFailure) => recoveryRefusalOf(failure, 'customer');
const asCompany = (failure: ApiFailure) => recoveryRefusalOf(failure, 'company');

/** A homeowner's lost customer record, at the ITEM's version (G-COM-002-9); it moves no money. */
export const recoverCustomerRecord = (
  deps: PaymentDeps,
  paymentId: string,
  itemId: string,
  itemVersion: number,
  recovery: Recovery,
  reason: string,
): Promise<PaymentResult<RecoverCustomerRecordResponse>> =>
  askOnce(deps, asCustomer, (correlationId) =>
    deps.api.call('recoverCustomerRecord', {
      params: { paymentId, reconciliationItemId: itemId },
      body: recoveryBody(recovery, itemVersion, reason),
      correlationId,
    }),
  );

/** A company's lost account, from its item alone (G-COM-002-11 b). The answer may carry a secret (L-6). */
export const recoverPayeeAccount = (
  deps: PaymentDeps,
  itemId: string,
  itemVersion: number,
  recovery: Recovery,
  reason: string,
): Promise<PaymentResult<RecoverPayeeAccountResponse>> =>
  askOnce(deps, asCompany, (correlationId) =>
    deps.api.call('recoverPayeeAccount', {
      params: { reconciliationItemId: itemId },
      body: recoveryBody(recovery, itemVersion, reason),
      correlationId,
    }),
  );

/** Another setup address of a company that has its account (G-COM-002-11 a). The answer is a secret. */
export const renewSetupAddress = (
  deps: PaymentDeps,
  companyId: string,
  reason: string,
): Promise<PaymentResult<PayeeOnboardingAddressResponse>> =>
  askOnce(deps, setupAddressRefusalOf, (correlationId) =>
    deps.api.call('renewPayeeOnboardingAddress', {
      params: { organizationId: companyId },
      body: { reason },
      correlationId,
    }),
  );

/** How far a company's setup at the provider is, from Fixora's own records; the provider is not asked. */
export const readCompanySetup = (
  deps: PaymentDeps,
  companyId: string,
): Promise<PaymentResult<PayeeSetupResponse>> =>
  readCall(
    deps,
    (correlationId) =>
      deps.api.call('getPayeeSetup', { params: { organizationId: companyId }, correlationId }),
    companySetupReadRefusalOf,
  );

/** Starts a company's setup at the provider (G-COM-002-7). The answer may carry a secret (L-6). */
export const startCompanySetup = (
  deps: PaymentDeps,
  companyId: string,
  reason: string,
): Promise<PaymentResult<PayeeOnboardingResponse>> =>
  askOnce(deps, companySetupRefusalOf, (correlationId) =>
    deps.api.call('startPayeeOnboarding', {
      params: { organizationId: companyId },
      body: { reason },
      correlationId,
    }),
  );
