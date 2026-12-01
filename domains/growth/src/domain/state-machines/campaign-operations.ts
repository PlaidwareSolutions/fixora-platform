import type {
  Campaign,
  CampaignStateChange,
  CampaignVersion,
  CampaignVersionContents,
  Segment,
} from '../aggregates/model.js';
import { assertThat, isRecord, isUuid } from '../value-objects/checks.js';
import { mintChange } from './changes.js';
import {
  PAUSE_CAUSES,
  type PauseCause,
  type TransitionEvidence,
  type TransitionRecord,
  assertCampaign,
  assertRun,
  assertRunOf,
  isOpenRun,
  moveTarget,
  precondition,
  record,
} from './common.js';
import {
  type CampaignApproval,
  assertCampaignTypeDecided,
  assertDemandSourcePermitted,
  assertSecondPersonApproval,
  assertSegmentAttributePermitted,
} from './invariant-rules.js';
import { CAMPAIGN_MACHINE, type CampaignOperation } from './transitions.js';

/**
 * The `Campaign` operations (FIX-GROW-003 plan section 3, decisions D-3 to D-6). Pure functions of
 * the loaded campaign and explicit inputs, each returning the minted change to save under the
 * version it read and one transition record, or throwing having written nothing. The table is
 * checked first, so an illegal pair is always `GROWTH_INVALID_STATE_TRANSITION`.
 *
 * The campaign's state is the state of its one run (G-GROW-001-3, decision D-6): `startCampaignRun`
 * starts it, `pauseCampaign` stops further send requests (the repository refuses a send request
 * once the pause commits, decision D-7; a pause is final, review M-2) and `completeCampaign` ends
 * it. FIX-GROW-002 writes the run's start and end (`recordRunStarted`, `recordRunEnded`) in the
 * same transaction as the move.
 */

export interface CampaignMove {
  readonly change: CampaignStateChange;
  readonly transition: TransitionRecord;
}

function move(
  campaign: Campaign,
  operation: CampaignOperation,
  extra: TransitionEvidence = {},
): CampaignMove {
  const to = moveTarget(CAMPAIGN_MACHINE, campaign.state, operation);
  return Object.freeze({
    change: mintChange({
      id: campaign.id,
      expectedState: campaign.state,
      state: to,
      version: campaign.version,
    }),
    transition: record(CAMPAIGN_MACHINE, operation, campaign, campaign.state, to, extra),
  });
}

/**
 * `ValidateCampaign`: `DRAFT -> VALIDATED`. The campaign type is decided (OD-W9-04 (i)); the version
 * names an audience, a trigger whose demand source is permitted (invariant 6) and at least one
 * segment; every segment is on the allowlist and not gated (OD-W9-07, OD-W9-22).
 */
export function validateCampaign(
  campaign: Campaign,
  contents: CampaignVersionContents,
  segments: readonly Segment[],
): CampaignMove {
  const operation = 'validateCampaign';
  assertCampaign(campaign, operation);
  moveTarget(CAMPAIGN_MACHINE, campaign.state, operation);
  assertThat(isRecord(contents) && isRecord(contents.version), operation, 'contents', 'a version');
  const version = contents.version;
  assertThat(version.campaignId === campaign.id, operation, 'contents', "the campaign's version");
  assertThat(Array.isArray(segments), operation, 'segments', 'a list');
  assertCampaignTypeDecided(campaign.campaignType);
  if (version.audienceDefinitionId === null) throw precondition('AUDIENCE_MISSING');
  if (contents.trigger === null) throw precondition('TRIGGER_MISSING');
  assertDemandSourcePermitted(contents.trigger.triggerType);
  if (segments.length === 0) throw precondition('SEGMENTS_MISSING');
  for (const segment of segments) {
    assertThat(
      isRecord(segment) && segment.audienceDefinitionId === version.audienceDefinitionId,
      operation,
      'segments',
      "the segments of the version's audience",
    );
    assertSegmentAttributePermitted(segment.attribute);
  }
  return move(campaign, operation, { campaignVersionId: version.id });
}

/**
 * `ScheduleCampaign` is the approval step (OD-W9-06; decision D-4): `VALIDATED -> SCHEDULED`,
 * carrying the approver, refused when the approver wrote any part of the version. The approval is
 * tied to the validated content (review M-1): the version approved is the loaded `version`, it
 * belongs to this campaign (`VERSION_NOT_OF_CAMPAIGN`), and it is the version `validateCampaign`
 * validated, whose id the caller passes from what it recorded at validation
 * (`VERSION_NOT_VALIDATED`; recording it is FIX-GROW-002's, G-GROW-003-3).
 */
export function approveCampaign(
  campaign: Campaign,
  version: CampaignVersion,
  validatedCampaignVersionId: string,
  approval: CampaignApproval,
): CampaignMove {
  const operation = 'approveCampaign';
  assertCampaign(campaign, operation);
  moveTarget(CAMPAIGN_MACHINE, campaign.state, operation);
  assertThat(
    isRecord(version) && isUuid(version.id) && isUuid(version.campaignId),
    operation,
    'version',
    'a loaded campaign version',
  );
  assertThat(
    isUuid(validatedCampaignVersionId),
    operation,
    'validatedCampaignVersionId',
    'a lowercase uuid',
  );
  assertSecondPersonApproval(approval, operation);
  assertThat(
    approval.campaignVersionId === version.id,
    operation,
    'approval.campaignVersionId',
    'the loaded version',
  );
  if (version.campaignId !== campaign.id) throw precondition('VERSION_NOT_OF_CAMPAIGN');
  if (version.id !== validatedCampaignVersionId) throw precondition('VERSION_NOT_VALIDATED');
  return move(campaign, operation, {
    campaignVersionId: approval.campaignVersionId,
    approvedByUserId: approval.approvedByUserId,
  });
}

/** `SCHEDULED -> CANCELLED`: a scheduled campaign that never ran. */
export function cancelCampaign(campaign: Campaign): CampaignMove {
  assertCampaign(campaign, 'cancelCampaign');
  return move(campaign, 'cancelCampaign');
}

/**
 * `StartCampaignRun`: `SCHEDULED -> RUNNING`. The run is the campaign's own (`RUN_NOT_OF_CAMPAIGN`),
 * has not started, and runs exactly the version the second person approved
 * (`RUN_VERSION_NOT_APPROVED`; the approved id is what FIX-GROW-002 recorded at approval).
 */
export function startCampaignRun(
  campaign: Campaign,
  run: unknown,
  approvedCampaignVersionId: string,
): CampaignMove {
  const operation = 'startCampaignRun';
  assertCampaign(campaign, operation);
  moveTarget(CAMPAIGN_MACHINE, campaign.state, operation);
  assertRun(run, operation);
  const own = run;
  assertThat(
    isUuid(approvedCampaignVersionId),
    operation,
    'approvedCampaignVersionId',
    'a lowercase uuid',
  );
  if (own.campaignId !== campaign.id) throw precondition('RUN_NOT_OF_CAMPAIGN');
  if (own.campaignVersionId !== approvedCampaignVersionId) {
    throw precondition('RUN_VERSION_NOT_APPROVED');
  }
  if (own.startedAt !== null || own.endedAt !== null) throw precondition('RUN_ALREADY_STARTED');
  return move(campaign, operation, { campaignRunId: own.id });
}

/**
 * `PauseCampaign`: `RUNNING -> PAUSED`, by staff or because the run failed (OD-W9-24 A: "a campaign
 * run that fails stops (`PAUSED`), sends nothing more"). No send request commits after the pause
 * (decision D-7).
 */
export function pauseCampaign(campaign: Campaign, cause: PauseCause): CampaignMove {
  const operation = 'pauseCampaign';
  assertCampaign(campaign, operation);
  moveTarget(CAMPAIGN_MACHINE, campaign.state, operation);
  assertThat(
    (PAUSE_CAUSES as readonly unknown[]).includes(cause),
    operation,
    'cause',
    'a pause cause',
  );
  return move(campaign, operation, { pauseCause: cause });
}

/** `RUNNING -> COMPLETED` (amendment) or `PAUSED -> COMPLETED`: the open run ends. */
export function completeCampaign(campaign: Campaign, run: unknown): CampaignMove {
  const operation = 'completeCampaign';
  assertCampaign(campaign, operation);
  moveTarget(CAMPAIGN_MACHINE, campaign.state, operation);
  const own = assertRunOf(campaign, run, operation);
  if (!isOpenRun(own)) throw precondition('RUN_NOT_OPEN');
  return move(campaign, operation, { campaignRunId: own.id });
}
