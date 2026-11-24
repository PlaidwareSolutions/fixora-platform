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
 * Decision D-4: `REQUESTED -> SUBMITTED -> MODERATED/PUBLISHED where applicable` (specification
 * section 5). OD-W7-06 option A (founder round 19): nothing published and no moderation, so only the
 * first two apply in Wave 7.
 */
export const REVIEW_STATES = Object.freeze(['REQUESTED', 'SUBMITTED'] as const);
export type ReviewState = (typeof REVIEW_STATES)[number];

/** The section 5 review states OD-W7-06 option A makes not applicable; never stored. */
export const REVIEW_STATES_NOT_APPLICABLE = Object.freeze(['MODERATED', 'PUBLISHED'] as const);

/**
 * Decision D-9, OD-W7-03 option B (founder round 19): in-app plus email. No text message and no
 * phone push in Wave 7, so no value for them. Email stays switched off until counsel answers and a
 * provider is chosen: that is composition (FIX-ENG-006), not a value here.
 */
export const DELIVERY_CHANNELS = Object.freeze(['IN_APP', 'EMAIL'] as const);
export type DeliveryChannel = (typeof DELIVERY_CHANNELS)[number];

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
export const isDeliveryChannel = member(DELIVERY_CHANNELS);
export const isOperationAggregate = member(OPERATION_AGGREGATES);
