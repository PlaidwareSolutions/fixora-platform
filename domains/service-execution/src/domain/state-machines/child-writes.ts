import { AppError } from '@fixora/platform-errors';

import type {
  CustomerSignoff,
  InstalledPart,
  NewRejectionPathChoice,
  RejectionPathChoice,
  NewCompletionEvidence,
  NewCustomerSignoff,
  NewInstalledPart,
  NewScopeVersion,
  NewServiceOutcome,
  NewTechnicianFinding,
  NewWorkTask,
  ServiceOutcome,
  TechnicianCompletion,
  TechnicianFinding,
  WorkOrder,
  WorkTask,
} from '../aggregates/model.js';
import {
  SERVICE_PRECONDITION_NOT_MET,
  SERVICE_SCOPE_APPROVAL_REQUIRED,
  SERVICE_SCOPE_VERSION_STALE,
  SERVICE_WRITE_NOT_ALLOWED_IN_STATE,
} from '../errors/service-rule-errors.js';
import { SERVICE_WRITE_CONFLICT } from '../errors/service-errors.js';
import { assertThat, isRecord, isUuid } from '../value-objects/checks.js';
import { type ScopePrice, isScopePrice } from '../value-objects/price.js';
import { type RejectionPath, isRejectionPath } from '../value-objects/vocabulary.js';
import {
  type ServiceActor,
  assertOwnRows,
  assertWorkOrder,
  precondition,
  requireChildWriteState,
  requireOwnTechnician,
} from './common.js';
import {
  type ScopeHistory,
  assertScopeHistory,
  authorisedScopeVersion,
  latestScopeVersion,
} from './scope.js';

/**
 * The child-record rules of FIX-SVC-003 (decision D-12; invariants 1, 2, 3 and 6). Each `prepare*`
 * returns the repository input and `expectedVersion`, the work-order version the caller read, which
 * FIX-SVC-002 passes to the child write (FIX-SVC-001 D-7: compared and bumped in the same
 * transaction). Each refuses outside the work-order states of `CHILD_WRITE_STATES`. Content checks
 * (text bounds, quantities) stay with the repository and the database; these rules decide only
 * whether the record may exist now and what it must point at.
 */

export interface ChildWrite<T> {
  readonly expectedVersion: number;
  readonly input: T;
}

const childWrite = <T>(workOrder: WorkOrder, input: T): ChildWrite<T> =>
  Object.freeze({ expectedVersion: workOrder.version, input: Object.freeze(input) });

/**
 * Invariant 6 (and the finding history): a correction names an existing row of the same work order
 * that nothing supersedes yet; the history stays linear. `supersedes` of `null` is a first record.
 */
function requireSupersedable<Row extends { readonly id: string }>(
  rows: readonly Row[],
  supersedes: string | null,
  supersededBy: (row: Row) => string | null,
): void {
  if (supersedes === null) return;
  if (!rows.some((r) => r.id === supersedes)) throw precondition('SUPERSEDED_ROW_UNKNOWN');
  if (rows.some((r) => supersededBy(r) === supersedes))
    throw precondition('ROW_ALREADY_SUPERSEDED');
}

const supersedesOf = (value: unknown, operation: string, field: string): string | null => {
  const v = value ?? null;
  assertThat(v === null || isUuid(v), operation, field, 'a uuid or null');
  return v as string | null;
};

/** The finding a finding corrects: the one link `prepareFinding` and `findingWriteOptions` both read. */
const findingSupersedes = (finding: TechnicianFinding): string | null =>
  finding.supersedesFindingId;

/**
 * Invariant 1: a finding is the technician's own record, distinct from the AI preliminary diagnosis.
 * Only the work order's technician may record one (a person, an operator or any other actor is
 * refused); the input has no source or diagnosis field and the source type is fixed by the schema.
 */
export function prepareFinding(
  workOrder: WorkOrder,
  input: {
    readonly actor: ServiceActor;
    readonly description: string;
    readonly observedAt: Date;
    readonly supersedesFindingId?: string | null;
    readonly findings: readonly TechnicianFinding[];
  },
): ChildWrite<NewTechnicianFinding> {
  const operation = 'prepareFinding';
  assertWorkOrder(workOrder, operation);
  assertThat(isRecord(input), operation, 'input', 'an object');
  const technicianId = requireOwnTechnician(workOrder, input.actor, operation);
  requireChildWriteState(workOrder, 'finding');
  assertOwnRows(input.findings, workOrder.id, operation, 'findings');
  const supersedes = supersedesOf(input.supersedesFindingId, operation, 'supersedesFindingId');
  requireSupersedable(input.findings, supersedes, findingSupersedes);
  return childWrite(workOrder, {
    technicianId,
    description: input.description,
    observedAt: input.observedAt,
    supersedesFindingId: supersedes,
  });
}

/** What `prepareFinding` would accept now, for the work order's own technician (FIX-TECH-007 D-3). */
export interface FindingWriteOptions {
  /** `prepareFinding`'s state rule accepts a finding now. */
  readonly canRecord: boolean;
  /** The findings `prepareFinding` would accept as `supersedesFindingId`; empty when `canRecord` is false. */
  readonly correctableIds: readonly string[];
}

/** True when `check` passes, false when it refuses with exactly `code`; any other failure propagates. */
function accepts(check: () => void, code: string): boolean {
  try {
    check();
    return true;
  } catch (failure) {
    if (failure instanceof AppError && failure.code === code) return false;
    throw failure;
  }
}

/**
 * FIX-TECH-007 D-3: the read states what `RecordTechnicianFinding` enforces, through the SAME rules
 * `prepareFinding` runs (`requireChildWriteState`, `requireSupersedable`), so the screen offers
 * exactly what the command accepts and the two cannot drift (review lesson 7). The actor checks stay
 * the caller's: the technician read that uses this has already applied the command's own.
 */
export function findingWriteOptions(
  workOrder: WorkOrder,
  findings: readonly TechnicianFinding[],
): FindingWriteOptions {
  const operation = 'findingWriteOptions';
  assertWorkOrder(workOrder, operation);
  assertOwnRows(findings, workOrder.id, operation, 'findings');
  const canRecord = accepts(() => {
    requireChildWriteState(workOrder, 'finding');
  }, SERVICE_WRITE_NOT_ALLOWED_IN_STATE.code);
  const correctableIds = canRecord
    ? findings
        .filter((f) =>
          accepts(() => {
            requireSupersedable(findings, f.id, findingSupersedes);
          }, SERVICE_PRECONDITION_NOT_MET.code),
        )
        .map((f) => f.id)
    : [];
  return Object.freeze({ canRecord, correctableIds: Object.freeze(correctableIds) });
}

/**
 * Decision D-8: a draft in `TECH_REVIEW` is based on the latest version (null for the first); a
 * proposal in `IN_PROGRESS` is based on the current authorised version. Anything else would branch
 * the history: `SERVICE_SCOPE_VERSION_STALE`. FIX-SVC-006 D-4 (OD-W6-04 option A): the version
 * carries the technician's price, or none (OD-SVC-006-02); once any version of the work order is
 * priced, every later one must be (`PRICE_REQUIRED`), so a proposal never drops the price the
 * homeowner approved. The price is immutable with the version: a changed price is a new version.
 */
export function prepareScopeVersion(
  workOrder: WorkOrder,
  input: {
    readonly actor: ServiceActor;
    readonly basedOnScopeVersionId: string | null;
    readonly workDescription: string;
    readonly price: ScopePrice | null;
    readonly scope: ScopeHistory;
  },
): ChildWrite<NewScopeVersion> {
  const operation = 'prepareScopeVersion';
  assertWorkOrder(workOrder, operation);
  assertThat(isRecord(input), operation, 'input', 'an object');
  const technicianId = requireOwnTechnician(workOrder, input.actor, operation);
  requireChildWriteState(workOrder, 'scopeVersion');
  assertScopeHistory(input.scope, workOrder.id, operation);
  assertThat(
    input.price === null || isScopePrice(input.price),
    operation,
    'price',
    'a ScopePrice or null',
  );
  const basedOn = supersedesOf(input.basedOnScopeVersionId, operation, 'basedOnScopeVersionId');
  const required =
    workOrder.state === 'TECH_REVIEW'
      ? (latestScopeVersion(input.scope.versions)?.id ?? null)
      : authorisedScopeVersion(input.scope)?.id;
  if (required === undefined) throw precondition('NO_AUTHORISED_SCOPE');
  if (basedOn !== required) throw new AppError(SERVICE_SCOPE_VERSION_STALE);
  if (input.price === null && input.scope.versions.some((v) => v.price !== null)) {
    throw precondition('PRICE_REQUIRED');
  }
  return childWrite(workOrder, {
    basedOnScopeVersionId: basedOn,
    workDescription: input.workDescription,
    authoredByTechnicianId: technicianId,
    price: input.price,
  });
}

/**
 * Invariant 3: a task is performed only while work is in progress and only under the current
 * customer-approved scope version. Work under a proposal still pending, a rejected proposal or a
 * superseded version is `SERVICE_SCOPE_APPROVAL_REQUIRED`.
 */
export function prepareWorkTask(
  workOrder: WorkOrder,
  input: {
    readonly actor: ServiceActor;
    readonly scopeVersionId: string;
    readonly description: string;
    readonly completedAt: Date;
    readonly scope: ScopeHistory;
  },
): ChildWrite<NewWorkTask> {
  const operation = 'prepareWorkTask';
  assertWorkOrder(workOrder, operation);
  assertThat(isRecord(input), operation, 'input', 'an object');
  const technicianId = requireOwnTechnician(workOrder, input.actor, operation);
  requireChildWriteState(workOrder, 'workTask');
  assertScopeHistory(input.scope, workOrder.id, operation);
  assertThat(isUuid(input.scopeVersionId), operation, 'scopeVersionId', 'a lowercase uuid');
  const authorised = authorisedScopeVersion(input.scope);
  if (authorised?.id !== input.scopeVersionId) throw new AppError(SERVICE_SCOPE_APPROVAL_REQUIRED);
  return childWrite(workOrder, {
    scopeVersionId: input.scopeVersionId,
    description: input.description,
    performedByTechnicianId: technicianId,
    completedAt: input.completedAt,
  });
}

/**
 * Invariants 3 and 6: a part is installed only while work is in progress; a task it names is a task
 * of this work order performed under the current authorised scope version; a correction supersedes
 * an existing, not yet superseded part. A part with no task names no scope version: it is recorded
 * while the work order is `IN_PROGRESS`, which is reachable only with a confirmed or approved scope;
 * whether a part must name a task is FIX-SVC-002's (plan section 8).
 */
export function prepareInstalledPart(
  workOrder: WorkOrder,
  input: Omit<NewInstalledPart, 'installedByTechnicianId'> & {
    readonly actor: ServiceActor;
    readonly parts: readonly InstalledPart[];
    readonly tasks: readonly WorkTask[];
    readonly scope: ScopeHistory;
  },
): ChildWrite<NewInstalledPart> {
  const operation = 'prepareInstalledPart';
  assertWorkOrder(workOrder, operation);
  assertThat(isRecord(input), operation, 'input', 'an object');
  const technicianId = requireOwnTechnician(workOrder, input.actor, operation);
  requireChildWriteState(workOrder, 'installedPart');
  assertOwnRows(input.parts, workOrder.id, operation, 'parts');
  assertOwnRows(input.tasks, workOrder.id, operation, 'tasks');
  const workTaskId = supersedesOf(input.workTaskId, operation, 'workTaskId');
  assertScopeHistory(input.scope, workOrder.id, operation);
  if (workTaskId !== null) {
    const named = input.tasks.find((t) => t.id === workTaskId);
    if (named === undefined) {
      throw new TypeError(`${operation}: workTaskId must name a task of this work order`);
    }
    // invariant 3 (review m3): a part fitted under a task is fitted under the task's scope version,
    // which must still be the current authorised one
    if (authorisedScopeVersion(input.scope)?.id !== named.scopeVersionId) {
      throw new AppError(SERVICE_SCOPE_APPROVAL_REQUIRED);
    }
  }
  const supersedes = supersedesOf(
    input.supersedesInstalledPartId,
    operation,
    'supersedesInstalledPartId',
  );
  requireSupersedable(input.parts, supersedes, (p) => p.supersedesInstalledPartId);
  return childWrite(workOrder, {
    workTaskId,
    description: input.description,
    manufacturer: input.manufacturer ?? null,
    modelNumber: input.modelNumber ?? null,
    serialNumber: input.serialNumber ?? null,
    quantity: input.quantity,
    installedByTechnicianId: technicianId,
    installedAt: input.installedAt,
    supersedesInstalledPartId: supersedes,
  });
}

/**
 * Invariant 6: the final outcome is recorded once the work is complete and is corrected only by a
 * new row superseding an existing, not yet superseded one. Who records it is A-9 (FIX-SVC-002).
 */
export function prepareServiceOutcome(
  workOrder: WorkOrder,
  input: NewServiceOutcome & { readonly outcomes: readonly ServiceOutcome[] },
): ChildWrite<NewServiceOutcome> {
  const operation = 'prepareServiceOutcome';
  assertWorkOrder(workOrder, operation);
  assertThat(isRecord(input), operation, 'input', 'an object');
  requireChildWriteState(workOrder, 'serviceOutcome');
  assertOwnRows(input.outcomes, workOrder.id, operation, 'outcomes');
  const supersedes = supersedesOf(input.supersedesOutcomeId, operation, 'supersedesOutcomeId');
  requireSupersedable(input.outcomes, supersedes, (o) => o.supersedesOutcomeId);
  return childWrite(workOrder, {
    outcomeCode: input.outcomeCode,
    summary: input.summary ?? null,
    recordedByActorId: input.recordedByActorId,
    recordedAt: input.recordedAt,
    supersedesOutcomeId: supersedes,
  });
}

/**
 * The homeowner's sign-off (OD-W5-09): in `CUSTOMER_REVIEW` only, of this work order's technician
 * completion, at most once (a second is `SERVICE_WRITE_CONFLICT`, as the database's unique key). A person recording it at the homeowner's instruction is named as the
 * recorder and is never the signer.
 */
export function prepareCustomerSignoff(
  workOrder: WorkOrder,
  input: Omit<NewCustomerSignoff, 'technicianCompletionId'> & {
    readonly completion: TechnicianCompletion | undefined;
    readonly existing: CustomerSignoff | undefined;
  },
): ChildWrite<NewCustomerSignoff> {
  const operation = 'prepareCustomerSignoff';
  assertWorkOrder(workOrder, operation);
  assertThat(isRecord(input), operation, 'input', 'an object');
  requireChildWriteState(workOrder, 'customerSignoff');
  const completion = input.completion;
  if (completion === undefined) throw precondition('NO_TECHNICIAN_COMPLETION');
  assertOwnRows([completion], workOrder.id, operation, 'completion');
  if (input.existing !== undefined) {
    assertOwnRows([input.existing], workOrder.id, operation, 'existing');
    throw new AppError(SERVICE_WRITE_CONFLICT);
  }
  assertThat(isUuid(input.signedOffByUserId), operation, 'signedOffByUserId', 'a lowercase uuid');
  const recordedBy = supersedesOf(input.recordedByUserId, operation, 'recordedByUserId');
  if (recordedBy !== null && recordedBy === input.signedOffByUserId) {
    throw precondition('RECORDER_IS_SIGNER');
  }
  return childWrite(workOrder, {
    technicianCompletionId: completion.id,
    signedOffByUserId: input.signedOffByUserId,
    recordedByUserId: recordedBy,
    signedOffAt: input.signedOffAt,
  });
}

/**
 * The metadata row of a work-order evidence object (decision D-10): only while the technician is on
 * site and the work is not complete, attached by the work order's own technician (`uploadedBy`). Size and type limits are OD-SVC-001-01's and FIX-SVC-002's.
 */
export function prepareEvidence(
  workOrder: WorkOrder,
  input: Omit<NewCompletionEvidence, 'workOrderId' | 'uploadedBy'> & {
    readonly actor: ServiceActor;
  },
): NewCompletionEvidence {
  const operation = 'prepareEvidence';
  assertWorkOrder(workOrder, operation);
  assertThat(isRecord(input), operation, 'input', 'an object');
  // decision D-9 (review m2): evidence counts toward completion, so only the work order's own
  // technician attaches it; no decided source lets a person attach work-order evidence
  const technicianId = requireOwnTechnician(workOrder, input.actor, operation);
  requireChildWriteState(workOrder, 'evidence');
  return Object.freeze({
    evidenceKind: input.evidenceKind,
    bucket: input.bucket,
    objectKey: input.objectKey,
    contentType: input.contentType,
    sizeBytes: input.sizeBytes,
    ...(input.id === undefined ? {} : { id: input.id }),
    workOrderId: workOrder.id,
    uploadedBy: technicianId,
  });
}

/**
 * OD-W5-06 option A (FIX-SVC-002 review M3): after the homeowner rejected a scope change, the work
 * order's own technician records the path (RESUME on the last authorised scope, or CANCEL), once per
 * rejected change, while the work order waits in `CUSTOMER_REJECTED`; a person then confirms it
 * (`resumeAfterRejection` / `cancelAfterRejection`). The rejected change is the latest decided one.
 */
export function prepareRejectionPathChoice(
  workOrder: WorkOrder,
  input: {
    readonly actor: ServiceActor;
    readonly choice: RejectionPath;
    readonly chosenAt: Date;
    readonly scope: ScopeHistory;
    readonly existing: RejectionPathChoice | undefined;
  },
): ChildWrite<NewRejectionPathChoice> {
  const operation = 'prepareRejectionPathChoice';
  assertWorkOrder(workOrder, operation);
  assertThat(isRecord(input), operation, 'input', 'an object');
  const technicianId = requireOwnTechnician(workOrder, input.actor, operation);
  requireChildWriteState(workOrder, 'rejectionPathChoice');
  assertThat(isRejectionPath(input.choice), operation, 'choice', 'RESUME or CANCEL');
  assertScopeHistory(input.scope, workOrder.id, operation);
  const rejected = rejectedChange(input.scope);
  if (rejected === undefined) throw precondition('SCOPE_CHANGE_NOT_PENDING');
  if (input.existing !== undefined) {
    assertOwnRows([input.existing], workOrder.id, operation, 'existing');
    throw new AppError(SERVICE_WRITE_CONFLICT);
  }
  return childWrite(workOrder, {
    scopeChangeId: rejected.id,
    choice: input.choice,
    chosenByTechnicianId: technicianId,
    chosenAt: input.chosenAt,
  });
}

/** The latest decided change of the history when it is a rejection, else `undefined`. */
export function rejectedChange(scope: ScopeHistory): ScopeHistory['changes'][number] | undefined {
  let latest: ScopeHistory['changes'][number] | undefined;
  let latestAt = -Infinity;
  for (const c of scope.changes) {
    if (c.decidedAt === null) continue;
    if (c.decidedAt.getTime() > latestAt) {
      latest = c;
      latestAt = c.decidedAt.getTime();
    }
  }
  return latest?.status === 'REJECTED' ? latest : undefined;
}
