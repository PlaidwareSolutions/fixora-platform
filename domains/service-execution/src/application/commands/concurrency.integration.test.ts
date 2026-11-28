import { randomUUID } from 'node:crypto';

import type { Transaction } from '@fixora/platform-database';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import * as testing from '@fixora/platform-database/testing';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';
import { runWithContext } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { ServiceApplication } from '../../contracts/application.js';
import { scopeChangeRepository } from '../../infrastructure/repositories/scope-change-repository.js';
import { useTestDatabase } from '../../infrastructure/repositories/service.test-support.js';
import { workOrderRepository } from '../../infrastructure/repositories/work-order-repository.js';
import {
  type Party,
  type World,
  barrier,
  composeFor,
  newWorld,
  op,
  seedAssignment,
  user,
  TEST_PRICE,
} from './application.test-support.js';

/**
 * FIX-SVC-002 acceptance criterion "two concurrent approvals produce one approval" (and the races
 * next to it) on real PostgreSQL. A barrier in the Fulfillment port holds each racer after it has
 * read the work order and before it writes, so both decide on the same versions; five rounds each.
 * Once released, the first writer takes the row lock; the second waits and then meets the
 * compare-and-set (`VERSION_CONFLICT`) or the open-work-order index.
 */
const ROUNDS = 5;
const LOSER_CODES = new Set([
  'VERSION_CONFLICT',
  'SERVICE_INVALID_STATE_TRANSITION',
  'SERVICE_SCOPE_VERSION_STALE',
  'SERVICE_OPEN_WORK_ORDER_EXISTS',
  'SERVICE_WRITE_CONFLICT',
]);

describe('FIX-SVC-002: concurrent decisions and creations', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      handle.inTx(work),
    );
  let world: World;
  let app: ServiceApplication;

  const fresh = () => {
    world = newWorld(createMemoryObjectStore({ ttlSeconds: 900 }));
    app = composeFor(handle.db(), world);
  };

  async function pendingChange(party: Party) {
    const tech = (id: string) => ({
      actor: user(party.technicianUserId),
      operationId: op(),
      workOrderId: id,
    });
    const id = (
      await inTx((tx) =>
        app.commands.createWorkOrder(tx, {
          actor: user(op()),
          operationId: op(),
          assignmentId: party.assignmentId,
        }),
      )
    ).aggregateId;
    await inTx((tx) => app.commands.acceptWorkOrder(tx, tech(id)));
    await inTx((tx) =>
      app.commands.confirmScope(tx, {
        ...tech(id),
        workDescription: 'Clear it.',
        price: TEST_PRICE,
      }),
    );
    await inTx((tx) => app.commands.startWork(tx, tech(id)));
    const requested = await inTx((tx) =>
      app.commands.requestScopeChange(tx, {
        ...tech(id),
        workDescription: 'Clear and replace.',
        price: TEST_PRICE,
      }),
    );
    const change = requested.data.scope_change as {
      id: string;
      version: number;
      proposed_scope_version_id: string;
    };
    return { id, change };
  }

  const settle = async (promises: Promise<unknown>[]) => {
    const results = await Promise.allSettled(promises);
    const won = results.filter((r) => r.status === 'fulfilled').length;
    const codes = results
      .filter((r): r is PromiseRejectedResult => r.status === 'rejected')
      .map((r) => String((r.reason as { code?: unknown }).code));
    return { won, codes };
  };

  test.each(['approve twice', 'approve racing reject'] as const)(
    '%s: exactly one decision commits, the loser writes nothing',
    async (kind) => {
      for (let round = 0; round < ROUNDS; round += 1) {
        fresh();
        const party = seedAssignment(world, { appointmentState: 'ARRIVED' });
        const { id, change } = await pendingChange(party);
        // the creator check reads Fulfillment after the work order is loaded and before any write:
        // both racers wait there, so both decide on the same versions
        world.beforeFulfillmentRead = barrier(2);
        const decide = (approve: boolean) =>
          inTx((tx) => {
            const input = {
              actor: user(party.homeownerUserId),
              operationId: op(),
              workOrderId: id,
              scopeChangeId: change.id,
              expectedChangeVersion: change.version,
              proposedScopeVersionId: change.proposed_scope_version_id,
            };
            return approve
              ? app.commands.approveScopeChange(tx, input)
              : app.commands.rejectScopeChange(tx, input);
          });
        const { won, codes } = await settle([decide(true), decide(kind === 'approve twice')]);
        world.beforeFulfillmentRead = undefined;
        expect(won, `round ${String(round)}`).toBe(1);
        for (const code of codes) expect(LOSER_CODES.has(code), code).toBe(true);
        const decided = await inTx((tx) => scopeChangeRepository.loadScopeChange(tx, change.id));
        expect(decided?.status === 'APPROVED' || decided?.status === 'REJECTED').toBe(true);
        expect(decided?.version).toBe(change.version + 1);
        const audits = (
          await readAuditEvents(handle.db(), { actorId: party.homeownerUserId })
        ).filter(
          (row) =>
            row.resource_id === id &&
            (row.action === 'work-order.scope-change.approve' ||
              row.action === 'work-order.scope-change.reject'),
        );
        expect(audits).toHaveLength(1);
      }
    },
  );

  test('two creations for one request at once (two assignments): at most one work order is open', async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      fresh();
      const first = seedAssignment(world);
      const second = seedAssignment(world, { requestId: first.requestId });
      // each racer reads its assignment after finding no work order for it and before any write
      world.beforeFulfillmentRead = barrier(2);
      const createFor = (party: Party) =>
        inTx((tx) =>
          app.commands.createWorkOrder(tx, {
            actor: user(op()),
            operationId: op(),
            assignmentId: party.assignmentId,
          }),
        );
      const { won, codes } = await settle([createFor(first), createFor(second)]);
      world.beforeFulfillmentRead = undefined;
      expect(won).toBe(1);
      for (const code of codes) expect(LOSER_CODES.has(code), code).toBe(true);
      const all = await inTx((tx) =>
        workOrderRepository.listWorkOrdersForServiceRequest(tx, first.requestId),
      );
      expect(all).toHaveLength(1);
    }
  });

  test('two creations for one request, the loser reading after the winner committed: the loser is refused, nothing hangs', async () => {
    // The interleaving behind the 2026-11-27 CI hang: the loser's transaction is open (it found no
    // work order for its assignment) while the winner commits; its request scan then finds the
    // winner's CREATED work order and reads THAT assignment from Fulfillment, a second read.
    for (let round = 0; round < ROUNDS; round += 1) {
      fresh();
      const first = seedAssignment(world);
      const second = seedAssignment(world, { requestId: first.requestId });
      const racers: Promise<unknown>[] = [];
      const firstSettled = () =>
        Promise.race(racers.map((racer) => racer.then(undefined, () => undefined)));
      world.beforeFulfillmentRead = barrier(2, { holdRestUntil: firstSettled });
      const createFor = (party: Party) =>
        inTx((tx) =>
          app.commands.createWorkOrder(tx, {
            actor: user(op()),
            operationId: op(),
            assignmentId: party.assignmentId,
          }),
        );
      racers.push(createFor(first), createFor(second));
      const results = await Promise.allSettled(racers);
      world.beforeFulfillmentRead = undefined;
      const lost = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
      expect(
        results.filter((r) => r.status === 'fulfilled'),
        `round ${String(round)}`,
      ).toHaveLength(1);
      expect(lost).toHaveLength(1);
      // the pure refusal of prepareWorkOrder (it saw the committed work order), not the index's
      expect(lost[0]?.reason).toMatchObject({ code: 'SERVICE_OPEN_WORK_ORDER_EXISTS' });
      expect((lost[0]?.reason as { cause?: unknown }).cause).toBeUndefined();
      const all = await inTx((tx) =>
        workOrderRepository.listWorkOrdersForServiceRequest(tx, first.requestId),
      );
      expect(all).toHaveLength(1);
    }
  });
});
