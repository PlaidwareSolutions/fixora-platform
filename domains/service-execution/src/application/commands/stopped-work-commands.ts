import type { EventEnvelope } from '@fixora/event-types';
import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import type { ConsumerEffect } from '@fixora/platform-idempotency';

import { SERVICE_ASSIGNMENT_NOT_FOUND } from '../../domain/errors/service-application-errors.js';
import { isStartedAndUnfinished } from '../../domain/state-machines/transitions.js';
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
 * Work that had started and stopped before it was completed (G-FUL-002-1 step 3, D-6 to D-8). Staff
 * ended the visit, or the technician started in the instant in which it was ended. A person has to look
 * at the job and at its payment, so `WORK_STOPPED_UNFINISHED` is published, once for each work order.
 *
 * Two facts of two domains make the case: "work had started" and "the assignment has ended". Each of
 * the two consumers runs after the write of its own side was committed, and both read both facts. So
 * the later one always sees them together, whichever write came first. No work order moves here, and no
 * payment is touched.
 */
export const WORK_STARTED_CONSUMER = 'service-execution.work-started';
export const VISIT_CANCELLED_CONSUMER = 'service-execution.visit-cancelled';

const NOTICE = 'NoticeStoppedWork';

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
    for (const workOrder of orders.filter(isStartedAndUnfinished)) {
      const assignment = await assignmentContext(runtime, workOrder.assignmentId);
      // a work order always has one; its absence is no proof that the job goes on, so it is retried
      if (assignment === null) throw new AppError(SERVICE_ASSIGNMENT_NOT_FOUND);
      if (assignment.endedAt === null) continue;
      // one notice for each work order, whichever event comes first or again
      const first = await claimOperation(
        runtime,
        tx,
        { type: 'WorkOrder', id: workOrder.id },
        derivedOperationId(NOTICE, workOrder.id),
        NOTICE,
      );
      if (!first) continue;
      await runtime.audit(tx, {
        actor: auditActorOf(actor),
        action: 'work-order.stopped-unfinished',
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
        NOTICE,
        [
          Object.freeze({
            aggregate: 'WorkOrder',
            operation: 'noticeStoppedWork',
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
