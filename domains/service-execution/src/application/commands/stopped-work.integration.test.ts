import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { EventEnvelope } from '@fixora/event-types';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import * as testing from '@fixora/platform-database/testing';
import {
  SYSTEM_ACTORS,
  findRepositoryRoot,
  loadEventContracts,
  systemActorId,
} from '@fixora/platform-events';
import { consumeOnce } from '@fixora/platform-idempotency';
import { runWithContext } from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import type { ServiceApplication } from '../../contracts/application.js';
import { useTestDatabase } from '../../infrastructure/repositories/service.test-support.js';
import {
  type World,
  composeFor,
  endAssignment,
  newWorld,
  seedAssignment,
  workerFor,
} from './application.test-support.js';
import { type Stage, type Staged, codeOf, inTxOf, stagesOf } from './proving.test-support.js';
import { VISIT_CANCELLED_CONSUMER, WORK_STARTED_CONSUMER } from './stopped-work-commands.js';

/**
 * G-FUL-002-1 step 3 (D-6 to D-8) on real PostgreSQL with the real outbox: started work whose
 * assignment has ended is announced once for each work order, by whichever of the two events comes
 * last; a Fulfillment that cannot answer is retried; finished work and work that never started are
 * announced never. No work order moves.
 */
const root = findRepositoryRoot(dirname(fileURLToPath(import.meta.url)));
if (root === undefined) throw new Error('no repository root');
const outbox = createOutbox({ contracts: loadEventContracts({ repositoryRoot: root }) });
const NOTICE = 'fixora.service_execution.work_stopped_unfinished';
const BOTH = [WORK_STARTED_CONSUMER, VISIT_CANCELLED_CONSUMER] as const;
type Name = (typeof BOTH)[number];

describe('G-FUL-002-1 step 3: work that stopped before it was completed', () => {
  const { db } = useTestDatabase(testing, { beforeAll, afterAll });
  const inTx = inTxOf(db);
  let world: World;
  let app: ServiceApplication;
  beforeEach(() => {
    world = newWorld(createMemoryObjectStore({ ttlSeconds: 900 }));
    app = composeFor(db(), world, { outbox });
  });
  const STAFF = randomUUID();
  const { stage } = stagesOf({ app: () => app, world: () => world, inTx, staffUserId: STAFF });
  const at = (target: Stage) =>
    stage(seedAssignment(world, { appointmentState: 'ARRIVED' }), target);

  /** The event each consumer receives; only the request id is read from it. */
  const eventFor = (name: Name, job: Staged): EventEnvelope => {
    const now = new Date().toISOString();
    const started = name === WORK_STARTED_CONSUMER;
    const type = started
      ? 'fixora.service_execution.work_started'
      : 'fixora.marketplace_fulfillment.appointment_cancelled';
    const base = {
      service_request_id: job.party.requestId,
      technician_id: job.party.technicianId,
    };
    return {
      event_id: randomUUID(),
      event_type: type,
      event_version: 1,
      aggregate_type: 'Fixture',
      aggregate_id: randomUUID(),
      occurred_at: now,
      recorded_at: now,
      actor_type: 'user',
      actor_id: randomUUID(),
      market_id: null,
      correlation_id: randomUUID(),
      causation_id: null,
      payload: started
        ? { ...base, work_order_id: job.workOrderId, started_at: now }
        : { ...base, appointment_id: randomUUID(), cancelled_at: now },
      metadata: {
        producer: started ? 'service-execution' : 'marketplace-fulfillment',
        schema: `${type}.v1`,
      },
    };
  };
  const consumer = (name: Name) => {
    const found = workerFor(world, outbox).consumers.find((c) => c.name === name);
    if (found === undefined) throw new Error(`no consumer ${name}`);
    return found;
  };
  const deliver = (name: Name, event: EventEnvelope) =>
    runWithContext({ correlation_id: event.correlation_id }, () =>
      db().transaction((tx) =>
        consumeOnce(tx, { consumer: name, event }, (inner) => consumer(name).handle(inner, event)),
      ),
    );
  /** The handler alone, as a delivery whose marker is long gone would reach it. */
  const withoutMarker = (name: Name, event: EventEnvelope) =>
    runWithContext({ correlation_id: event.correlation_id }, () =>
      db().transaction((tx) => consumer(name).handle(tx, event)),
    );
  const noticesOf = async (job: Staged) =>
    (await readOutboxEvents(db(), { aggregateId: job.workOrderId })).filter(
      (event) => event.event_type === NOTICE,
    );
  const auditOf = async (job: Staged) =>
    (
      await Promise.all(
        BOTH.map((name) => readAuditEvents(db(), { actorId: systemActorId(name, SYSTEM_ACTORS) })),
      )
    )
      .flat()
      .filter((row) => row.resource_id === job.workOrderId);
  const stored = async (job: Staged) =>
    (
      await db().transaction((tx) =>
        tx.query('SELECT state, version, work_start FROM service.work_orders WHERE id = $1', [
          job.workOrderId,
        ]),
      )
    ).rows[0];

  test.each(BOTH)(
    '%s: one notice with its audit row; the work order does not move; again, by the other one and without the marker: nothing more',
    async (name) => {
      const job = await at('IN_PROGRESS');
      const endedAt = new Date();
      endAssignment(world, job.party.assignmentId, endedAt);
      const before = await stored(job);
      const event = eventFor(name, job);
      expect(await deliver(name, event)).toEqual({ outcome: 'applied', result: 'applied' });
      const notices = await noticesOf(job);
      expect(notices).toHaveLength(1);
      expect(notices[0]).toMatchObject({
        aggregate_type: 'WorkOrder',
        actor_type: 'system',
        actor_id: systemActorId(name, SYSTEM_ACTORS),
        payload_json: {
          work_order_id: job.workOrderId,
          service_request_id: job.party.requestId,
          assignment_ended_at: endedAt.toISOString(),
        },
      });
      expect(await auditOf(job)).toMatchObject([
        {
          action: 'work-order.stopped-unfinished',
          after_summary: { state: 'IN_PROGRESS', assignment_end_reason: 'STAFF_TAKEOVER' },
        },
      ]);
      expect(await stored(job)).toEqual(before);

      expect((await deliver(name, event)).outcome).toBe('duplicate');
      expect(await withoutMarker(name, event)).toBe('skipped');
      for (const other of BOTH) {
        expect(await deliver(other, eventFor(other, job))).toMatchObject({ result: 'skipped' });
      }
      expect(await noticesOf(job)).toHaveLength(1);
      expect(await auditOf(job)).toHaveLength(1);
    },
  );

  test('both events at the same moment: one notice', async () => {
    for (let round = 0; round < 5; round += 1) {
      const job = await at('IN_PROGRESS');
      endAssignment(world, job.party.assignmentId);
      const events = BOTH.map((name) => [name, eventFor(name, job)] as const);
      const results = await Promise.allSettled(events.map(([name, event]) => deliver(name, event)));
      expect(results.some((r) => r.status === 'fulfilled')).toBe(true);
      // a delivery that failed on the other one's key is sent again by the queue
      for (const [name, event] of events) await deliver(name, event);
      expect(await noticesOf(job)).toHaveLength(1);
      expect(await auditOf(job)).toHaveLength(1);
    }
  });

  test('a start without an ending, and an ending without a start: nothing; the second fact then announces it', async () => {
    const job = await at('IN_PROGRESS');
    expect(
      await deliver(WORK_STARTED_CONSUMER, eventFor(WORK_STARTED_CONSUMER, job)),
    ).toMatchObject({ result: 'skipped' });
    expect(await noticesOf(job)).toEqual([]);
    endAssignment(world, job.party.assignmentId);
    await deliver(VISIT_CANCELLED_CONSUMER, eventFor(VISIT_CANCELLED_CONSUMER, job));
    expect(await noticesOf(job)).toHaveLength(1);

    const waiting = await at('ARRIVED');
    endAssignment(world, waiting.party.assignmentId);
    for (const name of BOTH) await deliver(name, eventFor(name, waiting));
    expect(await noticesOf(waiting)).toEqual([]);
  });

  test('every state after the start is announced; completed work is not', async () => {
    for (const target of ['SCOPE_CHANGE_PENDING', 'CUSTOMER_REJECTED', 'COMPLETED'] as const) {
      const job = await at(target);
      endAssignment(world, job.party.assignmentId);
      await deliver(VISIT_CANCELLED_CONSUMER, eventFor(VISIT_CANCELLED_CONSUMER, job));
      expect(await noticesOf(job), target).toHaveLength(target === 'COMPLETED' ? 0 : 1);
    }
  });

  test('a work order that staff closed before the event came is still announced: the fact outlives the cancellation', async () => {
    const job = await at('IN_PROGRESS');
    endAssignment(world, job.party.assignmentId);
    await db().transaction((tx) =>
      tx.query("UPDATE service.work_orders SET state = 'CANCELLED' WHERE id = $1", [
        job.workOrderId,
      ]),
    );
    expect(await stored(job)).toMatchObject({ state: 'CANCELLED', work_start: 'STARTED' });
    await deliver(VISIT_CANCELLED_CONSUMER, eventFor(VISIT_CANCELLED_CONSUMER, job));
    expect(await noticesOf(job)).toHaveLength(1);
  });

  test('a Fulfillment that cannot answer, or does not know the assignment, is retried and never read as "the job goes on"', async () => {
    const job = await at('IN_PROGRESS');
    endAssignment(world, job.party.assignmentId);
    const event = eventFor(VISIT_CANCELLED_CONSUMER, job);
    world.failFulfillment = true;
    expect(await codeOf(deliver(VISIT_CANCELLED_CONSUMER, event))).toBe('SERVICE_PORT_UNAVAILABLE');
    world.failFulfillment = false;
    const known = world.assignments.get(job.party.assignmentId);
    world.assignments.delete(job.party.assignmentId);
    expect(await codeOf(deliver(VISIT_CANCELLED_CONSUMER, event))).toBe(
      'SERVICE_ASSIGNMENT_NOT_FOUND',
    );
    expect(await noticesOf(job)).toEqual([]);
    if (known !== undefined) world.assignments.set(job.party.assignmentId, known);
    expect(await deliver(VISIT_CANCELLED_CONSUMER, event)).toMatchObject({ result: 'applied' });
    expect(await noticesOf(job)).toHaveLength(1);
  });

  test('a replacement that starts later does not announce the first job again, and is not announced itself', async () => {
    const first = await at('IN_PROGRESS');
    endAssignment(world, first.party.assignmentId);
    await deliver(VISIT_CANCELLED_CONSUMER, eventFor(VISIT_CANCELLED_CONSUMER, first));
    await db().transaction((tx) =>
      tx.query("UPDATE service.work_orders SET state = 'CANCELLED' WHERE id = $1", [
        first.workOrderId,
      ]),
    );
    const second = await stage(
      seedAssignment(world, { requestId: first.party.requestId, appointmentState: 'ARRIVED' }),
      'IN_PROGRESS',
    );
    await deliver(WORK_STARTED_CONSUMER, eventFor(WORK_STARTED_CONSUMER, second));
    expect(await noticesOf(first)).toHaveLength(1);
    expect(await noticesOf(second)).toEqual([]);
  });
});
