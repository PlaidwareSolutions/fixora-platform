import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as testing from '@fixora/platform-database/testing';
import { findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import { createOutbox } from '@fixora/platform-outbox';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { fulfillmentDecisionRepository } from '../../infrastructure/repositories/fulfillment-decision-repository.js';
import { useTestDatabase } from '../../infrastructure/repositories/fulfillment.test-support.js';
import { ASSIGNED_TECHNICIAN_UNAVAILABLE } from '../../domain/value-objects/decisions.js';
import { NO_WORK, at } from './application.test-support.js';
import { type WorldOptions, createWorld } from './part-b.test-support.js';

/**
 * A technician has the job, no visit is booked and the homeowner's times are over: no visit can be set
 * any more. Staff see the job on their list and the homeowner's read says it, on PostgreSQL.
 */
const root = findRepositoryRoot(dirname(fileURLToPath(import.meta.url)));
if (root === undefined) throw new Error('no repository root');
const outbox = createOutbox({ contracts: loadEventContracts({ repositoryRoot: root }) });

const FIRST_DAY = { startsAt: at('2026-11-12T09:00:00Z'), endsAt: at('2026-11-12T17:00:00Z') };
const NEXT_DAY = { startsAt: at('2026-11-13T09:00:00Z'), endsAt: at('2026-11-13T17:00:00Z') };
const JUST_BEFORE_THE_END = at('2026-11-12T16:59:59.999Z');
const THE_END = at('2026-11-12T17:00:00.000Z');
const DAYS_LATER = at('2026-11-20T12:00:00Z');
const REASON = 'ASSIGNED_TIMES_PASSED';

describe('a job or a waiting request whose times have passed', () => {
  const { db, inTx: bare } = useTestDatabase(testing, { beforeAll, afterAll });
  const world = createWorld({ db, bare, outbox });
  const { inTx, user, setNow } = world;
  const app = () => world.build().app;

  beforeEach(async () => {
    await db().transaction((tx) =>
      tx.query("UPDATE fulfillment.service_requests SET state = 'CANCELLED'"),
    );
    world.resetClock();
  });

  const assigned = (windows = [FIRST_DAY]) =>
    world.seedAssigned(world.technician().technicianId, { windows });
  type Job = Awaited<ReturnType<typeof assigned>>;

  /** What the three reads say of a request now: the staff list, the staff read and the homeowner's read. */
  const says = async (requestId: string) => {
    const { queries } = app();
    const list = (await queries.listOpenDispatchExceptions()).filter(
      (one) => one.service_request_id === requestId,
    );
    const staff = await queries.getDispatchRequest(requestId);
    const fact = (one: { readonly times_passed?: true }) =>
      Object.hasOwn(one, 'times_passed') ? one.times_passed : 'absent';
    // the two staff reads and the homeowner's never differ about the fact
    const homeowner = fact(await queries.getServiceRequest(requestId));
    expect([fact(staff), ...list.map(fact)]).toEqual([homeowner, ...list.map(() => homeowner)]);
    return { listed: list.map((one) => one.reason), staff: staff.reason, homeowner };
  };
  const PASSED = { listed: [REASON], staff: REASON, homeowner: true };
  const expectNotPassed = async (requestId: string) => {
    const now = await says(requestId);
    expect(now.listed).not.toContain(REASON);
    expect(now.staff).not.toBe(REASON);
    expect(now.homeowner).toBe('absent');
    return now;
  };

  const schedule = async (job: Job, startsAt: Date, endsAt: Date): Promise<string> =>
    (
      await inTx((tx) =>
        app().commands.scheduleAppointment(tx, {
          actor: user(job.userId),
          operationId: randomUUID(),
          requestId: job.requestId,
          windowStartsAt: startsAt,
          windowEndsAt: endsAt,
        }),
      )
    ).data.appointment.id;
  const visitInTheMorning = (job: Job) =>
    schedule(job, at('2026-11-12T09:00:00Z'), at('2026-11-12T11:00:00Z'));
  const cancelVisit = (job: Job, appointmentId: string) =>
    inTx((tx) =>
      app().commands.cancelAppointment(tx, {
        actor: user(job.userId),
        operationId: randomUUID(),
        appointmentId,
        side: 'TECHNICIAN',
        reasonCode: 'OTHER',
      }),
    );

  test('the last time ends: until that instant nothing is said, from it on all three reads say it', async () => {
    const { requestId } = await assigned();
    expect((await expectNotPassed(requestId)).listed).toEqual([]);
    setNow(JUST_BEFORE_THE_END);
    expect((await expectNotPassed(requestId)).listed).toEqual([]);
    setNow(THE_END);
    expect(await says(requestId)).toEqual(PASSED);
    setNow(DAYS_LATER);
    expect(await says(requestId)).toEqual(PASSED);
  });

  test('of several times the last one counts, whatever their order', async () => {
    const { requestId } = await assigned([NEXT_DAY, FIRST_DAY]);
    setNow(THE_END);
    await expectNotPassed(requestId);
    setNow(NEXT_DAY.endsAt);
    expect(await says(requestId)).toEqual(PASSED);
  });

  test('a job with a visit is not one of them, also when the visit is over; once the visit is cancelled it is', async () => {
    const job = await assigned();
    const visit = await visitInTheMorning(job);
    setNow(DAYS_LATER);
    await expectNotPassed(job.requestId);
    await cancelVisit(job, visit);
    expect((await world.loadRequest(job.requestId)).state).toBe('SCHEDULED');
    expect(await says(job.requestId)).toEqual(PASSED);
  });

  test('a visit cancelled while a time is still ahead: nothing is said until that time ends', async () => {
    const job = await assigned();
    await cancelVisit(job, await visitInTheMorning(job));
    await expectNotPassed(job.requestId);
    setNow(THE_END);
    expect(await says(job.requestId)).toEqual(PASSED);
  });

  const takeOver = async (requestId: string) => {
    const { version } = await app().queries.getDispatchRequest(requestId);
    await inTx((tx) =>
      app().commands.takeOverServiceRequest(tx, {
        actor: user(randomUUID()),
        operationId: randomUUID(),
        requestId,
        expectedVersion: version,
        reasonCode: 'SCHEDULE_AT_RISK',
      }),
    );
  };
  const assignTo = (requestId: string, assigneeTechnicianId: string) =>
    inTx((tx) =>
      app().commands.assignTechnician(tx, {
        actor: user(randomUUID()),
        operationId: randomUUID(),
        requestId,
        assigneeTechnicianId,
      }),
    );
  const noLongerAllowed = (requestId: string, technicianId: string, evaluatedAt: Date) =>
    inTx((tx) =>
      fulfillmentDecisionRepository.appendDecision(tx, {
        serviceRequestId: requestId,
        technicianId,
        decisionCode: ASSIGNED_TECHNICIAN_UNAVAILABLE,
        reasonCodes: ['TECHNICIAN_SUSPENDED'],
        evaluatedAt,
      }),
    );

  test('only the assignment that holds now counts: taken over, given to somebody else and planned again, it is not one of them', async () => {
    const job = await assigned();
    await visitInTheMorning(job);
    // the takeover cancels the first visit
    await takeOver(job.requestId);
    const next = world.technician();
    await assignTo(job.requestId, next.technicianId);
    await visitInTheMorning({ ...job, userId: next.userId });
    setNow(DAYS_LATER);
    expect((await expectNotPassed(job.requestId)).listed).toEqual([]);
  });

  test('a full list: 50 older jobs of this kind hide neither a request that waits for a person nor a technician who may not do the job', async () => {
    const old: string[] = [];
    for (let i = 0; i < 50; i += 1) old.push((await assigned()).requestId);
    setNow(new Date(world.now.getTime() + 60_000));
    const waits = (await assigned()).requestId;
    await takeOver(waits);
    // its times are over too, but that is not the only reason it is listed
    const flagged = await assigned();
    await noLongerAllowed(flagged.requestId, flagged.technicianId, world.now);
    setNow(DAYS_LATER);
    const list = await app().queries.listOpenDispatchExceptions();
    expect(list).toHaveLength(50);
    const ids = list.map((one) => one.service_request_id);
    // what is left is shown oldest first: the two newest stand at the end
    expect(new Set(ids.slice(48))).toEqual(new Set([waits, flagged.requestId]));
    expect(ids.slice(0, 48).every((id) => old.includes(id))).toBe(true);
    const ages = list.map((one) => one.state_changed_at);
    expect(ages).toEqual([...ages].sort());
  });

  test('staff take the job over: it waits for a person because of the takeover, once, and everybody still reads that the times are over', async () => {
    const job = await assigned();
    setNow(DAYS_LATER);
    expect(await says(job.requestId)).toEqual(PASSED);
    await takeOver(job.requestId);
    expect((await world.loadRequest(job.requestId)).state).toBe('MANUAL_DISPATCH');
    const reason = 'STAFF_TAKEOVER';
    expect(await says(job.requestId)).toEqual({
      listed: [reason],
      staff: reason,
      homeowner: true,
    });
    // given to somebody else all the same: the fact stays, and the reason is the times again
    await assignTo(job.requestId, world.technician().technicianId);
    expect(await says(job.requestId)).toEqual(PASSED);
  });

  /** A request that waits for a person, sent there by staff. */
  const waiting = async (windows: readonly (typeof FIRST_DAY)[]): Promise<string> => {
    const { requestId } = await world.seedOffering([world.technician().technicianId], {
      windows,
      offers: false,
    });
    await inTx((tx) =>
      app().commands.escalateManualDispatch(tx, {
        actor: user(randomUUID()),
        operationId: randomUUID(),
        requestId,
        reasonCode: 'TECHNICIAN_UNRESPONSIVE',
      }),
    );
    return requestId;
  };
  const WAITS = { listed: ['TECHNICIAN_UNRESPONSIVE'], staff: 'TECHNICIAN_UNRESPONSIVE' };

  test('a request that waits for a person: until the last time ends nothing is said, from that instant on it is, beside its own reason', async () => {
    const requestId = await waiting([FIRST_DAY]);
    for (const [now, homeowner] of [
      [world.now, 'absent'],
      [JUST_BEFORE_THE_END, 'absent'],
      [THE_END, true],
      [DAYS_LATER, true],
    ] as const) {
      setNow(now);
      expect(await says(requestId), now.toISOString()).toEqual({ ...WAITS, homeowner });
    }
  });

  test('the list asks only for jobs by their times: a request that waits for a person is no part of that read', async () => {
    const waits = [await waiting([FIRST_DAY]), await waiting([FIRST_DAY])];
    const job = await assigned();
    setNow(DAYS_LATER);
    // the rows of the one statement of the list that goes by the times
    const byTimes: unknown[] = [];
    const database: NonNullable<WorldOptions['database']> = {
      transaction: (work) =>
        db().transaction((tx) =>
          work({
            ...tx,
            query: async (sql: string, values?: readonly unknown[]) => {
              const result = await tx.query(sql, values as never);
              if (/request_availability_windows[^]*LIMIT/.test(sql))
                byTimes.push(...result.rows.map((row) => row.id));
              return result;
            },
          } as typeof tx),
        ),
    };
    const list = await world.build({ database }).app.queries.listOpenDispatchExceptions();
    expect(new Set(list.map((one) => one.service_request_id))).toEqual(
      new Set([...waits, job.requestId]),
    );
    expect(byTimes).toEqual([job.requestId]);
  });

  test('a request that waits for a person: one of several times still ahead is enough to say nothing', async () => {
    const requestId = await waiting([NEXT_DAY, FIRST_DAY]);
    setNow(THE_END);
    expect(await says(requestId)).toEqual({ ...WAITS, homeowner: 'absent' });
    setNow(new Date(NEXT_DAY.endsAt.getTime() - 1));
    expect(await says(requestId)).toEqual({ ...WAITS, homeowner: 'absent' });
    setNow(NEXT_DAY.endsAt);
    expect(await says(requestId)).toEqual({ ...WAITS, homeowner: true });
  });

  test('a request that waits for a person without any time on record is not called over', async () => {
    const requestId = await waiting([]);
    setNow(DAYS_LATER);
    expect(await says(requestId)).toEqual({ ...WAITS, homeowner: 'absent' });
  });

  test('a request the automation still has is not called over: it hands it to a person itself', async () => {
    const { requestId } = await world.seedOffering([world.technician().technicianId], {
      windows: [FIRST_DAY],
      offers: false,
    });
    setNow(DAYS_LATER);
    await expectNotPassed(requestId);
  });

  test('the homeowner cancels: it leaves the list', async () => {
    const job = await assigned();
    setNow(DAYS_LATER);
    await inTx((tx) =>
      app().commands.cancelServiceRequest(tx, {
        actor: user(job.requester),
        operationId: randomUUID(),
        requestId: job.requestId,
        reasonCode: 'OTHER',
        readWork: NO_WORK,
      }),
    );
    expect((await expectNotPassed(job.requestId)).listed).toEqual([]);
  });

  test('a technician who may not do the job any more is the reason staff read, and the job is listed once', async () => {
    const { requestId, technicianId } = await assigned();
    setNow(DAYS_LATER);
    await noLongerAllowed(requestId, technicianId, DAYS_LATER);
    expect(await says(requestId)).toEqual({
      listed: ['TECHNICIAN_SUSPENDED'],
      staff: 'TECHNICIAN_SUSPENDED',
      homeowner: true,
    });
  });
});
