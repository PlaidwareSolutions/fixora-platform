import {
  type ApiResult,
  type AssignTechnicianResponse,
  type DispatchExceptionsResponse,
  type Intent,
  type MatchCandidatesResponse,
  type MatchingResponse,
  type ServiceRequestCommandResponse,
  type TakeOverServiceRequestResponse,
  type WorkOrderListResponse,
  createCorrelation,
  createIntent,
  runCommand,
} from '@fixora/api-client';

import { RECENT_SIGN_IN_CODE } from '../access';
import { isExpiredAnswer } from '../load-access';
import type { ReviewDeps } from '../review/review-api';
import type { ActionResult } from '../review/use-action';
import { assignBody, emptyBody, escalateBody, takeOverBody } from './bodies';
import { type DispatchRefusal, dispatchRefusalOf } from './refusals';

/**
 * Every call the dispatch screens make (FIX-OPSW-006 D-2), with the mechanics of the review and
 * credential screens: the generated client only, the credential renewed once through the session
 * controller, and one `Idempotency-Key` per submission held in the in-memory draft store, so a retry
 * of the same body reuses it and an edited body gets a new one. A retry after a person change or a
 * sign-out is not sent (G-CMD-RETRY-PERSON-1). No server prose reaches a screen.
 */

export type DispatchDeps = ReviewDeps;
export type DispatchResult<T> = ActionResult<T, DispatchRefusal>;

function readWith<T>(
  deps: DispatchDeps,
  send: (correlationId: string) => Promise<ApiResult<T>>,
): Promise<DispatchResult<T>> {
  const { correlationId } = createCorrelation();
  return deps.session
    .withRenewal(() => send(correlationId), isExpiredAnswer)
    .then((answer): DispatchResult<T> =>
      answer.ok
        ? { ok: true, data: answer.data, replayed: false }
        : { ok: false, refusal: dispatchRefusalOf(answer.failure) },
    );
}

/** The open exceptions: at most 50, oldest state change first, no paging (G-OPSW-006-2). */
export const readExceptions = (
  deps: DispatchDeps,
): Promise<DispatchResult<DispatchExceptionsResponse>> =>
  readWith(deps, (correlationId) => deps.api.call('listOpenDispatchExceptions', { correlationId }));

export const readCandidates = (
  deps: DispatchDeps,
  requestId: string,
): Promise<DispatchResult<MatchCandidatesResponse>> =>
  readWith(deps, (correlationId) =>
    deps.api.call('getMatchCandidates', { params: { requestId }, correlationId }),
  );

export const readWorkOrders = (
  deps: DispatchDeps,
  requestId: string,
): Promise<DispatchResult<WorkOrderListResponse>> =>
  readWith(deps, (correlationId) =>
    deps.api.call('listWorkOrdersForServiceRequestAsStaff', {
      params: { requestId },
      correlationId,
    }),
  );

/**
 * Renewing the same session does not make a sign-in recent (FIX-MGMT-001 D10): the takeover's
 * refusal is not an expired credential, so it is answered by the step-up (D-8), not by a renewal and
 * a resend.
 */
const isExpiredForCommand = (answer: ApiResult<unknown>): boolean =>
  !(!answer.ok && answer.failure.kind === 'api' && answer.failure.code === RECENT_SIGN_IN_CODE) &&
  isExpiredAnswer(answer);

async function submit<T>(
  deps: DispatchDeps,
  scope: string,
  body: unknown,
  send: (intent: Intent) => Promise<ApiResult<T>>,
): Promise<DispatchResult<T>> {
  const intent = deps.drafts.intentFor(scope, JSON.stringify(body), () => createIntent());
  const bound = deps.session.bind();
  const outcome = await runCommand(
    (attempt) => bound.withRenewal(() => send(attempt), isExpiredForCommand),
    {
      intent,
      ...(deps.sleep === undefined ? {} : { sleep: deps.sleep }),
      stillCurrent: bound.current,
    },
  );
  if (outcome.ok) {
    deps.drafts.forgetIntent(scope);
    return { ok: true, data: outcome.data, replayed: outcome.replayed };
  }
  if (outcome.state === 'aborted') deps.drafts.forgetIntent(scope);
  return { ok: false, refusal: dispatchRefusalOf(outcome.failure) };
}

const keyed = (intent: Intent) => ({
  idempotencyKey: intent.idempotencyKey,
  correlationId: intent.correlationId,
});

/** The draft scope of one request's workbench: every key and field of it starts with this. */
export const dispatchScope = (requestId: string): string => `dispatch-${requestId}`;

export function startMatching(
  deps: DispatchDeps,
  scope: string,
  requestId: string,
): Promise<DispatchResult<ServiceRequestCommandResponse>> {
  const body = emptyBody();
  return submit(deps, `${scope}:start-matching`, body, (intent) =>
    deps.api.call('startMatching', { params: { requestId }, body, ...keyed(intent) }),
  );
}

export function generateCandidates(
  deps: DispatchDeps,
  scope: string,
  requestId: string,
): Promise<DispatchResult<MatchingResponse>> {
  const body = emptyBody();
  return submit(deps, `${scope}:generate-candidates`, body, (intent) =>
    deps.api.call('generateMatchCandidates', { params: { requestId }, body, ...keyed(intent) }),
  );
}

export function offerJob(
  deps: DispatchDeps,
  scope: string,
  requestId: string,
): Promise<DispatchResult<MatchingResponse>> {
  const body = emptyBody();
  return submit(deps, `${scope}:offer`, body, (intent) =>
    deps.api.call('offerJob', { params: { requestId }, body, ...keyed(intent) }),
  );
}

export function escalate(
  deps: DispatchDeps,
  scope: string,
  requestId: string,
  reasonCode: string,
): Promise<DispatchResult<ServiceRequestCommandResponse>> {
  const body = escalateBody(reasonCode);
  return submit(deps, `${scope}:escalate`, body, (intent) =>
    deps.api.call('escalateManualDispatch', { params: { requestId }, body, ...keyed(intent) }),
  );
}

export function assignTechnician(
  deps: DispatchDeps,
  scope: string,
  requestId: string,
  technicianId: string,
): Promise<DispatchResult<AssignTechnicianResponse>> {
  const body = assignBody(technicianId);
  return submit(deps, `${scope}:assign`, body, (intent) =>
    deps.api.call('assignTechnician', { params: { requestId }, body, ...keyed(intent) }),
  );
}

/** A staff power action (FIX-FUL-008; ADR-0014): the server asks for a sign-in within 15 minutes. */
export function takeOver(
  deps: DispatchDeps,
  scope: string,
  requestId: string,
  expectedVersion: number,
  reasonCode: string,
): Promise<DispatchResult<TakeOverServiceRequestResponse>> {
  const body = takeOverBody(expectedVersion, reasonCode);
  return submit(deps, `${scope}:take-over`, body, (intent) =>
    deps.api.call('takeOverServiceRequest', { params: { requestId }, body, ...keyed(intent) }),
  );
}
