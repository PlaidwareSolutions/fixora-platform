import {
  NOTIFICATION_STATES,
  REFERRAL_STATES,
  REVIEW_STATES,
  type NotificationState,
  type ReferralState,
  type ReviewState,
} from '../value-objects/vocabulary.js';

/**
 * The transition tables of FIX-ENG-003 (plan section 3). They are the only place a state move is
 * listed: every operation looks its target up here, and tests hold the notification table EQUAL to
 * the arrows of specification section 5 and its dated amendments of 2026-11-24 (decision D-3: a retry
 * is made, `RETRYING -> SENT`; a failure that is not retried ends, `FAILED -> FAILED_FINAL`) and
 * 2026-12-02 (FIX-ENG-007 D-7: a refused promotional notice ends, `QUEUED -> FAILED_FINAL`), the
 * review table to section 5 minus the arrows into `MODERATED` and `PUBLISHED` (OD-W7-06 option A,
 * decision D-11), both to the plan, and to every state pair. A pair the tables do not list is
 * refused.
 *
 * Gaps the specification leaves open are NOT filled with a guess: a notice withheld at its first
 * send stays `QUEUED` (OD-ENG-003-01); nothing leaves `DELIVERED` or `FAILED_FINAL` (OD-W7-19: no
 * resend by hand); a review is never moderated or published, and `submitReview` refuses until the
 * founder names the feedback questions (OD-ENG-001-01).
 */

export interface Transition<State extends string, Operation extends string> {
  readonly from: State;
  readonly operation: Operation;
  readonly to: State;
}

export const NOTIFICATION_OPERATIONS = Object.freeze([
  'queueNotification',
  'dispatchNotification',
  'recordDelivered',
  'recordDeliveryFailed',
  'scheduleRetry',
  'resendNotification',
  'abandonRetry',
  'failNotification',
  // FIX-ENG-007 D-7: a promotional notice the recheck refuses ends at once
  'refusePromotional',
] as const);
export type NotificationOperation = (typeof NOTIFICATION_OPERATIONS)[number];

export const REVIEW_OPERATIONS = Object.freeze(['submitReview'] as const);
export type ReviewOperation = (typeof REVIEW_OPERATIONS)[number];

/** FIX-ENG-008 plan D-3: the share report and the first attributed sign-up. */
export const REFERRAL_OPERATIONS = Object.freeze([
  'markReferralShared',
  'attributeReferral',
] as const);
export type ReferralOperation = (typeof REFERRAL_OPERATIONS)[number];

const row = <State extends string, Operation extends string>(
  from: State,
  operation: Operation,
  to: State,
): Transition<State, Operation> => Object.freeze({ from, operation, to });

export const NOTIFICATION_TRANSITIONS: readonly Transition<
  NotificationState,
  NotificationOperation
>[] = Object.freeze([
  // the chain of specification section 5
  row('CREATED', 'queueNotification', 'QUEUED'),
  row('QUEUED', 'dispatchNotification', 'SENT'),
  row('SENT', 'recordDelivered', 'DELIVERED'),
  // the failure branch of specification section 5
  row('SENT', 'recordDeliveryFailed', 'FAILED'),
  row('FAILED', 'scheduleRetry', 'RETRYING'),
  row('RETRYING', 'abandonRetry', 'FAILED_FINAL'),
  // the amendment of 2026-11-24 (decision D-3)
  row('RETRYING', 'resendNotification', 'SENT'),
  row('FAILED', 'failNotification', 'FAILED_FINAL'),
  // the amendment of 2026-12-02 (FIX-ENG-007 D-7): promotional notices only (the operation refuses
  // a transactional one); a refused campaign send is never revived later and Growth needs the answer
  row('QUEUED', 'refusePromotional', 'FAILED_FINAL'),
]);

export const REVIEW_TRANSITIONS: readonly Transition<ReviewState, ReviewOperation>[] =
  Object.freeze([row('REQUESTED', 'submitReview', 'SUBMITTED')]);

/**
 * FIX-ENG-008 plan D-3 (specification section 5 and its amendment of 2026-12-02): the referrer's
 * client reports the share; the first attributed sign-up moves the referral from either state (a
 * link can be passed on without the share sheet). Nothing enters `QUALIFIED` or `EXPIRED`
 * (OD-W9-09 B), so `ATTRIBUTED` is the last state built.
 */
export const REFERRAL_TRANSITIONS: readonly Transition<ReferralState, ReferralOperation>[] =
  Object.freeze([
    row('CREATED', 'markReferralShared', 'SHARED'),
    row('CREATED', 'attributeReferral', 'ATTRIBUTED'),
    row('SHARED', 'attributeReferral', 'ATTRIBUTED'),
  ]);

export interface MachineDefinition<State extends string, Operation extends string> {
  readonly aggregate: string;
  readonly states: readonly State[];
  /** The state a new row starts in (the insert's default); no row enters it. */
  readonly initial: State;
  /** States no row leaves. Declared, not derived, so a new state must be placed on purpose. */
  readonly terminal: readonly State[];
  readonly transitions: readonly Transition<State, Operation>[];
}

export const NOTIFICATION_MACHINE: MachineDefinition<NotificationState, NotificationOperation> =
  Object.freeze({
    aggregate: 'Notification',
    states: NOTIFICATION_STATES,
    initial: 'CREATED',
    terminal: Object.freeze(['DELIVERED', 'FAILED_FINAL'] as const),
    transitions: NOTIFICATION_TRANSITIONS,
  });

export const REVIEW_MACHINE: MachineDefinition<ReviewState, ReviewOperation> = Object.freeze({
  aggregate: 'Review',
  states: REVIEW_STATES,
  initial: 'REQUESTED',
  terminal: Object.freeze(['SUBMITTED'] as const),
  transitions: REVIEW_TRANSITIONS,
});

export const REFERRAL_MACHINE: MachineDefinition<ReferralState, ReferralOperation> = Object.freeze({
  aggregate: 'Referral',
  states: REFERRAL_STATES,
  initial: 'CREATED',
  terminal: Object.freeze(['ATTRIBUTED'] as const),
  transitions: REFERRAL_TRANSITIONS,
});

export const MACHINES = Object.freeze([
  NOTIFICATION_MACHINE,
  REVIEW_MACHINE,
  REFERRAL_MACHINE,
] as const);

/** The one target of a (state, operation) pair, or `undefined` when the table has no such row. */
export function targetOf<State extends string, Operation extends string>(
  machine: MachineDefinition<State, Operation>,
  from: State,
  operation: Operation,
): State | undefined {
  return machine.transitions.find((t) => t.from === from && t.operation === operation)?.to;
}

/** True when some operation moves `from` to `to` directly. */
export function isLegalMove<State extends string, Operation extends string>(
  machine: MachineDefinition<State, Operation>,
  from: State,
  to: State,
): boolean {
  return machine.transitions.some((t) => t.from === from && t.to === to);
}

/**
 * The one state an operation leaves (FIX-ENG-004: the jobs select their notices by it, so no job
 * names a state). An operation leaving several states, or none, is a programming error.
 */
export function sourceOf<State extends string, Operation extends string>(
  machine: MachineDefinition<State, Operation>,
  operation: Operation,
): State {
  const sources = [
    ...new Set(machine.transitions.filter((t) => t.operation === operation).map((t) => t.from)),
  ];
  const [only] = sources;
  if (sources.length !== 1 || only === undefined) {
    throw new TypeError(`sourceOf: ${operation} must leave exactly one state`);
  }
  return only;
}
