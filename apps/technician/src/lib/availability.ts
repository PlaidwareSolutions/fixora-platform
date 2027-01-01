import { instantOfLocal, localInputOf, localTimeProblem } from '@fixora/shared-types';
import type {
  ApiClient,
  ApiResult,
  CommandOutcome,
  Intent,
  RunCommandOptions,
  SetAvailabilityRequest,
  TechnicianResponse,
} from '@fixora/api-client';

import { type SendSession, runBound } from './owner';
import type { ActionIntent } from './action-intents';
import { saysOnlyAccount } from './refusal';

/**
 * The technician's own availability (FIX-TECH-004, OD-W4-11). Availability is Supply's intent to
 * work: it creates no assignment and no appointment (Supply invariant 5). The server owns it; this
 * module reads it, builds the complete replacement list the contract asks for, and maps the answer.
 * No lead time, minimum length or overlap rule lives here: only "is this a real minute" and "does
 * the end come after the start".
 *
 * FIX-SUP-006: the two operations are the technician-self routes (`technician.self.availability.*`),
 * which the server answers only for the caller's own technician record; the administrator routes
 * (`getTechnicianAvailability`, `setTechnicianAvailability`) refuse a technician.
 */
export const AVAILABILITY_OPERATIONS = Object.freeze([
  'getMyAvailability',
  'setMyAvailability',
] as const);

/** The contract's own bound on the list (`SetAvailabilityRequest.windows.maxItems`). */
export const MAX_WINDOWS = 200;

type Caller = Pick<ApiClient, 'call'>;
type Renewal = SendSession;

export interface AvailabilityView {
  readonly technicianId: string;
  readonly version: number;
  readonly windows: readonly { readonly startsAt: string; readonly endsAt: string }[];
}

/** An instant the server or a stored save gave, with the text it was written as in the field. */
interface GivenTime {
  readonly text: string;
  readonly iso: string;
}

/** One row of the editor: the two `datetime-local` texts, read in the zone of this device. */
export interface DraftRow {
  readonly start: string;
  readonly end: string;
  readonly givenStart?: GivenTime;
  readonly givenEnd?: GivenTime;
}

/** A window as a row that still knows the instants it was given. */
export function rowOf(startsAt: string, endsAt: string): DraftRow {
  const [start, end] = [localInputOf(startsAt), localInputOf(endsAt)];
  return {
    start,
    end,
    givenStart: { text: start, iso: startsAt },
    givenEnd: { text: end, iso: endsAt },
  };
}

/**
 * The instant of one field. A text nobody changed is the instant it was given, to the second: the field
 * shows minutes only, one text for both of two equal hours, and the device may have changed its zone.
 */
export const instantOf = (text: string, given: GivenTime | undefined): string | undefined =>
  given?.text === text ? given.iso : instantOfLocal(text);

export async function loadAvailability(
  api: Caller,
  technicianId: string,
  correlationId: string,
): Promise<ApiResult<AvailabilityView>> {
  const answer = await api.call('getMyAvailability', {
    params: { technicianId },
    correlationId,
  });
  if (!answer.ok) return answer;
  return {
    ...answer,
    data: Object.freeze({
      technicianId: answer.data.technician_id,
      version: answer.data.version,
      windows: Object.freeze(
        answer.data.windows.map((w) => Object.freeze({ startsAt: w.starts_at, endsAt: w.ends_at })),
      ),
    }),
  };
}

export function draftOf(view: AvailabilityView): readonly DraftRow[] {
  return view.windows.map((w) => rowOf(w.startsAt, w.endsAt));
}

/** The rows after the device changed its zone: a time nobody changed is written anew, a typed one stays. */
export const inZoneNow = (rows: readonly DraftRow[]): readonly DraftRow[] =>
  rows.map((row) => {
    const anew = (text: string, given: GivenTime | undefined) =>
      given?.text === text ? { text: localInputOf(given.iso), iso: given.iso } : given;
    const [givenStart, givenEnd] = [anew(row.start, row.givenStart), anew(row.end, row.givenEnd)];
    return {
      start: givenStart !== row.givenStart ? (givenStart?.text ?? '') : row.start,
      end: givenEnd !== row.givenEnd ? (givenEnd?.text ?? '') : row.end,
      ...(givenStart === undefined ? {} : { givenStart }),
      ...(givenEnd === undefined ? {} : { givenEnd }),
    };
  });

export type SaveBuild =
  | { readonly ok: true; readonly payload: SetAvailabilityRequest }
  | {
      readonly ok: false;
      readonly problem: 'incomplete' | 'skipped' | 'order' | 'too_many';
      readonly row?: number;
    };

/** The complete list as the request body, or the first structural problem (1-based row for the message). */
export function buildSave(draft: readonly DraftRow[], version: number): SaveBuild {
  const windows: { starts_at: string; ends_at: string }[] = [];
  for (const [index, row] of draft.entries()) {
    if (row.start.trim() === '' && row.end.trim() === '') continue;
    const start = instantOf(row.start, row.givenStart);
    const end = instantOf(row.end, row.givenEnd);
    if (start === undefined || end === undefined) {
      const skipped = [row.start, row.end].some((text) => localTimeProblem(text, '') !== '');
      return { ok: false, problem: skipped ? 'skipped' : 'incomplete', row: index + 1 };
    }
    if (Date.parse(end) <= Date.parse(start))
      return { ok: false, problem: 'order', row: index + 1 };
    windows.push({ starts_at: start, ends_at: end });
  }
  if (windows.length > MAX_WINDOWS) return { ok: false, problem: 'too_many' };
  return { ok: true, payload: { expected_version: version, windows } };
}

/** Whether the draft differs from what the server holds (a comparison of the built lists). */
export function isDirty(draft: readonly DraftRow[], view: AvailabilityView): boolean {
  const built = buildSave(draft, view.version);
  if (!built.ok) return true;
  // as instants: an untouched row is what the server gave, so a held window with seconds is not "dirty" on load
  const key = (start: string, end: string) =>
    `${String(Date.parse(start))}|${String(Date.parse(end))}`;
  const held = view.windows.map((w) => key(w.startsAt, w.endsAt));
  const mine = built.payload.windows.map((w) => key(w.starts_at, w.ends_at));
  return held.length !== mine.length || held.some((value, i) => value !== mine[i]);
}

/** The stored payload read back as a request body; undefined when it is not one (a damaged entry). */
export function bodyOf(
  payload: Readonly<Record<string, unknown>>,
): SetAvailabilityRequest | undefined {
  const { expected_version: version, windows } = payload;
  if (typeof version !== 'number' || !Array.isArray(windows)) return undefined;
  const list: { starts_at: string; ends_at: string }[] = [];
  for (const w of windows as unknown[]) {
    if (typeof w !== 'object' || w === null) return undefined;
    const { starts_at: s, ends_at: e } = w as Record<string, unknown>;
    if (typeof s !== 'string' || typeof e !== 'string') return undefined;
    list.push({ starts_at: s, ends_at: e });
  }
  return { expected_version: version, windows: list };
}

/** The send of one stored intent: the stored body goes out unchanged, with the stored key, on every retry. */
export function sendAvailability(
  api: Caller,
  session: Renewal,
  technicianId: string,
  intent: ActionIntent,
  options: RunCommandOptions = {},
): Promise<CommandOutcome<TechnicianResponse>> {
  const key: Intent = {
    idempotencyKey: intent.idempotencyKey,
    correlationId: intent.correlationId,
  };
  const body = bodyOf(intent.payload);
  return runBound<TechnicianResponse>(
    session,
    (next) =>
      body === undefined
        ? Promise.resolve({
            ok: false as const,
            failure: { kind: 'malformed' as const, status: 0, correlationId: next.correlationId },
          })
        : api.call('setMyAvailability', {
            params: { technicianId },
            body,
            idempotencyKey: next.idempotencyKey,
            correlationId: next.correlationId,
          }),
    { ...options, intent: key },
  );
}

export type SaveSettled =
  /** The server confirmed; the list it now holds is read again and shown. */
  | { readonly kind: 'saved' }
  /** `VERSION_CONFLICT` (the platform-database code the Supply route declares), the one code that proves the list changed since it was read. */
  | { readonly kind: 'conflict' }
  /** Any other conflict (write conflict, idempotency mismatch, unknown): not accepted, cause unclaimed, draft kept. */
  | { readonly kind: 'not_accepted' }
  | { readonly kind: 'forbidden' }
  | { readonly kind: 'invalid' }
  /** No answer could be had: NOT final, the key is kept. */
  | { readonly kind: 'unconfirmed' }
  | { readonly kind: 'failed'; readonly state: string; readonly reference: string };

const NO_ANSWER: ReadonlySet<string> = new Set([
  'timeout',
  'offline',
  'unavailable',
  'in_progress',
  'rate_limited',
  'provider_unavailable',
  'session_expired',
  // an outcome this app cannot read (malformed 2xx, ambiguous 5xx, abort) is UNKNOWN: the key stays
  'unexpected',
  'aborted',
]);

export function settleSave(outcome: CommandOutcome<TechnicianResponse>): SaveSettled {
  if (outcome.ok) return { kind: 'saved' };
  const { failure, state } = outcome;
  const code = failure.kind === 'api' ? failure.code : '';
  if (code === 'VERSION_CONFLICT') return { kind: 'conflict' };
  if (state === 'conflict') return { kind: 'not_accepted' };
  if (state === 'forbidden') return { kind: 'forbidden' };
  if (state === 'validation') return { kind: 'invalid' };
  if (NO_ANSWER.has(state)) return { kind: 'unconfirmed' };
  return { kind: 'failed', state, reference: failure.correlationId };
}

export const resolvesSave = (settled: SaveSettled): boolean =>
  settled.kind !== 'unconfirmed' && !saysOnlyAccount(settled);
