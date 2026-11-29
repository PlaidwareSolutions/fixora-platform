import { randomUUID } from 'node:crypto';

import {
  createDeclaredPolicies,
  technicianComplianceContextSchema,
  technicianCompliancePolicy,
} from '@fixora/domain-trust-risk';
import type { Transaction } from '@fixora/platform-database';
import { runWithContext } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { SUPPLY_POLICY_DEFINITIONS } from './supply-policy-definitions.js';
import { type IdentityApi, startIdentityApi } from './test-support/identity-api.js';
import { type Company, SupplyWorld, prepareDecision } from './test-support/supply-world.js';

/**
 * FIX-VS-003 Part 2b, the onboarding step policies (OD-W3-10): the production step-gate adapter over
 * the real Trust & Risk machinery, with the five `supply.onboarding.*` policies declared as the
 * deployables declare them. A step is satisfied by an independent staff member's confirmation only
 * while the active version of that step's policy accepts a staff attestation; the versions here are
 * authored, validated, approved by a second person and activated through Trust & Risk's own
 * commands. Declaring a policy opens nothing: with no active version every gate stays undetermined.
 */

const REASON = 'Reviewed at the policy board';
const creator = { type: 'user' as const, id: '0b8f2c3e-5d1a-4f6b-9c7d-2e4a6b8c0d1e' };
const approver = { type: 'user' as const, id: '1c9a3d4f-6e2b-4a7c-8d8e-3f5b7c9d1e2f' };

describe('FIX-VS-003 the onboarding step policies behind the real step gate (OD-W3-10)', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let world: SupplyWorld;
  let company: Company;

  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      a().database.transaction(work),
    );
  const risk = () => a().risk.commands;

  /** One version of a step policy through the whole approval flow, by two different people. */
  async function activate(
    policyName: string,
    staffAttestationAccepted: boolean,
  ): Promise<{ id: string; version: number }> {
    const created = await inTx((tx) =>
      risk().createPolicyVersion(tx, {
        policyName,
        scope: {},
        values: { staffAttestationAccepted },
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
    const approved = await inTx((tx) =>
      risk().approvePolicyVersion(tx, {
        versionId: created.policy_version_id,
        expectedVersion: validated.version,
        reason: REASON,
        environment: 'staging',
        approverIsSoleHolder: false,
        actor: approver,
      }),
    );
    const active = await inTx((tx) =>
      risk().activatePolicyVersion(tx, {
        environment: 'development' as const,
        versionId: approved.policy_version_id,
        expectedVersion: approved.version,
        reason: REASON,
        actor: approver,
      }),
    );
    expect(active.state).toBe('ACTIVE');
    return { id: active.policy_version_id, version: active.version };
  }

  beforeAll(async () => {
    api = await startIdentityApi({
      declared: createDeclaredPolicies([
        {
          definition: technicianCompliancePolicy,
          contextSchema: technicianComplianceContextSchema,
        },
        ...SUPPLY_POLICY_DEFINITIONS,
      ]),
    });
    world = new SupplyWorld(a());
    await world.start();
    company = await world.company();
    a().supply.control.gate = 'real';
  });
  afterAll(async () => {
    await api?.close();
  });

  test('declared with no active version: the step is still undetermined (fail closed)', async () => {
    const prepared = await prepareDecision(world, company, 'confirmOnboardingStep');
    const response = await world.post(
      world.reviewer,
      'confirmOnboardingStep',
      prepared.path,
      prepared.body,
    );
    expect([response.status, response.code]).toEqual([422, 'SUPPLY_STEP_GATE_UNDETERMINED']);
  });

  test('an active version that does not accept a staff attestation refuses the step', async () => {
    await activate('supply.onboarding.identity.staff-attestation', false);
    const prepared = await prepareDecision(world, company, 'confirmOnboardingStep');
    const response = await world.post(
      world.reviewer,
      'confirmOnboardingStep',
      prepared.path,
      prepared.body,
    );
    expect([response.status, response.code]).toEqual([422, 'SUPPLY_STEP_GATE_NOT_SATISFIED']);
  });

  test('an active version that accepts it lets independent staff confirm that step, and only that step', async () => {
    await activate('supply.onboarding.identity.staff-attestation', true);
    const prepared = await prepareDecision(world, company, 'confirmOnboardingStep');
    const confirmed = await world.post(
      world.reviewer,
      'confirmOnboardingStep',
      prepared.path,
      prepared.body,
    );
    expect([confirmed.status, confirmed.code ?? null]).toEqual([200, null]);
    expect(confirmed.data.status).not.toBe('IDENTITY_PENDING');
    // the next step has its own policy, which has no active version
    const next = await world.post(
      world.reviewer,
      'confirmOnboardingStep',
      `/manage/technicians/${prepared.technicianId}/steps/documents/confirm`,
      { expected_version: confirmed.data.version },
    );
    expect([next.status, next.code]).toEqual([422, 'SUPPLY_STEP_GATE_UNDETERMINED']);
  });

  test('retiring the version closes the step again', async () => {
    const active = await activate('supply.onboarding.documents.staff-attestation', true);
    a().supply.control.gate = 'allow';
    const prepared = await prepareDecision(world, company, 'confirmOnboardingStep');
    const atDocuments = await world.post(
      world.reviewer,
      'confirmOnboardingStep',
      prepared.path,
      prepared.body,
    );
    a().supply.control.gate = 'real';
    expect(atDocuments.status).toBe(200);
    await inTx((tx) =>
      risk().retirePolicyVersion(tx, {
        versionId: active.id,
        expectedVersion: active.version,
        reason: REASON,
        actor: approver,
      }),
    );
    const refused = await world.post(
      world.reviewer,
      'confirmOnboardingStep',
      `/manage/technicians/${prepared.technicianId}/steps/documents/confirm`,
      { expected_version: atDocuments.data.version },
    );
    expect([refused.status, refused.code]).toEqual([422, 'SUPPLY_STEP_GATE_UNDETERMINED']);
  });

  test('the approval gate follows the same rule', async () => {
    // the harness walks the earlier steps on its fixture gate; the decision under test is real
    a().supply.control.gate = 'allow';
    const prepared = await prepareDecision(world, company, 'approveTechnician');
    a().supply.control.gate = 'real';
    const refused = await world.post(
      world.reviewer,
      'approveTechnician',
      prepared.path,
      prepared.body,
    );
    expect([refused.status, refused.code]).toEqual([422, 'SUPPLY_STEP_GATE_UNDETERMINED']);
    await activate('supply.onboarding.approval.staff-attestation', true);
    const approved = await world.post(
      world.reviewer,
      'approveTechnician',
      prepared.path,
      prepared.body,
    );
    expect([approved.status, approved.code ?? null]).toEqual([200, null]);
  });
});
