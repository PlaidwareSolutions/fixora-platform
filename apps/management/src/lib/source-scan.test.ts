import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * Source scans of the application (FIX-MGMT-001 AC-2, AC-3; the FIX-OPSW-001 AC-07, AC-10, AC-11 form). Lexical and deliberately blunt: they catch
 * a new use of browser storage, a hand-rolled HTTP call, a role literal or a vendor name before a
 * reviewer has to.
 */
const SRC = join(import.meta.dirname, '..');

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.(ts|tsx)$/.test(name) &&
      !/\.test\.tsx?$/.test(name) &&
      !['test-services.tsx', 'test-api.ts'].includes(name)
      ? [path]
      : [];
  });
}

/**
 * Every component file under `app/` except the root layout (which loads the configuration on the
 * server): a page, a nested layout, a template, an error or loading file. Each must be a client
 * component with no data.
 */
const PAGES = files(join(SRC, 'app'))
  .filter((path) => path.endsWith('.tsx') && path !== join(SRC, 'app', 'layout.tsx'))
  .map((path) => ({ path: path.slice(SRC.length + 1), text: readFileSync(path, 'utf8') }));

const SOURCES = files(SRC).map((path) => ({
  path: path.slice(SRC.length + 1),
  text: readFileSync(path, 'utf8'),
}));

/** Matches of `pattern` per file, comments stripped so prose does not trip a scan. */
function hits(pattern: RegExp): string[] {
  return SOURCES.filter(({ text }) =>
    pattern.test(text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')),
  ).map(({ path }) => path);
}

describe('source scans', () => {
  it('finds the sources it is meant to scan', () => {
    expect(SOURCES.length).toBeGreaterThan(10);
  });

  it('every screen heading has its browser title beside it, and the layout sets none (G-OPSW-015-3)', () => {
    // the root error page replaces the layout and its services: it writes its own title
    const own = SOURCES.filter(({ path }) => path !== 'app/global-error.tsx');
    const count = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].length;
    const headed = own.filter(({ text }) => /<h1[\s>]/.test(text));
    expect(headed.length).toBeGreaterThan(3);
    for (const { path, text } of headed) {
      expect(count(text, /<PageTitle /g), path).toBe(count(text, /<h1[\s>]/g));
    }
    expect(own.filter(({ text }) => /<title|document\.title/.test(text))).toEqual([]);
    const layout = SOURCES.find(({ path }) => path === 'app/layout.tsx')?.text ?? '';
    expect(layout).toContain('export const metadata');
    expect(layout).not.toMatch(/^\s*title:/m);
  });

  it('every component file under app/ except the root layout is a client component, not async, with no data import (review M6)', () => {
    expect(PAGES.length).toBeGreaterThan(0);
    for (const { path, text } of PAGES) {
      expect(text.startsWith("'use client'"), path).toBe(true);
      expect(text.includes('export default async function'), path).toBe(false);
      expect(/from '\.\.?\/.*(lib\/|api)|@fixora\/api-client|fetch\(/.test(text), path).toBe(false);
    }
  });

  it('uses no browser storage and writes no cookie, except handing the tab storage to the provider', () => {
    expect(hits(/localStorage|indexedDB|document\.cookie|cookieStore/)).toEqual([]);
    // the tab's sessionStorage is touched in one place: the composition root hands it to the provider
    expect(hits(/sessionStorage/)).toEqual(['lib/app-context.tsx']);
  });

  it('makes no HTTP call of its own: the generated client is the only transport', () => {
    expect(
      hits(/\bfetch\s*\(|XMLHttpRequest|axios|navigator\.sendBeacon|new WebSocket|EventSource/),
    ).toEqual([]);
  });

  it('names every operation it calls as a single-quoted literal, so the scans above see them all (2a review)', () => {
    // the session-limit wrapper, which passes its caller's arguments through, is in the shared
    // shell since FIX-SEC-005 Part 2b and scanned there (packages/staff-shell/src/source-scan.test.ts)
    const loose = SOURCES.flatMap(({ path, text }) =>
      [...text.matchAll(/\.call\(([\s\S]{0,40})/g)]
        .filter((m) => !/^\s*'[A-Za-z][A-Za-z0-9]*'/.test(m[1] ?? ''))
        .map((m) => `${path}:${(m[1] ?? '').trim().split(/\s/)[0] ?? ''}`),
    );
    expect(loose).toEqual([]);
  });

  it('calls exactly the operations of the shell and the built screens, only from lib/ (FIX-MGMT-001 section 3.3; FIX-MGMT-002 D-2; FIX-MGMT-003 D-2; FIX-MGMT-004 D-3; FIX-MGMT-005 D-2; FIX-MGMT-006 D-2; FIX-MGMT-012 D-2)', () => {
    const calls = SOURCES.flatMap(({ path, text }) =>
      [...text.matchAll(/\.call\(\s*'([A-Za-z][A-Za-z0-9]*)'/g)].map(
        (m) => `${path}:${m[1] ?? ''}`,
      ),
    ).sort();
    expect(calls).toEqual(
      [
        'lib/load-access.ts:getCurrentUserContext',
        'lib/load-access.ts:listPolicies',
        'lib/recent-sign-in.ts:confirmRecentSignIn',
        // FIX-MGMT-002: the markets screen; getWaitlistDemand is not called (OD-W8-11)
        'lib/geography/geography-api.ts:listMarkets',
        'lib/geography/geography-api.ts:updateMarket',
        'lib/geography/geography-api.ts:renameServiceRegion',
        'lib/geography/geography-api.ts:updateServiceRegionCoverage',
        'lib/geography/geography-api.ts:openServiceRegion',
        'lib/geography/geography-api.ts:closeServiceRegion',
        'lib/geography/geography-api.ts:renameCommunity',
        // FIX-MGMT-003: the trades screen
        'lib/trades/trades-api.ts:listTradesWithSkills',
        'lib/trades/trades-api.ts:createTrade',
        'lib/trades/trades-api.ts:createSkill',
        'lib/trades/trades-api.ts:retireTrade',
        'lib/trades/trades-api.ts:retireSkill',
        // FIX-MGMT-004: the policy screens
        'lib/policies/policies-api.ts:listPolicies',
        'lib/policies/policies-api.ts:listPolicyVersions',
        'lib/policies/policies-api.ts:getPolicyVersion',
        'lib/policies/policies-api.ts:getPolicyDecision',
        'lib/policies/policies-api.ts:createPolicyVersion',
        // FIX-MGMT-005: the lifecycle steps and the simulation
        'lib/policies/lifecycle-api.ts:validatePolicyVersion',
        'lib/policies/lifecycle-api.ts:approvePolicyVersion',
        'lib/policies/lifecycle-api.ts:activatePolicyVersion',
        'lib/policies/lifecycle-api.ts:retirePolicyVersion',
        'lib/policies/lifecycle-api.ts:previewPolicy',
        // FIX-MGMT-009: the partners screen (no external identifier, catalogue or delivery call)
        'lib/ecosystem/ecosystem-api.ts:listPartners',
        'lib/ecosystem/ecosystem-api.ts:listIntegrations',
        'lib/ecosystem/ecosystem-api.ts:listAttentionItems',
        'lib/ecosystem/ecosystem-api.ts:getPartnerEntitlementsV2',
        'lib/ecosystem/ecosystem-api.ts:getIntegrationStatus',
        'lib/ecosystem/ecosystem-api.ts:createPartner',
        'lib/ecosystem/ecosystem-api.ts:grantPartnerEntitlementV2',
        'lib/ecosystem/ecosystem-api.ts:revokePartnerEntitlementV2',
        // FIX-MGMT-009 Part 2: the test delivery, and the version 2 entitlement routes above
        'lib/ecosystem/ecosystem-api.ts:sendTestDelivery',
        'lib/ecosystem/ecosystem-api.ts:createIntegration',
        'lib/ecosystem/ecosystem-api.ts:configureIntegration',
        'lib/ecosystem/ecosystem-api.ts:testIntegration',
        'lib/ecosystem/ecosystem-api.ts:activateIntegration',
        'lib/ecosystem/ecosystem-api.ts:degradeIntegration',
        'lib/ecosystem/ecosystem-api.ts:recoverIntegration',
        'lib/ecosystem/ecosystem-api.ts:disableIntegration',
        'lib/ecosystem/ecosystem-api.ts:registerWebhookEndpoint',
        'lib/ecosystem/ecosystem-api.ts:retireWebhookEndpoint',
        'lib/ecosystem/ecosystem-api.ts:rotateIntegrationCredential',
        'lib/ecosystem/ecosystem-api.ts:resolveAttentionItem',
        // FIX-MGMT-006: the feature flag screen
        'lib/flags/flags-api.ts:listFeatureFlags',
        'lib/flags/flags-api.ts:proposeFeatureFlagRollout',
        'lib/flags/flags-api.ts:approveFeatureFlagRollout',
        'lib/flags/flags-api.ts:declineFeatureFlagRollout',
        // FIX-MGMT-008 Part 2: the support contact page
        'lib/config/config-api.ts:listBusinessSettings',
        'lib/config/config-api.ts:draftBusinessSettingChange',
        'lib/config/config-api.ts:validateBusinessSettingChange',
        'lib/config/config-api.ts:approveBusinessSettingChange',
        'lib/config/config-api.ts:activateBusinessSettingChange',
        'lib/config/config-api.ts:declineBusinessSettingChange',
        // FIX-MGMT-007: the AI versions screen
        'lib/ai/ai-api.ts:listAiVersions',
        'lib/ai/ai-api.ts:listAiRollouts',
        'lib/ai/ai-api.ts:registerModelVersion',
        'lib/ai/ai-api.ts:registerPromptVersion',
        'lib/ai/ai-api.ts:registerRuleVersion',
        'lib/ai/ai-api.ts:proposeAiRollout',
        'lib/ai/ai-api.ts:approveAiRollout',
        'lib/ai/ai-api.ts:declineAiRollout',
        'lib/ai/ai-api.ts:getModelEvaluationAgreement',
        'lib/ai/ai-api.ts:getAiCost',
        // FIX-MGMT-010: the campaign screens
        'lib/campaigns/campaigns-api.ts:listCampaigns',
        'lib/campaigns/campaigns-api.ts:listAudiences',
        'lib/campaigns/campaigns-api.ts:createCampaign',
        'lib/campaigns/campaigns-api.ts:getCampaign',
        'lib/campaigns/campaigns-api.ts:createCampaignVersion',
        'lib/campaigns/campaigns-api.ts:validateCampaign',
        'lib/campaigns/campaigns-api.ts:scheduleCampaign',
        'lib/campaigns/campaigns-api.ts:startCampaignRun',
        'lib/campaigns/campaigns-api.ts:pauseCampaign',
        'lib/campaigns/campaigns-api.ts:completeCampaign',
        'lib/campaigns/campaigns-api.ts:getCampaignRun',
        'lib/campaigns/campaigns-api.ts:createSegment',
        // FIX-MGMT-011: the analytics screens
        'lib/analytics/analytics-api.ts:listAnalyticsCatalog',
        'lib/analytics/analytics-api.ts:getAnalyticsDashboardProjection',
        'lib/analytics/analytics-api.ts:getAnalyticsMetric',
        'lib/analytics/analytics-api.ts:getAnalyticsGeoDensity',
        'lib/analytics/analytics-api.ts:defineAnalyticsMetric',
        'lib/analytics/analytics-api.ts:rebuildAnalyticsProjection',
        // FIX-MGMT-012: the access screens
        'lib/users/users-api.ts:listRoles',
        'lib/users/users-api.ts:listUsers',
        'lib/users/users-api.ts:findUsersByEmail',
        'lib/users/users-api.ts:getUser',
        'lib/users/users-api.ts:listRoleAssignments',
        'lib/users/users-api.ts:listRoleChangeRequests',
        'lib/users/users-api.ts:revealUserContactDetails',
        'lib/users/users-api.ts:assignRole',
        'lib/users/users-api.ts:revokeRole',
        'lib/users/users-api.ts:proposeRoleChange',
        'lib/users/users-api.ts:approveRoleChange',
        'lib/users/users-api.ts:declineRoleChange',
        'lib/users/users-api.ts:suspendUser',
        'lib/users/users-api.ts:reinstateUser',
        'lib/users/users-api.ts:closeUserAccount',
        'lib/audit/audit-api.ts:listAuditEvents',
        'lib/audit/audit-api.ts:revealAuditEvent',
      ].sort(),
    );
  });

  it('reports no id, code or typed text', () => {
    // the shell's own reports moved to the shared shell (FIX-SEC-005 Part 2b) and are scanned there;
    // any report this app makes itself is held to the same rule
    const reporting = SOURCES.filter(({ text }) => text.includes('reporter.report('));
    for (const { path, text } of reporting) {
      for (const call of text.matchAll(/reporter\.report\(\{[\s\S]*?\}\);/g)) {
        expect(call[0], path).not.toMatch(/user_?[iI]d|email|code[^r]|draft|permissions/);
      }
    }
  });

  it('never renders raw HTML or a server message (AC-14)', () => {
    expect(hits(/dangerouslySetInnerHTML|innerHTML/)).toEqual([]);
    // the failure message is presentation text of the server: the screens read the code only
    expect(hits(/failure\.message|\.message\b/)).toEqual([]);
  });

  it('puts no credential, token or session value in a URL, a log or a template string', () => {
    expect(hits(/console\.(log|debug|warn|error)/)).toEqual([]);
    expect(hits(/\?(token|session|jwt|code)=/i)).toEqual([]);
    expect(
      hits(/router\.(push|replace)|window\.location\.(href|assign|replace)|location\.search/),
    ).toEqual([]);
  });

  it('holds no role name: who is staff comes from the server, as a permission', () => {
    expect(
      hits(
        /platform_admin|ops_agent|ai_reviewer|finance_operator|market_admin|risk_claims_operator|homeowner/i,
      ),
    ).toEqual([]);
  });

  it('names no vendor outside the composition and configuration modules', () => {
    expect(hits(/stytch/i).sort()).toEqual([
      'lib/public-config.ts',
      'lib/server-settings.ts',
      'lib/server/staff-session.ts',
      'lib/settings.ts',
      'lib/sign-in-provider.ts',
    ]);
  });

  it('never loads the vendor browser SDK adapter: the session is held by the server (FIX-SEC-005 AC-11)', () => {
    expect(hits(/@fixora\/auth-client\/stytch|@stytch\//)).toEqual([]);
    expect(hits(/@fixora\/auth-client\/server-session/)).toEqual(['lib/sign-in-provider.ts']);
  });

  it('forwards exactly the operations the app calls, and nothing else (FIX-SEC-005 D8, P2-D2)', async () => {
    const called = new Set(
      SOURCES.flatMap(({ text }) =>
        [...text.matchAll(/\.call\(\s*'([A-Za-z][A-Za-z0-9]*)'/g)].map((m) => m[1] ?? ''),
      ),
    );
    const { FORWARDED_OPERATION_IDS } = await import('./server/forwarded-operations');
    expect([...FORWARDED_OPERATION_IDS].sort()).toEqual([...called].sort());
  });

  it('the server composition is reached only from the server route handlers and the settings loader', () => {
    expect(hits(/server\/staff-session'/).sort()).toEqual([
      'app/api/v1/[...path]/route.ts',
      'app/session/[[...action]]/route.ts',
    ]);
    expect(hits(/@fixora\/platform-auth/).sort()).toEqual([
      'lib/server-settings.ts',
      'lib/server/forwarded-operations.ts',
      'lib/server/staff-session.ts',
    ]);
  });
});
