import {
  type ApiClient,
  type ApiResult,
  type AppointmentCommandResponse,
  type ClientState,
  type CommandOutcome,
  type Intent,
  type RunCommandOptions,
  classifyFailure,
} from '@fixora/api-client';

import { type SendSession, runBound } from './owner';
import type { ActionIntent } from './action-intents';
import { type AppointmentView, loadAppointments, toView } from './appointments';
import { loadAvailability } from './availability';
import { loadTechnicianContext } from './context';
import { type JobWindow, findMyJob } from './jobs';
import { accountRefusalOf, saysOnlyAccount } from './refusal';
import { type Zone, localDateKey, zoneOf } from './zoned-time';

/**
 * "Set the visit time" (FIX-TECH-020 D-6 to D-9; OD-W4-04 A; lead ruling after review): the assigned
 * technician picks ONE start and the window's end is the start plus the arrival length the SERVER
 * states for the job (`arrival_window_minutes`, the active scheduling version's value: never a
 * constant here). Starts are offered only inside the meeting of a homeowner window with the
 * technician's own availability, where the whole window fits, not before the device's now, stepped
 * every `START_STEP_MINUTES`. Overlap with other appointments, eligibility, freshness and the policy
 * stay the server's, and its answer is final. Times are shown in the job's zone as the server states
 * it (`zoned-time.ts`), else in the zone of this device, named.
 */
export const VISIT_TIME_OPERATIONS = Object.freeze(['scheduleAppointment'] as const);

type Caller = Pick<ApiClient, 'call'>;
type Renewal = SendSession;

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

/**
 * The step between offered starts (an engineering choice, not a business value: a person picks a
 * start from a short list rather than typing a minute). Starts fall on whole multiples of the step
 * since the epoch, which are the :00 and :30 marks of every zone whose offset is a whole half hour.
 */
export const START_STEP_MINUTES = 30;
const STEP_MS = START_STEP_MINUTES * 60_000;

export type Offer =
  /** The starts that can be chosen, as instants (earliest first). */
  | { readonly kind: 'starts'; readonly starts: readonly number[] }
  /** Every homeowner window of the job has ended (by the device clock), or the job states none. */
  | { readonly kind: 'no_homeowner_time' }
  /** The homeowner's remaining times and the technician's availability do not meet. */
  | { readonly kind: 'no_overlap' }
  /** They meet, but no arrival window of the stated length fits inside a meeting. */
  | { readonly kind: 'no_fit' }
  /** Windows fit, but each overlaps another appointment of the technician (a display hint, review m5). */
  | { readonly kind: 'all_busy' };

/** An appointment window of the technician's own, used only to hide clashing starts (review m5). */
export interface BusyWindow {
  readonly startsAt: string;
  readonly endsAt: string;
}

/** The appointment states the server's calendar check counts as occupying (a display hint, review m5). */
const LIVE_STATES: ReadonlySet<string> = new Set(['SCHEDULED', 'CONFIRMED', 'EN_ROUTE', 'ARRIVED']);

/** The technician's own live windows; `exceptId` leaves out a visit that is itself being moved. */
export function busyWindows(
  mine: readonly AppointmentView[],
  exceptId?: string,
): readonly BusyWindow[] {
  return mine.flatMap((a) =>
    a.id !== exceptId && LIVE_STATES.has(a.state) && a.startsAt !== null && a.endsAt !== null
      ? [{ startsAt: a.startsAt, endsAt: a.endsAt }]
      : [],
  );
}

/** Starts grouped by their local date in the zone (DST-safe: built from instants). */
export function startsByDay(
  starts: readonly number[],
  zone: Zone,
): ReadonlyMap<string, readonly number[]> {
  const groups = new Map<string, number[]>();
  for (const at of starts) {
    const key = localDateKey(at, zone.id);
    const list = groups.get(key);
    if (list === undefined) groups.set(key, [at]);
    else list.push(at);
  }
  return groups;
}

const MINUTE_MS = 60_000;

/**
 * The steps tried, widest first, in time that is already open. The half-hour marks are what a person
 * expects, but close to the end of a window none may be left although a visit still fits: the finer
 * steps then keep every such window choosable, and never the present minute.
 */
const OPEN_STEPS = [STEP_MS, 5 * MINUTE_MS, MINUTE_MS] as const;

interface Span {
  readonly from: number;
  readonly to: number;
}

/** What is left of a span once the busy windows are taken out; windows that only touch stay apart. */
function freeSpans(span: Span, taken: readonly Span[]): readonly Span[] {
  const free: Span[] = [];
  let from = span.from;
  for (const b of [...taken].sort((x, y) => x.from - y.from)) {
    if (b.from >= span.to) break;
    if (b.from > from) free.push({ from, to: b.from });
    from = Math.max(from, b.to);
  }
  if (from < span.to) free.push({ from, to: span.to });
  return free;
}

/** The step marks from `from` to `last`, both included. */
function marks(from: number, last: number, step: number): readonly number[] {
  const found: number[] = [];
  for (let at = Math.ceil(from / step) * step; at <= last; at += step) found.push(at);
  return found;
}

/**
 * The starts of one free span: its earliest and its latest fitting start and the half-hour marks
 * between. Whole minutes only (a button shows no seconds) and always after now. In a span that is
 * already open "now" is past by the time it is sent, so the earliest is the next mark that fits.
 */
function startsIn(span: Span, length: number, nowMs: number, except?: number): readonly number[] {
  const last = Math.floor((span.to - length) / MINUTE_MS) * MINUTE_MS;
  const isOpen = span.from <= nowMs;
  const from = isOpen
    ? (Math.floor(nowMs / MINUTE_MS) + 1) * MINUTE_MS
    : Math.ceil(span.from / MINUTE_MS) * MINUTE_MS;
  if (last < from) return [];
  const others = (starts: readonly number[]) => starts.filter((at) => at !== except);
  if (!isOpen) return others([from, ...marks(from, last, STEP_MS), last]);
  for (const step of OPEN_STEPS) {
    const some = others(marks(from, last, step));
    if (some.length > 0) return others([...some, last]);
  }
  return [];
}

/**
 * What the form can offer (lead ruling item 3; review m4 and m5). The technician's own live
 * appointments are taken out of each meeting FIRST (a display hint: the server stays the authority
 * on the overlap), then every free span gives its earliest and latest fitting start and the step
 * marks between, so a span that holds a window is never reported as having none, wherever it starts.
 * `no_fit` says no window fits even without the appointments; `all_busy` that only they are in the
 * way. Each empty result names its side in neutral words; no number is restated. `except` leaves out
 * one start: the time a visit being moved already has.
 */
export function offerStarts(
  homeowner: readonly JobWindow[],
  availability: readonly JobWindow[],
  arrivalMinutes: number,
  nowMs: number,
  busy: readonly BusyWindow[] = [],
  except?: number,
): Offer {
  if (!homeowner.some((h) => Number.isFinite(ms(h.endsAt)) && ms(h.endsAt) > nowMs)) {
    return { kind: 'no_homeowner_time' };
  }
  const ranges = candidateRanges(homeowner, availability, nowMs);
  if (ranges.length === 0) return { kind: 'no_overlap' };
  const length = arrivalMinutes * MINUTE_MS;
  const spans = ranges.map((r) => ({ from: ms(r.startsAt), to: ms(r.endsAt) }));
  const taken = busy
    .map((b) => ({ from: ms(b.startsAt), to: ms(b.endsAt) }))
    .filter((b) => Number.isFinite(b.from) && Number.isFinite(b.to) && b.to > b.from);
  const free = new Set(
    spans
      .flatMap((span) => freeSpans(span, taken))
      .flatMap((span) => startsIn(span, length, nowMs, except)),
  );
  if (free.size > 0) {
    return { kind: 'starts', starts: Object.freeze([...free].sort((a, b) => a - b)) };
  }
  return spans.some((span) => startsIn(span, length, nowMs).length > 0)
    ? { kind: 'all_busy' }
    : { kind: 'no_fit' };
}

/** The offered starts that are still ahead: one can pass while the page is open. */
export const stillAhead = (starts: readonly number[], nowMs: number): readonly number[] =>
  starts.filter((at) => at > nowMs);

/** The request body for a chosen start: the end is the start plus the server's arrival length. */
export function windowFor(
  startMs: number,
  arrivalMinutes: number,
): { readonly starts_at: string; readonly ends_at: string } {
  return {
    starts_at: new Date(startMs).toISOString(),
    ends_at: new Date(startMs + arrivalMinutes * 60_000).toISOString(),
  };
}

export type OwnAvailability =
  | {
      readonly kind: 'windows';
      readonly windows: readonly JobWindow[];
      /** How many technician records were read (more than one: D-7, the union is shown). */
      readonly records: number;
      /** Records whose availability the server refused (a closed record): said, never silent. */
      readonly skipped: number;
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
  let skipped = 0;
  for (const profile of context.data.profiles) {
    const held = await loadAvailability(api, profile.technician.id, correlationId);
    if (!held.ok) {
      if (classifyFailure(held.failure) === 'forbidden') {
        skipped += 1;
        continue;
      }
      return held;
    }
    records += 1;
    windows.push(...held.data.windows);
  }
  if (records === 0) return { ...base, data: { kind: 'none' } };
  return {
    ...base,
    data: { kind: 'windows', windows: Object.freeze(windows), records, skipped },
  };
}

/**
 * The times a technician may move a visit to, offered instead of typed. The server judges a
 * technician's new window by the rules of a first visit time (inside ONE homeowner window and ONE
 * availability window, the arrival length it states, no overlap with another appointment), so the
 * starts are the same `offerStarts`; the visit being moved does not block itself, and the time it
 * already has is not offered. The server's answer stays final.
 */
export type NewTime =
  /** The reads are under way. */
  | { readonly kind: 'loading' }
  | {
      readonly kind: 'choices';
      readonly starts: readonly number[];
      readonly arrival: number;
      readonly zone: Zone;
    }
  /** The server's lists leave no other time; `reason` names the empty side. */
  | {
      readonly kind: 'none';
      readonly reason: Exclude<Offer['kind'], 'starts'> | 'only_current';
    }
  /** A read failed or the server states no arrival length: the times are typed. */
  | { readonly kind: 'unknown' }
  /** The account is refused: nothing of the visit is shown any more. */
  | { readonly kind: 'refused'; readonly state: ClientState; readonly reference: string };

/** The choices, from what the server said. */
export function newTimeOf(
  appointment: Pick<AppointmentView, 'id' | 'startsAt'>,
  homeowner: readonly JobWindow[],
  own: readonly JobWindow[],
  arrival: number,
  zone: Zone,
  mine: readonly AppointmentView[],
  nowMs: number,
): NewTime {
  const busy = busyWindows(mine, appointment.id);
  const offer = offerStarts(homeowner, own, arrival, nowMs, busy);
  if (offer.kind !== 'starts') return { kind: 'none', reason: offer.kind };
  const now = appointment.startsAt === null ? Number.NaN : Date.parse(appointment.startsAt);
  const other = offerStarts(homeowner, own, arrival, nowMs, busy, now);
  return other.kind === 'starts'
    ? { kind: 'choices', starts: other.starts, arrival, zone }
    : { kind: 'none', reason: 'only_current' };
}

type Renewing = <T>(read: () => Promise<ApiResult<T>>) => Promise<ApiResult<T>>;

/**
 * Reads the job, the technician's own availability and their appointments. A failed appointment read
 * hides nothing (the overlap is the server's to judge); any other missing answer is `unknown`.
 */
export async function loadNewTime(
  api: Caller,
  renewing: Renewing,
  appointment: AppointmentView,
  correlationId: string,
  nowMs: () => number = Date.now,
): Promise<NewTime> {
  const refused = (answer: ApiResult<unknown>): NewTime | undefined => {
    const refusal = accountRefusalOf(answer);
    return refusal === undefined ? undefined : { kind: 'refused', ...refusal };
  };
  const found = await renewing(() => findMyJob(api, appointment.requestId, correlationId));
  const noJob = refused(found);
  if (noJob !== undefined) return noJob;
  if (!found.ok || found.data.kind !== 'found' || found.data.job.arrivalMinutes === null) {
    return { kind: 'unknown' };
  }
  const { job } = found.data;
  const own = await renewing(() => loadOwnAvailability(api, correlationId));
  const noHours = refused(own);
  if (noHours !== undefined) return noHours;
  if (!own.ok || own.data.kind === 'none') return { kind: 'unknown' };
  const mine = await loadAppointments(api, correlationId);
  const noVisits = refused(mine);
  if (noVisits !== undefined) return noVisits;
  return newTimeOf(
    appointment,
    job.windows,
    own.data.windows,
    found.data.job.arrivalMinutes,
    zoneOf(job.timeZone ?? appointment.timeZone),
    mine.ok && mine.data.kind === 'appointments' ? mine.data.appointments : [],
    nowMs(),
  );
}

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
  return runBound<AppointmentCommandResponse>(
    session,
    (next) =>
      api.call('scheduleAppointment', {
        params: { requestId },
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
  /** reason `TOO_SOON` / `TOO_FAR`: the booking rules no longer allow the homeowner's times (window-independent). */
  | { readonly kind: 'window_rules_sooner' }
  | { readonly kind: 'window_rules_later' }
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
  /** Fixora answered that it could not take the request now (503, rate limited, signed out): NOT set, the key is kept. */
  | { readonly kind: 'not_delivered' }
  /** No answer could be had (timeout, network, an unreadable or ambiguous answer): NOT final, the key is kept. */
  | { readonly kind: 'unconfirmed' }
  | { readonly kind: 'failed'; readonly state: string; readonly reference: string };

/** Review 5d: only these leave the outcome unknown (the request may have been taken). */
const UNKNOWN: ReadonlySet<string> = new Set([
  'timeout',
  'offline',
  'in_progress',
  // an outcome this app cannot read (malformed 2xx, ambiguous 5xx, abort) is UNKNOWN: the key stays
  'unexpected',
  'aborted',
]);
/** Review 5d: the server answered that it did not take the request (nothing was set). */
const NOT_TAKEN: ReadonlySet<string> = new Set([
  'unavailable',
  'rate_limited',
  'session_expired',
  'provider_unavailable',
]);

/** The window reasons the technician's own choice can cause, by the server's closed list. */
const WINDOW_REASONS: Readonly<Record<string, ScheduleSettled['kind']>> = Object.freeze({
  LENGTH: 'window_length',
  IN_THE_PAST: 'window_past',
  OUTSIDE_HOMEOWNER_WINDOWS: 'window_outside_homeowner',
  OUTSIDE_TECHNICIAN_AVAILABILITY: 'window_outside_availability',
  // the policy's two reasons about the homeowner's stored times (window-independent): own copy, review 4
  TOO_SOON: 'window_rules_sooner',
  TOO_FAR: 'window_rules_later',
});

/** The refusal a closed window reason stands for; `window_invalid` when the server gave none we know. */
export function windowRefusalOf(reason: unknown): string {
  return typeof reason === 'string' && Object.hasOwn(WINDOW_REASONS, reason)
    ? (WINDOW_REASONS[reason] ?? 'window_invalid')
    : 'window_invalid';
}

export function settleSchedule(
  outcome: CommandOutcome<AppointmentCommandResponse>,
): ScheduleSettled {
  if (outcome.ok) return { kind: 'scheduled', appointment: toView(outcome.data.appointment) };
  const { failure, state } = outcome;
  const code = failure.kind === 'api' ? failure.code : '';
  if (code === 'FULFILLMENT_APPOINTMENT_WINDOW_INVALID' && failure.kind === 'api') {
    return { kind: windowRefusalOf(failure.details.reason) } as ScheduleSettled;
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
  // a commit whose outcome the database could not report is UNKNOWN, whatever its status says
  if (code === 'DATABASE_COMMIT_UNKNOWN' || UNKNOWN.has(state)) return { kind: 'unconfirmed' };
  if (NOT_TAKEN.has(state)) return { kind: 'not_delivered' };
  return { kind: 'failed', state, reference: failure.correlationId };
}

/** Only a definitive answer resolves the intent; "no answer" and "not taken" keep the key for another try. */
export const resolvesSchedule = (settled: ScheduleSettled): boolean =>
  settled.kind !== 'unconfirmed' && settled.kind !== 'not_delivered' && !saysOnlyAccount(settled);

/** A refusal of the window: the job is read again and the person is returned to the choice (review 4). */
export const isWindowRefusal = (settled: ScheduleSettled): boolean =>
  settled.kind.startsWith('window_') || settled.kind === 'overlap';

/**
 * Review M1: a refusal that no other start can cure. The booking rules' two reasons are about the
 * homeowner's stored times, and a length refusal of a window that WAS the stated length means the
 * rules refuse this job as it stands (for example a homeowner window shorter than the length). Those
 * do not return the person to the same choice; they are told to contact Fixora.
 */
export function refusalIsForTheJob(
  settled: ScheduleSettled,
  sentMinutes: number,
  statedMinutes: number | null,
): boolean {
  if (settled.kind === 'window_rules_sooner' || settled.kind === 'window_rules_later') return true;
  return (
    settled.kind === 'window_length' && statedMinutes !== null && sentMinutes === statedMinutes
  );
}

/** The length in whole minutes of a sent window (NaN when it does not parse). */
export function sentMinutesOf(payload: Readonly<Record<string, unknown>>): number {
  return (Date.parse(String(payload.ends_at)) - Date.parse(String(payload.starts_at))) / 60_000;
}
