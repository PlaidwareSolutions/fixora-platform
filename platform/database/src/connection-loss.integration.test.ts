import net from 'node:net';

import { SecretValue } from '@fixora/platform-config';
import { type AppError, isAppError } from '@fixora/platform-errors';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { Pool, type PoolClient } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

import { databaseSection } from './config.js';
import { type Database, createDatabase } from './database.js';
import { isDriverQueryError } from './driver.js';
import { type ConnectionUse, createPgDriver } from './pg-driver.js';
import { SCHEMA_NAMES } from './schemas.js';
import { PROBE_TABLES, type TestAdmin, createTestAdmin } from './test-support/pg-test-admin.js';
import type { Transaction } from './transaction/transaction.js';

/**
 * A real connection to a real PostgreSQL is cut while a transaction holds it. The `pg` pool listens
 * for errors only on its idle clients, so before this suite existed a cut of a held one was an
 * unhandled `error` event and ended the process (every API request and worker job with it).
 *
 * The cut is made by a TCP proxy of this suite, at an exact point of the protocol, or by
 * PostgreSQL itself (`pg_terminate_backend`, what a restart does). Every test also asserts that no
 * exception reached the process. Fails closed without `DATABASE_URL`, like its sibling suites.
 */
const UNSET =
  'DATABASE_URL must name the dedicated integration-test database (postgres://...); the integration suite fails closed without it';
const identity = {
  service_name: 'fixora-api',
  service_version: 'test',
  environment: 'development',
} as const;
const STATE = `"${PROBE_TABLES.state.schema}"."${PROBE_TABLES.state.name}"`;
const LOST_IN_USE = 'database connection lost while in use';
const LOST_IDLE = 'database idle connection failed';

function testDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL;
  if (raw === undefined || raw === '') throw new Error(UNSET);
  const outcome = databaseSection.fields.DATABASE_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`DATABASE_URL ${outcome.reason}; ${UNSET}`);
  return outcome.value;
}

async function appRejection(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    if (isAppError(error)) return error;
    throw new Error(`expected an AppError, got ${String(error)}`, { cause: error });
  }
  throw new Error('expected a rejection');
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** How long a close may take: a pool waits for ever for a connection that was never given back. */
const CLOSE_BOUND_MS = 5_000;

/** Fails with a clear message, instead of hanging, when a lost connection was never given back. */
async function closeInTime(what: string, close: () => Promise<void>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(
        new Error(
          `${what} did not close within ${String(CLOSE_BOUND_MS)} ms: a connection was never given back to the pool`,
        ),
      );
    }, CLOSE_BOUND_MS);
  });
  try {
    await Promise.race([close(), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** What the proxy does with one message from the client. */
type Verdict = 'forward' | 'cut' | 'forward-then-cut-the-reply';

interface CuttingProxy {
  readonly url: string;
  /** Decides per client message; `forward` for everything by default. */
  onClient: (text: string) => Verdict;
  /** Live connections through the proxy. */
  readonly open: number;
  cutAll(): void;
  close(): Promise<void>;
}

async function createCuttingProxy(target: string): Promise<CuttingProxy> {
  const upstreamUrl = new URL(target);
  const pairs = new Set<() => void>();
  const server = net.createServer((client) => {
    const upstream = net.connect(Number(upstreamUrl.port || 5432), upstreamUrl.hostname);
    let dropReply = false;
    const cut = (): void => {
      client.destroy();
      upstream.destroy();
      pairs.delete(cut);
    };
    pairs.add(cut);
    for (const socket of [client, upstream]) {
      socket.on('error', () => undefined);
      socket.on('close', cut);
    }
    client.on('data', (chunk) => {
      const verdict = proxy.onClient(chunk.toString('latin1'));
      if (verdict === 'cut') {
        cut();
        return;
      }
      if (verdict === 'forward-then-cut-the-reply') dropReply = true;
      upstream.write(chunk);
    });
    upstream.on('data', (chunk) => {
      if (dropReply) cut();
      else client.write(chunk);
    });
  });
  const proxy: CuttingProxy = {
    url: '',
    onClient: () => 'forward',
    get open() {
      return pairs.size;
    },
    cutAll() {
      for (const cut of [...pairs]) cut();
    },
    close() {
      proxy.cutAll();
      return new Promise((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    },
  };
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = new URL(target);
  url.hostname = '127.0.0.1';
  url.port = String((server.address() as net.AddressInfo).port);
  return Object.assign(proxy, { url: url.toString() });
}

describe('PostgreSQL drops a connection that is in use', () => {
  const uncaught: unknown[] = [];
  const onUncaught = (error: unknown): void => {
    uncaught.push(error);
  };
  let sink = createMemorySink();
  let url = '';
  let admin: TestAdmin | undefined;
  let direct: Database | undefined;
  let proxy: CuttingProxy | undefined;
  let database: Database | undefined;

  const must = <T>(value: T | undefined): T => {
    if (value === undefined) throw new Error('not initialised');
    return value;
  };
  const db = (): Database => must(database);
  const via = (): CuttingProxy => must(proxy);
  const lines = (message: string) => sink.records.filter((r) => r.message === message);
  const insert = (tx: Transaction, id: string) =>
    tx.query(`INSERT INTO ${STATE} (id, state) VALUES ($1, 'CREATED')`, [id]);
  const stored = async (): Promise<unknown[]> =>
    (await must(admin).probeRows('state')).map((row) => row.id);
  const pidOf = async (tx: Transaction): Promise<number> =>
    (await tx.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid ?? 0;
  /** PostgreSQL ends the session itself; then the client is left time to hear of it. */
  const terminate = async (pid: number): Promise<void> => {
    await must(direct).transaction((tx) => tx.query('SELECT pg_terminate_backend($1)', [pid]));
    await pause(150);
  };
  /** The network goes: PostgreSQL may run the statement to its end, holding its locks, before it notices. */
  const cut = async (): Promise<void> => {
    via().cutAll();
    await pause(150);
  };

  beforeAll(async () => {
    url = testDatabaseUrl();
    admin = createTestAdmin(url);
    await admin.dropProbeTables();
    await admin.dropOwnedLedger();
    await admin.dropOwned([...(await admin.approvedSchemaState()).keys()]);
    direct = createDatabase({
      config: { DATABASE_URL: new SecretValue(url) },
      logger: createLogger({ identity, sink: createMemorySink() }),
    });
    await direct.provisionSchemas();
    await admin.markOwned([...SCHEMA_NAMES]);
    await admin.createProbeTables();
    process.on('uncaughtException', onUncaught);
  });

  beforeEach(async () => {
    uncaught.length = 0;
    sink = createMemorySink();
    proxy = await createCuttingProxy(url);
    // two connections and a bounded wait: a leaked one is a failure here, never a hang
    database = createDatabase({
      config: { DATABASE_URL: new SecretValue(proxy.url) },
      logger: createLogger({ identity, sink, level: 'debug' }),
      pool: { max: 2, acquireTimeoutMs: 2_000 },
    });
  });

  afterEach(async () => {
    try {
      // where the process would have ended
      expect(uncaught).toEqual([]);
      // the log names the loss and nothing of the database, the driver or the statement
      const text = JSON.stringify(sink.records);
      for (const needle of [
        'terminating connection',
        'Connection terminated',
        'INSERT INTO',
        'pg_sleep',
        'lost-',
        new URL(url).pathname.slice(1),
      ]) {
        expect(text).not.toContain(needle);
      }
    } finally {
      vi.restoreAllMocks();
      try {
        await closeInTime('the database', () => db().close());
      } finally {
        await proxy?.close();
      }
    }
  });

  afterAll(async () => {
    process.off('uncaughtException', onUncaught);
    await admin?.dropProbeTables();
    await admin?.dropOwned([...SCHEMA_NAMES]);
    await direct?.close();
    await admin?.end();
  });

  test.each([
    ['PostgreSQL ends the session', terminate],
    ['the network is cut', cut],
  ] as const)(
    'between two statements, %s: the next statement is DATABASE_UNAVAILABLE, nothing is stored, one log line',
    async (_name, lose) => {
      const failure = await appRejection(
        db().transaction(async (tx) => {
          await insert(tx, 'lost-between');
          await lose(await pidOf(tx));
          await insert(tx, 'lost-between-2');
        }),
      );
      expect(failure.code).toBe('DATABASE_UNAVAILABLE');
      expect(failure.retryable).toBe(true);
      expect(await stored()).toEqual([]);
      expect(lines(LOST_IN_USE)).toHaveLength(1);
      expect(lines(LOST_IDLE)).toHaveLength(0);
    },
  );

  test.each([
    ['PostgreSQL ends the session', terminate],
    ['the network is cut', cut],
  ] as const)(
    'during a statement, %s: that statement is DATABASE_UNAVAILABLE, nothing is stored, one log line',
    async (_name, lose) => {
      const failure = await appRejection(
        db().transaction(async (tx) => {
          await insert(tx, 'lost-during');
          const pid = await pidOf(tx);
          await Promise.all([tx.query('SELECT pg_sleep(2)'), pause(100).then(() => lose(pid))]);
        }),
      );
      expect(failure.code).toBe('DATABASE_UNAVAILABLE');
      expect(await stored()).toEqual([]);
      await pause(100);
      expect(lines(LOST_IN_USE)).toHaveLength(1);
      expect(lines(LOST_IDLE)).toHaveLength(0);
    },
  );

  test.each([
    // the same answer for both: from here the two cannot be told apart
    ['before PostgreSQL received it', 'cut', []],
    ['after PostgreSQL applied it', 'forward-then-cut-the-reply', ['lost-commit']],
  ] as const)(
    'during COMMIT, %s: the outcome is DATABASE_COMMIT_UNKNOWN, never success, and nothing is sent again',
    async (_name, verdict, expected) => {
      let commits = 0;
      let calls = 0;
      via().onClient = (text) => {
        if (!text.includes('COMMIT')) return 'forward';
        commits += 1;
        return verdict;
      };
      const failure = await appRejection(
        db().transaction(async (tx) => {
          calls += 1;
          await insert(tx, 'lost-commit');
          return 'looks committed';
        }),
      );
      expect(failure.code).toBe('DATABASE_COMMIT_UNKNOWN');
      await pause(200);
      expect(await stored()).toEqual(expected);
      expect({ commits, calls }).toEqual({ commits: 1, calls: 1 });
      expect(lines('database transaction committed')).toHaveLength(0);
      await must(direct).transaction((tx) => tx.query(`DELETE FROM ${STATE}`));
    },
  );

  test('while a connection is being opened: DATABASE_UNAVAILABLE, the callback never runs, the next one works', async () => {
    let calls = 0;
    via().onClient = () => 'cut';
    const failure = await appRejection(
      db().transaction(() => {
        calls += 1;
        return Promise.resolve();
      }),
    );
    expect(failure.code).toBe('DATABASE_UNAVAILABLE');
    expect(calls).toBe(0);
    via().onClient = () => 'forward';
    await db().ping();
  });

  test('handed out but not used yet: the first statement fails as a connection failure', async () => {
    const losses: ConnectionUse[] = [];
    const driver = createPgDriver(via().url, (_error, use) => {
      losses.push(use);
    });
    try {
      const connection = await driver.connect();
      await cut();
      const error: unknown = await connection.query('SELECT 1').catch((e: unknown) => e);
      expect(isDriverQueryError(error) && error.kind).toBe('connection');
      connection.release(true);
      expect(losses).toEqual(['in-use']);
    } finally {
      await closeInTime('the driver', () => driver.end());
    }
  });

  test('a caller waiting for a connection gets a healthy one when the holders lose theirs', async () => {
    let held = 0;
    let bothHeld: () => void = () => undefined;
    const ready = new Promise<void>((resolve) => {
      bothHeld = resolve;
    });
    const holder = () =>
      appRejection(
        db().transaction(async (tx) => {
          await tx.query('SELECT 1');
          held += 1;
          if (held === 2) bothHeld();
          await tx.query('SELECT pg_sleep(2)');
        }),
      );
    const holders = [holder(), holder()];
    await ready;
    const waiting = db().transaction(async (tx) => (await tx.query('SELECT 1')).rowCount);
    await cut();
    for (const failure of await Promise.all(holders)) {
      expect(failure.code).toBe('DATABASE_UNAVAILABLE');
    }
    expect(await waiting).toBe(1);
  });

  test('an idle connection that is lost is still reported once, as idle', async () => {
    await db().ping();
    await cut();
    expect(lines(LOST_IDLE)).toHaveLength(1);
    expect(lines(LOST_IN_USE)).toHaveLength(0);
    await db().ping();
  });

  test('a lost connection leaves the pool: it is never handed out again and none leaks', async () => {
    const lost: number[] = [];
    // three times the pool's size: a leaked slot would leave nothing to check out
    for (let i = 0; i < 6; i += 1) {
      await appRejection(
        db().transaction(async (tx) => {
          lost.push(await pidOf(tx));
          await cut();
          await tx.query('SELECT 1');
        }),
      );
    }
    expect(new Set(lost).size).toBe(6);
    expect(via().open).toBe(0);
    const healthy = await Promise.all(
      [0, 1].map(() =>
        db().transaction(async (tx) => {
          const pid = await pidOf(tx);
          await tx.query('SELECT pg_sleep(0.2)');
          return pid;
        }),
      ),
    );
    expect(new Set(healthy).size).toBe(2);
    expect(healthy.some((pid) => lost.includes(pid))).toBe(false);
    expect(via().open).toBe(2);
  });

  test('a reused connection gathers no listener', async () => {
    const clients = new Set<PoolClient>();
    // eslint-disable-next-line @typescript-eslint/unbound-method -- called with its own pool below
    const connect = Pool.prototype.connect as (this: Pool) => Promise<PoolClient>;
    const counts: { held: number; idle: number }[] = [];
    let current: PoolClient | undefined;
    vi.spyOn(Pool.prototype, 'connect').mockImplementation(async function (this: Pool) {
      current = await connect.call(this);
      clients.add(current);
      return current;
    } as never);
    for (let i = 0; i < 25; i += 1) {
      let held = 0;
      await db().transaction(async (tx) => {
        await tx.query('SELECT 1');
        held = must(current).listenerCount('error');
      });
      counts.push({ held, idle: must(current).listenerCount('error') });
    }
    expect(clients.size).toBe(1);
    expect(counts[0]?.held).toBeGreaterThan(0);
    expect(new Set(counts.map((c) => JSON.stringify(c))).size).toBe(1);
  });
});
