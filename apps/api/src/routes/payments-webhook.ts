import type { Database, Transaction } from '@fixora/platform-database';
import { type PaymentWebhookFact, readPaymentWebhook } from '@fixora/platform-payments';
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
   * The database the payments package joins the fact to its provider-call record with, in a
   * transaction of its own (ADR-0019 PC-4, PC-7; review A1, A5): never the receipt's transaction.
   */
  readonly database: Database;
}

/**
 * The payments webhook ingress (FIX-COM-006 Part 1, plan D-9; FIX-API-005). With a composition: one
 * `signature` route at `/webhooks/payments/<provider>`, authenticated by the provider's verifier
 * only; the pipeline verifies the delivery before any statement and deduplicates it by the provider's
 * event id (`receiveOnce`); this handler turns the verified event into a provider fact
 * (`readPaymentWebhook`, its only production caller, which joins it to its provider-call record in a
 * transaction of the payments package's own) and hands it to the owning domain's record in the
 * receipt's transaction. **Without a composition there is no route**: with no payment provider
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
      handle: async ({ webhook, transaction }) => {
        if (webhook === undefined || transaction === undefined) {
          // the pipeline gives both on every signature route; fail closed if it ever does not
          throw new Error(
            'a payment webhook was reached without its verified event or transaction',
          );
        }
        // the event is the one the pipeline's verifyDelivery registered (review C2)
        const delivery = await readPaymentWebhook(database, webhook, provider);
        await recorder.record(transaction, delivery);
        return { status: 202, data: { event_id: delivery.eventId, duplicate: false } };
      },
    }),
  ];
}
