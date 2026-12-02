import type {
  Attribution,
  Campaign,
  CampaignDecisions,
  CampaignRecipient,
  CampaignRun,
  CampaignVersionContents,
  LifecycleState,
  ListedAudienceDefinition,
  Segment,
} from '../../domain/aggregates/model.js';
import type { RecipientState } from '../../domain/value-objects/vocabulary.js';

/**
 * The purpose-built answers of the Growth commands and queries (specification section 8: "return
 * purpose-built DTOs rather than persistence entities"; FIX-GROW-002 plan D-16). Snake case, ISO
 * instants. A staff answer names staff users (drafter, validator, approver) by reference; a
 * recipient answer never names the person or the property, and nothing holds a contact address,
 * a consent record or a preference.
 */

const iso = (value: Date | null): string | null => (value === null ? null : value.toISOString());

export interface CampaignVersionView {
  readonly id: string;
  readonly version_number: number;
  readonly audience_definition_id: string | null;
  readonly trigger_type: string | null;
  readonly created_at: string;
}

export interface CampaignRunView {
  readonly id: string;
  readonly campaign_id: string;
  readonly campaign_version_id: string;
  readonly scheduled_for: string;
  readonly started_at: string | null;
  readonly ended_at: string | null;
  readonly version: number;
}

export interface CampaignView {
  readonly id: string;
  readonly campaign_type: string;
  readonly display_name: string;
  readonly state: string;
  readonly state_changed_at: string;
  readonly version: number;
  readonly created_at: string;
  readonly updated_at: string;
  readonly created_by_user_id: string | null;
  readonly validated_version_id: string | null;
  readonly validated_by_user_id: string | null;
  readonly validated_at: string | null;
  readonly approved_version_id: string | null;
  readonly approved_by_user_id: string | null;
  readonly approved_at: string | null;
  readonly versions: readonly CampaignVersionView[];
  readonly runs: readonly CampaignRunView[];
}

export function toRunView(run: CampaignRun): CampaignRunView {
  return Object.freeze({
    id: run.id,
    campaign_id: run.campaignId,
    campaign_version_id: run.campaignVersionId,
    scheduled_for: run.scheduledFor.toISOString(),
    started_at: iso(run.startedAt),
    ended_at: iso(run.endedAt),
    version: run.version,
  });
}

export function toVersionView(contents: CampaignVersionContents): CampaignVersionView {
  return Object.freeze({
    id: contents.version.id,
    version_number: contents.version.versionNumber,
    audience_definition_id: contents.version.audienceDefinitionId,
    trigger_type: contents.trigger?.triggerType ?? null,
    created_at: contents.version.createdAt.toISOString(),
  });
}

export function toCampaignView(
  campaign: Campaign,
  decisions: CampaignDecisions,
  versions: readonly CampaignVersionContents[],
  runs: readonly CampaignRun[],
): CampaignView {
  return Object.freeze({
    id: campaign.id,
    campaign_type: campaign.campaignType,
    display_name: campaign.displayName,
    state: campaign.state,
    state_changed_at: campaign.stateChangedAt.toISOString(),
    version: campaign.version,
    created_at: campaign.createdAt.toISOString(),
    updated_at: campaign.updatedAt.toISOString(),
    created_by_user_id: decisions.createdByUserId,
    validated_version_id: decisions.validatedVersionId,
    validated_by_user_id: decisions.validatedByUserId,
    validated_at: iso(decisions.validatedAt),
    approved_version_id: decisions.approvedVersionId,
    approved_by_user_id: decisions.approvedByUserId,
    approved_at: iso(decisions.approvedAt),
    versions: Object.freeze(versions.map(toVersionView)),
    runs: Object.freeze(runs.map(toRunView)),
  });
}

export interface CampaignRunStatusView extends CampaignRunView {
  /** How many recipients of the run hold each state (absent states are 0). */
  readonly recipient_counts: Readonly<Record<RecipientState, number>>;
}

export interface RecipientStatusView {
  readonly id: string;
  readonly campaign_run_id: string;
  readonly state: string;
  readonly state_changed_at: string;
  readonly reason_code: string | null;
  readonly consent_checked_at: string | null;
}

export function toRecipientStatus(recipient: CampaignRecipient): RecipientStatusView {
  return Object.freeze({
    id: recipient.id,
    campaign_run_id: recipient.campaignRunId,
    state: recipient.state,
    state_changed_at: recipient.stateChangedAt.toISOString(),
    reason_code: recipient.reasonCode,
    consent_checked_at: iso(recipient.consentCheckedAt),
  });
}

export interface SegmentView {
  readonly id: string;
  readonly audience_definition_id: string;
  readonly attribute: string;
  readonly attribute_value: string | null;
  readonly created_at: string;
}

export function toSegmentView(segment: Segment): SegmentView {
  return Object.freeze({
    id: segment.id,
    audience_definition_id: segment.audienceDefinitionId,
    attribute: segment.attribute,
    attribute_value: segment.attributeValue,
    created_at: segment.createdAt.toISOString(),
  });
}

export interface LifecycleStateView {
  readonly user_id: string;
  readonly state: string;
  readonly state_changed_at: string;
}

export function toLifecycleView(state: LifecycleState): LifecycleStateView {
  return Object.freeze({
    user_id: state.userId,
    state: state.state,
    state_changed_at: state.stateChangedAt.toISOString(),
  });
}

export interface AttributionListView {
  readonly campaign_recipient_id: string;
  readonly attributions: readonly {
    readonly id: string;
    readonly source_event_id: string;
    readonly source_event_type: string;
    readonly occurred_at: string;
  }[];
}

export function toAttributionList(
  recipientId: string,
  attributions: readonly Attribution[],
): AttributionListView {
  return Object.freeze({
    campaign_recipient_id: recipientId,
    attributions: Object.freeze(
      attributions.map((a) =>
        Object.freeze({
          id: a.id,
          source_event_id: a.sourceEventId,
          source_event_type: a.sourceEventType,
          occurred_at: a.occurredAt.toISOString(),
        }),
      ),
    ),
  });
}

/** One row of the staff campaign list (FIX-MGMT-010 D-2): the root only, no version or decision. */
export interface CampaignSummaryView {
  readonly id: string;
  readonly campaign_type: string;
  readonly display_name: string;
  readonly state: string;
  readonly state_changed_at: string;
  readonly version: number;
  readonly created_at: string;
}

export interface CampaignListView {
  readonly campaigns: readonly CampaignSummaryView[];
  /** The id to pass as `after` for the next page; null when this is the last one. */
  readonly next_after: string | null;
}

export function toCampaignSummary(campaign: Campaign): CampaignSummaryView {
  return Object.freeze({
    id: campaign.id,
    campaign_type: campaign.campaignType,
    display_name: campaign.displayName,
    state: campaign.state,
    state_changed_at: campaign.stateChangedAt.toISOString(),
    version: campaign.version,
    created_at: campaign.createdAt.toISOString(),
  });
}

/** One audience definition of the staff list (FIX-MGMT-010 D-2), with its criteria. */
export interface AudienceView {
  readonly id: string;
  readonly display_name: string;
  readonly created_at: string;
  /** A campaign version names it, so it can gain no segment. */
  readonly in_use: boolean;
  readonly segments: readonly SegmentView[];
}

export interface AudienceListView {
  readonly audiences: readonly AudienceView[];
  readonly next_after: string | null;
}

export function toAudienceView(
  definition: ListedAudienceDefinition,
  segments: readonly Segment[],
): AudienceView {
  return Object.freeze({
    id: definition.id,
    display_name: definition.displayName,
    created_at: definition.createdAt.toISOString(),
    in_use: definition.inUse,
    segments: Object.freeze(segments.map(toSegmentView)),
  });
}
