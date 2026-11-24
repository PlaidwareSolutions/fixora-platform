import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import {
  toInstalledPartDto,
  toScopeChangeDto,
  toScopeVersionDto,
  toTechnicianFindingDto,
  toWorkTaskDto,
} from '../../domain/aggregates/dto.js';
import type { WorkOrder } from '../../domain/aggregates/model.js';
import { SERVICE_SCOPE_CHANGE_PENDING } from '../../domain/errors/service-errors.js';
import {
  prepareFinding,
  prepareInstalledPart,
  prepareScopeVersion,
  prepareWorkTask,
} from '../../domain/state-machines/child-writes.js';
import type { TransitionRecord } from '../../domain/state-machines/common.js';
import { authorisedScopeVersion, latestScopeVersion } from '../../domain/state-machines/scope.js';
import {
  type VisitFact,
  acceptWorkOrder,
  beginTechnicianReview,
  completeWork,
  confirmScope,
  dueVisitMoves,
  recordTechnicianArrived,
  recordTechnicianEnRoute,
  recordVisitScheduled,
  requestScopeChange,
  startWork,
} from '../../domain/state-machines/work-order-operations.js';
import type { VisitOperation } from '../../domain/state-machines/transitions.js';
import { MAX_IDENTIFIER_LENGTH, isPositiveInteger } from '../../domain/value-objects/checks.js';
import {
  type WorkOrderCommandInput,
  asAssignedTechnician,
  instant,
  optionalId,
  optionalText,
  reload,
  save,
  scopeHistoryOf,
  text,
} from './context.js';
import {
  type CommandResult,
  type ServiceRuntime,
  type WorkOrderCommandData,
  assignmentContext,
  auditWorkOrder,
  handOver,
  portUnavailable,
  readId,
  requestInvalid,
  result,
} from './runtime.js';

/**
 * The technician's commands of specification section 7 (FIX-SVC-002 plan section 3): each runs as
 * the work order's own ACTIVE technician (D-13), in the caller's transaction, through the
 * FIX-SVC-003 operations only. A child record is written under the work-order version the operation
 * read (`expectedVersion`), so it cannot land after a concurrent move it did not see.
 */

/** The creation record of an append-only child, for the sink (FIX-SVC-004 publishes from it). */
function childRecord(
  aggregate: string,
  operation: string,
  id: string,
  workOrder: WorkOrder,
): TransitionRecord {
  return Object.freeze({
    aggregate,
    operation,
    aggregateId: id,
    versionRead: workOrder.version,
    from: 'NONE',
    to: 'RECORDED',
  });
}

// AcceptWorkOrder ----------------------------------------------------------------------------------

/** `AcceptWorkOrder`, then `ACCEPTED -> TECH_REVIEW` in the same transaction (D-5). */
export const acceptWorkOrderCommand = (
  runtime: ServiceRuntime,
  tx: Transaction,
  input: WorkOrderCommandInput,
): Promise<CommandResult<WorkOrderCommandData>> =>
  asAssignedTechnician(runtime, tx, input, 'AcceptWorkOrder', async (c) => {
    const accept = acceptWorkOrder(c.workOrder, { actor: c.technician });
    const accepted = await save(runtime, tx, accept.change);
    const review = beginTechnicianReview(accepted);
    const reviewing = await save(runtime, tx, review.change);
    await handOver(runtime, tx, 'AcceptWorkOrder', [accept.transition, review.transition], c.actor);
    await auditWorkOrder(runtime, tx, {
      actor: c.actor,
      action: 'work-order.accept',
      before: c.workOrder,
      after: reviewing,
    });
    return result('changed', reviewing);
  });

// RecordTechnicianFinding ----------------------------------------------------------------------------

export interface FindingInput extends WorkOrderCommandInput {
  readonly description: unknown;
  readonly observedAt: unknown;
  readonly supersedesFindingId?: unknown;
}

/** `RecordTechnicianFinding` (invariant 1): the technician's own record, never the AI's. */
export const recordTechnicianFindingCommand = (
  runtime: ServiceRuntime,
  tx: Transaction,
  input: FindingInput,
): Promise<CommandResult<WorkOrderCommandData>> =>
  asAssignedTechnician(runtime, tx, input, 'RecordTechnicianFinding', async (c) => {
    const description = text(input.description, 'description');
    const observedAt = instant(input.observedAt, 'observed_at');
    const supersedes = optionalId(input.supersedesFindingId, 'supersedes_finding_id');
    const findings = await runtime.workOrders.listFindings(tx, c.workOrder.id);
    const write = prepareFinding(c.workOrder, {
      actor: c.technician,
      description,
      observedAt,
      supersedesFindingId: supersedes,
      findings,
    });
    const { finding } = await runtime.workOrders.appendFinding(
      tx,
      c.workOrder.id,
      write.expectedVersion,
      write.input,
    );
    const after = await reload(runtime, tx, c.workOrder.id);
    await handOver(
      runtime,
      tx,
      'RecordTechnicianFinding',
      [childRecord('TechnicianFinding', 'recordTechnicianFinding', finding.id, c.workOrder)],
      c.actor,
    );
    await auditWorkOrder(runtime, tx, {
      actor: c.actor,
      action: 'work-order.finding.record',
      before: c.workOrder,
      after,
      extra: { finding_id: finding.id },
    });
    return result('changed', after, { finding: toTechnicianFindingDto(finding) });
  });

// ConfirmScope ---------------------------------------------------------------------------------------

export interface ScopeInput extends WorkOrderCommandInput {
  /** The work authorised (OD-W5-04: never an amount). */
  readonly workDescription: unknown;
}

const VISIT_OPERATIONS: Readonly<
  Record<
    VisitOperation,
    (w: WorkOrder, i: { readonly visit: VisitFact }) => ReturnType<typeof recordVisitScheduled>
  >
> = Object.freeze({
  recordVisitScheduled,
  recordTechnicianEnRoute,
  recordTechnicianArrived,
});

/**
 * `ConfirmScope` (invariant 2; OD-W5-03): the technician's scope is appended as the next version
 * (based on the latest, computed here, D-7) and confirmed, then the visit moves already due for the
 * assignment's live appointment, read through the Fulfillment port, run in order, each under the
 * version the previous save returned (FIX-SVC-003 D-3 and its hand-off: this is what re-drives a work
 * order whose `TECHNICIAN_ARRIVED` came while it was behind). The fact is read before the first
 * write; an unreadable fact fails the command (S6), because nothing would re-drive the moves later.
 */
export const confirmScopeCommand = (
  runtime: ServiceRuntime,
  tx: Transaction,
  input: ScopeInput,
): Promise<CommandResult<WorkOrderCommandData>> =>
  asAssignedTechnician(runtime, tx, input, 'ConfirmScope', async (c) => {
    const workDescription = text(input.workDescription, 'work_description');
    const context = await assignmentContext(runtime, c.workOrder.assignmentId);
    if (context === null) throw portUnavailable();
    const before = await scopeHistoryOf(runtime, tx, c.workOrder.id);
    const draft = prepareScopeVersion(c.workOrder, {
      actor: c.technician,
      basedOnScopeVersionId: latestScopeVersion(before.versions)?.id ?? null,
      workDescription,
      scope: before,
    });
    const { scopeVersion } = await runtime.workOrders.appendScopeVersion(
      tx,
      c.workOrder.id,
      draft.expectedVersion,
      draft.input,
    );
    let current = await reload(runtime, tx, c.workOrder.id);
    const confirm = confirmScope(current, {
      actor: c.technician,
      scopeVersionId: scopeVersion.id,
      scope: await scopeHistoryOf(runtime, tx, c.workOrder.id),
      confirmedAt: c.now,
    });
    current = await save(runtime, tx, confirm.change);
    await runtime.workOrders.confirmScopeVersion(
      tx,
      current.id,
      current.version,
      confirm.confirmation,
    );
    current = await reload(runtime, tx, c.workOrder.id);
    const records: TransitionRecord[] = [
      childRecord('ScopeVersion', 'confirmScope', scopeVersion.id, c.workOrder),
      confirm.transition,
    ];
    const live = context.liveAppointment;
    if (live !== null) {
      const visit: VisitFact = {
        assignmentId: c.workOrder.assignmentId,
        appointmentId: live.appointmentId,
        appointmentState: live.state,
      };
      for (const move of dueVisitMoves(current, visit).moves) {
        const step = VISIT_OPERATIONS[move](current, { visit });
        current = await save(runtime, tx, step.change);
        records.push(step.transition);
      }
    }
    await handOver(runtime, tx, 'ConfirmScope', records, c.actor);
    await auditWorkOrder(runtime, tx, {
      actor: c.actor,
      action: 'work-order.scope.confirm',
      before: c.workOrder,
      after: current,
      extra: { scope_version_id: scopeVersion.id },
    });
    return result('changed', current, { scope_version: toScopeVersionDto(scopeVersion) });
  });

// RequestScopeChange ---------------------------------------------------------------------------------

/**
 * `RequestScopeChange` (OD-W5-03, OD-W5-06): the proposal is appended (based on the current
 * authorised version, computed here), then the change is requested with the work order at its
 * bumped version, in one transaction (FIX-SVC-003 hand-off). A second request while one is pending
 * is `SERVICE_SCOPE_CHANGE_PENDING`; nothing approves it automatically.
 */
export const requestScopeChangeCommand = (
  runtime: ServiceRuntime,
  tx: Transaction,
  input: ScopeInput,
): Promise<CommandResult<WorkOrderCommandData>> =>
  asAssignedTechnician(runtime, tx, input, 'RequestScopeChange', async (c) => {
    const workDescription = text(input.workDescription, 'work_description');
    if (c.workOrder.state === 'SCOPE_CHANGE_PENDING') {
      throw new AppError(SERVICE_SCOPE_CHANGE_PENDING);
    }
    const before = await scopeHistoryOf(runtime, tx, c.workOrder.id);
    const draft = prepareScopeVersion(c.workOrder, {
      actor: c.technician,
      basedOnScopeVersionId: authorisedScopeVersion(before)?.id ?? null,
      workDescription,
      scope: before,
    });
    const { scopeVersion } = await runtime.workOrders.appendScopeVersion(
      tx,
      c.workOrder.id,
      draft.expectedVersion,
      draft.input,
    );
    let current = await reload(runtime, tx, c.workOrder.id);
    const request = requestScopeChange(current, {
      actor: c.technician,
      proposedScopeVersionId: scopeVersion.id,
      scope: await scopeHistoryOf(runtime, tx, c.workOrder.id),
      requestedAt: c.now,
      id: runtime.newId(),
    });
    current = await save(runtime, tx, request.change);
    const change = await runtime.scopeChanges.createScopeChange(tx, request.scopeChange);
    await handOver(
      runtime,
      tx,
      'RequestScopeChange',
      [
        childRecord('ScopeVersion', 'requestScopeChange', scopeVersion.id, c.workOrder),
        request.transition,
        Object.freeze({
          aggregate: 'ScopeChange',
          operation: 'requestScopeChange',
          aggregateId: change.id,
          versionRead: 0,
          from: 'NONE',
          to: change.status,
        }),
      ],
      c.actor,
    );
    await auditWorkOrder(runtime, tx, {
      actor: c.actor,
      action: 'work-order.scope-change.request',
      before: c.workOrder,
      after: current,
      extra: { scope_change_id: change.id, proposed_scope_version_id: scopeVersion.id },
    });
    return result('created', current, {
      scope_version: toScopeVersionDto(scopeVersion),
      scope_change: toScopeChangeDto(change),
    });
  });

// StartWork ------------------------------------------------------------------------------------------

export const startWorkCommand = (
  runtime: ServiceRuntime,
  tx: Transaction,
  input: WorkOrderCommandInput,
): Promise<CommandResult<WorkOrderCommandData>> =>
  asAssignedTechnician(runtime, tx, input, 'StartWork', async (c) => {
    const start = startWork(c.workOrder, { actor: c.technician });
    const started = await save(runtime, tx, start.change);
    await handOver(runtime, tx, 'StartWork', [start.transition], c.actor);
    await auditWorkOrder(runtime, tx, {
      actor: c.actor,
      action: 'work-order.start',
      before: c.workOrder,
      after: started,
    });
    return result('changed', started);
  });

// RecordWorkTask -------------------------------------------------------------------------------------

export interface WorkTaskInput extends WorkOrderCommandInput {
  /** The current authorised scope version the task was performed under (invariant 3). */
  readonly scopeVersionId: unknown;
  readonly description: unknown;
  readonly completedAt: unknown;
}

/** `RecordWorkTask` (invariant 3): only under the current customer-approved scope version. */
export const recordWorkTaskCommand = (
  runtime: ServiceRuntime,
  tx: Transaction,
  input: WorkTaskInput,
): Promise<CommandResult<WorkOrderCommandData>> =>
  asAssignedTechnician(runtime, tx, input, 'RecordWorkTask', async (c) => {
    const scopeVersionId = readId(input.scopeVersionId, 'scope_version_id');
    const description = text(input.description, 'description');
    const completedAt = instant(input.completedAt, 'completed_at');
    const write = prepareWorkTask(c.workOrder, {
      actor: c.technician,
      scopeVersionId,
      description,
      completedAt,
      scope: await scopeHistoryOf(runtime, tx, c.workOrder.id),
    });
    const { workTask } = await runtime.workOrders.appendWorkTask(
      tx,
      c.workOrder.id,
      write.expectedVersion,
      write.input,
    );
    const after = await reload(runtime, tx, c.workOrder.id);
    await handOver(
      runtime,
      tx,
      'RecordWorkTask',
      [childRecord('WorkTask', 'recordWorkTask', workTask.id, c.workOrder)],
      c.actor,
    );
    await auditWorkOrder(runtime, tx, {
      actor: c.actor,
      action: 'work-order.task.record',
      before: c.workOrder,
      after,
      extra: { work_task_id: workTask.id, scope_version_id: scopeVersionId },
    });
    return result('changed', after, { work_task: toWorkTaskDto(workTask) });
  });

// RecordInstalledPart --------------------------------------------------------------------------------

export interface InstalledPartInput extends WorkOrderCommandInput {
  readonly description: unknown;
  readonly quantity: unknown;
  readonly installedAt: unknown;
  readonly workTaskId?: unknown;
  readonly manufacturer?: unknown;
  readonly modelNumber?: unknown;
  readonly serialNumber?: unknown;
  readonly supersedesInstalledPartId?: unknown;
}

/**
 * `RecordInstalledPart` (invariants 3 and 6): a named task must be one performed under the current
 * authorised version; a task is optional (D-10); a correction supersedes an existing part.
 */
export const recordInstalledPartCommand = (
  runtime: ServiceRuntime,
  tx: Transaction,
  input: InstalledPartInput,
): Promise<CommandResult<WorkOrderCommandData>> =>
  asAssignedTechnician(runtime, tx, input, 'RecordInstalledPart', async (c) => {
    const description = text(input.description, 'description');
    if (!isPositiveInteger(input.quantity) || input.quantity > 2_147_483_647) {
      throw requestInvalid(['quantity']);
    }
    const quantity = input.quantity;
    const installedAt = instant(input.installedAt, 'installed_at');
    const workTaskId = optionalId(input.workTaskId, 'work_task_id');
    const supersedes = optionalId(input.supersedesInstalledPartId, 'supersedes_installed_part_id');
    const manufacturer = optionalText(input.manufacturer, 'manufacturer', MAX_IDENTIFIER_LENGTH);
    const modelNumber = optionalText(input.modelNumber, 'model_number', MAX_IDENTIFIER_LENGTH);
    const serialNumber = optionalText(input.serialNumber, 'serial_number', MAX_IDENTIFIER_LENGTH);
    const tasks = await runtime.workOrders.listWorkTasks(tx, c.workOrder.id);
    if (workTaskId !== null && !tasks.some((t) => t.id === workTaskId)) {
      throw requestInvalid(['work_task_id']);
    }
    const write = prepareInstalledPart(c.workOrder, {
      actor: c.technician,
      description,
      quantity,
      installedAt,
      workTaskId,
      manufacturer,
      modelNumber,
      serialNumber,
      supersedesInstalledPartId: supersedes,
      parts: await runtime.workOrders.listInstalledParts(tx, c.workOrder.id),
      tasks,
      scope: await scopeHistoryOf(runtime, tx, c.workOrder.id),
    });
    const { installedPart } = await runtime.workOrders.appendInstalledPart(
      tx,
      c.workOrder.id,
      write.expectedVersion,
      write.input,
    );
    const after = await reload(runtime, tx, c.workOrder.id);
    await handOver(
      runtime,
      tx,
      'RecordInstalledPart',
      [childRecord('InstalledPart', 'recordInstalledPart', installedPart.id, c.workOrder)],
      c.actor,
    );
    await auditWorkOrder(runtime, tx, {
      actor: c.actor,
      action: 'work-order.part.record',
      before: c.workOrder,
      after,
      extra: { installed_part_id: installedPart.id },
    });
    return result('changed', after, { installed_part: toInstalledPartDto(installedPart) });
  });

// CompleteWork ---------------------------------------------------------------------------------------

/**
 * `CompleteWork` (invariant 5; OD-W5-08): the governed completion conditions are read through their
 * port and passed to the rule; with none configured (production today) completion is refused with
 * `SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED` and reaches a person. Ending the assignment is
 * Fulfillment's, from the event (FIX-SVC-004, OD-W5-11; D-16): never a write here.
 */
export const completeWorkCommand = (
  runtime: ServiceRuntime,
  tx: Transaction,
  input: WorkOrderCommandInput,
): Promise<CommandResult<WorkOrderCommandData>> =>
  asAssignedTechnician(runtime, tx, input, 'CompleteWork', async (c) => {
    let conditions: unknown;
    try {
      conditions = await runtime.completionConditions.current();
    } catch {
      throw portUnavailable();
    }
    const complete = completeWork(c.workOrder, {
      actor: c.technician,
      conditions: (conditions ?? null) as never,
      evidence: await runtime.evidence.listEvidence(tx, c.workOrder.id),
      completedAt: c.now,
    });
    const completed = await save(runtime, tx, complete.change);
    const { completion } = await runtime.workOrders.recordTechnicianCompletion(
      tx,
      completed.id,
      completed.version,
      complete.completion,
    );
    const after = await reload(runtime, tx, c.workOrder.id);
    await handOver(runtime, tx, 'CompleteWork', [complete.transition], c.actor);
    await auditWorkOrder(runtime, tx, {
      actor: c.actor,
      action: 'work-order.complete',
      before: c.workOrder,
      after,
      extra: {
        technician_completion_id: completion.id,
        conditions_policy: complete.conditionsApplied.policyName,
        conditions_version: complete.conditionsApplied.policyVersion,
      },
    });
    return result('changed', after);
  });
