import { randomUUID } from 'node:crypto';

import { AUTH_AUTHORIZER_UNAVAILABLE } from '@fixora/platform-auth';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import {
  ADDRESS,
  HOME_KEYS,
  MEMBER_KEYS,
  allow,
  createPropertyCall,
  homeRowCounts,
  homeowner,
} from './test-support/home-api.js';
import {
  type CallResult,
  type IdentityApi,
  type Principal,
  activeUser,
  startIdentityApi,
} from './test-support/identity-api.js';

/**
 * FIX-HOME-002 negative authorisation paths, route-table driven (AC-05, AC-06; plan decision D5):
 * for every Home route, anonymous answers 401; a caller without the permission 403 (on the routes
 * where the caller may see the property, or that name none); a property the caller may not see 404,
 * identical to an unknown id in status, code and body; the authoriser unavailable 503. Nothing is
 * written in any of them. The full matrix against the real authoriser is FIX-HOME-005's.
 */

interface RouteCase {
  readonly operationId: string;
  readonly method: 'GET' | 'POST';
  /** The path for a property id. */
  readonly path: (propertyId: string) => string;
  readonly body?: (version: number) => Record<string, unknown>;
  /** `read`: a property route whose permission is property.read; `command`: a property command. */
  readonly kind: 'list' | 'create' | 'read' | 'command';
  /** The permission the route itself authorises. */
  readonly permission: string;
}

describe('FIX-HOME-002 route access through the API', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };

  let owner: { principal: Principal; userId: string; householdId: string };
  let stranger: { principal: Principal; userId: string };
  let propertyId = '';
  let systemId = '';
  let equipmentId = '';
  let factId = '';
  let version = 0;

  const RECORD_ID = randomUUID();
  const ROUTES: readonly RouteCase[] = [
    {
      operationId: 'listProperties',
      method: 'GET',
      path: () => '/api/v1/properties',
      kind: 'list',
      permission: 'property.list',
    },
    {
      operationId: 'createProperty',
      method: 'POST',
      path: () => '/api/v1/properties',
      body: () => ({ household_id: owner.householdId, address: ADDRESS }),
      kind: 'create',
      permission: 'property.create',
    },
    {
      operationId: 'getProperty',
      method: 'GET',
      path: (id) => `/api/v1/properties/${id}`,
      kind: 'read',
      permission: 'property.read',
    },
    {
      operationId: 'getPropertyTwin',
      method: 'GET',
      path: (id) => `/api/v1/properties/${id}/twin`,
      kind: 'read',
      permission: 'property.read',
    },
    {
      operationId: 'listEquipment',
      method: 'GET',
      path: (id) => `/api/v1/properties/${id}/equipment`,
      kind: 'read',
      permission: 'property.read',
    },
    {
      operationId: 'getEquipment',
      method: 'GET',
      path: (id) => `/api/v1/properties/${id}/equipment/${equipmentId}`,
      kind: 'read',
      permission: 'property.read',
    },
    {
      operationId: 'getProvenanceHistory',
      method: 'GET',
      path: (id) => `/api/v1/properties/${id}/facts/${factId}/provenance`,
      kind: 'read',
      permission: 'property.read',
    },
    {
      operationId: 'updatePropertyAddress',
      method: 'POST',
      path: (id) => `/api/v1/properties/${id}/address`,
      body: (v) => ({ expected_version: v, address: ADDRESS }),
      kind: 'command',
      permission: 'property.update',
    },
    {
      operationId: 'activateProperty',
      method: 'POST',
      path: (id) => `/api/v1/properties/${id}/activate`,
      body: (v) => ({ expected_version: v }),
      kind: 'command',
      permission: 'property.activate',
    },
    {
      operationId: 'archiveProperty',
      method: 'POST',
      path: (id) => `/api/v1/properties/${id}/archive`,
      body: (v) => ({ expected_version: v }),
      kind: 'command',
      permission: 'property.archive',
    },
    {
      operationId: 'addPropertySystem',
      method: 'POST',
      path: (id) => `/api/v1/properties/${id}/systems`,
      body: (v) => ({ expected_version: v, category_key: 'roofing' }),
      kind: 'command',
      permission: 'property.update',
    },
    {
      operationId: 'addEquipment',
      method: 'POST',
      path: (id) => `/api/v1/properties/${id}/equipment`,
      body: (v) => ({ expected_version: v, system_id: systemId, category_key: 'thermostat' }),
      kind: 'command',
      permission: 'equipment.write',
    },
    {
      operationId: 'identifyEquipment',
      method: 'POST',
      path: (id) => `/api/v1/properties/${id}/equipment/${equipmentId}/identification`,
      body: (v) => ({ expected_version: v, identifier_type: 'serial', value: 'ACCESS-SERIAL-1' }),
      kind: 'command',
      permission: 'equipment.write',
    },
    {
      operationId: 'disputePropertyFact',
      method: 'POST',
      path: (id) => `/api/v1/properties/${id}/facts/${factId}/dispute`,
      body: (v) => ({ expected_version: v }),
      kind: 'command',
      permission: 'fact.dispute',
    },
    {
      operationId: 'supersedePropertyFact',
      method: 'POST',
      path: (id) => `/api/v1/properties/${id}/facts/${factId}/supersede`,
      body: (v) => ({ expected_version: v, value: 'heating_cooling' }),
      kind: 'command',
      permission: 'property.update',
    },
    // FIX-HOME-009 (plan D-8, D-14): unversioned writes on property.update; every case here is
    // refused before the command runs, so a correction may name any record id
    {
      operationId: 'listWarranties',
      method: 'GET',
      path: (id) => `/api/v1/properties/${id}/warranties`,
      kind: 'read',
      permission: 'property.read',
    },
    {
      operationId: 'recordWarranty',
      method: 'POST',
      path: (id) => `/api/v1/properties/${id}/warranties`,
      body: () => ({ subject: { type: 'property', id: null }, provider_name: 'Access test' }),
      kind: 'command',
      permission: 'property.update',
    },
    {
      operationId: 'correctWarranty',
      method: 'POST',
      path: (id) => `/api/v1/properties/${id}/warranties/${RECORD_ID}/correction`,
      body: () => ({ subject: { type: 'property', id: null }, provider_name: 'Access test' }),
      kind: 'command',
      permission: 'property.update',
    },
    {
      operationId: 'listMaintenanceRecords',
      method: 'GET',
      path: (id) => `/api/v1/properties/${id}/maintenance-records`,
      kind: 'read',
      permission: 'property.read',
    },
    // FIX-HO-015 (plan D-2): the service-history read, property.read in the pipeline
    {
      operationId: 'listServiceHistory',
      method: 'GET',
      path: (id) => `/api/v1/properties/${id}/service-history`,
      kind: 'read',
      permission: 'property.read',
    },
    {
      operationId: 'recordMaintenanceCompletion',
      method: 'POST',
      path: (id) => `/api/v1/properties/${id}/maintenance-records`,
      body: () => ({
        subject: { type: 'property', id: null },
        performed_on: '2025-01-01',
        description: 'Access test',
      }),
      kind: 'command',
      permission: 'property.update',
    },
    {
      operationId: 'correctMaintenanceRecord',
      method: 'POST',
      path: (id) => `/api/v1/properties/${id}/maintenance-records/${RECORD_ID}/correction`,
      body: () => ({
        subject: { type: 'property', id: null },
        performed_on: '2025-01-01',
        description: 'Access test',
      }),
      kind: 'command',
      permission: 'property.update',
    },
  ];

  function routeOf(operationId: string): RouteCase {
    const found = ROUTES.find((route) => route.operationId === operationId);
    if (found === undefined) throw new Error(`no route ${operationId}`);
    return found;
  }

  function send(
    route: RouteCase,
    principal: Principal | undefined,
    id = propertyId,
  ): Promise<CallResult> {
    return a().call({
      operationId: route.operationId,
      method: route.method,
      path: route.path(id),
      ...(principal === undefined ? {} : { principal }),
      ...(route.body === undefined ? {} : { body: route.body(version) }),
    });
  }

  beforeAll(async () => {
    api = await startIdentityApi();
    owner = await homeowner(a());
    stranger = await activeUser(a());
    allow(a(), [{ principal: owner.principal, keys: HOME_KEYS }]);
    const created = await createPropertyCall(a(), owner.principal, owner.householdId);
    propertyId = created.data.property_id as string;
    const system = await a().call({
      operationId: 'addPropertySystem',
      method: 'POST',
      path: `/api/v1/properties/${propertyId}/systems`,
      principal: owner.principal,
      body: { expected_version: 1, category_key: 'heating_cooling' },
    });
    systemId = (system.data.system as { system_id: string }).system_id;
    const item = await a().call({
      operationId: 'addEquipment',
      method: 'POST',
      path: `/api/v1/properties/${propertyId}/equipment`,
      principal: owner.principal,
      body: { expected_version: 2, system_id: systemId, category_key: 'furnace' },
    });
    equipmentId = (item.data.equipment as { equipment_id: string }).equipment_id;
    factId = (system.data.fact as { fact_id: string }).fact_id;
    version = item.data.version as number;
  });

  afterAll(async () => {
    await api?.close();
  });

  beforeEach(() => {
    a().authorizer.allow([]);
  });

  test('the table covers every Home Intelligence operation of the contract', () => {
    const published = a()
      .contract.operations.filter((operation) => operation.path.startsWith('/api/v1/properties'))
      // FIX-DIAG-013: a Diagnosis & AI route on a property; its cells are in the Diagnosis matrix
      .filter((operation) => operation.operationId !== 'readEquipmentLabel')
      .map((operation) => operation.operationId)
      .sort();
    expect(ROUTES.map((route) => route.operationId).sort()).toEqual(published);
    // FIX-HOME-009 adds six, FIX-HO-015 one
    expect(published).toHaveLength(22);
  });

  test('AC-05: anonymous answers 401 AUTH_REQUIRED on every route, and nothing is written', async () => {
    const before = await homeRowCounts(a().admin);
    for (const route of ROUTES) {
      const refused = await send(route, undefined);
      expect([route.operationId, refused.status, refused.code]).toEqual([
        route.operationId,
        401,
        'AUTH_REQUIRED',
      ]);
    }
    expect(await homeRowCounts(a().admin)).toEqual(before);
  });

  test('AC-05: a caller who may see the property but lacks the route permission answers 403 on every command; the list and creation 403 without a grant', async () => {
    const before = await homeRowCounts(a().admin);
    for (const route of ROUTES.filter((candidate) => candidate.kind !== 'read')) {
      // everything but the route's own permission, on this property and this household
      allow(a(), [
        {
          principal: stranger.principal,
          keys: HOME_KEYS.filter((key) => key !== route.permission),
          resources: [propertyId, owner.householdId],
        },
      ]);
      const refused = await send(route, stranger.principal);
      expect([route.operationId, refused.status, refused.code]).toEqual([
        route.operationId,
        403,
        'AUTH_FORBIDDEN',
      ]);
    }
    expect(await homeRowCounts(a().admin)).toEqual(before);
  });

  test('AC-05: a property the caller may not see answers 404 on every property route, identical to an unknown id; nothing is written', async () => {
    // the stranger holds every key, on another property only
    allow(a(), [{ principal: stranger.principal, keys: HOME_KEYS, resources: [randomUUID()] }]);
    const before = await homeRowCounts(a().admin);
    for (const route of ROUTES.filter(
      (candidate) => candidate.kind === 'read' || candidate.kind === 'command',
    )) {
      const hidden = await send(route, stranger.principal);
      const unknown = await send(route, stranger.principal, randomUUID());
      expect([route.operationId, hidden.status, hidden.code]).toEqual([
        route.operationId,
        404,
        'HOME_PROPERTY_NOT_FOUND',
      ]);
      expect([unknown.status, unknown.body.error]).toEqual([hidden.status, hidden.body.error]);
      expect(Object.keys(hidden.body).sort()).toEqual(Object.keys(unknown.body).sort());
    }
    // the owner, allowed on its property, gets the same 404 for an id that names no property
    allow(a(), [{ principal: owner.principal, keys: HOME_KEYS }]);
    const missing = await send(routeOf('getProperty'), owner.principal, randomUUID());
    expect([missing.status, missing.code]).toEqual([404, 'HOME_PROPERTY_NOT_FOUND']);
    expect(await homeRowCounts(a().admin)).toEqual(before);
  });

  test('reading R-1: on a read route a caller without property.read gets 404, never 403', async () => {
    allow(a(), [
      {
        principal: stranger.principal,
        keys: HOME_KEYS.filter((key) => key !== 'property.read'),
        resources: [propertyId],
      },
    ]);
    for (const route of ROUTES.filter((candidate) => candidate.kind === 'read')) {
      const refused = await send(route, stranger.principal);
      expect([route.operationId, refused.status, refused.code]).toEqual([
        route.operationId,
        404,
        'HOME_PROPERTY_NOT_FOUND',
      ]);
    }
  });

  test('OD-ID-005-01 and OD-HOME-002-01: a member may view and edit details but not activate or archive (403)', async () => {
    allow(a(), [{ principal: stranger.principal, keys: MEMBER_KEYS, resources: [propertyId] }]);
    const twin = await send(routeOf('getPropertyTwin'), stranger.principal);
    expect(twin.status).toBe(200);
    for (const operationId of ['activateProperty', 'archiveProperty']) {
      const refused = await send(routeOf(operationId), stranger.principal);
      expect([operationId, refused.status, refused.code]).toEqual([
        operationId,
        403,
        'AUTH_FORBIDDEN',
      ]);
    }
    const before = version;
    const edited = await send(routeOf('addPropertySystem'), stranger.principal);
    expect(edited.status).toBe(201);
    version = edited.data.version as number;
    expect(version).toBe(before + 1);
  });

  test('AC-06: the authoriser unavailable fails closed with 503 AUTH_AUTHORIZER_UNAVAILABLE on every route; nothing is written', async () => {
    a().authorizer.fail(new Error('authoriser down'));
    const before = await homeRowCounts(a().admin);
    for (const route of ROUTES) {
      const refused = await send(route, owner.principal);
      expect([route.operationId, refused.status, refused.code]).toEqual([
        route.operationId,
        503,
        AUTH_AUTHORIZER_UNAVAILABLE.code,
      ]);
      expect((refused.body.error as { retryable: boolean }).retryable).toBe(true);
    }
    expect(await homeRowCounts(a().admin)).toEqual(before);
  });

  test('possessing an id grants nothing: a caller allowed on the household but not the property gets 404', async () => {
    allow(a(), [
      { principal: stranger.principal, keys: HOME_KEYS, resources: [owner.householdId] },
    ]);
    const read = await send(routeOf('getProperty'), stranger.principal);
    expect([read.status, read.code]).toEqual([404, 'HOME_PROPERTY_NOT_FOUND']);
  });
});
