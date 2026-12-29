import { randomUUID } from 'node:crypto';

import type { Database } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { POLICY_UNRESOLVED, unresolved } from '@fixora/platform-policy';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { createDeclaredPolicies } from '../../domain/value-objects/declared-policies.js';
import { createTrustRiskFacade } from '../../contracts/public.js';
import {
  JOB_CONTEXT_SCHEMA,
  STATE_SCOPE,
  declaredJobPolicies,
  inRequest,
  inUnitOfWork,
  jobPolicy,
  newUser,
  walk,
} from '../commands/application.integration.test-support.js';
import { observed, operations } from '../commands/operations.test-support.js';
import {
  appRejection,
  connectTestDatabase,
} from '../../infrastructure/repositories/risk.test-support.js';
import { countPoliciesWithActivePlaceholder } from './policy-health.js';

/**
 * The FIX-RISK-002 queries against a real PostgreSQL (decision D11; D19's health count), over
 * versions created and moved through the commands (ADR-0010 PE-21): `GetEffectivePolicy` resolves
 * over committed rows at each geography level and returns values whole with placeholders as
 * references; `GetPolicyDecision` reads a decision `EvaluatePolicy` recorded; `ListPolicies` lists
 * declared and registered policies in byte order (`COLLATE "C"`, which CI's glibc collation would
 * not give: names that differ by `-` sort differently there); `ListPolicyVersions` lists every
 * state without values; the placeholder health count moves with an activation.
 */

const MARKET = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
const MARKET_SCOPE = { geography: { country: 'US', state: 'US-TX', market: MARKET } };

function byteOrder(left: string, right: string): number {
  if (left < right) return -1;
  return left > right ? 1 : 0;
}

describe('FIX-RISK-002 queries against a real PostgreSQL', () => {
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

  describe('GetEffectivePolicy', () => {
    test('resolves the deepest applicable version over committed rows, whole', async () => {
      const { policies, declared } = declaredJobPolicies();
      const [policy] = policies;
      if (policy === undefined) throw new Error('no fixture policy');
      const ops = operations(observed(), { declared });
      const global = await walk(db(), ops, policy, {
        scope: { geography: {} },
        values: { limit: 1 },
      });
      const state = await walk(db(), ops, policy, { scope: STATE_SCOPE, values: { limit: 2 } });
      const market = await walk(db(), ops, policy, {
        scope: MARKET_SCOPE,
        values: { limit: unresolved('FD-99') },
      });
      const effective = (scope: unknown) =>
        inRequest(db(), (tx) => ops.getEffective.handle(tx, { policyName: policy.name, scope }));

      await expect(effective(MARKET_SCOPE)).resolves.toEqual({
        effective: {
          id: market.id,
          policyName: policy.name,
          policyVersion: 'v3',
          version: market.version,
          scope: MARKET_SCOPE,
          effectiveFrom: market.effectiveFrom,
          effectiveTo: null,
          values: { limit: { kind: 'unresolved', decision: 'FD-99' } },
        },
      });
      expect((await effective(STATE_SCOPE)).effective).toMatchObject({
        id: state.id,
        values: { limit: 2 },
      });
      expect((await effective({ geography: { country: 'CA' } })).effective).toMatchObject({
        id: global.id,
        values: { limit: 1 },
      });
      const before = await effective({ geography: {} });
      expect(before.effective?.id).toBe(global.id);
      await expect(
        inRequest(db(), (tx) =>
          ops.getEffective.handle(tx, {
            policyName: policy.name,
            scope: { geography: {} },
            at: new Date(Date.parse(global.effectiveFrom ?? '') - 60_000),
          }),
        ),
      ).resolves.toEqual({ effective: null });
    });

    test('a moved ancestor fails closed with POLICY_UNRESOLVED; an unknown policy is null', async () => {
      const { policies, declared } = declaredJobPolicies();
      const [policy] = policies;
      if (policy === undefined) throw new Error('no fixture policy');
      const ops = operations(observed(), { declared });
      await walk(db(), ops, policy, { scope: MARKET_SCOPE });
      const error = await appRejection(
        inRequest(db(), (tx) =>
          ops.getEffective.handle(tx, {
            policyName: policy.name,
            scope: { geography: { country: 'US', state: 'US-OK', market: MARKET } },
          }),
        ),
      );
      expect(error.code).toBe(POLICY_UNRESOLVED.code);
      await expect(
        inRequest(db(), (tx) =>
          ops.getEffective.handle(tx, {
            policyName: 'fixture.never-registered',
            scope: STATE_SCOPE,
          }),
        ),
      ).resolves.toEqual({ effective: null });
    });
  });

  test('GetPolicyDecision reads a recorded decision; an unknown id is POLICY_DECISION_NOT_FOUND', async () => {
    const { policies, declared } = declaredJobPolicies();
    const [policy] = policies;
    if (policy === undefined) throw new Error('no fixture policy');
    const seen = observed();
    const ops = operations(seen, { declared });
    await walk(db(), ops, policy);
    const facade = createTrustRiskFacade({
      database: db(),
      declared,
      logger: seen.logger,
      telemetry: seen.telemetry,
      serviceVersion: 'risk002-test',
    });
    const actor = newUser();
    const operationId = randomUUID();
    const ids = { request_id: 'req-decision', correlation_id: 'corr-decision' };
    const result = await inUnitOfWork(
      () =>
        facade.evaluatePolicy({
          policyName: policy.name,
          subject: { type: 'property', id: 'prop-1' },
          scope: STATE_SCOPE,
          context: { jobCount: 4 },
          operationId,
          actor,
        }),
      ids,
    );
    const decision = await inRequest(db(), (tx) =>
      ops.getDecision.handle(tx, { decisionId: result.decisionId }),
    );
    expect(decision).toMatchObject({
      id: result.decisionId,
      operationId,
      policyName: policy.name,
      policyVersion: 'v1',
      subject: { type: 'property', id: 'prop-1' },
      inputs: { scope: STATE_SCOPE, context: { jobCount: 4 } },
      outcome: 'deny',
      reasonCodes: ['OVER_LIMIT'],
      serviceVersion: 'risk002-test',
      requestId: 'req-decision',
      correlationId: 'corr-decision',
      causationId: null,
      actor,
    });
    expect(Date.parse(decision.evaluatedAt)).not.toBeNaN();
    const error = await appRejection(
      inRequest(db(), (tx) => ops.getDecision.handle(tx, { decisionId: randomUUID() })),
    );
    expect(error.code).toBe('POLICY_DECISION_NOT_FOUND');
  });

  test('ListPolicies lists declared and registered policies in byte order, with their ACTIVE labels', async () => {
    const prefix = `fixture.list-${randomUUID().slice(0, 8)}`;
    // en_US collation ignores '-', so `a-c` would sort after `ab` there; byte order puts it first
    const hyphenated = jobPolicy(`${prefix}.a-c`);
    const plain = jobPolicy(`${prefix}.ab`);
    const unregistered = jobPolicy(`${prefix}.zz`);
    const declared = createDeclaredPolicies(
      [plain, unregistered, hyphenated].map((definition) => ({
        definition,
        contextSchema: JOB_CONTEXT_SCHEMA,
        // one registered and one unregistered policy take a trade (C-10)
        ...(definition === hyphenated ? {} : { tradeScopes: true as const }),
      })),
    );
    const ops = operations(observed(), { declared });
    await walk(db(), ops, hyphenated);
    await walk(db(), ops, plain, { until: 'APPROVED' });

    const { policies } = await inRequest(db(), (tx) => ops.listPolicies.handle(tx, {}));
    const names = policies.map((item) => item.name);
    expect(names).toEqual([...names].sort(byteOrder));
    const sqlOrder = await db().transaction((tx) =>
      tx.query<{ name: string }>(
        'SELECT name FROM risk.policy_definitions ORDER BY name COLLATE "C"',
      ),
    );
    expect(names.filter((name) => name !== `${prefix}.zz`)).toEqual(
      sqlOrder.rows.map((row) => row.name),
    );
    const mine = policies.filter((item) => item.name.startsWith(`${prefix}.`));
    expect(mine).toEqual([
      {
        name: `${prefix}.a-c`,
        owner: 'trust-risk',
        declared: true,
        registered: true,
        activeVersions: ['v1'],
        parameters: { limit: 'integer' },
        tradeScopes: false,
      },
      {
        name: `${prefix}.ab`,
        owner: 'trust-risk',
        declared: true,
        registered: true,
        activeVersions: [],
        parameters: { limit: 'integer' },
        tradeScopes: true,
      },
      {
        name: `${prefix}.zz`,
        owner: 'trust-risk',
        declared: true,
        registered: false,
        activeVersions: [],
        parameters: { limit: 'integer' },
        tradeScopes: true,
      },
    ]);
    expect(policies.some((item) => !item.declared && item.registered)).toBe(true);
    // a registered policy this deployable does not declare has no parameters to author
    for (const item of policies.filter((p) => !p.declared)) expect(item.parameters).toBeNull();
  });

  test('ListPolicyVersions lists every version of a policy by number, in every state, without values', async () => {
    const { policies, declared } = declaredJobPolicies();
    const [policy] = policies;
    if (policy === undefined) throw new Error('no fixture policy');
    const ops = operations(observed(), { declared });
    const active = await walk(db(), ops, policy);
    const draft = await walk(db(), ops, policy, { until: 'DRAFT', values: { limit: 8 } });
    const { policyName, versions } = await inRequest(db(), (tx) =>
      ops.listVersions.handle(tx, { policyName: policy.name }),
    );
    expect(policyName).toBe(policy.name);
    expect(versions.map((item) => [item.id, item.policyVersion, item.state])).toEqual([
      [active.id, 'v1', 'ACTIVE'],
      [draft.id, 'v2', 'DRAFT'],
    ]);
    for (const item of versions) {
      expect(item).not.toHaveProperty('values');
      expect(item.scope).toEqual(STATE_SCOPE);
    }
    await expect(
      inRequest(db(), (tx) =>
        ops.listVersions.handle(tx, { policyName: 'fixture.never-registered' }),
      ),
    ).resolves.toEqual({ policyName: 'fixture.never-registered', versions: [] });
  });

  test('the placeholder health count moves with an activation holding a placeholder (D19)', async () => {
    const { policies, declared } = declaredJobPolicies(2);
    const [placeholder, exact] = policies;
    if (placeholder === undefined || exact === undefined) throw new Error('no fixture policy');
    const ops = operations(observed(), { declared });
    const count = () =>
      db().transaction((tx) => countPoliciesWithActivePlaceholder(tx, new Date()));
    const before = await count();
    await walk(db(), ops, exact);
    expect(await count()).toBe(before);
    await walk(db(), ops, placeholder, { values: { limit: unresolved('FD-99') } });
    await walk(db(), ops, placeholder, {
      scope: MARKET_SCOPE,
      values: { limit: unresolved('FD-98') },
    });
    expect(await count()).toBe(before + 1);
  });
});
