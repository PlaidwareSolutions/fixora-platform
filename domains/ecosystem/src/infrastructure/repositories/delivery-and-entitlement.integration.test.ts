import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { createDeliveriesForEvent } from '../../application/commands/delivery-consumers.js';
import { entitlementRepository as entitlements } from './entitlement-repository.js';
import { integrationRepository } from './integration-repository.js';
import {
  appRejection,
  at,
  createDeliveryContext,
  createPartner,
  later,
  newId,
  refusal,
  useTestDatabase,
} from './ecosystem.test-support.js';
import { testChange } from '../../domain/state-machines/minted.test-support.js';
import { webhookDeliveryRepository as deliveries } from './webhook-delivery-repository.js';

/**
 * AC-2 of FIX-ECO-001: the PartnerEntitlement and WebhookDelivery aggregates against a real
 * PostgreSQL (decisions D-9, D-10; invariants 3 and 6; OD-W10-04 A, OD-W10-12 A).
 */
describe('FIX-ECO-001: entitlements and webhook deliveries', () => {
  const { inTx } = useTestDatabase(testing, { beforeAll, afterAll });

  test('an entitlement is granted for one of Ecosystem own events only; another domain event is refused (OD-W10-04 A)', async () => {
    const partner = await inTx((tx) => createPartner(tx));
    const granted = await inTx((tx) =>
      entitlements.grantEntitlement(tx, {
        partnerId: partner.id,
        entitlementKey: 'INTEGRATION_DEGRADED',
        grantedByUserId: newId(),
        grantReasonCode: 'SCRIPTED_TEST',
        grantedAt: at,
      }),
    );
    expect(granted).toMatchObject({
      version: 1,
      revokedAt: null,
      entitlementKey: 'INTEGRATION_DEGRADED',
    });
    await expect(
      inTx((tx) =>
        entitlements.grantEntitlement(tx, {
          partnerId: partner.id,
          entitlementKey: 'WORK_COMPLETED' as never,
          grantedByUserId: newId(),
          grantReasonCode: 'SCRIPTED_TEST',
          grantedAt: at,
        }),
      ),
    ).rejects.toThrow(/entitlementKey must be an Ecosystem event type/);
    for (const key of ['WORK_COMPLETED', 'PROPERTY_CREATED', 'TEST']) {
      const refused = await refusal(
        inTx((tx) =>
          tx.query(
            `INSERT INTO ecosystem.partner_entitlements
               (partner_id, entitlement_key, granted_by_user_id, grant_reason_code, granted_at)
             VALUES ($1, $2, gen_random_uuid(), 'SCRIPTED_TEST', now())`,
            [partner.id, key],
          ),
        ),
      );
      expect(refused.constraint, key).toBe('partner_entitlements_entitlement_key_check');
    }
  });

  test('deny by default and one current entitlement per partner and key; a revoke is written once and a re-grant is a new row', async () => {
    const partner = await inTx((tx) => createPartner(tx));
    expect(
      await inTx((tx) =>
        entitlements.findCurrentEntitlement(tx, partner.id, 'INTEGRATION_DISABLED'),
      ),
    ).toBeUndefined();
    const grant = () =>
      inTx((tx) =>
        entitlements.grantEntitlement(tx, {
          partnerId: partner.id,
          entitlementKey: 'INTEGRATION_DISABLED',
          grantedByUserId: newId(),
          grantReasonCode: 'SCRIPTED_TEST',
          grantedAt: at,
        }),
      );
    const first = await grant();
    expect(await refusal(grant())).toEqual({
      code: 'ECOSYSTEM_WRITE_CONFLICT',
      constraint: 'partner_entitlements_current_key',
    });
    const revoker = newId();
    const revoked = await inTx((tx) =>
      entitlements.revokeEntitlement(tx, {
        id: first.id,
        version: 1,
        revokedByUserId: revoker,
        revokeReasonCode: 'SCRIPTED_TEST_DONE',
        revokedAt: later(5),
      }),
    );
    expect(revoked).toMatchObject({ version: 2, revokedByUserId: revoker, revokedAt: later(5) });
    const stale = await appRejection(
      inTx((tx) =>
        entitlements.revokeEntitlement(tx, {
          id: first.id,
          version: 1,
          revokedByUserId: revoker,
          revokeReasonCode: 'AGAIN',
          revokedAt: later(6),
        }),
      ),
    );
    expect(stale.code).toBe('VERSION_CONFLICT');
    const rewritten = await refusal(
      inTx((tx) =>
        entitlements.revokeEntitlement(tx, {
          id: first.id,
          version: 2,
          revokedByUserId: revoker,
          revokeReasonCode: 'AGAIN',
          revokedAt: later(6),
        }),
      ),
    );
    expect(rewritten).toEqual({
      code: 'ECOSYSTEM_WRITE_CONFLICT',
      constraint: 'partner_entitlements_revoked_fixed',
    });
    const regrant = await grant();
    expect(regrant.id).not.toBe(first.id);
    expect(
      (
        await inTx((tx) =>
          entitlements.findCurrentEntitlement(tx, partner.id, 'INTEGRATION_DISABLED'),
        )
      )?.id,
    ).toBe(regrant.id);
    const missing = await appRejection(
      inTx((tx) =>
        entitlements.revokeEntitlement(tx, {
          id: newId(),
          version: 1,
          revokedByUserId: revoker,
          revokeReasonCode: 'X',
          revokedAt: later(1),
        }),
      ),
    );
    expect(missing.code).toBe('ECOSYSTEM_PARTNER_ENTITLEMENT_NOT_FOUND');
  });

  test('a revocation names its person, reason and instant together and not before the grant; the grant is fixed', async () => {
    const { entitlement } = await inTx((tx) => createDeliveryContext(tx));
    for (const [sql, constraint] of [
      [
        'UPDATE ecosystem.partner_entitlements SET revoked_at = now() WHERE id = $1',
        'partner_entitlements_revoked_check',
      ],
      [
        "UPDATE ecosystem.partner_entitlements SET revoked_at = granted_at - interval '1 minute', revoked_by_user_id = gen_random_uuid(), revoke_reason_code = 'X' WHERE id = $1",
        'partner_entitlements_revoked_check',
      ],
      [
        "UPDATE ecosystem.partner_entitlements SET entitlement_key = 'PARTNER_CREATED' WHERE id = $1",
        'partner_entitlements_identity_fixed',
      ],
      [
        'UPDATE ecosystem.partner_entitlements SET granted_by_user_id = gen_random_uuid() WHERE id = $1',
        'partner_entitlements_identity_fixed',
      ],
      [
        'DELETE FROM ecosystem.partner_entitlements WHERE id = $1',
        'partner_entitlements_no_delete',
      ],
    ] as const) {
      expect((await refusal(inTx((tx) => tx.query(sql, [entitlement.id])))).constraint, sql).toBe(
        constraint,
      );
    }
  });

  test('one delivery per event per endpoint: a duplicate create returns the first, writes nothing and leaves the transaction usable (invariant 3)', async () => {
    const context = await inTx((tx) => createDeliveryContext(tx));
    const sourceEventId = newId();
    const input = {
      partnerId: context.partner.id,
      integrationId: context.integration.id,
      webhookEndpointId: context.endpoint.id,
      partnerEntitlementId: context.entitlement.id,
      eventType: 'INTEGRATION_DEGRADED' as const,
      sourceEventId,
      subjectIntegrationId: context.integration.id,
      sourceOccurredAt: new Date(),
    };
    const result = await inTx(async (tx) => {
      const first = await deliveries.createDeliveryForEvent(tx, input);
      const second = await deliveries.createDeliveryForEvent(tx, { ...input, id: newId() });
      const count = await tx.query<{ n: string }>(
        'SELECT count(*)::text AS n FROM ecosystem.webhook_deliveries WHERE source_event_id = $1',
        [sourceEventId],
      );
      return { first, second, count: count.rows[0]?.n };
    });
    expect(result.first.created).toBe(true);
    expect(result.first.delivery).toMatchObject({ state: 'PENDING', version: 1 });
    expect(result.second).toEqual({ delivery: result.first.delivery, created: false });
    expect(result.count).toBe('1');
    const raw = await refusal(
      inTx((tx) =>
        tx.query(
          `INSERT INTO ecosystem.webhook_deliveries
             (partner_id, integration_id, webhook_endpoint_id, partner_entitlement_id, event_type, source_event_id)
           VALUES ($1, $2, $3, $4, 'INTEGRATION_DEGRADED', $5)`,
          [
            context.partner.id,
            context.integration.id,
            context.endpoint.id,
            context.entitlement.id,
            sourceEventId,
          ],
        ),
      ),
    );
    expect(raw).toEqual({
      code: 'DATABASE_CONSTRAINT_VIOLATION',
      constraint: 'webhook_deliveries_event_key',
    });
  });

  test('no delivery without an entitlement of its partner for its event type, nor to an endpoint of another integration (invariant 6 by key)', async () => {
    const a = await inTx((tx) => createDeliveryContext(tx, 'INTEGRATION_DEGRADED'));
    const b = await inTx((tx) => createDeliveryContext(tx, 'INTEGRATION_DEGRADED'));
    const base = {
      partnerId: a.partner.id,
      integrationId: a.integration.id,
      webhookEndpointId: a.endpoint.id,
      partnerEntitlementId: a.entitlement.id,
      eventType: 'INTEGRATION_DEGRADED' as const,
      subjectIntegrationId: a.integration.id,
      sourceOccurredAt: new Date(),
    };
    for (const [change, constraint] of [
      [{ partnerEntitlementId: b.entitlement.id }, 'webhook_deliveries_entitlement_fkey'],
      [{ eventType: 'INTEGRATION_ACTIVATED' as const }, 'webhook_deliveries_entitlement_fkey'],
      [{ webhookEndpointId: b.endpoint.id }, 'webhook_deliveries_endpoint_fkey'],
      [
        { integrationId: b.integration.id, webhookEndpointId: b.endpoint.id },
        'webhook_deliveries_integration_fkey',
      ],
    ] as const) {
      const refused = await refusal(
        inTx((tx) =>
          deliveries.createDeliveryForEvent(tx, { ...base, ...change, sourceEventId: newId() }),
        ),
      );
      expect(refused, JSON.stringify(change)).toEqual({
        code: 'ECOSYSTEM_WRITE_REJECTED',
        constraint,
      });
    }
    const event = await refusal(
      inTx((tx) =>
        tx.query(
          `INSERT INTO ecosystem.webhook_deliveries
             (partner_id, integration_id, webhook_endpoint_id, partner_entitlement_id, event_type, source_event_id)
           VALUES ($1, $2, $3, $4, 'WORK_COMPLETED', gen_random_uuid())`,
          [a.partner.id, a.integration.id, a.endpoint.id, a.entitlement.id],
        ),
      ),
    );
    expect(event.constraint).toBe('webhook_deliveries_event_type_check');
  });

  test('a delivery state is saved by compare-and-set; what it delivers is fixed; it is never deleted', async () => {
    const c = await inTx((tx) => createDeliveryContext(tx));
    const { delivery } = await inTx((tx) =>
      deliveries.createDeliveryForEvent(tx, {
        partnerId: c.partner.id,
        integrationId: c.integration.id,
        webhookEndpointId: c.endpoint.id,
        partnerEntitlementId: c.entitlement.id,
        eventType: 'INTEGRATION_DEGRADED',
        sourceEventId: newId(),
        subjectIntegrationId: c.integration.id,
        sourceOccurredAt: new Date(),
      }),
    );
    const sent = await inTx((tx) =>
      deliveries.saveDeliveryState(tx, testChange({ id: delivery.id, state: 'SENT', version: 1 })),
    );
    expect(sent).toMatchObject({ state: 'SENT', version: 2 });
    expect(
      (
        await appRejection(
          inTx((tx) =>
            deliveries.saveDeliveryState(
              tx,
              testChange({
                id: delivery.id,
                state: 'ACKNOWLEDGED',
                version: 1,
              }),
            ),
          ),
        )
      ).code,
    ).toBe('VERSION_CONFLICT');
    expect(
      (
        await appRejection(
          inTx((tx) =>
            deliveries.saveDeliveryState(
              tx,
              testChange({ id: newId(), state: 'SENT', version: 1 }),
            ),
          ),
        )
      ).code,
    ).toBe('ECOSYSTEM_WEBHOOK_DELIVERY_NOT_FOUND');
    for (const [sql, constraint] of [
      [
        "UPDATE ecosystem.webhook_deliveries SET state = 'DELIVERED' WHERE id = $1",
        'webhook_deliveries_state_check',
      ],
      [
        'UPDATE ecosystem.webhook_deliveries SET source_event_id = gen_random_uuid() WHERE id = $1',
        'webhook_deliveries_identity_fixed',
      ],
      ['DELETE FROM ecosystem.webhook_deliveries WHERE id = $1', 'webhook_deliveries_no_delete'],
    ] as const) {
      expect((await refusal(inTx((tx) => tx.query(sql, [delivery.id])))).constraint, sql).toBe(
        constraint,
      );
    }
    expect((await inTx((tx) => deliveries.loadDelivery(tx, delivery.id)))?.state).toBe('SENT');
  });

  test("FIX-ECO-004 D-8: a read with { lock: 'share' } makes a concurrent revocation wait for the reader's commit", async () => {
    const partner = await inTx((tx) => createPartner(tx));
    const granted = await inTx((tx) =>
      entitlements.grantEntitlement(tx, {
        partnerId: partner.id,
        entitlementKey: 'INTEGRATION_DISABLED',
        grantedByUserId: newId(),
        grantReasonCode: 'SCRIPTED_TEST',
        grantedAt: at,
      }),
    );
    const revoke = (): Promise<unknown> =>
      inTx(async (tx) => {
        await tx.query(`SET LOCAL lock_timeout = '300ms'`);
        return entitlements.revokeEntitlement(tx, {
          id: granted.id,
          version: 1,
          revokedByUserId: newId(),
          revokeReasonCode: 'SCRIPTED_TEST_DONE',
          revokedAt: later(5),
        });
      });
    // while the reader holds the row FOR SHARE, the revocation cannot take it (lock_not_available)
    const blocked = await inTx(async (tx) => {
      const current = await entitlements.findCurrentEntitlement(
        tx,
        partner.id,
        'INTEGRATION_DISABLED',
        { lock: 'share' },
      );
      expect(current?.id).toBe(granted.id);
      return revoke().then(
        () => undefined,
        (error: unknown) => error,
      );
    });
    expect(blocked).toMatchObject({
      definition: { code: 'DATABASE_SERIALIZATION_FAILURE' },
      cause: { sqlstate: '55P03' },
    });
    // once the reader has committed, the same revocation goes through
    await expect(revoke()).resolves.toMatchObject({ version: 2 });
  });

  test('FIX-ECO-004 review round 2: more than a page of integrations created in one transaction is paged to the end, each read once', async () => {
    const partner = await inTx((tx) => createPartner(tx));
    const total = 205; // two full pages of 100 and a last one, all with one created_at (one now())
    const ids = await inTx(async (tx) => {
      const created: string[] = [];
      for (let i = 0; i < total; i += 1) {
        const integration = await integrationRepository.createIntegration(tx, {
          partnerId: partner.id,
          adapterKey: 'scripted-partner',
        });
        created.push(integration.id);
      }
      await tx.query(`UPDATE ecosystem.integrations SET state = $2 WHERE partner_id = $1`, [
        partner.id,
        'ACTIVE',
      ]);
      return created;
    });
    const [{ n }] = (
      await inTx((tx) =>
        tx.query<{ n: string }>(
          `SELECT count(DISTINCT created_at)::text AS n FROM ecosystem.integrations
           WHERE partner_id = $1`,
          [partner.id],
        ),
      )
    ).rows as [{ n: string }];
    expect(n).toBe('1');
    const granted = await inTx((tx) =>
      entitlements.grantEntitlement(tx, {
        partnerId: partner.id,
        entitlementKey: 'INTEGRATION_DEGRADED',
        grantedByUserId: newId(),
        grantReasonCode: 'SCRIPTED_TEST',
        grantedAt: at,
      }),
    );
    expect(granted.revokedAt).toBeNull();
    const read: string[] = [];
    let pages = 0;
    const result = await inTx((tx) =>
      createDeliveriesForEvent(
        {
          entitlements,
          integrations: {
            loadIntegration: integrationRepository.loadIntegration.bind(integrationRepository),
            listWebhookEndpoints:
              integrationRepository.listWebhookEndpoints.bind(integrationRepository),
            listOperatingIntegrations: async (t, query) => {
              pages += 1;
              if (pages > 10) throw new Error('the paging does not end');
              const page = await integrationRepository.listOperatingIntegrations(t, query);
              read.push(...page.map((integration) => integration.id));
              return page;
            },
          },
          deliveries,
          logger: { info: () => undefined } as never,
          counter: { add: () => undefined },
        },
        tx,
        'INTEGRATION_DEGRADED',
        {
          event_id: newId(),
          event_type: 'fixora.ecosystem.integration_degraded',
          occurred_at: at.toISOString(),
          payload: { partner_id: partner.id, integration_id: ids[0] },
        } as never,
      ),
    );
    expect(result).toEqual({ effect: 'skipped', created: 0 }); // no endpoint registered
    expect(pages).toBe(3);
    expect(read).toHaveLength(total);
    expect(new Set(read).size).toBe(total);
    expect([...read].sort()).toEqual([...ids].sort());
  });
});
