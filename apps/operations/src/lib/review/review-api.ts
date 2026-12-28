import {
  type ApiClient,
  type ApiResult,
  type CaseTransitionResponse,
  type DiagnosticEvidenceResponse,
  type HeldCasesResponse,
  type HumanReviewQueueResponse,
  type HumanReviewResponse,
  type SafetyAnswersResponse,
  type Intent,
  createCorrelation,
  createIntent,
  runCommand,
} from '@fixora/api-client';
import type { SessionController } from '@fixora/auth-client';

import type { DraftStore } from '@fixora/staff-shell';
import { readTrades } from '../credentials/credential-api';
import { isExpiredAnswer } from '../load-access';
import { closeBody, completeBody, concludeBody, versionBody } from './bodies';
import { refusalOf } from './refusals';
import type { ActionResult } from './use-action';

/**
 * Every call the review screens make (FIX-OPSW-005 D6): the generated client only, the credential
 * renewed once through the session controller, and one `Idempotency-Key` per submission. A read has
 * no key; a command takes the key of its submission from the draft store, so a retry of the same body
 * reuses it (the runner also retries a timeout, a network failure, a 429 and a 503 with it) and an
 * edited body gets a new one. `AUTH_MULTI_FACTOR_REQUIRED` is not renewed (it is not an expired
 * session). The result is a success or a `Refusal`; no server prose reaches a screen.
 */

export interface ReviewDeps {
  readonly api: ApiClient;
  /** `bind` is required: each submission is bound to its person (G-CMD-RETRY-PERSON-1). */
  readonly session: Pick<SessionController, 'withRenewal' | 'bind'>;
  readonly drafts: DraftStore;
  /** Test seam: the wait between retries. */
  readonly sleep?: (ms: number) => Promise<void>;
}

export type ReviewResult<T> = ActionResult<T>;

function readWith<T>(deps: ReviewDeps, send: (correlationId: string) => Promise<ApiResult<T>>) {
  const { correlationId } = createCorrelation();
  return deps.session
    .withRenewal(() => send(correlationId), isExpiredAnswer)
    .then((answer): ReviewResult<T> =>
      answer.ok
        ? { ok: true, data: answer.data, replayed: false }
        : { ok: false, refusal: refusalOf(answer.failure) },
    );
}

export const readQueue = (deps: ReviewDeps): Promise<ReviewResult<HumanReviewQueueResponse>> =>
  readWith(deps, (correlationId) => deps.api.call('listHumanReviewQueue', { correlationId }));

export const readHeld = (deps: ReviewDeps): Promise<ReviewResult<HeldCasesResponse>> =>
  readWith(deps, (correlationId) => deps.api.call('listHeldCases', { correlationId }));

/** The evidence read: the server audits every call, so the screen calls it on a click only. */
export const readEvidence = (
  deps: ReviewDeps,
  diagnosticId: string,
): Promise<ReviewResult<DiagnosticEvidenceResponse>> =>
  readWith(deps, (correlationId) =>
    deps.api.call('getDiagnosticEvidence', { params: { diagnosticId }, correlationId }),
  );

/** The safety questions of the case and what was answered; audited, and read when the page opens. */
export const readSafetyAnswers = (
  deps: ReviewDeps,
  diagnosticId: string,
): Promise<ReviewResult<SafetyAnswersResponse>> =>
  readWith(deps, (correlationId) =>
    deps.api.call('getSafetyAnswers', { params: { diagnosticId }, correlationId }),
  );

/** The codes a result may name now: a retired trade is not bookable, so it is not offered. */
export const readBookableTrades = async (
  deps: ReviewDeps,
): Promise<{ readonly ok: true; readonly data: readonly string[] } | { readonly ok: false }> => {
  const answer = await readTrades(deps);
  if (!answer.ok) return { ok: false };
  const codes = answer.data.trades
    .filter((trade) => trade.retired_at === null)
    .map((trade) => trade.trade_code);
  return { ok: true, data: codes };
};

async function submit<T>(
  deps: ReviewDeps,
  scope: string,
  body: unknown,
  send: (intent: Intent) => Promise<ApiResult<T>>,
): Promise<ReviewResult<T>> {
  const intent = deps.drafts.intentFor(scope, JSON.stringify(body), () => createIntent());
  // G-CMD-RETRY-PERSON-1: a retry after a person change or a sign-out during the wait is not sent
  const bound = deps.session.bind();
  const outcome = await runCommand(
    (attempt) => bound.withRenewal(() => send(attempt), isExpiredAnswer),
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
  // the person may have changed: this key and body are never sent again, for anyone
  if (outcome.state === 'aborted') deps.drafts.forgetIntent(scope);
  return { ok: false, refusal: refusalOf(outcome.failure) };
}

const keyed = (intent: Intent) => ({
  idempotencyKey: intent.idempotencyKey,
  correlationId: intent.correlationId,
});

export function routeHeldCase(
  deps: ReviewDeps,
  diagnosticId: string,
  expectedVersion: number,
): Promise<ReviewResult<CaseTransitionResponse>> {
  const body = versionBody(expectedVersion);
  return submit(deps, `route:${diagnosticId}`, body, (intent) =>
    deps.api.call('routeHeldCaseToReview', { params: { diagnosticId }, body, ...keyed(intent) }),
  );
}

export function startReview(
  deps: ReviewDeps,
  reviewId: string,
  expectedVersion: number,
): Promise<ReviewResult<HumanReviewResponse>> {
  const body = versionBody(expectedVersion);
  return submit(deps, `review-${reviewId}:start`, body, (intent) =>
    deps.api.call('startHumanReview', { params: { reviewId }, body, ...keyed(intent) }),
  );
}

export function completeReview(
  deps: ReviewDeps,
  reviewId: string,
  input: {
    readonly expectedVersion: number;
    readonly outcome: 'RESULT_READY' | 'MORE_EVIDENCE_REQUIRED';
    readonly notes: string;
  },
): Promise<ReviewResult<HumanReviewResponse>> {
  const body = completeBody(input.expectedVersion, input.outcome, input.notes);
  return submit(deps, `review-${reviewId}:${input.outcome}`, body, (intent) =>
    deps.api.call('completeHumanReview', { params: { reviewId }, body, ...keyed(intent) }),
  );
}

export function closeReview(
  deps: ReviewDeps,
  reviewId: string,
  input: {
    readonly expectedVersion: number;
    readonly guidanceId: string;
    readonly guidanceVersion: number;
  },
): Promise<ReviewResult<CaseTransitionResponse>> {
  const body = closeBody(input.expectedVersion, input.guidanceId, input.guidanceVersion);
  return submit(deps, `review-${reviewId}:close`, body, (intent) =>
    deps.api.call('closeWithSafetyGuidance', { params: { reviewId }, body, ...keyed(intent) }),
  );
}

export function concludeReview(
  deps: ReviewDeps,
  reviewId: string,
  input: {
    readonly expectedVersion: number;
    readonly code: string;
    /** A trade's code, or `NO_TRADE`. */
    readonly trade: string;
    readonly scopeSummary: string;
    readonly notes: string;
  },
): Promise<ReviewResult<CaseTransitionResponse>> {
  const body = concludeBody(
    input.expectedVersion,
    input.code,
    input.trade,
    input.scopeSummary,
    input.notes,
  );
  return submit(deps, `review-${reviewId}:conclude`, body, (intent) =>
    deps.api.call('concludeHeldCaseWithResult', {
      params: { reviewId },
      body,
      ...keyed(intent),
    }),
  );
}
