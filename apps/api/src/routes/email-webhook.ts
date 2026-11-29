import type { Transaction } from '@fixora/platform-database';
import { type EmailDeliveryFact, readEmailDeliveryFact } from '@fixora/platform-notifications';
import { type WebhookVerifier, isWebhookVerifier, webhookPath } from '@fixora/platform-webhooks';
import { isRecord } from '@fixora/shared-types';

import { type RouteDefinition, defineRoute } from '../http/router.js';

/**
 * What the bootstrap composes once the email channel is switched on (FIX-ENG-006 plan D-4, D-8):
 * the provider label (the path segment of `/webhooks/messaging/<provider>`), the provider adapter's
 * verifier, and the owning domain's record of a delivery fact, run in the receipt's transaction.
 */
export interface EmailWebhookComposition {
  readonly provider: string;
  readonly verifier: WebhookVerifier;
  readonly record: (transaction: Transaction, fact: EmailDeliveryFact) => Promise<unknown>;
}

/**
 * The email delivery webhook (`ProcessProviderDeliveryWebhook`; FIX-API-005). With a composition:
 * one `signature` route, authenticated by the provider's verifier only; the pipeline verifies
 * before any statement and deduplicates on the provider's event id (`receiveOnce`); this handler
 * reads the normalised delivery fact (only from a verified event) and hands it to Engagement's record
 * in the receipt's transaction, so a refusal (an unknown message, retryable) rolls the receipt back
 * and the provider redelivers. **Without a composition there is no route**: with `EMAIL_PROVIDER`
 * `none` (every environment on main) every delivery under `/webhooks/messaging/` is refused as not
 * found before any statement.
 */
export function emailWebhookRoutes(
  composition: EmailWebhookComposition | undefined,
): RouteDefinition[] {
  if (composition === undefined) return [];
  if (
    !isRecord(composition) ||
    typeof composition.provider !== 'string' ||
    !isWebhookVerifier(composition.verifier) ||
    typeof composition.record !== 'function'
  ) {
    throw new TypeError(
      'emailWebhookRoutes: a composition needs { provider, verifier, record } with a WebhookVerifier',
    );
  }
  const { provider, verifier, record } = composition;
  return [
    defineRoute({
      method: 'POST',
      path: webhookPath('messaging', provider),
      operationId: 'receiveEmailDeliveryWebhook',
      auth: 'signature',
      body: 'raw',
      webhook: { namespace: 'messaging', provider, verifier },
      handle: async ({ webhook, transaction }) => {
        if (webhook === undefined || transaction === undefined) {
          throw new Error('an email webhook was reached without its verified event or transaction');
        }
        const fact = readEmailDeliveryFact(webhook);
        await record(transaction, fact);
        return { status: 202, data: { event_id: fact.eventId, duplicate: false } };
      },
    }),
  ];
}
