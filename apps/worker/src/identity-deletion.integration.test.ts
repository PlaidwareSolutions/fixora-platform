import { randomUUID } from 'node:crypto';

import {
  createDeclaredPolicies,
  deletionVetoWindowContextSchema,
  deletionVetoWindowPolicy,
} from '@fixora/domain-trust-risk';
import {
  DELETION_SWEEP_ACTOR_KEY,
  createIdentityDeletionRequestedConsumer,
  createDeletionSweepJob,
  createTrustRiskApplication,
} from '@fixora/domain-trust-risk/application';
import {
  ERASURE_HARD_DELETE_ACTOR_KEY,
  createCustomerIdentityWorker,
} from '@fixora/domain-customer-identity/application';
import {
  ACCOUNT_ERASURE_HELD_ACTION,
  ERASURE_HELD_REPORT_CONSUMER,
  createServiceWorker,
} from '@fixora/domain-service-execution/application';
import {
  ERASURE_HELD_REPORT_CONSUMER as FULFILLMENT_HELD_REPORT_CONSUMER,
  createFulfillmentWorker,
} from '@fixora/domain-marketplace-fulfillment/application';
import {
  NO_REQUIREMENTS,
  SUPPLY_HELD_REPORT_CONSUMER,
  UNKNOWN_BLOCK_STATE,
  UNKNOWN_SERVICE_AREA,
  createSupplyWorker,
} from '@fixora/domain-marketplace-supply/application';
import {
  OPERATIONS_HELD_REPORT_CONSUMER,
  createOperationsWorker,
} from '@fixora/domain-operations/application';
import { SecretValue } from '@fixora/platform-config';
import { type Database, type Transaction, createDatabase } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import {
  SYSTEM_ACTORS,
  findRepositoryRoot,
  loadEventContracts,
  systemActorId,
} from '@fixora/platform-events';
import {
  NOOP_TELEMETRY,
  createLogger,
  createMemorySink,
  runWithContext,
} from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
import { EVENT_DISPATCH_JOB, type EventJob } from '@fixora/platform-queues';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { createConsumerRouter } from './consumers.js';
import { FULFILLMENT_JOB_SETTINGS, FULFILLMENT_RETRY_SETTINGS } from './fulfillment-config.js';

/**
 * FIX-ID-006 Part B end to end (ADR-0017) against a real PostgreSQL, through the worker's consumer
 * router (the FIX-ID-004 runner) and the real outbox: a due deletion request records an erasure
 * intent, Trust & Risk reads the DECIDED veto window and the holds in its own schema and answers
 * through the outbox, Customer & Identity stores the answer and the erasure pass erases only what
 * was cleared and is past its window. The veto window is a policy version created by the test (24
 * hours supplied as data); the literal appears nowhere in the code under test.
 */

const IDENTITY = {
  service_name: 'fixora-worker',
  service_version: 'test',
  environment: 'development' as const,
};
const HOUR = 3_600_000;
const WINDOW_HOURS = 24;
const T0 = new Date('2099-01-01T12:00:00.000Z');
const at = (hours: number): Date => new Date(T0.getTime() + hours * HOUR);
const SWEEP_ACTOR = {
  type: 'system' as const,
  id: systemActorId(DELETION_SWEEP_ACTOR_KEY, SYSTEM_ACTORS),
};
const HARD_ACTOR = {
  type: 'system' as const,
  id: systemActorId(ERASURE_HARD_DELETE_ACTOR_KEY, SYSTEM_ACTORS),
};
const ADMIN = { type: 'user' as const, id: '0b8f2c3e-5d1a-4f6b-9c7d-2e4a6b8c0d1e' };
const APPROVER = { type: 'user' as const, id: '1c9a3d4f-6e2b-4a7c-8d8e-3f5b7c9d1e2f' };

function databaseUrl(): string {
  const value = process.env.DATABASE_URL;
  if (value === undefined || value === '') throw new Error('DATABASE_URL must be set');
  return value;
}

describe('FIX-ID-006 Part B account erasure under the two-phase protocol, end to end', () => {
  const sink = createMemorySink();
  const logger = createLogger({ identity: IDENTITY, sink, level: 'debug' });
  const contracts = loadEventContracts({ repositoryRoot: findRepositoryRoot(process.cwd()) ?? '' });
  const outbox = createOutbox({ contracts });
  const declared = createDeclaredPolicies([
    { definition: deletionVetoWindowPolicy, contextSchema: deletionVetoWindowContextSchema },
  ]);
  let now = T0;
  let holdReadFails = false;
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('not initialised');
    return database;
  };
  const ta = (): DatabaseTestAdmin => {
    if (admin === undefined) throw new Error('not initialised');
    return admin;
  };
  const unit = <T>(work: () => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, work);
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    unit(() => db().transaction(work));

  const trDeps = () => ({
    outbox,
    logger,
    telemetry: NOOP_TELEMETRY,
    clock: () => now,
    ...(holdReadFails
      ? { holds: { isHeld: () => Promise.reject(new Error('hold read unavailable')) } }
      : {}),
  });
  const identityWorker = () =>
    createCustomerIdentityWorker({
      database: db(),
      logger,
      telemetry: NOOP_TELEMETRY,
      outbox,
      accountDeletion: { intervalMs: 3_600_000, runBoundMs: 60_000 },
      clock: () => now,
    });
  const router = () =>
    createConsumerRouter({
      database: db(),
      contracts,
      consumers: [
        createIdentityDeletionRequestedConsumer(trDeps()),
        ...identityWorker().consumers,
        // G-SVC-DEL-1: the Service Execution held report on the same event
        ...createServiceWorker({ logger, telemetry: NOOP_TELEMETRY, outbox }).consumers.filter(
          (c) => c.name === ERASURE_HELD_REPORT_CONSUMER,
        ),
        // G-FUL-DEL-1: the Marketplace Fulfillment held report on the same event (no port: the
        // report reads no other domain, and the matching jobs are never run here)
        ...createFulfillmentWorker({
          database: db(),
          logger,
          telemetry: NOOP_TELEMETRY,
          outbox,
          matching: { wired: false },
          jobs: FULFILLMENT_JOB_SETTINGS,
          retry: FULFILLMENT_RETRY_SETTINGS,
        }).consumers.filter((c) => c.name === FULFILLMENT_HELD_REPORT_CONSUMER),
        // G-SUP-DEL-1: the Marketplace Supply held report on the same event, composed as the worker does
        ...createSupplyWorker({
          database: db(),
          logger,
          telemetry: NOOP_TELEMETRY,
          outbox,
          requirements: NO_REQUIREMENTS,
          blocks: UNKNOWN_BLOCK_STATE,
          serviceArea: UNKNOWN_SERVICE_AREA,
          expiration: { intervalMs: 3_600_000, runBoundMs: 600_000, warningWindowMs: null },
          recalculation: { intervalMs: 300_000, runBoundMs: 240_000 },
        }).consumers.filter((c) => c.name === SUPPLY_HELD_REPORT_CONSUMER),
        // G-OPS-001-1: the Operations held report on the same event, composed as the worker does
        ...createOperationsWorker().consumers.filter(
          (c) => c.name === OPERATIONS_HELD_REPORT_CONSUMER,
        ),
      ],
      logger,
      telemetry: NOOP_TELEMETRY,
      statementTimeoutMs: 5_000,
    });
  const trustRisk = () =>
    createTrustRiskApplication({
      database: db(),
      declared,
      logger,
      telemetry: NOOP_TELEMETRY,
      outbox,
    });

  const delivered = new Set<string>();
  /** Delivers every registered event of the type not yet consumed, as dispatched jobs. */
  async function deliver(eventType: string, options: { twice?: boolean } = {}): Promise<number> {
    const rows = await ta().rows<{
      id: string;
      event_type: string;
      event_version: number;
      aggregate_type: string;
      aggregate_id: string;
      payload_json: Record<string, unknown>;
      metadata_json: { producer: string; schema: string };
      occurred_at: Date;
      recorded_at: Date;
      actor_type: 'user' | 'system' | 'anonymous';
      actor_id: string;
      market_id: string | null;
      correlation_id: string;
      causation_id: string | null;
    }>(
      'SELECT id, event_type, event_version, aggregate_type, aggregate_id, payload_json, metadata_json, occurred_at, recorded_at, actor_type, actor_id, market_id, correlation_id, causation_id FROM platform.outbox_events WHERE event_type = $1 ORDER BY recorded_at, id',
      [eventType],
    );
    const r = router();
    let count = 0;
    for (const row of rows) {
      if (delivered.has(row.id)) continue;
      const job: EventJob = {
        id: row.id,
        name: EVENT_DISPATCH_JOB,
        data: {
          event_id: row.id,
          event_type: row.event_type,
          event_version: row.event_version,
          aggregate_type: row.aggregate_type,
          aggregate_id: row.aggregate_id,
          occurred_at: row.occurred_at.toISOString(),
          recorded_at: row.recorded_at.toISOString(),
          actor_type: row.actor_type,
          actor_id: row.actor_id,
          market_id: row.market_id,
          correlation_id: row.correlation_id,
          causation_id: row.causation_id,
          payload: row.payload_json,
          metadata: row.metadata_json,
        },
        attempt: 1,
        final: false,
      };
      await r.process(job);
      if (options.twice === true) await r.process({ ...job, attempt: 2 });
      delivered.add(row.id);
      count += 1;
    }
    return count;
  }
  const REQUESTED = 'fixora.customer_identity.account_erasure_requested';
  const CLEARED = 'fixora.trust_risk.trust_risk_deletion_cleared';
  const VETOED = 'fixora.trust_risk.trust_risk_deletion_vetoed';
  const REOPENED = 'fixora.trust_risk.trust_risk_deletion_reopened';
  const DELETION_DUE = 'fixora.customer_identity.user_deletion_due';

  /** USER_DELETION_DUE as the workflow publishes it. */
  const deletionDue = (userId: string) =>
    unit(() =>
      db().transaction((tx) =>
        outbox.append(tx, {
          event_type: DELETION_DUE,
          event_version: 1,
          producer: 'customer-identity',
          aggregate_type: 'User',
          aggregate_id: userId,
          occurred_at: now,
          actor_type: 'system',
          actor_id: SWEEP_ACTOR.id,
          market_id: null,
          causation_id: null,
          payload: { user_id: userId, effective_at: now.toISOString() },
        }),
      ),
    );
  /** A closed user with a DUE deletion request, as the workflow leaves it. */
  async function dueUser(): Promise<string> {
    const id = randomUUID();
    await ta().rows("INSERT INTO identity.users (id, status) VALUES ($1, 'PENDING_VERIFICATION')", [
      id,
    ]);
    await ta().rows("UPDATE identity.users SET status = 'CLOSED' WHERE id = $1", [id]);
    await ta().rows('INSERT INTO identity.user_profiles (user_id) VALUES ($1)', [id]);
    await ta().rows(
      'INSERT INTO identity.deletion_requests (user_id, requested_at, origin) VALUES ($1, $2, $3)',
      [id, T0, 'CLOSURE'],
    );
    await ta().rows(
      "UPDATE identity.deletion_requests SET state = 'DUE', due_at = $2 WHERE user_id = $1",
      [id, T0],
    );
    return id;
  }
  const count = async (text: string, params: readonly (string | number | Date)[] = []) =>
    Number((await ta().rows<{ n: string }>(text, params))[0]?.n);
  /**
   * G-SVC-DEL-1: the generations of a domain's held reports of a user (Service Execution by
   * default); G-SUP-DEL-1, G-FUL-DEL-1 and G-OPS-001-1: of the Marketplace Supply, Fulfillment and
   * Operations held reports, with `consumer` its consumer.
   */
  const heldReports = async (
    userId: string,
    consumer: string = ERASURE_HELD_REPORT_CONSUMER,
  ): Promise<number[]> =>
    (
      await ta().rows<{ generation: number; intent_id: string; domain: string }>(
        "SELECT (after_summary->>'generation')::int AS generation, after_summary->>'intent_id' AS intent_id, after_summary->>'domain' AS domain FROM platform.audit_events WHERE action = $1 AND resource_type = 'user' AND resource_id = $2 AND actor_id = $3 ORDER BY 1",
        [ACCOUNT_ERASURE_HELD_ACTION, userId, systemActorId(consumer, SYSTEM_ACTORS)],
      )
    ).map((r) => r.generation);
  const unavailable = async (promise: Promise<unknown>): Promise<void> => {
    const failure = await promise.then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toBeDefined();
  };
  const appendDecision = (
    eventType: string,
    intentId: string,
    generation: number,
    extra: Record<string, unknown> = {},
    sourceDomain = 'customer-identity',
  ) =>
    unit(() =>
      db().transaction((tx) =>
        outbox.append(tx, {
          event_type: eventType,
          event_version: 1,
          producer: 'trust-risk',
          aggregate_type: 'DeletionDecision',
          aggregate_id: randomUUID(),
          occurred_at: now,
          actor_type: 'system',
          actor_id: SWEEP_ACTOR.id,
          market_id: null,
          causation_id: null,
          payload: {
            intent_id: intentId,
            generation,
            source_domain: sourceDomain,
            decided_at: now.toISOString(),
            ...extra,
          },
        }),
      ),
    );
  /** FIX-PROD-005: one run of the scheduled sweep, as the worker composes it, at `asOf`. */
  const runSweep = (asOf: Date) =>
    unit(() =>
      createDeletionSweepJob({ ...trDeps(), database: db(), clock: () => asOf }).run({
        signal: new AbortController().signal,
        correlationId: randomUUID(),
        runBoundMs: 240_000,
        boundReached: () => false,
      }),
    );
  const sweep = async (asOf: Date) => {
    const answer = await runSweep(asOf);
    expect(answer.outcome).toBe('succeeded');
    return answer.summary;
  };
  const erasePass = (clock: Date) => {
    now = clock;
    return unit(() =>
      identityWorker().runErasureHardDeletePass({ actor: HARD_ACTOR, batchSize: 50 }),
    );
  };
  const intentOf = async (userId: string) =>
    (
      await ta().rows<{ id: string; state: string; generation: number; requested_at: Date }>(
        'SELECT id, state, generation, requested_at FROM identity.deletion_intents WHERE user_id = $1',
        [userId],
      )
    )[0];
  const requestState = async (userId: string) =>
    (
      await ta().rows<{ state: string }>(
        'SELECT state FROM identity.deletion_requests WHERE user_id = $1',
        [userId],
      )
    )[0]?.state;
  const erased = async (userId: string) =>
    (
      await ta().rows<{ erased: boolean }>(
        'SELECT erased_at IS NOT NULL AS erased FROM identity.users WHERE id = $1',
        [userId],
      )
    )[0]?.erased;
  const decisions = (intentId: string) =>
    ta().rows<{ decision: string; generation: number; source_domain: string }>(
      'SELECT decision, generation, source_domain FROM risk.deletion_decisions WHERE intent_id = $1 ORDER BY generation',
      [intentId],
    );

  async function activateWindow(hours: unknown): Promise<{ id: string; version: number }> {
    const app = trustRisk();
    const created = await inTx((tx) =>
      app.commands.createPolicyVersion(tx, {
        policyName: deletionVetoWindowPolicy.name,
        scope: {},
        values: { vetoWindowHours: hours },
        effectiveFrom: null,
        effectiveTo: null,
        actor: ADMIN,
      }),
    );
    const validated = await inTx((tx) =>
      app.commands.validatePolicyVersion(tx, {
        versionId: created.policy_version_id,
        expectedVersion: created.version,
        actor: ADMIN,
      }),
    );
    const approved = await inTx((tx) =>
      app.commands.approvePolicyVersion(tx, {
        versionId: created.policy_version_id,
        expectedVersion: validated.version,
        reason: 'Reviewed at the policy board',
        environment: 'staging',
        approverIsSoleHolder: false,
        actor: APPROVER,
      }),
    );
    const active = await inTx((tx) =>
      app.commands.activatePolicyVersion(tx, {
        environment: 'development' as const,
        versionId: created.policy_version_id,
        expectedVersion: approved.version,
        reason: 'Reviewed at the policy board',
        actor: APPROVER,
      }),
    );
    return { id: created.policy_version_id, version: active.version };
  }
  const retireWindow = (handle: { id: string; version: number }) =>
    inTx((tx) =>
      trustRisk().commands.retirePolicyVersion(tx, {
        versionId: handle.id,
        expectedVersion: handle.version,
        reason: 'Withdrawn by the test',
        actor: APPROVER,
      }),
    );
  const placeHold = (userId: string) =>
    inTx((tx) =>
      trustRisk().commands.placeRetentionHold(tx, {
        subject: { type: 'user', id: userId },
        kind: 'legal',
        reason: 'Fixture hold',
        actor: ADMIN,
      }),
    );
  const releaseHold = (hold: { hold_id: string; version: number }) =>
    inTx((tx) =>
      trustRisk().commands.releaseRetentionHold(tx, {
        holdId: hold.hold_id,
        expectedVersion: hold.version,
        reason: 'Fixture release',
        actor: ADMIN,
      }),
    );
  /** Drives one user's intent from the DUE event to a CLEARED intent past its window. */
  async function clearIntent(userId: string): Promise<void> {
    await deletionDue(userId);
    await deliver(DELETION_DUE);
    await deliver(REQUESTED);
    const end = new Date(now.getTime() + WINDOW_HOURS * HOUR);
    now = end;
    await sweep(end);
    await deliver(CLEARED);
  }

  beforeAll(async () => {
    database = createDatabase({
      lockWaitMs: 'none',
      config: { DATABASE_URL: new SecretValue(databaseUrl()) },
      logger,
    });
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

  test('FAIL CLOSED: with no active veto-window version the intent is recorded, nothing clears and nothing is erased', async () => {
    now = T0;
    const user = await dueUser();
    await deletionDue(user);
    await deliver(DELETION_DUE);
    const intent = await intentOf(user);
    expect(intent?.state).toBe('REQUESTED');
    expect(await erased(user)).toBe(false); // phase 1 touches nothing
    await unavailable(deliver(REQUESTED)); // retryable: no ACTIVE version
    expect(await decisions(intent?.id ?? '')).toEqual([]);
    expect(await sweep(at(500))).toEqual({ cleared: 0, vetoed: 0, reopened: 0 });
    expect(await erasePass(at(500))).toMatchObject({ erased: 0 });
    expect(await erased(user)).toBe(false);
    // leave nothing pending for the next test: a veto closes this intent (its stuck delivery, when
    // retried later, can then never clear it)
    await appendDecision(VETOED, intent?.id ?? '', 1);
    await deliver(VETOED);
    expect(await intentOf(user)).toMatchObject({ state: 'VETOED' });
  });

  test('a clearance after the window erases the user once; a replayed delivery changes nothing; the request completes', async () => {
    now = T0;
    const handle = await activateWindow(WINDOW_HOURS);
    const user = await dueUser();
    await clearIntent(user);
    const intent = await intentOf(user);
    expect(intent?.state).toBe('CLEARED');
    expect(await decisions(intent?.id ?? '')).toMatchObject([
      { decision: 'CLEARED', source_domain: 'customer-identity' },
    ]);
    // still inside the window nothing is erased: the pass reads the clock
    expect(await erasePass(at(WINDOW_HOURS - 1))).toMatchObject({ erased: 0 });
    expect(await erased(user)).toBe(false);
    expect(await erasePass(at(WINDOW_HOURS + 1))).toMatchObject({ erased: 1 });
    expect(await erased(user)).toBe(true);
    expect(await requestState(user)).toBe('COMPLETED');
    expect(await count('SELECT count(*) AS n FROM identity.users WHERE id = $1', [user])).toBe(1);
    expect(await erasePass(at(WINDOW_HOURS + 5))).toMatchObject({ erased: 0 });
    await retireWindow(handle);
  });

  test('AC-07: a hold at the first check vetoes: nothing is erased and the request is held; releasing it re-opens with a fresh window and then erases', async () => {
    now = T0;
    const handle = await activateWindow(WINDOW_HOURS);
    const user = await dueUser();
    const hold = await placeHold(user);
    await deletionDue(user);
    await deliver(DELETION_DUE);
    await deliver(REQUESTED);
    const intent = await intentOf(user);
    expect(await decisions(intent?.id ?? '')).toMatchObject([{ decision: 'VETOED' }]);
    await deliver(VETOED);
    expect(await intentOf(user)).toMatchObject({ state: 'VETOED' });
    expect(await requestState(user)).toBe('HELD');
    expect(await erasePass(at(500))).toMatchObject({ erased: 0 });
    expect(await erased(user)).toBe(false);
    // the hold is released: the sweep re-opens, Identity starts generation 2 and publishes again
    await releaseHold(hold);
    now = at(1);
    expect(await sweep(now)).toMatchObject({ reopened: 1 });
    // G-SVC-DEL-1: the first generation was reported held once by Service Execution
    expect(await heldReports(user)).toEqual([1]);
    // G-FUL-DEL-1: and once by Marketplace Fulfillment
    expect(await heldReports(user, FULFILLMENT_HELD_REPORT_CONSUMER)).toEqual([1]);
    // G-SUP-DEL-1: and once by Marketplace Supply
    expect(await heldReports(user, SUPPLY_HELD_REPORT_CONSUMER)).toEqual([1]);
    // G-OPS-001-1: and once by Operations
    expect(await heldReports(user, OPERATIONS_HELD_REPORT_CONSUMER)).toEqual([1]);
    await deliver(REOPENED);
    expect(await intentOf(user)).toMatchObject({ state: 'REQUESTED', generation: 2 });
    expect(await requestState(user)).toBe('DUE');
    await deliver(REQUESTED, { twice: true });
    // the re-opened intent is reported again, once, even though its event was processed twice
    expect(await heldReports(user)).toEqual([1, 2]);
    expect(await heldReports(user, FULFILLMENT_HELD_REPORT_CONSUMER)).toEqual([1, 2]);
    expect(await heldReports(user, SUPPLY_HELD_REPORT_CONSUMER)).toEqual([1, 2]);
    expect(await heldReports(user, OPERATIONS_HELD_REPORT_CONSUMER)).toEqual([1, 2]);
    now = at(1 + WINDOW_HOURS);
    await sweep(now);
    await deliver(CLEARED);
    expect(await erasePass(at(2 + WINDOW_HOURS))).toMatchObject({ erased: 1 });
    expect(await requestState(user)).toBe('COMPLETED');
    await retireWindow(handle);
  });

  test('a veto event delivered after the clearance and before the pass wins: the pass lists nothing to erase (the lock-then-re-read guard itself is proved in the identity suite; the exposure window is the DIAG-008 Q-1 tolerance in the runbook)', async () => {
    now = T0;
    const handle = await activateWindow(WINDOW_HOURS);
    const user = await dueUser();
    await clearIntent(user);
    const intent = await intentOf(user);
    // a veto that reaches Identity before the pass: the pass re-reads the intent under its lock
    await appendDecision(VETOED, intent?.id ?? '', 1);
    await deliver(VETOED);
    expect(await erasePass(at(WINDOW_HOURS + 2))).toMatchObject({ erased: 0 });
    expect(await erased(user)).toBe(false);
    await retireWindow(handle);
  });

  test('FAIL CLOSED: a hold read that fails clears nothing and erases nothing', async () => {
    now = T0;
    const handle = await activateWindow(WINDOW_HOURS);
    const user = await dueUser();
    holdReadFails = true;
    try {
      await deletionDue(user);
      await deliver(DELETION_DUE);
      await unavailable(deliver(REQUESTED));
    } finally {
      holdReadFails = false;
    }
    const intent = await intentOf(user);
    expect(await decisions(intent?.id ?? '')).toEqual([]);
    expect(await erasePass(at(500))).toMatchObject({ erased: 0 });
    expect(await erased(user)).toBe(false);
    await appendDecision(VETOED, intent?.id ?? '', 1); // leave nothing pending
    await deliver(VETOED);
    await retireWindow(handle);
  });

  test('FAIL CLOSED: a hold read that fails at the late check leaves the decision waiting; the next run settles it', async () => {
    now = T0;
    const handle = await activateWindow(WINDOW_HOURS);
    const user = await dueUser();
    await deletionDue(user);
    await deliver(DELETION_DUE);
    await deliver(REQUESTED);
    const intent = await intentOf(user);
    expect(await decisions(intent?.id ?? '')).toMatchObject([{ decision: 'PENDING' }]);
    now = at(WINDOW_HOURS);
    holdReadFails = true;
    try {
      expect(await runSweep(now)).toMatchObject({ outcome: 'failed', summary: { cleared: 0 } });
    } finally {
      holdReadFails = false;
    }
    expect(await decisions(intent?.id ?? '')).toMatchObject([{ decision: 'PENDING' }]);
    expect(await deliver(CLEARED)).toBe(0);
    // a hold placed in the meantime is seen by the next run
    await placeHold(user);
    expect(await sweep(now)).toMatchObject({ vetoed: 1 });
    expect(await decisions(intent?.id ?? '')).toMatchObject([{ decision: 'VETOED' }]);
    await deliver(VETOED);
    expect(await erasePass(at(500))).toMatchObject({ erased: 0 });
    expect(await requestState(user)).toBe('HELD');
    await retireWindow(handle);
  });

  test("another domain's decision for the same user does not clear Identity's intent", async () => {
    now = T0;
    const user = await dueUser();
    await deletionDue(user);
    await deliver(DELETION_DUE);
    const intent = await intentOf(user);
    await appendDecision(
      CLEARED,
      intent?.id ?? '',
      1,
      { window_ends_at: at(1).toISOString() },
      'home-intelligence',
    );
    await deliver(CLEARED);
    expect(await intentOf(user)).toMatchObject({ state: 'REQUESTED' });
  });
});
