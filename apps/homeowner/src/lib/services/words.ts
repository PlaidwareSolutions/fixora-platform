import type { Outcome } from '../booking/request-view';
import type { WorkOutcome } from '../service-work/work-status';
import { type AppointmentOutcome, type ArrivalWindow, isOver } from '../tracking/appointment-view';

/**
 * The words of the open-services rows on the home and Services pages. A row says in short what the
 * request page (`booking-views`, `tracking-views`, `work-status`) says in full, from the same total
 * tables over the server's states, and never more: no time a technician comes, no person, no price.
 */
const TRADES: Readonly<Record<string, string>> = Object.freeze({
  PLUMBING: 'Plumbing',
  HVAC: 'AC & heat',
  ELECTRICAL: 'Electrical',
});

/** The trade as the founder's design names it; another code of the server in sentence case. */
export function tradeName(code: string): string {
  if (Object.hasOwn(TRADES, code)) return TRADES[code] ?? code;
  const words = code.toLowerCase().replace(/_/g, ' ');
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

const REQUEST: Readonly<Record<Outcome, string>> = Object.freeze({
  matching: 'Looking for a technician',
  manual: 'A person at Fixora is looking at it',
  none: 'No technician available',
  cancelled: 'Cancelled',
  assigned: 'A technician is assigned',
  scheduled: 'Visit scheduled',
  neutral: 'See your request',
});

const VISIT: Readonly<Partial<Record<AppointmentOutcome, string>>> = Object.freeze({
  scheduled: 'Visit scheduled',
  enroute: 'Your technician is on the way',
  arrived: 'Your technician has arrived',
  cancelled: 'Appointment cancelled',
  closed: 'Appointment closed',
});

const WORK: Readonly<Partial<Record<WorkOutcome, string>>> = Object.freeze({
  in_progress: 'Work in progress',
  change_waiting: 'A change is waiting for an answer',
  change_approved: 'The change was approved',
  change_declined: 'The change was declined',
  completed: 'Work completed',
  closed: 'Work closed',
  cancelled: 'Work cancelled',
});

export interface StatusInput {
  readonly outcome: Outcome;
  readonly visit?: AppointmentOutcome | undefined;
  readonly work?: WorkOutcome | undefined;
  readonly window?: ArrivalWindow | undefined;
}

/** The furthest thing the server states: the work, else the visit, else the request. */
export function statusWords({ outcome, visit, work, window }: StatusInput): string {
  if (outcome !== 'assigned' && outcome !== 'scheduled') return REQUEST[outcome];
  return (
    (work === undefined ? undefined : WORK[work]) ??
    // a visit whose time is over and for which nobody set out is not one still to come
    (visit === 'scheduled' && isOver(window) ? 'Visit time has passed' : undefined) ??
    (visit === undefined ? undefined : VISIT[visit]) ??
    REQUEST[outcome]
  );
}

export type Standing = 'open' | 'ended' | 'finished';

/**
 * Where a request belongs: `finished` work is on the History page; `ended` is a request, visit or
 * work the server says was cancelled or found nobody; everything else, unknown states too, is open.
 */
export function standingOf({ outcome, visit, work }: StatusInput): Standing {
  if (outcome === 'cancelled' || outcome === 'none') return 'ended';
  if (outcome !== 'assigned' && outcome !== 'scheduled') return 'open';
  if (work === 'completed' || work === 'closed') return 'finished';
  if (work === 'cancelled' || visit === 'cancelled' || visit === 'closed') return 'ended';
  return 'open';
}
