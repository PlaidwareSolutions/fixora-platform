import type {
  ApiClient,
  AppointmentCommandResponse,
  CommandOutcome,
  Intent,
  RunCommandOptions,
} from '@fixora/api-client';

import { type SendSession, runBound } from './owner';
import type { ActionIntent } from './action-intents';
import { type AppointmentView, toView } from './appointments';
import { PROGRESS_BODY } from './location-eta';
import { parseUtcInput } from './time';
import { windowRefusalOf } from './visit-time';

/**
 * Rescheduling and cancelling an appointment (FIX-TECH-004). Everything here is the server's answer,
 * mapped by stable code: no lead time, overlap or allowance is decided on the device, and a code
 * never gets a reason it does not prove. Operations used: the two writes below.
 */
export const APPOINTMENT_ACTION_OPERATIONS = Object.freeze([
  'rescheduleAppointmentAsTechnician',
  'cancelAppointmentAsTechnician',
  'markTechnicianEnRoute',
  'markTechnicianArrived',
] as const);

type Caller = Pick<ApiClient, 'call'>;
type Renewal = SendSession;

/**
 * The reasons offered to a technician: the subset of the server's provisional closed list (OD-W4-10)
 * that reads sensibly from the technician's side. The server may refuse any code.
 */
export const CANCEL_REASONS: Readonly<Record<string, string>> = Object.freeze({
  SCHEDULING_CONFLICT: 'I have a scheduling conflict',
  OTHER: 'Another reason',
});
export const CANCEL_REASON_CODES: readonly string[] = Object.freeze(Object.keys(CANCEL_REASONS));

export function reasonLabel(code: string): string {
  return Object.hasOwn(CANCEL_REASONS, code) ? (CANCEL_REASONS[code] ?? code) : code;
}

export type WindowProposal =
  | {
      readonly ok: true;
      readonly payload: { readonly starts_at: string; readonly ends_at: string };
    }
  | { readonly ok: false; readonly problem: 'start' | 'end' | 'order' };

/**
 * The typed window as the request body. Structural checks only: both entries are real minutes (read
 * as UTC) and the end is after the start. Length, lead time and overlap are the server's.
 */
export function proposeWindow(startText: string, endText: string): WindowProposal {
  const start = parseUtcInput(startText);
  if (start === undefined) return { ok: false, problem: 'start' };
  const end = parseUtcInput(endText);
  if (end === undefined) return { ok: false, problem: 'end' };
  if (Date.parse(end) <= Date.parse(start)) return { ok: false, problem: 'order' };
  return { ok: true, payload: { starts_at: start, ends_at: end } };
}

export function cancelPayload(reasonCode: string): { readonly reason_code: string } | undefined {
  return CANCEL_REASON_CODES.includes(reasonCode) ? { reason_code: reasonCode } : undefined;
}

/** The send of one stored intent: the stored payload goes out unchanged, with the stored key, on every retry. */
export function sendReschedule(
  api: Caller,
  session: Renewal,
  appointmentId: string,
  intent: ActionIntent,
  options: RunCommandOptions = {},
): Promise<CommandOutcome<AppointmentCommandResponse>> {
  const key: Intent = {
    idempotencyKey: intent.idempotencyKey,
    correlationId: intent.correlationId,
  };
  return runBound<AppointmentCommandResponse>(
    session,
    (next) =>
      api.call('rescheduleAppointmentAsTechnician', {
        params: { appointmentId },
        body: {
          starts_at: String(intent.payload.starts_at),
          ends_at: String(intent.payload.ends_at),
        },
        idempotencyKey: next.idempotencyKey,
        correlationId: next.correlationId,
      }),
    { ...options, intent: key },
  );
}

export function sendCancel(
  api: Caller,
  session: Renewal,
  appointmentId: string,
  intent: ActionIntent,
  options: RunCommandOptions = {},
): Promise<CommandOutcome<AppointmentCommandResponse>> {
  const key: Intent = {
    idempotencyKey: intent.idempotencyKey,
    correlationId: intent.correlationId,
  };
  return runBound<AppointmentCommandResponse>(
    session,
    (next) =>
      api.call('cancelAppointmentAsTechnician', {
        params: { appointmentId },
        body: { reason_code: String(intent.payload.reason_code) },
        idempotencyKey: next.idempotencyKey,
        correlationId: next.correlationId,
      }),
    { ...options, intent: key },
  );
}

/**
 * The en-route and arrival taps (FIX-TECH-005). The request body is empty by contract
 * (`DispatchCommandRequest`: "no input beyond the path"; no location, OD-W4-05; FIX-TECH-018
 * `PROGRESS_BODY`), so there is no
 * field to carry an offline tap's original time: a queued tap is sent as a fresh command and the
 * server's time is its own (hand-off H1). The stored key goes out unchanged on every retry.
 */
export function sendProgress(
  api: Caller,
  session: Renewal,
  appointmentId: string,
  intent: ActionIntent,
  options: RunCommandOptions = {},
): Promise<CommandOutcome<AppointmentCommandResponse>> {
  const key: Intent = {
    idempotencyKey: intent.idempotencyKey,
    correlationId: intent.correlationId,
  };
  return runBound<AppointmentCommandResponse>(
    session,
    (next) => {
      const input = {
        params: { appointmentId },
        body: PROGRESS_BODY,
        idempotencyKey: next.idempotencyKey,
        correlationId: next.correlationId,
      };
      return intent.action === 'arrived'
        ? api.call('markTechnicianArrived', input)
        : api.call('markTechnicianEnRoute', input);
    },
    { ...options, intent: key },
  );
}

/** What the screen shows once the server has answered (or could not be reached). */
export type Settled =
  | { readonly kind: 'rescheduled'; readonly appointment: AppointmentView }
  | { readonly kind: 'cancelled'; readonly appointment: AppointmentView }
  /** The visit is not at the time that was asked for: it was moved again since (`visit-now.ts`). */
  | { readonly kind: 'time_changed'; readonly appointment: AppointmentView }
  /** The visit was cancelled, closed or replaced since. */
  | { readonly kind: 'visit_changed'; readonly appointment: AppointmentView }
  /** The visit was replaced, and the job has none now. */
  | { readonly kind: 'no_visit' }
  /** The current visit could not be read, so nothing is said of it. */
  | { readonly kind: 'unread' }
  | { readonly kind: 'en_route'; readonly appointment: AppointmentView }
  | { readonly kind: 'arrived'; readonly appointment: AppointmentView }
  /** `FULFILLMENT_INVALID_STATE_TRANSITION`: the server does not allow this step in the state it holds; the state is re-read. */
  | { readonly kind: 'not_allowed'; readonly appointment?: AppointmentView | undefined }
  /** `FULFILLMENT_PRECONDITION_NOT_MET`: a condition the step depends on is not met; no condition is named. */
  | { readonly kind: 'precondition'; readonly appointment?: AppointmentView | undefined }
  /** `FULFILLMENT_RESCHEDULE_LIMIT`: the server's allowance is used up. */
  | { readonly kind: 'limit' }
  /** `FULFILLMENT_APPOINTMENT_OVERLAP`: the window overlaps another appointment of yours. */
  | { readonly kind: 'overlap' }
  /** `FULFILLMENT_APPOINTMENT_WINDOW_INVALID`: the server did not accept the window; `cause` is this app's name of the closed reason it sent, when it is one we know. */
  | { readonly kind: 'window_invalid'; readonly cause?: string }
  /** A refused request (validation); nothing was changed. */
  | { readonly kind: 'invalid' }
  | { readonly kind: 'forbidden' }
  /** The appointment is not in a state the server accepts this for (or a conflict): re-read, say nothing of why. */
  | { readonly kind: 'reread' }
  /** The re-read state of the appointment after a conflict. */
  | { readonly kind: 'changed'; readonly appointment: AppointmentView | undefined }
  /** No answer could be had (outage, timeout, offline, expired session): NOT final, the key is kept. */
  | { readonly kind: 'unconfirmed' }
  | { readonly kind: 'failed'; readonly state: string; readonly reference: string };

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

export function settleReschedule(outcome: CommandOutcome<AppointmentCommandResponse>): Settled {
  if (outcome.ok) return { kind: 'rescheduled', appointment: toView(outcome.data.appointment) };
  return settleFailure(outcome);
}

export function settleCancel(outcome: CommandOutcome<AppointmentCommandResponse>): Settled {
  if (outcome.ok) return { kind: 'cancelled', appointment: toView(outcome.data.appointment) };
  return settleFailure(outcome);
}

/** A refusal of a progress tap that is re-read to show the server's state, not guessed. */
export function isProgressRefusal(settled: Settled): boolean {
  return settled.kind === 'not_allowed' || settled.kind === 'precondition';
}

export function settleEnRoute(outcome: CommandOutcome<AppointmentCommandResponse>): Settled {
  if (outcome.ok) return { kind: 'en_route', appointment: toView(outcome.data.appointment) };
  return settleProgressFailure(outcome);
}

export function settleArrived(outcome: CommandOutcome<AppointmentCommandResponse>): Settled {
  if (outcome.ok) return { kind: 'arrived', appointment: toView(outcome.data.appointment) };
  return settleProgressFailure(outcome);
}

function settleProgressFailure(outcome: Extract<CommandOutcome<unknown>, { ok: false }>): Settled {
  const code = outcome.failure.kind === 'api' ? outcome.failure.code : '';
  if (code === 'FULFILLMENT_INVALID_STATE_TRANSITION') return { kind: 'not_allowed' };
  if (code === 'FULFILLMENT_PRECONDITION_NOT_MET') return { kind: 'precondition' };
  return settleFailure(outcome);
}

function settleFailure(outcome: Extract<CommandOutcome<unknown>, { ok: false }>): Settled {
  const { failure, state } = outcome;
  const code = failure.kind === 'api' ? failure.code : '';
  if (code === 'FULFILLMENT_RESCHEDULE_LIMIT') return { kind: 'limit' };
  if (code === 'FULFILLMENT_APPOINTMENT_OVERLAP') return { kind: 'overlap' };
  if (code === 'FULFILLMENT_APPOINTMENT_WINDOW_INVALID' && failure.kind === 'api') {
    const cause = windowRefusalOf(failure.details.reason);
    return { kind: 'window_invalid', ...(cause === 'window_invalid' ? {} : { cause }) };
  }
  if (state === 'forbidden') return { kind: 'forbidden' };
  if (state === 'conflict' || code === 'FULFILLMENT_INVALID_STATE_TRANSITION') {
    return { kind: 'reread' };
  }
  if (state === 'validation') return { kind: 'invalid' };
  if (NO_ANSWER.has(state)) return { kind: 'unconfirmed' };
  return { kind: 'failed', state, reference: failure.correlationId };
}

/** Whether the intent is finished: only a definitive answer resolves it; "no answer" and an unreadable answer keep the key for another try. */
export function resolvesIntent(settled: Settled): boolean {
  return settled.kind !== 'unconfirmed';
}
