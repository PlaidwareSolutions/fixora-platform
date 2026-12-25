import {
  type ApiResult,
  type Intent,
  type PaymentCommandResponse,
  type PayoutCommandResponse,
  type ReconciliationItemListResponse,
  type ResolveReconciliationItemResponse,
  type StaffPaymentResponse,
  type StaffPayoutResponse,
  createIntent,
} from '@fixora/api-client';
import type { Money } from '@fixora/money';

import { type DispatchDeps, keyed, readCall, submitCommand } from '../dispatch/dispatch-api';
import type { ActionResult } from '../review/use-action';
import { amountToSend } from './money';
import { type PaymentRefusal, paymentRefusalOf } from './refusals';
import type { HeldRelease, ReleaseKeys, ReleaseKind } from './release-keys';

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

/** The open items, oldest first, at most 50 (`truncated` says more exist). */
export const readOpenItems = (
  deps: PaymentDeps,
): Promise<PaymentResult<ReconciliationItemListResponse>> =>
  readCall(
    deps,
    (correlationId) =>
      deps.api.call('listReconciliationItems', { query: { status: 'OPEN' }, correlationId }),
    paymentRefusalOf,
  );

// commands ----------------------------------------------------------------------------------------

const submit = <T>(
  deps: PaymentDeps,
  scope: string,
  body: unknown,
  send: (intent: Intent) => Promise<ApiResult<T>>,
): Promise<PaymentResult<T>> => submitCommand(deps, scope, body, send, paymentRefusalOf);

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

export function refundPayment(
  deps: PaymentDeps,
  paymentId: string,
  version: number,
  amount: Money,
  reason: string,
): Promise<PaymentResult<PaymentCommandResponse>> {
  const body = { expected_version: version, amount: amountToSend(amount), reason };
  return submit(deps, `${paymentScope(paymentId)}:refund`, body, (intent) =>
    deps.api.call('refundPayment', { params: { paymentId }, body, ...keyed(intent) }),
  );
}

/** Asks the provider what happened to one request (`READ`), or confirms its shown answer. */
export function reconcilePayment(
  deps: PaymentDeps,
  paymentId: string,
  version: number,
  operationId: string,
  action: 'READ' | 'CONFIRM',
  reason: string,
): Promise<PaymentResult<PaymentCommandResponse>> {
  const body = { expected_version: version, operation_id: operationId, action, reason };
  return submit(deps, `${paymentScope(paymentId)}:${action}:${operationId}`, body, (intent) =>
    deps.api.call('reconcilePayment', { params: { paymentId }, body, ...keyed(intent) }),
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
  return submit(deps, `${payoutScope(payoutId)}:${action}:${operationId}`, body, (intent) =>
    deps.api.call('reconcilePayout', { params: { payoutId }, body, ...keyed(intent) }),
  );
}

/** Who is asking, and where the request code is kept until it is answered for good. */
export interface Asker {
  readonly person: string;
  readonly keys: ReleaseKeys;
}

async function sendRelease(
  deps: PaymentDeps,
  asker: Asker,
  payoutId: string,
  held: Omit<HeldRelease, 'key'>,
  key: string | undefined,
): Promise<PaymentResult<PayoutCommandResponse>> {
  const { kind, version, reason } = held;
  const body = { expected_version: version, reason };
  const scope = `${payoutScope(payoutId)}:${kind}`;
  // a kept request is sent again under its own code, whatever this page still remembers
  if (key !== undefined) deps.drafts.forgetIntent(scope);
  const intent = deps.drafts.intentFor(scope, JSON.stringify(body), () =>
    key === undefined ? createIntent() : { ...createIntent(), idempotencyKey: key },
  );
  // kept before it is sent: a page that goes away mid-request can still ask again (D-15)
  asker.keys.keep(asker.person, payoutId, { ...held, key: intent.idempotencyKey });
  const params = { payoutId };
  const result = await submit(deps, scope, body, (sent) =>
    kind === 'release'
      ? deps.api.call('releasePayout', { params, body, ...keyed(sent) })
      : deps.api.call('retryFailedPayout', { params, body, ...keyed(sent) }),
  );
  if (!result.ok && result.refusal.settled) asker.keys.remove(payoutId);
  return result;
}

/** A new release or retry. Never called while an earlier request of the payout may be unanswered. */
export const releasePayout = (
  deps: PaymentDeps,
  asker: Asker,
  payoutId: string,
  kind: ReleaseKind,
  version: number,
  reason: string,
): Promise<PaymentResult<PayoutCommandResponse>> =>
  sendRelease(deps, asker, payoutId, { kind, version, reason }, undefined);

/** The same release again: the same code and the same body, so it is never a second release (D-15). */
export const askReleaseAgain = (
  deps: PaymentDeps,
  asker: Asker,
  payoutId: string,
  held: HeldRelease,
): Promise<PaymentResult<PayoutCommandResponse>> =>
  sendRelease(deps, asker, payoutId, held, held.key);
