import type {
  OpsCaseCommandResponse,
  OpsQueueCasePageResponse,
  OpsQueueListResponse,
} from '@fixora/api-client';

import { type DispatchDeps, keyed, readCall, submitCommand } from '../dispatch/dispatch-api';
import type { ActionResult } from '../review/use-action';
import { QUEUE_PAGE_SIZE, type QueueFilters } from './filters';
import { type QueueRefusal, queueRefusalOf } from './refusals';

/**
 * Every call the queue screens make (FIX-OPSW-002 D-3 to D-5), with the dispatch screens' mechanics:
 * the generated client only, the credential renewed once through the session controller, and one
 * `Idempotency-Key` per submission held in the in-memory draft store. No server prose reaches a screen.
 */

export type QueueDeps = DispatchDeps;
export type QueueResult<T> = ActionResult<T, QueueRefusal>;

/** Every queue with its counts, the caller's own among them (D-2). */
export const readQueues = (deps: QueueDeps): Promise<QueueResult<OpsQueueListResponse>> =>
  readCall(
    deps,
    (correlationId) => deps.api.call('listOpsQueues', { correlationId }),
    queueRefusalOf,
  );

/** One queue's page for the filters, at most `QUEUE_PAGE_SIZE` cases (G-OPSW-002-1). */
export const readQueueCases = (
  deps: QueueDeps,
  queueId: string,
  filters: QueueFilters,
): Promise<QueueResult<OpsQueueCasePageResponse>> =>
  readCall(
    deps,
    (correlationId) =>
      deps.api.call('listOpsQueueCases', {
        params: { queueId },
        query: { limit: QUEUE_PAGE_SIZE, ...filters },
        correlationId,
      }),
    queueRefusalOf,
  );

/** The draft scope of one queue page: every key of it starts with this. */
export const queueScope = (queueId: string): string => `queue-${queueId}`;

/**
 * Take (D-5): assign the case to the signed-in person at the version the page read. The assignee is
 * the shell's own user id; assigning to another person is FIX-OPSW-010.
 */
export function takeCase(
  deps: QueueDeps,
  scope: string,
  caseId: string,
  userId: string,
  version: number,
): Promise<QueueResult<OpsCaseCommandResponse>> {
  const body = { assignee_user_id: userId, expected_version: version };
  return submitCommand(
    deps,
    `${scope}:take:${caseId}`,
    body,
    (intent) => deps.api.call('assignOpsCase', { params: { caseId }, body, ...keyed(intent) }),
    queueRefusalOf,
  );
}
