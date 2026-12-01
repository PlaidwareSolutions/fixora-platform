import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import { type ReviewDto, toReviewDto } from '../../domain/aggregates/dto.js';
import { ENGAGEMENT_REVIEW_ALREADY_REQUESTED } from '../../domain/errors/engagement-errors.js';
import { submitReview } from '../../domain/state-machines/review-operations.js';
import { isRecord, isUuid } from '../../domain/value-objects/checks.js';
import {
  FEEDBACK_QUESTION_KEYS,
  type FeedbackAnswers,
  NO_FEEDBACK_ANSWERS,
  isFeedbackAnswer,
} from '../../domain/value-objects/vocabulary.js';
import {
  type CommandResult,
  type EngagementRuntime,
  auditChange,
  claimOperation,
  creationRecord,
  handOver,
  notParticipant,
  observed,
  readId,
  requestInvalid,
  requireExpectedVersion,
  systemActor,
  userActor,
} from './runtime.js';

/**
 * The Review commands of FIX-ENG-002 (plan section 3, D-17; OD-W7-06 option A, private feedback to
 * Fixora only), completed by FIX-HO-014 Part 4 (plan section 12): `RequestReview` is run by the
 * consumer of `CUSTOMER_SIGNED_OFF` (P4-1), and `SubmitReview` records the founder's five
 * fixed-choice answers (OD-ENG-001-01, founder round 34 item 5) through the homeowner's route.
 */

export interface RequestReviewInput {
  /** A registered system actor (FIX-ENG-004's `RequestReview` job). */
  readonly actor: unknown;
  readonly workOrderId: unknown;
  readonly requestedOfUserId: unknown;
}

/** One request per job: the same request again is `unchanged`; for another person it is refused. */
export function requestReviewCommand(
  runtime: EngagementRuntime,
  tx: Transaction,
  input: RequestReviewInput,
): Promise<CommandResult<ReviewDto>> {
  const name = 'RequestReview';
  const actor = systemActor(runtime, input.actor, name);
  return observed(runtime, name, { type: 'Review', id: undefined }, async () => {
    const invalid: string[] = [];
    if (!isUuid(input.workOrderId)) invalid.push('work_order_id');
    if (!isUuid(input.requestedOfUserId)) invalid.push('requested_of_user_id');
    if (invalid.length > 0) throw requestInvalid(invalid);
    const workOrderId = input.workOrderId as string;
    const existing = await runtime.reviews.findReviewByWorkOrder(tx, workOrderId);
    if (existing !== undefined) {
      if (existing.requestedOfUserId !== input.requestedOfUserId) {
        throw new AppError(ENGAGEMENT_REVIEW_ALREADY_REQUESTED);
      }
      return Object.freeze({
        outcome: 'unchanged' as const,
        aggregateId: existing.id,
        data: toReviewDto(existing),
      });
    }
    const review = await runtime.reviews.createReview(tx, {
      workOrderId,
      requestedOfUserId: input.requestedOfUserId as string,
      requestedAt: runtime.clock(),
    });
    // FIX-ENG-004 D-2: REVIEW_REQUESTED in this transaction
    await handOver(
      runtime,
      tx,
      name,
      [creationRecord('Review', 'requestReview', review.id)],
      actor,
    );
    await auditChange(runtime, tx, {
      actor,
      action: 'engagement.review.requested',
      resource: { type: 'review', id: review.id },
      before: null,
      after: { state: review.state, version: review.version },
    });
    return Object.freeze({
      outcome: 'created' as const,
      aggregateId: review.id,
      data: toReviewDto(review),
    });
  });
}

export interface SubmitReviewInput {
  /** The authenticated user. */
  readonly actor: unknown;
  /** A fresh id per handler run (D-12); an HTTP replay returns the stored answer instead. */
  readonly operationId: unknown;
  readonly reviewId: unknown;
  /** The version the person read (FIX-API-004); the route requires it. */
  readonly expectedVersion?: number;
  /** `{ <question>: <code> }` for the questions answered; any or all may be left out. */
  readonly answers: unknown;
}

/**
 * The request's answers (FIX-HO-014 P4-3; founder round 34 item 5): an object whose keys are among
 * the five questions and whose values are each one of that question's codes. A question left out
 * is not answered. An unknown key, `null`, or a value outside the codes is
 * `ENGAGEMENT_REQUEST_INVALID` naming the field; no free text can be stored.
 */
export function readFeedbackAnswers(value: unknown): FeedbackAnswers {
  if (!isRecord(value)) throw requestInvalid(['answers']);
  const fields = Object.keys(value)
    .filter((key) => !(FEEDBACK_QUESTION_KEYS as readonly string[]).includes(key))
    .map(() => 'answers');
  const answers: Record<string, string | null> = { ...NO_FEEDBACK_ANSWERS };
  for (const key of FEEDBACK_QUESTION_KEYS) {
    if (!Object.hasOwn(value, key)) continue;
    const answer = value[key];
    if (!isFeedbackAnswer(key, answer)) fields.push(`answers.${key}`);
    else answers[key] = answer as string;
  }
  if (fields.length > 0) throw requestInvalid(fields);
  return Object.freeze(answers) as FeedbackAnswers;
}

/**
 * `SubmitReview` (FIX-HO-014 P4-3): the person asked only (anyone else, or an unknown review: the
 * non-participant answer, before anything else); the answers read closed; the operation id claimed
 * once (the same id again returns the review as it is); the FIX-ENG-003 operation
 * (`REQUESTED -> SUBMITTED`; a second submission is `ENGAGEMENT_INVALID_STATE_TRANSITION` and
 * writes nothing); the version the person read; then the save,
 * `REVIEW_SUBMITTED` in this transaction (no answer in it, P4-4) and one audit row (state and
 * version only, never an answer). `SUBMITTED` is terminal (OD-ENG-003-02 option C).
 */
export function submitReviewCommand(
  runtime: EngagementRuntime,
  tx: Transaction,
  input: SubmitReviewInput,
): Promise<CommandResult<ReviewDto>> {
  const name = 'SubmitReview';
  const actor = userActor(input.actor, name);
  const id = readId(input.reviewId, 'review_id');
  return observed(runtime, name, { type: 'Review', id }, async () => {
    const review = await runtime.reviews.loadReview(tx, id);
    if (review?.requestedOfUserId !== actor.userId) throw notParticipant();
    const answers = readFeedbackAnswers(input.answers);
    // the same operation again answers as the review now is (a refusal below rolls the claim back)
    if (!(await claimOperation(runtime, tx, { type: 'Review', id }, input.operationId, name))) {
      return Object.freeze({
        outcome: 'unchanged' as const,
        aggregateId: id,
        data: toReviewDto(review),
      });
    }
    // no double feedback: a SUBMITTED review is refused before its version is compared
    const { change, transition } = submitReview(review, answers, runtime.clock());
    requireExpectedVersion(review.version, input.expectedVersion);
    const saved = await runtime.reviews.saveReview(tx, change);
    await handOver(runtime, tx, name, [transition], actor);
    await auditChange(runtime, tx, {
      actor,
      action: 'engagement.review.submitted',
      resource: { type: 'review', id },
      before: { state: review.state, version: review.version },
      after: { state: saved.state, version: saved.version },
    });
    return Object.freeze({
      outcome: 'changed' as const,
      aggregateId: id,
      data: toReviewDto(saved),
    });
  });
}
