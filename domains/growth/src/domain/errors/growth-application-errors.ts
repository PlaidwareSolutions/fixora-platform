import { defineError } from '@fixora/platform-errors';

const OWNER = 'FIX-GROW-002';

/**
 * The refusals the Growth commands and queries add (FIX-GROW-002 plan D-15). Fixed messages;
 * `details` hold closed values only (field names), never a user id, a property id or a segment
 * value. The state-machine refusals stay FIX-GROW-003's and the repository refusals FIX-GROW-001's.
 */

/** A malformed request: `details.fields` names each field, sorted. Nothing was read or written. */
export const GROWTH_REQUEST_INVALID = defineError({
  code: 'GROWTH_REQUEST_INVALID',
  category: 'VALIDATION',
  status: 400,
  retryable: false,
  message: 'The request is not valid.',
  owner: OWNER,
});

/** `GetSegment` of an unknown segment. */
export const GROWTH_SEGMENT_NOT_FOUND = defineError({
  code: 'GROWTH_SEGMENT_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The segment was not found.',
  owner: OWNER,
});

/** A new version, or a change to one, on a campaign that is no longer a draft (D-6). */
export const GROWTH_CAMPAIGN_NOT_DRAFT = defineError({
  code: 'GROWTH_CAMPAIGN_NOT_DRAFT',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'Only a draft campaign takes a new version.',
  owner: OWNER,
});

/**
 * OD-W9-06 (D-4): a part of the version to approve has no recorded drafter (a row written before the
 * drafter was recorded), so the second person cannot be proved; the approval is refused.
 */
export const GROWTH_DRAFTER_UNKNOWN = defineError({
  code: 'GROWTH_DRAFTER_UNKNOWN',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The drafter of the campaign version is not recorded.',
  owner: OWNER,
});

/**
 * Review m-7: a recipient is evaluated only while its campaign is `RUNNING` (a scheduled, paused or
 * completed campaign decides nobody). `details.state`: the campaign's state. Nothing is read or written.
 */
export const GROWTH_CAMPAIGN_NOT_RUNNING = defineError({
  code: 'GROWTH_CAMPAIGN_NOT_RUNNING',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The campaign is not running.',
  owner: OWNER,
});

/** D-8 (the FIX-PLAT-010 D-16 rule): the approver no longer holds `campaign.approve`. */
export const GROWTH_APPROVER_INELIGIBLE = defineError({
  code: 'GROWTH_APPROVER_INELIGIBLE',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The approver does not hold the campaign approval permission.',
  owner: OWNER,
});

/** D-8: the staff member who validated the version no longer holds `campaign.draft`. */
export const GROWTH_PROPOSER_INELIGIBLE = defineError({
  code: 'GROWTH_PROPOSER_INELIGIBLE',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The staff member who proposed the campaign no longer holds the draft permission.',
  owner: OWNER,
});

/**
 * OD-W9-26 A placeholder (D-13): "no lifecycle state is recorded" until FIX-GROW-004's
 * `LifecycleRecalculation` names the rule that derives a state from registered events.
 */
export const GROWTH_LIFECYCLE_RULE_UNDECIDED = defineError({
  code: 'GROWTH_LIFECYCLE_RULE_UNDECIDED',
  category: 'POLICY',
  status: 422,
  retryable: false,
  message: 'No lifecycle rule is decided; no lifecycle state is recorded.',
  owner: OWNER,
});

export const GROWTH_APPLICATION_ERRORS = Object.freeze([
  GROWTH_REQUEST_INVALID,
  GROWTH_SEGMENT_NOT_FOUND,
  GROWTH_CAMPAIGN_NOT_DRAFT,
  GROWTH_DRAFTER_UNKNOWN,
  GROWTH_APPROVER_INELIGIBLE,
  GROWTH_PROPOSER_INELIGIBLE,
  GROWTH_CAMPAIGN_NOT_RUNNING,
  GROWTH_LIFECYCLE_RULE_UNDECIDED,
]);
