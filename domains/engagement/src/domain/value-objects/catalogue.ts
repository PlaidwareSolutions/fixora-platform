import type { DeliveryChannel, MessageClass } from './vocabulary.js';

/**
 * The Wave 7 notification catalogue (FIX-ENG-002 plan D-3; OD-W7-18 option A, lead-adopted
 * 2026-11-23 under the founder's standing delegation, recorded in round 19). Homeowner in-app notices
 * only, and since FIX-CON-013 Part 3 one in-app notice to a company's administrators: technician
 * notices are deferred, no email notice is listed (email stays switched off,
 * OD-W7-03), and no marketing notice exists (outline section 6). Each entry names the Customer &
 * Identity topic its preference is read under, the template key its wording comes from, and the one
 * related record type it may carry: a plain record name, never another domain's sensitive fact
 * (FIX-ENG-001 review m9). The related record of each event is confirmed by FIX-ENG-004 when it
 * builds the consumer. A notice renders its template version verbatim (D-4): no variable exists, so
 * no price, estimate, payment, address or safety text can enter a notice from a record.
 */

/** OD-W7-18 option A: the Customer & Identity topics Wave 7 sends under (`marketing` is never sent). */
export const NOTIFICATION_TOPICS = Object.freeze(['service_updates', 'account_notices'] as const);
export type NotificationTopic = (typeof NOTIFICATION_TOPICS)[number];

/** FIX-ENG-007 D-2: the one topic a promotional notice is sent under (FD-14 statement 1). */
export const MARKETING_TOPIC = 'marketing';
export type PromotionalTopic = typeof MARKETING_TOPIC;

export interface CatalogueEntry {
  readonly notificationType: string;
  readonly channels: readonly DeliveryChannel[];
  readonly topic: NotificationTopic | PromotionalTopic;
  /** FIX-ENG-007 D-2: a promotional entry renders only promotional templates, and the reverse. */
  readonly messageClass: MessageClass;
  /** The template key of the wording; the type's own code. */
  readonly templateKey: string;
  readonly relatedRecordType: string;
}

const entry = (
  notificationType: string,
  topic: NotificationTopic,
  relatedRecordType: string,
): CatalogueEntry =>
  Object.freeze({
    notificationType,
    channels: Object.freeze(['IN_APP'] as const),
    topic,
    messageClass: 'TRANSACTIONAL' as const,
    templateKey: notificationType,
    relatedRecordType,
  });

export const NOTIFICATION_CATALOGUE: readonly CatalogueEntry[] = Object.freeze([
  entry('DIAGNOSTIC_RESULT_READY', 'service_updates', 'DIAGNOSTIC_CASE'),
  entry('TECHNICIAN_ASSIGNED', 'service_updates', 'SERVICE_REQUEST'),
  entry('APPOINTMENT_SCHEDULED', 'service_updates', 'APPOINTMENT'),
  entry('SCOPE_CHANGE_REQUESTED', 'service_updates', 'WORK_ORDER'),
  entry('WORK_COMPLETED', 'service_updates', 'WORK_ORDER'),
  // G-FUL-002-1, Q7a: staff closed the job before its work started
  entry('REQUEST_CLOSED_BEFORE_WORK', 'service_updates', 'SERVICE_REQUEST'),
  // G-ID-009-4, part 2: staff asked the homeowner a question, on the page of the request
  entry('HOMEOWNER_QUESTION_ASKED', 'service_updates', 'SERVICE_REQUEST'),
  entry('PRIVACY_EXPORT_READY', 'account_notices', 'PRIVACY_EXPORT'),
  // FIX-CON-013 Part 3: to every administrator of the company; no switch stops it (`delivery-rules.ts`)
  entry('PAYEE_SETUP_REQUESTED', 'account_notices', 'ORGANIZATION'),
]);

/**
 * FIX-ENG-007 plan D-2 (OD-W9-03 option C, founder round 27): the promotional catalogue, keyed by
 * Growth's closed campaign type (the WHY, Growth's; the HOW, Engagement's). Built for in-app and
 * email, information only, under the `marketing` topic, about a Growth campaign recipient. Nothing
 * reaches a real person while the promotional switch-on record is `null` (D-12). No price, offer or
 * amount exists in any entry (OD-W9-08 A); wording is staff-written (OD-W9-20 A).
 */
export interface PromotionalCatalogueEntry extends CatalogueEntry {
  readonly campaignType: string;
}

export const PROMOTIONAL_CATALOGUE: readonly PromotionalCatalogueEntry[] = Object.freeze([
  Object.freeze({
    campaignType: 'SEASONAL_MAINTENANCE_REMINDER',
    notificationType: 'PROMOTIONAL_SEASONAL_MAINTENANCE_REMINDER',
    channels: Object.freeze(['IN_APP', 'EMAIL'] as const),
    topic: MARKETING_TOPIC,
    messageClass: 'PROMOTIONAL' as const,
    templateKey: 'PROMOTIONAL_SEASONAL_MAINTENANCE_REMINDER',
    relatedRecordType: 'CAMPAIGN_RECIPIENT',
  }),
]);

/** The related record type of every promotional notice (the Growth campaign recipient, D-2). */
export const CAMPAIGN_RECIPIENT_RECORD = 'CAMPAIGN_RECIPIENT';

const ALL_ENTRIES: readonly CatalogueEntry[] = Object.freeze([
  ...NOTIFICATION_CATALOGUE,
  ...PROMOTIONAL_CATALOGUE,
]);

/** The entry of a notification type, transactional or promotional. */
export function catalogueEntry(notificationType: unknown): CatalogueEntry | undefined {
  return ALL_ENTRIES.find((e) => e.notificationType === notificationType);
}

/** FIX-ENG-007 D-3: the promotional entry Engagement maps Growth's campaign type to, if any. */
export function promotionalEntryOf(campaignType: unknown): PromotionalCatalogueEntry | undefined {
  return PROMOTIONAL_CATALOGUE.find((e) => e.campaignType === campaignType);
}

/** The catalogue entry whose template key and channel these are, if any (CreateTemplateVersion). */
export function catalogueTemplate(
  templateKey: unknown,
  channel: unknown,
): CatalogueEntry | undefined {
  return ALL_ENTRIES.find(
    (e) => e.templateKey === templateKey && (e.channels as readonly unknown[]).includes(channel),
  );
}
