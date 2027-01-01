import { type ApiResult, classifyFailure } from '@fixora/api-client';

import type { AppointmentView } from './appointments';
import type { CalendarEntry } from './calendar-file';
import type { JobView, JobsAnswer } from './jobs';
import { isReadRefusal } from './refusal';
import { type Zone, deviceZone, localDateKey, zoneOf } from './zoned-time';

/**
 * A visit as the schedule and the calendar show it: the appointment, and what the technician's own
 * job list says of it (its trade, ZIP and time zone), which the appointment list does not carry. The
 * two are joined by the service request, which stays the same when a visit is moved; a visit with no
 * job keeps the zone of this device and no trade.
 */
export interface Visit {
  readonly appointment: AppointmentView;
  readonly tradeCode: string | null;
  readonly postalCode: string | null;
  readonly zone: Zone;
}

/**
 * `waiting`: not answered yet; `failed`: never answered, so the visits show this device's zone and no trade;
 * `refused`: the server does not show the list, so nothing of an earlier answer is kept; `kept`: the
 * latest read failed and the last good answer is shown; `read`: the latest answer.
 */
export type JobsRead = 'waiting' | 'failed' | 'refused' | 'kept' | 'read';

/** The job list beside the visits, and how it was last answered. */
export interface HeldJobs {
  readonly jobs: readonly JobView[] | undefined;
  readonly read: JobsRead;
}
export const NO_JOBS_YET: HeldJobs = { jobs: undefined, read: 'waiting' };

/** What is held after an answer: a refusal takes the earlier list away, a failure does not. */
export function nextJobs(held: HeldJobs, answer: ApiResult<JobsAnswer>): HeldJobs {
  if (!answer.ok) {
    if (isReadRefusal(classifyFailure(answer.failure))) return { jobs: undefined, read: 'refused' };
    return { jobs: held.jobs, read: held.jobs === undefined ? 'failed' : 'kept' };
  }
  return answer.data.kind === 'jobs'
    ? { jobs: answer.data.jobs, read: 'read' }
    : { jobs: undefined, read: 'refused' };
}

export type VisitsAnswer =
  | {
      readonly kind: 'visits';
      readonly visits: readonly Visit[];
      /** The zone "today" is read in: the next booked visit's, else a job's, else this device's. */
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

/** The zone the server stated, else the one the page is drawn in (`here`). */
const zoneIn = (stated: string | null | undefined, here: Zone): Zone => {
  const zone = zoneOf(stated);
  return zone.local ? zone : here;
};

export function joinVisits(
  appointments: readonly AppointmentView[],
  jobs: readonly JobView[],
  here: Zone = deviceZone(),
): readonly Visit[] {
  const byRequest = new Map(jobs.map((job) => [job.requestId, job]));
  return appointments.map((appointment) => {
    const job = byRequest.get(appointment.requestId);
    return {
      appointment,
      tradeCode: job?.tradeCode ?? null,
      postalCode: job?.postalCode ?? null,
      zone: zoneIn(job?.timeZone, here),
    };
  });
}

/**
 * The visits of the last good appointment list, with the held job list added to it. The appointments
 * alone decide what is shown: they never wait for the jobs.
 */
export function visitsOf(
  appointments: readonly AppointmentView[],
  { jobs, read }: HeldJobs,
  here: Zone = deviceZone(),
): Extract<VisitsAnswer, { kind: 'visits' }> {
  const visits = joinVisits(appointments, jobs ?? [], here);
  const zone =
    bookedVisits(visits).find((v) => v.zone.local)?.zone ??
    jobs?.map((job) => zoneOf(job.timeZone)).find((z) => z.local) ??
    here;
  return { kind: 'visits', visits, zone, jobs: read };
}

/** "ELECTRICAL_GENERAL" reads "Electrical general": the server's trade code, humanised. */
export const tradeText = (code: string): string => {
  const text = code.replace(/[_-]+/g, ' ').toLowerCase();
  return text.charAt(0).toUpperCase() + text.slice(1);
};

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

/** Which visit a person asked to copy. Nothing of its job is held: that comes from the latest answer. */
export interface CopiedVisit {
  readonly id: string;
  readonly startsAt: string;
  readonly endsAt: string;
}

/**
 * The visit the person is copying, as the latest answer has it, so what an earlier answer said of
 * its job is not shown or saved again; undefined once it is no longer booked at the same time.
 */
export const stillBooked = (
  copied: CopiedVisit,
  booked: readonly BookedVisit[],
): BookedVisit | undefined =>
  booked.find(
    (v) =>
      v.appointment.id === copied.id &&
      v.startsAt === copied.startsAt &&
      v.endsAt === copied.endsAt,
  );
