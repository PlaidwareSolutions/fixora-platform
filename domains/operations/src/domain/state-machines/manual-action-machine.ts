import { AppError } from '@fixora/platform-errors';

import type { ManualAction, ManualActionChange, NewManualAction } from '../aggregates/model.js';
import {
  OPERATIONS_EXECUTION_ANSWER_MISMATCH,
  OPERATIONS_EXECUTION_ANSWER_UNRESOLVED,
  OPERATIONS_MANUAL_ACTION_CASE_NOT_OPEN,
  OPERATIONS_MANUAL_ACTION_MOVE_NOT_ALLOWED,
  OPERATIONS_MANUAL_ACTION_REASON_REQUIRED,
} from '../errors/operations-rule-errors.js';
import { isCode, isDate, isRecord, isUuid } from '../value-objects/checks.js';
import {
  MANUAL_ACTION_STATES,
  type ManualActionState,
  type OpsCaseState,
} from '../value-objects/vocabulary.js';
import { isWorkingCaseState } from './case-machine.js';
import {
  type ManualActionKindDeclaration,
  type OwningDomain,
  checkRecordedInput,
  declaredKind,
  requireAccountable,
  requireDeclaredTarget,
} from './invariants.js';
import { type MachineDefinition, outcomeOf, row } from './machine.js';
import { type AuthorizationBasis, checkAuthorizationDuty } from './separation-of-duties.js';

/**
 * The `ManualAction` machine of specification section 5, exactly as drawn (FIX-OPS-003 plan
 * section 3, decisions D-6 to D-10, D-14). `PROPOSED -> AUTHORIZED -> EXECUTING -> SUCCEEDED`, and
 * `EXECUTING -> FAILED / REJECTED`; nothing else. Each operation takes the loaded action and
 * explicit inputs and answers the change to save under the version it read and one transition
 * record, or refuses having decided nothing. Only `startExecution` answers an owning-domain call
 * (invariants 2 and 6); `FAILED` and `REJECTED` answer none and change only the action's own state,
 * outcome and finish (D-10). An answer that is not exactly known leaves the action `EXECUTING`,
 * never `SUCCEEDED` (section 17, D-9).
 */

export const MANUAL_ACTION_OPERATIONS = Object.freeze([
  'authorizeAction',
  'startExecution',
  'recordSucceeded',
  'recordFailed',
  'recordRejected',
] as const);
export type ManualActionOperation = (typeof MANUAL_ACTION_OPERATIONS)[number];

export const MANUAL_ACTION_MACHINE: MachineDefinition<ManualActionState, ManualActionOperation> =
  Object.freeze({
    aggregate: 'ManualAction',
    states: MANUAL_ACTION_STATES,
    operations: MANUAL_ACTION_OPERATIONS,
    initial: 'PROPOSED',
    terminal: Object.freeze(['SUCCEEDED', 'FAILED', 'REJECTED'] as const),
    transitions: Object.freeze([
      row('PROPOSED', 'authorizeAction', 'AUTHORIZED'),
      row('AUTHORIZED', 'startExecution', 'EXECUTING'),
      row('EXECUTING', 'recordSucceeded', 'SUCCEEDED'),
      row('EXECUTING', 'recordFailed', 'FAILED'),
      row('EXECUTING', 'recordRejected', 'REJECTED'),
    ]),
    stays: Object.freeze([]),
  });

/** What an operation did, for the command's audit row (invariants 3 and 6): ids and codes only. */
export interface ManualActionTransition {
  readonly aggregate: 'ManualAction';
  readonly operation: ManualActionOperation;
  readonly aggregateId: string;
  readonly versionRead: number;
  readonly from: ManualActionState;
  readonly to: ManualActionState;
  readonly actionKind: string;
  /** `authorizeAction`: how the separation-of-duties check allowed it. */
  readonly basis?: AuthorizationBasis;
  /** The finishing moves: the owning domain's outcome code. */
  readonly outcomeCode?: string;
}

/** The one owning-domain call a manual action makes (invariant 2), sent by the command after the move. */
export interface OwningDomainCall {
  readonly owningDomain: OwningDomain;
  readonly operation: string;
  readonly targetType: string;
  readonly targetId: string;
  /** The action's `execution_operation_id`: a retry of the call is the same call (OD-W8-17 A). */
  readonly idempotencyKey: string;
}

export interface ManualActionStep {
  readonly change: ManualActionChange;
  readonly transition: ManualActionTransition;
  /** Present on `startExecution` only. */
  readonly call?: OwningDomainCall;
}

/** The facts about the case an action serves (D-14); `undefined` when it serves none. */
export interface CaseContext {
  readonly caseState: OpsCaseState | undefined;
}

// helpers -----------------------------------------------------------------------------------------

function target(action: ManualAction, operation: ManualActionOperation): ManualActionState {
  const next = outcomeOf(MANUAL_ACTION_MACHINE, action.state, operation);
  if (next === undefined) {
    throw new AppError(OPERATIONS_MANUAL_ACTION_MOVE_NOT_ALLOWED, {
      details: { state: action.state },
    });
  }
  return next;
}

/** D-14: a case-bound action is proposed, authorized and executed only while the case works. */
function requireCaseOpen(opsCaseId: string | null, context: CaseContext): void {
  if (opsCaseId === null) return;
  const state = context.caseState;
  if (state === undefined) {
    throw new TypeError('a manual action serving a case needs the case state');
  }
  if (!isWorkingCaseState(state)) {
    throw new AppError(OPERATIONS_MANUAL_ACTION_CASE_NOT_OPEN, { details: { state } });
  }
}

function requireNotBefore(at: unknown, earlier: Date | null, name: string): Date {
  if (!isDate(at)) throw new TypeError(`${name}: the time is not a valid Date`);
  if (earlier === null || at.getTime() < earlier.getTime()) {
    throw new TypeError(`${name}: the time is before the step it follows`);
  }
  return at;
}

const changeOf = (action: ManualAction, patch: Partial<ManualActionChange>): ManualActionChange =>
  Object.freeze({
    id: action.id,
    version: action.version,
    state: action.state,
    authorizedByUserId: action.authorizedByUserId,
    authorizedAt: action.authorizedAt,
    executionOperationId: action.executionOperationId,
    executionStartedAt: action.executionStartedAt,
    outcomeCode: action.outcomeCode,
    finishedAt: action.finishedAt,
    ...patch,
  });

function transitionOf(
  action: ManualAction,
  operation: ManualActionOperation,
  to: ManualActionState,
  extra: Partial<Pick<ManualActionTransition, 'basis' | 'outcomeCode'>> = {},
): ManualActionTransition {
  return Object.freeze({
    aggregate: 'ManualAction' as const,
    operation,
    aggregateId: action.id,
    versionRead: action.version,
    from: action.state,
    to,
    actionKind: action.actionKind,
    ...extra,
  });
}

// ProposeManualAction (the insert; `PROPOSED` is the initial state) --------------------------------

export interface ProposalInput extends CaseContext {
  readonly id?: string;
  readonly opsCaseId: string | null;
  readonly actionKind: string;
  readonly targetType: string;
  readonly targetId: string;
  readonly reasonCode: string;
  /** FIX-OPS-006 D-2: the kind's input as sent; `undefined` is read as none. */
  readonly recordedInput?: unknown;
  readonly proposedByUserId: string;
  readonly proposedAt: Date;
}

/**
 * A proposal names one declared kind (invariant 2), the record type its operation changes, a reason
 * (invariant 3) and, when it serves a case, a case in a working state (D-14). The case version is
 * compared by the command (FIX-OPS-002 Part 2).
 */
export function proposeAction(
  input: ProposalInput,
  kinds: readonly ManualActionKindDeclaration[],
): NewManualAction {
  if (!isUuid(input.targetId) || !isUuid(input.proposedByUserId) || !isDate(input.proposedAt)) {
    throw new TypeError('proposeAction: the target, proposer or time is malformed');
  }
  const declaration = declaredKind(kinds, input.actionKind);
  requireDeclaredTarget(declaration, input.targetType);
  if (!isCode(input.reasonCode)) throw new AppError(OPERATIONS_MANUAL_ACTION_REASON_REQUIRED);
  // FIX-OPS-006 D-2: exactly the kind's declared input, or nothing is proposed
  const recordedInput = checkRecordedInput(declaration, input.recordedInput);
  // the command refuses a wrong shape as a malformed request before it reaches the machine
  if (recordedInput === undefined) {
    throw new TypeError('proposeAction: the input does not match the kind (the command checks it)');
  }
  requireCaseOpen(input.opsCaseId, input);
  return Object.freeze({
    ...(input.id === undefined ? {} : { id: input.id }),
    opsCaseId: input.opsCaseId,
    actionKind: declaration.kind,
    targetType: input.targetType,
    targetId: input.targetId,
    reasonCode: input.reasonCode,
    recordedInput,
    proposedByUserId: input.proposedByUserId,
    proposedAt: input.proposedAt,
  });
}

// AuthorizeManualAction: PROPOSED -> AUTHORIZED ------------------------------------------------------

export interface AuthorizeInput extends CaseContext {
  readonly authorizerUserId: string;
  readonly at: Date;
  /** The authorizer signed in within the staff power-action window (OD-W8-04 B, D-7). */
  readonly signedInRecently: boolean;
}

/** `PROPOSED -> AUTHORIZED`, through the separation-of-duties check of OD-W8-04 (D-7, D-8). */
export function authorizeAction(
  action: ManualAction,
  input: AuthorizeInput,
  kinds: readonly ManualActionKindDeclaration[],
): ManualActionStep {
  const to = target(action, 'authorizeAction');
  requireCaseOpen(action.opsCaseId, input);
  const declaration = declaredKind(kinds, action.actionKind);
  requireDeclaredTarget(declaration, action.targetType);
  const basis = checkAuthorizationDuty({
    duty: declaration.duty,
    proposedByUserId: action.proposedByUserId,
    authorizerUserId: input.authorizerUserId,
    reasonCode: action.reasonCode,
    signedInRecently: input.signedInRecently,
  });
  const at = requireNotBefore(input.at, action.proposedAt, 'authorizeAction');
  return Object.freeze({
    change: changeOf(action, {
      state: to,
      authorizedByUserId: input.authorizerUserId,
      authorizedAt: at,
    }),
    transition: transitionOf(action, 'authorizeAction', to, { basis }),
  });
}

// ExecuteManualAction: AUTHORIZED -> EXECUTING ------------------------------------------------------

export interface ExecuteInput extends CaseContext {
  /** Minted once by the command; the owning command's idempotency key. */
  readonly executionOperationId: string;
  readonly at: Date;
}

/**
 * `AUTHORIZED -> EXECUTING`, answering the one call to the kind's declared owning-domain operation
 * (invariants 2 and 6). The command saves the move first, then makes the call (the claim before the
 * port call, FIX-OPS-002 Part 2), so an unanswered call leaves the action `EXECUTING`.
 */
export function startExecution(
  action: ManualAction,
  input: ExecuteInput,
  kinds: readonly ManualActionKindDeclaration[],
): ManualActionStep {
  const to = target(action, 'startExecution');
  requireCaseOpen(action.opsCaseId, input);
  const declaration = declaredKind(kinds, action.actionKind);
  requireDeclaredTarget(declaration, action.targetType);
  if (!isUuid(input.executionOperationId)) {
    throw new TypeError('startExecution: executionOperationId is not a uuid');
  }
  const at = requireNotBefore(input.at, action.authorizedAt, 'startExecution');
  return Object.freeze({
    change: changeOf(action, {
      state: to,
      executionOperationId: input.executionOperationId,
      executionStartedAt: at,
    }),
    transition: transitionOf(action, 'startExecution', to),
    call: Object.freeze({
      owningDomain: declaration.owningDomain,
      operation: declaration.operation,
      targetType: action.targetType,
      targetId: action.targetId,
      idempotencyKey: input.executionOperationId,
    }),
  });
}

// The owning domain's answer (section 17, D-9) -----------------------------------------------------

/**
 * `APPLIED`: the owning domain committed the operation. `REFUSED`: its rules refused it and it
 * committed nothing. `FAILED`: it failed and committed nothing. Any answer that might hide a commit
 * (a timeout, a lost reply, an error of unknown effect) is not one of these and is `UNRESOLVED`.
 */
export const EXECUTION_RESULTS = Object.freeze(['APPLIED', 'REFUSED', 'FAILED'] as const);
export type ExecutionResult = (typeof EXECUTION_RESULTS)[number];
export type AnswerClass = ExecutionResult | 'UNRESOLVED';

export interface ExecutionAnswer {
  readonly result: ExecutionResult;
  readonly outcomeCode: string;
  /** The `execution_operation_id` the call carried: an answer to another call is not this one's. */
  readonly executionOperationId: string;
}

/** Total: every value maps to a class; only an exact answer to this action's own call is resolved. */
export function classifyExecutionAnswer(action: ManualAction, answer: unknown): AnswerClass {
  if (!isRecord(answer)) return 'UNRESOLVED';
  const { result, outcomeCode, executionOperationId } = answer;
  if (typeof result !== 'string' || !(EXECUTION_RESULTS as readonly string[]).includes(result)) {
    return 'UNRESOLVED';
  }
  if (!isCode(outcomeCode)) return 'UNRESOLVED';
  if (
    action.executionOperationId === null ||
    executionOperationId !== action.executionOperationId
  ) {
    return 'UNRESOLVED';
  }
  return result as ExecutionResult;
}

export type AnswerStep =
  | { readonly operation: 'recordSucceeded' | 'recordFailed' | 'recordRejected' }
  | { readonly operation: 'AWAIT_RECONCILIATION'; readonly escalate: true };

/** The operation an answer calls for; an unresolved one waits for reconciliation and a person (G-OPS-003-3). */
export function executionAnswerStep(action: ManualAction, answer: unknown): AnswerStep {
  switch (classifyExecutionAnswer(action, answer)) {
    case 'APPLIED':
      return Object.freeze({ operation: 'recordSucceeded' as const });
    case 'FAILED':
      return Object.freeze({ operation: 'recordFailed' as const });
    case 'REFUSED':
      return Object.freeze({ operation: 'recordRejected' as const });
    case 'UNRESOLVED':
      return Object.freeze({ operation: 'AWAIT_RECONCILIATION' as const, escalate: true as const });
  }
}

function finish(
  action: ManualAction,
  operation: 'recordSucceeded' | 'recordFailed' | 'recordRejected',
  needs: ExecutionResult,
  answer: unknown,
  at: Date,
): ManualActionStep {
  const to = target(action, operation);
  const kind = classifyExecutionAnswer(action, answer);
  if (kind === 'UNRESOLVED') throw new AppError(OPERATIONS_EXECUTION_ANSWER_UNRESOLVED);
  if (kind !== needs) throw new AppError(OPERATIONS_EXECUTION_ANSWER_MISMATCH);
  const outcomeCode = (answer as ExecutionAnswer).outcomeCode;
  const finishedAt = requireNotBefore(at, action.executionStartedAt, operation);
  // D-10: a finish writes the action's own state, outcome and finish; nothing else
  const change = changeOf(action, { state: to, outcomeCode, finishedAt });
  requireAccountable({ ...action, ...change });
  return Object.freeze({
    change,
    transition: transitionOf(action, operation, to, { outcomeCode }),
  });
}

/** `EXECUTING -> SUCCEEDED`: only on an exact `APPLIED` answer to this action's call. */
export const recordSucceeded = (
  action: ManualAction,
  answer: unknown,
  at: Date,
): ManualActionStep => finish(action, 'recordSucceeded', 'APPLIED', answer, at);

/** `EXECUTING -> FAILED`: the owning domain failed and committed nothing. No call follows. */
export const recordFailed = (action: ManualAction, answer: unknown, at: Date): ManualActionStep =>
  finish(action, 'recordFailed', 'FAILED', answer, at);

/** `EXECUTING -> REJECTED`: the owning domain refused and committed nothing. No call follows. */
export const recordRejected = (action: ManualAction, answer: unknown, at: Date): ManualActionStep =>
  finish(action, 'recordRejected', 'REFUSED', answer, at);
