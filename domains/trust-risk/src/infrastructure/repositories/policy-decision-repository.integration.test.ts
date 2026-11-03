import type { Database } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type NewPolicyDecisionInput,
  newPolicyDecision,
} from '../../domain/aggregates/policy-decision.js';
import type { PolicyVersionAggregate } from '../../domain/aggregates/policy-version.js';
import { ANONYMOUS_ID } from '../../domain/value-objects/fixtures.test-support.js';
import {
  INSERT_DECISION_SQL,
  policyDecisionRepository as defaultDecisionRepository,
} from './policy-decision-repository.js';
import {
  SYSTEM_ACTOR,
  SYSTEM_ID,
  TEST_REGISTRY,
  createDraft,
  newUser,
  policyDecisionRepository as repository,
  registerPolicy,
} from './policy-fixtures.test-support.js';
import {
  appRejection,
  connectTestDatabase,
  constraintOf,
  contend,
  newId,
  rejection,
} from './risk.test-support.js';
import { write } from './sql.js';

/**
 * The Policy decision repository against a real PostgreSQL (FIX-RISK-001 AC-03 and AC-09; decision
 * D8; ADR-0010 PE-22): a decision round-trips with its policy name and `v<n>` read by join; a
 * repeat of an operation identifier returns the stored decision and leaves one row; the unique
 * constraint refuses a raw duplicate; a decision names exactly one version of its policy; no
 * decision row is ever updated. Every test appends under fresh identifiers.
 */

describe('FIX-RISK-001 PolicyDecisionRepository against a real PostgreSQL', () => {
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
  let version: PolicyVersionAggregate | undefined;
  const fixtureVersion = (): PolicyVersionAggregate => {
    if (version === undefined) throw new Error('version not initialised');
    return version;
  };
  const decisionInput = (overrides: Partial<NewPolicyDecisionInput> = {}) =>
    newPolicyDecision(
      {
        operationId: newId(),
        policyDefinitionId: fixtureVersion().policyDefinitionId,
        policyVersionId: fixtureVersion().id,
        subject: { type: 'work-order', id: newId() },
        inputs: { scope: { country: 'US', state: 'US-TX' }, context: { trade: 'plumbing' } },
        outcome: 'deny',
        reasonCodes: ['POLICY_UNRESOLVED'],
        evaluatedAt: new Date(),
        serviceVersion: '1.2.3',
        requestId: newId(),
        correlationId: newId(),
        causationId: null,
        actor: newUser(),
        ...overrides,
      },
      TEST_REGISTRY,
    );
  const rowsOf = async (operationId: string): Promise<number> =>
    (
      await adm().rows<{ n: number }>(
        'SELECT count(*)::int AS n FROM risk.policy_decisions WHERE operation_id = $1',
        [operationId],
      )
    )[0]?.n ?? -1;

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
    const definition = await registerPolicy(database);
    await createDraft(database, definition.id);
    version = await createDraft(database, definition.id, {
      scope: { geography: { country: 'US' } },
    });
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('AC-03: a decision round-trips with its policy name and v<n> read by join', async () => {
    const id = newId();
    const input = decisionInput({ id, actor: SYSTEM_ACTOR, requestId: null, causationId: newId() });
    const appended = await db().transaction((tx) => repository.append(tx, input));
    expect(appended.outcome).toBe('recorded');
    expect(appended.decision).toMatchObject({
      id,
      operationId: input.operationId,
      policyDefinitionId: fixtureVersion().policyDefinitionId,
      policyVersionId: fixtureVersion().id,
      policyName: fixtureVersion().policyName,
      policyVersion: 'v2',
      subject: input.subject,
      inputs: { scope: { country: 'US', state: 'US-TX' }, context: { trade: 'plumbing' } },
      outcome: 'deny',
      reasonCodes: ['POLICY_UNRESOLVED'],
      evaluatedAt: input.evaluatedAt,
      serviceVersion: '1.2.3',
      requestId: null,
      correlationId: input.correlationId,
      causationId: input.causationId,
      actor: SYSTEM_ACTOR,
    });
    expect(appended.decision.recordedAt).toBeInstanceOf(Date);
    expect(Object.isFrozen(appended.decision.inputs.scope)).toBe(true);
    expect(await db().transaction((tx) => repository.load(tx, id))).toEqual(appended.decision);
  });

  test('a context of null and several reason codes are stored as given', async () => {
    const input = decisionInput({
      inputs: { scope: {}, context: null },
      outcome: 'review',
      reasonCodes: ['LIMIT_EXCEEDED', 'MANUAL_REVIEW'],
    });
    const { decision } = await db().transaction((tx) => repository.append(tx, input));
    expect(decision.inputs).toEqual({ scope: {}, context: null });
    expect(decision.reasonCodes).toEqual(['LIMIT_EXCEEDED', 'MANUAL_REVIEW']);
    expect(decision.outcome).toBe('review');
  });

  test('AC-09: a repeat of an operation identifier returns the stored decision; one row remains', async () => {
    const first = decisionInput();
    const recorded = await db().transaction((tx) => repository.append(tx, first));
    const repeat = decisionInput({
      operationId: first.operationId,
      outcome: 'allow',
      reasonCodes: ['OTHER_REASON'],
    });
    const again = await db().transaction((tx) => repository.append(tx, repeat));
    expect(again.outcome).toBe('already-recorded');
    expect(again.decision).toEqual(recorded.decision);
    expect(await rowsOf(first.operationId)).toBe(1);
  });

  test('AC-09: concurrent appends of one operation: one records, the other reads the stored decision', async () => {
    const input = decisionInput();
    const [a, b] = await contend(
      db(),
      (tx) => repository.append(tx, input),
      (tx) => repository.append(tx, decisionInput({ operationId: input.operationId })),
      (sql) => sql === INSERT_DECISION_SQL,
    );
    if (!a.ok || !b.ok) throw new Error('both appends should settle');
    expect(a.value.outcome).toBe('recorded');
    expect(b.value.outcome).toBe('already-recorded');
    expect(b.value.decision).toEqual(a.value.decision);
    expect(await rowsOf(input.operationId)).toBe(1);
  });

  test('AC-09: concurrent repeats carrying one caller-supplied id: one records, the other reads it', async () => {
    // without an arbiter on the primary key, a repeat whose arbiter pre-check ran before the first
    // insert's index entry existed failed on policy_decisions_pkey (review finding of FIX-RISK-001)
    const pairs = 60;
    const results = await Promise.all(
      Array.from({ length: pairs }, async () => {
        const input = decisionInput({ id: newId() });
        const settled = await Promise.allSettled([
          db().transaction((tx) => repository.append(tx, input)),
          db().transaction((tx) => repository.append(tx, input)),
        ]);
        return { input, settled };
      }),
    );
    const failures = results.flatMap(({ settled }) =>
      settled.flatMap((outcome) =>
        outcome.status === 'rejected'
          ? [constraintOf(outcome.reason) ?? String(outcome.reason)]
          : [],
      ),
    );
    expect(failures).toEqual([]);
    for (const { input, settled } of results) {
      const outcomes = settled.map((outcome) =>
        outcome.status === 'fulfilled' ? outcome.value.outcome : 'rejected',
      );
      expect(outcomes.sort()).toEqual(['already-recorded', 'recorded']);
      expect(await rowsOf(input.operationId)).toBe(1);
    }
  });

  test('AC-09: a caller-supplied id already used by another operation is RISK_WRITE_REJECTED', async () => {
    const { decision } = await db().transaction((tx) => repository.append(tx, decisionInput()));
    const other = decisionInput({ id: decision.id });
    const error = await appRejection(db().transaction((tx) => repository.append(tx, other)));
    expect(error.code).toBe('RISK_WRITE_REJECTED');
    expect(await rowsOf(other.operationId)).toBe(0);
  });

  test.each([
    ['a registry id stored as a user', { type: 'user', id: ANONYMOUS_ID }, 'ACTOR_USER_REGISTERED'],
    ['an unregistered system id', { type: 'system', id: SYSTEM_ID }, 'ACTOR_SYSTEM_UNREGISTERED'],
  ] as const)(
    'the default repository refuses %s as the actor (D10)',
    async (_case, actor, code) => {
      const input = { ...decisionInput(), actor };
      const error = await rejection(
        db().transaction((tx) => defaultDecisionRepository.append(tx, input)),
      );
      expect(error).toBeInstanceOf(TypeError);
      expect(String(error)).toContain(code);
      expect(String(error)).not.toContain(actor.id);
      expect(await rowsOf(input.operationId)).toBe(0);
    },
  );

  test('AC-09: a raw duplicate operation identifier is refused by the unique constraint', async () => {
    const { decision } = await db().transaction((tx) => repository.append(tx, decisionInput()));
    const error = await appRejection(
      db().transaction((tx) =>
        write(
          tx,
          'INSERT INTO risk.policy_decisions (operation_id, policy_definition_id, policy_version_id, subject_type, subject_id, inputs_scope, inputs_context, outcome, reason_codes, evaluated_at, service_version, correlation_id, actor_type, actor_id) SELECT operation_id, policy_definition_id, policy_version_id, subject_type, subject_id, inputs_scope, inputs_context, outcome, reason_codes, evaluated_at, service_version, correlation_id, actor_type, actor_id FROM risk.policy_decisions WHERE id = $1',
          [decision.id],
        ),
      ),
    );
    expect(error.code).toBe('RISK_WRITE_REJECTED');
    expect(constraintOf(error)).toBe('policy_decisions_operation_id_key');
    expect(await rowsOf(decision.operationId)).toBe(1);
  });

  test('AC-09: a decision row is never updated (policy_decisions_append_only)', async () => {
    const { decision } = await db().transaction((tx) => repository.append(tx, decisionInput()));
    const error = await appRejection(
      db().transaction((tx) =>
        write(tx, "UPDATE risk.policy_decisions SET outcome = 'allow' WHERE id = $1", [
          decision.id,
        ]),
      ),
    );
    expect(error.code).toBe('RISK_WRITE_REJECTED');
    expect(constraintOf(error)).toBe('policy_decisions_append_only');
    expect(await db().transaction((tx) => repository.load(tx, decision.id))).toEqual(decision);
  });

  test('a decision naming a version of another policy is RISK_WRITE_REJECTED (D8)', async () => {
    const other = await registerPolicy(db());
    const error = await appRejection(
      db().transaction((tx) =>
        repository.append(tx, decisionInput({ policyDefinitionId: other.id })),
      ),
    );
    expect(error.code).toBe('RISK_WRITE_REJECTED');
    expect(constraintOf(error)).toBe('policy_decisions_policy_version_fkey');
  });

  test('load is undefined for an unknown decision', async () => {
    expect(await db().transaction((tx) => repository.load(tx, newId()))).toBeUndefined();
  });

  test('FIX-RISK-002 D9: findByOperationId returns the decision of the operation, or undefined', async () => {
    const input = decisionInput();
    const { decision } = await db().transaction((tx) => repository.append(tx, input));
    expect(
      await db().transaction((tx) =>
        repository.findByOperationId(tx, input.operationId.toUpperCase()),
      ),
    ).toEqual(decision);
    expect(
      await db().transaction((tx) => repository.findByOperationId(tx, newId())),
    ).toBeUndefined();
    await expect(
      db().transaction((tx) => repository.findByOperationId(tx, 'not-a-uuid')),
    ).rejects.toThrow('findByOperationId: operationId must be a uuid');
  });
});
