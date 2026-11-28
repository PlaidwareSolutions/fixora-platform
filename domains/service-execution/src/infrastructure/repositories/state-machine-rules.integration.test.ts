import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { isAppError } from '@fixora/platform-errors';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { WorkOrder, WorkOrderChange } from '../../domain/aggregates/model.js';
import {
  prepareCustomerSignoff,
  prepareEvidence,
  prepareFinding,
  prepareInstalledPart,
  prepareScopeVersion,
  prepareServiceOutcome,
  prepareWorkTask,
} from '../../domain/state-machines/child-writes.js';
import type { ServiceActor } from '../../domain/state-machines/common.js';
import { confirmEvidenceUpload } from '../../domain/state-machines/evidence-operations.js';
import type { ScopeHistory } from '../../domain/state-machines/scope.js';
import { wouldBeScopePrice } from '../../domain/value-objects/price.js';
import {
  acceptWorkOrder,
  approveScopeChange,
  beginTechnicianReview,
  cancelAfterRejection,
  closeWorkOrder,
  completeWork,
  confirmScope,
  openCustomerReview,
  prepareWorkOrder,
  recordTechnicianArrived,
  recordTechnicianEnRoute,
  recordVisitScheduled,
  rejectScopeChange,
  requestScopeChange,
  resumeApprovedWork,
  startWork,
} from '../../domain/state-machines/work-order-operations.js';
import type { EvidenceKind } from '../../domain/value-objects/vocabulary.js';
import { completionEvidenceRepository as evidenceRepo } from './completion-evidence-repository.js';
import { scopeChangeRepository as changeRepo } from './scope-change-repository.js';
import { appRejection, later, newId, useTestDatabase } from './service.test-support.js';
import { workOrderRepository as repo } from './work-order-repository.js';

/**
 * AC-1 and AC-3 of FIX-SVC-003 against a real PostgreSQL: the rules composed with the FIX-SVC-001
 * repositories the way FIX-SVC-002 will (plan section 8), the full path to CLOSED and to CANCELLED,
 * and the concurrency-sensitive moves decided by the compare-and-set and the partial unique indexes:
 * exactly one of two racing decisions, two racing requests, two racing creations; a child write
 * racing a state move. The glue below is test code; FIX-SVC-002 owns the real commands.
 */
describe('FIX-SVC-003: the state machine on real rows', () => {
  const { inTx, db } = useTestDatabase(testing, { beforeAll, afterAll });

  const person = (): ServiceActor => ({ kind: 'PERSON', userId: newId() });
  const techOf = (w: WorkOrder): ServiceActor => ({
    kind: 'TECHNICIAN',
    technicianId: w.technicianId,
  });
  const fact = (w: WorkOrder) => ({
    visit: { assignmentId: w.assignmentId, appointmentId: newId(), appointmentState: 'ARRIVED' },
  });
  const kindPath: Record<EvidenceKind, string> = {
    BEFORE: 'before',
    AFTER: 'after',
    SCOPE_CHANGE: 'scope-change',
    COMPLETION: 'completion',
  };

  const load = async (tx: Transaction, id: string): Promise<WorkOrder> => {
    const w = await repo.loadWorkOrder(tx, id);
    if (w === undefined) throw new Error('missing work order');
    return w;
  };
  const scopeOf = async (tx: Transaction, id: string): Promise<ScopeHistory> => ({
    versions: await repo.listScopeVersions(tx, id),
    confirmations: await repo.listScopeConfirmations(tx, id),
    changes: await changeRepo.listScopeChanges(tx, id),
  });
  const save = (tx: Transaction, change: WorkOrderChange) => repo.saveWorkOrder(tx, change);

  /** A fresh work order through the rule; `serviceRequestId` reused to test the one-open index. */
  const create = (tx: Transaction, serviceRequestId = newId()) =>
    repo.createWorkOrder(
      tx,
      prepareWorkOrder({ serviceRequestId, assignmentId: newId(), technicianId: newId() }, []),
    );

  /** CREATED to IN_PROGRESS with v1 confirmed, through the operations. */
  async function inProgress(tx: Transaction, serviceRequestId?: string): Promise<WorkOrder> {
    let w = await create(tx, serviceRequestId);
    w = await save(tx, acceptWorkOrder(w, { actor: techOf(w) }).change);
    w = await save(tx, beginTechnicianReview(w).change);
    const finding = prepareFinding(w, {
      actor: techOf(w),
      description: 'The condensate line is blocked.',
      observedAt: later(1),
      findings: [],
    });
    await repo.appendFinding(tx, w.id, finding.expectedVersion, finding.input);
    w = await load(tx, w.id);
    const draft = prepareScopeVersion(w, {
      actor: techOf(w),
      basedOnScopeVersionId: null,
      workDescription: 'Clear the condensate line.',
      price: wouldBeScopePrice(),
      scope: await scopeOf(tx, w.id),
    });
    const { scopeVersion } = await repo.appendScopeVersion(
      tx,
      w.id,
      draft.expectedVersion,
      draft.input,
    );
    w = await load(tx, w.id);
    const confirmed = confirmScope(w, {
      actor: techOf(w),
      scopeVersionId: scopeVersion.id,
      scope: await scopeOf(tx, w.id),
      confirmedAt: later(2),
    });
    w = await save(tx, confirmed.change);
    await repo.confirmScopeVersion(tx, w.id, w.version, confirmed.confirmation);
    w = await load(tx, w.id);
    for (const visit of [recordVisitScheduled, recordTechnicianEnRoute, recordTechnicianArrived]) {
      w = await save(tx, visit(w, fact(w)).change);
    }
    return save(tx, startWork(w, { actor: techOf(w) }).change);
  }

  /** IN_PROGRESS to SCOPE_CHANGE_PENDING: the proposal appended, then the change requested. */
  async function pending(tx: Transaction, w0: WorkOrder): Promise<WorkOrder> {
    const proposal = prepareScopeVersion(w0, {
      actor: techOf(w0),
      basedOnScopeVersionId: (await repo.listScopeVersions(tx, w0.id)).at(-1)?.id ?? null,
      workDescription: 'Also replace the trap.',
      price: wouldBeScopePrice(),
      scope: await scopeOf(tx, w0.id),
    });
    const { scopeVersion } = await repo.appendScopeVersion(
      tx,
      w0.id,
      proposal.expectedVersion,
      proposal.input,
    );
    const w = await load(tx, w0.id);
    const requested = requestScopeChange(w, {
      actor: techOf(w),
      proposedScopeVersionId: scopeVersion.id,
      scope: await scopeOf(tx, w.id),
      requestedAt: later(10),
    });
    await changeRepo.createScopeChange(tx, requested.scopeChange);
    return save(tx, requested.change);
  }

  async function addVerifiedEvidence(tx: Transaction, w: WorkOrder, kind: EvidenceKind) {
    const created = await evidenceRepo.createEvidence(
      tx,
      prepareEvidence(w, {
        evidenceKind: kind,
        bucket: 'fixora-test-private',
        objectKey: `work-orders/${w.id}/${kindPath[kind]}/${newId()}.jpg`,
        contentType: 'image/jpeg',
        sizeBytes: 2_048,
        actor: techOf(w),
      }),
    );
    const confirmed = confirmEvidenceUpload(created, { verifiedAt: new Date(Date.now() + 60_000) });
    return evidenceRepo.saveEvidence(tx, confirmed.change);
  }

  test('the full path: CREATED to CLOSED through every operation, with an approved scope change', async () => {
    const closed = await inTx(async (tx) => {
      let w = await pending(tx, await inProgress(tx));
      const change = (await changeRepo.listScopeChanges(tx, w.id))[0];
      if (change === undefined) throw new Error('no change');
      const approved = approveScopeChange(w, change, {
        actor: person(),
        expectedChangeVersion: change.version,
        proposedScopeVersionId: change.proposedScopeVersionId,
        scope: await scopeOf(tx, w.id),
        decidedAt: later(11),
      });
      await changeRepo.decideScopeChange(tx, approved.decision);
      w = await save(tx, approved.change);
      w = await save(tx, resumeApprovedWork(w, { scope: await scopeOf(tx, w.id) }).change);
      // invariant 3: the task is under the newly approved version
      const taskWrite = prepareWorkTask(w, {
        actor: techOf(w),
        scopeVersionId: change.proposedScopeVersionId,
        description: 'Replaced the trap.',
        completedAt: later(12),
        scope: await scopeOf(tx, w.id),
      });
      const { workTask } = await repo.appendWorkTask(
        tx,
        w.id,
        taskWrite.expectedVersion,
        taskWrite.input,
      );
      w = await load(tx, w.id);
      const partWrite = prepareInstalledPart(w, {
        actor: techOf(w),
        workTaskId: workTask.id,
        description: 'P-trap',
        quantity: 1,
        installedAt: later(12),
        parts: [],
        tasks: await repo.listWorkTasks(tx, w.id),
        scope: await scopeOf(tx, w.id),
      });
      await repo.appendInstalledPart(tx, w.id, partWrite.expectedVersion, partWrite.input);
      w = await load(tx, w.id);
      await addVerifiedEvidence(tx, w, 'BEFORE');
      await addVerifiedEvidence(tx, w, 'AFTER');
      const done = completeWork(w, {
        actor: techOf(w),
        conditions: {
          policyName: 'service.completion',
          policyVersion: 1,
          requiredEvidence: [
            { kind: 'BEFORE', minimum: 1 },
            { kind: 'AFTER', minimum: 1 },
          ],
        },
        evidence: await evidenceRepo.listEvidence(tx, w.id),
        completedAt: later(13),
      });
      w = await save(tx, done.change);
      await repo.recordTechnicianCompletion(tx, w.id, w.version, done.completion);
      w = await load(tx, w.id);
      const completion = await repo.loadTechnicianCompletion(tx, w.id);
      w = await save(tx, openCustomerReview(w, { completion }).change);
      const sign = prepareCustomerSignoff(w, {
        completion,
        existing: await repo.loadCustomerSignoff(tx, w.id),
        signedOffByUserId: newId(),
        recordedByUserId: newId(),
        signedOffAt: later(14),
      });
      await repo.recordCustomerSignoff(tx, w.id, sign.expectedVersion, sign.input);
      w = await load(tx, w.id);
      const outcomeWrite = prepareServiceOutcome(w, {
        outcomeCode: 'RESOLVED',
        recordedByActorId: newId(),
        recordedAt: later(15),
        outcomes: [],
      });
      await repo.appendServiceOutcome(tx, w.id, outcomeWrite.expectedVersion, outcomeWrite.input);
      w = await load(tx, w.id);
      return save(
        tx,
        closeWorkOrder(w, { signoff: await repo.loadCustomerSignoff(tx, w.id) }).change,
      );
    });
    expect(closed.state).toBe('CLOSED');
    // a closed work order frees its request: a new one may be created (D-6)
    const again = await inTx((tx) => create(tx, closed.serviceRequestId));
    expect(again.state).toBe('CREATED');
  });

  test('the rejection path: rejected, the technician chooses to cancel, a person confirms; the request is free again', async () => {
    const cancelled = await inTx(async (tx) => {
      let w = await pending(tx, await inProgress(tx));
      const change = (await changeRepo.listScopeChanges(tx, w.id))[0];
      if (change === undefined) throw new Error('no change');
      const rejected = rejectScopeChange(w, change, {
        actor: person(),
        expectedChangeVersion: change.version,
        proposedScopeVersionId: change.proposedScopeVersionId,
        scope: await scopeOf(tx, w.id),
        decidedAt: later(11),
      });
      await changeRepo.decideScopeChange(tx, rejected.decision);
      w = await save(tx, rejected.change);
      return save(
        tx,
        cancelAfterRejection(w, {
          chosenBy: techOf(w),
          confirmedBy: person(),
          scope: await scopeOf(tx, w.id),
        }).change,
      );
    });
    expect(cancelled.state).toBe('CANCELLED');
    expect((await inTx((tx) => create(tx, cancelled.serviceRequestId))).state).toBe('CREATED');
  });

  test('two work orders for one request: the index refuses the second, racing or not (D-6)', async () => {
    const requestId = newId();
    await inTx((tx) => create(tx, requestId));
    const second = await appRejection(inTx((tx) => create(tx, requestId)));
    expect(second.code).toBe('SERVICE_OPEN_WORK_ORDER_EXISTS');

    for (let round = 0; round < 5; round += 1) {
      const shared = newId();
      const outcomes = await Promise.allSettled([
        db().transaction((tx) => create(tx, shared)),
        db().transaction((tx) => create(tx, shared)),
      ]);
      expect(outcomes.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
      const loser = outcomes.find((o) => o.status === 'rejected');
      expect(isAppError(loser?.reason) && loser.reason.code).toBe('SERVICE_OPEN_WORK_ORDER_EXISTS');
    }
  });

  test('approve racing reject on the same screen: exactly one decision lands, the other writes nothing (invariant 4)', async () => {
    for (let round = 0; round < 5; round += 1) {
      const w = await inTx(async (tx) => pending(tx, await inProgress(tx)));
      const seen = await inTx(async (tx) => ({
        workOrder: await load(tx, w.id),
        change: (await changeRepo.listScopeChanges(tx, w.id))[0],
        scope: await scopeOf(tx, w.id),
      }));
      if (seen.change === undefined) throw new Error('no change');
      const change = seen.change;
      const outcomes = await Promise.allSettled(
        [approveScopeChange, rejectScopeChange].map((decide) =>
          db().transaction(async (tx) => {
            const result = decide(seen.workOrder, change, {
              actor: person(),
              expectedChangeVersion: change.version,
              proposedScopeVersionId: change.proposedScopeVersionId,
              scope: seen.scope,
              decidedAt: later(11),
            });
            await changeRepo.decideScopeChange(tx, result.decision);
            return save(tx, result.change);
          }),
        ),
      );
      expect(outcomes.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
      const loser = outcomes.find((o) => o.status === 'rejected');
      expect(isAppError(loser?.reason) && loser.reason.code).toBe('VERSION_CONFLICT');
      const [after, decided] = await inTx(
        async (tx) =>
          [await load(tx, w.id), (await changeRepo.listScopeChanges(tx, w.id))[0]] as const,
      );
      expect(after.state === 'CUSTOMER_APPROVED' ? 'APPROVED' : 'REJECTED').toBe(decided?.status);
    }
  });

  test('a stale approval (a version the person did not see) is refused before anything is written', async () => {
    const w = await inTx(async (tx) => pending(tx, await inProgress(tx)));
    const error = await appRejection(
      inTx(async (tx) => {
        const change = (await changeRepo.listScopeChanges(tx, w.id))[0];
        if (change === undefined) throw new Error('no change');
        const result = approveScopeChange(await load(tx, w.id), change, {
          actor: person(),
          expectedChangeVersion: change.version + 1,
          proposedScopeVersionId: change.proposedScopeVersionId,
          scope: await scopeOf(tx, w.id),
          decidedAt: later(11),
        });
        await changeRepo.decideScopeChange(tx, result.decision);
      }),
    );
    expect(error.code).toBe('SERVICE_SCOPE_VERSION_STALE');
    const after = await inTx(async (tx) => ({
      w: await load(tx, w.id),
      change: (await changeRepo.listScopeChanges(tx, w.id))[0],
    }));
    expect(after.w.state).toBe('SCOPE_CHANGE_PENDING');
    expect(after.change?.status).toBe('PENDING');
  });

  test('two racing scope-change requests from the same read: exactly one change exists (OD-W5-06)', async () => {
    for (let round = 0; round < 5; round += 1) {
      const w0 = await inTx((tx) => inProgress(tx));
      const seen = await inTx(async (tx) => {
        const proposal = prepareScopeVersion(w0, {
          actor: techOf(w0),
          basedOnScopeVersionId: (await repo.listScopeVersions(tx, w0.id)).at(-1)?.id ?? null,
          workDescription: 'Also replace the trap.',
          price: wouldBeScopePrice(),
          scope: await scopeOf(tx, w0.id),
        });
        await repo.appendScopeVersion(tx, w0.id, proposal.expectedVersion, proposal.input);
        return { w: await load(tx, w0.id), scope: await scopeOf(tx, w0.id) };
      });
      const proposed = seen.scope.versions.at(-1);
      if (proposed === undefined) throw new Error('no proposal');
      const outcomes = await Promise.allSettled(
        [0, 1].map(() =>
          db().transaction(async (tx) => {
            const requested = requestScopeChange(seen.w, {
              actor: techOf(seen.w),
              proposedScopeVersionId: proposed.id,
              scope: seen.scope,
              requestedAt: later(10),
            });
            await changeRepo.createScopeChange(tx, requested.scopeChange);
            return save(tx, requested.change);
          }),
        ),
      );
      expect(outcomes.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
      const loser = outcomes.find((o) => o.status === 'rejected');
      expect([
        'SERVICE_SCOPE_CHANGE_PENDING',
        'SERVICE_WRITE_CONFLICT',
        'VERSION_CONFLICT',
      ]).toContain(isAppError(loser?.reason) ? loser.reason.code : 'not an AppError');
      expect(await inTx((tx) => changeRepo.listScopeChanges(tx, w0.id))).toHaveLength(1);
    }
  });

  test('a part prepared while work was in progress loses to a concurrent scope-change request (invariant 3)', async () => {
    const w = await inTx((tx) => inProgress(tx));
    // the part is prepared against the version read while IN_PROGRESS
    const partWrite = prepareInstalledPart(w, {
      actor: techOf(w),
      description: 'Valve',
      quantity: 1,
      installedAt: later(12),
      parts: [],
      tasks: [],
      scope: await inTx((tx) => scopeOf(tx, w.id)),
    });
    // meanwhile the technician requests a change: the work order is no longer IN_PROGRESS
    await inTx((tx) => pending(tx, w));
    const error = await appRejection(
      inTx((tx) => repo.appendInstalledPart(tx, w.id, partWrite.expectedVersion, partWrite.input)),
    );
    expect(error.code).toBe('VERSION_CONFLICT');
    expect(await inTx((tx) => repo.listInstalledParts(tx, w.id))).toEqual([]);
  });
});
