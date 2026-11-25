/**
 * @fixora/domain-engagement - public application contract (`contracts/public.ts`).
 *
 * FIX-ENG-001: the closed vocabularies, as constants and types only. FIX-ENG-002 adds the types of
 * the DTOs its queries and commands return (type-only: no runtime export changes). This file is the
 * domain's public entry point ("." in the exports map); the composition root alone also reaches
 * `./application`. No repository, row, SQL, `Transaction` or persistence type is exported, and no
 * provider reference is named; the contract test holds the runtime export list.
 */
export {
  DELIVERY_CHANNELS,
  NOTIFICATION_STATES,
  REVIEW_STATES,
} from '../domain/value-objects/vocabulary.js';
export type {
  DeliveryChannel,
  NotificationState,
  ReviewState,
} from '../domain/value-objects/vocabulary.js';
export type {
  DeliveryAttemptDto,
  DeliveryStatusDto,
  InboxNotificationDto,
  NotificationDto,
  ReviewDto,
  SuppressionDto,
  TemplateVersionDto,
} from '../domain/aggregates/dto.js';
