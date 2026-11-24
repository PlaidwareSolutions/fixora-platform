import {
  type ApiClient,
  type ApiResult,
  type CommandOutcome,
  type Intent,
  type RunCommandOptions,
  type SetAvailabilityRequest,
  type TechnicianResponse,
  classifyFailure,
  runCommand,
} from '@fixora/api-client';
import type { SessionController } from '@fixora/auth-client';

import type { ActionIntent } from './action-intents';
import { parseUtcInput, toUtcInput } from './time';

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
type Renewal = Pick<SessionController, 'withRenewal'>;

export interface AvailabilityView {
  readonly technicianId: string;
  readonly version: number;
  readonly windows: readonly { readonly startsAt: string; readonly endsAt: string }[];
}

/** One row of the editor: the two `datetime-local` texts, read as UTC. */
export interface DraftRow {
  readonly start: string;
  readonly end: string;
}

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
  return view.windows.map((w) => ({ start: toUtcInput(w.startsAt), end: toUtcInput(w.endsAt) }));
}

export type SaveBuild =
  | { readonly ok: true; readonly payload: SetAvailabilityRequest }
  | {
      readonly ok: false;
      readonly problem: 'incomplete' | 'order' | 'too_many';
      readonly row?: number;
    };

/** The complete list as the request body, or the first structural problem (1-based row for the message). */
export function buildSave(draft: readonly DraftRow[], version: number): SaveBuild {
  const windows: { starts_at: string; ends_at: string }[] = [];
  for (const [index, row] of draft.entries()) {
    if (row.start.trim() === '' && row.end.trim() === '') continue;
    const start = parseUtcInput(row.start);
    const end = parseUtcInput(row.end);
    if (start === undefined || end === undefined) {
      return { ok: false, problem: 'incomplete', row: index + 1 };
    }
    if (Date.parse(end) <= Date.parse(start))
      return { ok: false, problem: 'order', row: index + 1 };
    windows.push({ starts_at: start, ends_at: end });
  }
  if (windows.length > MAX_WINDOWS) return { ok: false, problem: 'too_many' };
  return { ok: true, payload: { expected_version: version, windows } };
}

const minuteOf = (iso: string): string => toUtcInput(iso);

/** Whether the draft differs from what the server holds (a comparison of the built lists). */
export function isDirty(draft: readonly DraftRow[], view: AvailabilityView): boolean {
  const built = buildSave(draft, view.version);
  if (!built.ok) return true;
  // both sides at the precision the editor shows (the UTC minute), so a held window with seconds is not "dirty" on load
  const held = view.windows.map((w) => `${minuteOf(w.startsAt)}|${minuteOf(w.endsAt)}`);
  const mine = built.payload.windows.map((w) => `${minuteOf(w.starts_at)}|${minuteOf(w.ends_at)}`);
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

const sessionExpired = (answer: ApiResult<unknown>): boolean =>
  !answer.ok && classifyFailure(answer.failure) === 'session_expired';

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
  return runCommand<TechnicianResponse>(
    (next) =>
      body === undefined
        ? Promise.resolve({
            ok: false as const,
            failure: { kind: 'malformed' as const, status: 0, correlationId: next.correlationId },
          })
        : session.withRenewal(
            () =>
              api.call('setMyAvailability', {
                params: { technicianId },
                body,
                idempotencyKey: next.idempotencyKey,
                correlationId: next.correlationId,
              }),
            sessionExpired,
          ),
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

export const resolvesSave = (settled: SaveSettled): boolean => settled.kind !== 'unconfirmed';
