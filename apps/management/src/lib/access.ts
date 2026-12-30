import type { ApiResult } from '@fixora/api-client';
import {
  type AccessState,
  type NavEntry,
  accessFromResult as sharedAccessFromResult,
  decideContext as sharedDecideContext,
  navigationFor as sharedNavigationFor,
} from '@fixora/staff-shell';

/**
 * Who may enter the Management shell (FIX-MGMT-001 D2, D3; the FIX-OPSW-001 pattern; the rules are
 * the shared `@fixora/staff-shell`, FIX-SEC-005 Part 2b). The server decides: the client reads
 * `GET /api/v1/me` (current data, no cache) and shows or withholds the shell. This module holds no
 * role name and grants nothing; every Management call made by a later requirement is authorised
 * again by the server (ADR-0012 R19: the permission list is for navigation, never authority).
 */

/**
 * The permission whose presence in the server's list admits a person to the shell (FIX-MGMT-001
 * D2). Management has no key of its own (gap G-MGMT-001-1), and the gate must admit
 * `platform_admin` only (OD-0012-3 answered "not now", founder round 23). This key is held by that
 * role alone, by no household role, and is not among the operations agent's powers (OD-W8-03 B: no
 * policy action). A contract test ties all three to the seed, so a seed change that widens it fails
 * there. Changing this is one edit here when an owning requirement seeds a Management key.
 */
export const MANAGEMENT_ENTRY_PERMISSION = 'policy-version.read';

/**
 * The shared access rules of the staff shell (`@fixora/staff-shell`, FIX-SEC-005 Part 2b), bound to
 * this application's entry permission. Re-exported so this app's modules keep one import.
 */
export {
  KEPT_DENIALS,
  MULTI_FACTOR_CODE,
  RECENT_SIGN_IN_CODE,
  SESSION_TOO_OLD_CODE,
  nextAccess,
} from '@fixora/staff-shell';
export type { AccessState, DenialState, KeptDenial, NavEntry } from '@fixora/staff-shell';

/** The decision from the server's answer, for this application's entry permission. */
export function decideContext(data: unknown): AccessState {
  return sharedDecideContext(data, MANAGEMENT_ENTRY_PERMISSION);
}

/** The access state of one API answer, for this application's entry permission. */
export function accessFromResult(result: ApiResult<unknown>): AccessState {
  return sharedAccessFromResult(result, MANAGEMENT_ENTRY_PERMISSION);
}

/**
 * The markets screen's key (FIX-MGMT-002 D-1): `geography.read` (`listMarkets`), granted to
 * `platform_admin` only (migration 0018). Its page gate and its navigation entry follow the server's
 * list; every command is authorised again by its route (`geography.manage`).
 */
export const GEOGRAPHY_READ_PERMISSION = 'geography.read';

/** The geography commands' key: the change forms are shown only when the server's list holds it. */
export const GEOGRAPHY_MANAGE_PERMISSION = 'geography.manage';

/**
 * The trades screen's key (FIX-MGMT-003 D-1): `trade.manage` (the list and the four commands),
 * granted to `platform_admin` only (migration 0058).
 */
export const TRADE_MANAGE_PERMISSION = 'trade.manage';

/**
 * The policy screens' keys (FIX-MGMT-004 D-1; migration 0020, `platform_admin` only): the list, the
 * versions and a version's values need `policy-version.read` (also the shell's entry key); the create
 * form is shown only to a holder of `policy-version.create`; the decision lookup only to a holder of
 * `policy-decision.read`. Each route authorises again.
 */
export const POLICY_VERSION_READ_PERMISSION = MANAGEMENT_ENTRY_PERMISSION;
export const POLICY_VERSION_CREATE_PERMISSION = 'policy-version.create';
export const POLICY_DECISION_READ_PERMISSION = 'policy-decision.read';
export const POLICY_PREVIEW_PERMISSION = 'policy.preview';

/**
 * The partners screen's keys (FIX-MGMT-009 D-1; FIX-ECO-002 plan section 6 and FIX-ECO-005, every
 * one granted to `platform_admin` only). The page needs `ecosystem.partner.read`; the integrations,
 * the items needing a person and each command are shown only when the server's list holds their key,
 * and each route authorises again.
 */
export const ECOSYSTEM_PARTNER_READ_PERMISSION = 'ecosystem.partner.read';
export const ECOSYSTEM_PARTNER_CREATE_PERMISSION = 'ecosystem.partner.create';
export const ECOSYSTEM_ENTITLEMENT_CHANGE_PERMISSION = 'ecosystem.entitlement.change';
export const ECOSYSTEM_INTEGRATION_READ_PERMISSION = 'ecosystem.integration.read';
export const ECOSYSTEM_INTEGRATION_CONFIGURE_PERMISSION = 'ecosystem.integration.configure';
export const ECOSYSTEM_INTEGRATION_STATE_PERMISSION = 'ecosystem.integration.state.change';
export const ECOSYSTEM_ATTENTION_READ_PERMISSION = 'ecosystem.attention-item.read';
export const ECOSYSTEM_ATTENTION_RESOLVE_PERMISSION = 'ecosystem.attention-item.resolve';

/**
 * The access screens' key (FIX-MGMT-012 D-1): `user.read` (`listUsers`, `getUser`), held by
 * `platform_admin` (and by `ops_agent`, who is not admitted to this shell). Each command and the other
 * reads check their own keys (`src/lib/users/rules.ts`); each route authorises again.
 */
export const USER_READ_PERMISSION = 'user.read';

/**
 * The audit history's key (FIX-MGMT-013 D-1; FIX-PLAT-009): `audit-event.read` (`listAuditEvents`),
 * held by `platform_admin` only (OD-W8-08 A). The reveal checks its own key
 * (`src/lib/audit/rules.ts`); each route authorises again.
 */
export const AUDIT_READ_PERMISSION = 'audit-event.read';

/**
 * The feature flag screen's key (FIX-MGMT-006 D-1; FIX-PLAT-010 D-10): `feature-flag.read`
 * (`listFeatureFlags`), held by the platform administrator role only (founder round 27, OD-W9-18 A).
 * Propose and decide check their own keys (`src/lib/flags/rules.ts`); each route authorises again.
 */
export const FEATURE_FLAG_READ_PERMISSION = 'feature-flag.read';

/**
 * The support contact page's key (FIX-MGMT-008 Part 2): `business-setting.read`
 * (`listBusinessSettings`), held by the platform administrator role only. Writing and deciding a
 * change need their own keys; each route authorises again.
 */
export const BUSINESS_SETTING_READ_PERMISSION = 'business-setting.read';
export const BUSINESS_SETTING_DRAFT_PERMISSION = 'business-setting.draft';
export const BUSINESS_SETTING_DECIDE_PERMISSION = 'business-setting.decide';

/**
 * The AI versions screen's key (FIX-MGMT-007 D-1; FIX-DIAG-011, migration 0132): `ai-rollout.read`
 * (`listAiRollouts`, `listAiVersions`), held by the platform administrator role only. Register,
 * propose and decide check their own keys (`src/lib/ai/versions.ts`); each route authorises again.
 */
export const AI_ROLLOUT_READ_PERMISSION = 'ai-rollout.read';

/**
 * The campaign screens' key (FIX-MGMT-010 D-1; FIX-GROW-002): `campaign.read` (`listCampaigns`,
 * `listAudiences`, `getCampaign`, `getCampaignRun`), held by the platform administrator role only
 * (OD-W9-06). Draft, approve and run check their own keys (`src/lib/campaigns/rules.ts`); each
 * route authorises again.
 */
export const CAMPAIGN_READ_PERMISSION = 'campaign.read';

/**
 * The analytics screens' key (FIX-MGMT-011 D-1; FIX-INT-002): `analytics.read`
 * (`listAnalyticsCatalog`, `getAnalyticsMetric`, `getAnalyticsGeoDensity`,
 * `getAnalyticsDashboardProjection`), held by the platform administrator role only (OD-W9-06
 * shape). Recording a version and rebuilding check their own keys (`src/lib/analytics/rules.ts`);
 * each route authorises again.
 */
export const ANALYTICS_READ_PERMISSION = 'analytics.read';

export const NAVIGATION: readonly NavEntry[] = Object.freeze([
  Object.freeze({
    label: 'Management home',
    path: '/manage',
    permission: MANAGEMENT_ENTRY_PERMISSION,
  }),
  Object.freeze({
    label: 'Markets',
    path: '/manage/markets',
    permission: GEOGRAPHY_READ_PERMISSION,
  }),
  Object.freeze({
    label: 'Policies',
    path: '/manage/policies',
    permission: MANAGEMENT_ENTRY_PERMISSION,
  }),
  Object.freeze({
    label: 'Trades and skills',
    path: '/manage/trades',
    permission: TRADE_MANAGE_PERMISSION,
  }),
  // FIX-MGMT-008: a price is one version of a policy (the shell's entry key reads it) for one trade
  Object.freeze({
    label: 'Lowest job prices',
    path: '/manage/pricing',
    permission: TRADE_MANAGE_PERMISSION,
  }),
  Object.freeze({
    label: 'Support contact',
    path: '/manage/config',
    permission: BUSINESS_SETTING_READ_PERMISSION,
  }),
  Object.freeze({
    label: 'Partners and integrations',
    path: '/manage/partners',
    permission: ECOSYSTEM_PARTNER_READ_PERMISSION,
  }),
  Object.freeze({
    label: 'Feature flags',
    path: '/manage/flags',
    permission: FEATURE_FLAG_READ_PERMISSION,
  }),
  Object.freeze({
    label: 'AI versions',
    path: '/manage/ai',
    permission: AI_ROLLOUT_READ_PERMISSION,
  }),
  Object.freeze({
    label: 'Campaigns',
    path: '/manage/campaigns',
    permission: CAMPAIGN_READ_PERMISSION,
  }),
  Object.freeze({
    label: 'Analytics',
    path: '/manage/analytics',
    permission: ANALYTICS_READ_PERMISSION,
  }),
  Object.freeze({
    label: 'Accounts and access',
    path: '/manage/access',
    permission: USER_READ_PERMISSION,
  }),
  Object.freeze({
    label: 'Audit history',
    path: '/manage/audit',
    permission: AUDIT_READ_PERMISSION,
  }),
]);

/** Whether the server's list holds `permission`. Presentation only (ADR-0012 R19). */
export const holds = (permissions: readonly string[] | undefined, permission: string): boolean =>
  (permissions ?? []).includes(permission);

/** The entries the server's permission list shows. Presentation only. */
export function navigationFor(permissions: readonly string[]): readonly NavEntry[] {
  return sharedNavigationFor(NAVIGATION, permissions);
}
