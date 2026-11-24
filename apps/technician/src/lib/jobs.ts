import {
  type ApiClient,
  type ApiResult,
  type TechnicianAssignmentListItem,
  classifyFailure,
} from '@fixora/api-client';

/**
 * "My jobs" (FIX-TECH-020 D-2 to D-5): every live assignment of the signed-in technician, offer-born
 * and staff-assigned alike, from `listMyAssignments` (FIX-FUL-007 D-7, hand-off H-2). This module reads
 * the server's list through an allowlist and decides nothing: whether a visit time may be set is the
 * server's `can_schedule` (FIX-FUL-007 H-1), the appointment is the server's `current_appointment_id`,
 * and nothing is inferred from a state word. Area level only: no address, name or contact exists here.
 */
export const JOB_OPERATIONS = Object.freeze(['listMyAssignments'] as const);

/** The contract's page size bound (`limit` 1 to 50). */
export const JOB_PAGE_SIZE = 50;
/**
 * The most pages one load reads (D-2): 200 live jobs. The screen polls, so the number of calls per
 * load is bounded (and pinned by a test); when more remain the screen says so.
 */
export const MAX_JOB_PAGES = 4;

type Reader = Pick<ApiClient, 'call'>;

export interface JobWindow {
  readonly startsAt: string;
  readonly endsAt: string;
}

/** The only fields of a job the screens read. Nothing else is copied. */
export interface JobView {
  readonly assignmentId: string;
  /** Kept for the calls that need it (the visit time, the brief link); never rendered as text. */
  readonly requestId: string;
  readonly tradeCode: string;
  readonly postalCode: string | null;
  /** The homeowner's windows (OD-W4-04 A), as the server stated them. */
  readonly windows: readonly JobWindow[];
  /** The appointment of THIS assignment the server names as current; null when none. */
  readonly appointmentId: string | null;
  /** The server's answer: the scheduling command's state rule accepts now (H-1). */
  readonly canSchedule: boolean;
  /**
   * The arrival-window length the server states for this job (the active scheduling version's value,
   * FIX-TECH-020 lead ruling); null when it states none (then no time can be offered).
   */
  readonly arrivalMinutes: number | null;
  /** The IANA zone of the job's service region as the server states it; null when unknown. */
  readonly timeZone: string | null;
}

const MAX_ARRIVAL_MINUTES = 24 * 60;

/** Read as untrusted: a whole number of minutes, at least 1 and at most a day; anything else is none. */
function arrivalOf(value: unknown): number | null {
  return typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= MAX_ARRIVAL_MINUTES
    ? value
    : null;
}

export function toJob(item: TechnicianAssignmentListItem): JobView {
  return Object.freeze({
    assignmentId: item.id,
    requestId: item.service_request_id,
    tradeCode: item.trade_code,
    postalCode: item.postal_code,
    windows: Object.freeze(
      item.availability_windows.map((w) =>
        Object.freeze({ startsAt: w.starts_at, endsAt: w.ends_at }),
      ),
    ),
    appointmentId: item.current_appointment_id,
    // read as untrusted: only the exact boolean true opens the form
    canSchedule: (item.can_schedule as unknown) === true,
    arrivalMinutes: arrivalOf(item.arrival_window_minutes as unknown),
    timeZone:
      typeof (item.time_zone as unknown) === 'string' && item.time_zone !== ''
        ? item.time_zone
        : null,
  });
}

/**
 * Unscheduled first (the server says a visit time may be set), then the rest; each group keeps the
 * server's order (oldest first). Only the order changes.
 */
export function orderJobs(jobs: readonly JobView[]): readonly JobView[] {
  return Object.freeze([
    ...jobs.filter((j) => j.canSchedule),
    ...jobs.filter((j) => !j.canSchedule),
  ]);
}

export type JobsAnswer =
  | {
      readonly kind: 'jobs';
      readonly jobs: readonly JobView[];
      /** The server holds more pages than one load reads (more than `MAX_JOB_PAGES` pages). */
      readonly more: boolean;
    }
  /** The server refused the list: not a technician here, or not allowed to read jobs. */
  | { readonly kind: 'refused' };

/**
 * One load: every page in turn (`after` = the previous `next_after`), at most `MAX_JOB_PAGES` calls.
 * A 403 is the refusal state; any other failure stays a failure (a partial list is never shown).
 */
export async function loadMyJobs(
  api: Reader,
  correlationId: string,
): Promise<ApiResult<JobsAnswer>> {
  const jobs: JobView[] = [];
  let after: string | undefined;
  for (let page = 0; page < MAX_JOB_PAGES; page += 1) {
    const answer = await api.call('listMyAssignments', {
      query: after === undefined ? { limit: JOB_PAGE_SIZE } : { limit: JOB_PAGE_SIZE, after },
      correlationId,
    });
    if (!answer.ok) {
      if (classifyFailure(answer.failure) === 'forbidden') {
        return { ok: true, status: 200, replayed: false, correlationId, data: { kind: 'refused' } };
      }
      return answer;
    }
    jobs.push(...answer.data.assignments.map(toJob));
    const next = answer.data.next_after;
    if (next === null) {
      return {
        ...answer,
        data: { kind: 'jobs', jobs: orderJobs(jobs), more: false },
      };
    }
    after = next;
  }
  return {
    ok: true,
    status: 200,
    replayed: false,
    correlationId,
    data: { kind: 'jobs', jobs: orderJobs(jobs), more: true },
  };
}

/**
 * The most pages the visit-time deep link reads to find its job (review 5a): 2,000 live jobs, far
 * beyond any technician's load; beyond it the page says the job was not found among those read
 * (a registered limit, never "not yours").
 */
export const MAX_FIND_PAGES = 40;

export type FoundJob =
  | { readonly kind: 'found'; readonly job: JobView }
  /** Not among the caller's jobs (not theirs, ended, unknown: one answer) or the list was refused. */
  | { readonly kind: 'absent' }
  /** Not among the first `MAX_FIND_PAGES` pages, and more remain: nothing is concluded. */
  | { readonly kind: 'not_reached' };

/** The caller's job for one request: every page in turn until it is found or the list ends (D-5). */
export async function findMyJob(
  api: Reader,
  requestId: string,
  correlationId: string,
): Promise<ApiResult<FoundJob>> {
  let after: string | undefined;
  for (let page = 0; page < MAX_FIND_PAGES; page += 1) {
    const answer = await api.call('listMyAssignments', {
      query: after === undefined ? { limit: JOB_PAGE_SIZE } : { limit: JOB_PAGE_SIZE, after },
      correlationId,
    });
    if (!answer.ok) {
      if (classifyFailure(answer.failure) === 'forbidden') {
        return { ok: true, status: 200, replayed: false, correlationId, data: { kind: 'absent' } };
      }
      return answer;
    }
    const item = answer.data.assignments.find((a) => a.service_request_id === requestId);
    if (item !== undefined) return { ...answer, data: { kind: 'found', job: toJob(item) } };
    if (answer.data.next_after === null) return { ...answer, data: { kind: 'absent' } };
    after = answer.data.next_after;
  }
  return { ok: true, status: 200, replayed: false, correlationId, data: { kind: 'not_reached' } };
}
