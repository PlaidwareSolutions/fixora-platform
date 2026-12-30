import { ACCESS_ME, AccessStub, NO_ACCESS_ME, PERSON } from './access-stub';
import { AUDIT_ME, AuditStub, NO_AUDIT_ME } from './audit-stub';
import type { ApiAnswer, ApiRequestView, MeAnswer } from './fixtures';
import { EcosystemStub, NO_PARTNERS_ME, PARTNERS_ME } from './ecosystem-stub';
import { AI_ME, AiStub, NO_AI_ME } from './ai-stub';
import { ANALYTICS_ME, AnalyticsStub, NO_ANALYTICS_ME } from './analytics-stub';
import { CAMPAIGNS_ME, CampaignsStub, NO_CAMPAIGNS_ME, SEEDED_CAMPAIGN } from './campaigns-stub';
import { CONFIG_ME, ConfigStub, NO_CONFIG_ME } from './config-stub';
import { FLAGS_ME, FlagsStub, NO_FLAGS_ME } from './flags-stub';
import { ADMIN_ME, GeographyStub, NO_GEOGRAPHY_ME } from './geography-stub';
import { POLICY_ADMIN_ME, PRICING_ME, PoliciesStub, VETO, pricingStub } from './policies-stub';
import { NO_TRADES_ME, TRADES_ME, TradesStub } from './trades-stub';

/**
 * The Management screens with a read of their own (FIX-MGMT-015 D-3, D-6): what each needs to be
 * reached in every state. `every-page.spec.ts` compares the `page` column, with the home and the
 * policies list, with the `page.tsx` files, both ways. The stubs are the screens' own (rule R-1).
 */
export interface Screen {
  /** The page file's route, as in `src/app`. */
  readonly page: string;
  readonly name: string;
  readonly path: string;
  readonly heading: string | RegExp;
  /** A warning that protects someone: seen with nothing opened. */
  readonly guard?: string;
  readonly me: MeAnswer;
  /** An account admitted to the shell without this screen's key; none when the entry key opens it. */
  readonly refusedMe: MeAnswer | undefined;
  readonly handler: () => (request: ApiRequestView) => ApiAnswer | undefined;
  /** The screen's own read (never the admission reads). */
  readonly read: RegExp;
  /** The error report its failing read sends (the README's analytics catalogue). */
  readonly failedReport: string;
}

export const SCREENS: readonly Screen[] = [
  {
    page: '/manage/markets',
    name: 'markets',
    path: '/manage/markets',
    heading: 'Markets',
    me: ADMIN_ME,
    refusedMe: NO_GEOGRAPHY_ME,
    handler: () => new GeographyStub().handler,
    read: /^\/api\/v1\/manage\/markets$/,
    failedReport: 'markets_load_failed',
  },
  {
    page: '/manage/trades',
    name: 'trades',
    path: '/manage/trades',
    guard: 'can only be retired, never renamed or deleted',
    heading: 'Trades and skills',
    me: TRADES_ME,
    refusedMe: NO_TRADES_ME,
    handler: () => new TradesStub().handler,
    read: /^\/api\/v1\/manage\/trades$/,
    failedReport: 'trades_load_failed',
  },
  {
    page: '/manage/policies/[policyName]',
    name: 'policy',
    path: `/manage/policies/${encodeURIComponent(VETO)}`,
    heading: 'Deletion veto window',
    me: POLICY_ADMIN_ME,
    // the policy pages need only the entry key: an account in the shell can always read them
    refusedMe: undefined,
    handler: () => new PoliciesStub().handler,
    read: /^\/api\/v1\/manage\/policies\/[^/]+\/versions$/,
    failedReport: 'policy_versions_load_failed',
  },
  {
    page: '/manage/pricing',
    name: 'pricing',
    path: '/manage/pricing',
    guard: 'Nobody has approved a real price yet',
    heading: 'Lowest job prices',
    me: PRICING_ME,
    refusedMe: NO_TRADES_ME,
    handler: () => pricingStub().handler,
    read: /^\/api\/v1\/manage\/policies\/[^/]+\/versions$/,
    failedReport: 'price_list_load_failed',
  },
  {
    page: '/manage/config',
    name: 'config',
    path: '/manage/config',
    guard: 'Only example contacts can be entered here',
    heading: 'Support contact',
    me: CONFIG_ME,
    refusedMe: NO_CONFIG_ME,
    handler: () => new ConfigStub().handler,
    read: /^\/api\/v1\/manage\/business-settings$/,
    failedReport: 'config_load_failed',
  },
  {
    page: '/manage/partners',
    name: 'partners',
    path: '/manage/partners',
    guard: 'No secret is entered or shown here',
    heading: 'Partners and integrations',
    me: PARTNERS_ME,
    refusedMe: NO_PARTNERS_ME,
    handler: () => new EcosystemStub().handler,
    read: /^\/api\/v1\/manage\/partners$/,
    failedReport: 'partners_load_failed',
  },
  {
    page: '/manage/flags',
    name: 'flags',
    path: '/manage/flags',
    guard: 'never grants a permission, records consent or replaces a safety',
    heading: 'Feature flags',
    me: FLAGS_ME,
    refusedMe: NO_FLAGS_ME,
    handler: () => new FlagsStub().handler,
    read: /^\/api\/v1\/manage\/feature-flags$/,
    failedReport: 'flags_load_failed',
  },
  {
    page: '/manage/ai',
    name: 'ai',
    path: '/manage/ai',
    guard: 'a person still reviews the result where review is required',
    heading: 'AI versions',
    me: AI_ME,
    refusedMe: NO_AI_ME,
    handler: () => new AiStub().handler,
    read: /^\/api\/v1\/manage\/ai-rollouts(\?|$)/,
    failedReport: 'ai_load_failed',
  },
  {
    page: '/manage/campaigns',
    name: 'campaigns',
    path: '/manage/campaigns',
    guard: 'against their consent, only when a campaign run starts',
    heading: 'Campaigns',
    me: CAMPAIGNS_ME,
    refusedMe: NO_CAMPAIGNS_ME,
    handler: () => CampaignsStub.seeded().handler,
    read: /^\/api\/v1\/manage\/growth\/campaigns(\?|$)/,
    failedReport: 'campaigns_load_failed',
  },
  {
    page: '/manage/campaigns/[campaignId]',
    name: 'campaign',
    path: `/manage/campaigns/${SEEDED_CAMPAIGN}`,
    heading: 'Autumn heating check',
    me: CAMPAIGNS_ME,
    refusedMe: NO_CAMPAIGNS_ME,
    handler: () => CampaignsStub.seeded().handler,
    read: new RegExp(`^/api/v1/manage/growth/campaigns/${SEEDED_CAMPAIGN}$`),
    failedReport: 'campaign_load_failed',
  },
  {
    page: '/manage/analytics',
    name: 'analytics',
    path: '/manage/analytics',
    heading: 'Analytics',
    me: ANALYTICS_ME,
    refusedMe: NO_ANALYTICS_ME,
    handler: () => new AnalyticsStub().handler,
    read: /^\/api\/v1\/manage\/analytics\/catalog$/,
    failedReport: 'analytics_load_failed',
  },
  {
    page: '/manage/analytics/[metricKey]',
    name: 'analytics metric',
    path: '/manage/analytics/SAFETY_ESCALATIONS',
    heading: 'Safety escalations',
    me: ANALYTICS_ME,
    refusedMe: NO_ANALYTICS_ME,
    handler: () => new AnalyticsStub().handler,
    read: /^\/api\/v1\/manage\/analytics\/metrics\/SAFETY_ESCALATIONS$/,
    failedReport: 'analytics_metric_load_failed',
  },
  {
    page: '/manage/access',
    name: 'access',
    path: '/manage/access',
    guard: 'every reveal of contact addresses is recorded',
    heading: 'Accounts and access',
    me: ACCESS_ME,
    refusedMe: NO_ACCESS_ME,
    handler: () => new AccessStub().handler,
    read: /^\/api\/v1\/manage\/users$/,
    failedReport: 'access_read',
  },
  {
    page: '/manage/access/[userId]',
    name: 'account',
    path: `/manage/access/${PERSON}`,
    heading: /./,
    me: ACCESS_ME,
    refusedMe: NO_ACCESS_ME,
    handler: () => new AccessStub().handler,
    read: new RegExp(`^/api/v1/manage/users/${PERSON}$`),
    failedReport: 'account_read',
  },
  {
    page: '/manage/audit',
    name: 'audit',
    path: '/manage/audit',
    guard: 'Reading this history is recorded',
    heading: 'Audit history',
    me: AUDIT_ME,
    refusedMe: NO_AUDIT_ME,
    handler: () => new AuditStub().handler,
    read: /^\/api\/v1\/manage\/audit$/,
    failedReport: 'audit_load_failed',
  },
];
