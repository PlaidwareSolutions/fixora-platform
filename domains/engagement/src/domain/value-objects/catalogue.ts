import type { DeliveryChannel } from './vocabulary.js';

/**
 * The Wave 7 notification catalogue (FIX-ENG-002 plan D-3; OD-W7-18 option A, lead-adopted
 * 2026-11-23 under the founder's standing delegation, recorded in round 19). Homeowner in-app notices
 * only: technician notices are deferred, no email notice is listed (email stays switched off,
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

export interface CatalogueEntry {
  readonly notificationType: string;
  readonly channels: readonly DeliveryChannel[];
  readonly topic: NotificationTopic;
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
    templateKey: notificationType,
    relatedRecordType,
  });

export const NOTIFICATION_CATALOGUE: readonly CatalogueEntry[] = Object.freeze([
  entry('DIAGNOSTIC_RESULT_READY', 'service_updates', 'DIAGNOSTIC_CASE'),
  entry('TECHNICIAN_ASSIGNED', 'service_updates', 'SERVICE_REQUEST'),
  entry('APPOINTMENT_SCHEDULED', 'service_updates', 'APPOINTMENT'),
  entry('SCOPE_CHANGE_REQUESTED', 'service_updates', 'WORK_ORDER'),
  entry('WORK_COMPLETED', 'service_updates', 'WORK_ORDER'),
  entry('PRIVACY_EXPORT_READY', 'account_notices', 'PRIVACY_EXPORT'),
]);

export function catalogueEntry(notificationType: unknown): CatalogueEntry | undefined {
  return NOTIFICATION_CATALOGUE.find((e) => e.notificationType === notificationType);
}

/** The catalogue entry whose template key and channel these are, if any (CreateTemplateVersion). */
export function catalogueTemplate(
  templateKey: unknown,
  channel: unknown,
): CatalogueEntry | undefined {
  return NOTIFICATION_CATALOGUE.find(
    (e) => e.templateKey === templateKey && (e.channels as readonly unknown[]).includes(channel),
  );
}
