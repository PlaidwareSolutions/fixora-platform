import { randomUUID } from 'node:crypto';

import { readAuditEvents } from '@fixora/platform-audit/testing';
import * as testing from '@fixora/platform-database/testing';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { ServiceApplication } from '../../contracts/application.js';
import { useTestDatabase } from '../../infrastructure/repositories/service.test-support.js';
import {
  CONDITIONS,
  OUTCOME_CODES,
  type World,
  composeFor,
  endAssignment,
  newWorld,
  op,
  seedAssignment,
  user,
  TEST_PRICE,
} from './application.test-support.js';
import { codeOf, inTxOf, stagesOf } from './proving.test-support.js';

/**
 * FIX-SVC-005 plan D-7 (requirement step 3; acceptance criterion 3; specification section 15):
 * every material action of the domain leaves exactly one audit row of its own action, naming the
 * actor, the work order, its state and version before and after, and closed codes; no row copies the
 * work description, a finding, task or part text, a make, model or serial number, or an object key
 * (the needles below), and only the instructed sign-off carries free text: the person's bounded
 * citation of the homeowner's instruction, as its reason (FIX-SVC-002 review M5). A refusal and a
 * replay write no row.
 */
const NEEDLES = Object.freeze({
  scope: 'NEEDLE-scope-c0ndensate',
  change: 'NEEDLE-change-trap',
  finding: 'NEEDLE-finding-blocked',
  task: 'NEEDLE-task-cleared',
  part: 'NEEDLE-part-trap',
  maker: 'NEEDLE-maker-acme',
  model: 'NEEDLE-model-x1',
  serial: 'NEEDLE-serial-0042',
});
const REFERENCE = 'Homeowner phoned on 2026-11-25 and asked us to record the sign-off.';
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CODE = /^[A-Z][A-Z0-9_]*$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const POLICY = /^[a-z]+(?:[.-][a-z]+)*$/;
const anyString = expect.any(String) as unknown as string;
const anyNumber = expect.any(Number) as unknown as number;

/** Every string a summary holds is an id, a closed code, an instant or the policy name. */
function closedValues(summary: unknown): string[] {
  const odd: string[] = [];
  const walk = (value: unknown, path: string) => {
    if (typeof value === 'string') {
      if (![ID, CODE, INSTANT, POLICY].some((pattern) => pattern.test(value))) {
        odd.push(`${path}=${value}`);
      }
    } else if (Array.isArray(value))
      value.forEach((v, i) => {
        walk(v, `${path}[${String(i)}]`);
      });
    else if (typeof value === 'object' && value !== null) {
      for (const [k, v] of Object.entries(value)) walk(v, `${path}.${k}`);
    }
  };
  walk(summary, '');
  return odd;
}

describe('FIX-SVC-005: every material action leaves one audit summary, without sensitive content', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const db = handle.db;
  const inTx = inTxOf(db);
  const STAFF = op();
  let world: World;
  let app: ServiceApplication;
  const fresh = () => {
    world = newWorld(createMemoryObjectStore({ ttlSeconds: 900 }));
    world.outcomeCodes = OUTCOME_CODES;
    app = composeFor(db(), world);
  };
  const { stage, tech } = stagesOf({
    app: () => app,
    world: () => world,
    inTx,
    staffUserId: STAFF,
  });
  const rowsOf = async (actors: readonly string[], ids: readonly string[]) =>
    (await Promise.all(actors.map((actorId) => readAuditEvents(db(), { actorId }))))
      .flat()
      .filter((r) => r.resource_id !== null && ids.includes(r.resource_id));

  test('the whole lifecycle, approval, completion and the instructed sign-off, outcome and closure: one row per action, closed values only', async () => {
    fresh();
    const party = seedAssignment(world, { appointmentState: 'ARRIVED' });
    const c = app.commands;
    const made = await inTx((tx) =>
      c.createWorkOrder(tx, {
        actor: user(STAFF),
        operationId: op(),
        assignmentId: party.assignmentId,
      }),
    );
    const id = made.aggregateId;
    await inTx((tx) => c.acceptWorkOrder(tx, tech(party, id)));
    await inTx((tx) =>
      c.recordTechnicianFinding(
        tx,
        tech(party, id, { description: NEEDLES.finding, observedAt: new Date() }),
      ),
    );
    await inTx((tx) =>
      c.confirmScope(tx, tech(party, id, { workDescription: NEEDLES.scope, price: TEST_PRICE })),
    );
    await inTx((tx) => c.startWork(tx, tech(party, id)));
    const requested = await inTx((tx) =>
      c.requestScopeChange(
        tx,
        tech(party, id, { workDescription: NEEDLES.change, price: TEST_PRICE }),
      ),
    );
    const change = requested.data.scope_change as {
      id: string;
      version: number;
      proposed_scope_version_id: string;
    };
    const decide = {
      actor: user(party.homeownerUserId),
      workOrderId: id,
      scopeChangeId: change.id,
      expectedChangeVersion: change.version,
      proposedScopeVersionId: change.proposed_scope_version_id,
    };
    // a refused decision (a stale version, invariant 4) writes no row
    expect(
      await codeOf(
        inTx((tx) =>
          c.approveScopeChange(tx, { ...decide, operationId: op(), expectedChangeVersion: 9 }),
        ),
      ),
    ).toBe('SERVICE_SCOPE_VERSION_STALE');
    const approval = op();
    const approved = await inTx((tx) =>
      c.approveScopeChange(tx, { ...decide, operationId: approval }),
    );
    // a replay of the same operation writes no second row
    await inTx((tx) => c.approveScopeChange(tx, { ...decide, operationId: approval }));
    const authorised = (approved.data.work_order as { id: string }).id === id;
    expect(authorised).toBe(true);
    const scope = await app.queries.getCurrentScope(
      { kind: 'HOMEOWNER', userId: party.homeownerUserId },
      id,
    );
    await inTx((tx) =>
      c.recordWorkTask(
        tx,
        tech(party, id, {
          scopeVersionId: scope.current?.id,
          description: NEEDLES.task,
          completedAt: new Date(),
        }),
      ),
    );
    await inTx((tx) =>
      c.recordInstalledPart(
        tx,
        tech(party, id, {
          description: NEEDLES.part,
          quantity: 1,
          installedAt: new Date(),
          manufacturer: NEEDLES.maker,
          modelNumber: NEEDLES.model,
          serialNumber: NEEDLES.serial,
        }),
      ),
    );
    const asked = await inTx((tx) =>
      c.requestCompletionEvidenceUpload(
        tx,
        tech(party, id, { evidenceKind: 'AFTER', contentType: 'image/jpeg', sizeBytes: 10 }),
      ),
    );
    const evidenceId = (asked.data.evidence as { id: string }).id;
    world.store.put(`work-orders/${id}/after/${evidenceId}`, {
      contentType: 'image/jpeg',
      sizeBytes: 10,
    });
    await inTx((tx) => c.attachCompletionEvidence(tx, tech(party, id, { evidenceId })));
    world.policyValues = CONDITIONS;
    await inTx((tx) => c.completeWork(tx, tech(party, id)));
    await inTx((tx) =>
      c.recordCustomerSignoff(tx, {
        actor: user(STAFF),
        operationId: op(),
        workOrderId: id,
        instructionReference: REFERENCE,
        instructionReceivedAt: new Date(),
      }),
    );
    await inTx((tx) =>
      c.recordServiceOutcome(tx, {
        actor: user(STAFF),
        operationId: op(),
        workOrderId: id,
        outcomeCode: 'TEST_RESOLVED',
      }),
    );
    await inTx((tx) =>
      c.closeWorkOrder(tx, { actor: user(STAFF), operationId: op(), workOrderId: id }),
    );

    const rows = await rowsOf([STAFF, party.technicianUserId, party.homeownerUserId], [id]);
    const actions = rows.map((r) => r.action);
    expect(actions.sort()).toEqual(
      [
        'work-order.create',
        'work-order.accept',
        'work-order.finding.record',
        'work-order.scope.confirm',
        'work-order.start',
        'work-order.scope-change.request',
        'work-order.scope-change.approve',
        'work-order.task.record',
        'work-order.part.record',
        'work-order.evidence.request',
        'work-order.evidence.attach',
        'work-order.complete',
        'work-order.signoff.recorded-for-homeowner',
        'work-order.outcome.recorded-for-homeowner',
        'work-order.close',
      ].sort(),
    );
    const byAction = new Map(rows.map((r) => [r.action, r]));
    // who acted: staff for the person's commands, the technician for theirs, the homeowner decided
    const actorOf = (action: string) => byAction.get(action)?.actor_id;
    expect(actorOf('work-order.create')).toBe(STAFF);
    expect(actorOf('work-order.close')).toBe(STAFF);
    expect(actorOf('work-order.complete')).toBe(party.technicianUserId);
    expect(actorOf('work-order.scope-change.approve')).toBe(party.homeownerUserId);
    for (const row of rows) {
      expect(row.resource_type, row.action).toBe('work_order');
      expect(row.correlation_id, row.action).toMatch(ID);
      expect(row.before_summary, row.action).toEqual(
        expect.objectContaining({ state: anyString, version: anyNumber }),
      );
      expect(row.after_summary, row.action).toEqual(
        expect.objectContaining({ state: anyString, version: anyNumber }),
      );
      expect(closedValues(row.before_summary), row.action).toEqual([]);
      expect(closedValues(row.after_summary), row.action).toEqual([]);
    }
    // the decision names the change, its version and the outcome; the sign-off cites the instruction
    expect(byAction.get('work-order.scope-change.approve')?.after_summary).toMatchObject({
      scope_change_id: change.id,
      decision: 'APPROVED',
    });
    expect(byAction.get('work-order.signoff.recorded-for-homeowner')).toMatchObject({
      reason: REFERENCE,
      after_summary: { recorded_for_homeowner: true, instructed_by: 'REQUEST_CREATOR' },
    });
    // nothing sensitive anywhere: no work text, no part facts, no object key, no homeowner id in a summary
    const text = JSON.stringify(rows);
    for (const needle of Object.values(NEEDLES)) expect(text).not.toContain(needle);
    expect(text).not.toContain('work-orders/');
    for (const row of rows) {
      expect(JSON.stringify([row.before_summary, row.after_summary])).not.toContain(
        party.homeownerUserId,
      );
    }
    // only the sign-off carries a free-text reason; every other reason is absent or a closed code
    for (const row of rows.filter(
      (r) => r.action !== 'work-order.signoff.recorded-for-homeowner',
    )) {
      if (row.reason !== null) expect(row.reason, row.action).toMatch(CODE);
    }
  });

  test("the rejection path: the rejection, the technician's recorded path and the person's confirmation each leave one row; a refused confirmation none", async () => {
    fresh();
    const party = seedAssignment(world, { appointmentState: 'ARRIVED' });
    const staged = await stage(party, 'REJECTED_WITH_CHOICE');
    const id = staged.workOrderId;
    // the technician's own user cannot confirm (F-1): refused, no row
    expect(
      await codeOf(
        inTx((tx) =>
          app.commands.confirmRejectionPath(tx, {
            actor: user(party.technicianUserId),
            operationId: op(),
            workOrderId: id,
          }),
        ),
      ),
    ).toBe('SERVICE_ACTOR_NOT_PERMITTED');
    await inTx((tx) =>
      app.commands.confirmRejectionPath(tx, {
        actor: user(STAFF),
        operationId: op(),
        workOrderId: id,
      }),
    );
    const rows = await rowsOf([STAFF, party.technicianUserId, party.homeownerUserId], [id]);
    const count = (action: string) => rows.filter((r) => r.action === action).length;
    expect(count('work-order.scope-change.reject')).toBe(1);
    expect(count('work-order.rejection-path.record')).toBe(1);
    expect(count('work-order.rejection-path.confirm')).toBe(1);
    const confirm = rows.find((r) => r.action === 'work-order.rejection-path.confirm');
    if (confirm === undefined) throw new Error('no confirmation row');
    expect(confirm).toMatchObject({
      actor_id: STAFF,
      before_summary: { state: 'CUSTOMER_REJECTED' },
      after_summary: { state: 'IN_PROGRESS', choice: 'RESUME' },
    });
    for (const row of rows) expect(closedValues(row.after_summary), row.action).toEqual([]);
  });

  test('the supersession after the GAP-2 takeover leaves a row on the superseded work order, by the person who created the new one', async () => {
    fresh();
    const first = seedAssignment(world, { appointmentState: 'ARRIVED' });
    const old = await stage(first, 'TECH_REVIEW');
    const endedAt = new Date();
    endAssignment(world, first.assignmentId, endedAt, 'STAFF_TAKEOVER');
    const second = seedAssignment(world, {
      requestId: first.requestId,
      appointmentState: 'ARRIVED',
    });
    const fact = world.assignments.get(second.assignmentId);
    if (fact === undefined) throw new Error('seed');
    world.assignments.set(second.assignmentId, {
      ...fact,
      assignedAt: new Date(endedAt.getTime() + 1),
    });
    const person = randomUUID();
    const made = await inTx((tx) =>
      app.commands.createWorkOrder(tx, {
        actor: user(person),
        operationId: op(),
        assignmentId: second.assignmentId,
      }),
    );
    const rows = await rowsOf([person], [old.workOrderId, made.aggregateId]);
    expect(rows.map((r) => [r.resource_id, r.action]).sort()).toEqual(
      [
        [old.workOrderId, 'work-order.supersede'],
        [made.aggregateId, 'work-order.create'],
      ].sort(),
    );
    expect(rows.find((r) => r.action === 'work-order.supersede')).toMatchObject({
      before_summary: { state: 'TECH_REVIEW' },
      after_summary: { state: 'CANCELLED' },
    });
  });
});
