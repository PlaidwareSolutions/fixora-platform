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
import { at } from './application.test-support.js';
import { createWorld } from './part-b.test-support.js';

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

describe('an assigned job whose times have passed', () => {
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
    const home = await queries.getServiceRequest(requestId);
    return {
      listed: list.map((one) => one.reason),
      staff: (await queries.getDispatchRequest(requestId)).reason,
      homeowner: Object.hasOwn(home, 'times_passed') ? home.times_passed : 'absent',
    };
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

  test('staff take the job over: it waits for a person for that reason, once, and the homeowner is told nothing of times', async () => {
    const job = await assigned();
    setNow(DAYS_LATER);
    expect(await says(job.requestId)).toEqual(PASSED);
    const { version } = await app().queries.getDispatchRequest(job.requestId);
    await inTx((tx) =>
      app().commands.takeOverServiceRequest(tx, {
        actor: user(randomUUID()),
        operationId: randomUUID(),
        requestId: job.requestId,
        expectedVersion: version,
        reasonCode: 'SCHEDULE_AT_RISK',
      }),
    );
    expect((await world.loadRequest(job.requestId)).state).toBe('MANUAL_DISPATCH');
    expect((await expectNotPassed(job.requestId)).listed).toHaveLength(1);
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
      }),
    );
    expect((await expectNotPassed(job.requestId)).listed).toEqual([]);
  });

  test('a technician who may not do the job any more is the reason staff read, and the job is listed once', async () => {
    const { requestId, technicianId } = await assigned();
    setNow(DAYS_LATER);
    await inTx((tx) =>
      fulfillmentDecisionRepository.appendDecision(tx, {
        serviceRequestId: requestId,
        technicianId,
        decisionCode: ASSIGNED_TECHNICIAN_UNAVAILABLE,
        reasonCodes: ['TECHNICIAN_SUSPENDED'],
        evaluatedAt: DAYS_LATER,
      }),
    );
    expect(await says(requestId)).toEqual({
      listed: ['TECHNICIAN_SUSPENDED'],
      staff: 'TECHNICIAN_SUSPENDED',
      homeowner: true,
    });
  });
});
