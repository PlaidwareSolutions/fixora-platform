import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import type { DiagnosticCase, HumanReview } from '../../domain/aggregates/model.js';
import {
  DIAGNOSIS_CASE_NOT_FOUND,
  DIAGNOSIS_REVIEW_NOT_FOUND,
} from '../../domain/errors/diagnosis-errors.js';
import { isText } from '../../domain/value-objects/checks.js';
import { type AnalysisOutcome, isAnalysisOutcome } from '../../domain/value-objects/vocabulary.js';
import { type HumanReviewResponse, toReviewResponse } from '../queries/dto.js';
import { humanReviewCompletedEvent, moreEvidenceRequestedEvent } from './diagnosis-events.js';
import {
  type DiagnosisRuntime,
  assertUserActor,
  auditActor,
  eventContext,
  observed,
  publish,
  readBody,
  readId,
  requestInvalid,
} from './runtime.js';
import { checkVersion } from './case-commands.js';
import type { CommandResult, UserCommandBase } from './command-types.js';
import { isIndependentOfCase, requireIndependentReviewer } from './reviewer-independence.js';

/** A reviewer (a `platform_admin` in Wave 2) acting on one review; the route authorised it. */
export interface ReviewCommandInput extends UserCommandBase {
  readonly reviewId: string;
  readonly body: unknown;
}

const MAX_NOTES = 4000;

async function reviewCase(runtime: DiagnosisRuntime, tx: Transaction, reviewId: string) {
  const review = await runtime.reviews.loadReview(tx, readId(reviewId, 'review_id'));
  if (review === undefined) throw new AppError(DIAGNOSIS_REVIEW_NOT_FOUND);
  const aggregate = await runtime.cases.loadCase(tx, review.diagnosticCaseId);
  if (aggregate === undefined) throw new AppError(DIAGNOSIS_CASE_NOT_FOUND);
  return { review, aggregate };
}

const TAKE_OVER_RECORD = 'TakeOverHumanReview';

/**
 * `StartHumanReview` (extra, internal; proposed amendment A-6). Whoever starts a review must be
 * independent of the case (A-57). On a review already under way it does one more thing: when the
 * reviewer it names is not independent, an independent one takes their place, so that the case can be
 * decided. A review with an independent reviewer is never taken from them.
 */
export async function startHumanReview(
  runtime: DiagnosisRuntime,
  tx: Transaction,
  input: ReviewCommandInput,
): Promise<CommandResult<HumanReviewResponse>> {
  const actor = assertUserActor(input.actor, 'StartHumanReview');
  return observed(runtime, 'StartHumanReview', input.reviewId, async () => {
    const body = readBody(input.body, ['expected_version']);
    const { review, aggregate } = await reviewCase(runtime, tx, input.reviewId);
    await checkVersion(runtime, tx, aggregate, body.expected_version, input.operationId);
    await requireIndependentReviewer(runtime, aggregate.case, actor.userId);
    const replaced = await replacedReviewer(
      runtime,
      tx,
      aggregate.case,
      review,
      input,
      actor.userId,
    );
    const started = await runtime.transitions.run(tx, {
      caseId: aggregate.case.id,
      operationId: input.operationId,
      expectedVersion: aggregate.case.version,
      command:
        replaced === undefined
          ? { operation: 'startHumanReview', reviewId: review.id, reviewerUserId: actor.userId }
          : {
              operation: 'takeOverHumanReview',
              reviewId: review.id,
              reviewerUserId: actor.userId,
              replacedUserId: replaced,
            },
    });
    const after = await runtime.reviews.loadReview(tx, review.id);
    if (after === undefined) throw new AppError(DIAGNOSIS_REVIEW_NOT_FOUND);
    if (replaced === undefined) {
      await runtime.audit(tx, {
        actor: auditActor(actor),
        action: 'diagnostic-review.start',
        resource: { type: 'human_review', id: review.id },
        after: { status: after.status, version: after.version },
      });
    } else if (!started.replayed) {
      await runtime.audit(tx, {
        actor: auditActor(actor),
        action: 'diagnostic-review.take-over',
        resource: { type: 'human_review', id: review.id },
        reason: 'REVIEWER_NOT_INDEPENDENT',
        before: { reviewer_user_id: replaced, version: review.version },
        after: { reviewer_user_id: actor.userId, status: after.status, version: after.version },
      });
    }
    return {
      outcome: 'changed',
      aggregateId: review.id,
      data: toReviewResponse(after, started.aggregate.case.version),
    };
  });
}

/** The named reviewer whose place the actor takes; `undefined` when this is an ordinary start. */
async function replacedReviewer(
  runtime: DiagnosisRuntime,
  tx: Transaction,
  diagnosticCase: DiagnosticCase,
  review: HumanReview,
  input: ReviewCommandInput,
  actorUserId: string,
): Promise<string | undefined> {
  const named = review.reviewerUserId;
  // a retry of a finished take-over is replayed as one: by now the review names the actor
  const recorded = await runtime.cases.getOperationCommand(
    tx,
    diagnosticCase.id,
    input.operationId,
  );
  if (recorded !== undefined) {
    return recorded === TAKE_OVER_RECORD ? (named ?? actorUserId) : undefined;
  }
  if (review.status !== 'IN_PROGRESS' || named === null || named === actorUserId) return undefined;
  return (await isIndependentOfCase(runtime, diagnosticCase, named)) ? undefined : named;
}

async function complete(
  runtime: DiagnosisRuntime,
  tx: Transaction,
  name: string,
  input: ReviewCommandInput,
  forced: AnalysisOutcome | undefined,
): Promise<CommandResult<HumanReviewResponse>> {
  const actor = assertUserActor(input.actor, name);
  return observed(runtime, name, input.reviewId, async () => {
    const body = readBody(input.body, ['expected_version', 'outcome', 'notes']);
    const outcome = forced ?? body.outcome;
    if (!isAnalysisOutcome(outcome) || (forced !== undefined && body.outcome !== undefined)) {
      throw requestInvalid(['outcome']);
    }
    const notes = body.notes === undefined ? null : body.notes;
    if (notes !== null && !isText(notes, MAX_NOTES)) throw requestInvalid(['notes']);
    const { review, aggregate } = await reviewCase(runtime, tx, input.reviewId);
    await checkVersion(runtime, tx, aggregate, body.expected_version, input.operationId);
    await requireIndependentReviewer(runtime, aggregate.case, actor.userId);
    const done = await runtime.transitions.run(tx, {
      caseId: aggregate.case.id,
      operationId: input.operationId,
      expectedVersion: aggregate.case.version,
      command: {
        operation: 'completeHumanReview',
        reviewId: review.id,
        outcome,
        notes: notes,
        completedAt: runtime.clock(),
      },
    });
    const after = done.review ?? (await runtime.reviews.loadReview(tx, review.id));
    if (after === undefined) throw new AppError(DIAGNOSIS_REVIEW_NOT_FOUND);
    if (!done.replayed) {
      await runtime.audit(tx, {
        actor: auditActor(actor),
        action: 'diagnostic-review.complete',
        resource: { type: 'human_review', id: review.id },
        after: { outcome, case_status: done.aggregate.case.status },
      });
      const context = eventContext(actor, done.aggregate.case.updatedAt);
      await publish(runtime, tx, [
        humanReviewCompletedEvent(context, done.aggregate.case, after),
        ...(done.aggregate.case.status === 'DRAFT'
          ? [
              moreEvidenceRequestedEvent(context, done.aggregate.case, {
                requestedBy: 'HUMAN_REVIEW' as const,
                analysisId: after.aiAnalysisId,
                reviewId: after.id,
              }),
            ]
          : []),
      ]);
    }
    return {
      outcome: 'changed',
      aggregateId: review.id,
      data: toReviewResponse(after, done.aggregate.case.version),
    };
  });
}

/** `CompleteHumanReview`: any outcome the state machine can route; the others are refused (D-5). */
export const completeHumanReview = (
  runtime: DiagnosisRuntime,
  tx: Transaction,
  input: ReviewCommandInput,
) => complete(runtime, tx, 'CompleteHumanReview', input, undefined);

/** `RequestMoreEvidence`: the review completes with `MORE_EVIDENCE_REQUIRED`, returning the case to capture. */
export const requestMoreEvidence = (
  runtime: DiagnosisRuntime,
  tx: Transaction,
  input: ReviewCommandInput,
) => complete(runtime, tx, 'RequestMoreEvidence', input, 'MORE_EVIDENCE_REQUIRED');
