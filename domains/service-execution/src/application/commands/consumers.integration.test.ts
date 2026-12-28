import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { EventEnvelope } from '@fixora/event-types';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import {
  SYSTEM_ACTORS,
  findRepositoryRoot,
  loadEventContracts,
  systemActorId,
} from '@fixora/platform-events';
import { type EventConsumer, consumeOnce } from '@fixora/platform-idempotency';
import { runWithContext } from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  NEEDS_PERSON_ACTIONS,
  SERVICE_CONSUMER_NAMES,
  TECHNICIAN_ARRIVED_CONSUMER,
  TECHNICIAN_ASSIGNED_CONSUMER,
  type ServiceApplication,
} from '../../contracts/application.js';
import { useTestDatabase } from '../../infrastructure/repositories/service.test-support.js';
import { workOrderRepository } from '../../infrastructure/repositories/work-order-repository.js';
import {
  type Party,
  type World,
  barrier,
  composeFor,
  endAssignment,
  newWorld,
  op,
  seedAssignment,
  user,
  workerFor,
  TEST_PRICE,
} from './application.test-support.js';

/**
 * FIX-SVC-004 acceptance criterion 2 and decisions D-7 and D-8 on real PostgreSQL (plan section 6):
 * the two consumers through `consumeOnce`, each under its registered consumer actor; a duplicate
 * delivery, a concurrent one and one whose marker is gone change nothing; a decided refusal is
 * acknowledged and recorded for a person once; a Fulfillment that cannot answer is retried (the
 * delivery fails), never read as a pass.
 */
const root = findRepositoryRoot(dirname(fileURLToPath(import.meta.url)));
if (root === undefined) throw new Error('no repository root');
const outbox = createOutbox({ contracts: loadEventContracts({ repositoryRoot: root }) });

function envelope(eventType: string, payload: Record<string, unknown>): EventEnvelope {
  return {
    event_id: randomUUID(),
    event_type: eventType,
    event_version: 1,
    aggregate_type: 'Fixture',
    aggregate_id: randomUUID(),
    occurred_at: '2026-11-24T12:00:00.000Z',
    recorded_at: '2026-11-24T12:00:00.100Z',
    actor_type: 'user',
    actor_id: randomUUID(),
    market_id: null,
    correlation_id: randomUUID(),
    causation_id: null,
    payload,
    metadata: { producer: 'marketplace-fulfillment', schema: `${eventType}.v1` },
  };
}
const assigned = (party: Party) =>
  envelope('fixora.marketplace_fulfillment.technician_assigned', {
    assignment_id: party.assignmentId,
    service_request_id: party.requestId,
    technician_id: party.technicianId,
    job_offer_id: null,
    assignment_source: 'MANUAL_DISPATCH',
    assigned_at: '2026-11-24T12:00:00.000Z',
  });
const arrived = (party: Party, appointmentId = randomUUID()) =>
  envelope('fixora.marketplace_fulfillment.technician_arrived', {
    appointment_id: appointmentId,
    service_request_id: party.requestId,
    technician_id: party.technicianId,
    arrived_at: '2026-11-24T12:00:00.000Z',
  });

describe('FIX-SVC-004: the Service Execution consumers', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const db = handle.db;
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      handle.inTx(work),
    );
  let world: World;
  let app: ServiceApplication;
  const fresh = () => {
    world = newWorld(createMemoryObjectStore({ ttlSeconds: 900 }));
    app = composeFor(db(), world, { outbox });
  };
  const byName = (name: string): EventConsumer => {
    const found = workerFor(world, outbox).consumers.find((c) => c.name === name);
    if (found === undefined) throw new Error(`no consumer ${name}`);
    return found;
  };
  const deliver = (consumer: EventConsumer, event: EventEnvelope) =>
    runWithContext({ correlation_id: event.correlation_id }, () =>
      db().transaction((tx) =>
        consumeOnce(tx, { consumer: consumer.name, event }, (inner) =>
          consumer.handle(inner, event),
        ),
      ),
    );
  /** The handler alone, as a delivery whose marker is long gone would reach it. */
  const redeliverWithoutMarker = (consumer: EventConsumer, event: EventEnvelope) =>
    runWithContext({ correlation_id: event.correlation_id }, () =>
      db().transaction((tx) => consumer.handle(tx, event)),
    );
  const workOrdersOf = (requestId: string) =>
    inTx((tx) => workOrderRepository.listWorkOrdersForServiceRequest(tx, requestId));
  const actorOf = (key: string) => systemActorId(key, SYSTEM_ACTORS);
  const auditRows = async (actorKey: string, action: string, resourceId: string) =>
    (await readAuditEvents(db(), { actorId: actorOf(actorKey) })).filter(
      (row) => row.action === action && row.resource_id === resourceId,
    );
  const asTech = (party: Party, workOrderId: string, extra: Record<string, unknown> = {}) =>
    ({ actor: user(party.technicianUserId), operationId: op(), workOrderId, ...extra }) as never;
  /** FIX-SVC-007 D-2: the needs-person records of an assignment (the rows staff read). */
  const needsPersonOf = async (assignmentId: string) =>
    (
      await db().transaction((tx) =>
        tx.query(
          'SELECT kind, error_code, assignment_id, work_order_id, source_event_id FROM service.needs_person_records WHERE assignment_id = $1',
          [assignmentId],
        ),
      )
    ).rows;

  test('the consumers are declared for version 1, each under a registered consumer actor of the same name; nothing consumes PAYMENT_AUTHORIZED or CLAIM_OPENED (D-9)', () => {
    fresh();
    const consumers = workerFor(world, outbox).consumers;
    expect(consumers.map((c) => [c.name, c.eventType, c.versions])).toEqual([
      [TECHNICIAN_ASSIGNED_CONSUMER, 'fixora.marketplace_fulfillment.technician_assigned', [1]],
      [TECHNICIAN_ARRIVED_CONSUMER, 'fixora.marketplace_fulfillment.technician_arrived', [1]],
      // G-SVC-DEL-1: the held report (erasure-held-report.integration.test.ts)
      [
        'service-execution.erasure-held-report',
        'fixora.customer_identity.account_erasure_requested',
        [1],
      ],
      // G-FUL-002-1 step 3
      ['service-execution.work-started', 'fixora.service_execution.work_started', [1]],
      [
        'service-execution.visit-cancelled',
        'fixora.marketplace_fulfillment.appointment_cancelled',
        [1],
      ],
    ]);
    expect(consumers.map((c) => c.name)).toEqual([...SERVICE_CONSUMER_NAMES]);
    for (const name of SERVICE_CONSUMER_NAMES) {
      expect(SYSTEM_ACTORS.entries.find((e) => e.key === name)?.kind, name).toBe('consumer');
    }
    expect(
      consumers.some(
        (c) => c.eventType.endsWith('payment_authorized') || c.eventType.endsWith('claim_opened'),
      ),
    ).toBe(false);
  });

  describe('TECHNICIAN_ASSIGNED -> CreateWorkOrder (D-6, D-7)', () => {
    test('creates the work order of the assignment under the consumer actor and publishes WORK_ORDER_CREATED', async () => {
      fresh();
      const party = seedAssignment(world);
      const result = await deliver(byName(TECHNICIAN_ASSIGNED_CONSUMER), assigned(party));
      expect(result).toEqual({ outcome: 'applied', result: 'applied' });
      const [workOrder] = await workOrdersOf(party.requestId);
      expect(workOrder).toMatchObject({
        assignmentId: party.assignmentId,
        technicianId: party.technicianId,
        state: 'CREATED',
      });
      const events = await readOutboxEvents(db(), { aggregateId: workOrder?.id ?? '' });
      expect(events.map((e) => [e.event_type, e.actor_type, e.actor_id])).toEqual([
        [
          'fixora.service_execution.work_order_created',
          'system',
          actorOf(TECHNICIAN_ASSIGNED_CONSUMER),
        ],
      ]);
      expect(
        await auditRows(TECHNICIAN_ASSIGNED_CONSUMER, 'work-order.create', workOrder?.id ?? ''),
      ).toHaveLength(1);
    });

    test('a duplicate delivery, a concurrent one and one whose marker is gone change nothing', async () => {
      fresh();
      const party = seedAssignment(world);
      const consumer = byName(TECHNICIAN_ASSIGNED_CONSUMER);
      const event = assigned(party);
      const results = await Promise.allSettled([
        deliver(consumer, event),
        deliver(consumer, event),
      ]);
      // one applies; the racer is a duplicate marker or loses on UNIQUE (assignment_id) and is retried
      expect(results.some((r) => r.status === 'fulfilled' && r.value.outcome === 'applied')).toBe(
        true,
      );
      expect((await deliver(consumer, event)).outcome).toBe('duplicate');
      // the marker gone: the work order of the assignment is returned unchanged
      expect(await redeliverWithoutMarker(consumer, event)).toBe('skipped');
      // and a second event for the same assignment (a redispatch) changes nothing either
      expect(await deliver(consumer, assigned(party))).toEqual({
        outcome: 'applied',
        result: 'skipped',
      });
      const orders = await workOrdersOf(party.requestId);
      expect(orders).toHaveLength(1);
      expect(orders[0]?.version).toBe(1);
      const events = await readOutboxEvents(db(), { aggregateId: orders[0]?.id ?? '' });
      expect(events).toHaveLength(1);
    });

    test('G-COM-004-1 step 1: a reassignment after a takeover supersedes the old work order and announces its cancellation once, under the consumer actor', async () => {
      fresh();
      const first = seedAssignment(world);
      const consumer = byName(TECHNICIAN_ASSIGNED_CONSUMER);
      await deliver(consumer, assigned(first));
      const [old] = await workOrdersOf(first.requestId);
      if (old === undefined) throw new Error('seed');
      endAssignment(world, first.assignmentId, new Date(Date.now() - 60_000), 'STAFF_TAKEOVER');
      const second = seedAssignment(world, { requestId: first.requestId });
      const event = assigned(second);
      expect(await deliver(consumer, event)).toEqual({ outcome: 'applied', result: 'applied' });
      const orders = await workOrdersOf(first.requestId);
      expect(orders.map((w) => [w.assignmentId, w.state])).toEqual([
        [first.assignmentId, 'CANCELLED'],
        [second.assignmentId, 'CREATED'],
      ]);
      // a duplicate, a delivery whose marker is gone, and a second event for the assignment
      expect((await deliver(consumer, event)).outcome).toBe('duplicate');
      expect(await redeliverWithoutMarker(consumer, event)).toBe('skipped');
      expect(await deliver(consumer, assigned(second))).toEqual({
        outcome: 'applied',
        result: 'skipped',
      });
      const cancelled = (
        await Promise.all(orders.map((w) => readOutboxEvents(db(), { aggregateId: w.id })))
      )
        .flat()
        .filter((e) => e.event_type === 'fixora.service_execution.work_order_cancelled');
      expect(cancelled).toHaveLength(1);
      expect(cancelled[0]).toMatchObject({
        aggregate_id: old.id,
        actor_type: 'system',
        actor_id: actorOf(TECHNICIAN_ASSIGNED_CONSUMER),
      });
      expect(cancelled[0]?.payload_json).toEqual({
        work_order_id: old.id,
        service_request_id: first.requestId,
        state: 'CANCELLED',
        cause: 'SUPERSEDED',
        cancelled_at: orders[0]?.stateChangedAt.toISOString(),
      });
    });

    test('an open work order already in progress: acknowledged, recorded for a person once, and no supersession committed', async () => {
      fresh();
      const first = seedAssignment(world, { appointmentState: 'ARRIVED' });
      await deliver(byName(TECHNICIAN_ASSIGNED_CONSUMER), assigned(first));
      const [old] = await workOrdersOf(first.requestId);
      if (old === undefined) throw new Error('seed');
      await inTx((tx) => app.commands.acceptWorkOrder(tx, asTech(first, old.id)));
      await inTx((tx) =>
        app.commands.confirmScope(
          tx,
          asTech(first, old.id, { workDescription: 'Fix it.', price: TEST_PRICE }),
        ),
      );
      await inTx((tx) => app.commands.startWork(tx, asTech(first, old.id)));
      // a takeover ended the first assignment while work was in progress: the new assignment's work
      // order is refused before any write (D-7), and the case reaches a person (OD-W5-02)
      endAssignment(world, first.assignmentId, new Date(Date.now() - 60_000));
      const second = seedAssignment(world, { requestId: first.requestId });
      const event = assigned(second);
      const consumer = byName(TECHNICIAN_ASSIGNED_CONSUMER);
      expect(await deliver(consumer, event)).toEqual({ outcome: 'applied', result: 'skipped' });
      const orders = await workOrdersOf(first.requestId);
      expect(orders.map((w) => w.state)).toEqual(['IN_PROGRESS']);
      const recorded = await auditRows(
        TECHNICIAN_ASSIGNED_CONSUMER,
        NEEDS_PERSON_ACTIONS.creation,
        second.assignmentId,
      );
      expect(recorded).toHaveLength(1);
      expect(recorded[0]).toMatchObject({
        actor_type: 'system',
        resource_type: 'assignment',
        reason: 'SERVICE_OPEN_WORK_ORDER_EXISTS',
      });
      // FIX-SVC-007 D-2: one record beside the audit row, naming the event and no work order
      expect(await needsPersonOf(second.assignmentId)).toEqual([
        {
          kind: 'CREATION_NEEDS_PERSON',
          error_code: 'SERVICE_OPEN_WORK_ORDER_EXISTS',
          assignment_id: second.assignmentId,
          work_order_id: null,
          source_event_id: event.event_id,
        },
      ]);
      // a redelivery is a duplicate: never looped on, never a second record
      expect((await deliver(consumer, event)).outcome).toBe('duplicate');
      expect(
        await auditRows(
          TECHNICIAN_ASSIGNED_CONSUMER,
          NEEDS_PERSON_ACTIONS.creation,
          second.assignmentId,
        ),
      ).toHaveLength(1);
      // review item 1: and with the platform marker gone, the operation key holds: still one record
      expect(await redeliverWithoutMarker(consumer, event)).toBe('skipped');
      expect(
        await auditRows(
          TECHNICIAN_ASSIGNED_CONSUMER,
          NEEDS_PERSON_ACTIONS.creation,
          second.assignmentId,
        ),
      ).toHaveLength(1);
      expect(await needsPersonOf(second.assignmentId)).toHaveLength(1);
    });

    test('review item 2: two assignments of one request race; the loser is retried (its transaction is aborted), never acknowledged in it, then recorded once', async () => {
      for (let round = 0; round < 5; round += 1) {
        fresh();
        const a = seedAssignment(world);
        const b = seedAssignment(world, { requestId: a.requestId });
        const consumer = byName(TECHNICIAN_ASSIGNED_CONSUMER);
        const eventA = assigned(a);
        const eventB = assigned(b);
        // both reach the insert before either sends it: both passed the pure check, one loses on the
        // index. Held at the read of Fulfillment instead, a slow racer could still find the other's
        // committed work order and be acknowledged as skipped, which is right but is not this case
        const bothAtInsert = barrier(2);
        const racer: EventConsumer = {
          ...consumer,
          handle: (tx, event) =>
            consumer.handle(
              {
                ...tx,
                query: (async (sql: string, params?: readonly unknown[]) => {
                  if (sql.includes('INSERT INTO service.work_orders ')) await bothAtInsert();
                  return tx.query(sql, params as never);
                }) as never,
              },
              event,
            ),
        };
        const results = await Promise.allSettled([deliver(racer, eventA), deliver(racer, eventB)]);
        const won = results.filter((r) => r.status === 'fulfilled');
        const lost = results.filter((r) => r.status === 'rejected');
        expect(
          won.map((r) => r.value),
          `round ${String(round)}`,
        ).toEqual([{ outcome: 'applied', result: 'applied' }]);
        // the loser is the translated constraint refusal, never a 25P02 from writing in an aborted
        // transaction
        expect(lost).toHaveLength(1);
        expect(lost[0]?.reason).toMatchObject({ code: 'SERVICE_OPEN_WORK_ORDER_EXISTS' });
        expect((lost[0]?.reason as { cause?: unknown }).cause).toBeDefined();
        const loser =
          results[0].status === 'rejected'
            ? { party: a, event: eventA }
            : { party: b, event: eventB };
        // the retry: now a pure refusal, acknowledged and recorded once
        expect(await deliver(consumer, loser.event)).toEqual({
          outcome: 'applied',
          result: 'skipped',
        });
        expect(
          await auditRows(
            TECHNICIAN_ASSIGNED_CONSUMER,
            NEEDS_PERSON_ACTIONS.creation,
            loser.party.assignmentId,
          ),
        ).toHaveLength(1);
        expect(await workOrdersOf(a.requestId)).toHaveLength(1);
      }
    });

    test('D-6: CreateWorkOrder admits the user or exactly this consumer actor, never another system actor', async () => {
      fresh();
      const party = seedAssignment(world);
      for (const key of [TECHNICIAN_ARRIVED_CONSUMER, 'retention-expiry']) {
        await expect(
          inTx((tx) =>
            app.commands.createWorkOrder(tx, {
              actor: { type: 'system', id: actorOf(key) },
              operationId: op(),
              assignmentId: party.assignmentId,
            }),
          ),
        ).rejects.toThrow(TypeError);
      }
      expect(await workOrdersOf(party.requestId)).toEqual([]);
    });

    test('an assignment Fulfillment already ended, or a closed request: nothing to do, nothing recorded', async () => {
      fresh();
      const ended = seedAssignment(world);
      endAssignment(world, ended.assignmentId, new Date(), 'REQUEST_CANCELLED');
      const consumer = byName(TECHNICIAN_ASSIGNED_CONSUMER);
      expect(await deliver(consumer, assigned(ended))).toEqual({
        outcome: 'applied',
        result: 'skipped',
      });
      expect(await workOrdersOf(ended.requestId)).toEqual([]);
      expect(
        await auditRows(
          TECHNICIAN_ASSIGNED_CONSUMER,
          NEEDS_PERSON_ACTIONS.creation,
          ended.assignmentId,
        ),
      ).toEqual([]);
      expect(await needsPersonOf(ended.assignmentId)).toEqual([]);
      const closed = seedAssignment(world);
      const fact = world.assignments.get(closed.assignmentId);
      if (fact === undefined) throw new Error('seed');
      world.assignments.set(closed.assignmentId, { ...fact, serviceRequestState: 'CANCELLED' });
      expect(await deliver(consumer, assigned(closed))).toEqual({
        outcome: 'applied',
        result: 'skipped',
      });
      expect(await workOrdersOf(closed.requestId)).toEqual([]);
      expect(await needsPersonOf(closed.assignmentId)).toEqual([]);
    });

    test('an unknown assignment is recorded for a person; Fulfillment down is retried, never acknowledged', async () => {
      fresh();
      const ghost = seedAssignment(world);
      world.assignments.delete(ghost.assignmentId);
      const consumer = byName(TECHNICIAN_ASSIGNED_CONSUMER);
      expect(await deliver(consumer, assigned(ghost))).toEqual({
        outcome: 'applied',
        result: 'skipped',
      });
      expect(
        await auditRows(
          TECHNICIAN_ASSIGNED_CONSUMER,
          NEEDS_PERSON_ACTIONS.creation,
          ghost.assignmentId,
        ),
      ).toHaveLength(1);
      // FIX-SVC-007 D-2: and one record with the code a person acts on
      expect(await needsPersonOf(ghost.assignmentId)).toMatchObject([
        { kind: 'CREATION_NEEDS_PERSON', error_code: 'SERVICE_ASSIGNMENT_NOT_FOUND' },
      ]);
      const down = seedAssignment(world);
      world.failFulfillment = true;
      const event = assigned(down);
      await expect(deliver(consumer, event)).rejects.toMatchObject({
        code: 'SERVICE_PORT_UNAVAILABLE',
      });
      world.failFulfillment = false;
      // the failed delivery left no marker: the retry applies
      expect(await deliver(consumer, event)).toEqual({ outcome: 'applied', result: 'applied' });
      expect(await workOrdersOf(down.requestId)).toHaveLength(1);
    });
  });

  describe('TECHNICIAN_ARRIVED -> the visit moves still due (D-8)', () => {
    async function confirmed(appointmentState: string): Promise<{ party: Party; id: string }> {
      const party = seedAssignment(world, { appointmentState: 'UNSCHEDULED' });
      await deliver(byName(TECHNICIAN_ASSIGNED_CONSUMER), assigned(party));
      const [workOrder] = await workOrdersOf(party.requestId);
      if (workOrder === undefined) throw new Error('seed');
      await inTx((tx) => app.commands.acceptWorkOrder(tx, asTech(party, workOrder.id)));
      await inTx((tx) =>
        app.commands.confirmScope(
          tx,
          asTech(party, workOrder.id, { workDescription: 'Fix it.', price: TEST_PRICE }),
        ),
      );
      const fact = world.assignments.get(party.assignmentId);
      if (fact?.liveAppointment === null || fact === undefined) throw new Error('seed');
      world.assignments.set(party.assignmentId, {
        ...fact,
        liveAppointment: { ...fact.liveAppointment, state: appointmentState },
      });
      return { party, id: workOrder.id };
    }
    const stateOf = async (id: string) =>
      (await inTx((tx) => workOrderRepository.loadWorkOrder(tx, id)))?.state;

    test('a work order at SCOPE_CONFIRMED moves through SCHEDULED and EN_ROUTE to ARRIVED, one move at a time, under the consumer actor', async () => {
      fresh();
      const { party, id } = await confirmed('ARRIVED');
      expect(await stateOf(id)).toBe('SCOPE_CONFIRMED');
      const consumer = byName(TECHNICIAN_ARRIVED_CONSUMER);
      const event = arrived(party);
      expect(await deliver(consumer, event)).toEqual({ outcome: 'applied', result: 'applied' });
      const after = await inTx((tx) => workOrderRepository.loadWorkOrder(tx, id));
      expect(after?.state).toBe('ARRIVED');
      // the three visit moves publish nothing (Fulfillment's facts): the work order's events are unchanged
      const names = (await readOutboxEvents(db(), { aggregateId: id })).map((e) =>
        e.event_type.replace('fixora.service_execution.', ''),
      );
      expect(names.sort()).toEqual([
        'scope_confirmed',
        'work_order_accepted',
        'work_order_created',
      ]);
      // duplicate, and the marker gone: nothing moves again
      expect((await deliver(consumer, event)).outcome).toBe('duplicate');
      expect(await redeliverWithoutMarker(consumer, event)).toBe('skipped');
      expect((await inTx((tx) => workOrderRepository.loadWorkOrder(tx, id)))?.version).toBe(
        after?.version,
      );
      // and the technician can start work
      await inTx((tx) => app.commands.startWork(tx, asTech(party, id)));
      expect(await stateOf(id)).toBe('IN_PROGRESS');
    });

    test('a work order behind the visit (not yet confirmed) does not move: ConfirmScope catches it up later', async () => {
      fresh();
      const party = seedAssignment(world, { appointmentState: 'ARRIVED' });
      await deliver(byName(TECHNICIAN_ASSIGNED_CONSUMER), assigned(party));
      const [workOrder] = await workOrdersOf(party.requestId);
      if (workOrder === undefined) throw new Error('seed');
      expect(await deliver(byName(TECHNICIAN_ARRIVED_CONSUMER), arrived(party))).toEqual({
        outcome: 'applied',
        result: 'skipped',
      });
      expect(await stateOf(workOrder.id)).toBe('CREATED');
      await inTx((tx) => app.commands.acceptWorkOrder(tx, asTech(party, workOrder.id)));
      await inTx((tx) =>
        app.commands.confirmScope(
          tx,
          asTech(party, workOrder.id, { workDescription: 'Fix it.', price: TEST_PRICE }),
        ),
      );
      expect(await stateOf(workOrder.id)).toBe('ARRIVED');
    });

    test('an ended assignment freezes the work order: the arrival moves nothing', async () => {
      fresh();
      const { party, id } = await confirmed('ARRIVED');
      endAssignment(world, party.assignmentId);
      expect(await deliver(byName(TECHNICIAN_ARRIVED_CONSUMER), arrived(party))).toEqual({
        outcome: 'applied',
        result: 'skipped',
      });
      expect(await stateOf(id)).toBe('SCOPE_CONFIRMED');
    });

    test('an arrival Fulfillment no longer shows (VISIT_NOT_REACHED) is acknowledged and recorded for a person once', async () => {
      fresh();
      const { party, id } = await confirmed('NO_SHOW');
      const event = arrived(party);
      const consumer = byName(TECHNICIAN_ARRIVED_CONSUMER);
      expect(await deliver(consumer, event)).toEqual({ outcome: 'applied', result: 'skipped' });
      expect(await stateOf(id)).toBe('SCOPE_CONFIRMED');
      expect(
        await auditRows(TECHNICIAN_ARRIVED_CONSUMER, NEEDS_PERSON_ACTIONS.visitNotReached, id),
      ).toHaveLength(1);
      // FIX-SVC-007 D-2: one record naming the work order and the event
      expect(await needsPersonOf(party.assignmentId)).toEqual([
        {
          kind: 'VISIT_NOT_REACHED',
          error_code: 'VISIT_NOT_REACHED',
          assignment_id: party.assignmentId,
          work_order_id: id,
          source_event_id: event.event_id,
        },
      ]);
      // the marker gone: the operation key holds, no second record
      expect(await redeliverWithoutMarker(consumer, event)).toBe('skipped');
      expect(
        await auditRows(TECHNICIAN_ARRIVED_CONSUMER, NEEDS_PERSON_ACTIONS.visitNotReached, id),
      ).toHaveLength(1);
      expect(await needsPersonOf(party.assignmentId)).toHaveLength(1);
    });

    test('no work order for the request and technician: nothing to do; Fulfillment down is retried', async () => {
      fresh();
      const party = seedAssignment(world, { appointmentState: 'ARRIVED' });
      expect(await deliver(byName(TECHNICIAN_ARRIVED_CONSUMER), arrived(party))).toEqual({
        outcome: 'applied',
        result: 'skipped',
      });
      const { party: other, id } = await confirmed('ARRIVED');
      world.failFulfillment = true;
      await expect(
        deliver(byName(TECHNICIAN_ARRIVED_CONSUMER), arrived(other)),
      ).rejects.toMatchObject({ code: 'SERVICE_PORT_UNAVAILABLE' });
      world.failFulfillment = false;
      expect(await stateOf(id)).toBe('SCOPE_CONFIRMED');
    });
  });
});
