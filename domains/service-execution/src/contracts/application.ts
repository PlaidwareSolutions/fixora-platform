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
import { NOOP_TELEMETRY, type Logger, type Telemetry } from '@fixora/platform-observability';

import {
  attachCompletionEvidence,
  requestCompletionEvidenceUpload,
  type EvidenceAttachInput,
  type EvidenceUploadInput,
} from '../application/commands/evidence-commands.js';
import type { WorkOrderCommandInput } from '../application/commands/context.js';
import {
  approveScopeChangeCommand,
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
import {
  UNCONFIGURED,
  type ServiceOutcomeCodesPort,
} from '../application/ports/governed-configuration.js';
import type { ServicePolicyPort } from '../application/ports/policy.js';
import type { ServiceTechnicianPort } from '../application/ports/technician-identity.js';
import {
  PENDING_TRANSITION_SINK,
  type TransitionSink,
} from '../application/ports/transition-sink.js';
import {
  type WorkOrderViewer,
  getCompletionEvidence,
  getCurrentScope,
  getCustomerApprovalStatus,
  getRejectionPath,
  getScopeHistory,
  getServiceOutcome,
  getTechnicianFindings,
  getWorkOrder,
  listMyWorkOrders,
  listWorkOrdersForServiceRequest,
} from '../application/queries/queries.js';
import { completionEvidenceRepository } from '../infrastructure/repositories/completion-evidence-repository.js';
import { operationRepository } from '../infrastructure/repositories/operation-repository.js';
import { scopeChangeRepository } from '../infrastructure/repositories/scope-change-repository.js';
import { workOrderRepository } from '../infrastructure/repositories/work-order-repository.js';
import { isUuid } from '../domain/value-objects/checks.js';

export {
  SERVICE_PERMISSIONS,
  SCOPE_CHANGE_DECIDE,
  TECHNICIAN_WORK_ORDER_PROGRESS,
  TECHNICIAN_WORK_ORDER_READ,
  TECHNICIAN_WORK_ORDER_RECORD,
  TECHNICIAN_WORK_ORDER_SCOPE,
  WORK_ORDER_CREATE,
  WORK_ORDER_HOMEOWNER_INSTRUCTION,
  WORK_ORDER_READ,
  WORK_ORDER_REJECTION_PATH_CONFIRM,
  WORK_ORDER_STAFF_READ,
  type ServicePermission,
} from '../application/commands/permissions.js';
export { SERVICE_APPLICATION_ERRORS } from '../domain/errors/service-application-errors.js';
export { SERVICE_ERRORS } from '../domain/errors/service-errors.js';
export { SERVICE_RULE_ERRORS } from '../domain/errors/service-rule-errors.js';
export { EVIDENCE_UPLOAD_LINK_SECONDS } from '../application/commands/evidence-commands.js';
export { LIST_LIMIT, type WorkOrderViewer } from '../application/queries/queries.js';
export { PENDING_TRANSITION_SINK, UNCONFIGURED };
export {
  COMPLETION_EVIDENCE_POLICY_NAME,
  completionEvidencePolicy,
  contextSchema as completionEvidenceContextSchema,
} from '../policies/completion-evidence.js';
export type {
  ServicePolicyDecision,
  ServicePolicyRequest,
  ServicePolicyValues,
} from '../application/ports/policy.js';
export type {
  CommandResult,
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
  ServiceFulfillmentPort,
  ServiceOutcomeCodesPort,
  ServiceOutcomeInput,
  ServiceTechnicianPort,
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
export type { ServiceOutcomeCodes } from '../application/ports/governed-configuration.js';
export type { TransitionContext } from '../application/ports/transition-sink.js';

export interface ServiceApplicationDeps {
  /** The request pool, for the queries and lookups; each runs in its own transaction. */
  readonly database?: Pick<Database, 'transaction'>;
  readonly logger: Logger;
  readonly telemetry?: Telemetry;
  /** Absent: every command that needs a Fulfillment fact fails closed (`SERVICE_PORT_UNAVAILABLE`). */
  readonly fulfillment?: ServiceFulfillmentPort;
  /** Absent: every technician command fails closed. */
  readonly technicians?: ServiceTechnicianPort;
  /**
   * Trust & Risk `EvaluatePolicy` and the decided values of `service.completion-evidence` (review
   * M4; ADR-0010 PE-22). Absent: completion is refused as unconfigured (OD-W5-08).
   */
  readonly policy?: ServicePolicyPort;
  /** Absent: no outcome is recorded (OD-SVC-002-02). */
  readonly outcomeCodes?: ServiceOutcomeCodesPort;
  /** Composed only where the environment sets the storage section (FIX-DATA-004). */
  readonly objectStore?: EvidenceStore;
  /** OD-SVC-001-01; absent or `null` refuses every upload request. */
  readonly evidenceLimits?: EvidenceLimits | null;
  /** The pending sink until FIX-SVC-004 supplies the outbox writer (D-20). */
  readonly transitions?: TransitionSink;
  readonly clock?: () => Date;
  readonly newId?: () => string;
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
    readonly completeWork: Command<WorkOrderCommandInput>;
    readonly recordCustomerSignoff: Command<CustomerSignoffInput>;
    /** OD-W5-06 option A (review M3): the technician records the path after a rejection. */
    readonly recordRejectionPathChoice: Command<RejectionPathInput>;
    /** OD-W5-06 option A (review M3): a person confirms it; the work order moves. */
    readonly confirmRejectionPath: Command<StaffWorkOrderInput>;
    readonly recordServiceOutcome: Command<ServiceOutcomeInput>;
    readonly closeWorkOrder: Command<StaffWorkOrderInput>;
  };
  /** Each query runs in its own transaction on the request pool. */
  readonly queries: {
    readonly getWorkOrder: (viewer: WorkOrderViewer, id: string) => ReturnType<typeof getWorkOrder>;
    readonly getCurrentScope: (
      viewer: WorkOrderViewer,
      id: string,
    ) => ReturnType<typeof getCurrentScope>;
    readonly getScopeHistory: (
      viewer: WorkOrderViewer,
      id: string,
    ) => ReturnType<typeof getScopeHistory>;
    readonly getTechnicianFindings: (
      viewer: WorkOrderViewer,
      id: string,
    ) => ReturnType<typeof getTechnicianFindings>;
    readonly getCompletionEvidence: (
      viewer: WorkOrderViewer,
      id: string,
    ) => ReturnType<typeof getCompletionEvidence>;
    readonly getServiceOutcome: (
      viewer: WorkOrderViewer,
      id: string,
    ) => ReturnType<typeof getServiceOutcome>;
    readonly getCustomerApprovalStatus: (
      viewer: WorkOrderViewer,
      id: string,
    ) => ReturnType<typeof getCustomerApprovalStatus>;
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
    fulfillment: deps.fulfillment,
    technicians: deps.technicians,
    policy: deps.policy,
    outcomeCodes: deps.outcomeCodes ?? UNCONFIGURED,
    store: deps.objectStore,
    evidenceLimits: deps.evidenceLimits ?? null,
    transitions: sink,
    logger: deps.logger.child({ domain: 'service-execution' }),
    counter: telemetry.counter(SERVICE_COMMANDS_COUNTER),
    audit: (tx: Transaction, input: AuditEventInput) => recordAuditEvent(tx, input),
    clock: deps.clock ?? (() => new Date()),
    newId: deps.newId ?? randomUUID,
  });
}

export function composeServiceApplication(deps: ServiceApplicationDeps): ServiceApplication {
  const sink = deps.transitions ?? PENDING_TRANSITION_SINK;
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
    completeWork: (tx, input) => completeWorkCommand(runtime, tx, input),
    recordCustomerSignoff: (tx, input) => recordCustomerSignoffCommand(runtime, tx, input),
    recordServiceOutcome: (tx, input) => recordServiceOutcomeCommand(runtime, tx, input),
    closeWorkOrder: (tx, input) => closeWorkOrderCommand(runtime, tx, input),
    recordRejectionPathChoice: (tx, input) => recordRejectionPathChoiceCommand(runtime, tx, input),
    confirmRejectionPath: (tx, input) => confirmRejectionPathCommand(runtime, tx, input),
  });
  const read = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> => {
    if (deps.database === undefined) {
      return Promise.reject(new Error('a Service Execution query needs the composition database'));
    }
    return deps.database.transaction(work);
  };
  const queries: ServiceApplication['queries'] = Object.freeze({
    getWorkOrder: (viewer, id) => read((tx) => getWorkOrder(runtime, tx, viewer, id)),
    getCurrentScope: (viewer, id) => read((tx) => getCurrentScope(runtime, tx, viewer, id)),
    getScopeHistory: (viewer, id) => read((tx) => getScopeHistory(runtime, tx, viewer, id)),
    getTechnicianFindings: (viewer, id) =>
      read((tx) => getTechnicianFindings(runtime, tx, viewer, id)),
    getCompletionEvidence: (viewer, id) =>
      read((tx) => getCompletionEvidence(runtime, tx, viewer, id)),
    getServiceOutcome: (viewer, id) => read((tx) => getServiceOutcome(runtime, tx, viewer, id)),
    getCustomerApprovalStatus: (viewer, id) =>
      read((tx) => getCustomerApprovalStatus(runtime, tx, viewer, id)),
    listMyWorkOrders: (userId, contractorId) =>
      read((tx) => listMyWorkOrders(runtime, tx, userId, contractorId)),
    getRejectionPath: (viewer, id) => read((tx) => getRejectionPath(runtime, tx, viewer, id)),
    listWorkOrdersForServiceRequest: (serviceRequestId) =>
      read((tx) => listWorkOrdersForServiceRequest(runtime, tx, serviceRequestId)),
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
