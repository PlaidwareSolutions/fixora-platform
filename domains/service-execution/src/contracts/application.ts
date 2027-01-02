/**
 * @fixora/domain-service-execution/application - the composition-root entry (FIX-SVC-002; the
 * FIX-ID-002 D5 `./application` entry, importable only from a deployable under `apps/`,
 * `ARCH_DOMAIN_APPLICATION_IMPORT`). The commands run in the caller's request transaction; the
 * queries and lookups each open their own on the composition's database. The ports are declared by
 * this domain and implemented by the composition root (ADR-0011 S2): Fulfillment and Supply reads on
 * the decision pool, the object store and the evidence limits when the environment sets them, and
 * the governed configuration (null until the founder supplies it).
 */
import { randomUUID } from 'node:crypto';

import { type AuditEventInput, recordAuditEvent } from '@fixora/platform-audit';
import type { Database, Transaction } from '@fixora/platform-database';
import { SYSTEM_ACTORS, type SystemActorRegistry } from '@fixora/platform-events';
import type { EventConsumer } from '@fixora/platform-idempotency';
import { NOOP_TELEMETRY, type Logger, type Telemetry } from '@fixora/platform-observability';
import type { Outbox } from '@fixora/platform-outbox';
import { isRecord } from '@fixora/shared-types';

import {
  attachCompletionEvidence,
  requestCompletionEvidenceUpload,
  type EvidenceAttachInput,
  type EvidenceUploadInput,
} from '../application/commands/evidence-commands.js';
import type { WorkOrderCommandInput } from '../application/commands/context.js';
import {
  type CloseAfterAssignmentEndedCommandInput,
  closeWorkOrderAfterAssignmentEndedCommand,
} from '../application/commands/ended-assignment-close.js';
import { createServiceConsumers } from '../application/commands/consumers.js';
import { createOutboxTransitionSink } from '../application/commands/outbox-sink.js';
import {
  approveScopeChangeCommand,
  type CustomerConcernInput,
  recordCustomerConcernCommand,
  recordCustomerSignoffAsHomeownerCommand,
  rejectScopeChangeCommand,
  type ScopeDecisionInput,
} from '../application/commands/homeowner-commands.js';
import {
  SERVICE_COMMANDS_COUNTER,
  type CommandResult,
  type ServiceRuntime,
  type WorkOrderCommandData,
} from '../application/commands/runtime.js';
import {
  closeWorkOrderCommand,
  type ConfirmRejectionPathInput,
  confirmRejectionPathCommand,
  createWorkOrderCommand,
  type CustomerSignoffInput,
  recordCustomerSignoffCommand,
  recordServiceOutcomeCommand,
  type CreateWorkOrderInput,
  type ServiceOutcomeInput,
  type StaffWorkOrderInput,
} from '../application/commands/staff-commands.js';
import {
  acceptWorkOrderCommand,
  completeWorkCommand,
  confirmScopeCommand,
  recordInstalledPartCommand,
  recordRejectionPathChoiceCommand,
  recordTechnicianFindingCommand,
  type RejectionPathInput,
  recordWorkTaskCommand,
  requestScopeChangeCommand,
  startWorkCommand,
  type FindingInput,
  type InstalledPartInput,
  type ScopeInput,
  type WorkTaskInput,
} from '../application/commands/technician-commands.js';
import type { EvidenceLimits, EvidenceStore } from '../application/ports/evidence-store.js';
import type { ServiceFulfillmentPort } from '../application/ports/fulfillment.js';
import type { MinimumPriceAlertPort } from '../application/ports/minimum-price-alert.js';
import {
  PROVISIONAL_CLOSE_REASONS,
  SERVICE_CLOSE_REASONS_PROVISIONAL,
  UNCONFIGURED,
  UNCONFIGURED_CLOSE_REASONS,
  type ServiceCloseReasonsPort,
  type ServiceOutcomeCodesPort,
} from '../application/ports/governed-configuration.js';
import type { ServicePolicyPort } from '../application/ports/policy.js';
import type { ServicePropertyAccessPort } from '../application/ports/property-access.js';
import type { ServiceTechnicianPort } from '../application/ports/technician-identity.js';
import type { ServiceTradePort } from '../application/ports/trades.js';
import {
  PENDING_TRANSITION_SINK,
  type TransitionSink,
} from '../application/ports/transition-sink.js';
import {
  type WorkOrderViewer,
  getCompletionEvidence,
  getCurrentScope,
  getCustomerApprovalStatus,
  getInstalledParts,
  getRejectionPath,
  getScopeHistory,
  getServiceOutcome,
  getTechnicianFindings,
  getWorkTasks,
  getWorkOrder,
  listMyWorkOrders,
  listPendingScopeChanges,
  listUnconfirmedRejectionPaths,
  listWorkOrdersForHomeowner,
  listWorkOrdersForServiceRequest,
  forRequestCreator,
  withDecisionRights,
  withSignoffRight,
  withPriceVisibility,
  withoutPricesCurrent,
  withoutPricesHistory,
  withLiveness,
  withRejectionPathLiveness,
} from '../application/queries/queries.js';
import {
  listCloseCandidates,
  withEndedAssignmentStatus,
} from '../application/queries/ended-assignment.js';
import { completionEvidenceRepository } from '../infrastructure/repositories/completion-evidence-repository.js';
import { customerConcernRepository } from '../infrastructure/repositories/customer-concern-repository.js';
import { listOpenCustomerConcerns } from '../application/queries/customer-concerns.js';
import type { OpenCustomerConcernListDto } from '../domain/aggregates/customer-concerns.js';
import { exceptionRecordRepository } from '../infrastructure/repositories/exception-record-repository.js';
import { recordingRefusedCompletion } from '../application/commands/refused-completion.js';
import {
  listNeedsPersonRecords,
  listRefusedCompletions,
} from '../application/queries/exception-records.js';
import type {
  NeedsPersonRecordListDto,
  RefusedCompletionListDto,
} from '../domain/aggregates/exception-records.js';
import { operationRepository } from '../infrastructure/repositories/operation-repository.js';
import { scopeChangeRepository } from '../infrastructure/repositories/scope-change-repository.js';
import { workOrderRepository } from '../infrastructure/repositories/work-order-repository.js';
import { isUuid } from '../domain/value-objects/checks.js';
import type {
  CurrentScopeDto,
  CustomerApprovalStatusDto,
  EndedAssignmentWorkOrderListDto,
  InstalledPartsDto,
  WorkTasksDto,
  PendingScopeChangeListDto,
  ScopeHistoryDto,
  ServiceOutcomeViewDto,
  TechnicianFindingsDto,
  UnconfirmedRejectionPathListDto,
} from '../domain/aggregates/dto.js';

export {
  SERVICE_PERMISSIONS,
  SCOPE_CHANGE_DECIDE,
  TECHNICIAN_WORK_ORDER_PROGRESS,
  TECHNICIAN_WORK_ORDER_READ,
  TECHNICIAN_WORK_ORDER_RECORD,
  TECHNICIAN_WORK_ORDER_SCOPE,
  WORK_ORDER_CONCERN_RECORD,
  WORK_ORDER_CREATE,
  WORK_ORDER_ENDED_ASSIGNMENT_CLOSE,
  WORK_ORDER_HOMEOWNER_INSTRUCTION,
  WORK_ORDER_READ,
  WORK_ORDER_REJECTION_PATH_CONFIRM,
  WORK_ORDER_SIGNOFF,
  WORK_ORDER_STAFF_READ,
  type ServicePermission,
} from '../application/commands/permissions.js';
export { SERVICE_APPLICATION_ERRORS } from '../domain/errors/service-application-errors.js';
export { SERVICE_ERRORS } from '../domain/errors/service-errors.js';
export { SERVICE_RULE_ERRORS } from '../domain/errors/service-rule-errors.js';
export { EVIDENCE_UPLOAD_LINK_SECONDS } from '../application/commands/evidence-commands.js';
// FIX-SVC-004: the outbox writer, the consumers, the operation-key retention and the placeholders
export {
  EVENT_OF_RECORD,
  NO_EVENT,
  createOutboxTransitionSink,
} from '../application/commands/outbox-sink.js';
export {
  NEEDS_PERSON_ACTIONS,
  SERVICE_CONSUMER_NAMES,
  TECHNICIAN_ARRIVED_CONSUMER,
  TECHNICIAN_ASSIGNED_CONSUMER,
} from '../application/commands/consumers.js';
// G-SVC-DEL-1 (founder round 31): the held report in the ADR-0017 account-deletion run
export {
  ACCOUNT_ERASURE_HELD_ACTION,
  ACCOUNT_ERASURE_HELD_REPORT,
  ERASURE_HELD_REPORT_CONSUMER,
  ERASURE_HELD_REPORT_INTENT_CLAIM,
  serviceHeldTables,
} from '../application/commands/erasure-held-report.js';
export type { HeldReportTable } from '../application/commands/erasure-held-report.js';
export {
  SERVICE_AGGREGATE_OPERATION_CLASS_ID,
  SERVICE_AGGREGATE_OPERATION_RETENTION,
  createServiceAggregateOperationRetention,
} from '../application/commands/retention.js';
export {
  SERVICE_JOBS_NOT_BUILT,
  SIGNOFF_REMINDER_AFTER,
  STALE_SCOPE_CHANGE_AFTER,
} from '../application/commands/deferred.js';
export { LIST_LIMIT, type WorkOrderViewer } from '../application/queries/queries.js';
export { PENDING_TRANSITION_SINK, UNCONFIGURED, UNCONFIGURED_CLOSE_REASONS };
// OD-SVC-003-03 option D (founder round 25): the provisional reasons the production composition passes
export { PROVISIONAL_CLOSE_REASONS, SERVICE_CLOSE_REASONS_PROVISIONAL };
export { CLOSE_AFTER_ASSIGNMENT_ENDED } from '../application/commands/ended-assignment-close.js';
export {
  COMPLETION_EVIDENCE_POLICY_NAME,
  completionEvidencePolicy,
  contextSchema as completionEvidenceContextSchema,
} from '../policies/completion-evidence.js';
export {
  MINIMUM_JOB_PRICE_POLICY_NAME,
  minimumJobPricePolicy,
  contextSchema as minimumJobPriceContextSchema,
} from '../policies/minimum-job-price.js';
export { wrongMinimumJobPriceValues } from '../domain/value-objects/minimum-job-price-values.js';
export type {
  ServicePolicyDecision,
  ServicePolicyRequest,
  ServicePolicyValues,
} from '../application/ports/policy.js';
export type {
  CloseAfterAssignmentEndedCommandInput,
  CommandResult,
  CustomerConcernInput,
  CustomerSignoffInput,
  RejectionPathInput,
  ServicePolicyPort,
  CreateWorkOrderInput,
  EvidenceAttachInput,
  EvidenceLimits,
  EvidenceStore,
  EvidenceUploadInput,
  FindingInput,
  InstalledPartInput,
  ScopeDecisionInput,
  ScopeInput,
  MinimumPriceAlertPort,
  ServiceFulfillmentPort,
  ServiceCloseReasonsPort,
  ServiceOutcomeCodesPort,
  ServiceOutcomeInput,
  ServicePropertyAccessPort,
  ServiceTechnicianPort,
  ServiceTradePort,
  StaffWorkOrderInput,
  TransitionSink,
  WorkOrderCommandData,
  WorkOrderCommandInput,
  WorkTaskInput,
};
export type {
  AssignmentContext,
  LiveAppointmentFact,
  RequestParties,
} from '../application/ports/fulfillment.js';
export type { TechnicianRow } from '../application/ports/technician-identity.js';
export type {
  ServiceCloseReasons,
  ServiceOutcomeCodes,
} from '../application/ports/governed-configuration.js';
export type { SystemActor, CommandActor } from '../application/commands/runtime.js';
export type { TransitionContext } from '../application/ports/transition-sink.js';

export interface ServiceApplicationDeps {
  /** The request pool, for the queries and lookups; each runs in its own transaction. */
  readonly database?: Pick<Database, 'transaction'>;
  /**
   * FIX-SVC-007 D-5: where a completion refused for unconfigured conditions is recorded, in a
   * transaction of its own while the refusing request transaction is still open: the DECISION pool
   * (ADR-0011 P1), never the request pool. Absent: the refusal is logged, not recorded.
   */
  readonly refusalDatabase?: Pick<Database, 'transaction'>;
  readonly logger: Logger;
  readonly telemetry?: Telemetry;
  /** Absent: every command that needs a Fulfillment fact fails closed (`SERVICE_PORT_UNAVAILABLE`). */
  readonly fulfillment?: ServiceFulfillmentPort;
  /** Absent: every technician command fails closed. */
  readonly technicians?: ServiceTechnicianPort;
  /** C-10: Supply's trade ids, so that a minimum price can be for one trade. */
  readonly trades?: ServiceTradePort;
  /**
   * Trust & Risk `EvaluatePolicy` and the decided values of `service.completion-evidence` (review
   * M4; ADR-0010 PE-22). Absent: completion is refused as unconfigured (OD-W5-08).
   */
  readonly policy?: ServicePolicyPort;
  /** Absent: no outcome is recorded (OD-SVC-002-02). */
  readonly outcomeCodes?: ServiceOutcomeCodesPort;
  /**
   * FIX-HO-014 Part 2 (OD-W7-13; founder round 16): the version label of the sign-off statement
   * served to the homeowner. Absent or `null`: the homeowner's own sign-off is refused
   * (`SERVICE_SIGNOFF_STATEMENT_NOT_APPROVED`) and the outcome read states `can_sign_off` false.
   * The `fixora-api` composition passes the interim label everywhere except production.
   */
  readonly signoffStatementVersion?: string | null;
  /**
   * G-SVC-006-1 (OD-W6-05): whether a policy version marked `placeholder` may act (the minimum job
   * price). Absent or false: it does not count as a minimum. The `fixora-api` composition passes true
   * everywhere except production.
   */
  readonly acceptPlaceholderValues?: boolean;
  /** G-SVC-006-1: how staff learn of a placeholder that does not count. Absent: it is logged only. */
  readonly minimumPriceAlert?: MinimumPriceAlertPort;
  /**
   * Absent: no stranded work order is closed (OD-SVC-003-02 D-4). The production composition passes
   * `PROVISIONAL_CLOSE_REASONS` (OD-SVC-003-03 option D, founder round 25).
   */
  readonly closeReasons?: ServiceCloseReasonsPort;
  /**
   * Customer & Identity's property access (OD-SVC-003-04 option D): the staff close and the
   * confirmed path refuse the request's household and the members of the technician's company.
   * Absent: both are `SERVICE_PORT_UNAVAILABLE`.
   */
  readonly propertyAccess?: ServicePropertyAccessPort;
  /** Composed only where the environment sets the storage section (FIX-DATA-004). */
  readonly objectStore?: EvidenceStore;
  /** OD-SVC-001-01; absent or `null` refuses every upload request. */
  readonly evidenceLimits?: EvidenceLimits | null;
  /**
   * The transactional outbox the commands append their canonical events through (FIX-SVC-004 D-4).
   * Required unless a test passes its own `transitions` sink: an optional outbox would let a
   * composition drop events silently (the FIX-FUL-004 D-17 rule).
   */
  readonly outbox?: Outbox;
  /** Test-only: a sink replacing the outbox writer (a recording sink, or the pending sink). */
  readonly transitions?: TransitionSink;
  readonly clock?: () => Date;
  readonly newId?: () => string;
  /** Test-only: the system-actor registry; `SYSTEM_ACTORS` by default. */
  readonly systemActors?: SystemActorRegistry;
}

/**
 * `CompleteWork`'s input (FIX-SVC-007 D-6): the route passes the request's `Idempotency-Key` as the
 * attempt key a refusal record is derived from (never stored); without one, the operation id.
 */
export interface CompleteWorkInput extends WorkOrderCommandInput {
  readonly attemptKey?: string;
}

type Command<I> = (tx: Transaction, input: I) => Promise<CommandResult<WorkOrderCommandData>>;

export interface ServiceApplication {
  readonly commands: {
    readonly createWorkOrder: Command<CreateWorkOrderInput>;
    readonly acceptWorkOrder: Command<WorkOrderCommandInput>;
    readonly recordTechnicianFinding: Command<FindingInput>;
    readonly confirmScope: Command<ScopeInput>;
    readonly requestScopeChange: Command<ScopeInput>;
    readonly approveScopeChange: Command<ScopeDecisionInput>;
    readonly rejectScopeChange: Command<ScopeDecisionInput>;
    readonly startWork: Command<WorkOrderCommandInput>;
    readonly recordWorkTask: Command<WorkTaskInput>;
    readonly recordInstalledPart: Command<InstalledPartInput>;
    readonly requestCompletionEvidenceUpload: Command<EvidenceUploadInput>;
    readonly attachCompletionEvidence: Command<EvidenceAttachInput>;
    readonly completeWork: Command<CompleteWorkInput>;
    readonly recordCustomerSignoff: Command<CustomerSignoffInput>;
    /**
     * FIX-HO-014 Part 2 (G-HO-014-2 option A): the homeowner's own path of `RecordCustomerSignoff`
     * (the request's creator, a recent sign-in on the route); not a new section 7 command.
     */
    readonly recordCustomerSignoffAsHomeowner: Command<WorkOrderCommandInput>;
    /**
     * FIX-HO-014 Part 3 (G-HO-014-1 option A): the homeowner's "report a problem" after completed
     * work (`RecordCustomerConcern`; the request's creator, a recent sign-in on the route).
     */
    readonly recordCustomerConcern: Command<CustomerConcernInput>;
    /** OD-W5-06 option A (review M3): the technician records the path after a rejection. */
    readonly recordRejectionPathChoice: Command<RejectionPathInput>;
    /** OD-W5-06 option A (review M3): a person confirms it; the work order moves. */
    readonly confirmRejectionPath: Command<ConfirmRejectionPathInput>;
    readonly recordServiceOutcome: Command<ServiceOutcomeInput>;
    readonly closeWorkOrder: Command<StaffWorkOrderInput>;
    /** OD-SVC-003-02: a person independent of the job closes a stranded work order. */
    readonly closeWorkOrderAfterAssignmentEnded: Command<CloseAfterAssignmentEndedCommandInput>;
  };
  /** Each query runs in its own transaction on the request pool. */
  readonly queries: {
    readonly getWorkOrder: (viewer: WorkOrderViewer, id: string) => ReturnType<typeof getWorkOrder>;
    readonly getCurrentScope: (viewer: WorkOrderViewer, id: string) => Promise<CurrentScopeDto>;
    readonly getScopeHistory: (viewer: WorkOrderViewer, id: string) => Promise<ScopeHistoryDto>;
    readonly getTechnicianFindings: (
      viewer: WorkOrderViewer,
      id: string,
    ) => Promise<TechnicianFindingsDto>;
    readonly getInstalledParts: (viewer: WorkOrderViewer, id: string) => Promise<InstalledPartsDto>;
    readonly getWorkTasks: (viewer: WorkOrderViewer, id: string) => Promise<WorkTasksDto>;
    readonly getCompletionEvidence: (
      viewer: WorkOrderViewer,
      id: string,
    ) => ReturnType<typeof getCompletionEvidence>;
    readonly getServiceOutcome: (
      viewer: WorkOrderViewer,
      id: string,
    ) => Promise<ServiceOutcomeViewDto>;
    /** FIX-HO-012 D-2: the read in its transaction, then the decision's actor steps after it. */
    readonly getCustomerApprovalStatus: (
      viewer: WorkOrderViewer,
      id: string,
    ) => Promise<CustomerApprovalStatusDto>;
    readonly listMyWorkOrders: (
      userId: string,
      contractorId: string,
    ) => ReturnType<typeof listMyWorkOrders>;
    readonly getRejectionPath: (
      viewer: WorkOrderViewer,
      id: string,
    ) => ReturnType<typeof getRejectionPath>;
    readonly listWorkOrdersForServiceRequest: (
      serviceRequestId: string,
    ) => ReturnType<typeof listWorkOrdersForServiceRequest>;
    readonly listWorkOrdersForHomeowner: (
      serviceRequestId: string,
    ) => ReturnType<typeof listWorkOrdersForHomeowner>;
    /** FIX-SVC-005 F-4 (OD-W5-06 option A): the pending changes, for the person (staff). */
    readonly listPendingScopeChanges: (after?: string) => Promise<PendingScopeChangeListDto>;
    /** G-TECH-009-1 (OD-W5-06 option A): the recorded paths awaiting a person (staff). */
    readonly listUnconfirmedRejectionPaths: (
      after?: string,
    ) => Promise<UnconfirmedRejectionPathListDto>;
    /** OD-SVC-003-02 D-8, D-9: the stranded work orders the close accepts (staff; audited). */
    readonly listWorkOrdersWithEndedAssignment: (
      viewerUserId: string,
      after?: string,
    ) => Promise<EndedAssignmentWorkOrderListDto>;
    /** FIX-SVC-007 D-8: the consumers' needs-person records (staff; audited). */
    readonly listNeedsPersonRecords: (
      viewerUserId: string,
      after?: string,
    ) => Promise<NeedsPersonRecordListDto>;
    /** FIX-SVC-007 D-8: the completions refused for unconfigured conditions (staff; audited). */
    readonly listRefusedCompletions: (
      viewerUserId: string,
      after?: string,
    ) => Promise<RefusedCompletionListDto>;
    /** FIX-HO-014 Part 3: the homeowners' statements on work orders not yet closed (staff; audited). */
    readonly listOpenCustomerConcerns: (
      viewerUserId: string,
      after?: string,
    ) => Promise<OpenCustomerConcernListDto>;
  };
  /** What a route needs BEFORE its transaction opens (ADR-0011 S5); never returned to a client. */
  readonly lookups: {
    /** The request and the technician row of a work order; `undefined` when unknown. */
    readonly workOrderFacts: (
      id: string,
    ) => Promise<{ readonly serviceRequestId: string; readonly technicianId: string } | undefined>;
  };
  /** The sink in use, so a composition test can pin it (D-20). */
  readonly transitionSink: TransitionSink;
}

/** The command runtime over the domain's own repositories and the ports the composition supplies. */
function createRuntime(deps: ServiceApplicationDeps, sink: TransitionSink): ServiceRuntime {
  const telemetry = deps.telemetry ?? NOOP_TELEMETRY;
  return Object.freeze({
    workOrders: workOrderRepository,
    scopeChanges: scopeChangeRepository,
    evidence: completionEvidenceRepository,
    operations: operationRepository,
    exceptions: exceptionRecordRepository,
    concerns: customerConcernRepository,
    fulfillment: deps.fulfillment,
    technicians: deps.technicians,
    trades: deps.trades,
    policy: deps.policy,
    outcomeCodes: deps.outcomeCodes ?? UNCONFIGURED,
    signoffStatementVersion: deps.signoffStatementVersion ?? null,
    acceptPlaceholderValues: deps.acceptPlaceholderValues === true,
    minimumPriceAlert: deps.minimumPriceAlert,
    closeReasons: deps.closeReasons ?? UNCONFIGURED_CLOSE_REASONS,
    propertyAccess: deps.propertyAccess,
    store: deps.objectStore,
    evidenceLimits: deps.evidenceLimits ?? null,
    transitions: sink,
    logger: deps.logger.child({ domain: 'service-execution' }),
    counter: telemetry.counter(SERVICE_COMMANDS_COUNTER),
    audit: (tx: Transaction, input: AuditEventInput) => recordAuditEvent(tx, input),
    clock: deps.clock ?? (() => new Date()),
    newId: deps.newId ?? randomUUID,
    systemActors: deps.systemActors ?? SYSTEM_ACTORS,
  });
}

/** The outbox writer over this domain's own repositories (D-2, D-4). */
function outboxSinkOf(outbox: Outbox): TransitionSink {
  return createOutboxTransitionSink({
    outbox,
    readers: {
      workOrders: workOrderRepository,
      scopeChanges: scopeChangeRepository,
      evidence: completionEvidenceRepository,
    },
  });
}

function sinkOf(deps: Pick<ServiceApplicationDeps, 'outbox' | 'transitions'>, owner: string) {
  if (deps.transitions !== undefined) return deps.transitions;
  if (!isRecord(deps.outbox) || typeof deps.outbox.append !== 'function') {
    throw new TypeError(
      `${owner}: outbox is required (FIX-SVC-004 D-4): events are written in the transaction of their state change`,
    );
  }
  return outboxSinkOf(deps.outbox);
}

export function composeServiceApplication(deps: ServiceApplicationDeps): ServiceApplication {
  const sink = sinkOf(deps, 'composeServiceApplication');
  const runtime = createRuntime(deps, sink);
  const commands: ServiceApplication['commands'] = Object.freeze({
    createWorkOrder: (tx, input) => createWorkOrderCommand(runtime, tx, input),
    acceptWorkOrder: (tx, input) => acceptWorkOrderCommand(runtime, tx, input),
    recordTechnicianFinding: (tx, input) => recordTechnicianFindingCommand(runtime, tx, input),
    confirmScope: (tx, input) => confirmScopeCommand(runtime, tx, input),
    requestScopeChange: (tx, input) => requestScopeChangeCommand(runtime, tx, input),
    approveScopeChange: (tx, input) => approveScopeChangeCommand(runtime, tx, input),
    rejectScopeChange: (tx, input) => rejectScopeChangeCommand(runtime, tx, input),
    startWork: (tx, input) => startWorkCommand(runtime, tx, input),
    recordWorkTask: (tx, input) => recordWorkTaskCommand(runtime, tx, input),
    recordInstalledPart: (tx, input) => recordInstalledPartCommand(runtime, tx, input),
    requestCompletionEvidenceUpload: (tx, input) =>
      requestCompletionEvidenceUpload(runtime, tx, input),
    attachCompletionEvidence: (tx, input) => attachCompletionEvidence(runtime, tx, input),
    // FIX-SVC-007 D-5: a refusal for unconfigured conditions is recorded in its own transaction
    completeWork: (tx, input) =>
      recordingRefusedCompletion(runtime, deps.refusalDatabase, input, () =>
        completeWorkCommand(runtime, tx, input),
      ),
    recordCustomerSignoff: (tx, input) => recordCustomerSignoffCommand(runtime, tx, input),
    recordCustomerSignoffAsHomeowner: (tx, input) =>
      recordCustomerSignoffAsHomeownerCommand(runtime, tx, input),
    recordCustomerConcern: (tx, input) => recordCustomerConcernCommand(runtime, tx, input),
    recordServiceOutcome: (tx, input) => recordServiceOutcomeCommand(runtime, tx, input),
    closeWorkOrder: (tx, input) => closeWorkOrderCommand(runtime, tx, input),
    recordRejectionPathChoice: (tx, input) => recordRejectionPathChoiceCommand(runtime, tx, input),
    confirmRejectionPath: (tx, input) => confirmRejectionPathCommand(runtime, tx, input),
    closeWorkOrderAfterAssignmentEnded: (tx, input) =>
      closeWorkOrderAfterAssignmentEndedCommand(runtime, tx, input),
  });
  const read = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> => {
    if (deps.database === undefined) {
      return Promise.reject(new Error('a Service Execution query needs the composition database'));
    }
    return deps.database.transaction(work);
  };
  const queries: ServiceApplication['queries'] = Object.freeze({
    getWorkOrder: (viewer, id) => read((tx) => getWorkOrder(runtime, tx, viewer, id)),
    // FIX-TECH-021 review MAJOR-1 (OD-SVC-006-03 C): the read in the transaction, then who sees
    // the price, after it closed
    getCurrentScope: async (viewer, id) =>
      withPriceVisibility(
        runtime,
        await read((tx) => getCurrentScope(runtime, tx, viewer, id)),
        withoutPricesCurrent,
      ),
    getScopeHistory: async (viewer, id) =>
      withPriceVisibility(
        runtime,
        await read((tx) => getScopeHistory(runtime, tx, viewer, id)),
        withoutPricesHistory,
      ),
    // FIX-HO-014 D-2 (OD-W7-09 C): the read in the transaction, the creator step after it closed
    getTechnicianFindings: async (viewer, id) =>
      forRequestCreator(
        runtime,
        await read((tx) => getTechnicianFindings(runtime, tx, viewer, id)),
      ),
    getInstalledParts: async (viewer, id) =>
      forRequestCreator(runtime, await read((tx) => getInstalledParts(runtime, tx, viewer, id))),
    // FIX-TECH-022 D-3: technician only; a household viewer is refused inside the query
    getWorkTasks: (viewer, id) => read((tx) => getWorkTasks(runtime, tx, viewer, id)),
    getCompletionEvidence: (viewer, id) =>
      read((tx) => getCompletionEvidence(runtime, tx, viewer, id)),
    // FIX-HO-014 Part 2: the creator step, then whether the creator may sign off now, after it closed
    getServiceOutcome: async (viewer, id) =>
      withSignoffRight(runtime, await read((tx) => getServiceOutcome(runtime, tx, viewer, id))),
    // FIX-HO-012 D-2: the status in the transaction, the decision's actor steps after it closed
    getCustomerApprovalStatus: async (viewer, id) =>
      withDecisionRights(
        runtime,
        await read((tx) => getCustomerApprovalStatus(runtime, tx, viewer, id)),
      ),
    listMyWorkOrders: (userId, contractorId) =>
      read((tx) => listMyWorkOrders(runtime, tx, userId, contractorId)),
    getRejectionPath: (viewer, id) => read((tx) => getRejectionPath(runtime, tx, viewer, id)),
    listWorkOrdersForServiceRequest: (serviceRequestId) =>
      read((tx) => listWorkOrdersForServiceRequest(runtime, tx, serviceRequestId)),
    listWorkOrdersForHomeowner: (serviceRequestId) =>
      read((tx) => listWorkOrdersForHomeowner(runtime, tx, serviceRequestId)),
    // review m4: the page in the transaction, each row's liveness after it closed
    listPendingScopeChanges: async (after) =>
      withLiveness(runtime, await read((tx) => listPendingScopeChanges(runtime, tx, after))),
    // G-TECH-009-1: the page in the transaction, each row's liveness after it closed
    listUnconfirmedRejectionPaths: async (after) =>
      withRejectionPathLiveness(
        runtime,
        await read((tx) => listUnconfirmedRejectionPaths(runtime, tx, after)),
      ),
    // OD-SVC-003-02 D-8: the page and its audit row in the transaction, the facts after it closed
    listWorkOrdersWithEndedAssignment: async (viewerUserId, after) =>
      withEndedAssignmentStatus(
        runtime,
        await read((tx) => listCloseCandidates(runtime, tx, viewerUserId, after)),
      ),
    // FIX-SVC-007 D-8: the page and its audit row in one transaction
    listNeedsPersonRecords: (viewerUserId, after) =>
      read((tx) => listNeedsPersonRecords(runtime, tx, viewerUserId, after)),
    listRefusedCompletions: (viewerUserId, after) =>
      read((tx) => listRefusedCompletions(runtime, tx, viewerUserId, after)),
    // FIX-HO-014 Part 3: the page and its audit row in one transaction
    listOpenCustomerConcerns: (viewerUserId, after) =>
      read((tx) => listOpenCustomerConcerns(runtime, tx, viewerUserId, after)),
  });
  const lookups: ServiceApplication['lookups'] = Object.freeze({
    workOrderFacts: async (id: string) => {
      if (deps.database === undefined || !isUuid(id)) return undefined;
      return deps.database.transaction(async (tx) => {
        const found = await runtime.workOrders.loadWorkOrder(tx, id);
        return found === undefined
          ? undefined
          : Object.freeze({
              serviceRequestId: found.serviceRequestId,
              technicianId: found.technicianId,
            });
      });
    },
  });
  return Object.freeze({ commands, queries, lookups, transitionSink: sink });
}

/**
 * The two Fulfillment lookups the Fulfillment port reads, declared structurally (FIX-SVC-002 D-12;
 * FIX-SVC-004 D-13): a composition hands Fulfillment's own `lookups` over, so this domain never
 * imports Fulfillment, and a change of their shape fails the composition's type check.
 */
export interface FulfillmentContextLookups {
  readonly assignmentContext: (assignmentId: string) => Promise<
    | {
        readonly assignmentId: string;
        readonly serviceRequestId: string;
        readonly technicianId: string;
        readonly assignedAt: Date;
        readonly endedAt: Date | null;
        /** FIX-FUL-008: why it ended (Fulfillment's closed code), `null` while live. */
        readonly endReason: string | null;
        readonly serviceRequestState: string;
        readonly liveAppointment: { readonly appointmentId: string; readonly state: string } | null;
      }
    | undefined
  >;
  readonly requestFacts: (serviceRequestId: string) => Promise<
    | {
        readonly id: string;
        readonly propertyId: string;
        readonly requesterUserId: string;
        readonly tradeCode: string;
        readonly geographyScope: Readonly<Record<string, unknown>> | null;
      }
    | undefined
  >;
}

/** The stored `{ geography }` path, or `null` when it is missing, empty or not a path of names. */
function geographyOf(scope: unknown): Readonly<Record<string, string>> | null {
  const geography = isRecord(scope) ? scope.geography : undefined;
  if (!isRecord(geography)) return null;
  const levels = Object.entries(geography);
  if (levels.length === 0 || !levels.every(([, id]) => typeof id === 'string')) return null;
  return Object.freeze(Object.fromEntries(levels) as Record<string, string>);
}

/**
 * The Fulfillment port over Fulfillment's lookups (ids, instants and states only). One mapping for
 * `fixora-api` and `fixora-worker` (D-13); a provider rejection propagates and the command reads it
 * as `SERVICE_PORT_UNAVAILABLE` (ADR-0011 S6).
 */
export function createServiceFulfillmentPort(
  lookups: FulfillmentContextLookups,
): ServiceFulfillmentPort {
  return Object.freeze({
    assignment: async (assignmentId: string) => {
      const found = await lookups.assignmentContext(assignmentId);
      return found === undefined
        ? null
        : Object.freeze({
            assignmentId: found.assignmentId,
            serviceRequestId: found.serviceRequestId,
            technicianId: found.technicianId,
            assignedAt: found.assignedAt,
            endedAt: found.endedAt,
            endReason: found.endReason,
            serviceRequestState: found.serviceRequestState,
            liveAppointment: found.liveAppointment,
          });
    },
    request: async (serviceRequestId: string) => {
      const found = await lookups.requestFacts(serviceRequestId);
      return found === undefined
        ? null
        : Object.freeze({
            serviceRequestId: found.id,
            propertyId: found.propertyId,
            requesterUserId: found.requesterUserId,
            geography: geographyOf(found.geographyScope),
            tradeCode: found.tradeCode,
          });
    },
  });
}

export interface ServiceWorkerOptions {
  readonly logger: Logger;
  readonly telemetry?: Telemetry;
  /** Required: the events of the commands a consumer runs go through it (D-4). */
  readonly outbox?: Outbox;
  /** Test-only: a sink replacing the outbox writer. */
  readonly transitions?: TransitionSink;
  /** Absent: every consumer that needs a Fulfillment fact fails and is retried (S6). */
  readonly fulfillment?: ServiceFulfillmentPort;
  readonly clock?: () => Date;
  readonly newId?: () => string;
  readonly systemActors?: SystemActorRegistry;
}

export interface ServiceWorker {
  /** `service-execution.technician-assigned`, `.technician-arrived` (D-7, D-8) and `.erasure-held-report` (G-SVC-DEL-1). */
  readonly consumers: readonly EventConsumer[];
}

/**
 * The worker side of Service Execution (FIX-SVC-004 D-13): the two consumers over the same command
 * runtime as the application, with the outbox sink, so every event a consumer's command appends is
 * written in its own transaction. No Service Execution job runs in Wave 5 (D-11).
 */
export function createServiceWorker(options: ServiceWorkerOptions): ServiceWorker {
  if (!isRecord(options)) throw new TypeError('createServiceWorker: options must be an object');
  const sink = sinkOf(options, 'createServiceWorker');
  const runtime = createRuntime(options, sink);
  return Object.freeze({ consumers: createServiceConsumers(runtime) });
}

// FIX-PROD-005 plan section 17: this domain's section of a person's copy of their data
export {
  PRIVACY_EXPORT_CONSUMER,
  PRIVACY_EXPORT_SECTION_FILE,
  type PrivacyExportSectionDeps,
  createPrivacyExportConsumer,
} from '../application/commands/privacy-export-section.js';
