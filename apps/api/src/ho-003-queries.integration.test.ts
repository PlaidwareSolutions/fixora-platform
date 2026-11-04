import { type ApiClient, classifyFailure, createApiClient } from '@fixora/api-client';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  HOME_KEYS,
  allow,
  createPropertyCall,
  grantHousehold,
  homeowner,
} from './test-support/home-api.js';
import { type IdentityApi, type Principal, startIdentityApi } from './test-support/identity-api.js';

/**
 * FIX-HO-003: the six reads the property dashboard depends on, through the generated
 * `@fixora/api-client` against the real pipeline and PostgreSQL: 200 for the owner, and the failure
 * the client classifies for a missing credential, a caller who may not read, and a revoked allowance
 * (the allowance authorizer stands in for revoking the grant here; the real revoke is the E2E spec).
 */
describe('FIX-HO-003 property reads through @fixora/api-client', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  beforeAll(async () => {
    api = await startIdentityApi();
  });
  afterAll(async () => {
    await api?.close();
  });

  const IDENTITY = { app: 'homeowner-web', version: 'test', buildId: 'test' };
  const clientFor = (principal: Principal | undefined): ApiClient =>
    createApiClient({
      baseUrl: a().base,
      client: IDENTITY,
      credential: () => principal?.token,
    });

  async function setup() {
    const owner = await homeowner(a());
    const stranger = await homeowner(a());
    allow(a(), [
      { principal: owner.principal, keys: HOME_KEYS },
      { principal: stranger.principal, keys: HOME_KEYS, resources: [stranger.householdId] },
    ]);
    const created = await createPropertyCall(a(), owner.principal, owner.householdId);
    const propertyId = created.data.property_id as string;
    await grantHousehold(a(), propertyId, owner.householdId);
    return { owner, stranger, propertyId };
  }

  async function addItem(propertyId: string, principal: Principal) {
    const call = (operationId: string, path: string, body: Record<string, unknown>) =>
      a().call({
        operationId,
        method: 'POST',
        path: `/api/v1/properties${path}`,
        principal,
        body,
      });
    const system = await call('addPropertySystem', `/${propertyId}/systems`, {
      expected_version: 1,
      category_key: 'heating_cooling',
    });
    const systemId = (system.data.system as { system_id: string }).system_id;
    const item = await call('addEquipment', `/${propertyId}/equipment`, {
      expected_version: 2,
      system_id: systemId,
      category_key: 'furnace',
    });
    return {
      equipmentId: (item.data.equipment as { equipment_id: string }).equipment_id,
      factId: (item.data.fact as { fact_id: string }).fact_id,
    };
  }

  test('the owner reads all six: list, property, twin, equipment list, one item, provenance history', async () => {
    const { owner, propertyId } = await setup();
    const { equipmentId, factId } = await addItem(propertyId, owner.principal);
    const client = clientFor(owner.principal);
    const list = await client.call('listProperties', {});
    expect(list.ok && list.data.properties.map((p) => p.property_id)).toContain(propertyId);
    const one = await client.call('getProperty', { params: { propertyId } });
    expect(one.ok && one.data.geography).toHaveProperty('time_zone');
    const twin = await client.call('getPropertyTwin', { params: { propertyId } });
    expect(twin.ok && twin.data.equipment).toHaveLength(1);
    expect(twin.ok && twin.data.facts.every((f) => f.category === 'USER_PROVIDED')).toBe(true);
    const equipment = await client.call('listEquipment', { params: { propertyId } });
    expect(equipment.ok && equipment.data.equipment).toHaveLength(1);
    const item = await client.call('getEquipment', { params: { propertyId, equipmentId } });
    expect(item.ok && item.data.facts.length).toBeGreaterThan(0);
    const history = await client.call('getProvenanceHistory', { params: { propertyId, factId } });
    expect(history.ok && history.data.facts.map((f) => f.fact_id)).toContain(factId);
  });

  test('a missing credential is session_expired and a caller who may not read gets no data', async () => {
    const { stranger, propertyId } = await setup();
    const anonymous = await clientFor(undefined).call('getPropertyTwin', {
      params: { propertyId },
    });
    expect(anonymous.ok).toBe(false);
    expect(!anonymous.ok && classifyFailure(anonymous.failure)).toBe('session_expired');
    const denied = await clientFor(stranger.principal).call('getPropertyTwin', {
      params: { propertyId },
    });
    expect(denied.ok).toBe(false);
    if (!denied.ok) {
      expect(['forbidden', 'not_found']).toContain(classifyFailure(denied.failure));
      expect(JSON.stringify(denied.failure)).not.toContain(propertyId.slice(0, 8) + 'address');
    }
    const history = await clientFor(stranger.principal).call('listEquipment', {
      params: { propertyId },
    });
    expect(history.ok).toBe(false);
  });

  test('after the allowance is withdrawn the same reads fail and return no data', async () => {
    const { owner, propertyId } = await setup();
    const client = clientFor(owner.principal);
    expect((await client.call('getPropertyTwin', { params: { propertyId } })).ok).toBe(true);
    allow(a(), [{ principal: owner.principal, keys: HOME_KEYS, resources: ['no-such-resource'] }]);
    const after = await client.call('getPropertyTwin', { params: { propertyId } });
    expect(after.ok).toBe(false);
    expect(JSON.stringify(after)).not.toContain('Wandering Heron');
  });
});
