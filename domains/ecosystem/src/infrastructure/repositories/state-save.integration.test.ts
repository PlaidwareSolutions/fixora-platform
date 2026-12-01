import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  acknowledgeDelivery,
  assertAttemptPermitted,
  dispatchDelivery,
} from '../../domain/state-machines/delivery-operations.js';
import {
  configureIntegration,
  startIntegrationTest,
} from '../../domain/state-machines/integration-operations.js';
import {
  appRejection,
  createDeliveryContext,
  createIntegration,
  newId,
  rejection,
  useTestDatabase,
} from './ecosystem.test-support.js';
import { integrationRepository as integrations } from './integration-repository.js';
import { webhookDeliveryRepository as deliveries } from './webhook-delivery-repository.js';

/**
 * FIX-ECO-003 decision D-2 against a real PostgreSQL: a state is saved only from a change an
 * operation minted, under the version the operation read (specification section 13: concurrency-
 * sensitive transitions use the aggregate version). A hand-built change is refused before any
 * statement, so nothing moves.
 */
describe('FIX-ECO-003: states are saved only through the machines', () => {
  const { inTx } = useTestDatabase(testing, { beforeAll, afterAll });

  test('an integration moves through its operations and saves; a hand-built change is refused', async () => {
    const { integration } = await inTx((tx) => createIntegration(tx));
    const forged = await rejection(
      inTx((tx) =>
        integrations.saveIntegrationState(tx, {
          id: integration.id,
          state: 'ACTIVE',
          version: integration.version,
        }),
      ),
    );
    expect(forged).toBeInstanceOf(TypeError);
    // a copy of a minted change is a new object, so it is refused too
    const minted = configureIntegration(integration).change;
    expect(
      await rejection(inTx((tx) => integrations.saveIntegrationState(tx, { ...minted }))),
    ).toBeInstanceOf(TypeError);
    expect((await inTx((tx) => integrations.loadIntegration(tx, integration.id)))?.state).toBe(
      'DRAFT',
    );

    const configured = await inTx((tx) => integrations.saveIntegrationState(tx, minted));
    expect(configured).toMatchObject({ state: 'CONFIGURED', version: integration.version + 1 });
    const testing2 = await inTx((tx) =>
      integrations.saveIntegrationState(tx, startIntegrationTest(configured).change),
    );
    expect(testing2.state).toBe('TESTING');
  });

  test('two moves decided from the same read: the second is a VERSION_CONFLICT', async () => {
    const { integration } = await inTx((tx) => createIntegration(tx));
    const first = configureIntegration(integration).change;
    const second = configureIntegration(integration).change;
    await inTx((tx) => integrations.saveIntegrationState(tx, first));
    expect(
      (await appRejection(inTx((tx) => integrations.saveIntegrationState(tx, second)))).code,
    ).toBe('VERSION_CONFLICT');
  });

  test('a delivery is dispatched and acknowledged through the machine; a forged ACKNOWLEDGED is refused', async () => {
    const { delivery, facts } = await inTx(async (tx) => {
      const c = await createDeliveryContext(tx);
      const { delivery: created } = await deliveries.createDeliveryForEvent(tx, {
        partnerId: c.partner.id,
        integrationId: c.integration.id,
        webhookEndpointId: c.endpoint.id,
        partnerEntitlementId: c.entitlement.id,
        eventType: 'INTEGRATION_DEGRADED',
        sourceEventId: newId(),
        subjectIntegrationId: c.integration.id,
        sourceOccurredAt: new Date(),
      });
      return {
        delivery: created,
        facts: {
          integration: { id: c.integration.id, state: 'ACTIVE' as const },
          entitlement: c.entitlement,
        },
      };
    });
    expect(
      await rejection(
        inTx((tx) =>
          deliveries.saveDeliveryState(tx, {
            id: delivery.id,
            state: 'ACKNOWLEDGED',
            version: delivery.version,
          }),
        ),
      ),
    ).toBeInstanceOf(TypeError);
    assertAttemptPermitted(delivery, facts);
    const sent = await inTx((tx) =>
      deliveries.saveDeliveryState(tx, dispatchDelivery(delivery).change),
    );
    expect(sent.state).toBe('SENT');
    const acknowledged = await inTx((tx) =>
      deliveries.saveDeliveryState(
        tx,
        acknowledgeDelivery(sent, { kind: 'ACKNOWLEDGED', status: 204 }).change,
      ),
    );
    expect(acknowledged).toMatchObject({ state: 'ACKNOWLEDGED', version: delivery.version + 2 });
  });
});
