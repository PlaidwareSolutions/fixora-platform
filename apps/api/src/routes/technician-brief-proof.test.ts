import { randomUUID } from 'node:crypto';

import { AppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import { stubFulfillmentRoutes } from '../test-support/domains.js';
import { fulfillmentRoutes } from './fulfillment.js';
import type { ApiRequest } from '../http/router.js';

/**
 * FIX-TECH-006 Part A, fix round M1 and M2: the two assignment proofs of the diagnostic brief, each
 * pinned on its own through the route's real resolver and handler over counting stubs. The resolver
 * proves the assignment before the organization is named; the handler proves it again right before any
 * data is read. If the assignment ends between the two (a gap of one request), the handler is the only
 * thing between the caller and the three owner-domain reads, and it must refuse with ZERO reads.
 */
const USER = randomUUID();
const REQUEST = randomUUID();
const TECHNICIAN = randomUUID();

function build(options: {
  getAssignment: () => Promise<unknown>;
  active: readonly string[] | Error;
}) {
  const calls = { getAssignment: 0, brief: 0, propertyContext: 0, media: 0, requestFacts: 0 };
  const base = stubFulfillmentRoutes();
  const routes = fulfillmentRoutes({
    ...base,
    application: {
      ...base.application,
      queries: {
        ...base.application.queries,
        getAssignment: (async () => {
          calls.getAssignment += 1;
          return options.getAssignment();
        }) as never,
      },
      lookups: {
        ...base.application.lookups,
        technicianOfRequest: () => Promise.resolve(TECHNICIAN),
        requestFacts: () => {
          calls.requestFacts += 1;
          return Promise.resolve({
            id: REQUEST,
            propertyId: randomUUID(),
            diagnosticCaseId: randomUUID(),
            requesterUserId: randomUUID(),
            serviceRegionId: null,
            postalCode: '77406',
          } as never);
        },
      },
    },
    contractorOfTechnician: () => Promise.resolve(randomUUID()),
    workOfRequests: () => Promise.resolve([]),
    activeTechnicianIdsOfUser: () =>
      options.active instanceof Error
        ? Promise.reject(options.active)
        : Promise.resolve(options.active),
    technicianBrief: {
      ...base.technicianBrief,
      brief: () => {
        calls.brief += 1;
        return Promise.reject(new Error('the brief must not be read'));
      },
      propertyContext: () => {
        calls.propertyContext += 1;
        return Promise.reject(new Error('the property context must not be read'));
      },
      media: () => {
        calls.media += 1;
        return Promise.reject(new Error('the media must not be read'));
      },
      equipment: () => Promise.reject(new Error('the equipment must not be read')),
    },
  });
  const route = routes.find((r) => r.operationId === 'getTechnicianDiagnosticBrief');
  if (route === undefined) throw new Error('route missing');
  const request = {
    params: { requestId: REQUEST },
    actor: { kind: 'user', id: USER },
  } as unknown as ApiRequest;
  const organization = route.access?.organization;
  if (organization === undefined) throw new Error('the brief declares an organization resolver');
  return { calls, route, request, organization };
}

describe('the technician brief proves the assignment twice, each proof on its own', () => {
  test('M2: an assignment that ends between the resolver and the handler is refused with zero reads', async () => {
    let n = 0;
    const { calls, route, request, organization } = build({
      active: [TECHNICIAN],
      getAssignment: () => {
        n += 1;
        if (n === 1) return Promise.resolve({});
        return Promise.reject(
          new AppError({
            code: 'FULFILLMENT_ACTOR_NOT_PERMITTED',
            status: 403,
            title: 'refused',
          } as never),
        );
      },
    });
    expect(await organization(request)).toBeTypeOf('string'); // call 1: the resolver passes
    await expect(route.handle(request)).rejects.toMatchObject({
      code: 'FULFILLMENT_ACTOR_NOT_PERMITTED', // call 2: the handler refuses
    });
    expect(calls).toEqual({
      getAssignment: 2,
      requestFacts: 0,
      brief: 0,
      propertyContext: 0,
      media: 0,
    });
  });

  test('M1: a technician whose Supply row is not ACTIVE is refused by the resolver and by the handler, each alone, with zero reads', async () => {
    const { calls, route, request, organization } = build({
      active: [],
      getAssignment: () => Promise.resolve({}),
    });
    await expect(organization(request)).rejects.toMatchObject({
      code: 'FULFILLMENT_ACTOR_NOT_PERMITTED',
    });
    await expect(route.handle(request)).rejects.toMatchObject({
      code: 'FULFILLMENT_ACTOR_NOT_PERMITTED',
    });
    expect(calls).toEqual({
      getAssignment: 2,
      requestFacts: 0,
      brief: 0,
      propertyContext: 0,
      media: 0,
    });
  });

  test('FIX-FUL-008 review m1: Supply unreadable during the standing proof is the typed retryable port error, with zero reads', async () => {
    const { calls, request, organization } = build({
      active: new Error('supply down'),
      getAssignment: () => Promise.resolve({}),
    });
    await expect(organization(request)).rejects.toMatchObject({
      code: 'FULFILLMENT_PORT_UNAVAILABLE',
    });
    expect(calls).toMatchObject({ requestFacts: 0, brief: 0, propertyContext: 0, media: 0 });
  });
});
