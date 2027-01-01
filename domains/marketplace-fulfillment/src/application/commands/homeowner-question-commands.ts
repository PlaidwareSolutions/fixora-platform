import type { Transaction } from '@fixora/platform-database';

import { type ServiceRequestDto, toServiceRequestDto } from '../../domain/aggregates/dto.js';
import type { ServiceRequest } from '../../domain/aggregates/model.js';
import { precondition } from '../../domain/state-machines/common.js';
import {
  type HomeownerQuestion,
  QUESTION_ASKED,
  QUESTION_KEEP_LOOKING,
  questionsOf,
} from '../../domain/value-objects/homeowner-contact.js';
import { requireIndependent } from './close-before-work-commands.js';
import type { ServiceRequestResult } from './request-commands.js';
import {
  type CommandResult,
  type FulfillmentRuntime,
  type UserActor,
  actorNotPermitted,
  claimOf,
  claimOperation,
  handOver,
  observed,
  readId,
  requestInvalid,
  userActor,
} from './runtime.js';
import { loadRequest } from './takeover-commands.js';

/**
 * G-ID-009-4, step 1: staff ask the homeowner, in the app, if Fixora should go on looking. The question is
 * fixed and never carried in the data; the one stored answer is "keep looking". A "no" is the homeowner's own
 * `CancelServiceRequest`: there is no second way to cancel, and silence closes nothing and is no try.
 *
 * Both are attempts of the request (`MANUAL`, so a person is named): the question under the staff
 * member's id, the answer under the requester's. Both move the version of the request, so two staff
 * members at once make one question, and a close that did not see the answer is refused.
 */
export interface HomeownerQuestionDto {
  readonly asked_at: string;
  readonly answered_at: string | null;
  /** Whether the homeowner can still answer it. */
  readonly open: boolean;
}

export interface AskHomeownerResult {
  readonly request: ServiceRequestDto;
  readonly homeowner_question: HomeownerQuestionDto;
}

export interface AskHomeownerInput {
  readonly actor: unknown;
  readonly operationId: string;
  readonly requestId: string;
}

export interface AnswerHomeownerQuestionInput {
  readonly actor: unknown;
  readonly operationId: string;
  readonly requestId: string;
  readonly questionId: string;
  readonly answer: unknown;
}

const questionsOfRequest = async (
  runtime: FulfillmentRuntime,
  tx: Transaction,
  requestId: string,
): Promise<readonly HomeownerQuestion[]> =>
  questionsOf(await runtime.attempts.listAttempts(tx, requestId));

const isOpen = (request: ServiceRequest, question: HomeownerQuestion): boolean =>
  question.open && request.state === 'MANUAL_DISPATCH';

const toDto = (request: ServiceRequest, question: HomeownerQuestion): HomeownerQuestionDto =>
  Object.freeze({
    asked_at: question.askedAt.toISOString(),
    answered_at: question.answeredAt?.toISOString() ?? null,
    open: isOpen(request, question),
  });

/** What staff read: the last question since the request last came to a person. Never who asked. */
export function lastQuestionOf(
  request: ServiceRequest,
  questions: readonly HomeownerQuestion[],
): HomeownerQuestionDto | undefined {
  const last = questions.at(-1);
  return last?.current === true ? toDto(request, last) : undefined;
}

/** The question this request waits on, for the person who may answer it. */
export async function openQuestion(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  request: ServiceRequest,
): Promise<HomeownerQuestion | undefined> {
  if (request.state !== 'MANUAL_DISPATCH') return undefined;
  return (await questionsOfRequest(runtime, tx, request.id)).findLast((one) => one.open);
}

/** The one writing of either command: the version moves, one attempt, one audit row. */
async function append(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  actor: UserActor,
  request: ServiceRequest,
  entry: { readonly code: string; readonly action: string; readonly authority: string },
): Promise<ServiceRequest> {
  const saved = await runtime.requests.saveServiceRequest(tx, claimOf(request));
  await runtime.attempts.appendAttempt(tx, {
    serviceRequestId: request.id,
    mode: 'MANUAL',
    outcomeCode: entry.code,
    actorUserId: actor.userId,
    attemptedAt: runtime.clock(),
  });
  await runtime.audit(tx, {
    actor: { type: 'user', id: actor.userId },
    action: entry.action,
    resource: { type: 'service_request', id: request.id },
    reason: entry.code,
    before: { state: request.state, version: request.version },
    after: { state: saved.state, version: saved.version, authority: entry.authority },
  });
  return saved;
}

async function asked(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  requestId: string,
): Promise<AskHomeownerResult> {
  const request = await loadRequest(runtime, tx, requestId);
  const last = (await questionsOfRequest(runtime, tx, requestId)).at(-1);
  if (last === undefined) throw new Error('AskHomeowner: the question just asked cannot be read');
  return Object.freeze({
    request: toServiceRequestDto(request),
    homeowner_question: toDto(request, last),
  });
}

export async function askHomeowner(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  input: AskHomeownerInput,
): Promise<CommandResult<AskHomeownerResult>> {
  const operation = 'AskHomeowner';
  const actor = userActor(input.actor, operation);
  const requestId = readId(input.requestId, 'requestId');
  readId(input.operationId, 'operationId');
  return observed(runtime, operation, requestId, async () => {
    // the homeowner would read placeholder text: refused wherever placeholders are, as in Production
    if (!runtime.acceptPlaceholderValues) throw precondition('QUESTION_WORDING_NOT_SET');
    const aggregate = { type: 'ServiceRequest', id: requestId } as const;
    if (!(await claimOperation(runtime, tx, aggregate, input.operationId, operation))) {
      return {
        outcome: 'unchanged',
        aggregateId: requestId,
        data: await asked(runtime, tx, requestId),
      };
    }
    const request = await loadRequest(runtime, tx, requestId);
    if (request.state !== 'MANUAL_DISPATCH') throw precondition('REQUEST_NOT_MANUAL_DISPATCH');
    await requireIndependent(runtime, tx, actor, request);
    if ((await openQuestion(runtime, tx, request)) !== undefined) {
      throw precondition('QUESTION_OPEN');
    }
    await append(runtime, tx, actor, request, {
      code: QUESTION_ASKED,
      action: 'service_request.ask_homeowner',
      authority: 'dispatch.assign',
    });
    // part 2: no state moves; the record is what tells Engagement that a question waits
    const asking = {
      aggregate: 'ServiceRequest',
      operation: 'askHomeowner',
      aggregateId: requestId,
      versionRead: request.version,
      from: request.state,
      to: request.state,
    };
    await handOver(runtime, tx, operation, [asking], actor);
    return {
      outcome: 'changed',
      aggregateId: requestId,
      data: await asked(runtime, tx, requestId),
    };
  });
}

export async function answerHomeownerQuestion(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  input: AnswerHomeownerQuestionInput,
): Promise<CommandResult<ServiceRequestResult>> {
  const operation = 'AnswerHomeownerQuestion';
  const actor = userActor(input.actor, operation);
  const requestId = readId(input.requestId, 'requestId');
  readId(input.operationId, 'operationId');
  const questionId = readId(input.questionId, 'questionId');
  if (input.answer !== 'KEEP_LOOKING') throw requestInvalid(['answer']);
  const result = (outcome: 'changed' | 'unchanged', request: ServiceRequest) =>
    ({
      outcome,
      aggregateId: requestId,
      data: Object.freeze({ request: toServiceRequestDto(request) }),
    }) as const;
  return observed(runtime, operation, requestId, async () => {
    const request = await loadRequest(runtime, tx, requestId);
    // the plan's order of checks: the first that applies decides, and each refusal writes nothing
    if (request.requesterUserId !== actor.userId) throw actorNotPermitted();
    const question = (await questionsOfRequest(runtime, tx, requestId)).find(
      (one) => one.id === questionId,
    );
    if (question === undefined) throw precondition('QUESTION_NOT_FOUND');
    // the same answer again, whatever became of the request since
    if (question.answeredAt !== null) return result('unchanged', request);
    if (request.state !== 'MANUAL_DISPATCH') throw precondition('REQUEST_NOT_MANUAL_DISPATCH');
    if (!question.open) throw precondition('QUESTION_OVER');
    const aggregate = { type: 'ServiceRequest', id: requestId } as const;
    if (!(await claimOperation(runtime, tx, aggregate, input.operationId, operation))) {
      return result('unchanged', request);
    }
    const saved = await append(runtime, tx, actor, request, {
      code: QUESTION_KEEP_LOOKING,
      action: 'service_request.answer_homeowner_question',
      authority: 'service-request.cancel',
    });
    return result('changed', saved);
  });
}
