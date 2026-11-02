import type { Database, Transaction } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { isAppError } from '@fixora/platform-errors';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { PolicyVersionAggregate } from '../../domain/aggregates/policy-version.js';
import {
  activation,
  activeVersion,
  approvedVersion,
  daysFromNow,
  policyVersionRepository as repository,
  registerPolicy,
} from './policy-fixtures.test-support.js';
import { SAVE_VERSION_SQL } from './policy-version-repository.js';
import {
  REPEATABLE_READ_SQL,
  appRejection,
  connectTestDatabase,
  constraintOf,
  contend,
  sqlstateOf,
} from './risk.test-support.js';
import { isExclusiveActivationConflict } from './sql.js';

/**
 * AC-05 against a real PostgreSQL (ADR-0010 PE-7(a); FIX-RISK-001 decision D7): at most one ACTIVE
 * version per policy and exact scope at any instant. Two transactions behind a barrier each
 * activate a different `APPROVED` version of one policy at one scope with overlapping windows:
 * under READ COMMITTED exactly one commits and the other is refused by the locked check; under
 * REPEATABLE READ exactly one commits, the other fails with the retryable serialization failure
 * and its retry is refused by the check. Controls (disjoint windows, another scope, another policy)
 * let both commit. Every test creates its own policies. Since FIX-RISK-003 (D9) `save` reports the
 * check's refusal as `POLICY_SCOPE_CONFLICT` with the database error on `cause`.
 */

const STATE_SCOPE = { geography: { country: 'US', state: 'US-TX' } };
const OTHER_SCOPE = { geography: { country: 'US', state: 'US-CA' } };

describe('FIX-RISK-001 AC-05: exclusive activation against a real PostgreSQL', () => {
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
  const activeCount = async (policyDefinitionId: string): Promise<number> =>
    (
      await adm().rows<{ n: number }>(
        "SELECT count(*)::int AS n FROM risk.policy_versions WHERE policy_definition_id = $1 AND state = 'ACTIVE'",
        [policyDefinitionId],
      )
    )[0]?.n ?? -1;
  const activate =
    (version: PolicyVersionAggregate, from: Date, to: Date | null = null, isolation?: string) =>
    async (tx: Transaction) => {
      if (isolation !== undefined) await tx.query(isolation);
      return repository.save(tx, activation(version, from, to));
    };
  const isContestedSave = (sql: string): boolean => sql === SAVE_VERSION_SQL;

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

  test('an overlapping activation at the same exact scope is refused; the refused version stays APPROVED', async () => {
    const definition = await registerPolicy(db());
    await activeVersion(db(), definition.id, STATE_SCOPE, daysFromNow(-10), daysFromNow(10));
    const second = await approvedVersion(db(), definition.id, STATE_SCOPE);
    const error = await appRejection(
      db().transaction(activate(second, daysFromNow(5), daysFromNow(20))),
    );
    // FIX-RISK-003 D9: save reports the guard as POLICY_SCOPE_CONFLICT, naming no version
    expect(error.code).toBe('POLICY_SCOPE_CONFLICT');
    expect(error.status).toBe(409);
    expect(error.details).toEqual({ rule: 'exclusive-scope' });
    expect(isExclusiveActivationConflict(error)).toBe(true);
    expect(constraintOf(error)).toBe('policy_versions_exclusive_active');
    expect(sqlstateOf(error)).toBe('23P01');
    expect((await db().transaction((tx) => repository.load(tx, second.id)))?.state).toBe(
      'APPROVED',
    );
    expect(await activeCount(definition.id)).toBe(1);
  });

  test('the Global scope (every scope column null) conflicts with itself', async () => {
    const definition = await registerPolicy(db());
    await activeVersion(db(), definition.id, { geography: {} }, daysFromNow(-1));
    const second = await approvedVersion(db(), definition.id);
    const error = await appRejection(db().transaction(activate(second, daysFromNow(100))));
    expect(isExclusiveActivationConflict(error)).toBe(true);
  });

  test('adjacent windows and an empty window overlap nothing', async () => {
    const definition = await registerPolicy(db());
    const boundary = daysFromNow(3);
    await activeVersion(db(), definition.id, STATE_SCOPE, daysFromNow(-3), boundary);
    const next = await approvedVersion(db(), definition.id, STATE_SCOPE);
    await db().transaction(activate(next, boundary));
    const empty = await approvedVersion(db(), definition.id, STATE_SCOPE);
    await db().transaction(activate(empty, daysFromNow(5), daysFromNow(5)));
    expect(await activeCount(definition.id)).toBe(3);
  });

  test('isExclusiveActivationConflict is false for any other refusal', async () => {
    const definition = await registerPolicy(db());
    const approved = await approvedVersion(db(), definition.id);
    const error = await appRejection(
      db().transaction((tx) =>
        repository.save(tx, { ...activation(approved, daysFromNow(1)), state: 'DRAFT' }),
      ),
    );
    expect(error.code).toBe('RISK_WRITE_REJECTED');
    expect(isExclusiveActivationConflict(error)).toBe(false);
    expect(isExclusiveActivationConflict(new Error('policy_versions_exclusive_active'))).toBe(
      false,
    );
  });

  test('an ACTIVE save with no effective_from is policy_versions_active_check, whatever else is ACTIVE', async () => {
    // the guard skips the overlap test for a start-less row, so the row CHECK refuses it the same
    // way with or without another ACTIVE version at the scope (review finding of FIX-RISK-001)
    const definition = await registerPolicy(db());
    const withoutStart = (version: PolicyVersionAggregate) =>
      db().transaction((tx) =>
        repository.save(tx, { ...activation(version, daysFromNow(1)), effectiveFrom: null }),
      );
    const alone = await appRejection(
      withoutStart(await approvedVersion(db(), definition.id, STATE_SCOPE)),
    );
    await activeVersion(db(), definition.id, STATE_SCOPE, daysFromNow(-10));
    const beside = await appRejection(
      withoutStart(await approvedVersion(db(), definition.id, STATE_SCOPE)),
    );
    for (const error of [alone, beside]) {
      expect(error.code).toBe('RISK_WRITE_REJECTED');
      expect(constraintOf(error)).toBe('policy_versions_active_check');
      expect(sqlstateOf(error)).toBe('23514');
      expect(isExclusiveActivationConflict(error)).toBe(false);
    }
    expect(await activeCount(definition.id)).toBe(1);
  });

  test('READ COMMITTED: of two concurrent overlapping activations exactly one commits', async () => {
    const definition = await registerPolicy(db());
    const first = await approvedVersion(db(), definition.id, STATE_SCOPE);
    const second = await approvedVersion(db(), definition.id, STATE_SCOPE);
    const [a, b] = await contend(
      db(),
      activate(first, daysFromNow(-1)),
      activate(second, daysFromNow(1), daysFromNow(9)),
      isContestedSave,
    );
    expect(a.ok).toBe(true);
    if (b.ok) throw new Error('the second activation should have been refused');
    expect(isAppError(b.error) && b.error.code).toBe('POLICY_SCOPE_CONFLICT');
    expect(isExclusiveActivationConflict(b.error)).toBe(true);
    expect(await activeCount(definition.id)).toBe(1);
  });

  test('REPEATABLE READ: one commits, the other is a retryable serialization failure, its retry the conflict', async () => {
    const definition = await registerPolicy(db());
    const first = await approvedVersion(db(), definition.id, STATE_SCOPE);
    const second = await approvedVersion(db(), definition.id, STATE_SCOPE);
    const [a, b] = await contend(
      db(),
      activate(first, daysFromNow(-1), null, REPEATABLE_READ_SQL),
      async (tx) => {
        await tx.query(REPEATABLE_READ_SQL);
        // the snapshot is taken before the first transaction commits
        await tx.query('SELECT 1 AS snapshot');
        return repository.save(tx, activation(second, daysFromNow(1), daysFromNow(9)));
      },
      isContestedSave,
    );
    expect(a.ok).toBe(true);
    if (b.ok) throw new Error('the second activation should have failed');
    if (!isAppError(b.error)) throw new Error('expected an AppError', { cause: b.error });
    expect(b.error.code).toBe('DATABASE_SERIALIZATION_FAILURE');
    expect(b.error.retryable).toBe(true);
    expect(isExclusiveActivationConflict(b.error)).toBe(false);
    const retry = await appRejection(
      db().transaction(activate(second, daysFromNow(1), daysFromNow(9), REPEATABLE_READ_SQL)),
    );
    expect(isExclusiveActivationConflict(retry)).toBe(true);
    expect(await activeCount(definition.id)).toBe(1);
  });

  test.each([
    ['disjoint windows', STATE_SCOPE, 'same policy', false],
    ['another exact scope', OTHER_SCOPE, 'same policy', true],
    ['a parent scope', { geography: { country: 'US' } }, 'same policy', true],
    ['another policy', STATE_SCOPE, 'another policy', true],
  ])(
    'control, %s: both concurrent activations commit',
    async (_case, secondScope, policy, overlapping) => {
      const definition = await registerPolicy(db());
      const secondDefinition = policy === 'same policy' ? definition : await registerPolicy(db());
      const first = await approvedVersion(db(), definition.id, STATE_SCOPE);
      const second = await approvedVersion(db(), secondDefinition.id, secondScope);
      const boundary = daysFromNow(4);
      const [a, b] = await contend(
        db(),
        activate(first, daysFromNow(-1), boundary),
        overlapping ? activate(second, daysFromNow(1)) : activate(second, boundary),
        isContestedSave,
      );
      expect(a.ok).toBe(true);
      expect(b.ok).toBe(true);
      const total =
        (await activeCount(definition.id)) +
        (secondDefinition.id === definition.id ? 0 : await activeCount(secondDefinition.id));
      expect(total).toBe(2);
    },
  );
});
