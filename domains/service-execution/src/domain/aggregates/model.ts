import type { Transaction } from '@fixora/platform-database';

import type {
  EvidenceDeletionStatus,
  EvidenceKind,
  EvidenceProcessingStatus,
  EvidenceRetentionPolicy,
  FindingSourceType,
  OperationAggregate,
  ScopeChangeDecision,
  RejectionPath,
  ScopeChangeStatus,
  WorkOrderState,
  WorkStart,
} from '../value-objects/vocabulary.js';
import type { ScopePrice } from '../value-objects/price.js';

/**
 * The aggregates and repository interfaces of Service Execution (FIX-SVC-001 decisions D-1 to D-17).
 * Domain-private: `contracts/public.ts` exports vocabularies and DTO types only. Every repository
 * method takes the caller's `Transaction` and opens none; a call outside one is a `TypeError`. The
 * repositories write no audit row and no event, evaluate no policy and decide no state move:
 * commands do (FIX-SVC-002, FIX-SVC-003, FIX-SVC-004). A root save is a compare-and-set on
 * `version`, and EVERY child write (finding, scope version, confirmation, task, part, completion,
 * sign-off, outcome) compares and bumps the work-order version in the same transaction: a child
 * races with the state moves of its work order, so it is written only under the version the
 * command read. An unknown work order is `SERVICE_WORK_ORDER_NOT_FOUND`.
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
  /** Kept by the database from the state, also after `CANCELLED` (G-FUL-002-1 step 2). */
  readonly workStart: WorkStart;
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
  /**
   * FIX-SVC-006 (OD-W6-04 option A): the technician-confirmed price, immutable with the version;
   * `null` for a version recorded without one (before FIX-SVC-006, or OD-SVC-006-02's placeholder).
   */
  readonly price: ScopePrice | null;
}

/** Numbered by the repository as the next version of the work order (decision D-7). */
export interface NewScopeVersion {
  /** Null exactly for the first version; otherwise an earlier version of the same work order. */
  readonly basedOnScopeVersionId: string | null;
  /** The work authorised, in words. */
  readonly workDescription: string;
  readonly authoredByTechnicianId: string;
  /**
   * FIX-SVC-006 D-1: the price written with the version in the same call, or none. Built by
   * `scopePrice`/`scopePriceFromWire` only (the repository refuses any other value).
   */
  readonly price?: ScopePrice | null;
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
  /**
   * FIX-SVC-008 D-1: the Home Intelligence equipment item the part was fitted to, by reference
   * (an equipment id of the work order's property, checked at record time), or `null` for none.
   */
  readonly equipmentId: string | null;
  readonly quantity: number;
  readonly installedByTechnicianId: string;
  readonly installedAt: Date;
  readonly supersedesInstalledPartId: string | null;
  readonly createdAt: Date;
}

export interface NewInstalledPart {
  readonly workTaskId?: string | null;
  readonly description: string;
  readonly manufacturer?: string | null;
  readonly modelNumber?: string | null;
  readonly serialNumber?: string | null;
  /** FIX-SVC-008 D-1: the equipment the part was fitted to, or `null`/omitted for none. */
  readonly equipmentId?: string | null;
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
  /** The Trust & Risk decision of the completion evidence policy (FIX-SVC-002 review M4). */
  readonly policyDecisionId: string | null;
  readonly createdAt: Date;
}

/** One per work order (decision D-11); completion conditions are OD-W5-08's, not columns. */
export interface NewTechnicianCompletion {
  readonly completedByTechnicianId: string;
  readonly completedAt: Date;
  /** The policy decision that allowed it (migration `_service-rejection-path-and-completion-decision.sql`); the command always writes it. */
  readonly policyDecisionId?: string | null;
}

/**
 * The technician's recorded path after a rejected scope change and its confirmation by a person
 * (OD-W5-06 option A; FIX-SVC-002 review M3; migration `_service-rejection-path-and-completion-decision.sql`): one per rejected change.
 */
export interface RejectionPathChoice {
  readonly id: string;
  readonly workOrderId: string;
  readonly scopeChangeId: string;
  readonly choice: RejectionPath;
  readonly chosenByTechnicianId: string;
  readonly chosenAt: Date;
  readonly confirmedByUserId: string | null;
  readonly confirmedAt: Date | null;
  readonly createdAt: Date;
}

export interface NewRejectionPathChoice {
  readonly scopeChangeId: string;
  readonly choice: RejectionPath;
  /** Must be the work order's technician (the database holds it equal). */
  readonly chosenByTechnicianId: string;
  readonly chosenAt: Date;
}

export interface RejectionPathConfirmation {
  readonly id: string;
  readonly confirmedByUserId: string;
  readonly confirmedAt: Date;
}

export interface CustomerSignoff {
  readonly id: string;
  readonly workOrderId: string;
  readonly technicianCompletionId: string;
  readonly signedOffByUserId: string;
  /** The person who recorded it at the homeowner's explicit instruction (OD-W5-09); null when the homeowner did. */
  readonly recordedByUserId: string | null;
  readonly signedOffAt: Date;
  readonly createdAt: Date;
}

/** One per work order, naming the completion it signs off (decision D-11). */
export interface NewCustomerSignoff {
  readonly technicianCompletionId: string;
  readonly signedOffByUserId: string;
  /** OD-W5-09: set only when a person records it for the homeowner; never the signer. */
  readonly recordedByUserId?: string | null;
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
  /** Opaque: no list is seeded (OD-W5-09). */
  readonly outcomeCode: string;
  readonly summary?: string | null;
  readonly recordedByActorId: string;
  readonly recordedAt: Date;
  readonly supersedesOutcomeId?: string | null;
}

/** What a child write returns: the row and the work-order version it bumped to. */
export type UnderVersion<K extends string, T> = Readonly<Record<K, T>> & {
  readonly workOrderVersion: number;
};

/**
 * Every child write takes the work order, the version the caller read and the child, compares and
 * bumps the work-order version, then inserts; a stale version is `VERSION_CONFLICT` and writes
 * nothing (decision D-7 as amended by review M2).
 */
export interface WorkOrderRepository {
  /** A second work order for the same assignment is `SERVICE_WRITE_CONFLICT`. */
  createWorkOrder(tx: Transaction, input: NewWorkOrder): Promise<WorkOrder>;
  loadWorkOrder(tx: Transaction, id: string): Promise<WorkOrder | undefined>;
  loadWorkOrderByAssignment(tx: Transaction, assignmentId: string): Promise<WorkOrder | undefined>;
  /**
   * Every work order of a service request, terminal ones included, oldest first (FIX-SVC-002: the
   * list `prepareWorkOrder` checks, FIX-SVC-003 hand-off).
   */
  listWorkOrdersForServiceRequest(
    tx: Transaction,
    serviceRequestId: string,
    /** A page bound in SQL (review m5); all of them when absent (the creation check needs all). */
    limit?: number,
  ): Promise<readonly WorkOrder[]>;
  /**
   * The work orders of any of the given technician rows, newest first, at most `limit` (FIX-SVC-002:
   * the technician's own list, outline A-3). An empty list of technicians reads nothing.
   */
  listWorkOrdersForTechnicians(
    tx: Transaction,
    technicianIds: readonly string[],
    limit: number,
  ): Promise<readonly WorkOrder[]>;
  saveWorkOrder(tx: Transaction, next: WorkOrderChange): Promise<WorkOrder>;

  appendFinding(
    tx: Transaction,
    workOrderId: string,
    expectedVersion: number,
    input: NewTechnicianFinding,
  ): Promise<UnderVersion<'finding', TechnicianFinding>>;
  /** Every finding of the work order, superseded ones included, oldest observation first. */
  listFindings(tx: Transaction, workOrderId: string): Promise<readonly TechnicianFinding[]>;

  /** Appends the next numbered scope version (two writers cannot both make version n). */
  appendScopeVersion(
    tx: Transaction,
    workOrderId: string,
    expectedVersion: number,
    input: NewScopeVersion,
  ): Promise<UnderVersion<'scopeVersion', ScopeVersion>>;
  loadScopeVersion(tx: Transaction, id: string): Promise<ScopeVersion | undefined>;
  /** Every scope version of the work order, by number. */
  listScopeVersions(tx: Transaction, workOrderId: string): Promise<readonly ScopeVersion[]>;

  /** Confirms one scope version, once. */
  confirmScopeVersion(
    tx: Transaction,
    workOrderId: string,
    expectedVersion: number,
    input: NewScopeConfirmation,
  ): Promise<UnderVersion<'confirmation', ScopeConfirmation>>;
  listScopeConfirmations(
    tx: Transaction,
    workOrderId: string,
  ): Promise<readonly ScopeConfirmation[]>;

  appendWorkTask(
    tx: Transaction,
    workOrderId: string,
    expectedVersion: number,
    input: NewWorkTask,
  ): Promise<UnderVersion<'workTask', WorkTask>>;
  listWorkTasks(tx: Transaction, workOrderId: string): Promise<readonly WorkTask[]>;

  appendInstalledPart(
    tx: Transaction,
    workOrderId: string,
    expectedVersion: number,
    input: NewInstalledPart,
  ): Promise<UnderVersion<'installedPart', InstalledPart>>;
  listInstalledParts(tx: Transaction, workOrderId: string): Promise<readonly InstalledPart[]>;

  /** A second completion of the work order is `SERVICE_WRITE_CONFLICT`. */
  recordTechnicianCompletion(
    tx: Transaction,
    workOrderId: string,
    expectedVersion: number,
    input: NewTechnicianCompletion,
  ): Promise<UnderVersion<'completion', TechnicianCompletion>>;
  loadTechnicianCompletion(
    tx: Transaction,
    workOrderId: string,
  ): Promise<TechnicianCompletion | undefined>;

  /** A second sign-off of the work order is `SERVICE_WRITE_CONFLICT`. */
  recordCustomerSignoff(
    tx: Transaction,
    workOrderId: string,
    expectedVersion: number,
    input: NewCustomerSignoff,
  ): Promise<UnderVersion<'signoff', CustomerSignoff>>;
  loadCustomerSignoff(tx: Transaction, workOrderId: string): Promise<CustomerSignoff | undefined>;

  /** Records the path after a rejected change; a second for the same change is `SERVICE_WRITE_CONFLICT`. */
  recordRejectionPathChoice(
    tx: Transaction,
    workOrderId: string,
    expectedVersion: number,
    input: NewRejectionPathChoice,
  ): Promise<UnderVersion<'choice', RejectionPathChoice>>;
  /** The choice recorded for a scope change, if any. */
  loadRejectionPathChoice(
    tx: Transaction,
    scopeChangeId: string,
  ): Promise<RejectionPathChoice | undefined>;
  /** Writes the confirmation once, under the work-order version the caller read. */
  confirmRejectionPathChoice(
    tx: Transaction,
    workOrderId: string,
    expectedVersion: number,
    input: RejectionPathConfirmation,
  ): Promise<UnderVersion<'choice', RejectionPathChoice>>;

  appendServiceOutcome(
    tx: Transaction,
    workOrderId: string,
    expectedVersion: number,
    input: NewServiceOutcome,
  ): Promise<UnderVersion<'outcome', ServiceOutcome>>;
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

/** A pending scope change with its work order (FIX-SVC-005 F-4; OD-W5-06 option A). */
export interface PendingScopeChange {
  readonly change: ScopeChange;
  readonly workOrder: WorkOrder;
}

/**
 * G-TECH-009-1 (OD-W5-06 option A): a recorded path nobody confirmed yet, with its work order and
 * every scope change of that work order (what `rejectionPathAwaitingConfirmation` reads).
 */
export interface UnconfirmedRejectionPath {
  readonly choice: RejectionPathChoice;
  readonly workOrder: WorkOrder;
  readonly changes: readonly ScopeChange[];
}

/**
 * OD-SVC-003-02 D-8, widened by OD-SVC-003-05 option A: a work order in a state the staff close may
 * leave (`STAFF_CLOSABLE_STATES`), with every scope change and every recorded rejection path of it
 * (what `rejectionPathAwaitingConfirmation` reads). A candidate only: whether it may be closed is
 * decided by `closeAfterAssignmentEnded` with the Fulfillment fact.
 */
export interface CloseCandidate {
  readonly workOrder: WorkOrder;
  readonly changes: readonly ScopeChange[];
  readonly choices: readonly RejectionPathChoice[];
}

export interface ScopeChangeRepository {
  /** A second pending change of the work order is `SERVICE_SCOPE_CHANGE_PENDING` (OD-W5-06). */
  createScopeChange(tx: Transaction, input: NewScopeChange): Promise<ScopeChange>;
  loadScopeChange(tx: Transaction, id: string): Promise<ScopeChange | undefined>;
  /** Every change of the work order, oldest request first. */
  listScopeChanges(tx: Transaction, workOrderId: string): Promise<readonly ScopeChange[]>;
  /** A stale version is `VERSION_CONFLICT` and writes nothing (invariant 4). */
  decideScopeChange(tx: Transaction, input: ScopeChangeDecisionInput): Promise<ScopeChange>;
  /**
   * FIX-SVC-005 F-4 (OD-W5-06 option A: a pending change "surfaces to a person"): every PENDING
   * change, oldest request first, at most `limit`, each with its work order; two set reads. A change
   * whose work order is in one of `closed` (the terminal states) awaits nobody and is not read
   * (OD-SVC-003-05 option A: a staff-closed work order's change stays PENDING; plan D-R6).
   */
  listPendingScopeChanges(
    tx: Transaction,
    limit: number,
    closed: readonly WorkOrderState[],
    /** Review m4: the keyset cursor, the id of the last change of the previous page. */
    after?: string,
  ): Promise<readonly PendingScopeChange[]>;
  /**
   * G-TECH-009-1: every recorded rejection path not yet confirmed whose work order waits in
   * `CUSTOMER_REJECTED`, oldest choice first (`chosen_at`, then the change id), at most `limit`, each
   * with its work order and that work order's scope changes; three set reads, none per row. The
   * candidates only: the rule decides which await a person.
   */
  listUnconfirmedRejectionPaths(
    tx: Transaction,
    limit: number,
    /** The keyset cursor: the scope change id of the last row of the previous page. */
    after?: string,
  ): Promise<readonly UnconfirmedRejectionPath[]>;
  /**
   * OD-SVC-003-02 D-8, widened by OD-SVC-003-05 option A (plan section 8, D-R5): every work order in
   * one of `states`, oldest entry into its current state first (`state_changed_at`, then the id), at
   * most `limit`, each with its scope changes and its recorded rejection paths; three set reads, none
   * per row. A row changing state during a walk sorts last and is reached; a cursor row that changed
   * state since may end a walk early, so each poll starts from the first page.
   */
  listCloseCandidates(
    tx: Transaction,
    limit: number,
    states: readonly WorkOrderState[],
    /** The keyset cursor: the id of the last work order of the previous page, whatever its state. */
    after?: string,
  ): Promise<readonly CloseCandidate[]>;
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
  /**
   * FIX-SVC-004 D-12 (FD-14 statement 8): deletes, within one batch of at most `limit`, the keys
   * recorded at or before `cutoff`; returns how many went. Only the retention operation calls it.
   */
  expireOperations(tx: Transaction, cutoff: Date, limit: number): Promise<number>;
  /** The oldest stored key recorded at or before `cutoff` that is still held, or `null`. */
  oldestOverdueOperation(tx: Transaction, cutoff: Date): Promise<Date | null>;
}
