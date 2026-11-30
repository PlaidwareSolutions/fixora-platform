import type { Transaction } from '@fixora/platform-database';
import type { OutboxEventInput } from '@fixora/platform-outbox';

import {
  OPS_CASE_ASSIGNED,
  OPS_CASE_CLOSED,
  OPS_CASE_CREATED,
  OPS_CASE_ESCALATED,
  OPS_CASE_RESOLVED,
  type OperationsEventIdentity,
  type OpsCaseAssignedPayload,
  type OpsCaseClosedPayload,
  type OpsCaseCreatedPayload,
  type OpsCaseEscalatedPayload,
  type OpsCaseResolvedPayload,
} from '../../contracts/events.js';
import type { OpsCase } from '../../domain/aggregates/model.js';
import { type OperationsActor, type OperationsRuntime, actorRef } from './runtime.js';

/**
 * The five case events (FIX-OPS-004 plan D-8): each built from the case as saved and appended through
 * the outbox in the caller's transaction, after the state change and its audit row, so the change and
 * its event commit or roll back together. Identifiers, closed codes, the state and the version only:
 * never note text and never anything of the subject but its type and id (on creation).
 */

const PRODUCER = 'operations';
const AGGREGATE = 'OpsCase';

const base = (c: OpsCase) => ({
  case_id: c.id,
  case_kind: c.caseKind,
  ops_queue_id: c.opsQueueId,
  case_version: c.version,
});

function input(
  event: OperationsEventIdentity,
  c: OpsCase,
  actor: OperationsActor,
  occurredAt: Date,
  payload: object,
): OutboxEventInput {
  const { type, id } = actorRef(actor);
  return Object.freeze({
    event_type: event.eventType,
    event_version: event.version,
    producer: PRODUCER,
    aggregate_type: AGGREGATE,
    aggregate_id: c.id,
    occurred_at: occurredAt,
    actor_type: type,
    actor_id: id,
    // D-15: an Operations case is not market scoped yet
    market_id: null,
    causation_id: null,
    payload: { ...payload },
  });
}

export function caseCreatedEvent(c: OpsCase, actor: OperationsActor): OutboxEventInput {
  const payload: OpsCaseCreatedPayload = {
    ...base(c),
    subject_type: c.subjectType,
    subject_id: c.subjectId,
    state: c.state as OpsCaseCreatedPayload['state'],
  };
  return input(OPS_CASE_CREATED, c, actor, c.openedAt, payload);
}

export function caseAssignedEvent(
  c: OpsCase,
  actor: OperationsActor,
  at: Date,
  assignment: {
    readonly assignmentId: string;
    readonly assigneeUserId: string;
    readonly previousAssignmentId: string | null;
  },
): OutboxEventInput {
  const payload: OpsCaseAssignedPayload = {
    ...base(c),
    assignment_id: assignment.assignmentId,
    assignee_user_id: assignment.assigneeUserId,
    previous_assignment_id: assignment.previousAssignmentId,
    state: c.state as OpsCaseAssignedPayload['state'],
  };
  return input(OPS_CASE_ASSIGNED, c, actor, at, payload);
}

export function caseEscalatedEvent(
  c: OpsCase,
  actor: OperationsActor,
  at: Date,
  escalation: { readonly escalationId: string; readonly reasonCode: string },
): OutboxEventInput {
  const payload: OpsCaseEscalatedPayload = {
    ...base(c),
    escalation_id: escalation.escalationId,
    reason_code: escalation.reasonCode,
    state: c.state as OpsCaseEscalatedPayload['state'],
  };
  return input(OPS_CASE_ESCALATED, c, actor, at, payload);
}

export function caseResolvedEvent(c: OpsCase, actor: OperationsActor, at: Date): OutboxEventInput {
  const payload: OpsCaseResolvedPayload = {
    ...base(c),
    state: c.state as OpsCaseResolvedPayload['state'],
  };
  return input(OPS_CASE_RESOLVED, c, actor, at, payload);
}

export function caseClosedEvent(c: OpsCase, actor: OperationsActor, at: Date): OutboxEventInput {
  const payload: OpsCaseClosedPayload = {
    ...base(c),
    state: c.state as OpsCaseClosedPayload['state'],
  };
  return input(OPS_CASE_CLOSED, c, actor, at, payload);
}

/** Appends one case event in the caller's transaction (a refusal by the contracts rolls it back). */
export async function publish(
  runtime: OperationsRuntime,
  tx: Transaction,
  event: OutboxEventInput,
): Promise<void> {
  await runtime.outbox.append(tx, event);
}
