import {
  HOME_GEOGRAPHY_PERMISSIONS,
  HOME_PERMISSIONS,
} from '@fixora/domain-home-intelligence/application';
import type { AuthorizationDecision, Authorizer } from '@fixora/platform-auth';
import { isAppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import {
  API_PREFIX,
  type ApiRequest,
  type ApiResponse,
  createRouter,
  defineRoute,
} from '../http/router.js';
import { stubApiDomains } from '../test-support/domains.js';
import {
  homeRecordWriteOperations,
  householdRecordProperty,
  homeRoutes,
  visibleProperty,
} from './home.js';

/**
 * FIX-HOME-002 route table (decisions D2, D4 and D5; the plan's section 1.2.1): each Home route with
 * its permission, idempotency on every POST and the expected version on every command on an
 * existing property; no route exposes ConfirmPropertyFact (AC-11); and the D5 resource function:
 * a denied `property.read` is the property's 404, an authoriser outage fails closed.
 */
const ROUTES = homeRoutes(stubApiDomains().homeIntelligence);

type Row = readonly [
  method: string,
  path: string,
  operationId: string,
  permission: string,
  idempotent: boolean,
  versioned: boolean,
];

const P = '/api/v1/properties';
const TABLE: readonly Row[] = [
  ['GET', P, 'listProperties', 'property.list', false, false],
  ['POST', P, 'createProperty', 'property.create', true, false],
  ['GET', `${P}/:propertyId`, 'getProperty', 'property.read', false, false],
  ['GET', `${P}/:propertyId/twin`, 'getPropertyTwin', 'property.read', false, false],
  ['POST', `${P}/:propertyId/address`, 'updatePropertyAddress', 'property.update', true, true],
  ['POST', `${P}/:propertyId/activate`, 'activateProperty', 'property.activate', true, true],
  ['POST', `${P}/:propertyId/archive`, 'archiveProperty', 'property.archive', true, true],
  ['POST', `${P}/:propertyId/systems`, 'addPropertySystem', 'property.update', true, true],
  ['GET', `${P}/:propertyId/equipment`, 'listEquipment', 'property.read', false, false],
  ['POST', `${P}/:propertyId/equipment`, 'addEquipment', 'equipment.write', true, true],
  ['GET', `${P}/:propertyId/equipment/:equipmentId`, 'getEquipment', 'property.read', false, false],
  [
    'POST',
    `${P}/:propertyId/equipment/:equipmentId/identification`,
    'identifyEquipment',
    'equipment.write',
    true,
    true,
  ],
  [
    'POST',
    `${P}/:propertyId/facts/:factId/dispute`,
    'disputePropertyFact',
    'fact.dispute',
    true,
    true,
  ],
  [
    'POST',
    `${P}/:propertyId/facts/:factId/supersede`,
    'supersedePropertyFact',
    'property.update',
    true,
    true,
  ],
  [
    'GET',
    `${P}/:propertyId/facts/:factId/provenance`,
    'getProvenanceHistory',
    'property.read',
    false,
    false,
  ],
  // FIX-HOME-009 (plan D-8, D-14): writes need property.update, no expected version (D-1)
  ['GET', `${P}/:propertyId/warranties`, 'listWarranties', 'property.read', false, false],
  ['POST', `${P}/:propertyId/warranties`, 'recordWarranty', 'property.update', true, false],
  [
    'POST',
    `${P}/:propertyId/warranties/:warrantyId/correction`,
    'correctWarranty',
    'property.update',
    true,
    false,
  ],
  [
    'GET',
    `${P}/:propertyId/maintenance-records`,
    'listMaintenanceRecords',
    'property.read',
    false,
    false,
  ],
  [
    'POST',
    `${P}/:propertyId/maintenance-records`,
    'recordMaintenanceCompletion',
    'property.update',
    true,
    false,
  ],
  [
    'POST',
    `${P}/:propertyId/maintenance-records/:maintenanceRecordId/correction`,
    'correctMaintenanceRecord',
    'property.update',
    true,
    false,
  ],
  // FIX-HO-015 (plan D-2, D-3): the history read, property.read through the D5 check
  ['GET', `${P}/:propertyId/service-history`, 'listServiceHistory', 'property.read', false, false],
  // FIX-HOME-006 (the plan's section 1.2.1)
  ['GET', '/api/v1/serviceability', 'checkServiceability', 'serviceability.check', false, false],
  ['POST', '/api/v1/waitlist-entries', 'joinWaitlist', 'waitlist.join', true, false],
  ['GET', '/api/v1/waitlist-entries', 'listMyWaitlistEntries', 'waitlist.read', false, false],
  [
    'POST',
    '/api/v1/waitlist-entries/:entryId/leave',
    'leaveWaitlist',
    'waitlist.leave',
    true,
    false,
  ],
  ['GET', '/api/v1/manage/markets', 'listMarkets', 'geography.read', false, false],
  ['POST', '/api/v1/manage/markets/:marketId', 'updateMarket', 'geography.manage', true, true],
  [
    'POST',
    '/api/v1/manage/service-regions/:serviceRegionId',
    'renameServiceRegion',
    'geography.manage',
    true,
    true,
  ],
  [
    'POST',
    '/api/v1/manage/communities/:communityId',
    'renameCommunity',
    'geography.manage',
    true,
    true,
  ],
  [
    'POST',
    '/api/v1/manage/service-regions/:serviceRegionId/coverage',
    'updateServiceRegionCoverage',
    'geography.manage',
    true,
    true,
  ],
  [
    'POST',
    '/api/v1/manage/service-regions/:serviceRegionId/open',
    'openServiceRegion',
    'geography.manage',
    true,
    true,
  ],
  [
    'POST',
    '/api/v1/manage/service-regions/:serviceRegionId/close',
    'closeServiceRegion',
    'geography.manage',
    true,
    true,
  ],
  [
    'GET',
    '/api/v1/manage/waitlist-demand',
    'getWaitlistDemand',
    'waitlist.read-demand',
    false,
    false,
  ],
];

const PROPERTY = '3f1c2d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f';

function request(authorizer: Authorizer, propertyId = PROPERTY): ApiRequest {
  return {
    params: { propertyId },
    principal: { kind: 'authenticated', identity: { provider: 'fake', subject: 'subject-1' } },
    authorizer,
  } as unknown as ApiRequest;
}

function authorizer(
  decide: () => Promise<AuthorizationDecision>,
): Authorizer & { asked: string[] } {
  const asked: string[] = [];
  return {
    name: 'unit-authorizer',
    asked,
    decide: (input) => {
      asked.push(
        `${input.permission.key} ${input.resource?.type ?? ''}:${input.resource?.id ?? ''}`,
      );
      return decide();
    },
  };
}

describe('FIX-HOME-002 routes', () => {
  test('the composed routes are exactly the route table', () => {
    expect(
      ROUTES.map((route) => [
        route.method,
        route.path,
        route.operationId,
        route.access?.permission.key,
        route.idempotency === 'required',
        route.concurrency === 'expected-version',
      ]),
    ).toEqual(TABLE);
  });

  test('every route is authenticated, declares access, and lists its domain codes; every property route resolves through the D5 check', () => {
    for (const route of ROUTES) {
      expect(route.auth, route.operationId).toBe('authenticated');
      expect(route.access?.allowUnregistered, route.operationId).toBe(false);
      if (route.path.includes(':propertyId')) {
        // FIX-HOME-009 review M-1: the four record writes resolve through the household-only check
        expect(route.access?.resource, route.operationId).toBe(
          homeRecordWriteOperations.has(route.operationId)
            ? householdRecordProperty
            : visibleProperty,
        );
        expect(
          route.errors.map((error) => error.code),
          route.operationId,
        ).toContain('HOME_PROPERTY_NOT_FOUND');
      }
      if (route.concurrency === 'expected-version') {
        expect(
          route.errors.map((error) => error.code),
          route.operationId,
        ).toContain('VERSION_CONFLICT');
      }
    }
    // every declared permission is used by a route, and no route uses another
    expect(new Set(ROUTES.map((route) => route.access?.permission.key))).toEqual(
      new Set(
        [...HOME_PERMISSIONS, ...HOME_GEOGRAPHY_PERMISSIONS].map(
          (declared) => declared.permission.key,
        ),
      ),
    );
    // FIX-HOME-006: no geography or waitlist route names a resource (ADR-0012 R17)
    for (const route of ROUTES.filter((candidate) => !candidate.path.includes('/properties'))) {
      expect(route.access?.resource, route.operationId).toBeUndefined();
    }
  });

  test('AC-11: no route exposes ConfirmPropertyFact or records an arbitrary fact', () => {
    for (const route of ROUTES) {
      expect(route.operationId).not.toMatch(/confirm|recordFact/i);
      expect(route.path).not.toMatch(/confirm/);
    }
  });

  test('D5: an allowed property.read returns the property resource', async () => {
    const allowing = authorizer(() => Promise.resolve({ kind: 'allow' }));
    expect(await visibleProperty(request(allowing))).toEqual({ type: 'property', id: PROPERTY });
    expect(allowing.asked).toEqual([`property.read property:${PROPERTY}`]);
  });

  test('D5: a denied property.read is HOME_PROPERTY_NOT_FOUND, never AUTH_FORBIDDEN', async () => {
    const denying = authorizer(() => Promise.resolve({ kind: 'deny' }));
    const error: unknown = await visibleProperty(request(denying)).catch(
      (thrown: unknown) => thrown,
    );
    expect(isAppError(error) && [error.code, error.status]).toEqual([
      'HOME_PROPERTY_NOT_FOUND',
      404,
    ]);
  });

  test('D5: an authoriser outage fails closed with AUTH_AUTHORIZER_UNAVAILABLE', async () => {
    const failing = authorizer(() => Promise.reject(new Error('down')));
    const error: unknown = await visibleProperty(request(failing)).catch(
      (thrown: unknown) => thrown,
    );
    expect(isAppError(error) && [error.code, error.status]).toEqual([
      'AUTH_AUTHORIZER_UNAVAILABLE',
      503,
    ]);
  });

  test('review M-1: the record writes are exactly the four, and a staff grant is refused AUTH_FORBIDDEN', async () => {
    expect([...homeRecordWriteOperations].sort()).toEqual([
      'correctMaintenanceRecord',
      'correctWarranty',
      'recordMaintenanceCompletion',
      'recordWarranty',
    ]);
    const staff = authorizer(() =>
      Promise.resolve({
        kind: 'allow',
        allowedBy: { role: 'platform_admin', roleKind: 'staff', scopeType: 'platform' },
      }),
    );
    const refused: unknown = await householdRecordProperty(request(staff)).catch(
      (thrown: unknown) => thrown,
    );
    expect(isAppError(refused) && [refused.code, refused.status]).toEqual(['AUTH_FORBIDDEN', 403]);
    expect(staff.asked).toEqual([
      `property.read property:${PROPERTY}`,
      `property.update property:${PROPERTY}`,
    ]);
    // review m-4, fail closed: an allow that names no grant is refused like a staff grant
    const unnamed = authorizer(() => Promise.resolve({ kind: 'allow' }));
    const refusedUnnamed: unknown = await householdRecordProperty(request(unnamed)).catch(
      (thrown: unknown) => thrown,
    );
    expect(isAppError(refusedUnnamed) && [refusedUnnamed.code, refusedUnnamed.status]).toEqual([
      'AUTH_FORBIDDEN',
      403,
    ]);
    // a household (customer) or organization (partner) grant passes (R17 (a))
    for (const decision of [
      {
        kind: 'allow' as const,
        allowedBy: { role: 'member', roleKind: 'customer' as const, scopeType: 'household' },
      },
      {
        kind: 'allow' as const,
        allowedBy: { role: 'org_admin', roleKind: 'partner' as const, scopeType: 'organization' },
      },
    ]) {
      const allowing = authorizer(() => Promise.resolve(decision));
      expect(await householdRecordProperty(request(allowing))).toEqual({
        type: 'property',
        id: PROPERTY,
      });
    }
    // a caller who may not see the property still gets the property's 404
    const denying = authorizer(() => Promise.resolve({ kind: 'deny' }));
    const hidden: unknown = await householdRecordProperty(request(denying)).catch(
      (thrown: unknown) => thrown,
    );
    expect(isAppError(hidden) && hidden.code).toBe('HOME_PROPERTY_NOT_FOUND');
  });

  test('D5: a malformed property id is HOME_REQUEST_INVALID before the authoriser is asked', async () => {
    const allowing = authorizer(() => Promise.resolve({ kind: 'allow' }));
    const error: unknown = await visibleProperty(request(allowing, 'not-an-id')).catch(
      (thrown: unknown) => thrown,
    );
    expect(isAppError(error) && error.code).toBe('HOME_REQUEST_INVALID');
    expect(allowing.asked).toEqual([]);
  });
});

/**
 * FIX-HOME-005 D6, AC-10: the deliberate-violation fixture. "Every route declares a permission" is
 * enforced by the route contract (`defineRoute`, and again by `createRouter` for a forged definition;
 * ADR-0011 S5), so a Home route without one fails `pnpm test` and the API's start-up.
 */
describe('FIX-HOME-005 a Home route without a permission', () => {
  const handle = (): Promise<ApiResponse> => Promise.resolve({ data: null });

  test('is refused by defineRoute, as a read and as a command', () => {
    expect(() =>
      defineRoute({
        method: 'GET',
        path: `${API_PREFIX}/properties/:propertyId/unguarded`,
        operationId: 'getUnguardedProperty',
        auth: 'authenticated',
        handle,
      }),
    ).toThrow(/declares access \{ permission/);
    expect(() =>
      defineRoute({
        method: 'POST',
        path: `${API_PREFIX}/properties/:propertyId/unguarded`,
        operationId: 'updateUnguardedProperty',
        auth: 'authenticated',
        body: 'json',
        idempotency: 'required',
        handle,
      }),
    ).toThrow(/declares access \{ permission/);
  });

  test('is refused by createRouter when a composed Home route has its access stripped', () => {
    for (const operationId of ['getProperty', 'archiveProperty', 'joinWaitlist', 'updateMarket']) {
      const found = ROUTES.find((route) => route.operationId === operationId);
      if (found === undefined) throw new Error(`no route ${operationId}`);
      expect(() => createRouter([{ ...found, access: undefined }]), operationId).toThrow(TypeError);
    }
    // the composed table itself is accepted
    expect(() => createRouter(ROUTES)).not.toThrow();
  });

  test('ADR-0012 R17: a key with a resource type is declared with a resource function, a key without one never', () => {
    const declared = new Map(
      [...HOME_PERMISSIONS, ...HOME_GEOGRAPHY_PERMISSIONS].map((permission) => [
        permission.permission.key,
        permission.resourceType,
      ]),
    );
    for (const route of ROUTES) {
      const key = route.access?.permission.key ?? '';
      expect(declared.has(key), route.operationId).toBe(true);
      expect(route.access?.resource !== undefined, route.operationId).toBe(
        declared.get(key) !== null,
      );
    }
  });

  test('Plan D6: every declared Home permission key is used by a route (no dead declaration)', () => {
    const used = new Set(ROUTES.map((route) => route.access?.permission.key));
    const declared = [...HOME_PERMISSIONS, ...HOME_GEOGRAPHY_PERMISSIONS].map(
      (permission) => permission.permission.key,
    );
    for (const key of declared) expect(used.has(key), key).toBe(true);
  });
});

/**
 * FIX-HO-015 (plan D-3, D-7, D-8; amendment A-1 (1)): the history handler passes the principal's
 * own user id to `ListServiceHistory`, then composes the page through the bootstrap's
 * `serviceHistoryText` with the same id; it declares the composition's owner code.
 */
describe('FIX-HO-015 the service-history route', () => {
  const USER = '0b6f1f0e-2a5c-4d3e-9f8a-7c6b5a4d3e2f';
  const AFTER = '5e4d3c2b-1a09-4f8e-8d7c-6b5a49382716';

  test('reads the page for the acting user and composes it for the same user', async () => {
    const stub = stubApiDomains().homeIntelligence;
    const calls: unknown[] = [];
    const page = { property_id: PROPERTY, entries: [], next_after: null };
    const routes = homeRoutes({
      ...stub,
      application: {
        ...stub.application,
        queries: {
          ...stub.application.queries,
          listServiceHistory: (propertyId, userId, after) => {
            calls.push(['list', propertyId, userId, after]);
            return Promise.resolve(page);
          },
        },
      },
      serviceHistoryText: {
        errors: stub.serviceHistoryText.errors,
        compose: (composed, userId) => {
          calls.push(['compose', composed, userId]);
          return Promise.resolve({ ...composed, entries: [] });
        },
      },
    });
    const route = routes.find((candidate) => candidate.operationId === 'listServiceHistory');
    if (route === undefined) throw new Error('no listServiceHistory route');
    const answer = await route.handle({
      params: { propertyId: PROPERTY },
      query: new URLSearchParams({ after: AFTER }),
      actor: { kind: 'user', id: USER },
    } as unknown as ApiRequest);
    expect(calls).toEqual([
      ['list', PROPERTY, USER, AFTER],
      ['compose', page, USER],
    ]);
    expect(answer).toEqual({ status: 200, data: page });
    expect(route.errors.map((error) => error.code)).toEqual([
      'HOME_REQUEST_INVALID',
      'HOME_PROPERTY_NOT_FOUND',
      'SERVICE_PORT_UNAVAILABLE',
    ]);
  });
});
