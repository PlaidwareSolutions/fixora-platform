import type { ClientState, ContractorJobReportResponse } from '@fixora/api-client';

import { minuteText } from './dates';

/**
 * The contractor job report as the screen shows it (FIX-CON-009 Part 2; OD-W5-15 option A). Pure:
 * it turns the server's answer into rows and decides which state the screen is in. It derives
 * nothing: no total, sum, share, rate, comparison, ranking, period or target, and no figure per
 * technician. Every count shown is one the server sent, under the label of its key.
 */

export type EndReason = keyof ContractorJobReportResponse['assignments']['ended_by_reason'];
export type WorkOrderState = keyof ContractorJobReportResponse['work_orders']['by_state'];

/**
 * Why an assignment ended, by name only. The tables are keyed by the OpenAPI enums (a missing key
 * does not compile) and pinned to the contract by `job-report.test.ts`, in the contract's order,
 * which is the order the screen lists them in (those with work first). No label says anything about the person who did the work.
 */
export const END_REASON_LABEL: Readonly<Record<EndReason, string>> = Object.freeze({
  REQUEST_CANCELLED: 'Request cancelled',
  STAFF_TAKEOVER: 'Taken back by Fixora',
  WORK_COMPLETED: 'Work completed',
  UNRECORDED: 'No reason recorded',
});

export const WORK_ORDER_STATE_LABEL: Readonly<Record<WorkOrderState, string>> = Object.freeze({
  // a work order is made from an offer the technician took, so nobody waits for that answer any more;
  // ACCEPTED is the technician's own start on the job
  CREATED: 'With the technician, not started yet',
  ACCEPTED: 'Started by the technician',
  TECH_REVIEW: 'Being checked by the technician',
  SCOPE_CONFIRMED: 'Work to do confirmed',
  SCHEDULED: 'Scheduled',
  EN_ROUTE: 'Technician on the way',
  ARRIVED: 'Technician arrived',
  IN_PROGRESS: 'Work in progress',
  COMPLETED: 'Work finished, waiting for the homeowner to confirm',
  // the review opens in the transaction that records the sign-off, so nobody waits for the homeowner
  CUSTOMER_REVIEW: 'Confirmed by the homeowner, not closed yet',
  CLOSED: 'Closed',
  SCOPE_CHANGE_PENDING: 'Change to the work, waiting for the homeowner',
  CUSTOMER_APPROVED: 'Change to the work, approved by the homeowner',
  CUSTOMER_REJECTED: 'Change to the work, declined by the homeowner',
  CANCELLED: 'Cancelled',
});

/** The label of a key the app does not know (a server newer than this build); never the raw key. */
export const UNKNOWN_LABEL = 'Unknown status';

export interface CountRow {
  readonly label: string;
  readonly count: number;
  /** False for a key outside the label table: shown as its own row, never dropped or merged. */
  readonly known: boolean;
}

export interface JobReport {
  /** The time the counts were read, as text in the viewer's zone. */
  readonly readAt: string;
  /** The same instant, machine-readable (ISO 8601 UTC), for the `<time>` element. */
  readonly asOf: string;
  readonly live: number;
  readonly ended: readonly CountRow[];
  readonly byState: readonly CountRow[];
  /** Every count the server sent is zero: a real answer (the company has no work yet). */
  readonly nothingYet: boolean;
}

/**
 * The rows with work before the rows at zero, each part in the contract's order. A place to look
 * first, not a ranking: no count is compared with another, and no row is left out.
 */
export function workFirst(rows: readonly CountRow[]): readonly CountRow[] {
  return [...rows.filter((row) => row.count > 0), ...rows.filter((row) => row.count === 0)];
}

const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** An ISO 8601 instant with an explicit zone, in the viewer's zone (`Nov 27, 2026, 8:05 AM CST`), or undefined. */
export function readAtText(instant: unknown): string | undefined {
  if (
    typeof instant !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(instant)
  ) {
    return undefined;
  }
  // an impossible calendar date (30 February) is refused, never rolled over into the next month
  const [year, month, day] = instant.slice(0, 10).split('-').map(Number) as [
    number,
    number,
    number,
  ];
  const calendar = new Date(Date.UTC(year, month - 1, day));
  if (calendar.getUTCMonth() !== month - 1 || calendar.getUTCDate() !== day) return undefined;
  const ms = Date.parse(instant);
  if (Number.isNaN(ms)) return undefined;
  return minuteText(ms);
}

/**
 * The rows of one counted object: every key of the table in the table's order (absent means the
 * answer is out of contract, so undefined), then each key the table does not know, in the order the
 * server sent it, labelled unknown. Any count that is not a non-negative integer refuses the answer.
 */
function rowsOf(
  table: Readonly<Record<string, string>>,
  counts: unknown,
): readonly CountRow[] | undefined {
  if (!isRecord(counts)) return undefined;
  const rows: CountRow[] = [];
  for (const [key, label] of Object.entries(table)) {
    const count = Object.hasOwn(counts, key) ? counts[key] : undefined;
    if (!isCount(count)) return undefined;
    rows.push({ label, count, known: true });
  }
  for (const [key, count] of Object.entries(counts)) {
    if (Object.hasOwn(table, key)) continue;
    if (!isCount(count)) return undefined;
    rows.push({ label: UNKNOWN_LABEL, count, known: false });
  }
  return rows;
}

/**
 * The report from the server's `data`, or undefined when it is out of contract: another company's
 * id, an unreadable time, a missing or malformed count. Nothing of a refused answer is shown.
 */
export function readJobReport(data: unknown, contractorId: string): JobReport | undefined {
  if (!isRecord(data) || data.contractor_id !== contractorId) return undefined;
  const readAt = readAtText(data.as_of);
  const { assignments, work_orders: workOrders } = data;
  if (readAt === undefined || !isRecord(assignments) || !isRecord(workOrders)) return undefined;
  const { live } = assignments;
  if (!isCount(live)) return undefined;
  const ended = rowsOf(END_REASON_LABEL, assignments.ended_by_reason);
  const byState = rowsOf(WORK_ORDER_STATE_LABEL, workOrders.by_state);
  if (ended === undefined || byState === undefined) return undefined;
  const nothingYet = live === 0 && [...ended, ...byState].every((row) => row.count === 0);
  const asOf = new Date(Date.parse(data.as_of as string)).toISOString();
  return { readAt, asOf, live, ended, byState, nothingYet };
}

/** The load as the screen sees it (the shape `useLoad` returns). */
export type ReportLoad =
  | { readonly phase: 'loading' }
  | { readonly phase: 'success'; readonly data: unknown }
  | {
      readonly phase: 'error';
      readonly state: ClientState;
      readonly failure: { readonly correlationId?: string | undefined };
    };

export type ReportDisplay =
  | { readonly kind: 'loading' }
  /** The server refused this person (403): "not available", nothing about any other company. */
  | { readonly kind: 'refused' }
  /** Any other failure, including a company over the server's technician-row bound (500). */
  | { readonly kind: 'failed'; readonly state: ClientState; readonly reference?: string }
  /** The answer arrived but is out of contract: nothing of it is shown. */
  | { readonly kind: 'unreadable' }
  | { readonly kind: 'report'; readonly report: JobReport };

/** Which state the screen shows for a load of the company's report. */
export function jobReportDisplay(load: ReportLoad, contractorId: string): ReportDisplay {
  if (load.phase === 'loading') return { kind: 'loading' };
  if (load.phase === 'error') {
    if (load.state === 'forbidden') return { kind: 'refused' };
    const reference = load.failure.correlationId;
    return reference === undefined
      ? { kind: 'failed', state: load.state }
      : { kind: 'failed', state: load.state, reference };
  }
  const report = readJobReport(load.data, contractorId);
  return report === undefined ? { kind: 'unreadable' } : { kind: 'report', report };
}

/**
 * Review fix round MINOR-1: the one funnel report of the screen, exactly these fields (the reporter
 * drops a report with any other field, so a field added here would lose the event silently).
 */
export const JOB_REPORT_VIEWED = Object.freeze({
  kind: 'funnel',
  name: 'job_report_viewed',
  route: '/jobs',
} as const);
