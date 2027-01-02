import type { Database } from '@fixora/platform-database';
import {
  type AllowingGrant,
  type Authorizer,
  DENY_ALL_AUTHORIZER,
  RECENT_AUTHENTICATION_WINDOW_MS,
} from '@fixora/platform-auth';
import { createFakeAuthenticationProvider } from '@fixora/platform-auth/testing';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { pinMessage, pinnedNames, sortedNames } from '@fixora/test-utils/pins';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

const UPDATE_PINS =
  'cd apps/api && FIXORA_UPDATE_PINS=1 ./node_modules/.bin/vitest run src/api.contract.test.ts src/staff-routes.test.ts';

import { type ApiRequest, createRouter, defineRoute } from './http/router.js';
import { type ApiServer, createApiServer } from './http/server.js';
import { STAFF_SESSION_RULES } from './http/staff-access.js';
import { apiRoutes } from './routes/index.js';
import { createStubActorResolver } from './test-support/access.js';
import { stubApiDomainsWithStreams } from './test-support/domains.js';

/**
 * The guard against forgetting (FIX-SEC-004 Part 1 step 4, AC-01) and the refusals on every staff
 * route (AC-02, AC-03), with the homeowner regression (AC-06), over every route the API composes.
 *
 * A staff route is a route under `/api/v1/manage` (plan D1). Every one declares two factor kinds and
 * the staff session age; the founder's power actions (OD-HO-001-04 item 6) also declare a recent
 * sign-in; no other route declares any of the three. The seed half of D1 (a permission only staff
 * roles hold is mounted only under `/manage`) needs the migrated database and lives in
 * `staff-routes.integration.test.ts`.
 */
const ROUTES = apiRoutes(
  { service_name: 'fixora-api', service_version: 'staff-routes', environment: 'development' },
  { checks: [], checkTimeoutMs: 100, draining: () => false },
  stubApiDomainsWithStreams(),
);
const STAFF_PREFIX = '/api/v1/manage/';
const isStaff = (path: string): boolean => path.startsWith(STAFF_PREFIX);

/**
 * OD-HO-001-04 item 6, as plan D6 maps it to operations; founder round 8 (2026-11-08) added
 * retirePolicyVersion, revokeRole and suspendUser (FIX-SEC-004 hand-off H-S2). FIX-RISK-012 D-6
 * declares overrideEligibilityBlock beside them, as ADR-0014 decision 2 asks of the requirement that
 * builds a credential override (the requirement text: a recent sign-in, 15 minutes); the founder
 * sees the list grown by one (hand-off H-3). Changing this list is otherwise the founder's.
 */
const POWER_ACTIONS = [
  // FIX-ECO-002 D-3 (OD-W10-13 A): every Ecosystem staff mutation is a power action; the founder's
  // list names none, so the stricter rule applies pending the owner's word (as FIX-ENG-002 D-10)
  // FIX-MGMT-008 Part 2: as activatePolicyVersion and approvePolicyVersion (OD-W8-24 A)
  'activateBusinessSettingChange',
  'activateIntegration',
  'activatePolicyVersion',
  // FIX-DIAG-011 D-15: approving an AI rollout activates a governed value (the versions the analysis
  // runs as), as approving or activating a policy version does (OD-HO-001-04 item 6); proposing it
  // and registering a version are the first half of the same governed change (OD-W8-24 A, as
  // createMessageTemplateVersion); the founder sees the list grown by five (OD-DIAG-011-03)
  'approveAiRollout',
  // FIX-MGMT-008 Part 2: as approvePolicyVersion
  'approveBusinessSettingChange',
  // FIX-PLAT-010 D-10: applying a flag change changes a governed value (OD-W8-24 A), proposed by one
  // staff member and approved by another (founder round 27, OD-W9-18), as approveRoleChange and
  // proposeRoleChange; the founder sees the list grown by two (OD-PLAT-010-01)
  'approveFeatureFlagRollout',
  'approvePolicyVersion',
  // FIX-ID-009 D-12: applying a staff role change is assigning or revoking a role (OD-HO-001-04
  // item 6, founder round 8), now split across two people (OD-W8-04 B); proposing it is the first
  // half of the same power action (OD-W8-24 A)
  'approveRoleChange',
  'assignRole',
  // FIX-COM-002 D-14: founder round 18, OD-W6-08 option A: every money action needs two factors and a
  // sign-in within 15 minutes (the founder's decision, not a lead extension of the list)
  'capturePayment',
  // G-COM-005-1: the successor, with a required reason
  'capturePaymentV2',
  // G-COM-005-9: as reconcilePayment
  'checkCaptureAgain',
  // G-COM-005-5: what it finds can let a payout go (as reconcilePayment)
  'checkPaymentDisputes',
  // FIX-RISK-009 review MINOR-6, decided by the owner in founder round 25 (2026-11-28,
  // OD-RISK-009-03 (3)): deciding and closing a claim (closing releases its payout hold, FIX-COM-004)
  // need a sign-in within 15 minutes in every environment
  'closeClaim',
  // G-FUL-002-1, Q7a: staff close a homeowner's job before its work starts, as endVisitUnderWay
  'closeServiceRequestBeforeWork',
  'closeUserAccount',
  // FIX-ECO-002 D-3
  'configureIntegration',
  // FIX-COM-005 box 4: a staff decision about a kept hold, which frees it or charges it
  'confirmKeptHoldCharge',
  // G-COM-005-40: two people record money that was given back another way
  'confirmRefundOutside',
  // FIX-RISK-014 D-2: creating an eligibility block changes a technician's eligibility, a new staff
  // power action under OD-W8-24 A (lead-adopted, founder round 23: every new command on another
  // person's access, money, eligibility or a governed value; the founder told with the report)
  'createEligibilityBlock',
  // FIX-ECO-002 D-3
  'createIntegration',
  // FIX-ENG-002 D-10: a template version changes what every later notice says, and a suppression
  // cannot be lifted (OD-ENG-001-03); the founder's list names neither, and the lead applied the
  // stricter rule (fail closed) pending the owner's word, as FIX-SVC-002 M5 and FIX-SUP-006 D-4 did
  'createMessageTemplateVersion',
  // FIX-ECO-002 D-3
  'createPartner',
  // FIX-SUP-006 D-4: the reference-data creates and the post-review skill change, as the
  // exit-readiness plan asks of them ("recent second factor"); the founder sees the list grown by
  // three (OD-SUP-006-01), as FIX-RISK-012 did for overrideEligibilityBlock
  'createSkill',
  'createSuppression',
  'createTrade',
  // FIX-RISK-009 review MINOR-6; OD-RISK-009-03 (3), founder round 25 (as closeClaim)
  'decideClaim',
  // FIX-INT-002 D-11 (OD-W8-24 A): a metric definition version changes what every later value
  // means, as createMessageTemplateVersion; the founder sees the list grown by one (OD-INT-002-01)
  'defineAnalyticsMetric',
  // FIX-ECO-002 D-3
  'degradeIntegration',
  // FIX-ECO-002 D-3
  'disableIntegration',
  // G-FUL-002-1 step 1: staff end a technician's visit that is under way, as takeOverServiceRequest
  'endVisitUnderWay',
  // FIX-COM-002 Part 3 (P3-D10; OD-W6-08 option A, as capturePayment): evaluating a payout moves money
  // toward a release, and releasing it pays a company (OD-W6-07 option A: a person releases each)
  'evaluatePayoutEligibility',
  // FIX-OPS-002 Part 2 D-28 (OD-W8-24 A): executing a manual action runs another domain's command
  'executeOpsManualAction',
  // FIX-VS-010 plan section 12: it makes a person's message fail on purpose (a test environment only);
  // accepted under the part-owner's standing instruction of 2026-12-31, recommended option taken
  'failNotificationForDrill',
  // FIX-COM-005 box 4: a staff decision about a kept hold, which frees it or charges it
  'freeKeptHold',
  // FIX-ECO-002 D-3
  'grantPartnerEntitlement',
  // FIX-MGMT-009 Part 2 (P2-D2): the successor
  'grantPartnerEntitlementV2',
  // FIX-ECO-002 D-3
  'mapExternalIdentifier',
  'overrideEligibilityBlock',
  'placeRetentionHold',
  // FIX-DIAG-011 D-15 (as approveAiRollout)
  'proposeAiRollout',
  // FIX-PLAT-010 D-10 (as approveFeatureFlagRollout)
  'proposeFeatureFlagRollout',
  // FIX-COM-005 box 4: a staff decision about a kept hold, which frees it or charges it
  'proposeKeptHoldCharge',
  // G-COM-005-40, the first of the two people
  'proposeRefundOutside',
  // FIX-ID-009 D-12 (as approveRoleChange)
  'proposeRoleChange',
  // FIX-INT-005 review M-2 (G-INT-005-3, OD-W8-24 A): a rebuild deletes every fact and value and
  // re-derives only what the event source still holds; the founder sees the list grown by one
  'rebuildAnalyticsProjection',
  // FIX-COM-002 D-14 (OD-W6-08 option A, as capturePayment)
  'reconcilePayment',
  'reconcilePayout',
  // FIX-SVC-002 review M5: a sign-off a person records at the homeowner's instruction (OD-W5-09).
  // The founder's list does not name it; the lead applied the stricter rule (fail closed) pending
  // the owner's word, recorded in docs/implementation/FIX-SVC-002-plan.md
  'recordCustomerSignoff',
  // G-COM-002-9 (ADR-0019, amendment 2026-12-24, part B; as reconcilePayment)
  'recoverCustomerRecord',
  // FIX-ECO-002 D-3
  'recoverIntegration',
  // G-COM-002-11 (b) (as startPayeeOnboarding)
  'recoverPayeeAccount',
  // FIX-COM-002 D-14 (OD-W6-08 option A, as capturePayment)
  'refundPayment',
  // FIX-DIAG-011 D-15 (as approveAiRollout)
  'registerModelVersion',
  'registerPromptVersion',
  'registerRuleVersion',
  // FIX-ECO-002 D-3
  'registerWebhookEndpoint',
  'reinstateUser',
  // FIX-COM-002 Part 3 (P3-D10, as evaluatePayoutEligibility)
  'releasePayout',
  'releaseRetentionHold',
  // G-COM-002-11 (a) (as startPayeeOnboarding)
  'renewPayeeOnboardingAddress',
  // G-COM-005-9 (owner decision 2026-12-24; as releasePayout)
  'repeatPayoutRelease',
  // G-PLAT-EVT-REDELIVER-1 D-1 (OD-W8-24 A, lead-adopted): asking the worker to re-deliver an event
  // changes which effects a consumer applies (including Commerce's claim holds); the founder is told
  'requestEventRedelivery',
  // FIX-ECO-005 plan section 4 (as FIX-ECO-002 D-3, OD-W10-13 A): an Ecosystem staff mutation
  'resolveAttentionItem',
  // FIX-COM-002 Part 2 (P2-D3; OD-W6-08 option A, as reconcilePayment)
  'resolveReconciliationItem',
  // G-COM-004-9 (plan D-8): as resolveReconciliationItem, for a report that matches no payment
  'resolveUnmatchedReconciliationItem',
  // G-PROD-006-2 (owner decision 2026-12-25, statement 2; as requestEventRedelivery)
  'restartParkedEvent',
  'retirePolicyVersion',
  // FIX-SUP-007 (OD-W8-24 A, adopted and reported in founder round 23): retiring a trade or a skill
  // changes a governed value (what can be chosen), so it is a power action; the founder is told
  'retireSkill',
  'retireTrade',
  // FIX-ECO-002 D-3
  'retireWebhookEndpoint',
  // FIX-COM-005 (owner's answer of 2026-12-24): a declined charge tried again, as capturePayment
  'retryDeclinedCapture',
  // FIX-COM-005 (OD-COM-003-03): a declined refund sent again, as refundPayment
  'retryDeclinedRefund',
  // FIX-COM-002 Part 10 (owner decision 2026-12-02; as releasePayout)
  'retryFailedPayout',
  // FIX-MGMT-013 D-5 (OD-MGMT-013-01, lead-adopted at the recommended option): revealing an audit
  // row's reason and summaries follows the contact reveal's rule below (a reason and a sign-in within
  // 15 minutes); the founder is told
  'revealAuditEvent',
  // founder round 33 (OD-ID-009-02 point 2): revealing a person's contact details needs a reason and a
  // sign-in within 15 minutes, for every holder of user.contact.reveal
  'revealUserContactDetails',
  'reviseTechnicianSkills',
  // FIX-ECO-002 D-3
  'revokePartnerEntitlement',
  // FIX-MGMT-009 Part 2 (P2-D2): the successor
  'revokePartnerEntitlementV2',
  'revokeRole',
  // FIX-ECO-002 D-3
  'rotateIntegrationCredential',
  // FIX-GROW-002 D-9 (OD-W8-24 A, lead-adopted; the founder is told, lead item G-GROW-002-2):
  // approving a campaign and starting its run each let a promotional send to real people begin
  // (OD-W9-06: a second staff member approves each send), so each needs a recent sign-in
  'scheduleCampaign',
  // FIX-MGMT-009 Part 2 (as FIX-ECO-002 D-3): a test delivery to a partner is an Ecosystem staff
  // mutation
  'sendTestDelivery',
  // FIX-COM-005 box 4: as resolveReconciliationItem, for an alert about money that needs two people
  'settleReconciliationItemOutside',
  'startCampaignRun',
  // FIX-COM-002 Part 11 (owner decision 2026-12-02): starting a contractor company's provider
  // onboarding creates its account at the provider, a staff money action as releasePayout
  'startPayeeOnboarding',
  // G-COM-005-9 (rules C and D of 2026-12-24; as releasePayout)
  'startPayoutAgain',
  'suspendUser',
  // FIX-ECO-002 D-3
  'syncExternalCatalog',
  // FIX-FUL-008 D-4: the staff takeover ends a technician's assignment; the requirement asks for a
  // recent sign-in, and the founder sees the list grown by one (OD-FUL-008-02)
  'takeOverServiceRequest',
  // FIX-ECO-002 D-3
  'testIntegration',
  // FIX-RISK-009 withdrawal Part B (lead ruling OQ-WD-2): withdrawing closes the claim
  'withdrawClaim',
  // FIX-COM-005 box 4: a staff decision about a kept hold, which frees it or charges it
  'withdrawKeptHoldCharge',
  'withdrawRefundOutside',
  // G-COM-005-13: a refund that was never sent withdrawn, as refundPayment
  'withdrawUnsentRefund',
];

/**
 * The technician self surface (technician.self.* permissions, FIX-SUP-002): the routes that declare
 * the 12-hour technician session age (ADR-0014 note of 2026-11-09, founder round 10 decision 3).
 * `listClaimableTechnicians` (FIX-VS-003 section 7.5) took the rule from its key, as the ADR says.
 */
const TECHNICIAN_SELF_ROUTES = [
  'createTechnicianProfile',
  // FIX-SUP-006: the technician's own availability (technician.self.availability.*)
  'getMyAvailability',
  // FIX-TECH-014: the technician's own credential status (technician.self.credentials.read)
  'getMyCredentialStatus',
  // FIX-TECH-013: the technician's own earnings (technician.self.earnings.read)
  'getMyEarnings',
  'getMyTechnician',
  'listClaimableTechnicians',
  'setMyAvailability',
  'submitTechnicianProfile',
];

describe('the staff-route declaration (AC-01)', () => {
  const staff = ROUTES.filter((route) => isStaff(route.path));

  test('the staff routes are the pinned routes under /manage, every one authenticated', () => {
    // Pinned by name, one per line (src/pins/staff-routes.txt, derived-count-pins-plan.md).
    const names = staff.map((route) => route.operationId);
    const file = new URL('./pins/staff-routes.txt', import.meta.url);
    expect(sortedNames(names), pinMessage(file, names, UPDATE_PINS)).toEqual(
      pinnedNames(file, names),
    );
    for (const route of staff) expect(route.auth, route.operationId).toBe('authenticated');
  });

  test('every staff route declares two factor kinds and the staff session age', () => {
    // a stream declares no `access` (the test below names the staff streams and what holds them)
    for (const route of staff.filter((candidate) => candidate.stream === undefined)) {
      expect(route.access?.requiredFactors, route.operationId).toBe(
        STAFF_SESSION_RULES.requiredFactors,
      );
      expect(route.access?.sessionAge, route.operationId).toBe(STAFF_SESSION_RULES.sessionAge);
    }
  });

  test('exactly the founder power actions declare a recent sign-in among the staff routes', () => {
    const recent = ROUTES.filter(
      (route) => isStaff(route.path) && route.access?.recentAuthentication === true,
    )
      .map((route) => route.operationId)
      .sort();
    expect(recent).toEqual(POWER_ACTIONS);
    // Pinned by name (src/pins/power-actions.txt): the Management client's copy of the rule
    // (FIX-MGMT-014 D-2, apps/management/src/lib/commands/power-actions.ts) is held equal to it
    const file = new URL('./pins/power-actions.txt', import.meta.url);
    expect(sortedNames(recent), pinMessage(file, recent, UPDATE_PINS)).toEqual(
      pinnedNames(file, recent),
    );
    for (const operationId of POWER_ACTIONS) {
      const route = ROUTES.find((candidate) => candidate.operationId === operationId);
      expect(route !== undefined && isStaff(route.path), operationId).toBe(true);
    }
  });

  test('no route outside /manage declares a staff rule, and only the technician self routes declare the technician session age (homeowner routes unchanged)', () => {
    for (const route of ROUTES.filter((candidate) => !isStaff(candidate.path))) {
      expect(route.access?.requiredFactors, route.operationId).toBeUndefined();
      expect(route.access?.sessionAge, route.operationId).toBe(
        TECHNICIAN_SELF_ROUTES.includes(route.operationId) ? 'technician' : undefined,
      );
      expect(route.access?.recentAuthentication ?? false, route.operationId).toBe(
        HOMEOWNER_RECENT_ROUTES.includes(route.operationId),
      );
    }
  });

  test('exactly these routes ask for a recent sign-in for some of their requests', () => {
    // G-OPSW-007-6, G-OPSW-007-8: inviting or making a company's administrator, whoever does it
    expect(
      ROUTES.filter((route) => route.access?.recentAuthenticationWhen !== undefined).map(
        (route) => route.operationId,
      ),
    ).toEqual(['inviteToOrganization', 'changeOrganizationMemberRoles']);
    const rules = ROUTES.flatMap((route) => route.access?.recentAuthenticationWhen ?? []);
    const asks = (body: unknown) => {
      const answers = rules.map((rule) => rule({ body } as unknown as ApiRequest));
      expect(new Set(answers).size).toBe(1);
      return answers[0];
    };
    expect(asks({ role_keys: ['contractor_admin'] })).toBe(true);
    expect(asks({ role_keys: ['technician', 'contractor_admin'] })).toBe(true);
    expect(asks({ role_keys: ['technician'] })).toBe(false);
    // the command refuses these, so nobody becomes one
    for (const body of [null, [], {}, 'contractor_admin', { role_keys: 'contractor_admin' }]) {
      expect(asks(body), JSON.stringify(body)).toBe(false);
    }
  });

  /** The guard over the whole composed table: the key pattern, not a route module's convention. */
  const technicianKeyViolations = (routes: readonly (typeof ROUTES)[number][]): string[] =>
    routes
      .filter(
        (route) =>
          (route.access?.permission.key ?? '').startsWith('technician.self.') &&
          route.access?.sessionAge !== 'technician',
      )
      .map((route) => route.operationId);

  test('every route whose key is technician.self.* declares the technician session age, and only those do', () => {
    expect(technicianKeyViolations(ROUTES)).toEqual([]);
    const byKey = ROUTES.filter((route) =>
      (route.access?.permission.key ?? '').startsWith('technician.self.'),
    )
      .map((route) => route.operationId)
      .sort();
    expect(byKey).toEqual(TECHNICIAN_SELF_ROUTES);
    const declared = ROUTES.filter((route) => route.access?.sessionAge === 'technician')
      .map((route) => route.operationId)
      .sort();
    expect(declared).toEqual(TECHNICIAN_SELF_ROUTES);
    for (const route of ROUTES.filter((candidate) =>
      TECHNICIAN_SELF_ROUTES.includes(candidate.operationId),
    )) {
      expect(isStaff(route.path), route.operationId).toBe(false);
    }
  });

  test('the probe: a technician.self.* route mounted anywhere without the rule is caught', () => {
    const permission = ROUTES.find((route) => route.operationId === 'getMyTechnician')?.access
      ?.permission;
    if (permission === undefined) throw new Error('getMyTechnician is not composed');
    const unflagged = defineRoute({
      method: 'GET',
      path: '/api/v1/probe/technician-eligibility',
      operationId: 'probeTechnicianEligibility',
      auth: 'authenticated',
      access: { permission },
      handle: () => Promise.resolve({ data: { ok: true } }),
    });
    expect(technicianKeyViolations([...ROUTES, unflagged])).toEqual(['probeTechnicianEligibility']);
  });

  test('the streams under /manage are the two Operations ones, held by the staff-grant rule (FIX-OPSW-014 D-10)', () => {
    // A stream cannot declare the staff rules on its route. Its decision goes through the one
    // authoriser of the request (`enforceStaffGrantStrength`), which refuses an allow made through a
    // staff grant without the staff factors and session age; its keys are staff-only (the seed half
    // of D1). `operations-streams.integration.test.ts` proves both refusals (one factor, a session past the
    // staff age) on the real pipeline.
    // The literal list: a stream added under /manage is a reviewed change of this test too.
    const streams = staff.filter((route) => route.stream !== undefined);
    expect(streams.map((route) => route.operationId).sort()).toEqual([
      'streamOpsCaseEvents',
      'streamOpsQueueEvents',
    ]);
    expect(streams.map((route) => route.stream?.permission.key).sort()).toEqual([
      'ops-case.read',
      'ops-queue.read',
    ]);
    for (const route of streams) expect(route.stream?.scope, route.operationId).toBe('platform');
  });
});

/**
 * The homeowner routes that declare a recent sign-in themselves (OD-HO-001-04 item 6 for the
 * homeowner): FIX-HO-021 D7's gate route, and (FIX-ID-006, ADR-0014 decision 2) closing one's own
 * account and asking for its deletion. They declare neither staff rule.
 */
const HOMEOWNER_RECENT_ROUTES: readonly string[] = [
  'confirmRecentSignIn',
  'closeOwnAccount',
  'requestAccountDeletion',
  // FIX-ID-006 Part C: the data export request and its download link
  'requestDataExport',
  'issueExportDownloadLink',
  // FIX-SVC-002 (OD-W5-05, ADR-0014 decision 2): the creator's scope-change decision
  'approveScopeChange',
  'rejectScopeChange',
  // FIX-HO-014 Part 2 (OD-W5-05, ADR-0014 decision 2): the creator's own sign-off
  'recordCustomerSignoffAsHomeowner',
  // FIX-HO-014 Part 3 (OD-W5-05, ADR-0014 decision 2): the creator's "report a problem"
  'recordCustomerConcern',
  // FIX-COM-002 (OD-W6-18 option A, ADR-0014 decision 2): the payer's authorization and its raise
  'authorizePayment',
  'adjustAuthorization',
  // G-COM-005-33: their successors, which name the scope that the payer saw
  'authorizePaymentV2',
  'adjustAuthorizationV2',
  // G-COM-002-1 (plan D-6): the payer's card entry, which serves the authorization
  'preparePaymentEntry',
  // FIX-CON-013 Part 2 (owner decision 2026-12-24, OD-W6-21 B): not a homeowner's, but the company's own
  // administrator, who starts its payment setup or gets another address for it
  'startOwnPayeeSetup',
  'renewOwnPayeeSetupAddress',
];

/** The pipeline's clock, so session ages are exact. */
const NOW = new Date('2026-11-07T18:00:00.000Z');
const ago = (minutes: number): string => new Date(NOW.getTime() - minutes * 60_000).toISOString();
const facts = (
  startedMinutesAgo: number | undefined,
  factors: readonly ('email_code' | 'password' | 'passkey' | 'totp' | 'oauth' | 'other')[],
  authenticatedMinutesAgo = 1,
) => ({
  authenticatedAt: ago(authenticatedMinutesAgo),
  factors,
  emailVerified: true,
  ...(startedMinutesAgo === undefined ? {} : { sessionStartedAt: ago(startedMinutesAgo) }),
});

const PRINCIPALS = {
  staff: { subject: 'staff-ok', authentication: facts(60, ['email_code', 'totp']) },
  'one-factor': { subject: 'staff-one', authentication: facts(60, ['email_code']) },
  passkey: { subject: 'staff-passkey', authentication: facts(60, ['passkey']) },
  // HIGH review M-A and M-B (lead ruling 2026-11-07): two kinds, at least one an authenticator
  'email-password': {
    subject: 'staff-email-password',
    authentication: facts(60, ['email_code', 'password']),
  },
  'email-oauth': {
    subject: 'staff-email-oauth',
    authentication: facts(60, ['email_code', 'oauth']),
  },
  'email-other': {
    subject: 'staff-email-other',
    authentication: facts(60, ['email_code', 'other']),
  },
  'passkey-email': {
    subject: 'staff-passkey-email',
    authentication: facts(60, ['passkey', 'email_code']),
  },
  'too-old': { subject: 'staff-old', authentication: facts(8 * 60 + 1, ['email_code', 'totp']) },
  'old-fresh-factor': {
    subject: 'staff-old-fresh',
    authentication: facts(9 * 60, ['email_code', 'totp'], 0),
  },
  'no-start': {
    subject: 'staff-no-start',
    authentication: facts(undefined, ['email_code', 'totp']),
  },
  'no-facts': { subject: 'staff-no-facts' },
  // a homeowner as the founder allows: one factor, a session begun 29 days ago (OD-HO-001-04 item 7)
  homeowner: {
    subject: 'homeowner',
    authentication: facts(29 * 24 * 60, ['email_code'], 29 * 24 * 60),
  },
} as const;
type Who = keyof typeof PRINCIPALS;

const STAFF_REFUSALS = new Set([
  'AUTH_MULTI_FACTOR_REQUIRED',
  'AUTH_SESSION_TOO_OLD',
  'AUTH_RECENT_SIGN_IN_REQUIRED',
]);

/** Stands in for the database an idempotent route needs; no request in this suite may reach it. */
const UNREACHABLE_DATABASE = new Proxy({} as Database, {
  get(_target, property) {
    if (property === 'then') return undefined;
    throw new Error(`the staff-route suite reached the database (${String(property)})`);
  },
});

let server: ApiServer;
let base: string;
beforeAll(async () => {
  server = createApiServer({
    router: createRouter(ROUTES),
    logger: createLogger({
      identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
      sink: createMemorySink(),
      level: 'error',
    }),
    provider: createFakeAuthenticationProvider({
      credentials: Object.fromEntries(
        Object.entries(PRINCIPALS).map(([token, record]) => [`token-${token}`, record]),
      ),
    }),
    // deny everything: a request that passed the staff rules ends at authorisation, and nothing runs
    authorizer: DENY_ALL_AUTHORIZER,
    actorResolver: createStubActorResolver(),
    database: UNREACHABLE_DATABASE,
    wallClock: () => NOW,
    settings: {
      bodyLimitBytes: 4096,
      requestTimeoutMs: 5000,
      // the route table holds the Operations streams (FIX-OPSW-014)
      stream: { heartbeatMs: 1000, maxLifetimeMs: 60_000, maxStreams: 4 },
    },
  });
  const address = await server.listen(0, '127.0.0.1');
  base = `http://127.0.0.1:${String(address.port)}`;
});
afterAll(async () => {
  await server.close(500);
});

const ID = '00000000-0000-4000-8000-000000000001';

/** The stable code a route answers `who`; GET without a body, a command with `{}` and no key. */
async function answer(route: (typeof ROUTES)[number], who: Who): Promise<string> {
  const path = route.path.replace(/:([A-Za-z0-9_]+)/g, ID);
  const response = await fetch(`${base}${path}`, {
    method: route.method,
    headers: {
      authorization: `Bearer token-${who}`,
      ...(route.body === 'json' ? { 'content-type': 'application/json' } : {}),
    },
    ...(route.body === 'json' ? { body: '{}' } : {}),
  });
  if (response.status < 400) return `HTTP_${String(response.status)}`;
  const body = (await response.json()) as { error?: { code?: string } };
  return body.error?.code ?? `HTTP_${String(response.status)}`;
}

const authenticatedRoutes = ROUTES.filter(
  (route) => route.auth === 'authenticated' && route.stream === undefined,
);
const staffRoutes = authenticatedRoutes.filter((route) => isStaff(route.path));
const otherRoutes = authenticatedRoutes.filter((route) => !isStaff(route.path));

describe('every staff route through the real pipeline (AC-02, AC-03)', () => {
  test.each(staffRoutes.map((route) => [route.operationId, route] as const))(
    '%s refuses a missing factor and an old session, and passes two factors in a young session',
    async (_operationId, route) => {
      expect(await answer(route, 'one-factor')).toBe('AUTH_MULTI_FACTOR_REQUIRED');
      // a passkey counts as one factor (ADR-0014 open decision, engineering default; D9)
      expect(await answer(route, 'passkey')).toBe('AUTH_MULTI_FACTOR_REQUIRED');
      // the staff authenticator kind is the app alone (ADR-0014 note of 2027-01-01)
      expect(await answer(route, 'passkey-email')).toBe('AUTH_MULTI_FACTOR_REQUIRED');
      // no authenticator kind, or an unknown vendor factor: refused (HIGH review M-A, M-B)
      expect(await answer(route, 'email-password')).toBe('AUTH_MULTI_FACTOR_REQUIRED');
      expect(await answer(route, 'email-oauth')).toBe('AUTH_MULTI_FACTOR_REQUIRED');
      expect(await answer(route, 'email-other')).toBe('AUTH_MULTI_FACTOR_REQUIRED');
      expect(await answer(route, 'too-old')).toBe('AUTH_SESSION_TOO_OLD');
      expect(await answer(route, 'old-fresh-factor')).toBe('AUTH_SESSION_TOO_OLD');
      expect(await answer(route, 'no-start')).toBe('AUTH_SESSION_TOO_OLD');
      expect(await answer(route, 'no-facts')).toBe('AUTH_SESSION_TOO_OLD');
      expect(await answer(route, 'homeowner')).toBe('AUTH_SESSION_TOO_OLD');
      // past the staff rules: the deny-all authoriser (or the body and key checks before it) answers
      const passed = await answer(route, 'staff');
      expect(STAFF_REFUSALS.has(passed), `${route.operationId} answered ${passed}`).toBe(false);
    },
  );
});

describe('every other authenticated route is unchanged (AC-06)', () => {
  test.each(otherRoutes.map((route) => [route.operationId, route] as const))(
    '%s lets a one-factor 29-day homeowner session past the staff rules',
    async (_operationId, route) => {
      for (const who of [
        'homeowner',
        'one-factor',
        'email-other',
        'no-start',
        'no-facts',
      ] as const) {
        const code = await answer(route, who);
        // a homeowner route that declares recency answers its own rule; never a staff rule
        const own =
          HOMEOWNER_RECENT_ROUTES.includes(route.operationId) &&
          code === 'AUTH_RECENT_SIGN_IN_REQUIRED';
        // a technician self route answers its own age rule (the technician session age, 12 hours)
        const technicianAge =
          TECHNICIAN_SELF_ROUTES.includes(route.operationId) && code === 'AUTH_SESSION_TOO_OLD';
        expect(
          STAFF_REFUSALS.has(code) && !own && !technicianAge,
          `${route.operationId} answered ${code} to ${who}`,
        ).toBe(false);
      }
    },
  );

  test('the recent-sign-in window is untouched by this requirement', () => {
    expect(RECENT_AUTHENTICATION_WINDOW_MS).toBe(15 * 60 * 1000);
  });
});

/**
 * Grant-aware authorisation (FIX-SEC-004 hand-off H-S1; ADR-0014 note of 2026-11-09): staff strength
 * follows the grant that allowed, not the route. The same composed table, served by an authoriser that
 * allows every request, once through a staff grant and once through each non-staff grant. Nothing here
 * is per route: a staff-granted allow on ANY route, today's or a future one, needs the staff factors
 * and age; a homeowner, household or partner grant needs none.
 */
const GRANTS = {
  staff: { role: 'platform_admin', roleKind: 'staff', scopeType: 'platform' },
  homeowner: { role: 'homeowner', roleKind: 'customer', scopeType: 'platform' },
  householdOwner: { role: 'owner', roleKind: 'customer', scopeType: 'household' },
  contractorAdmin: { role: 'contractor_admin', roleKind: 'partner', scopeType: 'organization' },
} as const satisfies Record<string, AllowingGrant>;

const allowingThrough = (grant: AllowingGrant | undefined): Authorizer => ({
  name: 'allow-through-grant',
  decide: () =>
    Promise.resolve(grant === undefined ? { kind: 'allow' } : { kind: 'allow', allowedBy: grant }),
});

/** A route on a key the staff role shares with the homeowner, mounted outside /manage, as a future route would be. */
const SHARED_KEY_PROBE = defineRoute({
  method: 'GET',
  path: '/api/v1/probe/shared-key',
  operationId: 'probeSharedKey',
  auth: 'authenticated',
  access: {
    permission: (() => {
      const permission = ROUTES.find((route) => route.operationId === 'getMyTechnician')?.access
        ?.permission;
      if (permission === undefined) throw new Error('getMyTechnician is not composed');
      return permission;
    })(),
  },
  handle: () => Promise.resolve({ data: { reached: true } }),
});

function serverFor(authorizer: Authorizer, routes: typeof ROUTES): ApiServer {
  return createApiServer({
    router: createRouter(routes),
    logger: createLogger({
      identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
      sink: createMemorySink(),
      level: 'error',
    }),
    provider: createFakeAuthenticationProvider({
      credentials: Object.fromEntries(
        Object.entries(PRINCIPALS).map(([token, record]) => [`token-${token}`, record]),
      ),
    }),
    authorizer,
    actorResolver: createStubActorResolver(),
    database: UNREACHABLE_DATABASE,
    wallClock: () => NOW,
    settings: {
      bodyLimitBytes: 4096,
      requestTimeoutMs: 5000,
      // the route table holds the Operations streams (FIX-OPSW-014)
      stream: { heartbeatMs: 1000, maxLifetimeMs: 60_000, maxStreams: 4 },
    },
  });
}

describe('staff strength follows the allowing grant, whatever the route (H-S1)', () => {
  const servers: ApiServer[] = [];
  const bases = new Map<string, string>();
  beforeAll(async () => {
    for (const [name, grant] of [
      ['staff', GRANTS.staff],
      ['homeowner', GRANTS.homeowner],
      ['householdOwner', GRANTS.householdOwner],
      ['contractorAdmin', GRANTS.contractorAdmin],
      ['none', undefined],
    ] as const) {
      const started = serverFor(allowingThrough(grant), [...ROUTES, SHARED_KEY_PROBE]);
      servers.push(started);
      const address = await started.listen(0, '127.0.0.1');
      bases.set(name, `http://127.0.0.1:${String(address.port)}`);
    }
  });
  afterAll(async () => {
    await Promise.all(servers.map((started) => started.close(500)));
  });

  async function ask(through: string, route: (typeof ROUTES)[number], who: Who): Promise<string> {
    const path = route.path.replace(/:([A-Za-z0-9_]+)/g, ID);
    const response = await fetch(`${bases.get(through) ?? ''}${path}`, {
      method: route.method,
      headers: {
        authorization: `Bearer token-${who}`,
        'idempotency-key': 'staff-grant-probe-0001',
        ...(route.body === 'json' ? { 'content-type': 'application/json' } : {}),
      },
      ...(route.body === 'json' ? { body: '{"expected_version":1}' } : {}),
    });
    if (response.status < 400) return `HTTP_${String(response.status)}`;
    const body = (await response.json()) as { error?: { code?: string } };
    return body.error?.code ?? `HTTP_${String(response.status)}`;
  }

  test('negative probe: a shared key mounted outside /manage refuses a staff grant with one factor, and passes two', async () => {
    expect(await ask('staff', SHARED_KEY_PROBE, 'one-factor')).toBe('AUTH_MULTI_FACTOR_REQUIRED');
    expect(await ask('staff', SHARED_KEY_PROBE, 'passkey')).toBe('AUTH_MULTI_FACTOR_REQUIRED');
    expect(await ask('staff', SHARED_KEY_PROBE, 'email-password')).toBe(
      'AUTH_MULTI_FACTOR_REQUIRED',
    );
    expect(await ask('staff', SHARED_KEY_PROBE, 'too-old')).toBe('AUTH_SESSION_TOO_OLD');
    expect(await ask('staff', SHARED_KEY_PROBE, 'homeowner')).toBe('AUTH_SESSION_TOO_OLD');
    expect(await ask('staff', SHARED_KEY_PROBE, 'staff')).toBe('HTTP_200');
    expect(await ask('staff', SHARED_KEY_PROBE, 'passkey-email')).toBe(
      'AUTH_MULTI_FACTOR_REQUIRED',
    );
  });

  test('the same key for a homeowner, household owner or contractor_admin grant is untouched', async () => {
    for (const through of ['homeowner', 'householdOwner', 'contractorAdmin', 'none']) {
      for (const who of [
        'homeowner',
        'one-factor',
        'passkey-email',
        'no-facts',
        'no-start',
      ] as const) {
        expect(await ask(through, SHARED_KEY_PROBE, who), `${through} / ${who}`).toBe('HTTP_200');
      }
    }
  });

  const authenticated = authenticatedRoutes.map((route) => [route.operationId, route] as const);

  /**
   * What a route may answer before it reaches authorisation (a body, version or resource check, or
   * its own recency rule): everything else must be the grant rule's own refusal.
   */
  const BEFORE_AUTHORISATION = new Set([
    'EXPECTED_VERSION_REQUIRED',
    'INTERNAL_UNEXPECTED',
    'IDENTITY_INVITATION_NOT_VALID',
    'HOME_REQUEST_INVALID',
    'DIAGNOSIS_REQUEST_INVALID',
    'FULFILLMENT_REQUEST_INVALID',
    'AUTH_RECENT_SIGN_IN_REQUIRED',
  ]);

  test.each(authenticated)(
    "%s: a staff-granted allow is refused with the grant rule's own code on a weak session, never reaches the handler",
    async (_operationId, route) => {
      const expected = {
        'one-factor': 'AUTH_MULTI_FACTOR_REQUIRED',
        passkey: 'AUTH_MULTI_FACTOR_REQUIRED',
        'email-password': 'AUTH_MULTI_FACTOR_REQUIRED',
        homeowner: 'AUTH_SESSION_TOO_OLD',
      } as const;
      for (const [who, code] of Object.entries(expected) as [keyof typeof expected, string][]) {
        const answered = await ask('staff', route, who);
        expect(answered.startsWith('HTTP_2'), `${route.operationId} answered ${answered}`).toBe(
          false,
        );
        expect(
          answered === code || BEFORE_AUTHORISATION.has(answered),
          `${route.operationId} answered ${answered} to ${who}, expected ${code}`,
        ).toBe(true);
      }
    },
  );

  test('the table reaches authorisation: most routes answer the grant rule, not an earlier refusal', async () => {
    const counts: Record<string, number> = {};
    for (const route of authenticatedRoutes.filter((candidate) => !isStaff(candidate.path))) {
      const code = await ask('staff', route, 'one-factor');
      counts[code] = (counts[code] ?? 0) + 1;
    }
    // the rest stop earlier (a body or resource check, or the supply routes' organization resolver,
    // which the stub domains cannot answer); the real-stack suites (supply-routes and the home and
    // diagnosis matrices) reach authorisation on those
    expect(counts.AUTH_MULTI_FACTOR_REQUIRED ?? 0).toBeGreaterThan(30);
    expect(Object.keys(counts).some((code) => code.startsWith('HTTP_'))).toBe(false);
  });

  test.each(authenticated.filter(([, route]) => !isStaff(route.path)))(
    '%s: through a homeowner, household or partner grant, no staff rule lands on a one-factor 29-day session',
    async (_operationId, route) => {
      for (const through of ['homeowner', 'householdOwner', 'contractorAdmin']) {
        const code = await ask(through, route, 'homeowner');
        const own =
          (HOMEOWNER_RECENT_ROUTES.includes(route.operationId) &&
            code === 'AUTH_RECENT_SIGN_IN_REQUIRED') ||
          (TECHNICIAN_SELF_ROUTES.includes(route.operationId) && code === 'AUTH_SESSION_TOO_OLD');
        expect(
          STAFF_REFUSALS.has(code) && !own,
          `${route.operationId} answered ${code} through ${through}`,
        ).toBe(false);
      }
    },
  );
});
