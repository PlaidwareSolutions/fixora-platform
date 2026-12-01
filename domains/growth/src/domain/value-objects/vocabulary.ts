/**
 * The closed vocabularies of the `growth` schema (FIX-GROW-001 decisions D-5 to D-8, D-11, D-13,
 * D-14). Each list is held equal to its named CHECK constraint of the `_growth-foundation.sql`
 * migration by the schema suite. The campaign and recipient states are those of Growth
 * specification section 5; the moves between them are FIX-GROW-003's. A value no source defines
 * is not here: rule codes, reason codes, segment values and attribution event types stay opaque.
 */

export const CAMPAIGN_STATES = Object.freeze([
  'DRAFT',
  'VALIDATED',
  'SCHEDULED',
  'RUNNING',
  'PAUSED',
  'COMPLETED',
  'CANCELLED',
] as const);
export type CampaignState = (typeof CAMPAIGN_STATES)[number];

export const RECIPIENT_STATES = Object.freeze([
  'CANDIDATE',
  'ELIGIBLE',
  'SEND_REQUESTED',
  'SENT',
  'CONVERTED',
  'SUPPRESSED',
  'INELIGIBLE',
  'FAILED',
] as const);
export type RecipientState = (typeof RECIPIENT_STATES)[number];

/** The recipient states that name a reason (the suppression evidence of decision D-11). */
export const REFUSED_RECIPIENT_STATES = Object.freeze([
  'SUPPRESSED',
  'INELIGIBLE',
  'FAILED',
] as const satisfies readonly RecipientState[]);

/** The recipient states that need the instant of the live consent read (invariant 2; D-11). */
export const CONSENT_CHECKED_RECIPIENT_STATES = Object.freeze([
  'SEND_REQUESTED',
  'SENT',
  'CONVERTED',
] as const satisfies readonly RecipientState[]);

/**
 * Decision D-5 (OD-W9-04 (i), founder round 27): the seasonal maintenance reminder is the only
 * campaign type. Any other type needs a founder answer and an expand migration.
 */
export const CAMPAIGN_TYPES = Object.freeze(['SEASONAL_MAINTENANCE_REMINDER'] as const);
export type CampaignType = (typeof CAMPAIGN_TYPES)[number];

/** Decision D-8 (OD-W9-04 (i)): staff pick the date per run; event triggers have no producer. */
export const TRIGGER_TYPES = Object.freeze(['STAFF_SCHEDULED'] as const);
export type TriggerType = (typeof TRIGGER_TYPES)[number];

/**
 * Decision D-7 (OD-W9-07, founder round 27): the closed allowlist of facts a segment may use. A
 * closed vocabulary, never a free-form query.
 */
export const SEGMENT_ATTRIBUTES = Object.freeze([
  'OPEN_SERVICE_REGION',
  'MARKETING_CONSENT',
  'COMMUNICATION_PREFERENCE',
  'EQUIPMENT_TYPE',
  'PAST_SERVICE',
] as const);
export type SegmentAttribute = (typeof SEGMENT_ATTRIBUTES)[number];

/**
 * OD-W9-07 and OD-W9-22: on the allowlist but refused, fail-closed, until counsel answers the
 * purpose-limitation question (`segments_attribute_gated_check`).
 */
export const GATED_SEGMENT_ATTRIBUTES = Object.freeze([
  'EQUIPMENT_TYPE',
  'PAST_SERVICE',
] as const satisfies readonly SegmentAttribute[]);

/** The one attribute that carries no value: the recipient must hold the consent (D-7). */
export const VALUELESS_SEGMENT_ATTRIBUTE = 'MARKETING_CONSENT' satisfies SegmentAttribute;

/**
 * Decision D-13 (OD-W9-26 A): only the lifecycle states derivable from registered events, never a
 * score.
 */
export const LIFECYCLE_STATES = Object.freeze([
  'REGISTERED',
  'PROPERTY_CREATED',
  'FIRST_DIAGNOSIS',
  'FIRST_SERVICE_REQUEST',
  'FIRST_COMPLETED_JOB',
] as const);
export type LifecycleStateName = (typeof LIFECYCLE_STATES)[number];

/** The aggregates an operation id is recorded against (decision D-14). */
export const OPERATION_AGGREGATES = Object.freeze([
  'AudienceDefinition',
  'Campaign',
  'CampaignRun',
  'CampaignRecipient',
  'Attribution',
  'LifecycleState',
] as const);
export type OperationAggregate = (typeof OPERATION_AGGREGATES)[number];

const member =
  <T extends string>(values: readonly T[]) =>
  (value: unknown): value is T =>
    typeof value === 'string' && (values as readonly string[]).includes(value);

export const isCampaignState = member(CAMPAIGN_STATES);
export const isRecipientState = member(RECIPIENT_STATES);
export const isCampaignType = member(CAMPAIGN_TYPES);
export const isTriggerType = member(TRIGGER_TYPES);
export const isSegmentAttribute = member(SEGMENT_ATTRIBUTES);
export const isGatedSegmentAttribute = member(GATED_SEGMENT_ATTRIBUTES);
export const isLifecycleStateName = member(LIFECYCLE_STATES);
export const isOperationAggregate = member(OPERATION_AGGREGATES);
export const isRefusedRecipientState = member(REFUSED_RECIPIENT_STATES);
export const isConsentCheckedRecipientState = member(CONSENT_CHECKED_RECIPIENT_STATES);
