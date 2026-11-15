import {
  type ApiClient,
  type AppointmentCommandResponse,
  type CommandOutcome,
  type Intent,
  type RunCommandOptions,
  classifyFailure,
  runCommand,
} from '@fixora/api-client';
import type { SessionController } from '@fixora/auth-client';
import type { ApiResult } from '@fixora/api-client';

import type { ActionIntent } from './action-intents';
import { type AppointmentView, toView } from './appointments';
import { parseUtcInput } from './time';

/**
 * Rescheduling and cancelling an appointment (FIX-TECH-004). Everything here is the server's answer,
 * mapped by stable code: no lead time, overlap or allowance is decided on the device, and a code
 * never gets a reason it does not prove. Operations used: the two writes below.
 */
export const APPOINTMENT_ACTION_OPERATIONS = Object.freeze([
  'rescheduleAppointmentAsTechnician',
  'cancelAppointmentAsTechnician',
] as const);

type Caller = Pick<ApiClient, 'call'>;
type Renewal = Pick<SessionController, 'withRenewal'>;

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

const sessionExpired = (answer: ApiResult<unknown>): boolean =>
  !answer.ok && classifyFailure(answer.failure) === 'session_expired';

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
  return runCommand<AppointmentCommandResponse>(
    (next) =>
      session.withRenewal(
        () =>
          api.call('rescheduleAppointmentAsTechnician', {
            params: { appointmentId },
            body: {
              starts_at: String(intent.payload.starts_at),
              ends_at: String(intent.payload.ends_at),
            },
            idempotencyKey: next.idempotencyKey,
            correlationId: next.correlationId,
          }),
        sessionExpired,
      ),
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
  return runCommand<AppointmentCommandResponse>(
    (next) =>
      session.withRenewal(
        () =>
          api.call('cancelAppointmentAsTechnician', {
            params: { appointmentId },
            body: { reason_code: String(intent.payload.reason_code) },
            idempotencyKey: next.idempotencyKey,
            correlationId: next.correlationId,
          }),
        sessionExpired,
      ),
    { ...options, intent: key },
  );
}

/** What the screen shows once the server has answered (or could not be reached). */
export type Settled =
  | { readonly kind: 'rescheduled'; readonly appointment: AppointmentView }
  | { readonly kind: 'cancelled'; readonly appointment: AppointmentView }
  /** `FULFILLMENT_RESCHEDULE_LIMIT`: the server's allowance is used up. */
  | { readonly kind: 'limit' }
  /** `FULFILLMENT_APPOINTMENT_OVERLAP`: the window overlaps another appointment of yours. */
  | { readonly kind: 'overlap' }
  /** `FULFILLMENT_APPOINTMENT_WINDOW_INVALID`: the server did not accept the window; no reason is claimed. */
  | { readonly kind: 'window_invalid' }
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

function settleFailure(outcome: Extract<CommandOutcome<unknown>, { ok: false }>): Settled {
  const { failure, state } = outcome;
  const code = failure.kind === 'api' ? failure.code : '';
  if (code === 'FULFILLMENT_RESCHEDULE_LIMIT') return { kind: 'limit' };
  if (code === 'FULFILLMENT_APPOINTMENT_OVERLAP') return { kind: 'overlap' };
  if (code === 'FULFILLMENT_APPOINTMENT_WINDOW_INVALID') return { kind: 'window_invalid' };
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
