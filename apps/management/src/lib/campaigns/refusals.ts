import type { ApiFailure } from '@fixora/api-client';

import {
  BASE_REFUSAL_COPY,
  type BaseRefusalId,
  type Mapped,
  type Refusal,
  type RefusalCopy,
  refusalWith,
} from '../commands/refusals';

/**
 * The Growth codes the twelve campaign and audience routes answer (FIX-MGMT-010 D-12; the routes'
 * `x-fixora-error-codes`, held to this table by `refusals.test.ts`). `VERSION_CONFLICT` is the base
 * mapping. Only the closed `fields` of a request refusal are read: no server prose and no
 * identifier reaches the screen.
 */

export type CampaignRefusalId =
  | 'request_invalid'
  | 'write_conflict'
  | 'write_rejected'
  | 'campaign_not_found'
  | 'version_not_found'
  | 'run_not_found'
  | 'audience_not_found'
  | 'not_draft'
  | 'version_frozen'
  | 'wrong_state'
  | 'precondition'
  | 'type_undecided'
  | 'capacity_not_permitted'
  | 'attribute_not_allowed'
  | 'attribute_gated'
  | 'approver_is_drafter'
  | 'approver_ineligible'
  | 'proposer_ineligible'
  | 'drafter_unknown';

/** The request fields a refusal can name (the bodies and the queries of these routes). */
export const CAMPAIGN_FIELDS = [
  'campaign_type',
  'display_name',
  'audience_definition_id',
  'audience_display_name',
  'attribute',
  'attribute_value',
  'campaign_version_id',
  'scheduled_for',
  'expected_version',
  'reason',
  'limit',
  'after',
  'body',
] as const;
export type CampaignField = (typeof CAMPAIGN_FIELDS)[number];

export interface CampaignRefusal extends Refusal<CampaignRefusalId> {
  /** The fields a `request_invalid` names, from the closed set; empty when none is known. */
  readonly fields?: readonly CampaignField[];
}

export const CAMPAIGN_CODES: Readonly<Record<string, Mapped<CampaignRefusalId>>> = Object.freeze({
  GROWTH_REQUEST_INVALID: { id: 'request_invalid', effect: 'keep' },
  // another change landed on the same record first: read again
  GROWTH_WRITE_CONFLICT: { id: 'write_conflict', effect: 'refetch' },
  GROWTH_WRITE_REJECTED: { id: 'write_rejected', effect: 'refetch' },
  GROWTH_CAMPAIGN_NOT_FOUND: { id: 'campaign_not_found', effect: 'refetch' },
  GROWTH_CAMPAIGN_VERSION_NOT_FOUND: { id: 'version_not_found', effect: 'refetch' },
  GROWTH_CAMPAIGN_RUN_NOT_FOUND: { id: 'run_not_found', effect: 'refetch' },
  GROWTH_AUDIENCE_DEFINITION_NOT_FOUND: { id: 'audience_not_found', effect: 'refetch' },
  // the campaign moved since it was read
  GROWTH_CAMPAIGN_NOT_DRAFT: { id: 'not_draft', effect: 'refetch' },
  GROWTH_CAMPAIGN_VERSION_IMMUTABLE: { id: 'version_frozen', effect: 'refetch' },
  GROWTH_INVALID_STATE_TRANSITION: { id: 'wrong_state', effect: 'refetch' },
  GROWTH_PRECONDITION_NOT_MET: { id: 'precondition', effect: 'refetch' },
  // founder-decided rules: nothing to read again
  GROWTH_CAMPAIGN_TYPE_UNDECIDED: { id: 'type_undecided', effect: 'keep' },
  GROWTH_CAPACITY_CAMPAIGN_NOT_PERMITTED: { id: 'capacity_not_permitted', effect: 'keep' },
  GROWTH_SEGMENT_ATTRIBUTE_NOT_ALLOWED: { id: 'attribute_not_allowed', effect: 'keep' },
  GROWTH_SEGMENT_ATTRIBUTE_GATED: { id: 'attribute_gated', effect: 'keep' },
  // the second person (OD-W9-06)
  GROWTH_APPROVER_IS_DRAFTER: { id: 'approver_is_drafter', effect: 'keep' },
  GROWTH_APPROVER_INELIGIBLE: { id: 'approver_ineligible', effect: 'keep' },
  GROWTH_PROPOSER_INELIGIBLE: { id: 'proposer_ineligible', effect: 'keep' },
  GROWTH_DRAFTER_UNKNOWN: { id: 'drafter_unknown', effect: 'keep' },
});

function fieldsOf(details: Readonly<Record<string, unknown>>): readonly CampaignField[] {
  const raw = Object.hasOwn(details, 'fields') ? details.fields : undefined;
  if (!Array.isArray(raw)) return [];
  return CAMPAIGN_FIELDS.filter((field) => raw.includes(field));
}

/** The refusal of a failure on a campaign or audience route. */
export function campaignRefusalOf(failure: ApiFailure): CampaignRefusal {
  const refusal = refusalWith(CAMPAIGN_CODES, failure);
  if (failure.kind !== 'api') return refusal;
  return refusal.id === 'request_invalid'
    ? { ...refusal, fields: fieldsOf(failure.details) }
    : refusal;
}

const OWN_COPY: Readonly<Record<CampaignRefusalId, RefusalCopy>> = Object.freeze({
  request_invalid: {
    title: 'The server did not accept what was sent',
    body: 'Check each field against the rule shown beside it. A run must be scheduled for a time in the future. What you typed is kept.',
  },
  write_conflict: {
    title: 'Something else changed this first',
    body: 'An audience that a campaign version already names takes no more criteria, and two changes cannot land at once. What is shown was read again. Nothing was changed.',
  },
  write_rejected: {
    title: 'The server did not record this',
    body: 'What is shown was read again. Nothing was changed.',
  },
  campaign_not_found: {
    title: 'That campaign was not found',
    body: 'Nothing was changed. Go back to the list of campaigns.',
  },
  version_not_found: {
    title: 'That version is not a version of this campaign',
    body: 'The campaign was read again. Nothing was changed.',
  },
  run_not_found: {
    title: 'That run was not found',
    body: 'The campaign was read again.',
  },
  audience_not_found: {
    title: 'That audience was not found',
    body: 'The audiences were read again. Nothing was changed.',
  },
  not_draft: {
    title: 'The campaign is no longer a draft',
    body: 'Only a draft takes a new version. The campaign was read again. Nothing was changed.',
  },
  version_frozen: {
    title: 'That version can no longer be changed',
    body: 'A version is fixed once it is validated. The campaign was read again. Nothing was changed.',
  },
  wrong_state: {
    title: 'The campaign is not in a state that allows this',
    body: 'It changed since it was read. The campaign was read again. Nothing was changed.',
  },
  precondition: {
    title: 'The campaign is not ready for this',
    body: 'Something this step needs is missing or has changed: for example a version needs an audience with at least one criterion before it is validated, only the validated version can be approved, and a run can be started once. The campaign was read again. Nothing was changed.',
  },
  type_undecided: {
    title: 'That kind of campaign is not decided',
    body: 'The seasonal maintenance reminder is the only kind of campaign the founder has decided. Nothing was changed.',
  },
  capacity_not_permitted: {
    title: 'Capacity campaigns are not permitted',
    body: 'A campaign that fills spare capacity is not decided. Nothing was changed.',
  },
  attribute_not_allowed: {
    title: 'That criterion is not on the allowed list',
    body: 'An audience is built only from the criteria the founder allowed. Nothing was changed. What you typed is kept.',
  },
  attribute_gated: {
    title: 'That criterion waits for legal advice',
    body: 'Equipment type and past service cannot be used to choose an audience until counsel answers. Nothing was changed.',
  },
  approver_is_drafter: {
    title: 'A second person is required',
    body: 'You created or validated this campaign, or wrote part of it: its version, its audience or one of its criteria. Another administrator must approve it. Nothing was changed.',
  },
  approver_ineligible: {
    title: 'Your permission to approve campaigns has ended',
    body: 'Nothing was changed. Contact your administrator.',
  },
  proposer_ineligible: {
    title: 'The person who validated this can no longer draft campaigns',
    body: 'It cannot be approved. Nothing was changed.',
  },
  drafter_unknown: {
    title: 'Part of this campaign has no recorded author',
    body: 'The second-person rule cannot be checked, so it cannot be approved. Nothing was changed.',
  },
});

export function campaignCopy(id: CampaignRefusalId | BaseRefusalId): RefusalCopy {
  return (
    (OWN_COPY as Readonly<Record<string, RefusalCopy>>)[id] ??
    BASE_REFUSAL_COPY[id as BaseRefusalId]
  );
}
