import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { ScopeChange, ScopeVersion, WorkOrder } from '../../domain/aggregates/model.js';
import { scopeChangeRepository as repo } from './scope-change-repository.js';
import {
  createWorkOrderWithScope,
  later,
  newId,
  refusal,
  useTestDatabase,
} from './service.test-support.js';
import { workOrderRepository } from './work-order-repository.js';

/**
 * AC-2 of FIX-SVC-001 against a real PostgreSQL: the ScopeChange aggregate (decision D-8;
 * invariants 3 and 4). A stale decision conflicts and writes nothing, two racing decisions leave
 * exactly one, a decided change stays as decided, and a change names two distinct versions of its
 * own work order.
 */
describe('FIX-SVC-001: the ScopeChange aggregate', () => {
  const { inTx, db } = useTestDatabase(testing, { beforeAll, afterAll });
  const direct = (sql: string, params: readonly unknown[] = []) =>
    refusal(inTx((tx) => tx.query(sql, params as never[])));

  /** A work order with versions 1 and 2, and a pending change from 1 to 2. */
  async function pendingChange(tx: Transaction): Promise<{
    readonly workOrder: WorkOrder;
    readonly base: ScopeVersion;
    readonly proposed: ScopeVersion;
    readonly change: ScopeChange;
  }> {
    const { workOrder, scope } = await createWorkOrderWithScope(tx);
    const { scopeVersion } = await workOrderRepository.appendScopeVersion(
      tx,
      workOrder.id,
      workOrder.version,
      {
        basedOnScopeVersionId: scope.id,
        workDescription: 'Also replace the trap.',
        authoredByTechnicianId: workOrder.technicianId,
      },
    );
    const change = await repo.createScopeChange(tx, {
      workOrderId: workOrder.id,
      baseScopeVersionId: scope.id,
      proposedScopeVersionId: scopeVersion.id,
      requestedByTechnicianId: workOrder.technicianId,
      requestedAt: later(20),
    });
    return { workOrder, base: scope, proposed: scopeVersion, change };
  }

  test('a change is created PENDING at version 1, loaded and listed', async () => {
    const { workOrder, change } = await inTx(pendingChange);
    expect(change).toMatchObject({
      status: 'PENDING',
      version: 1,
      decidedAt: null,
      decidedByUserId: null,
    });
    expect(Object.isFrozen(change)).toBe(true);
    expect(await inTx((tx) => repo.loadScopeChange(tx, change.id))).toEqual(change);
    expect(await inTx((tx) => repo.listScopeChanges(tx, workOrder.id))).toEqual([change]);
    expect(await inTx((tx) => repo.loadScopeChange(tx, newId()))).toBeUndefined();
  });

  test('a decision is a compare-and-set: approved once, a stale decision is VERSION_CONFLICT and writes nothing (invariant 4)', async () => {
    const { change } = await inTx(pendingChange);
    const homeowner = newId();
    const approved = await inTx((tx) =>
      repo.decideScopeChange(tx, {
        id: change.id,
        status: 'APPROVED',
        decidedByUserId: homeowner,
        decidedAt: later(30),
        version: 1,
      }),
    );
    expect(approved).toMatchObject({
      status: 'APPROVED',
      version: 2,
      decidedByUserId: homeowner,
      decidedAt: later(30),
    });
    expect(approved.statusChangedAt.getTime()).toBeGreaterThan(change.statusChangedAt.getTime());
    const stale = await refusal(
      inTx((tx) =>
        repo.decideScopeChange(tx, {
          id: change.id,
          status: 'REJECTED',
          decidedByUserId: homeowner,
          decidedAt: later(31),
          version: 1,
        }),
      ),
    );
    expect(stale.code).toBe('VERSION_CONFLICT');
    expect(await inTx((tx) => repo.loadScopeChange(tx, change.id))).toEqual(approved);
  });

  test('a decided change stays as decided, even at its current version', async () => {
    const { change } = await inTx(pendingChange);
    const rejected = await inTx((tx) =>
      repo.decideScopeChange(tx, {
        id: change.id,
        status: 'REJECTED',
        decidedByUserId: newId(),
        decidedAt: later(30),
        version: 1,
      }),
    );
    expect(
      await refusal(
        inTx((tx) =>
          repo.decideScopeChange(tx, {
            id: change.id,
            status: 'APPROVED',
            decidedByUserId: newId(),
            decidedAt: later(31),
            version: rejected.version,
          }),
        ),
      ),
    ).toEqual({ code: 'SERVICE_WRITE_CONFLICT', constraint: 'scope_changes_decided_fixed' });
    expect(
      await direct(
        `UPDATE service.scope_changes SET status = 'PENDING', decided_at = NULL,
        decided_by_user_id = NULL WHERE id = $1`,
        [change.id],
      ),
    ).toMatchObject({ constraint: 'scope_changes_decided_fixed' });
  });

  test('two racing decisions at one version: exactly one is stored', async () => {
    const { change } = await inTx(pendingChange);
    const outcomes = await Promise.allSettled(
      (['APPROVED', 'REJECTED'] as const).map((status) =>
        db().transaction((tx) =>
          repo.decideScopeChange(tx, {
            id: change.id,
            status,
            decidedByUserId: newId(),
            decidedAt: later(30),
            version: 1,
          }),
        ),
      ),
    );
    expect(outcomes.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
    expect((await inTx((tx) => repo.loadScopeChange(tx, change.id)))?.version).toBe(2);
  });

  test('PENDING is not a decision; an unknown change is SERVICE_SCOPE_CHANGE_NOT_FOUND', async () => {
    const { change } = await inTx(pendingChange);
    await expect(
      inTx((tx) =>
        repo.decideScopeChange(tx, {
          id: change.id,
          status: 'PENDING' as never,
          decidedByUserId: newId(),
          decidedAt: later(30),
          version: 1,
        }),
      ),
    ).rejects.toThrow(TypeError);
    expect(
      (
        await refusal(
          inTx((tx) =>
            repo.decideScopeChange(tx, {
              id: newId(),
              status: 'APPROVED',
              decidedByUserId: newId(),
              decidedAt: later(30),
              version: 1,
            }),
          ),
        )
      ).code,
    ).toBe('SERVICE_SCOPE_CHANGE_NOT_FOUND');
  });

  test('one pending change per work order (OD-W5-06): a second is SERVICE_SCOPE_CHANGE_PENDING; once decided, a new one is accepted', async () => {
    const { workOrder, proposed, change } = await inTx(pendingChange);
    const appendVersion = (basedOn: string) =>
      inTx(async (tx) => {
        const current = await workOrderRepository.loadWorkOrder(tx, workOrder.id);
        return (
          await workOrderRepository.appendScopeVersion(tx, workOrder.id, current?.version ?? 0, {
            basedOnScopeVersionId: basedOn,
            workDescription: 'A further change.',
            authoredByTechnicianId: workOrder.technicianId,
          })
        ).scopeVersion;
      });
    const third = await appendVersion(proposed.id);
    const request = () =>
      inTx((tx) =>
        repo.createScopeChange(tx, {
          workOrderId: workOrder.id,
          baseScopeVersionId: proposed.id,
          proposedScopeVersionId: third.id,
          requestedByTechnicianId: workOrder.technicianId,
          requestedAt: later(25),
        }),
      );
    expect(await refusal(request())).toEqual({
      code: 'SERVICE_SCOPE_CHANGE_PENDING',
      constraint: 'scope_changes_one_pending_per_work_order_key',
    });
    expect(await inTx((tx) => repo.listScopeChanges(tx, workOrder.id))).toEqual([change]);
    await inTx((tx) =>
      repo.decideScopeChange(tx, {
        id: change.id,
        status: 'REJECTED',
        decidedByUserId: newId(),
        decidedAt: later(26),
        version: 1,
      }),
    );
    expect(await request()).toMatchObject({ status: 'PENDING', proposedScopeVersionId: third.id });
    // another work order's pending change is independent
    expect((await inTx(pendingChange)).change.status).toBe('PENDING');
  });

  test('a change names two distinct versions of its own work order, by its technician; a proposed version is in one change', async () => {
    const { workOrder, base, proposed, change } = await inTx(pendingChange);
    const other = await inTx((tx) => createWorkOrderWithScope(tx));
    // decided first, so that the one-pending rule does not answer before the rule under test
    await inTx((tx) =>
      repo.decideScopeChange(tx, {
        id: change.id,
        status: 'REJECTED',
        decidedByUserId: newId(),
        decidedAt: later(21),
        version: 1,
      }),
    );
    const create = (fields: {
      readonly baseScopeVersionId?: string;
      readonly proposedScopeVersionId?: string;
      readonly requestedByTechnicianId?: string;
    }) =>
      refusal(
        inTx((tx) =>
          repo.createScopeChange(tx, {
            workOrderId: workOrder.id,
            baseScopeVersionId: fields.baseScopeVersionId ?? base.id,
            proposedScopeVersionId: fields.proposedScopeVersionId ?? proposed.id,
            requestedByTechnicianId: fields.requestedByTechnicianId ?? workOrder.technicianId,
            requestedAt: later(21),
          }),
        ),
      );
    expect(await create({})).toEqual({
      code: 'SERVICE_WRITE_CONFLICT',
      constraint: 'scope_changes_proposed_key',
    });
    expect(await create({ proposedScopeVersionId: base.id })).toMatchObject({
      constraint: 'scope_changes_distinct_versions_check',
    });
    expect(await create({ proposedScopeVersionId: other.scope.id })).toMatchObject({
      constraint: 'scope_changes_proposed_fkey',
    });
    expect(
      await create({ baseScopeVersionId: other.scope.id, proposedScopeVersionId: base.id }),
    ).toMatchObject({ constraint: 'scope_changes_base_fkey' });
    const third = await inTx(async (tx) => {
      const current = await workOrderRepository.loadWorkOrder(tx, workOrder.id);
      return workOrderRepository.appendScopeVersion(tx, workOrder.id, current?.version ?? 0, {
        basedOnScopeVersionId: proposed.id,
        workDescription: 'A third version.',
        authoredByTechnicianId: workOrder.technicianId,
      });
    });
    expect(
      await create({
        baseScopeVersionId: proposed.id,
        proposedScopeVersionId: third.scopeVersion.id,
        requestedByTechnicianId: newId(),
      }),
    ).toMatchObject({ constraint: 'scope_changes_work_order_technician_fkey' });
  });

  test('a decision is finite and not before the request; what a change proposes is fixed; it is never deleted', async () => {
    const { change } = await inTx(pendingChange);
    expect(
      await direct(
        `UPDATE service.scope_changes SET status = 'APPROVED', decided_by_user_id = $2,
           decided_at = requested_at - interval '1 minute' WHERE id = $1`,
        [change.id, newId()],
      ),
    ).toMatchObject({ constraint: 'scope_changes_decision_check' });
    expect(
      await direct(`UPDATE service.scope_changes SET status = 'APPROVED' WHERE id = $1`, [
        change.id,
      ]),
    ).toMatchObject({ constraint: 'scope_changes_decision_check' });
    expect(
      await direct(
        `UPDATE service.scope_changes SET proposed_scope_version_id = base_scope_version_id,
           base_scope_version_id = proposed_scope_version_id WHERE id = $1`,
        [change.id],
      ),
    ).toMatchObject({ constraint: 'scope_changes_identity_fixed' });
    expect(
      await direct('DELETE FROM service.scope_changes WHERE id = $1', [change.id]),
    ).toMatchObject({ constraint: 'scope_changes_no_delete' });
    // CASCADE since the rejection-path migration (rejection_path_choices references a change): the table's own trigger fires first
    expect(await direct('TRUNCATE service.scope_changes CASCADE')).toEqual({
      code: 'DATABASE_CONSTRAINT_VIOLATION',
      constraint: 'scope_changes_no_delete',
    });
  });

  describe('the path after a rejection (FIX-SVC-002 review M3; migration `_service-rejection-path-and-completion-decision.sql`)', () => {
    async function rejectedChange(tx: Transaction) {
      const pending = await pendingChange(tx);
      const decided = await repo.decideScopeChange(tx, {
        id: pending.change.id,
        status: 'REJECTED',
        decidedByUserId: newId(),
        decidedAt: later(30),
        version: pending.change.version,
      });
      const workOrder = await workOrderRepository.loadWorkOrder(tx, pending.workOrder.id);
      if (workOrder === undefined) throw new Error('no work order');
      return { workOrder, change: decided };
    }

    test('recorded once per rejected change under the work-order version, confirmed once, never changed or deleted', async () => {
      const { workOrder, change } = await inTx(rejectedChange);
      const { choice, workOrderVersion } = await inTx((tx) =>
        workOrderRepository.recordRejectionPathChoice(tx, workOrder.id, workOrder.version, {
          scopeChangeId: change.id,
          choice: 'RESUME',
          chosenByTechnicianId: workOrder.technicianId,
          chosenAt: later(40),
        }),
      );
      expect(workOrderVersion).toBe(workOrder.version + 1);
      expect(choice).toMatchObject({ choice: 'RESUME', confirmedAt: null });
      // a second choice for the same change
      expect(
        await refusal(
          inTx((tx) =>
            workOrderRepository.recordRejectionPathChoice(tx, workOrder.id, workOrderVersion, {
              scopeChangeId: change.id,
              choice: 'CANCEL',
              chosenByTechnicianId: workOrder.technicianId,
              chosenAt: later(41),
            }),
          ),
        ),
      ).toMatchObject({
        code: 'SERVICE_WRITE_CONFLICT',
        constraint: 'rejection_path_choices_scope_change_key',
      });
      // a stale work-order version writes nothing
      expect(
        (
          await refusal(
            inTx((tx) =>
              workOrderRepository.confirmRejectionPathChoice(tx, workOrder.id, workOrder.version, {
                id: choice.id,
                confirmedByUserId: newId(),
                confirmedAt: later(50),
              }),
            ),
          )
        ).code,
      ).toBe('VERSION_CONFLICT');
      const confirmed = await inTx((tx) =>
        workOrderRepository.confirmRejectionPathChoice(tx, workOrder.id, workOrderVersion, {
          id: choice.id,
          confirmedByUserId: newId(),
          confirmedAt: later(50),
        }),
      );
      expect(confirmed.choice.confirmedAt).toEqual(later(50));
      expect(
        await direct(`UPDATE service.rejection_path_choices SET choice = 'CANCEL' WHERE id = $1`, [
          choice.id,
        ]),
      ).toMatchObject({ constraint: 'rejection_path_choices_fixed' });
      expect(
        await direct(
          `UPDATE service.rejection_path_choices SET confirmed_by_user_id = $2 WHERE id = $1`,
          [choice.id, newId()],
        ),
      ).toMatchObject({ constraint: 'rejection_path_choices_confirmation_fixed' });
      expect(
        await direct('DELETE FROM service.rejection_path_choices WHERE id = $1', [choice.id]),
      ).toMatchObject({ constraint: 'rejection_path_choices_no_delete' });
      expect(await direct('TRUNCATE service.rejection_path_choices')).toMatchObject({
        constraint: 'rejection_path_choices_no_delete',
      });
    });

    test('the chooser is the work order technician, the change of the same work order, the confirmation complete and not before the choice', async () => {
      const { workOrder, change } = await inTx(rejectedChange);
      const other = await inTx(rejectedChange);
      const insert = (fields: Record<string, unknown>) =>
        direct(
          `INSERT INTO service.rejection_path_choices
             (work_order_id, scope_change_id, choice, chosen_by_technician_id, chosen_at,
              confirmed_by_user_id, confirmed_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            fields.workOrderId ?? workOrder.id,
            fields.scopeChangeId ?? change.id,
            fields.choice ?? 'RESUME',
            fields.technicianId ?? workOrder.technicianId,
            fields.chosenAt ?? later(40),
            fields.confirmedBy ?? null,
            fields.confirmedAt ?? null,
          ],
        );
      expect(await insert({ technicianId: newId() })).toMatchObject({
        constraint: 'rejection_path_choices_work_order_technician_fkey',
      });
      expect(await insert({ scopeChangeId: other.change.id })).toMatchObject({
        constraint: 'rejection_path_choices_scope_change_fkey',
      });
      expect(await insert({ choice: 'MAYBE' })).toMatchObject({
        constraint: 'rejection_path_choices_choice_check',
      });
      expect(await insert({ confirmedBy: newId() })).toMatchObject({
        constraint: 'rejection_path_choices_confirmation_check',
      });
      expect(await insert({ confirmedBy: newId(), confirmedAt: later(10) })).toMatchObject({
        constraint: 'rejection_path_choices_confirmed_at_check',
      });
    });
  });
});
