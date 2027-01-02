import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { ADDRESS, createPropertyCall, grantHousehold, homeowner } from './test-support/home-api.js';
import {
  type CallResult,
  type IdentityApi,
  startIdentityApi,
} from './test-support/identity-api.js';
import { type Company, type Person, SupplyWorld } from './test-support/supply-world.js';

/**
 * FIX-FUL-007 over HTTP, the real pipeline, PostgreSQL and the real `Authorizer` (plan sections 4
 * and 5): each audience reads its own shape (the homeowner an object, the technician words), the
 * words follow the viewer's permissions, the technician's single read refuses every non-participant
 * with the same bytes, the request names its current appointment, and the technician's job list is
 * the assignee's own, offer-born and staff-assigned, in the organizations the caller is authorised
 * in. The harness composes no scheduling policy (the production default until a version is
 * active), so RESCHEDULE is never a word here: the policy-present path is the domain suite's and
 * the browser suite's.
 */
describe('FIX-FUL-007: the visit read model over HTTP', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let world: SupplyWorld;
  let companyA: Company;
  let companyB: Company;
  let colleague: Person;
  let technicianId = '';
  let colleagueTechnicianId = '';
  let owner: Awaited<ReturnType<typeof homeowner>>;
  let member: Person;
  let propertyId = '';
  let visit = 0;

  const sql = <R extends Record<string, unknown>>(
    text: string,
    params: readonly (string | null)[] = [],
  ) => world.sql<R>(text, params);

  beforeAll(async () => {
    api = await startIdentityApi();
    world = new SupplyWorld(a());
    await world.start();
    companyA = await world.company();
    companyB = await world.company();
    colleague = await world.member(companyA.id, 'technician');
    technicianId = randomUUID();
    colleagueTechnicianId = randomUUID();
    for (const [id, who, org] of [
      [technicianId, companyA.tech, companyA.id],
      [colleagueTechnicianId, colleague, companyA.id],
      [randomUUID(), companyB.tech, companyB.id],
    ] as const) {
      await sql(
        "INSERT INTO supply.technicians (id, contractor_id, user_id, status) VALUES ($1, $2, $3, 'ACTIVE')",
        [id, org, who.userId],
      );
    }
    owner = await homeowner(a());
    member = await world.user();
    await sql(
      "INSERT INTO identity.household_members (household_id, user_id, household_role) VALUES ($1, $2, 'member')",
      [owner.householdId, member.userId],
    );
    const property = await createPropertyCall(a(), owner.principal, owner.householdId);
    propertyId = String(property.data.property_id);
    await grantHousehold(a(), propertyId, owner.householdId);
  }, 180_000);
  afterAll(async () => {
    await api?.close();
  });

  interface Seeded {
    readonly requestId: string;
    readonly assignmentId: string;
    readonly appointmentId: string;
  }

  /** A request with a live assignment of `tech` (offer-born unless `staff`), and an appointment unless told not to. */
  async function seed(
    options: {
      readonly tech?: string;
      readonly appointment?: 'CONFIRMED' | 'EN_ROUTE' | 'ARRIVED' | 'CANCELLED' | null;
      readonly staff?: boolean;
      readonly state?: 'ASSIGNED' | 'SCHEDULED' | 'MANUAL_DISPATCH';
      readonly requester?: string;
      /** The household's times ended before now. */
      readonly timesOver?: boolean;
    } = {},
  ): Promise<Seeded> {
    visit += 1;
    const tech = options.tech ?? technicianId;
    const requestId = randomUUID();
    const candidateId = randomUUID();
    const assignmentId = randomUUID();
    const appointmentId = randomUUID();
    await sql(
      `INSERT INTO fulfillment.service_requests
         (id, requested_at, requester_user_id, property_id, diagnostic_case_id, trade_code, postal_code, state)
       VALUES ($1, now(), $2, $3, $4, 'PLUMBING', '77406', $5)`,
      [
        requestId,
        options.requester ?? owner.userId,
        propertyId,
        randomUUID(),
        options.state ?? 'SCHEDULED',
      ],
    );
    await sql(
      `INSERT INTO fulfillment.request_availability_windows (service_request_id, starts_at, ends_at)
       VALUES ($1, now() + $2::interval, now() + $2::interval + interval '8 hours')`,
      [requestId, options.timesOver === true ? '-3 days' : '3 days'],
    );
    await sql(
      `INSERT INTO fulfillment.match_candidates (id, service_request_id, technician_id, eligibility_result, eligibility_evaluated_at)
       VALUES ($1, $2, $3, 'ELIGIBLE', now() - interval '1 minute')`,
      [candidateId, requestId, tech],
    );
    let offerId: string | null = null;
    if (options.staff !== true) {
      offerId = randomUUID();
      await sql(
        `INSERT INTO fulfillment.job_offers (id, match_candidate_id, service_request_id, technician_id, state, offered_at, expires_at, responded_at)
         VALUES ($1, $2, $3, $4, 'ACCEPTED', now() - interval '5 minutes', now() + interval '2 hours', now())`,
        [offerId, candidateId, requestId, tech],
      );
    }
    await sql(
      `INSERT INTO fulfillment.assignments (id, match_candidate_id, service_request_id, technician_id, job_offer_id, assigned_at)
       VALUES ($1, $2, $3, $4, $5, now() + $6::int * interval '1 millisecond')`,
      [assignmentId, candidateId, requestId, tech, offerId, String(visit)],
    );
    if (options.appointment !== null) {
      const state = options.appointment ?? 'CONFIRMED';
      await sql(
        `INSERT INTO fulfillment.appointments
           (id, service_request_id, assignment_id, technician_id, state, window_starts_at, window_ends_at,
            en_route_at, arrived_at, cancelled_at)
         VALUES ($1, $2, $3, $4, $5, now() - $6::int * interval '1 day', now() - $6::int * interval '1 day' + interval '2 hours',
                 CASE WHEN $5 IN ('EN_ROUTE', 'ARRIVED') THEN now() END,
                 CASE WHEN $5 = 'ARRIVED' THEN now() END,
                 CASE WHEN $5 = 'CANCELLED' THEN now() END)`,
        [appointmentId, requestId, assignmentId, tech, state, String(10 + visit)],
      );
    }
    return { requestId, assignmentId, appointmentId };
  }

  const get = (operationId: string, path: string, who?: Person): Promise<CallResult> =>
    a().call({
      operationId,
      method: 'GET',
      path: `/api/v1${path}`,
      ...(who === undefined ? {} : { principal: who.principal }),
    });
  const techRead = (id: string, who: Person = companyA.tech) =>
    get('getTechnicianAppointment', `/technician/appointments/${id}`, who);
  const ownerPerson = (): Person => ({ principal: owner.principal, userId: owner.userId });
  const brief = (got: CallResult) => [got.status, got.code];
  const refusalBytes = (got: CallResult): string => {
    const rest = Object.fromEntries(Object.entries(got.body).filter(([key]) => key !== 'meta'));
    return JSON.stringify([got.status, rest]);
  };

  test('the assignee reads its own appointment with the server words, by state; never the homeowner shape', async () => {
    const expected: Record<string, readonly string[]> = {
      // no scheduling version is composed: RESCHEDULE is not offered (and nothing says why)
      CONFIRMED: ['CANCEL', 'MARK_EN_ROUTE'],
      EN_ROUTE: ['MARK_ARRIVED'],
      ARRIVED: [],
      CANCELLED: [],
    };
    for (const [state, words] of Object.entries(expected)) {
      const seeded = await seed({ appointment: state as 'CONFIRMED' });
      const got = await techRead(seeded.appointmentId);
      expect([state, got.status]).toEqual([state, 200]);
      expect(got.data.allowed_actions, state).toEqual(words);
      expect(Object.keys(got.data).sort()).toEqual(
        [
          'allowed_actions',
          'id',
          'service_request_id',
          'state',
          'version',
          'window_ends_at',
          'window_starts_at',
          // FIX-TECH-020: the single read alone states the zone; this harness composes no zone
          // source, so it is null (the domain suite and the browser proof read real values)
          'time_zone',
        ].sort(),
      );
      expect(got.data.time_zone).toBeNull();
      // the list carries the same words for the same row
      const list = await get('listMyAppointments', '/technician/appointments', companyA.tech);
      const row = (list.data.appointments as { id: string; allowed_actions: string[] }[]).find(
        (r) => r.id === seeded.appointmentId,
      );
      if (state !== 'CANCELLED') expect(row?.allowed_actions, state).toEqual(words);
    }
  });

  test('no oracle: an unknown appointment, a colleague, another company, the homeowner, a user with no row and the displaced technician answer the same bytes', async () => {
    const mine = await seed();
    const ended = await seed();
    await sql(
      "UPDATE fulfillment.assignments SET ended_at = assigned_at + interval '1 minute', end_reason = 'REQUEST_CANCELLED' WHERE id = $1",
      [ended.assignmentId],
    );
    const answers = new Set<string>();
    const cases: readonly [string, string, Person][] = [
      ['unknown appointment', randomUUID(), companyA.tech],
      ['colleague of the same company', mine.appointmentId, colleague],
      ['technician of another company', mine.appointmentId, companyB.tech],
      ['the homeowner of the request', mine.appointmentId, ownerPerson()],
      ['a user with no technician row', mine.appointmentId, world.reviewer],
      ['the administrator of the company', mine.appointmentId, companyA.admin],
      ['the displaced technician (assignment ended)', ended.appointmentId, companyA.tech],
    ];
    for (const [label, id, who] of cases) {
      const got = await techRead(id, who);
      expect([label, got.status, got.code]).toEqual([
        label,
        403,
        'FULFILLMENT_ACTOR_NOT_PERMITTED',
      ]);
      expect(got.data.allowed_actions, label).toBeUndefined();
      answers.add(refusalBytes(got));
    }
    expect(answers.size).toBe(1);
    // the displaced technician's list omits it too
    const list = await get('listMyAppointments', '/technician/appointments', companyA.tech);
    expect((list.data.appointments as { id: string }[]).map((r) => r.id)).not.toContain(
      ended.appointmentId,
    );
    expect((await techRead(mine.appointmentId)).status).toBe(200);
    expect(
      (await get('getTechnicianAppointment', `/technician/appointments/${mine.appointmentId}`))
        .status,
    ).toBe(401);
  });

  test('the words follow the permission the action route needs: withdrawing technician.appointment.progress removes both progress words and nothing else', async () => {
    const seeded = await seed();
    const KEY = 'technician.appointment.progress';
    await sql(
      `DELETE FROM identity.role_permissions WHERE permission_id = (SELECT id FROM identity.permissions WHERE key = $1)
         AND role_id = (SELECT id FROM identity.roles WHERE key = 'technician')`,
      [KEY],
    );
    try {
      expect((await techRead(seeded.appointmentId)).data.allowed_actions).toEqual(['CANCEL']);
    } finally {
      await sql(
        `INSERT INTO identity.role_permissions (role_id, permission_id)
         SELECT r.id, p.id FROM identity.roles r CROSS JOIN identity.permissions p
          WHERE r.key = 'technician' AND p.key = $1`,
        [KEY],
      );
    }
    expect((await techRead(seeded.appointmentId)).data.allowed_actions).toEqual([
      'CANCEL',
      'MARK_EN_ROUTE',
    ]);
  });

  test('the homeowner reads the object shape: the requester owner may cancel with the server reasons; a household member may not; no replacement window (OD-FUL-007-01)', async () => {
    const seeded = await seed();
    const path = `/appointments/${seeded.appointmentId}`;
    const asOwner = await get('getAppointment', path, ownerPerson());
    expect(asOwner.status).toBe(200);
    expect(asOwner.data.allowed_actions).toEqual({
      reschedule: { windows: [] },
      cancel: {
        reason_codes: [
          'NO_LONGER_NEEDED',
          'FOUND_ANOTHER_PROVIDER',
          'SCHEDULING_CONFLICT',
          'OTHER',
        ],
      },
    });
    const asMember = await get('getAppointment', path, member);
    expect(asMember.status).toBe(200);
    expect(asMember.data.allowed_actions).toEqual({
      reschedule: { windows: [] },
      cancel: { reason_codes: [] },
    });
    // a visit under way: nothing to cancel
    const underway = await seed({ appointment: 'EN_ROUTE' });
    expect(
      (await get('getAppointment', `/appointments/${underway.appointmentId}`, ownerPerson())).data
        .allowed_actions,
    ).toEqual({ reschedule: { windows: [] }, cancel: { reason_codes: [] } });
    // what the list said is what the command does
    const cancelled = await a().call({
      operationId: 'cancelAppointmentAsHomeowner',
      method: 'POST',
      path: `/api/v1${path}/cancel`,
      principal: owner.principal,
      key: randomUUID(),
      body: { reason_code: 'OTHER' },
    });
    expect(cancelled.status).toBe(200);
  });

  test('G-HO-009-1: until the technician is on the way a homeowner cancels free: no Commerce row, the job stays with its technician; after that it is refused and nothing changes', async () => {
    const cancel = (appointmentId: string): Promise<CallResult> =>
      a().call({
        operationId: 'cancelAppointmentAsHomeowner',
        method: 'POST',
        path: `/api/v1/appointments/${appointmentId}/cancel`,
        principal: owner.principal,
        key: randomUUID(),
        body: { reason_code: 'NO_LONGER_NEEDED' },
      });
    const tables = await sql<{ name: string }>(
      "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'commerce' AND table_type = 'BASE TABLE' ORDER BY 1",
    );
    expect(tables.length).toBeGreaterThan(5);
    const commerceRows = async (): Promise<number> => {
      let total = 0;
      for (const { name } of tables) {
        total += Number(
          (await sql<{ n: string }>(`SELECT count(*) AS n FROM commerce."${name}"`))[0]?.n,
        );
      }
      return total;
    };
    const standing = (seeded: Seeded) =>
      sql<{ visit: string; request: string; ended: boolean }>(
        `SELECT v.state AS visit, r.state AS request, s.ended_at IS NOT NULL AS ended
           FROM fulfillment.appointments v
           JOIN fulfillment.service_requests r ON r.id = v.service_request_id
           JOIN fulfillment.assignments s ON s.id = v.assignment_id
          WHERE v.id = $1`,
        [seeded.appointmentId],
      );
    const before = await commerceRows();
    const booked = await seed();
    expect((await cancel(booked.appointmentId)).status).toBe(200);
    expect(await standing(booked)).toEqual([
      { visit: 'CANCELLED', request: 'SCHEDULED', ended: false },
    ]);
    for (const state of ['EN_ROUTE', 'ARRIVED'] as const) {
      const underway = await seed({ appointment: state });
      const refused = await cancel(underway.appointmentId);
      expect([refused.status, refused.code]).toEqual([409, 'FULFILLMENT_INVALID_STATE_TRANSITION']);
      expect(await standing(underway)).toEqual([
        { visit: state, request: 'SCHEDULED', ended: false },
      ]);
    }
    expect(await commerceRows()).toBe(before);
  });

  test('G-FUL-002-1: the request offers its cancellation to the person who made it and holds the permission: not to a second owner of the home, not to a member who made it, until that member is an owner', async () => {
    const reasons = async (requestId: string, who: Person) => {
      const read = await get('getServiceRequest', `/service-requests/${requestId}`, who);
      expect(read.status).toBe(200);
      return (read.data.allowed_actions as { cancel: { reason_codes: string[] } }).cancel
        .reason_codes;
    };
    const cancel = (requestId: string, who: Person) =>
      a().call({
        operationId: 'cancelServiceRequest',
        method: 'POST',
        path: `/api/v1/service-requests/${requestId}/cancel`,
        principal: who.principal,
        key: randomUUID(),
        body: { reason_code: 'OTHER' },
      });
    const second = await world.user();
    await sql(
      "INSERT INTO identity.household_members (household_id, user_id, household_role) VALUES ($1, $2, 'owner')",
      [owner.householdId, second.userId],
    );
    const { requestId } = await seed();
    expect(await reasons(requestId, ownerPerson())).toHaveLength(4);
    // a second owner holds the permission on the home, but the request is not theirs
    expect(await reasons(requestId, second)).toEqual([]);
    expect(brief(await cancel(requestId, second))).toEqual([
      403,
      'FULFILLMENT_ACTOR_NOT_PERMITTED',
    ]);

    // a request a member made: the route answers for the permission this person holds now
    const third = await world.user();
    await sql(
      "INSERT INTO identity.household_members (household_id, user_id, household_role) VALUES ($1, $2, 'member')",
      [owner.householdId, third.userId],
    );
    const own = await seed({ requester: third.userId });
    expect(await reasons(own.requestId, third)).toEqual([]);
    expect((await cancel(own.requestId, third)).status).toBe(403);
    await sql(
      "UPDATE identity.household_members SET household_role = 'owner' WHERE household_id = $1 AND user_id = $2",
      [owner.householdId, third.userId],
    );
    expect(await reasons(own.requestId, third)).toHaveLength(4);
    expect((await cancel(own.requestId, third)).status).toBe(200);
  });

  test('the request names its current appointment: none before a visit time, the same one after a cancel; the card needs no address parameter', async () => {
    const unscheduled = await seed({ appointment: null, state: 'ASSIGNED' });
    const before = await get(
      'getServiceRequest',
      `/service-requests/${unscheduled.requestId}`,
      member,
    );
    expect(before.status).toBe(200);
    expect(before.data.current_appointment_id).toBeNull();
    // a member of the household reads the request; only the person who made it may cancel it
    expect(before.data.allowed_actions).toEqual({ cancel: { reason_codes: [] } });
    const seeded = await seed();
    const read = await get(
      'getServiceRequest',
      `/service-requests/${seeded.requestId}`,
      ownerPerson(),
    );
    expect(read.data.current_appointment_id).toBe(seeded.appointmentId);
    expect(Object.keys(read.data).sort()).toEqual(
      [
        'allowed_actions',
        'current_appointment_id',
        'diagnostic_case_id',
        'id',
        'postal_code',
        'property_id',
        'state',
        'state_changed_at',
        'trade_code',
        'version',
      ].sort(),
    );
    // a replaced appointment is never current: the replacement is
    const replacement = randomUUID();
    await sql("UPDATE fulfillment.appointments SET state = 'RESCHEDULED' WHERE id = $1", [
      seeded.appointmentId,
    ]);
    await sql(
      `INSERT INTO fulfillment.appointments (id, service_request_id, assignment_id, technician_id, state, window_starts_at, window_ends_at)
       VALUES ($1, $2, $3, $4, 'CONFIRMED', now() + interval '40 days', now() + interval '40 days 2 hours')`,
      [replacement, seeded.requestId, seeded.assignmentId, technicianId],
    );
    expect(
      (await get('getServiceRequest', `/service-requests/${seeded.requestId}`, ownerPerson())).data
        .current_appointment_id,
    ).toBe(replacement);
  });

  test('the times of the household are over and no visit is booked: every reader of the request is told, by the clock of the server', async () => {
    const times = async (over: Parameters<typeof seed>[0], caller = ownerPerson()) => {
      const { requestId, assignmentId } = await seed(over);
      if (over?.state === 'MANUAL_DISPATCH')
        await sql(
          "UPDATE fulfillment.assignments SET ended_at = assigned_at + interval '1 minute', end_reason = 'STAFF_TAKEOVER' WHERE id = $1",
          [assignmentId],
        );
      const read = await get('getServiceRequest', `/service-requests/${requestId}`, caller);
      expect(read.status).toBe(200);
      return Object.hasOwn(read.data, 'times_passed') ? read.data.times_passed : 'absent';
    };
    const none = { appointment: null, state: 'ASSIGNED' } as const;
    expect(await times(none)).toBe('absent');
    expect(await times({ ...none, timesOver: true })).toBe(true);
    expect(await times({ ...none, timesOver: true }, member)).toBe(true);
    expect(await times({ appointment: 'CANCELLED', timesOver: true })).toBe(true);
    expect(await times({ appointment: 'CONFIRMED', timesOver: true })).toBe('absent');
    // it waits for a person, with no assignment left: said to both, whoever may cancel
    const waits = { appointment: null, state: 'MANUAL_DISPATCH' } as const;
    expect(await times(waits)).toBe('absent');
    expect(await times({ ...waits, timesOver: true })).toBe(true);
    expect(await times({ ...waits, timesOver: true }, member)).toBe(true);
  });

  describe('ListMyAssignments', () => {
    test('the assignee lists offer-born and staff-assigned jobs, area level only; a colleague, another company and an ended one are not listed', async () => {
      const lister = await world.member(companyA.id, 'technician');
      const listerTech = randomUUID();
      await sql(
        "INSERT INTO supply.technicians (id, contractor_id, user_id, status) VALUES ($1, $2, $3, 'ACTIVE')",
        [listerTech, companyA.id, lister.userId],
      );
      const offered = await seed({ tech: listerTech });
      const staff = await seed({
        tech: listerTech,
        staff: true,
        appointment: null,
        state: 'ASSIGNED',
      });
      const ended = await seed({ tech: listerTech });
      await sql(
        "UPDATE fulfillment.assignments SET ended_at = assigned_at + interval '1 minute', end_reason = 'REQUEST_CANCELLED' WHERE id = $1",
        [ended.assignmentId],
      );
      await seed({ tech: colleagueTechnicianId });
      const got = await get('listMyAssignments', '/technician/assignments', lister);
      expect(got.status).toBe(200);
      const items = got.data.assignments as {
        service_request_id: string;
        current_appointment_id: string | null;
      }[];
      expect(items.map((i) => i.service_request_id)).toEqual([offered.requestId, staff.requestId]);
      expect(items[0]?.current_appointment_id).toBe(offered.appointmentId);
      expect(items[1]?.current_appointment_id).toBeNull();
      // FIX-TECH-020: every item states the arrival length and the zone (null here: no scheduling
      // version and no zone source are composed in this harness, so nothing is invented)
      for (const item of got.data.assignments as Record<string, unknown>[]) {
        expect([item.arrival_window_minutes, item.time_zone]).toEqual([null, null]);
      }
      expect(got.data.next_after).toBeNull();
      const text = JSON.stringify(got.body);
      for (const secret of [
        owner.userId,
        propertyId,
        ADDRESS.line1,
        ADDRESS.city,
        listerTech,
        lister.userId,
      ]) {
        expect(text, secret).not.toContain(secret);
      }
      expect(text).not.toMatch(
        /requester|property_id|diagnostic_case|latitude|longitude|e-?mail|phone/i,
      );
      // paging: one per page, then the second, then none
      const first = await get('listMyAssignments', '/technician/assignments?limit=1', lister);
      expect((first.data.assignments as unknown[]).length).toBe(1);
      const next = String(first.data.next_after);
      const second = await get(
        'listMyAssignments',
        `/technician/assignments?limit=1&after=${next}`,
        lister,
      );
      expect(
        (second.data.assignments as { service_request_id: string }[])[0]?.service_request_id,
      ).toBe(staff.requestId);
      for (const bad of ['limit=0', 'limit=51', 'limit=x', 'after=nope']) {
        const refused = await get('listMyAssignments', `/technician/assignments?${bad}`, lister);
        expect([bad, refused.status, refused.code]).toEqual([
          bad,
          400,
          'FULFILLMENT_REQUEST_INVALID',
        ]);
      }
      // a user with no technician row and a homeowner are refused alike, before anything is read
      const answers = new Set<string>();
      for (const who of [world.reviewer, ownerPerson(), member]) {
        const refused = await get('listMyAssignments', '/technician/assignments', who);
        expect(refused.status).toBe(403);
        answers.add(refusalBytes(refused));
      }
      expect(answers.size).toBe(1);
    });

    test('a technician of two companies sees both, and only the organizations still authorised once a membership ends (lists filtered before the page limit)', async () => {
      const person = await world.member(companyA.id, 'technician');
      await world.enroll(person, companyB.id, 'technician');
      // the row in A sorts first (the list routes' gate is the first working row)
      const [rowA, rowB] = [randomUUID(), randomUUID()].sort();
      for (const [id, org] of [
        [rowA, companyA.id],
        [rowB, companyB.id],
      ] as const) {
        await sql(
          "INSERT INTO supply.technicians (id, contractor_id, user_id, status) VALUES ($1, $2, $3, 'ACTIVE')",
          [id ?? '', org, person.userId],
        );
      }
      const inA = await seed({ tech: rowA ?? '' });
      const inB = await seed({ tech: rowB ?? '' });
      const listed = async () =>
        (
          (await get('listMyAssignments', '/technician/assignments', person)).data.assignments as {
            service_request_id: string;
          }[]
        ).map((i) => i.service_request_id);
      const appointments = async () =>
        (
          (await get('listMyAppointments', '/technician/appointments', person)).data
            .appointments as { id: string }[]
        ).map((i) => i.id);
      expect((await listed()).sort()).toEqual([inA.requestId, inB.requestId].sort());
      expect((await appointments()).sort()).toEqual([inA.appointmentId, inB.appointmentId].sort());
      await sql(
        'UPDATE identity.role_assignments SET revoked_at = now() WHERE user_id = $1 AND scope_id = $2',
        [person.userId, companyB.id],
      );
      await world.endMembership(companyB.id, person.userId);
      expect(await listed()).toEqual([inA.requestId]);
      expect(await appointments()).toEqual([inA.appointmentId]);
      // and B's single appointment is refused: the organization of the resource decides
      const refused = await techRead(inB.appointmentId, person);
      expect([refused.status, refused.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    });
  });

  describe('review M1: every technician list is organization-correct, and the gate refuses only when no organization authorises', () => {
    /** A person with a working technician row in A and in B (A's row sorts first), one job, visit and open offer in each. */
    async function twoCompanies() {
      const person = await world.member(companyA.id, 'technician');
      await world.enroll(person, companyB.id, 'technician');
      const [rowA, rowB] = [randomUUID(), randomUUID()].sort() as [string, string];
      for (const [id, org] of [
        [rowA, companyA.id],
        [rowB, companyB.id],
      ] as const) {
        await sql(
          "INSERT INTO supply.technicians (id, contractor_id, user_id, status) VALUES ($1, $2, $3, 'ACTIVE')",
          [id, org, person.userId],
        );
      }
      const offerIn = async (tech: string) => {
        const requestId = randomUUID();
        const candidateId = randomUUID();
        const offerId = randomUUID();
        await sql(
          `INSERT INTO fulfillment.service_requests
             (id, requested_at, requester_user_id, property_id, diagnostic_case_id, trade_code, postal_code, state)
           VALUES ($1, now(), $2, $3, $4, 'PLUMBING', '77406', 'OFFERING')`,
          [requestId, owner.userId, propertyId, randomUUID()],
        );
        await sql(
          `INSERT INTO fulfillment.match_candidates (id, service_request_id, technician_id, eligibility_result, eligibility_evaluated_at)
           VALUES ($1, $2, $3, 'ELIGIBLE', now() - interval '1 minute')`,
          [candidateId, requestId, tech],
        );
        await sql(
          `INSERT INTO fulfillment.job_offers (id, match_candidate_id, service_request_id, technician_id, state, offered_at, expires_at)
           VALUES ($1, $2, $3, $4, 'OFFERED', now(), now() + interval '2 hours')`,
          [offerId, candidateId, requestId, tech],
        );
        return offerId;
      };
      return {
        person,
        a: { ...(await seed({ tech: rowA })), offerId: await offerIn(rowA) },
        b: { ...(await seed({ tech: rowB })), offerId: await offerIn(rowB) },
      };
    }
    const withdraw = async (person: Person, organizationId: string) => {
      await sql(
        'UPDATE identity.role_assignments SET revoked_at = now() WHERE user_id = $1 AND scope_id = $2',
        [person.userId, organizationId],
      );
      await world.endMembership(organizationId, person.userId);
    };
    const lists = async (person: Person) => {
      const jobs = await get('listMyAssignments', '/technician/assignments', person);
      const visits = await get('listMyAppointments', '/technician/appointments', person);
      const offers = await get('listMyJobOffers', '/technician/job-offers', person);
      return {
        statuses: [jobs.status, visits.status, offers.status],
        jobs: ((jobs.data.assignments ?? []) as { service_request_id: string }[])
          .map((i) => i.service_request_id)
          .sort(),
        visits: ((visits.data.appointments ?? []) as { id: string }[]).map((i) => i.id).sort(),
        offers: ((offers.data.offers ?? []) as { id: string }[]).map((i) => i.id).sort(),
        refusals: [jobs, visits, offers].filter((r) => r.status === 403).map(refusalBytes),
      };
    };

    test('both companies authorise: both companies rows, in all three lists', async () => {
      const { person, a, b } = await twoCompanies();
      expect(await lists(person)).toMatchObject({
        statuses: [200, 200, 200],
        jobs: [a.requestId, b.requestId].sort(),
        visits: [a.appointmentId, b.appointmentId].sort(),
        offers: [a.offerId, b.offerId].sort(),
      });
    });

    test('the FIRST company withdrew: the lists still answer, with the second company rows only', async () => {
      const { person, a, b } = await twoCompanies();
      await withdraw(person, companyA.id);
      const got = await lists(person);
      expect(got).toMatchObject({
        statuses: [200, 200, 200],
        jobs: [b.requestId],
        visits: [b.appointmentId],
        offers: [b.offerId],
      });
      expect(JSON.stringify(got)).not.toContain(a.requestId);
    });

    test('the SECOND company withdrew: the first company rows only', async () => {
      const { person, a, b } = await twoCompanies();
      await withdraw(person, companyB.id);
      const got = await lists(person);
      expect(got).toMatchObject({
        statuses: [200, 200, 200],
        jobs: [a.requestId],
        visits: [a.appointmentId],
        offers: [a.offerId],
      });
      expect(JSON.stringify(got)).not.toContain(b.requestId);
    });

    test('both withdrew: the standard refusal on every list, the same bytes as a user with no technician row', async () => {
      const { person } = await twoCompanies();
      await withdraw(person, companyA.id);
      await withdraw(person, companyB.id);
      const got = await lists(person);
      expect(got.statuses).toEqual([403, 403, 403]);
      const stranger = await lists(world.reviewer);
      expect(stranger.statuses).toEqual([403, 403, 403]);
      expect(got.refusals).toEqual(stranger.refusals);
    });
  });
});
