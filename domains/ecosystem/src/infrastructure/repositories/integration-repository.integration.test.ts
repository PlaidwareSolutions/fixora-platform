import { createMemorySink } from '@fixora/platform-observability';
import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  NEEDLE_URL_HOST,
  NEEDLE_VARIABLE,
  appRejection,
  at,
  createIntegration,
  freshVariable,
  later,
  newId,
  refusal,
  useTestDatabase,
} from './ecosystem.test-support.js';
import { testChange } from '../../domain/state-machines/minted.test-support.js';
import { integrationRepository as repo } from './integration-repository.js';

/**
 * AC-2 of FIX-ECO-001: the Integration aggregate against a real PostgreSQL (decisions D-1, D-6 to
 * D-8; invariant 5; OD-W10-06 A, OD-W10-09 A). Every child write is taken under the integration
 * version; a credential reference holds a variable name, never a secret.
 */
describe('FIX-ECO-001: the integration repository', () => {
  const sink = createMemorySink();
  const { inTx, db } = useTestDatabase(testing, { beforeAll, afterAll }, sink);
  const versionOf = async (id: string) =>
    (await inTx((tx) => repo.loadIntegration(tx, id)))?.version;

  test('an integration starts in DRAFT at version 1 and is saved by compare-and-set', async () => {
    const { integration } = await inTx((tx) => createIntegration(tx));
    expect(integration).toMatchObject({
      state: 'DRAFT',
      version: 1,
      adapterKey: 'scripted-partner',
    });
    const saved = await inTx((tx) =>
      repo.saveIntegrationState(
        tx,
        testChange({ id: integration.id, state: 'CONFIGURED', version: 1 }),
      ),
    );
    expect(saved).toMatchObject({ state: 'CONFIGURED', version: 2 });
    expect(saved.stateChangedAt.getTime()).toBeGreaterThanOrEqual(
      integration.stateChangedAt.getTime(),
    );
    const stale = await appRejection(
      inTx((tx) =>
        repo.saveIntegrationState(
          tx,
          testChange({ id: integration.id, state: 'TESTING', version: 1 }),
        ),
      ),
    );
    expect(stale.code).toBe('VERSION_CONFLICT');
    expect((await inTx((tx) => repo.loadIntegration(tx, integration.id)))?.state).toBe(
      'CONFIGURED',
    );
    const missing = await appRejection(
      inTx((tx) =>
        repo.saveIntegrationState(tx, testChange({ id: newId(), state: 'TESTING', version: 1 })),
      ),
    );
    expect(missing.code).toBe('ECOSYSTEM_INTEGRATION_NOT_FOUND');
  });

  test('an unknown state, a changed adapter and a deletion are refused by the schema', async () => {
    const { integration } = await inTx((tx) => createIntegration(tx));
    for (const [sql, constraint] of [
      [
        "UPDATE ecosystem.integrations SET state = 'PAUSED' WHERE id = $1",
        'integrations_state_check',
      ],
      [
        "UPDATE ecosystem.integrations SET adapter_key = 'other' WHERE id = $1",
        'integrations_identity_fixed',
      ],
      [
        'UPDATE ecosystem.integrations SET partner_id = gen_random_uuid() WHERE id = $1',
        'integrations_identity_fixed',
      ],
      ['UPDATE ecosystem.integrations SET version = 0 WHERE id = $1', 'integrations_version_check'],
      ['DELETE FROM ecosystem.integrations WHERE id = $1', 'integrations_no_delete'],
    ] as const) {
      expect((await refusal(inTx((tx) => tx.query(sql, [integration.id])))).constraint, sql).toBe(
        constraint,
      );
    }
  });

  test('registering an endpoint bumps the integration version; at a stale version it writes nothing', async () => {
    const { integration } = await inTx((tx) => createIntegration(tx));
    const first = await inTx((tx) =>
      repo.registerWebhookEndpoint(tx, integration.id, 1, { url: 'https://receiver.example/a' }),
    );
    expect(first.integrationVersion).toBe(2);
    const stale = await appRejection(
      inTx((tx) =>
        repo.registerWebhookEndpoint(tx, integration.id, 1, { url: 'https://receiver.example/b' }),
      ),
    );
    expect(stale.code).toBe('VERSION_CONFLICT');
    const endpoints = await inTx((tx) => repo.listWebhookEndpoints(tx, integration.id));
    expect(endpoints.map((e) => e.url)).toEqual(['https://receiver.example/a']);
    const update = await refusal(
      inTx((tx) =>
        tx.query(
          "UPDATE ecosystem.webhook_endpoints SET url = 'https://x.example/' WHERE id = $1",
          [first.value.id],
        ),
      ),
    );
    // FIX-ECO-002 D-14: the guard fixes every column but the one-time retirement
    expect(update.constraint).toBe('webhook_endpoints_identity_fixed');
  });

  test('two child writes racing at one version: exactly one wins', async () => {
    const { integration } = await inTx((tx) => createIntegration(tx));
    const results = await Promise.allSettled([
      db().transaction((tx) =>
        repo.addCredentialReference(tx, integration.id, 1, {
          purpose: 'INBOUND_VERIFICATION',
          webhookEndpointId: null,
          variableName: freshVariable(),
          registeredAt: at,
        }),
      ),
      db().transaction((tx) =>
        repo.registerWebhookEndpoint(tx, integration.id, 1, { url: 'https://receiver.example/r' }),
      ),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await versionOf(integration.id)).toBe(2);
  });

  test('a credential reference holds a variable name only: a platform secret name or a secret-shaped value is refused before any statement', async () => {
    const { integration } = await inTx((tx) => createIntegration(tx));
    for (const variableName of [
      'DATABASE_URL',
      'AUTH_PROVIDER_SECRET',
      'whsec_abc123',
      'INTEGRATION_SECRET_x/y=',
    ]) {
      await expect(
        inTx((tx) =>
          repo.addCredentialReference(tx, integration.id, 1, {
            purpose: 'INBOUND_VERIFICATION',
            webhookEndpointId: null,
            variableName,
            registeredAt: at,
          }),
        ),
      ).rejects.toThrow(
        /^addCredentialReference: variableName must be an INTEGRATION_SECRET_ variable name$/,
      );
    }
    expect(await versionOf(integration.id)).toBe(1);
  });

  test('inbound and outbound references: an outbound one names an endpoint of the same integration; no variable is shared (D-7)', async () => {
    const { integration } = await inTx((tx) => createIntegration(tx));
    const { integration: other } = await inTx((tx) => createIntegration(tx));
    const endpoint = await inTx((tx) =>
      repo.registerWebhookEndpoint(tx, integration.id, 1, { url: 'https://receiver.example/out' }),
    );
    const otherEndpoint = await inTx((tx) =>
      repo.registerWebhookEndpoint(tx, other.id, 1, { url: 'https://receiver.example/other' }),
    );
    const inbound = freshVariable();
    const added = await inTx((tx) =>
      repo.addCredentialReference(tx, integration.id, 2, {
        purpose: 'INBOUND_VERIFICATION',
        webhookEndpointId: null,
        variableName: inbound,
        registeredAt: at,
      }),
    );
    expect(added.value).toMatchObject({ variableName: inbound, retiredAt: null });
    const outbound = await inTx((tx) =>
      repo.addCredentialReference(tx, integration.id, 3, {
        purpose: 'OUTBOUND_SIGNING',
        webhookEndpointId: endpoint.value.id,
        variableName: freshVariable(),
        // a later instant: the list is ordered by (registered_at, id) and ids are random, so two
        // references registered at the same instant would come back in either order
        registeredAt: later(1),
      }),
    );
    expect(outbound.integrationVersion).toBe(4);
    const shared = await refusal(
      inTx((tx) =>
        repo.addCredentialReference(tx, other.id, 2, {
          purpose: 'INBOUND_VERIFICATION',
          webhookEndpointId: null,
          variableName: inbound,
          registeredAt: at,
        }),
      ),
    );
    expect(shared).toEqual({
      code: 'ECOSYSTEM_WRITE_CONFLICT',
      constraint: 'integration_credential_refs_variable_name_key',
    });
    const foreignEndpoint = await refusal(
      inTx((tx) =>
        repo.addCredentialReference(tx, integration.id, 4, {
          purpose: 'OUTBOUND_SIGNING',
          webhookEndpointId: otherEndpoint.value.id,
          variableName: freshVariable(),
          registeredAt: at,
        }),
      ),
    );
    expect(foreignEndpoint).toEqual({
      code: 'ECOSYSTEM_WRITE_REJECTED',
      constraint: 'integration_credential_refs_endpoint_fkey',
    });
    for (const [purpose, endpointId] of [
      ['OUTBOUND_SIGNING', null],
      ['INBOUND_VERIFICATION', endpoint.value.id],
    ] as const) {
      const refused = await refusal(
        inTx((tx) =>
          tx.query(
            `INSERT INTO ecosystem.integration_credential_refs
               (integration_id, purpose, webhook_endpoint_id, variable_name, registered_at)
             VALUES ($1, $2, $3, $4, now())`,
            [integration.id, purpose, endpointId, freshVariable()],
          ),
        ),
      );
      expect(refused.constraint, purpose).toBe('integration_credential_refs_endpoint_check');
    }
    expect(
      (await inTx((tx) => repo.listCredentialReferences(tx, integration.id))).map((r) => r.purpose),
    ).toEqual(['INBOUND_VERIFICATION', 'OUTBOUND_SIGNING']);
  });

  test('a retirement is written once, not before registration, and only for a reference of the integration (checked before the version)', async () => {
    const { integration } = await inTx((tx) => createIntegration(tx));
    const { integration: other } = await inTx((tx) => createIntegration(tx));
    const ref = await inTx((tx) =>
      repo.addCredentialReference(tx, integration.id, 1, {
        purpose: 'INBOUND_VERIFICATION',
        webhookEndpointId: null,
        variableName: freshVariable(),
        registeredAt: at,
      }),
    );
    const notOwned = await appRejection(
      inTx((tx) => repo.retireCredentialReference(tx, other.id, 999, ref.value.id, later(5))),
    );
    expect(notOwned.code).toBe('ECOSYSTEM_CREDENTIAL_REFERENCE_NOT_FOUND');
    const early = await refusal(
      inTx((tx) => repo.retireCredentialReference(tx, integration.id, 2, ref.value.id, later(-5))),
    );
    expect(early.constraint).toBe('integration_credential_refs_retired_check');
    const retired = await inTx((tx) =>
      repo.retireCredentialReference(tx, integration.id, 2, ref.value.id, later(5)),
    );
    expect(retired.value.retiredAt).toEqual(later(5));
    expect(retired.integrationVersion).toBe(3);
    const again = await refusal(
      inTx((tx) => repo.retireCredentialReference(tx, integration.id, 3, ref.value.id, later(10))),
    );
    expect(again).toEqual({
      code: 'ECOSYSTEM_WRITE_CONFLICT',
      constraint: 'integration_credential_refs_retired_fixed',
    });
    for (const sql of [
      "UPDATE ecosystem.integration_credential_refs SET variable_name = 'INTEGRATION_SECRET_OTHER' WHERE id = $1",
      "UPDATE ecosystem.integration_credential_refs SET purpose = 'OUTBOUND_SIGNING' WHERE id = $1",
    ]) {
      expect((await refusal(inTx((tx) => tx.query(sql, [ref.value.id])))).constraint, sql).toBe(
        'integration_credential_refs_identity_fixed',
      );
    }
    const deleted = await refusal(
      inTx((tx) =>
        tx.query('DELETE FROM ecosystem.integration_credential_refs WHERE id = $1', [ref.value.id]),
      ),
    );
    expect(deleted.constraint).toBe('integration_credential_refs_no_delete');
  });

  test('no log record carries a variable name or an endpoint address, even when PostgreSQL refuses the row (D-19)', async () => {
    const { integration } = await inTx((tx) => createIntegration(tx));
    await inTx((tx) =>
      repo.registerWebhookEndpoint(tx, integration.id, 1, {
        url: `https://${NEEDLE_URL_HOST}/hooks`,
      }),
    );
    await inTx((tx) =>
      repo.addCredentialReference(tx, integration.id, 2, {
        purpose: 'INBOUND_VERIFICATION',
        webhookEndpointId: null,
        variableName: NEEDLE_VARIABLE,
        registeredAt: at,
      }),
    );
    // the same name again: PostgreSQL quotes the conflicting key in its detail
    await refusal(
      inTx((tx) =>
        repo.addCredentialReference(tx, integration.id, 3, {
          purpose: 'INBOUND_VERIFICATION',
          webhookEndpointId: null,
          variableName: NEEDLE_VARIABLE,
          registeredAt: at,
        }),
      ),
    );
    const logged = JSON.stringify(sink.records);
    expect(sink.records.length).toBeGreaterThan(0);
    expect(logged).not.toContain(NEEDLE_VARIABLE);
    expect(logged).not.toContain(NEEDLE_URL_HOST);
  });
});
