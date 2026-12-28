import type { EventEnvelope } from '@fixora/event-types';
import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import type { ConsumerEffect } from '@fixora/platform-idempotency';

import { SERVICE_ASSIGNMENT_NOT_FOUND } from '../../domain/errors/service-application-errors.js';
import { isWorkCompleted } from '../../domain/state-machines/transitions.js';
import { derivedOperationId } from '../../domain/value-objects/operation-ids.js';
import { eventIdOf, logged, uuidField } from './consumer-support.js';
import {
  type ServiceRuntime,
  assignmentContext,
  auditActorOf,
  claimOperation,
  handOver,
  systemActorOf,
} from './runtime.js';

/**
 * Work whose visit was ended by somebody else than its completion (G-FUL-002-1 step 3, D-6 to D-9). A
 * person has to look at the job and at its payment, so it is announced, once for each work order:
 *
 * - `WORK_STOPPED_UNFINISHED`: the work had started and was not completed. Staff ended the visit, or the
 *   technician started in the instant in which it was ended.
 * - `WORK_COMPLETED_IN_ENDED_VISIT`: the technician completed the work in that instant. The request is back
 *   in dispatch, or closed, although the work is done: nobody else is to be sent.
 *
 * Two facts of two domains make the case: the state of the work and "the assignment has ended". Each of
 * the two consumers runs after the write of its own side was committed, and both read both facts. So
 * for a start the later one always sees them together, whichever write came first. A completion has the
 * one reader that follows the ending. No work order moves here, and no payment is touched.
 */
export const WORK_STARTED_CONSUMER = 'service-execution.work-started';
export const VISIT_CANCELLED_CONSUMER = 'service-execution.visit-cancelled';

/** The ways an assignment ends that say nothing of a completion (a completion ends it itself). */
const ENDED_BY_OTHERS: readonly (string | null)[] = ['STAFF_TAKEOVER', 'REQUEST_CANCELLED'];

const STOPPED = {
  command: 'NoticeStoppedWork',
  record: { aggregate: 'WorkOrder', operation: 'noticeStoppedWork' },
  action: 'work-order.stopped-unfinished',
} as const;
const COMPLETED = {
  command: 'NoticeCompletedWork',
  record: { aggregate: 'WorkOrder', operation: 'noticeCompletedWork' },
  action: 'work-order.completed-in-ended-visit',
} as const;

export const onStoppedWork =
  (name: string) =>
  async (
    runtime: ServiceRuntime,
    tx: Transaction,
    event: EventEnvelope,
  ): Promise<ConsumerEffect> => {
    eventIdOf(name, event);
    const requestId = uuidField(name, event, 'service_request_id');
    const actor = systemActorOf(runtime, name);
    let effect: ConsumerEffect = 'skipped';
    const orders = await runtime.workOrders.listWorkOrdersForServiceRequest(tx, requestId);
    for (const workOrder of orders.filter((order) => order.workStart === 'STARTED')) {
      const assignment = await assignmentContext(runtime, workOrder.assignmentId);
      // a work order always has one; its absence is no proof that the job goes on, so it is retried
      if (assignment === null) throw new AppError(SERVICE_ASSIGNMENT_NOT_FOUND);
      if (assignment.endedAt === null) continue;
      const completed = isWorkCompleted(workOrder);
      if (completed && !ENDED_BY_OTHERS.includes(assignment.endReason)) continue;
      const notice = completed ? COMPLETED : STOPPED;
      // one notice for each work order, whichever event comes first or again
      const first = await claimOperation(
        runtime,
        tx,
        { type: 'WorkOrder', id: workOrder.id },
        derivedOperationId(notice.command, workOrder.id),
        notice.command,
      );
      if (!first) continue;
      await runtime.audit(tx, {
        actor: auditActorOf(actor),
        action: notice.action,
        resource: { type: 'work_order', id: workOrder.id },
        after: {
          state: workOrder.state,
          version: workOrder.version,
          assignment_end_reason: assignment.endReason,
          assignment_ended_at: assignment.endedAt.toISOString(),
        },
      });
      await handOver(
        runtime,
        tx,
        notice.command,
        [
          Object.freeze({
            ...notice.record,
            aggregateId: workOrder.id,
            versionRead: workOrder.version,
            from: 'NONE',
            to: 'RECORDED',
            assignmentEndedAt: assignment.endedAt,
          }),
        ],
        actor,
      );
      effect = 'applied';
      logged(runtime, name, 'applied', { work_order_id: workOrder.id, state: workOrder.state });
    }
    return effect;
  };
