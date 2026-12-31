import { randomUUID } from 'node:crypto';

import type { Database } from '@fixora/platform-database';
import { isAppError } from '@fixora/platform-errors';
import {
  type Logger,
  type Telemetry,
  defineCounter,
  getContext,
} from '@fixora/platform-observability';
import { recordJobFailure } from '@fixora/platform-outbox';
import { REFUSED_REPORT_ALERT } from '@fixora/platform-payments';
import {
  WEBHOOK_PAYLOAD_INVALID,
  WEBHOOK_SIGNATURE_INVALID,
  type WebhookVerifier,
} from '@fixora/platform-webhooks';

import type { PaymentWebhookComposition } from '../routes/payments-webhook.js';

/**
 * G-PROD-006-5: the payment provider's verifier, watched. What it answers never changes.
 *
 * - A report without a valid signature is counted and nothing else: anybody can send one, so it opens no
 *   record and causes no statement.
 * - A correctly signed report that is refused because of its content opens one record on the list of failed jobs at once: only
 *   the holder of the webhook secret can send it. Every further one renews its last time. The worker closes
 *   it (`payment-report-arrival.ts` there), so an accepted report costs nothing here.
 * - The record is written beside the answer and never waited for. Nothing of the request is in the count,
 *   the record or a log line.
 */
export const REFUSED_REPORTS = defineCounter({
  name: 'payment_provider.reports_refused',
  unit: '1',
  description: 'Incoming payment reports refused, by reason: signature or content.',
  labels: ['reason'],
});

export interface RefusedReportDependencies {
  readonly database: Database;
  readonly logger: Logger;
  readonly telemetry: Telemetry;
  readonly clock?: () => Date;
}

/** The same webhook composition, with the refusals of its verifier watched. */
export function watchRefusedReports(
  composition: PaymentWebhookComposition,
  deps: RefusedReportDependencies,
): PaymentWebhookComposition {
  const { verifier } = composition;
  const refusals = deps.telemetry.counter(REFUSED_REPORTS);
  const clock = deps.clock ?? (() => new Date());

  async function tell(): Promise<void> {
    try {
      await deps.database.transaction((tx) =>
        recordJobFailure(tx, {
          jobType: REFUSED_REPORT_ALERT.jobType,
          jobId: REFUSED_REPORT_ALERT.jobId,
          entityType: null,
          entityId: null,
          code: REFUSED_REPORT_ALERT.code,
          attemptCount: 1,
          failedAt: clock(),
          correlationId: getContext()?.correlation_id ?? randomUUID(),
        }),
      );
    } catch {
      deps.logger.warn('the record of refused payment reports was not updated');
    }
  }

  const watched: WebhookVerifier = Object.freeze<WebhookVerifier>({
    verify: async (delivery, context) => {
      try {
        return await verifier.verify(delivery, context);
      } catch (error) {
        const code = isAppError(error) ? error.code : '';
        if (code === WEBHOOK_SIGNATURE_INVALID.code) refusals.add(1, { reason: 'signature' });
        else if (code === WEBHOOK_PAYLOAD_INVALID.code) {
          refusals.add(1, { reason: 'content' });
          void tell();
        }
        throw error;
      }
    },
  });
  return Object.freeze({ ...composition, verifier: watched });
}
