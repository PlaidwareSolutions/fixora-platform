import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Database } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { systemActorId } from '@fixora/platform-events';
import { type Outbox, createOutboxDispatcher } from '@fixora/platform-outbox';
import { createMemoryEventPublisher, readOutboxEvents } from '@fixora/platform-outbox/testing';
import { createScheduler, readJobRunState } from '@fixora/platform-scheduler';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { DeclaredPolicies } from '../../domain/value-objects/declared-policies.js';
import { policyVersionReadRepository } from '../../infrastructure/repositories/policy-version-read-repository.js';
import {
  appRejection,
  connectTestDatabase,
} from '../../infrastructure/repositories/risk.test-support.js';
import {
  REASON,
  STATE_SCOPE,
  auditReads,
  declaredJobPolicies,
  inRequest,
  newUser,
  walk,
} from './application.integration.test-support.js';
import { observed, operations, repositoryOutbox } from './operations.test-support.js';
import {
  POLICY_EFFECTIVE_DATE_FAILURE_MESSAGE,
  POLICY_EFFECTIVE_DATE_JOB_NAME,
  createPolicyEffectiveDateJob,
} from './policy-effective-date-activation.js';
import { EFFECTIVE_WINDOW_CLOSED } from './retire-policy-version.js';

/**
 * FIX-RISK-004 AC-06, AC-07, AC-09 and AC-10 against a real PostgreSQL (decisions D6 to D8): the
 * `PolicyEffectiveDateActivation` job on the real FIX-DATA-007 scheduler (`tick`, its lease and run
 * state) retires versions whose window has closed as its registered system actor, each with its
 * audit row and one `POLICY_VERSION_RETIRED`; a second run writes nothing; the job racing a
 * retire command ends in exactly one retirement and one event; resolution ignores an expired
 * version whether or not the job ran; a failure on one version leaves the others retired; and the
 * job's outbox row is dispatched by the FIX-EVT-003 dispatcher. Time moves through the injected
 * clock: versions close a second after activation, and the job looks an hour ahead.
 */

const JOB_ACTOR_ID = systemActorId('trust-risk.policy-effective-date-activation');
const SETTINGS = { intervalMs: 300_000, runBoundMs: 60_000 };
const { auditRowsFor } = auditReads(readAuditEvents);
const RETIRED = 'fixora.trust_risk.policy_version_retired';

describe('FIX-RISK-004 policy effective-date job against a real PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const load = (id: string) => db().transaction((tx) => policyVersionReadRepository.load(tx, id));
  const rowsOf = (id: string) => readOutboxEvents(db(), { aggregateId: id });
  const retiredRowsOf = async (id: string) =>
    (await rowsOf(id)).filter((row) => row.event_type === RETIRED);
  const later =
    (ms = 3_600_000) =>
    () =>
      new Date(Date.now() + ms);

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

  /** The job on a real scheduler; `tick` runs one run in its unit of work and records it. */
  function scheduled(
    declared: DeclaredPolicies,
    options: { clock?: () => Date; outbox?: Outbox } = {},
  ) {
    const seen = observed();
    const job = createPolicyEffectiveDateJob({
      database: db(),
      outbox: options.outbox ?? repositoryOutbox(),
      declared,
      logger: seen.logger,
      telemetry: seen.telemetry,
      settings: SETTINGS,
      clock: options.clock ?? later(),
    });
    const scheduler = createScheduler({
      database: db(),
      logger: seen.logger,
      telemetry: seen.telemetry,
      jobs: [job],
    });
    return {
      seen,
      tick: async () => {
        const report = await scheduler.tick(POLICY_EFFECTIVE_DATE_JOB_NAME);
        const state = await db().transaction((tx) =>
          readJobRunState(tx, POLICY_EFFECTIVE_DATE_JOB_NAME),
        );
        return { report, state };
      },
    };
  }

  /**
   * Resolves once a backend of this database waits on a row lock (`pg_stat_activity`), or fails
   * after a bounded wait: the observable signal that the job's transaction is blocked behind the
   * administrator's open one (R2).
   */
  async function untilLockWaiter(timeoutMs = 10_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const { rows } = await db().transaction((tx) =>
        tx.query<{ readonly waiting: number }>(
          "SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
        ),
      );
      if ((rows[0]?.waiting ?? 0) > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error('the job transaction never waited on the lock');
  }

  /** Runs the job until nothing is due, so a test's counts are its own. */
  async function drain(declared: DeclaredPolicies, clock = later(7_200_000)): Promise<void> {
    for (let run = 0; run < 20; run += 1) {
      const { state } = await scheduled(declared, { clock }).tick();
      const summary = state?.last_summary as { selected?: number } | null | undefined;
      if (summary?.selected === 0) return;
    }
    throw new Error('the backlog did not drain');
  }

  /** A version of a fresh policy activated now with its window ending in `closesInMs` (or open). */
  async function activeVersion(closesInMs: number | null = 1_000) {
    const { policies, declared } = declaredJobPolicies();
    const [policy] = policies;
    if (policy === undefined) throw new Error('no fixture policy');
    const ops = operations(observed(), { declared });
    const approved = await walk(db(), ops, policy, { until: 'APPROVED' });
    const version = await inRequest(db(), (tx) =>
      ops.activate.handle(tx, {
        environment: 'development' as const,
        versionId: approved.id,
        expectedVersion: approved.version,
        reason: REASON,
        effectiveTo: closesInMs === null ? null : new Date(Date.now() + closesInMs),
        actor: newUser(),
      }),
    );
    return { declared, policy, version, ops };
  }

  test('AC-06: a run retires a closed window as the job, with its audit row and one POLICY_VERSION_RETIRED; a second run writes nothing', async () => {
    const { declared } = declaredJobPolicies();
    await drain(declared);
    const closed = await activeVersion(1_000);
    const notYet = await activeVersion(7_200_000);
    const open = await activeVersion(null);
    const job = scheduled(declared);

    const first = await job.tick();
    expect(first.report).toEqual({ status: 'ran', outcome: 'succeeded', recorded: true });
    expect(first.state?.last_summary).toEqual({
      selected: 1,
      retired: 1,
      skipped: 0,
      failed: 0,
      limited: false,
    });
    expect(await load(closed.version.id)).toMatchObject({ state: 'RETIRED' });
    expect(await load(notYet.version.id)).toMatchObject({ state: 'ACTIVE' });
    expect(await load(open.version.id)).toMatchObject({ state: 'ACTIVE' });

    const audit = (await auditRowsFor(db(), closed.version.id, [JOB_ACTOR_ID])).filter(
      (row) => row.action === 'policy-version.retire',
    );
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      actor_type: 'system',
      actor_id: JOB_ACTOR_ID,
      reason: EFFECTIVE_WINDOW_CLOSED,
      before_summary: { state: 'ACTIVE' },
      after_summary: { state: 'RETIRED', operation: 'retire' },
      correlation_id: first.state?.last_correlation_id,
    });
    const rows = await retiredRowsOf(closed.version.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actor_type: 'system',
      actor_id: JOB_ACTOR_ID,
      correlation_id: first.state?.last_correlation_id,
    });
    expect(rows[0]?.payload_json).toMatchObject({
      policy_version_id: closed.version.id,
      effective_from: closed.version.effectiveFrom,
      effective_to: closed.version.effectiveTo,
      retired_by: 'effective_window_closed',
    });
    expect(job.seen.counts('trust_risk.policy_version.retired')).toEqual(['path=window']);

    const second = await job.tick();
    expect(second.state?.last_summary).toEqual({
      selected: 0,
      retired: 0,
      skipped: 0,
      failed: 0,
      limited: false,
    });
    expect(await retiredRowsOf(closed.version.id)).toHaveLength(1);
    expect(await retiredRowsOf(notYet.version.id)).toEqual([]);
    expect(await retiredRowsOf(open.version.id)).toEqual([]);
  });

  test('AC-07: the job racing a retire command ends in exactly one retirement, one audit row and one event', async () => {
    const { declared } = declaredJobPolicies();
    await drain(declared);
    const { version, ops } = await activeVersion(1_000);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let handled: () => void = () => undefined;
    const commandHandled = new Promise<void>((resolve) => {
      handled = resolve;
    });
    // the administrator's retirement holds its transaction open after the command ran
    const command = inRequest(db(), async (tx) => {
      const result = await ops.retire.handle(tx, {
        versionId: version.id,
        expectedVersion: version.version,
        reason: REASON,
        actor: newUser(),
      });
      handled();
      await gate;
      return result;
    });
    await commandHandled;
    // the job reads the version as still ACTIVE (uncommitted) and waits on the policy's lock;
    // the gate opens only once its backend is observed waiting (R2: no fixed sleep)
    const run = scheduled(declared).tick();
    await untilLockWaiter();
    release();
    const [retired, { state }] = await Promise.all([command, run]);
    expect(retired.state).toBe('RETIRED');
    expect(state?.last_summary).toMatchObject({ selected: 1, retired: 0, skipped: 1, failed: 0 });
    expect(await retiredRowsOf(version.id)).toHaveLength(1);
    expect((await retiredRowsOf(version.id))[0]?.payload_json).toMatchObject({
      retired_by: 'command',
    });
    const audit = (await auditRowsFor(db(), version.id, [JOB_ACTOR_ID])).filter(
      (row) => row.action === 'policy-version.retire',
    );
    expect(audit).toHaveLength(1);
    expect(audit[0]?.actor_type).toBe('user');
  });

  test('AC-07: a command after the job finds nothing to do and writes no second event', async () => {
    const { declared } = declaredJobPolicies();
    await drain(declared);
    const { version, ops } = await activeVersion(1_000);
    await scheduled(declared).tick();
    const error = await appRejection(
      inRequest(db(), (tx) =>
        ops.retire.handle(tx, {
          versionId: version.id,
          expectedVersion: version.version,
          reason: REASON,
          actor: newUser(),
        }),
      ),
    );
    expect(['VERSION_CONFLICT', 'POLICY_VERSION_TRANSITION_INVALID']).toContain(error.code);
    expect(await retiredRowsOf(version.id)).toHaveLength(1);
  });

  test('AC-09: resolution ignores an expired version whether or not the job has run', async () => {
    const { version, ops, policy } = await activeVersion(1_000);
    const after = new Date(Date.now() + 60_000);
    const before = await db().transaction((tx) =>
      ops.getEffective.handle(tx, { policyName: policy.name, scope: STATE_SCOPE, at: after }),
    );
    expect(before.effective).toBeNull();
    // and at an instant inside the window it applies
    const inside = await db().transaction((tx) =>
      ops.getEffective.handle(tx, {
        policyName: policy.name,
        scope: STATE_SCOPE,
        at: new Date(Date.parse(version.effectiveFrom ?? '') + 1),
      }),
    );
    expect(inside.effective?.id).toBe(version.id);
    await drain(declaredJobPolicies().declared);
    expect(await load(version.id)).toMatchObject({ state: 'RETIRED' });
    const afterJob = await db().transaction((tx) =>
      ops.getEffective.handle(tx, { policyName: policy.name, scope: STATE_SCOPE, at: after }),
    );
    expect(afterJob.effective).toBeNull();
  });

  test('a failure on one version rolls back that version only; the next is retired and the run is partial', async () => {
    const { declared } = declaredJobPolicies();
    await drain(declared);
    const failing = await activeVersion(1_000);
    const passing = await activeVersion(2_000);
    const real = repositoryOutbox();
    const outbox: Outbox = {
      append: (tx, input) =>
        input.aggregate_id === failing.version.id
          ? Promise.reject(new Error('fixture: the outbox insert failed'))
          : real.append(tx, input),
    };
    const job = scheduled(declared, { outbox });
    const { report, state } = await job.tick();
    expect(report).toEqual({ status: 'ran', outcome: 'partial', recorded: true });
    expect(state?.last_summary).toEqual({
      selected: 2,
      retired: 1,
      skipped: 0,
      failed: 1,
      limited: false,
    });
    expect(await load(failing.version.id)).toMatchObject({ state: 'ACTIVE' });
    expect(await retiredRowsOf(failing.version.id)).toEqual([]);
    expect(
      (await auditRowsFor(db(), failing.version.id, [JOB_ACTOR_ID])).filter(
        (row) => row.action === 'policy-version.retire',
      ),
    ).toEqual([]);
    expect(await load(passing.version.id)).toMatchObject({ state: 'RETIRED' });
    expect(await retiredRowsOf(passing.version.id)).toHaveLength(1);
    expect(
      job.seen.sink.records.find(
        (record) =>
          record.message === POLICY_EFFECTIVE_DATE_FAILURE_MESSAGE &&
          record.policy_version_id === failing.version.id,
      ),
    ).toMatchObject({ level: 'error', error_code: 'Error', consecutive_failures: 1 });
    // the next run, with a working outbox, retires the one left
    await scheduled(declared).tick();
    expect(await load(failing.version.id)).toMatchObject({ state: 'RETIRED' });
  });

  test('AC-10: the job outbox row is dispatched to its queue by the existing dispatcher', async () => {
    const { declared } = declaredJobPolicies();
    await drain(declared);
    const { version } = await activeVersion(1_000);
    await scheduled(declared).tick();
    const [row] = await retiredRowsOf(version.id);
    if (row === undefined) throw new Error('no retired row');
    const publisher = createMemoryEventPublisher();
    const dispatcher = createOutboxDispatcher({
      database: db(),
      publisher,
      logger: observed().logger,
      settings: {
        batchSize: 1000,
        maxAttempts: 3,
        backoffBaseMs: 1_000,
        backoffMaxMs: 10_000,
        publishTimeoutMs: 5_000,
      },
    });
    for (let tick = 0; tick < 20; tick += 1) {
      const result = await dispatcher.tick();
      if (result.claimed === 0) break;
    }
    const published = publisher.published.find((envelope) => envelope.event_id === row.id);
    expect(published).toMatchObject({
      event_type: RETIRED,
      aggregate_id: version.id,
      actor_type: 'system',
      actor_id: JOB_ACTOR_ID,
      payload: { retired_by: 'effective_window_closed' },
    });
    const [after] = await retiredRowsOf(version.id);
    expect(after?.published_at).toBeInstanceOf(Date);
  });
});
