import { randomUUID } from 'node:crypto';

import { readAuditEvents } from '@fixora/platform-audit/testing';
import { DATABASE_UNAVAILABLE, type Database } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { AppError } from '@fixora/platform-errors';
import { systemActorId } from '@fixora/platform-events';
import { POLICY_UNRESOLVED, unresolved } from '@fixora/platform-policy';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { PolicyDecisionRepository } from '../../domain/aggregates/policy-decision-repository.js';
import {
  POLICY_DECISION_RECORDED,
  POLICY_EVALUATION_FAILED,
  POLICY_SOURCE_LOOKUP,
} from '../../domain/state-machines/lifecycle-metrics.js';
import { SYSTEM_ID, TEST_REGISTRY } from '../../domain/value-objects/fixtures.test-support.js';
import { createDeclaredPolicies } from '../../domain/value-objects/declared-policies.js';
import { createTrustRiskFacade } from '../../contracts/public.js';
import { createPolicyDecisionRepository } from '../../infrastructure/repositories/policy-decision-repository.js';
import { policyDefinitionRepository } from '../../infrastructure/repositories/policy-definition-repository.js';
import { policyVersionReadRepository } from '../../infrastructure/repositories/policy-version-read-repository.js';
import {
  appRejection,
  connectTestDatabase,
  newPolicyName,
  rejection,
} from '../../infrastructure/repositories/risk.test-support.js';
import { createPreviewPolicy } from '../queries/preview-policy.js';
import type { PolicySourceReads } from '../queries/policy-source.js';
import {
  JOB_CONTEXT_SCHEMA,
  type JobPolicy,
  STATE_SCOPE,
  capturingAudit,
  declaredJobPolicies,
  inRequest,
  inUnitOfWork,
  jobPolicy,
  newUser,
  requestIds,
  walk,
  auditReads,
} from './application.integration.test-support.js';
import {
  COMMERCE_RECONCILE_PAYMENTS_POLICIES,
  type EvaluatePolicyRequest,
  createEvaluatePolicy,
} from './evaluate-policy.js';
import { type Observed, observed, operations } from './operations.test-support.js';

/**
 * `EvaluatePolicy` against a real PostgreSQL (FIX-RISK-002 decision D10; AC-04, AC-05 and AC-06;
 * ADR-0010 PE-22, ADR-0011 S3): through the public facade on its own transactions, over a fixture
 * policy whose version is activated through the commands. One decision row per new operation id,
 * with the trace identifiers of the unit of work; an audit row for `deny` and `review` only; a
 * repeated operation id answers from the stored row whatever the key order, and refuses another
 * request; the S3 behaviour (a caller's rollback leaves the decision, a retry with a fresh id is
 * evaluated again); every fail-closed path returns no outcome and commits nothing.
 */

const SERVICE_VERSION = 'risk002-test';
const SUBJECT = Object.freeze({ type: 'property', id: '7d1f4c2a-3b5e-4a6d-8c9f-0e1d2c3b4a59' });
const TX_SUBJECT_PATH = STATE_SCOPE;

interface DecisionRow {
  readonly id: string;
  readonly operation_id: string;
  readonly subject_type: string;
  readonly subject_id: string;
  readonly inputs_scope: unknown;
  readonly inputs_context: unknown;
  readonly outcome: string;
  readonly reason_codes: readonly string[];
  readonly evaluated_at: Date;
  readonly service_version: string;
  readonly request_id: string | null;
  readonly correlation_id: string;
  readonly causation_id: string | null;
  readonly actor_type: string;
  readonly actor_id: string;
  readonly policy_name: string;
  readonly policy_version: string;
}

const { auditRowsFor } = auditReads(readAuditEvents);

describe('FIX-RISK-002 EvaluatePolicy against a real PostgreSQL', () => {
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

  async function decisionRows(operationId: string): Promise<DecisionRow[]> {
    const result = await db().transaction((tx) =>
      tx.query<DecisionRow & Record<string, unknown>>(
        'SELECT r.*, d.name AS policy_name, v.policy_version FROM risk.policy_decisions AS r JOIN risk.policy_definitions AS d ON d.id = r.policy_definition_id JOIN risk.policy_versions AS v ON v.id = r.policy_version_id WHERE r.operation_id = $1',
        [operationId],
      ),
    );
    return [...result.rows];
  }

  /** A fixture policy with an `ACTIVE` version (limit 3) at the Texas scope, activated through the commands. */
  async function activePolicy(
    values: Readonly<Record<string, unknown>> = { limit: 3 },
  ): Promise<{ policy: JobPolicy; declared: ReturnType<typeof declaredJobPolicies>['declared'] }> {
    const { policies, declared } = declaredJobPolicies();
    const [policy] = policies;
    if (policy === undefined) throw new Error('no fixture policy');
    await walk(db(), operations(observed(), { declared }), policy, { values });
    return { policy, declared };
  }

  function facadeFor(
    declared: ReturnType<typeof declaredJobPolicies>['declared'],
    seen: Observed = observed(),
  ) {
    return createTrustRiskFacade({
      database: db(),
      declared,
      logger: seen.logger,
      telemetry: seen.telemetry,
      serviceVersion: SERVICE_VERSION,
    });
  }

  function request(
    policy: JobPolicy,
    jobCount: number,
    extra: Partial<EvaluatePolicyRequest> = {},
  ): EvaluatePolicyRequest {
    return {
      policyName: policy.name,
      subject: SUBJECT,
      scope: TX_SUBJECT_PATH,
      context: { jobCount },
      operationId: randomUUID(),
      actor: newUser(),
      ...extra,
    };
  }

  describe('AC-04: one committed decision row per evaluation, audited for deny and review', () => {
    test('allow, review and deny are recorded with their inputs, version and trace ids', async () => {
      const { policy, declared } = await activePolicy();
      const seen = observed();
      const facade = facadeFor(declared, seen);
      for (const [jobCount, outcome, reason] of [
        [1, 'allow', 'WITHIN_LIMIT'],
        [3, 'review', 'AT_LIMIT'],
        [5, 'deny', 'OVER_LIMIT'],
      ] as const) {
        const ids = requestIds();
        const input = request(policy, jobCount);
        const result = await inUnitOfWork(() => facade.evaluatePolicy(input), ids);
        expect(result.decisionId).toMatch(/^[0-9a-f-]{36}$/);
        expect(result).toEqual({
          decisionId: result.decisionId,
          policyName: policy.name,
          policyVersion: 'v1',
          outcome,
          reasonCodes: [reason],
        });
        const rows = await decisionRows(input.operationId);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          id: result.decisionId,
          policy_name: policy.name,
          policy_version: 'v1',
          subject_type: SUBJECT.type,
          subject_id: SUBJECT.id,
          inputs_scope: TX_SUBJECT_PATH,
          inputs_context: { jobCount },
          outcome,
          reason_codes: [reason],
          service_version: SERVICE_VERSION,
          request_id: ids.request_id,
          correlation_id: ids.correlation_id,
          causation_id: null,
          actor_type: 'user',
          actor_id: input.actor.id,
        });
        expect(rows[0]?.evaluated_at).toBeInstanceOf(Date);
        const audits = await auditRowsFor(db(), result.decisionId, [input.actor.id]);
        if (outcome === 'allow') {
          expect(audits).toEqual([]);
        } else {
          expect(audits).toHaveLength(1);
          expect(audits[0]).toMatchObject({
            actor_type: 'user',
            actor_id: input.actor.id,
            action: 'policy-decision.record',
            resource_type: 'policy_decision',
            resource_id: result.decisionId,
            reason: null,
            before_summary: null,
            after_summary: {
              outcome,
              policyName: policy.name,
              policyVersion: 'v1',
              reasonCodes: [reason],
            },
            correlation_id: ids.correlation_id,
          });
        }
      }
      expect(seen.counts(POLICY_DECISION_RECORDED.name)).toEqual([
        'outcome=allow',
        'outcome=review',
        'outcome=deny',
      ]);
      expect(seen.counts(POLICY_SOURCE_LOOKUP.name)).toEqual([
        'result=found',
        'result=found',
        'result=found',
      ]);
      expect(
        seen.commandLines().map((line) => [line.operation, line.result, line.outcome]),
      ).toEqual([
        ['EvaluatePolicy', 'ok', 'allow'],
        ['EvaluatePolicy', 'ok', 'review'],
        ['EvaluatePolicy', 'ok', 'deny'],
      ]);
    });

    test('the context snapshot never reaches a log line or an audit summary', async () => {
      const { policy, declared } = await activePolicy();
      const seen = observed();
      const input = request(policy, 9, { context: { jobCount: 9, tier: 'priority' } });
      const result = await inUnitOfWork(() => facadeFor(declared, seen).evaluatePolicy(input));
      const text = JSON.stringify([
        seen.sink.records,
        await auditRowsFor(db(), result.decisionId, [input.actor.id]),
      ]);
      expect(text).not.toContain('priority');
      expect(text).not.toContain(SUBJECT.id);
    });
  });

  describe('AC-05: idempotent within one attempt (ADR-0011 S3)', () => {
    test('a repeated operation id returns the stored decision; one row and one audit row remain', async () => {
      const { policy, declared } = await activePolicy();
      const seen = observed();
      const facade = facadeFor(declared, seen);
      const input = request(policy, 7, {
        scope: { geography: { country: 'US', state: 'US-TX' } },
        context: { jobCount: 7, tier: 'standard' },
      });
      const first = await inUnitOfWork(() => facade.evaluatePolicy(input));
      const reordered = {
        ...input,
        scope: { geography: { state: 'US-TX', country: 'US' } },
        context: { tier: 'standard', jobCount: 7 },
      };
      const second = await inUnitOfWork(() => facade.evaluatePolicy(reordered));
      const third = await inUnitOfWork(() => facade.evaluatePolicy(input));
      expect(second).toEqual(first);
      expect(third).toEqual(first);
      expect(await decisionRows(input.operationId)).toHaveLength(1);
      expect(await auditRowsFor(db(), first.decisionId, [input.actor.id])).toHaveLength(1);
      expect(seen.counts(POLICY_DECISION_RECORDED.name)).toEqual(['outcome=deny']);
    });

    test('a repeat with another subject, context, scope or policy is POLICY_DECISION_OPERATION_MISMATCH', async () => {
      const { policy, declared } = await activePolicy();
      const other = await activePolicy();
      const facade = facadeFor(declared);
      const input = request(policy, 1);
      const first = await inUnitOfWork(() => facade.evaluatePolicy(input));
      for (const changed of [
        { ...input, subject: { type: 'property', id: randomUUID() } },
        { ...input, context: { jobCount: 2 } },
        { ...input, scope: { geography: { country: 'US' } } },
      ]) {
        const error = await appRejection(inUnitOfWork(() => facade.evaluatePolicy(changed)));
        expect(error.code).toBe('POLICY_DECISION_OPERATION_MISMATCH');
        expect(error.details).toBeUndefined();
      }
      const otherFacade = facadeFor(other.declared);
      const error = await appRejection(
        inUnitOfWork(() => otherFacade.evaluatePolicy({ ...input, policyName: other.policy.name })),
      );
      expect(error.code).toBe('POLICY_DECISION_OPERATION_MISMATCH');
      const rows = await decisionRows(input.operationId);
      expect(rows.map((row) => row.id)).toEqual([first.decisionId]);
    });

    test("S3: the caller's rollback keeps the decision; a retry with a fresh id is evaluated again", async () => {
      const { policy, declared } = await activePolicy();
      const facade = facadeFor(declared);
      const firstInput = request(policy, 1);
      let first: Awaited<ReturnType<typeof facade.evaluatePolicy>> | undefined;
      const callerFailure = await rejection(
        inRequest(db(), async () => {
          first = await facade.evaluatePolicy(firstInput);
          expect(first.outcome).toBe('allow');
          throw new Error('the caller failed after the decision');
        }),
      );
      expect(callerFailure).toBeInstanceOf(Error);
      if (first === undefined) throw new Error('no first decision');
      // the facts changed before the retried request; the retry runs the handler again, with a fresh id
      const retry = await inUnitOfWork(() =>
        facade.evaluatePolicy(request(policy, 5, { actor: firstInput.actor })),
      );
      expect(retry.outcome).toBe('deny');
      expect(retry.decisionId).not.toBe(first.decisionId);
      const kept = await decisionRows(firstInput.operationId);
      expect(kept.map((row) => [row.id, row.outcome])).toEqual([[first.decisionId, 'allow']]);
    });
  });

  describe('AC-06: every failure returns no outcome and commits nothing', () => {
    test('a declared policy with no version is POLICY_UNRESOLVED', async () => {
      const { policies, declared } = declaredJobPolicies();
      const [policy] = policies;
      if (policy === undefined) throw new Error('no fixture policy');
      const seen = observed();
      const input = request(policy, 1);
      const error = await appRejection(
        inUnitOfWork(() => facadeFor(declared, seen).evaluatePolicy(input)),
      );
      expect(error.code).toBe(POLICY_UNRESOLVED.code);
      expect(await decisionRows(input.operationId)).toEqual([]);
      expect(seen.counts(POLICY_EVALUATION_FAILED.name)).toEqual(['error_code=POLICY_UNRESOLVED']);
      expect(seen.commandLines().at(-1)).toMatchObject({
        level: 'warn',
        operation: 'EvaluatePolicy',
        result: 'refused',
        error_code: 'POLICY_UNRESOLVED',
        policy_name: policy.name,
      });
    });

    test('a version holding a governed placeholder is POLICY_UNRESOLVED', async () => {
      const { policy, declared } = await activePolicy({ limit: unresolved('FD-99') });
      const input = request(policy, 1);
      const error = await appRejection(
        inUnitOfWork(() => facadeFor(declared).evaluatePolicy(input)),
      );
      expect(error.code).toBe(POLICY_UNRESOLVED.code);
      expect(await decisionRows(input.operationId)).toEqual([]);
    });

    test('a context outside its schema is POLICY_CONTEXT_INVALID with no lookup and no row', async () => {
      const { policy, declared } = await activePolicy();
      const seen = observed();
      for (const context of [{ jobCount: 'two' }, { jobCount: 1, homeAddress: 'x' }, {}]) {
        const input = request(policy, 1, { context });
        const error = await appRejection(
          inUnitOfWork(() => facadeFor(declared, seen).evaluatePolicy(input)),
        );
        expect(error.code).toBe('POLICY_CONTEXT_INVALID');
        expect(await decisionRows(input.operationId)).toEqual([]);
      }
      expect(seen.counts(POLICY_SOURCE_LOOKUP.name)).toEqual([]);
    });

    test('an incomplete subject path is a TypeError before any lookup', async () => {
      const { policy, declared } = await activePolicy();
      const seen = observed();
      const input = request(policy, 1, { scope: { geography: { state: 'US-TX' } } });
      await expect(
        inUnitOfWork(() => facadeFor(declared, seen).evaluatePolicy(input)),
      ).rejects.toBeInstanceOf(TypeError);
      expect(seen.counts(POLICY_SOURCE_LOOKUP.name)).toEqual([]);
      expect(await decisionRows(input.operationId)).toEqual([]);
    });

    test('a failing version read is POLICY_SOURCE_UNAVAILABLE; nothing is written', async () => {
      const { policy, declared } = await activePolicy();
      const seen = observed();
      const read: PolicySourceReads = {
        definitions: policyDefinitionRepository,
        versions: {
          listByPolicyAndState: () => Promise.reject(new AppError(DATABASE_UNAVAILABLE)),
        },
      };
      const evaluate = createEvaluatePolicy({
        logger: seen.logger,
        telemetry: seen.telemetry,
        declared,
        serviceVersion: SERVICE_VERSION,
        read,
      });
      const input = request(policy, 1);
      const error = await appRejection(inUnitOfWork(() => evaluate.evaluate(db(), input)));
      expect(error.code).toBe('POLICY_SOURCE_UNAVAILABLE');
      expect(error.retryable).toBe(true);
      expect(await decisionRows(input.operationId)).toEqual([]);
      expect(seen.counts(POLICY_EVALUATION_FAILED.name)).toEqual([
        'error_code=POLICY_SOURCE_UNAVAILABLE',
      ]);
      expect(seen.commandLines().at(-1)).toMatchObject({ level: 'error', result: 'failed' });
    });

    test('a database that rejects at BEGIN is DATABASE_UNAVAILABLE, fail-closed (D10 reading)', async () => {
      const { policy, declared } = await activePolicy();
      const seen = observed();
      const facade = createTrustRiskFacade({
        database: { transaction: () => Promise.reject(new AppError(DATABASE_UNAVAILABLE)) },
        declared,
        logger: seen.logger,
        telemetry: seen.telemetry,
        serviceVersion: SERVICE_VERSION,
      });
      const input = request(policy, 1);
      const error = await appRejection(inUnitOfWork(() => facade.evaluatePolicy(input)));
      expect(error.code).toBe(DATABASE_UNAVAILABLE.code);
      expect(seen.counts(POLICY_EVALUATION_FAILED.name)).toEqual([
        `error_code=${DATABASE_UNAVAILABLE.code}`,
      ]);
    });

    test('a decision persist failure throws; nothing is committed and no outcome returned', async () => {
      const { policy, declared } = await activePolicy();
      const real = createPolicyDecisionRepository();
      const decisions: PolicyDecisionRepository = {
        ...real,
        append: () => Promise.reject(new Error('decision store full')),
      };
      const seen = observed();
      const evaluate = createEvaluatePolicy({
        logger: seen.logger,
        telemetry: seen.telemetry,
        declared,
        serviceVersion: SERVICE_VERSION,
        decisions,
      });
      const input = request(policy, 1);
      await expect(inUnitOfWork(() => evaluate.evaluate(db(), input))).rejects.toThrow(
        'decision store full',
      );
      expect(await decisionRows(input.operationId)).toEqual([]);
      expect(seen.counts(POLICY_DECISION_RECORDED.name)).toEqual([]);
      expect(seen.counts(POLICY_EVALUATION_FAILED.name)).toEqual(['error_code=Error']);
    });

    test('an audit failure on deny rolls back the decision row', async () => {
      const { policy, declared } = await activePolicy();
      const seen = observed();
      const evaluate = createEvaluatePolicy({
        logger: seen.logger,
        telemetry: seen.telemetry,
        declared,
        serviceVersion: SERVICE_VERSION,
        audit: () => Promise.reject(new Error('audit store down')),
      });
      const deny = request(policy, 9);
      await expect(inUnitOfWork(() => evaluate.evaluate(db(), deny))).rejects.toThrow(
        'audit store down',
      );
      expect(await decisionRows(deny.operationId)).toEqual([]);
      // an allow writes no audit row, so the failing writer is never called
      const allow = request(policy, 1);
      await expect(inUnitOfWork(() => evaluate.evaluate(db(), allow))).resolves.toMatchObject({
        outcome: 'allow',
      });
    });

    test('an ambiguous resolution raised by the source stays POLICY_UNRESOLVED (D8)', async () => {
      const { policy, declared } = await activePolicy();
      const seen = observed();
      const read: PolicySourceReads = {
        definitions: policyDefinitionRepository,
        versions: {
          listByPolicyAndState: () =>
            Promise.reject(
              new AppError(POLICY_UNRESOLVED, { cause: new Error('v1, v2 are incomparable') }),
            ),
        },
      };
      const evaluate = createEvaluatePolicy({
        logger: seen.logger,
        telemetry: seen.telemetry,
        declared,
        serviceVersion: SERVICE_VERSION,
        read,
      });
      const input = request(policy, 1);
      const error = await appRejection(inUnitOfWork(() => evaluate.evaluate(db(), input)));
      expect(error.code).toBe(POLICY_UNRESOLVED.code);
      expect(seen.counts(POLICY_SOURCE_LOOKUP.name)).toEqual(['result=conflict']);
      expect(await decisionRows(input.operationId)).toEqual([]);
    });

    test('no unit of work, a malformed operation id or actor is a TypeError before any statement', async () => {
      const { policy, declared } = await activePolicy();
      const calls: string[] = [];
      const facade = createTrustRiskFacade({
        database: {
          transaction: (fn) => {
            calls.push('transaction');
            return db().transaction(fn);
          },
        },
        declared,
        logger: observed().logger,
        telemetry: observed().telemetry,
        serviceVersion: SERVICE_VERSION,
      });
      await expect(facade.evaluatePolicy(request(policy, 1))).rejects.toBeInstanceOf(TypeError);
      await expect(
        inUnitOfWork(() => facade.evaluatePolicy(request(policy, 1, { operationId: 'op-1' }))),
      ).rejects.toBeInstanceOf(TypeError);
      await expect(
        inUnitOfWork(() =>
          facade.evaluatePolicy(
            request(policy, 1, { actor: { type: 'anonymous', id: randomUUID() } as never }),
          ),
        ),
      ).rejects.toBeInstanceOf(TypeError);
      await expect(
        inUnitOfWork(() =>
          facade.evaluatePolicy(request(policy, 1, { actor: { type: 'system', id: SYSTEM_ID } })),
        ),
      ).rejects.toBeInstanceOf(TypeError);
      expect(calls).toEqual([]);
    });

    test('previewPolicy returns the same outcome with no decision or audit row', async () => {
      const { policy, declared } = await activePolicy();
      const seen = observed();
      const preview = createPreviewPolicy({
        logger: seen.logger,
        telemetry: seen.telemetry,
        declared,
      });
      const before = await db().transaction((tx) =>
        tx.query<{ count: string }>(
          'SELECT count(*)::text AS count FROM risk.policy_decisions AS r JOIN risk.policy_definitions AS d ON d.id = r.policy_definition_id WHERE d.name = $1',
          [policy.name],
        ),
      );
      const result = await db().transaction((tx) =>
        preview.handle(tx, {
          policyName: policy.name,
          subject: SUBJECT,
          scope: TX_SUBJECT_PATH,
          context: { jobCount: 9 },
        }),
      );
      expect(result).toEqual({
        policyName: policy.name,
        policyVersion: 'v1',
        outcome: 'deny',
        reasonCodes: ['OVER_LIMIT'],
      });
      const after = await db().transaction((tx) =>
        tx.query<{ count: string }>(
          'SELECT count(*)::text AS count FROM risk.policy_decisions AS r JOIN risk.policy_definitions AS d ON d.id = r.policy_definition_id WHERE d.name = $1',
          [policy.name],
        ),
      );
      expect(after.rows[0]?.count).toBe(before.rows[0]?.count);
    });
  });

  test('ADR-0012: a registered system actor EvaluatePolicy does not list is refused, nothing written', async () => {
    // Review finding: EvaluatePolicy admitted any registered system actor (retention-expiry too).
    const { policy, declared } = await activePolicy();
    const captured = capturingAudit();
    const seen = observed();
    const production = createEvaluatePolicy({
      logger: seen.logger,
      telemetry: seen.telemetry,
      declared,
      serviceVersion: SERVICE_VERSION,
      audit: captured.audit,
    });
    const unlisted = createEvaluatePolicy({
      logger: seen.logger,
      telemetry: seen.telemetry,
      declared,
      serviceVersion: SERVICE_VERSION,
      systemActors: { registry: TEST_REGISTRY, keys: [] },
      audit: captured.audit,
    });
    for (const [evaluate, id] of [
      [production, systemActorId('retention-expiry')],
      [unlisted, SYSTEM_ID],
    ] as const) {
      const input = request(policy, 9, { actor: { type: 'system', id } });
      const error = await appRejection(inUnitOfWork(() => evaluate.evaluate(db(), input)));
      expect(error.code).toBe('RISK_ACTOR_NOT_PERMITTED');
      expect(error.details).toEqual({ operation: 'evaluate', actorType: 'system' });
      expect(JSON.stringify(error)).not.toContain(id);
      expect(await decisionRows(input.operationId)).toEqual([]);
    }
    expect(captured.inputs).toEqual([]);
  });

  test("FIX-FUL-002 F6: the matching job may evaluate Fulfillment policies only; another domain's policy is refused, nothing written", async () => {
    const { policy, declared } = await activePolicy();
    const seen = observed();
    const production = createEvaluatePolicy({
      logger: seen.logger,
      telemetry: seen.telemetry,
      declared,
      serviceVersion: SERVICE_VERSION,
      audit: capturingAudit().audit,
    });
    const input = request(policy, 9, {
      actor: { type: 'system', id: systemActorId('fulfillment.matching-job') },
    });
    const error = await appRejection(inUnitOfWork(() => production.evaluate(db(), input)));
    expect(error.code).toBe('RISK_ACTOR_NOT_PERMITTED');
    expect(error.details).toEqual({ operation: 'evaluate', actorType: 'system' });
    expect(await decisionRows(input.operationId)).toEqual([]);
  });

  test("G-COM-004-11: the payout evaluation's actor may evaluate the payout release policy only; any other is refused, nothing written", async () => {
    // the other two rules Commerce declares, and one of no domain
    const others = ['commerce.refund', 'commerce.platform-fee', newPolicyName()].map((name) =>
      jobPolicy(name),
    );
    const seen = observed();
    const production = createEvaluatePolicy({
      logger: seen.logger,
      telemetry: seen.telemetry,
      declared: createDeclaredPolicies(
        others.map((definition) => ({ definition, contextSchema: JOB_CONTEXT_SCHEMA })),
      ),
      serviceVersion: SERVICE_VERSION,
      audit: capturingAudit().audit,
    });
    for (const policy of others) {
      const input = request(policy, 9, {
        actor: { type: 'system', id: systemActorId('commerce.reconcile-payments') },
      });
      const error = await appRejection(inUnitOfWork(() => production.evaluate(db(), input)));
      expect(error.code, policy.name).toBe('RISK_ACTOR_NOT_PERMITTED');
      expect(error.details).toEqual({ operation: 'evaluate', actorType: 'system' });
      expect(await decisionRows(input.operationId)).toEqual([]);
    }
    expect(COMMERCE_RECONCILE_PAYMENTS_POLICIES).toEqual(['commerce.payout-release']);
  });

  test('a registered system caller is recorded as the actor; its deny audit input names it (D5)', async () => {
    const { policy, declared } = await activePolicy();
    const captured = capturingAudit();
    const seen = observed();
    const evaluate = createEvaluatePolicy({
      logger: seen.logger,
      telemetry: seen.telemetry,
      declared,
      serviceVersion: SERVICE_VERSION,
      systemActors: { registry: TEST_REGISTRY, keys: [], evaluateKeys: ['test.trust-risk-job'] },
      audit: captured.audit,
    });
    const input = request(policy, 9, { actor: { type: 'system', id: SYSTEM_ID } });
    const result = await inUnitOfWork(() => evaluate.evaluate(db(), input));
    expect(result.outcome).toBe('deny');
    const [row] = await decisionRows(input.operationId);
    expect(row).toMatchObject({ actor_type: 'system', actor_id: SYSTEM_ID });
    expect(captured.inputs).toEqual([
      {
        actor: { type: 'system', id: SYSTEM_ID },
        action: 'policy-decision.record',
        resource: { type: 'policy_decision', id: result.decisionId },
        after: {
          outcome: 'deny',
          policyName: policy.name,
          policyVersion: 'v1',
          reasonCodes: ['OVER_LIMIT'],
        },
      },
    ]);
    const version = await db().transaction((tx) =>
      policyVersionReadRepository.findByLabel(tx, policy.name, 'v1'),
    );
    expect(version?.state).toBe('ACTIVE');
  });
  describe('FIX-RISK-005 AC-09: every fail-closed path, none returns allow or writes caller state', () => {
    /** The decision rows: the state an evaluation could leave behind (audit rows read by actor). */
    async function decisionCount(): Promise<number> {
      return db().transaction(async (tx) => {
        const { rows } = await tx.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM risk.policy_decisions',
        );
        return rows[0]?.n ?? -1;
      });
    }

    test('no version, a placeholder, an ambiguous scope, the source unavailable and a persist failure', async () => {
      const unversioned = declaredJobPolicies();
      const placeholder = await activePolicy({ limit: unresolved('FD-99') });
      const healthy = await activePolicy();
      const seen = observed();
      const ambiguousRead: PolicySourceReads = {
        definitions: policyDefinitionRepository,
        versions: {
          listByPolicyAndState: () =>
            Promise.reject(new AppError(POLICY_UNRESOLVED, { cause: new Error('incomparable') })),
        },
      };
      const unavailableRead: PolicySourceReads = {
        definitions: policyDefinitionRepository,
        versions: {
          listByPolicyAndState: () => Promise.reject(new AppError(DATABASE_UNAVAILABLE)),
        },
      };
      const failingDecisions: PolicyDecisionRepository = {
        ...createPolicyDecisionRepository(),
        append: () => Promise.reject(new Error('decision store full')),
      };
      const base = {
        logger: seen.logger,
        telemetry: seen.telemetry,
        serviceVersion: SERVICE_VERSION,
      };
      const [unversionedPolicy] = unversioned.policies;
      if (unversionedPolicy === undefined) throw new Error('no fixture policy');
      const actor = newUser();
      const ask = (policy: JobPolicy) => request(policy, 1, { actor });
      const cases: readonly [string, () => Promise<unknown>, string][] = [
        [
          'no version',
          () => facadeFor(unversioned.declared).evaluatePolicy(ask(unversionedPolicy)),
          POLICY_UNRESOLVED.code,
        ],
        [
          'a placeholder',
          () => facadeFor(placeholder.declared).evaluatePolicy(ask(placeholder.policy)),
          POLICY_UNRESOLVED.code,
        ],
        [
          'an ambiguous scope',
          () =>
            createEvaluatePolicy({
              ...base,
              declared: healthy.declared,
              read: ambiguousRead,
            }).evaluate(db(), ask(healthy.policy)),
          POLICY_UNRESOLVED.code,
        ],
        [
          'the source unavailable',
          () =>
            createEvaluatePolicy({
              ...base,
              declared: healthy.declared,
              read: unavailableRead,
            }).evaluate(db(), ask(healthy.policy)),
          'POLICY_SOURCE_UNAVAILABLE',
        ],
        [
          'a persist failure',
          () =>
            createEvaluatePolicy({
              ...base,
              declared: healthy.declared,
              decisions: failingDecisions,
            }).evaluate(db(), ask(healthy.policy)),
          'Error',
        ],
      ];
      for (const [name, run, code] of cases) {
        const before = await decisionCount();
        let outcome: unknown;
        let failure: unknown;
        try {
          outcome = await inUnitOfWork(run);
        } catch (error) {
          failure = error;
        }
        expect(outcome, name).toBeUndefined();
        expect(failure, name).toBeInstanceOf(Error);
        const failureCode =
          failure instanceof AppError ? failure.code : (failure as Error | undefined)?.name;
        expect(failureCode, name).toBe(code);
        expect(await decisionCount(), name).toBe(before);
        expect(await readAuditEvents(db(), { actorId: actor.id }), name).toEqual([]);
      }
      // the healthy policy still answers allow, so the refusals above are the paths, not the fixture
      await expect(
        inUnitOfWork(() => facadeFor(healthy.declared).evaluatePolicy(request(healthy.policy, 1))),
      ).resolves.toMatchObject({ outcome: 'allow' });
    });
  });
});
