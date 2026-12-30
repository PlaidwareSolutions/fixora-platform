import {
  type ApiFailure,
  type ApiResult,
  type AskHomeownerResponse,
  type AssignTechnicianResponse,
  type DispatchExceptionsResponse,
  type DispatchRequestResponse,
  type HomeownerContactsResponse,
  type Intent,
  type MatchCandidatesResponse,
  type MatchingResponse,
  type ServiceRequestCommandResponse,
  type TakeOverServiceRequestResponse,
  type TechniciansForRequestResponse,
  type WorkOrderListResponse,
  createCorrelation,
  createIntent,
  runCommand,
} from '@fixora/api-client';

import { repeatable } from '@fixora/staff-shell';

import { RECENT_SIGN_IN_CODE } from '../access';
import { isExpiredAnswer } from '../load-access';
import type { ReviewDeps } from '../review/review-api';
import type { ActionRefusal, ActionResult } from '../review/use-action';
import {
  assignBody,
  closeAskedBody,
  contactBody,
  emptyBody,
  escalateBody,
  takeOverBody,
} from './bodies';
import type { ContactChannel, ContactOutcome } from './contact';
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

/**
 * A read with one correlation id, the credential renewed once (FIX-OPSW-006 D-2). Shared with the
 * queue screens (FIX-OPSW-002), which pass their own refusal mapping.
 */
export function readCall<T, R extends ActionRefusal>(
  deps: DispatchDeps,
  send: (correlationId: string) => Promise<ApiResult<T>>,
  refusalOf: (failure: ApiFailure) => R,
): Promise<ActionResult<T, R>> {
  const { correlationId } = createCorrelation();
  return deps.session
    .withRenewal(() => send(correlationId), isExpiredAnswer)
    .then((answer): ActionResult<T, R> =>
      answer.ok
        ? { ok: true, data: answer.data, replayed: false }
        : { ok: false, refusal: refusalOf(answer.failure) },
    );
}

const readWith = <T>(
  deps: DispatchDeps,
  send: (correlationId: string) => Promise<ApiResult<T>>,
): Promise<DispatchResult<T>> => readCall(deps, send, dispatchRefusalOf);

/** The open exceptions: at most 50, oldest state change first, no paging. */
export const readExceptions = (
  deps: DispatchDeps,
): Promise<DispatchResult<DispatchExceptionsResponse>> =>
  readWith(deps, (correlationId) => deps.api.call('listOpenDispatchExceptions', { correlationId }));

/** One request in any state, listed or not: the workbench's only source of state and version. */
export const readRequest = (
  deps: DispatchDeps,
  requestId: string,
): Promise<DispatchResult<DispatchRequestResponse>> =>
  readWith(deps, (correlationId) =>
    deps.api.call('getDispatchRequest', { params: { requestId }, correlationId }),
  );

export const readCandidates = (
  deps: DispatchDeps,
  requestId: string,
): Promise<DispatchResult<MatchCandidatesResponse>> =>
  readWith(deps, (correlationId) =>
    deps.api.call('getMatchCandidates', { params: { requestId }, correlationId }),
  );

/**
 * One page of the technicians to choose from. Only the server's own trade and area; it is asked when a
 * person presses for it, because each page is put on record.
 */
export const readTechnicians = async (
  deps: DispatchDeps,
  requestId: string,
  after?: string,
): Promise<DispatchResult<TechniciansForRequestResponse>> => {
  const result = await readWith(deps, (correlationId) =>
    deps.api.call('listTechniciansForRequest', {
      params: { requestId },
      ...(after === undefined ? {} : { query: { after } }),
      correlationId,
    }),
  );
  // the page has just read the request, so "not found" here means that it no longer waits for a person
  return !result.ok && result.refusal.id === 'request_not_found'
    ? { ok: false, refusal: { ...result.refusal, id: 'state_changed' } }
    : result;
};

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
export const isExpiredForCommand = (answer: ApiResult<unknown>): boolean =>
  !(!answer.ok && answer.failure.kind === 'api' && answer.failure.code === RECENT_SIGN_IN_CODE) &&
  isExpiredAnswer(answer);

/**
 * One command: one `Idempotency-Key` per submission held in the draft store under `scope`, so a retry
 * of the same body reuses it and an edited body gets a new one (FIX-OPSW-006 D-2). Shared with the
 * queue screens (FIX-OPSW-002), which pass their own refusal mapping.
 */
export async function submitCommand<T, R extends ActionRefusal>(
  deps: DispatchDeps,
  scope: string,
  body: unknown,
  send: (intent: Intent) => Promise<ApiResult<T>>,
  refusalOf: (failure: ApiFailure) => R,
  /** How often one press may send its request; the runner's own number when left out. */
  attempts?: number,
): Promise<ActionResult<T, R>> {
  const intent = deps.drafts.intentFor(scope, JSON.stringify(body), () => createIntent());
  const bound = deps.session.bind();
  const outcome = await runCommand(
    (attempt) => bound.withRenewal(() => send(attempt), isExpiredForCommand),
    {
      intent,
      ...(attempts === undefined ? {} : { attempts }),
      ...(deps.sleep === undefined ? {} : { sleep: deps.sleep }),
      stillCurrent: bound.current,
    },
  );
  if (outcome.ok) {
    deps.drafts.forgetIntent(scope);
    return { ok: true, data: outcome.data, replayed: outcome.replayed };
  }
  if (outcome.state === 'aborted') deps.drafts.forgetIntent(scope);
  else deps.drafts.recordFailure(scope, outcome.failure);
  return { ok: false, refusal: refusalOf(outcome.failure) };
}

const submit = <T>(
  deps: DispatchDeps,
  scope: string,
  body: unknown,
  send: (intent: Intent) => Promise<ApiResult<T>>,
): Promise<DispatchResult<T>> => submitCommand(deps, scope, body, send, dispatchRefusalOf);

/**
 * One of the steps the server takes only from the state it needs, so a second run is refused. `about`
 * is what it asks for beyond the request and the step, which `scope` names.
 */
const step = <T>(
  deps: DispatchDeps,
  scope: string,
  about: unknown,
  body: unknown,
  send: (intent: Intent) => Promise<ApiResult<T>>,
): Promise<DispatchResult<T>> =>
  repeatable(deps.drafts, { scope, about }, send, (watched) => submit(deps, scope, body, watched));

export const keyed = (intent: Intent) => ({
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
  return step(deps, `${scope}:start-matching`, null, body, (intent) =>
    deps.api.call('startMatching', { params: { requestId }, body, ...keyed(intent) }),
  );
}

export function generateCandidates(
  deps: DispatchDeps,
  scope: string,
  requestId: string,
): Promise<DispatchResult<MatchingResponse>> {
  const body = emptyBody();
  return step(deps, `${scope}:generate-candidates`, null, body, (intent) =>
    deps.api.call('generateMatchCandidates', { params: { requestId }, body, ...keyed(intent) }),
  );
}

/**
 * Its key is kept after a lost answer: a second run is refused while an offer is live, but it makes
 * another where the policy allows more than one, and once the first one was declined it goes to the
 * next technician. A replay is told as such; only a press after it is a new request.
 */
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
  return step(deps, `${scope}:escalate`, null, body, (intent) =>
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
  return step(deps, `${scope}:assign`, technicianId, body, (intent) =>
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

/** Where the key of a try is kept. */
export const contactIntent = (scope: string): string => `${scope}:record-contact`;

/**
 * The one question to the customer in the app (G-ID-009-4). It carries no words: the customer's page holds
 * them. The server refuses a second one while the first is open, so a lost answer keeps no key.
 */
export function askCustomer(
  deps: DispatchDeps,
  scope: string,
  requestId: string,
): Promise<DispatchResult<AskHomeownerResponse>> {
  const body = emptyBody();
  return step(deps, `${scope}:ask-customer`, null, body, (intent) =>
    deps.api.call('askHomeowner', { params: { requestId }, body, ...keyed(intent) }),
  );
}

/**
 * One try to reach the customer (G-FUL-002-1, Q7a). Its key is kept after a lost answer, as for an
 * offer: a second run would write a second try, so the next press asks for the same one again.
 */
export function recordContact(
  deps: DispatchDeps,
  scope: string,
  requestId: string,
  channel: ContactChannel,
  outcome: ContactOutcome,
): Promise<DispatchResult<HomeownerContactsResponse>> {
  const body = contactBody(channel, outcome);
  return submit(deps, contactIntent(scope), body, (intent) =>
    deps.api.call('recordHomeownerContact', { params: { requestId }, body, ...keyed(intent) }),
  );
}

/** A staff power action, as the takeover: the server asks for a sign-in within 15 minutes. */
export function closeBecauseAsked(
  deps: DispatchDeps,
  scope: string,
  requestId: string,
  expectedVersion: number,
): Promise<DispatchResult<HomeownerContactsResponse>> {
  const body = closeAskedBody(expectedVersion);
  return submit(deps, `${scope}:close-asked`, body, (intent) =>
    deps.api.call('closeServiceRequestBeforeWork', {
      params: { requestId },
      body,
      ...keyed(intent),
    }),
  );
}
