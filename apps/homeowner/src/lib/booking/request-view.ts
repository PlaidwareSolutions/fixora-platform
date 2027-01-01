/**
 * What the request screen shows of a service request (FIX-HO-008 D3, D7): a field allowlist and a
 * total table from the server's state to an outcome. Only the server's state decides; an unknown
 * state is neutral, never a guess. The trade is shown so that a person with
 * two requests can tell them apart, as the services list does; area and version are not shown.
 */
export type Outcome =
  'matching' | 'manual' | 'none' | 'cancelled' | 'assigned' | 'scheduled' | 'neutral';

export interface RequestView {
  readonly id: string;
  readonly state: string;
  readonly outcome: Outcome;
  /** The server's code of the trade; absent when it names none. */
  readonly tradeCode: string | undefined;
  /** The home and the case the request was made for, by id; absent when the server names none. */
  readonly propertyId: string | undefined;
  readonly caseId: string | undefined;
  /**
   * The request's CURRENT appointment, as the server names it (FIX-FUL-007 D-6; closes FIX-HO-009
   * H-1): the card is found from the request, never from the address. Absent when the server names
   * none or names it malformed.
   */
  readonly currentAppointmentId: string | undefined;
  /** True only when the server says outright that there is none (`null`): never for a missing or malformed value. */
  readonly noAppointment: boolean;
  /**
   * The server says that no visit can be set any more: a technician has the job, none is booked and every
   * time the household gave is over. Worked out by the server's clock only, never here.
   */
  readonly timesPassed: boolean;
  /**
   * The reasons this person may give for cancelling the whole request now, as the server lists them
   * (G-FUL-002-1 step 1b). Empty when it lists none, or nothing readable: then nothing is offered.
   */
  readonly cancelReasons: readonly string[];
  /** A person at Fixora closed the request: the server's reason, or `null` when it tells none that is known. */
  readonly closedByFixora: ClosedByFixora | undefined;
  /**
   * The id of the question from Fixora this person can answer now (G-ID-009-4): if we should go on looking.
   * The server sends it only to them and only while it is open; the words are this app's.
   */
  readonly questionId: string | undefined;
}

export type ClosedByFixora = 'HOMEOWNER_NOT_REACHED' | 'HOMEOWNER_ASKED' | null;

const OUTCOMES: Readonly<Record<string, Outcome>> = Object.freeze({
  CREATED: 'matching',
  MATCHING: 'matching',
  OFFERING: 'matching',
  MANUAL_DISPATCH: 'manual',
  UNFULFILLED: 'none',
  CANCELLED: 'cancelled',
  ASSIGNED: 'assigned',
  SCHEDULED: 'scheduled',
});

export function outcomeOf(state: unknown): Outcome {
  if (typeof state !== 'string' || !Object.hasOwn(OUTCOMES, state)) return 'neutral';
  return OUTCOMES[state] ?? 'neutral';
}

/**
 * Whether the state can still change by itself, so the screen refreshes (FIX-HO-009 D7: an
 * assigned or scheduled request can still be rescheduled, cancelled or moved by the other side).
 */
export const changes = (outcome: Outcome): boolean =>
  outcome === 'matching' ||
  outcome === 'manual' ||
  outcome === 'assigned' ||
  outcome === 'scheduled';

/** The form of a trade code, for the request page and the services list; anything else is not shown. */
export const TRADE_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function readCancelReasons(raw: unknown): readonly string[] {
  if (typeof raw !== 'object' || raw === null) return [];
  const { cancel } = raw as Record<string, unknown>;
  if (typeof cancel !== 'object' || cancel === null) return [];
  const { reason_codes: codes } = cancel as Record<string, unknown>;
  return Array.isArray(codes) ? codes.filter((code) => typeof code === 'string') : [];
}

function readClosedByFixora(raw: unknown): ClosedByFixora | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const { reason_code: reason } = raw as Record<string, unknown>;
  return reason === 'HOMEOWNER_NOT_REACHED' || reason === 'HOMEOWNER_ASKED' ? reason : null;
}

const uuidOf = (raw: unknown): string | undefined =>
  typeof raw === 'string' && UUID.test(raw) ? raw : undefined;

const readQuestionId = (raw: unknown): string | undefined =>
  typeof raw === 'object' && raw !== null
    ? uuidOf((raw as Record<string, unknown>).question_id)
    : undefined;

export function readRequest(raw: unknown): RequestView | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const record = raw as Record<string, unknown>;
  const { id, state, trade_code: trade } = record;
  if (typeof id !== 'string' || !UUID.test(id) || typeof state !== 'string') return undefined;
  const current = Object.hasOwn(record, 'current_appointment_id')
    ? record.current_appointment_id
    : undefined;
  return Object.freeze({
    id,
    state,
    outcome: outcomeOf(state),
    tradeCode: typeof trade === 'string' && TRADE_CODE.test(trade) ? trade : undefined,
    propertyId: uuidOf(record.property_id),
    caseId: uuidOf(record.diagnostic_case_id),
    currentAppointmentId: uuidOf(current),
    noAppointment: current === null,
    timesPassed: Object.hasOwn(record, 'times_passed') && record.times_passed === true,
    cancelReasons: Object.hasOwn(record, 'allowed_actions')
      ? readCancelReasons(record.allowed_actions)
      : [],
    closedByFixora: Object.hasOwn(record, 'closed_by_staff')
      ? readClosedByFixora(record.closed_by_staff)
      : undefined,
    questionId: Object.hasOwn(record, 'question') ? readQuestionId(record.question) : undefined,
  });
}
