import type { Database } from '@fixora/platform-database';
import { AppError, isAppError } from '@fixora/platform-errors';

import type { CompletionRefusalBasis } from '../../domain/aggregates/exception-records.js';
import type { WorkOrder } from '../../domain/aggregates/model.js';
import { SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED } from '../../domain/errors/service-rule-errors.js';
import { isRecord, isUuid } from '../../domain/value-objects/checks.js';
import { derivedOperationId } from '../../domain/value-objects/operation-ids.js';
import type { ServiceRuntime } from './runtime.js';

/**
 * FIX-SVC-007 (OD-W5-02 option B; plan D-4 to D-7): the durable record of a completion refused
 * because its conditions are not configured. The refusal itself is unchanged: the command throws
 * `SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED` (`details.ops_review` true) and the request
 * transaction rolls back. The gate marks each such refusal with its basis in a module-private map
 * (D-7: nothing reaches the client's error body); `completeWorkCommand` adds the attempt's facts
 * (the work order as read, the actor, the instant, the decision when one was recorded); and the
 * application, after the command refused and before the refusal propagates, writes one row in a
 * transaction of its own on the database the composition supplies (the decision pool, D-5). A
 * failure to record is logged at error level and never changes the answer: a refusal still refuses.
 */

/** The basis (and the Trust & Risk decision, when one was recorded) a gate refusal carries. */
interface RefusalMark {
  readonly basis: CompletionRefusalBasis;
  readonly policyDecisionId: string | null;
}

/** What the command knew when it refused. */
interface RefusalAttempt extends RefusalMark {
  readonly workOrder: Pick<WorkOrder, 'id' | 'serviceRequestId' | 'technicianId' | 'version'>;
  readonly actorUserId: string;
  readonly attemptedAt: Date;
}

const marks = new WeakMap<object, RefusalMark>();
const attempts = new WeakMap<object, RefusalAttempt>();

/** The gate's "not configured" refusal, marked with why (one call per throw site, F4). */
export function completionUnconfigured(
  basis: CompletionRefusalBasis,
  policyDecisionId: string | null = null,
): AppError {
  const error = new AppError(SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED, {
    details: { ops_review: true },
  });
  marks.set(error, Object.freeze({ basis, policyDecisionId }));
  return error;
}

/**
 * Adds the attempt's facts to a refusal worth recording and returns the error unchanged. A marked
 * gate refusal keeps its basis; the domain rule's own "not configured" over the decided values
 * (unmarked) is `CONDITIONS_INVALID`, with the decision that allowed. Anything else (a shortfall,
 * a port failure, an actor refusal) is not recorded (D-4).
 */
export function withRefusalAttempt(
  error: unknown,
  facts: Omit<RefusalAttempt, 'basis' | 'policyDecisionId'> & {
    readonly allowedDecisionId: string | null;
  },
): unknown {
  if (!isAppError(error) || error.code !== SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED.code) {
    return error;
  }
  const mark: RefusalMark = marks.get(error) ?? {
    basis: 'CONDITIONS_INVALID',
    policyDecisionId: facts.allowedDecisionId,
  };
  attempts.set(
    error,
    Object.freeze({
      ...mark,
      workOrder: Object.freeze({
        id: facts.workOrder.id,
        serviceRequestId: facts.workOrder.serviceRequestId,
        technicianId: facts.workOrder.technicianId,
        version: facts.workOrder.version,
      }),
      actorUserId: facts.actorUserId,
      attemptedAt: facts.attemptedAt,
    }),
  );
  return error;
}

/** The scope a record's id is derived in (D-6). */
const REFUSED_COMPLETION_SCOPE = 'refused-completion';

/**
 * The attempt the record belongs to (D-6): the route's `Idempotency-Key`, so a re-run or a retry of
 * the same request records once; a caller without a key falls back to its operation id. The key is
 * hashed into the id and never stored.
 */
function attemptKeyOf(input: unknown): string | undefined {
  if (!isRecord(input)) return undefined;
  if (typeof input.attemptKey === 'string' && input.attemptKey.length > 0) {
    return `key:${input.attemptKey}`;
  }
  return isUuid(input.operationId) ? `operation:${input.operationId}` : undefined;
}

/**
 * Runs `CompleteWork` and, when it refused for unconfigured conditions, records the refusal once in
 * a transaction of its own (D-5), then rethrows the same error.
 */
export async function recordingRefusedCompletion<T>(
  runtime: ServiceRuntime,
  database: Pick<Database, 'transaction'> | undefined,
  input: unknown,
  work: () => Promise<T>,
): Promise<T> {
  try {
    return await work();
  } catch (error) {
    const attempt = isRecord(error) ? attempts.get(error) : undefined;
    if (attempt !== undefined) await recordRefusal(runtime, database, input, attempt);
    throw error;
  }
}

async function recordRefusal(
  runtime: ServiceRuntime,
  database: Pick<Database, 'transaction'> | undefined,
  input: unknown,
  attempt: RefusalAttempt,
): Promise<void> {
  const key = attemptKeyOf(input);
  const fields = {
    operation: 'CompleteWork',
    aggregate_type: 'WorkOrder',
    aggregate_id: attempt.workOrder.id,
    error_code: SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED.code,
    ops_review: true,
  };
  try {
    if (database === undefined) throw new Error('no database is composed for refusal records');
    if (key === undefined) throw new Error('the attempt has no key');
    const id = derivedOperationId(
      REFUSED_COMPLETION_SCOPE,
      attempt.actorUserId,
      attempt.workOrder.id,
      key,
    );
    await database.transaction((tx) =>
      runtime.exceptions.recordRefusedCompletion(tx, {
        id,
        workOrderId: attempt.workOrder.id,
        serviceRequestId: attempt.workOrder.serviceRequestId,
        technicianId: attempt.workOrder.technicianId,
        workOrderVersion: attempt.workOrder.version,
        refusalCode: SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED.code,
        basis: attempt.basis,
        policyDecisionId: attempt.policyDecisionId,
        attemptedAt: attempt.attemptedAt,
        recordedAt: runtime.clock(),
      }),
    );
  } catch {
    try {
      runtime.logger.error('service refused completion not recorded', fields);
    } catch {
      // telemetry never fails the work
    }
  }
}
