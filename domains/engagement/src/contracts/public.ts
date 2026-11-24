/**
 * @fixora/domain-engagement - public application contract (`contracts/public.ts`).
 *
 * FIX-ENG-001: the closed vocabularies, as constants and types only. No DTO is published: the
 * queries that return them, and so their shape, are FIX-ENG-002's. This file is the domain's sole
 * public entry point ("." in the exports map): other domains and applications can import nothing
 * else from this package. No repository, row, SQL, `Transaction` or persistence type is exported,
 * and no provider reference or template wording is named; the contract test holds the runtime
 * export list. The commands and queries arrive with FIX-ENG-002.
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
