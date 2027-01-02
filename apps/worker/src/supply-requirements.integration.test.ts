import { randomUUID } from 'node:crypto';

import {
  createComplianceRequirementsReader,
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
import { findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import {
  NOOP_TELEMETRY,
  createLogger,
  createMemorySink,
  runWithContext,
} from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { createRequirementsPort } from './supply-requirements.js';

/**
 * FIX-RISK-013 D-10 and the FIX-RISK-010 review M-1 rule (ADR-0011 P1: "every port contract test runs
 * with a decision pool of one connection"): the worker's Supply recalculation asks for the requirement
 * set while it holds a transaction of its main pool, so the reader must run on a pool of its own. With a
 * decision pool of ONE connection the port answers while the caller holds a main-pool transaction (the
 * read opens two short transactions in turn); a reader wrongly built on the caller's own saturated pool
 * answers `null` within its acquire bound (never a set, never a hang). With no active policy the answer
 * is `null`: nothing passes. The credential tokens are opaque fixtures, not credentials (OD-W3-02).
 */

const IDENTITY = {
  service_name: 'fixora-worker',
  service_version: 'test',
  environment: 'development' as const,
};

function databaseUrl(): string {
  const value = process.env.DATABASE_URL;
  if (value === undefined || value === '') throw new Error('DATABASE_URL must be set');
  return value;
}

describe('FIX-RISK-013 the worker requirements port on a decision pool of one connection', () => {
  const logger = createLogger({ identity: IDENTITY, sink: createMemorySink(), level: 'debug' });
  const open = (pool?: { max: number; acquireTimeoutMs: number }) =>
    createDatabase({
      lockWaitMs: 'none',
      config: { DATABASE_URL: new SecretValue(databaseUrl()) },
      logger,
      ...(pool === undefined ? {} : { pool }),
    });
  const declared = createDeclaredPolicies([
    {
      definition: technicianCompliancePolicy,
      contextSchema: technicianComplianceContextSchema,
    },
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
  const readerOn = (database: Database) =>
    createComplianceRequirementsReader({
      database,
      declared,
      logger,
      telemetry: NOOP_TELEMETRY,
      serviceVersion: 'test',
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
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await decision?.close();
      await main?.close();
    }
  });

  const unit = <T>(work: () => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, work);

  test('null with no active policy, then the set once a version is ACTIVE, while the caller holds a main-pool transaction', async () => {
    const repositoryRoot = findRepositoryRoot(process.cwd());
    if (repositoryRoot === undefined) throw new Error('no repository root');
    const trustRisk = createTrustRiskApplication({
      database: m(),
      declared,
      logger,
      telemetry: NOOP_TELEMETRY,
      outbox: createOutbox({ contracts: loadEventContracts({ repositoryRoot }) }),
    });
    const port = createRequirementsPort(readerOn(d()));
    const ref = { technicianId: randomUUID(), contractorId: randomUUID() };
    const heldCall = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
      unit(() =>
        m().transaction(async (tx) => {
          await tx.query('SELECT 1');
          return work(tx);
        }),
      );
    // no version: no requirement set, so nobody is eligible
    expect(await heldCall(() => port.requirementsFor(ref))).toBeNull();

    const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
      unit(() => m().transaction(work));
    const creator = { type: 'user' as const, id: '0b8f2c3e-5d1a-4f6b-9c7d-2e4a6b8c0d1e' };
    const other = { type: 'user' as const, id: '1c9a3d4f-6e2b-4a7c-8d8e-3f5b7c9d1e2f' };
    const created = await inTx((tx) =>
      trustRisk.commands.createPolicyVersion(tx, {
        policyName: technicianCompliancePolicy.name,
        scope: {},
        values: { requiredCredentialCodes: ['FIXTURE_CODE_ALPHA'], requiredSkillIds: [] },
        effectiveFrom: null,
        effectiveTo: null,
        actor: creator,
      }),
    );
    const validated = await inTx((tx) =>
      trustRisk.commands.validatePolicyVersion(tx, {
        versionId: created.policy_version_id,
        expectedVersion: created.version,
        actor: creator,
      }),
    );
    expect(await heldCall(() => port.requirementsFor(ref))).toBeNull();
    const approved = await inTx((tx) =>
      trustRisk.commands.approvePolicyVersion(tx, {
        versionId: created.policy_version_id,
        expectedVersion: validated.version,
        reason: 'Reviewed at the policy board',
        environment: 'staging',
        approverIsSoleHolder: false,
        actor: other,
      }),
    );
    await inTx((tx) =>
      trustRisk.commands.activatePolicyVersion(tx, {
        environment: 'development' as const,
        versionId: created.policy_version_id,
        expectedVersion: approved.version,
        reason: 'Reviewed at the policy board',
        actor: other,
      }),
    );
    expect(await heldCall(() => port.requirementsFor(ref))).toMatchObject({
      policyName: technicianCompliancePolicy.name,
      policyVersion: 1,
      requiredCredentialCodes: ['FIXTURE_CODE_ALPHA'],
      requiredSkillIds: [],
    });
  });

  test('a reader built on the caller’s own saturated pool answers null within the bound, never a set', async () => {
    const own = open({ max: 1, acquireTimeoutMs: 300 });
    try {
      const port = createRequirementsPort(readerOn(own));
      const ref = { technicianId: randomUUID(), contractorId: randomUUID() };
      const started = Date.now();
      const answer = await unit(() =>
        own.transaction(async (tx) => {
          await tx.query('SELECT 1');
          return port.requirementsFor(ref);
        }),
      );
      expect(answer).toBeNull();
      expect(Date.now() - started).toBeLessThan(5000);
    } finally {
      await own.close();
    }
  });
});
