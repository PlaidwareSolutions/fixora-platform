import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import { stubFulfillmentRoutes } from '../test-support/domains.js';
import { fulfillmentRoutes } from './fulfillment.js';

/**
 * The static shape of the Fulfillment Part A routes (FIX-FUL-002 plan sections 10 and 12): every
 * route authenticated and authorised, every POST idempotent and opted in to the bounded serialization
 * retry, the dispatch routes staff routes under /manage, the permissions the plan names, and no body
 * field that names an actor (guard G-10).
 */
const ROUTES = fulfillmentRoutes(stubFulfillmentRoutes());
const byId = new Map(ROUTES.map((route) => [route.operationId, route]));

describe('fulfillmentRoutes', () => {
  test('the nine Part A operations', () => {
    expect([...byId.keys()].sort()).toEqual([
      'cancelServiceRequest',
      'createServiceRequest',
      'escalateManualDispatch',
      'generateMatchCandidates',
      'getMatchCandidates',
      'getServiceRequest',
      'listOpenDispatchExceptions',
      'offerJob',
      'startMatching',
    ]);
  });

  test('every route is authenticated and declares its permission', () => {
    const expected: Record<string, string> = {
      createServiceRequest: 'service-request.create',
      getServiceRequest: 'service-request.read',
      cancelServiceRequest: 'service-request.cancel',
      listOpenDispatchExceptions: 'dispatch.exception.read',
      getMatchCandidates: 'dispatch.exception.read',
      startMatching: 'dispatch.match',
      generateMatchCandidates: 'dispatch.match',
      offerJob: 'dispatch.match',
      escalateManualDispatch: 'dispatch.escalate',
    };
    for (const route of ROUTES) {
      expect(route.auth, route.operationId).toBe('authenticated');
      expect(route.access?.permission.key, route.operationId).toBe(expected[route.operationId]);
    }
  });

  test('every POST is idempotent and retries a serialization failure at most twice; no GET does', () => {
    for (const route of ROUTES) {
      if (route.method === 'POST') {
        expect(route.idempotency, route.operationId).toBe('required');
        expect(route.serializationRetries, route.operationId).toBe(2);
      } else {
        expect(route.serializationRetries, route.operationId).toBe(0);
      }
    }
  });

  test('the dispatch routes are staff routes under /manage with the staff session rules; homeowner routes are not', () => {
    for (const route of ROUTES) {
      const staff = route.path.startsWith('/api/v1/manage/');
      expect(route.access?.requiredFactors === 'multi', route.operationId).toBe(staff);
      expect(route.access?.sessionAge === 'staff', route.operationId).toBe(staff);
      // a routine operational action, not a power action (lead ruling 15)
      expect(route.access?.recentAuthentication ?? false, route.operationId).toBe(false);
    }
  });

  test('guard G-10: no route reads an actor, user, technician or requester id from a body', () => {
    const source = readFileSync(
      fileURLToPath(new URL('./fulfillment.ts', import.meta.url)),
      'utf8',
    );
    expect(source).not.toMatch(/body\.(actor|user_id|userId|technician_id|requester)/);
    expect(source).toMatch(/const actor = request\.actor/);
  });
});
