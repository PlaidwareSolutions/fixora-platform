import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { fulfillmentRoutes } from './routes/fulfillment.js';
import { publishedCase, setUpDiagnosisActors } from './test-support/diagnosis-actors.js';
import { ADDRESS, createPropertyCall, grantHousehold, homeowner } from './test-support/home-api.js';
import { type IdentityApi, sessionAs, startIdentityApi } from './test-support/identity-api.js';
import { stubFulfillmentRoutes } from './test-support/domains.js';
import { type Company, type Person, SupplyWorld } from './test-support/supply-world.js';

/**
 * FIX-FUL-005 (plan D-1 to D-4, D-6, D-9, D-10; section 3.1): every Marketplace Fulfillment route
 * against every actor kind, over the real HTTP pipeline, the real PostgreSQL and the real Customer &
 * Identity `Authorizer` with the migrated seeds. One row per route (30; FIX-FUL-007 added two, FIX-FUL-008 one). Every actor of the cast meets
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
  | 'member'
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
  'member',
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
  // FIX-FUL-008: two factors, a session of 30 minutes, the last sign-in 20 minutes ago
  'not-recent': {
    authenticatedAt: minutes(20),
    factors: ['email_code', 'totp'],
    emailVerified: false,
    sessionStartedAt: minutes(30),
  },
} as const;

interface Seed {
  /** FIX-FUL-006: the property in the path of the booking reads; absent: the fixture property. */
  readonly property?: string;
  readonly caseId: string;
  readonly requestId: string;
  readonly candidateId: string;
  readonly offerId: string;
  readonly assignmentId: string;
  readonly appointmentId: string;
}

interface SeedState {
  readonly state: string;
  readonly offer?: 'OFFERED';
  readonly assignment?: boolean;
  readonly appointment?: 'CONFIRMED' | 'EN_ROUTE';
  readonly candidate?: boolean;
  /** The request is booked from a real published diagnostic case (FIX-TECH-006). */
  readonly brief?: true;
}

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
]);
// FIX-TECH-006: the brief proves the live assignment BEFORE the pipeline authorizes, so every
// authenticated non-assigned actor of every kind meets the one domain refusal, never AUTH_FORBIDDEN
// FIX-FUL-007 D-5: the technician's own appointment read proves the live assignment first, the same way
// FIX-FUL-008 (founder round 17, GAP-1): the five technician visit commands take the brief's proof
// (the live assignment AND an ACTIVE Supply row) first, the same way
const ASSIGNMENT_PROVEN_FIRST = new Set([
  'getTechnicianDiagnosticBrief',
  'listTechnicianPropertyEquipment', // FIX-SVC-008: proves the live assignment first, as the brief
  'getTechnicianAppointment',
  'scheduleAppointment',
  'rescheduleAppointmentAsTechnician',
  'cancelAppointmentAsTechnician',
  'markTechnicianEnRoute',
  'markTechnicianArrived',
]);
const WINDOW = { starts_at: '2030-01-01T10:00:00Z', ends_at: '2030-01-01T12:00:00Z' };
const SELF: readonly Kind[] = ['tech', 'colleague', 'otherTech'];

// the grid has had 13 actor kinds since FIX-FUL-005 (the old title said 12); FIX-TECH-006 added a row, not a kind
describe('FIX-FUL-005 the Fulfillment authorization matrix (33 routes x 13 actor kinds)', () => {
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
  let publishedCaseId = '';
  let colleagueTechnicianId = '';
  const executed = { allow: 0, deny: 0 };
  /** One technician may not hold two overlapping appointments (G-8): every fixture visit gets its own day. */
  let visit = 0;

  const sql = <R extends Record<string, unknown>>(
    text: string,
    params: readonly (string | null)[] = [],
  ) => world.sql<R>(text, params);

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
    publishedCaseId = (await publishedCase(a(), await setUpDiagnosisActors(a()))).caseId;
    const owner = await homeowner(a());
    const other = await homeowner(a());
    // a household MEMBER holds service-request.read only (migration 0043): a widening of that seed is caught here
    const memberUser = await world.user();
    await sql(
      "INSERT INTO identity.household_members (household_id, user_id, household_role) VALUES ($1, $2, 'member')",
      [owner.householdId, memberUser.userId],
    );
    ownerUserId = owner.userId;
    const property = await createPropertyCall(a(), owner.principal, owner.householdId);
    propertyId = String(property.data.property_id);
    await grantHousehold(a(), propertyId, owner.householdId);
    const staff = world.reviewer;
    people = {
      anonymous: undefined,
      stranger: await world.user(),
      owner: { principal: owner.principal, userId: owner.userId },
      member: memberUser,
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

  const staffPerson = (): Person => {
    const found = people.staff;
    if (found === undefined) throw new Error('no staff');
    return found;
  };
  const personOf = (kind: Kind): Person => {
    const found = people[kind];
    if (found === undefined) throw new Error(`no ${kind}`);
    return found;
  };
  const rowOf = (operationId: string): Row => {
    const found = ROWS.find((r) => r.operationId === operationId);
    if (found === undefined) throw new Error(`no row ${operationId}`);
    return found;
  };

  /** A fresh request in `state` with the pieces the route needs, written the way the domain suites seed them. */
  async function seed(spec: SeedState): Promise<Seed> {
    visit += 1;
    const caseId = spec.brief === true ? publishedCaseId : randomUUID();
    const requestId = randomUUID();
    const candidateId = randomUUID();
    const offerId = randomUUID();
    const assignmentId = randomUUID();
    const appointmentId = randomUUID();
    await sql(
      `INSERT INTO fulfillment.service_requests
         (id, requested_at, requester_user_id, property_id, diagnostic_case_id, trade_code, postal_code, state)
       VALUES ($1, now(), $2, $3, $4, 'PLUMBING', '77406', $5)`,
      [requestId, ownerUserId, propertyId, caseId, spec.state],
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
         VALUES ($1, $2, $3, $4, $5, now() - $6::int * interval '1 day', now() - $6::int * interval '1 day' + interval '2 hours',
                 CASE WHEN $5 = 'EN_ROUTE' THEN now() END)`,
        [
          appointmentId,
          requestId,
          assignmentId,
          technicianId,
          spec.appointment,
          String(10 + visit),
        ],
      );
    }
    return { caseId, requestId, candidateId, offerId, assignmentId, appointmentId };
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
      // the outbox events of the request and of its offers, assignments and appointments (a deny that publishes is caught)
      outbox: await sql(
        `SELECT event_type FROM platform.outbox_events
          WHERE aggregate_id IN (
            SELECT $1::uuid
            UNION SELECT id FROM fulfillment.job_offers WHERE service_request_id = $1
            UNION SELECT id FROM fulfillment.assignments WHERE service_request_id = $1
            UNION SELECT id FROM fulfillment.appointments WHERE service_request_id = $1)
          ORDER BY event_type, id`,
        [s.requestId],
      ),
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
        availability_windows: [
          { starts_at: '2030-01-01T09:00:00Z', ends_at: '2030-01-01T17:00:00Z' },
        ],
      }),
      // authorised, then refused by the domain: the case is unknown to Diagnosis here and no scheduling policy is composed
      allow: { who: ['owner'], status: 404, code: 'FULFILLMENT_SERVICE_REQUEST_NOT_FOUND' },
    },
    // FIX-FUL-006: the booking reads, on the property in the query (an unknown property: the same 403)
    {
      operationId: 'getBookingOffer',
      permission: 'service-request.create',
      staff: false,
      method: 'GET',
      seed: { state: 'CREATED' },
      path: (s) =>
        `/booking/offer?property_id=${s.property ?? propertyId}&diagnostic_case_id=${s.caseId}`,
      allow: { who: ['owner'], status: 200 },
    },
    {
      operationId: 'listCaseServiceRequests',
      permission: 'service-request.read',
      staff: false,
      method: 'GET',
      seed: { state: 'CREATED' },
      path: (s) =>
        `/booking/service-requests?property_id=${s.property ?? propertyId}&diagnostic_case_id=${s.caseId}`,
      allow: { who: ['owner', 'member'], status: 200 },
    },
    {
      operationId: 'getServiceRequest',
      permission: 'service-request.read',
      staff: false,
      method: 'GET',
      seed: { state: 'CREATED' },
      path: (s) => `/service-requests/${s.requestId}`,
      allow: { who: ['owner', 'member'], status: 200 },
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
      // G-ID-009-4: the permission of the cancellation; no such question, so nothing is written
      operationId: 'answerHomeownerQuestion',
      permission: 'service-request.cancel',
      staff: false,
      method: 'POST',
      seed: { state: 'MANUAL_DISPATCH' },
      path: (s) => `/service-requests/${s.requestId}/homeowner-question/answer`,
      body: () => ({ question_id: crypto.randomUUID(), answer: 'KEEP_LOOKING' }),
      allow: { who: ['owner'], status: 409, code: 'FULFILLMENT_PRECONDITION_NOT_MET' },
    },
    {
      operationId: 'getAppointment',
      permission: 'service-request.read',
      staff: false,
      method: 'GET',
      seed: { state: 'SCHEDULED', assignment: true, appointment: 'CONFIRMED' },
      path: (s) => `/appointments/${s.appointmentId}`,
      allow: { who: ['owner', 'member'], status: 200 },
    },
    {
      operationId: 'getTechnicianEta',
      permission: 'service-request.read',
      staff: false,
      method: 'GET',
      seed: { state: 'SCHEDULED', assignment: true, appointment: 'CONFIRMED' },
      path: (s) => `/service-requests/${s.requestId}/eta`,
      allow: { who: ['owner', 'member'], status: 200 },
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
      // FIX-OPSW-006: a request no exceptions list shows (its technician is active)
      operationId: 'getDispatchRequest',
      permission: 'dispatch.exception.read',
      staff: true,
      method: 'GET',
      seed: { state: 'SCHEDULED', assignment: true, appointment: 'CONFIRMED' },
      path: (s) => `/manage/service-requests/${s.requestId}`,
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
      body: () => ({ reason_code: 'TECHNICIAN_UNRESPONSIVE' }),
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
    {
      // who staff can choose from: dispatch.assign, not the wider read permission
      operationId: 'listTechniciansForRequest',
      permission: 'dispatch.assign',
      staff: true,
      method: 'GET',
      seed: { state: 'MANUAL_DISPATCH' },
      path: (s) => `/manage/service-requests/${s.requestId}/technicians`,
      // the seeded request has no area, so nobody can be named: refused as the assign refuses it
      allow: { who: ['staff'], status: 422, code: 'FULFILLMENT_ELIGIBILITY_UNDETERMINED' },
    },
    {
      // FIX-FUL-008 (founder round 17, GAP-2): the staff takeover, a power action under dispatch.assign
      operationId: 'takeOverServiceRequest',
      permission: 'dispatch.assign',
      staff: true,
      method: 'POST',
      seed: { state: 'SCHEDULED', assignment: true, appointment: 'CONFIRMED' },
      path: (s) => `/manage/service-requests/${s.requestId}/take-over`,
      body: () => ({ expected_version: 1, reason_code: 'ASSIGNED_TECHNICIAN_SUSPENDED' }),
      allow: { who: ['staff'], status: 200 },
    },
    {
      // G-FUL-002-1 step 1: the staff ending of a visit under way, with the takeover's authority
      operationId: 'endVisitUnderWay',
      permission: 'dispatch.assign',
      staff: true,
      method: 'POST',
      seed: { state: 'SCHEDULED', assignment: true, appointment: 'EN_ROUTE' },
      path: (s) => `/manage/service-requests/${s.requestId}/end-visit`,
      body: () => ({ expected_version: 1, next_step: 'REPLACE', reason_code: 'CUSTOMER_REQUEST' }),
      allow: { who: ['staff'], status: 200 },
    },
    {
      // G-FUL-002-1, Q7a: a note about a try to reach the homeowner. The answer names the channel, one
      // word of a fixed list, never a number or an address; the scan below looks for those words, so
      // this row uses the channel whose name holds none of them
      operationId: 'recordHomeownerContact',
      permission: 'dispatch.assign',
      staff: true,
      method: 'POST',
      seed: { state: 'MANUAL_DISPATCH' },
      path: (s) => `/manage/service-requests/${s.requestId}/homeowner-contacts`,
      body: () => ({ channel: 'TEXT_MESSAGE', outcome: 'NOT_REACHED' }),
      allow: { who: ['staff'], status: 200 },
    },
    {
      // G-ID-009-4: only where placeholders are accepted; Production's refusal is in close-before-work
      operationId: 'askHomeowner',
      permission: 'dispatch.assign',
      staff: true,
      method: 'POST',
      seed: { state: 'MANUAL_DISPATCH' },
      path: (s) => `/manage/service-requests/${s.requestId}/homeowner-question`,
      body: () => ({}),
      allow: { who: ['staff'], status: 200 },
    },
    {
      // Q7a: no rule and no recorded wish, so the command itself refuses and nothing closes
      operationId: 'closeServiceRequestBeforeWork',
      permission: 'dispatch.assign',
      staff: true,
      method: 'POST',
      seed: { state: 'MANUAL_DISPATCH' },
      path: (s) => `/manage/service-requests/${s.requestId}/close-before-work`,
      body: () => ({ expected_version: 1, reason_code: 'HOMEOWNER_ASKED' }),
      allow: { who: ['staff'], status: 409, code: 'FULFILLMENT_PRECONDITION_NOT_MET' },
    },
    {
      operationId: 'listVisitsForStaff',
      permission: 'dispatch.exception.read',
      staff: true,
      method: 'GET',
      seed: { state: 'SCHEDULED', assignment: true, appointment: 'EN_ROUTE' },
      path: () => '/manage/visits-for-staff',
      allow: { who: ['staff'], status: 200 },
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
      operationId: 'getTechnicianAppointment',
      permission: 'technician.appointment.read',
      staff: false,
      method: 'GET',
      seed: { state: 'SCHEDULED', assignment: true, appointment: 'CONFIRMED' },
      path: (s) => `/technician/appointments/${s.appointmentId}`,
      allow: { who: ['tech'], status: 200 },
    },
    {
      operationId: 'listMyAssignments',
      permission: 'technician.appointment.read',
      staff: false,
      method: 'GET',
      seed: { state: 'ASSIGNED', assignment: true },
      path: () => '/technician/assignments',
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
      operationId: 'getTechnicianDiagnosticBrief',
      permission: 'technician.diagnostic-brief.read',
      staff: false,
      method: 'GET',
      seed: { state: 'ASSIGNED', assignment: true, brief: true },
      path: (s) => `/technician/service-requests/${s.requestId}/diagnostic-brief`,
      allow: { who: ['tech'], status: 200 },
    },
    {
      operationId: 'listTechnicianPropertyEquipment',
      permission: 'technician.diagnostic-brief.read',
      staff: false,
      method: 'GET',
      seed: { state: 'ASSIGNED', assignment: true, brief: true },
      path: (s) => `/technician/service-requests/${s.requestId}/equipment`,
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
    if (ASSIGNMENT_PROVEN_FIRST.has(row.operationId)) {
      return { status: 403, code: 'FULFILLMENT_ACTOR_NOT_PERMITTED' };
    }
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

  test('the matrix covers exactly the 41 Fulfillment routes, each with the permission the route declares', () => {
    const routes = fulfillmentRoutes(stubFulfillmentRoutes());
    const declared = new Map(
      routes.map((r) => [
        r.operationId,
        (r.access as { permission: { key: string } }).permission.key,
      ]),
    );
    // FIX-FUL-008: +1 (takeOverServiceRequest); FIX-FUL-006: +2 (getBookingOffer, listCaseServiceRequests)
    // FIX-SVC-008: +1 (listTechnicianPropertyEquipment); FIX-OPSW-006: +1 (getDispatchRequest)
    // G-FUL-002-1: +2 (endVisitUnderWay, listVisitsForStaff), and +2 for its Q7a
    // the staff list of technicians: +1
    expect(ROWS).toHaveLength(41);
    expect(new Map(ROWS.map((r) => [r.operationId, r.permission]))).toEqual(declared);
    // the staff routes are exactly the /manage ones
    for (const route of routes) {
      const row = ROWS.find((r) => r.operationId === route.operationId);
      expect(route.path.includes('/manage/')).toBe(row?.staff);
    }
  });

  test('the technician diagnostic brief key is held by the technician role only: no staff role, no household role (FIX-TECH-006 D3)', async () => {
    const key = 'technician.diagnostic-brief.read';
    expect(
      await sql<{ resource_type: string; recovery_allowed: boolean }>(
        'SELECT resource_type, recovery_allowed FROM identity.permissions WHERE key = $1',
        [key],
      ),
    ).toEqual([{ resource_type: 'organization', recovery_allowed: false }]);
    expect(
      (
        await sql<{ role: string }>(
          `SELECT r.key AS role FROM identity.role_permissions l
             JOIN identity.roles r ON r.id = l.role_id
             JOIN identity.permissions p ON p.id = l.permission_id
            WHERE p.key = $1 ORDER BY r.key`,
          [key],
        )
      ).map((row) => row.role),
    ).toEqual(['technician']);
    expect(
      await sql(
        `SELECT 1 FROM identity.household_role_permissions h
           JOIN identity.permissions p ON p.id = h.permission_id WHERE p.key = $1`,
        [key],
      ),
    ).toEqual([]);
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
        if (line !== `${kind}: ${String(wanted.status)} ${wanted.code}`)
          mismatches.push(
            `${row.operationId} ${line} (wanted ${String(wanted.status)} ${wanted.code})`,
          );
        executed.deny += 1;
      }
      expect(await fingerprint(seeded)).toBe(before);
      // an unknown resource answers like a foreign one (no existence oracle) for the resource-bound routes
      if (!row.staff && /[0-9a-f]{8}-/.test(row.path(seeded))) {
        const unknown = {
          ...seeded,
          property: randomUUID(),
          requestId: randomUUID(),
          offerId: randomUUID(),
          appointmentId: randomUUID(),
        };
        const who = row.allow.who[0] ?? 'owner';
        const result = await call(row, unknown, who);
        expect([result.status, result.code]).toEqual([
          403,
          ASSIGNMENT_PROVEN_FIRST.has(row.operationId)
            ? 'FULFILLMENT_ACTOR_NOT_PERMITTED'
            : 'AUTH_FORBIDDEN',
        ]);
      }
      // then each allowed kind, on a fresh fixture of its own
      for (const kind of row.allow.who) {
        const fresh = kind === row.allow.who[0] ? seeded : await seed(row.seed);
        const got = await call(row, fresh, kind);
        const line = `${kind}: ${String(got.status)} ${String(got.code)}`;
        if (line !== `${kind}: ${String(row.allow.status)} ${String(row.allow.code)}`)
          mismatches.push(
            `${row.operationId} ALLOW ${line} (wanted ${String(row.allow.status)} ${String(row.allow.code)})`,
          );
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

  // ---- beyond the cross product ------------------------------------------------------------------
  const auditRowsOf = (id: string) =>
    sql<{
      actor_type: string;
      actor_id: string;
      action: string;
      reason: string | null;
      before_summary: { state?: string } | null;
      after_summary: { state?: string; authority?: string } | null;
      request_id: string | null;
      correlation_id: string | null;
    }>(
      'SELECT actor_type, actor_id, action, reason, before_summary, after_summary, request_id, correlation_id FROM platform.audit_events WHERE resource_id = $1 ORDER BY occurred_at, audit_id',
      [id],
    );

  test('a suspended account is refused on every mutating route its role otherwise allows, and nothing is written', async () => {
    const mismatches: string[] = [];
    for (const row of ROWS.filter((r) => r.method === 'POST')) {
      const kind = row.allow.who[0] ?? 'owner';
      const who = people[kind];
      if (who === undefined) continue;
      const seeded = await seed(row.seed);
      const before = await fingerprint(seeded);
      await sql("UPDATE identity.users SET status = 'SUSPENDED' WHERE id = $1", [who.userId]);
      try {
        const got = await call(row, seeded, kind);
        if (got.status !== 403 && got.status !== 401) {
          mismatches.push(
            `${row.operationId} (${kind}) answered ${String(got.status)} ${String(got.code)}`,
          );
        }
      } finally {
        await sql("UPDATE identity.users SET status = 'ACTIVE' WHERE id = $1", [who.userId]);
      }
      if ((await fingerprint(seeded)) !== before)
        mismatches.push(`${row.operationId} wrote while suspended`);
    }
    expect(mismatches).toEqual([]);
  });

  test('a technician whose membership ended is refused on every technician route (the grant is the membership, not the technician row)', async () => {
    const removed = await world.member(companyA.id, 'technician');
    const removedId = randomUUID();
    await sql(
      "INSERT INTO supply.technicians (id, contractor_id, user_id, status) VALUES ($1, $2, $3, 'ACTIVE')",
      [removedId, companyA.id, removed.userId],
    );
    await sql(
      'UPDATE identity.role_assignments SET revoked_at = now() WHERE user_id = $1 AND scope_id = $2',
      [removed.userId, companyA.id],
    );
    await world.endMembership(companyA.id, removed.userId);
    const mismatches: string[] = [];
    for (const row of ROWS.filter((r) => r.allow.who.includes('tech'))) {
      const seeded = await seed(row.seed);
      const before = await fingerprint(seeded);
      const got = await a().call({
        operationId: row.operationId,
        method: row.method,
        path: `/api/v1${row.path(seeded)}`,
        principal: removed.principal,
        ...(row.method === 'POST' ? { key: randomUUID(), body: row.body?.(seeded) ?? {} } : {}),
      });
      if (got.status !== 403)
        mismatches.push(`${row.operationId}: ${String(got.status)} ${String(got.code)}`);
      if ((await fingerprint(seeded)) !== before) mismatches.push(`${row.operationId} wrote`);
    }
    expect(mismatches).toEqual([]);
  });

  test('the staff read of one request tells nobody else whether a request exists (FIX-OPSW-006)', async () => {
    const row = rowOf('getDispatchRequest');
    const real = await seed(row.seed);
    const unknown = { ...real, requestId: randomUUID() };
    const mismatches: string[] = [];
    for (const kind of KINDS.filter((k) => !row.allow.who.includes(k))) {
      const wanted = denial(row, kind);
      const got = await call(row, unknown, kind);
      if (got.status !== wanted.status || got.code !== wanted.code)
        mismatches.push(`${kind}: ${String(got.status)} ${String(got.code)}`);
    }
    expect(mismatches).toEqual([]);
    const staff = await call(row, unknown, 'staff');
    expect([staff.status, staff.code]).toEqual([404, 'FULFILLMENT_SERVICE_REQUEST_NOT_FOUND']);
  });

  test('the request names its home and its case only to the household of that home: nobody else, not a closed account, not a household whose access to the home ended, and the names open nothing by themselves', async () => {
    const row = rowOf('getServiceRequest');
    const seeded = await seed(row.seed);
    for (const kind of KINDS) {
      const got = await call(row, seeded, kind);
      if (kind === 'owner' || kind === 'member') {
        expect(got.data, kind).toMatchObject({
          property_id: propertyId,
          diagnostic_case_id: seeded.caseId,
        });
        continue;
      }
      const text = JSON.stringify(got.body);
      expect(text, kind).not.toContain(propertyId);
      expect(text, kind).not.toContain(seeded.caseId);
    }
    const read = (operationId: string, path: string, principal: Person['principal']) =>
      a().call({ operationId, method: 'GET', path: `/api/v1${path}`, principal });
    const home = (who: Person) => read('getProperty', `/properties/${propertyId}`, who.principal);
    const problem = (id: string, who: Person) =>
      read('getDiagnosticCase', `/diagnostics/${id}`, who.principal);
    // the home: the reads of the home decide, as before
    expect((await home(personOf('member'))).status).toBe(200);
    for (const kind of ['otherHomeowner', 'stranger', 'tech', 'adminA'] as const)
      expect((await home(personOf(kind))).status, kind).not.toBe(200);
    // the case: a request that names a case of another home does not open it, for the owner either
    const foreign = await seed({ state: 'CREATED', brief: true });
    expect((await call(row, foreign, 'owner')).data.diagnostic_case_id).toBe(publishedCaseId);
    for (const kind of ['owner', 'member', 'otherHomeowner', 'tech', 'adminA'] as const)
      expect((await problem(publishedCaseId, personOf(kind))).status, kind).toBe(404);

    // a person whose account was closed reads neither the request nor anything it names
    const former = await world.user();
    await sql(
      `INSERT INTO identity.household_members (household_id, user_id, household_role)
       SELECT household_id, $1, 'member' FROM identity.household_members WHERE user_id = $2`,
      [former.userId, ownerUserId],
    );
    const asFormer = () => read('getServiceRequest', row.path(seeded), former.principal);
    expect((await asFormer()).status).toBe(200);
    // a membership ends only when its account closes
    await sql("UPDATE identity.users SET status = 'CLOSED' WHERE id = $1", [former.userId]);
    await sql('UPDATE identity.household_members SET ended_at = now() WHERE user_id = $1', [
      former.userId,
    ]);
    const after = await asFormer();
    expect([after.status, after.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    expect(JSON.stringify(after.body)).not.toContain(propertyId);
    expect(JSON.stringify(after.body)).not.toContain(seeded.caseId);
    expect((await home(former)).status).not.toBe(200);
  });

  test('a household whose access to the home was taken away reads neither the request nor what it names, while its accounts stay open', async () => {
    const mover = await homeowner(a());
    const created = await createPropertyCall(a(), mover.principal, mover.householdId);
    const movedFrom = String(created.data.property_id);
    await grantHousehold(a(), movedFrom, mover.householdId);
    const [requestId, caseId] = [randomUUID(), randomUUID()];
    await sql(
      `INSERT INTO fulfillment.service_requests
         (id, requested_at, requester_user_id, property_id, diagnostic_case_id, trade_code, postal_code, state)
       VALUES ($1, now(), $2, $3, $4, 'PLUMBING', '77406', 'CREATED')`,
      [requestId, mover.userId, movedFrom, caseId],
    );
    const read = (operationId: string, path: string) =>
      a().call({ operationId, method: 'GET', path: `/api/v1${path}`, principal: mover.principal });
    const request = () => read('getServiceRequest', `/service-requests/${requestId}`);
    const before = await request();
    expect(before.status).toBe(200);
    expect(before.data).toMatchObject({ property_id: movedFrom, diagnostic_case_id: caseId });

    const revoked = await sql(
      `UPDATE identity.property_access_grants SET revoked_at = now()
        WHERE property_id = $1 AND household_id = $2 AND revoked_at IS NULL RETURNING id`,
      [movedFrom, mover.householdId],
    );
    expect(revoked).toHaveLength(1);
    const [account] = await sql<{ status: string }>(
      'SELECT status FROM identity.users WHERE id = $1',
      [mover.userId],
    );
    expect(account?.status).toBe('ACTIVE');

    // the person who made the request is refused too: having made it gives no access
    const after = await request();
    expect([after.status, after.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    expect(JSON.stringify(after.body)).not.toContain(movedFrom);
    expect(JSON.stringify(after.body)).not.toContain(caseId);
    expect((await read('getProperty', `/properties/${movedFrom}`)).status).not.toBe(200);
  });

  test('a staff member who is the technician cannot dispatch themself (OD-SEC-H-S1-01) nor somebody of their company (G-FUL-002-2) over HTTP, and nothing is written', async () => {
    const staffTech = await world.staffUser();
    const ownRow = randomUUID();
    await sql(
      "INSERT INTO supply.technicians (id, contractor_id, user_id, status) VALUES ($1, $2, $3, 'ACTIVE')",
      [ownRow, companyA.id, staffTech.userId],
    );
    const seeded = await seed({ state: 'MANUAL_DISPATCH' });
    const before = await fingerprint(seeded);
    for (const assignee of [ownRow, colleagueTechnicianId]) {
      const got = await a().call({
        operationId: 'assignTechnician',
        method: 'POST',
        path: `/api/v1/manage/service-requests/${seeded.requestId}/assign`,
        principal: staffTech.principal,
        key: randomUUID(),
        body: { assignee_technician_id: assignee },
      });
      expect([got.status, got.code]).toEqual([403, 'FULFILLMENT_ACTOR_NOT_PERMITTED']);
      expect(await fingerprint(seeded)).toBe(before);
    }
    // a staff member without a tie to that company is not refused for it
    const other = await call(
      {
        ...rowOf('assignTechnician'),
        body: () => ({ assignee_technician_id: colleagueTechnicianId }),
      },
      seeded,
      'staff',
    );
    expect(other.status).toBe(422); // authorised, then the eligibility source (none composed) refuses
  });

  test('no technician-facing response holds the requester, the property, the diagnostic case, the street address or a coordinate (OD-W4-09); staff responses hold no address or contact', async () => {
    const technicianRows = ROWS.filter((r) => !r.staff && r.allow.who.includes('tech'));
    const staffRows = ROWS.filter((r) => r.staff);
    const scan = async (rows: readonly Row[], kind: Kind) => {
      for (const row of rows) {
        const seeded = await seed(row.seed);
        const got = await call(row, seeded, kind);
        const text = JSON.stringify(got.body);
        for (const secret of [
          ownerUserId,
          propertyId,
          seeded.caseId,
          ADDRESS.line1,
          ADDRESS.line2,
          ADDRESS.city,
        ]) {
          expect(text, `${row.operationId} leaked ${secret}`).not.toContain(secret);
        }
        expect(text, row.operationId).not.toMatch(
          /latitude|longitude|coordinates|street|e-?mail|phone/i,
        );
        if (kind === 'tech') {
          expect(text, row.operationId).not.toMatch(
            /requester|property_id|diagnostic_case|display_name/i,
          );
        }
      }
    };
    await scan(technicianRows, 'tech');
    await scan(staffRows, 'staff');
  });

  test('FIX-FUL-008: the takeover is a power action: a staff session signed in more than 15 minutes ago is refused, nothing written; the routine dispatch routes still accept it', async () => {
    const staff = staffPerson();
    const stale = sessionAs(staff.principal, 'not-recent');
    const seeded = await seed(rowOf('takeOverServiceRequest').seed);
    const before = await fingerprint(seeded);
    const got = await a().call({
      operationId: 'takeOverServiceRequest',
      method: 'POST',
      path: `/api/v1/manage/service-requests/${seeded.requestId}/take-over`,
      principal: stale,
      key: randomUUID(),
      body: { expected_version: 1, reason_code: 'ASSIGNED_TECHNICIAN_SUSPENDED' },
    });
    expect([got.status, got.code]).toEqual([401, 'AUTH_RECENT_SIGN_IN_REQUIRED']);
    expect(await fingerprint(seeded)).toBe(before);
    const listed = await a().call({
      operationId: 'listOpenDispatchExceptions',
      method: 'GET',
      path: '/api/v1/manage/dispatch-exceptions',
      principal: stale,
    });
    expect(listed.status).toBe(200);
    // and a stale version is a conflict, not an overwrite
    const conflict = await a().call({
      operationId: 'takeOverServiceRequest',
      method: 'POST',
      path: `/api/v1/manage/service-requests/${seeded.requestId}/take-over`,
      principal: staff.principal,
      key: randomUUID(),
      body: { expected_version: 7, reason_code: 'ASSIGNED_TECHNICIAN_SUSPENDED' },
    });
    expect([conflict.status, conflict.code]).toEqual([409, 'VERSION_CONFLICT']);
    expect(await fingerprint(seeded)).toBe(before);
  });

  test('H-S1 retry: the same Idempotency-Key replays the stored answer once; the same key with another body is refused; one audit row', async () => {
    const seeded = await seed({ state: 'OFFERING', offer: 'OFFERED' });
    const key = randomUUID();
    const send = (body: unknown) =>
      a().call({
        operationId: 'escalateManualDispatch',
        method: 'POST',
        path: `/api/v1/manage/service-requests/${seeded.requestId}/escalate`,
        principal: staffPerson().principal,
        key,
        body,
      });
    const first = await send({ reason_code: 'TECHNICIAN_UNRESPONSIVE' });
    expect(first.status).toBe(200);
    const replay = await send({ reason_code: 'TECHNICIAN_UNRESPONSIVE' });
    expect(replay.status).toBe(200);
    expect(replay.headers.get('idempotency-replayed')).toBe('true');
    expect(replay.data).toEqual(first.data);
    const reused = await send({ reason_code: 'SAFETY_CONCERN' });
    expect([reused.status, reused.code]).toEqual([409, 'IDEMPOTENCY_KEY_REUSED']);
    expect(
      (await auditRowsOf(seeded.requestId)).filter((r) => r.action === 'service_request.escalate'),
    ).toHaveLength(1);
    expect(
      (
        await sql<{ n: string }>(
          'SELECT count(*) AS n FROM fulfillment.dispatch_attempts WHERE service_request_id = $1',
          [seeded.requestId],
        )
      )[0]?.n,
    ).toBe('1');
  });

  test('the ops fallback (OD-W4-01, H-3): automation that cannot match leaves a request the staff list shows, the audited script path is audited with the signed-in staff member, and nobody is silently assigned', async () => {
    const seeded = await seed({ state: 'CREATED', candidate: false });
    const staff = staffPerson();
    const step = (operationId: string, path: string, body?: unknown) =>
      a().call({
        operationId,
        method: 'POST',
        path: `/api/v1/manage/service-requests/${seeded.requestId}/${path}`,
        principal: staff.principal,
        key: randomUUID(),
        body: body ?? {},
      });
    expect((await step('startMatching', 'start-matching')).status).toBe(200);
    const generated = await step('generateMatchCandidates', 'generate-candidates');
    expect(generated.status).toBe(200);
    // no policy and no candidate pool are composed: the request is routed to a person, with a closed reason
    expect(generated.data).toMatchObject({ routed_to: 'MANUAL_DISPATCH' });
    expect(String(generated.data.reason)).toMatch(/^[A-Z][A-Z0-9_]*$/);
    expect(generated.data.offer).toBeUndefined();

    const listed = await a().call({
      operationId: 'listOpenDispatchExceptions',
      method: 'GET',
      path: '/api/v1/manage/dispatch-exceptions',
      principal: staff.principal,
    });
    const found = (listed.data.exceptions as { service_request_id: string; state: string }[]).find(
      (e) => e.service_request_id === seeded.requestId,
    );
    expect(found).toMatchObject({ state: 'MANUAL_DISPATCH' });

    // the script's next move runs the same eligibility checks (none composed): refused, still in manual dispatch
    const assign = await step('assignTechnician', 'assign', {
      assignee_technician_id: technicianId,
    });
    expect([assign.status, assign.code]).toEqual([422, 'FULFILLMENT_ELIGIBILITY_UNDETERMINED']);
    expect((await fingerprint(seeded)).includes('"MANUAL_DISPATCH"')).toBe(true);

    const rows = await auditRowsOf(seeded.requestId);
    expect(rows.map((r) => r.action)).toEqual([
      'service_request.start_matching',
      'service_request.generate_candidates',
    ]);
    for (const row of rows) {
      expect(row).toMatchObject({ actor_type: 'user', actor_id: staff.userId });
      expect(row.request_id).not.toBeNull();
      expect(row.correlation_id).not.toBeNull();
      expect(row.before_summary).toHaveProperty('state');
      expect(row.after_summary).toHaveProperty('state');
    }
    expect(rows.map((r) => r.after_summary?.authority)).toEqual([
      'dispatch.match',
      'dispatch.match',
    ]);
    expect(rows[1]?.reason).toBe(generated.data.reason);
  });
});
