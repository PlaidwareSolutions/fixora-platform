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
import { policyVersionReadRepository } from '../../infrastructure/repositories/policy-version-read-repository.js';
import { connectTestDatabase } from '../../infrastructure/repositories/risk.test-support.js';
import {
  type JobPolicy,
  REASON,
  STATE_SCOPE,
  declaredJobPolicies,
  inRequest,
  inUnitOfWork,
  newUser,
  walk,
} from '../commands/application.integration.test-support.js';
import { observed, operations } from '../commands/operations.test-support.js';

/**
 * FIX-RISK-005 AC-10 (ADR-0010 PE-24): replaying every stored decision, by loading its exact
 * version by `(policyName, policyVersion)` (never re-resolving the effective version) and running
 * the code definition on the recorded context, gives the stored outcome and reason codes. The
 * decisions span two versions of one policy (the second replacing the first at the same scope) and
 * a second policy, and all three outcomes. It reads stored rows, so it is an integration suite
 * (reading R-4).
 */
interface StoredDecision {
  readonly policy_name: string;
  readonly policy_version: string;
  readonly inputs_context: unknown;
  readonly outcome: string;
  readonly reason_codes: readonly string[];
}

describe('FIX-RISK-005 decision replay (AC-10, PE-24)', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };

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

  test('every stored decision replays to its outcome and reason codes on its exact version', async () => {
    const { policies, declared } = declaredJobPolicies(2);
    const [first, second] = policies;
    if (first === undefined || second === undefined) throw new Error('no fixture policies');
    const seen = observed();
    const ops = operations(seen, { declared });
    const facade = createTrustRiskFacade({
      database: db(),
      declared,
      logger: seen.logger,
      telemetry: seen.telemetry,
      serviceVersion: 'risk005-replay',
    });
    const evaluate = (policy: JobPolicy, jobCount: number) =>
      inUnitOfWork(() =>
        facade.evaluatePolicy({
          policyName: policy.name,
          subject: { type: 'property', id: randomUUID() },
          scope: STATE_SCOPE,
          context: { jobCount },
          operationId: randomUUID(),
          actor: newUser(),
        }),
      );

    await walk(db(), ops, first, { values: { limit: 3 } });
    for (const jobCount of [1, 3, 5]) await evaluate(first, jobCount);
    // v2 replaces v1 at the same scope: v1's decisions must still replay on v1, not on v2
    const replacement = await walk(db(), ops, first, { values: { limit: 10 }, until: 'APPROVED' });
    await inRequest(db(), (tx) =>
      ops.activate.handle(tx, {
        environment: 'development' as const,
        versionId: replacement.id,
        expectedVersion: replacement.version,
        reason: REASON,
        actor: newUser(),
      }),
    );
    for (const jobCount of [3, 10, 11]) await evaluate(first, jobCount);
    await walk(db(), ops, second, { values: { limit: 0 } });
    for (const jobCount of [0, 1]) await evaluate(second, jobCount);

    const stored = await db().transaction(
      async (tx) =>
        (
          await tx.query<StoredDecision & Record<string, unknown>>(
            'SELECT d.name AS policy_name, v.policy_version, r.inputs_context, r.outcome, r.reason_codes FROM risk.policy_decisions AS r JOIN risk.policy_definitions AS d ON d.id = r.policy_definition_id JOIN risk.policy_versions AS v ON v.id = r.policy_version_id ORDER BY r.recorded_at, r.id',
          )
        ).rows,
    );
    expect(stored).toHaveLength(8);
    expect(new Set(stored.map((row) => row.outcome))).toEqual(new Set(['allow', 'review', 'deny']));
    expect(new Set(stored.map((row) => `${row.policy_name}/${row.policy_version}`)).size).toBe(3);

    for (const row of stored) {
      const definition = declared.get(row.policy_name)?.definition;
      if (definition === undefined) throw new Error('an undeclared policy was evaluated');
      const version = await db().transaction((tx) =>
        policyVersionReadRepository.findByLabel(tx, row.policy_name, row.policy_version),
      );
      if (version === undefined) throw new Error('a decision names a missing version');
      const replayed = definition.evaluate(
        row.inputs_context as never,
        version.conditions as never,
      );
      expect(
        { outcome: replayed.outcome, reasons: [...replayed.reasons] },
        `${row.policy_name} ${row.policy_version}`,
      ).toEqual({ outcome: row.outcome, reasons: [...row.reason_codes] });
    }
  });
});
