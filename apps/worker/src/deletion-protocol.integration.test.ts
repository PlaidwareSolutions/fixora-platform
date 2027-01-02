import { randomUUID } from 'node:crypto';

import {
  createDeclaredPolicies,
  deletionVetoWindowContextSchema,
  deletionVetoWindowPolicy,
} from '@fixora/domain-trust-risk';
import {
  DELETION_SWEEP_ACTOR_KEY,
  createDeletionRequestedConsumer,
  createTrustRiskApplication,
  runDeletionSweep,
} from '@fixora/domain-trust-risk/application';
import {
  HARD_DELETE_ACTOR_KEY,
  createDeletionConsumers,
  createDiagnosisRawMediaRetention,
  runHardDeletePass,
} from '@fixora/domain-diagnosis-ai/application';
import { NEVER_CANCELLED } from '@fixora/platform-adapters';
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
import { RETENTION_EXPIRY_ACTOR_KEY } from '@fixora/platform-retention';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { createConsumerRouter } from './consumers.js';

/**
 * FIX-DIAG-008 end to end (ADR-0017) against a real PostgreSQL, through the worker's consumer router
 * (the FIX-ID-004 runner), the real outbox and an in-memory object store: Diagnosis records an
 * intent, Trust & Risk reads the DECIDED veto window and the holds in its own schema and answers
 * through the outbox, Diagnosis stores the answer and the hard-delete pass deletes only what was
 * cleared and is past its window. The veto window is a policy version created by the test (24 hours,
 * the founder's initial value, supplied here as data like any other); the window literal appears
 * nowhere in the code under test.
 */

const IDENTITY = {
  service_name: 'fixora-worker',
  service_version: 'test',
  environment: 'development' as const,
};
const HOUR = 3_600_000;
const WINDOW_HOURS = 24;
// after any policy version the test activates (a version is effective from its activation)
const T0 = new Date('2099-01-01T12:00:00.000Z');
const at = (hours: number): Date => new Date(T0.getTime() + hours * HOUR);
const RETENTION_ACTOR = {
  type: 'system' as const,
  id: systemActorId(RETENTION_EXPIRY_ACTOR_KEY, SYSTEM_ACTORS),
};
const SWEEP_ACTOR = {
  type: 'system' as const,
  id: systemActorId(DELETION_SWEEP_ACTOR_KEY, SYSTEM_ACTORS),
};
const HARD_ACTOR = {
  type: 'system' as const,
  id: systemActorId(HARD_DELETE_ACTOR_KEY, SYSTEM_ACTORS),
};
const ADMIN = { type: 'user' as const, id: '0b8f2c3e-5d1a-4f6b-9c7d-2e4a6b8c0d1e' };
const APPROVER = { type: 'user' as const, id: '1c9a3d4f-6e2b-4a7c-8d8e-3f5b7c9d1e2f' };
const CONTEXT = { correlationId: randomUUID(), cancellation: NEVER_CANCELLED };

function databaseUrl(): string {
  const value = process.env.DATABASE_URL;
  if (value === undefined || value === '') throw new Error('DATABASE_URL must be set');
  return value;
}

interface Seeded {
  readonly userId: string;
  readonly caseId: string;
  readonly video: string;
  readonly audio: string;
  readonly photo: string;
  readonly frame: string;
  readonly keys: Readonly<Record<'video' | 'audio' | 'photo' | 'frame', string>>;
}

describe('FIX-DIAG-008 the two-phase deletion protocol end to end', () => {
  const sink = createMemorySink();
  const logger = createLogger({ identity: IDENTITY, sink, level: 'debug' });
  const contracts = loadEventContracts({ repositoryRoot: findRepositoryRoot(process.cwd()) ?? '' });
  const outbox = createOutbox({ contracts });
  const store = createMemoryObjectStore();
  const declared = createDeclaredPolicies([
    { definition: deletionVetoWindowPolicy, contextSchema: deletionVetoWindowContextSchema },
  ]);
  let now = T0;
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
  });
  const dDeps = () => ({ outbox, logger, clock: () => now });
  const router = () =>
    createConsumerRouter({
      database: db(),
      contracts,
      consumers: [createDeletionRequestedConsumer(trDeps()), ...createDeletionConsumers(dDeps())],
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

  /** The registered events of a type that no earlier `deliver` consumed, as dispatched jobs. */
  const delivered = new Set<string>();
  async function deliver(
    eventType: string,
    options: { twice?: boolean } = {},
    router_ = router(),
  ): Promise<number> {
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
      await router_.process(job);
      // a duplicate delivery of the same event (the queue's at-least-once): a no-op end to end
      if (options.twice === true) await router_.process({ ...job, attempt: 2 });
      delivered.add(row.id);
      count += 1;
    }
    return count;
  }
  const REQUESTED = 'fixora.diagnosis_ai.diagnosis_media_deletion_requested';
  const CLEARED = 'fixora.trust_risk.trust_risk_deletion_cleared';
  const VETOED = 'fixora.trust_risk.trust_risk_deletion_vetoed';
  const REOPENED = 'fixora.trust_risk.trust_risk_deletion_reopened';

  /** The stable, retryable refusal of a window that cannot be read (fail closed). */
  const unavailable = async (promise: Promise<unknown>): Promise<void> => {
    const failure = await promise.then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toMatchObject({ code: 'RISK_INPUT_SOURCE_UNAVAILABLE', retryable: true });
  };
  const count = async (text: string, params: readonly (string | number | Date)[] = []) =>
    Number((await ta().rows<{ n: string }>(text, params))[0]?.n);
  /** A decision event as Trust & Risk would publish it, for an interleaving the sweep does not produce. */
  const appendDecision = (
    eventType: string,
    intentId: string,
    generation: number,
    extra: Record<string, unknown> = {},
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
            source_domain: 'diagnosis-ai',
            decided_at: now.toISOString(),
            ...extra,
          },
        }),
      ),
    );

  const sweep = (asOf: Date) =>
    inTx((tx) => runDeletionSweep(trDeps(), tx, { actor: SWEEP_ACTOR, asOf, batchSize: 50 }));
  const hardDelete = (clock: Date, failing = false) => {
    store.failDeletes(failing ? new Error('storage down') : undefined);
    return unit(() =>
      runHardDeletePass(
        { ...dDeps(), database: db(), clock: () => clock },
        { actor: HARD_ACTOR, store, storageTimeoutMs: 5_000, batchSize: 50 },
      ),
    );
  };
  const expire = (asOf: Date, cutoff: Date) =>
    inTx((tx) =>
      createDiagnosisRawMediaRetention(dDeps()).expire(tx, {
        actor: RETENTION_ACTOR,
        asOf,
        cutoff,
        batchSize: 50,
      }),
    );

  /** A user with one closed case holding raw video, an extracted audio track, a photo and a key frame. */
  async function seed(
    status = 'CLOSED',
    closedAt = new Date(T0.getTime() - 400 * 24 * HOUR),
  ): Promise<Seeded> {
    const userId = randomUUID();
    const caseId = randomUUID();
    await ta().rows(
      'INSERT INTO diagnosis.diagnostic_cases (id, user_id, property_id, status, status_changed_at) VALUES ($1, $2, $3, $4, $5)',
      [caseId, userId, randomUUID(), status, closedAt],
    );
    const asset = async (klass: 'original' | 'audio' | 'frames', policy: string, type: string) => {
      const id = randomUUID();
      const key = `diagnostics/${caseId}/${klass}/${id}`;
      await ta().rows(
        'INSERT INTO diagnosis.media_assets (id, owner_entity_id, bucket, object_key, content_type, size_bytes, retention_policy, uploaded_by) VALUES ($1, $2, $3, $4, $5, 10, $6, $7)',
        [id, caseId, store.bucket, key, type, policy, userId],
      );
      store.put(key, { contentType: type, sizeBytes: 10 });
      return { id, key };
    };
    const video = await asset('original', 'DIAGNOSTIC_RAW_MEDIA', 'video/mp4');
    const audio = await asset('audio', 'DIAGNOSTIC_RAW_MEDIA', 'audio/mp4');
    const photo = await asset('original', 'DIAGNOSTIC_DERIVED', 'image/jpeg');
    const frame = await asset('frames', 'DIAGNOSTIC_DERIVED', 'image/jpeg');
    return {
      userId,
      caseId,
      video: video.id,
      audio: audio.id,
      photo: photo.id,
      frame: frame.id,
      keys: { video: video.key, audio: audio.key, photo: photo.key, frame: frame.key },
    };
  }

  const intents = (userId: string) =>
    ta().rows<{
      id: string;
      scope: string;
      reason: string;
      state: string;
      generation: number;
      media_asset_id: string | null;
      user_id: string | null;
    }>(
      'SELECT id, scope, reason, state, generation, media_asset_id, user_id FROM diagnosis.deletion_intents WHERE user_id = $1 OR media_asset_id IN (SELECT id FROM diagnosis.media_assets WHERE uploaded_by = $1) ORDER BY created_at, id',
      [userId],
    );
  const intentOf = async (assetId: string) =>
    (
      await ta().rows<{
        id: string;
        state: string;
        generation: number;
        window_ends_at: Date | null;
        requested_at: Date;
      }>(
        'SELECT id, state, generation, window_ends_at, requested_at FROM diagnosis.deletion_intents WHERE media_asset_id = $1',
        [assetId],
      )
    )[0];
  const assetStatus = async (assetId: string) =>
    (
      await ta().rows<{ deletion_status: string }>(
        'SELECT deletion_status FROM diagnosis.media_assets WHERE id = $1',
        [assetId],
      )
    )[0]?.deletion_status;
  const exists = async (key: string) => (await store.inspect(key, CONTEXT)).exists;
  const decisions = (intentId: string) =>
    ta().rows<{ decision: string; generation: number; window_ends_at: Date }>(
      'SELECT decision, generation, window_ends_at FROM risk.deletion_decisions WHERE intent_id = $1 ORDER BY generation',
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
  async function retireWindow(handle: { id: string; version: number }): Promise<void> {
    await inTx((tx) =>
      trustRisk().commands.retirePolicyVersion(tx, {
        versionId: handle.id,
        expectedVersion: handle.version,
        reason: 'Withdrawn by the test',
        actor: APPROVER,
      }),
    );
  }
  async function placeHold(userId: string) {
    return inTx((tx) =>
      trustRisk().commands.placeRetentionHold(tx, {
        subject: { type: 'user', id: userId },
        kind: 'legal',
        reason: 'Fixture hold',
        actor: ADMIN,
      }),
    );
  }
  async function releaseHold(hold: { hold_id: string; version: number }) {
    return inTx((tx) =>
      trustRisk().commands.releaseRetentionHold(tx, {
        holdId: hold.hold_id,
        expectedVersion: hold.version,
        reason: 'Fixture release',
        actor: ADMIN,
      }),
    );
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

  test('phase 1 (AC-01, AC-07): raw media of a case closed before the cutoff is tombstoned; derived media, a young case and a draft are not', async () => {
    const old = await seed('CLOSED', at(-24 * 400));
    const cancelled = await seed('CANCELLED', at(-24 * 400));
    const young = await seed('CLOSED', at(-24 * 30));
    const draft = await seed('DRAFT', at(-24 * 400));
    const cutoff = at(-24 * 365);
    const done = await expire(T0, cutoff);
    expect(done.deleted).toBe(4); // video and audio of the two old cases (CANCELLED counts as closed)
    for (const seeded of [old, cancelled]) {
      expect(await assetStatus(seeded.video)).toBe('DELETION_PENDING');
      expect(await assetStatus(seeded.audio)).toBe('DELETION_PENDING');
      expect(await assetStatus(seeded.photo)).toBe('ACTIVE');
      expect(await assetStatus(seeded.frame)).toBe('ACTIVE');
      expect(await exists(seeded.keys.video)).toBe(true); // nothing is deleted in phase 1
    }
    for (const untouched of [young, draft]) {
      expect(await assetStatus(untouched.video)).toBe('ACTIVE');
    }
    expect((await intents(old.userId)).map((i) => [i.scope, i.reason, i.state])).toEqual([
      ['MEDIA_ASSET', 'RETENTION_EXPIRY', 'REQUESTED'],
      ['MEDIA_ASSET', 'RETENTION_EXPIRY', 'REQUESTED'],
    ]);
    // a repeat records nothing more, and the oldest-overdue age is derived from the same interval
    expect((await expire(T0, cutoff)).deleted).toBe(0);
    const oldest = await inTx((tx) =>
      createDiagnosisRawMediaRetention(dDeps()).oldestOverdue(tx, { asOf: T0, cutoff }),
    );
    expect(oldest).toBeNull(); // the young case and the draft are not overdue
  });

  test('FAIL CLOSED (AC-02, AC-08): with no active veto-window version nothing clears, nothing is deleted, in any pass', async () => {
    const seeded = await seed();
    await expire(T0, at(-24 * 365));
    const intent = await intentOf(seeded.video);
    await unavailable(deliver(REQUESTED)); // retryable: no ACTIVE version
    expect(await decisions(intent?.id ?? '')).toEqual([]);
    expect(await sweep(at(100))).toEqual({ cleared: 0, vetoed: 0, reopened: 0 });
    expect(await hardDelete(at(100))).toMatchObject({ deleted: 0 });
    expect(await exists(seeded.keys.video)).toBe(true);
    expect(await assetStatus(seeded.video)).toBe('DELETION_PENDING');
    expect((await intentOf(seeded.video))?.state).toBe('REQUESTED');
  });

  test('FAIL CLOSED: a veto window that is a governed placeholder, or not a positive whole number of hours, clears nothing either', async () => {
    const seeded = await seed();
    await expire(T0, at(-24 * 365));
    const intent = await intentOf(seeded.video);
    for (const value of [{ kind: 'unresolved', decision: 'OD-0011-2' }, 0, -5]) {
      const version = await activateWindow(value);
      await unavailable(deliver(REQUESTED));
      expect(await decisions(intent?.id ?? '')).toEqual([]);
      await retireWindow(version);
    }
    expect(await hardDelete(at(500))).toMatchObject({ deleted: 0 });
    expect(await exists(seeded.keys.video)).toBe(true);
  });

  test('the protocol with a decided window: pending until the window ends, cleared by the late check, hard-deleted only then (AC-01, AC-05)', async () => {
    await activateWindow(WINDOW_HOURS);
    delivered.clear();
    now = T0;
    // the earlier test's pending intent is processed now that a version is ACTIVE
    await deliver(REQUESTED);
    const seeded = await seed();
    await expire(T0, at(-24 * 365));
    expect(await deliver(REQUESTED)).toBe(2);
    const intent = await intentOf(seeded.video);
    const [decision] = await decisions(intent?.id ?? '');
    expect(decision?.decision).toBe('PENDING');
    // the window is requested-at plus the decided hours, from the policy version
    expect(decision?.window_ends_at.getTime()).toBe(T0.getTime() + WINDOW_HOURS * HOUR);

    // before the window ends: the sweep clears nothing and the pass deletes nothing
    expect(await sweep(at(WINDOW_HOURS - 1))).toEqual({ cleared: 0, vetoed: 0, reopened: 0 });
    expect(await hardDelete(at(WINDOW_HOURS - 1))).toMatchObject({ examined: 0, deleted: 0 });
    expect(await exists(seeded.keys.video)).toBe(true);

    // at the end of the window the late check clears; Diagnosis stores the clearance
    now = at(WINDOW_HOURS);
    const dueDecisions = await count(
      "SELECT count(*)::text AS n FROM risk.deletion_decisions WHERE decision = 'PENDING' AND window_ends_at <= $1",
      [at(WINDOW_HOURS)],
    );
    expect((await sweep(at(WINDOW_HOURS))).cleared).toBe(dueDecisions);
    expect(dueDecisions).toBeGreaterThanOrEqual(2); // this scenario's two raw assets are among them
    await deliver(CLEARED);
    expect((await intentOf(seeded.video))?.state).toBe('CLEARED');
    expect(await exists(seeded.keys.video)).toBe(true);

    // the clock still before the window: nothing; after: deleted, row marked, link erased, audited
    expect(await hardDelete(at(WINDOW_HOURS - 1))).toMatchObject({ deleted: 0 });
    const clearedIntents = await count(
      "SELECT count(*)::text AS n FROM diagnosis.deletion_intents WHERE state = 'CLEARED' AND window_ends_at <= $1",
      [at(WINDOW_HOURS + 1)],
    );
    const summary = await hardDelete(at(WINDOW_HOURS + 1));
    expect(summary.deleted).toBe(clearedIntents);
    expect(summary.retained).toBe(0);
    expect(await exists(seeded.keys.video)).toBe(false);
    expect(await exists(seeded.keys.audio)).toBe(false);
    expect(await exists(seeded.keys.photo)).toBe(true); // derived media is not in the retention class
    expect(await assetStatus(seeded.video)).toBe('DELETED');
    const finished = await intentOf(seeded.video);
    expect(finished?.state).toBe('DELETED');
    const link = await ta().rows<{ user_id: string | null; uploaded_by: string }>(
      'SELECT i.user_id, m.uploaded_by FROM diagnosis.deletion_intents i JOIN diagnosis.media_assets m ON m.id = i.media_asset_id WHERE i.id = $1',
      [finished?.id ?? ''],
    );
    expect(link[0]?.user_id).toBeNull();
    expect(link[0]?.uploaded_by).not.toBe(seeded.userId);
    // AC-05: the audit row names no key and no person
    const audits = await ta().rows<{
      after_summary: unknown;
      resource_id: string;
      actor_id: string;
    }>(
      "SELECT after_summary, resource_id, actor_id FROM platform.audit_events WHERE action = 'diagnosis.deletion.completed'",
    );
    expect(audits.length).toBe(
      await count(
        "SELECT count(*)::text AS n FROM diagnosis.deletion_intents WHERE state = 'DELETED'",
      ),
    );
    const text = JSON.stringify(audits);
    expect(text).not.toContain(seeded.keys.video);
    expect(text).not.toContain(seeded.userId);
    expect(audits[0]?.actor_id).toBe(HARD_ACTOR.id);
    // the completion event is published without a person
    const completed = await ta().rows<{ payload_json: Record<string, unknown> }>(
      "SELECT payload_json FROM platform.outbox_events WHERE event_type = 'fixora.diagnosis_ai.diagnosis_media_deleted' AND aggregate_id = $1",
      [finished?.id ?? ''],
    );
    expect(completed).toHaveLength(1);
    expect(JSON.stringify(completed[0]?.payload_json)).not.toContain(seeded.userId);
    // a repeated pass deletes nothing more
    expect(await hardDelete(at(WINDOW_HOURS + 2))).toMatchObject({ deleted: 0 });
  });

  test('a hold placed during the window produces a veto at the late check and the object survives (AC-03); a released hold re-opens with a fresh window', async () => {
    now = at(1000);
    const seeded = await seed();
    await expire(now, new Date(now.getTime() - 365 * 24 * HOUR));
    await deliver(REQUESTED);
    const intent = await intentOf(seeded.video);
    expect((await decisions(intent?.id ?? ''))[0]?.decision).toBe('PENDING');

    const hold = await placeHold(seeded.userId); // during the window
    const end = new Date(now.getTime() + WINDOW_HOURS * HOUR);
    now = end;
    expect((await sweep(end)).vetoed).toBe(2); // the video and the audio track of this user
    await deliver(VETOED);
    expect((await intentOf(seeded.video))?.state).toBe('VETOED');
    expect(await hardDelete(at(5000))).toMatchObject({ deleted: 0 });
    expect(await exists(seeded.keys.video)).toBe(true);
    // still held: the sweep re-opens nothing
    expect((await sweep(end)).reopened).toBe(0);

    await releaseHold(hold);
    const reopenAt = new Date(end.getTime() + HOUR);
    now = reopenAt;
    expect((await sweep(reopenAt)).reopened).toBe(2);
    await deliver(REOPENED);
    const reopened = await intentOf(seeded.video);
    expect(reopened?.state).toBe('REQUESTED');
    expect(reopened?.generation).toBe(2);
    expect(reopened?.requested_at.getTime()).toBe(reopenAt.getTime()); // fresh window, not the old one
    await deliver(REQUESTED);
    const rows = await decisions(intent?.id ?? '');
    expect(rows.map((r) => [r.generation, r.decision])).toEqual([
      [1, 'REOPENED'],
      [2, 'PENDING'],
    ]);
    expect(rows[1]?.window_ends_at.getTime()).toBe(reopenAt.getTime() + WINDOW_HOURS * HOUR);
    expect(await exists(seeded.keys.video)).toBe(true);

    // a STALE generation, sent end to end: a veto and a clearance of generation 1 reach the intent
    // that is now at generation 2; both are consumed and change nothing
    const stale = new Date(reopenAt.getTime() + 1);
    await appendDecision('fixora.trust_risk.trust_risk_deletion_vetoed', intent?.id ?? '', 1);
    await appendDecision('fixora.trust_risk.trust_risk_deletion_cleared', intent?.id ?? '', 1, {
      window_ends_at: stale.toISOString(),
    });
    expect(await deliver(VETOED)).toBe(1);
    expect(await deliver(CLEARED)).toBe(1);
    const after = await intentOf(seeded.video);
    expect([after?.state, after?.generation, after?.window_ends_at]).toEqual([
      'REQUESTED',
      2,
      null,
    ]);
  });

  test('a hold already in place at the first check is a veto at once', async () => {
    now = at(2000);
    const seeded = await seed();
    await placeHold(seeded.userId);
    await expire(now, new Date(now.getTime() - 365 * 24 * HOUR));
    await deliver(REQUESTED);
    await deliver(VETOED);
    const intent = await intentOf(seeded.video);
    expect(intent?.state).toBe('VETOED');
    expect((await decisions(intent?.id ?? ''))[0]?.decision).toBe('VETOED');
    expect(await hardDelete(at(9000))).toMatchObject({ deleted: 0 });
    expect(await exists(seeded.keys.video)).toBe(true);
  });

  test('a failed storage call keeps the intent CLEARED and the row DELETION_PENDING, never DELETED without confirmation (AC-04)', async () => {
    now = at(3000);
    const seeded = await seed();
    await expire(now, new Date(now.getTime() - 365 * 24 * HOUR));
    await deliver(REQUESTED);
    const end = new Date(now.getTime() + WINDOW_HOURS * HOUR);
    now = end;
    await sweep(end);
    await deliver(CLEARED);
    // the cleared intents of the whole run (this scenario's two, and the re-opened ones that aged out)
    const clearedNow = await count(
      "SELECT count(*)::text AS n FROM diagnosis.deletion_intents WHERE state = 'CLEARED'",
    );
    expect(clearedNow).toBeGreaterThanOrEqual(2);
    const failing = await hardDelete(new Date(end.getTime() + HOUR), true);
    expect(failing.deleted).toBe(0);
    expect(failing.retained).toBe(clearedNow);
    expect((await intentOf(seeded.video))?.state).toBe('CLEARED');
    expect(await assetStatus(seeded.video)).toBe('DELETION_PENDING');
    expect(await exists(seeded.keys.video)).toBe(true);
    const retry = await hardDelete(new Date(end.getTime() + 2 * HOUR));
    expect(retry.deleted).toBe(clearedNow);
    expect(await assetStatus(seeded.video)).toBe('DELETED');
    expect(await exists(seeded.keys.video)).toBe(false);
  });

  test('M1: a REOPENED that arrives before its VETOED backs off (retryable) and lands after the veto applied; the intent ends REQUESTED at the next generation with a fresh window', async () => {
    now = at(3500);
    const seeded = await seed();
    await expire(now, new Date(now.getTime() - 365 * 24 * HOUR));
    await deliver(REQUESTED);
    const hold = await placeHold(seeded.userId);
    const end = new Date(now.getTime() + WINDOW_HOURS * HOUR);
    now = end;
    await sweep(end); // vetoes both decisions: the VETOED events are published but NOT yet delivered
    await releaseHold(hold);
    const reopenAt = new Date(end.getTime() + HOUR);
    now = reopenAt;
    expect((await sweep(reopenAt)).reopened).toBe(2);
    // the re-open overtakes the veto
    const early = await deliver(REOPENED).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(early).toMatchObject({ code: 'DIAGNOSIS_DELETION_OUT_OF_ORDER', retryable: true });
    const stuck = await intentOf(seeded.video);
    expect([stuck?.state, stuck?.generation]).toEqual(['REQUESTED', 1]); // nothing was consumed or skipped
    // the delayed veto lands, then the re-open is retried and settles
    expect(await deliver(VETOED)).toBeGreaterThanOrEqual(2);
    expect((await intentOf(seeded.video))?.state).toBe('VETOED');
    expect(await deliver(REOPENED)).toBeGreaterThanOrEqual(2);
    const settled = await intentOf(seeded.video);
    expect([settled?.state, settled?.generation]).toEqual(['REQUESTED', 2]);
    expect(settled?.requested_at.getTime()).toBe(reopenAt.getTime());
    expect(settled?.window_ends_at).toBeNull();
    await deliver(REQUESTED);
    const rows = await decisions(settled?.id ?? '');
    expect(rows.map((r) => [r.generation, r.decision])).toEqual([
      [1, 'REOPENED'],
      [2, 'PENDING'],
    ]);
  });

  test('M2: still-held vetoes of one user beyond the batch size never starve another user whose hold was released', async () => {
    now = at(3600);
    const held = await seed();
    const released = await seed();
    await expire(now, new Date(now.getTime() - 365 * 24 * HOUR));
    await deliver(REQUESTED);
    await placeHold(held.userId); // stays held
    const hold = await placeHold(released.userId);
    const end = new Date(now.getTime() + WINDOW_HOURS * HOUR);
    now = end;
    await sweep(end);
    await deliver(VETOED);
    await releaseHold(hold);
    // batch size 1 with two still-held vetoes (older) ahead of the released user's: the held rows
    // are not selected at all, so the released user's re-open is reached
    const batch = (asOf: Date) =>
      inTx((tx) => runDeletionSweep(trDeps(), tx, { actor: SWEEP_ACTOR, asOf, batchSize: 1 }));
    const first = await batch(new Date(end.getTime() + HOUR));
    expect(first.reopened).toBe(1);
    const second = await batch(new Date(end.getTime() + HOUR));
    expect(second.reopened).toBe(1);
    expect(await batch(new Date(end.getTime() + HOUR))).toEqual({
      cleared: 0,
      vetoed: 0,
      reopened: 0,
    });
    await deliver(REOPENED);
    expect((await intentOf(released.video))?.generation).toBe(2);
    expect((await intentOf(released.audio))?.generation).toBe(2);
    expect((await intentOf(held.video))?.state).toBe('VETOED'); // still held: untouched
    expect((await intentOf(held.audio))?.state).toBe('VETOED');
  });

  test('a duplicate delivery of REQUESTED, CLEARED and VETOED is a no-op end to end', async () => {
    now = at(3700);
    const clean = await seed();
    const heldUser = await seed();
    await placeHold(heldUser.userId);
    await expire(now, new Date(now.getTime() - 365 * 24 * HOUR));
    const requestedEvents = await count(
      "SELECT count(*)::text AS n FROM platform.outbox_events WHERE event_type = 'fixora.diagnosis_ai.diagnosis_media_deletion_requested'",
    );
    const clearedEvents = () =>
      count(
        "SELECT count(*)::text AS n FROM platform.outbox_events WHERE event_type = 'fixora.trust_risk.trust_risk_deletion_cleared'",
      );
    const vetoedEvents = () =>
      count(
        "SELECT count(*)::text AS n FROM platform.outbox_events WHERE event_type = 'fixora.trust_risk.trust_risk_deletion_vetoed'",
      );
    await deliver(REQUESTED, { twice: true });
    const vetoedAfterRequest = await vetoedEvents(); // the held user's first-check vetoes, once each
    // exactly one decision per intent, whatever the delivery count
    expect(
      await count(
        'SELECT count(*)::text AS n FROM (SELECT intent_id FROM risk.deletion_decisions GROUP BY intent_id, generation HAVING count(*) > 1) d',
      ),
    ).toBe(0);
    expect(
      await count(
        "SELECT count(*)::text AS n FROM platform.outbox_events WHERE event_type = 'fixora.diagnosis_ai.diagnosis_media_deletion_requested'",
      ),
    ).toBe(requestedEvents);
    await deliver(VETOED, { twice: true });
    expect((await intentOf(heldUser.video))?.state).toBe('VETOED');
    const vetoedIntent = await intentOf(heldUser.video);
    expect(vetoedIntent?.generation).toBe(1);
    expect(await vetoedEvents()).toBe(vetoedAfterRequest);
    const end = new Date(now.getTime() + WINDOW_HOURS * HOUR);
    now = end;
    await sweep(end);
    const clearedBefore = await clearedEvents();
    await deliver(CLEARED, { twice: true });
    const cleared = await intentOf(clean.video);
    expect(cleared?.state).toBe('CLEARED');
    expect(cleared?.window_ends_at?.getTime()).toBe(end.getTime());
    expect(await clearedEvents()).toBe(clearedBefore);
    expect(await hardDelete(new Date(end.getTime() + HOUR))).toMatchObject({ retained: 0 });
    expect(await assetStatus(clean.video)).toBe('DELETED');
    expect(await assetStatus(heldUser.video)).toBe('DELETION_PENDING');
  });

  test('account deletion (AC-06): personal media, photos and frames go with the personal data; the case shell stays anonymised; a duplicate delivery is processed once', async () => {
    now = at(4000);
    const seeded = await seed('CLOSED', at(4000 - 24 * 30)); // not yet expired: only the account deletion applies
    await ta().rows(
      "INSERT INTO diagnosis.intake_answers (diagnostic_case_id, question_key, answer, answered_at) VALUES ($1, 'q.one', '\"the boiler is banging\"'::jsonb, $2)",
      [seeded.caseId, now],
    );
    await ta().rows(
      "INSERT INTO diagnosis.transcripts (diagnostic_case_id, media_asset_id, transcript_text, source_type, recorded_at) VALUES ($1, $2, 'needle transcript', 'HUMAN_REVIEWED', $3)",
      [seeded.caseId, seeded.video, now],
    );
    await ta().rows(
      "INSERT INTO diagnosis.human_reviews (diagnostic_case_id, status, reviewer_notes, requested_at) VALUES ($1, 'IN_PROGRESS', 'needle note', $2)",
      [seeded.caseId, now],
    );
    const dueAt = await unit(() =>
      db().transaction((tx) =>
        outbox.append(tx, {
          event_type: 'fixora.customer_identity.user_deletion_due',
          event_version: 1,
          producer: 'customer-identity',
          aggregate_type: 'User',
          aggregate_id: seeded.userId,
          occurred_at: now,
          actor_type: 'system',
          actor_id: RETENTION_ACTOR.id,
          market_id: null,
          causation_id: null,
          payload: { user_id: seeded.userId, effective_at: now.toISOString() },
        }),
      ),
    );
    const process = (attempt: number) =>
      router().process({
        id: dueAt.event_id,
        name: EVENT_DISPATCH_JOB,
        data: dueAt,
        attempt,
        final: false,
      });
    await process(1);
    await process(2); // duplicate delivery
    const rows = await intents(seeded.userId);
    expect(rows.filter((r) => r.scope === 'MEDIA_ASSET')).toHaveLength(4);
    expect(rows.filter((r) => r.scope === 'PERSONAL_DATA')).toHaveLength(1);
    expect(rows.every((r) => r.reason === 'ACCOUNT_DELETION')).toBe(true);
    expect(await exists(seeded.keys.photo)).toBe(true); // nothing deleted yet

    await deliver(REQUESTED);
    const end = new Date(now.getTime() + WINDOW_HOURS * HOUR);
    now = end;
    await sweep(end);
    await deliver(CLEARED);
    const summary = await hardDelete(new Date(end.getTime() + HOUR));
    expect(summary.deleted).toBe(5); // four assets and the personal data
    for (const key of Object.values(seeded.keys)) expect(await exists(key)).toBe(false);
    const left = await ta().rows<{ n: string }>(
      'SELECT (SELECT count(*) FROM diagnosis.intake_answers WHERE diagnostic_case_id = $1)::text AS n',
      [seeded.caseId],
    );
    expect(left[0]?.n).toBe('0');
    const transcripts = await ta().rows(
      'SELECT 1 FROM diagnosis.transcripts WHERE diagnostic_case_id = $1',
      [seeded.caseId],
    );
    expect(transcripts).toHaveLength(0);
    const note = await ta().rows<{ reviewer_notes: string | null }>(
      'SELECT reviewer_notes FROM diagnosis.human_reviews WHERE diagnostic_case_id = $1',
      [seeded.caseId],
    );
    expect(note[0]?.reviewer_notes).toBeNull();
    const kept = await ta().rows<{ user_id: string; status: string }>(
      'SELECT user_id, status FROM diagnosis.diagnostic_cases WHERE id = $1',
      [seeded.caseId],
    );
    expect(kept).toHaveLength(1); // the case shell stays with the home record
    expect(kept[0]?.user_id).not.toBe(seeded.userId);
    expect((await intents(seeded.userId)).filter((r) => r.state !== 'DELETED')).toHaveLength(0);
  });

  test('a withdrawn media consent blocks new use and deletes nothing; other consent types are skipped', async () => {
    const seeded = await seed();
    const withdraw = (consentType: string) =>
      unit(() =>
        db().transaction((tx) =>
          outbox.append(tx, {
            event_type: 'fixora.customer_identity.consent_withdrawn',
            event_version: 1,
            producer: 'customer-identity',
            aggregate_type: 'Consent',
            aggregate_id: randomUUID(),
            occurred_at: now,
            actor_type: 'system',
            actor_id: RETENTION_ACTOR.id,
            market_id: null,
            causation_id: null,
            payload: {
              user_id: seeded.userId,
              household_id: null,
              consent_type: consentType,
              scope: consentType,
              status: 'withdrawn',
              effective_at: now.toISOString(),
            },
          }),
        ),
      );
    await withdraw('marketing');
    await withdraw('voice_input'); // FIX-ID-010
    await withdraw('ai_training_evaluation');
    await deliver('fixora.customer_identity.consent_withdrawn');
    const blocks = await ta().rows<{ consent_type: string }>(
      'SELECT consent_type FROM diagnosis.media_use_blocks WHERE user_id = $1',
      [seeded.userId],
    );
    expect(blocks.map((b) => b.consent_type)).toEqual(['ai_training_evaluation']);
    expect(await intents(seeded.userId)).toEqual([]);
    expect(await exists(seeded.keys.video)).toBe(true);
  });
});
