import { AppError } from '@fixora/platform-errors';

import type { Review } from '../aggregates/model.js';
import { ENGAGEMENT_REVIEW_SUBMISSION_UNDECIDED } from '../errors/engagement-rule-errors.js';
import { assertReview, moveTarget } from './common.js';
import { REVIEW_MACHINE } from './transitions.js';

/**
 * The Review operation of FIX-ENG-003 (plan section 3, decision D-11). Private feedback to Fixora
 * only (OD-W7-06 option A): nothing is published and no moderation exists (OD-ENG-003-02). The one
 * row, `REQUESTED -> SUBMITTED`, is checked like every other, and then refused in every case: no
 * feedback content may be stored until the founder names the questions and their answer shapes
 * (OD-ENG-001-01), so the operation takes no answer and mints no change. The schema refuses a
 * submission as well (`reviews_submission_undecided_check`). The requirement that decides
 * OD-ENG-001-01 adds the answer input and the change.
 */
export function submitReview(review: Review): never {
  assertReview(review, 'submitReview');
  moveTarget(REVIEW_MACHINE, review.state, 'submitReview');
  throw new AppError(ENGAGEMENT_REVIEW_SUBMISSION_UNDECIDED);
}
