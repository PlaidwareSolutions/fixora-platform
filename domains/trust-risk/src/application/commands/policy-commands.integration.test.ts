import { randomUUID } from 'node:crypto';

import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Database, Transaction } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { systemActorId } from '@fixora/platform-events';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { PolicyVersionRepository } from '../../domain/aggregates/policy-version-repository.js';
import {
  COMMAND_FAILED,
  POLICY_TRANSITION_REFUSED,
} from '../../domain/state-machines/lifecycle-metrics.js';
import { SYSTEM_ID, TEST_REGISTRY } from '../../domain/value-objects/fixtures.test-support.js';
import { policyDefinitionRepository } from '../../infrastructure/repositories/policy-definition-repository.js';
import { createPolicyVersionRepository } from '../../infrastructure/repositories/policy-version-repository.js';
import { policyVersionReadRepository } from '../../infrastructure/repositories/policy-version-read-repository.js';
import {
  appRejection,
  connectTestDatabase,
  newPolicyName,
} from '../../infrastructure/repositories/risk.test-support.js';
import {
  JOB_CONTEXT_SCHEMA,
  REASON,
  STATE_SCOPE,
  capturingAudit,
  declaredJobPolicies,
  inRequest,
  newUser,
  requestIds,
  walk,
  auditReads,
} from './application.integration.test-support.js';
import type { PolicyVersionDto } from './command-support.js';
import { createTrustRiskPolicySource } from '../queries/policy-source.js';
import { createDeclaredPolicies } from '../../domain/value-objects/declared-policies.js';
import { EFFECTIVE_WINDOW_CLOSED } from './retire-policy-version.js';
import { type Operations, observed, operations } from './operations.test-support.js';

/**
 * The FIX-RISK-002 policy version commands against a real PostgreSQL (decisions D2 to D5 and D20;
 * AC-01, AC-02, AC-03 command part, AC-09 and AC-10): each command in a request-style transaction,
 * through the FIX-RISK-003 lifecycle, with its one audit row in the same transaction. Versions are
 * created and moved only through the commands (ADR-0010 PE-21); each test declares fresh fixture
 * policies and asserts only over its own rows. Since FIX-RISK-004 the accepted system-actor retire
 * path runs as the PE-16 job's registered actor and asserts its real audit row (hand-off H-13
 * closed); the refusals keep the test registry actor; every refusal writes nothing.
 */

const TEST_SYSTEM = { type: 'system' as const, id: SYSTEM_ID };
/** The PE-16 job's registered actor (FIX-RISK-004 D6), listed for retire in production. */
const JOB_ACTOR = {
  type: 'system' as const,
  id: systemActorId('trust-risk.policy-effective-date-activation'),
};
const SYSTEM_ACTORS = { registry: TEST_REGISTRY, keys: ['test.trust-risk-job'] };

const { auditRowsFor, auditRowsOf } = auditReads(readAuditEvents);

describe('FIX-RISK-002 policy version commands against a real PostgreSQL', () => {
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

  const load = (id: string) => db().transaction((tx) => policyVersionReadRepository.load(tx, id));

  describe('AC-01: the lifecycle through the five commands', () => {
    test('DRAFT -> VALIDATED -> APPROVED -> ACTIVE -> RETIRED, one audit row per step', async () => {
      const seen = observed();
      const { policies, declared } = declaredJobPolicies();
      const [policy] = policies;
      if (policy === undefined) throw new Error('no fixture policy');
      const ops = operations(seen, { declared });
      const creator = newUser();
      const approver = newUser();
      const operator = newUser();
      const ids = requestIds();

      const created = await inRequest(
        db(),
        (tx) =>
          ops.create.handle(tx, {
            policyName: policy.name,
            scope: STATE_SCOPE,
            values: { limit: 3 },
            actor: creator,
          }),
        ids,
      );
      expect(created).toMatchObject({
        policyName: policy.name,
        policyVersion: 'v1',
        state: 'DRAFT',
        effectiveFrom: null,
        effectiveTo: null,
      });
      const registered = await db().transaction((tx) =>
        policyDefinitionRepository.findByName(tx, policy.name),
      );
      expect(registered).toMatchObject({ name: policy.name, owner: 'trust-risk' });

      const validated = await inRequest(db(), (tx) =>
        ops.validate.handle(tx, {
          versionId: created.id,
          expectedVersion: created.version,
          actor: creator,
        }),
      );
      expect(validated.state).toBe('VALIDATED');
      const approved = await inRequest(db(), (tx) =>
        ops.approve.handle(tx, {
          versionId: created.id,
          expectedVersion: validated.version,
          reason: REASON,
          environment: 'staging',
          approverIsSoleHolder: false,
          actor: approver,
        }),
      );
      expect(approved.state).toBe('APPROVED');
      const activated = await inRequest(db(), (tx) =>
        ops.activate.handle(tx, {
          environment: 'development' as const,
          versionId: created.id,
          expectedVersion: approved.version,
          reason: REASON,
          actor: operator,
        }),
      );
      expect(activated.state).toBe('ACTIVE');
      expect(activated.effectiveFrom).not.toBeNull();
      const retired = await inRequest(db(), (tx) =>
        ops.retire.handle(tx, {
          versionId: created.id,
          expectedVersion: activated.version,
          reason: 'Superseded by the board',
          actor: operator,
        }),
      );
      expect(retired.state).toBe('RETIRED');
      expect(await load(created.id)).toMatchObject({ state: 'RETIRED', version: retired.version });

      const names = { policyName: policy.name, policyVersion: 'v1' };
      const rows = await auditRowsFor(db(), created.id);
      expect(
        rows.map((row) => [
          row.action,
          row.actor_id,
          row.reason,
          row.before_summary,
          row.after_summary,
        ]),
      ).toEqual([
        [
          'policy-version.create',
          creator.id,
          null,
          null,
          { state: 'DRAFT', operation: 'create', ...names },
        ],
        [
          'policy-version.validate',
          creator.id,
          null,
          { state: 'DRAFT', ...names },
          { state: 'VALIDATED', operation: 'validate', ...names, placeholders: [] },
        ],
        [
          'policy-version.approve',
          approver.id,
          REASON,
          { state: 'VALIDATED', ...names },
          { state: 'APPROVED', operation: 'approve', ...names },
        ],
        [
          'policy-version.activate',
          operator.id,
          REASON,
          { state: 'APPROVED', ...names },
          {
            state: 'ACTIVE',
            operation: 'activate',
            ...names,
            effectiveFrom: activated.effectiveFrom,
            effectiveTo: null,
          },
        ],
        [
          'policy-version.retire',
          operator.id,
          'Superseded by the board',
          { state: 'ACTIVE', ...names },
          { state: 'RETIRED', operation: 'retire', ...names },
        ],
      ]);
      for (const row of rows) {
        expect(row).toMatchObject({ actor_type: 'user', resource_type: 'policy_version' });
      }
      expect(rows[0]).toMatchObject({
        request_id: ids.request_id,
        correlation_id: ids.correlation_id,
      });
      expect(
        seen.commandLines().map((line) => [line.level, line.operation, line.result, line.domain]),
      ).toEqual(
        [
          'CreatePolicyVersion',
          'ValidatePolicyVersion',
          'ApprovePolicyVersion',
          'ActivatePolicyVersion',
          'RetirePolicyVersion',
        ].map((operation) => ['info', operation, 'ok', 'trust-risk']),
      );
    });

    test('a second activation at the same scope closes its predecessor and names it in the audit row', async () => {
      const { policies, declared } = declaredJobPolicies();
      const [policy] = policies;
      if (policy === undefined) throw new Error('no fixture policy');
      const ops = operations(observed(), { declared });
      const first = await walk(db(), ops, policy);
      const second = await walk(db(), ops, policy, { values: { limit: 5 } });
      expect(second).toMatchObject({ policyVersion: 'v2', state: 'ACTIVE' });
      const closed = await load(first.id);
      expect(closed?.effectiveTo).not.toBeNull();
      const activation = (await auditRowsFor(db(), second.id)).find(
        (row) => row.action === 'policy-version.activate',
      );
      expect(activation?.after_summary).toMatchObject({
        closedPredecessor: { policyVersion: 'v1', effectiveTo: closed?.effectiveTo?.toISOString() },
      });
    });

    test('RetirePolicyVersion abandons a DRAFT, a VALIDATED and an APPROVED version', async () => {
      const { policies, declared } = declaredJobPolicies();
      const [policy] = policies;
      if (policy === undefined) throw new Error('no fixture policy');
      const ops = operations(observed(), { declared });
      for (const until of ['DRAFT', 'VALIDATED', 'APPROVED'] as const) {
        const creator = newUser();
        const version = await walk(db(), ops, policy, { until, creator });
        const abandoned = await inRequest(db(), (tx) =>
          ops.retire.handle(tx, {
            versionId: version.id,
            expectedVersion: version.version,
            reason: 'Drafted in error',
            actor: creator,
          }),
        );
        expect(abandoned.state, until).toBe('RETIRED');
        const stored = await load(version.id);
        expect(stored?.activatedAt, until).toBeNull();
        const last = (await auditRowsFor(db(), version.id)).at(-1);
        expect(last, until).toMatchObject({
          action: 'policy-version.retire',
          reason: 'Drafted in error',
          before_summary: { state: until },
          after_summary: { state: 'RETIRED', operation: 'abandon' },
        });
      }
    });

    test('a RETIRED version cannot be retired again; nothing is written', async () => {
      const { policies, declared } = declaredJobPolicies();
      const [policy] = policies;
      if (policy === undefined) throw new Error('no fixture policy');
      const ops = operations(observed(), { declared });
      const version = await walk(db(), ops, policy, { until: 'DRAFT' });
      const retired = await inRequest(db(), (tx) =>
        ops.retire.handle(tx, {
          versionId: version.id,
          expectedVersion: version.version,
          reason: 'Drafted in error',
          actor: newUser(),
        }),
      );
      const before = await auditRowsFor(db(), version.id);
      const error = await appRejection(
        inRequest(db(), (tx) =>
          ops.retire.handle(tx, {
            versionId: version.id,
            expectedVersion: retired.version,
            reason: 'Again',
            actor: newUser(),
          }),
        ),
      );
      expect(error.code).toBe('POLICY_VERSION_TRANSITION_INVALID');
      expect(await auditRowsFor(db(), version.id)).toHaveLength(before.length);
    });
  });

  describe('AC-03 (command part): only declared policies get versions', () => {
    test('an undeclared name is POLICY_NOT_DECLARED; no definition, version or audit row is written', async () => {
      const { declared } = declaredJobPolicies();
      const ops = operations(observed(), { declared });
      const name = newPolicyName('undeclared');
      const actor = newUser();
      const error = await appRejection(
        inRequest(db(), (tx) =>
          ops.create.handle(tx, {
            policyName: name,
            scope: STATE_SCOPE,
            values: { limit: 3 },
            actor,
          }),
        ),
      );
      expect(error.code).toBe('POLICY_NOT_DECLARED');
      expect(
        await db().transaction((tx) => policyDefinitionRepository.findByName(tx, name)),
      ).toBeUndefined();
      expect(await auditRowsOf(db(), actor.id)).toEqual([]);
    });

    test('a definition registered to another owner is never re-owned: RISK_WRITE_REJECTED', async () => {
      const { policies, declared } = declaredJobPolicies();
      const [policy] = policies;
      if (policy === undefined) throw new Error('no fixture policy');
      await db().transaction((tx) =>
        policyDefinitionRepository.register(tx, { name: policy.name, owner: 'home-intelligence' }),
      );
      const ops = operations(observed(), { declared });
      const error = await appRejection(
        inRequest(db(), (tx) =>
          ops.create.handle(tx, {
            policyName: policy.name,
            scope: STATE_SCOPE,
            values: { limit: 3 },
            actor: newUser(),
          }),
        ),
      );
      expect(error.code).toBe('RISK_WRITE_REJECTED');
      const stored = await db().transaction((tx) =>
        policyDefinitionRepository.findByName(tx, policy.name),
      );
      expect(stored?.owner).toBe('home-intelligence');
      expect(stored?.lastVersionNumber).toBe(0);
    });

    test('a validation of a version whose policy is no longer declared is POLICY_NOT_DECLARED', async () => {
      const { policies, declared } = declaredJobPolicies();
      const [policy] = policies;
      if (policy === undefined) throw new Error('no fixture policy');
      const creator = newUser();
      const draft = await walk(db(), operations(observed(), { declared }), policy, {
        until: 'DRAFT',
        creator,
      });
      const elsewhere = operations(observed(), { declared: declaredJobPolicies().declared });
      const error = await appRejection(
        inRequest(db(), (tx) =>
          elsewhere.validate.handle(tx, {
            versionId: draft.id,
            expectedVersion: draft.version,
            actor: creator,
          }),
        ),
      );
      expect(error.code).toBe('POLICY_NOT_DECLARED');
      expect(await load(draft.id)).toMatchObject({ state: 'DRAFT', version: draft.version });
    });
  });

  describe('AC-02: separation of duties on ApprovePolicyVersion', () => {
    async function validatedBy(creator: ReturnType<typeof newUser>) {
      const { policies, declared } = declaredJobPolicies();
      const [policy] = policies;
      if (policy === undefined) throw new Error('no fixture policy');
      const ops = operations(observed(), { declared });
      const version = await walk(db(), ops, policy, { until: 'VALIDATED', creator });
      return { ops, version };
    }

    test('the creator is refused in Staging, in Production and in Development when not the sole holder', async () => {
      const creator = newUser();
      const { ops, version } = await validatedBy(creator);
      const before = await auditRowsFor(db(), version.id);
      for (const [environment, approverIsSoleHolder] of [
        ['staging', true],
        ['production', true],
        ['development', false],
      ] as const) {
        const error = await appRejection(
          inRequest(db(), (tx) =>
            ops.approve.handle(tx, {
              versionId: version.id,
              expectedVersion: version.version,
              reason: REASON,
              environment,
              approverIsSoleHolder,
              actor: creator,
            }),
          ),
        );
        expect(error.code, environment).toBe('POLICY_APPROVAL_SEPARATION_REQUIRED');
      }
      expect(await load(version.id)).toMatchObject({
        state: 'VALIDATED',
        version: version.version,
      });
      expect(await auditRowsFor(db(), version.id)).toHaveLength(before.length);
    });

    test('a Development self-approval by the sole holder is marked selfApproval: true with its reason', async () => {
      const creator = newUser();
      const { ops, version } = await validatedBy(creator);
      const approved = await inRequest(db(), (tx) =>
        ops.approve.handle(tx, {
          versionId: version.id,
          expectedVersion: version.version,
          reason: 'Sole administrator in Development',
          environment: 'development',
          approverIsSoleHolder: true,
          actor: creator,
        }),
      );
      expect(approved.state).toBe('APPROVED');
      const row = (await auditRowsFor(db(), version.id)).at(-1);
      expect(row).toMatchObject({
        action: 'policy-version.approve',
        actor_id: creator.id,
        reason: 'Sole administrator in Development',
        after_summary: { state: 'APPROVED', selfApproval: true },
      });
    });

    test("a second user's approval carries no selfApproval mark", async () => {
      const { ops, version } = await validatedBy(newUser());
      await inRequest(db(), (tx) =>
        ops.approve.handle(tx, {
          versionId: version.id,
          expectedVersion: version.version,
          reason: REASON,
          environment: 'development',
          approverIsSoleHolder: true,
          actor: newUser(),
        }),
      );
      const row = (await auditRowsFor(db(), version.id)).at(-1);
      expect(row?.action).toBe('policy-version.approve');
      expect(row?.after_summary).not.toHaveProperty('selfApproval');
    });
  });

  describe('AC-09: invalid scopes and stale expected versions write nothing', () => {
    test('a version for one trade of a policy that takes none, or a malformed one, is POLICY_SCOPE_INVALID before any write', async () => {
      const { policies, declared } = declaredJobPolicies();
      const [policy] = policies;
      if (policy === undefined) throw new Error('no fixture policy');
      const ops = operations(observed(), { declared });
      const actor = newUser();
      for (const scope of [
        { geography: { country: 'US' }, trade: randomUUID() },
        { geography: { state: 'US-TX' } },
      ]) {
        const error = await appRejection(
          inRequest(db(), (tx) =>
            ops.create.handle(tx, {
              policyName: policy.name,
              scope,
              values: { limit: 3 },
              actor,
            }),
          ),
        );
        expect(error.code).toBe('POLICY_SCOPE_INVALID');
      }
      expect(
        await db().transaction((tx) => policyDefinitionRepository.findByName(tx, policy.name)),
      ).toBeUndefined();
      expect(await auditRowsOf(db(), actor.id)).toEqual([]);
    });

    test('C-10: a declared policy takes versions for one trade; the trade wins at the same place, and PE-7 holds', async () => {
      const {
        policies: [policy],
      } = declaredJobPolicies();
      if (policy === undefined) throw new Error('no fixture policy');
      const declared = createDeclaredPolicies([
        { definition: policy, contextSchema: JOB_CONTEXT_SCHEMA, tradeScopes: true },
      ]);
      const ops = operations(observed(), { declared });
      const source = createTrustRiskPolicySource({ ...observed(), declared }).forDatabase(db());
      const [trade, other] = [randomUUID(), randomUUID()];
      const winner = async (forTrade?: string, geography: object = STATE_SCOPE.geography) =>
        (
          await source.activeVersion(
            policy.name,
            { geography, ...(forTrade === undefined ? {} : { trade: forTrade }) } as never,
            new Date(),
          )
        )?.version;
      await walk(db(), ops, policy, { values: { limit: 3 } });
      expect(await winner(trade)).toBe('v1');
      await walk(db(), ops, policy, { scope: { ...STATE_SCOPE, trade }, values: { limit: 4 } });
      expect(await winner(trade)).toBe('v2');
      // another trade, or a job whose trade nobody named, keeps the version for every trade
      expect(await winner(other)).toBe('v1');
      expect(await winner()).toBe('v1');
      // a second version of the same trade and place closes the first and nothing else
      await walk(db(), ops, policy, { scope: { ...STATE_SCOPE, trade }, values: { limit: 5 } });
      expect([await winner(trade), await winner(other)]).toEqual(['v3', 'v1']);
      // a version for the whole country and another trade has no rule against the state's version
      const crossed = await appRejection(
        walk(db(), ops, policy, { scope: { geography: { country: 'US' }, trade: other } }),
      );
      expect(crossed.code).toBe('POLICY_SCOPE_CONFLICT');
      expect(await winner(other)).toBe('v1');
    });

    test('a stale expected version on validate, approve, activate and retire is VERSION_CONFLICT', async () => {
      const { policies, declared } = declaredJobPolicies();
      const [policy] = policies;
      if (policy === undefined) throw new Error('no fixture policy');
      const seen = observed();
      const ops = operations(seen, { declared });
      const creator = newUser();
      const steps = [
        [
          'DRAFT',
          (id: string, stale: number) =>
            inRequest(db(), (tx) =>
              ops.validate.handle(tx, { versionId: id, expectedVersion: stale, actor: creator }),
            ),
        ],
        [
          'VALIDATED',
          (id: string, stale: number) =>
            inRequest(db(), (tx) =>
              ops.approve.handle(tx, {
                versionId: id,
                expectedVersion: stale,
                reason: REASON,
                environment: 'staging',
                approverIsSoleHolder: false,
                actor: newUser(),
              }),
            ),
        ],
        [
          'APPROVED',
          (id: string, stale: number) =>
            inRequest(db(), (tx) =>
              ops.activate.handle(tx, {
                environment: 'development' as const,
                versionId: id,
                expectedVersion: stale,
                reason: REASON,
                actor: newUser(),
              }),
            ),
        ],
        [
          'ACTIVE',
          (id: string, stale: number) =>
            inRequest(db(), (tx) =>
              ops.retire.handle(tx, {
                versionId: id,
                expectedVersion: stale,
                reason: REASON,
                actor: newUser(),
              }),
            ),
        ],
      ] as const;
      for (const [state, run] of steps) {
        const version = await walk(db(), ops, policy, { until: state, creator });
        const audits = await auditRowsFor(db(), version.id);
        const error = await appRejection(run(version.id, version.version + 1));
        expect(error.code, state).toBe('VERSION_CONFLICT');
        expect(error.details, state).toEqual({ current_version: version.version });
        expect(await load(version.id), state).toMatchObject({ state, version: version.version });
        expect(await auditRowsFor(db(), version.id), state).toHaveLength(audits.length);
        if (state === 'ACTIVE') {
          // the ACTIVE version still stands alone: no activation guard moved
          const stored = await load(version.id);
          const active = await db().transaction((tx) =>
            policyVersionReadRepository.listByPolicyAndState(tx, stored?.policyDefinitionId ?? '', [
              'ACTIVE',
            ]),
          );
          expect(active.map((item) => item.id)).toEqual([version.id]);
        }
      }
      expect(
        seen
          .commandLines()
          .filter((line) => line.result === 'refused')
          .map((line) => line.error_code),
      ).toEqual(['VERSION_CONFLICT', 'VERSION_CONFLICT', 'VERSION_CONFLICT', 'VERSION_CONFLICT']);
      expect(seen.counts(COMMAND_FAILED.name)).toEqual([
        'command=ValidatePolicyVersion/error_code=VERSION_CONFLICT',
        'command=ApprovePolicyVersion/error_code=VERSION_CONFLICT',
        'command=ActivatePolicyVersion/error_code=VERSION_CONFLICT',
        'command=RetirePolicyVersion/error_code=VERSION_CONFLICT',
      ]);
      expect(seen.counts(POLICY_TRANSITION_REFUSED.name)).toHaveLength(4);
    });

    test('an unknown version is POLICY_VERSION_NOT_FOUND', async () => {
      const { declared } = declaredJobPolicies();
      const ops = operations(observed(), { declared });
      const error = await appRejection(
        inRequest(db(), (tx) =>
          ops.retire.handle(tx, {
            versionId: '00000000-0000-4000-8000-00000000dead',
            expectedVersion: 1,
            reason: REASON,
            actor: newUser(),
          }),
        ),
      );
      expect(error.code).toBe('POLICY_VERSION_NOT_FOUND');
    });
  });

  describe('AC-10: the audit row commits with the change, or neither does', () => {
    test('an audit writer that fails after the lifecycle write leaves neither the change nor a row', async () => {
      const { policies, declared } = declaredJobPolicies();
      const [policy] = policies;
      if (policy === undefined) throw new Error('no fixture policy');
      const creator = newUser();
      const version = await walk(db(), operations(observed(), { declared }), policy, {
        until: 'DRAFT',
        creator,
      });
      const failing = operations(observed(), {
        declared,
        audit: () => Promise.reject(new Error('audit store down')),
      });
      await expect(
        inRequest(db(), (tx) =>
          failing.validate.handle(tx, {
            versionId: version.id,
            expectedVersion: version.version,
            actor: creator,
          }),
        ),
      ).rejects.toThrow('audit store down');
      expect(await load(version.id)).toMatchObject({ state: 'DRAFT', version: version.version });
      expect(await auditRowsFor(db(), version.id)).toHaveLength(1);

      const name = declared.names[0] ?? '';
      const before = await db().transaction((tx) =>
        policyDefinitionRepository.findByName(tx, name),
      );
      await expect(
        inRequest(db(), (tx) =>
          failing.create.handle(tx, {
            policyName: name,
            scope: STATE_SCOPE,
            values: { limit: 3 },
            actor: newUser(),
          }),
        ),
      ).rejects.toThrow('audit store down');
      const after = await db().transaction((tx) => policyDefinitionRepository.findByName(tx, name));
      expect(after?.lastVersionNumber).toBe(before?.lastVersionNumber);
    });

    test('a throw after the handler inside the same transaction rolls back the change and its row', async () => {
      const { policies, declared } = declaredJobPolicies();
      const [policy] = policies;
      if (policy === undefined) throw new Error('no fixture policy');
      const ops = operations(observed(), { declared });
      const creator = newUser();
      const version = await walk(db(), ops, policy, { until: 'DRAFT', creator });
      await expect(
        inRequest(db(), async (tx) => {
          await ops.validate.handle(tx, {
            versionId: version.id,
            expectedVersion: version.version,
            actor: creator,
          });
          throw new Error('the route failed after the handler');
        }),
      ).rejects.toThrow('the route failed after the handler');
      expect(await load(version.id)).toMatchObject({ state: 'DRAFT', version: version.version });
      expect((await auditRowsFor(db(), version.id)).map((row) => row.action)).toEqual([
        'policy-version.create',
      ]);
    });

    test('a write fault inside the lifecycle (injected repository) leaves no audit row', async () => {
      const { policies, declared } = declaredJobPolicies();
      const [policy] = policies;
      if (policy === undefined) throw new Error('no fixture policy');
      const creator = newUser();
      const version = await walk(db(), operations(observed(), { declared }), policy, {
        until: 'DRAFT',
        creator,
      });
      const real = createPolicyVersionRepository();
      const faulty: PolicyVersionRepository = {
        ...real,
        save: () => Promise.reject(new Error('disk full')),
      };
      const ops = operations(observed(), { declared, versions: faulty });
      await expect(
        inRequest(db(), (tx) =>
          ops.validate.handle(tx, {
            versionId: version.id,
            expectedVersion: version.version,
            actor: creator,
          }),
        ),
      ).rejects.toThrow('disk full');
      expect(await auditRowsFor(db(), version.id)).toHaveLength(1);
    });

    /*
     * Review finding: the forced-failure proof covered only validate and create. Approve, activate
     * (two version rows: the new one and its closed predecessor), retire and abandon each get an
     * audit writer that fails after the state change, a throw after the handler, and (activate) a
     * fault on its second version write.
     */
    async function failureFixture() {
      const { policies, declared } = declaredJobPolicies();
      const [policy] = policies;
      if (policy === undefined) throw new Error('no fixture policy');
      const ops = operations(observed(), { declared });
      const predecessor = await walk(db(), ops, policy);
      const approved = await walk(db(), ops, policy, { until: 'APPROVED' });
      const validated = await walk(db(), ops, policy, { until: 'VALIDATED' });
      return { declared, ops, predecessor, approved, validated };
    }

    type Fixture = Awaited<ReturnType<typeof failureFixture>>;
    type Step = (ops: Operations, fixture: Fixture, tx: Transaction) => Promise<unknown>;

    const STEPS: readonly (readonly [string, Step, (fixture: Fixture) => PolicyVersionDto])[] = [
      [
        'approve',
        (ops, { validated }, tx) =>
          ops.approve.handle(tx, {
            versionId: validated.id,
            expectedVersion: validated.version,
            reason: REASON,
            environment: 'staging',
            approverIsSoleHolder: false,
            actor: newUser(),
          }),
        ({ validated }) => validated,
      ],
      [
        'activate',
        (ops, { approved }, tx) =>
          ops.activate.handle(tx, {
            environment: 'development' as const,
            versionId: approved.id,
            expectedVersion: approved.version,
            reason: REASON,
            actor: newUser(),
          }),
        ({ approved }) => approved,
      ],
      [
        'retire',
        (ops, { predecessor }, tx) =>
          ops.retire.handle(tx, {
            versionId: predecessor.id,
            expectedVersion: predecessor.version,
            reason: REASON,
            actor: newUser(),
          }),
        ({ predecessor }) => predecessor,
      ],
      [
        'abandon',
        (ops, { validated }, tx) =>
          ops.retire.handle(tx, {
            versionId: validated.id,
            expectedVersion: validated.version,
            reason: REASON,
            actor: newUser(),
          }),
        ({ validated }) => validated,
      ],
    ];

    /** Every fixture version, and its audit actions, exactly as they were before the step. */
    async function snapshot(fixture: Fixture) {
      const ids = [fixture.predecessor.id, fixture.approved.id, fixture.validated.id];
      return Promise.all(
        ids.map(async (id) => ({
          version: await load(id),
          audit: (await auditRowsFor(db(), id)).map((row) => row.action),
        })),
      );
    }

    test.each(STEPS)(
      '%s: an audit writer failing after the state change leaves no change and no row',
      async (_name, step) => {
        const fixture = await failureFixture();
        const before = await snapshot(fixture);
        const failing = operations(observed(), {
          declared: fixture.declared,
          audit: () => Promise.reject(new Error('audit store down')),
        });
        await expect(inRequest(db(), (tx) => step(failing, fixture, tx))).rejects.toThrow(
          'audit store down',
        );
        expect(await snapshot(fixture)).toEqual(before);
      },
    );

    test.each(STEPS)(
      '%s: a throw after the handler rolls back the change and its row',
      async (_name, step, target) => {
        const fixture = await failureFixture();
        const before = await snapshot(fixture);
        let inside: unknown;
        await expect(
          inRequest(db(), async (tx) => {
            await step(fixture.ops, fixture, tx);
            inside = (await policyVersionReadRepository.load(tx, target(fixture).id))?.state;
            throw new Error('the route failed after the handler');
          }),
        ).rejects.toThrow('the route failed after the handler');
        // the step changed the state inside the transaction; the rollback took it back
        expect(inside).not.toBe(target(fixture).state);
        expect(await snapshot(fixture)).toEqual(before);
      },
    );

    test('activate: a fault on its second version write leaves both versions and no row', async () => {
      const fixture = await failureFixture();
      const before = await snapshot(fixture);
      const real = createPolicyVersionRepository();
      let saves = 0;
      const faulty: PolicyVersionRepository = {
        ...real,
        save: (tx, changes) => {
          saves += 1;
          return saves === 2 ? Promise.reject(new Error('disk full')) : real.save(tx, changes);
        },
      };
      const ops = operations(observed(), { declared: fixture.declared, versions: faulty });
      await expect(
        inRequest(db(), (tx) =>
          ops.activate.handle(tx, {
            environment: 'development' as const,
            versionId: fixture.approved.id,
            expectedVersion: fixture.approved.version,
            reason: REASON,
            actor: newUser(),
          }),
        ),
      ).rejects.toThrow('disk full');
      expect(saves).toBe(2);
      expect(await snapshot(fixture)).toEqual(before);
      expect(before[0]?.version).toMatchObject({ state: 'ACTIVE', effectiveTo: null });
    });

    test('a command outside any unit of work writes nothing: the audit write refuses first', async () => {
      const { policies, declared } = declaredJobPolicies();
      const [policy] = policies;
      if (policy === undefined) throw new Error('no fixture policy');
      const ops = operations(observed(), { declared });
      await expect(
        db().transaction((tx) =>
          ops.create.handle(tx, {
            policyName: policy.name,
            scope: STATE_SCOPE,
            values: { limit: 3 },
            actor: newUser(),
          }),
        ),
      ).rejects.toBeInstanceOf(TypeError);
      expect(
        await db().transaction((tx) => policyDefinitionRepository.findByName(tx, policy.name)),
      ).toBeUndefined();
    });
  });

  describe('AC-10: a system actor on RetirePolicyVersion (H-5)', () => {
    async function activeVersion() {
      const { policies, declared } = declaredJobPolicies();
      const [policy] = policies;
      if (policy === undefined) throw new Error('no fixture policy');
      const version = await walk(db(), operations(observed(), { declared }), policy);
      return { declared, version };
    }

    test('an unlisted system actor is RISK_ACTOR_NOT_PERMITTED and nothing is written', async () => {
      const { declared, version } = await activeVersion();
      const ops = operations(observed(), {
        declared,
        systemActors: { registry: TEST_REGISTRY, keys: [] },
      });
      const error = await appRejection(
        inRequest(db(), (tx) =>
          ops.retire.handle(tx, {
            versionId: version.id,
            expectedVersion: version.version,
            reason: EFFECTIVE_WINDOW_CLOSED,
            actor: TEST_SYSTEM,
          }),
        ),
      );
      expect(error.code).toBe('RISK_ACTOR_NOT_PERMITTED');
      expect(error.details).toEqual({ operation: 'retire', actorType: 'system' });
      expect(await load(version.id)).toMatchObject({ state: 'ACTIVE', version: version.version });
    });

    test('a production composition lists only the PE-16 job: the registered retention-expiry actor is refused', async () => {
      const { declared, version } = await activeVersion();
      const ops = operations(observed(), { declared });
      const error = await appRejection(
        inRequest(db(), (tx) =>
          ops.retire.handle(tx, {
            versionId: version.id,
            expectedVersion: version.version,
            reason: EFFECTIVE_WINDOW_CLOSED,
            actor: { type: 'system', id: 'c4be69ce-95d0-43c4-a059-98de6da62645' },
          }),
        ),
      );
      expect(error.code).toBe('RISK_ACTOR_NOT_PERMITTED');
      expect(await load(version.id)).toMatchObject({ state: 'ACTIVE' });
    });

    test('a listed system actor with another reason is RISK_TRANSITION_REASON_REQUIRED (fixed-reason-required)', async () => {
      const { declared, version } = await activeVersion();
      const captured = capturingAudit();
      const ops = operations(observed(), {
        declared,
        systemActors: SYSTEM_ACTORS,
        audit: captured.audit,
      });
      for (const reason of ['The window closed', undefined, 'effective_window_closed']) {
        const error = await appRejection(
          inRequest(db(), (tx) =>
            ops.retire.handle(tx, {
              versionId: version.id,
              expectedVersion: version.version,
              reason,
              actor: TEST_SYSTEM,
            }),
          ),
        );
        expect(error.code).toBe('RISK_TRANSITION_REASON_REQUIRED');
        expect(error.details).toEqual({ reason: 'fixed-reason-required' });
      }
      expect(captured.inputs).toEqual([]);
      expect(await load(version.id)).toMatchObject({ state: 'ACTIVE', version: version.version });
    });

    test('a listed system actor never abandons a version', async () => {
      const { policies, declared } = declaredJobPolicies();
      const [policy] = policies;
      if (policy === undefined) throw new Error('no fixture policy');
      const draft = await walk(db(), operations(observed(), { declared }), policy, {
        until: 'APPROVED',
      });
      const ops = operations(observed(), {
        declared,
        systemActors: SYSTEM_ACTORS,
        audit: capturingAudit().audit,
      });
      const error = await appRejection(
        inRequest(db(), (tx) =>
          ops.retire.handle(tx, {
            versionId: draft.id,
            expectedVersion: draft.version,
            reason: EFFECTIVE_WINDOW_CLOSED,
            actor: TEST_SYSTEM,
          }),
        ),
      );
      expect(error.code).toBe('RISK_ACTOR_NOT_PERMITTED');
      expect(error.details).toEqual({ operation: 'abandon', actorType: 'system' });
      expect(await load(draft.id)).toMatchObject({ state: 'APPROVED' });
    });

    /** A version activated with a window ending a second from now, and a clock an hour later. */
    async function closingVersion() {
      const { policies, declared } = declaredJobPolicies();
      const [policy] = policies;
      if (policy === undefined) throw new Error('no fixture policy');
      const approved = await walk(db(), operations(observed(), { declared }), policy, {
        until: 'APPROVED',
      });
      const version = await inRequest(db(), (tx) =>
        operations(observed(), { declared }).activate.handle(tx, {
          environment: 'development' as const,
          versionId: approved.id,
          expectedVersion: approved.version,
          reason: REASON,
          effectiveTo: new Date(Date.now() + 1_000),
          actor: newUser(),
        }),
      );
      const later = () => new Date(Date.now() + 3_600_000);
      return { declared, version, later };
    }

    test('FIX-RISK-004 D7: the job actor on a version whose window is still open is RISK_ACTOR_NOT_PERMITTED, nothing written', async () => {
      const { declared, version } = await activeVersion();
      const ops = operations(observed(), { declared });
      const error = await appRejection(
        inRequest(db(), (tx) =>
          ops.retire.handle(tx, {
            versionId: version.id,
            expectedVersion: version.version,
            reason: EFFECTIVE_WINDOW_CLOSED,
            actor: JOB_ACTOR,
          }),
        ),
      );
      expect(error.code).toBe('RISK_ACTOR_NOT_PERMITTED');
      expect(error.details).toEqual({ operation: 'retire', actorType: 'system' });
      expect(await load(version.id)).toMatchObject({ state: 'ACTIVE', version: version.version });
      expect(await auditRowsOf(db(), JOB_ACTOR.id)).not.toContainEqual(
        expect.objectContaining({ resource_id: version.id }),
      );
    });

    test('FIX-RISK-004 D7: the job actor on a version whose window ends after the command clock is refused', async () => {
      const { declared, version } = await closingVersion();
      // the production clock: the window still runs for about a second
      const ops = operations(observed(), { declared });
      const error = await appRejection(
        inRequest(db(), (tx) =>
          ops.retire.handle(tx, {
            versionId: version.id,
            expectedVersion: version.version,
            reason: EFFECTIVE_WINDOW_CLOSED,
            actor: JOB_ACTOR,
          }),
        ),
      );
      expect(error.code).toBe('RISK_ACTOR_NOT_PERMITTED');
      expect(await load(version.id)).toMatchObject({ state: 'ACTIVE' });
    });

    test('the job listed actor with EFFECTIVE_WINDOW_CLOSED retires a closed window, with its real audit row (H-13 closed)', async () => {
      const { declared, version, later } = await closingVersion();
      const ops = operations(observed(), { declared, clock: later });
      const retired = await inRequest(db(), (tx) =>
        ops.retire.handle(tx, {
          versionId: version.id,
          expectedVersion: version.version,
          reason: EFFECTIVE_WINDOW_CLOSED,
          actor: JOB_ACTOR,
        }),
      );
      expect(retired.state).toBe('RETIRED');
      const rows = await auditRowsFor(db(), version.id, [JOB_ACTOR.id]);
      expect(rows.at(-1)).toMatchObject({
        actor_type: 'system',
        actor_id: JOB_ACTOR.id,
        action: 'policy-version.retire',
        resource_type: 'policy_version',
        resource_id: version.id,
        reason: EFFECTIVE_WINDOW_CLOSED,
        before_summary: { state: 'ACTIVE', policyName: version.policyName, policyVersion: 'v1' },
        after_summary: {
          state: 'RETIRED',
          operation: 'retire',
          policyName: version.policyName,
          policyVersion: 'v1',
        },
      });
    });
  });
});
