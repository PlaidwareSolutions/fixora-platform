import type { Database, Transaction } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { RESERVED_LOG_KEYS } from '@fixora/platform-observability';
import { definePolicy, unresolved } from '@fixora/platform-policy';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type {
  PolicyVersionAggregate,
  PolicyVersionState,
} from '../../domain/aggregates/policy-version.js';
import type { PolicyVersionRepository } from '../../domain/aggregates/policy-version-repository.js';
import { PolicyScope } from '../../domain/value-objects/policy-scope.js';
import {
  type DeclaredDefinition,
  type LifecycleHarness,
  REASON,
  STATE_SCOPE,
  activeThroughLifecycle,
  approvedThroughLifecycle,
  declaredDefinition,
  expectedOf,
  lifecycleHarness,
} from './lifecycle.test-support.js';
import {
  SYSTEM_ACTOR,
  SYSTEM_ID,
  changesOf,
  daysFromNow,
  newUser,
  policyVersionRepository,
} from './policy-fixtures.test-support.js';
import {
  appRejection,
  connectTestDatabase,
  constraintOf,
  newId,
  newPolicyName,
  recordingTransaction,
} from './risk.test-support.js';

/**
 * The `PolicyVersion` lifecycle against a real PostgreSQL (FIX-RISK-003 decisions D2 to D9, D11,
 * D14 and D15; AC-01, AC-02, AC-05, AC-06 and AC-07 through the lifecycle): the functions FIX-RISK-002
 * will call, built over the real repositories with `TEST_REGISTRY`, a memory log sink and a memory
 * telemetry exporter. Each refusal leaves every row as it was (state, window, version and
 * `updated_at`), writes one `warn` line with the D15 fields only and counts once. The activation
 * that closes a predecessor commits both writes or neither: a fault injected after the
 * predecessor write (a real `VERSION_CONFLICT` on the target, committed by a second connection)
 * rolls the predecessor back. Every test creates its own policies; windows start in the future,
 * because the lifecycle refuses a back-dated activation.
 */

/** What a refusal line may carry besides the structural keys (D15). */
const REFUSAL_FIELDS = new Set(['error_code', 'operation', 'policy_name', 'policy_version_id']);

/** The persisted fields an illegal operation must leave as they were. */
function rowOf(version: PolicyVersionAggregate | undefined) {
  if (version === undefined) throw new Error('the version should exist');
  return {
    state: version.state,
    effectiveFrom: version.effectiveFrom?.toISOString() ?? null,
    effectiveTo: version.effectiveTo?.toISOString() ?? null,
    version: version.version,
    updatedAt: version.updatedAt.toISOString(),
    conditions: version.conditions,
  };
}

describe('FIX-RISK-003 PolicyVersion lifecycle against a real PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const inTx = <T>(fn: (tx: Transaction) => Promise<T>): Promise<T> => db().transaction(fn);
  const loadVersion = (id: string) => inTx((tx) => policyVersionRepository.load(tx, id));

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

  /** One refusal: one `warn` line with the D15 fields only, and one counter recording. */
  const expectOneRefusal = (
    harness: LifecycleHarness,
    operation: string,
    code: string,
    fields: { policy_name?: string; policy_version_id?: string } = {},
  ) => {
    const lines = harness.refusals();
    expect(lines).toHaveLength(1);
    const line = lines[0];
    if (line === undefined) throw new Error('no refusal line');
    expect(line.level).toBe('warn');
    expect(line.error_code).toBe(code);
    expect(line.operation).toBe(operation);
    for (const [key, value] of Object.entries(fields)) expect(line[key]).toBe(value);
    for (const key of Object.keys(line)) {
      if (!RESERVED_LOG_KEYS.has(key)) expect(REFUSAL_FIELDS.has(key)).toBe(true);
    }
    expect(JSON.stringify(line)).not.toContain(REASON);
    expect(harness.refusalCounts()).toEqual([`${operation}/${code}`]);
  };

  /** A version of a fresh declared policy in `state`, reached through the lifecycle. */
  const versionIn = async (
    harness: LifecycleHarness,
    state: PolicyVersionState,
  ): Promise<{ definition: DeclaredDefinition; version: PolicyVersionAggregate }> => {
    const definition = await declaredDefinition(db());
    const creator = newUser();
    const created = await inTx((tx) =>
      harness.versions.createDraft(tx, {
        declared: [definition.declared],
        policyName: definition.declared.name,
        scope: STATE_SCOPE,
        conditions: { limit: 3 },
        createdBy: creator,
        at: new Date(),
      }),
    );
    if (state === 'DRAFT') return { definition, version: created.version };
    const validated = await inTx((tx) =>
      harness.versions.validate(tx, {
        expected: expectedOf(created.version),
        actor: creator,
        at: new Date(),
        definition: definition.declared,
      }),
    );
    if (state === 'VALIDATED') return { definition, version: validated.version };
    const approved = await inTx((tx) =>
      harness.versions.approve(tx, {
        expected: expectedOf(validated.version),
        approver: newUser(),
        at: new Date(),
        reason: REASON,
        environment: 'production',
        approverIsSoleHolder: false,
      }),
    );
    if (state === 'APPROVED') return { definition, version: approved.version };
    const active = await inTx((tx) =>
      harness.versions.activate(tx, {
        environment: 'development' as const,
        expected: expectedOf(approved.version),
        actor: newUser(),
        at: new Date(),
        reason: REASON,
        effectiveFrom: daysFromNow(1),
      }),
    );
    if (state === 'ACTIVE') return { definition, version: active.version };
    const retired = await inTx((tx) =>
      harness.versions.retire(tx, {
        expected: expectedOf(active.version),
        actor: newUser(),
        at: new Date(),
        reason: REASON,
      }),
    );
    return { definition, version: retired.version };
  };

  type Operation = 'validate' | 'approve' | 'activate' | 'retire' | 'abandon';

  const attempt = (
    harness: LifecycleHarness,
    operation: Operation,
    definition: DeclaredDefinition,
    version: PolicyVersionAggregate,
  ) =>
    inTx((tx) => {
      const base = { expected: expectedOf(version), at: new Date() };
      switch (operation) {
        case 'validate':
          return harness.versions.validate(tx, {
            ...base,
            actor: newUser(),
            definition: definition.declared,
          });
        case 'approve':
          return harness.versions.approve(tx, {
            ...base,
            approver: newUser(),
            reason: REASON,
            environment: 'staging',
            approverIsSoleHolder: false,
          });
        case 'activate':
          return harness.versions.activate(tx, {
            environment: 'development' as const,
            ...base,
            actor: newUser(),
            reason: REASON,
            effectiveFrom: daysFromNow(2),
          });
        case 'retire':
          return harness.versions.retire(tx, { ...base, actor: newUser(), reason: REASON });
        case 'abandon':
          return harness.versions.abandon(tx, { ...base, actor: newUser(), reason: REASON });
      }
    });

  test('the PE-12 path DRAFT -> VALIDATED -> APPROVED -> ACTIVE -> RETIRED, each with its record', async () => {
    const harness = lifecycleHarness();
    const definition = await declaredDefinition(db());
    const creator = newUser();
    const approver = newUser();
    const at = new Date();
    const created = await inTx((tx) =>
      harness.versions.createDraft(tx, {
        declared: [definition.declared],
        policyName: definition.declared.name,
        scope: STATE_SCOPE,
        conditions: { limit: 3 },
        createdBy: creator,
        at,
      }),
    );
    expect(created.version.state).toBe('DRAFT');
    expect(created.record).toMatchObject({
      operation: 'create',
      policyName: definition.declared.name,
      policyVersion: 'v1',
      versionId: created.version.id,
      before: null,
      after: 'DRAFT',
      reason: null,
      actor: creator,
    });
    expect(Object.isFrozen(created.record)).toBe(true);
    const validated = await inTx((tx) =>
      harness.versions.validate(tx, {
        expected: expectedOf(created.version),
        actor: creator,
        at,
        definition: definition.declared,
      }),
    );
    expect(validated.version.state).toBe('VALIDATED');
    expect(validated.record).toMatchObject({
      before: 'DRAFT',
      after: 'VALIDATED',
      placeholders: [],
    });
    const approved = await inTx((tx) =>
      harness.versions.approve(tx, {
        expected: expectedOf(validated.version),
        approver,
        at,
        reason: REASON,
        environment: 'production',
        approverIsSoleHolder: false,
      }),
    );
    expect(approved.version).toMatchObject({ state: 'APPROVED', approvedBy: approver });
    expect(approved.record).toMatchObject({
      after: 'APPROVED',
      reason: REASON,
      selfApproval: false,
    });
    const from = daysFromNow(1);
    const activated = await inTx((tx) =>
      harness.versions.activate(tx, {
        environment: 'development' as const,
        expected: expectedOf(approved.version),
        actor: approver,
        at: new Date(),
        reason: REASON,
        effectiveFrom: from,
      }),
    );
    expect(activated.version).toMatchObject({
      state: 'ACTIVE',
      effectiveFrom: from,
      effectiveTo: null,
    });
    expect(activated.version.activatedAt).not.toBeNull();
    expect(activated.record.closedPredecessor).toBeUndefined();
    const retired = await inTx((tx) =>
      harness.versions.retire(tx, {
        expected: expectedOf(activated.version),
        actor: approver,
        at: new Date(),
        reason: REASON,
      }),
    );
    expect(retired.version).toMatchObject({
      state: 'RETIRED',
      effectiveFrom: from,
      effectiveTo: null,
    });
    expect(retired.record).toMatchObject({
      operation: 'retire',
      before: 'ACTIVE',
      after: 'RETIRED',
    });
    expect(harness.refusals()).toEqual([]);
    expect(harness.refusalCounts()).toEqual([]);
  });

  describe('AC-01: an illegal operation is refused and leaves the row unchanged', () => {
    test.each([
      ['DRAFT', 'approve'],
      ['DRAFT', 'activate'],
      ['DRAFT', 'retire'],
      ['VALIDATED', 'validate'],
      ['VALIDATED', 'activate'],
      ['APPROVED', 'approve'],
      ['APPROVED', 'retire'],
      ['ACTIVE', 'activate'],
      ['ACTIVE', 'abandon'],
      ['ACTIVE', 'approve'],
      ['RETIRED', 'activate'],
      ['RETIRED', 'retire'],
      ['RETIRED', 'abandon'],
      ['RETIRED', 'validate'],
    ] as const)('%s -%s-> is POLICY_VERSION_TRANSITION_INVALID', async (state, operation) => {
      const harness = lifecycleHarness();
      const { definition, version } = await versionIn(harness, state);
      harness.clear();
      const before = rowOf(await loadVersion(version.id));
      const error = await appRejection(attempt(harness, operation, definition, version));
      expect(error.code).toBe('POLICY_VERSION_TRANSITION_INVALID');
      expect(error.details).toEqual({ from: state, operation });
      expect(rowOf(await loadVersion(version.id))).toEqual(before);
      expectOneRefusal(harness, operation, 'POLICY_VERSION_TRANSITION_INVALID', {
        policy_name: definition.declared.name,
        policy_version_id: version.id,
      });
    });

    test('a RETIRED version is never reactivated, whatever window is asked', async () => {
      const harness = lifecycleHarness();
      const { version } = await versionIn(harness, 'RETIRED');
      const error = await appRejection(
        inTx((tx) =>
          harness.versions.activate(tx, {
            environment: 'development' as const,
            expected: expectedOf(version),
            actor: newUser(),
            at: new Date(),
            reason: REASON,
            effectiveFrom: daysFromNow(30),
            effectiveTo: daysFromNow(40),
          }),
        ),
      );
      expect(error.code).toBe('POLICY_VERSION_TRANSITION_INVALID');
      expect((await loadVersion(version.id))?.state).toBe('RETIRED');
    });

    test('abandon from DRAFT, VALIDATED and APPROVED retires a never-active version', async () => {
      const harness = lifecycleHarness();
      for (const state of ['DRAFT', 'VALIDATED', 'APPROVED'] as const) {
        const { definition, version } = await versionIn(harness, state);
        const abandoned = await attempt(harness, 'abandon', definition, version);
        expect(abandoned.version).toMatchObject({ state: 'RETIRED', activatedAt: null });
        expect(abandoned.record).toMatchObject({
          operation: 'abandon',
          before: state,
          after: 'RETIRED',
        });
      }
      expect(harness.refusals()).toEqual([]);
    });
  });

  describe('AC-02: content is fixed after DRAFT, and rollback is a new version', () => {
    test('an edit of a DRAFT changes or adds values and bumps the version', async () => {
      const harness = lifecycleHarness();
      const { version } = await versionIn(harness, 'DRAFT');
      const edited = await inTx((tx) =>
        harness.versions.editDraft(tx, {
          expected: expectedOf(version),
          actor: version.createdBy,
          at: new Date(),
          conditions: { limit: 7 },
        }),
      );
      expect(edited.version.conditions).toEqual({ limit: 7 });
      expect(edited.version.version).toBe(version.version + 1);
      expect(edited.record).toMatchObject({ operation: 'edit', before: 'DRAFT', after: 'DRAFT' });
    });

    test('an edit of a DRAFT by anyone but its creator is RISK_ACTOR_NOT_PERMITTED and the row is unchanged (PE-19)', async () => {
      const harness = lifecycleHarness();
      const { definition, version } = await versionIn(harness, 'DRAFT');
      harness.clear();
      const before = rowOf(await loadVersion(version.id));
      const error = await appRejection(
        inTx((tx) =>
          harness.versions.editDraft(tx, {
            expected: expectedOf(version),
            actor: newUser(),
            at: new Date(),
            conditions: { limit: 9 },
          }),
        ),
      );
      expect(error.code).toBe('RISK_ACTOR_NOT_PERMITTED');
      expect(error.details).toEqual({ operation: 'edit', actorType: 'user' });
      expect(rowOf(await loadVersion(version.id))).toEqual(before);
      expectOneRefusal(harness, 'edit', 'RISK_ACTOR_NOT_PERMITTED', {
        policy_name: definition.declared.name,
        policy_version_id: version.id,
      });
    });

    test('rollback of a never-approved version by anyone but its creator is RISK_ACTOR_NOT_PERMITTED; its creator may (PE-19)', async () => {
      const harness = lifecycleHarness();
      const { version } = await versionIn(harness, 'VALIDATED');
      harness.clear();
      const before = rowOf(await loadVersion(version.id));
      const error = await appRejection(
        inTx((tx) =>
          harness.versions.rollback(tx, {
            sourceId: version.id,
            createdBy: newUser(),
            at: new Date(),
          }),
        ),
      );
      expect(error.code).toBe('RISK_ACTOR_NOT_PERMITTED');
      expect(error.details).toEqual({ operation: 'create', actorType: 'user' });
      expect(rowOf(await loadVersion(version.id))).toEqual(before);
      expect(harness.refusalCounts()).toEqual(['create/RISK_ACTOR_NOT_PERMITTED']);
      const rolled = await inTx((tx) =>
        harness.versions.rollback(tx, {
          sourceId: version.id,
          createdBy: version.createdBy,
          at: new Date(),
        }),
      );
      expect(rolled.version).toMatchObject({
        state: 'DRAFT',
        label: `v${String(version.versionNumber + 1)}`,
        createdBy: version.createdBy,
      });
    });

    test.each(['VALIDATED', 'APPROVED', 'ACTIVE', 'RETIRED'] as const)(
      'an edit of a %s version is POLICY_VERSION_IMMUTABLE and the row is unchanged',
      async (state) => {
        const harness = lifecycleHarness();
        const { definition, version } = await versionIn(harness, state);
        harness.clear();
        const before = rowOf(await loadVersion(version.id));
        const error = await appRejection(
          inTx((tx) =>
            harness.versions.editDraft(tx, {
              expected: expectedOf(version),
              actor: newUser(),
              at: new Date(),
              conditions: { limit: 9 },
            }),
          ),
        );
        expect(error.code).toBe('POLICY_VERSION_IMMUTABLE');
        expect(rowOf(await loadVersion(version.id))).toEqual(before);
        expectOneRefusal(harness, 'edit', 'POLICY_VERSION_IMMUTABLE', {
          policy_name: definition.declared.name,
        });
      },
    );

    test('the database refuses the same edit through the raw repository (policy_conditions_immutable)', async () => {
      const harness = lifecycleHarness();
      const { version } = await versionIn(harness, 'VALIDATED');
      const error = await appRejection(
        inTx((tx) =>
          policyVersionRepository.replaceDraftConditions(tx, expectedOf(version), { limit: 9 }),
        ),
      );
      expect(error.code).toBe('RISK_WRITE_REJECTED');
      expect(constraintOf(error)).toBe('policy_conditions_immutable');
    });

    test('rollback of an ACTIVE version creates v<n+1> with its scope and values; the source is untouched', async () => {
      const harness = lifecycleHarness();
      const { definition, version } = await versionIn(harness, 'ACTIVE');
      const before = rowOf(await loadVersion(version.id));
      const author = newUser();
      const rolled = await inTx((tx) =>
        harness.versions.rollback(tx, { sourceId: version.id, createdBy: author, at: new Date() }),
      );
      expect(rolled.version).toMatchObject({
        state: 'DRAFT',
        label: `v${String(version.versionNumber + 1)}`,
        policyDefinitionId: definition.stored.id,
        conditions: version.conditions,
        createdBy: author,
        effectiveFrom: null,
        effectiveTo: null,
      });
      expect(PolicyScope.sameScope(rolled.version.scope, version.scope)).toBe(true);
      expect(rolled.record).toMatchObject({ operation: 'create', before: null, after: 'DRAFT' });
      expect(rowOf(await loadVersion(version.id))).toEqual(before);
    });
  });

  describe('creation, validation and approval refusals', () => {
    test('an undeclared policy is POLICY_NOT_DECLARED and its name is not logged', async () => {
      const harness = lifecycleHarness();
      const definition = await declaredDefinition(db());
      const statements: string[] = [];
      const name = newPolicyName('undeclared');
      const error = await appRejection(
        inTx((tx) =>
          harness.versions.createDraft(recordingTransaction(tx, statements), {
            declared: [definition.declared],
            policyName: name,
            scope: STATE_SCOPE,
            conditions: { limit: 3 },
            createdBy: newUser(),
            at: new Date(),
          }),
        ),
      );
      expect(error.code).toBe('POLICY_NOT_DECLARED');
      expect(statements).toEqual([]);
      expectOneRefusal(harness, 'create', 'POLICY_NOT_DECLARED');
      expect(JSON.stringify(harness.refusals())).not.toContain(name);
    });

    test('a declared but unregistered policy is POLICY_DEFINITION_NOT_FOUND', async () => {
      const harness = lifecycleHarness();
      const declared = definePolicy({
        name: newPolicyName('unregistered'),
        owner: 'trust-risk',
        description: 'Declared in code, never registered.',
        parameters: { limit: 'number' },
        reasons: ['WITHIN_LIMIT'],
        evaluate: () => ({ outcome: 'allow', reasons: ['WITHIN_LIMIT'] }),
      });
      const error = await appRejection(
        inTx((tx) =>
          harness.versions.createDraft(tx, {
            declared: [declared],
            policyName: declared.name,
            scope: STATE_SCOPE,
            conditions: { limit: 3 },
            createdBy: newUser(),
            at: new Date(),
          }),
        ),
      );
      expect(error.code).toBe('POLICY_DEFINITION_NOT_FOUND');
      expectOneRefusal(harness, 'create', 'POLICY_DEFINITION_NOT_FOUND', {
        policy_name: declared.name,
      });
    });

    test('an unknown version is POLICY_VERSION_NOT_FOUND', async () => {
      const harness = lifecycleHarness();
      const id = newId();
      const error = await appRejection(
        inTx((tx) =>
          harness.versions.retire(tx, {
            expected: { id, version: 1 },
            actor: newUser(),
            at: new Date(),
            reason: REASON,
          }),
        ),
      );
      expect(error.code).toBe('POLICY_VERSION_NOT_FOUND');
      expectOneRefusal(harness, 'retire', 'POLICY_VERSION_NOT_FOUND', { policy_version_id: id });
    });

    test('values that do not match the code definition are POLICY_VERSION_VALUES_INVALID and stay DRAFT', async () => {
      const harness = lifecycleHarness();
      const definition = await declaredDefinition(db());
      const creator = newUser();
      const created = await inTx((tx) =>
        harness.versions.createDraft(tx, {
          declared: [definition.declared],
          policyName: definition.declared.name,
          scope: STATE_SCOPE,
          conditions: { limit: 'three' },
          createdBy: creator,
          at: new Date(),
        }),
      );
      const error = await appRejection(
        inTx((tx) =>
          harness.versions.validate(tx, {
            expected: expectedOf(created.version),
            actor: creator,
            at: new Date(),
            definition: definition.declared,
          }),
        ),
      );
      expect(error.code).toBe('POLICY_VERSION_VALUES_INVALID');
      expect(error.details).toMatchObject({ reason: 'wrong-kind', parameters: ['limit'] });
      expect((await loadVersion(created.version.id))?.state).toBe('DRAFT');
      expect(JSON.stringify(harness.refusals())).not.toContain('three');
    });

    test('a governed placeholder validates and is listed in the record', async () => {
      const harness = lifecycleHarness();
      const definition = await declaredDefinition(db());
      const creator = newUser();
      const created = await inTx((tx) =>
        harness.versions.createDraft(tx, {
          declared: [definition.declared],
          policyName: definition.declared.name,
          scope: STATE_SCOPE,
          conditions: { limit: unresolved('FD-09') },
          createdBy: creator,
          at: new Date(),
        }),
      );
      const validated = await inTx((tx) =>
        harness.versions.validate(tx, {
          expected: expectedOf(created.version),
          actor: creator,
          at: new Date(),
          definition: definition.declared,
        }),
      );
      expect(validated.record.placeholders).toEqual([{ parameter: 'limit', decision: 'FD-09' }]);
    });

    test('self-approval is refused outside Development and allowed for a Development sole holder', async () => {
      const harness = lifecycleHarness();
      const definition = await declaredDefinition(db());
      const creator = newUser();
      const { version } = await inTx(async (tx) => {
        const created = await harness.versions.createDraft(tx, {
          declared: [definition.declared],
          policyName: definition.declared.name,
          scope: STATE_SCOPE,
          conditions: { limit: 3 },
          createdBy: creator,
          at: new Date(),
        });
        return harness.versions.validate(tx, {
          expected: expectedOf(created.version),
          actor: creator,
          at: new Date(),
          definition: definition.declared,
        });
      });
      const approveAs = (environment: 'staging' | 'development', sole: boolean) =>
        inTx((tx) =>
          harness.versions.approve(tx, {
            expected: expectedOf(version),
            approver: creator,
            at: new Date(),
            reason: REASON,
            environment,
            approverIsSoleHolder: sole,
          }),
        );
      const staging = await appRejection(approveAs('staging', true));
      expect(staging.code).toBe('POLICY_APPROVAL_SEPARATION_REQUIRED');
      expect(staging.details).toEqual({ reason: 'self-approval-environment' });
      const notSole = await appRejection(approveAs('development', false));
      expect(notSole.details).toEqual({ reason: 'self-approval-not-sole-holder' });
      expect((await loadVersion(version.id))?.state).toBe('VALIDATED');
      const approved = await approveAs('development', true);
      expect(approved.version).toMatchObject({ state: 'APPROVED', approvedBy: creator });
      expect(approved.record.selfApproval).toBe(true);
    });
  });

  describe('D11: actors', () => {
    test.each(['activate', 'abandon', 'approve'] as const)(
      'a registered system actor may not %s: RISK_ACTOR_NOT_PERMITTED before any statement',
      async (operation) => {
        const harness = lifecycleHarness();
        const definition = await declaredDefinition(db());
        const version = await approvedThroughLifecycle(db(), harness, definition);
        harness.clear();
        const statements: string[] = [];
        const error = await appRejection(
          inTx((tx) => {
            const recorded = recordingTransaction(tx, statements);
            const base = { expected: expectedOf(version), at: new Date(), reason: REASON };
            if (operation === 'activate') {
              return harness.versions.activate(recorded, {
                environment: 'development' as const,
                ...base,
                actor: SYSTEM_ACTOR,
                effectiveFrom: daysFromNow(1),
              });
            }
            if (operation === 'abandon') {
              return harness.versions.abandon(recorded, { ...base, actor: SYSTEM_ACTOR });
            }
            return harness.versions.approve(recorded, {
              ...base,
              approver: SYSTEM_ACTOR,
              environment: 'staging',
              approverIsSoleHolder: false,
            });
          }),
        );
        expect(error.code).toBe('RISK_ACTOR_NOT_PERMITTED');
        expect(error.details).toEqual({ operation, actorType: 'system' });
        expect(statements).toEqual([]);
        expect(JSON.stringify(harness.refusals())).not.toContain(SYSTEM_ID);
        expect(harness.refusalCounts()).toEqual([`${operation}/RISK_ACTOR_NOT_PERMITTED`]);
      },
    );

    test('retire accepts a system actor only when the lifecycle lists it', async () => {
      const unlisted = lifecycleHarness();
      const listed = lifecycleHarness({ retireSystemActors: [SYSTEM_ID] });
      const definition = await declaredDefinition(db());
      const active = await activeThroughLifecycle(db(), unlisted, definition, daysFromNow(1));
      const retireAs = (harness: LifecycleHarness) =>
        inTx((tx) =>
          harness.versions.retire(tx, {
            expected: expectedOf(active),
            actor: SYSTEM_ACTOR,
            at: new Date(),
            reason: 'EFFECTIVE_WINDOW_CLOSED',
          }),
        );
      expect((await appRejection(retireAs(unlisted))).code).toBe('RISK_ACTOR_NOT_PERMITTED');
      const retired = await retireAs(listed);
      expect(retired.version.state).toBe('RETIRED');
      expect(retired.record.actor).toEqual(SYSTEM_ACTOR);
    });
  });

  describe('AC-05 and AC-06: effective dating and the predecessor close', () => {
    test('a back-dated start and an end not after the start are POLICY_EFFECTIVE_WINDOW_INVALID', async () => {
      const harness = lifecycleHarness();
      const definition = await declaredDefinition(db());
      const version = await approvedThroughLifecycle(db(), harness, definition);
      const activateWith = (effectiveFrom: Date, effectiveTo: Date | null) =>
        appRejection(
          inTx((tx) =>
            harness.versions.activate(tx, {
              environment: 'development' as const,
              expected: expectedOf(version),
              actor: newUser(),
              at: new Date(),
              reason: REASON,
              effectiveFrom,
              effectiveTo,
            }),
          ),
        );
      expect((await activateWith(daysFromNow(-1), null)).details).toEqual({ reason: 'back-dated' });
      const instant = daysFromNow(3);
      expect((await activateWith(instant, instant)).details).toEqual({
        reason: 'end-not-after-start',
      });
      expect((await loadVersion(version.id))?.state).toBe('APPROVED');
    });

    test('activation closes the open-ended predecessor at the new start; both commit together', async () => {
      const harness = lifecycleHarness();
      const definition = await declaredDefinition(db());
      const predecessor = await activeThroughLifecycle(db(), harness, definition, daysFromNow(1));
      const successor = await approvedThroughLifecycle(db(), harness, definition);
      const from = daysFromNow(5);
      const activated = await inTx((tx) =>
        harness.versions.activate(tx, {
          environment: 'development' as const,
          expected: expectedOf(successor),
          actor: newUser(),
          at: new Date(),
          reason: REASON,
          effectiveFrom: from,
        }),
      );
      expect(activated.record.closedPredecessor).toEqual({
        versionId: predecessor.id,
        policyVersion: predecessor.label,
        effectiveTo: from,
      });
      const closed = await loadVersion(predecessor.id);
      expect(closed).toMatchObject({ state: 'ACTIVE', effectiveTo: from });
      expect(closed?.version).toBe(predecessor.version + 1);
      expect(activated.version).toMatchObject({
        state: 'ACTIVE',
        effectiveFrom: from,
        effectiveTo: null,
      });
    });

    test('a fault after the predecessor write rolls the predecessor back (AC-06)', async () => {
      const harness0 = lifecycleHarness();
      const definition = await declaredDefinition(db());
      const predecessor = await activeThroughLifecycle(db(), harness0, definition, daysFromNow(1));
      const successor = await approvedThroughLifecycle(db(), harness0, definition);
      const before = rowOf(await loadVersion(predecessor.id));
      const saved: string[] = [];
      const faulty: PolicyVersionRepository = {
        ...policyVersionRepository,
        async save(tx, changes) {
          if (changes.id === successor.id) {
            // the predecessor write has run in this transaction; a second connection now commits a
            // change to the target, so the real versionedUpdate of the target is stale
            expect(saved).toEqual([predecessor.id]);
            const current = await loadVersion(successor.id);
            if (current === undefined) throw new Error('target missing');
            await inTx((other) => policyVersionRepository.save(other, changesOf(current)));
          }
          saved.push(changes.id);
          return policyVersionRepository.save(tx, changes);
        },
      };
      const harness = lifecycleHarness({ versions: faulty });
      const error = await appRejection(
        inTx((tx) =>
          harness.versions.activate(tx, {
            environment: 'development' as const,
            expected: expectedOf(successor),
            actor: newUser(),
            at: new Date(),
            reason: REASON,
            effectiveFrom: daysFromNow(5),
          }),
        ),
      );
      expect(error.code).toBe('VERSION_CONFLICT');
      expect(saved).toEqual([predecessor.id, successor.id]);
      expect(rowOf(await loadVersion(predecessor.id))).toEqual(before);
      expect((await loadVersion(successor.id))?.state).toBe('APPROVED');
      expectOneRefusal(harness, 'activate', 'VERSION_CONFLICT', {
        policy_name: definition.declared.name,
        policy_version_id: successor.id,
      });
    });

    test('an open-ended predecessor that starts later is POLICY_SCOPE_CONFLICT (predecessor-starts-later)', async () => {
      const harness = lifecycleHarness();
      const definition = await declaredDefinition(db());
      const later = await activeThroughLifecycle(db(), harness, definition, daysFromNow(10));
      const version = await approvedThroughLifecycle(db(), harness, definition);
      const laterBefore = rowOf(await loadVersion(later.id));
      const versionBefore = rowOf(await loadVersion(version.id));
      harness.clear();
      const error = await appRejection(
        inTx((tx) =>
          harness.versions.activate(tx, {
            environment: 'development' as const,
            expected: expectedOf(version),
            actor: newUser(),
            at: new Date(),
            reason: REASON,
            effectiveFrom: daysFromNow(2),
          }),
        ),
      );
      expect(error.code).toBe('POLICY_SCOPE_CONFLICT');
      expect(error.details).toEqual({
        rule: 'predecessor-starts-later',
        versions: [later.label, version.label],
      });
      expect(rowOf(await loadVersion(later.id))).toEqual(laterBefore);
      expect(rowOf(await loadVersion(version.id))).toEqual(versionBefore);
      expectOneRefusal(harness, 'activate', 'POLICY_SCOPE_CONFLICT');
    });

    test('a bounded predecessor overlapping the new window is POLICY_SCOPE_CONFLICT (exclusive-scope)', async () => {
      const harness = lifecycleHarness();
      const definition = await declaredDefinition(db());
      const bounded = await activeThroughLifecycle(
        db(),
        harness,
        definition,
        daysFromNow(1),
        daysFromNow(10),
      );
      const version = await approvedThroughLifecycle(db(), harness, definition);
      const boundedBefore = rowOf(await loadVersion(bounded.id));
      const error = await appRejection(
        inTx((tx) =>
          harness.versions.activate(tx, {
            environment: 'development' as const,
            expected: expectedOf(version),
            actor: newUser(),
            at: new Date(),
            reason: REASON,
            effectiveFrom: daysFromNow(5),
          }),
        ),
      );
      expect(error.code).toBe('POLICY_SCOPE_CONFLICT');
      expect(error.details).toEqual({
        rule: 'exclusive-scope',
        versions: [bounded.label, version.label],
      });
      expect(rowOf(await loadVersion(bounded.id))).toEqual(boundedBefore);
      expect((await loadVersion(version.id))?.state).toBe('APPROVED');
      // a window that starts where the bounded one ends is adjacent, not a conflict
      const adjacent = await inTx((tx) =>
        harness.versions.activate(tx, {
          environment: 'development' as const,
          expected: expectedOf(version),
          actor: newUser(),
          at: new Date(),
          reason: REASON,
          effectiveFrom: daysFromNow(10),
        }),
      );
      expect(adjacent.version.state).toBe('ACTIVE');
      expect(adjacent.record.closedPredecessor).toBeUndefined();
    });

    test('versions at another exact scope (a parent geography) are comparable and both stay ACTIVE', async () => {
      const harness = lifecycleHarness();
      const definition = await declaredDefinition(db());
      await activeThroughLifecycle(db(), harness, definition, daysFromNow(1));
      const parent = await activeThroughLifecycle(db(), harness, definition, daysFromNow(1), null, {
        geography: { country: 'US' },
      });
      expect(parent.state).toBe('ACTIVE');
      expect(harness.refusals()).toEqual([]);
    });
  });
});
