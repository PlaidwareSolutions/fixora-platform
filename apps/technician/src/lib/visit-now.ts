import type { ApiClient, ApiResult } from '@fixora/api-client';

import type { Settled } from './appointment-actions';
import { type AppointmentView, loadAppointment } from './appointments';
import { findMyJob } from './jobs';

/**
 * What came of a reschedule or a cancel, by the visit as Fixora holds it now. The answer of a send may
 * be the stored one of an earlier send (the server replays a known key without running it again), and
 * an unclear answer says nothing, so neither is the ground for "confirmed": only the read is. Nothing
 * is sent here; moving a visit a second time may use up its allowance.
 */
export const VISIT_NOW_OPERATIONS = Object.freeze([
  'getTechnicianAppointment',
  'listMyAssignments',
] as const);

export interface Asked {
  readonly action: 'reschedule' | 'cancel';
  /** The appointment it was sent for: moving it closes it and makes a new one. */
  readonly appointmentId: string;
  readonly payload: Readonly<Record<string, unknown>>;
}

const LIVE: ReadonlySet<string> = new Set(['SCHEDULED', 'CONFIRMED', 'EN_ROUTE', 'ARRIVED']);
const CLOSED: ReadonlySet<string> = new Set(['RESCHEDULED', 'CANCELLED', 'NO_SHOW']);

const sameTime = (held: string | null, asked: unknown): boolean =>
  held !== null && typeof asked === 'string' && Date.parse(held) === Date.parse(asked);

/** What the visit as read proves of what was asked. */
export function provenBy(asked: Asked, shown: AppointmentView): Settled {
  const same = shown.id === asked.appointmentId;
  if (asked.action === 'cancel') {
    return {
      kind: same && shown.state === 'CANCELLED' ? 'cancelled' : 'visit_changed',
      appointment: shown,
    };
  }
  if (same || !LIVE.has(shown.state)) return { kind: 'visit_changed', appointment: shown };
  const { starts_at: start, ends_at: end } = asked.payload;
  return {
    kind:
      sameTime(shown.startsAt, start) && sameTime(shown.endsAt, end)
        ? 'rescheduled'
        : 'time_changed',
    appointment: shown,
  };
}

/**
 * The visit of the job now. A closed appointment is not it, unless the job has no other: `none`, or
 * `unknown` when that could not be read.
 */
export type VisitNow =
  | { readonly kind: 'visit'; readonly appointment: AppointmentView }
  | { readonly kind: 'none' }
  | { readonly kind: 'unknown' };

export async function visitNow(
  api: Pick<ApiClient, 'call'>,
  read: AppointmentView,
  correlationId: string,
): Promise<VisitNow> {
  if (!CLOSED.has(read.state)) return { kind: 'visit', appointment: read };
  const found = await findMyJob(api, read.requestId, correlationId);
  if (!found.ok || found.data.kind !== 'found') return { kind: 'unknown' };
  const { appointmentId } = found.data.job;
  if (appointmentId === null || appointmentId === read.id) return { kind: 'none' };
  const now = await loadAppointment(api, appointmentId, correlationId);
  // replaced once more between the two reads: the one that took its place is not known
  return now.ok && !isReplaced(now.data)
    ? { kind: 'visit', appointment: now.data }
    : { kind: 'unknown' };
}

/** Its window is not the visit's any more, so it is never shown as what Fixora holds now. */
export const isReplaced = (appointment: AppointmentView): boolean =>
  appointment.state === 'RESCHEDULED';

/** What may be shown as the current state: the visit now, or the closed one when it was not replaced. */
export async function stateNow(
  api: Pick<ApiClient, 'call'>,
  read: AppointmentView,
  correlationId: string,
): Promise<AppointmentView | 'no_visit' | 'unread'> {
  const now = await visitNow(api, read, correlationId);
  if (now.kind === 'visit') return now.appointment;
  if (!isReplaced(read)) return read;
  return now.kind === 'none' ? 'no_visit' : 'unread';
}

/**
 * Reads the visit after a send. `answered` is the appointment the answer named; without one no clear
 * answer came, and `undefined` says that the visit does not show what came of it: it stays "not
 * confirmed".
 */
export async function visitAfter(
  api: Pick<ApiClient, 'call'>,
  asked: Asked,
  answered: string | undefined,
  correlationId: string,
): Promise<Settled | undefined> {
  const read: ApiResult<AppointmentView> = await loadAppointment(
    api,
    answered ?? asked.appointmentId,
    correlationId,
  );
  if (answered === undefined)
    return read.ok ? settledByRead(api, asked, read.data, correlationId) : undefined;
  if (!read.ok) return { kind: 'unread' };
  const now = await visitNow(api, read.data, correlationId);
  if (now.kind !== 'unknown') return cameOf(asked, read.data, now);
  // a cancellation that was answered and reads as cancelled is proven by that read alone
  const onItsOwn = provenBy(asked, read.data);
  return onItsOwn.kind === 'cancelled' ? onItsOwn : { kind: 'unread' };
}

function cameOf(
  asked: Asked,
  read: AppointmentView,
  now: Exclude<VisitNow, { kind: 'unknown' }>,
): Settled {
  if (now.kind === 'visit') return provenBy(asked, now.appointment);
  return isReplaced(read) ? { kind: 'no_visit' } : provenBy(asked, read);
}

/**
 * What came of a send that got no clear answer, when the visit it was for (`read`) is closed: that
 * send can change nothing any more, so its stored key is finished. `undefined` while the visit still
 * stands, or when the job's visits cannot be read: it stays "not confirmed".
 */
export async function settledByRead(
  api: Pick<ApiClient, 'call'>,
  asked: Asked,
  read: AppointmentView,
  correlationId: string,
): Promise<Settled | undefined> {
  if (!CLOSED.has(read.state)) return undefined;
  const now = await visitNow(api, read, correlationId);
  return now.kind === 'unknown' ? undefined : cameOf(asked, read, now);
}
