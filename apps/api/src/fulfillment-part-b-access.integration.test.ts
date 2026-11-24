import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { createPropertyCall, grantHousehold, homeowner } from './test-support/home-api.js';
import {
  type IdentityApi,
  type Principal,
  activeUser,
  startIdentityApi,
} from './test-support/identity-api.js';
import { type Company, type Person, SupplyWorld } from './test-support/supply-world.js';

/**
 * FIX-FUL-002 Part B through the real pipeline, PostgreSQL and the composed Customer & Identity
 * `Authorizer`: a technician route is authorised in the signed-in user's OWN technician's contractor
 * (never a body or a path id); another company's technician, a homeowner, staff and a stranger are
 * refused 403, anonymous 401; a technician sees only their own offer and area-level fields; the
 * homeowner appointment routes are property-typed like Part A's (an unknown appointment answers 403
 * like a stranger's); no policy and no candidate pool are composed here, so an acceptance is refused
 * for review and writes nothing (fail closed). The happy paths are the domain suites'.
 */
describe('FIX-FUL-002 Part B: technician and homeowner appointment routes with the real Authorizer', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let world: SupplyWorld;
  let company: Company;
  let other: Company;
  let technician: Person;
  let rival: Person;
  let technicianId = '';
  let owner: { principal: Principal; userId: string; householdId: string };
  let stranger: Principal;
  let requestId = '';
  let offerId = '';
  let appointmentId = '';

  const sql = (text: string, params: readonly (string | null)[] = []) => world.sql(text, params);

  beforeAll(async () => {
    api = await startIdentityApi({});
    world = new SupplyWorld(a());
    await world.start();
    company = await world.company();
    other = await world.company();
    technician = company.tech;
    rival = other.tech;
    technicianId = randomUUID();
    for (const [id, who, org] of [
      [technicianId, technician, company.id],
      [randomUUID(), rival, other.id],
    ] as const) {
      await sql(
        "INSERT INTO supply.technicians (id, contractor_id, user_id, status) VALUES ($1, $2, $3, 'ACTIVE')",
        [id, org, who.userId],
      );
    }
    owner = await homeowner(a());
    stranger = (await activeUser(a())).principal;
    const property = await createPropertyCall(a(), owner.principal, owner.householdId);
    const propertyId = String(property.data.property_id);
    await grantHousehold(a(), propertyId, owner.householdId);
    requestId = randomUUID();
    await sql(
      `INSERT INTO fulfillment.service_requests
         (id, requested_at, requester_user_id, property_id, diagnostic_case_id, trade_code, postal_code, state)
       VALUES ($1, now(), $2, $3, $4, 'PLUMBING', '77406', 'ASSIGNED')`,
      [requestId, owner.userId, propertyId, randomUUID()],
    );
    const candidateId = randomUUID();
    await sql(
      `INSERT INTO fulfillment.match_candidates (id, service_request_id, technician_id, eligibility_result, eligibility_evaluated_at)
       VALUES ($1, $2, $3, 'ELIGIBLE', now() - interval '1 minute')`,
      [candidateId, requestId, technicianId],
    );
    offerId = randomUUID();
    await sql(
      `INSERT INTO fulfillment.job_offers (id, match_candidate_id, service_request_id, technician_id, state, offered_at, expires_at)
       VALUES ($1, $2, $3, $4, 'OFFERED', now(), now() + interval '2 hours')`,
      [offerId, candidateId, requestId, technicianId],
    );
    const assignmentId = randomUUID();
    await sql(
      `INSERT INTO fulfillment.assignments (id, match_candidate_id, service_request_id, technician_id, assigned_at)
       VALUES ($1, $2, $3, $4, now())`,
      [assignmentId, candidateId, requestId, technicianId],
    );
    appointmentId = randomUUID();
    await sql(
      `INSERT INTO fulfillment.appointments
         (id, service_request_id, assignment_id, technician_id, state, window_starts_at, window_ends_at)
       VALUES ($1, $2, $3, $4, 'CONFIRMED', now() + interval '3 days', now() + interval '3 days 2 hours')`,
      [appointmentId, requestId, assignmentId, technicianId],
    );
  }, 120_000);
  afterAll(async () => {
    await api?.close();
  });

  const call = (
    operationId: string,
    method: 'GET' | 'POST',
    path: string,
    principal: Principal | undefined,
    body?: unknown,
  ) =>
    a().call({
      operationId,
      method,
      path: `/api/v1${path}`,
      ...(principal === undefined ? {} : { principal }),
      ...(method === 'POST' ? { key: randomUUID(), body: body ?? {} } : {}),
    });

  test('a technician reads their own offer, area level only; another company, a stranger and anonymous are refused', async () => {
    const mine = await call(
      'getJobOffer',
      'GET',
      `/technician/job-offers/${offerId}`,
      technician.principal,
    );
    expect(mine.status).toBe(200);
    expect(Object.keys(mine.data).sort()).toEqual([
      'availability_windows',
      'expires_at',
      'id',
      'offered_at',
      'postal_code',
      'service_region_id',
      'service_request_id',
      'state',
      'trade_code',
      'version',
    ]);
    expect(
      (await call('getJobOffer', 'GET', `/technician/job-offers/${offerId}`, rival.principal))
        .status,
    ).toBe(403);
    expect(
      (await call('getJobOffer', 'GET', `/technician/job-offers/${offerId}`, stranger)).status,
    ).toBe(403);
    expect(
      (await call('getJobOffer', 'GET', `/technician/job-offers/${offerId}`, owner.principal))
        .status,
    ).toBe(403);
    expect(
      (
        await call(
          'getJobOffer',
          'GET',
          `/technician/job-offers/${offerId}`,
          world.reviewer.principal,
        )
      ).status,
    ).toBe(403);
    expect(
      (await call('getJobOffer', 'GET', `/technician/job-offers/${offerId}`, undefined)).status,
    ).toBe(401);
    // another company's technician passes the organization check for THEIR company and is refused by the command
    expect(
      (await call('listMyJobOffers', 'GET', '/technician/job-offers', rival.principal)).data,
    ).toMatchObject({ offers: [] });
  });

  test('accepting with no policy or candidate pool composed is refused for review and writes nothing', async () => {
    const before = await sql('SELECT state FROM fulfillment.job_offers WHERE id = $1', [offerId]);
    const refused = await call(
      'acceptJobOffer',
      'POST',
      `/technician/job-offers/${offerId}/accept`,
      technician.principal,
    );
    expect(refused.status).toBe(422);
    expect(refused.code).toBe('FULFILLMENT_ELIGIBILITY_UNDETERMINED');
    expect(await sql('SELECT state FROM fulfillment.job_offers WHERE id = $1', [offerId])).toEqual(
      before,
    );
    const foreign = await call(
      'acceptJobOffer',
      'POST',
      `/technician/job-offers/${offerId}/accept`,
      rival.principal,
    );
    expect(foreign.status).toBe(403);
    expect(
      (await call('acceptJobOffer', 'POST', `/technician/job-offers/${offerId}/accept`, stranger))
        .status,
    ).toBe(403);
    expect(
      (
        await call(
          'declineJobOffer',
          'POST',
          `/technician/job-offers/${randomUUID()}/decline`,
          technician.principal,
        )
      ).status,
    ).toBe(403);
  });

  test('the technician sees their appointment and may go en route; the location route always refuses and writes nothing', async () => {
    const list = await call(
      'listMyAppointments',
      'GET',
      '/technician/appointments',
      technician.principal,
    );
    expect(list.status).toBe(200);
    const found = (list.data.appointments as { id: string }[]).map((x) => x.id);
    expect(found).toContain(appointmentId);
    expect(
      (
        await call(
          'markTechnicianEnRoute',
          'POST',
          `/technician/appointments/${appointmentId}/en-route`,
          rival.principal,
        )
      ).status,
    ).toBe(403);
    const en = await call(
      'markTechnicianEnRoute',
      'POST',
      `/technician/appointments/${appointmentId}/en-route`,
      technician.principal,
    );
    expect(en.status).toBe(200);
    expect(en.data).toMatchObject({ appointment: { state: 'EN_ROUTE' } });
    const location = await call(
      'updateOperationalLocation',
      'POST',
      '/technician/location',
      technician.principal,
      { latitude: 41.1, longitude: -95.1 },
    );
    expect(location.status).toBe(422);
    expect(location.code).toBe('FULFILLMENT_LOCATION_CAPTURE_NOT_DECIDED');
    expect(await sql('SELECT 1 FROM fulfillment.technician_operational_locations')).toEqual([]);
  });

  test('the homeowner reads their appointment and the ETA; a stranger and an unknown appointment are both 403', async () => {
    const mine = await call(
      'getAppointment',
      'GET',
      `/appointments/${appointmentId}`,
      owner.principal,
    );
    expect(mine.status).toBe(200);
    // FIX-FUL-007: what this viewer may do now, in the homeowner's shape
    expect(Object.keys(mine.data).sort()).toEqual([
      'allowed_actions',
      'id',
      'service_request_id',
      'state',
      // FIX-FUL-006 review m7: the region's zone (null when unknown)
      'time_zone',
      'version',
      'window_ends_at',
      'window_starts_at',
    ]);
    expect(
      (await call('getAppointment', 'GET', `/appointments/${appointmentId}`, stranger)).status,
    ).toBe(403);
    expect(
      (await call('getAppointment', 'GET', `/appointments/${randomUUID()}`, owner.principal))
        .status,
    ).toBe(403);
    expect(
      (await call('getAppointment', 'GET', `/appointments/${appointmentId}`, undefined)).status,
    ).toBe(401);
    const eta = await call(
      'getTechnicianEta',
      'GET',
      `/service-requests/${requestId}/eta`,
      owner.principal,
    );
    expect(eta.status).toBe(200);
    expect(eta.data).toMatchObject({ available: false, reason: 'NO_ETA_SOURCE' });
    // a technician holds no homeowner key
    expect(
      (
        await call(
          'getTechnicianEta',
          'GET',
          `/service-requests/${requestId}/eta`,
          technician.principal,
        )
      ).status,
    ).toBe(403);
  });

  test('a stranger cannot reschedule or cancel; an en-route appointment cannot be cancelled by its homeowner', async () => {
    const window = { starts_at: '2030-01-01T10:00:00Z', ends_at: '2030-01-01T12:00:00Z' };
    expect(
      (
        await call(
          'rescheduleAppointmentAsHomeowner',
          'POST',
          `/appointments/${appointmentId}/reschedule`,
          stranger,
          window,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await call(
          'cancelAppointmentAsHomeowner',
          'POST',
          `/appointments/${appointmentId}/cancel`,
          stranger,
          { reason_code: 'OTHER' },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await call(
          'cancelAppointmentAsHomeowner',
          'POST',
          `/appointments/${appointmentId}/cancel`,
          owner.principal,
          { reason_code: 'free text' },
        )
      ).status,
    ).toBe(400);
    const refused = await call(
      'cancelAppointmentAsHomeowner',
      'POST',
      `/appointments/${appointmentId}/cancel`,
      owner.principal,
      { reason_code: 'OTHER' },
    );
    expect(refused.status).toBe(409);
  });

  test("a technician at two companies reads the offers of both; the organization comes from the resource, so a colleague of one company is refused the other's offer", async () => {
    const secondRow = randomUUID();
    await world.enroll(technician, other.id, 'technician');
    await sql(
      "INSERT INTO supply.technicians (id, contractor_id, user_id, status) VALUES ($1, $2, $3, 'ACTIVE')",
      [secondRow, other.id, technician.userId],
    );
    const request2 = randomUUID();
    await sql(
      `INSERT INTO fulfillment.service_requests (id, requested_at, requester_user_id, property_id, diagnostic_case_id, trade_code, postal_code, state)
       VALUES ($1, now(), $2, $3, $4, 'PLUMBING', '77406', 'OFFERING')`,
      [request2, owner.userId, randomUUID(), randomUUID()],
    );
    const candidate2 = randomUUID();
    await sql(
      `INSERT INTO fulfillment.match_candidates (id, service_request_id, technician_id, eligibility_result, eligibility_evaluated_at)
       VALUES ($1, $2, $3, 'ELIGIBLE', now() - interval '1 minute')`,
      [candidate2, request2, secondRow],
    );
    const offer2 = randomUUID();
    await sql(
      `INSERT INTO fulfillment.job_offers (id, match_candidate_id, service_request_id, technician_id, state, offered_at, expires_at)
       VALUES ($1, $2, $3, $4, 'OFFERED', now(), now() + interval '2 hours')`,
      [offer2, candidate2, request2, secondRow],
    );
    // both companies' offers are readable by the one user, each authorised in its own company
    expect(
      (await call('getJobOffer', 'GET', `/technician/job-offers/${offerId}`, technician.principal))
        .status,
    ).toBe(200);
    expect(
      (await call('getJobOffer', 'GET', `/technician/job-offers/${offer2}`, technician.principal))
        .status,
    ).toBe(200);
    const listed = await call(
      'listMyJobOffers',
      'GET',
      '/technician/job-offers',
      technician.principal,
    );
    expect((listed.data.offers as { id: string }[]).map((o) => o.id)).toEqual(
      expect.arrayContaining([offerId, offer2]),
    );
    // the first company's colleague is a member of the first company only: refused the second company's offer
    expect(
      (
        await call(
          'getJobOffer',
          'GET',
          `/technician/job-offers/${offer2}`,
          company.admin.principal,
        )
      ).status,
    ).toBe(403);
  });
});
