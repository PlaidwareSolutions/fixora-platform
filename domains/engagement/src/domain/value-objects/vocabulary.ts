/**
 * The closed vocabularies of the `engagement` schema (FIX-ENG-001 decisions D-4, D-9, D-15). Each
 * list is held equal to its named CHECK constraint of migration `0059` by the schema suite. The
 * notification states are those of Engagement specification section 5; the review states are those
 * of the same section that apply under OD-W7-06 option A (private feedback: nothing published, so
 * nothing moderated). The moves between states are FIX-ENG-003's. A value no source defines is not
 * here: notification types, template keys, outcome and reason codes stay opaque (OD-W7-18 and the
 * outcome vocabulary are later rows), and topics follow Customer & Identity's key format.
 */

export const NOTIFICATION_STATES = Object.freeze([
  'CREATED',
  'QUEUED',
  'SENT',
  'DELIVERED',
  'FAILED',
  'RETRYING',
  'FAILED_FINAL',
] as const);
export type NotificationState = (typeof NOTIFICATION_STATES)[number];

/**
 * FIX-ENG-002 (outline A-3): the state of a notice the recipient's in-app inbox shows. A read filter,
 * never a move: only a recorded `DELIVERED` outcome brings a notice there (FIX-ENG-003 D-5).
 */
export const INBOX_STATE: NotificationState = 'DELIVERED';

/**
 * Decision D-4: `REQUESTED -> SUBMITTED -> MODERATED/PUBLISHED where applicable` (specification
 * section 5). OD-W7-06 option A (founder round 19): nothing published and no moderation, so only the
 * first two apply in Wave 7.
 */
export const REVIEW_STATES = Object.freeze(['REQUESTED', 'SUBMITTED'] as const);
export type ReviewState = (typeof REVIEW_STATES)[number];

/** The section 5 review states OD-W7-06 option A makes not applicable; never stored. */
export const REVIEW_STATES_NOT_APPLICABLE = Object.freeze(['MODERATED', 'PUBLISHED'] as const);

/**
 * FIX-ENG-008 (plan D-3): `CREATED -> SHARED -> ATTRIBUTED -> QUALIFIED/EXPIRED` (specification
 * section 5). OD-W9-09 option B (founder round 27): a share link now, no reward and no expiry, so
 * only the first three are stored.
 */
export const REFERRAL_STATES = Object.freeze(['CREATED', 'SHARED', 'ATTRIBUTED'] as const);
export type ReferralState = (typeof REFERRAL_STATES)[number];

/**
 * The section 5 referral states nothing enters until the owner names what qualifies and when a link
 * expires (OD-W9-09 B; gaps G-ENG-008-2, G-ENG-008-3); never stored.
 */
export const REFERRAL_STATES_NOT_BUILT = Object.freeze(['QUALIFIED', 'EXPIRED'] as const);

/**
 * FIX-HO-014 Part 4 (plan section 12.1): the private feedback form of founder round 34, item 5
 * (OD-ENG-001-01): five questions, fixed choice only, every answer optional, no star score, no free
 * text. Each key is held equal to its column (`answer_<key>`) and each list to its named CHECK of
 * migration `0119` by the schema suite. The codes are identifiers of the founder's answers (Yes,
 * No, Partly, Maybe, Too early to tell); the wording lives with the form.
 */
export const FEEDBACK_QUESTIONS = Object.freeze({
  arrived_in_window: Object.freeze(['YES', 'NO'] as const),
  work_explained: Object.freeze(['YES', 'PARTLY', 'NO'] as const),
  problem_fixed: Object.freeze(['YES', 'PARTLY', 'NO', 'TOO_EARLY_TO_TELL'] as const),
  area_left_clean: Object.freeze(['YES', 'NO'] as const),
  would_book_again: Object.freeze(['YES', 'MAYBE', 'NO'] as const),
});
export type FeedbackQuestion = keyof typeof FEEDBACK_QUESTIONS;
/** The questions in the founder's order. */
export const FEEDBACK_QUESTION_KEYS: readonly FeedbackQuestion[] = Object.freeze([
  'arrived_in_window',
  'work_explained',
  'problem_fixed',
  'area_left_clean',
  'would_book_again',
] as const);
/** One answer per question; `null` is "not answered" (every answer is optional). */
export type FeedbackAnswers = {
  readonly [K in FeedbackQuestion]: (typeof FEEDBACK_QUESTIONS)[K][number] | null;
};

/** Whether `value` is one of the codes of `question`. */
export const isFeedbackAnswer = (question: FeedbackQuestion, value: unknown): boolean =>
  typeof value === 'string' && (FEEDBACK_QUESTIONS[question] as readonly string[]).includes(value);

/** No question answered (every review before its submission). */
export const NO_FEEDBACK_ANSWERS: FeedbackAnswers = Object.freeze({
  arrived_in_window: null,
  work_explained: null,
  problem_fixed: null,
  area_left_clean: null,
  would_book_again: null,
});

/**
 * Decision D-9, OD-W7-03 option B (founder round 19): in-app plus email. No text message and no
 * phone push in Wave 7, so no value for them. Email stays switched off until counsel answers and a
 * provider is chosen: that is composition (FIX-ENG-006), not a value here.
 */
export const DELIVERY_CHANNELS = Object.freeze(['IN_APP', 'EMAIL'] as const);
export type DeliveryChannel = (typeof DELIVERY_CHANNELS)[number];

/**
 * FIX-ENG-003 decision D-5: the outcome of one delivery attempt, as a channel adapter records it
 * (`delivery_attempts.outcome_code` stays an opaque column, written once; FIX-ENG-006 maps provider
 * statuses into this list). Only `DELIVERED` is a delivery. A timeout or an answer not yet received
 * records NO outcome, so the attempt stays open for the later answer (review M1); `UNKNOWN` is only
 * a terminal provider answer that can never be mapped, a dead end for the attempt that reaches a
 * person. Neither ever becomes success (specification section 17). An engineering vocabulary, not a
 * founder value.
 */
export const DELIVERY_OUTCOMES = Object.freeze([
  'DELIVERED',
  'FAILED_TRANSIENT',
  'FAILED_PERMANENT',
  'UNKNOWN',
] as const);
export type DeliveryOutcome = (typeof DELIVERY_OUTCOMES)[number];

/**
 * FIX-ENG-007 plan D-2: the class of a template and of a notice. A promotional notice (a Growth
 * campaign send) is rechecked by its own rule (D-4) and may render only a promotional template;
 * every notice before FIX-ENG-007 is transactional.
 */
export const MESSAGE_CLASSES = Object.freeze(['TRANSACTIONAL', 'PROMOTIONAL'] as const);
export type MessageClass = (typeof MESSAGE_CLASSES)[number];

/**
 * FIX-ENG-007 plan D-9: what a suppression stops. `ALL` (every existing writer) stops every notice
 * on the channel; `MARKETING` stops promotional notices only, so a marketing suppression never stops
 * a service notice (the requirement's rule).
 */
export const SUPPRESSION_SCOPES = Object.freeze(['ALL', 'MARKETING'] as const);
export type SuppressionScope = (typeof SUPPRESSION_SCOPES)[number];

/**
 * FIX-ENG-007 plan D-6 (I-2): how a promotional send settled, once: `DELIVERED` on any delivery;
 * `REFUSED` when every notice ended refused by the recheck; `FAILED` otherwise. Growth reads it from
 * the settling `NOTIFICATION_DELIVERED` / `NOTIFICATION_FAILED` v2 event.
 */
export const CAMPAIGN_SEND_OUTCOMES = Object.freeze(['DELIVERED', 'REFUSED', 'FAILED'] as const);
export type CampaignSendOutcome = (typeof CAMPAIGN_SEND_OUTCOMES)[number];

/** The aggregates an operation id is recorded against (decision D-15). */
export const OPERATION_AGGREGATES = Object.freeze([
  'MessageTemplate',
  'Notification',
  'Review',
  'Suppression',
] as const);
export type OperationAggregate = (typeof OPERATION_AGGREGATES)[number];

const member =
  <T extends string>(values: readonly T[]) =>
  (value: unknown): value is T =>
    typeof value === 'string' && (values as readonly string[]).includes(value);

export const isNotificationState = member(NOTIFICATION_STATES);
export const isReviewState = member(REVIEW_STATES);
export const isReferralState = member(REFERRAL_STATES);
export const isDeliveryChannel = member(DELIVERY_CHANNELS);
export const isOperationAggregate = member(OPERATION_AGGREGATES);
export const isDeliveryOutcome = member(DELIVERY_OUTCOMES);
export const isMessageClass = member(MESSAGE_CLASSES);
export const isSuppressionScope = member(SUPPRESSION_SCOPES);
