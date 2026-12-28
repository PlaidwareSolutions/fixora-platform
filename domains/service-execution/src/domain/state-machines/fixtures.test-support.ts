import type {
  CompletionEvidence,
  CustomerSignoff,
  InstalledPart,
  ScopeChange,
  ScopeConfirmation,
  ScopeVersion,
  ServiceOutcome,
  TechnicianCompletion,
  TechnicianFinding,
  WorkOrder,
  WorkTask,
} from '../aggregates/model.js';
import type {
  EvidenceKind,
  EvidenceProcessingStatus,
  ScopeChangeStatus,
  WorkOrderState,
} from '../value-objects/vocabulary.js';
import type { ServiceActor } from './common.js';
import type { CompletionConditions } from './completion.js';
import type { ScopeHistory } from './scope.js';

/** Fixtures of the FIX-SVC-003 rule tests (test-only). Fixed ids and instants; nothing random. */

export const WORK_ORDER_ID = '00000000-0000-4000-8000-000000000001';
export const OTHER_WORK_ORDER_ID = '00000000-0000-4000-8000-000000000002';
export const REQUEST_ID = '00000000-0000-4000-8000-000000000010';
export const ASSIGNMENT_ID = '00000000-0000-4000-8000-000000000020';
export const APPOINTMENT_ID = '00000000-0000-4000-8000-000000000021';
export const TECH_ID = '00000000-0000-4000-8000-000000000030';
export const OTHER_TECH_ID = '00000000-0000-4000-8000-000000000031';
export const HOMEOWNER_ID = '00000000-0000-4000-8000-000000000040';
export const STAFF_ID = '00000000-0000-4000-8000-000000000041';
export const V1 = '00000000-0000-4000-8000-000000000101';
export const V2 = '00000000-0000-4000-8000-000000000102';
export const V3 = '00000000-0000-4000-8000-000000000103';
export const V4 = '00000000-0000-4000-8000-000000000104';
export const CHANGE_ID = '00000000-0000-4000-8000-000000000201';
export const CHANGE_2_ID = '00000000-0000-4000-8000-000000000202';
export const COMPLETION_ID = '00000000-0000-4000-8000-000000000301';
export const SIGNOFF_ID = '00000000-0000-4000-8000-000000000302';

export const T0 = new Date('2026-11-24T10:00:00.000Z');
export const T1 = new Date('2026-11-24T11:00:00.000Z');
export const T2 = new Date('2026-11-24T12:00:00.000Z');

export const TECH: ServiceActor = Object.freeze({ kind: 'TECHNICIAN', technicianId: TECH_ID });
export const OTHER_TECH: ServiceActor = Object.freeze({
  kind: 'TECHNICIAN',
  technicianId: OTHER_TECH_ID,
});
export const HOMEOWNER: ServiceActor = Object.freeze({ kind: 'PERSON', userId: HOMEOWNER_ID });
export const STAFF: ServiceActor = Object.freeze({ kind: 'PERSON', userId: STAFF_ID });

export const workOrder = (state: WorkOrderState, overrides: Partial<WorkOrder> = {}): WorkOrder =>
  Object.freeze({
    id: WORK_ORDER_ID,
    serviceRequestId: REQUEST_ID,
    assignmentId: ASSIGNMENT_ID,
    technicianId: TECH_ID,
    state,
    stateChangedAt: T0,
    workStart: 'NOT_STARTED',
    version: 7,
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  });

export const version = (
  id: string,
  versionNumber: number,
  basedOn: string | null,
  overrides: Partial<ScopeVersion> = {},
): ScopeVersion =>
  Object.freeze({
    id,
    workOrderId: WORK_ORDER_ID,
    versionNumber,
    basedOnScopeVersionId: basedOn,
    workDescription: `Scope ${String(versionNumber)}`,
    authoredByTechnicianId: TECH_ID,
    createdAt: T0,
    price: null,
    ...overrides,
  });

export const confirmation = (scopeVersionId: string): ScopeConfirmation =>
  Object.freeze({
    id: '00000000-0000-4000-8000-000000000501',
    workOrderId: WORK_ORDER_ID,
    scopeVersionId,
    confirmedByTechnicianId: TECH_ID,
    confirmedAt: T0,
    createdAt: T0,
  });

export const change = (
  status: ScopeChangeStatus,
  base: string,
  proposed: string,
  overrides: Partial<ScopeChange> = {},
): ScopeChange =>
  Object.freeze({
    id: CHANGE_ID,
    workOrderId: WORK_ORDER_ID,
    baseScopeVersionId: base,
    proposedScopeVersionId: proposed,
    requestedByTechnicianId: TECH_ID,
    requestedAt: T0,
    status,
    statusChangedAt: T0,
    decidedByUserId: status === 'PENDING' ? null : HOMEOWNER_ID,
    decidedAt: status === 'PENDING' ? null : T1,
    version: 3,
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  });

export const history = (
  versions: readonly ScopeVersion[],
  confirmations: readonly ScopeConfirmation[] = [],
  changes: readonly ScopeChange[] = [],
): ScopeHistory => Object.freeze({ versions, confirmations, changes });

/** v1 drafted: nothing confirmed. */
export const draftScope = (): ScopeHistory => history([version(V1, 1, null)]);
/** v1 confirmed: the authorised scope. */
export const confirmedScope = (): ScopeHistory =>
  history([version(V1, 1, null)], [confirmation(V1)]);
/** v1 confirmed, v2 proposed and not yet requested. */
export const proposalAppended = (): ScopeHistory =>
  history([version(V1, 1, null), version(V2, 2, V1)], [confirmation(V1)]);
/** v1 confirmed, v2 requested in a change of the given status. */
export const withChange = (status: ScopeChangeStatus): ScopeHistory =>
  history([version(V1, 1, null), version(V2, 2, V1)], [confirmation(V1)], [change(status, V1, V2)]);

let evidenceSeq = 0;
export const evidence = (
  kind: EvidenceKind,
  overrides: Partial<CompletionEvidence> = {},
  processingStatus: EvidenceProcessingStatus = 'UPLOADED',
): CompletionEvidence => {
  evidenceSeq += 1;
  return Object.freeze({
    id: `00000000-0000-4000-8000-${String(900000000000 + evidenceSeq)}`,
    workOrderId: WORK_ORDER_ID,
    evidenceKind: kind,
    ownerDomain: 'service-execution',
    bucket: 'fixora-test',
    objectKey: `work-orders/${WORK_ORDER_ID}/x/${String(evidenceSeq)}.jpg`,
    contentType: 'image/jpeg',
    sizeBytes: 10,
    checksum: null,
    classification: 'RESTRICTED',
    retentionPolicy: 'SERVICE_RETENTION_UNDECIDED',
    deletionStatus: 'ACTIVE',
    uploadedBy: TECH_ID,
    uploadedAt: processingStatus === 'UPLOADED' ? T1 : null,
    verifiedAt: processingStatus === 'UPLOADED' ? T1 : null,
    processingStatus,
    version: 2,
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  });
};

export const conditions = (
  required: CompletionConditions['requiredEvidence'] = [
    { kind: 'BEFORE', minimum: 1 },
    { kind: 'AFTER', minimum: 1 },
  ],
): CompletionConditions =>
  Object.freeze({ policyName: 'service.completion', policyVersion: 1, requiredEvidence: required });

export const enoughEvidence = (): CompletionEvidence[] => [evidence('BEFORE'), evidence('AFTER')];

export const completion = (overrides: Partial<TechnicianCompletion> = {}): TechnicianCompletion =>
  Object.freeze({
    id: COMPLETION_ID,
    workOrderId: WORK_ORDER_ID,
    completedByTechnicianId: TECH_ID,
    completedAt: T1,
    policyDecisionId: null,
    createdAt: T1,
    ...overrides,
  });

export const signoff = (overrides: Partial<CustomerSignoff> = {}): CustomerSignoff =>
  Object.freeze({
    id: SIGNOFF_ID,
    workOrderId: WORK_ORDER_ID,
    technicianCompletionId: COMPLETION_ID,
    signedOffByUserId: HOMEOWNER_ID,
    recordedByUserId: null,
    signedOffAt: T2,
    createdAt: T2,
    ...overrides,
  });

const row = (n: number) => `00000000-0000-4000-8000-${String(800000000000 + n)}`;

export const finding = (n: number, supersedes: string | null = null): TechnicianFinding =>
  Object.freeze({
    id: row(n),
    workOrderId: WORK_ORDER_ID,
    technicianId: TECH_ID,
    sourceType: 'TECHNICIAN_CONFIRMED',
    description: 'Found it',
    observedAt: T0,
    supersedesFindingId: supersedes,
    createdAt: T0,
  });

export const task = (n: number, scopeVersionId = V1): WorkTask =>
  Object.freeze({
    id: row(n),
    workOrderId: WORK_ORDER_ID,
    scopeVersionId,
    description: 'Did it',
    performedByTechnicianId: TECH_ID,
    completedAt: T1,
    createdAt: T1,
  });

export const part = (n: number, supersedes: string | null = null): InstalledPart =>
  Object.freeze({
    id: row(n),
    workOrderId: WORK_ORDER_ID,
    workTaskId: null,
    description: 'A valve',
    manufacturer: null,
    modelNumber: null,
    serialNumber: null,
    equipmentId: null,
    quantity: 1,
    installedByTechnicianId: TECH_ID,
    installedAt: T1,
    supersedesInstalledPartId: supersedes,
    createdAt: T1,
  });

export const outcome = (n: number, supersedes: string | null = null): ServiceOutcome =>
  Object.freeze({
    id: row(n),
    workOrderId: WORK_ORDER_ID,
    outcomeCode: 'RESOLVED',
    summary: null,
    recordedByActorId: STAFF_ID,
    recordedAt: T2,
    supersedesOutcomeId: supersedes,
    createdAt: T2,
  });

export const rowId = row;

/** The refusal an operation throws: its stable code and closed details. */
export function codeOf(work: () => unknown): {
  readonly code: string | undefined;
  readonly details: Readonly<Record<string, unknown>> | undefined;
} {
  try {
    work();
  } catch (error) {
    const e = error as { code?: string; details?: Record<string, unknown> };
    if (e.code === undefined) throw error;
    return { code: e.code, details: e.details };
  }
  throw new Error('expected a refusal');
}
