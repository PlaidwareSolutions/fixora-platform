import { randomUUID } from 'node:crypto';

import {
  createDeclaredPolicies,
  deletionVetoWindowContextSchema,
  deletionVetoWindowPolicy,
} from '@fixora/domain-trust-risk';
import {
  DELETION_SWEEP_ACTOR_KEY,
  createHomeDeletionRequestedConsumer,
  createTrustRiskApplication,
  runDeletionSweep,
} from '@fixora/domain-trust-risk/application';
import {
  WAITLIST_HARD_DELETE_ACTOR_KEY,
  createHomeIntelligenceApplication,
  createStaticWaitlistConsent,
  createWaitlistDeletionConsumers,
  runWaitlistHardDeletePass,
} from '@fixora/domain-home-intelligence/application';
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

/**
 * FIX-HOME-007 end to end (ADR-0017) against a real PostgreSQL, through the worker's consumer router
 * (the FIX-ID-004 runner) and the real outbox: a consent withdrawal or an account deletion records a
 * waitlist deletion intent, Trust & Risk reads the DECIDED veto window and the holds in its own
 * schema and answers through the outbox, Home stores the answer and the hard-delete pass removes
 * only what was cleared and is past its window. The veto window is a policy version created by the
 * test (24 hours, the founder's initial value, supplied as data); the literal appears nowhere in the
 * code under test.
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
  id: systemActorId(WAITLIST_HARD_DELETE_ACTOR_KEY, SYSTEM_ACTORS),
};
const ADMIN = { type: 'user' as const, id: '0b8f2c3e-5d1a-4f6b-9c7d-2e4a6b8c0d1e' };
const APPROVER = { type: 'user' as const, id: '1c9a3d4f-6e2b-4a7c-8d8e-3f5b7c9d1e2f' };
const ZIP = '77406';

function databaseUrl(): string {
  const value = process.env.DATABASE_URL;
  if (value === undefined || value === '') throw new Error('DATABASE_URL must be set');
  return value;
}

describe('FIX-HOME-007 waitlist deletion under the two-phase protocol, end to end', () => {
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
    // the hold read of Trust & Risk's own consumer: real, or made to fail for the failure test
    ...(holdReadFails
      ? { holds: { isHeld: () => Promise.reject(new Error('hold read unavailable')) } }
      : {}),
  });
  const hDeps = () => ({ outbox, logger, clock: () => now });
  const router = () =>
    createConsumerRouter({
      database: db(),
      contracts,
      consumers: [
        createHomeDeletionRequestedConsumer(trDeps()),
        ...createWaitlistDeletionConsumers(hDeps()),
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
  const REQUESTED = 'fixora.home_intelligence.home_waitlist_deletion_requested';
  const CLEARED = 'fixora.trust_risk.trust_risk_deletion_cleared';
  const VETOED = 'fixora.trust_risk.trust_risk_deletion_vetoed';
  const REOPENED = 'fixora.trust_risk.trust_risk_deletion_reopened';
  const DELETION_DUE = 'fixora.customer_identity.user_deletion_due';
  const WITHDRAWN = 'fixora.customer_identity.consent_withdrawn';

  /** An Identity event as the Customer & Identity domain would publish it. */
  const appendIdentityEvent = (eventType: string, payload: Record<string, unknown>) =>
    unit(() =>
      db().transaction((tx) =>
        outbox.append(tx, {
          event_type: eventType,
          event_version: 1,
          producer: 'customer-identity',
          aggregate_type: 'User',
          aggregate_id: String(payload.user_id),
          occurred_at: now,
          actor_type: 'system',
          actor_id: SWEEP_ACTOR.id,
          market_id: null,
          causation_id: null,
          payload,
        }),
      ),
    );
  const withdraw = (userId: string, consentType: string) =>
    appendIdentityEvent(WITHDRAWN, {
      user_id: userId,
      household_id: null,
      consent_type: consentType,
      scope: 'homeowner_account',
      status: 'withdrawn',
      effective_at: now.toISOString(),
    });
  const deletionDue = (userId: string) =>
    appendIdentityEvent(DELETION_DUE, { user_id: userId, effective_at: now.toISOString() });

  const unavailable = async (promise: Promise<unknown>): Promise<void> => {
    const failure = await promise.then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toBeDefined();
  };
  const count = async (text: string, params: readonly (string | number | Date)[] = []) =>
    Number((await ta().rows<{ n: string }>(text, params))[0]?.n);
  /** A decision event as Trust & Risk would publish it, for an interleaving the sweep does not produce. */
  const appendDecision = (
    eventType: string,
    intentId: string,
    generation: number,
    extra: Record<string, unknown> = {},
    sourceDomain = 'home-intelligence',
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
  const sweep = (asOf: Date) =>
    inTx((tx) => runDeletionSweep(trDeps(), tx, { actor: SWEEP_ACTOR, asOf, batchSize: 50 }));
  const hardDelete = (clock: Date) =>
    unit(() =>
      runWaitlistHardDeletePass(
        { ...hDeps(), database: db(), clock: () => clock },
        { actor: HARD_ACTOR, batchSize: 50 },
      ),
    );

  const addEntry = async (userId: string, zip = ZIP, createdAt: Date = T0) => {
    const id = randomUUID();
    await ta().rows(
      'INSERT INTO home.waitlist_entries (id, user_id, postal_code, created_at) VALUES ($1, $2, $3, $4)',
      [id, userId, zip, createdAt],
    );
    return id;
  };
  const entries = (userId: string) =>
    ta().rows<{ id: string }>('SELECT id FROM home.waitlist_entries WHERE user_id = $1', [userId]);
  const intentsOf = (userId: string) =>
    ta().rows<{
      id: string;
      reason: string;
      state: string;
      generation: number;
      requested_at: Date;
    }>(
      'SELECT id, reason, state, generation, requested_at FROM home.waitlist_deletion_intents WHERE user_id = $1',
      [userId],
    );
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
  /** Drives one user's intent from the event to a CLEARED intent past its window. */
  async function clearIntent(): Promise<void> {
    await deliver(REQUESTED);
    const end = new Date(now.getTime() + WINDOW_HOURS * HOUR);
    now = end;
    await sweep(end);
    await deliver(CLEARED);
  }

  beforeAll(async () => {
    database = createDatabase({ config: { DATABASE_URL: new SecretValue(databaseUrl()) }, logger });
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

  test('FAIL CLOSED (AC-03): with no active veto-window version the intent is recorded, nothing clears and nothing is deleted', async () => {
    now = T0;
    const user = randomUUID();
    const entry = await addEntry(user);
    await withdraw(user, 'waitlist');
    await deliver(WITHDRAWN);
    const [intent] = await intentsOf(user);
    expect(intent?.state).toBe('REQUESTED');
    expect(await entries(user)).toEqual([{ id: entry }]); // phase 1 touches nothing
    await unavailable(deliver(REQUESTED)); // retryable: no ACTIVE version
    expect(await decisions(intent?.id ?? '')).toEqual([]);
    expect(await sweep(at(500))).toEqual({ cleared: 0, vetoed: 0, reopened: 0 });
    expect(await hardDelete(at(500))).toMatchObject({ deleted: 0 });
    expect(await entries(user)).toEqual([{ id: entry }]);
  });

  test('a veto window that is a governed placeholder or not a positive whole number clears nothing either', async () => {
    const user = randomUUID();
    await addEntry(user);
    await withdraw(user, 'waitlist');
    await deliver(WITHDRAWN);
    for (const value of [{ kind: 'unresolved', decision: 'OD-0011-2' }, 0, -5]) {
      const version = await activateWindow(value);
      await unavailable(deliver(REQUESTED));
      await retireWindow(version);
    }
    expect(await hardDelete(at(900))).toMatchObject({ deleted: 0 });
    expect(await entries(user)).toHaveLength(1);
  });

  test('AC-01, AC-02: the waitlist consent withdrawn: pending until the window ends, cleared by the late check, entries removed only then; a duplicate delivery changes nothing', async () => {
    await activateWindow(WINDOW_HOURS);
    delivered.clear();
    now = at(10);
    await deliver(REQUESTED); // the earlier tests' pending intents are decided now that a version is ACTIVE
    const user = randomUUID();
    const other = randomUUID();
    const kept = await addEntry(other);
    const gone = [await addEntry(user, '77406', at(9)), await addEntry(user, '77407', at(9))];
    await withdraw(user, 'waitlist');
    expect(await deliver(WITHDRAWN, { twice: true })).toBeGreaterThanOrEqual(1);
    expect(await intentsOf(user)).toHaveLength(1); // the duplicate recorded nothing more
    expect(await deliver(REQUESTED, { twice: true })).toBeGreaterThanOrEqual(1);
    const [intent] = await intentsOf(user);
    const [decision] = await decisions(intent?.id ?? '');
    expect([decision?.decision, decision?.source_domain]).toEqual(['PENDING', 'home-intelligence']);

    expect(await sweep(at(10 + WINDOW_HOURS - 1))).toMatchObject({
      cleared: expect.any(Number) as number,
    });
    // before the window ends nothing for this user is cleared or deleted
    expect((await intentsOf(user))[0]?.state).toBe('REQUESTED');
    expect(await hardDelete(at(10 + WINDOW_HOURS - 1))).toMatchObject({ deleted: 0 });
    expect(await entries(user)).toHaveLength(2);

    now = at(10 + WINDOW_HOURS);
    await sweep(now);
    await deliver(CLEARED, { twice: true });
    expect((await intentsOf(user))[0]?.state).toBe('CLEARED');
    expect(await entries(user)).toHaveLength(2); // cleared is still not deleted

    const summary = await hardDelete(new Date(now.getTime() + HOUR));
    expect(summary.retained).toBe(0);
    expect(await entries(user)).toEqual([]);
    expect(await entries(other)).toEqual([{ id: kept }]); // another user's entries are untouched
    const done = (await intentsOf(user))[0];
    expect(done).toBeUndefined(); // the person link is erased from the intent
    const finished = await ta().rows<{ state: string; user_id: string | null }>(
      'SELECT state, user_id FROM home.waitlist_deletion_intents WHERE id = $1',
      [intent?.id ?? ''],
    );
    expect(finished).toEqual([{ state: 'DELETED', user_id: null }]);
    // audit: one row per entry and one summary row, naming the system actor, no ZIP and no user id
    const audits = await ta().rows<{ action: string; actor_id: string; resource_id: string }>(
      "SELECT action, actor_id, resource_id FROM platform.audit_events WHERE action = 'home.waitlist_entry.remove' AND actor_id = $1",
      [HARD_ACTOR.id],
    );
    expect(audits.filter((a) => (gone as string[]).includes(a.resource_id))).toHaveLength(2);
    const text = JSON.stringify(
      await ta().rows("SELECT * FROM platform.audit_events WHERE action LIKE 'home.waitlist_%'"),
    );
    expect(text).not.toContain(user);
    // as a value of its own: a random UUID in the text can hold these digits by chance
    expect(text).not.toMatch(/(?<![0-9a-f-])77407(?![0-9a-f-])/i);
    // a repeated pass deletes nothing more
    expect(await hardDelete(new Date(now.getTime() + 2 * HOUR))).toMatchObject({ deleted: 0 });
  });

  test('another consent type, a user without entries and an unknown user change nothing (AC-01)', async () => {
    now = at(100);
    const user = randomUUID();
    await addEntry(user);
    await withdraw(user, 'media_capture');
    await deliver(WITHDRAWN);
    expect(await intentsOf(user)).toEqual([]);
    const nobody = randomUUID();
    await withdraw(nobody, 'waitlist');
    await deletionDue(nobody);
    await deliver(WITHDRAWN);
    await deliver(DELETION_DUE);
    expect(await intentsOf(nobody)).toEqual([]);
    expect(await entries(user)).toHaveLength(1);
  });

  test('AC-03: a hold placed during the window vetoes at the late check; a released hold re-opens with a fresh window and the entries then go', async () => {
    now = at(200);
    const user = randomUUID();
    await addEntry(user, ZIP, at(150));
    await deletionDue(user);
    await deliver(DELETION_DUE);
    await deliver(REQUESTED);
    const [intent] = await intentsOf(user);
    expect(intent?.reason).toBe('ACCOUNT_DELETION');
    const hold = await placeHold(user); // during the window
    const end = new Date(now.getTime() + WINDOW_HOURS * HOUR);
    now = end;
    await sweep(end);
    await deliver(VETOED);
    expect((await intentsOf(user))[0]?.state).toBe('VETOED');
    expect(await hardDelete(at(5000))).toMatchObject({ deleted: expect.any(Number) as number });
    expect(await entries(user)).toHaveLength(1); // a held subject keeps its entries
    expect((await sweep(end)).reopened).toBe(0); // still held

    await releaseHold(hold);
    const reopenAt = new Date(end.getTime() + HOUR);
    now = reopenAt;
    await sweep(reopenAt);
    await deliver(REOPENED);
    const reopened = (await intentsOf(user))[0];
    expect([reopened?.state, reopened?.generation]).toEqual(['REQUESTED', 2]);
    expect(reopened?.requested_at.getTime()).toBe(reopenAt.getTime()); // a fresh window
    await deliver(REQUESTED);
    expect((await decisions(intent?.id ?? '')).map((r) => [r.generation, r.decision])).toEqual([
      [1, 'REOPENED'],
      [2, 'PENDING'],
    ]);
    // a STALE generation 1 veto and clearance change nothing
    await appendDecision(VETOED, intent?.id ?? '', 1);
    await appendDecision(CLEARED, intent?.id ?? '', 1, { window_ends_at: now.toISOString() });
    await deliver(VETOED);
    await deliver(CLEARED);
    expect((await intentsOf(user))[0]?.state).toBe('REQUESTED');
    // the window of generation 2 passes with no hold: the entries go
    now = new Date(reopenAt.getTime() + WINDOW_HOURS * HOUR);
    await sweep(now);
    await deliver(CLEARED);
    await hardDelete(new Date(now.getTime() + HOUR));
    expect(await entries(user)).toEqual([]);
  });

  test('AC-03: a hold already in place at the first check is a veto at once; an unreadable hold records nothing and retries', async () => {
    now = at(1000);
    const held = randomUUID();
    await addEntry(held);
    await placeHold(held);
    await withdraw(held, 'waitlist');
    await deliver(WITHDRAWN);
    await deliver(REQUESTED);
    await deliver(VETOED);
    expect((await intentsOf(held))[0]?.state).toBe('VETOED');

    const unreadable = randomUUID();
    await addEntry(unreadable);
    await withdraw(unreadable, 'waitlist');
    await deliver(WITHDRAWN);
    holdReadFails = true;
    await unavailable(deliver(REQUESTED));
    holdReadFails = false;
    const [intent] = await intentsOf(unreadable);
    expect(await decisions(intent?.id ?? '')).toEqual([]); // nothing recorded: no clearance can follow
    expect(await hardDelete(at(9000))).toMatchObject({ deleted: expect.any(Number) as number });
    expect(await entries(held)).toHaveLength(1);
    expect(await entries(unreadable)).toHaveLength(1);
  });

  test('an entry joined after the request survives; property facts are never touched (AC-04)', async () => {
    now = at(2000);
    const user = randomUUID();
    await addEntry(user, '77406', at(1990));
    const propertyBefore = await count('SELECT count(*)::text AS n FROM home.properties');
    await withdraw(user, 'waitlist');
    await deliver(WITHDRAWN);
    const late = await addEntry(user, '77407', at(2001)); // consent granted again, a new entry
    await clearIntent();
    await hardDelete(new Date(now.getTime() + HOUR));
    expect(await entries(user)).toEqual([{ id: late }]);
    expect(await count('SELECT count(*)::text AS n FROM home.properties')).toBe(propertyBefore);
  });

  describe('a person who agrees again and joins again for the same ZIP before the window ends', () => {
    const joinAgain = async (userId: string) => {
      const waitlistConsent = createStaticWaitlistConsent();
      waitlistConsent.grant(userId);
      const home = createHomeIntelligenceApplication({
        database: db(),
        logger,
        telemetry: NOOP_TELEMETRY,
        outbox,
        waitlistConsent,
      });
      return inTx((tx) =>
        home.commands.joinWaitlist(tx, {
          actor: { type: 'user', userId },
          body: { postal_code: ZIP },
        }),
      );
    };
    const joinAudits = (entryId: string) =>
      count(
        `SELECT count(*)::text AS n FROM platform.audit_events
          WHERE action = 'home.waitlist_entry.join' AND resource_id = $1`,
        [entryId],
      );

    test.each([
      ['before the erasure was cleared', 9000, false],
      ['after it was cleared', 9100, true],
    ])('stays on the list: %s', async (_when, start, cleared) => {
      now = at(start);
      const user = randomUUID();
      const entry = await addEntry(user, ZIP, at(start - 10));
      await addEntry(user, '77407', at(start - 10)); // not joined again
      await withdraw(user, 'waitlist');
      await deliver(WITHDRAWN);
      if (cleared) await clearIntent();
      const again = await joinAgain(user);
      expect(again).toMatchObject({ outcome: 'changed', data: { waitlist_entry_id: entry } });
      expect(new Date(again.data.created_at).getTime()).toBeGreaterThan(at(start).getTime());
      // once more is the plain second join: nothing is written
      expect(await joinAgain(user)).toMatchObject({ outcome: 'unchanged', data: again.data });
      expect(await joinAudits(entry)).toBe(1);
      if (!cleared) await clearIntent();
      await hardDelete(new Date(now.getTime() + HOUR));
      expect(await entries(user)).toEqual([{ id: entry }]);

      // a later withdrawal covers the renewed entry as any other
      now = new Date(now.getTime() + 2 * HOUR);
      await withdraw(user, 'waitlist');
      await deliver(WITHDRAWN);
      await clearIntent();
      await hardDelete(new Date(now.getTime() + HOUR));
      expect(await entries(user)).toEqual([]);
    });

    test('an account deletion still takes every entry, also one joined again', async () => {
      now = at(9300);
      const user = randomUUID();
      await addEntry(user, ZIP, at(9290));
      await withdraw(user, 'waitlist');
      await deletionDue(user);
      await deliver(WITHDRAWN);
      await deliver(DELETION_DUE);
      expect(await joinAgain(user)).toMatchObject({ outcome: 'unchanged' });
      await clearIntent();
      await hardDelete(new Date(now.getTime() + HOUR));
      expect(await entries(user)).toEqual([]);
    });
  });

  test('a REOPENED that arrives before its VETOED backs off and lands after the veto applied', async () => {
    now = at(3000);
    const user = randomUUID();
    await addEntry(user, ZIP, at(2990));
    await withdraw(user, 'waitlist');
    await deliver(WITHDRAWN);
    await deliver(REQUESTED);
    const hold = await placeHold(user);
    const end = new Date(now.getTime() + WINDOW_HOURS * HOUR);
    now = end;
    await sweep(end); // the VETOED event is published but not yet delivered
    await releaseHold(hold);
    const reopenAt = new Date(end.getTime() + HOUR);
    now = reopenAt;
    await sweep(reopenAt);
    const early = await deliver(REOPENED).then(
      () => undefined,
      (error: unknown) => error,
    ); // the re-open overtakes the veto
    expect(early).toMatchObject({ code: 'HOME_WAITLIST_DELETION_OUT_OF_ORDER', retryable: true });
    const stuck = (await intentsOf(user))[0];
    expect([stuck?.state, stuck?.generation]).toEqual(['REQUESTED', 1]);
    await deliver(VETOED);
    expect((await intentsOf(user))[0]?.state).toBe('VETOED');
    await deliver(REOPENED);
    const settled = (await intentsOf(user))[0];
    expect([settled?.state, settled?.generation]).toEqual(['REQUESTED', 2]);
  });

  test('M1: a second withdrawal inside the open window is not dropped: the protocol re-runs and the later entry goes only after its own full window', async () => {
    now = at(6000);
    const user = randomUUID();
    const entryA = await addEntry(user, '77406', at(5990));
    await withdraw(user, 'waitlist'); // effective at(6000)
    await deliver(WITHDRAWN);
    await deliver(REQUESTED);
    const [first] = await intentsOf(user);
    expect([first?.generation, first?.state]).toEqual([1, 'REQUESTED']);

    // the user consents again, joins for another ZIP, then withdraws again inside the window
    now = at(6010);
    const entryB = await addEntry(user, '77407', at(6005));
    await withdraw(user, 'waitlist'); // effective at(6010)
    await deliver(WITHDRAWN);
    const [reset] = await intentsOf(user);
    expect(reset).toMatchObject({ id: first?.id, generation: 2, state: 'REQUESTED' });
    expect(reset?.requested_at.getTime()).toBe(at(6010).getTime()); // a fresh window
    const cutoff = await ta().rows<{ entries_cutoff_at: Date }>(
      'SELECT entries_cutoff_at FROM home.waitlist_deletion_intents WHERE id = $1',
      [first?.id ?? ''],
    );
    expect(cutoff[0]?.entries_cutoff_at.getTime()).toBe(at(6010).getTime()); // the later withdrawal
    await deliver(REQUESTED); // a new decision row per generation (ON CONFLICT per intent and generation)
    expect((await decisions(first?.id ?? '')).map((r) => [r.generation, r.decision])).toEqual([
      [1, 'PENDING'],
      [2, 'PENDING'],
    ]);

    // the first window ends: generation 1 clears at Trust & Risk, but its answer is stale for Home
    now = at(6000 + WINDOW_HOURS);
    await sweep(now);
    await deliver(CLEARED);
    expect((await intentsOf(user))[0]).toMatchObject({ generation: 2, state: 'REQUESTED' });
    expect(await hardDelete(new Date(now.getTime() + HOUR))).toBeDefined();
    expect((await entries(user)).map((e) => e.id).sort()).toEqual([entryA, entryB].sort());

    // only after the second window is both deleted
    now = at(6010 + WINDOW_HOURS);
    await sweep(now);
    await deliver(CLEARED);
    await hardDelete(new Date(now.getTime() + HOUR));
    expect(await entries(user)).toEqual([]);
  });

  test('M2: an entry joined during the veto survives the re-open and the clearance; only entries from before the withdrawal go', async () => {
    now = at(7000);
    const user = randomUUID();
    await addEntry(user, '77406', at(6990)); // before the withdrawal
    const hold = await placeHold(user);
    await withdraw(user, 'waitlist'); // effective at(7000), under a hold
    await deliver(WITHDRAWN);
    await deliver(REQUESTED);
    await deliver(VETOED);
    expect((await intentsOf(user))[0]?.state).toBe('VETOED');

    // re-consent and a new entry while vetoed, then the hold is released and the intent re-opens
    now = at(7010);
    const fresh = await addEntry(user, '77407', at(7005));
    await releaseHold(hold);
    await sweep(now);
    await deliver(REOPENED);
    await deliver(REQUESTED);
    const [reopened] = await intentsOf(user);
    expect([reopened?.generation, reopened?.state]).toEqual([2, 'REQUESTED']);
    const cutoff = await ta().rows<{ entries_cutoff_at: Date }>(
      'SELECT entries_cutoff_at FROM home.waitlist_deletion_intents WHERE id = $1',
      [reopened?.id ?? ''],
    );
    expect(cutoff[0]?.entries_cutoff_at.getTime()).toBe(at(7000).getTime()); // the re-open never moves it

    now = at(7010 + WINDOW_HOURS);
    await sweep(now);
    await deliver(CLEARED);
    await hardDelete(new Date(now.getTime() + HOUR));
    expect(await entries(user)).toEqual([{ id: fresh }]); // the fresh-consent entry survives
  });

  test('the completion audit row is traceable to its intent (the intent id, no person)', async () => {
    const rows = await ta().rows<{ resource_id: string }>(
      "SELECT resource_id FROM platform.audit_events WHERE action = 'home.waitlist_deletion.completed'",
    );
    expect(rows.length).toBeGreaterThan(0);
    const ids = await ta().rows<{ id: string }>(
      "SELECT id FROM home.waitlist_deletion_intents WHERE state = 'DELETED'",
    );
    const known = new Set(ids.map((r) => r.id));
    for (const row of rows) expect(known.has(row.resource_id)).toBe(true);
  });

  test('a CLEARED intent whose window has not ended is not deleted, whatever its state says (the window gate)', async () => {
    now = at(5000);
    const user = randomUUID();
    await addEntry(user, ZIP, at(4990));
    await withdraw(user, 'waitlist');
    await deliver(WITHDRAWN);
    const [intent] = await intentsOf(user);
    // a clearance whose window ends in the future, as an interleaving the sweep does not produce
    await appendDecision(CLEARED, intent?.id ?? '', 1, {
      window_ends_at: new Date(now.getTime() + 6 * HOUR).toISOString(),
    });
    await deliver(CLEARED);
    expect((await intentsOf(user))[0]?.state).toBe('CLEARED');
    expect(await hardDelete(now)).toMatchObject({ deleted: 0 });
    expect(await entries(user)).toHaveLength(1);
    expect(await hardDelete(new Date(now.getTime() + 7 * HOUR))).toMatchObject({ deleted: 1 });
    expect(await entries(user)).toEqual([]);
  });

  test("a decision of another domain is not Home's: its intent is untouched", async () => {
    now = at(4000);
    const user = randomUUID();
    await addEntry(user);
    await withdraw(user, 'waitlist');
    await deliver(WITHDRAWN);
    const [intent] = await intentsOf(user);
    await appendDecision(VETOED, intent?.id ?? '', 1, {}, 'diagnosis-ai');
    await deliver(VETOED);
    expect((await intentsOf(user))[0]?.state).toBe('REQUESTED');
  });
});
