import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import { type ReviewDto, toReviewDto } from '../../domain/aggregates/dto.js';
import { ENGAGEMENT_REVIEW_ALREADY_REQUESTED } from '../../domain/errors/engagement-errors.js';
import { submitReview } from '../../domain/state-machines/review-operations.js';
import { isUuid } from '../../domain/value-objects/checks.js';
import {
  type CommandResult,
  type EngagementRuntime,
  auditChange,
  creationRecord,
  handOver,
  notParticipant,
  observed,
  readId,
  requestInvalid,
  systemActor,
  userActor,
} from './runtime.js';

/**
 * The Review commands of FIX-ENG-002 (plan section 3, D-17; OD-W7-06 option A, private feedback to
 * Fixora only). Neither has a route: `SubmitReview` takes no answer because the founder has not named
 * the questions (OD-ENG-001-01), and the request is shown to nobody meanwhile.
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
  readonly reviewId: unknown;
}

/**
 * The person asked only (anyone else, or an unknown review: the non-participant answer); then the
 * FIX-ENG-003 operation, which refuses every submission with
 * `ENGAGEMENT_REVIEW_SUBMISSION_UNDECIDED` until the founder names the questions (OD-ENG-001-01).
 * There is no answer input, and nothing is written.
 */
export function submitReviewCommand(
  runtime: EngagementRuntime,
  tx: Transaction,
  input: SubmitReviewInput,
): Promise<never> {
  const name = 'SubmitReview';
  const actor = userActor(input.actor, name);
  const id = readId(input.reviewId, 'review_id');
  return observed(runtime, name, { type: 'Review', id }, async () => {
    const review = await runtime.reviews.loadReview(tx, id);
    if (review?.requestedOfUserId !== actor.userId) throw notParticipant();
    return submitReview(review);
  });
}
