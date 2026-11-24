import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { createMemorySink } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type {
  NewCustomerSignoff,
  NewInstalledPart,
  NewServiceOutcome,
  NewTechnicianCompletion,
  NewTechnicianFinding,
  NewWorkTask,
} from '../../domain/aggregates/model.js';
import { operationRepository } from './operation-repository.js';
import {
  NEEDLE_SERIAL,
  NEEDLE_TEXT,
  at,
  constraintOf,
  createWorkOrder,
  createWorkOrderWithScope,
  later,
  newId,
  refusal,
  rejection,
  useTestDatabase,
} from './service.test-support.js';
import { workOrderRepository as repo } from './work-order-repository.js';

/**
 * AC-2 of FIX-SVC-001 against a real PostgreSQL: the WorkOrder aggregate repository, the root and
 * every child, with the guards of decisions D-2, D-5 to D-12 and D-16 to D-17 each broken once.
 * Since review M2 every child write is taken under the work-order version.
 */
const sink = createMemorySink();

/** The stored work-order version, so a child write is taken under the version a command would read. */
const current = async (tx: Transaction, id: string): Promise<number> =>
  (await repo.loadWorkOrder(tx, id))?.version ?? 1;

/** Child writes at the current version, returning the row (the version handling has its own test). */
const add = {
  finding: async (tx: Transaction, id: string, input: NewTechnicianFinding) =>
    (await repo.appendFinding(tx, id, await current(tx, id), input)).finding,
  task: async (tx: Transaction, id: string, input: NewWorkTask) =>
    (await repo.appendWorkTask(tx, id, await current(tx, id), input)).workTask,
  part: async (tx: Transaction, id: string, input: NewInstalledPart) =>
    (await repo.appendInstalledPart(tx, id, await current(tx, id), input)).installedPart,
  completion: async (tx: Transaction, id: string, input: NewTechnicianCompletion) =>
    (await repo.recordTechnicianCompletion(tx, id, await current(tx, id), input)).completion,
  signoff: async (tx: Transaction, id: string, input: NewCustomerSignoff) =>
    (await repo.recordCustomerSignoff(tx, id, await current(tx, id), input)).signoff,
  outcome: async (tx: Transaction, id: string, input: NewServiceOutcome) =>
    (await repo.appendServiceOutcome(tx, id, await current(tx, id), input)).outcome,
};

describe('FIX-SVC-001: the WorkOrder aggregate', () => {
  const { inTx, db } = useTestDatabase(testing, { beforeAll, afterAll }, sink);
  /** A raw statement in its own transaction, for the guards a repository never lets through. */
  const direct = (sql: string, params: readonly unknown[] = []) =>
    refusal(inTx((tx) => tx.query(sql, params as never[])));

  describe('the root (D-2, D-4, D-17)', () => {
    test('a work order is created, loaded by id and by assignment, in CREATED at version 1', async () => {
      const created = await inTx((tx) => createWorkOrder(tx));
      expect(created).toMatchObject({ state: 'CREATED', version: 1 });
      expect(Object.isFrozen(created)).toBe(true);
      expect(await inTx((tx) => repo.loadWorkOrder(tx, created.id))).toEqual(created);
      expect(await inTx((tx) => repo.loadWorkOrderByAssignment(tx, created.assignmentId))).toEqual(
        created,
      );
      expect(await inTx((tx) => repo.loadWorkOrder(tx, newId()))).toBeUndefined();
    });

    test('one work order per assignment: a second is SERVICE_WRITE_CONFLICT and writes nothing', async () => {
      const first = await inTx((tx) => createWorkOrder(tx));
      expect(
        await refusal(inTx((tx) => createWorkOrder(tx, { assignmentId: first.assignmentId }))),
      ).toEqual({ code: 'SERVICE_WRITE_CONFLICT', constraint: 'work_orders_assignment_key' });
      expect(await inTx((tx) => repo.loadWorkOrderByAssignment(tx, first.assignmentId))).toEqual(
        first,
      );
    });

    test('a save moves the state under the version; a stale save is VERSION_CONFLICT; state_changed_at moves only with the state', async () => {
      const created = await inTx((tx) => createWorkOrder(tx));
      // state_changed_at compared in SQL at full (microsecond) precision: a JavaScript Date keeps
      // milliseconds only, so two transactions in the same millisecond would compare equal there
      const instant = (id: string) =>
        inTx(
          async (tx) =>
            (
              await tx.query<{ at: string }>(
                'SELECT state_changed_at::text AS at FROM service.work_orders WHERE id = $1',
                [id],
              )
            ).rows[0]?.at,
        );
      const createdAt = await instant(created.id);
      const accepted = await inTx((tx) =>
        repo.saveWorkOrder(tx, { id: created.id, state: 'ACCEPTED', version: 1 }),
      );
      expect(accepted).toMatchObject({ state: 'ACCEPTED', version: 2 });
      const moved = await inTx(
        async (tx) =>
          (
            await tx.query<{ moved: boolean }>(
              'SELECT state_changed_at > $2::timestamptz AS moved FROM service.work_orders WHERE id = $1',
              [created.id, createdAt ?? null],
            )
          ).rows[0]?.moved,
      );
      expect(createdAt).toBeDefined();
      expect(moved).toBe(true);
      const same = await inTx((tx) =>
        repo.saveWorkOrder(tx, { id: created.id, state: 'ACCEPTED', version: 2 }),
      );
      expect(same.version).toBe(3);
      expect(same.stateChangedAt).toEqual(accepted.stateChangedAt);
      const stale = await refusal(
        inTx((tx) => repo.saveWorkOrder(tx, { id: created.id, state: 'TECH_REVIEW', version: 1 })),
      );
      expect(stale.code).toBe('VERSION_CONFLICT');
      expect((await inTx((tx) => repo.loadWorkOrder(tx, created.id)))?.state).toBe('ACCEPTED');
      expect(
        (
          await refusal(
            inTx((tx) => repo.saveWorkOrder(tx, { id: newId(), state: 'ACCEPTED', version: 1 })),
          )
        ).code,
      ).toBe('SERVICE_WORK_ORDER_NOT_FOUND');
      await expect(
        inTx((tx) =>
          repo.saveWorkOrder(tx, { id: created.id, state: 'DONE' as never, version: 3 }),
        ),
      ).rejects.toThrow(TypeError);
    });

    test('two racing saves at one version: exactly one wins', async () => {
      const created = await inTx((tx) => createWorkOrder(tx));
      const outcomes = await Promise.allSettled(
        (['ACCEPTED', 'CANCELLED'] as const).map((state) =>
          db().transaction((tx) => repo.saveWorkOrder(tx, { id: created.id, state, version: 1 })),
        ),
      );
      expect(outcomes.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
      expect((await inTx((tx) => repo.loadWorkOrder(tx, created.id)))?.version).toBe(2);
    });

    test('every state of specification section 5 is storable; anything else is refused by the CHECK', async () => {
      const created = await inTx((tx) => createWorkOrder(tx));
      expect(
        await direct(`UPDATE service.work_orders SET state = 'DISPUTED' WHERE id = $1`, [
          created.id,
        ]),
      ).toMatchObject({ constraint: 'work_orders_state_check' });
    });

    test('identity columns are fixed and rows are never deleted (D-12)', async () => {
      const created = await inTx((tx) => createWorkOrder(tx));
      for (const column of ['service_request_id', 'assignment_id', 'technician_id']) {
        expect(
          await direct(`UPDATE service.work_orders SET ${column} = $2 WHERE id = $1`, [
            created.id,
            newId(),
          ]),
          column,
        ).toMatchObject({ constraint: 'work_orders_identity_fixed' });
      }
      expect(
        await direct('DELETE FROM service.work_orders WHERE id = $1', [created.id]),
      ).toMatchObject({ constraint: 'work_orders_no_delete' });
      // the named table's own trigger fires first, before any table the cascade reaches
      expect(await direct('TRUNCATE service.work_orders CASCADE')).toEqual({
        code: 'DATABASE_CONSTRAINT_VIOLATION',
        constraint: 'work_orders_no_delete',
      });
    });
  });

  describe('every child write is under the work-order version (review M2)', () => {
    test('each child kind bumps the version, and at a stale version is VERSION_CONFLICT and writes nothing', async () => {
      const { workOrder, scope } = await inTx((tx) => createWorkOrderWithScope(tx));
      const technicianId = workOrder.technicianId;
      let version = workOrder.version;
      // each kind is written once at the current version, then once at the stale one
      const kinds: readonly (readonly [
        string,
        (expected: number) => Promise<{ readonly workOrderVersion: number }>,
        () => Promise<number>,
      ])[] = [
        [
          'finding',
          (v) =>
            inTx((tx) =>
              repo.appendFinding(tx, workOrder.id, v, {
                technicianId,
                description: 'A finding.',
                observedAt: at,
              }),
            ),
          async () => (await inTx((tx) => repo.listFindings(tx, workOrder.id))).length,
        ],
        [
          'confirmation',
          (v) =>
            inTx((tx) =>
              repo.confirmScopeVersion(tx, workOrder.id, v, {
                scopeVersionId: scope.id,
                confirmedByTechnicianId: technicianId,
                confirmedAt: at,
              }),
            ),
          async () => (await inTx((tx) => repo.listScopeConfirmations(tx, workOrder.id))).length,
        ],
        [
          'task',
          (v) =>
            inTx((tx) =>
              repo.appendWorkTask(tx, workOrder.id, v, {
                scopeVersionId: scope.id,
                description: 'A task.',
                performedByTechnicianId: technicianId,
                completedAt: at,
              }),
            ),
          async () => (await inTx((tx) => repo.listWorkTasks(tx, workOrder.id))).length,
        ],
        [
          'part',
          (v) =>
            inTx((tx) =>
              repo.appendInstalledPart(tx, workOrder.id, v, {
                description: 'A part.',
                quantity: 1,
                installedByTechnicianId: technicianId,
                installedAt: at,
              }),
            ),
          async () => (await inTx((tx) => repo.listInstalledParts(tx, workOrder.id))).length,
        ],
        [
          'outcome',
          (v) =>
            inTx((tx) =>
              repo.appendServiceOutcome(tx, workOrder.id, v, {
                outcomeCode: 'RESOLVED',
                recordedByActorId: newId(),
                recordedAt: at,
              }),
            ),
          async () => (await inTx((tx) => repo.listServiceOutcomes(tx, workOrder.id))).length,
        ],
      ];
      for (const [kind, write, count] of kinds) {
        const written = await write(version);
        expect(written.workOrderVersion, kind).toBe(version + 1);
        const stored = await count();
        expect((await refusal(write(version))).code, kind).toBe('VERSION_CONFLICT');
        expect(await count(), kind).toBe(stored);
        version = written.workOrderVersion;
      }
      // completion and sign-off are one each, so the stale write comes first
      const completionAt = (v: number) =>
        inTx((tx) =>
          repo.recordTechnicianCompletion(tx, workOrder.id, v, {
            completedByTechnicianId: technicianId,
            completedAt: at,
          }),
        );
      expect((await refusal(completionAt(version - 1))).code).toBe('VERSION_CONFLICT');
      expect(await inTx((tx) => repo.loadTechnicianCompletion(tx, workOrder.id))).toBeUndefined();
      const { completion, workOrderVersion } = await completionAt(version);
      expect(workOrderVersion).toBe(version + 1);
      version = workOrderVersion;
      const signoffAt = (v: number) =>
        inTx((tx) =>
          repo.recordCustomerSignoff(tx, workOrder.id, v, {
            technicianCompletionId: completion.id,
            signedOffByUserId: newId(),
            signedOffAt: at,
          }),
        );
      expect((await refusal(signoffAt(version - 1))).code).toBe('VERSION_CONFLICT');
      expect(await inTx((tx) => repo.loadCustomerSignoff(tx, workOrder.id))).toBeUndefined();
      expect((await signoffAt(version)).workOrderVersion).toBe(version + 1);
    });

    test('a child write that races a state move at one version: exactly one wins', async () => {
      const workOrder = await inTx((tx) => createWorkOrder(tx));
      const outcomes = await Promise.allSettled([
        db().transaction((tx) =>
          repo.saveWorkOrder(tx, { id: workOrder.id, state: 'CANCELLED', version: 1 }),
        ),
        db().transaction((tx) =>
          repo.appendFinding(tx, workOrder.id, 1, {
            technicianId: workOrder.technicianId,
            description: 'Written while the order was being cancelled.',
            observedAt: at,
          }),
        ),
      ]);
      expect(outcomes.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
      expect((await inTx((tx) => repo.loadWorkOrder(tx, workOrder.id)))?.version).toBe(2);
    });

    test('a child of an unknown work order is SERVICE_WORK_ORDER_NOT_FOUND', async () => {
      expect(
        (
          await refusal(
            inTx((tx) =>
              repo.appendFinding(tx, newId(), 1, {
                technicianId: newId(),
                description: 'Nowhere.',
                observedAt: at,
              }),
            ),
          )
        ).code,
      ).toBe('SERVICE_WORK_ORDER_NOT_FOUND');
    });
  });

  describe('technician findings (invariant 1, D-5, D-6)', () => {
    test('a finding is appended technician-confirmed, listed, and corrected by a superseding row once', async () => {
      const workOrder = await inTx((tx) => createWorkOrder(tx));
      const first = await inTx((tx) =>
        add.finding(tx, workOrder.id, {
          technicianId: workOrder.technicianId,
          description: 'The condensate line is blocked.',
          observedAt: at,
        }),
      );
      expect(first).toMatchObject({
        sourceType: 'TECHNICIAN_CONFIRMED',
        supersedesFindingId: null,
      });
      const correction = await inTx((tx) =>
        add.finding(tx, workOrder.id, {
          technicianId: workOrder.technicianId,
          description: 'The condensate line and the trap are blocked.',
          observedAt: later(5),
          supersedesFindingId: first.id,
        }),
      );
      expect((await inTx((tx) => repo.listFindings(tx, workOrder.id))).map((f) => f.id)).toEqual([
        first.id,
        correction.id,
      ]);
      expect(
        await refusal(
          inTx((tx) =>
            add.finding(tx, workOrder.id, {
              technicianId: workOrder.technicianId,
              description: 'A second correction of the same finding.',
              observedAt: later(6),
              supersedesFindingId: first.id,
            }),
          ),
        ),
      ).toEqual({
        code: 'SERVICE_WRITE_CONFLICT',
        constraint: 'technician_findings_supersedes_key',
      });
    });

    test('a finding by anyone but the work order technician, or superseding another order, is refused', async () => {
      const workOrder = await inTx((tx) => createWorkOrder(tx));
      const other = await inTx((tx) => createWorkOrder(tx));
      const otherFinding = await inTx((tx) =>
        add.finding(tx, other.id, {
          technicianId: other.technicianId,
          description: 'Another home.',
          observedAt: at,
        }),
      );
      expect(
        await refusal(
          inTx((tx) =>
            add.finding(tx, workOrder.id, {
              technicianId: newId(),
              description: 'Not the assigned technician.',
              observedAt: at,
            }),
          ),
        ),
      ).toEqual({
        code: 'SERVICE_WRITE_REJECTED',
        constraint: 'technician_findings_work_order_technician_fkey',
      });
      expect(
        await refusal(
          inTx((tx) =>
            add.finding(tx, workOrder.id, {
              technicianId: workOrder.technicianId,
              description: 'Supersedes a finding of another work order.',
              observedAt: at,
              supersedesFindingId: otherFinding.id,
            }),
          ),
        ),
      ).toMatchObject({ constraint: 'technician_findings_supersedes_fkey' });
    });

    test('the table cannot hold an AI hypothesis, a self-superseding row, blank text, control characters or over-long text', async () => {
      const workOrder = await inTx((tx) => createWorkOrder(tx));
      const insert = (sourceType: string, description: string, id = newId(), supersedes?: string) =>
        direct(
          `INSERT INTO service.technician_findings
             (id, work_order_id, technician_id, source_type, description, observed_at, supersedes_finding_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            id,
            workOrder.id,
            workOrder.technicianId,
            sourceType,
            description,
            at,
            supersedes ?? null,
          ],
        );
      expect(await insert('AI_INFERRED', 'From the AI brief.')).toMatchObject({
        constraint: 'technician_findings_source_type_check',
      });
      expect(await insert('TECHNICIAN_CONFIRMED', 'bell\u0007')).toMatchObject({
        constraint: 'technician_findings_description_check',
      });
      // review m9: a row of whitespace is not text
      expect(await insert('TECHNICIAN_CONFIRMED', ' \n\t ')).toMatchObject({
        constraint: 'technician_findings_description_check',
      });
      expect(await insert('TECHNICIAN_CONFIRMED', 'a'.repeat(4001))).toMatchObject({
        constraint: 'technician_findings_description_check',
      });
      const id = newId();
      expect(await insert('TECHNICIAN_CONFIRMED', 'Myself.', id, id)).toMatchObject({
        constraint: 'technician_findings_supersedes_self_check',
      });
      for (const description of ['', '   ']) {
        await expect(
          inTx((tx) =>
            add.finding(tx, workOrder.id, {
              technicianId: workOrder.technicianId,
              description,
              observedAt: at,
            }),
          ),
        ).rejects.toThrow(TypeError);
      }
    });
  });

  describe('scope versions and confirmations (invariant 2, D-7)', () => {
    test('versions are numbered from 1 under the work-order version, each based on an earlier one', async () => {
      const { workOrder, scope } = await inTx((tx) => createWorkOrderWithScope(tx));
      expect(scope).toMatchObject({ versionNumber: 1, basedOnScopeVersionId: null });
      expect(workOrder.version).toBe(2);
      const second = await inTx((tx) =>
        repo.appendScopeVersion(tx, workOrder.id, workOrder.version, {
          basedOnScopeVersionId: scope.id,
          workDescription: 'Clear the line and replace the trap.',
          authoredByTechnicianId: workOrder.technicianId,
        }),
      );
      expect(second.scopeVersion).toMatchObject({
        versionNumber: 2,
        basedOnScopeVersionId: scope.id,
      });
      expect(second.workOrderVersion).toBe(3);
      expect(
        (await inTx((tx) => repo.listScopeVersions(tx, workOrder.id))).map((v) => v.versionNumber),
      ).toEqual([1, 2]);
      expect(await inTx((tx) => repo.loadScopeVersion(tx, scope.id))).toEqual(scope);
    });

    test('a stale work-order version is VERSION_CONFLICT and appends nothing', async () => {
      const { workOrder, scope } = await inTx((tx) => createWorkOrderWithScope(tx));
      const stale = await refusal(
        inTx((tx) =>
          repo.appendScopeVersion(tx, workOrder.id, 1, {
            basedOnScopeVersionId: scope.id,
            workDescription: 'Written against an old read.',
            authoredByTechnicianId: workOrder.technicianId,
          }),
        ),
      );
      expect(stale.code).toBe('VERSION_CONFLICT');
      expect(await inTx((tx) => repo.listScopeVersions(tx, workOrder.id))).toHaveLength(1);
    });

    test('three racing appends at one work-order version: exactly one version 2 exists', async () => {
      const { workOrder, scope } = await inTx((tx) => createWorkOrderWithScope(tx));
      const outcomes = await Promise.allSettled(
        [1, 2, 3].map((n) =>
          db().transaction((tx) =>
            repo.appendScopeVersion(tx, workOrder.id, workOrder.version, {
              basedOnScopeVersionId: scope.id,
              workDescription: `Racer ${String(n)}.`,
              authoredByTechnicianId: workOrder.technicianId,
            }),
          ),
        ),
      );
      expect(outcomes.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
      expect(
        (await inTx((tx) => repo.listScopeVersions(tx, workOrder.id))).map((v) => v.versionNumber),
      ).toEqual([1, 2]);
    });

    test('the lineage holds: the first is based on none, a later one on a version of the same order, by its technician', async () => {
      const { workOrder, scope } = await inTx((tx) => createWorkOrderWithScope(tx));
      const other = await inTx((tx) => createWorkOrderWithScope(tx));
      const append = (basedOn: string | null, author = workOrder.technicianId) =>
        refusal(
          inTx(async (tx) =>
            repo.appendScopeVersion(tx, workOrder.id, await current(tx, workOrder.id), {
              basedOnScopeVersionId: basedOn,
              workDescription: 'A broken lineage.',
              authoredByTechnicianId: author,
            }),
          ),
        );
      expect(await append(null)).toMatchObject({ constraint: 'scope_versions_lineage_check' });
      expect(await append(other.scope.id)).toMatchObject({
        constraint: 'scope_versions_based_on_fkey',
      });
      expect(await append(scope.id, newId())).toMatchObject({
        constraint: 'scope_versions_work_order_technician_fkey',
      });
      const fresh = await inTx((tx) => createWorkOrder(tx));
      expect(
        await refusal(
          inTx((tx) =>
            repo.appendScopeVersion(tx, fresh.id, fresh.version, {
              basedOnScopeVersionId: scope.id,
              workDescription: 'A first version that claims a parent.',
              authoredByTechnicianId: fresh.technicianId,
            }),
          ),
        ),
      ).toMatchObject({ code: 'SERVICE_WRITE_REJECTED' });
      // a number is taken once per work order, even by a writer that skips the version check
      expect(
        await direct(
          `INSERT INTO service.scope_versions
             (work_order_id, version_number, work_description, authored_by_technician_id)
           VALUES ($1, 1, 'A second version 1.', $2)`,
          [workOrder.id, workOrder.technicianId],
        ),
      ).toMatchObject({ constraint: 'scope_versions_number_key' });
    });

    test("a version is confirmed once, by the technician, under the work-order version; another order's version and another technician are refused", async () => {
      const { workOrder, scope } = await inTx((tx) => createWorkOrderWithScope(tx));
      const other = await inTx((tx) => createWorkOrderWithScope(tx));
      expect(
        await refusal(
          inTx((tx) =>
            repo.confirmScopeVersion(tx, workOrder.id, workOrder.version, {
              scopeVersionId: scope.id,
              confirmedByTechnicianId: newId(),
              confirmedAt: later(1),
            }),
          ),
        ),
      ).toMatchObject({ constraint: 'scope_confirmations_work_order_technician_fkey' });
      const { confirmation, workOrderVersion } = await inTx((tx) =>
        repo.confirmScopeVersion(tx, workOrder.id, workOrder.version, {
          scopeVersionId: scope.id,
          confirmedByTechnicianId: workOrder.technicianId,
          confirmedAt: later(1),
        }),
      );
      expect(confirmation.scopeVersionId).toBe(scope.id);
      expect(workOrderVersion).toBe(workOrder.version + 1);
      expect(await inTx((tx) => repo.listScopeConfirmations(tx, workOrder.id))).toEqual([
        confirmation,
      ]);
      expect(
        await refusal(
          inTx((tx) =>
            repo.confirmScopeVersion(tx, workOrder.id, workOrderVersion, {
              scopeVersionId: scope.id,
              confirmedByTechnicianId: workOrder.technicianId,
              confirmedAt: later(2),
            }),
          ),
        ),
      ).toEqual({
        code: 'SERVICE_WRITE_CONFLICT',
        constraint: 'scope_confirmations_scope_version_key',
      });
      expect(
        await refusal(
          inTx((tx) =>
            repo.confirmScopeVersion(tx, workOrder.id, workOrderVersion, {
              scopeVersionId: other.scope.id,
              confirmedByTechnicianId: workOrder.technicianId,
              confirmedAt: later(2),
            }),
          ),
        ),
      ).toMatchObject({ constraint: 'scope_confirmations_scope_version_fkey' });
    });
  });

  describe('tasks, parts, completion, sign-off and outcomes (invariants 3 and 6, D-9 to D-11)', () => {
    test("a task names a scope version of its own work order, performed by that order's technician", async () => {
      const { workOrder, scope } = await inTx((tx) => createWorkOrderWithScope(tx));
      const other = await inTx((tx) => createWorkOrderWithScope(tx));
      const task = await inTx((tx) =>
        add.task(tx, workOrder.id, {
          scopeVersionId: scope.id,
          description: 'Cleared the condensate line.',
          performedByTechnicianId: workOrder.technicianId,
          completedAt: later(10),
        }),
      );
      expect(await inTx((tx) => repo.listWorkTasks(tx, workOrder.id))).toEqual([task]);
      expect(
        await refusal(
          inTx((tx) =>
            add.task(tx, workOrder.id, {
              scopeVersionId: other.scope.id,
              description: "Under another home's scope.",
              performedByTechnicianId: workOrder.technicianId,
              completedAt: later(10),
            }),
          ),
        ),
      ).toMatchObject({ constraint: 'work_tasks_scope_version_fkey' });
      expect(
        await refusal(
          inTx((tx) =>
            add.task(tx, workOrder.id, {
              scopeVersionId: scope.id,
              description: 'By someone else.',
              performedByTechnicianId: newId(),
              completedAt: later(10),
            }),
          ),
        ),
      ).toMatchObject({ constraint: 'work_tasks_work_order_technician_fkey' });
    });

    test('a part is appended with its identifiers, optionally under a task of its order, and corrected once within its order', async () => {
      const { workOrder, scope } = await inTx((tx) => createWorkOrderWithScope(tx));
      const other = await inTx((tx) => createWorkOrderWithScope(tx));
      const task = await inTx((tx) =>
        add.task(tx, workOrder.id, {
          scopeVersionId: scope.id,
          description: 'Replaced the trap.',
          performedByTechnicianId: workOrder.technicianId,
          completedAt: later(10),
        }),
      );
      const otherTask = await inTx((tx) =>
        add.task(tx, other.workOrder.id, {
          scopeVersionId: other.scope.id,
          description: 'Another home.',
          performedByTechnicianId: other.workOrder.technicianId,
          completedAt: later(10),
        }),
      );
      const otherPart = await inTx((tx) =>
        add.part(tx, other.workOrder.id, {
          description: 'Another home part',
          quantity: 1,
          installedByTechnicianId: other.workOrder.technicianId,
          installedAt: later(11),
        }),
      );
      const part = await inTx((tx) =>
        add.part(tx, workOrder.id, {
          workTaskId: task.id,
          description: 'Condensate trap',
          manufacturer: 'Acme',
          modelNumber: 'CT-100',
          serialNumber: 'SN-0001',
          quantity: 1,
          installedByTechnicianId: workOrder.technicianId,
          installedAt: later(11),
        }),
      );
      expect(part).toMatchObject({ quantity: 1, workTaskId: task.id, serialNumber: 'SN-0001' });
      const correction = await inTx((tx) =>
        add.part(tx, workOrder.id, {
          description: 'Condensate trap (corrected model)',
          modelNumber: 'CT-200',
          quantity: 1,
          installedByTechnicianId: workOrder.technicianId,
          installedAt: later(12),
          supersedesInstalledPartId: part.id,
        }),
      );
      expect(
        (await inTx((tx) => repo.listInstalledParts(tx, workOrder.id))).map((p) => p.id),
      ).toEqual([part.id, correction.id]);
      const refusedPart = (fields: Partial<NewInstalledPart>) =>
        refusal(
          inTx((tx) =>
            add.part(tx, workOrder.id, {
              description: 'A refused part.',
              quantity: 1,
              installedByTechnicianId: workOrder.technicianId,
              installedAt: later(13),
              ...fields,
            }),
          ),
        );
      expect(await refusedPart({ supersedesInstalledPartId: part.id })).toEqual({
        code: 'SERVICE_WRITE_CONFLICT',
        constraint: 'installed_parts_supersedes_key',
      });
      expect(await refusedPart({ workTaskId: otherTask.id })).toMatchObject({
        constraint: 'installed_parts_work_task_fkey',
      });
      expect(await refusedPart({ supersedesInstalledPartId: otherPart.id })).toMatchObject({
        constraint: 'installed_parts_supersedes_fkey',
      });
      expect(await refusedPart({ installedByTechnicianId: newId() })).toMatchObject({
        constraint: 'installed_parts_work_order_technician_fkey',
      });
      const selfId = newId();
      expect(
        await direct(
          `INSERT INTO service.installed_parts
             (id, work_order_id, description, quantity, installed_by_technician_id, installed_at,
              supersedes_installed_part_id)
           VALUES ($1, $2, 'Myself', 1, $3, $4, $1)`,
          [selfId, workOrder.id, workOrder.technicianId, at],
        ),
      ).toMatchObject({ constraint: 'installed_parts_supersedes_self_check' });
      expect(
        await direct(
          `INSERT INTO service.installed_parts
             (work_order_id, description, quantity, installed_by_technician_id, installed_at)
           VALUES ($1, 'Zero of them', 0, $2, $3)`,
          [workOrder.id, workOrder.technicianId, at],
        ),
      ).toMatchObject({ constraint: 'installed_parts_quantity_check' });
      await expect(
        inTx((tx) =>
          add.part(tx, workOrder.id, {
            description: 'Zero of them',
            quantity: 0,
            installedByTechnicianId: workOrder.technicianId,
            installedAt: at,
          }),
        ),
      ).rejects.toThrow(TypeError);
    });

    test("completion and sign-off are one each per work order; a sign-off names that order's completion", async () => {
      const workOrder = await inTx((tx) => createWorkOrder(tx));
      const other = await inTx((tx) => createWorkOrder(tx));
      expect(await inTx((tx) => repo.loadTechnicianCompletion(tx, workOrder.id))).toBeUndefined();
      const completion = await inTx((tx) =>
        add.completion(tx, workOrder.id, {
          completedByTechnicianId: workOrder.technicianId,
          completedAt: later(30),
        }),
      );
      const otherCompletion = await inTx((tx) =>
        add.completion(tx, other.id, {
          completedByTechnicianId: other.technicianId,
          completedAt: later(30),
        }),
      );
      expect(await inTx((tx) => repo.loadTechnicianCompletion(tx, workOrder.id))).toEqual(
        completion,
      );
      expect(
        await refusal(
          inTx((tx) =>
            add.completion(tx, workOrder.id, {
              completedByTechnicianId: workOrder.technicianId,
              completedAt: later(31),
            }),
          ),
        ),
      ).toEqual({
        code: 'SERVICE_WRITE_CONFLICT',
        constraint: 'technician_completions_work_order_key',
      });
      const fresh = await inTx((tx) => createWorkOrder(tx));
      expect(
        await refusal(
          inTx((tx) =>
            add.completion(tx, fresh.id, {
              completedByTechnicianId: newId(),
              completedAt: later(31),
            }),
          ),
        ),
      ).toMatchObject({ constraint: 'technician_completions_work_order_technician_fkey' });
      const homeowner = newId();
      const signoff = await inTx((tx) =>
        add.signoff(tx, workOrder.id, {
          technicianCompletionId: completion.id,
          signedOffByUserId: homeowner,
          signedOffAt: later(40),
        }),
      );
      expect(signoff.recordedByUserId).toBeNull();
      expect(await inTx((tx) => repo.loadCustomerSignoff(tx, workOrder.id))).toEqual(signoff);
      expect(
        await refusal(
          inTx((tx) =>
            add.signoff(tx, workOrder.id, {
              technicianCompletionId: completion.id,
              signedOffByUserId: homeowner,
              signedOffAt: later(41),
            }),
          ),
        ),
      ).toEqual({ code: 'SERVICE_WRITE_CONFLICT', constraint: 'customer_signoffs_work_order_key' });
      const unsigned = await inTx((tx) => createWorkOrder(tx));
      expect(
        await refusal(
          inTx((tx) =>
            add.signoff(tx, unsigned.id, {
              technicianCompletionId: otherCompletion.id,
              signedOffByUserId: homeowner,
              signedOffAt: later(41),
            }),
          ),
        ),
      ).toMatchObject({ constraint: 'customer_signoffs_completion_fkey' });
    });

    test('a person may record the sign-off for the homeowner (OD-W5-09): the recorder is kept and is never the signer', async () => {
      const recorder = newId();
      const homeowner = newId();
      const sign = async (recordedBy: string) =>
        inTx(async (tx) => {
          const workOrder = await createWorkOrder(tx);
          const completion = await add.completion(tx, workOrder.id, {
            completedByTechnicianId: workOrder.technicianId,
            completedAt: later(30),
          });
          return add.signoff(tx, workOrder.id, {
            technicianCompletionId: completion.id,
            signedOffByUserId: homeowner,
            recordedByUserId: recordedBy,
            signedOffAt: later(40),
          });
        });
      expect(await sign(recorder)).toMatchObject({
        signedOffByUserId: homeowner,
        recordedByUserId: recorder,
      });
      expect(await refusal(sign(homeowner))).toMatchObject({
        code: 'SERVICE_WRITE_REJECTED',
        constraint: 'customer_signoffs_recorded_by_check',
      });
    });

    test('outcomes are appended with opaque codes and corrected once within their order', async () => {
      const workOrder = await inTx((tx) => createWorkOrder(tx));
      const other = await inTx((tx) => createWorkOrder(tx));
      const actor = newId();
      const first = await inTx((tx) =>
        add.outcome(tx, workOrder.id, {
          outcomeCode: 'RESOLVED',
          recordedByActorId: actor,
          recordedAt: later(50),
        }),
      );
      expect(first.summary).toBeNull();
      const otherOutcome = await inTx((tx) =>
        add.outcome(tx, other.id, {
          outcomeCode: 'RESOLVED',
          recordedByActorId: actor,
          recordedAt: later(50),
        }),
      );
      const second = await inTx((tx) =>
        add.outcome(tx, workOrder.id, {
          outcomeCode: 'RESOLVED_WITH_FOLLOW_UP',
          summary: 'The trap should be checked in spring.',
          recordedByActorId: actor,
          recordedAt: later(51),
          supersedesOutcomeId: first.id,
        }),
      );
      expect(
        (await inTx((tx) => repo.listServiceOutcomes(tx, workOrder.id))).map((o) => o.id),
      ).toEqual([first.id, second.id]);
      expect(
        await direct(
          `INSERT INTO service.service_outcomes (work_order_id, outcome_code, recorded_by_actor_id, recorded_at)
           VALUES ($1, 'resolved', $2, $3)`,
          [workOrder.id, actor, at],
        ),
      ).toMatchObject({ constraint: 'service_outcomes_outcome_code_check' });
      const selfId = newId();
      expect(
        await direct(
          `INSERT INTO service.service_outcomes
             (id, work_order_id, outcome_code, recorded_by_actor_id, recorded_at, supersedes_outcome_id)
           VALUES ($1, $2, 'RESOLVED', $3, $4, $1)`,
          [selfId, workOrder.id, actor, at],
        ),
      ).toMatchObject({ constraint: 'service_outcomes_supersedes_self_check' });
      const refusedOutcome = (supersedesOutcomeId: string) =>
        refusal(
          inTx((tx) =>
            add.outcome(tx, workOrder.id, {
              outcomeCode: 'RESOLVED',
              recordedByActorId: actor,
              recordedAt: later(52),
              supersedesOutcomeId,
            }),
          ),
        );
      expect(await refusedOutcome(first.id)).toEqual({
        code: 'SERVICE_WRITE_CONFLICT',
        constraint: 'service_outcomes_supersedes_key',
      });
      expect(await refusedOutcome(otherOutcome.id)).toMatchObject({
        constraint: 'service_outcomes_supersedes_fkey',
      });
    });
  });

  describe('history is append only (invariants 2 and 6, D-5, D-12)', () => {
    test("UPDATE, DELETE and TRUNCATE are refused on every history table, each by the table's own trigger", async () => {
      const { workOrder, scope } = await inTx((tx) => createWorkOrderWithScope(tx));
      await inTx(async (tx) => {
        await add.finding(tx, workOrder.id, {
          technicianId: workOrder.technicianId,
          description: 'A finding.',
          observedAt: at,
        });
        await repo.confirmScopeVersion(tx, workOrder.id, await current(tx, workOrder.id), {
          scopeVersionId: scope.id,
          confirmedByTechnicianId: workOrder.technicianId,
          confirmedAt: at,
        });
        const task = await add.task(tx, workOrder.id, {
          scopeVersionId: scope.id,
          description: 'A task.',
          performedByTechnicianId: workOrder.technicianId,
          completedAt: at,
        });
        await add.part(tx, workOrder.id, {
          workTaskId: task.id,
          description: 'A part.',
          quantity: 2,
          installedByTechnicianId: workOrder.technicianId,
          installedAt: at,
        });
        const completion = await add.completion(tx, workOrder.id, {
          completedByTechnicianId: workOrder.technicianId,
          completedAt: at,
        });
        await add.signoff(tx, workOrder.id, {
          technicianCompletionId: completion.id,
          signedOffByUserId: newId(),
          signedOffAt: at,
        });
        await add.outcome(tx, workOrder.id, {
          outcomeCode: 'RESOLVED',
          recordedByActorId: newId(),
          recordedAt: at,
        });
      });
      for (const table of [
        'technician_findings',
        'scope_versions',
        'scope_confirmations',
        'work_tasks',
        'installed_parts',
        'technician_completions',
        'customer_signoffs',
        'service_outcomes',
      ]) {
        const where = 'WHERE work_order_id = $1';
        const refused = {
          code: 'DATABASE_CONSTRAINT_VIOLATION',
          constraint: `${table}_append_only`,
        };
        expect(
          await direct(`UPDATE service.${table} SET created_at = created_at ${where}`, [
            workOrder.id,
          ]),
          `${table} UPDATE`,
        ).toEqual(refused);
        expect(
          await direct(`DELETE FROM service.${table} ${where}`, [workOrder.id]),
          `${table} DELETE`,
        ).toEqual(refused);
        // CASCADE only so that a referenced table can be named; its own trigger fires first
        expect(await direct(`TRUNCATE service.${table} CASCADE`), `${table} TRUNCATE`).toEqual(
          refused,
        );
      }
    });
  });

  describe('the idempotency key (D-16)', () => {
    test('an operation id is recorded once per aggregate; a replay reads the earlier command', async () => {
      const aggregate = { type: 'WorkOrder' as const, id: newId() };
      const operationId = newId();
      expect(
        await inTx((tx) =>
          operationRepository.recordOperation(tx, aggregate, operationId, 'CreateWorkOrder'),
        ),
      ).toEqual({ recorded: true });
      expect(
        await inTx((tx) =>
          operationRepository.recordOperation(tx, aggregate, operationId, 'AcceptWorkOrder'),
        ),
      ).toEqual({ recorded: false });
      expect(await inTx((tx) => operationRepository.commandOf(tx, aggregate, operationId))).toBe(
        'CreateWorkOrder',
      );
      expect(
        await inTx((tx) =>
          operationRepository.commandOf(tx, { type: 'ScopeChange', id: aggregate.id }, operationId),
        ),
      ).toBeUndefined();
      await expect(
        inTx((tx) =>
          operationRepository.recordOperation(
            tx,
            { type: 'Assignment' as never, id: aggregate.id },
            operationId,
            'X',
          ),
        ),
      ).rejects.toThrow(TypeError);
    });
  });

  describe('observability (D-20)', () => {
    test("neither a stored nor a refused row puts a technician's text or a serial number in a log record", async () => {
      const workOrder = await inTx((tx) => createWorkOrder(tx));
      await inTx((tx) =>
        add.finding(tx, workOrder.id, {
          technicianId: workOrder.technicianId,
          description: `Stored ${NEEDLE_TEXT}`,
          observedAt: at,
        }),
      );
      // PostgreSQL quotes the failing row in the detail of a CHECK violation
      const refused = await rejection(
        inTx((tx) =>
          tx.query(
            `INSERT INTO service.technician_findings
               (work_order_id, technician_id, source_type, description, observed_at)
             VALUES ($1, $2, 'AI_INFERRED', $3, $4)`,
            [workOrder.id, workOrder.technicianId, `Refused ${NEEDLE_TEXT}`, at],
          ),
        ),
      );
      expect(constraintOf(refused)).toBe('technician_findings_source_type_check');
      await rejection(
        inTx((tx) =>
          tx.query(
            `INSERT INTO service.installed_parts
               (work_order_id, description, serial_number, quantity, installed_by_technician_id, installed_at)
             VALUES ($1, 'Part', $2, 0, $3, $4)`,
            [workOrder.id, NEEDLE_SERIAL, workOrder.technicianId, at],
          ),
        ),
      );
      const logged = JSON.stringify(sink.records);
      expect(sink.records.length).toBeGreaterThan(0);
      expect(logged).not.toContain(NEEDLE_TEXT);
      expect(logged).not.toContain(NEEDLE_SERIAL);
    });
  });
});
