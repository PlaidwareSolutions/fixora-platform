/**
 * What the tracking screen shows of an appointment (FIX-HO-009 D2, D4): a field allowlist over the
 * server's `AppointmentResponse` and a total table from the server's state to an outcome. The
 * client holds no number, no rule and no time of its own: the window is the server's, shown as it
 * arrived; an unknown state is neutral; an action exists only when the server's answer lists it.
 * The one thing read from the device's clock is that a window is over (`isOver`), for the words only.
 */
export type AppointmentOutcome =
  | 'unscheduled'
  | 'scheduled'
  | 'enroute'
  | 'arrived'
  | 'replaced'
  | 'cancelled'
  | 'closed'
  | 'neutral';

const OUTCOMES: Readonly<Record<string, AppointmentOutcome>> = Object.freeze({
  UNSCHEDULED: 'unscheduled',
  SCHEDULED: 'scheduled',
  CONFIRMED: 'scheduled',
  // FIX-HO-010: the two progress words come from the appointment's own state and nothing else
  EN_ROUTE: 'enroute',
  ARRIVED: 'arrived',
  RESCHEDULED: 'replaced',
  CANCELLED: 'cancelled',
  NO_SHOW: 'closed',
});

export function appointmentOutcomeOf(state: unknown): AppointmentOutcome {
  if (typeof state !== 'string' || !Object.hasOwn(OUTCOMES, state)) return 'neutral';
  return OUTCOMES[state] ?? 'neutral';
}

/** The visit is under way (the server says so): the screen shows progress, never an action. */
export const isUnderway = (outcome: AppointmentOutcome): boolean =>
  outcome === 'enroute' || outcome === 'arrived';

/** Only a scheduled appointment can be changed; every other outcome shows no action whatever the server lists. */
export const canChange = (outcome: AppointmentOutcome): boolean => outcome === 'scheduled';

export interface ArrivalWindow {
  readonly startsAt: string;
  readonly endsAt: string;
}

/** The window has ended by the device's clock. It changes words only: the visit stays as the server says. */
export const isOver = (window: ArrivalWindow | undefined, now: number = Date.now()): boolean =>
  window !== undefined && Date.parse(window.endsAt) <= now;

/**
 * The actions the server's answer allows. PROVISIONAL (hand-off H-1): `AppointmentResponse` does not
 * carry this yet, as `booking_offer` did not in FIX-HO-008. It is read as `unknown`; with no such
 * field, or any malformed part, there is no action at all. The client lists nothing itself: the
 * replacement windows and the cancellation reasons are the server's.
 */
export interface Allowance {
  readonly reschedule: readonly ArrivalWindow[];
  readonly cancel: readonly string[];
}

export const NO_ALLOWANCE: Allowance = Object.freeze({ reschedule: [], cancel: [] });

export interface AppointmentView {
  readonly id: string;
  readonly outcome: AppointmentOutcome;
  readonly window: ArrivalWindow | undefined;
  readonly allowance: Allowance;
  /** FIX-FUL-006 review m7: the server's zone of the request's region; `undefined` when unknown. */
  readonly timeZone?: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CODE = /^[A-Z0-9_]{1,64}$/;
const MAX_LISTED = 50;

/** A zone the browser can format in; anything else is no zone (the device's zone is named instead). */
function isZone(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const instant = (value: unknown): number | undefined => {
  if (typeof value !== 'string' || value.length > 40) return undefined;
  const at = Date.parse(value);
  return Number.isNaN(at) ? undefined : at;
};

function readWindow(raw: unknown, startKey: string, endKey: string): ArrivalWindow | undefined {
  if (!isRecord(raw)) return undefined;
  const start = instant(raw[startKey]);
  const end = instant(raw[endKey]);
  if (start === undefined || end === undefined || end <= start) return undefined;
  return { startsAt: raw[startKey] as string, endsAt: raw[endKey] as string };
}

/**
 * A list the server gave, or `undefined` when it is not a list, is over the cap, has any malformed
 * item or repeats an item (the whole list is dropped; the other list is unaffected).
 */
function readList<T>(
  raw: unknown,
  item: (one: unknown) => T | undefined,
  keyOf: (read: T) => string,
): readonly T[] | undefined {
  if (!Array.isArray(raw) || raw.length > MAX_LISTED) return undefined;
  const out: T[] = [];
  const seen = new Set<string>();
  for (const one of raw as unknown[]) {
    const read = item(one);
    if (read === undefined) return undefined;
    const key = keyOf(read);
    if (seen.has(key)) return undefined;
    seen.add(key);
    out.push(read);
  }
  return out;
}

export function readAllowance(raw: unknown): Allowance {
  if (!isRecord(raw)) return NO_ALLOWANCE;
  const reschedule = readList(
    isRecord(raw.reschedule) ? raw.reschedule.windows : undefined,
    (w) => readWindow(w, 'starts_at', 'ends_at'),
    (w) => `${w.startsAt}|${w.endsAt}`,
  );
  const cancel = readList(
    isRecord(raw.cancel) ? raw.cancel.reason_codes : undefined,
    (c) => (typeof c === 'string' && CODE.test(c) ? c : undefined),
    (c) => c,
  );
  return Object.freeze({ reschedule: reschedule ?? [], cancel: cancel ?? [] });
}

/**
 * The appointment of the request on screen, or `undefined` (shown as neutral). It must belong to
 * that request: an answer for another request is never shown.
 */
export function readAppointment(raw: unknown, requestId: string): AppointmentView | undefined {
  if (!isRecord(raw)) return undefined;
  const { id, service_request_id, state } = raw;
  if (typeof id !== 'string' || !UUID.test(id) || typeof state !== 'string') return undefined;
  if (typeof service_request_id !== 'string' || service_request_id !== requestId) return undefined;
  const outcome = appointmentOutcomeOf(state);
  return Object.freeze({
    id,
    outcome,
    window: readWindow(raw, 'window_starts_at', 'window_ends_at'),
    allowance: canChange(outcome) ? readAllowance(raw.allowed_actions) : NO_ALLOWANCE,
    ...(isZone(raw.time_zone) ? { timeZone: raw.time_zone } : {}),
  });
}
