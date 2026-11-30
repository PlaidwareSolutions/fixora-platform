import { randomUUID } from 'node:crypto';

import { readAuditEvents } from '@fixora/platform-audit/testing';
import * as testing from '@fixora/platform-database/testing';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { ServiceApplication, WorkOrderViewer } from '../../contracts/application.js';
import { useTestDatabase } from '../../infrastructure/repositories/service.test-support.js';
import {
  SIGNOFF_STATEMENT_TEST_VERSION,
  type Party,
  type World,
  composeFor,
  newWorld,
  op,
  seedAssignment,
  user,
} from './application.test-support.js';
import { type Readers, codeOf, fingerprint, inTxOf, stagesOf } from './proving.test-support.js';

/**
 * FIX-HO-014 Part 2 (G-HO-014-2 option A; OD-W7-07 option A; OD-W5-05 option A; OD-W7-13): the
 * homeowner's own sign-off, on real PostgreSQL with the composed application and in-memory ports.
 * The route's permission and recent sign-in are held by the API suites; here the command's own
 * steps: the creator, independence from the technician, the served statement, the version, one
 * operation id, and the read's `can_sign_off` stated by the same steps.
 */
const T = 'SERVICE_ACTOR_NOT_PERMITTED';

describe('FIX-HO-014 Part 2: the homeowner signs off completed work', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const db = handle.db;
  const inTx = inTxOf(db);
  const STAFF = op();
  const OTHER_USER = op();
  let world: World;
  let app: ServiceApplication;
  const readers: Readers = {
    audit: (actorId) => readAuditEvents(db(), { actorId }),
    outbox: (aggregateId) => readOutboxEvents(db(), { aggregateId }),
  };
  const fresh = (statement?: string | null) => {
    world = newWorld(createMemoryObjectStore({ ttlSeconds: 900 }));
    app = composeFor(
      db(),
      world,
      statement === undefined ? {} : { signoffStatementVersion: statement },
    );
  };
  const { stage } = stagesOf({ app: () => app, world: () => world, inTx, staffUserId: STAFF });

  const completed = async (): Promise<{ p: Party; id: string; version: number }> => {
    const p = seedAssignment(world, { appointmentState: 'ARRIVED' });
    const s = await stage(p, 'COMPLETED');
    const viewer: WorkOrderViewer = { kind: 'STAFF', userId: STAFF };
    const version = (await app.queries.getWorkOrder(viewer, s.workOrderId)).version;
    return { p, id: s.workOrderId, version };
  };
  const signoff = (actorId: string, id: string, expectedVersion?: number, operationId = op()) =>
    inTx((tx) =>
      app.commands.recordCustomerSignoffAsHomeowner(tx, {
        actor: user(actorId),
        operationId,
        workOrderId: id,
        ...(expectedVersion === undefined ? {} : { expectedVersion }),
      }),
    );
  const canSignOff = async (userId: string, id: string) =>
    (await app.queries.getServiceOutcome({ kind: 'HOMEOWNER', userId }, id)).can_sign_off;
  const written = (p: Party, id: string) =>
    fingerprint(db, readers, id, [p.homeownerUserId, p.technicianUserId, OTHER_USER, STAFF]);
  const signoffRow = async (id: string) =>
    (
      await db().transaction((tx) =>
        tx.query(
          'SELECT signed_off_by_user_id, recorded_by_user_id FROM service.customer_signoffs WHERE work_order_id = $1',
          [id],
        ),
      )
    ).rows;

  test('the creator signs off: COMPLETED -> CUSTOMER_REVIEW and the sign-off, signed by the creator with no recorder, one audit row with the statement version; the read stated it before and not after', async () => {
    fresh();
    const { p, id, version } = await completed();
    const view = await app.queries.getServiceOutcome(
      { kind: 'HOMEOWNER', userId: p.homeownerUserId },
      id,
    );
    expect(view).toMatchObject({
      work_order_id: id,
      work_order_version: version,
      can_sign_off: true,
    });
    const recordedBefore = world.recorded.length;
    const operationId = op();
    const result = await signoff(p.homeownerUserId, id, version, operationId);
    expect(result.outcome).toBe('changed');
    expect(result.data.work_order).toMatchObject({ state: 'CUSTOMER_REVIEW' });
    expect(await signoffRow(id)).toEqual([
      { signed_off_by_user_id: p.homeownerUserId, recorded_by_user_id: null },
    ]);
    // the review opens and the sign-off is handed to the sink in the one transaction
    const records = world.recorded.slice(recordedBefore).flatMap((r) => r.records);
    expect(records.map((r) => `${r.aggregate}:${r.operation}`)).toEqual([
      'WorkOrder:openCustomerReview',
      'CustomerSignoff:recordCustomerSignoff',
    ]);
    const audit = (await readAuditEvents(db(), { actorId: p.homeownerUserId })).filter(
      (row) => row.action === 'work-order.signoff.record',
    );
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      resource_id: id,
      after_summary: {
        state: 'CUSTOMER_REVIEW',
        recorded_for_homeowner: false,
        statement_version: SIGNOFF_STATEMENT_TEST_VERSION,
      },
    });
    expect(await canSignOff(p.homeownerUserId, id)).toBe(false);
    // the same operation id is the same command: answered unchanged, nothing more written
    const before = await written(p, id);
    expect((await signoff(p.homeownerUserId, id, version, operationId)).outcome).toBe('unchanged');
    expect(await written(p, id)).toBe(before);
    // a second sign-off with a fresh operation id at the current version: the one sign-off stands
    const current = (await app.queries.getWorkOrder({ kind: 'STAFF', userId: STAFF }, id)).version;
    expect(await codeOf(signoff(p.homeownerUserId, id, current))).toBe('SERVICE_WRITE_CONFLICT');
    expect(await written(p, id)).toBe(before);
  });

  test('fail closed: the command itself refuses a sign-off with no expected_version, for the creator too, and writes nothing', async () => {
    fresh();
    const { p, id } = await completed();
    const before = await written(p, id);
    expect(await codeOf(signoff(p.homeownerUserId, id))).toBe('EXPECTED_VERSION_REQUIRED');
    expect(await written(p, id)).toBe(before);
    expect(await canSignOff(p.homeownerUserId, id)).toBe(true);
  });

  test('a stale version conflicts and writes nothing', async () => {
    fresh();
    const { p, id, version } = await completed();
    const before = await written(p, id);
    expect(await codeOf(signoff(p.homeownerUserId, id, version - 1))).toBe('VERSION_CONFLICT');
    expect(await written(p, id)).toBe(before);
    expect(await canSignOff(p.homeownerUserId, id)).toBe(true);
  });

  test('anyone but the creator meets the one refusal (another user, the technician, staff), and nothing is written; an unknown work order answers the same', async () => {
    fresh();
    const { p, id, version } = await completed();
    const before = await written(p, id);
    for (const actor of [OTHER_USER, p.technicianUserId, STAFF]) {
      expect(await codeOf(signoff(actor, id, version)), actor).toBe(T);
    }
    expect(await codeOf(signoff(p.homeownerUserId, randomUUID(), 1))).toBe(T);
    expect(await written(p, id)).toBe(before);
  });

  test('OD-SVC-005-01: a creator who is the work order technician is refused and is never offered the sign-off', async () => {
    fresh();
    const { p, id, version } = await completed();
    const parties = world.requests.get(p.requestId);
    if (parties === undefined) throw new Error('no request');
    world.requests.set(p.requestId, { ...parties, requesterUserId: p.technicianUserId });
    const before = await written(p, id);
    expect(await canSignOff(p.technicianUserId, id)).toBe(false);
    expect(await codeOf(signoff(p.technicianUserId, id, version))).toBe(T);
    expect(await written(p, id)).toBe(before);
  });

  test('before completion the creator is refused by the state rule and is not offered the sign-off', async () => {
    fresh();
    const p = seedAssignment(world, { appointmentState: 'ARRIVED' });
    const s = await stage(p, 'IN_PROGRESS');
    const version = (
      await app.queries.getWorkOrder({ kind: 'STAFF', userId: STAFF }, s.workOrderId)
    ).version;
    const before = await written(p, s.workOrderId);
    expect(await canSignOff(p.homeownerUserId, s.workOrderId)).toBe(false);
    expect(await codeOf(signoff(p.homeownerUserId, s.workOrderId, version))).toBe(
      'SERVICE_INVALID_STATE_TRANSITION',
    );
    expect(await written(p, s.workOrderId)).toBe(before);
  });

  test('after the OD-W5-09 person path recorded the sign-off, the homeowner is neither offered nor able to sign again', async () => {
    fresh();
    const { p, id } = await completed();
    await inTx((tx) =>
      app.commands.recordCustomerSignoff(tx, {
        actor: user(STAFF),
        operationId: op(),
        workOrderId: id,
        instructionReference: 'Homeowner phoned and asked us to sign off.',
        instructionReceivedAt: new Date(),
      }),
    );
    const current = (await app.queries.getWorkOrder({ kind: 'STAFF', userId: STAFF }, id)).version;
    expect(await canSignOff(p.homeownerUserId, id)).toBe(false);
    expect(await codeOf(signoff(p.homeownerUserId, id, current))).toBe('SERVICE_WRITE_CONFLICT');
  });

  test('OD-W7-13: a composition that serves no statement (production) refuses the creator, writes nothing and states can_sign_off false; a non-creator still meets the one refusal first', async () => {
    fresh(null);
    const { p, id, version } = await completed();
    const before = await written(p, id);
    expect(await canSignOff(p.homeownerUserId, id)).toBe(false);
    expect(await codeOf(signoff(p.homeownerUserId, id, version))).toBe(
      'SERVICE_SIGNOFF_STATEMENT_NOT_APPROVED',
    );
    expect(await codeOf(signoff(OTHER_USER, id, version))).toBe(T);
    expect(await written(p, id)).toBe(before);
  });

  test('S6: a failed Fulfillment or Supply read is the retryable port error, never a pass, on the command and on the read', async () => {
    fresh();
    const { p, id, version } = await completed();
    const before = await written(p, id);
    world.failFulfillment = true;
    try {
      expect(await codeOf(signoff(p.homeownerUserId, id, version))).toBe(
        'SERVICE_PORT_UNAVAILABLE',
      );
      expect(await codeOf(canSignOff(p.homeownerUserId, id))).toBe('SERVICE_PORT_UNAVAILABLE');
    } finally {
      world.failFulfillment = false;
    }
    world.failTechnicians = true;
    try {
      expect(await codeOf(signoff(p.homeownerUserId, id, version))).toBe(
        'SERVICE_PORT_UNAVAILABLE',
      );
      expect(await codeOf(canSignOff(p.homeownerUserId, id))).toBe('SERVICE_PORT_UNAVAILABLE');
    } finally {
      world.failTechnicians = false;
    }
    expect(await written(p, id)).toBe(before);
  });

  test('technician and staff viewers read can_sign_off false, whatever the state', async () => {
    fresh();
    const { p, id } = await completed();
    expect(
      (await app.queries.getServiceOutcome({ kind: 'STAFF', userId: STAFF }, id)).can_sign_off,
    ).toBe(false);
    // the work order's own technician (this in-memory world keeps the assignment live)
    expect(
      (await app.queries.getServiceOutcome({ kind: 'TECHNICIAN', userId: p.technicianUserId }, id))
        .can_sign_off,
    ).toBe(false);
  });
});
