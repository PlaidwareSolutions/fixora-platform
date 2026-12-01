import { type PermissionDefinition, definePermission } from '@fixora/platform-auth';

import { GROWTH_DOMAIN } from '../../domain/value-objects/log-context.js';

/**
 * The permissions of the Growth staff routes (FIX-GROW-002 plan D-9; founder round 27, OD-W9-06 as
 * adopted and corrected: `platform_admin` only holds `campaign.draft`, `campaign.approve` and
 * `campaign.run`; the operations-agent role holds no campaign permission; ADR-0012 R16, R17). The
 * rows equal to these are seeded by Customer & Identity's migration
 * `identity-growth-campaign-permissions` (R11). `campaign.read` gates the staff reads (D-9). A
 * route authorises one of them, never a role name (R16). Holding `campaign.approve` never lets a
 * person approve a version they wrote: the second person is checked by the command (OD-W9-06).
 */
export interface GrowthPermission {
  readonly permission: PermissionDefinition;
  /** No key of this domain is resource-typed: each is checked on the platform. */
  readonly resourceType: null;
}

function declare(input: { readonly key: string; readonly description: string }): GrowthPermission {
  return Object.freeze({
    permission: definePermission({
      key: input.key,
      owner: GROWTH_DOMAIN,
      description: input.description,
    }),
    resourceType: null,
  });
}

export const CAMPAIGN_READ = declare({
  key: 'campaign.read',
  description:
    'Read campaigns, their runs, recipients, segments, attributions and lifecycle states (staff; GetCampaign, GetCampaignRun, GetRecipientStatus, GetSegment, GetAttribution, GetLifecycleState).',
});
export const CAMPAIGN_DRAFT = declare({
  key: 'campaign.draft',
  description:
    'Create a campaign, a campaign version or a segment, and validate a version, proposing it for approval (staff; OD-W9-06).',
});
export const CAMPAIGN_APPROVE = declare({
  key: 'campaign.approve',
  description:
    'Approve and schedule a validated campaign version; never one the approver drafted or proposed (staff, power action; OD-W9-06, founder round 27).',
});
export const CAMPAIGN_RUN = declare({
  key: 'campaign.run',
  description:
    'Start, pause or complete the run of an approved campaign (staff; starting is a power action; OD-W9-06).',
});

export const GROWTH_PERMISSIONS = Object.freeze([
  CAMPAIGN_READ,
  CAMPAIGN_DRAFT,
  CAMPAIGN_APPROVE,
  CAMPAIGN_RUN,
]);
