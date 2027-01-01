import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { DIAGNOSIS_PERMISSIONS } from '@fixora/domain-diagnosis-ai/application';
import { FULFILLMENT_PERMISSIONS } from '@fixora/domain-marketplace-fulfillment/application';
import { IDENTITY_PERMISSIONS } from '@fixora/domain-customer-identity/application';
import {
  HOME_GEOGRAPHY_PERMISSIONS,
  HOME_PERMISSIONS,
} from '@fixora/domain-home-intelligence/application';
import { SUPPLY_PERMISSIONS } from '@fixora/domain-marketplace-supply/application';
import { SERVICE_PERMISSIONS } from '@fixora/domain-service-execution/application';
import { ENGAGEMENT_PERMISSIONS } from '@fixora/domain-engagement/application';
import { COMMERCE_PERMISSIONS } from '@fixora/domain-commerce/application';
import { ECOSYSTEM_PERMISSIONS } from '@fixora/domain-ecosystem/application';
import { OPERATIONS_PERMISSIONS } from '@fixora/domain-operations/application';
import { INTELLIGENCE_PERMISSIONS } from '@fixora/domain-intelligence/application';
import { GROWTH_PERMISSIONS } from '@fixora/domain-growth/application';
import { PERMISSION_TABLE as TRUST_RISK_PERMISSIONS } from '@fixora/domain-trust-risk/application';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { homeRoutes } from './routes/home.js';
import { identityRoutes } from './routes/identity.js';
import { BUSINESS_SETTING_PERMISSIONS } from './routes/business-settings.js';
import { FEATURE_FLAG_PERMISSIONS } from './routes/feature-flags.js';
import { EVENT_REDELIVERY_PERMISSIONS } from './routes/event-redeliveries.js';
import { PLATFORM_RECORD_PERMISSIONS } from './routes/platform-records.js';
import { stubApiDomains } from './test-support/domains.js';
import { type IdentityApi, startIdentityApi } from './test-support/identity-api.js';

/**
 * FIX-ID-005 decision D12 (AC-12, AC-14; ADR-0012 Verification): over the composed routes, every
 * permission a route authorises has its `identity.permissions` row with the declared resource type;
 * every `role_permissions` and `household_role_permissions` link names a declared key; the seeded
 * links equal the plan's section 1.2.1 matrix exactly, so an unapproved link fails here; and the
 * routes that allow an unregistered principal are exactly the declarations marked `ownContext`
 * (D3). This suite lives in `apps/api`, which may read both domains' declarations.
 */

/** The approved matrix of section 1.2.1: platform roles (R16, R17) and household roles (R13). */
const ROLE_MATRIX: Readonly<Record<string, readonly string[]>> = Object.freeze({
  homeowner: [
    // FIX-ID-002 self-service keys (FIX-ID-005 migration 0019)
    'permission.list',
    'property-access.list',
    'consent.read',
    'consent.grant',
    'consent.withdraw',
    'terms.accept',
    'communication-preference.read',
    'communication-preference.update',
    'account.close',
    'household.create',
    'household-invitation.accept',
    // FIX-HOME-002 input I-1 (0019)
    'property.list',
    // FIX-HOME-006 (0018)
    'serviceability.check',
    'waitlist.join',
    'waitlist.leave',
    'waitlist.read',
    // FIX-ID-007 (0030): accepting an invitation and one's own memberships
    'organization-invitation.accept',
    'organization-membership.list',
    // FIX-ENG-002 (the identity-engagement-permissions migration): one's own in-app notifications
    'notification.read',
    'notification.mark-read',
    // FIX-ID-008 (identity-contact-addresses): one's own contact address
    'contact-address.read',
    'contact-address.set',
    // FIX-COM-002 (0072): the payer keys, on one's own user resource; each command narrows them to
    // the request's creator, so no household role carries payment authority (ADR-0012 R15)
    'payment.read',
    'payment.create',
    'payment.authorize',
    // FIX-HO-014 Part 4 (identity-review-permissions): one's own private feedback request; the
    // command narrows it to the person asked (the request's creator)
    'review.read',
    'review.submit',
    // FIX-ENG-008 (identity-referral-permissions): one's own referral share link; no route takes
    // an id, so the keys reach nobody else's
    'referral.create',
    'referral.read',
  ],
  // FIX-ID-007 (0030): the partner administrator holds the four organization keys; `technician`
  // holds none until the requirements that own the technician routes declare them (R16)
  contractor_admin: [
    'organization-invitation.create',
    'organization-invitation.revoke',
    'organization-member.list',
    'organization-member.remove',
    // FIX-CON-011 (0040): setting a member's roles
    'organization-member.roles.change',
    // FIX-SUP-002 (0032): the eleven administrator keys
    'contractor.read',
    'technician.invite',
    'technician.read',
    'technician.deactivate',
    'technician.skills.set',
    'technician.availability.set',
    'service-zone.set',
    'credential.submit',
    'credential.read',
    'credential.evidence.upload',
    'technician.eligibility.read',
    // FIX-CON-002 (0039): the profile edit and the agreement acceptance
    'contractor.update',
    'contractor.agreement.accept',
    // FIX-CON-009 (the identity-contractor-job-report-permission migration): the company's own job
    // report, contractor_admin only (staff do not hold it)
    'contractor.job-report.read',
    // FIX-CON-010 (0126): the company's own payout report, contractor_admin only (staff do not hold it)
    'contractor.payout-report.read',
    // FIX-CON-013 Part 2: the company's own payment setup, contractor_admin only (staff hold payee.onboard)
    'payee.onboard-own',
  ],
  // FIX-SUP-002 (0032): the technician reads its company and itself and starts and submits its own
  // profile; it holds no decision key
  technician: [
    // FIX-FUL-002 Part B (0048): the eight technician keys of the offer and appointment routes
    'job-offer.read',
    'job-offer.respond',
    'technician.appointment.read',
    'technician.appointment.schedule',
    'technician.appointment.reschedule',
    'technician.appointment.cancel',
    'technician.appointment.progress',
    'technician.location.update',
    // FIX-TECH-006 (0052): the technician diagnostic brief
    'technician.diagnostic-brief.read',
    // FIX-SVC-002 (0056): the four work-order keys of the technician routes
    'technician.work-order.read',
    'technician.work-order.progress',
    'technician.work-order.record',
    'technician.work-order.scope',
    'contractor.read',
    'technician.self.profile.create',
    'technician.self.profile.submit',
    'technician.self.read',
    // FIX-SUP-006 (the identity-supply-reference-permissions migration): the technician's own availability
    'technician.self.availability.read',
    'technician.self.availability.set',
    // FIX-TECH-014 (0080): the technician's own credential status
    'technician.self.credentials.read',
    // FIX-TECH-013 (0125): the payout status of the technician's own completed jobs
    'technician.self.earnings.read',
  ],
  // FIX-ID-009 D-2 (founder round 23, OD-W8-03 B): dispatch and credential reviews only; the case
  // and queue keys join with FIX-OPS-002
  ops_agent: [
    'dispatch.assign',
    'dispatch.escalate',
    'dispatch.exception.read',
    'dispatch.match',
    'credential.read',
    'credential.verify',
    'credential.reject',
    // FIX-SUP-007 hand-off H-1, carried out by the owner's decision (founder round 32)
    'credential.review.read',
    // founder round 33 (OD-ID-009-01 option C): reading users and the logged reveal
    'user.read',
    'user.contact.reveal',
    // founder round 33 addition: staff reads only (technicians, their eligibility, blocks, overrides)
    'technician.read',
    'technician.eligibility.read',
    'risk.eligibility-block.read',
    'risk.manual-override.read',
    // OD-W8-03 B (cases and queues): FIX-OPS-002's eight keys, linked by FIX-ID-009's 0102 (lead
    // ruling, session A, 2026-11-30)
    'ops-queue.read',
    'ops-case.read',
    'ops-case.create',
    'ops-case.assign',
    'ops-case.escalate',
    'ops-case.note.add',
    'ops-case.resolve',
    'ops-case.close',
    // founder round 34 (G-OPS-002-5 option B): the three manual-action keys; the execute still
    // needs the kind's owning key and a recent sign-in
    'ops-manual-action.propose',
    'ops-manual-action.authorize',
    'ops-manual-action.execute',
  ],
  platform_admin: [
    // FIX-ID-002 privileged keys (0019)
    'user.suspend',
    'user.reinstate',
    'user.close',
    'role.assign',
    'role.revoke',
    // FIX-ID-009 (identity-ops-agent-and-staff-reads, identity-role-change-requests)
    'user.read',
    'user.find-by-email',
    'user.contact.reveal',
    'role-assignment.read',
    'role-change.propose',
    'role-change.decide',
    'property-access.grant',
    'property-access.revoke',
    // FIX-HOME-002 (0016)
    'property.list',
    'property.create',
    'property.read',
    'property.update',
    'property.activate',
    'property.archive',
    'equipment.write',
    'fact.dispute',
    // FIX-HOME-006 (0018)
    'serviceability.check',
    'waitlist.join',
    'waitlist.leave',
    'waitlist.read',
    'geography.read',
    'geography.manage',
    'waitlist.read-demand',
    // FIX-RISK-005 (0020): the ten Trust & Risk keys, platform_admin only
    'policy-version.create',
    'policy-version.read',
    'policy-version.validate',
    'policy-version.approve',
    'policy-version.activate',
    'policy-version.retire',
    'policy-decision.read',
    'retention-hold.place',
    'retention-hold.release',
    'retention-hold.read',
    // FIX-RISK-006 (0027): the two risk finding keys, platform_admin only
    'risk.finding.read',
    'risk.finding.record',
    // FIX-RISK-010 (0035): the three eligibility block keys, platform_admin only
    'risk.eligibility-block.create',
    'risk.eligibility-block.clear',
    'risk.eligibility-block.read',
    // FIX-RISK-012 (0037): the two manual override keys, platform_admin only
    'risk.manual-override.create',
    'risk.manual-override.read',
    // FIX-RISK-007 (0071): the two incident keys, platform_admin only
    'risk.incident.open',
    'risk.incident.read',
    // FIX-RISK-008 (0076): the three complaint keys, platform_admin only
    'risk.complaint.open',
    'risk.complaint.advance',
    'risk.complaint.read',
    // FIX-RISK-009 (0079): the four claim keys, platform_admin only
    'risk.claim.open',
    'risk.claim.progress',
    'risk.claim.decide',
    'risk.claim.read',
    // FIX-RISK-011 (0107): the staff read of fraud signals, platform_admin only
    'risk.fraud-signal.read',
    // FIX-RISK-014 (0085): the staff policy preview, platform_admin only
    'policy.preview',
    // FIX-DIAG-002 (0024): the three reviewer keys
    'diagnostic.review.read',
    'diagnostic.review.complete',
    'diagnostic.evidence.read',
    // FIX-DIAG-011 (identity-ai-rollout-permissions): the AI version and rollout keys, platform_admin
    // only (OD-W9-17; ops_agent holds none, OD-W9-06 A)
    'ai-version.register',
    'ai-rollout.read',
    'ai-rollout.propose',
    'ai-rollout.decide',
    // FIX-FUL-002 (0043): the three dispatch keys, platform_admin only
    'dispatch.match',
    'dispatch.escalate',
    'dispatch.exception.read',
    // FIX-FUL-002 Part B (0048): manual dispatch, platform_admin only
    'dispatch.assign',
    // FIX-SVC-002 (0056): the audited script (OD-W5-02) and the homeowner-instruction path (OD-W5-09)
    'work-order.create',
    'work-order.homeowner-instruction',
    'work-order.rejection-path.confirm',
    'work-order.staff-read',
    // OD-SVC-003-02 (0077): the staff close of a work order stranded after its assignment ended
    'work-order.ended-assignment.close',
    // FIX-PLAT-009 (the identity-platform-record-read-permissions migration): the staff reads of
    // audit events and job failures, platform_admin only (OD-W8-08 A)
    'audit-event.read',
    'job-failure.read',
    // FIX-MGMT-013 (the identity-audit-event-reveal-permission migration): the per-row reveal of an
    // audit row's reason and summaries, platform_admin only (OD-PLAT-009-01 A)
    'audit-event.reveal',
    // FIX-PLAT-010 (the identity-feature-flag-permissions migration): the flag list, the proposal and
    // the second person's decision, platform_admin only (OD-W9-18 A; ops_agent holds none)
    'feature-flag.read',
    'feature-flag.propose',
    'feature-flag.decide',
    // FIX-MGMT-008 Part 2 (the identity-business-setting-permissions migration): the settings list, the
    // draft and the second person's decision, platform_admin only
    'business-setting.read',
    'business-setting.draft',
    'business-setting.decide',
    // FIX-INT-002 (the identity-intelligence-permissions migration): the analytics reads, the
    // evaluation read, the metric definition and the projection rebuild, platform_admin only
    'analytics.read',
    'analytics-evaluation.read',
    'analytics-metric.define',
    'analytics-projection.rebuild',
    // G-PLAT-EVT-REDELIVER-1 (the identity-event-redeliver-permission migration): the operator's
    // event redelivery, platform_admin only
    'event.redeliver',
    // FIX-ENG-002 (the identity-engagement-permissions migration): templates, suppressions and the
    // delivery status of a notice, platform_admin only
    'message-template.version.create',
    'suppression.create',
    'notification.delivery-status.read',
    // FIX-VS-010 (the identity-delivery-drill-permission migration): the delivery drill of a test
    // environment, platform_admin only
    'notification.delivery-drill',
    // FIX-COM-002 (0072): the audited money fallback (OD-W6-08 option A), platform_admin only
    'payment.capture',
    'payment.refund',
    'payment.reconcile',
    'payment.staff-read',
    // FIX-COM-002 Part 3 (0118): payout evaluation and release (OD-W6-07 A), platform_admin only
    'payout.evaluate',
    'payout.release',
    // FIX-COM-002 Part 11 (0147): starting a payee's provider onboarding, platform_admin only
    'payee.onboard',
    // FIX-ID-007 (0030): R17 (b) on the four organization keys
    'organization-invitation.create',
    'organization-invitation.revoke',
    'organization-member.list',
    'organization-member.remove',
    // FIX-CON-011 (0040): R17 (b) on the roles key
    'organization-member.roles.change',
    // FIX-SUP-002 (0032): the ten staff decisions, and R17 (b) on the eleven administrator keys
    'contractor.create',
    'technician.step.confirm',
    'technician.payment-readiness.confirm',
    'technician.approve',
    'technician.reject',
    'technician.activate',
    'technician.suspend',
    'credential.verify',
    'credential.reject',
    'background-check.record',
    'contractor.read',
    'technician.invite',
    'technician.read',
    'technician.deactivate',
    'technician.skills.set',
    'technician.availability.set',
    'service-zone.set',
    'credential.submit',
    'credential.read',
    'credential.evidence.upload',
    'technician.eligibility.read',
    // FIX-CON-002 (0039): the profile edit only; an acceptance is the company's own act, so staff
    // do not hold contractor.agreement.accept
    'contractor.update',
    // FIX-SUP-006 (the identity-supply-reference-permissions migration): reference data and the
    // post-review skill change, platform_admin only
    'trade.manage',
    'technician.skills.revise',
    // review m2: the staff fallback write of a technician's availability (OD-W4-11 A)
    'technician.availability.override',
    // FIX-SUP-007 (0091): the reviewer's reads; ops_agent holds it too since founder round 32
    'credential.review.read',
    // FIX-OPS-002 Part 1 (the identity-operations-permissions migration): the Operations case and
    // queue keys; ops_agent holds them too since FIX-ID-009's 0102 (OD-W8-03 B)
    'ops-queue.read',
    'ops-case.read',
    'ops-case.create',
    'ops-case.assign',
    'ops-case.escalate',
    'ops-case.note.add',
    'ops-case.resolve',
    'ops-case.close',
    // FIX-OPS-002 Part 2 (identity-operations-manual-action-permissions): the manual-action keys
    // (ops_agent also holds them since founder round 34, G-OPS-002-5 option B)
    'ops-manual-action.propose',
    'ops-manual-action.authorize',
    'ops-manual-action.execute',
    // FIX-GROW-002 (identity-growth-campaign-permissions; OD-W9-06, founder round 27): the campaign
    // keys, platform_admin only; ops_agent holds none
    'campaign.read',
    'campaign.draft',
    'campaign.approve',
    'campaign.run',
    // FIX-ECO-002 (the identity-ecosystem-permissions migration): the Ecosystem staff keys,
    // platform_admin only
    'ecosystem.partner.create',
    'ecosystem.partner.read',
    'ecosystem.integration.read',
    'ecosystem.integration.configure',
    'ecosystem.integration.state.change',
    'ecosystem.entitlement.change',
    'ecosystem.external-identifier.map',
    // FIX-ECO-005 (the identity-ecosystem-attention-permissions migration): the attention list and
    // its resolution, platform_admin only
    'ecosystem.attention-item.read',
    'ecosystem.attention-item.resolve',
  ],
});

const HOUSEHOLD_MATRIX: Readonly<Record<string, readonly string[]>> = Object.freeze({
  owner: [
    'household.read',
    'household-member.list',
    'household.invite',
    'property-access.revoke',
    'property.create',
    'property.read',
    'property.update',
    'property.activate',
    'property.archive',
    'equipment.write',
    'fact.dispute',
    // FIX-DIAG-002 (0024): R20, a member may open cases on a property they can edit
    'diagnostic.create',
    'diagnostic.read',
    'diagnostic.submit',
    'diagnostic.media.upload',
    // FIX-FUL-002 (0043): an owner books, reads and cancels
    'service-request.create',
    'service-request.read',
    'service-request.cancel',
    // FIX-FUL-002 Part B (0048): an owner reschedules and cancels an appointment
    'appointment.reschedule',
    'appointment.cancel',
    // FIX-SVC-002 (0056): an owner reads work orders and decides scope changes (the creator only)
    'work-order.read',
    'scope-change.decide',
    // FIX-HO-014 Part 2 (0096): an owner signs off completed work (the creator only)
    'work-order.signoff',
    // FIX-HO-014 Part 3 (0097): an owner reports a problem with completed work (the creator only)
    'work-order.concern.record',
  ],
  // OD-ID-005-01; OD-HOME-002-01 keeps create, activate and archive denied
  member: [
    'household.read',
    'household-member.list',
    'property.read',
    'property.update',
    'equipment.write',
    'fact.dispute',
    // FIX-DIAG-002 (0024): R20, a member may open cases on a property they can edit
    'diagnostic.create',
    'diagnostic.read',
    'diagnostic.submit',
    'diagnostic.media.upload',
    // FIX-FUL-002 (0043): a member reads
    'service-request.read',
    // FIX-SVC-002 (0056): a member reads work orders and decides nothing
    'work-order.read',
  ],
});

const byCodePoint = (x: string, y: string): number => (x < y ? -1 : x > y ? 1 : 0);
const pairs = (matrix: Readonly<Record<string, readonly string[]>>): string[] =>
  Object.entries(matrix)
    .flatMap(([holder, keys]) => keys.map((key) => `${holder} ${key}`))
    .sort(byCodePoint);

const DECLARED = new Map<string, string | null>(
  [
    ...IDENTITY_PERMISSIONS,
    ...HOME_PERMISSIONS,
    ...HOME_GEOGRAPHY_PERMISSIONS,
    ...TRUST_RISK_PERMISSIONS,
    ...DIAGNOSIS_PERMISSIONS,
    ...SUPPLY_PERMISSIONS,
    ...FULFILLMENT_PERMISSIONS,
    ...SERVICE_PERMISSIONS,
    ...ENGAGEMENT_PERMISSIONS,
    ...COMMERCE_PERMISSIONS,
    ...PLATFORM_RECORD_PERMISSIONS,
    ...FEATURE_FLAG_PERMISSIONS,
    ...BUSINESS_SETTING_PERMISSIONS,
    ...EVENT_REDELIVERY_PERMISSIONS,
    ...OPERATIONS_PERMISSIONS,
    ...INTELLIGENCE_PERMISSIONS,
    ...GROWTH_PERMISSIONS,
    // FIX-ECO-002: the seven Ecosystem keys
    ...ECOSYSTEM_PERMISSIONS,
  ].map((declared) => [declared.permission.key, declared.resourceType]),
);

describe('FIX-ID-005 the authorization matrix (D12; AC-12, AC-14)', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  const domains = stubApiDomains();
  const routes = [
    ...identityRoutes(domains.customerIdentity),
    ...homeRoutes(domains.homeIntelligence),
  ];

  beforeAll(async () => {
    api = await startIdentityApi();
  });

  afterAll(async () => {
    await api?.close();
  });

  test('every route permission has its row with the declared resource type (AC-14)', async () => {
    const keys = [...new Set(routes.map((route) => route.access?.permission.key ?? ''))];
    expect(keys).not.toContain('');
    const rows = await a().admin.rows<{ key: string; resource_type: string | null }>(
      'SELECT key, resource_type FROM identity.permissions WHERE key = ANY($1::text[])',
      [keys],
    );
    const stored = new Map(rows.map((row) => [row.key, row.resource_type]));
    for (const key of keys) {
      expect(DECLARED.has(key), key).toBe(true);
      expect(stored.has(key), key).toBe(true);
      expect(stored.get(key), key).toBe(DECLARED.get(key));
    }
  });

  test('every role and household-role link names a declared key', async () => {
    const linked = await a().admin.rows<{ key: string }>(
      `SELECT p.key FROM identity.role_permissions l JOIN identity.permissions p ON p.id = l.permission_id
       UNION SELECT p.key FROM identity.household_role_permissions h JOIN identity.permissions p ON p.id = h.permission_id`,
    );
    for (const { key } of linked) expect(DECLARED.has(key), key).toBe(true);
  });

  test('the seeded platform-role links equal the section 1.2.1 matrix exactly (AC-12)', async () => {
    const rows = await a().admin.rows<{ pair: string }>(
      `SELECT r.key || ' ' || p.key AS pair FROM identity.role_permissions l
         JOIN identity.roles r ON r.id = l.role_id JOIN identity.permissions p ON p.id = l.permission_id`,
    );
    expect(rows.map((row) => row.pair).sort(byCodePoint)).toEqual(pairs(ROLE_MATRIX));
  });

  test('the seeded household-role links equal the section 1.2.1 matrix exactly (AC-12, R13)', async () => {
    const rows = await a().admin.rows<{ pair: string }>(
      `SELECT h.household_role || ' ' || p.key AS pair FROM identity.household_role_permissions h
         JOIN identity.permissions p ON p.id = h.permission_id`,
    );
    expect(rows.map((row) => row.pair).sort(byCodePoint)).toEqual(pairs(HOUSEHOLD_MATRIX));
    // a household role holds only resource-bound keys (R17) and no customer-role key overlaps
    const unbound = await a().admin.rows(
      'SELECT p.key FROM identity.household_role_permissions h JOIN identity.permissions p ON p.id = h.permission_id WHERE p.resource_type IS NULL',
    );
    expect(unbound).toEqual([]);
    const customerResourceBound = await a().admin.rows(
      "SELECT p.key FROM identity.role_permissions l JOIN identity.roles r ON r.id = l.role_id JOIN identity.permissions p ON p.id = l.permission_id WHERE r.kind = 'customer' AND p.resource_type IS NOT NULL",
    );
    expect(customerResourceBound).toEqual([]);
  });

  test('no role is assigned by migration (R12) and own-context keys are linked to no role (D3)', async () => {
    expect(await a().admin.rows('SELECT id FROM identity.role_assignments')).toEqual([]);
    const ownContext = IDENTITY_PERMISSIONS.filter((declared) => declared.ownContext).map(
      (declared) => declared.permission.key,
    );
    expect(
      await a().admin.rows(
        'SELECT p.key FROM identity.role_permissions l JOIN identity.permissions p ON p.id = l.permission_id WHERE p.key = ANY($1::text[])',
        [ownContext],
      ),
    ).toEqual([]);
  });

  test('AC-13: the Customer & Identity manifest declares no policy port (no EvaluatePolicy; OD-0011-1); its one port is the FIX-ID-004 RetentionHolds query', () => {
    const manifest = readFileSync(
      fileURLToPath(new URL('../../../domains/customer-identity/manifest.yaml', import.meta.url)),
      'utf8',
    );
    expect(manifest).not.toContain('EvaluatePolicy');
    const ports = [...manifest.matchAll(/^ {2}- port: (\w+)$/gm)].map((match) => match[1]);
    expect(ports).toEqual(['RetentionHolds']);
  });

  test('the routes that allow an unregistered principal are exactly the ownContext declarations (D3)', () => {
    const unregistered = routes
      .filter((route) => route.access?.allowUnregistered === true)
      .map((route) => route.access?.permission.key ?? '')
      .sort(byCodePoint);
    const ownContext = IDENTITY_PERMISSIONS.filter((declared) => declared.ownContext)
      .map((declared) => declared.permission.key)
      .sort(byCodePoint);
    // FIX-ID-006: the three deletion-request keys are own-context so a CLOSED holder can read and
    // cancel the request their closure opened, but their routes do not allow an unregistered
    // principal: the pipeline refuses an unmapped actor first
    const registeredOnly = [
      'account.deletion.cancel',
      'account.deletion.read',
      'account.deletion.request',
      'data-export.download',
      'data-export.read',
      'data-export.request',
    ];
    expect(unregistered).toEqual(ownContext.filter((key) => !registeredOnly.includes(key)));
    expect(ownContext).toEqual([
      'account.deletion.cancel',
      'account.deletion.read',
      'account.deletion.request',
      'account.read',
      'account.register',
      'data-export.download',
      'data-export.read',
      'data-export.request',
    ]);
  });
});
