import {
  type ApiClient,
  type ApiResult,
  type AppointmentCommandResponse,
  type CommandOutcome,
  type Intent,
  type RunCommandOptions,
  classifyFailure,
  runCommand,
} from '@fixora/api-client';
import type { SessionController } from '@fixora/auth-client';

import type { ActionIntent } from './action-intents';
import { type AppointmentView, toView } from './appointments';
import { loadAvailability } from './availability';
import { loadTechnicianContext } from './context';
import type { JobWindow } from './jobs';
import { parseUtcInput } from './time';

/**
 * "Set the visit time" (FIX-TECH-020 D-6 to D-9; OD-W4-04 A): the assigned technician places the
 * arrival window inside one of the homeowner's windows and inside their own declared availability,
 * and `scheduleAppointment` decides. The client offers the ranges it can know from data it may read
 * (the homeowner's windows on the job, the technician's own availability) and checks only structure;
 * the arrival length, the overlap with other appointments, eligibility, freshness and the policy are
 * the server's, and its answer is final. Every instant is UTC: no technician response states a zone
 * (gap G-TECH-020-1).
 */
export const VISIT_TIME_OPERATIONS = Object.freeze(['scheduleAppointment'] as const);

type Caller = Pick<ApiClient, 'call'>;
type Renewal = Pick<SessionController, 'withRenewal'>;

/** A span the arrival window may be placed in: one homeowner window met by one availability window. */
export interface VisitRange {
  readonly startsAt: string;
  readonly endsAt: string;
}

const ms = (iso: string): number => Date.parse(iso);

/**
 * Every non-empty meeting of a homeowner window with an availability window, in time order, without
 * duplicates. A range that has already ended by the device clock is dropped (a hint only: the
 * server's clock decides). Ranges are never merged: the server needs the window inside ONE homeowner
 * window and ONE availability window, which a merged span could break.
 */
export function candidateRanges(
  homeowner: readonly JobWindow[],
  availability: readonly JobWindow[],
  nowMs: number,
): readonly VisitRange[] {
  const found = new Map<string, VisitRange>();
  for (const h of homeowner) {
    for (const a of availability) {
      const start = Math.max(ms(h.startsAt), ms(a.startsAt));
      const end = Math.min(ms(h.endsAt), ms(a.endsAt));
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || end <= nowMs) {
        continue;
      }
      const range = Object.freeze({
        startsAt: new Date(start).toISOString(),
        endsAt: new Date(end).toISOString(),
      });
      found.set(`${range.startsAt}|${range.endsAt}`, range);
    }
  }
  return Object.freeze(
    [...found.values()].sort(
      (x, y) => ms(x.startsAt) - ms(y.startsAt) || ms(x.endsAt) - ms(y.endsAt),
    ),
  );
}

export type VisitProposal =
  | {
      readonly ok: true;
      readonly payload: { readonly starts_at: string; readonly ends_at: string };
    }
  | { readonly ok: false; readonly problem: 'range' | 'start' | 'end' | 'order' | 'outside' };

/**
 * The typed window as the request body. Structural checks only: a range is chosen, both entries are
 * real minutes (read as UTC), the end is after the start, and both lie inside the chosen range. The
 * window's length is the server's rule and is not known here.
 */
export function proposeVisit(
  range: VisitRange | undefined,
  startText: string,
  endText: string,
): VisitProposal {
  if (range === undefined) return { ok: false, problem: 'range' };
  const start = parseUtcInput(startText);
  if (start === undefined) return { ok: false, problem: 'start' };
  const end = parseUtcInput(endText);
  if (end === undefined) return { ok: false, problem: 'end' };
  if (ms(end) <= ms(start)) return { ok: false, problem: 'order' };
  if (ms(start) < ms(range.startsAt) || ms(end) > ms(range.endsAt)) {
    return { ok: false, problem: 'outside' };
  }
  return { ok: true, payload: { starts_at: start, ends_at: end } };
}

export type OwnAvailability =
  | {
      readonly kind: 'windows';
      readonly windows: readonly JobWindow[];
      /** How many technician records were read (more than one: D-7, the union is shown). */
      readonly records: number;
    }
  /** The person holds no technician record the server will answer for. */
  | { readonly kind: 'none' };

/**
 * The technician's own declared availability through the self routes (FIX-SUP-006 D-6), for every
 * technician record the server says is theirs. A record whose availability the server refuses (a
 * closed record) is skipped; any other failure is the answer (never a partial union shown as whole).
 */
export async function loadOwnAvailability(
  api: Caller,
  correlationId: string,
): Promise<ApiResult<OwnAvailability>> {
  const context = await loadTechnicianContext(api, correlationId);
  if (!context.ok) return context;
  const base = { ok: true as const, status: 200, replayed: false, correlationId };
  if (context.data.kind === 'none') return { ...base, data: { kind: 'none' } };
  const windows: JobWindow[] = [];
  let records = 0;
  for (const profile of context.data.profiles) {
    const held = await loadAvailability(api, profile.technician.id, correlationId);
    if (!held.ok) {
      if (classifyFailure(held.failure) === 'forbidden') continue;
      return held;
    }
    records += 1;
    windows.push(...held.data.windows);
  }
  if (records === 0) return { ...base, data: { kind: 'none' } };
  return { ...base, data: { kind: 'windows', windows: Object.freeze(windows), records } };
}

const sessionExpired = (answer: ApiResult<unknown>): boolean =>
  !answer.ok && classifyFailure(answer.failure) === 'session_expired';

/** The send of one stored intent: the stored body goes out unchanged, with the stored key, on every retry. */
export function sendSchedule(
  api: Caller,
  session: Renewal,
  requestId: string,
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
          api.call('scheduleAppointment', {
            params: { requestId },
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

/** What the screen shows once the server has answered (or could not be reached). Section 3 of the plan. */
export type ScheduleSettled =
  | { readonly kind: 'scheduled'; readonly appointment: AppointmentView }
  /** `FULFILLMENT_APPOINTMENT_WINDOW_INVALID`, reason `LENGTH`. */
  | { readonly kind: 'window_length' }
  /** reason `IN_THE_PAST`. */
  | { readonly kind: 'window_past' }
  /** reason `OUTSIDE_HOMEOWNER_WINDOWS`. */
  | { readonly kind: 'window_outside_homeowner' }
  /** reason `OUTSIDE_TECHNICIAN_AVAILABILITY`. */
  | { readonly kind: 'window_outside_availability' }
  /** The window was refused with no reason this app can state. */
  | { readonly kind: 'window_invalid' }
  /** `FULFILLMENT_APPOINTMENT_OVERLAP`. */
  | { readonly kind: 'overlap' }
  /** `FULFILLMENT_NOT_ELIGIBLE`: no block reason is shown. */
  | { readonly kind: 'not_eligible' }
  /** `FULFILLMENT_ELIGIBILITY_STALE` or `FULFILLMENT_ELIGIBILITY_UNDETERMINED`. */
  | { readonly kind: 'eligibility_unconfirmed' }
  /** `FULFILLMENT_BOOKING_POLICY_UNAVAILABLE`: no scheduling rules apply to this job now. */
  | { readonly kind: 'policy_absent' }
  /** The state rule or a conflict: the job is read again and shown as the server now lists it. */
  | { readonly kind: 'changed' }
  /** Not this caller's job (not theirs, ended, unknown: one answer). */
  | { readonly kind: 'forbidden' }
  | { readonly kind: 'invalid' }
  /** No answer could be had: NOT final, the key is kept. */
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

/** The window reasons the technician's own choice can cause, by the server's closed list. */
const WINDOW_REASONS: Readonly<Record<string, ScheduleSettled['kind']>> = Object.freeze({
  LENGTH: 'window_length',
  IN_THE_PAST: 'window_past',
  OUTSIDE_HOMEOWNER_WINDOWS: 'window_outside_homeowner',
  OUTSIDE_TECHNICIAN_AVAILABILITY: 'window_outside_availability',
});

export function settleSchedule(
  outcome: CommandOutcome<AppointmentCommandResponse>,
): ScheduleSettled {
  if (outcome.ok) return { kind: 'scheduled', appointment: toView(outcome.data.appointment) };
  const { failure, state } = outcome;
  const code = failure.kind === 'api' ? failure.code : '';
  if (code === 'FULFILLMENT_APPOINTMENT_WINDOW_INVALID' && failure.kind === 'api') {
    const reason = failure.details.reason;
    const kind =
      typeof reason === 'string' && Object.hasOwn(WINDOW_REASONS, reason)
        ? WINDOW_REASONS[reason]
        : undefined;
    return { kind: kind ?? 'window_invalid' } as ScheduleSettled;
  }
  if (code === 'FULFILLMENT_APPOINTMENT_OVERLAP') return { kind: 'overlap' };
  if (code === 'FULFILLMENT_NOT_ELIGIBLE') return { kind: 'not_eligible' };
  if (code === 'FULFILLMENT_ELIGIBILITY_STALE' || code === 'FULFILLMENT_ELIGIBILITY_UNDETERMINED') {
    return { kind: 'eligibility_unconfirmed' };
  }
  if (code === 'FULFILLMENT_BOOKING_POLICY_UNAVAILABLE') return { kind: 'policy_absent' };
  if (state === 'forbidden' || state === 'not_found') return { kind: 'forbidden' };
  if (state === 'conflict') return { kind: 'changed' };
  if (state === 'validation') return { kind: 'invalid' };
  if (NO_ANSWER.has(state)) return { kind: 'unconfirmed' };
  return { kind: 'failed', state, reference: failure.correlationId };
}

/** Only a definitive answer resolves the intent; "no answer" keeps the key for another try. */
export const resolvesSchedule = (settled: ScheduleSettled): boolean =>
  settled.kind !== 'unconfirmed';
