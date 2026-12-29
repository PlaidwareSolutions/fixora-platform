import { assertPartnerBody } from '@fixora/domain-ecosystem/application';
import type { AppEnvironment } from '@fixora/platform-config';
import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import {
  INTEGRATION_WEBHOOK_NOT_ACCEPTED,
  type SecretKeyring,
  TEST_RECEIVER_PARTNER,
  assertPartnerComposition,
  verifySignature,
} from '@fixora/platform-integrations';
import {
  type VerifiedWebhook,
  WEBHOOK_PAYLOAD_INVALID,
  WEBHOOK_SIGNATURE_INVALID,
  type WebhookVerifier,
  isWebhookProvider,
  isWebhookVerifier,
  webhookPath,
} from '@fixora/platform-webhooks';
import { isRecord } from '@fixora/shared-types';

import { type RouteDefinition, defineRoute } from '../http/router.js';

/**
 * The owning domain's record of a verified partner delivery (FIX-ECO-002 builds Ecosystem's
 * `RecordInboundWebhook`; OD-W10-10 A). Both methods run in the receipt's transaction.
 *
 * - `accepting` answers whether the partner's integration accepts deliveries now (active, not
 *   disabled). When it answers false the delivery is refused retryably and **no receipt marker is
 *   left** (FIX-ECO-006 plan D-13), so the partner's later retry is applied once it accepts again.
 * - `record` records the event and applies it to `ecosystem` state only; a thrown error rolls the
 *   receipt back and the partner retries (FIX-API-005 D7).
 */
export interface IntegrationWebhookRecorder {
  accepting(transaction: Transaction): Promise<boolean>;
  record(transaction: Transaction, event: VerifiedWebhook): Promise<void>;
}

/** One composed partner ingress. */
export interface IntegrationWebhookComposition {
  /** The partner label: the path segment of `/webhooks/integrations/<partner>` (FIX-ECO-001 `partners.partner_key`). */
  readonly partner: string;
  /** The adapter the partner's integration uses (`scripted-partner` is refused in Production). */
  readonly adapterKey: string;
  /** The partner adapter's inbound verifier (`signaturesEqual`, its own scheme, secret and tolerance). */
  readonly verifier: WebhookVerifier;
  readonly recorder: IntegrationWebhookRecorder;
}

function isComposition(value: unknown): value is IntegrationWebhookComposition {
  return (
    isRecord(value) &&
    isWebhookProvider(value.partner) &&
    typeof value.adapterKey === 'string' &&
    isWebhookVerifier(value.verifier) &&
    isRecord(value.recorder) &&
    typeof value.recorder.accepting === 'function' &&
    typeof value.recorder.record === 'function'
  );
}

/**
 * The partner webhook ingress (FIX-ECO-006 plan D-13; FIX-API-005; API spec section 22). With
 * compositions: one `signature` route per partner at `/webhooks/integrations/<partner>`,
 * authenticated by the partner's verifier only; the pipeline verifies the delivery before any
 * statement and deduplicates it by the partner's event id under the marker source
 * `integrations.<partner>`, so two partners' event ids never collide. **Without a composition there
 * is no route**: every delivery under `/webhooks/integrations/` is refused as not found before any
 * statement (fail closed; OD-W10-10 A), as the payments ingress does. A Production composition that
 * names the scripted partner or the test receiver fails here, at start (plan D-14).
 */
export function integrationWebhookRoutes(
  compositions: readonly IntegrationWebhookComposition[] | undefined,
  environment: AppEnvironment,
): RouteDefinition[] {
  if (compositions === undefined) return [];
  if (!Array.isArray(compositions) || !compositions.every(isComposition)) {
    throw new TypeError(
      'integrationWebhookRoutes: each composition needs { partner, adapterKey, verifier, recorder } with a partner label, a WebhookVerifier and a recorder with accepting and record',
    );
  }
  const partners = compositions.map((composition) => composition.partner);
  if (new Set(partners).size !== partners.length) {
    throw new TypeError('integrationWebhookRoutes: a partner is composed once');
  }
  assertPartnerComposition(environment, [
    ...partners,
    ...compositions.map((composition) => composition.adapterKey),
  ]);
  return compositions.map(({ partner, verifier, recorder }) =>
    defineRoute({
      method: 'POST',
      path: webhookPath('integrations', partner),
      operationId: `receiveIntegrationWebhook.${partner}`,
      auth: 'signature',
      body: 'raw',
      webhook: { namespace: 'integrations', provider: partner, verifier },
      handle: async ({ webhook, transaction }) => {
        if (webhook === undefined || transaction === undefined) {
          // the pipeline gives both on every signature route; fail closed if it ever does not
          throw new Error(
            'an integration webhook was reached without its verified event or transaction',
          );
        }
        // refused retryably and rolled back with the receipt: no marker is left (plan D-13)
        if (!(await recorder.accepting(transaction))) {
          throw new AppError(INTEGRATION_WEBHOOK_NOT_ACCEPTED);
        }
        await recorder.record(transaction, webhook);
        return { status: 202, data: { event_id: webhook.eventId, duplicate: false } };
      },
    }),
  );
}

/**
 * The Staging test receiver (FIX-ECO-006 plan D-17; OD-W10-16 A): a partner composition on the
 * Staging API itself, at `/webhooks/integrations/fixora-test-receiver`, that verifies Fixora's own
 * outbound `fixora-v1` signature with the test endpoint's signing secrets and records nothing beyond
 * the receipt marker. The scripted partner's outbound deliveries reach it through its public HTTPS
 * address and the same destination guard, with no exception. Composed only while FIX-VS-012 Part 2b's
 * switch is on, with an owner-set `INTEGRATION_SECRET_*` variable; refused in Production.
 *
 * Its verifier reads what Fixora sends: the partner contract, version 1, through the contract's own
 * check (`assertPartnerBody`). The signature, with its time window, is checked first, exactly as
 * `createSignedWebhookVerifier` does, so an unsigned request learns nothing about its body. That
 * shared verifier reads the other direction, a partner's callback (`{ type, data }`), which this
 * receiver refuses.
 */
function testReceiverVerifier(options: {
  readonly keyring: SecretKeyring;
  readonly now: () => Date;
}): WebhookVerifier {
  return Object.freeze<WebhookVerifier>({
    verify({ rawBody, header }) {
      const eventId = verifySignature({
        header,
        body: rawBody,
        keyring: options.keyring,
        now: options.now(),
      });
      if (eventId === undefined) return Promise.reject(new AppError(WEBHOOK_SIGNATURE_INVALID));
      try {
        const body: unknown = JSON.parse(Buffer.from(rawBody).toString('utf8'));
        assertPartnerBody(body);
        return Promise.resolve({ eventId, eventType: body.event_type, payload: { ...body.data } });
      } catch {
        return Promise.reject(new AppError(WEBHOOK_PAYLOAD_INVALID));
      }
    },
  });
}

/** The test receiver as a partner composition: every verified delivery is taken, nothing is recorded. */
export function testReceiverComposition(options: {
  readonly keyring: SecretKeyring;
  readonly now: () => Date;
}): IntegrationWebhookComposition {
  return Object.freeze({
    partner: TEST_RECEIVER_PARTNER,
    adapterKey: TEST_RECEIVER_PARTNER,
    verifier: testReceiverVerifier(options),
    recorder: Object.freeze({
      accepting: () => Promise.resolve(true),
      record: () => Promise.resolve(),
    }),
  });
}
