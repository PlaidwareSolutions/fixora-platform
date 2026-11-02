import type { Database, QueryParam, Transaction } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { isUnresolved } from '@fixora/platform-policy';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { newPolicyDecision } from '../../domain/aggregates/policy-decision.js';
import { newRetentionHold } from '../../domain/aggregates/retention-hold.js';
import { ANONYMOUS_ID } from '../../domain/value-objects/fixtures.test-support.js';
import { PolicyScope } from '../../domain/value-objects/policy-scope.js';
import { policyDefinitionRepository } from './policy-definition-repository.js';
import {
  SYSTEM_ACTOR,
  SYSTEM_ID,
  TEST_REGISTRY,
  activation,
  approve,
  approvedVersion,
  changesOf,
  createDraft,
  daysFromNow,
  newUser,
  policyDecisionRepository,
  policyVersionRepository as repository,
  registerPolicy,
  retentionHoldRepository,
  save,
} from './policy-fixtures.test-support.js';
import { policyVersionRepository as defaultVersionRepository } from './policy-version-repository.js';
import {
  appRejection,
  connectTestDatabase,
  constraintOf,
  newId,
  recordingTransaction,
  rejection,
  sqlstateOf,
} from './risk.test-support.js';
import { write } from './sql.js';

/**
 * The Policy version repository against a real PostgreSQL (FIX-RISK-001 AC-03, AC-04, AC-06 and
 * AC-08; decisions D3 to D6 and D11): the round trip with a governed placeholder kept as itself,
 * the stored geography path at every depth, the per-policy `v<n>` numbering, content fixed once a
 * version leaves `DRAFT`, the window after activation, and no row of the five tables ever deleted
 * or truncated. Every test creates its own policies under fresh names.
 */

const MARKET_ID = '7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const REGION_ID = '8b2c3d4e-5f6a-4b7c-9d8e-0f1a2b3c4d5e';

describe('FIX-RISK-001 PolicyVersionRepository against a real PostgreSQL', () => {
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
  const load = (id: string) => inTx((tx) => repository.load(tx, id));
  const raw = (sql: string, params: readonly QueryParam[]) => inTx((tx) => write(tx, sql, params));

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

  describe('round trip (AC-03)', () => {
    test('a draft with its values, window and system creator reads back equal, field by field', async () => {
      const definition = await registerPolicy(db());
      const id = newId();
      const from = daysFromNow(1);
      const to = daysFromNow(30);
      const created = await createDraft(db(), definition.id, {
        id,
        scope: { geography: { country: 'US', state: 'US-TX' } },
        conditions: {
          limit: 3,
          ratio: 0.25,
          enabled: true,
          label: 'standard',
          trades: ['plumbing', 'electrical'],
          threshold: { kind: 'unresolved', decision: 'FD-09' },
        },
        effectiveFrom: from,
        effectiveTo: to,
        createdBy: SYSTEM_ACTOR,
      });
      expect(created).toMatchObject({
        id,
        policyDefinitionId: definition.id,
        policyName: definition.name,
        versionNumber: 1,
        label: 'v1',
        scope: { geography: { country: 'US', state: 'US-TX' } },
        state: 'DRAFT',
        effectiveFrom: from,
        effectiveTo: to,
        createdBy: SYSTEM_ACTOR,
        approvedBy: null,
        approvedAt: null,
        activatedAt: null,
        retiredAt: null,
        version: 1,
      });
      expect(created.conditions).toEqual({
        limit: 3,
        ratio: 0.25,
        enabled: true,
        label: 'standard',
        trades: ['plumbing', 'electrical'],
        threshold: { kind: 'unresolved', decision: 'FD-09' },
      });
      // the placeholder is stored as itself and read back unchanged, never replaced by a default
      expect(isUnresolved(created.conditions.threshold)).toBe(true);
      expect(Object.isFrozen(created)).toBe(true);
      expect(Object.isFrozen(created.conditions)).toBe(true);
      expect(await load(id)).toEqual(created);
      expect(await inTx((tx) => repository.findByLabel(tx, definition.name, 'v1'))).toEqual(
        created,
      );
      const stored = await adm().rows<{ value: unknown }>(
        "SELECT value FROM risk.policy_conditions WHERE policy_version_id = $1 AND parameter_name = 'threshold'",
        [id],
      );
      expect(stored).toEqual([{ value: { kind: 'unresolved', decision: 'FD-09' } }]);
    });

    test('a version with no values reads back with an empty, frozen set', async () => {
      const definition = await registerPolicy(db());
      const created = await createDraft(db(), definition.id, { conditions: {} });
      expect(created.conditions).toEqual({});
      expect(await load(created.id)).toEqual(created);
    });

    test('an approval and the lifecycle timestamps round-trip through save', async () => {
      const definition = await registerPolicy(db());
      const approved = await approve(db(), await createDraft(db(), definition.id));
      expect(approved.state).toBe('APPROVED');
      expect(approved.approvedBy?.type).toBe('user');
      expect(approved.approvedAt).toBeInstanceOf(Date);
      expect(approved.version).toBe(3);
      expect(await load(approved.id)).toEqual(approved);
    });

    test('load, findByLabel and listByPolicyAndState answer an absent row with nothing', async () => {
      const definition = await registerPolicy(db());
      await inTx(async (tx) => {
        expect(await repository.load(tx, newId())).toBeUndefined();
        expect(await repository.findByLabel(tx, definition.name, 'v1')).toBeUndefined();
        expect(await repository.findByLabel(tx, definition.name, 'one')).toBeUndefined();
        expect(await repository.findByLabel(tx, definition.name, 'v99999999999')).toBeUndefined();
        expect(await repository.listByPolicyAndState(tx, definition.id, ['ACTIVE'])).toEqual([]);
        expect(await repository.listByPolicyAndState(tx, definition.id, [])).toEqual([]);
      });
    });

    test('listByPolicyAndState returns the versions in the given states by number', async () => {
      const definition = await registerPolicy(db());
      const first = await createDraft(db(), definition.id);
      const second = await approvedVersion(db(), definition.id, {
        geography: { country: 'US' },
      });
      const third = await createDraft(db(), definition.id, {
        scope: { geography: { country: 'CA' } },
      });
      const listed = await inTx((tx) =>
        repository.listByPolicyAndState(tx, definition.id, ['DRAFT', 'APPROVED']),
      );
      expect(listed.map((version) => version.id)).toEqual([first.id, second.id, third.id]);
      expect(listed[1]).toEqual(second);
      const approvedOnly = await inTx((tx) =>
        repository.listByPolicyAndState(tx, definition.id, ['APPROVED']),
      );
      expect(approvedOnly.map((version) => version.id)).toEqual([second.id]);
    });
  });

  describe('scope (AC-06, AC-07)', () => {
    test.each([
      ['Global', {}, []],
      ['country', { country: 'US' }, [{ level: 'country', id: 'US' }]],
      [
        'state',
        { country: 'US', state: 'US-TX' },
        [
          { level: 'country', id: 'US' },
          { level: 'state', id: 'US-TX' },
        ],
      ],
      [
        'market',
        { country: 'US', state: 'US-TX', market: MARKET_ID },
        [
          { level: 'country', id: 'US' },
          { level: 'state', id: 'US-TX' },
          { level: 'market', id: MARKET_ID },
        ],
      ],
      [
        'service region',
        {
          country: 'US',
          state: 'US-TX',
          market: MARKET_ID.toUpperCase(),
          serviceRegion: REGION_ID,
        },
        [
          { level: 'country', id: 'US' },
          { level: 'state', id: 'US-TX' },
          { level: 'market', id: MARKET_ID },
          { level: 'serviceRegion', id: REGION_ID },
        ],
      ],
    ])(
      'a version at %s depth reads back with its full stored path',
      async (_depth, geography, path) => {
        const definition = await registerPolicy(db());
        const created = await createDraft(db(), definition.id, { scope: { geography } });
        const loaded = await load(created.id);
        if (loaded === undefined) throw new Error('the version is missing');
        expect(PolicyScope.geographyPath(loaded.scope)).toEqual(path);
        expect(PolicyScope.sameScope(loaded.scope, PolicyScope.create({ geography }))).toBe(true);
      },
    );

    test('a malformed scope is POLICY_SCOPE_INVALID before any statement', async () => {
      const definition = await registerPolicy(db());
      const statements: string[] = [];
      const error = await appRejection(
        inTx((tx) =>
          repository.createDraft(recordingTransaction(tx, statements), {
            policyDefinitionId: definition.id,
            scope: { geography: { state: 'US-TX' } },
            conditions: {},
            effectiveFrom: null,
            effectiveTo: null,
            createdBy: newUser(),
          }),
        ),
      );
      expect(error.code).toBe('POLICY_SCOPE_INVALID');
      expect(error.details).toEqual({ reason: 'missing-ancestor' });
      expect(statements).toEqual([]);
    });
  });

  describe('numbering (AC-08)', () => {
    test('v1 to v3 across three scopes; after retiring v3 the next is v4, never a reused number', async () => {
      const definition = await registerPolicy(db());
      const versions = [
        await createDraft(db(), definition.id),
        await createDraft(db(), definition.id, { scope: { geography: { country: 'US' } } }),
        await createDraft(db(), definition.id, {
          scope: { geography: { country: 'US', state: 'US-TX' } },
        }),
      ];
      expect(versions.map((version) => version.label)).toEqual(['v1', 'v2', 'v3']);
      const third = versions[2];
      if (third === undefined) throw new Error('v3 is missing');
      await save(db(), third, { state: 'RETIRED', retiredAt: new Date() });
      const fourth = await createDraft(db(), definition.id, {
        scope: { geography: { country: 'US', state: 'US-TX' } },
      });
      expect(fourth.label).toBe('v4');
      const stored = await inTx((tx) => policyDefinitionRepository.findByName(tx, definition.name));
      expect(stored?.lastVersionNumber).toBe(4);
    });

    test('concurrent creates for one policy get distinct, consecutive numbers', async () => {
      const definition = await registerPolicy(db());
      const created = await Promise.all(
        Array.from({ length: 5 }, () => createDraft(db(), definition.id)),
      );
      expect(created.map((version) => version.versionNumber).sort()).toEqual([1, 2, 3, 4, 5]);
    });

    test('a rolled-back create rolls the counter back too', async () => {
      const definition = await registerPolicy(db());
      await createDraft(db(), definition.id);
      const failure = new Error('the unit of work fails after the create');
      const error = await rejection(
        inTx(async (tx) => {
          const draft = await repository.createDraft(tx, {
            policyDefinitionId: definition.id,
            scope: PolicyScope.GLOBAL,
            conditions: {},
            effectiveFrom: null,
            effectiveTo: null,
            createdBy: newUser(),
          });
          expect(draft.label).toBe('v2');
          throw failure;
        }),
      );
      expect(error).toBe(failure);
      expect((await createDraft(db(), definition.id)).label).toBe('v2');
    });

    test('a duplicate number by raw insert is refused by the unique constraint', async () => {
      const definition = await registerPolicy(db());
      await createDraft(db(), definition.id);
      const error = await appRejection(
        raw(
          "INSERT INTO risk.policy_versions (policy_definition_id, version_number, created_by_actor_type, created_by_actor_id) VALUES ($1, 1, 'user', $2)",
          [definition.id, newId()],
        ),
      );
      expect(error.code).toBe('RISK_WRITE_REJECTED');
      expect(constraintOf(error)).toBe('policy_versions_policy_definition_id_version_number_key');
    });

    test('a draft of an unknown policy is RISK_WRITE_REJECTED', async () => {
      const error = await appRejection(
        inTx((tx) =>
          repository.createDraft(tx, {
            policyDefinitionId: newId(),
            scope: PolicyScope.GLOBAL,
            conditions: {},
            effectiveFrom: null,
            effectiveTo: null,
            createdBy: newUser(),
          }),
        ),
      );
      expect(error.code).toBe('RISK_WRITE_REJECTED');
    });
  });

  describe('draft values and saves', () => {
    test('replaceDraftConditions changes and adds values by upsert and increments the version', async () => {
      const definition = await registerPolicy(db());
      const draft = await createDraft(db(), definition.id, {
        conditions: { limit: 3, label: 'standard' },
      });
      const replaced = await inTx((tx) =>
        repository.replaceDraftConditions(tx, draft, {
          limit: 5,
          threshold: { kind: 'unresolved', decision: 'FD-12' },
        }),
      );
      expect(replaced.version).toBe(2);
      // no value row is ever deleted (invariant 3): label stays
      expect(replaced.conditions).toEqual({
        label: 'standard',
        limit: 5,
        threshold: { kind: 'unresolved', decision: 'FD-12' },
      });
      expect(await load(draft.id)).toEqual(replaced);
    });

    test('a stale expected version is VERSION_CONFLICT and writes nothing', async () => {
      const definition = await registerPolicy(db());
      const draft = await createDraft(db(), definition.id, { conditions: { limit: 3 } });
      await inTx((tx) => repository.replaceDraftConditions(tx, draft, { limit: 4 }));
      const conflict = await appRejection(
        inTx((tx) => repository.replaceDraftConditions(tx, draft, { limit: 9 })),
      );
      expect(conflict.code).toBe('VERSION_CONFLICT');
      expect(conflict.details).toEqual({ current_version: 2 });
      const saveConflict = await appRejection(
        inTx((tx) => repository.save(tx, changesOf(draft, { state: 'VALIDATED' }))),
      );
      expect(saveConflict.code).toBe('VERSION_CONFLICT');
      const stored = await load(draft.id);
      expect(stored?.conditions).toEqual({ limit: 4 });
      expect(stored?.state).toBe('DRAFT');
    });

    test('a save of an id that was never stored is RISK_WRITE_REJECTED', async () => {
      const definition = await registerPolicy(db());
      const draft = await createDraft(db(), definition.id);
      const error = await appRejection(
        inTx((tx) => repository.save(tx, { ...changesOf(draft), id: newId() })),
      );
      expect(error.code).toBe('RISK_WRITE_REJECTED');
    });
  });

  describe('immutability after DRAFT (AC-04, PE-13)', () => {
    const validatedVersion = async () => {
      const definition = await registerPolicy(db());
      const draft = await createDraft(db(), definition.id, {
        scope: {
          geography: { country: 'US', state: 'US-TX', market: MARKET_ID, serviceRegion: REGION_ID },
        },
        conditions: { limit: 3 },
      });
      return save(db(), draft, { state: 'VALIDATED' });
    };

    test.each([
      ['policy_definition_id', 'uuid'],
      ['version_number', '99'],
      ['scope_country', "'CA'"],
      ['scope_state', "'US-CA'"],
      ['scope_market_id', 'uuid'],
      ['scope_service_region_id', 'uuid'],
      ['scope_trade_id', 'uuid'],
      ['created_by_actor_id', 'uuid'],
      ['created_by_actor_type', "'system'"],
      ['created_at', "now() - interval '1 day'"],
    ])('%s is fixed once the version has left DRAFT', async (column, value) => {
      const validated = await validatedVersion();
      let target = value;
      if (value === 'uuid') {
        target =
          column === 'policy_definition_id'
            ? `'${(await registerPolicy(db())).id}'`
            : `'${newId()}'`;
      }
      const error = await appRejection(
        raw(`UPDATE risk.policy_versions SET ${column} = ${target} WHERE id = $1`, [validated.id]),
      );
      expect(error.code).toBe('RISK_WRITE_REJECTED');
      expect(constraintOf(error)).toBe('policy_versions_content_immutable');
      expect(await load(validated.id)).toEqual(validated);
    });

    test('a value can be neither changed nor added once the version has left DRAFT', async () => {
      const validated = await validatedVersion();
      const changed = await appRejection(
        raw("UPDATE risk.policy_conditions SET value = '9'::jsonb WHERE policy_version_id = $1", [
          validated.id,
        ]),
      );
      expect(constraintOf(changed)).toBe('policy_conditions_immutable');
      const added = await appRejection(
        raw(
          "INSERT INTO risk.policy_conditions (policy_version_id, parameter_name, value) VALUES ($1, 'extra', '1'::jsonb)",
          [validated.id],
        ),
      );
      expect(constraintOf(added)).toBe('policy_conditions_immutable');
      const replaced = await appRejection(
        inTx((tx) => repository.replaceDraftConditions(tx, validated, { limit: 9 })),
      );
      expect(replaced.code).toBe('RISK_WRITE_REJECTED');
      expect(constraintOf(replaced)).toBe('policy_conditions_immutable');
      expect(await load(validated.id)).toEqual(validated);
    });

    test('replaceDraftConditions with no values is refused too once the version has left DRAFT', async () => {
      const validated = await validatedVersion();
      const error = await appRejection(
        inTx((tx) => repository.replaceDraftConditions(tx, validated, {})),
      );
      expect(error.code).toBe('RISK_WRITE_REJECTED');
      expect(constraintOf(error)).toBe('policy_conditions_immutable');
      expect(await load(validated.id)).toEqual(validated);
      // a DRAFT still accepts an empty replacement, which only increments its version
      const definition = await registerPolicy(db());
      const draft = await createDraft(db(), definition.id);
      const touched = await inTx((tx) => repository.replaceDraftConditions(tx, draft, {}));
      expect(touched).toMatchObject({ state: 'DRAFT', version: 2, conditions: draft.conditions });
    });

    test.each([
      ['APPROVED', 'cleared', false, null],
      ['APPROVED', 'replaced', false, 'other'],
      ['ACTIVE', 'cleared', true, null],
      ['ACTIVE', 'replaced', true, 'creator'],
    ] as const)(
      'the approval of an %s version cannot be %s (policy_versions_approval_immutable)',
      async (_state, _change, activate, approver) => {
        const definition = await registerPolicy(db());
        const creator = newUser();
        const draft = await createDraft(db(), definition.id, { createdBy: creator });
        let target = await approve(db(), draft);
        if (activate) {
          target = await inTx((tx) => repository.save(tx, activation(target, daysFromNow(-1))));
        }
        const approval =
          approver === null
            ? null
            : { approvedBy: approver === 'creator' ? creator : newUser(), approvedAt: new Date() };
        const error = await appRejection(
          inTx((tx) => repository.save(tx, changesOf(target, { approval }))),
        );
        expect(error.code).toBe('RISK_WRITE_REJECTED');
        expect(constraintOf(error)).toBe('policy_versions_approval_immutable');
        const rawError = await appRejection(
          raw(
            "UPDATE risk.policy_versions SET approved_at = approved_at - interval '1 day' WHERE id = $1",
            [target.id],
          ),
        );
        expect(constraintOf(rawError)).toBe('policy_versions_approval_immutable');
        expect(await load(target.id)).toEqual(target);
        // a save that carries the approval unchanged, here the retirement, still succeeds
        const retired = await save(db(), target, { state: 'RETIRED', retiredAt: new Date() });
        expect(retired).toMatchObject({
          approvedBy: target.approvedBy,
          approvedAt: target.approvedAt,
        });
      },
    );

    test('a version that has left DRAFT never returns to it', async () => {
      const validated = await validatedVersion();
      const error = await appRejection(
        inTx((tx) => repository.save(tx, changesOf(validated, { state: 'DRAFT' }))),
      );
      expect(error.code).toBe('RISK_WRITE_REJECTED');
      expect(constraintOf(error)).toBe('policy_versions_draft_not_reopened');
      expect((await load(validated.id))?.state).toBe('VALIDATED');
    });

    test('the window may be set until the first activation (PE-13, PE-16)', async () => {
      const validated = await validatedVersion();
      const from = daysFromNow(2);
      const to = daysFromNow(9);
      const scheduled = await save(db(), validated, { effectiveFrom: from, effectiveTo: to });
      expect(scheduled).toMatchObject({ effectiveFrom: from, effectiveTo: to, version: 3 });
    });
  });

  describe('the window after activation (AC-04, PE-13, PE-16)', () => {
    const activeWithEnd = async () => {
      const definition = await registerPolicy(db());
      const approved = await approvedVersion(db(), definition.id);
      return inTx((tx) =>
        repository.save(tx, activation(approved, daysFromNow(-1), daysFromNow(10))),
      );
    };

    test.each([
      ['a later effective_from', { effectiveFrom: daysFromNow(1) }],
      ['an earlier effective_from', { effectiveFrom: daysFromNow(-2) }],
      ['a longer effective_to', { effectiveTo: daysFromNow(20) }],
      ['a cleared effective_to', { effectiveTo: null }],
      ['a new activation time', { activatedAt: daysFromNow(1) }],
    ])('%s is refused with policy_versions_window_immutable', async (_case, patch) => {
      const active = await activeWithEnd();
      const error = await appRejection(inTx((tx) => repository.save(tx, changesOf(active, patch))));
      expect(error.code).toBe('RISK_WRITE_REJECTED');
      expect(constraintOf(error)).toBe('policy_versions_window_immutable');
      expect(await load(active.id)).toEqual(active);
    });

    test('a shortened effective_to and a state change succeed', async () => {
      const active = await activeWithEnd();
      const [shorter, shortest] = [daysFromNow(5), daysFromNow(4)];
      const shortened = await save(db(), active, { effectiveTo: shorter });
      expect(shortened.effectiveTo).toEqual(shorter);
      const retired = await save(db(), shortened, {
        state: 'RETIRED',
        retiredAt: new Date(),
        effectiveTo: shortest,
      });
      expect(retired).toMatchObject({ state: 'RETIRED', effectiveTo: shortest });
    });
  });

  describe('actors at the write boundary (D10; ADR-0012 R3 to R5)', () => {
    test.each([
      [
        'a registry id stored as a user',
        { type: 'user', id: ANONYMOUS_ID },
        'ACTOR_USER_REGISTERED',
      ],
      ['an unregistered system id', { type: 'system', id: SYSTEM_ID }, 'ACTOR_SYSTEM_UNREGISTERED'],
      [
        'the anonymous id as a system',
        { type: 'system', id: ANONYMOUS_ID },
        'ACTOR_SYSTEM_ANONYMOUS',
      ],
    ] as const)(
      'the default repository refuses %s on createDraft and on an approval',
      async (_case, actor, code) => {
        const definition = await registerPolicy(db());
        const created = await rejection(
          inTx((tx) =>
            defaultVersionRepository.createDraft(tx, {
              policyDefinitionId: definition.id,
              scope: PolicyScope.create({ geography: {} }),
              conditions: {},
              effectiveFrom: null,
              effectiveTo: null,
              createdBy: actor,
            }),
          ),
        );
        expect(created).toBeInstanceOf(TypeError);
        expect(String(created)).toContain(code);
        expect(String(created)).not.toContain(actor.id);
        const validated = await save(db(), await createDraft(db(), definition.id), {
          state: 'VALIDATED',
        });
        const approval = await rejection(
          inTx((tx) =>
            defaultVersionRepository.save(
              tx,
              changesOf(validated, {
                state: 'APPROVED',
                approval: { approvedBy: actor, approvedAt: new Date() },
              }),
            ),
          ),
        );
        expect(approval).toBeInstanceOf(TypeError);
        expect(String(approval)).toContain(code);
        expect(await load(validated.id)).toEqual(validated);
        const versions = await adm().rows<{ n: number }>(
          'SELECT count(*)::int AS n FROM risk.policy_versions WHERE policy_definition_id = $1',
          [definition.id],
        );
        expect(versions[0]?.n).toBe(1);
      },
    );
  });

  describe('no row is ever deleted (AC-04, invariant 3)', () => {
    /** One row in each of the five tables, through the repositories. */
    const rowsOfAllFive = async () => {
      const definition = await registerPolicy(db());
      const version = await createDraft(db(), definition.id, { conditions: { limit: 3 } });
      const decision = await inTx((tx) =>
        policyDecisionRepository.append(
          tx,
          newPolicyDecision(
            {
              operationId: newId(),
              policyDefinitionId: definition.id,
              policyVersionId: version.id,
              subject: { type: 'job', id: newId() },
              inputs: { scope: {}, context: null },
              outcome: 'deny',
              reasonCodes: ['POLICY_UNRESOLVED'],
              evaluatedAt: new Date(),
              serviceVersion: 'test',
              correlationId: newId(),
              actor: SYSTEM_ACTOR,
            },
            TEST_REGISTRY,
          ),
        ),
      );
      const hold = await inTx((tx) =>
        retentionHoldRepository.place(
          tx,
          newRetentionHold({
            subject: { type: 'job', id: newId() },
            kind: 'legal',
            reason: 'fixture hold',
            placedBy: newUser(),
          }),
        ),
      );
      return {
        policy_definitions: definition.id,
        policy_versions: version.id,
        policy_conditions: version.id,
        policy_decisions: decision.decision.id,
        retention_holds: hold.id,
      };
    };
    const KEY: Readonly<Record<string, string>> = {
      policy_definitions: 'id',
      policy_versions: 'id',
      policy_conditions: 'policy_version_id',
      policy_decisions: 'id',
      retention_holds: 'id',
    };
    const count = async (table: string, id: string): Promise<number> =>
      (
        await adm().rows<{ n: number }>(
          `SELECT count(*)::int AS n FROM risk.${table} WHERE ${KEY[table] ?? 'id'} = $1`,
          [id],
        )
      )[0]?.n ?? -1;

    test('DELETE is refused on all five tables with <table>_no_delete', async () => {
      const ids = await rowsOfAllFive();
      // children first, so no foreign key answers before the guard
      for (const table of [
        'policy_conditions',
        'policy_decisions',
        'retention_holds',
        'policy_versions',
        'policy_definitions',
      ] as const) {
        const error = await appRejection(
          raw(`DELETE FROM risk.${table} WHERE ${KEY[table] ?? 'id'} = $1`, [ids[table]]),
        );
        expect(error.code, table).toBe('RISK_WRITE_REJECTED');
        expect(constraintOf(error), table).toBe(`${table}_no_delete`);
        expect(await count(table, ids[table]), table).toBe(1);
      }
    });

    test('TRUNCATE is refused on all five tables; the rows remain', async () => {
      const ids = await rowsOfAllFive();
      for (const table of ['policy_conditions', 'policy_decisions', 'retention_holds']) {
        const error = await appRejection(raw(`TRUNCATE risk.${table}`, []));
        expect(constraintOf(error), table).toBe(`${table}_no_delete`);
      }
      // a referenced table: PostgreSQL's own foreign-key check refuses before any trigger fires
      for (const table of ['policy_definitions', 'policy_versions']) {
        const plain = await appRejection(raw(`TRUNCATE risk.${table}`, []));
        expect(plain.code, table).toBe('RISK_WRITE_REJECTED');
        expect(sqlstateOf(plain), table).toBe('0A000');
        expect(constraintOf(plain), table).toBeUndefined();
        const cascade = await appRejection(raw(`TRUNCATE risk.${table} CASCADE`, []));
        expect(cascade.code, table).toBe('RISK_WRITE_REJECTED');
        expect(constraintOf(cascade), table).toMatch(
          /^(policy_definitions|policy_versions|policy_conditions|policy_decisions)_no_delete$/,
        );
      }
      for (const [table, id] of Object.entries(ids)) {
        expect(await count(table, id), table).toBe(1);
      }
    });
  });
});
