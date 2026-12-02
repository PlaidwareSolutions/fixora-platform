import type {
  DeliveryAttempt,
  Notification,
  Referral,
  Review,
  TemplateVersion,
} from '../aggregates/model.js';
import {
  type DeliveryChannel,
  NO_FEEDBACK_ANSWERS,
  type NotificationState,
  type ReferralState,
  type ReviewState,
} from '../value-objects/vocabulary.js';
import type { ConsentFact, DeliveryFacts, PreferenceFact } from './delivery-rules.js';

/**
 * Fixtures of the FIX-ENG-003 rule tests (test-only). Every helper returns frozen values shaped as
 * the FIX-ENG-001 repositories load them; the defaults satisfy every guard, so a test changes one
 * thing at a time.
 */

export const NOTIFICATION_ID = '10000000-0000-4000-8000-000000000001';
export const RECIPIENT = '20000000-0000-4000-8000-000000000002';
export const OTHER_USER = '20000000-0000-4000-8000-000000000003';
export const TEMPLATE_VERSION_ID = '30000000-0000-4000-8000-000000000004';
export const OTHER_TEMPLATE_VERSION_ID = '30000000-0000-4000-8000-000000000005';
export const REVIEW_ID = '40000000-0000-4000-8000-000000000006';
export const T0 = new Date('2026-11-24T10:00:00.000Z');
export const T1 = new Date('2026-11-24T10:05:00.000Z');

export function notification(
  state: NotificationState = 'CREATED',
  overrides: Partial<Notification> = {},
): Notification {
  return Object.freeze({
    id: NOTIFICATION_ID,
    recipientUserId: RECIPIENT,
    notificationType: 'WORK_COMPLETED',
    channel: 'IN_APP',
    templateVersionId: TEMPLATE_VERSION_ID,
    relatedRecordType: null,
    relatedRecordId: null,
    sourceEventId: null,
    state,
    stateChangedAt: T0,
    readAt: null,
    withheldAt: null,
    withheldReason: null,
    staleFlaggedAt: null,
    messageClass: 'TRANSACTIONAL',
    finalReason: null,
    version: 4,
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  });
}

/** FIX-ENG-007: a promotional notice about a campaign recipient. */
export const CAMPAIGN_RECIPIENT = '90000000-0000-4000-8000-000000000020';
export function promotionalNotification(
  state: NotificationState = 'QUEUED',
  overrides: Partial<Notification> = {},
): Notification {
  return notification(state, {
    notificationType: 'PROMOTIONAL_SEASONAL_MAINTENANCE_REMINDER',
    relatedRecordType: 'CAMPAIGN_RECIPIENT',
    relatedRecordId: CAMPAIGN_RECIPIENT,
    messageClass: 'PROMOTIONAL',
    ...overrides,
  });
}

export function templateVersion(overrides: Partial<TemplateVersion> = {}): TemplateVersion {
  return Object.freeze({
    id: TEMPLATE_VERSION_ID,
    messageTemplateId: '50000000-0000-4000-8000-000000000007',
    channel: 'IN_APP',
    versionNumber: 1,
    subjectText: null,
    bodyText: 'You have an update in Fixora.',
    createdAt: T0,
    ...overrides,
  });
}

/** One attempt per outcome code given (`null` = open), numbered from 1. */
export function attempts(...outcomes: (string | null)[]): DeliveryAttempt[] {
  return outcomes.map((outcomeCode, index) =>
    Object.freeze({
      id: `60000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
      notificationId: NOTIFICATION_ID,
      attemptNumber: index + 1,
      attemptedAt: T0,
      providerReference: null,
      outcomeCode,
      outcomeRecordedAt: outcomeCode === null ? null : T1,
      createdAt: T0,
    }),
  );
}

export function consent(overrides: Partial<ConsentFact> = {}): ConsentFact {
  return Object.freeze({
    source: 'CUSTOMER_IDENTITY',
    userId: RECIPIENT,
    channel: 'IN_APP',
    granted: true,
    basis: 'RECORDED_CONSENT',
    ...overrides,
  });
}

export function preference(overrides: Partial<PreferenceFact> = {}): PreferenceFact {
  return Object.freeze({
    source: 'CUSTOMER_IDENTITY',
    userId: RECIPIENT,
    channel: 'IN_APP',
    topic: 'service_updates',
    enabled: true,
    ...overrides,
  });
}

export function suppression(channel: DeliveryChannel = 'IN_APP', userId = RECIPIENT) {
  return Object.freeze({
    id: '70000000-0000-4000-8000-000000000008',
    userId,
    channel,
    reasonCode: 'COMPLAINT',
    scope: 'ALL' as const,
    effectiveAt: T1,
    createdAt: T0,
  });
}

/** Facts that pass the recheck for an in-app notice of the recipient. */
export function eligibleFacts(overrides: Partial<DeliveryFacts> = {}): DeliveryFacts {
  return Object.freeze({
    consent: consent(),
    preference: preference(),
    suppressions: [],
    quietHours: null,
    ...overrides,
  });
}

/** Facts the recheck refuses (a suppression on the channel). */
export function ineligibleFacts(): DeliveryFacts {
  return eligibleFacts({ suppressions: [suppression()] });
}

export const RETRY_POLICY = Object.freeze({
  policyName: 'engagement.delivery-retry',
  policyVersion: 1,
  maxAttempts: 3,
});

export function review(state: ReviewState = 'REQUESTED'): Review {
  return Object.freeze({
    id: REVIEW_ID,
    workOrderId: '80000000-0000-4000-8000-000000000009',
    requestedOfUserId: RECIPIENT,
    requestedAt: T0,
    state,
    stateChangedAt: T0,
    submittedAt: null,
    answers: NO_FEEDBACK_ANSWERS,
    version: 2,
    createdAt: T0,
    updatedAt: T0,
  });
}

export const REFERRAL_ID = '80000000-0000-4000-8000-00000000000a';

/** A referral in a state, with the instants that state's row holds (FIX-ENG-008). */
export function referral(state: ReferralState = 'CREATED'): Referral {
  return Object.freeze({
    id: REFERRAL_ID,
    referrerUserId: RECIPIENT,
    reference: 'AAAAAAAAAAAAAAAAAAAAAAAAAAA',
    state,
    sharedAt: state === 'SHARED' ? T0 : null,
    attributedAt: state === 'ATTRIBUTED' ? T0 : null,
    version: 2,
    createdAt: T0,
    updatedAt: T0,
  });
}

/** The code of a thrown AppError, or rethrow anything else. */
export function outcome(work: () => unknown): string {
  try {
    const value = work() as { change?: { state?: string } };
    return value.change?.state ?? 'NO_CHANGE';
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === undefined) throw error;
    return code;
  }
}

export function detailsOf(work: () => unknown): unknown {
  try {
    work();
  } catch (error) {
    return (error as { details?: unknown }).details;
  }
  throw new Error('expected a refusal');
}
