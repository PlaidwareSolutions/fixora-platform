import type { Database, Transaction } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { type AppError, isAppError } from '@fixora/platform-errors';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { PolicyVersionAggregate } from '../../domain/aggregates/policy-version.js';
import {
  type DeclaredDefinition,
  type LifecycleHarness,
  REASON,
  activeThroughLifecycle,
  approvedThroughLifecycle,
  declaredDefinition,
  expectedOf,
  lifecycleHarness,
} from './lifecycle.test-support.js';
import {
  activation,
  daysFromNow,
  newUser,
  policyVersionRepository,
} from './policy-fixtures.test-support.js';
import { SERIALISE_LIFECYCLE_SQL } from './policy-version-repository.js';
import {
  REPEATABLE_READ_SQL,
  type Settled,
  appRejection,
  connectTestDatabase,
  contend,
} from './risk.test-support.js';
import { isExclusiveActivationConflict } from './sql.js';

/**
 * Concurrent lifecycle transitions against a real PostgreSQL (FIX-RISK-003 decisions D7 and D9;
 * AC-09). Two transactions behind a barrier (`contend`): the first runs its transition and holds
 * its locks; the second is released once it has sent the lifecycle serialisation
 * (`serialiseLifecycle`), which waits on the first. Under READ COMMITTED the second then reads
 * the committed state and is refused by the domain with its stable code; under REPEATABLE READ it
 * fails with the retryable `DATABASE_SERIALIZATION_FAILURE`, which is neither logged as a refusal
 * nor counted, and its retry is the domain refusal. Two open-ended activations at one exact scope
 * serialise into predecessor and successor and both commit (the D7 reading of "exactly one
 * commits"); two activations of one version end in one commit and `VERSION_CONFLICT`; a write that
 * bypasses the domain meets the database guard, reported as `POLICY_SCOPE_CONFLICT`.
 */

const contested = (sql: string): boolean => sql === SERIALISE_LIFECYCLE_SQL;

function failure(settled: Settled<unknown>): AppError {
  if (settled.ok) throw new Error('expected the transaction to fail');
  if (!isAppError(settled.error)) {
    throw new Error('expected an AppError', { cause: settled.error });
  }
  return settled.error;
}

describe('FIX-RISK-003 AC-09: concurrent lifecycle transitions against a real PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const adm = (): DatabaseTestAdmin => {
    if (admin === undefined) throw new Error('admin not initialised');
    return admin;
  };
  const inTx = <T>(fn: (tx: Transaction) => Promise<T>): Promise<T> => db().transaction(fn);
  const loadVersion = (id: string) => inTx((tx) => policyVersionRepository.load(tx, id));
  const activeOf = (policyDefinitionId: string) =>
    inTx((tx) => policyVersionRepository.listByPolicyAndState(tx, policyDefinitionId, ['ACTIVE']));
  const activationGuard = async (policyDefinitionId: string): Promise<number> =>
    Number(
      (
        await adm().rows<{ activation_guard: string }>(
          'SELECT activation_guard::text AS activation_guard FROM risk.policy_definitions WHERE id = $1',
          [policyDefinitionId],
        )
      )[0]?.activation_guard ?? -1,
    );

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

  const activate =
    (
      harness: LifecycleHarness,
      version: PolicyVersionAggregate,
      from: Date,
      to: Date | null = null,
      isolation?: string,
    ) =>
    async (tx: Transaction) => {
      if (isolation !== undefined) await tx.query(isolation);
      return harness.versions.activate(tx, {
        environment: 'development' as const,
        expected: expectedOf(version),
        actor: newUser(),
        at: new Date(),
        reason: REASON,
        effectiveFrom: from,
        effectiveTo: to,
      });
    };

  const retire =
    (harness: LifecycleHarness, version: PolicyVersionAggregate) => (tx: Transaction) =>
      harness.versions.retire(tx, {
        expected: expectedOf(version),
        actor: newUser(),
        at: new Date(),
        reason: REASON,
      });

  /** Two `APPROVED` versions of a fresh policy at the same exact scope. */
  const twoApproved = async (harness: LifecycleHarness) => {
    const definition: DeclaredDefinition = await declaredDefinition(db());
    const first = await approvedThroughLifecycle(db(), harness, definition);
    const second = await approvedThroughLifecycle(db(), harness, definition);
    return { definition, first, second };
  };

  test('READ COMMITTED, overlapping bounded windows: exactly one commits, the other POLICY_SCOPE_CONFLICT', async () => {
    const one = lifecycleHarness();
    const two = lifecycleHarness();
    const { definition, first, second } = await twoApproved(one);
    const [a, b] = await contend(
      db(),
      activate(one, first, daysFromNow(1), daysFromNow(6)),
      activate(two, second, daysFromNow(3), daysFromNow(9)),
      contested,
    );
    expect(a.ok).toBe(true);
    const error = failure(b);
    expect(error.code).toBe('POLICY_SCOPE_CONFLICT');
    expect(error.details).toEqual({
      rule: 'exclusive-scope',
      versions: [first.label, second.label],
    });
    expect((await activeOf(definition.stored.id)).map((v) => v.id)).toEqual([first.id]);
    expect((await loadVersion(second.id))?.version).toBe(second.version);
    expect(two.refusalCounts()).toEqual(['activate/POLICY_SCOPE_CONFLICT']);
  });

  test('REPEATABLE READ: the other is a retryable serialization failure, uncounted; its retry POLICY_SCOPE_CONFLICT', async () => {
    const one = lifecycleHarness();
    const two = lifecycleHarness();
    const { definition, first, second } = await twoApproved(one);
    const [a, b] = await contend(
      db(),
      activate(one, first, daysFromNow(1), daysFromNow(6), REPEATABLE_READ_SQL),
      activate(two, second, daysFromNow(3), daysFromNow(9), REPEATABLE_READ_SQL),
      contested,
    );
    expect(a.ok).toBe(true);
    const error = failure(b);
    expect(error.code).toBe('DATABASE_SERIALIZATION_FAILURE');
    expect(error.retryable).toBe(true);
    expect(two.refusals()).toEqual([]);
    expect(two.refusalCounts()).toEqual([]);
    const retry = await appRejection(
      inTx(activate(two, second, daysFromNow(3), daysFromNow(9), REPEATABLE_READ_SQL)),
    );
    expect(retry.code).toBe('POLICY_SCOPE_CONFLICT');
    expect(retry.details).toEqual({
      rule: 'exclusive-scope',
      versions: [first.label, second.label],
    });
    expect(two.refusalCounts()).toEqual(['activate/POLICY_SCOPE_CONFLICT']);
    expect((await activeOf(definition.stored.id)).map((v) => v.id)).toEqual([first.id]);
  });

  test('a later-starting open-ended first activation: the earlier one is POLICY_SCOPE_CONFLICT (predecessor-starts-later)', async () => {
    const harness = lifecycleHarness();
    const { definition, first, second } = await twoApproved(harness);
    const [a, b] = await contend(
      db(),
      activate(harness, first, daysFromNow(10)),
      activate(harness, second, daysFromNow(2)),
      contested,
    );
    expect(a.ok).toBe(true);
    const error = failure(b);
    expect(error.code).toBe('POLICY_SCOPE_CONFLICT');
    expect(error.details).toEqual({
      rule: 'predecessor-starts-later',
      versions: [first.label, second.label],
    });
    expect((await activeOf(definition.stored.id)).map((v) => v.id)).toEqual([first.id]);
  });

  test('two open-ended activations serialise into predecessor and successor; no instant has two ACTIVE versions', async () => {
    const harness = lifecycleHarness();
    const { definition, first, second } = await twoApproved(harness);
    const start = daysFromNow(2);
    const handover = daysFromNow(4);
    const [a, b] = await contend(
      db(),
      activate(harness, first, start),
      activate(harness, second, handover),
      contested,
    );
    expect(a.ok && b.ok).toBe(true);
    if (!b.ok) throw new Error('unreachable');
    expect(b.value.record.closedPredecessor).toMatchObject({
      versionId: first.id,
      effectiveTo: handover,
    });
    const windows = (await activeOf(definition.stored.id))
      .map((v) => [v.id, v.effectiveFrom?.getTime(), v.effectiveTo?.getTime() ?? null] as const)
      .sort((left, right) => (left[1] ?? 0) - (right[1] ?? 0));
    expect(windows).toEqual([
      [first.id, start.getTime(), handover.getTime()],
      [second.id, handover.getTime(), null],
    ]);
  });

  test('two concurrent activations of one version: one commits, the other VERSION_CONFLICT and writes nothing', async () => {
    const one = lifecycleHarness();
    const two = lifecycleHarness();
    const definition = await declaredDefinition(db());
    const version = await approvedThroughLifecycle(db(), one, definition);
    const start = daysFromNow(1);
    const [a, b] = await contend(
      db(),
      activate(one, version, start),
      activate(two, version, daysFromNow(2), daysFromNow(5)),
      contested,
    );
    expect(a.ok).toBe(true);
    const error = failure(b);
    expect(error.code).toBe('VERSION_CONFLICT');
    expect(error.details).toEqual({ current_version: version.version + 1 });
    const stored = await loadVersion(version.id);
    expect(stored).toMatchObject({ state: 'ACTIVE', effectiveFrom: start, effectiveTo: null });
    expect(stored?.version).toBe(version.version + 1);
    expect(two.refusalCounts()).toEqual(['activate/VERSION_CONFLICT']);
  });

  test('a stale expected version is VERSION_CONFLICT before any write: not even the serialisation runs', async () => {
    const harness = lifecycleHarness();
    const definition = await declaredDefinition(db());
    const version = await approvedThroughLifecycle(db(), harness, definition);
    const guard = await activationGuard(definition.stored.id);
    const error = await appRejection(
      inTx(activate(harness, { ...version, version: version.version - 1 }, daysFromNow(1))),
    );
    expect(error.code).toBe('VERSION_CONFLICT');
    expect(error.details).toEqual({ current_version: version.version });
    expect(await activationGuard(definition.stored.id)).toBe(guard);
    expect(await loadVersion(version.id)).toEqual(version);
  });

  test('a save that bypasses the domain check meets the database guard, reported as POLICY_SCOPE_CONFLICT', async () => {
    const harness = lifecycleHarness();
    const definition = await declaredDefinition(db());
    await activeThroughLifecycle(db(), harness, definition, daysFromNow(1));
    const approved = await approvedThroughLifecycle(db(), harness, definition);
    const error = await appRejection(
      inTx((tx) => policyVersionRepository.save(tx, activation(approved, daysFromNow(3)))),
    );
    expect(error.code).toBe('POLICY_SCOPE_CONFLICT');
    expect(error.details).toEqual({ rule: 'exclusive-scope' });
    expect(isExclusiveActivationConflict(error)).toBe(true);
    expect((await loadVersion(approved.id))?.state).toBe('APPROVED');
  });

  test('retire first, then a concurrent activation: both commit and nothing is closed', async () => {
    const harness = lifecycleHarness();
    const definition = await declaredDefinition(db());
    const predecessor = await activeThroughLifecycle(db(), harness, definition, daysFromNow(1));
    const successor = await approvedThroughLifecycle(db(), harness, definition);
    const [a, b] = await contend(
      db(),
      retire(harness, predecessor),
      activate(harness, successor, daysFromNow(3)),
      contested,
    );
    expect(a.ok && b.ok).toBe(true);
    if (!b.ok) throw new Error('unreachable');
    expect(b.value.record.closedPredecessor).toBeUndefined();
    expect(await loadVersion(predecessor.id)).toMatchObject({
      state: 'RETIRED',
      effectiveTo: null,
    });
    expect((await activeOf(definition.stored.id)).map((v) => v.id)).toEqual([successor.id]);
  });

  test('activation first, then a concurrent retire of the predecessor it closed: the retire is VERSION_CONFLICT', async () => {
    const harness = lifecycleHarness();
    const definition = await declaredDefinition(db());
    const predecessor = await activeThroughLifecycle(db(), harness, definition, daysFromNow(1));
    const successor = await approvedThroughLifecycle(db(), harness, definition);
    const handover = daysFromNow(3);
    const [a, b] = await contend(
      db(),
      activate(harness, successor, handover),
      retire(harness, predecessor),
      contested,
    );
    expect(a.ok).toBe(true);
    const error = failure(b);
    expect(error.code).toBe('VERSION_CONFLICT');
    expect(await loadVersion(predecessor.id)).toMatchObject({
      state: 'ACTIVE',
      effectiveTo: handover,
      version: predecessor.version + 1,
    });
    expect((await activeOf(definition.stored.id)).length).toBe(2);
  });
});
