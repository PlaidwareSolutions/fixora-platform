import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import { type OpsCaseCommandData, toCaseSummary } from '../../domain/aggregates/dto.js';
import type { OpsCase } from '../../domain/aggregates/model.js';
import type { CaseKindEntry } from '../../domain/value-objects/catalogue.js';
import {
  OPERATIONS_CASE_DUPLICATE,
  OPERATIONS_ESCALATION_REASON_UNKNOWN,
} from '../../domain/errors/operations-application-errors.js';
import {
  OPERATIONS_CASE_ALREADY_ASSIGNED,
  OPERATIONS_CASE_NOT_FOUND,
} from '../../domain/errors/operations-errors.js';
import {
  type CaseFacts,
  assignOrReassignCase,
  closeCase,
  escalateCase,
  noteCase,
  resolveCase,
} from '../../domain/state-machines/case-machine.js';
import { caseSubjectReference } from '../../domain/state-machines/invariants.js';
import { isCode, isNoteText, isUuid, isVersionNumber } from '../../domain/value-objects/checks.js';
import type { OpsCaseState } from '../../domain/value-objects/vocabulary.js';
import {
  caseAssignedEvent,
  caseClosedEvent,
  caseCreatedEvent,
  caseEscalatedEvent,
  caseResolvedEvent,
  publish,
} from './case-events.js';
import {
  type CommandResult,
  type OperationsActor,
  type OperationsRuntime,
  type UserActor,
  auditCase,
  observed,
  requestInvalid,
  requireExpectedVersion,
  userActor,
} from './runtime.js';

/**
 * The case commands of FIX-OPS-002 Part 1 (specification section 7; plan D-4, D-5, D-8, D-11, D-13,
 * D-14). Each follows the section 7 order: the route authenticated and authorised the actor's own key
 * before the transaction opened; the command reads its input, loads the case, compares the expected
 * version, applies the case move of the FIX-OPS-003 machine (`case-machine.ts`) and the command's invariants, then writes under
 * the version it read (every child write compares and bumps the case version) and audits in the same
 * transaction. A refusal writes nothing. Since FIX-OPS-004 (plan D-8) every command but
 * AddInternalNote appends its case event through the outbox in the same transaction, after its audit
 * row.
 */

export type CaseCommandResult = CommandResult<OpsCaseCommandData>;

interface CaseTarget {
  readonly actor: unknown;
  readonly caseId: unknown;
  /** The case's `version` the caller read (FIX-API-004). */
  readonly expectedVersion: unknown;
}

/** Reads the case of a versioned command: not found, then a stale version, before any rule. */
async function loadForCommand(
  runtime: OperationsRuntime,
  tx: Transaction,
  caseId: string,
  expectedVersion: number,
): Promise<OpsCase> {
  const found = await runtime.cases.loadCase(tx, caseId);
  if (found === undefined) throw new AppError(OPERATIONS_CASE_NOT_FOUND);
  requireExpectedVersion(found.version, expectedVersion);
  return found;
}

function readTarget(
  input: CaseTarget,
  operation: string,
  extra: readonly string[] = [],
): { actor: UserActor; caseId: string; expectedVersion: number } {
  const actor = userActor(input.actor, operation);
  const invalid = [...extra];
  if (!isUuid(input.caseId)) invalid.push('case_id');
  if (!isVersionNumber(input.expectedVersion)) invalid.push('expected_version');
  if (invalid.length > 0) throw requestInvalid(invalid);
  return {
    actor,
    caseId: input.caseId as string,
    expectedVersion: input.expectedVersion as number,
  };
}

const stateVersion = (c: OpsCase): { state: OpsCaseState; version: number } => ({
  state: c.state,
  version: c.version,
});

async function reload(runtime: OperationsRuntime, tx: Transaction, id: string): Promise<OpsCase> {
  const saved = await runtime.cases.loadCase(tx, id);
  if (saved === undefined) throw new Error('an Operations command cannot read the case it wrote');
  return saved;
}

/** Moves the case to `next` at `version` when it differs; answers the case as saved. */
async function moveTo(
  runtime: OperationsRuntime,
  tx: Transaction,
  current: OpsCase,
  version: number,
  next: OpsCaseState,
): Promise<OpsCase> {
  if (next === current.state) return reload(runtime, tx, current.id);
  return runtime.cases.saveCase(tx, {
    id: current.id,
    version,
    state: next,
    opsQueueId: current.opsQueueId,
  });
}

// CreateOpsCase -----------------------------------------------------------------------------------

export interface CreateOpsCaseInput {
  readonly actor: unknown;
  /** The new case's id: minted once per handler run by the route (D-10). */
  readonly caseId: unknown;
  readonly caseKind: unknown;
  readonly subjectType: unknown;
  readonly subjectId: unknown;
}

/**
 * Opens a case of `entry`'s kind about the subject, in the kind's queue (QueueRouting, plan D-11:
 * a queue, never a person) and audits it. The caller holds the subject lock, has found no working
 * case (D-5, D-7) and appends `OPS_CASE_CREATED` (`publishCaseCreated`) once the case is as it will
 * commit (D-16). Shared by CreateOpsCase and the case intake.
 */
export async function openCase(
  runtime: OperationsRuntime,
  tx: Transaction,
  input: {
    readonly actor: OperationsActor;
    readonly id: string;
    readonly entry: CaseKindEntry;
    readonly subjectType: string;
    readonly subjectId: string;
  },
): Promise<OpsCase> {
  const queue = await runtime.queues.findQueueByKey(tx, input.entry.queueKey);
  if (queue === undefined) {
    throw new Error('an Operations case kind has no queue: the queue migration is not applied');
  }
  const created = await runtime.cases.createCase(tx, {
    id: input.id,
    caseKind: input.entry.kind,
    subjectType: input.subjectType,
    subjectId: input.subjectId,
    opsQueueId: queue.id,
    openedAt: runtime.clock(),
  });
  await auditCase(runtime, tx, {
    actor: input.actor,
    action: 'operations.case.created',
    caseId: created.id,
    before: null,
    after: {
      ...stateVersion(created),
      case_kind: created.caseKind,
      ops_queue_id: queue.id,
    },
  });
  return created;
}

/** Appends `OPS_CASE_CREATED` for the case as it will commit (D-16: its version included). */
export async function publishCaseCreated(
  runtime: OperationsRuntime,
  tx: Transaction,
  created: OpsCase,
  actor: OperationsActor,
): Promise<void> {
  await publish(runtime, tx, caseCreatedEvent(created, actor));
}

export function createOpsCaseCommand(
  runtime: OperationsRuntime,
  tx: Transaction,
  input: CreateOpsCaseInput,
): Promise<CaseCommandResult> {
  const name = 'CreateOpsCase';
  const actor = userActor(input.actor, name);
  const id = isUuid(input.caseId) ? input.caseId : undefined;
  return observed(runtime, name, { type: 'OpsCase', id }, async () => {
    const invalid: string[] = [];
    if (id === undefined) invalid.push('case_id');
    if (!isCode(input.caseKind)) invalid.push('case_kind');
    if (!isCode(input.subjectType)) invalid.push('subject_type');
    if (!isUuid(input.subjectId)) invalid.push('subject_id');
    if (invalid.length > 0 || id === undefined) throw requestInvalid(invalid);
    // invariant 1 (FIX-OPS-003 D-11): the subject is one of the kind's record kinds, by reference
    const { entry, subjectType, subjectId } = caseSubjectReference(
      input.caseKind as string,
      input.subjectType as string,
      input.subjectId as string,
    );
    // D-5 (OD-W8-14 A; FIX-OPS-004 D-5, D-7): one working case per subject and kind, under a lock;
    // once that case is RESOLVED or CLOSED a new one may open
    await runtime.cases.lockCaseSubject(tx, entry.kind, subjectType, subjectId);
    const working = await runtime.cases.findWorkingCase(tx, entry.kind, subjectType, subjectId);
    if (working !== undefined) {
      throw new AppError(OPERATIONS_CASE_DUPLICATE, { details: { case_id: working.id } });
    }
    const created = await openCase(runtime, tx, { actor, id, entry, subjectType, subjectId });
    await publishCaseCreated(runtime, tx, created, actor);
    return Object.freeze({
      outcome: 'created' as const,
      aggregateId: created.id,
      data: Object.freeze({ case: toCaseSummary(created) }),
    });
  });
}

// AssignOpsCase -----------------------------------------------------------------------------------

export interface AssignOpsCaseInput extends CaseTarget {
  /** The new assignment's id: minted once per handler run by the route. */
  readonly assignmentId: unknown;
  /** The person the case is assigned to; the actor themself for a take (OD-W8-15 A). */
  readonly assigneeUserId: unknown;
}

/**
 * Assigns or reassigns the case (D-8, D-14). The assignee gains nothing from it (invariant 5): every
 * later command authorises its own caller's key. A reassignment to the current assignee is refused.
 */
export function assignOpsCaseCommand(
  runtime: OperationsRuntime,
  tx: Transaction,
  input: AssignOpsCaseInput,
): Promise<CaseCommandResult> {
  const name = 'AssignOpsCase';
  return observed(
    runtime,
    name,
    { type: 'OpsCase', id: isUuid(input.caseId) ? input.caseId : undefined },
    async () => {
      const extra: string[] = [];
      if (!isUuid(input.assigneeUserId)) extra.push('assignee_user_id');
      if (!isUuid(input.assignmentId)) extra.push('assignment_id');
      const { actor, caseId, expectedVersion } = readTarget(input, name, extra);
      const assigneeUserId = input.assigneeUserId as string;
      const found = await loadForCommand(runtime, tx, caseId, expectedVersion);
      const next = assignOrReassignCase(found.state);
      const current = await runtime.cases.currentAssignment(tx, caseId);
      if (current?.assigneeUserId === assigneeUserId) {
        throw new AppError(OPERATIONS_CASE_ALREADY_ASSIGNED);
      }
      const now = runtime.clock();
      const started = {
        id: input.assignmentId as string,
        assigneeUserId,
        assignedByUserId: actor.userId,
        assignedAt: now,
      };
      const { caseVersion, assignment } =
        current === undefined
          ? await runtime.cases
              .startAssignment(tx, caseId, expectedVersion, started)
              .then((w) => ({ caseVersion: w.caseVersion, assignment: w.record }))
          : await runtime.cases
              .reassign(tx, caseId, expectedVersion, {
                end: { assignmentId: current.id, endedAt: now },
                next: started,
              })
              .then((w) => ({ caseVersion: w.caseVersion, assignment: w.started }));
      const saved = await moveTo(runtime, tx, found, caseVersion, next);
      await auditCase(runtime, tx, {
        actor,
        action: 'operations.case.assigned',
        caseId,
        before: { ...stateVersion(found), assignment_id: current?.id ?? null },
        after: {
          ...stateVersion(saved),
          assignment_id: assignment.id,
          taken: assigneeUserId === actor.userId,
        },
      });
      await publish(
        runtime,
        tx,
        caseAssignedEvent(saved, actor, now, {
          assignmentId: assignment.id,
          assigneeUserId,
          previousAssignmentId: current?.id ?? null,
        }),
      );
      return Object.freeze({
        outcome: 'changed' as const,
        aggregateId: caseId,
        data: Object.freeze({ case: toCaseSummary(saved), assignment_id: assignment.id }),
      });
    },
  );
}

// EscalateOpsCase ---------------------------------------------------------------------------------

export interface EscalateOpsCaseInput extends CaseTarget {
  readonly escalationId: unknown;
  /** A code of the composition's closed list (OD-OPS-002-01: empty on main). */
  readonly reasonCode: unknown;
}

export function escalateOpsCaseCommand(
  runtime: OperationsRuntime,
  tx: Transaction,
  input: EscalateOpsCaseInput,
): Promise<CaseCommandResult> {
  const name = 'EscalateOpsCase';
  return observed(
    runtime,
    name,
    { type: 'OpsCase', id: isUuid(input.caseId) ? input.caseId : undefined },
    async () => {
      const extra: string[] = [];
      if (!isCode(input.reasonCode)) extra.push('reason_code');
      if (!isUuid(input.escalationId)) extra.push('escalation_id');
      const { actor, caseId, expectedVersion } = readTarget(input, name, extra);
      const reasonCode = input.reasonCode as string;
      const found = await loadForCommand(runtime, tx, caseId, expectedVersion);
      const next = escalateCase(found.state);
      // D-13: the reason must be one of the owner's list; none exists yet, so this refuses all
      if (!runtime.escalationReasons.includes(reasonCode)) {
        throw new AppError(OPERATIONS_ESCALATION_REASON_UNKNOWN);
      }
      const escalatedAt = runtime.clock();
      const written = await runtime.cases.recordEscalation(tx, caseId, expectedVersion, {
        id: input.escalationId as string,
        escalatedByUserId: actor.userId,
        reasonCode,
        escalatedAt,
      });
      const saved = await moveTo(runtime, tx, found, written.caseVersion, next);
      await auditCase(runtime, tx, {
        actor,
        action: 'operations.case.escalated',
        caseId,
        before: stateVersion(found),
        after: {
          ...stateVersion(saved),
          escalation_id: written.record.id,
          reason_code: reasonCode,
        },
      });
      await publish(
        runtime,
        tx,
        caseEscalatedEvent(saved, actor, escalatedAt, {
          escalationId: written.record.id,
          reasonCode,
        }),
      );
      return Object.freeze({
        outcome: 'changed' as const,
        aggregateId: caseId,
        data: Object.freeze({ case: toCaseSummary(saved), escalation_id: written.record.id }),
      });
    },
  );
}

// AddInternalNote ---------------------------------------------------------------------------------

export interface AddInternalNoteInput extends CaseTarget {
  readonly noteId: unknown;
  /** RESTRICTED free text (OD-W8-07 A): never logged, audited or put in an error. */
  readonly bodyText: unknown;
}

export function addInternalNoteCommand(
  runtime: OperationsRuntime,
  tx: Transaction,
  input: AddInternalNoteInput,
): Promise<CaseCommandResult> {
  const name = 'AddInternalNote';
  return observed(
    runtime,
    name,
    { type: 'OpsCase', id: isUuid(input.caseId) ? input.caseId : undefined },
    async () => {
      const extra: string[] = [];
      if (!isNoteText(input.bodyText)) extra.push('body_text');
      if (!isUuid(input.noteId)) extra.push('note_id');
      const { actor, caseId, expectedVersion } = readTarget(input, name, extra);
      const found = await loadForCommand(runtime, tx, caseId, expectedVersion);
      noteCase(found.state);
      const written = await runtime.cases.addNote(tx, caseId, expectedVersion, {
        id: input.noteId as string,
        authorUserId: actor.userId,
        bodyText: input.bodyText as string,
        writtenAt: runtime.clock(),
      });
      const saved = await reload(runtime, tx, caseId);
      // D-11 (FIX-OPS-001 D-7): the note by id only, never its text
      await auditCase(runtime, tx, {
        actor,
        action: 'operations.case.note-added',
        caseId,
        before: stateVersion(found),
        after: { ...stateVersion(saved), note_id: written.record.id },
      });
      return Object.freeze({
        outcome: 'changed' as const,
        aggregateId: caseId,
        data: Object.freeze({ case: toCaseSummary(saved), note_id: written.record.id }),
      });
    },
  );
}

// ResolveOpsCase and CloseOpsCase -----------------------------------------------------------------

function stateCommand(
  name: 'ResolveOpsCase' | 'CloseOpsCase',
  action: string,
  move: (state: OpsCaseState, facts: CaseFacts) => OpsCaseState,
  event: (c: OpsCase, actor: OperationsActor, at: Date) => ReturnType<typeof caseResolvedEvent>,
) {
  return (
    runtime: OperationsRuntime,
    tx: Transaction,
    input: CaseTarget,
  ): Promise<CaseCommandResult> =>
    observed(
      runtime,
      name,
      { type: 'OpsCase', id: isUuid(input.caseId) ? input.caseId : undefined },
      async () => {
        const { actor, caseId, expectedVersion } = readTarget(input, name);
        const found = await loadForCommand(runtime, tx, caseId, expectedVersion);
        // FIX-OPS-003 D-4: the work moves need the case taken (a current assignment)
        const taken = (await runtime.cases.currentAssignment(tx, caseId)) !== undefined;
        const next = move(found.state, { taken });
        const saved = await moveTo(runtime, tx, found, expectedVersion, next);
        await auditCase(runtime, tx, {
          actor,
          action,
          caseId,
          before: stateVersion(found),
          after: stateVersion(saved),
        });
        await publish(runtime, tx, event(saved, actor, runtime.clock()));
        return Object.freeze({
          outcome: 'changed' as const,
          aggregateId: caseId,
          data: Object.freeze({ case: toCaseSummary(saved) }),
        });
      },
    );
}

export type ResolveOpsCaseInput = CaseTarget;
export type CloseOpsCaseInput = CaseTarget;

export const resolveOpsCaseCommand = stateCommand(
  'ResolveOpsCase',
  'operations.case.resolved',
  resolveCase,
  caseResolvedEvent,
);
export const closeOpsCaseCommand = stateCommand(
  'CloseOpsCase',
  'operations.case.closed',
  closeCase,
  caseClosedEvent,
);
