import { randomUUID } from 'node:crypto';

import type { Database } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { createTrustRiskFacade } from '../../contracts/public.js';
import { createDeclaredPolicies } from '../../domain/value-objects/declared-policies.js';
import { connectTestDatabase } from '../../infrastructure/repositories/risk.test-support.js';
import { contextSchema, technicianCompliancePolicy } from '../../policies/technician-compliance.js';
import { REASON, inRequest, newUser } from '../commands/application.integration.test-support.js';
import { observed, operations } from '../commands/operations.test-support.js';

/**
 * `readDecidedPolicyValues` (FIX-FUL-002 Part A) against a real PostgreSQL: read only, allowlisted,
 * values of a version that was decided, and a rejection (never a default) otherwise.
 */
const POLICY = technicianCompliancePolicy.name;

describe('readDecidedPolicyValues', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const view = observed();
  const declared = createDeclaredPolicies([
    { definition: technicianCompliancePolicy, contextSchema },
  ]);
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const facade = (allow: readonly string[]) =>
    createTrustRiskFacade({
      database: db(),
      declared,
      logger: view.logger,
      telemetry: view.telemetry,
      serviceVersion: 'ful2-test',
      decidedValuesPolicies: allow,
    });

  beforeAll(async () => {
    database = connectTestDatabase();
    admin = createDatabaseTestAdmin(database, {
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
      await database?.close();
    }
  });

  async function draftWalk(until: 'DRAFT' | 'ACTIVE'): Promise<void> {
    const ops = operations(view, { declared });
    const creator = newUser();
    let version = await inRequest(db(), (tx) =>
      ops.create.handle(tx, {
        policyName: POLICY,
        scope: {},
        values: { requiredCredentialCodes: ['FIXTURE_CODE'], requiredSkillIds: [randomUUID()] },
        actor: creator,
      }),
    );
    if (until === 'DRAFT') return;
    version = await inRequest(db(), (tx) =>
      ops.validate.handle(tx, {
        versionId: version.id,
        expectedVersion: version.version,
        actor: creator,
      }),
    );
    version = await inRequest(db(), (tx) =>
      ops.approve.handle(tx, {
        versionId: version.id,
        expectedVersion: version.version,
        reason: REASON,
        environment: 'staging',
        approverIsSoleHolder: false,
        actor: newUser(),
      }),
    );
    await inRequest(db(), (tx) =>
      ops.activate.handle(tx, {
        versionId: version.id,
        expectedVersion: version.version,
        reason: REASON,
        actor: newUser(),
      }),
    );
  }

  test('an unlisted policy, an unknown label and a draft version are refused', async () => {
    await draftWalk('DRAFT');
    await expect(
      facade([]).readDecidedPolicyValues({ policyName: POLICY, policyVersion: 'v1' }),
    ).rejects.toMatchObject({ code: 'POLICY_UNRESOLVED' });
    await expect(
      facade([POLICY]).readDecidedPolicyValues({ policyName: POLICY, policyVersion: 'v1' }),
    ).rejects.toMatchObject({ code: 'POLICY_UNRESOLVED' });
    await expect(
      facade([POLICY]).readDecidedPolicyValues({ policyName: POLICY, policyVersion: 'v999' }),
    ).rejects.toMatchObject({ code: 'POLICY_UNRESOLVED' });
  });

  test('an active, allowlisted version returns its own values', async () => {
    await draftWalk('ACTIVE');
    const rows = await db().transaction((tx) =>
      tx.query<{ n: number }>(
        "SELECT version_number AS n FROM risk.policy_versions WHERE state = 'ACTIVE' LIMIT 1",
      ),
    );
    const label = `v${String(rows.rows[0]?.n)}`;
    const answer = await facade([POLICY]).readDecidedPolicyValues({
      policyName: POLICY,
      policyVersion: label,
    });
    expect(answer.values.requiredCredentialCodes).toEqual(['FIXTURE_CODE']);
  });
});
