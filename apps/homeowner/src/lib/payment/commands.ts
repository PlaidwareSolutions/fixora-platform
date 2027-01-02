import {
  type ApiClient,
  type ApiFailure,
  type ApiResult,
  type CommandOutcome,
  type Intent,
  isOutcomeUnknown,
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
  /**
   * A recent sign-in is needed (ADR-0014) or the session ended: sign in, then send again. `open`: a try
   * about the same thing still has no answer, so it may have reached Fixora.
   */
  | { readonly kind: 'step_up'; readonly open?: OpenTry }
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

/** A try without an answer, by the reference of its last call. */
export interface OpenTry {
  readonly reference: string;
}

/**
 * The tries of one open page that have no answer, by what they are about (the payment and its version)
 * and by their key. Another card or another approved price is another request with another key: its
 * answer says nothing of the one before, so only an answer under the same key ends a try.
 */
export interface OpenTries {
  of(about: string): OpenTry | undefined;
  /** Takes in the answer of one call. */
  note(about: string, intent: Intent, result: ApiResult<unknown>): void;
}

export function createOpenTries(): OpenTries {
  const open = new Map<string, Map<string, OpenTry>>();
  return Object.freeze<OpenTries>({
    of: (about) => [...(open.get(about)?.values() ?? [])].at(-1),
    note(about, { idempotencyKey: key }, result) {
      const tries = open.get(about) ?? new Map<string, OpenTry>();
      open.set(about, tries);
      if (!result.ok && saysNothing(result.failure)) return;
      if (!result.ok && isOutcomeUnknown(result.failure))
        tries.set(key, { reference: result.failure.correlationId });
      // answered, or refused for itself: with this key nothing else was carried out
      else tries.delete(key);
    },
  });
}

/**
 * Answered before the server looked at the request, never sent, or "no provider is configured": that call
 * carried nothing out, and it says nothing of an earlier one.
 */
const saysNothing = (failure: ApiFailure): boolean =>
  failure.kind === 'api'
    ? [401, 403, 429].includes(failure.status) ||
      failure.code === 'COMMERCE_PROVIDER_NOT_CONFIGURED'
    : failure.kind === 'aborted' && failure.notSent === true;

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
      return { kind: 'refused' };
    default:
      // `offline` here is a network error AFTER the send (the pre-check is `attempt*`'s): unsettled
      return { kind: 'unsettled', state: outcome.state, reference: outcome.failure.correlationId };
  }
}

async function noted(
  tries: OpenTries,
  about: string,
  intent: Intent,
  sent: Promise<ApiResult<unknown>>,
): Promise<ApiResult<unknown>> {
  const result = await sent;
  tries.note(about, intent, result);
  return result;
}

/** What an answer means while a try about the same thing is open: never "nothing was sent". */
function besideOpen(result: CommandResult, open: OpenTry | undefined): CommandResult {
  if (open === undefined) return result;
  switch (result.kind) {
    case 'refused':
      return { kind: 'unsettled', state: 'forbidden', ...open };
    case 'conflict':
      return { kind: 'unsettled', state: 'conflict', ...open };
    case 'offline':
      return { kind: 'unsettled', state: 'offline', ...open };
    case 'not_available':
      // it says that nothing was charged, and that is not known of the open one
      return { kind: 'unsettled', state: 'unavailable', ...open };
    case 'step_up':
      return { kind: 'step_up', open };
    default:
      return result;
  }
}

export interface CommandDeps {
  readonly api: Pick<ApiClient, 'call'>;
  /** Whether the device believes it is online (`navigator.onLine`). */
  readonly online: () => boolean;
  /** The tries without an answer of the page that is open. */
  readonly tries: OpenTries;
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

/** Any try for this version of the payment, whatever the card or the approved scope. */
const aboutVersion = (step: string, target: Target): string => `${step}:${String(target.version)}`;

/** Creates the payment (no payment yet, or after a failed one). Nothing is sent while offline. */
export async function attemptCreate(
  deps: CommandDeps,
  workOrderId: string,
  after: string | null,
): Promise<CommandResult> {
  const about = `${createStep(workOrderId)}:${createPayload(after)}`;
  if (!deps.online()) return besideOpen({ kind: 'offline' }, deps.tries.of(about));
  const outcome = await deps.run(createStep(workOrderId), createPayload(after), (intent) =>
    noted(deps.tries, about, intent, sendCreate(deps.api, workOrderId, intent)),
  );
  return besideOpen(settleCommand(outcome), deps.tries.of(about));
}

/** Sends the authorization with the provider's reference. Nothing is sent while offline. */
export async function attemptAuthorize(
  deps: CommandDeps,
  target: Target,
  seen: SeenScope,
  reference: string,
): Promise<CommandResult> {
  const about = aboutVersion(authorizeStep(target), target);
  if (!deps.online()) return besideOpen({ kind: 'offline' }, deps.tries.of(about));
  const outcome = await deps.run(
    authorizeStep(target),
    authorizePayload(target, seen, reference),
    (intent) =>
      noted(deps.tries, about, intent, sendAuthorize(deps.api, target, seen, reference, intent)),
  );
  return besideOpen(settleCommand(outcome), deps.tries.of(about));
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
  const about = aboutVersion(raiseStep(target), target);
  if (!deps.online()) return besideOpen({ kind: 'offline' }, deps.tries.of(about));
  const outcome = await deps.run(
    raiseStep(target),
    raisePayload(target, seen, reference),
    (intent) =>
      noted(deps.tries, about, intent, sendRaise(deps.api, target, seen, intent, reference)),
  );
  if (!outcome.ok && outcome.failure.kind === 'api') {
    const { code, correlationId } = outcome.failure;
    if (RAISE_CHANGED.has(code)) {
      // as after a version conflict: a new try is offered only together with the new read
      if (outcome.state !== 'conflict') await deps.reread();
      return besideOpen({ kind: 'conflict' }, deps.tries.of(about));
    }
    // the same request is still running, from another tab or before a reload
    if (code === 'IDEMPOTENCY_REQUEST_IN_PROGRESS') {
      return { kind: 'unsettled', state: outcome.state, reference: correlationId };
    }
  }
  return besideOpen(settleCommand(outcome), deps.tries.of(about));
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
  | {
      readonly step: 'authorize';
      readonly target: Target;
      readonly reference: string;
      /** The approved scope whose price the person saw when the card was entered. */
      readonly seen: SeenScope;
    }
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

/** What was pressed for: a payment at its version, or a new one in place of `after`. */
export type Pressed = Target | { readonly after: string | null };

/**
 * Whether the read shows more than the page did at the press. "Nothing was charged" is said of the moment of
 * the press only, so it goes then: the status alone speaks.
 */
export function hasMoved(data: ServicePayment, pressed: Pressed): boolean {
  // pressed on a page of a payment: of another kind is the work that ended, with what was charged for it
  if (data.kind !== 'payment') return true;
  if (data.payment === null) return false;
  const { id, version, state } = data.payment;
  if ('after' in pressed) return id !== pressed.after;
  // an older payment is still shown until the new one is read
  if (id !== pressed.paymentId) return state !== 'CREATED' && state !== 'AUTH_FAILED';
  return version !== pressed.version;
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
  /** For a raise of the hold: an earlier payment of the same work can have been charged. */
  raiseNotAvailable:
    'Payment cannot be taken in this app now. This request charged nothing. Fixora support can help.',
  raiseEntryUnavailable:
    'Card entry is not available in this app now, so nothing can be authorized here. This request charged nothing.',
  raiseCompanyNotReady:
    'Fixora cannot take the payment for this work yet. This request charged nothing, and the work itself is not affected. The reason is not your card. A person at Fixora has been told. Please try again later.',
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
