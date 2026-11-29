import { setTimeout as delay } from 'node:timers/promises';

import { DATABASE_UNAVAILABLE, type Database, type Transaction } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { AppError, isAppError } from '@fixora/platform-errors';
import {
  type TelemetryRecord,
  createLogger,
  createMemorySink,
  createTelemetry,
} from '@fixora/platform-observability';
import {
  type ParameterValue,
  type PolicyDefinition,
  type PolicyScope,
  type UnresolvedValue,
  definePolicy,
  evaluatePolicy,
  unresolved,
} from '@fixora/platform-policy';
import {
  type ContractValues,
  type PolicySourceContractHarness,
  policySourceContractCases,
} from '@fixora/platform-policy/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  POLICY_SOURCE_LOOKUP,
  type PolicySourceReads,
  createTrustRiskPolicySource,
} from '../../application/queries/policy-source.js';
import type { PolicyVersionAggregate } from '../../domain/aggregates/policy-version.js';
import { RESOLUTION_FAULT_MESSAGE } from '../../domain/state-machines/policy-resolution.js';
import type { PolicyDefinitionAggregate } from '../../domain/aggregates/policy-definition.js';
import {
  type LifecycleHarness,
  REASON,
  STATE_SCOPE,
  expectedOf,
  lifecycleHarness,
} from './lifecycle.test-support.js';
import { daysFromNow, newUser, registerPolicy } from './policy-fixtures.test-support.js';
import { policyDefinitionRepository } from './policy-definition-repository.js';
import { policyVersionReadRepository } from './policy-version-read-repository.js';
import { appRejection, connectTestDatabase, newId, newPolicyName } from './risk.test-support.js';

/**
 * The Trust & Risk `PolicySource` adapter against a real PostgreSQL (FIX-RISK-002 decisions D8 and
 * D13; AC-07 over committed rows and AC-08). Every version is created and moved only through the
 * FIX-RISK-003 lifecycle units, the path the FIX-RISK-002 commands take (ADR-0010 PE-21): no
 * version is written by a fixture. Geography resolution runs over committed rows at every level,
 * window edges, retirement, a moved ancestor and a placeholder; a failing read becomes
 * `POLICY_SOURCE_UNAVAILABLE`; an incomplete path is a `TypeError` that opens no transaction. Then
 * the port-level contract cases of `@fixora/platform-policy/testing` run against the
 * database-bound adapter. Windows start in the future where the test chooses `at`, because the
 * lifecycle refuses a back-dated activation; each test creates its own policies.
 */

const MARKET = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
const OTHER_MARKET = 'b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e';
const REGION = 'c3d4e5f6-a7b8-4c9d-8e0f-2a3b4c5d6e7f';

const GLOBAL = { geography: {} };
const US = { geography: { country: 'US' } };
const TX = STATE_SCOPE;
const TX_MARKET = { geography: { country: 'US', state: 'US-TX', market: MARKET } };

type LimitPolicy = PolicyDefinition<{ readonly limit: 'number' }>;

/** A policy declared in code with one `number` parameter, as the lifecycle suites declare theirs. */
function limitPolicy(name: string): LimitPolicy {
  return definePolicy({
    name,
    owner: 'trust-risk',
    description: 'A policy declared for the FIX-RISK-002 PolicySource suite.',
    parameters: { limit: 'number' },
    reasons: ['WITHIN_LIMIT'],
    evaluate: () => ({ outcome: 'allow', reasons: ['WITHIN_LIMIT'] }),
  });
}

/** A registered definition and the code definition declaring it. */
interface DeclaredDefinition {
  readonly stored: PolicyDefinitionAggregate;
  readonly declared: LimitPolicy;
}

function subject(geography: Record<string, string>): PolicyScope {
  return { geography };
}

function observability() {
  const identity = {
    service_name: 'fixora-api',
    service_version: 'test',
    environment: 'development',
  } as const;
  const sink = createMemorySink();
  const records: TelemetryRecord[] = [];
  const logger = createLogger({ identity, sink, level: 'debug' });
  const telemetry = createTelemetry({
    identity,
    exporter: { export: (record) => void records.push(record) },
  });
  const lookups = () =>
    records.flatMap((record) =>
      record.kind === 'metric' && record.name === POLICY_SOURCE_LOOKUP.name
        ? [String(record.labels.result)]
        : [],
    );
  return { sink, logger, telemetry, lookups };
}

describe('FIX-RISK-002 the Trust & Risk PolicySource adapter against a real PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const inTx = <T>(fn: (tx: Transaction) => Promise<T>): Promise<T> => db().transaction(fn);
  const declaredDefinition = async (): Promise<DeclaredDefinition> => {
    const stored = await registerPolicy(db());
    return { stored, declared: limitPolicy(stored.name) };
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

  /**
   * A version of `definition` with `conditions`, created, validated, approved by a second user
   * (Staging) and activated for `[from, to)`, each step through the lifecycle in its own transaction.
   */
  async function activeVersion(
    harness: LifecycleHarness,
    definition: DeclaredDefinition,
    options: {
      readonly scope?: unknown;
      readonly from: Date;
      readonly to?: Date | null;
      readonly conditions?: Readonly<Record<string, ParameterValue | UnresolvedValue>>;
      readonly at?: Date;
    },
  ): Promise<PolicyVersionAggregate> {
    const creator = newUser();
    const created = await inTx((tx) =>
      harness.versions.createDraft(tx, {
        declared: [definition.declared],
        policyName: definition.declared.name,
        scope: options.scope ?? TX,
        conditions: options.conditions ?? { limit: 3 },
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
    const approved = await inTx((tx) =>
      harness.versions.approve(tx, {
        expected: expectedOf(validated.version),
        approver: newUser(),
        at: new Date(),
        reason: REASON,
        environment: 'staging',
        approverIsSoleHolder: false,
      }),
    );
    const activated = await inTx((tx) =>
      harness.versions.activate(tx, {
        environment: 'development' as const,
        expected: expectedOf(approved.version),
        actor: newUser(),
        at: options.at ?? new Date(),
        reason: REASON,
        effectiveFrom: options.from,
        effectiveTo: options.to ?? null,
      }),
    );
    return activated.version;
  }

  async function retire(harness: LifecycleHarness, version: PolicyVersionAggregate) {
    const current = await inTx((tx) => policyVersionReadRepository.load(tx, version.id));
    if (current === undefined) throw new Error('the version should exist');
    await inTx((tx) =>
      harness.versions.retire(tx, {
        expected: expectedOf(current),
        actor: newUser(),
        at: new Date(),
        reason: REASON,
      }),
    );
  }

  describe('geography resolution over committed rows (AC-07, ADR-0010 PE-4 to PE-6)', () => {
    test('the deepest applicable level wins, at every level of the subject path', async () => {
      const harness = lifecycleHarness();
      const definition = await declaredDefinition();
      const from = daysFromNow(1);
      const global = await activeVersion(harness, definition, { scope: GLOBAL, from });
      const country = await activeVersion(harness, definition, { scope: US, from });
      const state = await activeVersion(harness, definition, { scope: TX, from });
      const market = await activeVersion(harness, definition, { scope: TX_MARKET, from });
      const o = observability();
      const source = createTrustRiskPolicySource(o).forDatabase(db());
      const at = daysFromNow(2);
      const ask = (geography: Record<string, string>) =>
        source.activeVersion(definition.declared.name, subject(geography), at);
      const cases: readonly (readonly [Record<string, string>, PolicyVersionAggregate])[] = [
        [{ country: 'US', state: 'US-TX', market: MARKET, serviceRegion: REGION }, market],
        [{ country: 'US', state: 'US-TX', market: MARKET }, market],
        [{ country: 'US', state: 'US-TX', market: OTHER_MARKET }, state],
        [{ country: 'US', state: 'US-TX' }, state],
        [{ country: 'US', state: 'US-CA' }, country],
        [{ country: 'US' }, country],
        [{ country: 'MX' }, global],
        [{}, global],
      ];
      for (const [geography, expected] of cases) {
        expect(await ask(geography)).toEqual({
          policy: definition.declared.name,
          version: expected.label,
          values: { limit: 3 },
        });
      }
      expect(o.lookups()).toEqual(cases.map(() => 'found'));
    });

    test('before any version starts, and for an unregistered policy, there is no version', async () => {
      const harness = lifecycleHarness();
      const definition = await declaredDefinition();
      await activeVersion(harness, definition, { scope: GLOBAL, from: daysFromNow(2) });
      const source = createTrustRiskPolicySource(observability()).forDatabase(db());
      const path = subject({ country: 'US', state: 'US-TX' });
      expect(
        await source.activeVersion(definition.declared.name, path, daysFromNow(1)),
      ).toBeUndefined();
      expect(await source.activeVersion(newPolicyName(), path, daysFromNow(3))).toBeUndefined();
    });

    test('window edges: effective_from is inclusive, effective_to exclusive', async () => {
      const harness = lifecycleHarness();
      const definition = await declaredDefinition();
      const from = daysFromNow(1);
      const to = daysFromNow(3);
      const country = await activeVersion(harness, definition, { scope: US, from });
      const state = await activeVersion(harness, definition, { scope: TX, from, to });
      const source = createTrustRiskPolicySource(observability()).forDatabase(db());
      const path = subject({ country: 'US', state: 'US-TX' });
      const at = async (instant: Date) =>
        (await source.activeVersion(definition.declared.name, path, instant))?.version;
      expect(await at(from)).toBe(state.label);
      expect(await at(new Date(to.getTime() - 1))).toBe(state.label);
      expect(await at(to)).toBe(country.label);
      expect(await at(new Date(from.getTime() - 1))).toBeUndefined();
    });

    test('a RETIRED version no longer applies, even with an open window', async () => {
      const harness = lifecycleHarness();
      const definition = await declaredDefinition();
      const from = daysFromNow(1);
      const country = await activeVersion(harness, definition, { scope: US, from });
      const state = await activeVersion(harness, definition, { scope: TX, from });
      await retire(harness, state);
      const source = createTrustRiskPolicySource(observability()).forDatabase(db());
      const found = await source.activeVersion(
        definition.declared.name,
        subject({ country: 'US', state: 'US-TX' }),
        daysFromNow(2),
      );
      expect(found?.version).toBe(country.label);
    });

    test('a moved ancestor fails closed: POLICY_UNRESOLVED, an error line naming the version, counted as conflict', async () => {
      const harness = lifecycleHarness();
      const definition = await declaredDefinition();
      const from = daysFromNow(1);
      await activeVersion(harness, definition, { scope: US, from });
      const market = await activeVersion(harness, definition, { scope: TX_MARKET, from });
      const o = observability();
      const source = createTrustRiskPolicySource(o).forDatabase(db());
      // the subject's market now lies in another state than the one stored with the version
      const error = await appRejection(
        source.activeVersion(
          definition.declared.name,
          subject({ country: 'US', state: 'US-OK', market: MARKET }),
          daysFromNow(2),
        ),
      );
      expect(error.code).toBe('POLICY_UNRESOLVED');
      expect((error.cause as Error).message).toContain(market.label);
      expect(JSON.stringify(error)).not.toContain(market.label);
      const lines = o.sink.records.filter((record) => record.message === RESOLUTION_FAULT_MESSAGE);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatchObject({
        level: 'error',
        policy_name: definition.declared.name,
        fault: 'moved-ancestor',
        versions: market.label,
      });
      expect(JSON.stringify(lines[0])).not.toContain(MARKET);
      expect(o.lookups()).toEqual(['conflict']);
    });

    test('a placeholder version is returned as stored, and evaluation over it fails closed', async () => {
      const harness = lifecycleHarness();
      const definition = await declaredDefinition();
      const placeholder = unresolved('FD-09');
      const version = await activeVersion(harness, definition, {
        scope: TX,
        from: daysFromNow(1),
        conditions: { limit: placeholder },
      });
      const source = createTrustRiskPolicySource(observability()).forDatabase(db());
      const path = subject({ country: 'US', state: 'US-TX' });
      expect(await source.activeVersion(definition.declared.name, path, daysFromNow(2))).toEqual({
        policy: definition.declared.name,
        version: version.label,
        values: { limit: placeholder },
      });
      const error = await appRejection(
        evaluatePolicy(
          {
            policy: definition.declared,
            scope: path,
            subject: { type: 'property', id: newId() },
            context: {},
          },
          { source, clock: () => daysFromNow(2) },
        ),
      );
      expect(error.code).toBe('POLICY_UNRESOLVED');
    });

    test('the transaction-bound form reads inside the caller transaction', async () => {
      const harness = lifecycleHarness();
      const definition = await declaredDefinition();
      const version = await activeVersion(harness, definition, {
        scope: GLOBAL,
        from: daysFromNow(1),
      });
      const adapter = createTrustRiskPolicySource(observability());
      const found = await inTx((tx) =>
        adapter.forTransaction(tx).activeVersion(definition.declared.name, {}, daysFromNow(2)),
      );
      expect(found?.version).toBe(version.label);
    });
  });

  describe('failures (D8)', () => {
    test('an incomplete subject path is a TypeError and opens no transaction (PE-3)', async () => {
      let opened = 0;
      const counting = {
        transaction: <T>(fn: (tx: Transaction) => Promise<T>) => {
          opened += 1;
          return db().transaction(fn);
        },
      };
      const o = observability();
      const source = createTrustRiskPolicySource(o).forDatabase(counting);
      await expect(
        source.activeVersion(
          newPolicyName(),
          subject({ country: 'US', market: MARKET }),
          new Date(),
        ),
      ).rejects.toThrow(TypeError);
      expect(opened).toBe(0);
      expect(o.lookups()).toEqual([]);
    });

    test('a failing version read becomes POLICY_SOURCE_UNAVAILABLE with the database error as cause', async () => {
      const harness = lifecycleHarness();
      const definition = await declaredDefinition();
      await activeVersion(harness, definition, { scope: GLOBAL, from: daysFromNow(1) });
      const failing: PolicySourceReads = {
        definitions: policyDefinitionRepository,
        versions: {
          async listByPolicyAndState(tx) {
            await tx.query('SELECT * FROM risk.no_such_table');
            return [];
          },
        },
      };
      const o = observability();
      const source = createTrustRiskPolicySource({ ...o, read: failing }).forDatabase(db());
      const error = await appRejection(
        source.activeVersion(definition.declared.name, {}, daysFromNow(2)),
      );
      expect(error.code).toBe('POLICY_SOURCE_UNAVAILABLE');
      expect(error.retryable).toBe(true);
      expect(isAppError(error.cause) && error.cause.code).toMatch(/^DATABASE_/);
      expect(o.lookups()).toEqual(['error']);
    });

    test('a database that cannot open a transaction becomes POLICY_SOURCE_UNAVAILABLE', async () => {
      const outage = new AppError(DATABASE_UNAVAILABLE);
      const source = createTrustRiskPolicySource(observability()).forDatabase({
        transaction: () => Promise.reject(outage),
      });
      const error = await appRejection(source.activeVersion(newPolicyName(), {}, new Date()));
      expect(error.code).toBe('POLICY_SOURCE_UNAVAILABLE');
      expect(error.cause).toBe(outage);
    });
  });

  describe('the port-level PolicySource contract (AC-08)', () => {
    const policy = limitPolicy(newPolicyName('contract'));
    const lifecycle = lifecycleHarness();
    let failing = false;
    let lastFrom = 0;
    const switchable = {
      transaction: <T>(fn: (tx: Transaction) => Promise<T>): Promise<T> =>
        failing ? Promise.reject(new AppError(DATABASE_UNAVAILABLE)) : db().transaction(fn),
    };
    /** The definition row, registered on first use as `CreatePolicyVersion` does (D4). */
    const registered = async (): Promise<DeclaredDefinition> => {
      const { definition } = await inTx((tx) =>
        policyDefinitionRepository.register(tx, { name: policy.name, owner: policy.owner }),
      );
      return { stored: definition, declared: policy };
    };
    const harness: PolicySourceContractHarness<{ readonly limit: 'number' }> = {
      source: createTrustRiskPolicySource(observability()).forDatabase(switchable),
      definition: policy,
      scope: TX,
      otherPolicy: newPolicyName('contract'),
      values: [{ limit: 3 }, { limit: 9 }],
      honoursAt: true,
      // the clock after install: the installed version starts at its activation (PE-16)
      at: () => new Date(),
      before: () => new Date(lastFrom - 1),
      async install(values: ContractValues) {
        const declared = await registered();
        // a start strictly after the version it closes (PE-16 closes the predecessor at it)
        let from = new Date();
        while (from.getTime() <= lastFrom) {
          await delay(2);
          from = new Date();
        }
        lastFrom = from.getTime();
        await activeVersion(lifecycle, declared, {
          scope: TX,
          from,
          at: from,
          conditions: { limit: values.limit as number },
        });
      },
      async clear() {
        const { stored } = await registered();
        const active = await inTx((tx) =>
          policyVersionReadRepository.listByPolicyAndState(tx, stored.id, ['ACTIVE']),
        );
        for (const version of active) await retire(lifecycle, version);
      },
      fail() {
        failing = true;
        return Promise.resolve();
      },
      restore() {
        failing = false;
        return Promise.resolve();
      },
    };
    const cases = policySourceContractCases(harness);

    test('every case applies to this source, which honours at', () => {
      expect(cases).toHaveLength(7);
      expect(cases.filter((item) => item.skip !== undefined)).toEqual([]);
    });

    for (const item of cases) {
      test(item.name, () => item.run());
    }
  });
});
