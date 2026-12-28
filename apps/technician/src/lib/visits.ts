import type { AppointmentView } from './appointments';
import type { CalendarEntry } from './calendar-file';
import type { JobView } from './jobs';
import { codeWords } from './words';
import { type Zone, UTC_ZONE, localDateKey, zoneOf } from './zoned-time';

/**
 * A visit as the schedule and the calendar show it: the appointment, and what the technician's own
 * job list says of it (its trade, ZIP and time zone), which the appointment list does not carry. The
 * two are joined by the service request, which stays the same when a visit is moved; a visit with no
 * job keeps UTC and no trade.
 */
export interface Visit {
  readonly appointment: AppointmentView;
  readonly tradeCode: string | null;
  readonly postalCode: string | null;
  readonly zone: Zone;
}

/** `waiting`: not answered yet; `failed`: never answered, so the visits show UTC and no trade. */
export type JobsRead = 'waiting' | 'failed' | 'read';

export type VisitsAnswer =
  | {
      readonly kind: 'visits';
      readonly visits: readonly Visit[];
      /** The zone "today" is read in: the next booked visit's, else a job's, else UTC. */
      readonly zone: Zone;
      readonly jobs: JobsRead;
    }
  | { readonly kind: 'refused' };

/** The states that keep a visit on the calendar; a cancelled, replaced or missed one is not booked. */
const BOOKED: ReadonlySet<string> = new Set(['SCHEDULED', 'CONFIRMED', 'EN_ROUTE', 'ARRIVED']);

export interface BookedVisit extends Visit {
  readonly startsAt: string;
  readonly endsAt: string;
  /** The day it is on, in its own zone. */
  readonly day: string;
}

/** The visits that are booked with a real window, soonest first. */
export function bookedVisits(visits: readonly Visit[]): readonly BookedVisit[] {
  return visits
    .flatMap((visit) => {
      const { state, startsAt, endsAt } = visit.appointment;
      if (!BOOKED.has(state) || startsAt === null || endsAt === null) return [];
      const from = Date.parse(startsAt);
      if (Number.isNaN(from) || Number.isNaN(Date.parse(endsAt))) return [];
      return [{ ...visit, startsAt, endsAt, day: localDateKey(from, visit.zone.id) }];
    })
    .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
}

export function joinVisits(
  appointments: readonly AppointmentView[],
  jobs: readonly JobView[],
): readonly Visit[] {
  const byRequest = new Map(jobs.map((job) => [job.requestId, job]));
  return appointments.map((appointment) => {
    const job = byRequest.get(appointment.requestId);
    return {
      appointment,
      tradeCode: job?.tradeCode ?? null,
      postalCode: job?.postalCode ?? null,
      zone: zoneOf(job?.timeZone),
    };
  });
}

/**
 * The visits of the last good appointment list, with the last good job list added to it. The
 * appointments alone decide what is shown: they never wait for the jobs, and a failed job read
 * takes nothing away.
 */
export function visitsOf(
  appointments: readonly AppointmentView[],
  jobs: readonly JobView[] | undefined,
  read: Exclude<JobsRead, 'read'>,
): Extract<VisitsAnswer, { kind: 'visits' }> {
  const visits = joinVisits(appointments, jobs ?? []);
  const zone =
    bookedVisits(visits).find((v) => v.zone.local)?.zone ??
    jobs?.map((job) => zoneOf(job.timeZone)).find((z) => z.local) ??
    UTC_ZONE;
  return { kind: 'visits', visits, zone, jobs: jobs === undefined ? read : 'read' };
}

/** "ELECTRICAL_GENERAL" reads "Electrical general": the server's trade code, humanised. */
export const tradeText = (code: string): string => codeWords(code);

export const COPY_WARNING =
  'If the visit changes or is cancelled, edit or delete this copy in your phone calendar.';

/** What the calendar file says of a visit: the trade and the window. Never where or whose it is. */
export function entryOf(visit: BookedVisit, nowMs: number): CalendarEntry {
  return {
    // moving a visit makes a new appointment of the same request, whose version starts again: the
    // request names the entry and the time of the copy orders it, so a later copy replaces this one
    uid: `${visit.appointment.requestId}@fixora`,
    sequence: Math.floor(nowMs / 1000),
    title: `Fixora • ${visit.tradeCode === null ? 'Visit' : tradeText(visit.tradeCode)}`,
    description:
      'Arrive inside this window. Check Fixora for changes or cancellation: this copy does not update by itself.',
    startsAt: visit.startsAt,
    endsAt: visit.endsAt,
  };
}

/** Whether the visit the person is copying is still booked at the same time. */
export const stillBooked = (copied: BookedVisit, booked: readonly BookedVisit[]): boolean =>
  booked.some(
    (v) =>
      v.appointment.id === copied.appointment.id &&
      v.startsAt === copied.startsAt &&
      v.endsAt === copied.endsAt,
  );

/** The server lists at most this many appointments, soonest first, and does not say it left some out. */
export const MAX_LISTED_VISITS = 50;

/** A booked visit that was on the last answer and is not on this one. */
export interface LeftVisit {
  readonly visit: BookedVisit;
  /** The same job's visit now, when it was moved to another time. */
  readonly now: BookedVisit | undefined;
}

/**
 * The visits that left the schedule between two answers, or were moved: moving one makes a new
 * appointment of the same job. One whose window has ended leaves in the ordinary way and is not
 * named. Why a visit left is not in the answer, so nothing here says why. When either answer is as
 * long as the server's list can be, a visit may only have been pushed off its end, so none is named.
 */
export function leftVisits(
  before: readonly Visit[],
  after: readonly Visit[],
  nowMs: number,
): readonly LeftVisit[] {
  if (before.length >= MAX_LISTED_VISITS || after.length >= MAX_LISTED_VISITS) return [];
  const still = new Set(after.map((v) => v.appointment.id));
  const booked = bookedVisits(after);
  return bookedVisits(before)
    .filter((v) => !still.has(v.appointment.id) && Date.parse(v.endsAt) > nowMs)
    .map((visit) => ({
      visit,
      now: booked.find((v) => v.appointment.requestId === visit.appointment.requestId),
    }));
}
