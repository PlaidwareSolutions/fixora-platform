import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { fulfillmentRoutes } from './routes/fulfillment.js';
import { createPropertyCall, grantHousehold, homeowner } from './test-support/home-api.js';
import { type IdentityApi, sessionAs, startIdentityApi } from './test-support/identity-api.js';
import { stubFulfillmentRoutes } from './test-support/domains.js';
import { type Company, type Person, SupplyWorld } from './test-support/supply-world.js';

/**
 * FIX-FUL-005 (plan D-1 to D-4, D-6, D-9, D-10; section 3.1): every Marketplace Fulfillment route
 * against every actor kind, over the real HTTP pipeline, the real PostgreSQL and the real Customer &
 * Identity `Authorizer` with the migrated seeds. One row per route (26). Every actor of the cast meets
 * every route: the row names who is ALLOWED and what an allowed call answers; everyone else is DENIED
 * (401 anonymous, 403 otherwise, the staff session rules on the staff routes) and every deny must leave
 * the fixture's fingerprint unchanged (nothing written). An allowed call is a success where the domain
 * can succeed with no policy and no candidate pool composed (the production default until the values
 * and ports exist), or the SPECIFIED refusal after authorization passed (never a 401 or 403): the happy
 * paths with fixture ports are the domain suites'.
 */
type Kind =
  | 'anonymous'
  | 'stranger'
  | 'owner'
  | 'otherHomeowner'
  | 'tech'
  | 'colleague'
  | 'otherTech'
  | 'adminA'
  | 'adminB'
  | 'staff'
  | 'staffOneFactor'
  | 'staffTooOld';

const KINDS: readonly Kind[] = [
  'anonymous',
  'stranger',
  'owner',
  'otherHomeowner',
  'tech',
  'colleague',
  'otherTech',
  'adminA',
  'adminB',
  'staff',
  'staffOneFactor',
  'staffTooOld',
];

const minutes = (n: number): string => new Date(Date.now() - n * 60_000).toISOString();
const hours = (n: number): string => new Date(Date.now() - n * 3_600_000).toISOString();
const SESSIONS = {
  'one-factor': {
    authenticatedAt: minutes(1),
    factors: ['email_code'],
    emailVerified: false,
    sessionStartedAt: minutes(1),
  },
  'too-old': {
    authenticatedAt: minutes(1),
    factors: ['email_code', 'totp'],
    emailVerified: false,
    sessionStartedAt: hours(9),
  },
} as const;

interface Seed {
  readonly requestId: string;
  readonly candidateId: string;
  readonly offerId: string;
  readonly assignmentId: string;
  readonly appointmentId: string;
}

type SeedState = {
  readonly state: string;
  readonly offer?: 'OFFERED';
  readonly assignment?: boolean;
  readonly appointment?: 'CONFIRMED' | 'EN_ROUTE';
  readonly candidate?: boolean;
};

interface Allow {
  readonly who: readonly Kind[];
  readonly status: number;
  readonly code?: string;
}

interface Row {
  readonly operationId: string;
  readonly permission: string;
  readonly staff: boolean;
  readonly method: 'GET' | 'POST';
  readonly seed: SeedState;
  readonly path: (seed: Seed) => string;
  readonly body?: (seed: Seed) => unknown;
  readonly allow: Allow;
}

const TECHNICIAN_RESOURCE = new Set([
  'getJobOffer',
  'acceptJobOffer',
  'declineJobOffer',
  'getAssignment',
  'scheduleAppointment',
  'rescheduleAppointmentAsTechnician',
  'cancelAppointmentAsTechnician',
  'markTechnicianEnRoute',
  'markTechnicianArrived',
]);
const WINDOW = { starts_at: '2030-01-01T10:00:00Z', ends_at: '2030-01-01T12:00:00Z' };
const SELF: readonly Kind[] = ['tech', 'colleague', 'otherTech'];

describe('FIX-FUL-005 the Fulfillment authorization matrix (26 routes x 12 actor kinds)', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let world: SupplyWorld;
  let people: Record<Kind, Person | undefined>;
  let companyA: Company;
  let technicianId = '';
  let propertyId = '';
  let ownerUserId = '';
  let colleagueTechnicianId = '';
  const executed = { allow: 0, deny: 0 };
  /** One technician may not hold two overlapping appointments (G-8): every fixture visit gets its own day. */
  let visit = 0;

  const sql = <R extends Record<string, unknown>>(text: string, params: readonly (string | null)[] = []) =>
    world.sql<R>(text, params);

  beforeAll(async () => {
    api = await startIdentityApi({ sessions: SESSIONS });
    world = new SupplyWorld(a());
    await world.start();
    companyA = await world.company();
    const companyB = await world.company();
    const colleague = await world.member(companyA.id, 'technician');
    technicianId = randomUUID();
    colleagueTechnicianId = randomUUID();
    const otherTechnicianId = randomUUID();
    for (const [id, who, org] of [
      [technicianId, companyA.tech, companyA.id],
      [colleagueTechnicianId, colleague, companyA.id],
      [otherTechnicianId, companyB.tech, companyB.id],
    ] as const) {
      await sql(
        "INSERT INTO supply.technicians (id, contractor_id, user_id, status) VALUES ($1, $2, $3, 'ACTIVE')",
        [id, org, who.userId],
      );
    }
    const owner = await homeowner(a());
    const other = await homeowner(a());
    ownerUserId = owner.userId;
    const property = await createPropertyCall(a(), owner.principal, owner.householdId);
    propertyId = String(property.data.property_id);
    await grantHousehold(a(), propertyId, owner.householdId);
    const staff = world.reviewer;
    people = {
      anonymous: undefined,
      stranger: await world.user(),
      owner: { principal: owner.principal, userId: owner.userId },
      otherHomeowner: { principal: other.principal, userId: other.userId },
      tech: companyA.tech,
      colleague,
      otherTech: companyB.tech,
      adminA: companyA.admin,
      adminB: companyB.admin,
      staff,
      staffOneFactor: { ...staff, principal: sessionAs(staff.principal, 'one-factor') },
      staffTooOld: { ...staff, principal: sessionAs(staff.principal, 'too-old') },
    };
  }, 180_000);
  afterAll(async () => {
    await api?.close();
  });

  /** A fresh request in `state` with the pieces the route needs, written the way the domain suites seed them. */
  async function seed(spec: SeedState): Promise<Seed> {
    visit += 1;
    const requestId = randomUUID();
    const candidateId = randomUUID();
    const offerId = randomUUID();
    const assignmentId = randomUUID();
    const appointmentId = randomUUID();
    await sql(
      `INSERT INTO fulfillment.service_requests
         (id, requested_at, requester_user_id, property_id, diagnostic_case_id, trade_code, postal_code, state)
       VALUES ($1, now(), $2, $3, $4, 'PLUMBING', '77406', $5)`,
      [requestId, ownerUserId, propertyId, randomUUID(), spec.state],
    );
    if (spec.candidate !== false) {
      await sql(
        `INSERT INTO fulfillment.match_candidates (id, service_request_id, technician_id, eligibility_result, eligibility_evaluated_at)
         VALUES ($1, $2, $3, 'ELIGIBLE', now() - interval '1 minute')`,
        [candidateId, requestId, technicianId],
      );
    }
    if (spec.offer !== undefined) {
      await sql(
        `INSERT INTO fulfillment.job_offers (id, match_candidate_id, service_request_id, technician_id, state, offered_at, expires_at)
         VALUES ($1, $2, $3, $4, 'OFFERED', now(), now() + interval '2 hours')`,
        [offerId, candidateId, requestId, technicianId],
      );
    }
    if (spec.assignment === true) {
      await sql(
        `INSERT INTO fulfillment.assignments (id, match_candidate_id, service_request_id, technician_id, assigned_at)
         VALUES ($1, $2, $3, $4, now())`,
        [assignmentId, candidateId, requestId, technicianId],
      );
    }
    if (spec.appointment !== undefined) {
      await sql(
        `INSERT INTO fulfillment.appointments
           (id, service_request_id, assignment_id, technician_id, state, window_starts_at, window_ends_at, en_route_at)
         VALUES ($1, $2, $3, $4, $5, now() + $6::int * interval '1 day', now() + $6::int * interval '1 day' + interval '2 hours',
                 CASE WHEN $5 = 'EN_ROUTE' THEN now() END)`,
        [appointmentId, requestId, assignmentId, technicianId, spec.appointment, String(10 + visit)],
      );
    }
    return { requestId, candidateId, offerId, assignmentId, appointmentId };
  }

  /** Everything a call on this fixture could have written (plan D-4): equal before and after = nothing written. */
  async function fingerprint(s: Seed): Promise<string> {
    const q = async (text: string) => await sql(text, [s.requestId]);
    return JSON.stringify({
      request: await q('SELECT state, version FROM fulfillment.service_requests WHERE id = $1'),
      candidates: await q(
        'SELECT id, withdrawn_at FROM fulfillment.match_candidates WHERE service_request_id = $1 ORDER BY id',
      ),
      offers: await q(
        'SELECT id, state, version FROM fulfillment.job_offers WHERE service_request_id = $1 ORDER BY id',
      ),
      assignments: await q(
        'SELECT id, ended_at FROM fulfillment.assignments WHERE service_request_id = $1 ORDER BY id',
      ),
      appointments: await q(
        'SELECT id, state, version FROM fulfillment.appointments WHERE service_request_id = $1 ORDER BY id',
      ),
      decisions: await q(
        'SELECT count(*) AS n FROM fulfillment.fulfillment_decisions WHERE service_request_id = $1',
      ),
      attempts: await q(
        'SELECT count(*) AS n FROM fulfillment.dispatch_attempts WHERE service_request_id = $1',
      ),
      operations: await q(
        'SELECT count(*) AS n FROM fulfillment.aggregate_operations WHERE aggregate_id = $1',
      ),
      audit: await q('SELECT count(*) AS n FROM platform.audit_events WHERE resource_id = $1'),
      // the property's requests (a create writes a NEW request on the same property)
      siblings: await sql(
        'SELECT count(*) AS n FROM fulfillment.service_requests WHERE property_id = $1',
        [propertyId],
      ),
    });
  }

  const ROWS: readonly Row[] = [
    // ---- homeowner, property-typed -------------------------------------------------------------
    {
      operationId: 'createServiceRequest',
      permission: 'service-request.create',
      staff: false,
      method: 'POST',
      seed: { state: 'CREATED' },
      path: () => '/service-requests',
      body: () => ({
        property_id: propertyId,
        diagnostic_case_id: randomUUID(),
        trade_code: 'PLUMBING',
        urgency: 'STANDARD',
        availability_windows: [{ starts_at: '2030-01-01T09:00:00Z', ends_at: '2030-01-01T17:00:00Z' }],
      }),
      // authorised, then refused by the domain: the case is unknown to Diagnosis here and no scheduling policy is composed
      allow: { who: ['owner'], status: 404, code: 'FULFILLMENT_SERVICE_REQUEST_NOT_FOUND' },
    },
    {
      operationId: 'getServiceRequest',
      permission: 'service-request.read',
      staff: false,
      method: 'GET',
      seed: { state: 'CREATED' },
      path: (s) => `/service-requests/${s.requestId}`,
      allow: { who: ['owner'], status: 200 },
    },
    {
      operationId: 'cancelServiceRequest',
      permission: 'service-request.cancel',
      staff: false,
      method: 'POST',
      seed: { state: 'CREATED' },
      path: (s) => `/service-requests/${s.requestId}/cancel`,
      body: () => ({ reason_code: 'NO_LONGER_NEEDED' }),
      allow: { who: ['owner'], status: 200 },
    },
    {
      operationId: 'getAppointment',
      permission: 'service-request.read',
      staff: false,
      method: 'GET',
      seed: { state: 'SCHEDULED', assignment: true, appointment: 'CONFIRMED' },
      path: (s) => `/appointments/${s.appointmentId}`,
      allow: { who: ['owner'], status: 200 },
    },
    {
      operationId: 'getTechnicianEta',
      permission: 'service-request.read',
      staff: false,
      method: 'GET',
      seed: { state: 'SCHEDULED', assignment: true, appointment: 'CONFIRMED' },
      path: (s) => `/service-requests/${s.requestId}/eta`,
      allow: { who: ['owner'], status: 200 },
    },
    {
      operationId: 'rescheduleAppointmentAsHomeowner',
      permission: 'appointment.reschedule',
      staff: false,
      method: 'POST',
      seed: { state: 'SCHEDULED', assignment: true, appointment: 'CONFIRMED' },
      path: (s) => `/appointments/${s.appointmentId}/reschedule`,
      body: () => WINDOW,
      allow: { who: ['owner'], status: 422, code: 'FULFILLMENT_BOOKING_POLICY_UNAVAILABLE' },
    },
    {
      operationId: 'cancelAppointmentAsHomeowner',
      permission: 'appointment.cancel',
      staff: false,
      method: 'POST',
      seed: { state: 'SCHEDULED', assignment: true, appointment: 'CONFIRMED' },
      path: (s) => `/appointments/${s.appointmentId}/cancel`,
      body: () => ({ reason_code: 'OTHER' }),
      allow: { who: ['owner'], status: 200 },
    },
    // ---- dispatch staff (/manage), the audited script of OD-W4-01 ---------------------------------
    {
      operationId: 'listOpenDispatchExceptions',
      permission: 'dispatch.exception.read',
      staff: true,
      method: 'GET',
      seed: { state: 'MANUAL_DISPATCH' },
      path: () => '/manage/dispatch-exceptions',
      allow: { who: ['staff'], status: 200 },
    },
    {
      operationId: 'getMatchCandidates',
      permission: 'dispatch.exception.read',
      staff: true,
      method: 'GET',
      seed: { state: 'MANUAL_DISPATCH' },
      path: (s) => `/manage/service-requests/${s.requestId}/candidates`,
      allow: { who: ['staff'], status: 200 },
    },
    {
      operationId: 'startMatching',
      permission: 'dispatch.match',
      staff: true,
      method: 'POST',
      seed: { state: 'CREATED', candidate: false },
      path: (s) => `/manage/service-requests/${s.requestId}/start-matching`,
      allow: { who: ['staff'], status: 200 },
    },
    {
      operationId: 'generateMatchCandidates',
      permission: 'dispatch.match',
      staff: true,
      method: 'POST',
      seed: { state: 'MATCHING', candidate: false },
      path: (s) => `/manage/service-requests/${s.requestId}/generate-candidates`,
      // no pool or policy composed: a COMMITTED routing to manual dispatch, never an offer
      allow: { who: ['staff'], status: 200 },
    },
    {
      operationId: 'offerJob',
      permission: 'dispatch.match',
      staff: true,
      method: 'POST',
      seed: { state: 'OFFERING' },
      path: (s) => `/manage/service-requests/${s.requestId}/offer`,
      allow: { who: ['staff'], status: 200 },
    },
    {
      operationId: 'escalateManualDispatch',
      permission: 'dispatch.escalate',
      staff: true,
      method: 'POST',
      seed: { state: 'OFFERING', offer: 'OFFERED' },
      path: (s) => `/manage/service-requests/${s.requestId}/escalate`,
      body: () => ({ reason_code: 'STAFF_ESCALATION' }),
      allow: { who: ['staff'], status: 200 },
    },
    {
      operationId: 'assignTechnician',
      permission: 'dispatch.assign',
      staff: true,
      method: 'POST',
      seed: { state: 'MANUAL_DISPATCH' },
      path: (s) => `/manage/service-requests/${s.requestId}/assign`,
      body: () => ({ assignee_technician_id: technicianId }),
      // no eligibility source composed: the same check refuses, nobody is silently assigned
      allow: { who: ['staff'], status: 422, code: 'FULFILLMENT_ELIGIBILITY_UNDETERMINED' },
    },
    // ---- technician, organization-typed (the contractor of the resource's technician row) ----------
    {
      operationId: 'listMyJobOffers',
      permission: 'job-offer.read',
      staff: false,
      method: 'GET',
      seed: { state: 'OFFERING', offer: 'OFFERED' },
      path: () => '/technician/job-offers',
      allow: { who: SELF, status: 200 },
    },
    {
      operationId: 'getJobOffer',
      permission: 'job-offer.read',
      staff: false,
      method: 'GET',
      seed: { state: 'OFFERING', offer: 'OFFERED' },
      path: (s) => `/technician/job-offers/${s.offerId}`,
      allow: { who: ['tech'], status: 200 },
    },
    {
      operationId: 'acceptJobOffer',
      permission: 'job-offer.respond',
      staff: false,
      method: 'POST',
      seed: { state: 'OFFERING', offer: 'OFFERED' },
      path: (s) => `/technician/job-offers/${s.offerId}/accept`,
      allow: { who: ['tech'], status: 422, code: 'FULFILLMENT_ELIGIBILITY_UNDETERMINED' },
    },
    {
      operationId: 'declineJobOffer',
      permission: 'job-offer.respond',
      staff: false,
      method: 'POST',
      seed: { state: 'OFFERING', offer: 'OFFERED' },
      path: (s) => `/technician/job-offers/${s.offerId}/decline`,
      allow: { who: ['tech'], status: 200 },
    },
    {
      operationId: 'listMyAppointments',
      permission: 'technician.appointment.read',
      staff: false,
      method: 'GET',
      seed: { state: 'SCHEDULED', assignment: true, appointment: 'CONFIRMED' },
      path: () => '/technician/appointments',
      allow: { who: SELF, status: 200 },
    },
    {
      operationId: 'getAssignment',
      permission: 'technician.appointment.read',
      staff: false,
      method: 'GET',
      seed: { state: 'ASSIGNED', assignment: true },
      path: (s) => `/technician/service-requests/${s.requestId}/assignment`,
      allow: { who: ['tech'], status: 200 },
    },
    {
      operationId: 'scheduleAppointment',
      permission: 'technician.appointment.schedule',
      staff: false,
      method: 'POST',
      seed: { state: 'ASSIGNED', assignment: true },
      path: (s) => `/technician/service-requests/${s.requestId}/appointment`,
      body: () => WINDOW,
      allow: { who: ['tech'], status: 422, code: 'FULFILLMENT_BOOKING_POLICY_UNAVAILABLE' },
    },
    {
      operationId: 'rescheduleAppointmentAsTechnician',
      permission: 'technician.appointment.reschedule',
      staff: false,
      method: 'POST',
      seed: { state: 'SCHEDULED', assignment: true, appointment: 'CONFIRMED' },
      path: (s) => `/technician/appointments/${s.appointmentId}/reschedule`,
      body: () => WINDOW,
      allow: { who: ['tech'], status: 422, code: 'FULFILLMENT_BOOKING_POLICY_UNAVAILABLE' },
    },
    {
      operationId: 'cancelAppointmentAsTechnician',
      permission: 'technician.appointment.cancel',
      staff: false,
      method: 'POST',
      seed: { state: 'SCHEDULED', assignment: true, appointment: 'CONFIRMED' },
      path: (s) => `/technician/appointments/${s.appointmentId}/cancel`,
      body: () => ({ reason_code: 'OTHER' }),
      allow: { who: ['tech'], status: 200 },
    },
    {
      operationId: 'markTechnicianEnRoute',
      permission: 'technician.appointment.progress',
      staff: false,
      method: 'POST',
      seed: { state: 'SCHEDULED', assignment: true, appointment: 'CONFIRMED' },
      path: (s) => `/technician/appointments/${s.appointmentId}/en-route`,
      allow: { who: ['tech'], status: 200 },
    },
    {
      operationId: 'markTechnicianArrived',
      permission: 'technician.appointment.progress',
      staff: false,
      method: 'POST',
      seed: { state: 'SCHEDULED', assignment: true, appointment: 'EN_ROUTE' },
      path: (s) => `/technician/appointments/${s.appointmentId}/arrived`,
      allow: { who: ['tech'], status: 200 },
    },
    {
      operationId: 'updateOperationalLocation',
      permission: 'technician.location.update',
      staff: false,
      method: 'POST',
      seed: { state: 'ASSIGNED', assignment: true },
      path: () => '/technician/location',
      body: () => ({ latitude: 41.1, longitude: -95.1 }),
      // authorised, then refused for every technician: capture is not decided (OD-W4-05)
      allow: { who: SELF, status: 422, code: 'FULFILLMENT_LOCATION_CAPTURE_NOT_DECIDED' },
    },
  ];

  /** The expected refusal of a kind that is not allowed on a row. */
  function denial(row: Row, kind: Kind): { status: number; code: string } {
    if (kind === 'anonymous') return { status: 401, code: 'AUTH_REQUIRED' };
    if (row.staff && kind === 'staffOneFactor')
      return { status: 401, code: 'AUTH_MULTI_FACTOR_REQUIRED' };
    if (row.staff && kind === 'staffTooOld') return { status: 401, code: 'AUTH_SESSION_TOO_OLD' };
    // a colleague of the same company passes the organization check of a resource-bound technician route
    // (the resource's company is theirs) and is refused by the command: it is not their offer or visit
    if (kind === 'colleague' && TECHNICIAN_RESOURCE.has(row.operationId)) {
      return { status: 403, code: 'FULFILLMENT_ACTOR_NOT_PERMITTED' };
    }
    return { status: 403, code: 'AUTH_FORBIDDEN' };
  }

  const call = (row: Row, seeded: Seed, kind: Kind) =>
    a().call({
      operationId: row.operationId,
      method: row.method,
      path: `/api/v1${row.path(seeded)}`,
      ...(people[kind] === undefined ? {} : { principal: people[kind].principal }),
      ...(row.method === 'POST' ? { key: randomUUID(), body: row.body?.(seeded) ?? {} } : {}),
    });

  test('the matrix covers exactly the 26 Fulfillment routes, each with the permission the route declares', () => {
    const routes = fulfillmentRoutes(stubFulfillmentRoutes());
    const declared = new Map(
      routes.map((r) => [r.operationId, (r.access as { permission: { key: string } }).permission.key]),
    );
    expect(ROWS).toHaveLength(26);
    expect(new Map(ROWS.map((r) => [r.operationId, r.permission]))).toEqual(declared);
    // the staff routes are exactly the /manage ones
    for (const route of routes) {
      const row = ROWS.find((r) => r.operationId === route.operationId);
      expect(route.path.includes('/manage/')).toBe(row?.staff);
    }
  });

  for (const row of ROWS) {
    test(`${row.operationId} (${row.permission}): ${String(KINDS.length)} actor kinds, allow ${row.allow.who.join('+')}`, async () => {
      const mismatches: string[] = [];
      const seeded = await seed(row.seed);
      // every deny first: nothing may be written by any of them
      const before = await fingerprint(seeded);
      for (const kind of KINDS) {
        if (row.allow.who.includes(kind)) continue;
        const wanted = denial(row, kind);
        const got = await call(row, seeded, kind);
        const line = `${kind}: ${String(got.status)} ${String(got.code)}`;
        if (line !== `${kind}: ${String(wanted.status)} ${wanted.code}`) mismatches.push(`${row.operationId} ${line} (wanted ${String(wanted.status)} ${wanted.code})`);
        executed.deny += 1;
      }
      expect(await fingerprint(seeded)).toBe(before);
      // an unknown resource answers like a foreign one (no existence oracle) for the resource-bound routes
      if (!row.staff && /[0-9a-f]{8}-/.test(row.path(seeded))) {
        const unknown = { ...seeded, requestId: randomUUID(), offerId: randomUUID(), appointmentId: randomUUID() };
        const who = row.allow.who[0] ?? 'owner';
        const result = await call(row, unknown, who);
        expect(result.status).toBe(403);
      }
      // then each allowed kind, on a fresh fixture of its own
      for (const kind of row.allow.who) {
        const fresh = kind === row.allow.who[0] ? seeded : await seed(row.seed);
        const got = await call(row, fresh, kind);
        const line = `${kind}: ${String(got.status)} ${String(got.code)}`;
        if (line !== `${kind}: ${String(row.allow.status)} ${String(row.allow.code)}`) mismatches.push(`${row.operationId} ALLOW ${line} (wanted ${String(row.allow.status)} ${String(row.allow.code)})`);
        executed.allow += 1;
      }
      expect(mismatches).toEqual([]);
    });
  }

  test('the matrix ran every cell: the allow and deny counts cannot shrink without this file changing', () => {
    const allowed = ROWS.reduce((n, r) => n + r.allow.who.length, 0);
    expect(executed.allow).toBe(allowed);
    expect(executed.deny).toBe(ROWS.length * KINDS.length - allowed);
  });
});
