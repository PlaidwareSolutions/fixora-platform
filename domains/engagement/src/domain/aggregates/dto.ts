import type { DeliveryOutcomeStep } from '../state-machines/notification-operations.js';
import { catalogueEntry } from '../value-objects/catalogue.js';
import type { FeedbackAnswers } from '../value-objects/vocabulary.js';
import type {
  DeliveryAttempt,
  InboxEntry,
  MessageTemplate,
  Notification,
  Referral,
  Review,
  Suppression,
  TemplateVersion,
} from './model.js';

/**
 * The purpose-built DTOs of the Engagement application layer (FIX-ENG-002 plan section 4). No DTO
 * carries a recipient id, a provider reference, a source event id or an address; the inbox item
 * carries the Fixora-authored wording of its own template version (no variable, D-4). Each has a
 * key-allowlist test (`application/commands/application.test.ts`).
 */

export interface NotificationDto {
  readonly id: string;
  readonly notification_type: string;
  readonly channel: string;
  readonly state: string;
  readonly state_changed_at: string;
  readonly created_at: string;
  readonly version: number;
}

export const toNotificationDto = (n: Notification): NotificationDto =>
  Object.freeze({
    id: n.id,
    notification_type: n.notificationType,
    channel: n.channel,
    state: n.state,
    state_changed_at: n.stateChangedAt.toISOString(),
    created_at: n.createdAt.toISOString(),
    version: n.version,
  });

export interface InboxNotificationDto {
  readonly id: string;
  readonly notification_type: string;
  /** FIX-ENG-007 D-16: a promotional notice is marked in the inbox. */
  readonly message_class: 'TRANSACTIONAL' | 'PROMOTIONAL';
  /** The Customer & Identity topic it was delivered under (OD-W7-18 option A). */
  readonly topic: string | null;
  readonly related_record: { readonly type: string; readonly id: string } | null;
  readonly subject: string | null;
  readonly body: string;
  readonly created_at: string;
  /** When it reached the inbox (`DELIVERED` is terminal, so its state time). */
  readonly delivered_at: string;
  readonly read_at: string | null;
  readonly version: number;
}

export const toInboxNotificationDto = (entry: InboxEntry): InboxNotificationDto => {
  const n = entry.notification;
  return Object.freeze({
    id: n.id,
    notification_type: n.notificationType,
    message_class: n.messageClass,
    topic: catalogueEntry(n.notificationType)?.topic ?? null,
    related_record:
      n.relatedRecordType === null || n.relatedRecordId === null
        ? null
        : Object.freeze({ type: n.relatedRecordType, id: n.relatedRecordId }),
    subject: entry.subjectText,
    body: entry.bodyText,
    created_at: n.createdAt.toISOString(),
    delivered_at: n.stateChangedAt.toISOString(),
    read_at: n.readAt === null ? null : n.readAt.toISOString(),
    version: n.version,
  });
};

export interface DeliveryAttemptDto {
  readonly attempt_number: number;
  readonly attempted_at: string;
  readonly outcome: string | null;
  readonly outcome_recorded_at: string | null;
}

export interface DeliveryStatusDto {
  readonly notification_id: string;
  readonly notification_type: string;
  readonly channel: string;
  readonly state: string;
  readonly state_changed_at: string;
  readonly version: number;
  readonly attempts: readonly DeliveryAttemptDto[];
  /** FIX-ENG-003 D-5: `AWAIT_ANSWER`, `NEEDS_PERSON`, or null when no answer is awaited. */
  readonly awaiting: 'AWAIT_ANSWER' | 'NEEDS_PERSON' | null;
}

export const toDeliveryStatusDto = (
  n: Notification,
  attempts: readonly DeliveryAttempt[],
  step: DeliveryOutcomeStep,
): DeliveryStatusDto =>
  Object.freeze({
    notification_id: n.id,
    notification_type: n.notificationType,
    channel: n.channel,
    state: n.state,
    state_changed_at: n.stateChangedAt.toISOString(),
    version: n.version,
    attempts: Object.freeze(
      attempts.map((a) =>
        Object.freeze({
          attempt_number: a.attemptNumber,
          attempted_at: a.attemptedAt.toISOString(),
          outcome: a.outcomeCode,
          outcome_recorded_at:
            a.outcomeRecordedAt === null ? null : a.outcomeRecordedAt.toISOString(),
        }),
      ),
    ),
    awaiting: step.operation === null && step.awaiting !== 'NOT_APPLICABLE' ? step.awaiting : null,
  });

export interface TemplateVersionDto {
  readonly message_template_id: string;
  readonly template_key: string;
  readonly channel: string;
  /** The template's version after the append (`expected_version` of the next one). */
  readonly version: number;
  readonly template_version: {
    readonly id: string;
    readonly version_number: number;
    readonly subject: string | null;
    readonly body: string;
    readonly created_at: string;
  };
}

export const toTemplateVersionDto = (
  template: MessageTemplate,
  version: TemplateVersion,
  templateVersion: number,
): TemplateVersionDto =>
  Object.freeze({
    message_template_id: template.id,
    template_key: template.templateKey,
    channel: template.channel,
    version: templateVersion,
    template_version: Object.freeze({
      id: version.id,
      version_number: version.versionNumber,
      subject: version.subjectText,
      body: version.bodyText,
      created_at: version.createdAt.toISOString(),
    }),
  });

export interface SuppressionDto {
  readonly id: string;
  readonly channel: string;
  readonly reason_code: string;
  readonly effective_at: string;
}

export const toSuppressionDto = (s: Suppression): SuppressionDto =>
  Object.freeze({
    id: s.id,
    channel: s.channel,
    reason_code: s.reasonCode,
    effective_at: s.effectiveAt.toISOString(),
  });

/**
 * A review as the person asked reads it (FIX-HO-014 P4-5): never the person's id; the five answers
 * of their own submission (`null` when unanswered or not yet submitted).
 */
export interface ReviewDto {
  readonly id: string;
  readonly work_order_id: string;
  readonly state: string;
  readonly requested_at: string;
  readonly submitted_at: string | null;
  readonly answers: FeedbackAnswers;
  readonly version: number;
}

export const toReviewDto = (r: Review): ReviewDto =>
  Object.freeze({
    id: r.id,
    work_order_id: r.workOrderId,
    state: r.state,
    requested_at: r.requestedAt.toISOString(),
    submitted_at: r.submittedAt === null ? null : r.submittedAt.toISOString(),
    answers: Object.freeze({ ...r.answers }),
    version: r.version,
  });

/**
 * A referral as its referrer reads it (FIX-ENG-008 plan D-5; OD-W9-09 option B): the reference and
 * the state only. Never a count, a time of attribution, a name, an address or an account: with one
 * neighbour, any of them would name who joined.
 */
export interface ReferralDto {
  readonly reference: string;
  readonly state: string;
  readonly created_at: string;
}

export const toReferralDto = (r: Referral): ReferralDto =>
  Object.freeze({
    reference: r.reference,
    state: r.state,
    created_at: r.createdAt.toISOString(),
  });
