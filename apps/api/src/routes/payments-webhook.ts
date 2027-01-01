import type { Database, Transaction } from '@fixora/platform-database';
import {
  type PaymentWebhookFact,
  acknowledgedOnlyReason,
  payeeChangedReference,
  readPaymentWebhook,
  settleCallFromWebhook,
  unreadableEventOf,
} from '@fixora/platform-payments';
import { type WebhookVerifier, isWebhookVerifier, webhookPath } from '@fixora/platform-webhooks';
import { isRecord } from '@fixora/shared-types';

import { type RouteDefinition, defineRoute } from '../http/router.js';

/**
 * The owning domain's record of a payment webhook (FIX-COM-004 writes Commerce's): it records the
 * provider event, with the fact's `occurredAt` as the provider's own time, and applies the fact, in
 * the receipt's transaction. A delivery the domain rejects for good is recorded as rejected and
 * returns normally; a thrown error rolls the receipt back and the provider retries (FIX-API-005 D7).
 * `DUPLICATE` is an event the domain already holds: a replay that came after its receipt marker expired
 * (G-COM-006-2). It changed nothing, so the route settles nothing for it either.
 */
export interface PaymentWebhookRecorder {
  record(transaction: Transaction, delivery: PaymentWebhookFact): Promise<'RECORDED' | 'DUPLICATE'>;
  /**
   * G-COM-006-3: tells a person of a verified event the adapter cannot read, in the receipt's transaction.
   * It moves nothing. The answer says only what became of the telling, for the log.
   */
  recordUnreadable(transaction: Transaction, event: UnreadableDelivery): Promise<string>;
}

/** All that is known of an unreadable event: labels, never its content. */
export interface UnreadableDelivery {
  readonly provider: string;
  readonly eventId: string;
  readonly eventType: string;
  readonly accountReference: string;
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
  /**
   * Told, once the receipt has committed, of a verified event acknowledged and not applied, or not
   * readable (G-COM-006-3): its provider, type, id and reason only. The bootstrap logs it. Optional.
   */
  readonly acknowledged?: (event: AcknowledgedPaymentWebhook) => void;
  /**
   * G-COM-002-7: asks the provider about an account it reported as changed, after the receipt committed.
   * A step that is lost costs time only: Commerce asks again before anything depends on the answer.
   */
  readonly payeeChanged: (change: {
    readonly provider: string;
    readonly payeeReference: string;
  }) => Promise<void>;
}

/** What an acknowledged-only event is observed by: labels and ids, never its content. */
export interface AcknowledgedPaymentWebhook {
  readonly provider: string;
  readonly eventId: string;
  readonly eventType: string;
  readonly reason: string;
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
    typeof composition.recorder.recordUnreadable !== 'function' ||
    typeof composition.payeeChanged !== 'function' ||
    !isRecord(composition.database) ||
    typeof composition.database.transaction !== 'function'
  ) {
    throw new TypeError(
      'paymentWebhookRoutes: a composition needs { provider, verifier, recorder, database, payeeChanged } with a WebhookVerifier, a recorder and a database',
    );
  }
  const { provider, verifier, recorder, database, payeeChanged } = composition;
  const acknowledged =
    typeof composition.acknowledged === 'function' ? composition.acknowledged : null;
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
        // G-COM-006-3: a verified event Fixora does not apply (a refund still pending, a payout the
        // provider's own schedule made) is acknowledged: the receipt is marked, nothing is recorded
        // or changed, and the provider stops retrying it
        const observe = (eventId: string, why: string): void => {
          const observed = Object.freeze({
            provider,
            eventId,
            eventType: webhook.eventType,
            reason: why,
          });
          afterCommit(() => {
            acknowledged?.(observed);
          });
        };
        const reason = acknowledgedOnlyReason(webhook.payload);
        if (reason !== null) {
          observe(webhook.eventId, reason);
          return { status: 202, data: { event_id: webhook.eventId, duplicate: false } };
        }
        const unreadable = unreadableEventOf(webhook.payload);
        if (unreadable !== null) {
          const told = await recorder.recordUnreadable(transaction, {
            provider,
            eventType: webhook.eventType,
            ...unreadable,
          });
          observe(unreadable.eventId, `UNREADABLE_${told}`);
          return { status: 202, data: { event_id: webhook.eventId, duplicate: false } };
        }
        const payeeReference = payeeChangedReference(webhook.payload);
        if (payeeReference !== null) {
          afterCommit(() => payeeChanged({ provider, payeeReference }));
          return { status: 202, data: { event_id: webhook.eventId, duplicate: false } };
        }
        // second review B1: the join is a read on the receipt's own connection, never a second one
        const delivery = await readPaymentWebhook(transaction, webhook, provider);
        if ((await recorder.record(transaction, delivery)) === 'DUPLICATE') {
          return { status: 202, data: { event_id: delivery.eventId, duplicate: true } };
        }
        // the settlement of a call whose answer was lost is written once the receipt has committed
        afterCommit(async () => {
          await settleCallFromWebhook(database, delivery);
        });
        return { status: 202, data: { event_id: delivery.eventId, duplicate: false } };
      },
    }),
  ];
}
