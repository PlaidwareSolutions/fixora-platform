import { randomUUID } from 'node:crypto';

import {
  createDeclaredPolicies,
  technicianComplianceContextSchema,
  technicianCompliancePolicy,
} from '@fixora/domain-trust-risk';
import type { Transaction } from '@fixora/platform-database';
import { runWithContext } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type CallResult,
  type IdentityApi,
  activeUser,
  sessionAs,
  startIdentityApi,
} from './test-support/identity-api.js';
import { type Company, type Person, SupplyWorld } from './test-support/supply-world.js';

/**
 * FIX-VS-003 part 1: the technician onboarding path of Wave 3, end to end over the real HTTP
 * pipeline, the real Customer & Identity `Authorizer`, a real PostgreSQL, the real Supply
 * application, the real versioned technician compliance policy (authored through Trust & Risk's own
 * commands) and Trust & Risk's real block feed and override route.
 *
 * The path: platform staff create a company and invite its administrator; the administrator
 * accepts, invites a technician and hands over the one-time link; the technician accepts and starts
 * a profile; credentials and insurance are submitted, uploaded and reviewed; the technician moves
 * through the onboarding steps; eligibility is computed from the real policy; an independent
 * reviewer activates. Then the manual fallback: a block removes eligibility, only independent staff
 * with a recent sign-in clear it, an unreadable feed fails closed, and a credential past its expiry
 * removes eligibility while the account still says ACTIVE.
 *
 * Fail-closed state under test: OD-W3-02 (credential list), OD-W3-03 (insurance minimums) and
 * OD-W3-09 (retention) have no values. The credential and insurance codes below are opaque fixture
 * strings, the policy version is a test fixture, and no value is implied for any real trade. The
 * step gate stays the harness fake (the step policies are OD-W3-10) and the service-area and object
 * stores are the harness fakes.
 */

const LICENCE_CODE = 'FIXTURE_TRADE_LICENCE';
const INSURANCE_CODE = 'FIXTURE_LIABILITY_RECORD';
const REASON = 'Reviewed at the policy board';
const OVERRIDE_REASON = 'Checked the renewal with the carrier by telephone';
const creator = { type: 'user' as const, id: '0b8f2c3e-5d1a-4f6b-9c7d-2e4a6b8c0d1e' };
const approver = { type: 'user' as const, id: '1c9a3d4f-6e2b-4a7c-8d8e-3f5b7c9d1e2f' };
const minutes = (n: number): string => new Date(Date.now() - n * 60_000).toISOString();
const INVITED = 'invited.person@example.test';
const SESSIONS = {
  'signed-in-16-minutes-ago': {
    authenticatedAt: minutes(16),
    factors: ['email_code', 'totp'],
    emailVerified: false,
    sessionStartedAt: minutes(16),
  },
  // the person each link is for signs in with this address
  invited: {
    authenticatedAt: minutes(1),
    factors: ['email_code'],
    emailVerified: true,
    verifiedEmail: INVITED,
  },
} as const;

describe('FIX-VS-003 technician onboarding, end to end (part 1, server side)', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let world: SupplyWorld;
  let staff: Person;
  let company: Company;
  let administrator: Person;
  let technicianPerson: Person;
  let technicianId = '';
  let version = 0;
  let licenceId = '';
  let insuranceId = '';
  let policyVersionId = '';
  let policyNumber = 0;
  let invitationToken = '';

  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      a().database.transaction(work),
    );
  const risk = () => a().risk.commands;
  const ok = (response: CallResult, label: string): CallResult => {
    expect([label, response.status, response.code ?? null]).toEqual([label, 200, null]);
    return response;
  };
  const tokenOf = (created: CallResult): string => {
    const link = created.data.acceptance_link as string;
    expect(link.startsWith('/organization-invitations/accept#token=')).toBe(true);
    return link.slice(link.indexOf('#token=') + '#token='.length);
  };
  const inviteToCompany = (who: Person, organizationId: string, roleKeys: string[]) =>
    a().call({
      operationId: 'inviteToOrganization',
      method: 'POST',
      path: `/api/v1/organizations/${organizationId}/invitations`,
      principal: who.principal,
      body: { role_keys: roleKeys, invited_email: INVITED },
    });
  const acceptLink = (who: Person, token: string) =>
    a().call({
      operationId: 'acceptOrganizationInvitation',
      method: 'POST',
      path: '/api/v1/organization-invitations/accept',
      principal: sessionAs(who.principal, 'invited'),
      body: { token },
    });
  /** A command of the technician with the current version; keeps `version` current. */
  async function step(
    who: Person,
    operationId: string,
    path: string,
    body: Record<string, unknown> = {},
  ): Promise<CallResult> {
    const done = await world.post(who, operationId, path, { expected_version: version, ...body });
    ok(done, operationId);
    version = done.data.version as number;
    return done;
  }
  const eligibility = async (who: Person = administrator) =>
    ok(
      await world.get(who, 'getTechnicianEligibility', `/technicians/${technicianId}/eligibility`),
      'getTechnicianEligibility',
    ).data;
  const technicianRow = async () =>
    (
      await world.sql<{ status: string; version: number }>(
        'SELECT status, version FROM supply.technicians WHERE id = $1',
        [technicianId],
      )
    )[0];
  const fingerprint = () =>
    world.fingerprint({
      technicians: [technicianId],
      credentials: [licenceId, insuranceId],
      contractors: [company.id],
    });
  /** A credential taken to VERIFIED: upload, start of verification, verification (staff). */
  const credentialVersion = async (id: string): Promise<number> =>
    Number(
      (
        await world.sql<{ v: string }>(
          'SELECT version::text AS v FROM supply.credentials WHERE id = $1',
          [id],
        )
      )[0]?.v,
    );
  async function verify(credentialId: string, selfCheck = false): Promise<void> {
    await world.evidence(company, credentialId);
    const currentVersion = await credentialVersion(credentialId);
    const started = ok(
      await world.post(
        staff,
        'startCredentialVerification',
        `/manage/credentials/${credentialId}/start-verification`,
        { expected_version: currentVersion },
      ),
      'startCredentialVerification',
    );
    if (selfCheck) {
      await selfDecides(
        'verifyCredential',
        'verifyCredential',
        `/manage/credentials/${credentialId}/verify`,
        {
          expected_version: started.data.version,
        },
      );
    }
    ok(
      await world.post(staff, 'verifyCredential', `/manage/credentials/${credentialId}/verify`, {
        expected_version: started.data.version,
      }),
      'verifyCredential',
    );
  }
  async function approvedFixtureVersion(codes: readonly string[]) {
    const created = await inTx((tx) =>
      risk().createPolicyVersion(tx, {
        policyName: technicianCompliancePolicy.name,
        scope: {},
        values: { requiredCredentialCodes: [...codes], requiredSkillIds: [] },
        effectiveFrom: null,
        effectiveTo: null,
        actor: creator,
      }),
    );
    const validated = await inTx((tx) =>
      risk().validatePolicyVersion(tx, {
        versionId: created.policy_version_id,
        expectedVersion: created.version,
        actor: creator,
      }),
    );
    return inTx((tx) =>
      risk().approvePolicyVersion(tx, {
        versionId: created.policy_version_id,
        expectedVersion: validated.version,
        reason: REASON,
        environment: 'staging',
        approverIsSoleHolder: false,
        actor: approver,
      }),
    );
  }

  beforeAll(async () => {
    api = await startIdentityApi({
      organizationInvitationLifetimeMs: 3_600_000,
      sessions: SESSIONS,
      declared: createDeclaredPolicies([
        {
          definition: technicianCompliancePolicy,
          contextSchema: technicianComplianceContextSchema,
        },
      ]),
    });
    world = new SupplyWorld(a());
    await world.start();
    staff = world.reviewer;
    const control = a().supply.control;
    control.requirements = 'real';
    control.block = 'real';
    control.gate = 'allow';
  });
  afterAll(async () => {
    await api?.close();
  });

  test('1. a company is created and its administrator joins through a one-time link', async () => {
    const created = await world.post(staff, 'createContractor', '/manage/contractors', {
      legal_name: 'Fixture Heating LLC',
    });
    expect(created.status).toBe(201);
    const organizationId = created.data.id as string;
    administrator = await activeUser(a());
    const link = await inviteToCompany(staff, organizationId, ['contractor_admin']);
    expect(link.status).toBe(201);
    expect(ok(await acceptLink(administrator, tokenOf(link)), 'accept').data).toMatchObject({
      role_keys: ['contractor_admin'],
      status: 'ACCEPTED',
    });
    technicianPerson = await activeUser(a());
    company = { id: organizationId, admin: administrator, tech: technicianPerson };
  });

  test('2. the administrator invites a technician; the technician accepts and starts a profile', async () => {
    const slot = await world.post(
      administrator,
      'inviteTechnician',
      `/contractors/${company.id}/technicians`,
    );
    expect(slot.status).toBe(201);
    expect(slot.data.status).toBe('INVITED');
    technicianId = slot.data.id as string;
    version = slot.data.version as number;

    const link = await inviteToCompany(administrator, company.id, ['technician']);
    expect(link.status).toBe(201);
    invitationToken = tokenOf(link);
    // a stranger holding a wrong link is refused; the technician's own link is accepted once
    const stranger = await activeUser(a());
    expect((await acceptLink(stranger, 'A'.repeat(43))).status).toBe(422);
    ok(await acceptLink(technicianPerson, invitationToken), 'accept technician link');
    expect((await acceptLink(stranger, invitationToken)).status).toBe(422);

    const roster = ok(
      await world.get(administrator, 'listTechnicians', `/contractors/${company.id}/technicians`),
      'listTechnicians',
    );
    expect(JSON.stringify(roster.data)).toContain(technicianId);

    // before the technician is a member of the company, no other signed-in person can claim the slot
    const outsider = await activeUser(a());
    const refused = await world.post(
      outsider,
      'createTechnicianProfile',
      `/technicians/${technicianId}/profile`,
      { expected_version: version },
    );
    expect(refused.status).toBe(403);

    await step(technicianPerson, 'createTechnicianProfile', `/technicians/${technicianId}/profile`);
    await step(
      technicianPerson,
      'submitTechnicianProfile',
      `/technicians/${technicianId}/profile/submit`,
    );
    expect((await technicianRow())?.status).toBe('IDENTITY_PENDING');
  });

  test('3. credentials and insurance are submitted as private records; uploaded is not approved', async () => {
    const licence = await world.post(
      administrator,
      'submitTechnicianCredential',
      `/technicians/${technicianId}/credentials`,
      {
        credential_code: LICENCE_CODE,
        kind: 'LICENSE',
        expires_at: '2035-01-01T00:00:00Z',
        license: {
          license_number: 'FIXTURE-0001',
          issuing_authority: 'Fixture Authority',
          jurisdiction: 'US-TX',
        },
      },
    );
    expect(licence.status).toBe(201);
    licenceId = licence.data.id as string;
    const insurance = await world.post(
      administrator,
      'recordInsurance',
      `/contractors/${company.id}/insurance`,
      {
        credential_code: INSURANCE_CODE,
        carrier_name: 'Fixture Carrier',
        policy_number: 'FIXTURE-0001',
        effective_at: '2026-01-01T00:00:00Z',
        expires_at: '2035-01-01T00:00:00Z',
      },
    );
    expect(insurance.status).toBe(201);
    insuranceId = insurance.data.id as string;
    expect([licence.data.status, insurance.data.status]).toEqual(['SUBMITTED', 'SUBMITTED']);

    // the administrator uploads a document for each; the upload does not change the status
    await world.evidence(company, licenceId);
    await world.evidence(company, insuranceId);
    const listed = ok(
      await world.get(
        administrator,
        'listTechnicianCredentials',
        `/technicians/${technicianId}/credentials`,
      ),
      'listTechnicianCredentials',
    );
    expect(JSON.stringify(listed.data)).toContain('SUBMITTED');
    expect(JSON.stringify(listed.data)).not.toContain('VERIFIED');
    // evidence stays private: no object key and no signed address in an answer
    const [object] = await world.sql<{ object_key: string }>(
      'SELECT object_key FROM supply.evidence_objects WHERE owner_entity_id = $1',
      [licenceId],
    );
    expect(object).toBeDefined();
    expect(JSON.stringify(listed.data)).not.toContain(object?.object_key ?? '');
  });

  test('4. the administrator cannot decide anything: every decision route is staff only', async () => {
    const before = await fingerprint();
    for (const [operationId, path, body] of [
      [
        'confirmOnboardingStep',
        `/manage/technicians/${technicianId}/steps/identity/confirm`,
        { expected_version: version },
      ],
      [
        'approveTechnician',
        `/manage/technicians/${technicianId}/approve`,
        { expected_version: version },
      ],
      [
        'activateTechnician',
        `/manage/technicians/${technicianId}/activate`,
        { expected_version: version },
      ],
      ['verifyCredential', `/manage/credentials/${licenceId}/verify`, { expected_version: 1 }],
    ] as const) {
      const refused = await world.post(administrator, operationId, path, body);
      expect([operationId, refused.status, refused.code]).toEqual([
        operationId,
        403,
        'AUTH_FORBIDDEN',
      ]);
    }
    expect(await fingerprint()).toBe(before);
  });

  /** The person who is both the company's administrator and platform staff (the worst case of invariant 4). */
  let both: Person | undefined;
  async function selfDecides(
    label: string,
    operationId: string,
    path: string,
    body: Record<string, unknown>,
  ): Promise<void> {
    if (both === undefined) {
      both = await world.member(company.id, 'contractor_admin');
      await world.sql(
        "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) SELECT $1, id, 'platform' FROM identity.roles WHERE key = 'platform_admin'",
        [both.userId],
      );
    }
    const before = await fingerprint();
    const refused = await world.post(both, operationId, path, body);
    expect([label, refused.status, refused.code]).toEqual([
      label,
      403,
      'SUPPLY_SELF_APPROVAL_REFUSED',
    ]);
    expect(await fingerprint()).toBe(before);
  }

  test('5. invariant 4 (early steps): the company administrator who is also staff cannot confirm a step of their own company', async () => {
    await selfDecides(
      'confirmOnboardingStep',
      'confirmOnboardingStep',
      `/manage/technicians/${technicianId}/steps/identity/confirm`,
      { expected_version: version },
    );
  });

  test('6. independent staff verify the credentials and take the technician to APPROVED', async () => {
    await verify(licenceId, true);
    await verify(insuranceId);
    await step(
      staff,
      'confirmOnboardingStep',
      `/manage/technicians/${technicianId}/steps/identity/confirm`,
    );
    await step(
      staff,
      'confirmOnboardingStep',
      `/manage/technicians/${technicianId}/steps/documents/confirm`,
    );
    await step(
      staff,
      'confirmPaymentReadiness',
      `/manage/technicians/${technicianId}/payment-readiness/confirm`,
      { reason_code: 'PAYEE_DETAILS_VERIFIED' },
    );
    await step(
      staff,
      'confirmOnboardingStep',
      `/manage/technicians/${technicianId}/steps/training/confirm`,
    );
    await step(
      staff,
      'confirmOnboardingStep',
      `/manage/technicians/${technicianId}/steps/sandbox/confirm`,
    );
    expect((await technicianRow())?.status).toBe('REVIEW');
    // invariant 4 at the decision itself: the same person cannot approve their own company's technician
    await selfDecides(
      'approveTechnician',
      'approveTechnician',
      `/manage/technicians/${technicianId}/approve`,
      { expected_version: version },
    );
    await step(staff, 'approveTechnician', `/manage/technicians/${technicianId}/approve`);
    expect((await technicianRow())?.status).toBe('APPROVED');
  });

  test('7. fail-closed: with no active policy version nobody is eligible and activation is refused', async () => {
    await world.zone(company);
    const none = await eligibility();
    expect(none.eligible).toBe(false);
    expect(none.reason_codes).toContain('NO_ACTIVE_REQUIREMENTS');
    const before = await fingerprint();
    const refused = await world.post(
      staff,
      'activateTechnician',
      `/manage/technicians/${technicianId}/activate`,
      { expected_version: version },
    );
    expect([refused.status, refused.code]).toEqual([422, 'SUPPLY_NOT_ELIGIBLE']);
    expect(await fingerprint()).toBe(before);
    // a version that is only approved, not active, changes nothing
    const approved = await approvedFixtureVersion([LICENCE_CODE, INSURANCE_CODE]);
    expect((await eligibility()).reason_codes).toContain('NO_ACTIVE_REQUIREMENTS');
    policyVersionId = approved.policy_version_id;
    const activated = await inTx((tx) =>
      risk().activatePolicyVersion(tx, {
        environment: 'development' as const,
        versionId: approved.policy_version_id,
        expectedVersion: approved.version,
        reason: REASON,
        actor: approver,
      }),
    );
    expect(activated.state).toBe('ACTIVE');
    policyNumber = Number(
      (
        await world.sql<{ n: string }>(
          'SELECT version_number::text AS n FROM risk.policy_versions WHERE id = $1',
          [policyVersionId],
        )
      )[0]?.n,
    );
  });

  test('8. an independent reviewer activates; the decision is attributed, audited and evented once', async () => {
    const eligible = await eligibility();
    expect(eligible).toMatchObject({ policy_name: technicianCompliancePolicy.name });
    // not yet ACTIVE: the answer is about the account too
    const key = randomUUID();
    const activationBody = { expected_version: version };
    const activate = () =>
      a().call({
        operationId: 'activateTechnician',
        method: 'POST',
        path: `/api/v1/manage/technicians/${technicianId}/activate`,
        principal: staff.principal,
        body: activationBody,
        key,
      });
    // a stale version changes nothing
    const beforeStale = await fingerprint();
    const stale = await world.post(
      staff,
      'activateTechnician',
      `/manage/technicians/${technicianId}/activate`,
      { expected_version: version - 1 },
    );
    expect([stale.status, stale.code]).toEqual([409, 'VERSION_CONFLICT']);
    expect(await fingerprint()).toBe(beforeStale);
    const done = await activate();
    ok(done, 'activateTechnician');
    version = done.data.version as number;
    const replay = await activate();
    expect(replay.status).toBe(200);
    expect(replay.data).toEqual(done.data);
    expect((await technicianRow())?.status).toBe('ACTIVE');

    const final = await eligibility();
    expect(final).toMatchObject({
      eligible: true,
      policy_name: technicianCompliancePolicy.name,
      policy_version: policyNumber,
    });

    const audits = await world.sql<{ action: string; actor_id: string; n: string }>(
      "SELECT action, actor_id, count(*)::text AS n FROM platform.audit_events WHERE resource_id = $1 AND action IN ('technician.approve','technician.activate') GROUP BY action, actor_id ORDER BY action",
      [technicianId],
    );
    expect(audits).toEqual([
      { action: 'technician.activate', actor_id: staff.userId, n: '1' },
      { action: 'technician.approve', actor_id: staff.userId, n: '1' },
    ]);
    const events = await world.sql<{ event_type: string; n: string }>(
      "SELECT event_type, count(*)::text AS n FROM platform.outbox_events WHERE aggregate_id = $1 AND event_type IN ('fixora.marketplace_supply.technician_approved','fixora.marketplace_supply.technician_activated') GROUP BY event_type ORDER BY event_type",
      [technicianId],
    );
    expect(events).toEqual([
      { event_type: 'fixora.marketplace_supply.technician_activated', n: '1' },
      { event_type: 'fixora.marketplace_supply.technician_approved', n: '1' },
    ]);
    // the rows carry this request's identifiers and the staff actor
    const meta = done.body.meta as { request_id: string; correlation_id: string };
    const [auditRow] = await world.sql<{ request_id: string; correlation_id: string }>(
      "SELECT request_id, correlation_id FROM platform.audit_events WHERE resource_id = $1 AND action = 'technician.activate'",
      [technicianId],
    );
    expect(auditRow).toEqual({ request_id: meta.request_id, correlation_id: meta.correlation_id });
    const [eventRow] = await world.sql<{
      actor_type: string;
      actor_id: string;
      correlation_id: string;
    }>(
      "SELECT actor_type, actor_id, correlation_id FROM platform.outbox_events WHERE aggregate_id = $1 AND event_type = 'fixora.marketplace_supply.technician_activated'",
      [technicianId],
    );
    expect(eventRow).toEqual({
      actor_type: 'user',
      actor_id: staff.userId,
      correlation_id: meta.correlation_id,
    });
    // the one-time link is in no log record, audit row or outbox row of the run
    expect(JSON.stringify(a().sink.records)).not.toContain(invitationToken);
    for (const table of ['platform.audit_events', 'platform.outbox_events']) {
      const [hits] = await world.sql<{ n: string }>(
        `SELECT count(*)::text AS n FROM ${table} t WHERE t::text LIKE $1`,
        [`%${invitationToken}%`],
      );
      expect([table, hits?.n]).toEqual([table, '0']);
    }
  });

  describe('the manual fallback: ambiguity fails closed and reaches a person', () => {
    let blockId = '';

    test('9. a block removes eligibility while the account still says ACTIVE', async () => {
      const made = await inTx((tx) =>
        risk().createEligibilityBlock(tx, {
          subject: { type: 'technician', id: technicianId },
          reasonCode: 'MANUAL_STAFF_BLOCK',
          // FIX-RISK-014 D-3: a person's block records a reason
          reason: 'Blocked by staff for this test',
          operationId: randomUUID(),
          actor: { type: 'user', id: staff.userId },
        }),
      );
      blockId = made.block.id;
      const blocked = await eligibility();
      expect(blocked.eligible).toBe(false);
      expect(blocked.reason_codes).toContain('ELIGIBILITY_BLOCKED');
      expect((await technicianRow())?.status).toBe('ACTIVE');
    });

    const override = (principal: Person['principal']) =>
      a().call({
        operationId: 'overrideEligibilityBlock',
        method: 'POST',
        path: `/api/v1/manage/eligibility-blocks/${blockId}/override`,
        principal,
        body: { clear_reason_code: 'MANUAL_STAFF_CLEAR', reason: OVERRIDE_REASON },
      });
    const blockStatus = async () =>
      (
        await world.sql<{ status: string }>(
          'SELECT status FROM risk.eligibility_blocks WHERE id = $1',
          [blockId],
        )
      )[0]?.status;

    test('10. the company, its own staff-member, the technician and a stale sign-in cannot clear it', async () => {
      // the company administrator and the technician hold no override permission
      expect((await override(administrator.principal)).code).toBe('AUTH_FORBIDDEN');
      expect((await override(technicianPerson.principal)).code).toBe('AUTH_FORBIDDEN');
      // staff who act for this company (membership) are refused by the independence rule
      const colleague = await world.member(company.id, 'technician');
      await world.sql(
        "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) SELECT $1, id, 'platform' FROM identity.roles WHERE key = 'platform_admin'",
        [colleague.userId],
      );
      expect((await override(colleague.principal)).code).toBe('OVERRIDE_CONTRACTOR_PERSON_REFUSED');
      // independent staff, signed in sixteen minutes ago: a recent sign-in is required
      expect((await override(sessionAs(staff.principal, 'signed-in-16-minutes-ago'))).code).toBe(
        'AUTH_RECENT_SIGN_IN_REQUIRED',
      );
      expect(await blockStatus()).toBe('ACTIVE');
      expect((await eligibility()).eligible).toBe(false);
    });

    test('11. independent staff clear it; actor, reason, before and after are recorded; eligibility returns', async () => {
      const cleared = await override(staff.principal);
      expect(cleared.status, JSON.stringify(cleared.body)).toBe(200);
      expect(await blockStatus()).toBe('CLEARED');
      const [row] = await world.sql<{
        actor_id: string;
        reason: string;
        before_summary: Record<string, unknown>;
        id: string;
      }>(
        'SELECT id, actor_id, reason, before_summary FROM risk.manual_overrides WHERE block_id = $1',
        [blockId],
      );
      expect(row).toMatchObject({ actor_id: staff.userId, reason: OVERRIDE_REASON });
      expect(row?.before_summary).toMatchObject({
        status: 'ACTIVE',
        reasonCode: 'MANUAL_STAFF_BLOCK',
      });
      const audit = await world.sql<{
        actor_id: string;
        before_summary: unknown;
        after_summary: unknown;
      }>(
        "SELECT actor_id, before_summary, after_summary FROM platform.audit_events WHERE resource_id = $1 AND action = 'risk.manual-override.create'",
        [row?.id ?? ''],
      );
      expect(audit).toHaveLength(1);
      expect(audit[0]?.actor_id).toBe(staff.userId);
      expect(audit[0]?.before_summary).not.toBeNull();
      expect(audit[0]?.after_summary).not.toBeNull();
      expect((await eligibility()).eligible).toBe(true);
    });

    test('12. an unreadable or unknown block state is not clear: not eligible until a person can read it', async () => {
      const control = a().supply.control;
      try {
        for (const answer of ['reject', 'UNKNOWN'] as const) {
          control.block = answer;
          const unknown = await eligibility();
          expect([answer, unknown.eligible]).toEqual([answer, false]);
          expect(unknown.reason_codes).toContain('BLOCK_STATE_UNKNOWN');
          expect(unknown.reason_codes).not.toContain('ELIGIBILITY_BLOCKED');
        }
      } finally {
        control.block = 'real';
      }
      expect((await eligibility()).eligible).toBe(true);
    });

    /**
     * A credential's dates are fixed by a guard trigger (OD-SUP-003-03), so the fixture lifts it for the
     * one statement that stands in for "time passed", in ONE transaction (PostgreSQL DDL is
     * transactional: a crash rolls the trigger back on). Test DDL, no domain write by an operation.
     */
    const setExpiry = (credentialId: string, expression: string): Promise<void> =>
      a().database.transaction(async (tx) => {
        await tx.query('ALTER TABLE supply.credentials DISABLE TRIGGER credentials_guard_update');
        await tx.query(`UPDATE supply.credentials SET expires_at = ${expression} WHERE id = $1`, [
          credentialId,
        ]);
        await tx.query('ALTER TABLE supply.credentials ENABLE TRIGGER credentials_guard_update');
      });
    const statusOf = async (credentialId: string) =>
      (
        await world.sql<{ status: string }>('SELECT status FROM supply.credentials WHERE id = $1', [
          credentialId,
        ])
      )[0]?.status;

    test('13. invariant 3: a credential past its expiry removes eligibility although its status and the account still say so', async () => {
      await setExpiry(licenceId, "now() - interval '1 day'");
      try {
        const stale = await eligibility();
        expect(stale.eligible).toBe(false);
        expect(stale.reason_codes).toContain('CREDENTIAL_NOT_CURRENT');
        expect((await technicianRow())?.status).toBe('ACTIVE');
        expect(await statusOf(licenceId)).toBe('VERIFIED');
      } finally {
        await setExpiry(licenceId, "'2035-01-01T00:00:00Z'");
      }
      expect((await eligibility()).eligible).toBe(true);
    });

    test('13b. the contractor insurance record gates eligibility: an expired insurance record removes it while the licence stays current', async () => {
      await setExpiry(insuranceId, "now() - interval '1 day'");
      try {
        const lost = await eligibility();
        expect(lost.eligible).toBe(false);
        expect(lost.reason_codes).toEqual(['CREDENTIAL_NOT_CURRENT']);
        expect(await statusOf(insuranceId)).toBe('VERIFIED');
        expect(await statusOf(licenceId)).toBe('VERIFIED');
        const [licence] = await world.sql<{ current: boolean }>(
          'SELECT expires_at > now() AS current FROM supply.credentials WHERE id = $1',
          [licenceId],
        );
        expect(licence?.current).toBe(true);
      } finally {
        await setExpiry(insuranceId, "'2035-01-01T00:00:00Z'");
      }
      expect((await eligibility()).eligible).toBe(true);
    });

    test('14. retiring the policy version ends eligibility with nothing else changed', async () => {
      const [row] = await world.sql<{ version: number }>(
        'SELECT version FROM risk.policy_versions WHERE id = $1',
        [policyVersionId],
      );
      await inTx((tx) =>
        risk().retirePolicyVersion(tx, {
          versionId: policyVersionId,
          expectedVersion: row?.version ?? 0,
          reason: REASON,
          actor: approver,
        }),
      );
      const gone = await eligibility();
      expect(gone.eligible).toBe(false);
      expect(gone.reason_codes).toContain('NO_ACTIVE_REQUIREMENTS');
      expect((await technicianRow())?.status).toBe('ACTIVE');
    });
  });
});
