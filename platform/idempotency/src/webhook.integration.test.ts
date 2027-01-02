import { randomUUID } from 'node:crypto';

import { SecretValue } from '@fixora/platform-config';
import {
  type Database,
  type Transaction,
  createDatabase,
  databaseSection,
} from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { isAppError } from '@fixora/platform-errors';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { consumeOnce } from './consume.js';
import { readLastWebhookReceipt, receiveOnce } from './webhook.js';

/**
 * Real PostgreSQL proof of FIX-API-005 decision D6 (AC-01) against the dedicated test database named
 * by `DATABASE_URL`, under the shared marker guard; fails closed without it. Everything the suite
 * creates is removed afterwards.
 */
const UNSET =
  'DATABASE_URL must name the dedicated integration-test database (postgres://...); the FIX-API-005 integration suite fails closed without it';

function testDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL;
  if (raw === undefined || raw === '') throw new Error(UNSET);
  const outcome = databaseSection.fields.DATABASE_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`DATABASE_URL ${outcome.reason}; ${UNSET}`);
  return outcome.value;
}

const PROBE = 'operations.api005_probe_effect';
const SOURCE = 'payments.api005-probe';
const HASH = 'c'.repeat(64);

describe('FIX-API-005 webhook receipts against a real PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const adm = (): DatabaseTestAdmin => {
    if (admin === undefined) throw new Error('admin not initialised');
    return admin;
  };
  /** The owning domain's effect: one row per applied delivery. */
  const record = (eventId: string) => (tx: Transaction) =>
    tx.query(`INSERT INTO ${PROBE} (event_id) VALUES ($1)`, [eventId]).then(() => 'recorded');
  const effects = async (eventId: string) =>
    (
      await adm().rows<{ n: string }>(
        `SELECT count(*)::text AS n FROM ${PROBE} WHERE event_id = $1`,
        [eventId],
      )
    )[0]?.n;
  const deliver = (eventId: string, fingerprint = HASH) =>
    db().transaction((tx) =>
      receiveOnce(tx, { source: SOURCE, eventId, fingerprint }, record(eventId)),
    );

  beforeAll(async () => {
    database = createDatabase({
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
    admin = createDatabaseTestAdmin(database, {
      applyBundledMigrations: true,
      probeTables: [{ name: PROBE, columns: 'id bigserial PRIMARY KEY, event_id text NOT NULL' }],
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

  test('AC-01: a delivery applies once; its repeat, with the same or a re-signed body, applies nothing', async () => {
    expect(await deliver('evt_once')).toEqual({ outcome: 'applied', result: 'recorded' });
    expect(await deliver('evt_once')).toEqual({ outcome: 'duplicate', sameBody: true });
    expect(await deliver('evt_once', 'd'.repeat(64))).toEqual({
      outcome: 'duplicate',
      sameBody: false,
    });
    expect(await effects('evt_once')).toBe('1');
    const marker = await adm().rows<{ status: string; request_hash: string; stamped: boolean }>(
      'SELECT status, request_hash, expires_at IS NOT NULL AS stamped FROM platform.idempotency_records WHERE operation = $1 AND idempotency_key = $2',
      [`webhook:${SOURCE}`, 'evt_once'],
    );
    expect(marker).toEqual([{ status: 'completed', request_hash: HASH, stamped: true }]);
  });

  test('G-PROD-006-5: only a payment receipt is numbered; every other row of the table keeps no number', async () => {
    const last = async () =>
      (await db().transaction((tx) => readLastWebhookReceipt(tx, SOURCE, 60_000))).order;
    await deliver('evt_no_1');
    const first = await last();
    expect(first).toBeGreaterThan(0);
    // a repeat is no new report
    await deliver('evt_no_1');
    expect(await last()).toBe(first);
    await deliver('evt_no_2');
    expect(await last()).toBeGreaterThan(Number(first));
    const keep = { source: 'messaging.acme', eventId: 'evt_no_3', fingerprint: HASH };
    await db().transaction((tx) => receiveOnce(tx, keep, record('evt_no_3')));
    await db().transaction((tx) =>
      consumeOnce(
        tx,
        { consumer: 'billing.sync', event: { event_id: randomUUID() } },
        record('evt_no_4'),
      ),
    );
    const rows = await adm().rows<{ payment: boolean; numbered: boolean }>(
      "SELECT DISTINCT operation LIKE 'webhook:payments.%' AS payment, accepted_no IS NOT NULL AS numbered FROM platform.idempotency_records ORDER BY 1",
    );
    expect(rows).toEqual([
      { payment: false, numbered: false },
      { payment: true, numbered: true },
    ]);
    await expect(
      db().transaction((tx) => readLastWebhookReceipt(tx, 'messaging.acme', 60_000)),
    ).rejects.toThrow(TypeError);
  });

  test('G-PROD-006-5: the number costs the other writers of the table nothing: no default, no index, no constraint', async () => {
    expect(
      await adm().rows(
        `SELECT a.atthasdef AS has_default, a.attnotnull AS required,
                EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = a.attrelid AND a.attnum = ANY (i.indkey::int2[])) AS indexed,
                EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conrelid = a.attrelid AND a.attnum = ANY (c.conkey)) AS constrained
           FROM pg_attribute a
          WHERE a.attrelid = 'platform.idempotency_records'::regclass AND a.attname = 'accepted_no'`,
      ),
    ).toEqual([{ has_default: false, required: false, indexed: false, constrained: false }]);
  });

  test('AC-01: five parallel deliveries of one event produce one effect; none waits on another', async () => {
    const settled = await Promise.allSettled(
      Array.from({ length: 5 }, () => deliver('evt_parallel')),
    );
    const applied = settled.filter(
      (s) => s.status === 'fulfilled' && s.value.outcome === 'applied',
    );
    expect(applied).toHaveLength(1);
    for (const s of settled) {
      if (s.status === 'fulfilled') expect(['applied', 'duplicate']).toContain(s.value.outcome);
      else expect(isAppError(s.reason) && s.reason.code).toBe('WEBHOOK_DELIVERY_IN_PROGRESS');
    }
    expect(await effects('evt_parallel')).toBe('1');
  });

  test('a delivery of an event another transaction is applying is answered in progress at once', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started: () => void = () => undefined;
    const running = new Promise<void>((resolve) => {
      started = resolve;
    });
    const first = db().transaction((tx) =>
      receiveOnce(tx, { source: SOURCE, eventId: 'evt_held', fingerprint: HASH }, async (t) => {
        started();
        await gate;
        return record('evt_held')(t);
      }),
    );
    await running;
    const at = performance.now();
    const second = await deliver('evt_held').catch((e: unknown) => e);
    expect(performance.now() - at).toBeLessThan(1000);
    expect(isAppError(second) && [second.code, second.retryable]).toEqual([
      'WEBHOOK_DELIVERY_IN_PROGRESS',
      true,
    ]);
    release();
    expect((await first).outcome).toBe('applied');
    expect(await deliver('evt_held')).toEqual({ outcome: 'duplicate', sameBody: true });
    expect(await effects('evt_held')).toBe('1');
  });

  test('a failed handler rolls back its effect and its receipt, so the retry applies', async () => {
    await expect(
      db().transaction((tx) =>
        receiveOnce(tx, { source: SOURCE, eventId: 'evt_retry', fingerprint: HASH }, async (t) => {
          await record('evt_retry')(t);
          throw new Error('domain failed after its insert');
        }),
      ),
    ).rejects.toThrow('domain failed');
    expect(await effects('evt_retry')).toBe('0');
    expect((await deliver('evt_retry')).outcome).toBe('applied');
    expect(await effects('evt_retry')).toBe('1');
  });
});
