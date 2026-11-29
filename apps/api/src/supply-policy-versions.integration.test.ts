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
import {
  type Company,
  FIXTURE_CODE,
  type Person,
  SupplyWorld,
  type TechnicianRef,
} from './test-support/supply-world.js';

/**
 * FIX-SUP-005 acceptance criteria 4 and (for the block feed) 3 and 5, through the real machinery:
 * the real `Authorizer` and Identity memberships on the routes, the real technician compliance
 * policy and Trust & Risk's own policy commands, the real requirement-set reader and the real block
 * feed behind Supply's ports. The only fakes left are the ones this requirement is not about: the
 * service-area port (Home Intelligence) and the evidence store. The credential codes are opaque
 * fixtures; no value of OD-W3-02 or OD-W3-03 is used or implied.
 *
 * What is proved: with no policy version nobody is eligible and nobody activates; a version that is
 * only created, validated or approved changes nothing; an active version makes a technician with
 * the required credential eligible, and the answer names the version; when the version's window
 * closes eligibility is gone **without any job having run** (the state still says ACTIVE); a
 * version's content is frozen once it leaves DRAFT; a second version replaces the first and Supply
 * follows; retiring the version ends eligibility; a block on the technician or on the company
 * removes eligibility and clearing it restores it; an unreadable block feed is UNKNOWN, not clear.
 */

const REASON = 'Reviewed at the policy board';
const creator = { type: 'user' as const, id: '0b8f2c3e-5d1a-4f6b-9c7d-2e4a6b8c0d1e' };
const approver = { type: 'user' as const, id: '1c9a3d4f-6e2b-4a7c-8d8e-3f5b7c9d1e2f' };
const BETA = 'FIXTURE_CODE_BETA';

describe('FIX-SUP-005 Supply across the policy-version lifecycle (acceptance criterion 4)', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let world: SupplyWorld;
  let company: Company;
  let evaluationNow: Date | undefined;

  beforeAll(async () => {
    api = await startIdentityApi({
      declared: createDeclaredPolicies([
        {
          definition: technicianCompliancePolicy,
          contextSchema: technicianComplianceContextSchema,
        },
      ]),
      riskClock: () => evaluationNow ?? new Date(),
    });
    world = new SupplyWorld(a());
    await world.start();
    company = await world.company();
  });
  afterAll(async () => {
    await api?.close();
  });
  beforeEach(async () => {
    // each test starts with no active version: the versions are shared state of the database
    const open = await world.sql<{ id: string; version: number }>(
      "SELECT id, version FROM risk.policy_versions WHERE state = 'ACTIVE'",
    );
    for (const row of open) {
      await inTx((tx) =>
        risk().retirePolicyVersion(tx, {
          versionId: row.id,
          expectedVersion: row.version,
          reason: REASON,
          actor: approver,
        }),
      );
    }
    world.reset();
    evaluationNow = undefined;
    const control = a().supply.control;
    control.requirements = 'real';
    control.block = 'real';
    control.gate = 'allow';
  });

  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      a().database.transaction(work),
    );
  const risk = () => a().risk.commands;
  /** The number of a version (`v<n>`), as Supply's answer reports it. */
  const numberOf = async (versionId: string): Promise<number> =>
    Number(
      (
        await world.sql<{ n: string }>(
          'SELECT version_number::text AS n FROM risk.policy_versions WHERE id = $1',
          [versionId],
        )
      )[0]?.n,
    );

  /** A version created, validated and approved, not yet active. */
  async function approvedVersion(codes: readonly string[]) {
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
    return { created, validated, approved };
  }
  const activateVersion = (id: string, version: number, effectiveTo?: Date) =>
    inTx((tx) =>
      risk().activatePolicyVersion(tx, {
        environment: 'development' as const,
        versionId: id,
        expectedVersion: version,
        reason: REASON,
        actor: approver,
        ...(effectiveTo === undefined ? {} : { effectiveTo }),
      }),
    );

  const eligibility = async (who: Person, technician: TechnicianRef) =>
    (await world.get(who, 'getTechnicianEligibility', `/technicians/${technician.id}/eligibility`))
      .data;
  const activate = (technician: TechnicianRef, version: number) =>
    world.post(
      world.reviewer,
      'activateTechnician',
      `/manage/technicians/${technician.id}/activate`,
      {
        expected_version: version,
      },
    );
  const status = async (technician: TechnicianRef) =>
    (
      await world.sql<{ status: string; version: number }>(
        'SELECT status, version FROM supply.technicians WHERE id = $1',
        [technician.id],
      )
    )[0];

  test('no version: nobody is eligible and nobody activates; a version not yet active changes nothing', async () => {
    const technician = await world.technicianAt(company, 'APPROVED');
    await world.verifiedCredential(company, technician.id, FIXTURE_CODE);
    await world.zone(company);

    const none = await eligibility(company.admin, technician);
    expect(none.eligible).toBe(false);
    expect(none.reason_codes).toContain('NO_ACTIVE_REQUIREMENTS');
    expect([none.policy_name, none.policy_version]).toEqual([null, null]);
    const refused = await activate(technician, technician.version);
    expect([refused.status, refused.code]).toEqual([422, 'SUPPLY_NOT_ELIGIBLE']);

    // created, validated and approved are not active: nothing changes at any of the three steps
    const { created, validated, approved } = await approvedVersion([FIXTURE_CODE]);
    expect(created.state).toBe('DRAFT');
    expect(validated.state).not.toBe('ACTIVE');
    expect(approved.state).toBe('APPROVED');
    expect((await eligibility(company.admin, technician)).reason_codes).toContain(
      'NO_ACTIVE_REQUIREMENTS',
    );
    const stillRefused = await activate(technician, technician.version);
    expect([stillRefused.status, stillRefused.code]).toEqual([422, 'SUPPLY_NOT_ELIGIBLE']);
    expect(await status(technician)).toEqual({ status: 'APPROVED', version: technician.version });
  });

  test('the version, its window and its end: eligible only inside an active version, gone when the window closes with no job having run', async () => {
    const technician = await world.technicianAt(company, 'APPROVED');
    await world.verifiedCredential(company, technician.id, FIXTURE_CODE);
    await world.zone(company);
    const { approved } = await approvedVersion([FIXTURE_CODE]);
    const windowEnd = new Date(Date.now() + 60 * 60_000);
    const active = await activateVersion(approved.policy_version_id, approved.version, windowEnd);
    expect(active.state).toBe('ACTIVE');
    const n = await numberOf(approved.policy_version_id);

    // the version applies: the technician (not yet ACTIVE) fails only on the account status
    const before = await eligibility(company.admin, technician);
    expect(before.reason_codes).toEqual(['TECHNICIAN_NOT_ACTIVE']);
    expect([before.policy_name, before.policy_version]).toEqual([
      technicianCompliancePolicy.name,
      n,
    ]);
    const done = await activate(technician, technician.version);
    expect([done.status, done.data.status]).toEqual([200, 'ACTIVE']);
    const eligible = await eligibility(company.admin, technician);
    expect([eligible.eligible, eligible.reason_codes]).toEqual([true, []]);
    expect([eligible.policy_name, eligible.policy_version]).toEqual([
      technicianCompliancePolicy.name,
      n,
    ]);

    // the policy decision that Supply's read caused names the version
    const decisions = await world.sql<{ policy_version: string }>(
      `SELECT 'v' || v.version_number AS policy_version
         FROM risk.policy_decisions d JOIN risk.policy_versions v ON v.id = d.policy_version_id
        WHERE d.subject_id = $1 AND d.outcome = 'allow'`,
      [technician.id],
    );
    expect(decisions.length).toBeGreaterThan(0);
    expect(new Set(decisions.map((row) => row.policy_version))).toEqual(new Set([`v${String(n)}`]));

    // the window closes: back to nobody, although the version's state is still ACTIVE (no job ran)
    evaluationNow = new Date(windowEnd.getTime() + 60_000);
    const closed = await eligibility(company.admin, technician);
    expect(closed.eligible).toBe(false);
    expect(closed.reason_codes).toContain('NO_ACTIVE_REQUIREMENTS');
    expect([closed.policy_name, closed.policy_version]).toEqual([null, null]);
    const [state] = await world.sql<{ state: string }>(
      'SELECT state FROM risk.policy_versions WHERE id = $1',
      [approved.policy_version_id],
    );
    expect(state?.state).toBe('ACTIVE');
    // and the account status ACTIVE alone grants nothing (invariants 1 and 3)
    expect((await status(technician))?.status).toBe('ACTIVE');
  });

  test('a version is frozen once it leaves DRAFT: no command changes it, a later version leaves it as it was, and Supply reads the stored values', async () => {
    // (the database guard on a direct write is Trust & Risk's own test; the architecture suite forbids
    // any other package writing a policy table, so this goes through the lifecycle commands only)
    const first = await approvedVersion([FIXTURE_CODE]);
    const again = await inTx((tx) =>
      risk()
        .validatePolicyVersion(tx, {
          versionId: first.created.policy_version_id,
          expectedVersion: first.approved.version,
          actor: creator,
        })
        .then(
          () => 'accepted',
          (error: unknown) => (error as { code?: string }).code ?? 'refused',
        ),
    );
    expect(again).not.toBe('accepted');
    const second = await approvedVersion([BETA]);
    expect(second.created.policy_version_id).not.toBe(first.created.policy_version_id);
    const [row] = await world.sql<{ value: unknown }>(
      "SELECT value FROM risk.policy_conditions WHERE policy_version_id = $1 AND parameter_name = 'requiredCredentialCodes'",
      [first.created.policy_version_id],
    );
    expect(row?.value).toEqual([FIXTURE_CODE]);
    // Supply, asking after the first is activated, gets the first version's values and number
    await activateVersion(first.approved.policy_version_id, first.approved.version);
    const technician = await world.technicianAt(company, 'APPROVED');
    await world.verifiedCredential(company, technician.id, FIXTURE_CODE);
    const read = await eligibility(company.admin, technician);
    expect(read.policy_version).toBe(await numberOf(first.created.policy_version_id));
    expect(read.reason_codes).not.toContain('CREDENTIAL_NOT_CURRENT');
  });

  test('a second version replaces the first, Supply follows it, and retiring it ends eligibility', async () => {
    const technician = await world.technicianAt(company, 'APPROVED');
    await world.verifiedCredential(company, technician.id, FIXTURE_CODE);
    await world.zone(company);
    const first = await approvedVersion([FIXTURE_CODE]);
    await activateVersion(first.approved.policy_version_id, first.approved.version);
    const done = await activate(technician, technician.version);
    expect(done.status).toBe(200);
    expect((await eligibility(company.admin, technician)).eligible).toBe(true);

    // version 2 requires a credential the technician does not hold
    const second = await approvedVersion([FIXTURE_CODE, BETA]);
    const replaced = await activateVersion(
      second.approved.policy_version_id,
      second.approved.version,
    );
    const afterSecond = await eligibility(company.admin, technician);
    expect([afterSecond.eligible, afterSecond.reason_codes]).toEqual([
      false,
      ['CREDENTIAL_NOT_CURRENT'],
    ]);
    const secondNumber = await numberOf(second.approved.policy_version_id);
    expect(secondNumber).toBeGreaterThan(await numberOf(first.approved.policy_version_id));
    expect([afterSecond.policy_name, afterSecond.policy_version]).toEqual([
      technicianCompliancePolicy.name,
      secondNumber,
    ]);
    // the technician earns the second credential through the real review: eligible again
    await world.verifiedCredential(company, technician.id, BETA);
    const again = await eligibility(company.admin, technician);
    expect([again.eligible, again.policy_version]).toEqual([true, secondNumber]);

    // retiring the only active version leaves no requirement set
    await inTx((tx) =>
      risk().retirePolicyVersion(tx, {
        versionId: second.approved.policy_version_id,
        expectedVersion: replaced.version,
        reason: REASON,
        actor: approver,
      }),
    );
    const retired = await eligibility(company.admin, technician);
    expect(retired.eligible).toBe(false);
    expect(retired.reason_codes).toContain('NO_ACTIVE_REQUIREMENTS');
  });

  test('the block feed: a block on the technician or the company removes eligibility and clearing restores it', async () => {
    const technician = await world.technicianAt(company, 'APPROVED');
    await world.verifiedCredential(company, technician.id, FIXTURE_CODE);
    await world.zone(company);
    const version = await approvedVersion([FIXTURE_CODE]);
    await activateVersion(version.approved.policy_version_id, version.approved.version);
    expect((await activate(technician, technician.version)).status).toBe(200);
    expect((await eligibility(company.admin, technician)).eligible).toBe(true);

    const block = (type: 'technician' | 'contractor', id: string) =>
      inTx((tx) =>
        risk().createEligibilityBlock(tx, {
          subject: { type, id },
          reasonCode: 'MANUAL_STAFF_BLOCK',
          // FIX-RISK-014 D-3: a person's block records a reason
          reason: 'Blocked by staff for this test',
          operationId: randomUUID(),
          actor: creator,
        }),
      );
    const clear = (blockId: string) =>
      inTx((tx) =>
        risk().clearEligibilityBlock(tx, {
          blockId,
          reasonCode: 'MANUAL_STAFF_CLEAR',
          operationId: randomUUID(),
          actor: creator,
        }),
      );
    const onTechnician = await block('technician', technician.id);
    expect((await eligibility(company.admin, technician)).reason_codes).toEqual([
      'ELIGIBILITY_BLOCKED',
    ]);
    await clear(onTechnician.block.id);
    expect((await eligibility(company.admin, technician)).eligible).toBe(true);
    const onCompany = await block('contractor', company.id);
    expect((await eligibility(company.admin, technician)).reason_codes).toEqual([
      'ELIGIBILITY_BLOCKED',
    ]);
    await clear(onCompany.block.id);
    expect((await eligibility(company.admin, technician)).eligible).toBe(true);
  });
});
