import type { ApiClient, ApiResult } from '@fixora/api-client';

import { type AppointmentView, loadAppointments } from './appointments';
import type { CalendarEntry } from './calendar-file';
import { type JobView, loadMyJobs } from './jobs';
import { type Zone, UTC_ZONE, localDateKey, zoneOf } from './zoned-time';

/**
 * A visit as the schedule and the calendar show it: the appointment, and what the technician's own
 * job list says of it (its trade, ZIP and time zone), which the appointment list does not carry. The
 * two are joined by the appointment the job names; a visit with no job keeps UTC and no trade.
 */
export interface Visit {
  readonly appointment: AppointmentView;
  readonly tradeCode: string | null;
  readonly postalCode: string | null;
  readonly zone: Zone;
}

export type VisitsAnswer =
  | {
      readonly kind: 'visits';
      readonly visits: readonly Visit[];
      /** The zone "today" is read in: the next booked visit's, else a job's, else UTC. */
      readonly zone: Zone;
      /** False when the job list could not be read: the visits then show UTC and no trade. */
      readonly jobsRead: boolean;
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
  const byAppointment = new Map(jobs.map((job) => [job.appointmentId, job]));
  return appointments.map((appointment) => {
    const job = byAppointment.get(appointment.id);
    return {
      appointment,
      tradeCode: job?.tradeCode ?? null,
      postalCode: job?.postalCode ?? null,
      zone: zoneOf(job?.timeZone),
    };
  });
}

/** One read of both lists. The appointments decide the answer; the jobs only add to it. */
export async function loadVisits(
  api: Pick<ApiClient, 'call'>,
  correlationId: string,
): Promise<ApiResult<VisitsAnswer>> {
  const [mine, own] = await Promise.all([
    loadAppointments(api, correlationId),
    loadMyJobs(api, correlationId),
  ]);
  if (!mine.ok) return mine;
  if (mine.data.kind === 'refused') return { ...mine, data: { kind: 'refused' } };
  const jobs = own.ok && own.data.kind === 'jobs' ? own.data.jobs : undefined;
  const visits = joinVisits(mine.data.appointments, jobs ?? []);
  const zone =
    bookedVisits(visits).find((v) => v.zone.local)?.zone ??
    jobs?.map((job) => zoneOf(job.timeZone)).find((z) => z.local) ??
    UTC_ZONE;
  return { ...mine, data: { kind: 'visits', visits, zone, jobsRead: jobs !== undefined } };
}

/** "ELECTRICAL_GENERAL" reads "Electrical general": the server's trade code, humanised. */
export const tradeText = (code: string): string => {
  const text = code.replace(/[_-]+/g, ' ').toLowerCase();
  return text.charAt(0).toUpperCase() + text.slice(1);
};

export const COPY_WARNING =
  'If the visit changes or is cancelled, edit or delete this copy in your phone calendar.';

/** What the calendar file says of a visit: the trade and the window. Never where or whose it is. */
export function entryOf(visit: BookedVisit): CalendarEntry {
  return {
    uid: `${visit.appointment.id}@fixora`,
    sequence: visit.appointment.version,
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
