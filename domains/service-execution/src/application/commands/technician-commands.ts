import type { Transaction } from '@fixora/platform-database';
import { AppError, isAppError } from '@fixora/platform-errors';
import { isNoActiveVersion } from '@fixora/platform-policy';

import {
  type CompletionCheckDto,
  type CompletionCheckStatus,
  toInstalledPartDto,
  toRejectionPathChoiceDto,
  toScopeChangeDto,
  toScopeVersionDto,
  toTechnicianFindingDto,
  toWorkTaskDto,
} from '../../domain/aggregates/dto.js';
import type { CompletionEvidence, WorkOrder } from '../../domain/aggregates/model.js';
import type { ScopePrice } from '../../domain/value-objects/price.js';
import {
  SERVICE_COMPLETION_CONDITIONS_NOT_MET,
  SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED,
  SERVICE_INVALID_STATE_TRANSITION,
} from '../../domain/errors/service-rule-errors.js';
import {
  type CompletionConditions,
  countsAsEvidence,
  requireCompletionConditions,
} from '../../domain/state-machines/completion.js';
import { type TransitionRecord, moveTarget } from '../../domain/state-machines/common.js';
import { WORK_ORDER_MACHINE } from '../../domain/state-machines/transitions.js';
import {
  EVIDENCE_KINDS,
  type EvidenceKind,
  isRejectionPath,
} from '../../domain/value-objects/vocabulary.js';
import { COMPLETION_EVIDENCE_POLICY_NAME } from '../../policies/completion-evidence.js';
import { SERVICE_SCOPE_CHANGE_PENDING } from '../../domain/errors/service-errors.js';
import {
  prepareFinding,
  prepareInstalledPart,
  prepareRejectionPathChoice,
  prepareScopeVersion,
  prepareWorkTask,
  rejectedChange,
} from '../../domain/state-machines/child-writes.js';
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
  priceInput,
  reload,
  save,
  scopeHistoryOf,
  text,
} from './context.js';
import { type MinimumPriceApplied, requireMinimumPrice } from './minimum-price.js';
import {
  type CommandResult,
  type ServiceRuntime,
  type WorkOrderCommandData,
  auditWorkOrder,
  handOver,
  portUnavailable,
  readId,
  requestInvalid,
  result,
} from './runtime.js';
import { completionUnconfigured, withRefusalAttempt } from './refused-completion.js';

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
    workOrderId: workOrder.id,
  });
}

/**
 * FIX-SVC-006 D-11: whether the version is priced and in which currency; never the amount (the
 * price row is the financial record; an audit summary holds ids, states and closed codes).
 */
const priceAudit = (
  price: ScopePrice | null,
): { priced: boolean; price_currency: string | null } => ({
  priced: price !== null,
  price_currency: price?.total.currency ?? null,
});

/**
 * G-SVC-006-1: the price is judged against the minimum job price after every rule of the scope
 * version and before its first write. The scope rule has already refused a missing price
 * (`PRICE_REQUIRED`), so `null` cannot arrive here; it is refused again rather than let through.
 */
function minimumPriceOf(
  runtime: ServiceRuntime,
  tx: Transaction,
  c: { readonly workOrder: WorkOrder; readonly actor: { readonly userId: string } },
  price: ScopePrice | null,
): Promise<MinimumPriceApplied> {
  if (price === null) return Promise.reject(requestInvalid(['price']));
  return requireMinimumPrice(
    runtime,
    tx,
    {
      workOrderId: c.workOrder.id,
      serviceRequestId: c.workOrder.serviceRequestId,
      actorUserId: c.actor.userId,
    },
    price.total,
  );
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
  /** The work authorised, in words. */
  readonly workDescription: unknown;
  /**
   * FIX-SVC-006 (OD-W6-04 option A): the technician's price, the request body's `price` as sent
   * (`{ lines: [{ kind, amount }], total }`, ADR-0018 wire amounts); optional (D-4).
   */
  readonly price?: unknown;
}

export const VISIT_OPERATIONS: Readonly<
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
 * order whose `TECHNICIAN_ARRIVED` came while it was behind). The fact is the live assignment read
 * before the first write (`asAssignedTechnician`); an unreadable fact fails the command (S6),
 * because nothing would re-drive the moves later.
 */
export const confirmScopeCommand = (
  runtime: ServiceRuntime,
  tx: Transaction,
  input: ScopeInput,
): Promise<CommandResult<WorkOrderCommandData>> =>
  asAssignedTechnician(runtime, tx, input, 'ConfirmScope', async (c) => {
    const workDescription = text(input.workDescription, 'work_description');
    const price = priceInput(input.price);
    const context = c.assignment;
    const before = await scopeHistoryOf(runtime, tx, c.workOrder.id);
    const draft = prepareScopeVersion(c.workOrder, {
      actor: c.technician,
      basedOnScopeVersionId: latestScopeVersion(before.versions)?.id ?? null,
      workDescription,
      price,
      scope: before,
    });
    const minimum = await minimumPriceOf(runtime, tx, c, price);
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
      extra: { scope_version_id: scopeVersion.id, ...priceAudit(scopeVersion.price), ...minimum },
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
    const price = priceInput(input.price);
    if (c.workOrder.state === 'SCOPE_CHANGE_PENDING') {
      throw new AppError(SERVICE_SCOPE_CHANGE_PENDING);
    }
    const before = await scopeHistoryOf(runtime, tx, c.workOrder.id);
    const draft = prepareScopeVersion(c.workOrder, {
      actor: c.technician,
      basedOnScopeVersionId: authorisedScopeVersion(before)?.id ?? null,
      workDescription,
      price,
      scope: before,
    });
    const minimum = await minimumPriceOf(runtime, tx, c, price);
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
          workOrderId: c.workOrder.id,
        }),
      ],
      c.actor,
    );
    await auditWorkOrder(runtime, tx, {
      actor: c.actor,
      action: 'work-order.scope-change.request',
      before: c.workOrder,
      after: current,
      extra: {
        scope_change_id: change.id,
        proposed_scope_version_id: scopeVersion.id,
        ...priceAudit(scopeVersion.price),
        ...minimum,
      },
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
  /** FIX-SVC-008 D-1: the Home equipment item the part was fitted to; absent or `null` for none. */
  readonly equipmentId?: unknown;
  /**
   * FIX-SVC-008 D-2 (ADR-0011 S4, P1): the equipment ids of the work order's property, read by the
   * route on the decision pool when `equipmentId` is given; `undefined` when not read. An
   * `equipmentId` outside it is `SERVICE_REQUEST_INVALID`, checked after the actor checks with the
   * other input checks, before the state rule (review NIT-1).
   */
  readonly propertyEquipmentIds?: readonly string[];
}

/**
 * `RecordInstalledPart` (invariants 3 and 6): a named task must be one performed under the current
 * authorised version; a task is optional (D-10); a correction supersedes an existing part. A named
 * equipment must be one of the work order's property (FIX-SVC-008 D-2).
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
    const equipmentId = optionalId(input.equipmentId, 'equipment_id');
    // FIX-SVC-008 D-2: only an equipment item of the work order's own property, as the route read
    // it from the owner (S4); no list read, an unknown or archived property, or another
    // property's item is the same refusal, naming the field only
    if (
      equipmentId !== null &&
      !(
        Array.isArray(input.propertyEquipmentIds) &&
        input.propertyEquipmentIds.includes(equipmentId)
      )
    ) {
      throw requestInvalid(['equipment_id']);
    }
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
      equipmentId,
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
      // FIX-SVC-008 D-14: the equipment reference, never a make, model or serial number
      extra: { installed_part_id: installedPart.id, equipment_id: installedPart.equipmentId },
    });
    return result('changed', after, { installed_part: toInstalledPartDto(installedPart) });
  });

// CompleteWork ---------------------------------------------------------------------------------------

const SHORT_REASONS: Readonly<Record<string, EvidenceKind>> = Object.freeze({
  BEFORE_EVIDENCE_SHORT: 'BEFORE',
  AFTER_EVIDENCE_SHORT: 'AFTER',
  SCOPE_CHANGE_EVIDENCE_SHORT: 'SCOPE_CHANGE',
  COMPLETION_EVIDENCE_SHORT: 'COMPLETION',
});
const MINIMUM_PARAMETERS: readonly (readonly [EvidenceKind, string])[] = Object.freeze([
  ['BEFORE', 'minimumBeforeCount'],
  ['AFTER', 'minimumAfterCount'],
  ['SCOPE_CHANGE', 'minimumScopeChangeCount'],
  ['COMPLETION', 'minimumCompletionCount'],
]);

// FIX-SVC-007 D-4, D-7: each "not configured" refusal of the gate carries its basis (server-side)
const unconfigured = completionUnconfigured;

/** The verified evidence per kind, as the policy's context and the domain rule count it. */
function verifiedCounts(evidence: readonly CompletionEvidence[]): Map<EvidenceKind, number> {
  const counts = new Map<EvidenceKind, number>();
  for (const e of evidence) {
    if (countsAsEvidence(e)) counts.set(e.evidenceKind, (counts.get(e.evidenceKind) ?? 0) + 1);
  }
  return counts;
}

/** The policy's context: the work order id and the four verified counts (PE-25 schema). */
const completionContext = (workOrderId: string, counts: ReadonlyMap<EvidenceKind, number>) => ({
  work_order_id: workOrderId,
  before_count: counts.get('BEFORE') ?? 0,
  after_count: counts.get('AFTER') ?? 0,
  scope_change_count: counts.get('SCOPE_CHANGE') ?? 0,
  completion_count: counts.get('COMPLETION') ?? 0,
});

/** The positive minimums of a decided version, in the vocabulary's order. */
const requiredEvidenceOf = (values: Readonly<Record<string, unknown>>) =>
  MINIMUM_PARAMETERS.flatMap(([kind, parameter]) => {
    const minimum = values[parameter];
    return typeof minimum === 'number' && Number.isSafeInteger(minimum) && minimum > 0
      ? [{ kind, minimum }]
      : [];
  });

/** The `v<n>` label of Trust & Risk as a number, or undefined. */
const versionNumberOf = (label: string): number | undefined => {
  const version = /^v([1-9][0-9]*)$/.exec(label)?.[1];
  return version === undefined ? undefined : Number(version);
};

/** The kinds a deny names short, in the vocabulary's order. */
const shortKindsOf = (reasonCodes: readonly string[]): EvidenceKind[] =>
  EVIDENCE_KINDS.filter((kind) => reasonCodes.some((reason) => SHORT_REASONS[reason] === kind));

/**
 * The completion gate (review M4; ADR-0010 PE-22; OD-W5-08): `service.completion-evidence` is
 * evaluated through Trust & Risk with the verified evidence counts as context; the decision is
 * recorded by Trust & Risk and its id is stored with the completion. No active version, a `review`
 * outcome, an empty or invalid version: not configured, a person resolves it (the fail-closed
 * behaviour of before). A shortfall: `SERVICE_COMPLETION_CONDITIONS_NOT_MET` with the kinds. An
 * allow: the decided version's values become the conditions the FIX-SVC-003 rule checks again.
 * Any other failure is the retryable port error, never a pass (S6).
 */
async function completionGate(
  runtime: ServiceRuntime,
  context: { readonly workOrderId: string; readonly actorUserId: string },
  evidence: readonly CompletionEvidence[],
): Promise<{ readonly conditions: CompletionConditions; readonly decisionId: string }> {
  if (runtime.policy === undefined) throw unconfigured('POLICY_NOT_COMPOSED');
  const counts = verifiedCounts(evidence);
  let decision;
  try {
    decision = await runtime.policy.evaluate({
      policyName: COMPLETION_EVIDENCE_POLICY_NAME,
      subject: { type: 'work_order', id: context.workOrderId },
      scope: { geography: {} },
      context: completionContext(context.workOrderId, counts),
      operationId: runtime.newId(),
      actor: { type: 'user', id: context.actorUserId },
    });
  } catch (error) {
    if (isAppError(error) && error.code === 'POLICY_UNRESOLVED' && isNoActiveVersion(error)) {
      throw unconfigured('NO_ACTIVE_VERSION');
    }
    throw portUnavailable();
  }
  // FIX-SVC-005 F-3: an answer about another policy is no answer about this one (never a pass).
  // A deterministic wiring fault no retry can cure: logged at error level for an operator (review)
  if (decision.policyName !== COMPLETION_EVIDENCE_POLICY_NAME) {
    try {
      runtime.logger.error('service completion policy answered for another policy', {
        operation: 'CompleteWork',
        aggregate_type: 'WorkOrder',
        aggregate_id: context.workOrderId,
        error_code: 'SERVICE_PORT_UNAVAILABLE',
        ops_review: true,
      });
    } catch {
      // telemetry never fails the work
    }
    throw portUnavailable();
  }
  if (decision.outcome === 'deny') {
    const missing = shortKindsOf(decision.reasonCodes);
    if (missing.length > 0) {
      throw new AppError(SERVICE_COMPLETION_CONDITIONS_NOT_MET, {
        details: { missing_kinds: missing },
      });
    }
    throw unconfigured('DENY_WITHOUT_SHORTFALL', decision.decisionId);
  }
  if (decision.outcome !== 'allow') {
    throw unconfigured('POLICY_OUTCOME_NOT_DECIDED', decision.decisionId);
  }
  let values;
  try {
    values = await runtime.policy.valuesOf(decision);
  } catch {
    throw portUnavailable();
  }
  const version = versionNumberOf(decision.policyVersion);
  if (version === undefined) throw portUnavailable();
  return {
    conditions: {
      policyName: decision.policyName,
      policyVersion: version,
      requiredEvidence: requiredEvidenceOf(values),
    },
    decisionId: decision.decisionId,
  };
}

/** FIX-TECH-012 D-3: what `GetCompletionEvidence` states about completion. */
export interface CompletionReadiness {
  readonly canComplete: boolean;
  readonly check: CompletionCheckDto;
}

/**
 * FIX-TECH-012 D-3: what `CompleteWork` would answer now, by the command's own steps in its order,
 * for the work order's technician the read has already admitted (the read's `visibleWorkOrder` runs
 * the command's technician and assignment checks; the version check passes by construction for the
 * version the read states). The state rule first, then the port, the policy (PREVIEWED: no decision
 * or audit row is recorded, ADR-0010 PE-22), the decided values and the domain rule over the same
 * evidence. Each refusal maps to the status of the command's answer; nothing here allows by default:
 * a port that cannot answer, or no preview, is `UNAVAILABLE`. The command evaluates again and its
 * answer is final.
 */
export async function completionReadiness(
  runtime: ServiceRuntime,
  workOrder: WorkOrder,
  evidence: readonly CompletionEvidence[],
): Promise<CompletionReadiness> {
  const counts = verifiedCounts(evidence);
  const statement = (
    status: CompletionCheckStatus,
    required: readonly { readonly kind: EvidenceKind; readonly minimum: number }[] = [],
    missing: readonly EvidenceKind[] = [],
  ): CompletionReadiness =>
    Object.freeze({
      canComplete: status === 'READY',
      check: Object.freeze({
        status,
        missing_kinds: Object.freeze([...missing]),
        required_evidence: Object.freeze(
          required.map((r) =>
            Object.freeze({
              evidence_kind: r.kind,
              minimum: r.minimum,
              verified_count: counts.get(r.kind) ?? 0,
            }),
          ),
        ),
      }),
    });
  try {
    moveTarget(WORK_ORDER_MACHINE, workOrder.state, 'completeWork');
  } catch (error) {
    if (isAppError(error) && error.code === SERVICE_INVALID_STATE_TRANSITION.code) {
      return statement('NOT_NOW');
    }
    throw error;
  }
  const port = runtime.policy;
  if (port === undefined) return statement('CONDITIONS_UNCONFIGURED');
  if (port.preview === undefined) return statement('UNAVAILABLE');
  let preview;
  try {
    preview = await port.preview({
      policyName: COMPLETION_EVIDENCE_POLICY_NAME,
      subject: { type: 'work_order', id: workOrder.id },
      scope: { geography: {} },
      context: completionContext(workOrder.id, counts),
    });
  } catch (error) {
    if (isAppError(error) && error.code === 'POLICY_UNRESOLVED' && isNoActiveVersion(error)) {
      return statement('CONDITIONS_UNCONFIGURED');
    }
    return statement('UNAVAILABLE');
  }
  if (preview.policyName !== COMPLETION_EVIDENCE_POLICY_NAME) return statement('UNAVAILABLE');
  if (preview.outcome !== 'allow' && preview.outcome !== 'deny') {
    return statement('CONDITIONS_UNCONFIGURED');
  }
  const version = versionNumberOf(preview.policyVersion);
  let values: Readonly<Record<string, unknown>> | undefined;
  try {
    values = await port.valuesOf(preview);
  } catch {
    values = undefined;
  }
  if (preview.outcome === 'deny') {
    const missing = shortKindsOf(preview.reasonCodes);
    if (missing.length === 0) return statement('CONDITIONS_UNCONFIGURED');
    // the minimums are stated when they can be read; the refusal stands either way
    return statement(
      'CONDITIONS_NOT_MET',
      values === undefined ? [] : requiredEvidenceOf(values),
      missing,
    );
  }
  if (values === undefined || version === undefined) return statement('UNAVAILABLE');
  const required = requiredEvidenceOf(values);
  try {
    requireCompletionConditions(
      { policyName: preview.policyName, policyVersion: version, requiredEvidence: required },
      evidence,
      workOrder.id,
      'CompleteWork',
    );
  } catch (error) {
    if (isAppError(error) && error.code === SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED.code) {
      return statement('CONDITIONS_UNCONFIGURED', required);
    }
    if (isAppError(error) && error.code === SERVICE_COMPLETION_CONDITIONS_NOT_MET.code) {
      const listed = (error.details as { missing_kinds?: unknown } | undefined)?.missing_kinds;
      const missing = Array.isArray(listed)
        ? EVIDENCE_KINDS.filter((k) => (listed as unknown[]).includes(k))
        : [];
      return statement('CONDITIONS_NOT_MET', required, missing);
    }
    throw error;
  }
  return statement('READY', required);
}

/**
 * `CompleteWork` (invariant 5; OD-W5-08): refused unless the completion evidence policy allows it
 * (above); the FIX-SVC-003 rule checks the decided conditions again over the same evidence. A work
 * order that is not in progress is refused before any decision is asked for. Ending the assignment
 * is Fulfillment's, from the event (FIX-SVC-004, OD-W5-11; D-16): never a write here.
 */
export const completeWorkCommand = (
  runtime: ServiceRuntime,
  tx: Transaction,
  input: WorkOrderCommandInput,
): Promise<CommandResult<WorkOrderCommandData>> =>
  asAssignedTechnician(runtime, tx, input, 'CompleteWork', async (c) => {
    // the state first: no policy decision is recorded for a completion the machine refuses anyway
    moveTarget(WORK_ORDER_MACHINE, c.workOrder.state, 'completeWork');
    const evidence = await runtime.evidence.listEvidence(tx, c.workOrder.id);
    let gate: Awaited<ReturnType<typeof completionGate>> | undefined;
    let complete: ReturnType<typeof completeWork>;
    try {
      gate = await completionGate(
        runtime,
        { workOrderId: c.workOrder.id, actorUserId: c.actor.userId },
        evidence,
      );
      complete = completeWork(c.workOrder, {
        actor: c.technician,
        conditions: gate.conditions,
        evidence,
        completedAt: c.now,
      });
    } catch (error) {
      // FIX-SVC-007 D-4: a refusal for unconfigured conditions carries the attempt's facts, so the
      // application records it after this transaction refused (the refusal itself is unchanged)
      throw withRefusalAttempt(error, {
        workOrder: c.workOrder,
        actorUserId: c.actor.userId,
        attemptedAt: c.now,
        allowedDecisionId: gate?.decisionId ?? null,
      });
    }
    const completed = await save(runtime, tx, complete.change);
    const { completion } = await runtime.workOrders.recordTechnicianCompletion(
      tx,
      completed.id,
      completed.version,
      { ...complete.completion, policyDecisionId: gate.decisionId },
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
        policy_name: complete.conditionsApplied.policyName,
        policy_version: complete.conditionsApplied.policyVersion,
        policy_decision_id: gate.decisionId,
      },
    });
    return result('changed', after);
  });

// RecordRejectionPath (OD-W5-06 option A; review M3) -------------------------------------------------

export interface RejectionPathInput extends WorkOrderCommandInput {
  /** `RESUME` (continue under the last authorised scope) or `CANCEL` (stop). */
  readonly choice: unknown;
}

/**
 * `RecordRejectionPathChoice`: after the homeowner rejected a scope change, the work order's own
 * technician records the path; nothing moves until a person confirms it (`ConfirmRejectionPath`).
 */
export const recordRejectionPathChoiceCommand = (
  runtime: ServiceRuntime,
  tx: Transaction,
  input: RejectionPathInput,
): Promise<CommandResult<WorkOrderCommandData>> =>
  asAssignedTechnician(runtime, tx, input, 'RecordRejectionPathChoice', async (c) => {
    if (!isRejectionPath(input.choice)) throw requestInvalid(['choice']);
    const choice = input.choice;
    const scope = await scopeHistoryOf(runtime, tx, c.workOrder.id);
    const rejected = rejectedChange(scope);
    const write = prepareRejectionPathChoice(c.workOrder, {
      actor: c.technician,
      choice,
      chosenAt: c.now,
      scope,
      existing:
        rejected === undefined
          ? undefined
          : await runtime.workOrders.loadRejectionPathChoice(tx, rejected.id),
    });
    const recorded = await runtime.workOrders.recordRejectionPathChoice(
      tx,
      c.workOrder.id,
      write.expectedVersion,
      write.input,
    );
    const after = await reload(runtime, tx, c.workOrder.id);
    await handOver(
      runtime,
      tx,
      'RecordRejectionPathChoice',
      [
        childRecord(
          'RejectionPathChoice',
          'recordRejectionPathChoice',
          recorded.choice.id,
          c.workOrder,
        ),
      ],
      c.actor,
    );
    await auditWorkOrder(runtime, tx, {
      actor: c.actor,
      action: 'work-order.rejection-path.record',
      before: c.workOrder,
      after,
      extra: { scope_change_id: recorded.choice.scopeChangeId, choice },
    });
    return result('created', after, { rejection_path: toRejectionPathChoiceDto(recorded.choice) });
  });
