import { randomUUID } from 'node:crypto';

import {
  createDeclaredPolicies,
  technicianComplianceContextSchema,
  technicianCompliancePolicy,
} from '@fixora/domain-trust-risk';
import type { Transaction } from '@fixora/platform-database';
import { runWithContext } from '@fixora/platform-observability';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { type IdentityApi, startIdentityApi } from './test-support/identity-api.js';
import { type Company, FIXTURE_CODE, SupplyWorld } from './test-support/supply-world.js';

/**
 * FIX-SUP-005 acceptance criterion 6 (invariant 4, specification section 15): one end-to-end proof
 * per decision class that the decision is attributable. For each: the signed-in staff member is the
 * audit actor (never a body field), the authorizer was asked for the route's permission key with no
 * organization, the audit row carries the action, the resource, the reason where the command takes
 * one, the state before and after (`from`/`to`, with the version) and the policy name and version
 * where a policy stood behind the decision, the audit row's request and correlation ids are the
 * response's own and the request log line names the operation and the actor, and the event of the
 * same transaction (where the specification names one) carries the same actor and correlation.
 *
 * The step policies (`supply.onboarding.*`) are not declared in this suite's own policy set, so the five gated steps run
 * with the harness gate, which echoes the step's policy name at version 1: the policy version those
 * rows carry is the gate's, and is labelled so. The activation row carries the real, versioned
 * technician compliance policy.
 */

// founder round 34 item 4: a code of each command's approved list
const TECHNICIAN_REJECT_REASON = 'REQUIREMENTS_NOT_MET';
const SUSPEND_REASON = 'CREDENTIAL_EXPIRED';
const CREDENTIAL_REJECT_REASON = 'DOCUMENT_UNREADABLE';
const OVERRIDE_REASON = 'Confirmed with the carrier by telephone';

interface AuditRow extends Record<string, unknown> {
  readonly actor_type: string;
  readonly actor_id: string;
  readonly action: string;
  readonly resource_type: string;
  readonly resource_id: string;
  readonly reason: string | null;
  readonly request_id: string;
  readonly correlation_id: string;
  readonly after_summary: Record<string, unknown>;
}

interface Decided {
  readonly requestId: string;
  readonly correlationId: string;
  readonly audit: AuditRow;
  readonly event:
    | {
        readonly event_type: string;
        readonly actor_type: string;
        readonly actor_id: string;
        readonly payload_json: Record<string, unknown>;
      }
    | undefined;
}

describe('FIX-SUP-005 invariant 4 end to end: every decision class is attributable (acceptance criterion 6)', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let world: SupplyWorld;
  let company: Company;
  const creator = { type: 'user' as const, id: '0b8f2c3e-5d1a-4f6b-9c7d-2e4a6b8c0d1e' };
  const approver = { type: 'user' as const, id: '1c9a3d4f-6e2b-4a7c-8d8e-3f5b7c9d1e2f' };
  let policyNumber: number;

  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      a().database.transaction(work),
    );

  beforeAll(async () => {
    api = await startIdentityApi({
      declared: createDeclaredPolicies([
        {
          definition: technicianCompliancePolicy,
          contextSchema: technicianComplianceContextSchema,
        },
      ]),
    });
    world = new SupplyWorld(a());
    await world.start();
    company = await world.company();
    // the real, versioned requirement set Supply's activation reads
    const risk = a().risk.commands;
    const created = await inTx((tx) =>
      risk.createPolicyVersion(tx, {
        policyName: technicianCompliancePolicy.name,
        scope: {},
        values: { requiredCredentialCodes: [FIXTURE_CODE], requiredSkillIds: [] },
        effectiveFrom: null,
        effectiveTo: null,
        actor: creator,
      }),
    );
    const validated = await inTx((tx) =>
      risk.validatePolicyVersion(tx, {
        versionId: created.policy_version_id,
        expectedVersion: created.version,
        actor: creator,
      }),
    );
    const approved = await inTx((tx) =>
      risk.approvePolicyVersion(tx, {
        versionId: created.policy_version_id,
        expectedVersion: validated.version,
        reason: 'Reviewed at the policy board',
        environment: 'staging',
        approverIsSoleHolder: false,
        actor: approver,
      }),
    );
    await inTx((tx) =>
      risk.activatePolicyVersion(tx, {
        environment: 'development' as const,
        versionId: created.policy_version_id,
        expectedVersion: approved.version,
        reason: 'Reviewed at the policy board',
        actor: approver,
      }),
    );
    const [row] = await world.sql<{ n: string }>(
      'SELECT version_number::text AS n FROM risk.policy_versions WHERE id = $1',
      [created.policy_version_id],
    );
    policyNumber = Number(row?.n);
  });
  afterAll(async () => {
    await api?.close();
  });
  beforeEach(() => {
    world.reset();
    a().supply.control.requirements = 'real';
    a().supply.control.block = 'real';
  });

  /** Calls a staff route as the reviewer and reads back everything that attributes the decision. */
  async function decide(
    operationId: string,
    path: string,
    body: Record<string, unknown>,
    resourceId: string,
    permission: string,
    action: string,
    eventType: string | undefined,
  ): Promise<Decided> {
    const seen = a().authorizer.requests.length;
    const response = await world.post(world.reviewer, operationId, path, body);
    expect([operationId, response.status, response.code ?? null]).toEqual([operationId, 200, null]);
    const meta = response.body.meta as { request_id: string; correlation_id: string };

    // authorization: the route's key was asked for, with no organization, for the signed-in person
    const asked = a().authorizer.requests.slice(seen);
    expect(asked.map((request) => request.permission.key)).toEqual([permission]);
    expect(asked[0]?.organizationId).toBeUndefined();

    const audits = await world.sql<AuditRow>(
      'SELECT actor_type, actor_id, action, resource_type, resource_id, reason, request_id, correlation_id, after_summary FROM platform.audit_events WHERE resource_id = $1 AND request_id = $2',
      [resourceId, meta.request_id],
    );
    expect(audits, `${operationId}: exactly one audit row of this request`).toHaveLength(1);
    const [audit] = audits;
    if (audit === undefined) throw new Error('no audit row');
    expect([audit.actor_type, audit.actor_id]).toEqual(['user', world.reviewer.userId]);
    expect(audit.action).toBe(action);
    // the state before is `after_summary.from`; `before_summary` is null for a Supply decision (F-3)
    const [{ before_summary: beforeSummary } = { before_summary: undefined }] = await world.sql<{
      before_summary: unknown;
    }>(
      'SELECT before_summary FROM platform.audit_events WHERE resource_id = $1 AND request_id = $2',
      [resourceId, meta.request_id],
    );
    expect(beforeSummary).toBeNull();
    expect(audit.correlation_id).toBe(meta.correlation_id);

    // the request log names the operation and the same actor
    const line = a().sink.records.findLast(
      (record) => record.message === 'api request' && record.request_id === meta.request_id,
    );
    expect(line).toMatchObject({
      operation_id: operationId,
      actor_id: world.reviewer.userId,
      status: 200,
      correlation_id: meta.correlation_id,
    });

    const events = await world.sql<NonNullable<Decided['event']> & { correlation_id: string }>(
      'SELECT event_type, actor_type, actor_id, payload_json, correlation_id FROM platform.outbox_events WHERE correlation_id = $1',
      [meta.correlation_id],
    );
    if (eventType === undefined) {
      expect(events, `${operationId}: names no event`).toHaveLength(0);
    } else {
      expect(events, `${operationId}: one event of this transaction`).toHaveLength(1);
      expect(events[0]?.event_type).toBe(`fixora.marketplace_supply.${eventType}`);
      expect([events[0]?.actor_type, events[0]?.actor_id]).toEqual(['user', world.reviewer.userId]);
    }
    return {
      requestId: meta.request_id,
      correlationId: meta.correlation_id,
      audit,
      event: events[0],
    };
  }

  const transition = (decided: Decided) => ({
    from: decided.audit.after_summary.from,
    to: decided.audit.after_summary.to,
    version: decided.audit.after_summary.version,
  });

  test('ConfirmOnboardingStep: the actor, the step policy, before and after; no event', async () => {
    const technician = await world.technicianAt(company, 'IDENTITY_PENDING');
    const decided = await decide(
      'confirmOnboardingStep',
      `/manage/technicians/${technician.id}/steps/identity/confirm`,
      { expected_version: technician.version },
      technician.id,
      'technician.step.confirm',
      'technician.step-confirm',
      undefined,
    );
    expect(transition(decided)).toEqual({
      from: 'IDENTITY_PENDING',
      to: 'DOCUMENTS_PENDING',
      version: technician.version + 1,
    });
    // the harness gate: the policy name of the step, version 1 (the real step policies are OD-W3-10)
    expect(decided.audit.after_summary).toMatchObject({
      policy_name: 'supply.onboarding.identity.staff-attestation',
      policy_version: 1,
    });
  });

  test('ConfirmPaymentReadiness: the actor, the recorded manual confirmation with its reason code and time', async () => {
    const technician = await world.technicianAt(company, 'PAYMENT_PENDING');
    const decided = await decide(
      'confirmPaymentReadiness',
      `/manage/technicians/${technician.id}/payment-readiness/confirm`,
      { expected_version: technician.version, reason_code: 'PAYEE_DETAILS_VERIFIED' },
      technician.id,
      'technician.payment-readiness.confirm',
      'technician.payment-readiness-confirm',
      undefined,
    );
    expect(transition(decided)).toMatchObject({ from: 'PAYMENT_PENDING', to: 'TRAINING_PENDING' });
    expect(decided.audit.after_summary).toMatchObject({
      policy_name: 'supply.onboarding.payment-readiness.manual',
      policy_version: 1,
    });
    const [record] = await world.sql<{
      confirmed_by_user_id: string;
      reason_code: string;
      confirmed_at: Date;
    }>(
      'SELECT confirmed_by_user_id, reason_code, confirmed_at FROM supply.manual_confirmations WHERE technician_id = $1',
      [technician.id],
    );
    expect(record).toMatchObject({
      confirmed_by_user_id: world.reviewer.userId,
      reason_code: 'PAYEE_DETAILS_VERIFIED',
    });
    expect(record?.confirmed_at).toBeInstanceOf(Date);
  });

  test('ApproveTechnician: the actor, before and after, the approval policy, and the event with the same actor', async () => {
    const technician = await world.technicianAt(company, 'REVIEW');
    const decided = await decide(
      'approveTechnician',
      `/manage/technicians/${technician.id}/approve`,
      { expected_version: technician.version },
      technician.id,
      'technician.approve',
      'technician.approve',
      'technician_approved',
    );
    expect(transition(decided)).toEqual({
      from: 'REVIEW',
      to: 'APPROVED',
      version: technician.version + 1,
    });
    expect(decided.audit.after_summary).toMatchObject({
      policy_name: 'supply.onboarding.approval.staff-attestation',
      policy_version: 1,
    });
    expect(decided.event?.payload_json).toMatchObject({
      technician_id: technician.id,
      status: 'APPROVED',
      policy_name: 'supply.onboarding.approval.staff-attestation',
      policy_version: 1,
    });
    const [profile] = await world.sql<{ approved_by_user_id: string }>(
      'SELECT approved_by_user_id FROM supply.service_profiles WHERE technician_id = $1',
      [technician.id],
    );
    expect(profile?.approved_by_user_id).toBe(world.reviewer.userId);
  });

  test('RejectTechnician: the actor, the reason, before and after; no event is named', async () => {
    const technician = await world.technicianAt(company, 'REVIEW');
    const decided = await decide(
      'rejectTechnician',
      `/manage/technicians/${technician.id}/reject`,
      { expected_version: technician.version, reason_code: TECHNICIAN_REJECT_REASON },
      technician.id,
      'technician.reject',
      'technician.reject',
      undefined,
    );
    expect(decided.audit.reason).toBe(TECHNICIAN_REJECT_REASON);
    expect(transition(decided)).toMatchObject({ from: 'REVIEW', to: 'REJECTED' });
  });

  test('ActivateTechnician: the actor, before and after, and the real policy name and version of the requirement set', async () => {
    const technician = await world.technicianAt(company, 'APPROVED');
    await world.verifiedCredential(company, technician.id, FIXTURE_CODE);
    await world.zone(company);
    const decided = await decide(
      'activateTechnician',
      `/manage/technicians/${technician.id}/activate`,
      { expected_version: technician.version },
      technician.id,
      'technician.activate',
      'technician.activate',
      'technician_activated',
    );
    expect(transition(decided)).toMatchObject({ from: 'APPROVED', to: 'ACTIVE' });
    expect(decided.audit.after_summary).toMatchObject({
      policy_name: technicianCompliancePolicy.name,
      policy_version: policyNumber,
    });
    expect(decided.event?.payload_json).toMatchObject({
      technician_id: technician.id,
      policy_name: technicianCompliancePolicy.name,
      policy_version: policyNumber,
    });
  });

  test('SuspendTechnician: the actor, the reason, before and after, and the event', async () => {
    const technician = await world.technicianAt(company, 'APPROVED');
    const decided = await decide(
      'suspendTechnician',
      `/manage/technicians/${technician.id}/suspend`,
      { expected_version: technician.version, reason_code: SUSPEND_REASON },
      technician.id,
      'technician.suspend',
      'technician.suspend',
      'technician_suspended',
    );
    expect(decided.audit.reason).toBe(SUSPEND_REASON);
    expect(transition(decided)).toMatchObject({ from: 'APPROVED', to: 'SUSPENDED' });
    expect(decided.event?.payload_json).toMatchObject({ technician_id: technician.id });
  });

  test('VerifyCredential: the actor, before and after, decided_by on the row, and the event', async () => {
    const credential = await world.verifyingCredential(company, null);
    const decided = await decide(
      'verifyCredential',
      `/manage/credentials/${credential.id}/verify`,
      { expected_version: credential.version },
      credential.id,
      'credential.verify',
      'credential.verify',
      'credential_verified',
    );
    expect(transition(decided)).toMatchObject({ from: 'VERIFYING', to: 'VERIFIED' });
    const [row] = await world.sql<{ decided_by_user_id: string; decided_at: Date }>(
      'SELECT decided_by_user_id, decided_at FROM supply.credentials WHERE id = $1',
      [credential.id],
    );
    expect(row?.decided_by_user_id).toBe(world.reviewer.userId);
    expect(row?.decided_at).toBeInstanceOf(Date);
  });

  test('RejectCredential: the actor, the reason, before and after, and the event', async () => {
    const credential = await world.verifyingCredential(company, null);
    const decided = await decide(
      'rejectCredential',
      `/manage/credentials/${credential.id}/reject`,
      { expected_version: credential.version, reason_code: CREDENTIAL_REJECT_REASON },
      credential.id,
      'credential.reject',
      'credential.reject',
      'credential_rejected',
    );
    expect(decided.audit.reason).toBe(CREDENTIAL_REJECT_REASON);
    expect(transition(decided)).toMatchObject({ from: 'VERIFYING', to: 'REJECTED' });
    const [row] = await world.sql<{ decided_by_user_id: string; decision_reason_code: string }>(
      'SELECT decided_by_user_id, decision_reason_code FROM supply.credentials WHERE id = $1',
      [credential.id],
    );
    expect(row).toEqual({
      decided_by_user_id: world.reviewer.userId,
      decision_reason_code: CREDENTIAL_REJECT_REASON,
    });
  });

  test('RecordBackgroundCheck: the actor and the provider outcome read from the port, never the caller', async () => {
    const technician = await world.invite(company);
    a().supply.control.backgroundChecks['fixture-provider/ref-1'] = {
      outcomeCode: 'FIXTURE_CLEAR',
      occurredAt: new Date(),
    };
    const seen = a().authorizer.requests.length;
    const response = await world.post(
      world.reviewer,
      'recordBackgroundCheck',
      `/manage/technicians/${technician.id}/background-checks`,
      // the caller tries to supply the outcome: the contract takes no such field
      { provider_key: 'fixture-provider', provider_reference: 'ref-1' },
    );
    expect(response.status).toBe(201);
    expect(
      a()
        .authorizer.requests.slice(seen)
        .map((request) => request.permission.key),
    ).toEqual(['background-check.record']);
    const meta = response.body.meta as { request_id: string };
    const [audit] = await world.sql<AuditRow>(
      'SELECT actor_type, actor_id, action, resource_type, resource_id, reason, request_id, correlation_id, after_summary FROM platform.audit_events WHERE resource_id = $1 AND request_id = $2',
      [technician.id, meta.request_id],
    );
    expect([audit?.actor_type, audit?.actor_id, audit?.action]).toEqual([
      'user',
      world.reviewer.userId,
      'background-check.record',
    ]);
    expect(audit?.after_summary).toMatchObject({
      provider_key: 'fixture-provider',
      outcome_code: 'FIXTURE_CLEAR',
    });
    const refused = await world.post(
      world.reviewer,
      'recordBackgroundCheck',
      `/manage/technicians/${technician.id}/background-checks`,
      {
        provider_key: 'fixture-provider',
        provider_reference: 'ref-2',
        outcome_code: 'FIXTURE_CLEAR',
      },
    );
    expect(refused.status).toBeGreaterThanOrEqual(400);
  });

  test('the RISK-012 override, Supply-relevant: a person of the company is refused and the technician stays blocked; an independent staff member overrides, with before and after, and Supply reads the technician as eligible', async () => {
    // an active, eligible technician under the real policy
    const technician = await world.technicianAt(company, 'APPROVED');
    await world.verifiedCredential(company, technician.id, FIXTURE_CODE);
    await world.zone(company);
    const activated = await world.post(
      world.reviewer,
      'activateTechnician',
      `/manage/technicians/${technician.id}/activate`,
      { expected_version: technician.version },
    );
    expect(activated.status).toBe(200);
    const eligibility = async () =>
      (
        await world.get(
          company.admin,
          'getTechnicianEligibility',
          `/technicians/${technician.id}/eligibility`,
        )
      ).data;
    expect((await eligibility()).eligible).toBe(true);

    const made = await inTx((tx) =>
      a().risk.commands.createEligibilityBlock(tx, {
        subject: { type: 'technician', id: technician.id },
        reasonCode: 'MANUAL_STAFF_BLOCK',
        // FIX-RISK-014 D-3: a person's block records a reason
        reason: 'Blocked by staff for this test',
        operationId: randomUUID(),
        actor: { type: 'user', id: world.reviewer.userId },
      }),
    );
    expect((await eligibility()).reason_codes).toEqual(['ELIGIBILITY_BLOCKED']);
    const override = (who: { principal: { token: string; subject: string } }) =>
      a().call({
        operationId: 'overrideEligibilityBlock',
        method: 'POST',
        path: `/api/v1/manage/eligibility-blocks/${made.block.id}/override`,
        principal: who.principal,
        body: { clear_reason_code: 'MANUAL_STAFF_CLEAR', reason: OVERRIDE_REASON },
      });

    // the company's administrator, the company's own administrator who also holds staff, and a staff
    // member who is only a Supply technician of the company are all refused; Supply still reads blocked
    expect((await override(company.admin)).code).toBe('AUTH_FORBIDDEN');
    const insider = company.admin;
    await world.sql(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) SELECT $1, id, 'platform' FROM identity.roles WHERE key = 'platform_admin'",
      [insider.userId],
    );
    expect((await override(insider)).code).toBe('OVERRIDE_CONTRACTOR_PERSON_REFUSED');
    const colleague = await world.staffUser();
    await world.sql(
      "INSERT INTO supply.technicians (contractor_id, user_id, status) VALUES ($1, $2, 'ACTIVE')",
      [company.id, colleague.userId],
    );
    expect((await override(colleague)).code).toBe('OVERRIDE_CONTRACTOR_PERSON_REFUSED');
    expect((await eligibility()).reason_codes).toEqual(['ELIGIBILITY_BLOCKED']);

    // the independent reviewer overrides: before and after, the reason, the authority; Supply follows
    const done = await override(world.reviewer);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    const [recorded] = await world.sql<{
      id: string;
      actor_id: string;
      reason: string;
      before_summary: Record<string, unknown>;
    }>(
      'SELECT id, actor_id, reason, before_summary FROM risk.manual_overrides WHERE block_id = $1',
      [made.block.id],
    );
    expect(recorded).toMatchObject({ actor_id: world.reviewer.userId, reason: OVERRIDE_REASON });
    expect(recorded?.before_summary).toMatchObject({ status: 'ACTIVE' });
    const [audit] = await world.sql<{
      actor_id: string;
      reason: string;
      before_summary: Record<string, unknown>;
      after_summary: Record<string, unknown>;
    }>(
      "SELECT actor_id, reason, before_summary, after_summary FROM platform.audit_events WHERE resource_id = $1 AND action = 'risk.manual-override.create'",
      [recorded?.id ?? ''],
    );
    expect(audit).toMatchObject({ actor_id: world.reviewer.userId, reason: OVERRIDE_REASON });
    expect(audit?.before_summary).toMatchObject({ status: 'ACTIVE' });
    expect(audit?.after_summary).toMatchObject({
      status: 'CLEARED',
      authority: { permissionKey: 'risk.manual-override.create' },
    });
    expect((await eligibility()).eligible).toBe(true);
  });
});
