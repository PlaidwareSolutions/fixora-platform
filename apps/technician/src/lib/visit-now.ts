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

/** The visit the job has now, when it is another than the closed one that was read. */
async function currentOf(
  api: Pick<ApiClient, 'call'>,
  closed: AppointmentView,
  correlationId: string,
): Promise<AppointmentView> {
  const found = await findMyJob(api, closed.requestId, correlationId);
  if (!found.ok || found.data.kind !== 'found') return closed;
  const { appointmentId } = found.data.job;
  if (appointmentId === null || appointmentId === closed.id) return closed;
  const now = await loadAppointment(api, appointmentId, correlationId);
  return now.ok ? now.data : closed;
}

/**
 * Reads the visit after a send. `answered` is the appointment the answer named; without one no clear
 * answer came, and `undefined` says that the visit does not show the change: it stays "not confirmed".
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
  if (!read.ok) return answered === undefined ? undefined : { kind: 'unread' };
  const closed = CLOSED.has(read.data.state);
  if (answered === undefined && !closed) return undefined;
  return provenBy(asked, closed ? await currentOf(api, read.data, correlationId) : read.data);
}
