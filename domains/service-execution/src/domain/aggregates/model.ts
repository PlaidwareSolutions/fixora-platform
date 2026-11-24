import type { Transaction } from '@fixora/platform-database';

import type {
  EvidenceDeletionStatus,
  EvidenceKind,
  EvidenceProcessingStatus,
  EvidenceRetentionPolicy,
  FindingSourceType,
  OperationAggregate,
  ScopeChangeDecision,
  ScopeChangeStatus,
  WorkOrderState,
} from '../value-objects/vocabulary.js';

/**
 * The aggregates and repository interfaces of Service Execution (FIX-SVC-001 decisions D-1 to D-17).
 * Domain-private: `contracts/public.ts` exports vocabularies and DTO types only. Every repository
 * method takes the caller's `Transaction` and opens none; a call outside one is a `TypeError`. The
 * repositories write no audit row and no event, evaluate no policy and decide no state move:
 * commands do (FIX-SVC-002, FIX-SVC-003, FIX-SVC-004). A root save is a compare-and-set on
 * `version`; a child write that must not race (a scope version, a scope confirmation) compares and
 * bumps the work-order version.
 *
 * Ids of other domains (service request, assignment, technician, user, actor) are opaque lower-case
 * uuids: no repository reads another schema.
 */

// work order aggregate: the root ----------------------------------------------------------------

export interface WorkOrder {
  readonly id: string;
  readonly serviceRequestId: string;
  readonly assignmentId: string;
  readonly technicianId: string;
  readonly state: WorkOrderState;
  readonly stateChangedAt: Date;
  readonly version: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** One work order per Fulfillment assignment (decision D-2); the three ids are fixed after insert. */
export interface NewWorkOrder {
  readonly id?: string;
  readonly serviceRequestId: string;
  readonly assignmentId: string;
  readonly technicianId: string;
}

/** A save compares `version` and bumps it. Only the state moves; which moves are legal is FIX-SVC-003's. */
export interface WorkOrderChange {
  readonly id: string;
  readonly state: WorkOrderState;
  readonly version: number;
}

// work order aggregate: the history children (append only, decision D-5) -------------------------

export interface TechnicianFinding {
  readonly id: string;
  readonly workOrderId: string;
  readonly technicianId: string;
  readonly sourceType: FindingSourceType;
  readonly description: string;
  readonly observedAt: Date;
  readonly supersedesFindingId: string | null;
  readonly createdAt: Date;
}

export interface NewTechnicianFinding {
  readonly workOrderId: string;
  /** Must be the work order's technician (the database holds it equal). */
  readonly technicianId: string;
  readonly description: string;
  readonly observedAt: Date;
  /** An earlier finding of the same work order this one corrects; each is superseded once. */
  readonly supersedesFindingId?: string | null;
}

export interface ScopeVersion {
  readonly id: string;
  readonly workOrderId: string;
  readonly versionNumber: number;
  readonly basedOnScopeVersionId: string | null;
  readonly workDescription: string;
  readonly authoredByTechnicianId: string;
  readonly createdAt: Date;
}

/** Numbered by the repository as the next version of the work order (decision D-7). */
export interface NewScopeVersion {
  /** Null exactly for the first version; otherwise an earlier version of the same work order. */
  readonly basedOnScopeVersionId: string | null;
  /** The work authorised (OD-W5-04: never an amount). */
  readonly workDescription: string;
  readonly authoredByTechnicianId: string;
}

export interface ScopeConfirmation {
  readonly id: string;
  readonly workOrderId: string;
  readonly scopeVersionId: string;
  readonly confirmedByTechnicianId: string;
  readonly confirmedAt: Date;
  readonly createdAt: Date;
}

export interface NewScopeConfirmation {
  readonly scopeVersionId: string;
  readonly confirmedByTechnicianId: string;
  readonly confirmedAt: Date;
}

export interface WorkTask {
  readonly id: string;
  readonly workOrderId: string;
  readonly scopeVersionId: string;
  readonly description: string;
  readonly performedByTechnicianId: string;
  readonly completedAt: Date;
  readonly createdAt: Date;
}

export interface NewWorkTask {
  readonly workOrderId: string;
  /** The scope version the task was performed under (decision D-9). */
  readonly scopeVersionId: string;
  readonly description: string;
  readonly performedByTechnicianId: string;
  readonly completedAt: Date;
}

export interface InstalledPart {
  readonly id: string;
  readonly workOrderId: string;
  readonly workTaskId: string | null;
  readonly description: string;
  readonly manufacturer: string | null;
  readonly modelNumber: string | null;
  readonly serialNumber: string | null;
  readonly quantity: number;
  readonly installedByTechnicianId: string;
  readonly installedAt: Date;
  readonly supersedesInstalledPartId: string | null;
  readonly createdAt: Date;
}

export interface NewInstalledPart {
  readonly workOrderId: string;
  readonly workTaskId?: string | null;
  readonly description: string;
  readonly manufacturer?: string | null;
  readonly modelNumber?: string | null;
  readonly serialNumber?: string | null;
  readonly quantity: number;
  readonly installedByTechnicianId: string;
  readonly installedAt: Date;
  readonly supersedesInstalledPartId?: string | null;
}

export interface TechnicianCompletion {
  readonly id: string;
  readonly workOrderId: string;
  readonly completedByTechnicianId: string;
  readonly completedAt: Date;
  readonly createdAt: Date;
}

/** One per work order (decision D-11); completion conditions are OD-W5-08's, not columns. */
export interface NewTechnicianCompletion {
  readonly workOrderId: string;
  readonly completedByTechnicianId: string;
  readonly completedAt: Date;
}

export interface CustomerSignoff {
  readonly id: string;
  readonly workOrderId: string;
  readonly technicianCompletionId: string;
  readonly signedOffByUserId: string;
  readonly signedOffAt: Date;
  readonly createdAt: Date;
}

/** One per work order, naming the completion it signs off (decision D-11). */
export interface NewCustomerSignoff {
  readonly workOrderId: string;
  readonly technicianCompletionId: string;
  readonly signedOffByUserId: string;
  readonly signedOffAt: Date;
}

export interface ServiceOutcome {
  readonly id: string;
  readonly workOrderId: string;
  readonly outcomeCode: string;
  readonly summary: string | null;
  readonly recordedByActorId: string;
  readonly recordedAt: Date;
  readonly supersedesOutcomeId: string | null;
  readonly createdAt: Date;
}

export interface NewServiceOutcome {
  readonly workOrderId: string;
  /** Opaque: no list is seeded (OD-W5-09). */
  readonly outcomeCode: string;
  readonly summary?: string | null;
  readonly recordedByActorId: string;
  readonly recordedAt: Date;
  readonly supersedesOutcomeId?: string | null;
}

export interface WorkOrderRepository {
  /** A second work order for the same assignment is `SERVICE_WRITE_CONFLICT`. */
  createWorkOrder(tx: Transaction, input: NewWorkOrder): Promise<WorkOrder>;
  loadWorkOrder(tx: Transaction, id: string): Promise<WorkOrder | undefined>;
  loadWorkOrderByAssignment(tx: Transaction, assignmentId: string): Promise<WorkOrder | undefined>;
  saveWorkOrder(tx: Transaction, next: WorkOrderChange): Promise<WorkOrder>;

  appendFinding(tx: Transaction, input: NewTechnicianFinding): Promise<TechnicianFinding>;
  /** Every finding of the work order, superseded ones included, oldest first. */
  listFindings(tx: Transaction, workOrderId: string): Promise<readonly TechnicianFinding[]>;

  /**
   * Appends the next numbered scope version under the work-order version the caller read: the
   * version is compared and bumped (two writers cannot both make version n), then the row is
   * inserted. Returns the version and the new work-order version.
   */
  appendScopeVersion(
    tx: Transaction,
    workOrderId: string,
    expectedVersion: number,
    input: NewScopeVersion,
  ): Promise<{ readonly scopeVersion: ScopeVersion; readonly workOrderVersion: number }>;
  loadScopeVersion(tx: Transaction, id: string): Promise<ScopeVersion | undefined>;
  /** Every scope version of the work order, by number. */
  listScopeVersions(tx: Transaction, workOrderId: string): Promise<readonly ScopeVersion[]>;

  /** Confirms one scope version, once, under the work-order version the caller read. */
  confirmScopeVersion(
    tx: Transaction,
    workOrderId: string,
    expectedVersion: number,
    input: NewScopeConfirmation,
  ): Promise<{ readonly confirmation: ScopeConfirmation; readonly workOrderVersion: number }>;
  listScopeConfirmations(
    tx: Transaction,
    workOrderId: string,
  ): Promise<readonly ScopeConfirmation[]>;

  appendWorkTask(tx: Transaction, input: NewWorkTask): Promise<WorkTask>;
  listWorkTasks(tx: Transaction, workOrderId: string): Promise<readonly WorkTask[]>;

  appendInstalledPart(tx: Transaction, input: NewInstalledPart): Promise<InstalledPart>;
  listInstalledParts(tx: Transaction, workOrderId: string): Promise<readonly InstalledPart[]>;

  /** A second completion of the work order is `SERVICE_WRITE_CONFLICT`. */
  recordTechnicianCompletion(
    tx: Transaction,
    input: NewTechnicianCompletion,
  ): Promise<TechnicianCompletion>;
  loadTechnicianCompletion(
    tx: Transaction,
    workOrderId: string,
  ): Promise<TechnicianCompletion | undefined>;

  /** A second sign-off of the work order is `SERVICE_WRITE_CONFLICT`. */
  recordCustomerSignoff(tx: Transaction, input: NewCustomerSignoff): Promise<CustomerSignoff>;
  loadCustomerSignoff(tx: Transaction, workOrderId: string): Promise<CustomerSignoff | undefined>;

  appendServiceOutcome(tx: Transaction, input: NewServiceOutcome): Promise<ServiceOutcome>;
  /** Every outcome of the work order, superseded ones included, oldest first. */
  listServiceOutcomes(tx: Transaction, workOrderId: string): Promise<readonly ServiceOutcome[]>;
}

// scope change aggregate ------------------------------------------------------------------------

export interface ScopeChange {
  readonly id: string;
  readonly workOrderId: string;
  readonly baseScopeVersionId: string;
  readonly proposedScopeVersionId: string;
  readonly requestedByTechnicianId: string;
  readonly requestedAt: Date;
  readonly status: ScopeChangeStatus;
  readonly statusChangedAt: Date;
  readonly decidedByUserId: string | null;
  readonly decidedAt: Date | null;
  readonly version: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** Base and proposed are two distinct scope versions of the same work order (decision D-8). */
export interface NewScopeChange {
  readonly id?: string;
  readonly workOrderId: string;
  readonly baseScopeVersionId: string;
  readonly proposedScopeVersionId: string;
  readonly requestedByTechnicianId: string;
  readonly requestedAt: Date;
}

/** A decision compares `version` and bumps it; a decided change stays as decided. */
export interface ScopeChangeDecisionInput {
  readonly id: string;
  readonly status: ScopeChangeDecision;
  readonly decidedByUserId: string;
  readonly decidedAt: Date;
  readonly version: number;
}

export interface ScopeChangeRepository {
  createScopeChange(tx: Transaction, input: NewScopeChange): Promise<ScopeChange>;
  loadScopeChange(tx: Transaction, id: string): Promise<ScopeChange | undefined>;
  /** Every change of the work order, oldest request first. */
  listScopeChanges(tx: Transaction, workOrderId: string): Promise<readonly ScopeChange[]>;
  /** A stale version is `VERSION_CONFLICT` and writes nothing (invariant 4). */
  decideScopeChange(tx: Transaction, input: ScopeChangeDecisionInput): Promise<ScopeChange>;
}

// completion evidence aggregate -----------------------------------------------------------------

export interface CompletionEvidence {
  readonly id: string;
  readonly workOrderId: string;
  readonly evidenceKind: EvidenceKind;
  readonly ownerDomain: 'service-execution';
  readonly bucket: string;
  readonly objectKey: string;
  readonly contentType: string;
  readonly sizeBytes: number;
  readonly checksum: string | null;
  readonly classification: 'RESTRICTED';
  readonly retentionPolicy: EvidenceRetentionPolicy;
  readonly deletionStatus: EvidenceDeletionStatus;
  readonly uploadedBy: string;
  readonly uploadedAt: Date | null;
  readonly verifiedAt: Date | null;
  readonly processingStatus: EvidenceProcessingStatus;
  readonly version: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/**
 * The metadata row written before an upload (Data Architecture section 18). The object key is
 * `work-orders/{workOrderId}/{kind}/{name}`; the database holds it to the work order and the kind.
 * No size or type limit is applied here (OD-SVC-001-01).
 */
export interface NewCompletionEvidence {
  readonly id?: string;
  readonly workOrderId: string;
  readonly evidenceKind: EvidenceKind;
  readonly bucket: string;
  readonly objectKey: string;
  readonly contentType: string;
  readonly sizeBytes: number;
  readonly uploadedBy: string;
}

/**
 * A save compares `version` and bumps it. An omitted field keeps its stored value. The database
 * writes the upload and verification instants and the checksum once, never returns processing to
 * `PENDING_UPLOAD` and never brings a deleted object back.
 */
export interface CompletionEvidenceChange {
  readonly id: string;
  readonly version: number;
  readonly processingStatus?: EvidenceProcessingStatus;
  readonly uploadedAt?: Date | null;
  readonly verifiedAt?: Date | null;
  readonly checksum?: string | null;
  readonly deletionStatus?: EvidenceDeletionStatus;
}

export interface CompletionEvidenceRepository {
  createEvidence(tx: Transaction, input: NewCompletionEvidence): Promise<CompletionEvidence>;
  loadEvidence(tx: Transaction, id: string): Promise<CompletionEvidence | undefined>;
  /** Every evidence object of the work order, oldest first. */
  listEvidence(tx: Transaction, workOrderId: string): Promise<readonly CompletionEvidence[]>;
  saveEvidence(tx: Transaction, next: CompletionEvidenceChange): Promise<CompletionEvidence>;
}

// idempotency key -------------------------------------------------------------------------------

export interface OperationRepository {
  /** Records an operation id against an aggregate; `recorded` is false when it already existed. */
  recordOperation(
    tx: Transaction,
    aggregate: { readonly type: OperationAggregate; readonly id: string },
    operationId: string,
    command: string,
  ): Promise<{ readonly recorded: boolean }>;
  /** The command an earlier operation with this id ran, if any. */
  commandOf(
    tx: Transaction,
    aggregate: { readonly type: OperationAggregate; readonly id: string },
    operationId: string,
  ): Promise<string | undefined>;
}
