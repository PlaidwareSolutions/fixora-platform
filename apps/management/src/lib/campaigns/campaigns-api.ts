import type {
  GrowthAudienceListResponse,
  GrowthCampaignListResponse,
  GrowthCampaignResponse,
  GrowthCampaignRunStatusResponse,
  GrowthSegmentResponse,
} from '@fixora/api-client';

import {
  type CommandDeps,
  type CommandResult,
  keyed,
  readWith,
  submit,
} from '../commands/command-api';
import { type CampaignRefusal, campaignRefusalOf } from './refusals';
import { CAMPAIGN_TYPE } from './rules';

/**
 * Every call the campaign screens make (FIX-MGMT-010 D-3): twelve Growth staff routes under
 * `/api/v1/manage/growth`, through the shared command layer. The reads take no key. Each command
 * takes one key per submission, reused on a retry of the same body, so a step-up resend is the same
 * request (FIX-API-003). Approving (`scheduleCampaign`) and starting a run are staff power actions.
 * No call reads a recipient, an attribution or a person's lifecycle state (D-11).
 */

export type CampaignResult<T> = CommandResult<T, CampaignRefusal>;

export const CAMPAIGNS_SCOPE = 'campaigns';

/** The list screen: the newest campaigns and the newest audiences. */
export interface CampaignsView {
  readonly campaigns: GrowthCampaignListResponse;
  readonly audiences: GrowthAudienceListResponse;
}

export function readCampaignPage(
  deps: CommandDeps,
  after?: string,
): Promise<CampaignResult<GrowthCampaignListResponse>> {
  return readWith(deps, campaignRefusalOf, (correlationId) =>
    deps.api.call('listCampaigns', {
      query: after === undefined ? {} : { after },
      correlationId,
    }),
  );
}

export function readAudiences(
  deps: CommandDeps,
): Promise<CampaignResult<GrowthAudienceListResponse>> {
  return readWith(deps, campaignRefusalOf, (correlationId) =>
    deps.api.call('listAudiences', { query: {}, correlationId }),
  );
}

/** Both lists, or the first refusal. */
export async function readCampaigns(deps: CommandDeps): Promise<CampaignResult<CampaignsView>> {
  const campaigns = await readCampaignPage(deps);
  if (!campaigns.ok) return campaigns;
  const audiences = await readAudiences(deps);
  if (!audiences.ok) return audiences;
  return {
    ok: true,
    data: { campaigns: campaigns.data, audiences: audiences.data },
    replayed: false,
  };
}

/** One campaign with the status of each of its runs and the audiences its versions may name. */
export interface CampaignDetail {
  readonly campaign: GrowthCampaignResponse;
  readonly runs: readonly GrowthCampaignRunStatusResponse[];
  readonly audiences: GrowthAudienceListResponse;
}

export async function readCampaign(
  deps: CommandDeps,
  campaignId: string,
): Promise<CampaignResult<CampaignDetail>> {
  const campaign = await readWith(deps, campaignRefusalOf, (correlationId) =>
    deps.api.call('getCampaign', { params: { campaignId }, correlationId }),
  );
  if (!campaign.ok) return campaign;
  const runs: GrowthCampaignRunStatusResponse[] = [];
  for (const run of campaign.data.runs) {
    const status = await readWith(deps, campaignRefusalOf, (correlationId) =>
      deps.api.call('getCampaignRun', { params: { campaignRunId: run.id }, correlationId }),
    );
    if (!status.ok) return status;
    runs.push(status.data);
  }
  const audiences = await readAudiences(deps);
  if (!audiences.ok) return audiences;
  return {
    ok: true,
    data: { campaign: campaign.data, runs, audiences: audiences.data },
    replayed: false,
  };
}

/** A draft of the one decided type (D-4): the type is never a choice. */
export function createCampaign(
  deps: CommandDeps,
  displayName: string,
  reason: string,
): Promise<CampaignResult<GrowthCampaignResponse>> {
  const body = { campaign_type: CAMPAIGN_TYPE, display_name: displayName, reason };
  return submit(deps, campaignRefusalOf, `${CAMPAIGNS_SCOPE}:create`, body, (intent) =>
    deps.api.call('createCampaign', { body, ...keyed(intent) }),
  );
}

/** Where a criterion goes: an audience read, or a new one named here. Exactly one. */
export type AudienceTarget =
  | { readonly kind: 'existing'; readonly audienceDefinitionId: string }
  | { readonly kind: 'new'; readonly displayName: string };

export function createSegment(
  deps: CommandDeps,
  target: AudienceTarget,
  criterion: { readonly attribute: string; readonly value: string | undefined },
  reason: string,
): Promise<CampaignResult<GrowthSegmentResponse>> {
  const body = {
    ...(target.kind === 'existing'
      ? { audience_definition_id: target.audienceDefinitionId }
      : { audience_display_name: target.displayName }),
    attribute: criterion.attribute,
    ...(criterion.value === undefined ? {} : { attribute_value: criterion.value }),
    reason,
  };
  return submit(deps, campaignRefusalOf, `${CAMPAIGNS_SCOPE}:segment`, body, (intent) =>
    deps.api.call('createSegment', { body, ...keyed(intent) }),
  );
}

type Versioned = Pick<GrowthCampaignResponse, 'id' | 'version'>;

/**
 * A version whose outcome is not known is sent again as it was, so the same press repeated adds no
 * second one. Another reason is another request: once the campaign was read again it can add a second
 * version, also when the first was added. The page lists the versions there are.
 */
export function createCampaignVersion(
  deps: CommandDeps,
  campaign: Versioned,
  audienceDefinitionId: string,
  reason: string,
): Promise<CampaignResult<GrowthCampaignResponse>> {
  const scope = `${CAMPAIGNS_SCOPE}:version:${campaign.id}`;
  const body = deps.drafts.openBody(scope, {
    audience_definition_id: audienceDefinitionId,
    expected_version: campaign.version,
    reason,
  });
  const params = { campaignId: campaign.id };
  return submit(deps, campaignRefusalOf, scope, body, (intent) =>
    deps.api.call('createCampaignVersion', { params, body, ...keyed(intent) }),
  );
}

export function validateCampaign(
  deps: CommandDeps,
  campaign: Versioned,
  campaignVersionId: string,
  reason: string,
): Promise<CampaignResult<GrowthCampaignResponse>> {
  const body = {
    campaign_version_id: campaignVersionId,
    expected_version: campaign.version,
    reason,
  };
  const params = { campaignId: campaign.id };
  return submit(
    deps,
    campaignRefusalOf,
    `${CAMPAIGNS_SCOPE}:validate:${campaign.id}`,
    body,
    (intent) => deps.api.call('validateCampaign', { params, body, ...keyed(intent) }),
  );
}

/** The approval (OD-W9-06): the validated version, and the instant of its run. */
export function scheduleCampaign(
  deps: CommandDeps,
  campaign: Versioned,
  campaignVersionId: string,
  scheduledFor: string,
  reason: string,
): Promise<CampaignResult<GrowthCampaignResponse>> {
  const body = {
    campaign_version_id: campaignVersionId,
    scheduled_for: scheduledFor,
    expected_version: campaign.version,
    reason,
  };
  const params = { campaignId: campaign.id };
  return submit(
    deps,
    campaignRefusalOf,
    `${CAMPAIGNS_SCOPE}:schedule:${campaign.id}`,
    body,
    (intent) => deps.api.call('scheduleCampaign', { params, body, ...keyed(intent) }),
  );
}

export type RunStep = 'start' | 'pause' | 'complete';

export function runCampaign(
  deps: CommandDeps,
  step: RunStep,
  campaign: Versioned,
  reason: string,
): Promise<CampaignResult<GrowthCampaignResponse>> {
  const body = { expected_version: campaign.version, reason };
  const params = { campaignId: campaign.id };
  return submit(
    deps,
    campaignRefusalOf,
    `${CAMPAIGNS_SCOPE}:${step}:${campaign.id}`,
    body,
    (intent) =>
      step === 'start'
        ? deps.api.call('startCampaignRun', { params, body, ...keyed(intent) })
        : step === 'pause'
          ? deps.api.call('pauseCampaign', { params, body, ...keyed(intent) })
          : deps.api.call('completeCampaign', { params, body, ...keyed(intent) }),
  );
}
