import {
  type ApiClient,
  type ApiResult,
  type CommandOutcome,
  type Intent,
  mayBeCarriedOut,
} from '@fixora/api-client';

import type { ViewState } from '../../components/state-view';
import type { ServicePayment } from './load';

/**
 * The payer's three commands (FIX-HO-013 D-5, D-8, D-9, D-10, H-5) and the card-entry request of Part
 * 2 (P2-2): the ONE module that sends `createPayment`, `authorizePaymentV2`, `adjustAuthorizationV2` and
 * `preparePaymentEntry`. Each goes through the command book (one `Idempotency-Key`
 * per step and payload, reused after a failure and for a second tap, so a double submission
 * authorizes once), never while the device is offline, and is settled from the server's answer
 * only. The authorization's 202 means Fixora recorded the request and asks the provider after its
 * commit: it is NEVER shown as authorized; the page reads Fixora again.
 */

/** Which payment the authorization is for, at the version the page read or the create answered. */
export interface Target {
  readonly paymentId: string;
  readonly version: number;
}

/**
 * The approved scope version on the page when the person pressed (G-COM-005-33). Approving extra work in
 * another tab changes the price and not the payment, so the server compares this one as well.
 */
export type SeenScope = string;

/** One create per work order and per failed payment it follows (a new payment after a decline). */
export const createStep = (workOrderId: string): string => `payment-create:${workOrderId}`;
export const createPayload = (after: string | null): string => `after:${after ?? 'none'}`;
/** One authorization per payment, version and entered method. */
export const authorizeStep = (target: Target): string => `payment-authorize:${target.paymentId}`;
export const authorizePayload = (target: Target, seen: SeenScope, reference: string): string =>
  `${String(target.version)}:${seen}:${reference}`;

export function sendCreate(
  api: Pick<ApiClient, 'call'>,
  workOrderId: string,
  intent: Intent,
): Promise<ApiResult<unknown>> {
  return api.call('createPayment', {
    params: { workOrderId },
    body: {},
    idempotencyKey: intent.idempotencyKey,
    correlationId: intent.correlationId,
  });
}

/** The body of `AuthorizePaymentV2Request`: what was read, and the provider's opaque reference. */
export function authorizeBody(
  target: Target,
  seen: SeenScope,
  reference: string,
): {
  readonly expected_version: number;
  readonly scope_version_id: string;
  readonly payment_method_reference: string;
} {
  return Object.freeze({
    expected_version: target.version,
    scope_version_id: seen,
    payment_method_reference: reference,
  });
}

export function sendAuthorize(
  api: Pick<ApiClient, 'call'>,
  target: Target,
  seen: SeenScope,
  reference: string,
  intent: Intent,
): Promise<ApiResult<unknown>> {
  return api.call('authorizePaymentV2', {
    params: { paymentId: target.paymentId },
    body: authorizeBody(target, seen, reference),
    idempotencyKey: intent.idempotencyKey,
    correlationId: intent.correlationId,
  });
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The payment a create answered (`PaymentCommandResponse.payment`): its id and version only. */
export function createdTarget(data: unknown, workOrderId: string): Target | undefined {
  if (!isRecord(data) || !isRecord(data.payment)) return undefined;
  const { id, version, state } = data.payment;
  const workOrder = data.payment.work_order_id;
  if (typeof id !== 'string' || !UUID.test(id)) return undefined;
  if (typeof workOrder !== 'string' || workOrder.toLowerCase() !== workOrderId.toLowerCase()) {
    return undefined;
  }
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) {
    return undefined;
  }
  return state === 'CREATED' ? Object.freeze({ paymentId: id, version }) : undefined;
}

export type CommandResult =
  /** createPayment's 201 (the payment to authorize) or authorizePayment's 202 (recorded, not authorized). */
  | { readonly kind: 'accepted'; readonly data: unknown }
  /** 409 on a version or a payment created meanwhile: nothing written; the page re-reads. */
  | { readonly kind: 'conflict' }
  /** A recent sign-in is needed (ADR-0014) or the session ended: sign in, then send again. */
  | { readonly kind: 'step_up' }
  /** 403 and no earlier try is open: the server refused this person (the non-participant answer, no reason). */
  | { readonly kind: 'refused' }
  /** No payment can be taken now (no provider, no entry, no price or no payee): a person can help. */
  | { readonly kind: 'not_available'; readonly about?: 'company' }
  /** The device was offline before the send and no earlier try is open: nothing was sent. */
  | { readonly kind: 'offline' }
  /**
   * Sent, but not settled: the answer was lost (a network error after the send, a timeout) or was a
   * failure this app cannot read as a decision. The request may have reached Fixora, so the page
   * reads Fixora again and never says that nothing was sent; the person's own resend reuses the key.
   */
  | { readonly kind: 'unsettled'; readonly state: ViewState; readonly reference?: string };

/** The server's refusals that mean "payment cannot be taken in this app now" (D-10). */
const NOT_AVAILABLE: ReadonlySet<string> = new Set([
  'COMMERCE_PROVIDER_NOT_CONFIGURED',
  'COMMERCE_PAYMENT_METHOD_NOT_READY',
  'COMMERCE_APPROVED_PRICE_UNAVAILABLE',
  'COMMERCE_PARTIES_UNAVAILABLE',
  'COMMERCE_PRECONDITION_NOT_MET',
]);

export function settleCommand(outcome: CommandOutcome<unknown>): CommandResult {
  if (outcome.ok) return { kind: 'accepted', data: outcome.data };
  const code = outcome.failure.kind === 'api' ? outcome.failure.code : undefined;
  // G-COM-002-7: the company cannot be paid yet; Fixora told a person before it answered
  if (code === 'COMMERCE_PAYEE_NOT_READY') return { kind: 'not_available', about: 'company' };
  if (code !== undefined && NOT_AVAILABLE.has(code)) return { kind: 'not_available' };
  switch (outcome.state) {
    case 'session_expired':
      return { kind: 'step_up' };
    case 'conflict':
      return { kind: 'conflict' };
    case 'forbidden':
      // a refusal of a later try says nothing of an earlier one without an answer
      if (!mayBeCarriedOut(outcome)) return { kind: 'refused' };
      break;
    default:
      break;
  }
  // `offline` here is a network error AFTER the send (the pre-check is `attempt*`'s): unsettled
  return { kind: 'unsettled', state: outcome.state, reference: outcome.failure.correlationId };
}

export interface CommandDeps {
  readonly api: Pick<ApiClient, 'call'>;
  /** Whether the device believes it is online (`navigator.onLine`). */
  readonly online: () => boolean;
  /** The step's last press that was sent, if any (`useCommandBook`). */
  readonly last: (
    step: string,
  ) => { readonly payload: string; readonly outcome: CommandOutcome<unknown> } | undefined;
  /**
   * The command book's runner (one intent per step and payload, kept across failed attempts). After a version
   * conflict it answers only once the page was read again.
   */
  readonly run: (
    step: string,
    payload: string,
    send: (intent: Intent) => Promise<ApiResult<unknown>>,
  ) => Promise<CommandOutcome<unknown>>;
}

/**
 * A press while the device is offline sends nothing. While an earlier try about the same thing has no
 * answer, that is not all there is to say: the page keeps saying that it could not confirm.
 */
function pressedOffline(deps: CommandDeps, step: string, about: string): CommandResult {
  const last = deps.last(step);
  return last?.payload.startsWith(about) === true &&
    !last.outcome.ok &&
    mayBeCarriedOut(last.outcome)
    ? { kind: 'unsettled', state: 'offline', reference: last.outcome.failure.correlationId }
    : { kind: 'offline' };
}
/** Any try for this version of the payment, whatever the card or the approved scope. */
const atVersion = (target: Target): string => `${String(target.version)}:`;

/** Creates the payment (no payment yet, or after a failed one). Nothing is sent while offline. */
export async function attemptCreate(
  deps: CommandDeps,
  workOrderId: string,
  after: string | null,
): Promise<CommandResult> {
  if (!deps.online()) return pressedOffline(deps, createStep(workOrderId), createPayload(after));
  const outcome = await deps.run(createStep(workOrderId), createPayload(after), (intent) =>
    sendCreate(deps.api, workOrderId, intent),
  );
  return settleCommand(outcome);
}

/** Sends the authorization with the provider's reference. Nothing is sent while offline. */
export async function attemptAuthorize(
  deps: CommandDeps,
  target: Target,
  seen: SeenScope,
  reference: string,
): Promise<CommandResult> {
  if (!deps.online()) return pressedOffline(deps, authorizeStep(target), atVersion(target));
  const outcome = await deps.run(
    authorizeStep(target),
    authorizePayload(target, seen, reference),
    (intent) => sendAuthorize(deps.api, target, seen, reference, intent),
  );
  return settleCommand(outcome);
}

/** One raise per payment, version and approved scope (H-5). */
export const raiseStep = (target: Target): string => `payment-raise:${target.paymentId}`;
/**
 * The key of a raise is derived, not random: a repeated click and a click after a reload are the same
 * request until Fixora records one, which moves the payment's version, or another price is approved. A key is
 * a uuid here: the payment's id with the version and the end of the scope version's id added to its last 12
 * digits. Fixora scopes keys to the signed-in person and the operation, so another person's key with the same
 * text is another key.
 */
export function raiseKey({ paymentId, version }: Target, seen: SeenScope): string {
  const tail =
    (Number.parseInt(paymentId.slice(-12), 16) + Number.parseInt(seen.slice(-12), 16) + version) %
    2 ** 48;
  return `${paymentId.slice(0, -12)}${tail.toString(16).padStart(12, '0')}`.toLowerCase();
}

/** The command book's payload of a raise: another scope or another card is another request (G-HO-013-H5-1). */
export const raisePayload = (target: Target, seen: SeenScope, reference?: string): string =>
  reference === undefined
    ? `${String(target.version)}:${seen}`
    : authorizePayload(target, seen, reference);

export function sendRaise(
  api: Pick<ApiClient, 'call'>,
  target: Target,
  seen: SeenScope,
  intent: Intent,
  /** The provider's opaque reference of another card, entered on its own page; absent: the same card. */
  reference?: string,
): Promise<ApiResult<unknown>> {
  return api.call('adjustAuthorizationV2', {
    params: { paymentId: target.paymentId },
    // no amount is sent: Fixora holds the price the person approved
    body:
      reference === undefined
        ? { expected_version: target.version, scope_version_id: seen }
        : authorizeBody(target, seen, reference),
    // with another card the reference is part of the request, so it has the key of its own intent
    idempotencyKey: reference === undefined ? raiseKey(target, seen) : intent.idempotencyKey,
    correlationId: intent.correlationId,
  });
}

/** Refusals of a raise that mean the offer is out of date: nothing was asked, and the page re-reads. */
const RAISE_CHANGED: ReadonlySet<string> = new Set([
  'COMMERCE_PRECONDITION_NOT_MET',
  'COMMERCE_AMOUNT_NOT_ALLOWED',
  'COMMERCE_APPROVED_PRICE_UNAVAILABLE',
]);

/** Asks for a hold of the approved price: a raise or a new hold. Nothing is sent while offline. */
export async function attemptRaise(
  deps: CommandDeps & { readonly reread: () => Promise<void> },
  target: Target,
  seen: SeenScope,
  reference?: string,
): Promise<CommandResult> {
  if (!deps.online()) return pressedOffline(deps, raiseStep(target), atVersion(target));
  const outcome = await deps.run(
    raiseStep(target),
    raisePayload(target, seen, reference),
    (intent) => sendRaise(deps.api, target, seen, intent, reference),
  );
  if (!outcome.ok && outcome.failure.kind === 'api') {
    const { code, correlationId } = outcome.failure;
    if (RAISE_CHANGED.has(code)) {
      // as after a version conflict: a new try is offered only together with the new read
      if (outcome.state !== 'conflict') await deps.reread();
      return { kind: 'conflict' };
    }
    // the same request is still running, from another tab or before a reload
    if (code === 'IDEMPOTENCY_REQUEST_IN_PROGRESS') {
      return { kind: 'unsettled', state: outcome.state, reference: correlationId };
    }
  }
  return settleCommand(outcome);
}

/** One card-entry request per payment and version; every request makes a new entry (no key is sent). */
export const entryStep = (target: Target): string => `payment-entry:${target.paymentId}`;

export function sendEntry(
  api: Pick<ApiClient, 'call'>,
  target: Target,
  intent: Intent,
): Promise<ApiResult<unknown>> {
  return api.call('preparePaymentEntry', {
    params: { paymentId: target.paymentId },
    body: {},
    correlationId: intent.correlationId,
  });
}

export type EntryRequestResult =
  /** The server's answer (`PaymentEntryResponse`), still to be read by `readEntryAnswer`. */
  | { readonly kind: 'answered'; readonly data: unknown }
  /** No provider is composed in this deployment: development falls back to its fixture (P2-2). */
  | { readonly kind: 'not_configured' }
  | { readonly kind: 'step_up' }
  | { readonly kind: 'conflict' }
  | { readonly kind: 'refused' }
  | { readonly kind: 'not_available'; readonly about?: 'company' }
  | { readonly kind: 'offline' }
  /** The card provider could not be reached, or the answer was lost: nothing was authorized. */
  | { readonly kind: 'try_again'; readonly reference?: string };

/**
 * Asks the server for the provider's card entry of a payment (FIX-HO-013 Part 2, P2-2). It moves no
 * money and authorizes nothing, so a lost answer is simply "try again". Nothing is sent offline.
 */
export async function attemptEntry(deps: CommandDeps, target: Target): Promise<EntryRequestResult> {
  if (!deps.online()) return { kind: 'offline' };
  const outcome = await deps.run(entryStep(target), String(target.version), (intent) =>
    sendEntry(deps.api, target, intent),
  );
  if (outcome.ok) return { kind: 'answered', data: outcome.data };
  const code = outcome.failure.kind === 'api' ? outcome.failure.code : undefined;
  if (code === 'COMMERCE_PROVIDER_NOT_CONFIGURED') return { kind: 'not_configured' };
  if (code === 'COMMERCE_PAYMENT_ENTRY_UNAVAILABLE') {
    return { kind: 'try_again', reference: outcome.failure.correlationId };
  }
  if (code === 'COMMERCE_PAYMENT_ENTRY_HELD') return { kind: 'not_available' };
  // another card for a new hold: what this page offered is out of date (G-HO-013-H5-1)
  if (code === 'COMMERCE_PRECONDITION_NOT_MET' || code === 'COMMERCE_AMOUNT_NOT_ALLOWED') {
    return { kind: 'conflict' };
  }
  const settled = settleCommand(outcome);
  if (settled.kind === 'unsettled') {
    return settled.reference === undefined
      ? { kind: 'try_again' }
      : { kind: 'try_again', reference: settled.reference };
  }
  if (settled.kind === 'accepted') return { kind: 'answered', data: settled.data };
  return settled;
}

/**
 * A send whose answer was lost or unreadable (review round 2026-12-01, MAJOR-1, MINOR-3): it may have
 * reached Fixora. The page reads Fixora again (and every 5 s while it still shows the same thing),
 * and an authorization's entered reference stays in memory so the person's own resend is the same
 * payload, hence the same `Idempotency-Key`, never a second card entry.
 */
export type Unsettled =
  | { readonly step: 'create'; readonly after: string | null }
  | { readonly step: 'authorize'; readonly target: Target; readonly reference: string }
  /** `reference`: the other card that was entered for it. */
  | { readonly step: 'raise'; readonly target: Target; readonly reference?: string };

/** Whether the server's read still shows what it showed before the unsettled send. */
export function stillUnsettled(data: ServicePayment, unsettled: Unsettled): boolean {
  if (data.kind !== 'payment') return false;
  const payment = data.payment;
  if (unsettled.step === 'create') return payment === null || payment.id === unsettled.after;
  return (
    payment !== null &&
    payment.id === unsettled.target.paymentId &&
    payment.version === unsettled.target.version &&
    payment.state === (unsettled.step === 'raise' ? 'AUTHORIZED' : 'CREATED')
  );
}

/** What the page says after a command (presentation; placeholder wording, OD-W6-12). */
export const COMMAND_WORDS = Object.freeze({
  sent: 'Fixora recorded your authorization and asked the card provider. Nothing is confirmed until the card provider answers; this page shows its answer once Fixora has it.',
  conflict:
    'Nothing was sent. The payment or its price changed in the meantime. Check what this page shows now, then try again.',
  rereading: 'The payment or its price changed in the meantime. Reading it again.',
  refused: 'You do not have access to pay for this work. Nothing was sent.',
  notAvailable:
    'Payment cannot be taken in this app now. Nothing was charged. Fixora support can help.',
  /** G-COM-002-7; this wording waits for approval (OD-W6-12). */
  companyNotReady:
    'Fixora cannot take the payment for this work yet. Nothing was charged, and the work itself is not affected. The reason is not your card. A person at Fixora has been told. Please try again later.',
  offline:
    'This needs a connection, and nothing was sent. Connect, then try again; it is never authorized twice.',
  unsettledAuthorize:
    'Fixora could not confirm whether your authorization arrived. Do not enter your card again until this page updates: it is reading what Fixora holds now. If it still shows no authorization, send the same authorization again; it is never authorized twice.',
  unsettledCreate:
    'Fixora could not confirm whether the payment was set up. This page is reading what Fixora holds now; check it, then try again.',
  resendKept: 'Send the authorization again',
  cancelled: 'Card entry was closed. Nothing was sent.',
  entryUnavailable:
    'Card entry is not available in this app now, so nothing can be authorized here. Nothing was charged.',
  entryTryAgain:
    'Fixora could not open card entry just now. Nothing was authorized or charged. Try again in a moment.',
  entryStepUp:
    'For your security, entering a card needs a sign-in from the last 15 minutes. Sign in again, then open card entry once more.',
  entryReopen: 'Open card entry',
  keptOfflineHeading: 'Connect to continue',
  keptOffline:
    'This needs a connection, and nothing was sent. Connect, then send the authorization. You do not need to enter your card again; it is never authorized twice.',
  stepUpHeading: 'Sign in again to continue',
  stepUp:
    'For your security, authorizing a payment needs a sign-in from the last 15 minutes. Sign in again, then send the authorization once more. You do not need to enter your card again.',
  resend: 'Send the authorization',
  keptPriceChanged:
    'The price has changed since you entered your card. Check the new price on this page before you send.',
  raiseSent:
    'Fixora asked the card provider to hold the total. This page shows its answer once Fixora has it.',
  raiseOffline: 'This needs a connection, and nothing was sent. Connect, then try again.',
  raiseUnsettled:
    'Fixora could not confirm whether your request arrived. This page is reading what Fixora holds now. If it still offers to hold the total, ask again; the same request is never sent twice.',
  raiseStepUp:
    'For your security, this needs a sign-in from the last 15 minutes. Sign in again, then ask once more.',
  raiseResend: 'Ask for the hold',
});
