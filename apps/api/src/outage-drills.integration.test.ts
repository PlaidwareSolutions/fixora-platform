import { randomUUID } from 'node:crypto';
import net from 'node:net';

import { SecretValue } from '@fixora/platform-config';
import { type Database, type QueryParam, createDatabase } from '@fixora/platform-database';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { createQueueConnection } from '@fixora/platform-queues';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { startApi } from './bootstrap.js';
import type { ListeningAddress } from './http/server.js';
import { createPropertyCall, homeowner } from './test-support/home-api.js';
import {
  type CallResult,
  type IdentityApi,
  startIdentityApi,
  testDatabaseUrl,
} from './test-support/identity-api.js';
import { type OutageProxy, createOutageProxy } from './test-support/outage-proxy.js';
import { type WorkerProcess, createWorkerProcess } from './test-support/worker-process.js';

/**
 * FIX-PROD-004 Part 1: the PostgreSQL and Redis outage drills, rehearsed. The real API pipeline and
 * the real `fixora-worker` process reach the suite's PostgreSQL and Redis through two proxies; a
 * drill cuts one while work is in progress, looks at what people and programs see, brings it back
 * and checks every fact once. The runbooks are `docs/runbooks/postgresql-unavailable.md` and
 * `redis-unavailable.md`. A rehearsal, not the Staging drill: it publishes no time to detect or
 * recover (plan P-6).
 *
 * The work is one property per person: the API stores it with its audit row and its event in one
 * transaction, and the worker's `PROPERTY_CREATED` consumer then gives the household access.
 * Readiness is read from the API's own bootstrap (`startApi`), which composes the real database
 * check; the harness that serves the people composes none.
 *
 * Needs `pnpm build` first (the worker), `DATABASE_URL` and `REDIS_URL`; fails closed without them.
 */
const CONSUMER_JOB = 'event-consumer:customer-identity.property-created';
const QUEUE_KEYS = 'fixora:development:queue:*';
/** Generous on purpose: recovery is asserted, its speed is not. */
const RECOVERY_MS = 45_000;

function redisUrl(): string {
  const raw = process.env.REDIS_URL;
  if (raw === undefined || raw === '') {
    throw new Error('REDIS_URL must be set; the outage drills fail closed without it');
  }
  return raw;
}

async function until(
  description: string,
  check: () => Promise<boolean> | boolean,
  ms = 20_000,
): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${description}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as net.AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

describe('FIX-PROD-004 outage drills: the API and the real worker', () => {
  let api: IdentityApi | undefined;
  let worker: WorkerProcess | undefined;
  let postgres: OutageProxy | undefined;
  let redis: OutageProxy | undefined;
  /** Straight to PostgreSQL, past the proxy: what is stored, also during an outage. */
  let direct: Database | undefined;
  let healthPort = 0;
  /** The API's real bootstrap over the same proxy, for `/health`. */
  let bootstrapped: { readonly base: string; stop(): Promise<void> } | undefined;

  const must = <T>(value: T | undefined): T => {
    if (value === undefined) throw new Error('not initialised');
    return value;
  };
  const a = (): IdentityApi => must(api);
  const w = (): WorkerProcess => must(worker);
  const pg = (): OutageProxy => must(postgres);
  const rd = (): OutageProxy => must(redis);

  const rows = <T extends Record<string, unknown>>(
    sql: string,
    params: readonly QueryParam[] = [],
  ): Promise<readonly T[]> =>
    must(direct).transaction(async (tx) => (await tx.query<T>(sql, params)).rows);
  const count = async (sql: string, params: readonly QueryParam[] = []): Promise<number> =>
    Number((await rows<{ n: string }>(`SELECT count(*)::text AS n FROM ${sql}`, params))[0]?.n);

  /** Everything one property leaves behind: each number is 1 when the work was done exactly once. */
  const facts = async (propertyId: string) => ({
    property: await count('home.properties WHERE id = $1', [propertyId]),
    audit: await count(
      "platform.audit_events WHERE resource_type = 'property' AND resource_id = $1",
      [propertyId],
    ),
    event: await count('platform.outbox_events WHERE aggregate_id = $1', [propertyId]),
    access: await count('identity.property_access_grants WHERE property_id = $1', [propertyId]),
  });
  const ONCE = Object.freeze({ property: 1, audit: 1, event: 1, access: 1 });
  const accessGiven = async (propertyId: string): Promise<boolean> =>
    (await facts(propertyId)).access > 0;
  const stored = async () => ({
    properties: await count('home.properties'),
    audit: await count('platform.audit_events'),
    events: await count('platform.outbox_events'),
    requests: await count("platform.idempotency_records WHERE operation NOT LIKE 'event-%'"),
  });
  /**
   * The failures left open for a person. Not counted: `event-router`, the sign-up events the
   * harness writes as its own test system actor, which the real worker rightly refuses.
   */
  const openFailures = (): Promise<readonly Record<string, unknown>[]> =>
    rows(
      "SELECT job_type, last_error_code FROM platform.job_failures WHERE status = 'open' AND job_type <> 'event-router'",
    );

  /** The worker's readiness as the platform's health check reads it, by check name. */
  const workerReadiness = async (): Promise<Record<string, unknown>> => {
    const response = await fetch(`http://127.0.0.1:${String(healthPort)}/health/ready`);
    const body = (await response.json()) as { checks: { name: string; status: string }[] };
    return {
      http: response.status,
      ...Object.fromEntries(body.checks.map((check) => [check.name, check.status])),
    };
  };
  /** The words the runbooks tell people to look for in the worker's log. */
  const notReadyLine = (checks: string) =>
    w().waitFor(
      (line) => line.message === 'worker not ready' && line.checks === checks,
      `the log line "worker not ready" with checks ${checks}`,
    );
  const apiHealth = async (path: 'live' | 'ready'): Promise<number> =>
    (await fetch(`${must(bootstrapped).base}/health/${path}`)).status;

  /**
   * Holds back every write to `table` until `release`, so a cut lands on a statement in progress and
   * not near one. `waiting` resolves when a statement that names `table` is held.
   */
  async function holdWrites(table: string) {
    let release: () => void = () => undefined;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let held: () => void = () => undefined;
    const taken = new Promise<void>((resolve) => {
      held = resolve;
    });
    const done = must(direct).transaction(async (tx) => {
      await tx.query(`LOCK TABLE ${table} IN SHARE MODE`);
      held();
      await released;
    });
    await taken;
    const blocked = (): Promise<number> =>
      count(
        `pg_catalog.pg_stat_activity WHERE datname = current_database()
           AND wait_event_type = 'Lock' AND query ILIKE $1`,
        [`%insert into%${table}%`],
      );
    return {
      waiting: (sessions = 1) =>
        until(
          `${String(sessions)} write(s) to ${table} to be in progress`,
          async () => (await blocked()) >= sessions,
        ),
      async release() {
        release();
        await done;
        // a session whose client is gone finishes its statement first, then rolls back
        await until('the held statements to end', async () => (await blocked()) === 0);
      },
    };
  }

  const create = (owner: Awaited<ReturnType<typeof homeowner>>, key?: string) =>
    createPropertyCall(a(), owner.principal, owner.householdId, key === undefined ? {} : { key });
  const idOf = (result: CallResult): string => {
    expect([result.status, result.code]).toEqual([201, undefined]);
    return result.data.property_id as string;
  };

  async function startBootstrapped(databaseUrl: string) {
    const controller = new AbortController();
    let run: Promise<void> = Promise.resolve();
    const address = await new Promise<ListeningAddress>((resolve, reject) => {
      run = startApi({
        source: {
          APP_ENV: 'development',
          NODE_ENV: 'test',
          SERVICE_NAME: 'fixora-api',
          SERVICE_VERSION: 'drill',
          DATABASE_URL: databaseUrl,
          PORT: '0',
          API_BODY_LIMIT_BYTES: '65536',
          API_REQUEST_TIMEOUT_MS: '5000',
          API_HEALTH_CHECK_TIMEOUT_MS: '2000',
          API_CORS_ALLOWED_ORIGINS: 'none',
        },
        signal: controller.signal,
        sink: createMemorySink(),
        onListening: resolve,
      });
      run.catch(reject);
    });
    return {
      base: `http://127.0.0.1:${String(address.port)}`,
      async stop() {
        controller.abort();
        await run;
      },
    };
  }

  const queueKeys = async (clear: boolean): Promise<number> => {
    const connection = createQueueConnection({
      config: { REDIS_URL: new SecretValue(redisUrl()) },
      logger: createLogger({
        identity: {
          service_name: 'fixora-api',
          service_version: 'test',
          environment: 'development',
        },
        sink: createMemorySink(),
      }),
    });
    try {
      const keys = await connection.client.keys(QUEUE_KEYS);
      if (clear && keys.length > 0) await connection.client.del(...keys);
      return keys.length;
    } finally {
      await connection.close();
    }
  };

  beforeAll(async () => {
    await queueKeys(true);
    postgres = await createOutageProxy(testDatabaseUrl());
    redis = await createOutageProxy(redisUrl());
    api = await startIdentityApi({ databaseUrl: postgres.url });
    a().authorizer.useReal();
    direct = createDatabase({
      lockWaitMs: 'none',
      config: { DATABASE_URL: new SecretValue(testDatabaseUrl()) },
      logger: createLogger({
        identity: {
          service_name: 'fixora-api',
          service_version: 'test',
          environment: 'development',
        },
        sink: createMemorySink(),
      }),
    });
    bootstrapped = await startBootstrapped(postgres.url);
    healthPort = await freePort();
    worker = createWorkerProcess({
      databaseUrl: postgres.url,
      redisUrl: redis.url,
      env: { WORKER_HEALTH_PORT: String(healthPort), WORKER_HEALTH_CHECK_TIMEOUT_MS: '2000' },
    });
    await w().start();
  }, 120_000);

  beforeEach(async () => {
    // every drill starts from a healthy platform with nothing left to deliver
    await until('a ready worker', async () => (await workerReadiness()).http === 200, RECOVERY_MS);
    await until(
      'an empty outbox',
      async () => (await count('platform.outbox_events WHERE published_at IS NULL')) === 0,
      RECOVERY_MS,
    );
  }, 100_000);

  afterEach(async () => {
    await pg().restore();
    await rd().restore();
  });

  afterAll(async () => {
    try {
      // the one process of the start of the suite: no outage ended it, and it still stops cleanly
      expect(w().running).toBe(true);
      expect(await worker?.stop()).toBe(0);
    } finally {
      await worker?.stop();
      await bootstrapped?.stop();
      await api?.close();
      await direct?.close();
      await postgres?.close();
      await redis?.close();
      await queueKeys(true);
    }
  }, 120_000);

  test('PostgreSQL lost during a request: a plain 503, nothing half-stored, both programs stay up and say so, and the same request then succeeds once', async () => {
    const owner = await homeowner(a());
    await until(
      'the sign-up events to leave',
      async () => (await count('platform.outbox_events WHERE published_at IS NULL')) === 0,
    );
    const before = await stored();
    const key = randomUUID();

    // the property and its audit row are written, the event is being written: then the cut
    const hold = await holdWrites('platform.outbox_events');
    const pending = create(owner, key);
    await hold.waiting();
    await pg().cut();
    const failed = await pending;
    expect([failed.status, failed.code]).toEqual([503, 'DATABASE_UNAVAILABLE']);
    expect((failed.body.error as { retryable: boolean }).retryable).toBe(true);
    await hold.release();

    // detection, as the runbook reads it
    expect(await apiHealth('live')).toBe(200);
    expect(await apiHealth('ready')).toBe(503);
    expect(await workerReadiness()).toMatchObject({ http: 503, database: 'fail', redis: 'pass' });
    await notReadyLine('database:fail,redis:pass');
    // a request made while it is down
    const refused = await create(owner);
    expect([refused.status, refused.code]).toEqual([503, 'DATABASE_UNAVAILABLE']);
    // nothing of either request is stored
    expect(await stored()).toEqual(before);
    expect(w().running).toBe(true);

    await pg().restore();
    await until('the API to be ready', async () => (await apiHealth('ready')) === 200, RECOVERY_MS);
    // the person presses again: the same request, with the same key
    const propertyId = idOf(await create(owner, key));
    expect(idOf(await create(owner, key))).toBe(propertyId);
    await until('the access', () => accessGiven(propertyId), RECOVERY_MS);
    expect(await facts(propertyId)).toEqual(ONCE);
    expect((await stored()).properties).toBe(before.properties + 1);
  });

  test('PostgreSQL lost during worker jobs, for longer than their retries last: no job is lost, none is applied twice, no failure is left for a person', async () => {
    const owner = await homeowner(a());
    const lines = w().lines.length;
    const hold = await holdWrites('identity.property_access_grants');
    // three jobs for a worker that runs two at a time
    const ids = [idOf(await create(owner)), idOf(await create(owner)), idOf(await create(owner))];
    await hold.waiting(2);
    await pg().cut();
    await hold.release();

    // the worker used up its attempts, and could not even record that: PostgreSQL holds the record
    await w().waitFor(
      (line) =>
        w().lines.indexOf(line) >= lines &&
        line.message === 'event worker could not record an exhausted job',
      'the retries to run out during the outage',
      RECOVERY_MS,
    );
    expect(await workerReadiness()).toMatchObject({ http: 503, database: 'fail', redis: 'pass' });
    expect(w().running).toBe(true);
    for (const id of ids) expect((await facts(id)).access).toBe(0);

    await pg().restore();
    for (const id of ids) {
      await until('the access after the outage', () => accessGiven(id), RECOVERY_MS);
    }
    for (const id of ids) expect(await facts(id)).toEqual(ONCE);
    expect(await openFailures()).toEqual([]);
  }, 120_000);

  test('Redis lost: the API keeps working, the events wait in PostgreSQL without using up attempts, and are delivered once when it is back', async () => {
    const owner = await homeowner(a());
    await until(
      'the sign-up events to leave',
      async () => (await count('platform.outbox_events WHERE published_at IS NULL')) === 0,
    );
    await rd().cut();
    await until('the worker to notice', async () => (await workerReadiness()).redis === 'timeout');
    expect(await workerReadiness()).toMatchObject({
      http: 503,
      database: 'pass',
      redis: 'timeout',
    });

    await notReadyLine('database:pass,redis:timeout');

    const ids = [idOf(await create(owner)), idOf(await create(owner))];
    expect(await apiHealth('ready')).toBe(200);
    // several dispatch ticks (100 ms each) go by
    await w().waitFor(
      (line) =>
        line.message === 'outbox dispatch tick skipped: the queue connection is not available',
      'the dispatcher to skip its ticks',
    );
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    for (const id of ids) {
      expect(
        await rows(
          'SELECT published_at, attempt_count, parked_at FROM platform.outbox_events WHERE aggregate_id = $1',
          [id],
        ),
      ).toEqual([{ published_at: null, attempt_count: 0, parked_at: null }]);
      expect((await facts(id)).access).toBe(0);
    }
    expect(w().running).toBe(true);

    await rd().restore();
    for (const id of ids) {
      await until('the access after the outage', () => accessGiven(id), RECOVERY_MS);
      expect(await facts(id)).toEqual(ONCE);
    }
  }, 120_000);

  test('Redis lost and rebuilt empty: the jobs it held are sent again from PostgreSQL and applied once', async () => {
    const owner = await homeowner(a());
    const lines = w().lines.length;
    const hold = await holdWrites('identity.property_access_grants');
    const ids: string[] = [];
    for (let i = 0; i < 5; i += 1) ids.push(idOf(await create(owner)));
    // two jobs are running; the other three wait in Redis and nowhere else
    await hold.waiting(2);
    await until(
      'every event to be handed to Redis',
      async () => (await count('platform.outbox_events WHERE published_at IS NULL')) === 0,
    );
    await rd().cut();
    // the worker has really lost Redis, not only its jobs
    await until('the worker to notice', async () => (await workerReadiness()).redis === 'timeout');
    expect(await queueKeys(true)).toBeGreaterThan(0);
    expect(await queueKeys(false)).toBe(0);
    await hold.release();
    await rd().restore();

    // the redispatch sweep runs every minute
    for (const id of ids) {
      await until('the access after the rebuild', () => accessGiven(id), 100_000);
    }
    for (const id of ids) expect(await facts(id)).toEqual(ONCE);
    const resent = w()
      .lines.slice(lines)
      .filter(
        (line) =>
          line.message === 'event redispatched' &&
          `event-consumer:${String(line.consumer)}` === CONSUMER_JOB,
      );
    expect(resent.length).toBeGreaterThanOrEqual(3);
    expect(await openFailures()).toEqual([]);
  }, 180_000);
});
