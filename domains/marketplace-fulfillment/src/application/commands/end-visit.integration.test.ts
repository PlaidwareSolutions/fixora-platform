import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { readAuditEvents } from '@fixora/platform-audit/testing';
import * as testing from '@fixora/platform-database/testing';
import { isAppError } from '@fixora/platform-errors';
import { findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import { createOutbox } from '@fixora/platform-outbox';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';

import type { AssignmentWork, VisitWork } from '../../domain/value-objects/visit-work.js';
import { STAFF_TAKEOVER_REASONS } from '../../domain/value-objects/staff-reasons.js';
import {
  appRejection,
  useTestDatabase,
} from '../../infrastructure/repositories/fulfillment.test-support.js';
import { NO_WORK, at } from './application.test-support.js';
import type { EndVisitNextStep } from './end-visit-commands.js';
import { createWorld } from './part-b.test-support.js';

/**
 * G-FUL-002-1 steps 1 and 3 against a real PostgreSQL and the REAL outbox: staff end a visit that nobody else
 * can end. Every starting state, the three facts that refuse it (the person is tied to the job, the work
 * has started, a fact cannot be read), the safety exemption and its record, both write orders of each
 * race, and the staff list. Every refusal writes nothing.
 */
const root = findRepositoryRoot(dirname(fileURLToPath(import.meta.url)));
if (root === undefined) throw new Error('no repository root');
const outbox = createOutbox({ contracts: loadEventContracts({ repositoryRoot: root }) });
const PRECONDITION = 'FULFILLMENT_PRECONDITION_NOT_MET';
const UNREADABLE = 'FULFILLMENT_PORT_UNAVAILABLE';
const FORBIDDEN = 'FULFILLMENT_ACTOR_NOT_PERMITTED';

type Stage = 'ASSIGNED' | 'CONFIRMED' | 'EN_ROUTE' | 'ARRIVED';

describe('G-FUL-002-1: staff end a visit that nobody else can end', { timeout: 120_000 }, () => {
  const { db, inTx: bare } = useTestDatabase(testing, { beforeAll, afterAll });
  const world = createWorld({ db, bare, outbox, readOutbox: readOutboxEvents });
  const { inTx, user, parties } = world;
  let app = undefined as unknown as ReturnType<typeof world.build>['app'];
  beforeAll(() => {
    app = world.build().app;
  });
  afterEach(() => {
    parties.down.clear();
  });
  const STAFF = randomUUID();

  const sql = async <R extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
    (await db().transaction((tx) => tx.query(text, params as never[]))).rows as unknown as R[];

  /** Everything the command could write on the request (equal before and after: nothing written). */
  const fingerprint = async (requestId: string): Promise<string> => {
    const count = (table: string) =>
      sql(`SELECT count(*) AS n FROM fulfillment.${table} WHERE service_request_id = $1`, [
        requestId,
      ]);
    return JSON.stringify([
      await sql('SELECT state, version FROM fulfillment.service_requests WHERE id = $1', [
        requestId,
      ]),
      await sql(
        'SELECT id, ended_at, end_reason FROM fulfillment.assignments WHERE service_request_id = $1 ORDER BY id',
        [requestId],
      ),
      await sql(
        'SELECT id, state, cancelled_at FROM fulfillment.appointments WHERE service_request_id = $1 ORDER BY id',
        [requestId],
      ),
      await sql(
        'SELECT id, state FROM fulfillment.job_offers WHERE service_request_id = $1 ORDER BY id',
        [requestId],
      ),
      await count('fulfillment_decisions'),
      await count('dispatch_attempts'),
      (await world.eventsOfRequest(requestId)).length,
    ]);
  };

  /** A job at one stage of its visit, with its assignment id. */
  async function job(stage: Stage) {
    const t = world.technician();
    const seeded = await world.seedAssigned(t.technicianId);
    const [assignment] = await sql<{ id: string }>(
      'SELECT id FROM fulfillment.assignments WHERE service_request_id = $1',
      [seeded.requestId],
    );
    const base = { ...seeded, ...t, assignmentId: assignment?.id ?? '', visitId: '' };
    if (stage === 'ASSIGNED') return base;
    const visit = await inTx((tx) =>
      app.commands.scheduleAppointment(tx, {
        actor: user(t.userId),
        operationId: randomUUID(),
        requestId: seeded.requestId,
        windowStartsAt: at('2026-11-12T10:00:00Z'),
        windowEndsAt: at('2026-11-12T12:00:00Z'),
      }),
    );
    const made = { ...base, visitId: visit.data.appointment.id };
    await world.visitDayHasCome(made.visitId);
    if (stage !== 'CONFIRMED') await setOut(made);
    if (stage === 'ARRIVED') await arrive(made);
    return made;
  }
  type Job = Awaited<ReturnType<typeof job>>;
  const move = (command: 'markTechnicianEnRoute' | 'markTechnicianArrived') => (j: Job) =>
    inTx((tx) =>
      app.commands[command](tx, {
        actor: user(j.userId),
        operationId: randomUUID(),
        appointmentId: j.visitId,
      }),
    );
  const setOut = move('markTechnicianEnRoute');
  const arrive = move('markTechnicianArrived');
  const versionOf = async (j: Job): Promise<number> =>
    (await world.loadRequest(j.requestId)).version;

  type ReadWork = () => Promise<readonly AssignmentWork[]>;
  interface Call {
    readonly step?: unknown;
    /** `null`: Service Execution cannot be read. By default the job has no work order. */
    readonly work?: VisitWork | null;
    /** The second read, the last step of the command; the same as `work` when absent. */
    readonly workAgain?: VisitWork | null;
    readonly reason?: string;
    /** `work_started_seen`; absent by default. */
    readonly seen?: unknown;
    readonly staff?: string;
    readonly version?: unknown;
    readonly operationId?: string;
    readonly app?: typeof app;
  }
  const end = async (j: Job, call: Call = {}) => {
    const version = 'version' in call ? call.version : await versionOf(j);
    let reads = 0;
    return inTx((tx) =>
      (call.app ?? app).commands.endVisitUnderWay(tx, {
        actor: user(call.staff ?? STAFF),
        operationId: call.operationId ?? randomUUID(),
        requestId: j.requestId,
        expectedVersion: version,
        nextStep: call.step ?? 'REPLACE',
        reasonCode: call.reason ?? 'TECHNICIAN_UNAVAILABLE',
        ...('seen' in call ? { workStartedSeen: call.seen } : {}),
        readWork: () => {
          const work = reads === 0 || call.workAgain === undefined ? call.work : call.workAgain;
          reads += 1;
          if (work === null) return Promise.reject(new Error('service execution is down'));
          return Promise.resolve(
            work === undefined ? [] : [{ assignmentId: j.assignmentId, work }],
          );
        },
      }),
    );
  };
  const refused = async (j: Job, call: Call, code: string, precondition?: string) => {
    const before = await fingerprint(j.requestId);
    const error = await appRejection(end(j, call));
    const what = JSON.stringify(call, (k, v: unknown) => (k === 'app' ? undefined : v));
    expect(error.code, what).toBe(code);
    if (precondition !== undefined) expect(error.details, what).toEqual({ precondition });
    expect(await fingerprint(j.requestId), what).toBe(before);
  };
  const rowsOf = async (j: Job) => ({
    request: (await world.loadRequest(j.requestId)).state,
    assignment: (
      await sql<{ end_reason: string | null }>(
        'SELECT end_reason FROM fulfillment.assignments WHERE id = $1',
        [j.assignmentId],
      )
    )[0]?.end_reason,
    visit: (
      await sql<{ state: string }>('SELECT state FROM fulfillment.appointments WHERE id = $1', [
        j.visitId,
      ])
    )[0]?.state,
  });
  const REPLACED = {
    request: 'MANUAL_DISPATCH',
    assignment: 'STAFF_TAKEOVER',
    visit: 'CANCELLED',
  };
  const CLOSED = { request: 'CANCELLED', assignment: 'REQUEST_CANCELLED', visit: 'CANCELLED' };

  describe('REPLACE, before the work starts', () => {
    test.each(['EN_ROUTE', 'ARRIVED'] as const)(
      '%s: the visit is cancelled and keeps its times, the assignment ends, the request is back with a person and can be assigned again',
      async (stage) => {
        for (const work of [undefined, 'NOT_STARTED'] as const) {
          const j = await job(stage);
          const before = await world.loadRequest(j.requestId);
          const done = await end(j, work === undefined ? {} : { work });
          expect(done.outcome).toBe('changed');
          expect(done.data).toMatchObject({
            request: { id: j.requestId, state: 'MANUAL_DISPATCH' },
            ended_assignment: { id: j.assignmentId, end_reason: 'STAFF_TAKEOVER' },
            cancelled_appointment_ids: [j.visitId],
            not_checked: [],
          });
          expect(await rowsOf(j)).toEqual(REPLACED);
          const [times] = await sql(
            `SELECT en_route_at IS NOT NULL AS out, arrived_at IS NOT NULL AS arrived,
                    cancelled_at IS NOT NULL AS cancelled FROM fulfillment.appointments WHERE id = $1`,
            [j.visitId],
          );
          expect(times).toEqual({ out: true, arrived: stage === 'ARRIVED', cancelled: true });

          const audit = (await readAuditEvents(db(), { actorId: STAFF })).filter(
            (row) => row.resource_id === j.requestId,
          );
          expect(audit).toHaveLength(1);
          expect(audit[0]).toMatchObject({
            action: 'service_request.end_visit',
            reason: 'TECHNICIAN_UNAVAILABLE',
            before_summary: { state: before.state, technician_id: j.technicianId },
            after_summary: {
              state: 'MANUAL_DISPATCH',
              next_step: 'REPLACE',
              work: 'NOT_STARTED',
              not_checked: [],
              cancelled_appointment_ids: [j.visitId],
            },
          });
          // the events of the takeover, and the staff reason in none of them
          const events = await world.eventsOfRequest(j.requestId);
          expect(events.map((e) => e.event_type.split('.')[2]?.toUpperCase())).toEqual(
            expect.arrayContaining(['MANUAL_DISPATCH_REQUIRED', 'APPOINTMENT_CANCELLED']),
          );
          expect(JSON.stringify(events.map((e) => e.payload_json))).not.toContain(
            'TECHNICIAN_UNAVAILABLE',
          );

          const next = world.technician();
          const assigned = await inTx((tx) =>
            app.commands.assignTechnician(tx, {
              actor: user(STAFF),
              operationId: randomUUID(),
              requestId: j.requestId,
              assigneeTechnicianId: next.technicianId,
            }),
          );
          expect(assigned.data.request.state).toBe('ASSIGNED');
        }
      },
    );

    test('every reason of the takeover list is accepted', async () => {
      for (const reason of STAFF_TAKEOVER_REASONS) {
        const j = await job('EN_ROUTE');
        expect((await end(j, { reason })).outcome, reason).toBe('changed');
      }
    });

    test('no visit under way: refused, the takeover is the command for it', async () => {
      await refused(await job('ASSIGNED'), {}, PRECONDITION, 'VISIT_NOT_UNDER_WAY');
      await refused(await job('CONFIRMED'), {}, PRECONDITION, 'VISIT_NOT_UNDER_WAY');
    });

    test('the takeover itself still ends no visit under way', async () => {
      const j = await job('ARRIVED');
      const error = await appRejection(
        inTx(async (tx) =>
          app.commands.takeOverServiceRequest(tx, {
            actor: user(STAFF),
            operationId: randomUUID(),
            requestId: j.requestId,
            expectedVersion: (await world.loadRequest(j.requestId)).version,
            reasonCode: 'SAFETY_CONCERN',
          }),
        ),
      );
      expect(error.details).toEqual({ precondition: 'VISIT_UNDER_WAY' });
    });

    test('the work has started and nobody said so, or its stop is confirmed: refused for every reason, safety included', async () => {
      const j = await job('ARRIVED');
      for (const reason of ['TECHNICIAN_UNAVAILABLE', 'SAFETY_CONCERN']) {
        await refused(j, { work: 'STARTED', reason }, PRECONDITION, 'WORK_STARTED');
        await refused(j, { work: 'STARTED', reason, seen: false }, PRECONDITION, 'WORK_STARTED');
        await refused(j, { work: 'STOP_CONFIRMED', reason }, PRECONDITION, 'STOP_CONFIRMED');
      }
    });
  });

  describe('CLOSE, before the work starts only after a confirmed stop', () => {
    test.each(['CONFIRMED', 'EN_ROUTE', 'ARRIVED'] as const)(
      '%s: the request and its visit end, with no reassignment',
      async (stage) => {
        const j = await job(stage);
        const done = await end(j, { step: 'CLOSE', work: 'STOP_CONFIRMED' });
        expect(done.data).toMatchObject({
          request: { state: 'CANCELLED' },
          ended_assignment: { id: j.assignmentId, end_reason: 'REQUEST_CANCELLED' },
          cancelled_appointment_ids: [j.visitId],
          not_checked: [],
        });
        expect(await rowsOf(j)).toEqual(CLOSED);
        const [decision] = await sql<{ codes: string }>(
          `SELECT reason_codes::text AS codes FROM fulfillment.fulfillment_decisions
           WHERE service_request_id = $1 AND decision_code = 'REQUEST_CANCELLED'`,
          [j.requestId],
        );
        expect(decision?.codes).toBe('{TECHNICIAN_UNAVAILABLE,CLOSED_BY_STAFF}');
        const audit = (await readAuditEvents(db(), { actorId: STAFF })).find(
          (row) => row.resource_id === j.requestId,
        );
        expect(audit?.after_summary).toMatchObject({ next_step: 'CLOSE', work: 'STOP_CONFIRMED' });
        const types = (await world.eventsOfRequest(j.requestId)).map((e) => e.event_type);
        expect(types.some((type) => type.includes('.appointment_cancelled'))).toBe(true);
        expect(types.some((type) => type.includes('.manual_dispatch_required'))).toBe(false);
      },
    );

    test('without that fact it is refused, for safety as well', async () => {
      const j = await job('ARRIVED');
      const step = 'CLOSE';
      for (const reason of ['TECHNICIAN_UNAVAILABLE', 'SAFETY_CONCERN']) {
        // saying "the work has started" opens nothing while it has not
        for (const seen of [undefined, false, true]) {
          const call = { step, work: 'NOT_STARTED', reason, seen } as const;
          await refused(j, call, PRECONDITION, 'STOP_NOT_CONFIRMED');
        }
        await refused(j, { step, work: 'STARTED', reason }, PRECONDITION, 'WORK_STARTED');
        await refused(j, { step, work: null, reason }, UNREADABLE);
        await refused(j, { step, work: 'NOT_KNOWN', reason }, UNREADABLE);
      }
    });
  });

  describe('after the work started (step 3)', () => {
    const SEEN = { work: 'STARTED', seen: true } as const;

    test('REPLACE: the visit is cancelled, the assignment ends and the request is back with a person', async () => {
      const j = await job('ARRIVED');
      const done = await end(j, SEEN);
      expect(done.data).toMatchObject({
        request: { state: 'MANUAL_DISPATCH' },
        ended_assignment: { id: j.assignmentId, end_reason: 'STAFF_TAKEOVER' },
        cancelled_appointment_ids: [j.visitId],
        not_checked: [],
      });
      expect(await rowsOf(j)).toEqual(REPLACED);
      const audit = (await readAuditEvents(db(), { actorId: STAFF })).find(
        (row) => row.resource_id === j.requestId,
      );
      expect(audit?.after_summary).toMatchObject({ next_step: 'REPLACE', work: 'STARTED' });
      const types = (await world.eventsOfRequest(j.requestId)).map((e) => e.event_type);
      // the event that makes Service Execution look at the work order
      expect(types.filter((type) => type.includes('.appointment_cancelled'))).toHaveLength(1);
    });

    test('CLOSE: the job ends, with no reassignment', async () => {
      const j = await job('ARRIVED');
      const done = await end(j, { ...SEEN, step: 'CLOSE', reason: 'SAFETY_CONCERN' });
      expect(done.data).toMatchObject({
        request: { state: 'CANCELLED' },
        ended_assignment: { id: j.assignmentId, end_reason: 'REQUEST_CANCELLED' },
      });
      expect(await rowsOf(j)).toEqual(CLOSED);
      const audit = (await readAuditEvents(db(), { actorId: STAFF })).find(
        (row) => row.resource_id === j.requestId,
      );
      expect(audit?.after_summary).toMatchObject({ next_step: 'CLOSE', work: 'STARTED' });
      const types = (await world.eventsOfRequest(j.requestId)).map((e) => e.event_type);
      expect(types.some((type) => type.includes('.appointment_cancelled'))).toBe(true);
      expect(types.some((type) => type.includes('.manual_dispatch_required'))).toBe(false);
    });

    test('completed work is never ended, for any step, reason or confirmation', async () => {
      const j = await job('ARRIVED');
      for (const step of ['REPLACE', 'CLOSE'] as const) {
        for (const reason of ['TECHNICIAN_UNAVAILABLE', 'SAFETY_CONCERN']) {
          for (const seen of [undefined, true]) {
            const call = { step, reason, seen, work: 'COMPLETED' } as const;
            await refused(j, call, PRECONDITION, 'WORK_COMPLETED');
          }
        }
      }
    });

    test('what is committed while the visit is being ended refuses it: a completion, a confirmed stop, and a start the person did not see', async () => {
      const j = await job('ARRIVED');
      for (const step of ['REPLACE', 'CLOSE'] as const) {
        const call = { ...SEEN, step, workAgain: 'COMPLETED' } as const;
        await refused(j, call, PRECONDITION, 'WORK_COMPLETED');
      }
      await refused(j, { ...SEEN, workAgain: 'STOP_CONFIRMED' }, PRECONDITION, 'STOP_CONFIRMED');
      // the person said "started" too early: it had not, and then it did
      const early = { work: 'NOT_STARTED', seen: true, workAgain: 'STARTED' } as const;
      await refused(j, early, PRECONDITION, 'WORK_STARTED');
      // the first read counted; a second one that fails changes nothing
      const done = await end(j, { ...SEEN, workAgain: null });
      expect(done.data.not_checked).toEqual([]);
    });

    test("CLOSE does not ask for the homeowner's times: it ends the job also when all of them are over", async () => {
      const [replaced, closed] = [await job('ARRIVED'), await job('ARRIVED')];
      world.setNow(at('2027-02-01T00:00:00Z'));
      try {
        await end(replaced, SEEN);
        // the times are over: no visit can be set for this one any more
        expect((await app.queries.getServiceRequest(replaced.requestId)).times_passed).toBe(true);
        await end(closed, { ...SEEN, step: 'CLOSE' });
        expect(await rowsOf(closed)).toEqual(CLOSED);
      } finally {
        world.resetClock();
      }
    });

    test('the confirmation is a yes or a no; anything else is refused', async () => {
      const j = await job('ARRIVED');
      for (const seen of ['true', 1, null, {}]) {
        await refused(j, { work: 'STARTED', seen }, 'FULFILLMENT_REQUEST_INVALID');
      }
    });

    test('a check that cannot be made stops CLOSE for every reason; REPLACE goes on for safety only', async () => {
      const j = await job('ARRIVED');
      parties.down.add('organizationIdsOfUser');
      await refused(j, SEEN, UNREADABLE);
      for (const reason of STAFF_TAKEOVER_REASONS) {
        await refused(j, { ...SEEN, step: 'CLOSE', reason }, UNREADABLE);
      }
      const done = await end(j, { ...SEEN, reason: 'SAFETY_CONCERN' });
      expect(done.data.not_checked).toEqual(['INDEPENDENCE_NOT_CHECKED']);
      expect(await rowsOf(j)).toEqual(REPLACED);
    });
  });

  describe('who may end it', () => {
    const steps: readonly (readonly [EndVisitNextStep, VisitWork, boolean])[] = [
      ['REPLACE', 'NOT_STARTED', false],
      ['CLOSE', 'STOP_CONFIRMED', false],
      ['REPLACE', 'STARTED', true],
      ['CLOSE', 'STARTED', true],
    ];
    const propertyOf = async (j: Job) => (await world.loadRequest(j.requestId)).propertyId;
    const ties: readonly (readonly [string, (j: Job, staff: string) => Promise<string>])[] = [
      ['the person who made the request', (j) => Promise.resolve(j.requester)],
      [
        'an owner or member of the household',
        async (j, staff) => {
          parties.homesOf.set(staff, [randomUUID(), await propertyOf(j)]);
          return staff;
        },
      ],
      ['the technician', (j) => Promise.resolve(j.userId)],
      [
        'a colleague with a technician row',
        (j) => {
          const colleague = world.technician();
          parties.companyOf.set(colleague.technicianId, world.companyOf(j.technicianId));
          return Promise.resolve(colleague.userId);
        },
      ],
      [
        'a member of the company without a technician row',
        (j, staff) => {
          parties.companiesOf.set(staff, [world.companyOf(j.technicianId)]);
          return Promise.resolve(staff);
        },
      ],
    ];

    test.each(ties)(
      '%s is refused, for both steps, before and after the start, and for safety',
      async (_who, tie) => {
        const j = await job('ARRIVED');
        const staff = await tie(j, randomUUID());
        for (const [step, work, seen] of steps) {
          for (const reason of ['CUSTOMER_REQUEST', 'SAFETY_CONCERN']) {
            await refused(j, { staff, step, work, seen, reason }, FORBIDDEN);
          }
        }
        // another person at Fixora ends the same visit
        expect((await end(j)).outcome).toBe('changed');
      },
    );

    test('homes, companies and colleagues of other jobs are no tie', async () => {
      const staff = randomUUID();
      parties.homesOf.set(staff, [randomUUID()]);
      parties.companiesOf.set(staff, [randomUUID()]);
      const other = world.technician();
      expect((await end(await job('EN_ROUTE'), { staff })).outcome).toBe('changed');
      expect((await end(await job('EN_ROUTE'), { staff: other.userId })).outcome).toBe('changed');
    });

    test('a tie that is known counts while another fact cannot be read', async () => {
      const j = await job('ARRIVED');
      const staff = randomUUID();
      parties.companiesOf.set(staff, [world.companyOf(j.technicianId)]);
      parties.down.add('propertyIdsOfUser');
      await refused(j, { staff, reason: 'SAFETY_CONCERN' }, FORBIDDEN);
      const member = randomUUID();
      parties.homesOf.set(member, [await propertyOf(j)]);
      parties.down.clear();
      parties.down.add('technician');
      await refused(j, { staff: member, reason: 'SAFETY_CONCERN' }, FORBIDDEN);
      parties.down.clear();
      parties.down.add('isTechnicianOfContractor');
      await refused(j, { staff: j.userId, reason: 'SAFETY_CONCERN' }, FORBIDDEN);
    });
  });

  describe('a fact that cannot be read', () => {
    const FACTS = [
      'technician',
      'isTechnicianOfContractor',
      'organizationIdsOfUser',
      'propertyIdsOfUser',
    ] as const;

    test.each(FACTS)(
      '%s: refused and retryable; for safety the visit ends and the missing check is kept for a second person',
      async (fact) => {
        const j = await job('ARRIVED');
        parties.down.add(fact);
        await refused(j, {}, UNREADABLE);
        // closing has no exemption: nobody waits at a home for it (review MEDIUM-1)
        for (const reason of STAFF_TAKEOVER_REASONS) {
          await refused(j, { step: 'CLOSE', work: 'STOP_CONFIRMED', reason }, UNREADABLE);
        }
        const done = await end(j, { reason: 'SAFETY_CONCERN' });
        expect(done.data.not_checked).toEqual(['INDEPENDENCE_NOT_CHECKED']);
        expect(await rowsOf(j)).toEqual(REPLACED);
      },
    );

    test("a missing check leaves the name of its fact in the log, and nobody's id", async () => {
      const j = await job('ARRIVED');
      const staff = randomUUID();
      const from = world.logs.length;
      for (const fact of [...FACTS, 'activeTechniciansAmong'] as const) parties.down.add(fact);
      await refused(j, { staff }, UNREADABLE);
      parties.down.delete('technician');
      await end(j, { staff, work: null, reason: 'SAFETY_CONCERN' });
      await app.queries.listVisitsForStaff({
        userId: staff,
        readWork: () => Promise.reject(new Error('down')),
      });
      const told = world.logs.slice(from).filter((line) => 'fact' in line && line.level === 'warn');
      expect([...new Set(told.map((line) => (line as { fact?: unknown }).fact))].sort()).toEqual([
        'active technicians',
        'companies of the staff member',
        'homes of the staff member',
        'state of the work',
        'technician of the job',
        'technician row of the staff member in the company',
      ]);
      const text = JSON.stringify(told);
      for (const id of [staff, j.userId, j.requester, j.technicianId, j.requestId]) {
        expect(text).not.toContain(id);
      }
    });

    test('a start that is committed while the visit is being ended refuses it, and nothing is written', async () => {
      const j = await job('ARRIVED');
      for (const reason of ['TECHNICIAN_UNAVAILABLE', 'SAFETY_CONCERN']) {
        const call = { work: 'NOT_STARTED', workAgain: 'STARTED', reason } as const;
        await refused(j, call, PRECONDITION, 'WORK_STARTED');
      }
      // the first read counted; a second one that fails changes nothing
      const done = await end(j, { work: 'NOT_STARTED', workAgain: null });
      expect(done.data.not_checked).toEqual([]);
      expect(await rowsOf(j)).toEqual(REPLACED);
    });

    test('a wired port that is missing, and an unknown technician row, are "not readable"', async () => {
      const j = await job('EN_ROUTE');
      await refused(j, { app: world.build({ noParties: true }).app }, UNREADABLE);
      world.userOfTech.delete(j.technicianId);
      await refused(j, {}, UNREADABLE);
      world.userOfTech.set(j.technicianId, j.userId);
    });

    test('the state of the work: refused; for safety REPLACE goes on, both missing checks are recorded and listed, and a repeated call says the same', async () => {
      const j = await job('ARRIVED');
      await refused(j, { work: null }, UNREADABLE);
      await refused(j, { work: 'NOT_KNOWN' }, UNREADABLE);
      parties.down.add('propertyIdsOfUser');
      const call = {
        reason: 'SAFETY_CONCERN',
        work: null,
        operationId: randomUUID(),
        version: await versionOf(j),
      } as const;
      const done = await end(j, call);
      const codes = ['INDEPENDENCE_NOT_CHECKED', 'WORK_STATE_NOT_CHECKED'];
      expect([...done.data.not_checked].sort()).toEqual(codes);
      expect(await rowsOf(j)).toEqual(REPLACED);
      const [decision] = await sql<{ codes: string }>(
        `SELECT reason_codes::text AS codes FROM fulfillment.fulfillment_decisions
         WHERE service_request_id = $1 AND decision_code = 'MANUAL_DISPATCH'`,
        [j.requestId],
      );
      expect(decision?.codes).toBe(`{STAFF_TAKEOVER,SAFETY_CONCERN,${codes.join(',')}}`);
      const audit = (await readAuditEvents(db(), { actorId: STAFF })).find(
        (row) => row.resource_id === j.requestId,
      );
      expect(audit?.after_summary).toMatchObject({ work: 'NOT_KNOWN', not_checked: codes });

      const after = await fingerprint(j.requestId);
      const again = await end(j, call);
      expect(again.outcome).toBe('unchanged');
      expect(again.data.request).toEqual(done.data.request);
      expect([...again.data.not_checked].sort()).toEqual(codes);
      expect(await fingerprint(j.requestId)).toBe(after);

      const listFor = async (userId: string) =>
        (
          await app.queries.listVisitsForStaff({ userId, readWork: () => Promise.resolve([]) })
        ).ended_not_checked.filter((row) => row.service_request_id === j.requestId);
      const mine = await listFor(STAFF);
      expect(mine.map((row) => row.not_checked).sort()).toEqual(codes);
      expect(mine.every((row) => row.ended_by_you)).toBe(true);
      expect((await listFor(randomUUID())).every((row) => !row.ended_by_you)).toBe(true);
    });
  });

  test('a wrong version, step, reason, request or state writes nothing; the same visit ends once', async () => {
    const j = await job('EN_ROUTE');
    await refused(j, { version: (await versionOf(j)) - 1 }, 'VERSION_CONFLICT');
    for (const version of [0, 1.5, '3', null]) {
      await refused(j, { version }, 'FULFILLMENT_REQUEST_INVALID');
    }
    for (const step of ['CANCEL', 'replace', 7]) {
      await refused(j, { step }, 'FULFILLMENT_REQUEST_INVALID');
    }
    for (const reason of ['OTHER', 'free text', 'NO_ELIGIBLE_TECHNICIAN', 'NO_SHOW']) {
      await refused(j, { reason }, 'FULFILLMENT_REQUEST_INVALID');
    }
    const unknown = { ...j, requestId: randomUUID() };
    expect((await appRejection(end(unknown, { version: 1 }))).code).toBe(
      'FULFILLMENT_SERVICE_REQUEST_NOT_FOUND',
    );
    await end(j);
    await refused(j, {}, 'FULFILLMENT_INVALID_STATE_TRANSITION');
    const offering = await world.seedOffering([world.technician().technicianId]);
    await refused(
      { ...j, requestId: offering.requestId },
      {},
      'FULFILLMENT_INVALID_STATE_TRANSITION',
    );
  });

  describe('two people at the same moment', () => {
    const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
    /** Both commands read, then wait for the request row held here; `first` waits in front. */
    async function bothReadFirst(
      requestId: string,
      first: () => Promise<unknown>,
      second: () => Promise<unknown>,
    ) {
      const waiting = async (count: number) => {
        for (let attempt = 0; attempt < 150; attempt += 1) {
          const [row] = await sql<{ n: string }>(
            "SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
          );
          if (Number(row?.n) >= count) return;
          await sleep(20);
        }
        throw new Error(`fewer than ${String(count)} commands wait for the request`);
      };
      let release = (): void => undefined;
      const held = new Promise<void>((resolve) => (release = resolve));
      let locked = (): void => undefined;
      const got = new Promise<void>((resolve) => (locked = resolve));
      const holder = db().transaction(async (tx) => {
        await tx.query('SELECT 1 FROM fulfillment.service_requests WHERE id = $1 FOR UPDATE', [
          requestId,
        ]);
        locked();
        await held;
      });
      await got;
      try {
        const one = Promise.allSettled([first()]);
        await waiting(1);
        const two = Promise.allSettled([second()]);
        await waiting(2);
        release();
        return [(await one)[0], (await two)[0]] as const;
      } finally {
        release();
        await holder;
      }
    }
    const lost = (result: PromiseSettledResult<unknown>): string =>
      result.status === 'rejected' && isAppError(result.reason)
        ? result.reason.code
        : 'NOT_REFUSED';

    test.each([
      ['arriving', 'EN_ROUTE', arrive, 'ARRIVED'],
      ['another staff member', 'ARRIVED', (j: Job) => end(j, { staff: randomUUID() }), 'CANCELLED'],
    ] as const)(
      '%s: whoever writes first wins and the other one is told to read again',
      async (_name, stage, rival, visitOfRival) => {
        const mine = await job(stage);
        const a = await bothReadFirst(
          mine.requestId,
          () => end(mine),
          () => rival(mine),
        );
        expect(a[0].status).toBe('fulfilled');
        expect(lost(a[1])).toBe('VERSION_CONFLICT');
        expect(await rowsOf(mine)).toEqual(REPLACED);

        const theirs = await job(stage);
        const b = await bothReadFirst(
          theirs.requestId,
          () => rival(theirs),
          () => end(theirs),
        );
        expect(b[0].status).toBe('fulfilled');
        expect(lost(b[1])).toBe('VERSION_CONFLICT');
        expect((await rowsOf(theirs)).visit).toBe(visitOfRival);
      },
    );

    test('setting out: a visit that is not on the way yet is refused, and after it set out it can be ended', async () => {
      const j = await job('CONFIRMED');
      const readVersion = await versionOf(j);
      // staff read before it set out: the refusal of the state, whatever the technician does next
      await refused(j, {}, PRECONDITION, 'VISIT_NOT_UNDER_WAY');
      await setOut(j);
      // the page of the staff member is old now
      await refused(j, { version: readVersion }, 'VERSION_CONFLICT');
      await end(j);
      expect(await rowsOf(j)).toEqual(REPLACED);
      // the other direction: the visit ended first, and nobody sets out for it
      expect((await appRejection(setOut(j))).code).toBe(FORBIDDEN);
    });

    test('setting out against CLOSE, which also ends a visit not on the way: one of them wins', async () => {
      const close = (j: Job) => end(j, { step: 'CLOSE', work: 'STOP_CONFIRMED' });
      const mine = await job('CONFIRMED');
      const a = await bothReadFirst(
        mine.requestId,
        () => close(mine),
        () => setOut(mine),
      );
      expect([a[0].status, lost(a[1])]).toEqual(['fulfilled', 'VERSION_CONFLICT']);
      expect(await rowsOf(mine)).toEqual(CLOSED);
      const theirs = await job('CONFIRMED');
      const b = await bothReadFirst(
        theirs.requestId,
        () => setOut(theirs),
        () => close(theirs),
      );
      expect([b[0].status, lost(b[1])]).toEqual(['fulfilled', 'VERSION_CONFLICT']);
      expect(await rowsOf(theirs)).toEqual({
        request: 'SCHEDULED',
        assignment: null,
        visit: 'EN_ROUTE',
      });
    });
  });

  describe('the staff list', () => {
    const list = async (work: readonly { assignmentId: string; work: VisitWork }[] | null) =>
      app.queries.listVisitsForStaff({
        userId: STAFF,
        readWork: () => (work === null ? Promise.reject(new Error('down')) : Promise.resolve(work)),
      });
    const entry = (answer: Awaited<ReturnType<typeof list>>, j: Job) =>
      answer.visits.find((v) => v.service_request_id === j.requestId);

    test('a technician who is not active, with the step for each state; an active one is not listed', async () => {
      const steps = [
        ['ASSIGNED', undefined, 'TAKE_OVER'],
        ['CONFIRMED', undefined, 'TAKE_OVER'],
        ['EN_ROUTE', undefined, 'END_VISIT_REPLACE'],
        ['ARRIVED', 'NOT_STARTED', 'END_VISIT_REPLACE'],
        // the published values stay: an older client knows no step after the start, and offers none
        ['ARRIVED', 'STARTED', 'NO_STEP_YET'],
        // finished: the assignment ends by itself in a moment, and nobody has a step
        ['ARRIVED', 'COMPLETED', 'READ_AGAIN'],
        ['ARRIVED', 'NOT_KNOWN', 'READ_AGAIN'],
      ] as const;
      for (const [stage, work, step] of steps) {
        const j = await job(stage);
        const known =
          work === undefined ? [] : [{ assignmentId: j.assignmentId, work: work as VisitWork }];
        expect(entry(await list(known), j), stage).toBeUndefined();
        world.suspended.add(j.technicianId);
        const answer = await list(known);
        const stored = await world.loadRequest(j.requestId);
        expect(entry(answer, j), stage).toEqual({
          service_request_id: j.requestId,
          state: stored.state,
          state_changed_at: stored.stateChangedAt.toISOString(),
          version: stored.version,
          trade_code: 'PLUMBING',
          visit_state: stage === 'ASSIGNED' ? null : stage,
          technician_active: false,
          work: work === 'COMPLETED' ? 'STARTED' : (work ?? 'NOT_STARTED'),
          work_completed: work === 'COMPLETED',
          step,
          step_after_start: work === 'STARTED' ? 'END_VISIT_WORK_STARTED' : null,
        });
        expect(answer.not_read).toEqual([]);
        // the version and the step of the list are the ones the command accepts
        if (step === 'END_VISIT_REPLACE' || step === 'NO_STEP_YET') {
          const started = work === 'STARTED' ? { work: 'STARTED' as const, seen: true } : {};
          await end(j, { version: stored.version, ...started });
          expect(entry(await list(known), j)).toBeUndefined();
        }
        world.suspended.delete(j.technicianId);
      }
    });

    test('a confirmed stop with its visit still open is listed until it is closed', async () => {
      const j = await job('ARRIVED');
      const known = [{ assignmentId: j.assignmentId, work: 'STOP_CONFIRMED' as const }];
      expect(entry(await list(known), j)).toMatchObject({
        technician_active: true,
        step: 'END_VISIT_CLOSE',
      });
      await end(j, { step: 'CLOSE', work: 'STOP_CONFIRMED' });
      expect(entry(await list(known), j)).toBeUndefined();
    });

    test('a source that cannot be read is named, never silently short', async () => {
      const j = await job('ARRIVED');
      world.suspended.add(j.technicianId);
      const noWork = await list(null);
      expect(noWork.not_read).toEqual(['WORK_STATE']);
      expect(entry(noWork, j)).toMatchObject({ work: 'NOT_KNOWN', step: 'READ_AGAIN' });
      parties.down.add('activeTechniciansAmong');
      const stopped = [{ assignmentId: j.assignmentId, work: 'STOP_CONFIRMED' as const }];
      const noStatus = await list(stopped);
      expect(noStatus.not_read).toEqual(['TECHNICIAN_STATUS']);
      expect(entry(noStatus, j)).toMatchObject({
        technician_active: null,
        step: 'END_VISIT_CLOSE',
      });
      const nothing = await world.build({ noParties: true }).app.queries.listVisitsForStaff({
        userId: STAFF,
        readWork: () => Promise.reject(new Error('down')),
      });
      expect([...nothing.not_read].sort()).toEqual(['TECHNICIAN_STATUS', 'WORK_STATE']);
      expect(nothing.visits).toEqual([]);
      world.suspended.delete(j.technicianId);
    });
  });

  describe("the homeowner's cancellation of the whole request, beside the staff ending", () => {
    const REASONS = ['NO_LONGER_NEEDED', 'FOUND_ANOTHER_PROVIDER', 'SCHEDULING_CONFLICT', 'OTHER'];
    const cancel = (j: Job, readWork: ReadWork = NO_WORK, operationId: string = randomUUID()) =>
      inTx((tx) =>
        app.commands.cancelServiceRequest(tx, {
          actor: user(j.requester),
          operationId,
          requestId: j.requestId,
          reasonCode: 'NO_LONGER_NEEDED',
          readWork,
        }),
      );
    const offered = async (
      j: Job,
      viewer: { userId?: string; mayCancel?: boolean; readWork?: ReadWork } = {},
    ) =>
      (
        await app.queries.getServiceRequest(j.requestId, {
          userId: viewer.userId ?? j.requester,
          mayCancel: viewer.mayCancel ?? true,
          readWork: viewer.readWork ?? NO_WORK,
        })
      ).allowed_actions?.cancel.reason_codes;

    test('staff end the visit between the two reads of the cancellation: it is refused, not half done, and works when it is sent again', async () => {
      const j = await job('EN_ROUTE');
      let locked = (): void => undefined;
      const held = new Promise<void>((resolve) => (locked = resolve));
      let go = (): void => undefined;
      const waiting = new Promise<void>((resolve) => (go = resolve));
      const version = await versionOf(j);
      // the visits cannot be read while this runs: the cancellation has read the request and waits here
      const ending = inTx(async (tx) => {
        await tx.query('LOCK TABLE fulfillment.appointments IN ACCESS EXCLUSIVE MODE');
        locked();
        await waiting;
        return app.commands.endVisitUnderWay(tx, {
          actor: user(STAFF),
          operationId: randomUUID(),
          requestId: j.requestId,
          expectedVersion: version,
          nextStep: 'REPLACE',
          reasonCode: 'TECHNICIAN_UNAVAILABLE',
          readWork: () => Promise.resolve([]),
        });
      });
      await held;
      const cancelling = appRejection(cancel(j));
      for (let attempt = 0; ; attempt += 1) {
        const [count] = await sql<{ n: string }>(
          "SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
        );
        if (Number(count?.n) >= 1) break;
        if (attempt > 200) throw new Error('the cancellation never waited');
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      go();
      expect((await ending).outcome).toBe('changed');
      expect((await cancelling).code).toBe('VERSION_CONFLICT');
      expect(await rowsOf(j)).toEqual(REPLACED);
      expect(await offered(j)).toEqual(REASONS);
      await cancel(j);
      expect((await rowsOf(j)).request).toBe('CANCELLED');
    });

    test('a closed request is judged before its visit: the refusal is about the request, never "contact Fixora"', async () => {
      const j = await job('ARRIVED');
      // no command leaves this today; rows of the time before the rule look like it
      await sql(
        "UPDATE fulfillment.service_requests SET state = 'CANCELLED', version = version + 1 WHERE id = $1",
        [j.requestId],
      );
      const before = await fingerprint(j.requestId);
      const refusal = await appRejection(cancel(j));
      expect(refusal.code).toBe('FULFILLMENT_INVALID_STATE_TRANSITION');
      expect(JSON.stringify(refusal.details ?? {})).not.toContain('VISIT_UNDER_WAY');
      expect(await fingerprint(j.requestId)).toBe(before);
      expect(await offered(j)).toEqual([]);
    });

    test('the read offers it to the person who made the request, with the permission, until the technician sets out', async () => {
      for (const stage of ['ASSIGNED', 'CONFIRMED'] as const) {
        const j = await job(stage);
        expect(await offered(j), stage).toEqual(REASONS);
        expect(await offered(j, { mayCancel: false }), stage).toEqual([]);
        expect(await offered(j, { userId: randomUUID() }), stage).toEqual([]);
      }
      expect(await offered(await job('EN_ROUTE'))).toEqual([]);
    });

    /** The answer for the assignment of `j` and, as a second technician has one, for another one too. */
    const says =
      (j: Job, work: VisitWork | null): ReadWork =>
      () =>
        work === null
          ? Promise.reject(new Error('service execution is down'))
          : Promise.resolve([
              { assignmentId: j.assignmentId, work },
              { assignmentId: randomUUID(), work: 'NOT_STARTED' },
            ]);
    const CASES = [
      ['STARTED', PRECONDITION, 'WORK_STARTED'],
      ['STOP_CONFIRMED', PRECONDITION, 'WORK_STARTED'],
      ['COMPLETED', PRECONDITION, 'WORK_COMPLETED'],
      ['NOT_KNOWN', UNREADABLE, undefined],
      ['SOMETHING_NEW' as VisitWork, UNREADABLE, undefined],
      [null, UNREADABLE, undefined],
    ] as const;

    test('G-FUL-002-1: the rule for every word about the work, at both reads; a refusal writes nothing', async () => {
      const ended = await job('ARRIVED');
      await end(ended, { work: 'STARTED', seen: true });
      // a second technician has the job, with and without a visit
      for (const j of [ended, await job('ASSIGNED'), await job('CONFIRMED')]) {
        const before = await fingerprint(j.requestId);
        for (const [work, code, precondition] of CASES) {
          const details = precondition && { precondition, next_step: 'CONTACT_FIXORA' };
          const expected = expect.objectContaining({
            code,
            ...(details && { details }),
          }) as unknown;
          expect(await offered(j, { readWork: says(j, work) }), String(work)).toEqual([]);
          expect(await appRejection(cancel(j, says(j, work))), String(work)).toEqual(expected);
          // committed while it is being cancelled: the second read refuses it
          let reads = 0;
          const later: ReadWork = () => says(j, (reads += 1) === 1 ? 'NOT_STARTED' : work)();
          expect(await appRejection(cancel(j, later)), String(work)).toEqual(expected);
          expect(reads).toBe(2);
          expect(await fingerprint(j.requestId), String(work)).toBe(before);
        }
      }
    });

    test('G-FUL-002-1: without started work it stays free, and the same operation sent again does not ask for the work', async () => {
      const ended = await job('EN_ROUTE');
      await end(ended, { work: 'NOT_STARTED' });
      for (const j of [ended, await job('ASSIGNED'), await job('CONFIRMED')]) {
        const readWork = says(j, 'NOT_STARTED');
        expect(await offered(j, { readWork })).toEqual(REASONS);
        const operationId = randomUUID();
        expect((await cancel(j, readWork, operationId)).outcome).toBe('changed');
        expect((await world.loadRequest(j.requestId)).state).toBe('CANCELLED');
        expect((await cancel(j, says(j, null), operationId)).outcome).toBe('unchanged');
      }
    });

    test('the work is read only for the person who may cancel, and only where nothing else refuses', async () => {
      const asked: string[] = [];
      const read = (name: string): ReadWork => {
        return () => {
          asked.push(name);
          return Promise.resolve([]);
        };
      };
      const j = await job('CONFIRMED');
      await offered(j, { userId: randomUUID(), readWork: read('another person') });
      await offered(j, { mayCancel: false, readWork: read('no permission') });
      await offered(await job('EN_ROUTE'), { readWork: read('on the way') });
      expect(asked).toEqual([]);
      await offered(j, { readWork: read('requester') });
      expect(asked).toEqual(['requester']);
    });
  });
});
