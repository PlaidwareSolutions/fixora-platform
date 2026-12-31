import type { Transaction } from '@fixora/platform-database';

import { assertTransaction } from './calls.js';
import { type EventOrder, isCounted } from './event-order.js';
import { type MutatingOperation, isMutatingOperation } from './ports.js';
import { REPORT_OVERDUE_SQL } from './sql.js';

/**
 * G-PROD-006-5: the two records about incoming payment reports on the list of failed jobs, which staff
 * read in the Operations app. `fixora-api` opens the second and `fixora-worker` opens the first and
 * closes both, so their names stand here. One record each, for good: the staff list shows only a uuid as
 * a record's id, and the job type tells them apart.
 */
export const REPORT_ARRIVAL_ALERT = Object.freeze({
  jobType: 'commerce-check-report-arrival',
  jobId: '00000000-0000-4000-8000-000000000065',
  code: 'PAYMENT_REPORTS_MISSING',
});
export const REFUSED_REPORT_ALERT = Object.freeze({
  jobType: 'commerce-refused-reports',
  jobId: '00000000-0000-4000-8000-000000000066',
  code: 'PAYMENT_REPORTS_REFUSED',
});

const PROVIDER = /^[a-z0-9][a-z0-9-]{0,63}$/;

export interface ReportArrivalQuestion {
  readonly provider: string;
  /** The operations the provider always reports; the adapter names them. */
  readonly operations: readonly MutatingOperation[];
  /** The order of the last accepted report; `null`: none is kept. */
  readonly lastReport: EventOrder | null;
  readonly waitMinutes: number;
  /** How long receipts are kept; `null` while they never expire. An older call says nothing. */
  readonly receiptWindow: { readonly years: number; readonly days: number } | null;
}

/**
 * Whether a call the provider accepted waits longer than `waitMinutes` for a report, while no report at
 * all was accepted since the call was claimed. Fixora's own records only. The claim is committed before the
 * provider is asked, so the call's own report always has a higher number, also when it arrives before the
 * answer. A read; it changes nothing.
 */
export async function isPaymentReportOverdue(
  tx: Transaction,
  question: ReportArrivalQuestion,
): Promise<boolean> {
  const where = 'isPaymentReportOverdue';
  assertTransaction(tx, where);
  const { provider, operations, lastReport, waitMinutes, receiptWindow } = question;
  if (!PROVIDER.test(provider)) throw new TypeError(`${where}: provider must be a provider label`);
  if (operations.length === 0 || !operations.every(isMutatingOperation)) {
    throw new TypeError(`${where}: operations must name provider operations`);
  }
  if (lastReport !== null && !isCounted(lastReport)) {
    throw new TypeError(`${where}: lastReport must be a number of the counter`);
  }
  if (!Number.isSafeInteger(waitMinutes) || waitMinutes < 1) {
    throw new TypeError(`${where}: waitMinutes must be a positive whole number`);
  }
  const result = await tx.query<{ overdue: boolean }>(REPORT_OVERDUE_SQL, [
    provider,
    [...operations],
    lastReport,
    waitMinutes,
    receiptWindow?.years ?? null,
    receiptWindow?.days ?? null,
  ]);
  return result.rows[0]?.overdue === true;
}
