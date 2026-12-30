import { randomUUID } from 'node:crypto';

import { DATABASE_UNAVAILABLE } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { ADDRESS, createPropertyCall, grantHousehold, homeowner } from './test-support/home-api.js';
import {
  type CallResult,
  type IdentityApi,
  startIdentityApi,
} from './test-support/identity-api.js';
import { type Company, type Person, SupplyWorld } from './test-support/supply-world.js';

/**
 * OD-W4-09, recommendation A (plan `docs/implementation/customer-disclosure-plan.md`), over HTTP with the
 * real pipeline, PostgreSQL and `Authorizer`: the assigned technician is told the address of the job from
 * the acceptance until the work is completed, nobody else is told anything, every answer that tells it is
 * audited without the value, and the value is found nowhere else.
 */
const LINE = '4821 Wandering Heron Lane, Unit 17B, Sugarbrook, TX 77479';
const PARTS = [ADDRESS.line1, ADDRESS.line2, ADDRESS.city, ADDRESS.postal_code];

/** A random id can hold the five digits of the postal code by chance, so whole ids are left out of the search. */
const UUIDS = /\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b/gi;

const INSERTS_ROW = /INSERT INTO platform\.audit_events/i;

type Fault = 'none' | 'address' | 'work';

describe('OD-W4-09: the address of a job for its assigned technician', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let world: SupplyWorld;
  let companyA: Company;
  let companyB: Company;
  let colleague: Person;
  let owner: Awaited<ReturnType<typeof homeowner>>;
  let technicianId = '';
  let colleagueTechnicianId = '';
  let propertyId = '';
  let day = 10;
  let fault: Fault = 'none';
  /** Runs once, after the address was read and before the row is written. */
  let between: (() => Promise<void>) | undefined;
  let addressReads = 0;

  const sql = <R extends Record<string, unknown>>(
    text: string,
    params: readonly (string | null)[] = [],
  ) => world.sql<R>(text, params);

  beforeAll(async () => {
    api = await startIdentityApi({
      serviceAddresses: (real) => ({
        addressOf: async (id) => {
          addressReads += 1;
          if (fault === 'address') throw new Error(`no answer for ${LINE}`);
          const address = await real.addressOf(id);
          const run = between;
          between = undefined;
          await run?.();
          return address;
        },
      }),
      workOfRequests: (real) => (ids) =>
        fault === 'work' ? Promise.reject(new Error('no answer')) : real(ids),
    });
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
    const property = await createPropertyCall(a(), owner.principal, owner.householdId);
    propertyId = String(property.data.property_id);
    await grantHousehold(a(), propertyId, owner.householdId);
  }, 180_000);
  afterAll(async () => {
    await api?.close();
  });
  beforeEach(() => {
    fault = 'none';
    between = undefined;
    addressReads = 0;
  });

  interface Job {
    readonly requestId: string;
    readonly assignmentId: string;
    readonly appointmentId: string;
    readonly offerId: string;
  }

  /**
   * An accepted job with its visit; `offered`: the offer is still open and nothing was accepted.
   * `dayHasCome`: the technician may say "on the way", which is not offered before the visit's own day
   * (G-FUL-007-1). As many days back as the others lie ahead, so no two visits of one technician meet.
   */
  async function job(
    options: {
      offered?: true;
      tech?: string;
      state?: string;
      home?: string;
      dayHasCome?: true;
    } = {},
  ): Promise<Job> {
    day += 1;
    const tech = options.tech ?? technicianId;
    const made: Job = {
      requestId: randomUUID(),
      assignmentId: randomUUID(),
      appointmentId: randomUUID(),
      offerId: randomUUID(),
    };
    const candidateId = randomUUID();
    const offered = options.offered === true;
    await sql(
      `INSERT INTO fulfillment.service_requests
         (id, requested_at, requester_user_id, property_id, diagnostic_case_id, trade_code, postal_code, state)
       VALUES ($1, now(), $2, $3, $4, 'PLUMBING', '77406', $5)`,
      [
        made.requestId,
        owner.userId,
        options.home ?? propertyId,
        randomUUID(),
        offered ? 'OFFERING' : 'SCHEDULED',
      ],
    );
    await sql(
      `INSERT INTO fulfillment.match_candidates (id, service_request_id, technician_id, eligibility_result, eligibility_evaluated_at)
       VALUES ($1, $2, $3, 'ELIGIBLE', now() - interval '1 minute')`,
      [candidateId, made.requestId, tech],
    );
    await sql(
      `INSERT INTO fulfillment.job_offers (id, match_candidate_id, service_request_id, technician_id, state, offered_at, expires_at, responded_at)
       VALUES ($1, $2, $3, $4, $5, now() - interval '5 minutes', now() + interval '2 hours',
               CASE WHEN $5 = 'ACCEPTED' THEN now() END)`,
      [made.offerId, candidateId, made.requestId, tech, offered ? 'OFFERED' : 'ACCEPTED'],
    );
    if (offered) return made;
    await sql(
      `INSERT INTO fulfillment.assignments (id, match_candidate_id, service_request_id, technician_id, job_offer_id, assigned_at)
       VALUES ($1, $2, $3, $4, $5, now())`,
      [made.assignmentId, candidateId, made.requestId, tech, made.offerId],
    );
    await sql(
      `INSERT INTO fulfillment.appointments
         (id, service_request_id, assignment_id, technician_id, state, window_starts_at, window_ends_at,
          en_route_at, arrived_at, cancelled_at)
       VALUES ($1, $2, $3, $4, $5, now() + $6::int * interval '1 day', now() + $6::int * interval '1 day' + interval '2 hours',
               CASE WHEN $5 IN ('EN_ROUTE', 'ARRIVED') THEN now() END,
               CASE WHEN $5 = 'ARRIVED' THEN now() END,
               CASE WHEN $5 = 'CANCELLED' THEN now() END)`,
      [
        made.appointmentId,
        made.requestId,
        made.assignmentId,
        tech,
        options.state ?? 'CONFIRMED',
        String(options.dayHasCome === true ? -day : day),
      ],
    );
    return made;
  }

  const get = (operationId: string, path: string, who?: Person): Promise<CallResult> =>
    a().call({
      operationId,
      method: 'GET',
      path: `/api/v1${path}`,
      ...(who === undefined ? {} : { principal: who.principal }),
    });
  const visit = (j: Job, who: Person | 'nobody' = companyA.tech) =>
    get(
      'getTechnicianAppointment',
      `/technician/appointments/${j.appointmentId}`,
      who === 'nobody' ? undefined : who,
    );
  const rows = (j: Job) =>
    sql<Record<string, unknown>>(
      `SELECT * FROM platform.audit_events
        WHERE resource_id = $1 AND action = 'appointment.disclose_customer'`,
      [j.appointmentId],
    );
  const endAssignment = (j: Job, reason: string) =>
    sql(
      "UPDATE fulfillment.assignments SET ended_at = assigned_at + interval '1 second', end_reason = $2 WHERE id = $1",
      [j.assignmentId, reason],
    );
  const workOrder = (j: Job, state: string) =>
    sql(
      `INSERT INTO service.work_orders (service_request_id, assignment_id, technician_id, state)
       VALUES ($1, $2, $3, $4)`,
      [j.requestId, j.assignmentId, technicianId, state],
    );
  const setWork = (j: Job, state: string) =>
    sql('UPDATE service.work_orders SET state = $2 WHERE assignment_id = $1', [
      j.assignmentId,
      state,
    ]);
  /** After a rejected change the technician chose to stop, and a person confirmed it. */
  const confirmStop = async (j: Job) => {
    const [base, next, change] = [randomUUID(), randomUUID(), randomUUID()];
    const order = 'SELECT id FROM service.work_orders WHERE assignment_id = $1';
    await sql(
      `INSERT INTO service.scope_versions (id, work_order_id, version_number, based_on_scope_version_id, work_description, authored_by_technician_id)
       VALUES ($2, (${order}), 1, NULL, 'one', $4), ($3, (${order}), 2, $2, 'two', $4)`,
      [j.assignmentId, base, next, technicianId],
    );
    await sql(
      `INSERT INTO service.scope_changes (id, work_order_id, base_scope_version_id, proposed_scope_version_id, requested_by_technician_id, requested_at)
       VALUES ($2, (${order}), $3, $4, $5, now())`,
      [j.assignmentId, change, base, next, technicianId],
    );
    await sql(
      `INSERT INTO service.rejection_path_choices
         (work_order_id, scope_change_id, choice, chosen_by_technician_id, chosen_at, confirmed_by_user_id, confirmed_at)
       VALUES ((${order}), $2, 'CANCEL', $3, now(), $4, now())`,
      [j.assignmentId, change, technicianId, world.reviewer.userId],
    );
  };
  const noAddress = (got: CallResult) => {
    const text = JSON.stringify(got.body).replace(UUIDS, '<id>');
    for (const part of PARTS) expect(text).not.toContain(part);
    expect(got.data).not.toHaveProperty('customer_disclosure');
  };
  const saysNothing = (got: CallResult) => {
    noAddress(got);
    expect(JSON.stringify(got.body)).not.toContain('customer_disclosure');
  };
  /** The whole visit with its actions, the stated marker, and no address. */
  const saysUnavailable = async (label: string, j: Job, got: CallResult) => {
    expect([label, got.status, got.data.customer_disclosure_status]).toEqual([
      label,
      200,
      'UNAVAILABLE',
    ]);
    noAddress(got);
    fault = 'none';
    const usual = { ...(await visit(j)).data };
    expect(usual.customer_disclosure).toEqual({ address: LINE });
    delete usual.customer_disclosure;
    expect(usual.allowed_actions).toContain('MARK_EN_ROUTE');
    expect(got.data).toEqual({ ...usual, customer_disclosure_status: 'UNAVAILABLE' });
  };
  /** The visit is readable, tells nothing of the customer, and nothing was recorded as told. */
  const nothingTold = async (j: Job) => {
    const before = (await rows(j)).length;
    const got = await visit(j);
    expect(got.status).toBe(200);
    expect(got.data.id).toBe(j.appointmentId);
    saysNothing(got);
    expect(await rows(j)).toHaveLength(before);
  };
  const isTold = async (j: Job) => {
    const got = await visit(j);
    expect([got.status, got.data.customer_disclosure]).toEqual([200, { address: LINE }]);
    expect(got.data).not.toHaveProperty('customer_disclosure_status');
  };

  test('the assignee is told the address and nothing else, in every state of a live visit, until the work is completed', async () => {
    for (const state of ['CONFIRMED', 'EN_ROUTE', 'ARRIVED']) await isTold(await job({ state }));
    const j = await job({ state: 'ARRIVED' });
    await workOrder(j, 'ACCEPTED');
    await isTold(j);
    await sql("UPDATE service.work_orders SET state = 'IN_PROGRESS' WHERE assignment_id = $1", [
      j.assignmentId,
    ]);
    await isTold(j);
    const text = JSON.stringify((await visit(j)).body);
    for (const secret of [propertyId, owner.userId, owner.householdId]) {
      expect(text).not.toContain(secret);
    }
    expect(text).not.toMatch(/contact_name|contact_phone|e-?mail|requester|property_id/i);
  });

  test('nobody else: no sign-in, a colleague, another company, the administrator, staff and the homeowner are refused, and nothing is read or recorded', async () => {
    const j = await job();
    const cases: readonly [string, number, Person | 'nobody'][] = [
      ['nobody', 401, 'nobody'],
      ['a colleague', 403, colleague],
      ['a technician of another company', 403, companyB.tech],
      ['the administrator of the company', 403, companyA.admin],
      ['staff', 403, world.reviewer],
      ['the homeowner', 403, { principal: owner.principal, userId: owner.userId }],
    ];
    for (const [label, status, who] of cases) {
      const got = await visit(j, who);
      expect([label, got.status]).toEqual([label, status]);
      saysNothing(got);
    }
    expect(addressReads).toBe(0);
    expect(await rows(j)).toHaveLength(0);
  });

  test('at the offer only the area is told, and no other read of the technician carries the address after the acceptance', async () => {
    const open = await job({ offered: true });
    const mine = await job();
    const reads: readonly [string, string][] = [
      ['getJobOffer', `/technician/job-offers/${open.offerId}`],
      ['listMyJobOffers', '/technician/job-offers'],
      ['listMyAppointments', '/technician/appointments'],
      ['listMyAssignments', '/technician/assignments'],
      ['getAssignment', `/technician/service-requests/${mine.requestId}/assignment`],
    ];
    for (const [operationId, path] of reads) {
      const got = await get(operationId, path, companyA.tech);
      expect([operationId, got.status]).toEqual([operationId, 200]);
      saysNothing(got);
    }
    expect(addressReads).toBe(0);
  });

  test('it ends with the assignment: cancelled, taken over or given to another technician, who is then the one told', async () => {
    for (const reason of ['REQUEST_CANCELLED', 'STAFF_TAKEOVER', 'WORK_COMPLETED']) {
      const j = await job();
      await isTold(j);
      await endAssignment(j, reason);
      const got = await visit(j);
      expect([reason, got.status, got.code]).toEqual([
        reason,
        403,
        'FULFILLMENT_ACTOR_NOT_PERMITTED',
      ]);
      saysNothing(got);
      expect(await rows(j)).toHaveLength(1);
    }
    const next = await job({ tech: colleagueTechnicianId });
    expect((await visit(next, colleague)).data.customer_disclosure).toEqual({ address: LINE });
    expect((await visit(next)).status).toBe(403);
  });

  test('it ends when the work is completed, before the assignment is ended, and when the visit is over', async () => {
    for (const state of ['COMPLETED', 'CUSTOMER_REVIEW', 'CLOSED', 'CANCELLED']) {
      const j = await job({ state: 'ARRIVED' });
      await workOrder(j, state);
      await nothingTold(j);
    }
    await nothingTold(await job({ state: 'CANCELLED' }));
    expect(addressReads).toBe(0);
  });

  test('it ends when a job is stopped for good, although the visit is still live: the stop was confirmed, or the work order was cancelled before or after the work started', async () => {
    const stopped = await job({ state: 'ARRIVED' });
    await workOrder(stopped, 'IN_PROGRESS');
    await isTold(stopped);
    await confirmStop(stopped);
    await setWork(stopped, 'CUSTOMER_REJECTED');
    await isTold(stopped);
    await setWork(stopped, 'CANCELLED');
    addressReads = 0;
    await nothingTold(stopped);
    // the start of the work is known here, whatever word the cancelled work order is given for it
    for (const before of ['ACCEPTED', 'IN_PROGRESS']) {
      const j = await job({ state: 'ARRIVED' });
      await workOrder(j, before);
      await isTold(j);
      await setWork(j, 'CANCELLED');
      addressReads = 0;
      await nothingTold(j);
      expect([before, addressReads]).toEqual([before, 0]);
    }
  });

  test('a technician who is not active is told nothing and still reads the visit', async () => {
    const j = await job();
    await isTold(j);
    await sql("UPDATE supply.technicians SET status = 'SUSPENDED' WHERE id = $1", [technicianId]);
    try {
      await nothingTold(j);
    } finally {
      await sql("UPDATE supply.technicians SET status = 'ACTIVE' WHERE id = $1", [technicianId]);
    }
    await isTold(j);
  });

  test('a change between the read of the address and the record of it tells nothing: the assignment ends, the work completes, the technician is suspended', async () => {
    const changes: readonly ((j: Job) => Promise<unknown>)[] = [
      (j) => endAssignment(j, 'STAFF_TAKEOVER'),
      (j) => workOrder(j, 'COMPLETED'),
      () => sql("UPDATE supply.technicians SET status = 'SUSPENDED' WHERE id = $1", [technicianId]),
    ];
    for (const change of changes) {
      const j = await job();
      between = async () => {
        await change(j);
      };
      try {
        const got = await visit(j);
        expect(addressReads).toBe(1);
        addressReads = 0;
        saysNothing(got);
        expect(await rows(j)).toHaveLength(0);
      } finally {
        await sql("UPDATE supply.technicians SET status = 'ACTIVE' WHERE id = $1", [technicianId]);
      }
    }
  });

  test('a source that cannot be read leaves the visit whole and says that the address is unavailable, never "nothing to tell"', async () => {
    for (const source of ['address', 'work'] as const) {
      const j = await job({ dayHasCome: true });
      fault = source;
      const got = await visit(j);
      expect(await rows(j)).toHaveLength(0);
      await saysUnavailable(source, j, got);
    }
  });

  test('the marker is only for the active technician of the live assignment: the others learn nothing from a source that is down', async () => {
    const j = await job();
    for (const source of ['address', 'work'] as const) {
      fault = source;
      for (const who of [colleague, companyB.tech, companyA.admin, 'nobody'] as const) {
        const got = await visit(j, who);
        expect([401, 403]).toContain(got.status);
        saysNothing(got);
      }
      await sql("UPDATE supply.technicians SET status = 'SUSPENDED' WHERE id = $1", [technicianId]);
      try {
        await nothingTold(j);
      } finally {
        await sql("UPDATE supply.technicians SET status = 'ACTIVE' WHERE id = $1", [technicianId]);
      }
      await nothingTold(await job({ state: 'CANCELLED' }));
    }
    // a job that is over is known to be over: no marker, although the address could not be read
    fault = 'address';
    const over = await job({ state: 'ARRIVED' });
    await workOrder(over, 'COMPLETED');
    await nothingTold(over);
  });

  test('an archived home has no address to tell', async () => {
    const made = await createPropertyCall(a(), owner.principal, owner.householdId);
    const home = String(made.data.property_id);
    const j = await job({ home });
    await isTold(j);
    await sql("UPDATE home.properties SET status = 'ARCHIVED' WHERE id = $1", [home]);
    await nothingTold(j);
    // a home that Home Intelligence does not hold is the same
    await nothingTold(await job({ home: randomUUID() }));
  });

  test('every answer that tells it leaves one row: who, which visit and which fields, never the value; no row, no address', async () => {
    const j = await job({ dayHasCome: true });
    await isTold(j);
    await isTold(j);
    const written = await rows(j);
    expect(written).toHaveLength(2);
    for (const row of written) {
      expect(row).toMatchObject({
        actor_type: 'user',
        actor_id: companyA.tech.userId,
        resource_type: 'appointment',
        after_summary: {
          service_request_id: j.requestId,
          technician_id: technicianId,
          fields: ['address'],
        },
      });
    }
    // the row is refused, or written and not committed: the visit without the address, and the marker
    const refuse = () => {
      throw new AppError(DATABASE_UNAVAILABLE);
    };
    const faults: Readonly<Record<string, () => void>> = {
      'the row is refused': () => {
        a().faults.onStatement((text) => (INSERTS_ROW.test(text) ? refuse() : Promise.resolve()));
      },
      'the row is not committed': () => {
        let written = false;
        a().faults.onStatement((text) => {
          written ||= INSERTS_ROW.test(text);
          return Promise.resolve();
        });
        a().faults.beforeCommit(() => {
          if (written) refuse();
        });
      },
    };
    for (const [label, arm] of Object.entries(faults)) {
      // armed once the address was read, so only the transaction of the row meets it
      between = () => {
        arm();
        return Promise.resolve();
      };
      let got: CallResult;
      try {
        got = await visit(j);
      } finally {
        a().faults.onStatement(undefined);
        a().faults.beforeCommit(undefined);
      }
      const told = (await rows(j)).length;
      await saysUnavailable(label, j, got);
      // the refused answer left no row; the usual one after it left its own
      expect([label, (await rows(j)).length]).toEqual([label, told + 1]);
    }
    expect(await rows(j)).toHaveLength(4);
  });

  test('the value is in no log, audit row, event or stored answer, and the answer is never cached', async () => {
    a().sink.clear();
    const j = await job();
    await isTold(j);
    fault = 'address';
    await visit(j);
    fault = 'none';
    expect(a().sink.records.length).toBeGreaterThan(0);
    const stored = [
      JSON.stringify(a().sink.records),
      ...(
        await sql<{ line: string }>(
          `SELECT row_to_json(t)::text AS line FROM platform.audit_events t
           UNION ALL SELECT row_to_json(t)::text FROM platform.outbox_events t
           UNION ALL SELECT row_to_json(t)::text FROM platform.idempotency_records t
             -- the household's own answer when it added the home, kept for its own retry
             WHERE t.operation <> 'http:createProperty'`,
        )
      ).map((row) => row.line),
    ];
    expect(stored.length).toBeGreaterThan(10);
    const holding = [ADDRESS.line1, ADDRESS.line2, ADDRESS.city].flatMap((part) =>
      stored.filter((text) => text.includes(part)).map((text) => text.slice(0, 200)),
    );
    expect(holding).toEqual([]);
    const got = await visit(j);
    expect(got.headers.get('cache-control')).toBe('no-store');
  });
});
