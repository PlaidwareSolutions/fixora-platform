import type { OutboxEventInput } from '@fixora/platform-outbox';

import {
  MANUAL_ACTION_EXECUTED,
  MANUAL_ACTION_FAILED,
  MANUAL_ACTION_PROPOSED,
  type ManualActionExecutedPayload,
  type ManualActionFailedPayload,
  type ManualActionProposedPayload,
  type OperationsEventIdentity,
} from '../../contracts/events.js';
import type { ManualAction } from '../../domain/aggregates/model.js';
import type { UserActor } from './runtime.js';

/**
 * The three manual-action events (FIX-OPS-004 Part C, plan D-26 to D-28; G-OPS-004-2): each built
 * from the action as saved and appended through the outbox in the caller's transaction, after the
 * state change and its audit row, so the change and its event commit or roll back together. The
 * proposal publishes `MANUAL_ACTION_PROPOSED`; the recorded finish publishes `MANUAL_ACTION_EXECUTED`
 * (`SUCCEEDED`) or `MANUAL_ACTION_FAILED` (`FAILED` or `REJECTED`). Authorizing and claiming the
 * execution publish nothing (no catalogued event names them; their audit rows record them). Never the
 * recorded input, a note or anything of the target but its type and id.
 */

const PRODUCER = 'operations';
const AGGREGATE = 'ManualAction';

const base = (a: ManualAction) => ({
  manual_action_id: a.id,
  ops_case_id: a.opsCaseId,
  action_kind: a.actionKind,
  target_type: a.targetType,
  target_id: a.targetId,
  action_version: a.version,
});

function input(
  event: OperationsEventIdentity,
  a: ManualAction,
  actor: UserActor,
  occurredAt: Date,
  payload: object,
): OutboxEventInput {
  return Object.freeze({
    event_type: event.eventType,
    event_version: event.version,
    producer: PRODUCER,
    aggregate_type: AGGREGATE,
    aggregate_id: a.id,
    occurred_at: occurredAt,
    actor_type: 'user',
    actor_id: actor.userId,
    // an Operations case is not market scoped yet (plan D-15)
    market_id: null,
    causation_id: null,
    payload: { ...payload },
  });
}

export function manualActionProposedEvent(
  a: ManualAction,
  actor: UserActor,
  caseVersion: number,
): OutboxEventInput {
  if (a.state !== 'PROPOSED') throw new Error(`a proposed event for an action in ${a.state}`);
  const payload: ManualActionProposedPayload = {
    ...base(a),
    reason_code: a.reasonCode,
    state: a.state,
    case_version: caseVersion,
  };
  return input(MANUAL_ACTION_PROPOSED, a, actor, a.proposedAt, payload);
}

/** The finish (D-27): `SUCCEEDED` is executed; `FAILED` and `REJECTED` are failed. */
export function manualActionFinishedEvent(a: ManualAction, actor: UserActor): OutboxEventInput {
  if (a.executionOperationId === null || a.outcomeCode === null || a.finishedAt === null) {
    throw new Error('a finished manual action has its execution operation, outcome and time');
  }
  const finish = {
    ...base(a),
    execution_operation_id: a.executionOperationId,
    outcome_code: a.outcomeCode,
  };
  if (a.state === 'SUCCEEDED') {
    const payload: ManualActionExecutedPayload = { ...finish, state: a.state };
    return input(MANUAL_ACTION_EXECUTED, a, actor, a.finishedAt, payload);
  }
  if (a.state === 'FAILED' || a.state === 'REJECTED') {
    const payload: ManualActionFailedPayload = { ...finish, state: a.state };
    return input(MANUAL_ACTION_FAILED, a, actor, a.finishedAt, payload);
  }
  throw new Error(`a manual action in ${a.state} has not finished`);
}
