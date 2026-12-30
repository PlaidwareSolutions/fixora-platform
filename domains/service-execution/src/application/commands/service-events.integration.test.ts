import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import { runWithContext } from '@fixora/platform-observability';
import { type Outbox, createOutbox } from '@fixora/platform-outbox';
import { type OutboxEventRow, readOutboxEvents } from '@fixora/platform-outbox/testing';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';
import { withoutRandomIds } from '@fixora/test-utils/leak-check';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { ServiceApplication } from '../../contracts/application.js';
import { useTestDatabase } from '../../infrastructure/repositories/service.test-support.js';
import { workOrderRepository } from '../../infrastructure/repositories/work-order-repository.js';
import {
  CONDITIONS,
  OUTCOME_CODES,
  type Party,
  type World,
  composeFor,
  newWorld,
  op,
  seedAssignment,
  user,
  TEST_PRICE,
} from './application.test-support.js';

/**
 * FIX-SVC-004 acceptance criterion 1 against a real PostgreSQL and the REAL outbox over the
 * registered contracts (plan section 6): every event is appended in the transaction of the command
 * that made it (so the outbox validates each against its schema), a command rolled back after it
 * appended writes none, a failing append rolls the state change back, and a replay or a refusal
 * appends nothing.
 */
const root = findRepositoryRoot(dirname(fileURLToPath(import.meta.url)));
if (root === undefined) throw new Error('no repository root');
const outbox = createOutbox({ contracts: loadEventContracts({ repositoryRoot: root }) });
const anyString = expect.any(String) as unknown as string;

describe('FIX-SVC-004: the Service Execution events through the transactional outbox', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const db = handle.db;
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      handle.inTx(work),
    );
  let world: World;
  let app: ServiceApplication;
  const fresh = (box: Outbox = outbox) => {
    world = newWorld(createMemoryObjectStore({ ttlSeconds: 900 }));
    app = composeFor(db(), world, { outbox: box });
  };
  const STAFF = op();

  /** The Service Execution events stored for these aggregates (rows of one transaction are unordered). */
  const eventsOf = async (...ids: readonly string[]): Promise<readonly OutboxEventRow[]> =>
    (await Promise.all(ids.map((aggregateId) => readOutboxEvents(db(), { aggregateId }))))
      .flat()
      .filter((row) => row.event_type.startsWith('fixora.service_execution.'));
  const names = (rows: readonly OutboxEventRow[]): string[] =>
    rows.map((r) => r.event_type.replace('fixora.service_execution.', '')).sort();
  const payload = (rows: readonly OutboxEventRow[], fact: string): Record<string, unknown> => {
    const row = rows.find((r) => r.event_type === `fixora.service_execution.${fact}`);
    if (row === undefined) throw new Error(`no ${fact}`);
    return row.payload_json as Record<string, unknown>;
  };

  const create = (party: Party) =>
    inTx((tx) =>
      app.commands.createWorkOrder(tx, {
        actor: user(STAFF),
        operationId: op(),
        assignmentId: party.assignmentId,
      }),
    );
  const asTech = (party: Party, workOrderId: string, extra: Record<string, unknown> = {}) =>
    ({ actor: user(party.technicianUserId), operationId: op(), workOrderId, ...extra }) as never;

  async function inProgress(party: Party): Promise<string> {
    const id = (await create(party)).aggregateId;
    await inTx((tx) => app.commands.acceptWorkOrder(tx, asTech(party, id)));
    await inTx((tx) =>
      app.commands.confirmScope(
        tx,
        asTech(party, id, { workDescription: 'Clear the drain.', price: TEST_PRICE }),
      ),
    );
    await inTx((tx) => app.commands.startWork(tx, asTech(party, id)));
    return id;
  }

  async function requestChange(party: Party, id: string) {
    const requested = await inTx((tx) =>
      app.commands.requestScopeChange(
        tx,
        asTech(party, id, {
          workDescription: 'Clear the drain and replace the trap.',
          price: TEST_PRICE,
        }),
      ),
    );
    return requested.data.scope_change as {
      id: string;
      version: number;
      proposed_scope_version_id: string;
      base_scope_version_id: string;
    };
  }

  // FIX-SVC-006 (W6-C4; review m5, ADR-0018 M-8): through the outbox, exactly
  test('version 2 of SCOPE_CONFIRMED and SCOPE_CHANGE_APPROVED carries the approved total through the outbox, the largest amount exactly; the lines never', async () => {
    fresh();
    const party = seedAssignment(world, { appointmentState: 'ARRIVED' });
    const id = (await create(party)).aggregateId;
    await inTx((tx) => app.commands.acceptWorkOrder(tx, asTech(party, id)));
    const MAX = { amount_minor: 9007199254740991, currency: 'USD' };
    await inTx((tx) =>
      app.commands.confirmScope(
        tx,
        asTech(party, id, {
          workDescription: 'Largest.',
          price: { lines: [{ kind: 'LABOR', amount: MAX }], total: MAX },
        }),
      ),
    );
    await inTx((tx) => app.commands.startWork(tx, asTech(party, id)));
    const usd = (minor: number) => ({ amount_minor: minor, currency: 'USD' });
    const requested = await inTx((tx) =>
      app.commands.requestScopeChange(
        tx,
        asTech(party, id, {
          workDescription: 'Smaller.',
          price: {
            lines: [
              { kind: 'LABOR', amount: usd(1234567) },
              { kind: 'MATERIALS', amount: usd(7654321) },
            ],
            total: usd(8888888),
          },
        }),
      ),
    );
    const change = requested.data.scope_change as {
      id: string;
      version: number;
      proposed_scope_version_id: string;
    };
    await inTx((tx) =>
      app.commands.approveScopeChange(tx, {
        actor: user(party.homeownerUserId),
        operationId: op(),
        workOrderId: id,
        scopeChangeId: change.id,
        expectedChangeVersion: change.version,
        proposedScopeVersionId: change.proposed_scope_version_id,
      }),
    );
    const all = await eventsOf(id, change.id);
    const confirmed = all.find((r) => r.event_type.endsWith('.scope_confirmed'));
    const approved = all.find((r) => r.event_type.endsWith('.scope_change_approved'));
    expect(confirmed?.event_version).toBe(2);
    expect(approved?.event_version).toBe(2);
    expect((confirmed?.payload_json as { approved_total: unknown }).approved_total).toEqual(MAX);
    expect((approved?.payload_json as { approved_total: unknown }).approved_total).toEqual(
      usd(8888888),
    );
    // the price lines never leave; no other payload carries an amount
    const text = withoutRandomIds(JSON.stringify(all.map((r) => r.payload_json)));
    expect(text).not.toMatch(/1234567|7654321|LABOR|MATERIALS/);
    for (const row of all) {
      if (row === confirmed || row === approved) continue;
      expect(JSON.stringify(row.payload_json), row.event_type).not.toMatch(
        /amount_minor|approved_total/,
      );
    }
  });

  test('the whole lifecycle: every event of section 9 once, in the transaction of its command, validated by the outbox', async () => {
    fresh();
    const party = seedAssignment(world, { appointmentState: 'ARRIVED' });
    const created = await create(party);
    const id = created.aggregateId;
    expect(names(await eventsOf(id))).toEqual(['work_order_created']);
    const createdRow = (await eventsOf(id))[0];
    expect(createdRow).toMatchObject({
      aggregate_type: 'WorkOrder',
      aggregate_id: id,
      actor_type: 'user',
      actor_id: STAFF,
    });
    expect(createdRow?.payload_json).toEqual({
      work_order_id: id,
      service_request_id: party.requestId,
      assignment_id: party.assignmentId,
      technician_id: party.technicianId,
      state: 'CREATED',
      created_at: anyString,
    });

    await inTx((tx) => app.commands.acceptWorkOrder(tx, asTech(party, id)));
    const finding = await inTx((tx) =>
      app.commands.recordTechnicianFinding(
        tx,
        asTech(party, id, { description: 'NEEDLE condensate line', observedAt: new Date() }),
      ),
    );
    const findingId = (finding.data.finding as { id: string }).id;
    await inTx((tx) =>
      app.commands.confirmScope(
        tx,
        asTech(party, id, { workDescription: 'NEEDLE scope', price: TEST_PRICE }),
      ),
    );
    await inTx((tx) => app.commands.startWork(tx, asTech(party, id)));
    const change = await requestChange(party, id);
    await inTx((tx) =>
      app.commands.approveScopeChange(tx, {
        actor: user(party.homeownerUserId),
        operationId: op(),
        workOrderId: id,
        scopeChangeId: change.id,
        expectedChangeVersion: change.version,
        proposedScopeVersionId: change.proposed_scope_version_id,
      }),
    );
    const task = await inTx((tx) =>
      app.commands.recordWorkTask(
        tx,
        asTech(party, id, {
          scopeVersionId: change.proposed_scope_version_id,
          description: 'NEEDLE task',
          completedAt: new Date(),
        }),
      ),
    );
    const taskId = (task.data.work_task as { id: string }).id;
    const part = await inTx((tx) =>
      app.commands.recordInstalledPart(
        tx,
        asTech(party, id, {
          description: 'NEEDLE trap',
          quantity: 1,
          installedAt: new Date(),
          workTaskId: taskId,
          serialNumber: 'SN-NEEDLE-0042',
        }),
      ),
    );
    const partId = (part.data.installed_part as { id: string }).id;
    const upload = await inTx((tx) =>
      app.commands.requestCompletionEvidenceUpload(
        tx,
        asTech(party, id, { evidenceKind: 'AFTER', contentType: 'image/jpeg', sizeBytes: 2000 }),
      ),
    );
    const evidenceId = (upload.data.evidence as { id: string }).id;
    world.store.put(world.store.issued().at(-1)?.key ?? '', {
      contentType: 'image/jpeg',
      sizeBytes: 2000,
    });
    await inTx((tx) =>
      app.commands.attachCompletionEvidence(tx, {
        actor: user(party.technicianUserId),
        operationId: op(),
        workOrderId: id,
        evidenceId,
      }),
    );
    world.policyValues = CONDITIONS;
    await inTx((tx) => app.commands.completeWork(tx, asTech(party, id)));
    await inTx((tx) =>
      app.commands.recordCustomerSignoff(tx, {
        actor: user(STAFF),
        operationId: op(),
        workOrderId: id,
        instructionReference: 'NEEDLE call ref 123',
        instructionReceivedAt: new Date(),
      }),
    );
    const signoff = await inTx((tx) => workOrderRepository.loadCustomerSignoff(tx, id));
    world.outcomeCodes = OUTCOME_CODES;
    const outcome = await inTx((tx) =>
      app.commands.recordServiceOutcome(tx, {
        actor: user(STAFF),
        operationId: op(),
        workOrderId: id,
        outcomeCode: 'TEST_RESOLVED',
        summary: 'NEEDLE summary',
      }),
    );
    const outcomeId = (outcome.data.outcome as { id: string }).id;
    await inTx((tx) =>
      app.commands.closeWorkOrder(tx, { actor: user(STAFF), operationId: op(), workOrderId: id }),
    );

    // a second work order of another request, for the rejection
    const other = seedAssignment(world, { appointmentState: 'ARRIVED' });
    const otherId = await inProgress(other);
    const rejected = await requestChange(other, otherId);
    await inTx((tx) =>
      app.commands.rejectScopeChange(tx, {
        actor: user(other.homeownerUserId),
        operationId: op(),
        workOrderId: otherId,
        scopeChangeId: rejected.id,
        expectedChangeVersion: rejected.version,
        proposedScopeVersionId: rejected.proposed_scope_version_id,
      }),
    );

    const all = await eventsOf(
      id,
      findingId,
      change.id,
      taskId,
      partId,
      evidenceId,
      signoff?.id ?? '',
      outcomeId,
    );
    expect(names(all)).toEqual(
      [
        'work_order_created',
        'work_order_accepted',
        'technician_finding_recorded',
        'scope_confirmed',
        'work_started',
        'scope_change_requested',
        'scope_change_approved',
        'work_task_completed',
        'part_installed',
        'completion_evidence_attached',
        'work_completed',
        'customer_signed_off',
        'service_outcome_recorded',
        'work_order_closed',
      ].sort(),
    );
    expect(names(await eventsOf(rejected.id))).toEqual([
      'scope_change_rejected',
      'scope_change_requested',
    ]);
    // nothing of the free text or the object key leaves the domain; the serial number travels on
    // PART_INSTALLED version 2 only, in its own field (FIX-SVC-008 D-3, CONFIDENTIAL)
    expect(payload(all, 'part_installed').serial_number).toBe('SN-NEEDLE-0042');
    const IDENTIFIERS = ['manufacturer', 'model_number', 'serial_number'];
    const others = all.map((r) =>
      r.event_type === 'fixora.service_execution.part_installed'
        ? Object.fromEntries(
            Object.entries(r.payload_json as Record<string, unknown>).filter(
              ([key]) => !IDENTIFIERS.includes(key),
            ),
          )
        : r.payload_json,
    );
    expect(JSON.stringify(others)).not.toMatch(/NEEDLE|work-orders\//);
    // the actors: the technician's own user, the homeowner who decided, the person who recorded
    const actorOf = (fact: string) =>
      all.find((r) => r.event_type === `fixora.service_execution.${fact}`)?.actor_id;
    expect(actorOf('work_started')).toBe(party.technicianUserId);
    expect(actorOf('scope_change_approved')).toBe(party.homeownerUserId);
    expect(actorOf('customer_signed_off')).toBe(STAFF);
    expect(payload(all, 'scope_change_approved')).toMatchObject({
      scope_change_id: change.id,
      decided_by_user_id: party.homeownerUserId,
      proposed_scope_version_id: change.proposed_scope_version_id,
    });
    expect(payload(all, 'scope_confirmed')).toMatchObject({
      version_number: 1,
      previous_scope_version_id: null,
      confirmed_by_technician_id: party.technicianId,
      // FIX-SVC-006 version 2 carries the total; FIX-TECH-021 D-1: every version is priced
      approved_total: TEST_PRICE.total,
    });
    const versionOf = (fact: string) =>
      all.find((r) => r.event_type === `fixora.service_execution.${fact}`)?.event_version;
    expect(versionOf('scope_confirmed')).toBe(2);
    expect(versionOf('scope_change_approved')).toBe(2);
    expect(versionOf('scope_change_requested')).toBe(1);
    const completion = await inTx((tx) => workOrderRepository.loadTechnicianCompletion(tx, id));
    expect(payload(all, 'work_completed')).toEqual({
      work_order_id: id,
      service_request_id: party.requestId,
      assignment_id: party.assignmentId,
      technician_id: party.technicianId,
      technician_completion_id: completion?.id,
      policy_decision_id: world.decisions.at(-1)?.decisionId,
      evidence_ids: [evidenceId],
      completed_at: completion?.completedAt.toISOString(),
    });
    expect(payload(all, 'part_installed')).toMatchObject({
      installed_part_id: partId,
      work_task_id: taskId,
      quantity: 1,
    });
    expect(payload(all, 'customer_signed_off')).toMatchObject({
      signed_off_by_user_id: party.homeownerUserId,
      recorded_for_homeowner: true,
    });
    // the visit moves (Fulfillment's facts) and the resume publish nothing of their own
    expect(all.filter((r) => r.aggregate_id === id)).toHaveLength(6);
  });

  test('atomicity: a command rolled back after it appended writes no event and no state', async () => {
    fresh();
    const party = seedAssignment(world, { appointmentState: 'ARRIVED' });
    const id = (await create(party)).aggregateId;
    await expect(
      inTx(async (tx) => {
        await app.commands.acceptWorkOrder(tx, asTech(party, id));
        throw new Error('a later statement of the same unit of work fails');
      }),
    ).rejects.toThrow('a later statement');
    expect(names(await eventsOf(id))).toEqual(['work_order_created']);
    const stored = await inTx((tx) => workOrderRepository.loadWorkOrder(tx, id));
    expect(stored?.state).toBe('CREATED');
  });

  test('atomicity: a failing append rolls the state change back', async () => {
    fresh();
    const party = seedAssignment(world, { appointmentState: 'ARRIVED' });
    const id = (await create(party)).aggregateId;
    const failing: Outbox = {
      ...outbox,
      append: () => Promise.reject(new Error('the outbox refused the event')),
    };
    const broken = composeFor(db(), world, { outbox: failing });
    await expect(
      inTx((tx) => broken.commands.acceptWorkOrder(tx, asTech(party, id))),
    ).rejects.toThrow('the outbox refused the event');
    const stored = await inTx((tx) => workOrderRepository.loadWorkOrder(tx, id));
    expect(stored).toMatchObject({ state: 'CREATED', version: 1 });
    expect(names(await eventsOf(id))).toEqual(['work_order_created']);
  });

  test('a replayed operation and a refused command append nothing', async () => {
    fresh();
    const party = seedAssignment(world, { appointmentState: 'UNSCHEDULED' });
    const id = (await create(party)).aggregateId;
    const operationId = op();
    const accept = () =>
      inTx((tx) =>
        app.commands.acceptWorkOrder(tx, {
          actor: user(party.technicianUserId),
          operationId,
          workOrderId: id,
        }),
      );
    expect((await accept()).outcome).toBe('changed');
    expect((await accept()).outcome).toBe('unchanged');
    // a creation replayed for the same assignment is the same work order, no second event
    expect((await create(party)).outcome).toBe('unchanged');
    // StartWork before the visit has arrived is refused: nothing is written, nothing published
    await expect(inTx((tx) => app.commands.startWork(tx, asTech(party, id)))).rejects.toMatchObject(
      { code: 'SERVICE_INVALID_STATE_TRANSITION' },
    );
    expect(names(await eventsOf(id))).toEqual(['work_order_accepted', 'work_order_created']);
  });
});
