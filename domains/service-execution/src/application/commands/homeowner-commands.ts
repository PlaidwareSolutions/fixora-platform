import { EXPECTED_VERSION_REQUIRED, type Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import type {
  CustomerConcern,
  CustomerConcernDto,
} from '../../domain/aggregates/customer-concerns.js';
import { toScopeChangeDto } from '../../domain/aggregates/dto.js';
import { SERVICE_SIGNOFF_STATEMENT_NOT_APPROVED } from '../../domain/errors/service-application-errors.js';
import { SERVICE_SCOPE_CHANGE_NOT_FOUND } from '../../domain/errors/service-errors.js';
import {
  prepareCustomerConcern,
  prepareCustomerSignoff,
} from '../../domain/state-machines/child-writes.js';
import type { TransitionRecord } from '../../domain/state-machines/common.js';
import {
  approveScopeChange,
  openCustomerReview,
  rejectScopeChange,
  resumeApprovedWork,
} from '../../domain/state-machines/work-order-operations.js';
import { type WorkOrderCommandInput, reload, save, scopeHistoryOf, text } from './context.js';
import {
  type CommandResult,
  type ServiceRuntime,
  type WorkOrderCommandData,
  auditWorkOrder,
  claimOperation,
  handOver,
  notParticipant,
  observed,
  readId,
  requestInvalid,
  requireExpectedVersion,
  requireIndependentOf,
  requireLiveAssignment,
  requireRequestCreator,
  result,
  unchanged,
  userActor,
} from './runtime.js';

/**
 * The homeowner's decisions (OD-W5-05 option A): only the creator of the service request may approve
 * or reject, after a recent sign-in the route declares (ADR-0014 decision 2); every other actor, a
 * household member included, gets the non-participant answer (D-18). Invariant 4: the decision names
 * the change version and the proposed scope version the homeowner saw; a stale one is
 * `SERVICE_SCOPE_VERSION_STALE` and a race is `VERSION_CONFLICT`, and either writes nothing.
 */
export interface ScopeDecisionInput {
  readonly actor: unknown;
  readonly operationId: unknown;
  readonly workOrderId: unknown;
  readonly scopeChangeId: unknown;
  /** The change's version the homeowner saw (the body's `expected_version`). */
  readonly expectedChangeVersion: unknown;
  /** The proposed scope version the homeowner saw. */
  readonly proposedScopeVersionId: unknown;
}

async function decide(
  runtime: ServiceRuntime,
  tx: Transaction,
  input: ScopeDecisionInput,
  name: 'ApproveScopeChange' | 'RejectScopeChange',
): Promise<CommandResult<WorkOrderCommandData>> {
  const actor = userActor(input.actor, name);
  const workOrderId = readId(input.workOrderId, 'work_order_id');
  return observed(runtime, name, workOrderId, async () => {
    const scopeChangeId = readId(input.scopeChangeId, 'scope_change_id');
    const proposedScopeVersionId = readId(
      input.proposedScopeVersionId,
      'proposed_scope_version_id',
    );
    const expected = input.expectedChangeVersion;
    if (typeof expected !== 'number' || !Number.isSafeInteger(expected) || expected < 1) {
      throw requestInvalid(['expected_version']);
    }
    const workOrder = await runtime.workOrders.loadWorkOrder(tx, workOrderId);
    if (workOrder === undefined) throw notParticipant();
    await requireRequestCreator(runtime, actor.userId, workOrder);
    // FIX-SVC-005 F-2 (OD-SVC-005-01, fail closed): not a decision on work the decider will do
    await requireIndependentOf(runtime, actor.userId, workOrder);
    // review M1: an approval authorises work only while someone is assigned to do it
    await requireLiveAssignment(runtime, workOrder);
    const change = await runtime.scopeChanges.loadScopeChange(tx, scopeChangeId);
    if (change?.workOrderId !== workOrder.id) throw new AppError(SERVICE_SCOPE_CHANGE_NOT_FOUND);
    if (
      !(await claimOperation(
        runtime,
        tx,
        { type: 'ScopeChange', id: change.id },
        input.operationId,
        name,
      ))
    ) {
      return result('unchanged', workOrder, { scope_change: toScopeChangeDto(change) });
    }
    const now = runtime.clock();
    const decisionInput = {
      actor: { kind: 'PERSON' as const, userId: actor.userId },
      expectedChangeVersion: expected,
      proposedScopeVersionId,
      scope: await scopeHistoryOf(runtime, tx, workOrder.id),
      decidedAt: now,
    };
    const decision =
      name === 'ApproveScopeChange'
        ? approveScopeChange(workOrder, change, decisionInput)
        : rejectScopeChange(workOrder, change, decisionInput);
    // the work order first (its compare-and-set), then the change (its own): one transaction
    let current = await save(runtime, tx, decision.change);
    const decided = await runtime.scopeChanges.decideScopeChange(tx, decision.decision);
    const records: TransitionRecord[] = [...decision.transitions];
    if (name === 'ApproveScopeChange') {
      // D-8: work resumes under the newly approved scope in the same transaction
      const resume = resumeApprovedWork(current, {
        scope: await scopeHistoryOf(runtime, tx, workOrder.id),
      });
      await save(runtime, tx, resume.change);
      records.push(resume.transition);
    }
    current = await reload(runtime, tx, workOrder.id);
    await handOver(runtime, tx, name, records, actor);
    await auditWorkOrder(runtime, tx, {
      actor,
      action:
        name === 'ApproveScopeChange'
          ? 'work-order.scope-change.approve'
          : 'work-order.scope-change.reject',
      before: workOrder,
      after: current,
      extra: {
        scope_change_id: decided.id,
        scope_change_version: decided.version,
        decision: decided.status,
      },
    });
    return result('changed', current, { scope_change: toScopeChangeDto(decided) });
  });
}

export const approveScopeChangeCommand = (
  runtime: ServiceRuntime,
  tx: Transaction,
  input: ScopeDecisionInput,
): Promise<CommandResult<WorkOrderCommandData>> => decide(runtime, tx, input, 'ApproveScopeChange');

/**
 * `RejectScopeChange`: the work order waits in `CUSTOMER_REJECTED`; the changed work stays
 * unauthorised. The path after a rejection (resume or cancel, recorded by the technician and
 * confirmed by a person, OD-W5-06) is hand-off H-3 of the plan.
 */
export const rejectScopeChangeCommand = (
  runtime: ServiceRuntime,
  tx: Transaction,
  input: ScopeDecisionInput,
): Promise<CommandResult<WorkOrderCommandData>> => decide(runtime, tx, input, 'RejectScopeChange');

/**
 * FIX-HO-014 Part 2 (G-HO-014-2 option A; OD-W7-07 option A: "the work was completed as described",
 * nothing about payment; OD-W5-05 option A): the homeowner's own path of `RecordCustomerSignoff`.
 * In the command's order, every refusal before the first write:
 *
 * 1. the request's creator, read through Fulfillment at the command (a household member who did
 *    not book, a co-owner, a later owner and another household meet the non-participant answer; a
 *    failed read is the retryable port error). The route's key is the household owner role's, so a
 *    creator who is no longer an owner of the household is refused by the route, fail closed;
 * 2. independent of the work order's technician (`requireIndependentOf`, OD-SVC-005-01);
 * 3. the sign-off statement this composition serves (OD-W7-13: interim wording, none in
 *    production): none is `SERVICE_SIGNOFF_STATEMENT_NOT_APPROVED`;
 * 4. one operation id per command and the version the homeowner read (`expected_version` is
 *    required by the command itself, `EXPECTED_VERSION_REQUIRED` before any read; a stale one is
 *    `VERSION_CONFLICT`); the HTTP idempotency key replays the answer.
 *
 * No live-assignment check: Marketplace Fulfillment's `WORK_COMPLETED` consumer ends the assignment
 * when the work is completed (the FIX-SVC-004 amendment, OD-W5-11 option A), so a completed work
 * order never has a live one and the check would refuse every sign-off; the OD-W5-09 person path
 * does not check it either. The recent sign-in (ADR-0014 decision 2) is the route's.
 *
 * Then `COMPLETED -> CUSTOMER_REVIEW` (unless the review is already open) and the sign-off of the
 * technician completion, signed by the creator with no recorder, in one transaction; the
 * `CUSTOMER_SIGNED_OFF` event (`recorded_for_homeowner` false) and one audit row.
 */
export async function recordCustomerSignoffAsHomeownerCommand(
  runtime: ServiceRuntime,
  tx: Transaction,
  input: WorkOrderCommandInput,
): Promise<CommandResult<WorkOrderCommandData>> {
  const name = 'RecordCustomerSignoff';
  const actor = userActor(input.actor, name);
  const workOrderId = readId(input.workOrderId, 'work_order_id');
  return observed(runtime, name, workOrderId, async () => {
    // fail closed: the version the homeowner read is required by the command itself, not only by
    // the route (a caller that omits it never signs off unseen work)
    if (input.expectedVersion === undefined) throw new AppError(EXPECTED_VERSION_REQUIRED);
    const workOrder = await runtime.workOrders.loadWorkOrder(tx, workOrderId);
    if (workOrder === undefined) throw notParticipant();
    await requireRequestCreator(runtime, actor.userId, workOrder);
    await requireIndependentOf(runtime, actor.userId, workOrder);
    const statementVersion = runtime.signoffStatementVersion;
    if (statementVersion === null) throw new AppError(SERVICE_SIGNOFF_STATEMENT_NOT_APPROVED);
    if (
      !(await claimOperation(
        runtime,
        tx,
        { type: 'WorkOrder', id: workOrder.id },
        input.operationId,
        name,
      ))
    ) {
      return unchanged(workOrder);
    }
    requireExpectedVersion(workOrder.version, input.expectedVersion);
    const completion = await runtime.workOrders.loadTechnicianCompletion(tx, workOrder.id);
    const records: TransitionRecord[] = [];
    let current = workOrder;
    if (current.state !== 'CUSTOMER_REVIEW') {
      const open = openCustomerReview(current, { completion });
      current = await save(runtime, tx, open.change);
      records.push(open.transition);
    }
    const write = prepareCustomerSignoff(current, {
      completion,
      existing: await runtime.workOrders.loadCustomerSignoff(tx, current.id),
      signedOffByUserId: actor.userId,
      recordedByUserId: null,
      signedOffAt: runtime.clock(),
    });
    const { signoff } = await runtime.workOrders.recordCustomerSignoff(
      tx,
      current.id,
      write.expectedVersion,
      write.input,
    );
    current = await reload(runtime, tx, current.id);
    records.push(
      Object.freeze({
        aggregate: 'CustomerSignoff',
        operation: 'recordCustomerSignoff',
        aggregateId: signoff.id,
        versionRead: workOrder.version,
        from: 'NONE',
        to: 'RECORDED',
        workOrderId: workOrder.id,
      }),
    );
    await handOver(runtime, tx, name, records, actor);
    await auditWorkOrder(runtime, tx, {
      actor,
      action: 'work-order.signoff.record',
      before: workOrder,
      after: current,
      extra: {
        customer_signoff_id: signoff.id,
        recorded_for_homeowner: false,
        statement_version: statementVersion,
      },
    });
    return result('changed', current);
  });
}

/** FIX-HO-014 Part 3: the homeowner's statement of a problem, with the version they read. */
export interface CustomerConcernInput extends WorkOrderCommandInput {
  /** The body's `statement`: the homeowner's own text, 1 to 4000 characters. */
  readonly statement: unknown;
}

/** The recorded statement as the command answers it to its author. */
export const toCustomerConcernDto = (concern: CustomerConcern): CustomerConcernDto =>
  Object.freeze({
    id: concern.id,
    work_order_id: concern.workOrderId,
    statement: concern.statement,
    reported_at: concern.reportedAt.toISOString(),
  });

/**
 * FIX-HO-014 Part 3 (G-HO-014-1 option A; OD-W7-07 option A: "report a problem" records the
 * homeowner's statement on the work order and reaches a person; OD-W5-05 option A):
 * `RecordCustomerConcern`. In the command's order, every refusal before the first write:
 *
 * 1. `expected_version` is required by the command itself (`EXPECTED_VERSION_REQUIRED`) and the
 *    statement must be text of 1 to 4000 characters (`SERVICE_REQUEST_INVALID`), before any read;
 * 2. the request's creator, read through Fulfillment at the command (a household member who did not
 *    book, a co-owner, a later owner and another household meet the non-participant answer; a failed
 *    read is the retryable port error). The route's key is the household owner role's;
 * 3. independent of the work order's technician (`requireIndependentOf`, OD-SVC-005-01);
 * 4. one operation id per command and the version the homeowner read (a stale one is
 *    `VERSION_CONFLICT`); the HTTP idempotency key replays the answer;
 * 5. the state rule: only while the work order waits for a person after completion (`COMPLETED` or
 *    `CUSTOMER_REVIEW`); anything else is `SERVICE_WRITE_NOT_ALLOWED_IN_STATE`.
 *
 * No live-assignment check (Fulfillment ends the assignment when the work is completed, as for the
 * homeowner's sign-off). The recent sign-in (ADR-0014 decision 2) is the route's.
 *
 * Then the statement is appended under the work order's version (compared and bumped) and one audit
 * row `work-order.concern.record` names the concern id; the work order's state is not changed, no
 * event is published (the event catalog has none for it) and nothing else is opened: a statement is
 * not a complaint (FIX-RISK-008). The text never reaches a log, an audit row or an event. A person
 * finds it through `ListOpenCustomerConcerns`.
 */
export async function recordCustomerConcernCommand(
  runtime: ServiceRuntime,
  tx: Transaction,
  input: CustomerConcernInput,
): Promise<CommandResult<WorkOrderCommandData>> {
  const name = 'RecordCustomerConcern';
  const actor = userActor(input.actor, name);
  const workOrderId = readId(input.workOrderId, 'work_order_id');
  return observed(runtime, name, workOrderId, async () => {
    // fail closed: the version the homeowner read is required by the command itself
    if (input.expectedVersion === undefined) throw new AppError(EXPECTED_VERSION_REQUIRED);
    const statement = text(input.statement, 'statement');
    const workOrder = await runtime.workOrders.loadWorkOrder(tx, workOrderId);
    if (workOrder === undefined) throw notParticipant();
    await requireRequestCreator(runtime, actor.userId, workOrder);
    await requireIndependentOf(runtime, actor.userId, workOrder);
    if (
      !(await claimOperation(
        runtime,
        tx,
        { type: 'WorkOrder', id: workOrder.id },
        input.operationId,
        name,
      ))
    ) {
      return unchanged(workOrder);
    }
    requireExpectedVersion(workOrder.version, input.expectedVersion);
    const write = prepareCustomerConcern(workOrder, {
      reportedByUserId: actor.userId,
      statement,
      reportedAt: runtime.clock(),
    });
    const { concern } = await runtime.concerns.appendCustomerConcern(
      tx,
      workOrder.id,
      write.expectedVersion,
      write.input,
    );
    const current = await reload(runtime, tx, workOrder.id);
    await auditWorkOrder(runtime, tx, {
      actor,
      action: 'work-order.concern.record',
      before: workOrder,
      after: current,
      extra: { customer_concern_id: concern.id },
    });
    return result('changed', current, { customer_concern: toCustomerConcernDto(concern) });
  });
}
