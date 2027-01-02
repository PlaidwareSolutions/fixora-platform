import { toWire } from '@fixora/money';
import type { Transaction } from '@fixora/platform-database';
import { AppError, isAppError } from '@fixora/platform-errors';

import {
  type CompletionEvidenceListDto,
  type CurrentScopeDto,
  type CustomerApprovalStatusDto,
  type InstalledPartsDto,
  type PendingLiveness,
  type PendingScopeChangeListDto,
  type RejectionPathLiveness,
  type ScopeHistoryDto,
  type ScopeVersionDto,
  type UnconfirmedRejectionPathListDto,
  type ServiceOutcomeViewDto,
  type TechnicianFindingsDto,
  type WorkOrderDto,
  type RejectionPathViewDto,
  type HomeownerWorkOrderListDto,
  type WorkOrderListDto,
  type WorkTasksDto,
  toRejectionPathChoiceDto,
  toInstalledPartDto,
  toCompletionEvidenceDto,
  toScopeChangeDto,
  toScopeVersionDto,
  toServiceOutcomeDto,
  toTechnicianFindingDto,
  toHomeownerWorkOrderDto,
  toWorkOrderDto,
  toWorkTaskDto,
} from '../../domain/aggregates/dto.js';
import type {
  PendingScopeChange,
  RejectionPathChoice,
  ScopeVersion,
  UnconfirmedRejectionPath,
  WorkOrder,
} from '../../domain/aggregates/model.js';
import { priceChange, scopePriceToWire } from '../../domain/value-objects/price.js';
import { SERVICE_WORK_ORDER_NOT_FOUND } from '../../domain/errors/service-errors.js';
import { SERVICE_ACTOR_NOT_PERMITTED } from '../../domain/errors/service-rule-errors.js';
import {
  type ScopeChangeOptions,
  type ScopeCommandOptions,
  type ScopeDecisionOptions,
  customerConcernOptions,
  customerSignoffOptions,
  evidenceWriteOptions,
  findingWriteOptions,
  installedPartWriteOptions,
  rejectedChange,
  rejectionPathAwaitingConfirmation,
  scopeChangeOptions,
  scopeCommandOptions,
  scopeDecisionOptions,
  workTaskWriteOptions,
} from '../../domain/state-machines/child-writes.js';
import { WORK_ORDER_MACHINE } from '../../domain/state-machines/transitions.js';
import { mayAcceptWorkOrder } from '../../domain/state-machines/work-order-operations.js';
import {
  type ScopeHistory,
  authorisedScopeVersion,
  pendingScopeChange,
} from '../../domain/state-machines/scope.js';
import { isUuid } from '../../domain/value-objects/checks.js';
import { scopeHistoryOf } from '../commands/context.js';
import { issuableEvidenceLimits } from '../commands/evidence-commands.js';
import { completionReadiness } from '../commands/technician-commands.js';
import {
  type ServiceRuntime,
  isLiveAssignmentOf,
  notParticipant,
  portUnavailable,
  requestInvalid,
  requestParties,
  requireIndependentOf,
  requireLiveAssignment,
  technicianActorFor,
} from '../commands/runtime.js';

/**
 * The queries of specification section 8 and the A-3 list queries (FIX-SVC-002 plan section 4).
 * Each returns a purpose-built DTO, never a row: no assignment, technician, user or actor id, no
 * bucket or object key, and no amount but the technician-confirmed price of a scope version
 * (FIX-SVC-006; OD-W6-04 option A). Authorization is the route's (property grant for the
 * homeowner, the assignee's contractor for the technician, a staff key for staff); the query
 * re-checks the technician's relation (an ACTIVE row that is the work order's technician, D-13).
 * The homeowner reads no evidence (OD-W5-10: a separate privacy decision); since FIX-HO-014 D-2
 * (OD-W7-09 placeholder C) the request's creator reads the findings, parts and outcome of completed
 * work, and no other household viewer does.
 */

/** The page bound of a list (input hygiene, not a business value; the FIX-FUL-002 `LIST_LIMIT`). */
export const LIST_LIMIT = 50;

export type WorkOrderViewer =
  | { readonly kind: 'TECHNICIAN'; readonly userId: string }
  | { readonly kind: 'HOMEOWNER'; readonly userId: string }
  | { readonly kind: 'STAFF'; readonly userId: string };

async function visibleWorkOrder(
  runtime: ServiceRuntime,
  tx: Transaction,
  viewer: WorkOrderViewer,
  workOrderId: string,
): Promise<WorkOrder> {
  if (!isUuid(workOrderId)) throw requestInvalid(['work_order_id']);
  const workOrder = await runtime.workOrders.loadWorkOrder(tx, workOrderId);
  if (viewer.kind === 'STAFF') {
    if (workOrder === undefined) throw new AppError(SERVICE_WORK_ORDER_NOT_FOUND);
    return workOrder;
  }
  // an unknown work order answers like a foreign one (no existence oracle, D-18)
  if (workOrder === undefined) throw notParticipant();
  if (viewer.kind === 'TECHNICIAN') {
    await technicianActorFor(runtime, viewer.userId, workOrder);
    // review M1: a displaced technician reads nothing once the assignment ended (the access-after
    // period of OD-W4-09 is open: refuse); the homeowner's own reads are not tied to the assignment
    await requireLiveAssignment(runtime, workOrder);
  }
  return workOrder;
}

/** `GetWorkOrder`. */
export async function getWorkOrder(
  runtime: ServiceRuntime,
  tx: Transaction,
  viewer: WorkOrderViewer,
  workOrderId: string,
): Promise<WorkOrderDto> {
  return toWorkOrderDto(await visibleWorkOrder(runtime, tx, viewer, workOrderId));
}

/**
 * A household read as read inside its transaction, before the price visibility step (FIX-TECH-021
 * review MAJOR-1; OD-SVC-006-03 option C): `withPriceVisibility` completes it after it closed.
 */
export interface PricedRead<T> {
  readonly dto: T;
  readonly viewer: WorkOrderViewer;
  readonly workOrder: WorkOrder;
}

/**
 * OD-SVC-006-03 option C (founder round 21): only the request's creator in the household sees the
 * price; household owners and members who did not create the request read the scope words without
 * it. The creator is the fact the decision commands use (`requestParties`, the Fulfillment port, the
 * FIX-HO-012 `withDecisionRights` precedent), asked AFTER the read's transaction closed (lesson 8).
 * A port failure withholds the price, never shows it. The work order's technician (who enters the
 * price, OD-W6-04 option A) and staff are not household viewers and are unchanged; no staff route
 * reads a scope.
 */
export async function householdSeesPrice(
  runtime: ServiceRuntime,
  viewer: WorkOrderViewer,
  workOrder: WorkOrder,
): Promise<boolean> {
  if (viewer.kind !== 'HOMEOWNER') return true;
  try {
    const parties = await requestParties(runtime, workOrder.serviceRequestId);
    return parties !== null && parties.requesterUserId === viewer.userId;
  } catch {
    return false;
  }
}

const unpricedVersion = (version: ScopeVersionDto): ScopeVersionDto =>
  Object.freeze({ ...version, price: null });

/** The current scope with every price withheld (the contract's "no price"). */
export function withoutPricesCurrent(dto: CurrentScopeDto): CurrentScopeDto {
  return Object.freeze({
    ...dto,
    current: dto.current === null ? null : unpricedVersion(dto.current),
  });
}

/** The history with every version's price withheld. */
export function withoutPricesHistory(dto: ScopeHistoryDto): ScopeHistoryDto {
  return Object.freeze({ ...dto, versions: Object.freeze(dto.versions.map(unpricedVersion)) });
}

/** Completes a household read: the prices stay only for a viewer who may see them. */
export async function withPriceVisibility<T>(
  runtime: ServiceRuntime,
  read: PricedRead<T>,
  strip: (dto: T) => T,
): Promise<T> {
  return (await householdSeesPrice(runtime, read.viewer, read.workOrder))
    ? read.dto
    : strip(read.dto);
}

/**
 * FIX-TECH-008, FIX-TECH-009 and FIX-TECH-021 D-3/D-4: what the scope commands accept now, by
 * their own steps, for the technician the read has just admitted; every other viewer (a household
 * reader, staff) is offered nothing.
 */
export function viewerScopeOptions(
  viewerKind: WorkOrderViewer['kind'],
  workOrder: WorkOrder,
  scope: ScopeHistory,
  recordedPath: RejectionPathChoice | undefined,
): { readonly options: ScopeCommandOptions; readonly changeOptions: ScopeChangeOptions } {
  if (viewerKind !== 'TECHNICIAN') {
    return Object.freeze({
      options: Object.freeze({ canConfirm: false, canConfirmWithPrice: false, canStart: false }),
      changeOptions: Object.freeze({
        canRequestChange: false,
        canRequestChangeWithPrice: false,
        canRecordRejectionPath: false,
      }),
    });
  }
  return Object.freeze({
    options: scopeCommandOptions(workOrder, scope),
    changeOptions: scopeChangeOptions(workOrder, scope, recordedPath),
  });
}

/** `GetCurrentScope`: the authorised version, and the proposal waiting for the homeowner. */
export async function getCurrentScope(
  runtime: ServiceRuntime,
  tx: Transaction,
  viewer: WorkOrderViewer,
  workOrderId: string,
): Promise<PricedRead<CurrentScopeDto>> {
  const workOrder = await visibleWorkOrder(runtime, tx, viewer, workOrderId);
  const scope = await scopeHistoryOf(runtime, tx, workOrder.id);
  const current = authorisedScopeVersion(scope);
  const pending = pendingScopeChange(scope);
  const technicianViewer = viewer.kind === 'TECHNICIAN';
  // FIX-TECH-009 D-3: the path recorded after the latest rejection, loaded exactly as
  // `RecordRejectionPathChoice` loads it (same transaction, same domain; no call elsewhere). Technician only.
  const rejected = technicianViewer ? rejectedChange(scope) : undefined;
  const recordedPath =
    rejected === undefined
      ? undefined
      : await runtime.workOrders.loadRejectionPathChoice(tx, rejected.id);
  const { options, changeOptions } = viewerScopeOptions(
    viewer.kind,
    workOrder,
    scope,
    recordedPath,
  );
  const dto: CurrentScopeDto = Object.freeze({
    work_order_id: workOrder.id,
    work_order_state: workOrder.state,
    current: current === undefined ? null : toScopeVersionDto(current),
    pending_change: pending === undefined ? null : toScopeChangeDto(pending),
    work_order_version: workOrder.version,
    can_confirm_scope: options.canConfirm,
    can_start_work: options.canStart,
    can_request_scope_change: changeOptions.canRequestChange,
    can_record_rejection_path: changeOptions.canRecordRejectionPath,
    rejection_path: recordedPath === undefined ? null : toRejectionPathChoiceDto(recordedPath),
    // FIX-TECH-021 D-4: what the priced operations (confirmScopeV2, requestScopeChangeV2) accept now
    can_confirm_scope_with_price: options.canConfirmWithPrice,
    can_request_scope_change_with_price: changeOptions.canRequestChangeWithPrice,
  });
  return Object.freeze({ dto, viewer, workOrder });
}

/** `GetScopeHistory`: every version and change, oldest first. */
export async function getScopeHistory(
  runtime: ServiceRuntime,
  tx: Transaction,
  viewer: WorkOrderViewer,
  workOrderId: string,
): Promise<PricedRead<ScopeHistoryDto>> {
  const workOrder = await visibleWorkOrder(runtime, tx, viewer, workOrderId);
  const scope = await scopeHistoryOf(runtime, tx, workOrder.id);
  const dto: ScopeHistoryDto = Object.freeze({
    work_order_id: workOrder.id,
    current_scope_version_id: authorisedScopeVersion(scope)?.id ?? null,
    versions: Object.freeze(scope.versions.map(toScopeVersionDto)),
    changes: Object.freeze(scope.changes.map(toScopeChangeDto)),
  });
  return Object.freeze({ dto, viewer, workOrder });
}

/**
 * FIX-HO-014 D-2 (OD-W7-09 placeholder C): the states in which a work order's work is complete.
 * `CLOSED` is entered only from `CUSTOMER_REVIEW`, which is entered only from `COMPLETED` (the
 * ended-assignment close goes to `CANCELLED`), so each of the three follows a technician completion.
 */
export const COMPLETED_WORK_STATES = Object.freeze([
  'COMPLETED',
  'CUSTOMER_REVIEW',
  'CLOSED',
] as const satisfies readonly WorkOrder['state'][]);

/**
 * A household read as read inside its transaction, before the creator step (FIX-HO-014 D-2):
 * `forRequestCreator` completes it after the transaction closed (lesson 8).
 */
export interface CreatorRead<T> {
  readonly dto: T;
  readonly viewer: WorkOrderViewer;
  readonly workOrder: WorkOrder;
}

/**
 * FIX-HO-014 D-2 (OD-W7-09 placeholder C): of the household, only the request's creator reads the
 * technician's record of completed work (findings, installed parts, outcome) as text. The creator is
 * the fact the decision commands use (`requestParties`, the Fulfillment port), asked AFTER the read's
 * transaction closed. Any other household viewer (a member or co-owner who did not book, a later
 * owner, another household) is the non-participant answer; a failed port read is the retryable port
 * error, never a pass (S6). Technician and staff viewers are unchanged.
 */
export async function forRequestCreator<T>(
  runtime: ServiceRuntime,
  read: CreatorRead<T>,
): Promise<T> {
  if (read.viewer.kind !== 'HOMEOWNER') return read.dto;
  const parties = await requestParties(runtime, read.workOrder.serviceRequestId);
  if (parties?.requesterUserId !== read.viewer.userId) throw notParticipant();
  return read.dto;
}

/**
 * FIX-HO-014 D-2: a household viewer reads findings and parts only of completed work (OD-W7-09 is
 * about completed work; before completion the answer is the non-participant one, OD-W5-10).
 */
function requireCompletedForHousehold(viewer: WorkOrderViewer, workOrder: WorkOrder): void {
  if (
    viewer.kind === 'HOMEOWNER' &&
    !(COMPLETED_WORK_STATES as readonly string[]).includes(workOrder.state)
  ) {
    throw notParticipant();
  }
}

/**
 * FIX-HO-014 review MINOR-1: the rows a household viewer reads, the ones no other row supersedes
 * (a correction replaces what it names, invariant 6; the `GetServiceOutcome` rule), so the server,
 * not the client, decides what the homeowner sees as the record. Other viewers read every row.
 */
function currentForHousehold<T extends { readonly id: string }>(
  viewer: WorkOrderViewer,
  rows: readonly T[],
  supersedes: (row: T) => string | null,
): readonly T[] {
  if (viewer.kind !== 'HOMEOWNER') return rows;
  const superseded = new Set(rows.map(supersedes));
  return rows.filter((row) => !superseded.has(row.id));
}

/**
 * `GetTechnicianFindings`: the technician's own record (invariant 1); superseded rows included.
 * FIX-HO-014 D-2: a household viewer of completed work, completed by `forRequestCreator`; review
 * MINOR-1: a household viewer reads only the current findings.
 */
export async function getTechnicianFindings(
  runtime: ServiceRuntime,
  tx: Transaction,
  viewer: WorkOrderViewer,
  workOrderId: string,
): Promise<CreatorRead<TechnicianFindingsDto>> {
  const workOrder = await visibleWorkOrder(runtime, tx, viewer, workOrderId);
  requireCompletedForHousehold(viewer, workOrder);
  const findings = await runtime.workOrders.listFindings(tx, workOrder.id);
  // FIX-TECH-007 D-3: the command's own rules, for the technician the read has just admitted
  const options =
    viewer.kind === 'TECHNICIAN'
      ? findingWriteOptions(workOrder, findings)
      : { canRecord: false, correctableIds: [] };
  const dto: TechnicianFindingsDto = Object.freeze({
    work_order_id: workOrder.id,
    findings: Object.freeze(
      currentForHousehold(viewer, findings, (f) => f.supersedesFindingId).map(
        toTechnicianFindingDto,
      ),
    ),
    work_order_version: workOrder.version,
    can_record_finding: options.canRecord,
    correctable_finding_ids: Object.freeze([...options.correctableIds]),
    can_accept_work_order: viewer.kind === 'TECHNICIAN' && mayAcceptWorkOrder(workOrder),
  });
  return Object.freeze({ dto, viewer, workOrder });
}

/**
 * `GetWorkTasks` (FIX-TECH-022 D-3): the work order's tasks and what `RecordWorkTask` accepts now,
 * by the command's own rule. One set query for the tasks and the scope history the command loads, in
 * this read's transaction; no call to another domain beyond the technician checks every sibling read
 * makes. Not paged, as the sibling reads. A household viewer is refused as a non-participant: no
 * household task view is asked for (plan D-3).
 */
export async function getWorkTasks(
  runtime: ServiceRuntime,
  tx: Transaction,
  viewer: WorkOrderViewer,
  workOrderId: string,
): Promise<WorkTasksDto> {
  const workOrder = await visibleWorkOrder(runtime, tx, viewer, workOrderId);
  if (viewer.kind === 'HOMEOWNER') throw notParticipant();
  const tasks = await runtime.workOrders.listWorkTasks(tx, workOrder.id);
  const options =
    viewer.kind === 'TECHNICIAN'
      ? workTaskWriteOptions(workOrder, await scopeHistoryOf(runtime, tx, workOrder.id))
      : { canRecord: false, scopeVersionId: null };
  return Object.freeze({
    work_order_id: workOrder.id,
    tasks: Object.freeze(tasks.map(toWorkTaskDto)),
    work_order_version: workOrder.version,
    can_record_task: options.canRecord,
    scope_version_id: options.scopeVersionId,
  });
}

/**
 * `GetInstalledParts` (FIX-TECH-011 D-3): the work order's installed parts, superseded ones
 * included (invariant 6), and what `RecordInstalledPart` accepts now, by the command's own rule.
 * One set query per record kind (parts, tasks, scope), the same ones the command loads, in this
 * read's transaction; no call to another domain beyond the technician checks every sibling read
 * makes before it. Not paged, as the sibling findings and evidence reads: the command itself reads
 * every part of the work order, so the read never shows fewer than the rule sees.
 */
export async function getInstalledParts(
  runtime: ServiceRuntime,
  tx: Transaction,
  viewer: WorkOrderViewer,
  workOrderId: string,
): Promise<CreatorRead<InstalledPartsDto>> {
  const workOrder = await visibleWorkOrder(runtime, tx, viewer, workOrderId);
  // FIX-HO-014 D-2: a household viewer of completed work, completed by `forRequestCreator`
  requireCompletedForHousehold(viewer, workOrder);
  const parts = await runtime.workOrders.listInstalledParts(tx, workOrder.id);
  const options =
    viewer.kind === 'TECHNICIAN'
      ? installedPartWriteOptions(
          workOrder,
          parts,
          await runtime.workOrders.listWorkTasks(tx, workOrder.id),
          await scopeHistoryOf(runtime, tx, workOrder.id),
        )
      : { canRecord: false, correctableIds: [] };
  const dto: InstalledPartsDto = Object.freeze({
    work_order_id: workOrder.id,
    // FIX-HO-014 review MINOR-1: a household viewer reads only the current parts
    parts: Object.freeze(
      currentForHousehold(viewer, parts, (p) => p.supersedesInstalledPartId).map(
        toInstalledPartDto,
      ),
    ),
    work_order_version: workOrder.version,
    can_record_part: options.canRecord,
    correctable_part_ids: Object.freeze([...options.correctableIds]),
  });
  return Object.freeze({ dto, viewer, workOrder });
}

/**
 * `GetCompletionEvidence`: metadata only, never the key or the bucket (RESTRICTED objects), and
 * (FIX-TECH-010 D-3) whether the evidence commands accept a photo now, with the configured limits,
 * and (FIX-TECH-012 D-3) whether `CompleteWork` accepts a completion now and what it needs.
 */
export async function getCompletionEvidence(
  runtime: ServiceRuntime,
  tx: Transaction,
  viewer: WorkOrderViewer,
  workOrderId: string,
): Promise<CompletionEvidenceListDto> {
  if (viewer.kind === 'HOMEOWNER') throw notParticipant();
  const workOrder = await visibleWorkOrder(runtime, tx, viewer, workOrderId);
  const evidence = await runtime.evidence.listEvidence(tx, workOrder.id);
  // FIX-TECH-010 D-3: the commands' own state rule, for the technician the read has just admitted
  const canAdd = viewer.kind === 'TECHNICIAN' && evidenceWriteOptions(workOrder).canAdd;
  // review m1: the limits the upload request would check, null without limits or without a store
  const limits = issuableEvidenceLimits(runtime);
  // FIX-TECH-012 D-3: CompleteWork's own steps, the policy previewed (nothing recorded); technician only
  const completion =
    viewer.kind === 'TECHNICIAN'
      ? await completionReadiness(runtime, workOrder, evidence)
      : NOT_NOW_FOR_OTHERS;
  return Object.freeze({
    work_order_id: workOrder.id,
    evidence: Object.freeze(evidence.map(toCompletionEvidenceDto)),
    can_add_evidence: canAdd,
    evidence_limits:
      limits === null
        ? null
        : Object.freeze({
            allowed_content_types: Object.freeze([...limits.allowedContentTypes]),
            max_size_bytes: limits.maxSizeBytes,
          }),
    can_complete_work: completion.canComplete,
    work_order_version: workOrder.version,
    completion_check: completion.check,
  });
}

/** FIX-TECH-012 D-3: only the work order's own technician completes; any other viewer is told not now. */
const NOT_NOW_FOR_OTHERS = Object.freeze({
  canComplete: false,
  check: Object.freeze({
    status: 'NOT_NOW' as const,
    missing_kinds: Object.freeze([]),
    required_evidence: Object.freeze([]),
  }),
});

/**
 * `GetServiceOutcome`: the outcome nothing supersedes (invariant 6), or null. FIX-HO-014 D-2
 * (OD-W7-09 placeholder C): a household viewer reads it only as the request's creator, completed by
 * `withSignoffRight` (no state rule: an outcome is written only once the work is completed).
 * FIX-HO-014 Part 2: for a household viewer, and only while this composition serves a sign-off
 * statement (OD-W7-13), the sign-off command's own pure steps are run in this transaction
 * (`customerSignoffOptions`); the actor steps are asked after it closed. FIX-HO-014 hand-off H-8:
 * for a household viewer, `RecordCustomerConcern`'s own state rule is run the same way
 * (`customerConcernOptions`); its actor steps are the same two, asked after the transaction.
 */
export async function getServiceOutcome(
  runtime: ServiceRuntime,
  tx: Transaction,
  viewer: WorkOrderViewer,
  workOrderId: string,
): Promise<SignoffRead> {
  const workOrder = await visibleWorkOrder(runtime, tx, viewer, workOrderId);
  const outcomes = await runtime.workOrders.listServiceOutcomes(tx, workOrder.id);
  const superseded = new Set(outcomes.map((o) => o.supersedesOutcomeId));
  const current = outcomes.filter((o) => !superseded.has(o.id)).at(-1);
  const dto = Object.freeze({
    work_order_id: workOrder.id,
    outcome: current === undefined ? null : toServiceOutcomeDto(current),
    work_order_version: workOrder.version,
  });
  const signoffNow =
    viewer.kind === 'HOMEOWNER' &&
    runtime.signoffStatementVersion !== null &&
    customerSignoffOptions(workOrder, {
      completion: await runtime.workOrders.loadTechnicianCompletion(tx, workOrder.id),
      existing: await runtime.workOrders.loadCustomerSignoff(tx, workOrder.id),
      signerUserId: viewer.userId,
      at: runtime.clock(),
    }).canSignOff;
  // H-8: the concern command's state rule; no statement gate (OD-W7-13 governs the sign-off wording)
  const concernNow = viewer.kind === 'HOMEOWNER' && customerConcernOptions(workOrder).canReport;
  return Object.freeze({ dto, viewer, workOrder, signoffNow, concernNow });
}

/** The outcome as read inside its transaction, before the creator, sign-off and concern steps. */
export interface SignoffRead extends CreatorRead<
  Omit<ServiceOutcomeViewDto, 'can_sign_off' | 'can_report_problem'>
> {
  /** What the sign-off command's pure steps accept now (household viewer, statement served). */
  readonly signoffNow: boolean;
  /** What the concern command's state rule accepts now (household viewer). */
  readonly concernNow: boolean;
}

/**
 * FIX-HO-014 Part 2: completes `GetServiceOutcome` AFTER its transaction closed (lesson 8). First
 * the creator step of D-2 (`forRequestCreator`: any other household viewer is refused, a failed read
 * is the retryable port error). Then, only when the pure steps accept a sign-off, the command's
 * remaining actor step through the port: independent of the work order's technician
 * (OD-SVC-005-01, fail closed). A non-participant answer is false; a failed port read propagates as
 * the retryable port error, never a pass (S6). The recent sign-in is the route's check and is not
 * stated here. Technician and staff viewers read false. FIX-HO-014 hand-off H-8:
 * `can_report_problem` is stated the same way from `RecordCustomerConcern`'s steps (the creator
 * step above, the state rule in the transaction, the same independence check), with no statement
 * gate; one independence read serves both statements.
 */
export async function withSignoffRight(
  runtime: ServiceRuntime,
  read: SignoffRead,
): Promise<ServiceOutcomeViewDto> {
  const dto = await forRequestCreator(runtime, read);
  let independent = false;
  if (read.viewer.kind === 'HOMEOWNER' && (read.signoffNow || read.concernNow)) {
    try {
      await requireIndependentOf(runtime, read.viewer.userId, read.workOrder);
      independent = true;
    } catch (failure) {
      if (!(isAppError(failure) && failure.code === SERVICE_ACTOR_NOT_PERMITTED.code)) {
        throw failure;
      }
    }
  }
  return Object.freeze({
    ...dto,
    can_sign_off: independent && read.signoffNow,
    can_report_problem: independent && read.concernNow,
  });
}

/**
 * FIX-SVC-006 D-7: what the homeowner approves with a change: both prices and the signed change
 * between their totals (`@fixora/money` `subtract`, exact), computed here, never by a client.
 */
function approvalPrices(base: ScopeVersion, proposed: ScopeVersion) {
  const change = priceChange(base.price, proposed.price);
  return {
    base_price: base.price === null ? null : scopePriceToWire(base.price),
    proposed_price: proposed.price === null ? null : scopePriceToWire(proposed.price),
    price_change: change === null ? null : toWire(change),
  };
}

/** The approval status as read inside the transaction, before the actor steps (FIX-HO-012 D-2). */
export interface CustomerApprovalStatusRead {
  readonly status: Omit<
    CustomerApprovalStatusDto,
    'can_approve_scope_change' | 'can_reject_scope_change'
  >;
  readonly viewer: WorkOrderViewer;
  readonly workOrder: WorkOrder;
  /** What the commands' pure steps accept now; the actor steps are asked after the transaction. */
  readonly options: ScopeDecisionOptions;
}

/**
 * `GetCustomerApprovalStatus`: what the homeowner is asked to decide, with the version to send back
 * (invariant 4), or the latest decision, with the technician-confirmed prices (FIX-SVC-006). This
 * is the part inside the read's transaction; `withDecisionRights` completes it after it closed.
 */
export async function getCustomerApprovalStatus(
  runtime: ServiceRuntime,
  tx: Transaction,
  viewer: WorkOrderViewer,
  workOrderId: string,
): Promise<CustomerApprovalStatusRead> {
  const workOrder = await visibleWorkOrder(runtime, tx, viewer, workOrderId);
  const scope = await scopeHistoryOf(runtime, tx, workOrder.id);
  const pending = pendingScopeChange(scope);
  const versionOf = (id: string): ScopeVersion => {
    const found = scope.versions.find((v) => v.id === id);
    if (found === undefined) throw new Error('a scope change names a version that is not loaded');
    return found;
  };
  const pendingView = (change: NonNullable<typeof pending>) => {
    const base = versionOf(change.baseScopeVersionId);
    const proposed = versionOf(change.proposedScopeVersionId);
    return Object.freeze({
      scope_change_id: change.id,
      version: change.version,
      requested_at: change.requestedAt.toISOString(),
      base_scope_version_id: change.baseScopeVersionId,
      base_work_description: base.workDescription,
      proposed_scope_version_id: change.proposedScopeVersionId,
      proposed_work_description: proposed.workDescription,
      ...approvalPrices(base, proposed),
    });
  };
  const decided = scope.changes.filter((c) => c.decidedAt !== null).at(-1);
  const status = Object.freeze({
    work_order_id: workOrder.id,
    work_order_state: workOrder.state,
    pending: pending === undefined ? null : pendingView(pending),
    last_decision:
      decided?.decidedAt === undefined || decided.decidedAt === null
        ? null
        : Object.freeze({
            scope_change_id: decided.id,
            status: decided.status,
            decided_at: decided.decidedAt.toISOString(),
          }),
  });
  // FIX-HO-012 D-2: the commands' pure steps, for a household viewer only, in this transaction
  const options =
    viewer.kind === 'HOMEOWNER'
      ? scopeDecisionOptions(workOrder, scope, runtime.clock())
      : NO_DECISION;
  return Object.freeze({ status, viewer, workOrder, options });
}

const NO_DECISION: ScopeDecisionOptions = Object.freeze({ canApprove: false, canReject: false });

/**
 * FIX-HO-012 D-2: completes `GetCustomerApprovalStatus` AFTER its transaction closed (lesson 8: no
 * read transaction is held across another domain's call; the `withLiveness` pattern). Only when the
 * pure steps accept a decision, the command's own actor steps are asked through the ports, in the
 * command's order: the request's creator (OD-W5-05), independent of the work order's technician
 * (OD-SVC-005-01, fail closed), a live assignment (review M1). A non-participant answer is false; a
 * failed port read propagates as the retryable port error, never a pass and never a false refusal
 * (S6). The recent sign-in is the route's check and is not stated here.
 */
export async function withDecisionRights(
  runtime: ServiceRuntime,
  read: CustomerApprovalStatusRead,
): Promise<CustomerApprovalStatusDto> {
  const { viewer, workOrder, options } = read;
  let allowed = false;
  // FIX-TECH-021 re-review MINOR-A: the creator fact is read ONCE and serves both the decision
  // rights (OD-W5-05) and the price visibility (OD-SVC-006-03 option C), so the answer can never
  // offer a decision with the prices withheld; a failed read is the retryable port error (S6)
  // (asked only when the answer holds a price or a decision is possible: with neither, no port is
  // asked, as FIX-HO-012 S6 holds)
  const pending = read.status.pending;
  let creator = viewer.kind !== 'HOMEOWNER';
  if (
    viewer.kind === 'HOMEOWNER' &&
    (pending !== null || options.canApprove || options.canReject)
  ) {
    const parties = await requestParties(runtime, workOrder.serviceRequestId);
    creator = parties !== null && parties.requesterUserId === viewer.userId;
    if (creator && (options.canApprove || options.canReject)) {
      try {
        await requireIndependentOf(runtime, viewer.userId, workOrder);
        await requireLiveAssignment(runtime, workOrder);
        allowed = true;
      } catch (failure) {
        if (!(isAppError(failure) && failure.code === SERVICE_ACTOR_NOT_PERMITTED.code)) {
          throw failure;
        }
      }
    }
  }
  return Object.freeze({
    ...read.status,
    pending:
      creator || pending === null
        ? pending
        : Object.freeze({ ...pending, base_price: null, proposed_price: null, price_change: null }),
    can_approve_scope_change: allowed && options.canApprove,
    can_reject_scope_change: allowed && options.canReject,
  });
}

/**
 * A-3: the technician's own work orders in ONE contractor (review m2: the route is authorised in
 * that contractor, so it returns only work orders of the caller's ACTIVE rows there), newest first,
 * at most `LIST_LIMIT` and no cursor: the FIX-FUL-002 technician lists (`listMyJobOffers`,
 * `listMyAppointments`) have the same newest-50 shape, and a technician holds a handful of open
 * work orders in the alpha; paging is FIX-TECH-007's to ask for if a screen needs older ones.
 * A displaced technician's work order stays listed by id and state only; every read of it refuses
 * (review M1).
 */
export async function listMyWorkOrders(
  runtime: ServiceRuntime,
  tx: Transaction,
  userId: string,
  contractorId: string,
): Promise<WorkOrderListDto> {
  if (!isUuid(contractorId)) throw requestInvalid(['contractor_id']);
  if (runtime.technicians === undefined) throw portUnavailable();
  let rows;
  try {
    rows = await runtime.technicians.techniciansOfUser(userId);
  } catch {
    throw portUnavailable();
  }
  const active = rows
    .filter((r) => r.status === 'ACTIVE' && r.contractorId === contractorId)
    .map((r) => r.technicianId);
  const workOrders = await runtime.workOrders.listWorkOrdersForTechnicians(tx, active, LIST_LIMIT);
  return Object.freeze({ work_orders: Object.freeze(workOrders.map(toWorkOrderDto)) });
}

/**
 * Review M3 (staff, OD-W5-02): the work order and the path its technician recorded after the latest
 * rejection, if any, so the person confirms what they read.
 */
export async function getRejectionPath(
  runtime: ServiceRuntime,
  tx: Transaction,
  viewer: WorkOrderViewer,
  workOrderId: string,
): Promise<RejectionPathViewDto> {
  const workOrder = await visibleWorkOrder(runtime, tx, viewer, workOrderId);
  const rejected = rejectedChange(await scopeHistoryOf(runtime, tx, workOrder.id));
  const choice =
    rejected === undefined
      ? undefined
      : await runtime.workOrders.loadRejectionPathChoice(tx, rejected.id);
  return Object.freeze({
    work_order_id: workOrder.id,
    work_order_state: workOrder.state,
    rejection_path: choice === undefined ? null : toRejectionPathChoiceDto(choice),
  });
}

async function workOrdersOfRequest(
  runtime: ServiceRuntime,
  tx: Transaction,
  serviceRequestId: string,
): Promise<readonly WorkOrder[]> {
  if (!isUuid(serviceRequestId)) throw requestInvalid(['request_id']);
  const workOrders = await runtime.workOrders.listWorkOrdersForServiceRequest(tx, serviceRequestId);
  return workOrders.slice(0, LIST_LIMIT);
}

/** A-3: the work orders of a service request, oldest first, for staff. */
export async function listWorkOrdersForServiceRequest(
  runtime: ServiceRuntime,
  tx: Transaction,
  serviceRequestId: string,
): Promise<WorkOrderListDto> {
  const workOrders = await workOrdersOfRequest(runtime, tx, serviceRequestId);
  return Object.freeze({ work_orders: Object.freeze(workOrders.map(toWorkOrderDto)) });
}

/**
 * The same list for the homeowner (by property grant), with whether work on each was ever started: a
 * cancelled one does not tell by its state, and the page may not advise a new request then.
 */
export async function listWorkOrdersForHomeowner(
  runtime: ServiceRuntime,
  tx: Transaction,
  serviceRequestId: string,
): Promise<HomeownerWorkOrderListDto> {
  const workOrders = await workOrdersOfRequest(runtime, tx, serviceRequestId);
  return Object.freeze({ work_orders: Object.freeze(workOrders.map(toHomeownerWorkOrderDto)) });
}

/**
 * FIX-SVC-005 F-4 (the FIX-SVC-004 hand-off H-7; OD-W5-06 option A, "a pending change stays pending
 * and surfaces to a person"; OD-W5-02 option A): every work order whose scope change is pending,
 * oldest request first, for the person running the audited path, who reaches the homeowner
 * (OD-W5-07 option B). Staff only (the route's `work-order.staff-read`). One keyset page of at most
 * `LIST_LIMIT` (input hygiene, the FIX-FUL-002 bound) with `next_after` while more wait (review m4),
 * so a person can page past older frozen rows. No time limit, reminder or age: none is decided.
 * This is the read inside the transaction; each row's liveness is asked after it closed.
 */
export async function listPendingScopeChanges(
  runtime: ServiceRuntime,
  tx: Transaction,
  after?: string,
): Promise<{ readonly rows: readonly PendingScopeChange[]; readonly nextAfter: string | null }> {
  if (after !== undefined && !isUuid(after)) throw requestInvalid(['after']);
  // OD-SVC-003-05 option A (plan D-R6): a change of a closed or cancelled work order awaits nobody
  const rows = await runtime.scopeChanges.listPendingScopeChanges(
    tx,
    LIST_LIMIT + 1,
    WORK_ORDER_MACHINE.terminal,
    after,
  );
  const page = rows.slice(0, LIST_LIMIT);
  return Object.freeze({
    rows: page,
    nextAfter: rows.length > LIST_LIMIT ? (page.at(-1)?.change.id ?? null) : null,
  });
}

/**
 * Review m4: whether each pending change can be decided today, read through the ports AFTER the
 * transaction closed (never a read transaction held across another domain's call). A failed or
 * missing read is `UNKNOWN`, never a guess. Per row: the assignment, then, while it is live, the
 * request's creator and the technician row's user. A person's list, not polled by a screen.
 */
export async function withLiveness(
  runtime: ServiceRuntime,
  page: { readonly rows: readonly PendingScopeChange[]; readonly nextAfter: string | null },
): Promise<PendingScopeChangeListDto> {
  const liveness = async (row: PendingScopeChange): Promise<PendingLiveness> => {
    const { workOrder } = row;
    if (runtime.fulfillment === undefined || runtime.technicians === undefined) return 'UNKNOWN';
    try {
      const assignment = await runtime.fulfillment.assignment(workOrder.assignmentId);
      if (assignment === null) return 'UNKNOWN';
      if (
        assignment.endedAt !== null ||
        assignment.technicianId !== workOrder.technicianId ||
        assignment.serviceRequestId !== workOrder.serviceRequestId
      ) {
        return 'FROZEN_ASSIGNMENT_ENDED';
      }
      const parties = await runtime.fulfillment.request(workOrder.serviceRequestId);
      const owner = await runtime.technicians.ownerOfTechnician(workOrder.technicianId);
      if (parties === null || owner === null) return 'UNKNOWN';
      return owner.userId === parties.requesterUserId
        ? 'FROZEN_CREATOR_IS_TECHNICIAN'
        : 'AWAITING_HOMEOWNER';
    } catch {
      return 'UNKNOWN';
    }
  };
  const pending = [];
  for (const row of page.rows) {
    pending.push(
      Object.freeze({
        work_order: toWorkOrderDto(row.workOrder),
        scope_change: toScopeChangeDto(row.change),
        liveness: await liveness(row),
      }),
    );
  }
  return Object.freeze({ pending: Object.freeze(pending), next_after: page.nextAfter });
}

/**
 * G-TECH-009-1 (FIX-TECH-009 F8 and H-2; OD-W5-06 option A, "the outcome after rejection is recorded
 * by the technician and confirmed by a person"; OD-W5-02 option A): every recorded rejection path
 * that waits for a person's confirmation, oldest choice first, built as `listPendingScopeChanges`.
 * Staff only (the route's `work-order.staff-read`). One keyset page of at most `LIST_LIMIT` with
 * `next_after` while more candidates follow. The repository's candidates are decided by
 * `rejectionPathAwaitingConfirmation`, the rule `ConfirmRejectionPath` itself applies (lesson 7);
 * `next_after` comes from the candidates, so a row the rule refuses never hides a later one. No time
 * limit, reminder or age: none is decided. This is the read inside the transaction; each row's
 * liveness is asked after it closed.
 */
export async function listUnconfirmedRejectionPaths(
  runtime: ServiceRuntime,
  tx: Transaction,
  after?: string,
): Promise<{
  readonly rows: readonly UnconfirmedRejectionPath[];
  readonly nextAfter: string | null;
}> {
  if (after !== undefined && !isUuid(after)) throw requestInvalid(['after']);
  const candidates = await runtime.scopeChanges.listUnconfirmedRejectionPaths(
    tx,
    LIST_LIMIT + 1,
    after,
  );
  const page = candidates.slice(0, LIST_LIMIT);
  const rows = page.filter(
    (row) =>
      rejectionPathAwaitingConfirmation(row.workOrder, { changes: row.changes }, row.choice) !==
      undefined,
  );
  return Object.freeze({
    rows: Object.freeze(rows),
    nextAfter: candidates.length > LIST_LIMIT ? (page.at(-1)?.choice.scopeChangeId ?? null) : null,
  });
}

/**
 * G-TECH-009-1: whether each awaiting path can be confirmed today, read through the ports AFTER the
 * transaction closed (never a read transaction held across another domain's call), as
 * `withLiveness`. The facts are the confirm command's own: the technician row's owner must be known
 * (`requireIndependentOf` refuses everyone otherwise), and a `RESUME` needs the assignment to be
 * live (`isLiveAssignmentOf`, the test of `requireLiveAssignment`). A failed or missing read is
 * `UNKNOWN`, never a guess. Who the viewer is plays no part (the sibling list's behaviour; the
 * command refuses the work order's own technician).
 */
export async function withRejectionPathLiveness(
  runtime: ServiceRuntime,
  page: { readonly rows: readonly UnconfirmedRejectionPath[]; readonly nextAfter: string | null },
): Promise<UnconfirmedRejectionPathListDto> {
  const liveness = async (row: UnconfirmedRejectionPath): Promise<RejectionPathLiveness> => {
    const { workOrder } = row;
    if (runtime.technicians === undefined) return 'UNKNOWN';
    try {
      const owner = await runtime.technicians.ownerOfTechnician(workOrder.technicianId);
      if (owner === null) return 'UNKNOWN';
      if (row.choice.choice !== 'RESUME') return 'AWAITING_PERSON';
      if (runtime.fulfillment === undefined) return 'UNKNOWN';
      const assignment = await runtime.fulfillment.assignment(workOrder.assignmentId);
      if (assignment === null) return 'UNKNOWN';
      return isLiveAssignmentOf(assignment, workOrder)
        ? 'AWAITING_PERSON'
        : 'FROZEN_ASSIGNMENT_ENDED';
    } catch {
      return 'UNKNOWN';
    }
  };
  const rows = [];
  for (const row of page.rows) {
    rows.push(
      Object.freeze({
        work_order_id: row.workOrder.id,
        service_request_id: row.workOrder.serviceRequestId,
        scope_change_id: row.choice.scopeChangeId,
        choice: row.choice.choice,
        chosen_at: row.choice.chosenAt.toISOString(),
        work_order_version: row.workOrder.version,
        liveness: await liveness(row),
      }),
    );
  }
  return Object.freeze({ rejection_paths: Object.freeze(rows), next_after: page.nextAfter });
}
