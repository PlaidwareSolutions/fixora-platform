import type {
  AcceptJobOfferResponse,
  ApiClient,
  ApiResult,
  CommandOutcome,
  Intent,
  RunCommandOptions,
  TechnicianAssignmentResponse,
  TechnicianOfferCommandResponse,
  TechnicianOfferResponse,
} from '@fixora/api-client';

import { type SendSession, runBound } from './owner';
import { type OfferView, toView } from './offers';
import type { PendingIntent } from './pending-intents';

/**
 * Accepting and declining an offer (FIX-TECH-003). Everything here is the server's answer, mapped:
 * no eligibility, expiry or winner is decided on the device. Operations used: the two writes, the
 * offer read for reconciliation and the assignment read (FIX-TECH-003 plan section 1.2).
 */
export const OFFER_ACTION_OPERATIONS = Object.freeze([
  'acceptJobOffer',
  'declineJobOffer',
  'getAssignment',
] as const);

type Caller = Pick<ApiClient, 'call'>;

/**
 * The offer as the detail screen holds it: the TECH-002 allowlist plus the request id, which is kept
 * for exactly one call (`getAssignment`) and never rendered (OD-W4-09 fails closed).
 */
export interface DetailOffer extends OfferView {
  readonly requestId: string;
}

export function toDetail(offer: TechnicianOfferResponse): DetailOffer {
  return Object.freeze({ ...toView(offer), requestId: offer.service_request_id });
}

/** What the server reveals of an assignment to its technician; nothing else is copied. */
export interface AssignmentView {
  readonly assignedAt: string;
  readonly tradeCode: string;
  readonly postalCode: string | null;
  readonly windows: readonly { readonly startsAt: string; readonly endsAt: string }[];
}

export function toAssignmentView(assignment: TechnicianAssignmentResponse): AssignmentView {
  return Object.freeze({
    assignedAt: assignment.assigned_at,
    tradeCode: assignment.trade_code,
    postalCode: assignment.postal_code,
    windows: Object.freeze(
      assignment.availability_windows.map((w) =>
        Object.freeze({ startsAt: w.starts_at, endsAt: w.ends_at }),
      ),
    ),
  });
}

/** The request body of both commands: the contract defines no input beyond the path (D2: no reason). */
export function commandBody(): Readonly<Record<string, never>> {
  return Object.freeze({});
}

export async function loadOffer(
  api: Caller,
  offerId: string,
  correlationId: string,
): Promise<ApiResult<DetailOffer>> {
  const answer = await api.call('getJobOffer', { params: { offerId }, correlationId });
  return answer.ok ? { ...answer, data: toDetail(answer.data) } : answer;
}

export async function loadAssignment(
  api: Caller,
  requestId: string,
  correlationId: string,
): Promise<ApiResult<AssignmentView>> {
  const answer = await api.call('getAssignment', { params: { requestId }, correlationId });
  return answer.ok ? { ...answer, data: toAssignmentView(answer.data) } : answer;
}

type Renewal = SendSession;

/** The send of one intent through the shared runner: transient failures retry with the SAME key. */
export function sendAccept(
  api: Caller,
  session: Renewal,
  offerId: string,
  intent: Intent,
  options: RunCommandOptions = {},
): Promise<CommandOutcome<AcceptJobOfferResponse>> {
  return runBound<AcceptJobOfferResponse>(
    session,
    (next) =>
      api.call('acceptJobOffer', {
        params: { offerId },
        body: commandBody(),
        idempotencyKey: next.idempotencyKey,
        correlationId: next.correlationId,
      }),
    { ...options, intent },
  );
}

export function sendDecline(
  api: Caller,
  session: Renewal,
  offerId: string,
  intent: Intent,
  options: RunCommandOptions = {},
): Promise<CommandOutcome<TechnicianOfferCommandResponse>> {
  return runBound<TechnicianOfferCommandResponse>(
    session,
    (next) =>
      api.call('declineJobOffer', {
        params: { offerId },
        body: commandBody(),
        idempotencyKey: next.idempotencyKey,
        correlationId: next.correlationId,
      }),
    { ...options, intent },
  );
}

/** What the screen shows once the server has answered (or could not be reached). */
export type Settled =
  | { readonly kind: 'accepted'; readonly assignment: AssignmentView }
  | { readonly kind: 'declined' }
  /** The server said another offer of this job was already accepted (the one code that proves a lost race). */
  | { readonly kind: 'lost' }
  /** The offer reads WITHDRAWN: the server does not say why, so no winner is claimed. */
  | { readonly kind: 'withdrawn' }
  | { readonly kind: 'expired' }
  /** The offer is no longer open for another reason; the server's own state word. */
  | { readonly kind: 'closed'; readonly state: string }
  /** The server refused: the person's eligibility, or the job's own booking (`not_bookable`); nothing was accepted. */
  | {
      readonly kind: 'refused';
      readonly reference: string;
      readonly cause: 'not_eligible' | 'unconfirmed' | 'not_bookable';
    }
  | { readonly kind: 'forbidden' }
  /** A conflict on an offer that is still open: nothing changed, the person may try again. */
  | { readonly kind: 'conflict' }
  /** No answer, or none this app can read (outage, timeout, offline, expired session, malformed): NOT final, the key is kept. */
  | { readonly kind: 'unconfirmed' }
  /** The offer has to be read again before anything is said (a generic conflict). */
  | { readonly kind: 'reread' }
  | { readonly kind: 'failed'; readonly state: string; readonly reference: string };

const ELIGIBILITY_REFUSALS: ReadonlySet<string> = new Set([
  'FULFILLMENT_NOT_ELIGIBLE',
  'FULFILLMENT_ELIGIBILITY_STALE',
  'FULFILLMENT_ELIGIBILITY_UNDETERMINED',
]);

const NO_ANSWER: ReadonlySet<string> = new Set([
  'timeout',
  'offline',
  'unavailable',
  'in_progress',
  'rate_limited',
  'session_expired',
  // an outcome this app cannot read (malformed 2xx, ambiguous 5xx, abort) is UNKNOWN: the key stays
  'unexpected',
  'aborted',
]);

/** The server state word of an offer that is not open, as the screen's settled state. */
export function settleState(state: string): Settled {
  switch (state) {
    case 'EXPIRED':
      return { kind: 'expired' };
    case 'WITHDRAWN':
      return { kind: 'withdrawn' };
    case 'OFFERED':
      return { kind: 'conflict' };
    default:
      return { kind: 'closed', state };
  }
}

/**
 * An offer the server reads as ACCEPTED, as the screen's settled state: the assignment as the server
 * reveals it, or the plain state when it cannot be read. One path for the load and the 409 re-read.
 */
export async function settleAcceptedRead(
  api: Caller,
  offer: DetailOffer,
  correlationId: string,
): Promise<Settled> {
  const assignment = await loadAssignment(api, offer.requestId, correlationId);
  return assignment.ok
    ? { kind: 'accepted', assignment: assignment.data }
    : { kind: 'closed', state: 'ACCEPTED' };
}

/** One command outcome as a settled state; codes only, never the server's message text. */
export function settleAccept(outcome: CommandOutcome<AcceptJobOfferResponse>): Settled {
  if (!outcome.ok) return settleFailure(outcome);
  try {
    if (outcome.data.offer.state === 'ACCEPTED')
      return { kind: 'accepted', assignment: toAssignmentView(outcome.data.assignment) };
  } catch {
    // a 2xx without the offer or the assignment proves nothing
  }
  return { kind: 'unconfirmed' };
}

export function settleDecline(outcome: CommandOutcome<TechnicianOfferCommandResponse>): Settled {
  if (!outcome.ok) return settleFailure(outcome);
  // a 2xx that does not say so proves nothing
  const data = outcome.data as { readonly offer?: { readonly state?: unknown } } | null;
  return data?.offer?.state === 'DECLINED' ? { kind: 'declined' } : { kind: 'unconfirmed' };
}

function settleFailure(outcome: Extract<CommandOutcome<unknown>, { ok: false }>): Settled {
  const { failure, state } = outcome;
  const code = failure.kind === 'api' ? failure.code : '';
  if (code === 'FULFILLMENT_OFFER_EXPIRED') return { kind: 'expired' };
  if (code === 'FULFILLMENT_OFFER_ALREADY_ACCEPTED') return { kind: 'lost' };
  // the booking of the job could not be confirmed: not a check on the person. When the policy cannot
  // be read (`FULFILLMENT_POLICY_UNAVAILABLE`, a 503) nothing is decided: "not confirmed", key kept
  if (code === 'FULFILLMENT_BOOKING_POLICY_UNAVAILABLE') {
    return { kind: 'refused', reference: failure.correlationId, cause: 'not_bookable' };
  }
  if (ELIGIBILITY_REFUSALS.has(code)) {
    return {
      kind: 'refused',
      reference: failure.correlationId,
      // undetermined or stale is a check that could not be completed, not a check that failed
      cause: code === 'FULFILLMENT_NOT_ELIGIBLE' ? 'not_eligible' : 'unconfirmed',
    };
  }
  if (state === 'forbidden') return { kind: 'forbidden' };
  if (state === 'conflict' || code === 'FULFILLMENT_INVALID_STATE_TRANSITION') {
    return { kind: 'reread' };
  }
  if (NO_ANSWER.has(state)) return { kind: 'unconfirmed' };
  return { kind: 'failed', state, reference: failure.correlationId };
}

/** Whether the intent is finished: "no answer" and an unreadable answer keep the key for another try. */
export function resolvesIntent(settled: Settled): boolean {
  return settled.kind !== 'unconfirmed';
}

/**
 * What a stored offer response (its key, written before an earlier send) means against the offer as
 * the server states it now. FIX-TECH-016 Part 2 review MAJOR-1: no offer response is ever sent
 * without the person's tap, so neither step below sends on load.
 */
export type StoredStep =
  /** No stored response: show the offer as the server holds it. */
  | { readonly kind: 'none' }
  /** The offer is still open: the stored response is "not confirmed"; only a tap may send it. */
  | { readonly kind: 'unconfirmed' }
  /** This technician's offer is ACCEPTED and an accept was stored: confirmed by the read, nothing sent. */
  | { readonly kind: 'confirm_accepted' }
  /** The offer is DECLINED and a decline was stored: confirmed, nothing sent. */
  | { readonly kind: 'confirm_declined' }
  /** The stored response no longer applies (the offer changed or is gone): drop it, show the server state. */
  | { readonly kind: 'clear' };

function settledStep(
  intent: Pick<PendingIntent, 'action'>,
  offerState: string,
): StoredStep | undefined {
  if (intent.action === 'accept' && offerState === 'ACCEPTED') return { kind: 'confirm_accepted' };
  if (intent.action === 'decline' && offerState === 'DECLINED') return { kind: 'confirm_declined' };
  return offerState === 'OFFERED' ? undefined : { kind: 'clear' };
}

/** On opening the offer: never a send (there is no send variant). */
export function onLoadStep(
  intent: Pick<PendingIntent, 'action'> | undefined,
  offerState: string,
): StoredStep {
  if (intent === undefined) return { kind: 'none' };
  return settledStep(intent, offerState) ?? { kind: 'unconfirmed' };
}

export type CheckStep =
  | Exclude<StoredStep, { readonly kind: 'none' } | { readonly kind: 'unconfirmed' }>
  /** The person tapped "Check with Fixora" and the server, read just now, still offers it: send the SAME key. */
  | { readonly kind: 'send' };

/** On the person's "Check with Fixora", after reading the offer again. */
export function onCheckStep(intent: Pick<PendingIntent, 'action'>, offerState: string): CheckStep {
  const settled = settledStep(intent, offerState);
  if (settled === undefined) return { kind: 'send' };
  return settled as CheckStep;
}
