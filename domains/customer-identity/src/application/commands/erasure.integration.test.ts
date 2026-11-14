import { randomUUID } from 'node:crypto';

import type { Database } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
  recordTransactionWrites,
} from '@fixora/platform-database/testing';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import { SYSTEM_ACTORS, systemActorId } from '@fixora/platform-events';
import {
  NOOP_TELEMETRY,
  createLogger,
  createMemorySink,
  runWithContext,
} from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { IDENTITY } from './application.test-support.js';
import {
  EVENT_CONTRACTS,
  type Harness,
  createHarness,
  userAt,
  valueOf,
} from './application-integration.test-support.js';
import { createCustomerIdentityWorker } from '../../contracts/application.js';
import { createCommandRuntime } from './command-support.js';
import { eraseOne } from './erasure-operations.js';
import { IDENTITY_STORE } from './store.js';
import { connectTestDatabase } from '../../infrastructure/repositories/identity.test-support.js';

/**
 * FIX-ID-006 Part B against a real PostgreSQL (ADR-0017; plan section 10): the erasure intent, the
 * application of Trust & Risk's decisions and the hard-delete pass, driven through the real worker
 * consumers with the production actor registry. Trust & Risk's side (the veto window and the holds)
 * is proved end to end in the worker suite; here the decisions are supplied as events.
 */

const HOUR = 3_600_000;
const T0 = new Date('2027-01-01T12:00:00.000Z');

describe('FIX-ID-006 Part B account erasure under the two-phase protocol', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  let harness: Harness | undefined;
  let now = T0;
  const h = (): Harness => {
    if (harness === undefined) throw new Error('harness not initialised');
    return harness;
  };
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const as = (userId: string) => ({ type: 'user' as const, userId });
  const worker = () =>
    createCustomerIdentityWorker({
      database: db(),
      logger: createLogger({ identity: IDENTITY, sink: createMemorySink() }),
      telemetry: NOOP_TELEMETRY,
      outbox: createOutbox({ contracts: EVENT_CONTRACTS }),
      accountDeletion: { intervalMs: 3_600_000, runBoundMs: 60_000 },
      clock: () => now,
    });
  const consumer = (name: string) => {
    const found = worker().consumers.find((c) => c.name === name);
    if (found === undefined) throw new Error(`no consumer ${name}`);
    return found;
  };
  const unit = <T>(work: () => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID() }, work);
  const envelope = (payload: Record<string, unknown>) =>
    ({ event_id: randomUUID(), payload }) as never;
  const deliver = (name: string, payload: Record<string, unknown>) =>
    unit(() => db().transaction((tx) => consumer(name).handle(tx, envelope(payload))));
  const sql = <Row extends Record<string, unknown>>(
    text: string,
    params: readonly unknown[] = [],
  ) => db().transaction(async (tx) => [...(await tx.query<Row>(text, params as never)).rows]);

  /** A closed user whose request is DUE, as the workflow leaves it. */
  async function dueUser(): Promise<{ userId: string }> {
    const u = await userAt(h(), 'CLOSED');
    await sql(
      "UPDATE identity.deletion_requests SET state = 'DUE', due_at = now() WHERE user_id = $1",
      [u.userId],
    );
    return { userId: u.userId };
  }
  const due = (userId: string) =>
    deliver('customer-identity.deletion-due', {
      user_id: userId,
      effective_at: now.toISOString(),
    });
  const intentOf = async (userId: string) =>
    (
      await sql<{ id: string; state: string; generation: number; window_ends_at: Date | null }>(
        'SELECT id, state, generation, window_ends_at FROM identity.deletion_intents WHERE user_id = $1',
        [userId],
      )
    )[0];
  const requestState = async (userId: string) =>
    (
      await sql<{ state: string }>(
        'SELECT state FROM identity.deletion_requests WHERE user_id = $1 ORDER BY requested_at DESC',
        [userId],
      )
    )[0]?.state;
  const decision = (
    name: 'cleared' | 'vetoed' | 'reopened',
    intentId: string,
    generation: number,
    extra: Record<string, unknown> = {},
    source = 'customer-identity',
  ) =>
    deliver(`customer-identity.deletion-${name}`, {
      intent_id: intentId,
      generation,
      source_domain: source,
      decided_at: now.toISOString(),
      ...extra,
    });
  const clear = (intentId: string, generation = 1, hours = 24) =>
    decision('cleared', intentId, generation, {
      window_ends_at: new Date(now.getTime() + hours * HOUR).toISOString(),
    });
  const pass = (clock: Date) => {
    now = clock;
    return unit(() =>
      worker().runErasureHardDeletePass({
        actor: {
          type: 'system',
          id: systemActorId('customer-identity.hard-delete', SYSTEM_ACTORS),
        },
        batchSize: 50,
      }),
    );
  };
  const auditActions = async (resourceId: string) => {
    const rows = [
      ...(await readAuditEvents(db(), {
        actorId: systemActorId('customer-identity.deletion-due', SYSTEM_ACTORS),
      })),
      ...(await readAuditEvents(db(), {
        actorId: systemActorId('customer-identity.hard-delete', SYSTEM_ACTORS),
      })),
    ];
    return rows.filter((row) => row.resource_id === resourceId).map((row) => row.action);
  };
  const erased = async (userId: string) =>
    (
      await sql<{ erased: boolean }>(
        'SELECT erased_at IS NOT NULL AS erased FROM identity.users WHERE id = $1',
        [userId],
      )
    )[0]?.erased;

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
    harness = createHarness(recordTransactionWrites(database));
  });
  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('phase 1: a DUE request records one intent, one audit row and one event; a replay, a stale event and a request that is not due record nothing', async () => {
    now = T0;
    const { userId } = await dueUser();
    expect(await due(userId)).toBe('applied');
    const intent = await intentOf(userId);
    expect(intent).toMatchObject({ state: 'REQUESTED', generation: 1 });
    expect(await due(userId)).toBe('skipped'); // one open intent per user
    const events = await readOutboxEvents(db(), { aggregateId: intent?.id ?? '' });
    expect(events.map((e) => e.event_type)).toEqual([
      'fixora.customer_identity.account_erasure_requested',
    ]);
    expect(events[0]?.payload_json).toMatchObject({ user_id: userId, trigger: 'ACCOUNT_DELETION' });
    const audit = await auditActions(intent?.id ?? '');
    expect(audit).toEqual(['identity.erasure_intent.recorded']);
    // the user is untouched until the pass
    expect(await erased(userId)).toBe(false);

    const stillRequested = await userAt(h(), 'CLOSED'); // request REQUESTED, not DUE
    expect(await due(stillRequested.userId)).toBe('skipped');
    expect(await intentOf(stillRequested.userId)).toBeUndefined();
    expect(await due(randomUUID())).toBe('skipped'); // unknown user
  });

  test('FAIL CLOSED: nothing is erased before a clearance, and not before the window ends', async () => {
    now = T0;
    const { userId } = await dueUser();
    await due(userId);
    const intent = await intentOf(userId);
    expect(await pass(new Date(T0.getTime() + 500 * HOUR))).toMatchObject({ erased: 0 });
    expect(await erased(userId)).toBe(false);
    await clear(intent?.id ?? '');
    expect(await pass(new Date(T0.getTime() + 23 * HOUR))).toMatchObject({
      erased: 0,
      retained: 0,
    });
    expect(await erased(userId)).toBe(false);
    expect(await intentOf(userId)).toMatchObject({ state: 'CLEARED' });
  });

  test('phase 3: past the window the pass erases through EraseUserPersonalData, marks the intent DELETED and the request COMPLETED; a rerun does nothing', async () => {
    now = T0;
    const { userId } = await dueUser();
    await due(userId);
    const intent = await intentOf(userId);
    await clear(intent?.id ?? '');
    const summary = await pass(new Date(T0.getTime() + 25 * HOUR));
    expect(summary).toMatchObject({ erased: 1 });
    expect(await erased(userId)).toBe(true);
    expect(await intentOf(userId)).toMatchObject({ state: 'DELETED' });
    expect(await requestState(userId)).toBe('COMPLETED');
    const refs = await sql('SELECT 1 FROM identity.auth_identity_references WHERE user_id = $1', [
      userId,
    ]);
    expect(refs).toEqual([]);
    const audit = await auditActions(intent?.id ?? '');
    expect(audit).toContain('identity.erasure_intent.completed');
    expect(await pass(new Date(T0.getTime() + 50 * HOUR))).toMatchObject({ erased: 0 });
  });

  test('AC-07: a veto wins before the delete: the intent and the request are held (shown as due), nothing is erased; a re-open starts a fresh generation and window', async () => {
    now = T0;
    const { userId } = await dueUser();
    await due(userId);
    const first = await intentOf(userId);
    await clear(first?.id ?? '');
    // a hold placed after the clearance: Trust & Risk vetoes (also from CLEARED)
    expect(await decision('vetoed', first?.id ?? '', 1)).toBe('applied');
    expect(await intentOf(userId)).toMatchObject({ state: 'VETOED' });
    expect(await requestState(userId)).toBe('HELD');
    expect((await h().app.queries.getAccountDeletionStatus(userId)).request?.state).toBe('DUE');
    expect(await pass(new Date(T0.getTime() + 100 * HOUR))).toMatchObject({ erased: 0 });
    expect(await erased(userId)).toBe(false);
    // a stale decision of the old generation, and another domain's decision, change nothing
    expect(await decision('vetoed', first?.id ?? '', 1)).toBe('skipped');
    expect(await decision('reopened', first?.id ?? '', 1, {}, 'home-intelligence')).toBe('skipped');
    // the hold was released: a fresh generation, the request released, the intent published again
    expect(await decision('reopened', first?.id ?? '', 1)).toBe('applied');
    expect(await intentOf(userId)).toMatchObject({ state: 'REQUESTED', generation: 2 });
    expect(await requestState(userId)).toBe('DUE');
    const events = await readOutboxEvents(db(), { aggregateId: first?.id ?? '' });
    expect(events.map((e) => (e.payload_json as { generation: number }).generation)).toEqual([
      1, 2,
    ]);
    // the old clearance cannot apply to the new generation
    expect(await clear(first?.id ?? '', 1)).toBe('skipped');
    await clear(first?.id ?? '', 2);
    expect(await pass(new Date(T0.getTime() + 200 * HOUR))).toMatchObject({ erased: 1 });
    expect(await requestState(userId)).toBe('COMPLETED');
  });

  test('a re-open that overtook its veto is retried, never lost', async () => {
    now = T0;
    const { userId } = await dueUser();
    await due(userId);
    const intent = await intentOf(userId);
    await expect(decision('reopened', intent?.id ?? '', 1)).rejects.toMatchObject({
      code: 'IDENTITY_ERASURE_OUT_OF_ORDER',
    });
    expect(await intentOf(userId)).toMatchObject({ state: 'REQUESTED', generation: 1 });
  });

  test('a cleared intent whose user cannot be erased (not closed) is retained and rolled back', async () => {
    now = T0;
    const active = await userAt(h(), 'ACTIVE');
    valueOf(
      await h().run((tx) =>
        h().app.commands.requestAccountDeletion(tx, { actor: as(active.userId) }),
      ),
    );
    await sql(
      "UPDATE identity.deletion_requests SET state = 'DUE', due_at = now() WHERE user_id = $1",
      [active.userId],
    );
    await due(active.userId);
    const intent = await intentOf(active.userId);
    await clear(intent?.id ?? '');
    expect(await pass(new Date(T0.getTime() + 25 * HOUR))).toMatchObject({
      erased: 0,
      retained: 1,
    });
    expect(await erased(active.userId)).toBe(false);
    expect(await intentOf(active.userId)).toMatchObject({ state: 'CLEARED' });
    expect(await requestState(active.userId)).toBe('DUE');
  });

  const runtime = () =>
    createCommandRuntime({
      store: IDENTITY_STORE,
      logger: createLogger({ identity: IDENTITY, sink: createMemorySink() }),
      telemetry: NOOP_TELEMETRY,
      outbox: createOutbox({ contracts: EVENT_CONTRACTS }),
      clock: () => now,
    });
  const hardActor = () => ({
    type: 'system' as const,
    id: systemActorId('customer-identity.hard-delete', SYSTEM_ACTORS),
  });

  test('HIGH review: the lock-then-re-read guard: eraseOne called on an intent that is already VETOED (window past) retains it and erases nothing', async () => {
    now = T0;
    const { userId } = await dueUser();
    await due(userId);
    const intent = await intentOf(userId);
    await clear(intent?.id ?? '');
    // the veto lands after the clearance (a hold wins until the delete), the window is long past
    expect(await decision('vetoed', intent?.id ?? '', 1)).toBe('applied');
    now = new Date(T0.getTime() + 500 * HOUR);
    const outcome = await unit(() => eraseOne(runtime(), db(), hardActor(), intent?.id ?? ''));
    expect(outcome).toBe('retained');
    expect(await erased(userId)).toBe(false);
    expect(await intentOf(userId)).toMatchObject({ state: 'VETOED' });
    expect(await requestState(userId)).toBe('HELD');
  });

  test('HIGH review: a request that is not DUE or HELD at the erase rolls everything back: the user stays, the intent stays CLEARED', async () => {
    now = T0;
    const { userId } = await dueUser();
    await due(userId);
    const intent = await intentOf(userId);
    await clear(intent?.id ?? '');
    // force an impossible request state past the guard (test-only), as a corrupted row would be
    await sql(
      'ALTER TABLE identity.deletion_requests DISABLE TRIGGER deletion_requests_guard_update',
    );
    try {
      await sql(
        "UPDATE identity.deletion_requests SET state = 'CANCELLED', due_at = NULL, cancelled_at = now() WHERE user_id = $1",
        [userId],
      );
    } finally {
      await sql(
        'ALTER TABLE identity.deletion_requests ENABLE TRIGGER deletion_requests_guard_update',
      );
    }
    now = new Date(T0.getTime() + 500 * HOUR);
    await expect(
      unit(() => eraseOne(runtime(), db(), hardActor(), intent?.id ?? '')),
    ).rejects.toThrow(TypeError);
    expect(await erased(userId)).toBe(false);
    expect(await intentOf(userId)).toMatchObject({ state: 'CLEARED' });
    // the pass retains it (and logs the code) instead of failing the batch
    expect((await pass(now)).retained).toBeGreaterThanOrEqual(1); // earlier tests leave their own
    expect(await erased(userId)).toBe(false);
    expect(await intentOf(userId)).toMatchObject({ state: 'CLEARED' });
  });

  test('the pass refuses an actor other than customer-identity.hard-delete, and the database guard refuses a forbidden intent move or a delete', async () => {
    await expect(
      unit(() =>
        worker().runErasureHardDeletePass({
          actor: {
            type: 'system',
            id: systemActorId('customer-identity.deletion-due', SYSTEM_ACTORS),
          },
          batchSize: 5,
        }),
      ),
    ).rejects.toThrow(TypeError);
    const { userId } = await dueUser();
    await due(userId);
    const intent = await intentOf(userId);
    const attempt = (text: string) =>
      db()
        .transaction((tx) => tx.query(text, [intent?.id ?? '']))
        .then(
          () => 'accepted',
          () => 'refused',
        );
    expect(
      await attempt(
        "UPDATE identity.deletion_intents SET state = 'DELETED', deleted_at = now() WHERE id = $1",
      ),
    ).toBe('refused');
    expect(await attempt('DELETE FROM identity.deletion_intents WHERE id = $1')).toBe('refused');
    // VETOED to CLEARED is not a move (a veto is only left by a re-open)
    await decision('vetoed', intent?.id ?? '', 1);
    expect(
      await attempt(
        "UPDATE identity.deletion_intents SET state = 'CLEARED', window_ends_at = now(), decided_at = now() WHERE id = $1",
      ),
    ).toBe('refused');
    expect(
      await attempt('UPDATE identity.deletion_intents SET window_ends_at = now() WHERE id = $1'),
    ).toBe('refused');
  });
});
