import { randomUUID } from 'node:crypto';

import { createPolicyEffectiveDateJob } from '@fixora/domain-trust-risk';
import { DATABASE_UNAVAILABLE } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { createOutbox } from '@fixora/platform-outbox';
import { loadEventContracts } from '@fixora/platform-events';
import {
  NOOP_TELEMETRY,
  createLogger,
  createMemorySink,
  runWithContext,
} from '@fixora/platform-observability';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type CallInput,
  type IdentityApi,
  type Principal,
  startIdentityApi,
} from './test-support/identity-api.js';
import {
  PATHS,
  REASON,
  TEXAS,
  adminUser,
  admins,
  auditRows,
  counts,
  fixturePolicies,
  outboxRows,
  knownHome,
  placeHold,
  transition,
  walk,
} from './test-support/risk-api.js';

/**
 * FIX-RISK-005 AC-11 and the failure and concurrency tests (decisions D11, D14): a forced database
 * failure after each mutating route's state change and audit write (`beforeCommit`) leaves no
 * `risk`, audit, outbox or idempotency row, and a retry with the same key then commits once; a
 * database unavailable before the handler is 503 with nothing written; two concurrent activations
 * at one exact scope with overlapping bounded windows commit once; the effective-date job and the
 * retire route race on one closed-window version to one retirement, one audit row and one event.
 */
const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

describe('FIX-RISK-005 failure and concurrency paths (AC-11)', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  const { policies, declared } = fixturePolicies(8);
  const name = (index: number): string => {
    const found = policies[index];
    if (found === undefined) throw new Error('no fixture policy');
    return found.name;
  };
  let author: Principal;
  let approver: Principal;

  beforeAll(async () => {
    api = await startIdentityApi({ declared, environment: 'staging' });
    author = (await adminUser(a())).principal;
    approver = (await adminUser(a())).principal;
    admins(a(), [author, approver]);
  });

  afterAll(async () => {
    await api?.close();
  });

  /** Fails the request's transaction after its work, then retries the same request once. */
  async function rolledBackThenCommitted(input: CallInput, success: number): Promise<void> {
    const key = `key-${randomUUID()}`;
    const before = await counts(a());
    a().faults.beforeCommit(() => {
      throw new Error('forced failure before commit');
    });
    try {
      const failed = await a().call({ ...input, key });
      expect([failed.status, failed.code], input.operationId).toEqual([500, 'INTERNAL_UNEXPECTED']);
    } finally {
      a().faults.beforeCommit(undefined);
    }
    expect(await counts(a()), input.operationId).toEqual(before);
    const retried = await a().call({ ...input, key });
    expect(retried.status, input.operationId).toBe(success);
    const after = await counts(a());
    expect(after.idempotency, input.operationId).toBe(before.idempotency + 1);
    expect(after.audit, input.operationId).toBe(before.audit + 1);
  }

  test('AC-11: each of the seven mutating routes rolls back state, audit, outbox and idempotency rows on a failure before commit', async () => {
    await rolledBackThenCommitted(
      {
        operationId: 'createPolicyVersion',
        method: 'POST',
        path: PATHS.create(name(0)),
        principal: author,
        body: { scope: TEXAS, values: { limit: 3 } },
      },
      201,
    );
    const draft = await walk(a(), author, approver, name(1), { until: 'DRAFT' });
    const id = draft.policy_version_id as string;
    await rolledBackThenCommitted(
      {
        operationId: 'validatePolicyVersion',
        method: 'POST',
        path: PATHS.transition(id, 'validate'),
        principal: author,
        body: { expected_version: draft.version },
      },
      200,
    );
    const validated = (
      await a().admin.rows<{ version: number }>(
        'SELECT version FROM risk.policy_versions WHERE id = $1',
        [id],
      )
    )[0]?.version;
    await rolledBackThenCommitted(
      {
        operationId: 'approvePolicyVersion',
        method: 'POST',
        path: PATHS.transition(id, 'approve'),
        principal: approver,
        body: { expected_version: validated, reason: REASON },
      },
      200,
    );
    const approved = (
      await a().admin.rows<{ version: number }>(
        'SELECT version FROM risk.policy_versions WHERE id = $1',
        [id],
      )
    )[0]?.version;
    await rolledBackThenCommitted(
      {
        operationId: 'activatePolicyVersion',
        method: 'POST',
        path: PATHS.transition(id, 'activate'),
        principal: approver,
        body: { expected_version: approved, reason: REASON },
      },
      200,
    );
    expect((await outboxRows(a(), id)).length).toBe(1);
    const active = (
      await a().admin.rows<{ version: number }>(
        'SELECT version FROM risk.policy_versions WHERE id = $1',
        [id],
      )
    )[0]?.version;
    await rolledBackThenCommitted(
      {
        operationId: 'retirePolicyVersion',
        method: 'POST',
        path: PATHS.transition(id, 'retire'),
        principal: approver,
        body: { expected_version: active, reason: REASON },
      },
      200,
    );
    expect((await outboxRows(a(), id)).length).toBe(2);
    await rolledBackThenCommitted(
      {
        operationId: 'placeRetentionHold',
        method: 'POST',
        path: PATHS.holds,
        principal: author,
        body: {
          subject_type: 'property',
          subject_id: await knownHome(a()),
          kind: 'legal',
          reason: 'Litigation notice',
        },
      },
      201,
    );
    const placed = await placeHold(a(), author);
    await rolledBackThenCommitted(
      {
        operationId: 'releaseRetentionHold',
        method: 'POST',
        path: PATHS.release(placed.data.hold_id as string),
        principal: approver,
        body: { expected_version: 1, reason: 'Matter closed' },
      },
      200,
    );
  });

  test('a database unavailable before the handler is 503 DATABASE_UNAVAILABLE; nothing is written', async () => {
    const before = await counts(a());
    try {
      a().faults.unavailable(new AppError(DATABASE_UNAVAILABLE));
      const refused = await a().call({
        operationId: 'createPolicyVersion',
        method: 'POST',
        path: PATHS.create(name(2)),
        principal: author,
        body: { scope: TEXAS, values: { limit: 3 } },
      });
      expect([refused.status, refused.code]).toEqual([503, 'DATABASE_UNAVAILABLE']);
    } finally {
      a().faults.unavailable(undefined);
    }
    expect(await counts(a())).toEqual(before);
  });

  test('two concurrent activations at one exact scope with overlapping bounded windows commit once', async () => {
    const start = new Date(Date.now() + 3_600_000).toISOString();
    const end = new Date(Date.now() + 7_200_000).toISOString();
    const one = await walk(a(), author, approver, name(3), { until: 'APPROVED' });
    const two = await walk(a(), author, approver, name(3), { until: 'APPROVED' });
    const outcomes = await Promise.all(
      [one, two].map((version) =>
        transition(a(), approver, 'activate', version.policy_version_id as string, {
          expected_version: version.version,
          reason: REASON,
          effective_from: start,
          effective_to: end,
        }),
      ),
    );
    expect(outcomes.map((outcome) => outcome.status).sort()).toEqual([200, 409]);
    const refused = outcomes.find((outcome) => outcome.status === 409);
    expect(['POLICY_SCOPE_CONFLICT', 'DATABASE_SERIALIZATION_FAILURE']).toContain(refused?.code);
    const active = await a().admin.rows<{ n: number }>(
      "SELECT count(*)::int AS n FROM risk.policy_versions WHERE id = ANY($1::uuid[]) AND state = 'ACTIVE'",
      [[one.policy_version_id as string, two.policy_version_id as string]],
    );
    expect(active[0]?.n).toBe(1);
  });

  test('the effective-date job and the retire route race on one closed-window version to one retirement', async () => {
    const approved = await walk(a(), author, approver, name(4), { until: 'APPROVED' });
    const id = approved.policy_version_id as string;
    // wide enough for the activation round trip on a slow runner
    const effectiveTo = new Date(Date.now() + 2_000);
    const activated = await transition(a(), approver, 'activate', id, {
      expected_version: approved.version,
      reason: REASON,
      effective_to: effectiveTo.toISOString(),
    });
    expect(activated.status).toBe(200);
    // the job reads the Node clock: the window is awaited until that clock is past it, not slept
    // through (a 400 ms window and a 600 ms pause let a slow activation or a slow runner decide
    // the result; docs/implementation/ci-run-time-2026-11.md section 6)
    while (Date.now() <= effectiveTo.getTime()) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const job = createPolicyEffectiveDateJob({
      database: a().database,
      outbox: createOutbox({ contracts: loadEventContracts({ repositoryRoot }) }),
      declared,
      logger: createLogger({
        identity: {
          service_name: 'fixora-worker',
          service_version: 'test',
          environment: 'development',
        },
        sink: createMemorySink(),
      }),
      telemetry: NOOP_TELEMETRY,
      settings: { intervalMs: 60_000, runBoundMs: 10_000 },
    });
    const correlationId = randomUUID();
    const [route] = await Promise.all([
      transition(a(), approver, 'retire', id, {
        expected_version: activated.data.version,
        reason: REASON,
      }),
      runWithContext({ correlation_id: correlationId }, () =>
        job.run({
          signal: new AbortController().signal,
          correlationId,
          runBoundMs: 10_000,
          boundReached: () => false,
        }),
      ),
    ]);
    expect([200, 409]).toContain(route.status);
    const retirements = (await auditRows(a(), id)).filter(
      (row) => row.action === 'policy-version.retire',
    );
    expect(retirements).toHaveLength(1);
    expect(
      (await outboxRows(a(), id)).filter((row) =>
        row.event_type.endsWith('policy_version_retired'),
      ),
    ).toHaveLength(1);
    const state = await a().admin.rows<{ state: string }>(
      'SELECT state FROM risk.policy_versions WHERE id = $1',
      [id],
    );
    expect(state[0]?.state).toBe('RETIRED');
  });
});
