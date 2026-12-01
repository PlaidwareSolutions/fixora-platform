import { randomUUID } from 'node:crypto';

import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import { ECOSYSTEM_INTEGRATION_NOT_FOUND } from '../../domain/errors/ecosystem-errors.js';
import { ECOSYSTEM_DELIVERY_NOT_PERMITTED } from '../../domain/errors/ecosystem-rule-errors.js';
import { INTEGRATION_WEBHOOK_ENDPOINT_NOT_FOUND } from '../../domain/errors/integration-errors.js';
import {
  assertDeliveryCreatable,
  isOperatingIntegration,
} from '../../domain/state-machines/invariant-rules.js';
import { isUuid } from '../../domain/value-objects/checks.js';
import { type WebhookDeliveryDto, toWebhookDeliveryDto } from '../queries/dto.js';
import {
  type CommandResult,
  type EcosystemRuntime,
  auditChange,
  frozen,
  observed,
  readId,
  requestInvalid,
  userActor,
} from './runtime.js';

/**
 * `SendTestDelivery` (FIX-MGMT-009 Part 2; the FIX-ECO-004 D-5 hand-off): the only producer of a
 * `WEBHOOK_TEST` delivery. A staff member asks for one test delivery to one unretired endpoint of an
 * operating integration; the command creates one `PENDING` delivery through the delivery repository,
 * in the caller's transaction, under the partner's CURRENT `WEBHOOK_TEST` entitlement read `FOR SHARE`
 * (the delivery consumers' rule, OD-W10-12 A), and one audit row. It never calls the partner: the
 * integration lane sends it like any other delivery, and rechecks the integration and the
 * entitlement before every attempt.
 *
 * No canonical event exists for a test (FIX-ECO-004 D-5: it is a partner-contract event only), so
 * nothing enters the outbox and nothing is handed to the transition sink. The delivery's
 * `source_event_id` is a fresh uuid for each action (the partner contract's `event_id` for
 * `WEBHOOK_TEST`); `subject_integration_id` is the integration under test and `source_occurred_at`
 * the instant of the action. A replay of the same request is the HTTP idempotency layer's: it answers
 * the stored delivery and this command does not run again. Nothing here moves the integration, so it
 * takes no `expected_version` (as `SyncExternalCatalog`, FIX-ECO-002 D-7).
 */
export const TEST_DELIVERY_REQUESTED_ACTION = 'ecosystem.webhook-test.requested';

/** The exposable key this command creates, and the only one. */
export const TEST_EVENT_KEY = 'WEBHOOK_TEST';

export interface SendTestDeliveryInput {
  readonly actor: unknown;
  readonly integrationId: unknown;
  readonly webhookEndpointId: unknown;
}

export function sendTestDeliveryCommand(
  runtime: EcosystemRuntime,
  tx: Transaction,
  input: SendTestDeliveryInput,
): Promise<CommandResult<WebhookDeliveryDto>> {
  const name = 'SendTestDelivery';
  const actor = userActor(input.actor, name);
  const id = readId(input.integrationId, 'integration_id');
  return observed(runtime, name, { type: 'Integration', id }, async () => {
    if (!isUuid(input.webhookEndpointId)) throw requestInvalid(['webhook_endpoint_id']);
    const endpointId = input.webhookEndpointId;
    // read without a lock, as the delivery consumers read it: a disable that commits meanwhile is
    // caught by the lane's gate before the attempt (review N1)
    const integration = await runtime.integrations.loadIntegration(tx, id);
    if (integration === undefined) throw new AppError(ECOSYSTEM_INTEGRATION_NOT_FOUND);
    const endpoint = (await runtime.integrations.listWebhookEndpoints(tx, id)).find(
      (e) => e.id === endpointId,
    );
    // a retired endpoint receives nothing (FIX-ECO-004 D-11), so it is not offered for a test
    if (endpoint?.retiredAt !== null) {
      throw new AppError(INTEGRATION_WEBHOOK_ENDPOINT_NOT_FOUND);
    }
    // the delivery lane would refuse it before sending: refuse it here, before any row is written
    if (!isOperatingIntegration(integration.state)) {
      throw new AppError(ECOSYSTEM_DELIVERY_NOT_PERMITTED, {
        details: { reason: 'INTEGRATION_NOT_OPERATING' },
      });
    }
    // the partner's current entitlement, read FOR SHARE in this transaction (OD-W10-12 A)
    const entitlement = await runtime.entitlements.findCurrentEntitlement(
      tx,
      integration.partnerId,
      TEST_EVENT_KEY,
      { lock: 'share' },
    );
    if (entitlement === undefined) {
      throw new AppError(ECOSYSTEM_DELIVERY_NOT_PERMITTED, {
        details: { reason: 'ENTITLEMENT_NOT_CURRENT' },
      });
    }
    const candidate = {
      partnerId: integration.partnerId,
      eventType: TEST_EVENT_KEY,
      partnerEntitlementId: entitlement.id,
    } as const;
    assertDeliveryCreatable(candidate, entitlement);
    const { delivery } = await runtime.deliveries.createDeliveryForEvent(tx, {
      ...candidate,
      integrationId: integration.id,
      webhookEndpointId: endpoint.id,
      sourceEventId: randomUUID(),
      subjectIntegrationId: integration.id,
      sourceOccurredAt: runtime.clock(),
    });
    await auditChange(runtime, tx, {
      actor,
      action: TEST_DELIVERY_REQUESTED_ACTION,
      resource: { type: 'integration', id: integration.id },
      before: null,
      after: {
        webhook_delivery_id: delivery.id,
        webhook_endpoint_id: endpoint.id,
        event_type: TEST_EVENT_KEY,
        state: delivery.state,
      },
    });
    return frozen('created', delivery.id, toWebhookDeliveryDto(delivery));
  });
}
