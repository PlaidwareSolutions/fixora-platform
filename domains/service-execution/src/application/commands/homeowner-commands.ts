import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import { toScopeChangeDto } from '../../domain/aggregates/dto.js';
import { SERVICE_SCOPE_CHANGE_NOT_FOUND } from '../../domain/errors/service-errors.js';
import type { TransitionRecord } from '../../domain/state-machines/common.js';
import {
  approveScopeChange,
  rejectScopeChange,
  resumeApprovedWork,
} from '../../domain/state-machines/work-order-operations.js';
import { reload, save, scopeHistoryOf } from './context.js';
import {
  type CommandResult,
  type ServiceRuntime,
  type WorkOrderCommandData,
  auditWorkOrder,
  claimOperation,
  handOver,
  notParticipant,
  observed,
  readId,
  requestInvalid,
  requireIndependentOf,
  requireLiveAssignment,
  requireRequestCreator,
  result,
  userActor,
} from './runtime.js';

/**
 * The homeowner's decisions (OD-W5-05 option A): only the creator of the service request may approve
 * or reject, after a recent sign-in the route declares (ADR-0014 decision 2); every other actor, a
 * household member included, gets the non-participant answer (D-18). Invariant 4: the decision names
 * the change version and the proposed scope version the homeowner saw; a stale one is
 * `SERVICE_SCOPE_VERSION_STALE` and a race is `VERSION_CONFLICT`, and either writes nothing.
 */
export interface ScopeDecisionInput {
  readonly actor: unknown;
  readonly operationId: unknown;
  readonly workOrderId: unknown;
  readonly scopeChangeId: unknown;
  /** The change's version the homeowner saw (the body's `expected_version`). */
  readonly expectedChangeVersion: unknown;
  /** The proposed scope version the homeowner saw. */
  readonly proposedScopeVersionId: unknown;
}

async function decide(
  runtime: ServiceRuntime,
  tx: Transaction,
  input: ScopeDecisionInput,
  name: 'ApproveScopeChange' | 'RejectScopeChange',
): Promise<CommandResult<WorkOrderCommandData>> {
  const actor = userActor(input.actor, name);
  const workOrderId = readId(input.workOrderId, 'work_order_id');
  return observed(runtime, name, workOrderId, async () => {
    const scopeChangeId = readId(input.scopeChangeId, 'scope_change_id');
    const proposedScopeVersionId = readId(
      input.proposedScopeVersionId,
      'proposed_scope_version_id',
    );
    const expected = input.expectedChangeVersion;
    if (typeof expected !== 'number' || !Number.isSafeInteger(expected) || expected < 1) {
      throw requestInvalid(['expected_version']);
    }
    const workOrder = await runtime.workOrders.loadWorkOrder(tx, workOrderId);
    if (workOrder === undefined) throw notParticipant();
    await requireRequestCreator(runtime, actor.userId, workOrder);
    // FIX-SVC-005 F-2 (OD-SVC-005-01, fail closed): not a decision on work the decider will do
    await requireIndependentOf(runtime, actor.userId, workOrder);
    // review M1: an approval authorises work only while someone is assigned to do it
    await requireLiveAssignment(runtime, workOrder);
    const change = await runtime.scopeChanges.loadScopeChange(tx, scopeChangeId);
    if (change?.workOrderId !== workOrder.id) throw new AppError(SERVICE_SCOPE_CHANGE_NOT_FOUND);
    if (
      !(await claimOperation(
        runtime,
        tx,
        { type: 'ScopeChange', id: change.id },
        input.operationId,
        name,
      ))
    ) {
      return result('unchanged', workOrder, { scope_change: toScopeChangeDto(change) });
    }
    const now = runtime.clock();
    const decisionInput = {
      actor: { kind: 'PERSON' as const, userId: actor.userId },
      expectedChangeVersion: expected,
      proposedScopeVersionId,
      scope: await scopeHistoryOf(runtime, tx, workOrder.id),
      decidedAt: now,
    };
    const decision =
      name === 'ApproveScopeChange'
        ? approveScopeChange(workOrder, change, decisionInput)
        : rejectScopeChange(workOrder, change, decisionInput);
    // the work order first (its compare-and-set), then the change (its own): one transaction
    let current = await save(runtime, tx, decision.change);
    const decided = await runtime.scopeChanges.decideScopeChange(tx, decision.decision);
    const records: TransitionRecord[] = [...decision.transitions];
    if (name === 'ApproveScopeChange') {
      // D-8: work resumes under the newly approved scope in the same transaction
      const resume = resumeApprovedWork(current, {
        scope: await scopeHistoryOf(runtime, tx, workOrder.id),
      });
      await save(runtime, tx, resume.change);
      records.push(resume.transition);
    }
    current = await reload(runtime, tx, workOrder.id);
    await handOver(runtime, tx, name, records, actor);
    await auditWorkOrder(runtime, tx, {
      actor,
      action:
        name === 'ApproveScopeChange'
          ? 'work-order.scope-change.approve'
          : 'work-order.scope-change.reject',
      before: workOrder,
      after: current,
      extra: {
        scope_change_id: decided.id,
        scope_change_version: decided.version,
        decision: decided.status,
      },
    });
    return result('changed', current, { scope_change: toScopeChangeDto(decided) });
  });
}

export const approveScopeChangeCommand = (
  runtime: ServiceRuntime,
  tx: Transaction,
  input: ScopeDecisionInput,
): Promise<CommandResult<WorkOrderCommandData>> => decide(runtime, tx, input, 'ApproveScopeChange');

/**
 * `RejectScopeChange`: the work order waits in `CUSTOMER_REJECTED`; the changed work stays
 * unauthorised. The path after a rejection (resume or cancel, recorded by the technician and
 * confirmed by a person, OD-W5-06) is hand-off H-3 of the plan.
 */
export const rejectScopeChangeCommand = (
  runtime: ServiceRuntime,
  tx: Transaction,
  input: ScopeDecisionInput,
): Promise<CommandResult<WorkOrderCommandData>> => decide(runtime, tx, input, 'RejectScopeChange');
