import { AFTER_OUTSIDE, type Database, type Transaction } from '@fixora/platform-database';
import { AppError, isAppError } from '@fixora/platform-errors';

import {
  type ManualActionView,
  type OpsCaseSummary,
  toCaseSummary,
  toManualActionView,
} from '../../domain/aggregates/dto.js';
import type { ManualAction, OpsCase } from '../../domain/aggregates/model.js';
import {
  OPERATIONS_CASE_NOT_FOUND,
  OPERATIONS_MANUAL_ACTION_NOT_FOUND,
} from '../../domain/errors/operations-errors.js';
import {
  type ManualActionStep,
  authorizeAction,
  executionAnswerStep,
  proposeAction,
  recordFailed,
  recordRejected,
  recordSucceeded,
  startExecution,
} from '../../domain/state-machines/manual-action-machine.js';
import { checkRecordedInput } from '../../domain/state-machines/invariants.js';
import { isCode, isUuid, isVersionNumber } from '../../domain/value-objects/checks.js';
import { operationsLogContext } from '../../domain/value-objects/log-context.js';
import type { ManualActionCall } from '../ports/manual-action-ports.js';
import { manualActionFinishedEvent, manualActionProposedEvent } from './manual-action-events.js';
import {
  type CommandResult,
  type OperationsRuntime,
  type UserActor,
  observed,
  requestInvalid,
  requireExpectedVersion,
  userActor,
} from './runtime.js';

/**
 * The manual-action commands of FIX-OPS-002 Part 2 (specification section 7; plan D-19 to D-28;
 * OD-W8-17 A; the FIX-OPS-003 machine and separation-of-duties check). `ProposeManualAction`,
 * `AuthorizeManualAction` and `ExecuteManualAction` run in the route's transaction in the section 7
 * order: the route authenticated and authorised the actor's own key before the transaction opened;
 * the command reads its input, loads the aggregate, compares the expected version, applies the
 * machine (which holds the kind, target, reason, case and duty rules), writes under the version it
 * read and audits in the same transaction. A refusal writes nothing.
 *
 * `ExecuteManualAction` only CLAIMS: it saves `AUTHORIZED -> EXECUTING` with a fresh
 * `execution_operation_id` and answers the one owning-domain call to make. The route makes that call
 * after the claim committed (`completeManualActionExecution`, outside any Operations transaction), so
 * two executions can never both call the port (the second meets `EXECUTING` or a stale version) and
 * an unanswered call leaves the action `EXECUTING` (section 17; FIX-OPS-003 D-9).
 */

export interface ManualActionCommandData {
  readonly manual_action: ManualActionView;
  /** The case the action serves, after the command (the proposal bumps its version, D-20). */
  readonly case: OpsCaseSummary;
}

export type ManualActionCommandResult = CommandResult<ManualActionCommandData>;

/** The claim's answer: the data the route returns, and the call it makes after the commit. */
export interface ExecuteManualActionResult extends ManualActionCommandResult {
  readonly call: ManualActionCall;
}

type AuditValue = string | number | boolean | null;

async function auditAction(
  runtime: OperationsRuntime,
  tx: Transaction,
  input: {
    readonly actor: UserActor;
    readonly action: string;
    readonly actionId: string;
    readonly before: Readonly<Record<string, AuditValue>> | null;
    readonly after: Readonly<Record<string, AuditValue>>;
  },
): Promise<void> {
  await runtime.audit(tx, {
    actor: { type: 'user', id: input.actor.userId },
    action: input.action,
    resource: { type: 'manual_action', id: input.actionId },
    ...(input.before === null ? {} : { before: { ...input.before } }),
    after: { ...input.after },
  });
}

async function loadCase(runtime: OperationsRuntime, tx: Transaction, id: string): Promise<OpsCase> {
  const found = await runtime.cases.loadCase(tx, id);
  if (found === undefined) throw new AppError(OPERATIONS_CASE_NOT_FOUND);
  return found;
}

/** The case an action serves; every action proposed through Part 2 serves one (D-20). */
async function caseOfAction(
  runtime: OperationsRuntime,
  tx: Transaction,
  action: ManualAction,
): Promise<OpsCase> {
  if (action.opsCaseId === null) {
    throw new Error('a manual action without a case cannot be authorized or executed (D-20)');
  }
  const found = await runtime.cases.loadCase(tx, action.opsCaseId);
  if (found === undefined) throw new Error('a manual action names a case that cannot be read');
  return found;
}

function readActionTarget(
  input: { readonly actor: unknown; readonly actionId: unknown; readonly expectedVersion: unknown },
  operation: string,
  extra: readonly string[] = [],
): { actor: UserActor; actionId: string; expectedVersion: number } {
  const actor = userActor(input.actor, operation);
  const invalid = [...extra];
  if (!isUuid(input.actionId)) invalid.push('manual_action_id');
  if (!isVersionNumber(input.expectedVersion)) invalid.push('expected_version');
  if (invalid.length > 0) throw requestInvalid(invalid);
  return {
    actor,
    actionId: input.actionId as string,
    expectedVersion: input.expectedVersion as number,
  };
}

async function loadActionForCommand(
  runtime: OperationsRuntime,
  tx: Transaction,
  id: string,
  expectedVersion: number,
): Promise<ManualAction> {
  const found = await runtime.actions.loadAction(tx, id);
  if (found === undefined) throw new AppError(OPERATIONS_MANUAL_ACTION_NOT_FOUND);
  requireExpectedVersion(found.version, expectedVersion);
  return found;
}

const stateVersion = (a: { state: string; version: number }) => ({
  state: a.state,
  version: a.version,
});

// ProposeManualAction ------------------------------------------------------------------------------

export interface ProposeManualActionInput {
  readonly actor: unknown;
  readonly caseId: unknown;
  /** The case's `version` the caller read (FIX-API-004; D-20: the proposal claims it). */
  readonly expectedVersion: unknown;
  /** The new action's id: minted once per handler run by the route. */
  readonly actionId: unknown;
  readonly actionKind: unknown;
  readonly targetType: unknown;
  readonly targetId: unknown;
  readonly reasonCode: unknown;
  /** FIX-OPS-006 D-2: the kind's input as the body sent it; absent is none. */
  readonly recordedInput?: unknown;
}

/**
 * Records the intent on a working case: one declared kind with a composed port, its record type, a
 * reason (invariant 3). D-20 (the FIX-OPS-001 hand-off, FIX-OPS-003 D-14): the proposal compares
 * and bumps the case's version in the same transaction, so it never lands on a case that moved.
 */
export function proposeManualActionCommand(
  runtime: OperationsRuntime,
  tx: Transaction,
  input: ProposeManualActionInput,
): Promise<ManualActionCommandResult> {
  const name = 'ProposeManualAction';
  const actor = userActor(input.actor, name);
  const actionId = isUuid(input.actionId) ? input.actionId : undefined;
  return observed(runtime, name, { type: 'ManualAction', id: actionId }, async () => {
    const invalid: string[] = [];
    if (actionId === undefined) invalid.push('manual_action_id');
    if (!isUuid(input.caseId)) invalid.push('case_id');
    if (!isVersionNumber(input.expectedVersion)) invalid.push('expected_version');
    if (!isCode(input.actionKind)) invalid.push('action_kind');
    if (!isCode(input.targetType)) invalid.push('target_type');
    if (!isUuid(input.targetId)) invalid.push('target_id');
    // an empty or malformed reason is the machine's OPERATIONS_MANUAL_ACTION_REASON_REQUIRED
    if (typeof input.reasonCode !== 'string') invalid.push('reason_code');
    // founder round 34 item 4: a kind whose owning command takes a closed list is checked here,
    // so no person authorizes an action the owning domain would refuse for its reason
    const listed =
      typeof input.actionKind === 'string' &&
      Object.hasOwn(runtime.manualActionReasons, input.actionKind)
        ? runtime.manualActionReasons[input.actionKind]
        : undefined;
    if (
      listed !== undefined &&
      typeof input.reasonCode === 'string' &&
      !listed.includes(input.reasonCode)
    ) {
      invalid.push('reason_code');
    }
    // FIX-OPS-006 D-2: exactly the declared kind's input; a kind that is not declared is the
    // machine's OPERATIONS_MANUAL_ACTION_KIND_UNKNOWN below
    const declaration = runtime.manualActionKinds.find((k) => k.kind === input.actionKind);
    if (
      declaration !== undefined &&
      checkRecordedInput(declaration, input.recordedInput) === undefined
    ) {
      invalid.push('input');
    }
    if (invalid.length > 0 || actionId === undefined) throw requestInvalid(invalid);
    const current = await loadCase(runtime, tx, input.caseId as string);
    requireExpectedVersion(current.version, input.expectedVersion as number);
    const proposal = proposeAction(
      {
        id: actionId,
        opsCaseId: current.id,
        actionKind: input.actionKind as string,
        targetType: input.targetType as string,
        targetId: input.targetId as string,
        reasonCode: input.reasonCode as string,
        recordedInput: input.recordedInput,
        proposedByUserId: actor.userId,
        proposedAt: runtime.clock(),
        caseState: current.state,
      },
      runtime.manualActionKinds,
    );
    // D-20: the case version is claimed first, so a proposal on a moved case writes nothing
    const savedCase = await runtime.cases.saveCase(tx, {
      id: current.id,
      version: current.version,
      state: current.state,
      opsQueueId: current.opsQueueId,
    });
    const action = await runtime.actions.proposeAction(tx, proposal);
    await auditAction(runtime, tx, {
      actor,
      action: 'operations.manual-action.proposed',
      actionId: action.id,
      before: null,
      after: {
        ...stateVersion(action),
        action_kind: action.actionKind,
        target_type: action.targetType,
        target_id: action.targetId,
        reason_code: action.reasonCode,
        // FIX-OPS-006 D-6: each recorded field under its own name (`input_..._id`,
        // `input_..._version`): identifiers and versions only, by the declaration's own rule
        ...Object.fromEntries(
          Object.entries(action.recordedInput).map(([name, value]) => [`input_${name}`, value]),
        ),
        ops_case_id: current.id,
        case_version: savedCase.version,
      },
    });
    // FIX-OPS-004 Part C (D-26): in the same transaction, after the audit row
    await runtime.outbox.append(tx, manualActionProposedEvent(action, actor, savedCase.version));
    return {
      outcome: 'created' as const,
      aggregateId: action.id,
      data: Object.freeze({
        manual_action: toManualActionView(action),
        case: toCaseSummary(savedCase),
      }),
    };
  });
}

// AuthorizeManualAction ----------------------------------------------------------------------------

export interface AuthorizeManualActionInput {
  readonly actor: unknown;
  readonly actionId: unknown;
  /** The action's `version` the caller read. */
  readonly expectedVersion: unknown;
  /**
   * Whether the authorizer signed in within the staff power-action window, computed by the route
   * from the session (FIX-OPS-003 D-7; plan D-27). Anything but `true` is not recent.
   */
  readonly signedInRecently: unknown;
}

/** `PROPOSED -> AUTHORIZED` through the OD-W8-04 separation-of-duties check (FIX-OPS-003 D-7). */
export function authorizeManualActionCommand(
  runtime: OperationsRuntime,
  tx: Transaction,
  input: AuthorizeManualActionInput,
): Promise<ManualActionCommandResult> {
  const name = 'AuthorizeManualAction';
  const target = readActionTarget(input, name);
  return observed(runtime, name, { type: 'ManualAction', id: target.actionId }, async () => {
    const action = await loadActionForCommand(runtime, tx, target.actionId, target.expectedVersion);
    const servedCase = await caseOfAction(runtime, tx, action);
    const step = authorizeAction(
      action,
      {
        authorizerUserId: target.actor.userId,
        at: runtime.clock(),
        // fail closed: only an exact `true` from the route counts
        signedInRecently: input.signedInRecently === true,
        caseState: servedCase.state,
      },
      runtime.manualActionKinds,
    );
    const saved = await runtime.actions.saveAction(tx, step.change);
    await auditAction(runtime, tx, {
      actor: target.actor,
      action: 'operations.manual-action.authorized',
      actionId: saved.id,
      before: stateVersion(action),
      after: {
        ...stateVersion(saved),
        action_kind: saved.actionKind,
        basis: step.transition.basis ?? null,
      },
    });
    return {
      outcome: 'changed' as const,
      aggregateId: saved.id,
      data: Object.freeze({
        manual_action: toManualActionView(saved),
        case: toCaseSummary(servedCase),
      }),
    };
  });
}

// ExecuteManualAction: the claim -------------------------------------------------------------------

export interface ExecuteManualActionInput {
  readonly actor: unknown;
  readonly actionId: unknown;
  readonly expectedVersion: unknown;
  /** Minted once per handler run by the route: the owning command's operation id (OD-W8-17 A). */
  readonly executionOperationId: unknown;
}

/**
 * `AUTHORIZED -> EXECUTING`, saved before any owning-domain call (plan D-23). Answers the call the
 * route makes once this transaction has committed; nothing here calls a port.
 */
export function executeManualActionCommand(
  runtime: OperationsRuntime,
  tx: Transaction,
  input: ExecuteManualActionInput,
): Promise<ExecuteManualActionResult> {
  const name = 'ExecuteManualAction';
  const target = readActionTarget(
    input,
    name,
    isUuid(input.executionOperationId) ? [] : ['execution_operation_id'],
  );
  return observed(runtime, name, { type: 'ManualAction', id: target.actionId }, async () => {
    const action = await loadActionForCommand(runtime, tx, target.actionId, target.expectedVersion);
    const servedCase = await caseOfAction(runtime, tx, action);
    const step: ManualActionStep = startExecution(
      action,
      {
        executionOperationId: input.executionOperationId as string,
        at: runtime.clock(),
        caseState: servedCase.state,
      },
      runtime.manualActionKinds,
    );
    const call = step.call;
    if (call === undefined) throw new Error('startExecution answered no owning-domain call');
    const saved = await runtime.actions.saveAction(tx, step.change);
    await auditAction(runtime, tx, {
      actor: target.actor,
      action: 'operations.manual-action.execution-started',
      actionId: saved.id,
      before: stateVersion(action),
      after: {
        ...stateVersion(saved),
        action_kind: saved.actionKind,
        owning_domain: call.owningDomain,
        owning_operation: call.operation,
        target_type: call.targetType,
        target_id: call.targetId,
        execution_operation_id: call.idempotencyKey,
      },
    });
    return {
      outcome: 'changed' as const,
      aggregateId: saved.id,
      data: Object.freeze({
        manual_action: toManualActionView(saved),
        case: toCaseSummary(servedCase),
      }),
      call: Object.freeze({
        kind: saved.actionKind,
        owningDomain: call.owningDomain,
        operation: call.operation,
        targetType: call.targetType,
        targetId: call.targetId,
        actorUserId: target.actor.userId,
        proposedByUserId: saved.proposedByUserId,
        authorizedByUserId: saved.authorizedByUserId,
        reasonCode: saved.reasonCode,
        input: saved.recordedInput,
        idempotencyKey: call.idempotencyKey,
      }),
    };
  });
}

// ExecuteManualAction: the call and its answer -----------------------------------------------------

/** What the finishing step did; `AWAITING_RECONCILIATION` leaves the action `EXECUTING`. */
export type ExecutionCompletion =
  'SUCCEEDED' | 'FAILED' | 'REJECTED' | 'AWAITING_RECONCILIATION' | 'NOT_EXECUTING';

const NO_ANSWER = Symbol('no answer');

/** The port's answer, or `undefined` for a rejection or a timeout (unresolved, never a refusal). */
async function callPort(runtime: OperationsRuntime, call: ManualActionCall): Promise<unknown> {
  const port = runtime.manualActionPorts[call.kind];
  if (port === undefined) return undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<typeof NO_ANSWER>((resolve) => {
    timer = setTimeout(() => {
      resolve(NO_ANSWER);
    }, runtime.manualActionPortTimeoutMs);
  });
  try {
    const answer = await Promise.race([port(call), timeout]);
    return answer === NO_ANSWER ? undefined : answer;
  } catch (error) {
    try {
      runtime.logger.warn('operations manual action port failed', {
        action_kind: call.kind,
        error_code: isAppError(error) ? error.code : 'INTERNAL',
      });
    } catch {
      // never fails the work
    }
    return undefined;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * Makes the claimed call once and records its answer (plan D-24; FIX-OPS-003 D-9, D-10). Runs after
 * the claim committed, holding no connection while the port works (ADR-0011 P1), then records the
 * finish in a transaction of its own: `SUCCEEDED` on an exact `APPLIED`, `REJECTED` on `REFUSED`,
 * `FAILED` on `FAILED`. Anything else leaves the action `EXECUTING` and is logged at error level for
 * a person (reconciliation is G-OPS-003-3). Never throws: the claim is already answered.
 * The owning domain's work is committed when the finish is recorded, so that transaction waits for a
 * lock as a job does (G-COM-005-62).
 */
export async function completeManualActionExecution(
  runtime: OperationsRuntime,
  database: Pick<Database, 'transaction'>,
  call: ManualActionCall,
): Promise<ExecutionCompletion> {
  // the stored action decides what runs, not the caller's object: a call is made only while the
  // claim it names is still EXECUTING, and with the kind, target and reason the claim recorded
  let stored: ManualActionCall | undefined;
  try {
    stored = await database.transaction(async (tx) => {
      const action = await runtime.actions.findActionByExecutionOperation(tx, call.idempotencyKey);
      if (action?.state !== 'EXECUTING') return undefined;
      const declared = runtime.manualActionKinds.find((k) => k.kind === action.actionKind);
      if (declared === undefined) return undefined;
      return Object.freeze({
        kind: action.actionKind,
        owningDomain: declared.owningDomain,
        operation: declared.operation,
        targetType: action.targetType,
        targetId: action.targetId,
        actorUserId: call.actorUserId,
        proposedByUserId: action.proposedByUserId,
        authorizedByUserId: action.authorizedByUserId,
        reasonCode: action.reasonCode,
        input: action.recordedInput,
        idempotencyKey: call.idempotencyKey,
      });
    });
  } catch (error) {
    try {
      runtime.logger.error('operations manual action awaits reconciliation', {
        action_kind: call.kind,
        error_code: isAppError(error) ? error.code : 'INTERNAL',
      });
    } catch {
      // never fails the work
    }
    return 'AWAITING_RECONCILIATION';
  }
  if (stored === undefined) return 'NOT_EXECUTING';
  const answer = await callPort(runtime, stored);
  try {
    return await database.transaction(async (tx) => {
      const action = await runtime.actions.findActionByExecutionOperation(tx, call.idempotencyKey);
      if (action?.state !== 'EXECUTING') return 'NOT_EXECUTING';
      const step = executionAnswerStep(action, answer);
      if (step.operation === 'AWAIT_RECONCILIATION') {
        runtime.counter.add(1, {
          operation: 'ExecuteManualAction',
          result: 'unresolved',
          error_code: 'OPERATIONS_EXECUTION_ANSWER_UNRESOLVED',
        });
        runtime.logger.error('operations manual action awaits reconciliation', {
          ...operationsLogContext('ManualAction', action.id),
          action_kind: action.actionKind,
        });
        return 'AWAITING_RECONCILIATION';
      }
      const at = runtime.clock();
      const finishing =
        step.operation === 'recordSucceeded'
          ? recordSucceeded(action, answer, at)
          : step.operation === 'recordFailed'
            ? recordFailed(action, answer, at)
            : recordRejected(action, answer, at);
      const saved = await runtime.actions.saveAction(tx, finishing.change);
      await auditAction(runtime, tx, {
        actor: { type: 'user', userId: call.actorUserId },
        action: `operations.manual-action.${saved.state.toLowerCase()}`,
        actionId: saved.id,
        before: stateVersion(action),
        after: {
          ...stateVersion(saved),
          action_kind: saved.actionKind,
          outcome_code: saved.outcomeCode,
        },
      });
      // FIX-OPS-004 Part C (D-27): the finish and its event commit or roll back together; a failed
      // append leaves the action EXECUTING for a person, as any unrecorded answer (G-OPS-003-3)
      await runtime.outbox.append(
        tx,
        manualActionFinishedEvent(saved, { type: 'user', userId: call.actorUserId }),
      );
      runtime.counter.add(1, { operation: 'ExecuteManualAction', result: saved.state });
      return saved.state as 'SUCCEEDED' | 'FAILED' | 'REJECTED';
    }, AFTER_OUTSIDE);
  } catch (error) {
    // the action stays EXECUTING: a person reconciles it (G-OPS-003-3)
    try {
      runtime.logger.error('operations manual action answer not recorded', {
        action_kind: call.kind,
        error_code: isAppError(error) ? error.code : 'INTERNAL',
      });
    } catch {
      // never fails the work
    }
    return 'AWAITING_RECONCILIATION';
  }
}
