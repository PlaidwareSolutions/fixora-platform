import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import {
  type DeliveryStatusDto,
  type InboxNotificationDto,
  type ReferralDto,
  type ReviewDto,
  toDeliveryStatusDto,
  toInboxNotificationDto,
  toReferralDto,
  toReviewDto,
} from '../../domain/aggregates/dto.js';
import { ENGAGEMENT_REFERRAL_NOT_FOUND } from '../../domain/errors/engagement-application-errors.js';
import { ENGAGEMENT_NOTIFICATION_NOT_FOUND } from '../../domain/errors/engagement-errors.js';
import { deliveryOutcomeStep } from '../../domain/state-machines/notification-operations.js';
import { isUuid } from '../../domain/value-objects/checks.js';
import {
  type EngagementRuntime,
  notParticipant,
  readId,
  requestInvalid,
} from '../commands/runtime.js';

/**
 * The Engagement queries of FIX-ENG-002 (plan section 4). Each runs in its own read transaction (the
 * composition opens it) and returns a purpose-built DTO. The recipient's reads see only their own
 * delivered in-app notices (D-11); the staff read never shows a provider reference.
 */

/** The page bound of the inbox (input hygiene, not a business value; the FIX-FUL-002 `LIST_LIMIT`). */
export const LIST_LIMIT = 50;

export interface InboxPage {
  readonly notifications: readonly InboxNotificationDto[];
  /** The `after` of the next page, or null when this page is the last. */
  readonly next_after: string | null;
}

/** `GetNotifications`: the caller's own delivered in-app notices, newest first, one keyset page. */
export async function getNotifications(
  runtime: EngagementRuntime,
  tx: Transaction,
  userId: string,
  page: { readonly limit?: number; readonly after?: string } = {},
): Promise<InboxPage> {
  if (!isUuid(userId)) throw new TypeError('GetNotifications: userId must be a lowercase uuid');
  const limit = page.limit ?? LIST_LIMIT;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > LIST_LIMIT) {
    throw requestInvalid(['limit']);
  }
  if (page.after !== undefined && !isUuid(page.after)) throw requestInvalid(['after']);
  // one more than the page, so the last page says so
  const entries = await runtime.notifications.listInbox(tx, {
    recipientUserId: userId,
    limit: limit + 1,
    ...(page.after === undefined ? {} : { after: page.after }),
  });
  // an `after` that is not one of the caller's delivered notices: unknown or another person's alike
  if (entries === undefined) throw requestInvalid(['after']);
  const shown = entries.slice(0, limit);
  return Object.freeze({
    notifications: Object.freeze(shown.map(toInboxNotificationDto)),
    next_after: entries.length > limit ? (shown[shown.length - 1]?.notification.id ?? null) : null,
  });
}

/** `GetUnreadNotificationCount` (amendment, outline A-3). */
export async function getUnreadNotificationCount(
  runtime: EngagementRuntime,
  tx: Transaction,
  userId: string,
): Promise<{ readonly unread_count: number }> {
  if (!isUuid(userId)) {
    throw new TypeError('GetUnreadNotificationCount: userId must be a lowercase uuid');
  }
  return Object.freeze({ unread_count: await runtime.notifications.countUnread(tx, userId) });
}

/** `GetDeliveryStatus` (staff): the state, the attempts and what the latest answer calls for. */
export async function getDeliveryStatus(
  runtime: EngagementRuntime,
  tx: Transaction,
  notificationId: unknown,
): Promise<DeliveryStatusDto> {
  const id = readId(notificationId, 'notification_id');
  const n = await runtime.notifications.loadNotification(tx, id);
  if (n === undefined) throw new AppError(ENGAGEMENT_NOTIFICATION_NOT_FOUND);
  const attempts = await runtime.notifications.listDeliveryAttempts(tx, id);
  return toDeliveryStatusDto(n, attempts, deliveryOutcomeStep(n, attempts));
}

/**
 * `GetReview`: the person asked only. Built server-side and not routed (FIX-ENG-002 D-17): the
 * completion page reads by work order (`GetReviewForWorkOrder`, FIX-HO-014 P4-5).
 */
export async function getReview(
  runtime: EngagementRuntime,
  tx: Transaction,
  userId: string,
  reviewId: unknown,
): Promise<ReviewDto> {
  const id = readId(reviewId, 'review_id');
  const review = await runtime.reviews.loadReview(tx, id);
  if (review?.requestedOfUserId !== userId) throw notParticipant();
  return toReviewDto(review);
}

/**
 * `GetReviewForWorkOrder` (FIX-HO-014 P4-5; specification section 8 amendment): the acting person's
 * own feedback request of one work order, with its answers. No request yet, and another person's,
 * are the one non-participant answer, so a work order id tells a caller nothing.
 */
export async function getReviewForWorkOrder(
  runtime: EngagementRuntime,
  tx: Transaction,
  userId: string,
  workOrderId: unknown,
): Promise<ReviewDto> {
  const id = readId(workOrderId, 'work_order_id');
  const review = await runtime.reviews.findReviewByWorkOrder(tx, id);
  if (review?.requestedOfUserId !== userId) throw notParticipant();
  return toReviewDto(review);
}

/**
 * `GetReferral` (FIX-ENG-008 plan D-5; OD-W9-09 option B): the acting person's own referral, by the
 * actor and never by an id, so no other person's referral can be asked for. The reference, the state
 * and the creation instant only; none yet is `ENGAGEMENT_REFERRAL_NOT_FOUND`.
 */
export async function getReferral(
  runtime: EngagementRuntime,
  tx: Transaction,
  userId: string,
): Promise<ReferralDto> {
  const referral = await runtime.referrals.findReferralByReferrer(tx, readId(userId, 'user_id'));
  if (referral === undefined) throw new AppError(ENGAGEMENT_REFERRAL_NOT_FOUND);
  return toReferralDto(referral);
}
