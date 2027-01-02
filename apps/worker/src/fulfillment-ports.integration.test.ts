import { randomUUID } from 'node:crypto';

import {
  createDeclaredPolicies,
  technicianComplianceContextSchema,
  technicianCompliancePolicy,
} from '@fixora/domain-trust-risk';
import { createTrustRiskApplication } from '@fixora/domain-trust-risk/application';
import { SecretValue } from '@fixora/platform-config';
import { type Database, type Transaction, createDatabase } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { findRepositoryRoot, loadEventContracts, systemActorId } from '@fixora/platform-events';
import {
  NOOP_TELEMETRY,
  createLogger,
  createMemorySink,
  runWithContext,
} from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { FULFILLMENT_POLICY_DEFINITIONS } from './fulfillment-policy-definitions.js';
import { composeFulfillmentPorts } from './fulfillment-composition.js';

/**
 * FIX-FUL-009 decision D-1 and the ADR-0011 P1 rule ("every port contract test runs with a decision pool
 * of one connection"; the FIX-RISK-010 M-1 and FIX-RISK-013 D-10 pattern of `supply-blocks` and
 * `supply-requirements`): the worker's composition of the three Fulfillment ports, `composeFulfillmentPorts`
 * (the module the bootstrap composes), answers over a REAL PostgreSQL on a decision pool of ONE connection
 * while the caller holds a transaction of the main pool, as a matching job does. The candidate pool is
 * Fulfillment's one assembly over the real Supply rows, Trust & Risk's real requirement set and block
 * state, and Home Intelligence's real geography; the policy port is Trust & Risk's real facade with the
 * Fulfillment allowlist. Every unknown fails closed; a pool built on the caller's own saturated pool
 * rejects within its acquire bound, never answers eligible. The codes and ZIPs are fixtures.
 */
const IDENTITY = {
  service_name: 'fixora-worker',
  service_version: 'test',
  environment: 'development' as const,
};
const FIXTURE_CODE = 'FIXTURE_CODE_ALPHA';
const ZIP = '77406';
const DAY = 86_400_000;
const SCOPE = { geography: { country: 'US', state: 'US-TX' } };
const creator = { type: 'user' as const, id: '0b8f2c3e-5d1a-4f6b-9c7d-2e4a6b8c0d1e' };
const approver = { type: 'user' as const, id: '1c9a3d4f-6e2b-4a7c-8d8e-3f5b7c9d1e2f' };
const MATCHING_JOB = () => ({
  type: 'system' as const,
  id: systemActorId('fulfillment.matching-job'),
});

function databaseUrl(): string {
  const value = process.env.DATABASE_URL;
  if (value === undefined || value === '') throw new Error('DATABASE_URL must be set');
  return value;
}

describe('FIX-FUL-009 the worker Fulfillment ports on a decision pool of one connection', () => {
  const logger = createLogger({ identity: IDENTITY, sink: createMemorySink(), level: 'debug' });
  const open = (pool?: { max: number; acquireTimeoutMs: number }) =>
    createDatabase({
      lockWaitMs: 'none',
      config: { DATABASE_URL: new SecretValue(databaseUrl()) },
      logger,
      ...(pool === undefined ? {} : { pool }),
    });
  const declared = createDeclaredPolicies([
    { definition: technicianCompliancePolicy, contextSchema: technicianComplianceContextSchema },
    ...FULFILLMENT_POLICY_DEFINITIONS,
  ]);
  let main: Database | undefined;
  let decision: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const m = (): Database => {
    if (main === undefined) throw new Error('not initialised');
    return main;
  };
  const d = (): Database => {
    if (decision === undefined) throw new Error('not initialised');
    return decision;
  };
  const unit = <T>(work: () => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, work);
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    unit(() => m().transaction(work));
  /** As a matching job asks: while it holds a transaction of the main pool. */
  const held = <T>(work: () => Promise<T>): Promise<T> =>
    unit(() =>
      m().transaction(async (tx) => {
        await tx.query('SELECT 1');
        return work();
      }),
    );
  const sql = async (text: string, params: unknown[] = []) =>
    (await m().transaction((tx) => tx.query<Record<string, unknown>>(text, params as never[])))
      .rows;
  const portsOn = (database: Database) =>
    composeFulfillmentPorts({
      decisionDatabase: database,
      declared,
      logger,
      telemetry: NOOP_TELEMETRY,
      serviceVersion: 'test',
    });

  let trustRisk: ReturnType<typeof createTrustRiskApplication> | undefined;
  const risk = () => {
    if (trustRisk === undefined) throw new Error('not initialised');
    return trustRisk.commands;
  };
  async function activate(policyName: string, values: Record<string, unknown>): Promise<void> {
    const created = await inTx((tx) =>
      risk().createPolicyVersion(tx, {
        policyName,
        scope: {},
        values,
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
        reason: 'fixture version for the FIX-FUL-009 port contract',
        environment: 'staging',
        approverIsSoleHolder: false,
        actor: approver,
      }),
    );
    await inTx((tx) =>
      risk().activatePolicyVersion(tx, {
        environment: 'development' as const,
        versionId: approved.policy_version_id,
        expectedVersion: approved.version,
        reason: 'fixture version for the FIX-FUL-009 port contract',
        actor: approver,
      }),
    );
  }

  const world = {
    tradeId: '',
    skillId: '',
    contractorId: '',
    technicianId: '',
    userId: randomUUID(),
  };
  const request = () => ({
    serviceRequestId: randomUUID(),
    tradeCode: 'PLUMBING',
    serviceRegionId: null,
    postalCode: ZIP,
    requesterUserId: randomUUID(),
    propertyId: randomUUID(),
  });

  beforeAll(async () => {
    main = open();
    decision = open({ max: 1, acquireTimeoutMs: 1000 });
    admin = createDatabaseTestAdmin(main, {
      applyBundledMigrations: true,
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
    const repositoryRoot = findRepositoryRoot(process.cwd());
    if (repositoryRoot === undefined) throw new Error('no repository root');
    trustRisk = createTrustRiskApplication({
      database: m(),
      declared,
      logger,
      telemetry: NOOP_TELEMETRY,
      outbox: createOutbox({ contracts: loadEventContracts({ repositoryRoot }) }),
    });
    // Supply's rows, as the onboarding path and FIX-SUP-006's staff commands leave them (fixtures)
    world.tradeId = String(
      (await sql("INSERT INTO supply.trades (trade_code) VALUES ('PLUMBING') RETURNING id"))[0]?.id,
    );
    world.skillId = String(
      (
        await sql(
          "INSERT INTO supply.skills (trade_id, skill_code) VALUES ($1, 'PLUMBING_SERVICE') RETURNING id",
          [world.tradeId],
        )
      )[0]?.id,
    );
    world.contractorId = String(
      (
        await sql(
          "INSERT INTO supply.contractors (legal_name) VALUES ('Fixture Plumbing Co') RETURNING id",
        )
      )[0]?.id,
    );
    world.technicianId = String(
      (
        await sql(
          "INSERT INTO supply.technicians (contractor_id, user_id, status) VALUES ($1, $2, 'ACTIVE') RETURNING id",
          [world.contractorId, world.userId],
        )
      )[0]?.id,
    );
    await sql('INSERT INTO supply.technician_skills (technician_id, skill_id) VALUES ($1, $2)', [
      world.technicianId,
      world.skillId,
    ]);
    await sql(
      `INSERT INTO supply.credentials (contractor_id, technician_id, kind, credential_code, status,
         submitted_at, expires_at, decided_at, decided_by_user_id)
       VALUES ($1, $2, 'OTHER', $3, 'VERIFIED', now() - interval '2 days', now() + interval '300 days',
         now() - interval '1 day', $4)`,
      [world.contractorId, world.technicianId, FIXTURE_CODE, approver.id],
    );
    await sql(
      'INSERT INTO supply.service_zones (contractor_id, technician_id, postal_code) VALUES ($1, NULL, $2)',
      [world.contractorId, ZIP],
    );
    await sql(
      'INSERT INTO supply.availability (technician_id, starts_at, ends_at) VALUES ($1, $2, $3)',
      [world.technicianId, new Date(Date.now() - DAY), new Date(Date.now() + 30 * DAY)],
    );
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await decision?.close();
      await main?.close();
    }
  });

  test('fail closed first: with no active compliance policy the technician is a candidate but not eligible (POLICY)', async () => {
    const ports = portsOn(d());
    const assessed = await held(() => ports.pool.assess(request()));
    expect(assessed.map((a) => [a.finding.technicianId, a.finding.outcome])).toEqual([
      [world.technicianId, 'INELIGIBLE'],
    ]);
    expect(assessed[0]?.finding.blocks).toContain('POLICY');
    // and no matching version: the policy port answers the no-active-version refusal (the command then
    // routes the request to a person)
    await expect(
      held(() =>
        ports.policy.evaluate({
          policyName: 'fulfillment.matching',
          subject: { type: 'service_request', id: randomUUID() },
          scope: SCOPE,
          context: { closedOfferCount: 0, openOfferCount: 0 },
          operationId: randomUUID(),
          actor: MATCHING_JOB(),
        }),
      ),
    ).rejects.toMatchObject({ code: 'POLICY_UNRESOLVED' });
  });

  test('with the versions active: eligible on the real rows, the policy decides and its values read, while the caller holds a main-pool transaction', async () => {
    await activate(technicianCompliancePolicy.name, {
      requiredCredentialCodes: [FIXTURE_CODE],
      requiredSkillIds: [],
    });
    await activate('fulfillment.matching', {
      offerExpiryMinutes: 120,
      maxSimultaneousOffers: 1,
      maxCandidatesTried: 3,
      orderingRule: 'EARLIEST_AVAILABILITY_THEN_LEAST_RECENTLY_OFFERED',
    });
    const ports = portsOn(d());
    const asked = request();
    const assessed = await held(() => ports.pool.assess(asked));
    expect(assessed.map((a) => a.finding)).toEqual([
      expect.objectContaining({
        technicianId: world.technicianId,
        serviceRequestId: asked.serviceRequestId,
        outcome: 'ELIGIBLE',
        blocks: [],
      }),
    ]);
    expect(assessed[0]?.availability).toHaveLength(1);
    expect(
      (await held(() => ports.pool.assessOne(asked, world.technicianId)))?.finding.outcome,
    ).toBe('ELIGIBLE');
    // the matching job's actor evaluates the matching policy through Trust & Risk's facade
    const decided = await held(() =>
      ports.policy.evaluate({
        policyName: 'fulfillment.matching',
        subject: { type: 'service_request', id: asked.serviceRequestId },
        scope: SCOPE,
        context: { closedOfferCount: 0, openOfferCount: 0 },
        operationId: randomUUID(),
        actor: MATCHING_JOB(),
      }),
    );
    expect(decided).toMatchObject({ policyName: 'fulfillment.matching', outcome: 'allow' });
    expect(await held(() => ports.policy.valuesOf(decided))).toMatchObject({
      offerExpiryMinutes: 120,
      maxCandidatesTried: 3,
    });
    expect(await held(() => ports.technicians.techniciansOfUser(world.userId))).toEqual([
      world.technicianId,
    ]);
    expect(await held(() => ports.technicians.userOfTechnician(world.technicianId))).toBe(
      world.userId,
    );
  });

  test('review m3 and second review item 2: Trust & Risk unreadable while Supply answers: a refusal for a person call, a rejection in the job mode, never eligible', async () => {
    const ports = portsOn(d());
    if (admin === undefined) throw new Error('not initialised');
    // eligible a moment ago (the versions are active): now Trust & Risk's two tables cannot be read
    expect(
      (await held(() => ports.pool.assessOne(request(), world.technicianId)))?.finding.outcome,
    ).toBe('ELIGIBLE');
    await admin.rows('ALTER TABLE risk.eligibility_blocks RENAME TO eligibility_blocks_probe');
    await admin.rows('ALTER TABLE risk.policy_versions RENAME TO policy_versions_probe');
    try {
      const answer = await held(() => ports.pool.assessOne(request(), world.technicianId));
      expect(answer?.finding.outcome).toBe('INELIGIBLE');
      expect(answer?.finding.blocks).toEqual(['POLICY']);
      const listed = await held(() => ports.pool.assess(request()));
      expect(listed.map((a) => a.finding.outcome)).toEqual(['INELIGIBLE']);
      // second review item 2: in the matching job's mode the same outage is a rejection (a retry),
      // never a refusal that would send the request to a person, and never a pass
      await expect(
        held(() =>
          ports.pool.assessOne({ ...request(), rejectUnavailable: true }, world.technicianId),
        ),
      ).rejects.toThrow('eligibility source unavailable');
    } finally {
      await admin.rows('ALTER TABLE risk.policy_versions_probe RENAME TO policy_versions');
      await admin.rows('ALTER TABLE risk.eligibility_blocks_probe RENAME TO eligibility_blocks');
    }
  });

  test('nobody is matched with a job of their own household: the real memberships and homes are read, and an unreadable one is no answer', async () => {
    const ports = portsOn(d());
    if (admin === undefined) throw new Error('not initialised');
    const outcomeFor = async (over: { requesterUserId?: string; propertyId?: string }) => {
      const asked = { ...request(), ...over };
      const [one] = await held(() => ports.pool.assess(asked));
      const again = await held(() => ports.pool.assessOne(asked, world.technicianId));
      expect(again?.finding.blocks).toEqual(one?.finding.blocks);
      return one?.finding.blocks;
    };
    const resident = randomUUID();
    for (const id of [world.userId, resident]) {
      await sql("INSERT INTO identity.users (id, status) VALUES ($1, 'PENDING_VERIFICATION')", [
        id,
      ]);
    }
    const home = async () => {
      const householdId = String(
        (await sql('INSERT INTO identity.households DEFAULT VALUES RETURNING id'))[0]?.id,
      );
      const propertyId = randomUUID();
      // a household with members keeps an owner
      await sql(
        "INSERT INTO identity.household_members (household_id, user_id, household_role) VALUES ($1, $2, 'owner')",
        [householdId, resident],
      );
      await sql(
        "INSERT INTO identity.property_access_grants (property_id, grantee_type, household_id) VALUES ($1, 'household', $2)",
        [propertyId, householdId],
      );
      return { householdId, propertyId };
    };
    const other = await home();
    expect(await outcomeFor({ requesterUserId: world.userId })).toEqual(['OWN_HOUSEHOLD']);
    for (const role of ['owner', 'member']) {
      const own = await home();
      expect(await outcomeFor({ propertyId: own.propertyId }), role).toEqual([]);
      await sql(
        'INSERT INTO identity.household_members (household_id, user_id, household_role) VALUES ($1, $2, $3)',
        [own.householdId, world.userId, role],
      );
      expect(await outcomeFor({ propertyId: own.propertyId }), role).toEqual(['OWN_HOUSEHOLD']);
      expect(await outcomeFor({ propertyId: other.propertyId }), role).toEqual([]);
      // a home the household no longer holds
      await sql(
        'UPDATE identity.property_access_grants SET revoked_at = now() WHERE property_id = $1',
        [own.propertyId],
      );
      expect(await outcomeFor({ propertyId: own.propertyId }), role).toEqual([]);
    }
    await admin.rows('ALTER TABLE identity.household_members RENAME TO household_members_probe');
    try {
      await expect(held(() => ports.pool.assessOne(request(), world.technicianId))).rejects.toThrow(
        'independence',
      );
    } finally {
      await admin.rows('ALTER TABLE identity.household_members_probe RENAME TO household_members');
    }
  });

  test('every unknown is a refusal: an unknown trade, an area no zone covers, a block on the technician', async () => {
    const ports = portsOn(d());
    expect(
      await held(() => ports.pool.assess({ ...request(), tradeCode: 'UNKNOWN_TRADE' })),
    ).toEqual([]);
    const outside = await held(() => ports.pool.assess({ ...request(), postalCode: '77480' }));
    expect(outside[0]?.finding).toMatchObject({ outcome: 'INELIGIBLE' });
    expect(outside[0]?.finding.blocks).toContain('ZONE');
    const blockId = await inTx(async (tx) => {
      const created = await risk().createEligibilityBlock(tx, {
        subject: { type: 'technician', id: world.technicianId },
        reasonCode: 'MANUAL_STAFF_BLOCK',
        // FIX-RISK-014 D-3: a person's block records a reason
        reason: 'Blocked by staff for this test',
        operationId: randomUUID(),
        actor: { type: 'user', id: approver.id },
      });
      return created;
    });
    expect(blockId).toBeDefined();
    const blocked = await held(() => ports.pool.assessOne(request(), world.technicianId));
    expect(blocked?.finding).toMatchObject({ outcome: 'INELIGIBLE' });
    expect(blocked?.finding.blocks).toContain('POLICY');
  });

  test('live at the decision: a skill removed after candidate generation is read at the offer (TRADE)', async () => {
    const ports = portsOn(d());
    await sql('DELETE FROM supply.technician_skills WHERE technician_id = $1', [
      world.technicianId,
    ]);
    try {
      const again = await held(() => ports.pool.assessOne(request(), world.technicianId));
      expect(again?.finding.outcome).toBe('INELIGIBLE');
      expect(again?.finding.blocks).toContain('TRADE');
    } finally {
      await sql('INSERT INTO supply.technician_skills (technician_id, skill_id) VALUES ($1, $2)', [
        world.technicianId,
        world.skillId,
      ]);
    }
  });

  test('ports built on the caller’s own saturated pool reject within the bound: never an eligible answer, never a hang', async () => {
    const own = open({ max: 1, acquireTimeoutMs: 300 });
    try {
      const ports = portsOn(own);
      const started = Date.now();
      const outcome = await unit(() =>
        own.transaction(async (tx) => {
          await tx.query('SELECT 1');
          return ports.pool.assess(request()).then(
            (value) => ({ settled: 'answered' as const, value }),
            () => ({ settled: 'rejected' as const }),
          );
        }),
      );
      expect(outcome.settled).toBe('rejected');
      expect(Date.now() - started).toBeLessThan(5000);
    } finally {
      await own.close();
    }
  });
});
