import { AppError } from '@fixora/platform-errors';

import type { NewCustomerConcern } from '../aggregates/customer-concerns.js';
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
  ScopeVersion,
  ServiceOutcome,
  TechnicianCompletion,
  TechnicianFinding,
  WorkOrder,
  WorkTask,
} from '../aggregates/model.js';
import {
  SERVICE_INVALID_STATE_TRANSITION,
  SERVICE_PRECONDITION_NOT_MET,
  SERVICE_SCOPE_APPROVAL_REQUIRED,
  SERVICE_SCOPE_VERSION_STALE,
  SERVICE_WRITE_NOT_ALLOWED_IN_STATE,
} from '../errors/service-rule-errors.js';
import { SERVICE_SCOPE_CHANGE_PENDING, SERVICE_WRITE_CONFLICT } from '../errors/service-errors.js';
import { assertThat, isDate, isRecord, isText, isUuid } from '../value-objects/checks.js';
import { type ScopePrice, isScopePrice, wouldBeScopePrice } from '../value-objects/price.js';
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
  pendingScopeChange,
} from './scope.js';
import {
  approveScopeChange,
  confirmScope,
  openCustomerReview,
  rejectScopeChange,
  requestScopeChange,
  startWork,
} from './work-order-operations.js';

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
 * carries the technician's price; since FIX-TECH-021 D-1 (OD-SVC-006-02 option B, founder round
 * 21) every version must (`PRICE_REQUIRED`), so no scope is confirmed or proposed without the price
 * the homeowner approves. The price is immutable with the version: a changed price is a new version.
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
  // FIX-TECH-021 D-1 (OD-SVC-006-02 option B, founder round 21): every version carries a price
  if (input.price === null) throw precondition('PRICE_REQUIRED');
  return childWrite(workOrder, {
    basedOnScopeVersionId: basedOn,
    workDescription: input.workDescription,
    authoredByTechnicianId: technicianId,
    price: input.price,
  });
}

/** What `ConfirmScope` and `StartWork` would accept now, for the work order's own technician (FIX-TECH-008 D-3). */
export interface ScopeCommandOptions {
  /**
   * `ConfirmScope` with no price (the Wave 5 screen) would be accepted now. Always false since
   * FIX-TECH-021 D-1 (every version carries a price); kept because the read still states it (D-4).
   */
  readonly canConfirm: boolean;
  /** FIX-TECH-021 D-4: `ConfirmScope` with a valid price would be accepted now. */
  readonly canConfirmWithPrice: boolean;
  /** `StartWork` would be accepted now. */
  readonly canStart: boolean;
}

/**
 * The id the would-be version takes in `scopeCommandOptions`: never written, never returned. A
 * lowercase uuid because `confirmScope` checks the shape of the id it is given.
 */
const WOULD_BE_VERSION_ID = '00000000-0000-4000-8000-000000000000';

/** The refusals that mean "not now" to `scopeCommandOptions`; anything else is a defect. */
const SCOPE_COMMAND_REFUSALS: readonly string[] = Object.freeze([
  SERVICE_WRITE_NOT_ALLOWED_IN_STATE.code,
  SERVICE_PRECONDITION_NOT_MET.code,
  SERVICE_SCOPE_VERSION_STALE.code,
  SERVICE_INVALID_STATE_TRANSITION.code,
]);

function answers(check: () => void): boolean {
  try {
    check();
    return true;
  } catch (failure) {
    if (failure instanceof AppError && SCOPE_COMMAND_REFUSALS.includes(failure.code)) return false;
    throw failure;
  }
}

/**
 * FIX-TECH-008 D-3: the read states what `ConfirmScope` and `StartWork` accept, by running THEIR
 * OWN pure steps (review lesson 7), so the screen offers exactly what the commands accept and the
 * two cannot drift. `ConfirmScope` runs `prepareScopeVersion` (based on the latest version, as the
 * command computes it, with no price) and then `confirmScope` on the history with that version
 * appended, exactly as the command does inside its transaction; `StartWork` runs `startWork`. A
 * state refusal, a stale base, a missing authorised scope and `PRICE_REQUIRED` (a work order whose
 * scope is priced: the Wave 5 screen sends no price, FIX-SVC-006 D-4) all answer false; any other
 * failure is a defect and propagates. The actor checks (an ACTIVE own row, a live assignment) stay
 * the caller's: the technician read that uses this has already applied the commands' own.
 * FIX-TECH-021 D-4: the same steps run twice, with no price (`canConfirm`, now always false because
 * every version carries a price, D-1) and with a would-be price (`canConfirmWithPrice`, what
 * `confirmScopeV2` accepts now).
 */
export function scopeCommandOptions(
  workOrder: WorkOrder,
  scope: ScopeHistory,
): ScopeCommandOptions {
  const operation = 'scopeCommandOptions';
  assertWorkOrder(workOrder, operation);
  assertScopeHistory(scope, workOrder.id, operation);
  const actor: ServiceActor = { kind: 'TECHNICIAN', technicianId: workOrder.technicianId };
  const confirmWith = (price: ScopePrice | null) =>
    answers(() => {
      const latest = latestScopeVersion(scope.versions);
      const draft = prepareScopeVersion(workOrder, {
        actor,
        basedOnScopeVersionId: latest?.id ?? null,
        workDescription: 'would-be',
        price,
        scope,
      });
      const appended: ScopeVersion = {
        id: WOULD_BE_VERSION_ID,
        workOrderId: workOrder.id,
        versionNumber: (latest?.versionNumber ?? 0) + 1,
        basedOnScopeVersionId: draft.input.basedOnScopeVersionId,
        workDescription: draft.input.workDescription,
        authoredByTechnicianId: draft.input.authoredByTechnicianId,
        createdAt: workOrder.stateChangedAt,
        price: draft.input.price ?? null,
      };
      confirmScope(workOrder, {
        actor,
        scopeVersionId: appended.id,
        scope: { ...scope, versions: [...scope.versions, appended] },
        confirmedAt: workOrder.stateChangedAt,
      });
    });
  const canConfirm = confirmWith(null);
  const canConfirmWithPrice = confirmWith(wouldBeScopePrice());
  const canStart = answers(() => {
    startWork(workOrder, { actor });
  });
  return Object.freeze({ canConfirm, canConfirmWithPrice, canStart });
}

/** What `RequestScopeChange` and `RecordRejectionPathChoice` would accept now (FIX-TECH-009 D-3). */
export interface ScopeChangeOptions {
  /**
   * `RequestScopeChange` with no price (the Wave 5 screen) would be accepted now. Always false since
   * FIX-TECH-021 D-1 (every version carries a price); kept because the read still states it (D-4).
   */
  readonly canRequestChange: boolean;
  /** FIX-TECH-021 D-4: `RequestScopeChange` with a valid price would be accepted now. */
  readonly canRequestChangeWithPrice: boolean;
  /** `RecordRejectionPathChoice` (either path) would be accepted now. */
  readonly canRecordRejectionPath: boolean;
}

/** The refusals that mean "not now" to `scopeChangeOptions`; anything else is a defect. */
const SCOPE_CHANGE_REFUSALS: readonly string[] = Object.freeze([
  ...SCOPE_COMMAND_REFUSALS,
  SERVICE_SCOPE_CHANGE_PENDING.code,
  SERVICE_WRITE_CONFLICT.code,
]);

function changeAnswers(check: () => void): boolean {
  try {
    check();
    return true;
  } catch (failure) {
    if (failure instanceof AppError && SCOPE_CHANGE_REFUSALS.includes(failure.code)) return false;
    throw failure;
  }
}

/**
 * FIX-TECH-009 D-3: the read states what `RequestScopeChange` and `RecordRejectionPathChoice`
 * accept, by running THEIR OWN pure steps (review lesson 7). `RequestScopeChange` runs
 * `prepareScopeVersion` (based on the current authorised version, as the command computes it, with
 * no price) and then `requestScopeChange` on the history with that would-be version appended, exactly
 * as the command does inside its transaction (the would-be version is never written or returned);
 * so a pending change (OD-W5-06: one per work order), a state outside work in progress, and a priced
 * history (`PRICE_REQUIRED`: the Wave 5 screen sends no price, FIX-SVC-006 D-4) all answer false.
 * `RecordRejectionPathChoice` runs `prepareRejectionPathChoice` with the choice already recorded for
 * the latest rejection (`existing`, loaded by the caller as the command loads it): false outside
 * `CUSTOMER_REJECTED`, with no rejection, and once a path is recorded. Any other failure is a defect
 * and propagates. The actor checks stay the caller's, as for `scopeCommandOptions`.
 * FIX-TECH-021 D-4: `RequestScopeChange` runs with no price (`canRequestChange`, now always false,
 * D-1) and with a would-be price (`canRequestChangeWithPrice`, what `requestScopeChangeV2` accepts).
 */
export function scopeChangeOptions(
  workOrder: WorkOrder,
  scope: ScopeHistory,
  existing: RejectionPathChoice | undefined,
): ScopeChangeOptions {
  const operation = 'scopeChangeOptions';
  assertWorkOrder(workOrder, operation);
  assertScopeHistory(scope, workOrder.id, operation);
  const actor: ServiceActor = { kind: 'TECHNICIAN', technicianId: workOrder.technicianId };
  const requestWith = (price: ScopePrice | null) =>
    changeAnswers(() => {
      const draft = prepareScopeVersion(workOrder, {
        actor,
        basedOnScopeVersionId: authorisedScopeVersion(scope)?.id ?? null,
        workDescription: 'would-be',
        price,
        scope,
      });
      const latest = latestScopeVersion(scope.versions);
      const appended: ScopeVersion = {
        id: WOULD_BE_VERSION_ID,
        workOrderId: workOrder.id,
        versionNumber: (latest?.versionNumber ?? 0) + 1,
        basedOnScopeVersionId: draft.input.basedOnScopeVersionId,
        workDescription: draft.input.workDescription,
        authoredByTechnicianId: draft.input.authoredByTechnicianId,
        createdAt: workOrder.stateChangedAt,
        price: draft.input.price ?? null,
      };
      requestScopeChange(workOrder, {
        actor,
        proposedScopeVersionId: appended.id,
        scope: { ...scope, versions: [...scope.versions, appended] },
        requestedAt: workOrder.stateChangedAt,
      });
    });
  const canRequestChange = requestWith(null);
  const canRequestChangeWithPrice = requestWith(wouldBeScopePrice());
  const canRecordRejectionPath = changeAnswers(() => {
    prepareRejectionPathChoice(workOrder, {
      actor,
      choice: 'RESUME',
      chosenAt: workOrder.stateChangedAt,
      scope,
      existing,
    });
  });
  return Object.freeze({ canRequestChange, canRequestChangeWithPrice, canRecordRejectionPath });
}

/** What `ApproveScopeChange` and `RejectScopeChange` would accept now, by their pure steps (FIX-HO-012 D-2). */
export interface ScopeDecisionOptions {
  /** `ApproveScopeChange` at the pending change's own version and proposal would be accepted now. */
  readonly canApprove: boolean;
  /** `RejectScopeChange` at the pending change's own version and proposal would be accepted now. */
  readonly canReject: boolean;
}

/**
 * The person the would-be decision names in `scopeDecisionOptions`: the pure steps only check that
 * a person decides (who may is the caller's actor steps); never written, never returned.
 */
const WOULD_BE_DECIDER_ID = '00000000-0000-4000-8000-000000000001';

/**
 * FIX-HO-012 D-2: the household read states what the two decision commands accept, by running
 * THEIR OWN pure steps (review lesson 7) on the pending change with exactly the values the screen
 * sends back (the change's own `version` and `proposedScopeVersionId`), at `decidedAt` (the read's
 * clock, as the command uses its own): the work order must be in `SCOPE_CHANGE_PENDING`, the change
 * `PENDING`, and the change based on the current authorised version. No pending change answers
 * false for both. Only the state, transition, stale and precondition refusals mean "not now"; any
 * other failure is a defect and propagates. The actor steps (the request's creator, independent of
 * the technician, a live assignment) stay the caller's, as for `scopeCommandOptions`.
 */
export function scopeDecisionOptions(
  workOrder: WorkOrder,
  scope: ScopeHistory,
  decidedAt: Date,
): ScopeDecisionOptions {
  const operation = 'scopeDecisionOptions';
  assertWorkOrder(workOrder, operation);
  assertScopeHistory(scope, workOrder.id, operation);
  const pending = pendingScopeChange(scope);
  if (pending === undefined) return Object.freeze({ canApprove: false, canReject: false });
  const input = {
    actor: { kind: 'PERSON' as const, userId: WOULD_BE_DECIDER_ID },
    expectedChangeVersion: pending.version,
    proposedScopeVersionId: pending.proposedScopeVersionId,
    scope,
    decidedAt,
  };
  const canApprove = answers(() => {
    approveScopeChange(workOrder, pending, input);
  });
  const canReject = answers(() => {
    rejectScopeChange(workOrder, pending, input);
  });
  return Object.freeze({ canApprove, canReject });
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
    equipmentId: input.equipmentId ?? null,
    quantity: input.quantity,
    installedByTechnicianId: technicianId,
    installedAt: input.installedAt,
    supersedesInstalledPartId: supersedes,
  });
}

/** What `RecordInstalledPart` would accept now, for the work order's own technician (FIX-TECH-011 D-3). */
export interface InstalledPartWriteOptions {
  /** `prepareInstalledPart` accepts a part with no task now. */
  readonly canRecord: boolean;
  /** The parts `prepareInstalledPart` would accept as `supersedesInstalledPartId`; empty when `canRecord` is false. */
  readonly correctableIds: readonly string[];
}

/** True when `check` passes, false only on exactly the precondition `name`; anything else propagates. */
function acceptsUnless(check: () => void, name: string): boolean {
  try {
    check();
    return true;
  } catch (failure) {
    if (
      failure instanceof AppError &&
      failure.code === SERVICE_PRECONDITION_NOT_MET.code &&
      failure.details?.precondition === name
    ) {
      return false;
    }
    throw failure;
  }
}

/**
 * FIX-TECH-011 D-3: the parts read states what `RecordInstalledPart` accepts, by running
 * `prepareInstalledPart` ITSELF (review lesson 7) on a would-be part with no task (the technician
 * screen names none; a task is optional, FIX-SVC-002 D-10), once as a first record and once per part
 * as the part it would correct. Only the state refusal (`SERVICE_WRITE_NOT_ALLOWED_IN_STATE`) answers
 * "no part now", and only `ROW_ALREADY_SUPERSEDED` answers "this part cannot be corrected"; any other
 * failure is a defect and propagates. The would-be part is never written or returned. The actor checks
 * stay the caller's: the technician read that uses this has already applied the command's own.
 */
export function installedPartWriteOptions(
  workOrder: WorkOrder,
  parts: readonly InstalledPart[],
  tasks: readonly WorkTask[],
  scope: ScopeHistory,
): InstalledPartWriteOptions {
  const operation = 'installedPartWriteOptions';
  assertWorkOrder(workOrder, operation);
  assertOwnRows(parts, workOrder.id, operation, 'parts');
  const actor: ServiceActor = { kind: 'TECHNICIAN', technicianId: workOrder.technicianId };
  const attempt = (supersedes: string | null): void => {
    prepareInstalledPart(workOrder, {
      actor,
      description: 'would-be',
      quantity: 1,
      installedAt: workOrder.stateChangedAt,
      workTaskId: null,
      manufacturer: null,
      modelNumber: null,
      serialNumber: null,
      supersedesInstalledPartId: supersedes,
      parts,
      tasks,
      scope,
    });
  };
  const canRecord = accepts(() => {
    attempt(null);
  }, SERVICE_WRITE_NOT_ALLOWED_IN_STATE.code);
  const correctableIds = canRecord
    ? parts
        .filter((p) =>
          acceptsUnless(() => {
            attempt(p.id);
          }, 'ROW_ALREADY_SUPERSEDED'),
        )
        .map((p) => p.id)
    : [];
  return Object.freeze({ canRecord, correctableIds: Object.freeze(correctableIds) });
}

/** What `RecordWorkTask` accepts now (FIX-TECH-022 D-3). */
export interface WorkTaskWriteOptions {
  /** True only while the command would accept a task for a valid body at the read's version. */
  readonly canRecord: boolean;
  /** The scope version a task is recorded under now; null exactly when `canRecord` is false. */
  readonly scopeVersionId: string | null;
}

/**
 * FIX-TECH-022 D-3: the read states what `RecordWorkTask` enforces by running `prepareWorkTask`
 * itself on a would-be task under the current authorised scope version (lesson 7), so the screen
 * offers exactly what the command accepts. Only the state refusal (`SERVICE_WRITE_NOT_ALLOWED_IN_STATE`)
 * and the missing approval (`SERVICE_SCOPE_APPROVAL_REQUIRED`) answer "no task now"; any other
 * failure is a defect and propagates. The would-be task is never written or returned. The actor
 * checks stay the caller's: the technician read that uses this has already applied the command's own.
 */
export function workTaskWriteOptions(
  workOrder: WorkOrder,
  scope: ScopeHistory,
): WorkTaskWriteOptions {
  const operation = 'workTaskWriteOptions';
  assertWorkOrder(workOrder, operation);
  assertScopeHistory(scope, workOrder.id, operation);
  const closed: WorkTaskWriteOptions = Object.freeze({ canRecord: false, scopeVersionId: null });
  const version = authorisedScopeVersion(scope);
  const actor: ServiceActor = { kind: 'TECHNICIAN', technicianId: workOrder.technicianId };
  const attempt = (): void => {
    prepareWorkTask(workOrder, {
      actor,
      // with no authorised version the command answers SERVICE_SCOPE_APPROVAL_REQUIRED for any id
      // (after the state rule), so the nil id stands in only to reach that same answer
      scopeVersionId: version?.id ?? NIL_UUID,
      description: 'would-be',
      completedAt: workOrder.stateChangedAt,
      scope,
    });
  };
  try {
    attempt();
  } catch (failure) {
    if (
      failure instanceof AppError &&
      (failure.code === SERVICE_WRITE_NOT_ALLOWED_IN_STATE.code ||
        failure.code === SERVICE_SCOPE_APPROVAL_REQUIRED.code)
    ) {
      return closed;
    }
    throw failure;
  }
  // reached only when the command accepted the authorised version's id, so it exists
  return version === undefined
    ? closed
    : Object.freeze({ canRecord: true, scopeVersionId: version.id });
}

const NIL_UUID = '00000000-0000-0000-0000-000000000000';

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
 * FIX-HO-014 Part 3 (G-HO-014-1 option A; OD-W7-07 option A): the homeowner's statement of a problem
 * with completed work, written only while the work order waits for a person after completion
 * (`COMPLETED` or `CUSTOMER_REVIEW`, the `customerConcern` row of `CHILD_WRITE_STATES`); the work
 * order's state is not changed. The statement is the homeowner's own text, 1 to 4000 characters with
 * no control character (the caller has already refused anything else as `SERVICE_REQUEST_INVALID`).
 * Who may record it (the request's creator, independent of the technician) is the command's.
 */
export function prepareCustomerConcern(
  workOrder: WorkOrder,
  input: {
    readonly reportedByUserId: string;
    readonly statement: string;
    readonly reportedAt: Date;
  },
): ChildWrite<NewCustomerConcern> {
  const operation = 'prepareCustomerConcern';
  assertWorkOrder(workOrder, operation);
  assertThat(isRecord(input), operation, 'input', 'an object');
  requireChildWriteState(workOrder, 'customerConcern');
  assertThat(isUuid(input.reportedByUserId), operation, 'reportedByUserId', 'a lowercase uuid');
  assertThat(isText(input.statement), operation, 'statement', 'text of 1 to 4000');
  assertThat(isDate(input.reportedAt), operation, 'reportedAt', 'a valid Date');
  // the state rule above admits exactly the two states the table's CHECK holds
  const state = workOrder.state === 'COMPLETED' ? 'COMPLETED' : 'CUSTOMER_REVIEW';
  return childWrite(workOrder, {
    reportedByUserId: input.reportedByUserId,
    statement: input.statement,
    workOrderVersion: workOrder.version,
    workOrderState: state,
    reportedAt: input.reportedAt,
  });
}

/**
 * FIX-HO-014 hand-off H-8: whether `RecordCustomerConcern` would be accepted now for this work order,
 * by THE SAME state rule `prepareCustomerConcern` runs (`requireChildWriteState(..., 'customerConcern')`,
 * review lesson 7), so the page offers "report a problem" exactly where the command accepts it. Only
 * the state is stated here; the actor steps (the request's creator, independent of the technician),
 * the version, the text bound and the route's recent sign-in stay the caller's and the command's.
 */
export function customerConcernOptions(workOrder: WorkOrder): { readonly canReport: boolean } {
  assertWorkOrder(workOrder, 'customerConcernOptions');
  const canReport = accepts(() => {
    requireChildWriteState(workOrder, 'customerConcern');
  }, SERVICE_WRITE_NOT_ALLOWED_IN_STATE.code);
  return Object.freeze({ canReport });
}

/** The refusals that mean "not now" to `customerSignoffOptions`; anything else is a defect. */
const SIGNOFF_REFUSALS: readonly string[] = Object.freeze([
  SERVICE_WRITE_NOT_ALLOWED_IN_STATE.code,
  SERVICE_PRECONDITION_NOT_MET.code,
  SERVICE_INVALID_STATE_TRANSITION.code,
  SERVICE_WRITE_CONFLICT.code,
]);

/**
 * FIX-HO-014 Part 2: whether the homeowner's own sign-off would be accepted now, by running THE
 * COMMAND'S OWN pure steps (review lesson 7) for the signer: `COMPLETED -> CUSTOMER_REVIEW` unless
 * the review is already open, then `prepareCustomerSignoff` with no recorder (the homeowner signs
 * for themselves). No technician completion, an existing sign-off or any other state answers false;
 * any other failure is a defect and propagates. The actor steps (the request's creator, independent
 * of the technician), the statement and the route's recent sign-in stay the caller's.
 */
export function customerSignoffOptions(
  workOrder: WorkOrder,
  input: {
    readonly completion: TechnicianCompletion | undefined;
    readonly existing: CustomerSignoff | undefined;
    readonly signerUserId: string;
    readonly at: Date;
  },
): { readonly canSignOff: boolean } {
  const operation = 'customerSignoffOptions';
  assertWorkOrder(workOrder, operation);
  try {
    const reviewed: WorkOrder =
      workOrder.state === 'CUSTOMER_REVIEW'
        ? workOrder
        : {
            ...workOrder,
            state: openCustomerReview(workOrder, { completion: input.completion }).change.state,
          };
    prepareCustomerSignoff(reviewed, {
      completion: input.completion,
      existing: input.existing,
      signedOffByUserId: input.signerUserId,
      recordedByUserId: null,
      signedOffAt: input.at,
    });
    return Object.freeze({ canSignOff: true });
  } catch (failure) {
    if (failure instanceof AppError && SIGNOFF_REFUSALS.includes(failure.code)) {
      return Object.freeze({ canSignOff: false });
    }
    throw failure;
  }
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

/** What the two evidence steps would accept now, for the work order's own technician (FIX-TECH-010 D-3). */
export interface EvidenceWriteOptions {
  /**
   * `prepareEvidence` accepts a photo now: `RequestCompletionEvidenceUpload` would issue a slot (for
   * a body within the configured limits) and `AttachCompletionEvidence` would attach a pending one,
   * since both run the same state rule.
   */
  readonly canAdd: boolean;
}

/**
 * FIX-TECH-010 D-3: the evidence read states what the evidence commands accept, by running
 * `prepareEvidence` ITSELF (review lesson 7) on a would-be photo of the work order's own technician.
 * Only the state refusal (`SERVICE_WRITE_NOT_ALLOWED_IN_STATE`) answers "not now"; any other failure
 * is a defect and propagates. The would-be photo is never written or returned. The actor checks
 * stay the caller's (the technician read that uses this has already applied the command's own), and
 * the configured limits are stated beside this answer, never folded into it.
 */
export function evidenceWriteOptions(workOrder: WorkOrder): EvidenceWriteOptions {
  const operation = 'evidenceWriteOptions';
  assertWorkOrder(workOrder, operation);
  const canAdd = accepts(() => {
    prepareEvidence(workOrder, {
      actor: { kind: 'TECHNICIAN', technicianId: workOrder.technicianId },
      evidenceKind: 'BEFORE',
      bucket: 'would-be',
      objectKey: 'would-be',
      contentType: 'image/jpeg',
      sizeBytes: 1,
    });
  }, SERVICE_WRITE_NOT_ALLOWED_IN_STATE.code);
  return Object.freeze({ canAdd });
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

/**
 * G-TECH-009-1 (OD-W5-06 option A): the recorded path that waits for a person's confirmation, the
 * per-work-order facts `ConfirmRejectionPath` checks before it moves anything: the work order is
 * `CUSTOMER_REJECTED`, the choice belongs to the latest decided change of its history and that change
 * is a rejection, and nobody confirmed the choice yet. Anything else answers `undefined`. Who may
 * confirm (independence) and whether a `RESUME` still has a live assignment are the command's own
 * checks on the actor and the ports. The confirm command and the staff list both call this rule.
 */
export function rejectionPathAwaitingConfirmation(
  workOrder: WorkOrder,
  scope: Pick<ScopeHistory, 'changes'>,
  choice: RejectionPathChoice | undefined,
): RejectionPathChoice | undefined {
  if (workOrder.state !== 'CUSTOMER_REJECTED' || choice === undefined) return undefined;
  const rejected = rejectedChange(scope);
  if (rejected?.workOrderId !== workOrder.id) return undefined;
  if (choice.scopeChangeId !== rejected.id || choice.workOrderId !== workOrder.id) return undefined;
  return choice.confirmedAt === null ? choice : undefined;
}

/** The latest decided change of the history when it is a rejection, else `undefined`. */
export function rejectedChange(
  scope: Pick<ScopeHistory, 'changes'>,
): ScopeHistory['changes'][number] | undefined {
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
