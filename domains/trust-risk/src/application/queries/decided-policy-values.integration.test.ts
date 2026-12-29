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
    { definition: technicianCompliancePolicy, contextSchema, tradeScopes: true },
  ]);
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const facade = (allow: readonly string[], clock?: () => Date) =>
    createTrustRiskFacade({
      ...(clock === undefined ? {} : { clock }),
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

  async function draftWalk(
    until: 'DRAFT' | 'ACTIVE',
    geography?: Record<string, string>,
    fields: Record<string, unknown> = {},
    trade?: string,
  ): Promise<void> {
    const ops = operations(view, { declared });
    const creator = newUser();
    let version = await inRequest(db(), (tx) =>
      ops.create.handle(tx, {
        policyName: POLICY,
        scope: {
          ...(geography === undefined ? {} : { geography }),
          ...(trade === undefined ? {} : { trade }),
        },
        values: {
          requiredCredentialCodes: ['FIXTURE_CODE'],
          requiredSkillIds: [randomUUID()],
          ...fields,
        },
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
        environment: 'development' as const,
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

  test('FIX-FUL-007 D-2: the facade preview answers the active version and records nothing; with no active version it is refused like an evaluation', async () => {
    // the decision table only (a domain reads platform tables through the platform packages)
    const counts = async () =>
      (
        await db().transaction((tx) =>
          tx.query<{ n: string }>('SELECT count(*)::text AS n FROM risk.policy_decisions'),
        )
      ).rows[0]?.n;
    const request = {
      policyName: POLICY,
      subject: { type: 'technician', id: randomUUID() },
      scope: { geography: {} },
      context: { subjectKind: 'technician' },
    };
    // the ACTIVE version of the previous test is the one resolved
    const before = await counts();
    const answer = await facade([]).previewPolicy(request);
    expect(answer.policyName).toBe(POLICY);
    expect(answer.policyVersion).toMatch(/^v[1-9][0-9]*$/);
    expect(['allow', 'deny', 'review']).toContain(answer.outcome);
    expect(Object.keys(answer).sort()).toEqual(
      ['outcome', 'policyName', 'policyVersion', 'reasonCodes'].sort(),
    );
    expect(await counts()).toEqual(before);
    // a context outside the schema is refused before any read, exactly as EvaluatePolicy refuses it
    await expect(facade([]).previewPolicy({ ...request, context: {} })).rejects.toMatchObject({
      code: 'POLICY_CONTEXT_INVALID',
    });
    // retire the active version through the lifecycle command: the preview then fails closed
    const active = (
      await db().transaction((tx) =>
        tx.query<{ id: string; version: number }>(
          "SELECT id, version FROM risk.policy_versions WHERE state = 'ACTIVE' LIMIT 1",
        ),
      )
    ).rows[0];
    if (active === undefined) throw new Error('no active version');
    await inRequest(db(), (tx) =>
      operations(view, { declared }).retire.handle(tx, {
        versionId: active.id,
        expectedVersion: active.version,
        reason: REASON,
        actor: newUser(),
      }),
    );
    await expect(facade([]).previewPolicy(request)).rejects.toMatchObject({
      code: 'POLICY_UNRESOLVED',
    });
    expect(await counts()).toEqual(before);
  });

  test('G-SVC-006-1: the versions in force are listed with their values, a version that waits for a decision with none, and only for an allowlisted policy', async () => {
    const list = (allow: readonly string[], clock?: () => Date) =>
      facade(allow, clock).listActivePolicyValues({ policyName: POLICY });
    await expect(list([])).rejects.toMatchObject({ code: 'POLICY_UNRESOLVED' });
    // the first test's draft and the version just retired are not in force
    await expect(list([POLICY])).resolves.toEqual([]);
    const waits = { kind: 'unresolved', decision: 'OD-W3-02' };
    await draftWalk('ACTIVE', { country: 'CA' }, { requiredCredentialCodes: waits });
    const [only, ...others] = await list([POLICY]);
    expect(others).toEqual([]);
    expect(only?.values).toBeNull();
    expect(only?.policyVersion).toMatch(/^v[1-9]\d*$/);
    await draftWalk('ACTIVE', { country: 'US' });
    const both = await list([POLICY]);
    expect(both.map((v) => v.values?.requiredCredentialCodes ?? null)).toEqual([
      null,
      ['FIXTURE_CODE'],
    ]);
    // C-10: how far each is narrowed, by level of area and by trade
    await draftWalk('ACTIVE', { country: 'US', state: 'US-TX' }, {}, randomUUID());
    expect((await list([POLICY])).map((v) => v.scope)).toEqual([
      { levels: 1, trade: false },
      { levels: 1, trade: false },
      { levels: 2, trade: true },
    ]);
    // before the windows open nothing is in force
    await expect(list([POLICY], () => new Date('2020-01-01T00:00:00Z'))).resolves.toEqual([]);
  });
});
