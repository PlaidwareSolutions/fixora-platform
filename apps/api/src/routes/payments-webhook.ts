import type { Database, Transaction } from '@fixora/platform-database';
import {
  type PaymentWebhookFact,
  readPaymentWebhook,
  settleCallFromWebhook,
} from '@fixora/platform-payments';
import { type WebhookVerifier, isWebhookVerifier, webhookPath } from '@fixora/platform-webhooks';
import { isRecord } from '@fixora/shared-types';

import { type RouteDefinition, defineRoute } from '../http/router.js';

/**
 * The owning domain's record of a payment webhook (FIX-COM-004 writes Commerce's): it records the
 * provider event, with the fact's `occurredAt` as the provider's own time, and applies the fact, in
 * the receipt's transaction. A delivery the domain rejects for good is recorded as rejected and
 * returns normally; a thrown error rolls the receipt back and the provider retries (FIX-API-005 D7).
 */
export interface PaymentWebhookRecorder {
  record(transaction: Transaction, delivery: PaymentWebhookFact): Promise<void>;
}

/** What the bootstrap composes once a payment provider is configured (FIX-COM-006 Part 2). */
export interface PaymentWebhookComposition {
  /** The provider label: the path segment of `/webhooks/payments/<provider>`. */
  readonly provider: string;
  /** The provider adapter's verifier (`signaturesEqual`, its own scheme and secret). */
  readonly verifier: WebhookVerifier;
  readonly recorder: PaymentWebhookRecorder;
  /**
   * The database the payments package settles a call whose answer was lost with, in a transaction of
   * its own after the receipt has committed (ADR-0019 PC-5, PC-7; second review B1). The join itself
   * is a read on the receipt's transaction.
   */
  readonly database: Database;
}

/**
 * The payments webhook ingress (FIX-COM-006 Part 1, plan D-9; FIX-API-005). With a composition: one
 * `signature` route at `/webhooks/payments/<provider>`, authenticated by the provider's verifier
 * only; the pipeline verifies the delivery before any statement and deduplicates it by the provider's
 * event id (`receiveOnce`); this handler turns the verified event into a provider fact
 * (`readPaymentWebhook`, its only production caller, which joins it to its provider-call record by a
 * read on the receipt's own transaction) and hands it to the owning domain's record in the receipt's
 * transaction; a settlement of a call whose answer was lost is written after the receipt commits. **Without a composition there is no route**: with no payment provider
 * configured, every delivery under `/webhooks/payments/` is refused as not found before any statement
 * (fail closed). A composition without a recorder is refused, because a receipt marked without a
 * business record would drop the provider's event for good.
 */
export function paymentWebhookRoutes(
  composition: PaymentWebhookComposition | undefined,
): RouteDefinition[] {
  if (composition === undefined) return [];
  if (
    !isRecord(composition) ||
    !isWebhookVerifier(composition.verifier) ||
    !isRecord(composition.recorder) ||
    typeof composition.recorder.record !== 'function' ||
    !isRecord(composition.database) ||
    typeof composition.database.transaction !== 'function'
  ) {
    throw new TypeError(
      'paymentWebhookRoutes: a composition needs { provider, verifier, recorder, database } with a WebhookVerifier, a recorder and a database',
    );
  }
  const { provider, verifier, recorder, database } = composition;
  return [
    defineRoute({
      method: 'POST',
      path: webhookPath('payments', provider),
      operationId: 'receivePaymentWebhook',
      auth: 'signature',
      body: 'raw',
      webhook: { namespace: 'payments', provider, verifier },
      handle: async ({ webhook, transaction, afterCommit }) => {
        if (webhook === undefined || transaction === undefined || afterCommit === undefined) {
          // the pipeline gives all three on every signature route; fail closed if it ever does not
          throw new Error(
            'a payment webhook was reached without its verified event, transaction or after-commit step',
          );
        }
        // second review B1: the join is a read on the receipt's own connection, never a second one
        const delivery = await readPaymentWebhook(transaction, webhook, provider);
        await recorder.record(transaction, delivery);
        // the settlement of a call whose answer was lost is written once the receipt has committed
        afterCommit(async () => {
          await settleCallFromWebhook(database, delivery);
        });
        return { status: 202, data: { event_id: delivery.eventId, duplicate: false } };
      },
    }),
  ];
}
