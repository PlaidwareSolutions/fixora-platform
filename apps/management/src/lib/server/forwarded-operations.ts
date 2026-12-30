import { OPERATIONS, type OperationId } from '@fixora/api-client';
import type { ForwardedOperation } from '@fixora/platform-auth/staff-session';

/**
 * The operations this application calls, and so the only ones its backend-for-frontend forwards to
 * the API (FIX-SEC-005 D8, Part 2 P2-D2): the two admission reads (FIX-MGMT-001 D3, D4) and the recent
 * sign-in check (D10). The source scan (`source-scan.test.ts`) holds this list equal to the
 * operations the code calls, so a new call is added here in the same change or the suite fails.
 */
export const FORWARDED_OPERATION_IDS = Object.freeze([
  'getCurrentUserContext',
  'listPolicies',
  'confirmRecentSignIn',
  // FIX-MGMT-002: the markets screen (geography-api.ts)
  'listMarkets',
  'updateMarket',
  'renameServiceRegion',
  'updateServiceRegionCoverage',
  'openServiceRegion',
  'closeServiceRegion',
  'renameCommunity',
  // FIX-MGMT-003: the trades screen (trades-api.ts)
  'listTradesWithSkills',
  'createTrade',
  'createSkill',
  'retireTrade',
  'retireSkill',
  // FIX-MGMT-004: the policy screens (policies-api.ts); listPolicies is above
  'listPolicyVersions',
  'getPolicyVersion',
  'createPolicyVersion',
  'getPolicyDecision',
  // FIX-MGMT-005: the lifecycle steps and the simulation (lifecycle-api.ts)
  'validatePolicyVersion',
  'approvePolicyVersion',
  'activatePolicyVersion',
  'retirePolicyVersion',
  'previewPolicy',
  // FIX-MGMT-009: the partners screen (ecosystem-api.ts)
  'listPartners',
  'listIntegrations',
  'listAttentionItems',
  'getPartnerEntitlementsV2',
  'getIntegrationStatus',
  'createPartner',
  'grantPartnerEntitlementV2',
  'revokePartnerEntitlementV2',
  // FIX-MGMT-009 Part 2
  'sendTestDelivery',
  'createIntegration',
  'configureIntegration',
  'testIntegration',
  'activateIntegration',
  'degradeIntegration',
  'recoverIntegration',
  'disableIntegration',
  'registerWebhookEndpoint',
  'retireWebhookEndpoint',
  'rotateIntegrationCredential',
  'resolveAttentionItem',
  // FIX-MGMT-006: the feature flag screen (flags-api.ts)
  'listFeatureFlags',
  'proposeFeatureFlagRollout',
  'approveFeatureFlagRollout',
  'declineFeatureFlagRollout',
  // FIX-MGMT-008 Part 2: the support contact page (config-api.ts)
  'listBusinessSettings',
  'draftBusinessSettingChange',
  'validateBusinessSettingChange',
  'approveBusinessSettingChange',
  'activateBusinessSettingChange',
  'declineBusinessSettingChange',
  // FIX-MGMT-007: the AI versions screen (ai-api.ts)
  'listAiVersions',
  'listAiRollouts',
  'registerModelVersion',
  'registerPromptVersion',
  'registerRuleVersion',
  'proposeAiRollout',
  'approveAiRollout',
  'declineAiRollout',
  'getModelEvaluationAgreement',
  'getAiCost',
  // FIX-MGMT-010: the campaign screens (campaigns-api.ts)
  'listCampaigns',
  'listAudiences',
  'createCampaign',
  'getCampaign',
  'createCampaignVersion',
  'validateCampaign',
  'scheduleCampaign',
  'startCampaignRun',
  'pauseCampaign',
  'completeCampaign',
  'getCampaignRun',
  'createSegment',
  // FIX-MGMT-011: the analytics screens (analytics-api.ts)
  'listAnalyticsCatalog',
  'getAnalyticsMetric',
  'getAnalyticsGeoDensity',
  'getAnalyticsDashboardProjection',
  'defineAnalyticsMetric',
  'rebuildAnalyticsProjection',
  // FIX-MGMT-012: the access screens (users-api.ts)
  'listRoles',
  'listUsers',
  'getUser',
  'findUsersByEmail',
  'revealUserContactDetails',
  'listRoleAssignments',
  'listRoleChangeRequests',
  'assignRole',
  'revokeRole',
  'proposeRoleChange',
  'approveRoleChange',
  'declineRoleChange',
  'suspendUser',
  'reinstateUser',
  'closeUserAccount',
  // FIX-MGMT-013: the audit history (audit-api.ts)
  'listAuditEvents',
  'revealAuditEvent',
] as const satisfies readonly OperationId[]);

/** Method and contract path of each forwarded operation, from the generated operation table. */
export const FORWARDED_OPERATIONS: readonly ForwardedOperation[] = Object.freeze(
  FORWARDED_OPERATION_IDS.map((id) =>
    Object.freeze({ method: OPERATIONS[id].method, path: OPERATIONS[id].path }),
  ),
);
