import type { ApiClient, ApiResult, CommandOutcome, Intent } from '@fixora/api-client';

import type { ViewState } from '../../components/state-view';

/**
 * The payer's two commands (FIX-HO-013 D-5, D-8, D-9, D-10): the ONE module that sends
 * `createPayment` and `authorizePayment`. Each goes through the command book (one `Idempotency-Key`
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

/** One create per work order and per failed payment it follows (a new payment after a decline). */
export const createStep = (workOrderId: string): string => `payment-create:${workOrderId}`;
export const createPayload = (after: string | null): string => `after:${after ?? 'none'}`;
/** One authorization per payment, version and entered method. */
export const authorizeStep = (target: Target): string => `payment-authorize:${target.paymentId}`;
export const authorizePayload = (target: Target, reference: string): string =>
  `${String(target.version)}:${reference}`;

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

/** The body of `AuthorizePaymentRequest`: the version read and the provider's opaque reference. */
export function authorizeBody(
  target: Target,
  reference: string,
): { readonly expected_version: number; readonly payment_method_reference: string } {
  return Object.freeze({ expected_version: target.version, payment_method_reference: reference });
}

export function sendAuthorize(
  api: Pick<ApiClient, 'call'>,
  target: Target,
  reference: string,
  intent: Intent,
): Promise<ApiResult<unknown>> {
  return api.call('authorizePayment', {
    params: { paymentId: target.paymentId },
    body: authorizeBody(target, reference),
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
  /** 403: the server refused this person (the non-participant answer, no reason). */
  | { readonly kind: 'refused' }
  /** No payment can be taken now (no provider, no entry, no price or no payee): a person can help. */
  | { readonly kind: 'not_available' }
  /** No connection: nothing was sent, or the answer was lost; never shown as done. */
  | { readonly kind: 'offline' }
  | { readonly kind: 'failed'; readonly state: ViewState; readonly reference?: string };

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
  if (code !== undefined && NOT_AVAILABLE.has(code)) return { kind: 'not_available' };
  switch (outcome.state) {
    case 'session_expired':
      return { kind: 'step_up' };
    case 'conflict':
      return { kind: 'conflict' };
    case 'forbidden':
      return { kind: 'refused' };
    case 'offline':
      return { kind: 'offline' };
    default:
      return { kind: 'failed', state: outcome.state, reference: outcome.failure.correlationId };
  }
}

export interface CommandDeps {
  readonly api: Pick<ApiClient, 'call'>;
  /** Whether the device believes it is online (`navigator.onLine`). */
  readonly online: () => boolean;
  /** The command book's runner (one intent per step and payload, kept across failed attempts). */
  readonly run: (
    step: string,
    payload: string,
    send: (intent: Intent) => Promise<ApiResult<unknown>>,
  ) => Promise<CommandOutcome<unknown>>;
}

/** Creates the payment (no payment yet, or after a failed one). Nothing is sent while offline. */
export async function attemptCreate(
  deps: CommandDeps,
  workOrderId: string,
  after: string | null,
): Promise<CommandResult> {
  if (!deps.online()) return { kind: 'offline' };
  const outcome = await deps.run(createStep(workOrderId), createPayload(after), (intent) =>
    sendCreate(deps.api, workOrderId, intent),
  );
  return settleCommand(outcome);
}

/** Sends the authorization with the provider's reference. Nothing is sent while offline. */
export async function attemptAuthorize(
  deps: CommandDeps,
  target: Target,
  reference: string,
): Promise<CommandResult> {
  if (!deps.online()) return { kind: 'offline' };
  const outcome = await deps.run(
    authorizeStep(target),
    authorizePayload(target, reference),
    (intent) => sendAuthorize(deps.api, target, reference, intent),
  );
  return settleCommand(outcome);
}

/** What the page says after a command (presentation; placeholder wording, OD-W6-12). */
export const COMMAND_WORDS = Object.freeze({
  sent: 'Fixora recorded your authorization and asked the card provider. Nothing is confirmed until the card provider answers; this page shows its answer once Fixora has it.',
  conflict:
    'Nothing was sent. The payment changed in the meantime, so this page now shows what Fixora holds. Check it, then try again.',
  refused: 'You do not have access to pay for this work. Nothing was sent.',
  notAvailable:
    'Payment cannot be taken in this app now. Nothing was charged. Fixora support can help.',
  offline:
    'This needs a connection, and nothing was sent. Connect, then try again; it is never authorized twice.',
  cancelled: 'Card entry was closed. Nothing was sent.',
  stepUpHeading: 'Sign in again to continue',
  stepUp:
    'For your security, authorizing a payment needs a sign-in from the last 15 minutes. Sign in again, then send the authorization once more. You do not need to enter your card again.',
  resend: 'Send the authorization',
});
