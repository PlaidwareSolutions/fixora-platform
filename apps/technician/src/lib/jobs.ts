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

export type FoundJob =
  | { readonly kind: 'found'; readonly job: JobView }
  /** Not among the caller's jobs (not theirs, ended, unknown: one answer) or the list was refused. */
  | { readonly kind: 'absent' };

/** The caller's job for one request, from the same bounded list (D-5). */
export async function findMyJob(
  api: Reader,
  requestId: string,
  correlationId: string,
): Promise<ApiResult<FoundJob>> {
  const answer = await loadMyJobs(api, correlationId);
  if (!answer.ok) return answer;
  const job =
    answer.data.kind === 'jobs'
      ? answer.data.jobs.find((j) => j.requestId === requestId)
      : undefined;
  return {
    ...answer,
    data: job === undefined ? { kind: 'absent' } : { kind: 'found', job },
  };
}
