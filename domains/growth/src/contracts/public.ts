/**
 * @fixora/domain-growth - public application contract (`contracts/public.ts`).
 *
 * FIX-GROW-001: the closed vocabularies, as constants and types only. No DTO is published: the
 * queries that return them, and so their shape, are FIX-GROW-002's. This file is the domain's sole
 * public entry point ("." in the exports map): other domains and applications can import nothing
 * else from this package. No repository, row, SQL, `Transaction` or persistence type is exported,
 * and no recipient, user, property or segment value is named; the contract test holds the runtime
 * export list.
 */
export {
  CAMPAIGN_STATES,
  CAMPAIGN_TYPES,
  GATED_SEGMENT_ATTRIBUTES,
  LIFECYCLE_STATES,
  RECIPIENT_STATES,
  SEGMENT_ATTRIBUTES,
  TRIGGER_TYPES,
} from '../domain/value-objects/vocabulary.js';
export type {
  CampaignState,
  CampaignType,
  LifecycleStateName,
  RecipientState,
  SegmentAttribute,
  TriggerType,
} from '../domain/value-objects/vocabulary.js';
