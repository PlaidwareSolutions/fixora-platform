import { randomUUID } from 'node:crypto';

import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Database, Transaction } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import {
  NOOP_TELEMETRY,
  createLogger,
  createMemorySink,
  runWithContext,
} from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';

import {
  type HomeIntelligenceApplication,
  createHomeIntelligenceApplication,
} from '../../contracts/application.js';
import {
  ZIP_LOCK_BUCKETS,
  geographyRepository,
} from '../../infrastructure/repositories/geography-repository.js';
import { connectTestDatabase, newId } from '../../infrastructure/repositories/home.test-support.js';

/**
 * Review finding 2 of the 2026-11-26 amendment (plan `home-market-after-coverage-change-plan.md`
 * M2): a home created, or moved, into a ZIP while a coverage change adding that ZIP is still
 * uncommitted ends with the region's market once both commit, whichever side takes the ZIP lock
 * first. Two real transactions on two connections; each pauses before its commit, and the other
 * side is started only once the first holds its lock. Without the ZIP locks the property command
 * resolves from a snapshot without the new coverage and the coverage re-resolution cannot see the
 * uncommitted home, so the home is left without a market.
 */

const MARKET = 'acd061c7-60c3-4619-b6e2-c138cbb34abe';
const REGION = 'd5dbcb85-f2c8-48f4-a1b0-90deb6f2d8fd';
const address = (postalCode: string) => ({
  line1: '742 Fixture Lane',
  city: 'Fixture',
  region_code: 'TX',
  postal_code: postalCode,
  country_code: 'US',
});

const root = findRepositoryRoot(process.cwd());
if (root === undefined) throw new Error('the repository root was not found');
const contracts = loadEventContracts({ repositoryRoot: root });

/** A transaction that runs `work`, then waits for `release()` before it commits. */
interface Paused<T> {
  readonly done: Promise<T>;
  /** Resolves once `work` finished inside the open transaction. */
  readonly ready: Promise<void>;
  release(): void;
  readonly finished: () => boolean;
}

describe('review finding 2: a property command and a coverage change of the same ZIP are ordered', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  let app: HomeIntelligenceApplication | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const adm = (): DatabaseTestAdmin => {
    if (admin === undefined) throw new Error('admin not initialised');
    return admin;
  };
  const commands = (): HomeIntelligenceApplication['commands'] => {
    if (app === undefined) throw new Error('application not initialised');
    return app.commands;
  };
  const adminActor = { type: 'user', userId: newId() } as const;
  const owner = { type: 'user', userId: newId() } as const;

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
    app = createHomeIntelligenceApplication({
      database,
      outbox: createOutbox({ contracts }),
      logger: createLogger({
        identity: {
          service_name: 'fixora-api',
          service_version: 'test',
          environment: 'development',
        },
        sink: createMemorySink(),
      }),
      telemetry: NOOP_TELEMETRY,
    });
  });

  // re-review N2: every paused transaction is released and settled after each test, so a failing
  // test fails fast and leaves no open transaction for the next one or for the teardown
  const releases: (() => void)[] = [];
  const pending: Promise<unknown>[] = [];
  afterEach(async () => {
    for (const release of releases.splice(0)) release();
    await Promise.allSettled(pending.splice(0));
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  function paused<T>(work: (tx: Transaction) => Promise<T>): Paused<T> {
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let ready!: () => void;
    const readied = new Promise<void>((resolve) => {
      ready = resolve;
    });
    let finished = false;
    const done = runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      db().transaction(async (tx) => {
        const result = await work(tx);
        ready();
        await released;
        return result;
      }),
    ).finally(() => {
      finished = true;
    });
    releases.push(release);
    pending.push(done);
    return { done, ready: readied, release, finished: () => finished };
  }

  /** Until the second side waits on a lock, or has run its work without waiting (no ZIP lock). */
  const blockedOrReady = async (second: Paused<unknown>): Promise<'blocked' | 'ready'> => {
    const state = { ready: false };
    void second.ready.then(() => {
      state.ready = true;
    });
    for (let attempt = 0; attempt < 200; attempt += 1) {
      if (state.ready) return 'ready';
      const [row] = await adm().rows<{ n: number }>(
        "SELECT count(*)::integer AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
      );
      if ((row?.n ?? 0) >= 1) return 'blocked';
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error('the second transaction neither waited nor ran');
  };

  const regionState = async (): Promise<{ version: number; postal_codes: string[] }> => {
    const [version] = await adm().rows<{ version: number }>(
      'SELECT version FROM home.service_regions WHERE id = $1',
      [REGION],
    );
    const codes = await adm().rows<{ postal_code: string }>(
      'SELECT postal_code FROM home.service_region_postal_codes WHERE service_region_id = $1 ORDER BY postal_code',
      [REGION],
    );
    return { version: version?.version ?? 0, postal_codes: codes.map((row) => row.postal_code) };
  };
  const addCoverage = async (zip: string) => {
    const region = await regionState();
    return (tx: Transaction) =>
      commands().updateServiceRegionCoverage(tx, {
        actor: adminActor,
        id: REGION,
        body: { expected_version: region.version, postal_codes: [...region.postal_codes, zip] },
      });
  };
  const marketOf = async (propertyId: string): Promise<string | null | undefined> =>
    (
      await adm().rows<{ market_id: string | null }>(
        'SELECT market_id FROM home.properties WHERE id = $1',
        [propertyId],
      )
    )[0]?.market_id;
  const create = (zip: string) => (tx: Transaction) =>
    commands().createProperty(tx, {
      actor: owner,
      body: { household_id: newId(), address: address(zip) },
    });

  test('the coverage change holds the ZIP first: the creation waits, then resolves the market itself', async () => {
    const zip = '55541';
    const coverage = paused(await addCoverage(zip));
    await coverage.ready;
    const creation = paused(create(zip));
    expect(await blockedOrReady(creation)).toBe('blocked');
    coverage.release();
    await coverage.done;
    await creation.ready;
    creation.release();
    const created = await creation.done;
    expect(created.data.geography).toMatchObject({ market_id: MARKET, service_region_id: REGION });
    expect(await marketOf(created.aggregateId)).toBe(MARKET);
  });

  test('the creation holds the ZIP first: the coverage change waits, then records the market of the committed home', async () => {
    const zip = '55542';
    const coverageWork = await addCoverage(zip);
    const creation = paused(create(zip));
    await creation.ready;
    const coverage = paused(coverageWork);
    expect(await blockedOrReady(coverage)).toBe('blocked');
    creation.release();
    const created = await creation.done;
    expect(created.data.geography).toMatchObject({ market_id: null });
    await coverage.ready;
    coverage.release();
    await coverage.done;
    expect(await marketOf(created.aggregateId)).toBe(MARKET);
    const records = (await readAuditEvents(db(), { actorId: adminActor.userId })).filter(
      (row) =>
        row.action === 'home.property.market.record' && row.resource_id === created.aggregateId,
    );
    expect(records).toHaveLength(1);
  });

  test('an address moved into the ZIP during the coverage change waits before it locks the property, then resolves the market', async () => {
    const zip = '55543';
    const created = await runWithContext(
      { correlation_id: randomUUID(), request_id: randomUUID() },
      () => db().transaction(create('55549')),
    );
    expect(await marketOf(created.aggregateId)).toBeNull();
    const coverage = paused(await addCoverage(zip));
    await coverage.ready;
    const move = paused((tx) =>
      commands().updatePropertyAddress(tx, {
        actor: owner,
        propertyId: created.aggregateId,
        body: { expected_version: 1, address: address(zip) },
      }),
    );
    expect(await blockedOrReady(move)).toBe('blocked');
    // the move waits on the ZIP, not on the property row: a list read of the home is not held up
    const [row] = await adm().rows<{ n: number }>(
      "SELECT count(*)::integer AS n FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid WHERE NOT l.granted AND l.locktype = 'advisory' AND a.datname = current_database()",
    );
    expect(row?.n).toBe(1);
    coverage.release();
    await coverage.done;
    await move.ready;
    move.release();
    const moved = await move.done;
    expect(moved.data.geography).toMatchObject({ market_id: MARKET, service_region_id: REGION });
    expect(await marketOf(created.aggregateId)).toBe(MARKET);
  });
  test('no deadlock when the moving home is itself a candidate: the move takes the ZIP lock before its row lock', async () => {
    // a stuck home (no market) whose committed ZIP is covered, moving into a ZIP being added
    const covered = '55544';
    const added = '55545';
    await runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, async () =>
      db().transaction(await addCoverage(covered)),
    );
    const created = await runWithContext(
      { correlation_id: randomUUID(), request_id: randomUUID() },
      () => db().transaction(create(covered)),
    );
    await adm().rows('UPDATE home.properties SET market_id = NULL WHERE id = $1', [
      created.aggregateId,
    ]);
    // the coverage side in the command's own order: the ZIP lock (inside replaceCoverage), then,
    // after the pause, the candidate row locks
    const region = await regionState();
    let resume!: () => void;
    const resumed = new Promise<void>((resolve) => {
      resume = resolve;
    });
    let stored!: () => void;
    const storedList = new Promise<void>((resolve) => {
      stored = resolve;
    });
    releases.push(resume);
    const coverage = db().transaction(async (tx) => {
      await geographyRepository.replaceCoverage(tx, REGION, [...region.postal_codes, added], {
        type: 'user',
        id: adminActor.userId,
      });
      stored();
      await resumed;
      return geographyRepository.recordCoveredPropertyMarkets(tx, REGION);
    });
    pending.push(coverage);
    await storedList;
    const move = paused((tx) =>
      commands().updatePropertyAddress(tx, {
        actor: owner,
        propertyId: created.aggregateId,
        body: { expected_version: 1, address: address(added) },
      }),
    );
    expect(await blockedOrReady(move)).toBe('blocked');
    // the move holds no row of the home, so the coverage side can lock it: no 40P01
    resume();
    expect((await coverage).map((item) => item.propertyId)).toContain(created.aggregateId);
    await move.ready;
    move.release();
    const moved = await move.done;
    expect(moved.data.geography).toMatchObject({ market_id: MARKET });
  });
  test('re-review N1: a home in another ZIP of the same lock bucket only waits, and ends correct', async () => {
    const zip = '55546';
    // the same bucket by the one derivation (the ZIP as a number, modulo the bucket count)
    const sibling = String(Number(zip) + ZIP_LOCK_BUCKETS);
    expect(Number(sibling) % ZIP_LOCK_BUCKETS).toBe(Number(zip) % ZIP_LOCK_BUCKETS);
    expect((await regionState()).postal_codes).not.toContain(sibling);
    const coverage = paused(await addCoverage(zip));
    await coverage.ready;
    const creation = paused(create(sibling));
    expect(await blockedOrReady(creation)).toBe('blocked');
    coverage.release();
    await coverage.done;
    await creation.ready;
    creation.release();
    const created = await creation.done;
    // the sibling ZIP is not covered: no market, rightly; the shared bucket cost a wait only
    expect(created.data.geography).toMatchObject({ market_id: null });
    expect(await marketOf(created.aggregateId)).toBeNull();
    expect((await regionState()).postal_codes).toContain(zip);
  });
});
