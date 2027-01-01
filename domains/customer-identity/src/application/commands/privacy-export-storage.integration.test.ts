import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

import { NEVER_CANCELLED } from '@fixora/platform-adapters';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Database } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
  recordTransactionWrites,
} from '@fixora/platform-database/testing';
import { SYSTEM_ACTORS, systemActorId } from '@fixora/platform-events';
import {
  NOOP_TELEMETRY,
  createLogger,
  createMemorySink,
  runWithContext,
} from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { type PrivacyExportStorage, createPrivacyExportStorage } from '@fixora/platform-storage';
import { createMemoryObjectBytesStore } from '@fixora/platform-storage/testing';
import { createDeferred } from '@fixora/test-utils';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { IDENTITY } from './application.test-support.js';
import {
  EVENT_CONTRACTS,
  type Harness,
  createHarness,
  userAt,
  valueOf,
} from './application-integration.test-support.js';
import { createCommandRuntime } from './command-support.js';
import { eraseUserPersonalData } from './erase-user.js';
import { IDENTITY_STORE, type IdentityStore } from './store.js';
import { createCustomerIdentityWorker } from '../../contracts/application.js';
import { connectTestDatabase } from '../../infrastructure/repositories/identity.test-support.js';

/**
 * G-PROD-004-1 against a real PostgreSQL: the privacy export's file store is only called with no
 * transaction open, two runs and a stop between any two calls give one READY export, and an erasure at
 * any point leaves no file and no READY. The section writers of the other domains are proved in the
 * worker suite.
 */

const HOUR = 3_600_000;
const T0 = new Date('2027-02-01T12:00:00.000Z');
const CONTEXT = { correlationId: randomUUID(), cancellation: NEVER_CANCELLED };
const SECTIONS = [
  'home-intelligence',
  'diagnosis-ai',
  'engagement',
  'marketplace-fulfillment',
  'service-execution',
];
const FILES = ['bundle.zip', 'customer-identity.json', ...SECTIONS.map((s) => `${s}.json`)];
const READY_EVENT = 'fixora.customer_identity.privacy_export_ready';
/** The calls of one complete build: write, a check and a read per section, Identity's own read, the bundle, its size. */
const CALLS = 4 + 2 * SECTIONS.length;

type Call = 'write' | 'read' | 'exists' | 'size' | 'remove' | 'names';

describe('G-PROD-004-1 the export holds no connection while the file store works', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  let harness: Harness | undefined;
  let now = T0;
  let open = 0;
  const storage = createPrivacyExportStorage(createMemoryObjectBytesStore());
  const h = (): Harness => {
    if (harness === undefined) throw new Error('harness not initialised');
    return harness;
  };
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  /** The worker's database, counting the transactions it has open. */
  const counted: Pick<Database, 'transaction'> = {
    async transaction(work) {
      open += 1;
      try {
        return await db().transaction(work);
      } finally {
        open -= 1;
      }
    },
  };
  /** The store with `before` and `after` run around every call. */
  const watched = (
    before: (call: Call, name: string, cancellation: AbortSignal) => unknown,
    after: (call: Call, name: string) => unknown = () => undefined,
  ): PrivacyExportStorage => {
    const around = async <T>(
      call: Call,
      name: string,
      cancellation: unknown,
      work: () => Promise<T>,
    ): Promise<T> => {
      await before(call, name, cancellation as AbortSignal);
      const result = await work();
      await after(call, name);
      return result;
    };
    return {
      ...storage,
      write: (id, name, object, context) =>
        around('write', name, context.cancellation, () => storage.write(id, name, object, context)),
      read: (id, name, context) =>
        around('read', name, context.cancellation, () => storage.read(id, name, context)),
      exists: (id, name, context) =>
        around('exists', name, context.cancellation, () => storage.exists(id, name, context)),
      size: (id, name, context) =>
        around('size', name, context.cancellation, () => storage.size(id, name, context)),
      remove: (id, name, context) =>
        around('remove', name, context.cancellation, () => storage.remove(id, name, context)),
      names: (id, context) =>
        around('names', '', context.cancellation, () => storage.names(id, context)),
    };
  };
  const silence = (cancellation: AbortSignal) =>
    new Promise<never>((_, reject) => {
      const end = () => {
        reject(new Error('fixture: the store never answered'));
      };
      if (cancellation.aborted) end();
      else cancellation.addEventListener('abort', end);
    });
  const runtimeOptions = (over: { storage?: PrivacyExportStorage; storageTimeoutMs?: number }) => ({
    storage: over.storage ?? storage,
    storageTimeoutMs: over.storageTimeoutMs ?? 5_000,
    downloadLinkSeconds: 300,
    failAfterMs: 24 * HOUR,
    readyWindowMs: 7 * 24 * HOUR,
  });
  const worker = (over: { storage?: PrivacyExportStorage; storageTimeoutMs?: number } = {}) =>
    createCustomerIdentityWorker({
      database: counted as Database,
      logger: createLogger({ identity: IDENTITY, sink: createMemorySink() }),
      telemetry: NOOP_TELEMETRY,
      outbox: createOutbox({ contracts: EVENT_CONTRACTS }),
      accountDeletion: { intervalMs: HOUR, runBoundMs: 60_000 },
      clock: () => now,
      privacyExport: runtimeOptions(over),
      privacyExportJob: { intervalMs: HOUR, runBoundMs: 60_000 },
    });
  const unit = <T>(work: () => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID() }, work);
  const runJob = (
    over: {
      storage?: PrivacyExportStorage;
      storageTimeoutMs?: number;
      signal?: AbortSignal;
      runBoundMs?: number;
    } = {},
  ) => {
    const job = worker(over).privacyExportPreparationJob;
    if (job === undefined) throw new Error('no job');
    return unit(() =>
      job.run({
        signal: over.signal ?? new AbortController().signal,
        correlationId: randomUUID(),
        runBoundMs: over.runBoundMs ?? 60_000,
        boundReached: () => false,
      }),
    );
  };
  const cleanup = (
    over: { storage?: PrivacyExportStorage; storageTimeoutMs?: number; batchSize?: number } = {},
  ) =>
    unit(() =>
      worker(over).runExportObjectCleanupPass({
        actor: {
          type: 'system',
          id: systemActorId('customer-identity.export-cleanup', SYSTEM_ACTORS),
        },
        batchSize: over.batchSize ?? 200,
      }),
    );
  const erase = (userId: string, store: IdentityStore = IDENTITY_STORE) =>
    unit(() =>
      db().transaction((tx) =>
        eraseUserPersonalData(
          createCommandRuntime({
            store,
            logger: createLogger({ identity: IDENTITY, sink: createMemorySink() }),
            telemetry: NOOP_TELEMETRY,
            outbox: createOutbox({ contracts: EVENT_CONTRACTS }),
            clock: () => now,
          }),
          tx,
          {
            actor: {
              type: 'system',
              id: systemActorId('customer-identity.hard-delete', SYSTEM_ACTORS),
            },
            userId,
          },
        ),
      ),
    );
  const row = async (id: string) => {
    const result = await db().transaction((tx) =>
      tx.query<{ state: string; bundle_bytes: string | null; objects_deleted_at: Date | null }>(
        'SELECT state, bundle_bytes, objects_deleted_at FROM identity.export_requests WHERE id = $1',
        [id],
      ),
    );
    const found = result.rows[0];
    if (found === undefined) throw new Error('no request');
    return found;
  };
  /** Fails at once when any transaction holds the request's row. */
  const nobodyHolds = (id: string) =>
    db().transaction((tx) =>
      tx.query('SELECT 1 FROM identity.export_requests WHERE id = $1 FOR UPDATE NOWAIT', [id]),
    );
  const filesOf = async (id: string): Promise<string[]> => {
    const found: string[] = [];
    for (const name of FILES) if (await storage.exists(id, name, CONTEXT)) found.push(name);
    return found;
  };
  /** What the export's two system actors recorded about one request. */
  const actions = async (id: string): Promise<string[]> => {
    const found: string[] = [];
    for (const key of ['privacy-export-assembly', 'export-cleanup']) {
      const actorId = systemActorId(`customer-identity.${key}`, SYSTEM_ACTORS);
      const rows = await readAuditEvents(db(), { actorId });
      found.push(...rows.filter((row) => row.resource_id === id).map((row) => row.action));
    }
    return found;
  };
  const readyEvents = async (id: string): Promise<number> =>
    (await readOutboxEvents(db(), { aggregateId: id })).filter((e) => e.event_type === READY_EVENT)
      .length;
  /** A CLOSED account (which an erasure may erase) with an open request and the three other sections. */
  const requested = async (sections: readonly string[] = SECTIONS) => {
    const user = await userAt(h(), 'CLOSED');
    const actor = { type: 'user' as const, userId: user.userId };
    const id = valueOf(await h().run((tx) => h().app.commands.requestDataExport(tx, { actor })))
      .data.export_id;
    for (const section of sections) {
      const bytes = new TextEncoder().encode(JSON.stringify({ section }));
      await storage.write(
        id,
        `${section}.json`,
        { bytes, contentType: 'application/json' },
        CONTEXT,
      );
    }
    return { id, userId: user.userId };
  };
  const expectReadyOnce = async (id: string) => {
    const ready = await row(id);
    expect(ready.state).toBe('READY');
    expect(Number(ready.bundle_bytes)).toBe(await storage.size(id, 'bundle.zip', CONTEXT));
    expect((await actions(id)).filter((a) => a === 'identity.export.ready')).toHaveLength(1);
    expect(await readyEvents(id)).toBe(1);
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
    harness = createHarness(recordTransactionWrites(database), {
      privacyExport: runtimeOptions({}),
      clock: () => now,
    });
  });
  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('every call of a build and of the cleanup finds no transaction open', async () => {
    now = T0;
    const calls: string[] = [];
    const store = watched((call, name) => {
      calls.push(`${call} ${name}`);
      expect(open, `${call} ${name}`).toBe(0);
    });
    const { id, userId } = await requested();
    expect(await runJob({ storage: store })).toMatchObject({
      outcome: 'succeeded',
      summary: { ready: 1, errors: 0 },
    });
    expect(calls).toHaveLength(CALLS);
    await expectReadyOnce(id);
    await erase(userId);
    calls.length = 0;
    expect(await cleanup({ storage: store })).toEqual({ examined: 1, deleted: 1, retained: 0 });
    expect(calls).toEqual([...FILES.map((name) => `remove ${name}`), 'names ']);
    expect(await filesOf(id)).toEqual([]);
  });

  test.each(['write', 'exists', 'read', 'size'] as const)(
    'a store that never answers a %s holds neither a connection nor the request, and the next run finishes it',
    async (silent) => {
      now = T0;
      const { id } = await requested();
      let checked = 0;
      const store = watched(async (call, _name, cancellation) => {
        if (call !== silent) return;
        const waiting = silence(cancellation);
        waiting.catch(() => undefined);
        expect(open).toBe(0);
        await nobodyHolds(id);
        checked += 1;
        await waiting;
      });
      expect(await runJob({ storage: store, storageTimeoutMs: 300 })).toMatchObject({
        outcome: 'partial',
        summary: { errors: 1, ready: 0 },
      });
      expect(checked).toBe(1);
      expect((await row(id)).state).toBe('PREPARING');
      await runJob();
      await expectReadyOnce(id);
    },
  );

  test('a store that never answers a delete holds nothing in the cleanup; the row stays for the next pass', async () => {
    now = T0;
    const { id, userId } = await requested();
    await erase(userId);
    let checked = 0;
    const silent = watched(async (_call, _name, cancellation) => {
      const waiting = silence(cancellation);
      waiting.catch(() => undefined);
      expect(open).toBe(0);
      await nobodyHolds(id);
      checked += 1;
      await waiting;
    });
    const first = await cleanup({ storage: silent, storageTimeoutMs: 300 });
    expect(checked).toBeGreaterThanOrEqual(1);
    expect(first.deleted).toBe(0);
    expect((await row(id)).objects_deleted_at).toBeNull();
    await cleanup();
    expect((await row(id)).objects_deleted_at).not.toBeNull();
    expect(await filesOf(id)).toEqual([]);
    expect((await actions(id)).filter((a) => a === 'identity.export.objects_deleted')).toHaveLength(
      1,
    );
  });

  /**
   * After a rollback the program meets copies with a section it does not know; before one, or in a
   * mixed release, the same. The row may say "deleted" only when the store holds nothing.
   */
  test('the cleanup removes a file whose name this version does not know, and a store that cannot say what is left keeps the row open', async () => {
    now = T0;
    const { id, userId } = await requested();
    const neighbour = randomUUID();
    for (const copy of [id, neighbour]) {
      await storage.write(
        copy,
        'a-section-of-another-version.json',
        { bytes: new TextEncoder().encode('{}'), contentType: 'application/json' },
        CONTEXT,
      );
    }
    await erase(userId);
    const mute = watched((call) => {
      if (call === 'names') throw new Error('fixture: the store does not say');
    });
    await cleanup({ storage: mute });
    expect((await row(id)).objects_deleted_at).toBeNull();
    // removed only when the store agrees: a delete that did nothing is not taken for one that worked
    const forgetful: PrivacyExportStorage = { ...storage, remove: () => Promise.resolve() };
    await cleanup({ storage: forgetful });
    expect((await row(id)).objects_deleted_at).toBeNull();

    await cleanup();
    expect((await row(id)).objects_deleted_at).not.toBeNull();
    expect(await storage.names(id, CONTEXT)).toEqual([]);
    // and only the files of this copy
    expect(await storage.names(neighbour, CONTEXT)).toContain('a-section-of-another-version.json');
  });

  test('a store that cannot say what is left does not keep the clean-up at the same copies: every one gets its turn', async () => {
    now = T0;
    await cleanup(); // what other tests left behind
    const copies = [await requested(), await requested()];
    for (const { userId } of copies) await erase(userId);
    const mute = watched((call) => {
      if (call === 'names') throw new Error('fixture: the store does not say');
    });
    for (const { id } of copies) {
      expect(await cleanup({ storage: mute, batchSize: 1 })).toEqual({
        examined: 1,
        deleted: 0,
        retained: 1,
      });
      expect(await filesOf(id)).toEqual([]);
      expect((await row(id)).objects_deleted_at).toBeNull();
    }
    // the store answers again: both are finished, again one at a time
    for (const { id } of copies) {
      await cleanup({ batchSize: 1 });
      expect((await row(id)).objects_deleted_at).not.toBeNull();
    }
  });

  test('a copy already cleaned goes to the back when it is looked at again: a full round reaches every one', async () => {
    now = T0;
    for (const { userId } of [await requested(), await requested()]) await erase(userId);
    await cleanup(); // cleaned once; each is looked at again for a while, to catch a late file
    const due = (await cleanup()).examined;
    expect(due).toBeGreaterThanOrEqual(2);
    const visited = new Set<string>();
    const watching: PrivacyExportStorage = {
      ...storage,
      names: (exportId, context) => {
        visited.add(exportId);
        return storage.names(exportId, context);
      },
    };
    for (let pass = 0; pass < due; pass += 1) {
      expect(await cleanup({ storage: watching, batchSize: 1 })).toEqual({
        examined: 1,
        deleted: 1,
        retained: 0,
      });
    }
    expect(visited.size).toBe(due);
  });

  test('the end of the run cuts a silent call short: interrupted, not an error; an overdue request still fails', async () => {
    now = T0;
    const { id } = await requested();
    const silent = watched((_call, _name, cancellation) => silence(cancellation));
    expect(await runJob({ storage: silent, runBoundMs: 200 })).toMatchObject({
      outcome: 'interrupted',
      summary: { errors: 0, failed: 0 },
    });
    expect((await row(id)).state).toBe('PREPARING');
    now = new Date(T0.getTime() + 25 * HOUR);
    expect(await runJob({ storage: silent, runBoundMs: 200 })).toMatchObject({
      outcome: 'interrupted',
      summary: { failed: 1 },
    });
    expect((await row(id)).state).toBe('FAILED');
    now = T0;
  });

  // the slower run is held just before it stores its bundle, or just after
  test.each(['before', 'after'] as const)(
    'two runs together with different content (the first held %s its bundle is stored): one READY that describes the stored file',
    async (when) => {
      now = T0;
      const { id } = await requested();
      const reached = createDeferred<undefined>();
      const release = createDeferred<undefined>();
      const hold = async (call: Call, name: string) => {
        if (call !== 'write' || name !== 'bundle.zip') return;
        reached.resolve(undefined);
        await release.promise;
      };
      const slow = when === 'before' ? watched(hold) : watched(() => undefined, hold);
      // the first run read a longer section than the second does, so the two bundles differ in size
      const different: PrivacyExportStorage = {
        ...slow,
        read: async (exportId, name, context) => {
          const bytes = await storage.read(exportId, name, context);
          return bytes === undefined || name !== 'engagement.json'
            ? bytes
            : new Uint8Array([...bytes, ...new Uint8Array(500).fill(32)]);
        },
      };
      const first = runJob({ storage: different });
      await reached.promise;
      expect(await runJob()).toMatchObject({ summary: { ready: 1 } });
      await expectReadyOnce(id);
      const stored = await storage.size(id, 'bundle.zip', CONTEXT);
      release.resolve(undefined);
      expect(await first).toMatchObject({ outcome: 'succeeded', summary: { ready: 0, errors: 0 } });
      // the late run changed neither the file nor what READY says of it, and removed nothing
      expect(await storage.size(id, 'bundle.zip', CONTEXT)).toBe(stored);
      await expectReadyOnce(id);
      expect(await filesOf(id)).toEqual(FILES);
    },
  );

  test('a stop after any call leaves the request open, and the next run gives one READY', async () => {
    now = T0;
    for (let last = 1; last <= CALLS; last += 1) {
      const { id } = await requested();
      const controller = new AbortController();
      let calls = 0;
      const store = watched(
        () => {
          if (controller.signal.aborted) throw new Error('fixture: called after the stop');
          calls += 1;
        },
        () => {
          if (calls === last) {
            controller.abort();
            throw new Error('fixture: the process stops here');
          }
        },
      );
      expect(
        await runJob({ storage: store, signal: controller.signal }),
        String(last),
      ).toMatchObject({ outcome: 'interrupted', summary: { errors: 0, ready: 0 } });
      expect((await row(id)).state, String(last)).toBe('PREPARING');
      expect(await runJob(), String(last)).toMatchObject({ summary: { ready: 1, open: 1 } });
      await expectReadyOnce(id);
    }
  });

  test('an erasure at any call of the build leaves no file, no READY and no event', async () => {
    now = T0;
    for (let at = 1; at <= CALLS; at += 1) {
      const { id, userId } = await requested();
      let calls = 0;
      const store = watched(async (call) => {
        if (call === 'remove') return;
        calls += 1;
        if (calls === at) await erase(userId);
      });
      expect(await runJob({ storage: store }), String(at)).toMatchObject({
        summary: { ready: 0, errors: 0, failed: 1 },
      });
      expect((await row(id)).state, String(at)).toBe('FAILED');
      expect(await filesOf(id), String(at)).toEqual([]);
      expect(await readyEvents(id)).toBe(0);
    }
  });

  test('an erasure still open when the build ends: the last step waits for it, holds nothing meanwhile, and nothing becomes READY', async () => {
    now = T0;
    const { id, userId } = await requested();
    const stamped = createDeferred<undefined>();
    const commit = createDeferred<undefined>();
    let erasing: Promise<unknown> | undefined;
    // the real erasure, held after it stamped the person and before it closes their requests
    const held: IdentityStore = {
      ...IDENTITY_STORE,
      async forgetHttpRecordsOf(...args) {
        stamped.resolve(undefined);
        await commit.promise;
        return IDENTITY_STORE.forgetHttpRecordsOf(...args);
      },
    };
    const store = watched(async (call, name) => {
      if (call !== 'size' || name !== 'bundle.zip') return;
      erasing = erase(userId, held);
      await stamped.promise;
    });
    const running = runJob({ storage: store });
    const waits = async () => {
      const waiting = await db().transaction((tx) =>
        tx.query('SELECT 1 FROM pg_locks WHERE NOT granted'),
      );
      return waiting.rows.length > 0;
    };
    const run = { ended: false };
    void running.finally(() => {
      run.ended = true;
    });
    await stamped.promise;
    while (!run.ended && !(await waits())) await delay(20);
    try {
      expect(run.ended).toBe(false);
      await nobodyHolds(id); // the erasure needs this row next: it can go on, so no deadlock
    } finally {
      commit.resolve(undefined);
      await erasing;
    }
    expect(await running).toMatchObject({ summary: { ready: 0, errors: 0, failed: 1 } });
    expect((await row(id)).state).toBe('FAILED');
    expect(await readyEvents(id)).toBe(0);
    expect(await filesOf(id)).toEqual([]);
  });

  test('an erasure and the last step racing freely: no deadlock, and one of the two orders each time', async () => {
    now = T0;
    for (let round = 0; round < 20; round += 1) {
      const { id, userId } = await requested();
      let erasing: Promise<unknown> | undefined;
      const store = watched(
        () => undefined,
        async (call, name) => {
          if (call !== 'size' || name !== 'bundle.zip') return;
          erasing = erase(userId);
          await delay(round % 5);
        },
      );
      const ran = await runJob({ storage: store });
      expect(ran, String(round)).toMatchObject({ outcome: 'succeeded', summary: { errors: 0 } });
      await erasing;
      const { state } = await row(id);
      expect(['READY', 'FAILED']).toContain(state);
      expect(await readyEvents(id), state).toBe(state === 'READY' ? 1 : 0);
      if (state === 'FAILED') expect(await filesOf(id)).toEqual([]);
    }
    await cleanup();
  });

  test('a run that ends after another made it READY, the person was erased and the files were removed leaves no file', async () => {
    now = T0;
    const { id, userId } = await requested();
    const reached = createDeferred<undefined>();
    const release = createDeferred<undefined>();
    const slow = watched(async (call, name) => {
      if (call !== 'write' || name !== 'bundle.zip') return;
      reached.resolve(undefined);
      await release.promise;
    });
    const late = runJob({ storage: slow });
    await reached.promise;
    expect(await runJob()).toMatchObject({ summary: { ready: 1 } });
    await erase(userId);
    await cleanup();
    expect(await filesOf(id)).toEqual([]);
    release.resolve(undefined); // the late run stores its bundle, then finds READY and an erased person
    await late;
    expect((await row(id)).state).toBe('READY');
    expect(await filesOf(id)).toEqual([]);
    expect(await readyEvents(id)).toBe(1);
  });

  test('when the files of a refused run cannot be removed, the cleanup pass removes them', async () => {
    now = T0;
    const { id, userId } = await requested();
    const store = watched(async (call, name) => {
      if (call === 'remove') throw new Error('fixture: the store is down');
      if (call === 'size' && name === 'bundle.zip') await erase(userId);
    });
    await runJob({ storage: store });
    expect((await row(id)).objects_deleted_at).toBeNull();
    expect(await filesOf(id)).toEqual(FILES);
    await cleanup();
    expect(await filesOf(id)).toEqual([]);
    expect((await row(id)).objects_deleted_at).not.toBeNull();
  });

  test('the section question: open, ready, closed; an erasure waits for a section being marked', async () => {
    now = T0;
    const ask = (id: string) => counted.transaction((tx) => worker().exportSectionState(tx, id));
    expect(await ask(randomUUID())).toBe('closed');
    const finished = await requested();
    expect(await ask(finished.id)).toBe('open');
    await runJob();
    expect(await ask(finished.id)).toBe('ready');
    await erase(finished.userId);
    expect(await ask(finished.id)).toBe('closed'); // READY, but its person is erased

    const marking = await requested([]);
    const asked = createDeferred<undefined>();
    const commit = createDeferred<undefined>();
    const section = db().transaction(async (tx) => {
      expect(await worker().exportSectionState(tx, marking.id)).toBe('open');
      asked.resolve(undefined);
      await commit.promise;
    });
    await asked.promise;
    let erased = false;
    const erasing = erase(marking.userId).then(() => {
      erased = true;
    });
    await delay(300);
    expect(erased).toBe(false);
    commit.resolve(undefined);
    await section;
    await erasing;
    expect(await ask(marking.id)).toBe('closed');
  });
});
