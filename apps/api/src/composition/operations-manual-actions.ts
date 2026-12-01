import type { FulfillmentApplication } from '@fixora/domain-marketplace-fulfillment/application';
import type {
  ManualActionCall,
  ManualActionPort,
  ManualActionPorts,
} from '@fixora/domain-operations/application';
import type { ServiceApplication } from '@fixora/domain-service-execution/application';
import type { Database, Transaction } from '@fixora/platform-database';
import { type AppError, isAppError } from '@fixora/platform-errors';

/**
 * The Operations manual-action ports (FIX-OPS-002 Part 2, plan D-23, D-24; ADR-0011 S2 and the S3
 * manual-action amendment of 2026-12-01; OD-W8-17 A). One adapter per declared kind, each calling
 * exactly the owning domain's existing staff command, in a transaction of its own on the request
 * pool. Every adapter runs from the execute route's after-commit step, after the Operations claim
 * committed and with no connection held (ADR-0011 P1); the owning command is idempotent on the
 * action's `execution_operation_id` (its own operation record), so a repeat of the same call is
 * answered without a second effect.
 *
 * The answer (FIX-OPS-003 D-9, D-10):
 * - the command returned: `APPLIED` (it committed, or had already committed this operation);
 * - it refused with a stable client error (a 4xx, not retryable) thrown inside its transaction:
 *   `REFUSED`, the owning code as the outcome (the transaction rolled back, so nothing committed);
 * - anything else (a retryable or server error, a database error that could have reached the
 *   commit, a non-AppError): rethrown, which the command reads as unresolved; the action stays
 *   `EXECUTING` for a person. No adapter answers `FAILED`: none can prove a non-refusal failure
 *   committed nothing.
 */

export interface ManualActionOwners {
  /** The request pool: every owning command runs in a transaction of its own. */
  readonly database: Pick<Database, 'transaction'>;
  readonly fulfillment: {
    readonly commands: Pick<FulfillmentApplication['commands'], 'takeOverServiceRequest'>;
    readonly queries: Pick<FulfillmentApplication['queries'], 'getServiceRequest'>;
  };
  readonly serviceExecution: {
    readonly commands: Pick<
      ServiceApplication['commands'],
      'confirmRejectionPath' | 'closeWorkOrderAfterAssignmentEnded'
    >;
  };
}

/** A refusal the owning domain answered before committing anything. */
function isRefusal(error: unknown): error is AppError {
  return isAppError(error) && error.status >= 400 && error.status < 500 && !error.retryable;
}

function adapter(run: (call: ManualActionCall) => Promise<unknown>): ManualActionPort {
  return async (call) => {
    try {
      await run(call);
    } catch (error) {
      if (isRefusal(error)) {
        return Object.freeze({
          result: 'REFUSED',
          outcomeCode: error.code,
          executionOperationId: call.idempotencyKey,
        });
      }
      throw error;
    }
    return Object.freeze({
      result: 'APPLIED',
      outcomeCode: 'APPLIED',
      executionOperationId: call.idempotencyKey,
    });
  };
}

const actorOf = (call: ManualActionCall) => ({ type: 'user' as const, userId: call.actorUserId });

export function createManualActionPorts(owners: ManualActionOwners): ManualActionPorts {
  const { database, fulfillment, serviceExecution } = owners;
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    database.transaction(work);
  return Object.freeze({
    // FIX-FUL-008: the takeover compares the request's version. The proposal recorded the intent
    // on the request, not a version of it, so the version is the one read here just before the
    // call (plan D-23): the takeover's own state rules (ASSIGNED or SCHEDULED, no visit under way)
    // decide whether the request may still be taken over; a change between the read and the call
    // is the owning VERSION_CONFLICT, a refusal.
    DISPATCH_TAKEOVER: adapter(async (call) => {
      const current = await fulfillment.queries.getServiceRequest(call.targetId);
      await inTx((tx) =>
        fulfillment.commands.takeOverServiceRequest(tx, {
          actor: actorOf(call),
          operationId: call.idempotencyKey,
          requestId: call.targetId,
          expectedVersion: current.version,
          reasonCode: call.reasonCode,
        }),
      );
    }),
    // OD-W5-06 A: the confirm reads the work order's state itself; no expected version is sent
    REJECTION_PATH_CONFIRM: adapter((call) =>
      inTx((tx) =>
        serviceExecution.commands.confirmRejectionPath(tx, {
          actor: actorOf(call),
          operationId: call.idempotencyKey,
          workOrderId: call.targetId,
        }),
      ),
    ),
    // OD-SVC-003-02: the proposal's reason is the close reason, checked by Service Execution
    // against its own list (an unknown reason is its refusal)
    WORK_ORDER_STAFF_CLOSE: adapter((call) =>
      inTx((tx) =>
        serviceExecution.commands.closeWorkOrderAfterAssignmentEnded(tx, {
          actor: actorOf(call),
          operationId: call.idempotencyKey,
          workOrderId: call.targetId,
          reasonCode: call.reasonCode,
        }),
      ),
    ),
  });
}
