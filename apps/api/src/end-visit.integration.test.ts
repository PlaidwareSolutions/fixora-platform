import { randomUUID } from 'node:crypto';

import { PROVISIONAL_CLOSE_REASONS } from '@fixora/domain-service-execution/application';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { createPropertyCall, grantHousehold, homeowner } from './test-support/home-api.js';
import {
  type IdentityApi,
  type Principal,
  sessionAs,
  startIdentityApi,
} from './test-support/identity-api.js';
import { type Company, type Person, SupplyWorld } from './test-support/supply-world.js';

/**
 * G-FUL-002-1 steps 1 and 3 through the real pipeline, PostgreSQL and the real compositions: the staff ending
 * of a visit reads the work of the job from Service Execution, the company from Marketplace Supply and
 * the homes and companies of the staff member from Customer & Identity. The work orders here are real and
 * moved by their own routes; the Fulfillment rows are seeded, because no booking route runs. The rules of
 * the command itself are proven in Fulfillment's `end-visit.integration.test.ts`.
 */
const minutesAgo = (n: number): string => new Date(Date.now() - n * 60_000).toISOString();
const SESSIONS = {
  'not-recent': {
    authenticatedAt: minutesAgo(20),
    factors: ['email_code', 'totp'],
    emailVerified: false,
    sessionStartedAt: minutesAgo(30),
  },
} as const;
const usd = (minor: number) => ({ amount_minor: minor, currency: 'USD' });
const PRICE = { total: usd(12550), lines: [{ kind: 'LABOR', amount: usd(12550) }] };

interface Job {
  readonly requestId: string;
  readonly assignmentId: string;
  readonly technicianId: string;
  readonly technician: Person;
  readonly workOrderId: string;
}

describe('G-FUL-002-1: staff end a visit, with the real work order', { timeout: 120_000 }, () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let world: SupplyWorld;
  let staff: Person;
  let company: Company;
  let owner: { principal: Principal; userId: string; householdId: string };
  let propertyId = '';
  const sql = <R extends Record<string, unknown>>(
    text: string,
    params: readonly (string | null)[] = [],
  ) => world.sql<R>(text, params);

  beforeAll(async () => {
    api = await startIdentityApi({
      sessions: SESSIONS,
      // as bootstrap composes it, so that staff can close the work order of an ended visit
      serviceExecution: { closeReasons: PROVISIONAL_CLOSE_REASONS },
    });
    world = new SupplyWorld(a());
    await world.start();
    staff = world.reviewer;
    company = await world.company();
    owner = await homeowner(a());
    const property = await createPropertyCall(a(), owner.principal, owner.householdId);
    propertyId = String(property.data.property_id);
    await grantHousehold(a(), propertyId, owner.householdId);
  }, 180_000);
  afterAll(async () => {
    await api?.close();
  });

  const call = async (
    operationId: string,
    method: 'GET' | 'POST',
    path: string,
    principal: Principal,
    body?: unknown,
  ) =>
    a().call({
      operationId,
      method,
      path: `/api/v1${path}`,
      principal,
      ...(method === 'POST' ? { key: randomUUID(), body: body ?? {} } : {}),
    });
  type Answer = Awaited<ReturnType<typeof call>>;
  const brief = (answer: Answer) => [answer.status, answer.code, detailsOf(answer)];
  const detailsOf = (answer: Answer): unknown =>
    (answer.body as { error?: { details?: { precondition?: unknown } } }).error?.details
      ?.precondition;

  /** An assigned request with an ARRIVED visit and its real work order, each with its own technician. */
  async function job(): Promise<Job> {
    const technician = await world.member(company.id, 'technician');
    const technicianId = randomUUID();
    const requestId = randomUUID();
    const candidateId = randomUUID();
    const assignmentId = randomUUID();
    await sql(
      "INSERT INTO supply.technicians (id, contractor_id, user_id, status) VALUES ($1, $2, $3, 'ACTIVE')",
      [technicianId, company.id, technician.userId],
    );
    await sql(
      `INSERT INTO fulfillment.service_requests
         (id, requested_at, requester_user_id, property_id, diagnostic_case_id, trade_code, postal_code, state)
       VALUES ($1, now(), $2, $3, $4, 'PLUMBING', '77406', 'SCHEDULED')`,
      [requestId, owner.userId, propertyId, randomUUID()],
    );
    await sql(
      `INSERT INTO fulfillment.match_candidates (id, service_request_id, technician_id, eligibility_result, eligibility_evaluated_at)
       VALUES ($1, $2, $3, 'ELIGIBLE', now() - interval '1 minute')`,
      [candidateId, requestId, technicianId],
    );
    await sql(
      `INSERT INTO fulfillment.assignments (id, match_candidate_id, service_request_id, technician_id, assigned_at)
       VALUES ($1, $2, $3, $4, now())`,
      [assignmentId, candidateId, requestId, technicianId],
    );
    await sql(
      `INSERT INTO fulfillment.appointments
         (id, service_request_id, assignment_id, technician_id, state, window_starts_at, window_ends_at, en_route_at, arrived_at)
       VALUES ($1, $2, $3, $4, 'ARRIVED', now(), now() + interval '2 hours', now(), now())`,
      [randomUUID(), requestId, assignmentId, technicianId],
    );
    const made = await call('createWorkOrder', 'POST', '/manage/work-orders', staff.principal, {
      assignment_id: assignmentId,
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const workOrderId = (made.data.work_order as { id: string }).id;
    return { requestId, assignmentId, technicianId, technician, workOrderId };
  }
  const workOrder = async (j: Job): Promise<{ state: string; version: string }> => {
    const [row] = await sql<{ state: string; version: string }>(
      'SELECT state, version::text AS version FROM service.work_orders WHERE id = $1',
      [j.workOrderId],
    );
    if (row === undefined) throw new Error('no work order');
    return row;
  };
  /** A work order command of the technician at the current version. */
  const move = async (
    j: Job,
    operationId: string,
    path: string,
    body: Record<string, unknown> = {},
  ) =>
    call(
      operationId,
      'POST',
      `/technician/work-orders/${j.workOrderId}${path}`,
      j.technician.principal,
      { expected_version: Number((await workOrder(j)).version), ...body },
    );
  const done = (answer: Answer): Answer => {
    expect(answer.status, JSON.stringify(answer.body)).toBeLessThan(300);
    return answer;
  };
  async function readyToStart(): Promise<Job> {
    const j = await job();
    done(await move(j, 'acceptWorkOrder', '/accept'));
    done(
      await move(j, 'confirmScopeV2', '/scope/confirm/v2', {
        work_description: 'Clear the line.',
        price: PRICE,
      }),
    );
    expect((await workOrder(j)).state).toBe('ARRIVED');
    return j;
  }
  const start = (j: Job) => move(j, 'startWork', '/start');
  /** Work under way and a change that waits for the homeowner. */
  async function changeAsked(): Promise<Job & { readonly reject: () => Promise<unknown> }> {
    const j = await readyToStart();
    done(await start(j));
    const asked = done(
      await move(j, 'requestScopeChangeV2', '/scope-changes/v2', {
        work_description: 'And the trap.',
        price: PRICE,
      }),
    );
    const change = asked.data.scope_change as {
      id: string;
      version: number;
      proposed_scope_version_id: string;
    };
    const reject = async () =>
      done(
        await call(
          'rejectScopeChange',
          'POST',
          `/work-orders/${j.workOrderId}/scope-changes/${change.id}/reject`,
          owner.principal,
          {
            expected_version: change.version,
            proposed_scope_version_id: change.proposed_scope_version_id,
          },
        ),
      );
    return { ...j, reject };
  }
  /** A change the homeowner rejected, and the technician's "stop", not confirmed yet. */
  async function stopped(): Promise<Job> {
    const j = await changeAsked();
    await j.reject();
    done(await move(j, 'recordRejectionPathChoice', '/rejection-path', { choice: 'CANCEL' }));
    return j;
  }
  const confirmStop = async (j: Job) =>
    done(
      await call(
        'confirmRejectionPath',
        'POST',
        `/manage/work-orders/${j.workOrderId}/rejection-path/confirm`,
        staff.principal,
        { expected_version: Number((await workOrder(j)).version) },
      ),
    );
  const request = async (j: Job): Promise<{ state: string; version: number }> => {
    const [row] = await sql<{ state: string; version: string }>(
      'SELECT state, version::text AS version FROM fulfillment.service_requests WHERE id = $1',
      [j.requestId],
    );
    return { state: row?.state ?? '', version: Number(row?.version) };
  };
  const end = async (
    j: Job,
    next_step: 'REPLACE' | 'CLOSE',
    options: { readonly who?: Principal; readonly reason?: string; readonly seen?: boolean } = {},
  ) =>
    call(
      'endVisitUnderWay',
      'POST',
      `/manage/service-requests/${j.requestId}/end-visit`,
      options.who ?? staff.principal,
      {
        expected_version: (await request(j)).version,
        next_step,
        reason_code: options.reason ?? 'TECHNICIAN_UNAVAILABLE',
        ...(options.seen === undefined ? {} : { work_started_seen: options.seen }),
      },
    );
  const listed = async (j: Job) => {
    const answer = done(
      await call('listVisitsForStaff', 'GET', '/manage/visits-for-staff', staff.principal),
    );
    expect(answer.data.not_read).toEqual([]);
    return (answer.data.visits as { service_request_id: string }[]).find(
      (v) => v.service_request_id === j.requestId,
    );
  };

  test('before the work starts the visit ends and the technician cannot start it; after the start it is refused until the person says so, safety included', async () => {
    const first = await readyToStart();
    const ended = done(await end(first, 'REPLACE'));
    expect(ended.data).toMatchObject({
      request: { state: 'MANUAL_DISPATCH' },
      ended_assignment: { id: first.assignmentId, end_reason: 'STAFF_TAKEOVER' },
      not_checked: [],
    });
    expect((await start(first)).status).toBe(403);
    expect((await workOrder(first)).state).toBe('ARRIVED');

    const second = await readyToStart();
    done(await start(second));
    for (const reason of ['TECHNICIAN_UNAVAILABLE', 'SAFETY_CONCERN']) {
      expect(brief(await end(second, 'REPLACE', { reason }))).toEqual([
        409,
        'FULFILLMENT_PRECONDITION_NOT_MET',
        'WORK_STARTED',
      ]);
    }
    expect((await request(second)).state).toBe('SCHEDULED');
  });

  /** Holds one row, runs `first` until it waits for that row, then `second`, then lets go. */
  async function whileWaiting<T, U>(
    row: { readonly table: string; readonly id: string },
    first: () => Promise<T>,
    second: () => Promise<U>,
  ): Promise<[T, U]> {
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    let locked = (): void => undefined;
    const got = new Promise<void>((resolve) => (locked = resolve));
    const holder = a().database.transaction(async (tx) => {
      await tx.query(`SELECT 1 FROM ${row.table} WHERE id = $1 FOR UPDATE`, [row.id]);
      locked();
      await held;
    });
    await got;
    const waiting = first();
    for (let attempt = 0; ; attempt += 1) {
      const [count] = await sql<{ n: string }>(
        "SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
      );
      if (Number(count?.n) >= 1) break;
      if (attempt > 200) throw new Error('the first command never waited');
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const answer = await second();
    release();
    await holder;
    return [await waiting, answer];
  }

  test('a start that commits while the ending is being written refuses the ending', async () => {
    const j = await readyToStart();
    const before = await request(j);
    const [ending, started] = await whileWaiting(
      { table: 'fulfillment.service_requests', id: j.requestId },
      () => end(j, 'REPLACE'),
      () => start(j),
    );
    done(started);
    expect(brief(ending)).toEqual([409, 'FULFILLMENT_PRECONDITION_NOT_MET', 'WORK_STARTED']);
    expect(await request(j)).toEqual(before);
  });

  test('a start that commits right after the ending: both stand, and staff find and close the work order', async () => {
    const j = await readyToStart();
    const [started, ending] = await whileWaiting(
      { table: 'service.work_orders', id: j.workOrderId },
      () => start(j),
      () => end(j, 'REPLACE'),
    );
    done(ending);
    done(started);
    expect([(await request(j)).state, (await workOrder(j)).state]).toEqual([
      'MANUAL_DISPATCH',
      'IN_PROGRESS',
    ]);
    // never stranded: staff find it on the list and close it. The case that tells them is proven in
    // `vs-009-other-sources`, and both orders of the two events in Service Execution
    await closeWorkOrder(j);
  });

  /** Staff find the work order on the list of ended assignments and close it. */
  const closeWorkOrder = async (
    j: Job,
    workStart: 'STARTED' | 'NOT_STARTED' = 'STARTED',
  ): Promise<void> => {
    const stranded = done(
      await call(
        'listEndedAssignmentWorkOrders',
        'GET',
        '/manage/ended-assignment-work-orders',
        staff.principal,
      ),
    );
    const row = (
      stranded.data.work_orders as {
        work_order_id: string;
        status: string;
        work_order_version: number;
      }[]
    ).find((each) => each.work_order_id === j.workOrderId);
    expect(row).toMatchObject({ status: 'CLOSABLE' });
    done(
      await call(
        'closeWorkOrderAfterAssignmentEnded',
        'POST',
        `/manage/work-orders/${j.workOrderId}/close-after-assignment-ended`,
        staff.principal,
        {
          expected_version: row?.work_order_version,
          reason_code: (stranded.data.reason_codes as string[])[0],
        },
      ),
    );
    const [after] = await sql<{ state: string; work_start: string }>(
      'SELECT state, work_start FROM service.work_orders WHERE id = $1',
      [j.workOrderId],
    );
    // the payment side can still tell that work was done
    expect(after).toEqual({ state: 'CANCELLED', work_start: workStart });
  };

  test('after the start, in every state of the work: the visit ends, staff close the work order, and "started" stays known', async () => {
    const states: readonly (readonly [string, () => Promise<Job>])[] = [
      [
        'IN_PROGRESS',
        async () => {
          const j = await readyToStart();
          done(await start(j));
          return j;
        },
      ],
      ['SCOPE_CHANGE_PENDING', changeAsked],
      [
        'CUSTOMER_REJECTED',
        async () => {
          const j = await changeAsked();
          await j.reject();
          return j;
        },
      ],
    ];
    for (const [state, make] of states) {
      for (const step of ['REPLACE', 'CLOSE'] as const) {
        const j = await make();
        expect((await workOrder(j)).state).toBe(state);
        await sql("UPDATE supply.technicians SET status = 'SUSPENDED' WHERE id = $1", [
          j.technicianId,
        ]);
        expect(await listed(j)).toMatchObject({
          work: 'STARTED',
          work_completed: false,
          step: 'NO_STEP_YET',
          step_after_start: 'END_VISIT_WORK_STARTED',
        });
        expect(brief(await end(j, step, { seen: false }))[2], state).toBe('WORK_STARTED');
        const ended = done(await end(j, step, { seen: true }));
        expect(ended.data).toMatchObject({
          request: { state: step === 'REPLACE' ? 'MANUAL_DISPATCH' : 'CANCELLED' },
          not_checked: [],
        });
        expect((await workOrder(j)).state).toBe(state);
        await closeWorkOrder(j);
      }
    }
  });

  test('completed work cannot be ended, also with the confirmation', async () => {
    const j = await readyToStart();
    done(await start(j));
    // the state only: the way to it needs evidence and a policy, proven in Service Execution
    await sql("UPDATE service.work_orders SET state = 'COMPLETED' WHERE id = $1", [j.workOrderId]);
    for (const step of ['REPLACE', 'CLOSE'] as const) {
      expect(brief(await end(j, step, { seen: true, reason: 'SAFETY_CONCERN' }))).toEqual([
        409,
        'FULFILLMENT_PRECONDITION_NOT_MET',
        'WORK_COMPLETED',
      ]);
    }
    expect((await request(j)).state).toBe('SCHEDULED');
  });

  test('a stop is closed only once staff confirmed it, and is listed until then', async () => {
    const j = await stopped();
    expect(brief(await end(j, 'CLOSE')).slice(0, 2)).toEqual([
      409,
      'FULFILLMENT_PRECONDITION_NOT_MET',
    ]);
    expect(await listed(j)).toBeUndefined();
    await confirmStop(j);
    expect(await listed(j)).toMatchObject({
      visit_state: 'ARRIVED',
      work: 'STOP_CONFIRMED',
      step: 'END_VISIT_CLOSE',
      technician_active: true,
    });
    expect(brief(await end(j, 'REPLACE'))).toEqual([
      409,
      'FULFILLMENT_PRECONDITION_NOT_MET',
      'STOP_CONFIRMED',
    ]);
    const closed = done(await end(j, 'CLOSE'));
    expect(closed.data).toMatchObject({
      request: { state: 'CANCELLED' },
      ended_assignment: { end_reason: 'REQUEST_CANCELLED' },
    });
    expect(await listed(j)).toBeUndefined();
    // the homeowner is told that Fixora closed it, never the reason staff gave
    const told = done(
      await call('getServiceRequest', 'GET', `/service-requests/${j.requestId}`, owner.principal),
    );
    expect(told.data).toMatchObject({ state: 'CANCELLED', closed_by_staff: { reason_code: null } });
    expect(JSON.stringify(told.data)).not.toContain('TECHNICIAN_UNAVAILABLE');
  });

  test('a suspended and a deactivated technician are both listed; the visit is ended from there', async () => {
    // `DeactivateTechnician` leaves the row `INACTIVE`, and publishes no event
    for (const status of ['SUSPENDED', 'INACTIVE']) {
      const j = await job();
      expect(await listed(j)).toBeUndefined();
      await sql('UPDATE supply.technicians SET status = $2 WHERE id = $1', [
        j.technicianId,
        status,
      ]);
      expect(await listed(j), status).toMatchObject({
        technician_active: false,
        work: 'NOT_STARTED',
        step: 'END_VISIT_REPLACE',
        version: (await request(j)).version,
      });
      done(await end(j, 'REPLACE', { reason: 'ASSIGNED_TECHNICIAN_SUSPENDED' }));
      expect(await listed(j)).toBeUndefined();
    }
  });

  describe('the homeowner cannot cancel once the technician is on the way, and staff are the way out', () => {
    const cancel = (j: Job) =>
      call(
        'cancelServiceRequest',
        'POST',
        `/service-requests/${j.requestId}/cancel`,
        owner.principal,
        { reason_code: 'NO_LONGER_NEEDED' },
      );
    /** What the homeowner's page is told: the reasons a cancellation may give now, or none. */
    const offered = async (j: Job) => {
      const read = done(
        await call('getServiceRequest', 'GET', `/service-requests/${j.requestId}`, owner.principal),
      );
      return (read.data.allowed_actions as { cancel: { reason_codes: string[] } }).cancel
        .reason_codes;
    };
    const refusedAndPointedToStaff = async (j: Job, precondition = 'VISIT_UNDER_WAY') => {
      const before = await request(j);
      expect(await offered(j)).toEqual([]);
      const answer = await cancel(j);
      expect([answer.status, answer.code]).toEqual([409, 'FULFILLMENT_PRECONDITION_NOT_MET']);
      expect((answer.body as { error: { details: unknown } }).error.details).toEqual({
        precondition,
        next_step: 'CONTACT_FIXORA',
      });
      expect(await request(j)).toEqual(before);
    };

    test.each(['EN_ROUTE', 'ARRIVED'])(
      'the technician is suspended, visit %s: staff find it and end it, and then the homeowner may cancel',
      async (visitState) => {
        const j = await job();
        if (visitState === 'EN_ROUTE') {
          await sql(
            "UPDATE fulfillment.appointments SET state = 'EN_ROUTE', arrived_at = NULL WHERE assignment_id = $1",
            [j.assignmentId],
          );
        }
        await sql("UPDATE supply.technicians SET status = 'SUSPENDED' WHERE id = $1", [
          j.technicianId,
        ]);
        await refusedAndPointedToStaff(j);
        expect(await listed(j)).toMatchObject({
          visit_state: visitState,
          technician_active: false,
          step: 'END_VISIT_REPLACE',
        });
        const ended = done(await end(j, 'REPLACE', { reason: 'ASSIGNED_TECHNICIAN_SUSPENDED' }));
        expect(ended.data).toMatchObject({
          request: { state: 'MANUAL_DISPATCH' },
          ended_assignment: { end_reason: 'STAFF_TAKEOVER' },
        });
        // nobody is on the way any more: the page offers it again, and the job is closed for good
        expect(await offered(j)).toContain('NO_LONGER_NEEDED');
        done(await cancel(j));
        expect((await request(j)).state).toBe('CANCELLED');
        expect(await offered(j)).toEqual([]);
        await closeWorkOrder(j, 'NOT_STARTED');
        expect((await workOrder(j)).state).toBe('CANCELLED');
      },
    );

    /** Staff give the request to a second technician; `true`: their own work order exists too. */
    const secondTechnician = async (j: Job, withWorkOrder: boolean): Promise<string> => {
      const person = await world.member(company.id, 'technician');
      const [technicianId, candidateId, assignmentId] = [randomUUID(), randomUUID(), randomUUID()];
      await sql(
        "INSERT INTO supply.technicians (id, contractor_id, user_id, status) VALUES ($1, $2, $3, 'ACTIVE')",
        [technicianId, company.id, person.userId],
      );
      await sql(
        `INSERT INTO fulfillment.match_candidates (id, service_request_id, technician_id, eligibility_result, eligibility_evaluated_at)
         VALUES ($1, $2, $3, 'ELIGIBLE', now())`,
        [candidateId, j.requestId, technicianId],
      );
      await sql(
        `INSERT INTO fulfillment.assignments (id, match_candidate_id, service_request_id, technician_id, assigned_at)
         VALUES ($1, $2, $3, $4, now())`,
        [assignmentId, candidateId, j.requestId, technicianId],
      );
      await sql(
        "UPDATE fulfillment.service_requests SET state = 'ASSIGNED', version = version + 1 WHERE id = $1",
        [j.requestId],
      );
      if (withWorkOrder) {
        done(
          await call('createWorkOrder', 'POST', '/manage/work-orders', staff.principal, {
            assignment_id: assignmentId,
          }),
        );
      }
      return assignmentId;
    };

    test('G-FUL-002-1: the rule holds in every state of the request and of its work orders', async () => {
      const j = await readyToStart();
      done(await start(j));
      await refusedAndPointedToStaff(j);
      done(await end(j, 'REPLACE', { seen: true }));
      expect([(await request(j)).state, (await workOrder(j)).state]).toEqual([
        'MANUAL_DISPATCH',
        'IN_PROGRESS',
      ]);
      await refusedAndPointedToStaff(j, 'WORK_STARTED');
      // the second technician has the job while the first work order is still open
      await secondTechnician(j, false);
      await refusedAndPointedToStaff(j, 'WORK_STARTED');
      await closeWorkOrder(j);
      await refusedAndPointedToStaff(j, 'WORK_STARTED');

      // the second one has a work order of their own, and it has not started
      const other = await readyToStart();
      done(await start(other));
      done(await end(other, 'REPLACE', { seen: true }));
      await closeWorkOrder(other);
      await secondTechnician(other, true);
      await refusedAndPointedToStaff(other, 'WORK_STARTED');
    });

    test('G-FUL-002-1: the rule holds for completed work', async () => {
      const j = await readyToStart();
      done(await start(j));
      done(await end(j, 'REPLACE', { seen: true }));
      await sql("UPDATE service.work_orders SET state = 'COMPLETED' WHERE id = $1", [
        j.workOrderId,
      ]);
      await refusedAndPointedToStaff(j, 'WORK_COMPLETED');
    });

    test('a work order that was never started keeps it free, also with a second technician', async () => {
      const waits = await readyToStart();
      done(await end(waits, 'REPLACE'));
      const replaced = await readyToStart();
      done(await end(replaced, 'REPLACE'));
      await secondTechnician(replaced, true);
      for (const j of [waits, replaced]) {
        expect(await offered(j)).toContain('NO_LONGER_NEEDED');
        done(await cancel(j));
        expect((await request(j)).state).toBe('CANCELLED');
      }
    });

    test('G-FUL-002-1: a work order that does not tell whether work started: nothing is offered, the command says "not known"', async () => {
      const j = await readyToStart();
      done(await end(j, 'REPLACE'));
      await closeWorkOrder(j, 'NOT_STARTED');
      // the row as migration 0164 left an old one
      await sql('ALTER TABLE service.work_orders DISABLE TRIGGER USER');
      await sql("UPDATE service.work_orders SET work_start = 'NOT_KNOWN' WHERE id = $1", [
        j.workOrderId,
      ]);
      await sql('ALTER TABLE service.work_orders ENABLE TRIGGER USER');
      const before = await request(j);
      expect(await offered(j)).toEqual([]);
      expect(brief(await cancel(j))).toEqual([503, 'FULFILLMENT_PORT_UNAVAILABLE', undefined]);
      expect(await request(j)).toEqual(before);
    });

    test('G-FUL-002-1: a start that commits while a cancellation is being written', async () => {
      const j = await readyToStart();
      // rows no command leaves, so that only the work decides
      await sql(
        "UPDATE fulfillment.appointments SET state = 'CONFIRMED', en_route_at = NULL, arrived_at = NULL WHERE assignment_id = $1",
        [j.assignmentId],
      );
      const before = await request(j);
      const [cancelling, started] = await whileWaiting(
        { table: 'fulfillment.service_requests', id: j.requestId },
        () => cancel(j),
        () => start(j),
      );
      done(started);
      expect(brief(cancelling)).toEqual([409, 'FULFILLMENT_PRECONDITION_NOT_MET', 'WORK_STARTED']);
      expect(await request(j)).toEqual(before);
    });

    test('staff confirmed "stop" after a rejected change: staff find the open visit and close the job', async () => {
      const j = await stopped();
      await refusedAndPointedToStaff(j);
      await confirmStop(j);
      await refusedAndPointedToStaff(j);
      expect(await listed(j)).toMatchObject({ visit_state: 'ARRIVED', step: 'END_VISIT_CLOSE' });
      const closed = done(await end(j, 'CLOSE'));
      expect(closed.data).toMatchObject({
        request: { state: 'CANCELLED' },
        ended_assignment: { end_reason: 'REQUEST_CANCELLED' },
      });
      expect((await workOrder(j)).state).toBe('CANCELLED');
      expect(await listed(j)).toBeUndefined();
    });
  });

  test('staff with a tie to the job are refused: a member of the company, a member of the household; nothing is written', async () => {
    const j = await job();
    const before = await request(j);
    const ofCompany = await world.staffUser();
    await sql(
      'INSERT INTO identity.organization_memberships (organization_id, user_id) VALUES ($1, $2)',
      [company.id, ofCompany.userId],
    );
    const ofHome = await world.staffUser();
    await sql(
      "INSERT INTO identity.household_members (household_id, user_id, household_role) VALUES ($1, $2, 'member')",
      [owner.householdId, ofHome.userId],
    );
    for (const who of [ofCompany, ofHome]) {
      for (const reason of ['CUSTOMER_REQUEST', 'SAFETY_CONCERN']) {
        const answer = await end(j, 'REPLACE', { who: who.principal, reason });
        expect(brief(answer).slice(0, 2)).toEqual([403, 'FULFILLMENT_ACTOR_NOT_PERMITTED']);
      }
    }
    expect(await request(j)).toEqual(before);
    done(await end(j, 'REPLACE'));
  });

  test('a sign-in of 20 minutes ago, and a body that is not the contract, are refused', async () => {
    const j = await job();
    const old = await end(j, 'REPLACE', { who: sessionAs(staff.principal, 'not-recent') });
    expect(brief(old).slice(0, 2)).toEqual([401, 'AUTH_RECENT_SIGN_IN_REQUIRED']);
    const path = `/manage/service-requests/${j.requestId}/end-visit`;
    const good = {
      expected_version: (await request(j)).version,
      next_step: 'REPLACE',
      reason_code: 'CUSTOMER_REQUEST',
    };
    for (const wrong of [
      { ...good, next_step: 'CANCEL' },
      { ...good, reason_code: 'NO_SHOW' },
      { ...good, reason_code: null },
      { ...good, note: 'free text' },
      { ...good, work_started_seen: 'yes' },
      { ...good, work_started_seen: null },
    ]) {
      const answer = await call('endVisitUnderWay', 'POST', path, staff.principal, wrong);
      expect(brief(answer).slice(0, 2), JSON.stringify(wrong)).toEqual([
        400,
        'FULFILLMENT_REQUEST_INVALID',
      ]);
    }
    expect((await request(j)).state).toBe('SCHEDULED');
  });
});
