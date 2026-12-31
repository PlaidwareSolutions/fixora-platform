import { type SectionValues, defineSection, field } from '@fixora/platform-config';
import type { Database } from '@fixora/platform-database';
import { isAppError } from '@fixora/platform-errors';
import { WEBHOOK_RECEIPT_WINDOW, readLastWebhookReceipt } from '@fixora/platform-idempotency';
import type { Logger } from '@fixora/platform-observability';
import {
  recordJobFailure,
  resolveJobFailure,
  resolveQuietJobFailure,
} from '@fixora/platform-outbox';
import {
  type MutatingOperation,
  REFUSED_REPORT_ALERT,
  REPORT_ARRIVAL_ALERT,
  isPaymentReportOverdue,
} from '@fixora/platform-payments';
import type { JobRunContext, JobRunResult, ScheduledJob } from '@fixora/platform-scheduler';

/**
 * G-PROD-006-5: monitoring of incoming payment reports, composed only with a payment provider. It asks the
 * provider nothing.
 *
 * - An expected report that did not arrive within the wait opens one record on the list of failed jobs. It
 *   closes when a report is accepted, never because time passed.
 * - The record of refused reports, which `fixora-api` opens, closes once no refusal came for as long as the
 *   provider sends one again and a report was accepted within that time. So a mix of refused and accepted
 *   reports leaves it open, with the time of the last refusal.
 */
export const PAYMENT_REPORT_ARRIVAL_JOB_NAME = 'commerce-check-report-arrival';

/** The interval of the other payment checks; engineering constants. */
export const PAYMENT_REPORT_ARRIVAL_SETTINGS = Object.freeze({
  intervalMs: 5 * 60_000,
  runBoundMs: 30_000,
});

export const paymentReportsSection = defineSection('payment_reports', {
  PAYMENT_REPORT_WAIT_MINUTES: field
    .integer({
      min: 10,
      max: 4_320,
      description:
        'Whole minutes a payment report may take before staff are told that it is missing, 10 minutes to 3 days; 60 is a demo value until the owner decides (OD-W11-22)',
      owner: 'FIX-PROD-006',
    })
    .withDefault(60),
});
export type PaymentReportsConfig = SectionValues<typeof paymentReportsSection.fields>;

export function createPaymentReportArrivalJob(deps: {
  readonly database: Database;
  readonly logger: Logger;
  readonly provider: string;
  /** What the provider always reports, and for how long it sends a refused report again. */
  readonly operations: readonly MutatingOperation[];
  readonly retryMs: number;
  readonly waitMinutes: number;
  readonly clock?: () => Date;
}): ScheduledJob {
  const clock = deps.clock ?? (() => new Date());
  async function run(context: JobRunContext): Promise<JobRunResult> {
    if (context.signal.aborted) return { outcome: 'interrupted', summary: {} };
    try {
      const overdue = await deps.database.transaction(async (tx) => {
        const last = await readLastWebhookReceipt(tx, `payments.${deps.provider}`, deps.retryMs);
        const missing = await isPaymentReportOverdue(tx, {
          provider: deps.provider,
          operations: deps.operations,
          lastReport: last.order,
          waitMinutes: deps.waitMinutes,
          receiptWindow: WEBHOOK_RECEIPT_WINDOW,
        });
        const { jobType, jobId, code } = REPORT_ARRIVAL_ALERT;
        if (missing) {
          await recordJobFailure(tx, {
            jobType,
            jobId,
            entityType: null,
            entityId: null,
            code,
            attemptCount: 1,
            failedAt: clock(),
            correlationId: context.correlationId,
          });
        } else if (last.order !== null) {
          await resolveJobFailure(tx, jobType, jobId);
        }
        // both are ages, so a clock that is set back cannot turn an order around
        if (last.recent) {
          await resolveQuietJobFailure(tx, {
            jobType: REFUSED_REPORT_ALERT.jobType,
            jobId: REFUSED_REPORT_ALERT.jobId,
            quietMs: deps.retryMs,
          });
        }
        return missing;
      });
      if (overdue) {
        deps.logger.error('an expected payment report is missing; staff see it under Job failures');
      }
      return { outcome: 'succeeded', summary: { overdue } };
    } catch (error) {
      const error_code = isAppError(error) ? error.code : 'INTERNAL';
      deps.logger.error('payment reports not checked; the next run tries again', { error_code });
      return { outcome: 'failed', summary: { error_code } };
    }
  }
  return Object.freeze({
    name: PAYMENT_REPORT_ARRIVAL_JOB_NAME,
    ...PAYMENT_REPORT_ARRIVAL_SETTINGS,
    run,
  });
}
