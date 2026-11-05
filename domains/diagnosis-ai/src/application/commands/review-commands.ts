import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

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

/** `StartHumanReview` (extra, internal; proposed amendment A-6). */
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
    const started = await runtime.transitions.run(tx, {
      caseId: aggregate.case.id,
      operationId: input.operationId,
      expectedVersion: aggregate.case.version,
      command: { operation: 'startHumanReview', reviewId: review.id, reviewerUserId: actor.userId },
    });
    const after = await runtime.reviews.loadReview(tx, review.id);
    if (after === undefined) throw new AppError(DIAGNOSIS_REVIEW_NOT_FOUND);
    await runtime.audit(tx, {
      actor: auditActor(actor),
      action: 'diagnostic-review.start',
      resource: { type: 'human_review', id: review.id },
      after: { status: after.status, version: after.version },
    });
    return {
      outcome: 'changed',
      aggregateId: review.id,
      data: toReviewResponse(after, started.aggregate.case.version),
    };
  });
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
