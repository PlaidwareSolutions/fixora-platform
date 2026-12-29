import {
  type ApiClient,
  type ApiResult,
  type AppointmentResponse,
  type TechnicianAppointmentResponse,
  classifyFailure,
} from '@fixora/api-client';

import { MAX_ADDRESS } from './maps-link';

/**
 * The schedule derivation (FIX-TECH-004). Everything shown is what the server's appointment reads
 * returned; this module formats it and decides nothing: not who may see an address, not which action
 * is allowed, not whether a time is acceptable (OD-W4-04, OD-W4-09, OD-W4-10).
 */
export const APPOINTMENT_OPERATIONS = Object.freeze([
  'listMyAppointments',
  // FIX-FUL-007 D-5 (closes FIX-TECH-004 H4): the technician's own single read
  'getTechnicianAppointment',
] as const);

type Reader = Pick<ApiClient, 'call'>;

/**
 * The server's allowance, by provisional wire word (OD-W4-10 and FIX-TECH-005): the two progress words
 * are `MARK_EN_ROUTE` and `MARK_ARRIVED`, deliberately not the state names.
 */
export type AppointmentAction = 'RESCHEDULE' | 'CANCEL' | 'MARK_EN_ROUTE' | 'MARK_ARRIVED';

/**
 * What the server chose to reveal of the customer, if anything. Provisional wire name
 * `customer_disclosure` (OD-W4-09 is open, and the server sends it on test data only): it is present
 * only when the response carries it, and only these three text fields are ever read from it.
 */
export interface Disclosure {
  readonly address: string | undefined;
  readonly contactName: string | undefined;
  readonly contactPhone: string | undefined;
}

/** The only fields of an appointment the screens read. Nothing else is copied. */
export interface AppointmentView {
  readonly id: string;
  readonly state: string;
  readonly startsAt: string | null;
  readonly endsAt: string | null;
  readonly version: number;
  /** Kept for exactly one call (`getAssignment`, the area) and never rendered. */
  readonly requestId: string;
  /** The actions the SERVER's response allows; empty when it states none. */
  readonly allowed: readonly AppointmentAction[];
  readonly disclosure: Disclosure | null;
  /** The server says that an address exists for this person but cannot be told now. */
  readonly disclosureUnavailable?: true;
  /**
   * FIX-TECH-020: the IANA zone of the job's area as the technician's single read states it (display
   * only); null on a list row or when the server states none.
   */
  readonly timeZone: string | null;
}

const MAX_TEXT = 300;
const ACTIONS: readonly string[] = ['RESCHEDULE', 'CANCEL', 'MARK_EN_ROUTE', 'MARK_ARRIVED'];

function ownText(
  from: Record<string, unknown>,
  key: string,
  longest = MAX_TEXT,
): string | undefined {
  if (!Object.hasOwn(from, key)) return undefined;
  const value = from[key];
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  return text === '' || text.length > longest ? undefined : text;
}

/** The stated zone, read as untrusted: an own string of at most 64 characters, else none. */
function zoneTextOf(raw: Record<string, unknown>): string | null {
  const value = Object.hasOwn(raw, 'time_zone') ? raw.time_zone : undefined;
  return typeof value === 'string' && value !== '' && value.length <= 64 ? value : null;
}

/** The server's allowance as an allowlist: only the exact words, once each; anything else is dropped. */
export function allowedActionsOf(raw: Record<string, unknown>): readonly AppointmentAction[] {
  const value = Object.hasOwn(raw, 'allowed_actions') ? raw.allowed_actions : undefined;
  if (!Array.isArray(value)) return Object.freeze([]);
  const found = new Set<AppointmentAction>();
  for (const word of value as unknown[]) {
    if (typeof word === 'string' && ACTIONS.includes(word)) found.add(word as AppointmentAction);
  }
  return Object.freeze([...found]);
}

/** The customer section as an allowlist; null when absent or when it holds none of the three fields. */
export function disclosureOf(raw: Record<string, unknown>): Disclosure | null {
  const section = Object.hasOwn(raw, 'customer_disclosure') ? raw.customer_disclosure : undefined;
  if (typeof section !== 'object' || section === null || Array.isArray(section)) return null;
  const from = section as Record<string, unknown>;
  const address = ownText(from, 'address', MAX_ADDRESS);
  const contactName = ownText(from, 'contact_name');
  const contactPhone = ownText(from, 'contact_phone');
  if (address === undefined && contactName === undefined && contactPhone === undefined) return null;
  return Object.freeze({ address, contactName, contactPhone });
}

/**
 * A technician read (`TechnicianAppointmentResponse`, with the server's words) or a command's answer
 * (`AppointmentResponse`, which states none: no word is then offered until the next read).
 */
export function toView(
  appointment: TechnicianAppointmentResponse | AppointmentResponse,
): AppointmentView {
  // `allowed_actions` is in the contract since FIX-FUL-007; it is still read through the allowlist (an
  // unknown word is dropped), and the optional disclosure section is read from the raw body (OD-W4-09)
  const raw = appointment as unknown as Record<string, unknown>;
  const disclosure = disclosureOf(raw);
  const unavailable =
    disclosure === null &&
    Object.hasOwn(raw, 'customer_disclosure_status') &&
    raw.customer_disclosure_status === 'UNAVAILABLE';
  return Object.freeze({
    id: appointment.id,
    state: appointment.state,
    startsAt: appointment.window_starts_at,
    endsAt: appointment.window_ends_at,
    version: appointment.version,
    requestId: appointment.service_request_id,
    allowed: allowedActionsOf(raw),
    disclosure,
    ...(unavailable ? { disclosureUnavailable: true as const } : {}),
    timeZone: zoneTextOf(raw),
  });
}

/** Fixed copy of the Fulfillment appointment states. The screen says what the state is, never why. */
export const STATE_COPY: Readonly<Record<string, string>> = Object.freeze({
  UNSCHEDULED: 'Not scheduled yet.',
  SCHEDULED: 'Scheduled.',
  CONFIRMED: 'Confirmed.',
  EN_ROUTE: 'Marked en route.',
  ARRIVED: 'Marked arrived.',
  RESCHEDULED: 'Rescheduled. A new window replaces this one.',
  CANCELLED: 'Cancelled.',
  NO_SHOW: 'Recorded as a no-show.',
});
export const STATE_FALLBACK = 'Fixora reports a status this app does not recognise.';

export function stateCopy(state: string): string {
  return Object.hasOwn(STATE_COPY, state) ? (STATE_COPY[state] ?? STATE_FALLBACK) : STATE_FALLBACK;
}

export type ScheduleAnswer =
  | { readonly kind: 'appointments'; readonly appointments: readonly AppointmentView[] }
  /** The server refused the list: not a technician here, or not allowed appointments. */
  | { readonly kind: 'refused' };

/** One poll. A 403 is a refusal state; every other failure stays a failure. */
export async function loadAppointments(
  api: Reader,
  correlationId: string,
): Promise<ApiResult<ScheduleAnswer>> {
  const answer = await api.call('listMyAppointments', { correlationId });
  if (answer.ok) {
    return {
      ...answer,
      data: { kind: 'appointments', appointments: answer.data.appointments.map(toView) },
    };
  }
  if (classifyFailure(answer.failure) === 'forbidden') {
    return { ok: true, status: 200, replayed: false, correlationId, data: { kind: 'refused' } };
  }
  return answer;
}

/**
 * One appointment, through the technician's own read (FIX-FUL-007 D-5): the server proves the caller is
 * the technician of the appointment's live assignment, so a refusal is the answer and nothing is
 * looked up in a list instead.
 */
export async function loadAppointment(
  api: Reader,
  appointmentId: string,
  correlationId: string,
): Promise<ApiResult<AppointmentView>> {
  const one = await api.call('getTechnicianAppointment', {
    params: { appointmentId },
    correlationId,
  });
  return one.ok ? { ...one, data: toView(one.data) } : one;
}
