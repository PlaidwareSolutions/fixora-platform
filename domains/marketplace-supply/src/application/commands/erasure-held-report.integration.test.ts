import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import type { EventEnvelope } from '@fixora/event-types';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Database, Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import {
  SYSTEM_ACTORS,
  findRepositoryRoot,
  loadEventContracts,
  systemActorId,
  validateEvent,
} from '@fixora/platform-events';
import { type EventConsumer, consumeOnce } from '@fixora/platform-idempotency';
import { runWithContext } from '@fixora/platform-observability';
import { RETENTION_CLASSES } from '@fixora/platform-retention';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  ACCOUNT_ERASURE_HELD_ACTION,
  SUPPLY_HELD_REPORT_CONSUMER,
  supplyHeldReport,
} from '../../contracts/application.js';
import {
  type TestHandle,
  closeTestDatabase,
  openTestDatabase,
} from '../../infrastructure/repositories/supply.test-support.js';
import { DAY, T0, buildJobRig, seedCredential } from './support.test-support.js';

/**
 * G-SUP-DEL-1 (reporting half) on real PostgreSQL: the held report of the ADR-0017 account-deletion
 * run, composed by `createSupplyWorker` as `fixora-worker` composes it. One delivery writes exactly
 * one audit row of the shared shape and nothing else (no `supply` statement at all, read or write,
 * and no outbox row); a redelivery writes nothing; another event id for the same intent and
 * generation writes nothing (the second claim); a higher generation writes a second report; a
 * malformed payload writes nothing and leaves no marker; a failing audit write releases both claims;
 * the report's tables are the `supply` schema's.
 */
const root = findRepositoryRoot(process.cwd());
if (root === undefined) throw new Error('no repository root');
const contracts = loadEventContracts({ repositoryRoot: root });
/** The registered example's fixed values (aggregate, producer, the Identity system actor). */
const [example] = JSON.parse(
  readFileSync(
    `${root}/contracts/events/customer-identity/account_erasure_requested.v1.examples.json`,
    'utf8',
  ),
) as EventEnvelope[];
if (example === undefined) throw new Error('the registered example is missing');
const EXAMPLE: EventEnvelope = example;

function erasureRequested(intentId: string, userId: string, generation: number): EventEnvelope {
  return {
    event_id: randomUUID(),
    event_type: 'fixora.customer_identity.account_erasure_requested',
    event_version: 1,
    aggregate_type: EXAMPLE.aggregate_type,
    aggregate_id: intentId,
    occurred_at: '2026-11-29T12:00:00.000Z',
    recorded_at: '2026-11-29T12:00:00.100Z',
    actor_type: 'system',
    actor_id: EXAMPLE.actor_id,
    market_id: null,
    correlation_id: randomUUID(),
    causation_id: null,
    payload: {
      intent_id: intentId,
      generation,
      user_id: userId,
      trigger: 'ACCOUNT_DELETION',
      requested_at: '2026-11-29T12:00:00Z',
    },
    metadata: { ...EXAMPLE.metadata },
  };
}

/** Every schema-qualified table a statement names after a SQL verb. */
const tablesOf = (sql: string): string[] =>
  [
    ...sql.matchAll(/\b(?:FROM|JOIN|INTO|UPDATE|TRUNCATE(?:\s+TABLE)?)\s+([a-z_]+)\.([a-z_]+)/gi),
  ].map((m) => `${m[1] ?? ''}.${m[2] ?? ''}`.toLowerCase());

describe('G-SUP-DEL-1: the Marketplace Supply held report on ACCOUNT_ERASURE_REQUESTED', () => {
  let handle: TestHandle | undefined;
  const db = (): Database => {
    if (handle === undefined) throw new Error('database not initialised');
    return handle.database;
  };
  beforeAll(async () => {
    handle = await openTestDatabase(testing);
  });
  afterAll(async () => {
    await closeTestDatabase(handle);
  });

  const consumer = (): EventConsumer => {
    const found = buildJobRig(db()).worker.consumers.find(
      (c) => c.name === SUPPLY_HELD_REPORT_CONSUMER,
    );
    if (found === undefined) throw new Error('no held-report consumer');
    return found;
  };
  const statements: string[] = [];
  /**
   * A delivery as the router makes it (the registered contract checked first, ADR-0011 E1), every
   * statement of the transaction recorded. With `failAudit`, the audit insert is refused before it
   * reaches the database (the transaction stays usable) and the error is caught inside the
   * transaction, which then COMMITS: whatever the claims left behind is kept, so only their own
   * release can make the retry apply.
   */
  const deliver = (
    event: EventEnvelope,
    options: { readonly failAudit?: boolean; readonly unchecked?: boolean } = {},
  ) => {
    if (options.unchecked !== true) {
      const checked = validateEvent(contracts, event);
      if (!checked.ok)
        throw new Error(`the fixture breaks the contract: ${JSON.stringify(checked)}`);
    }
    return runWithContext({ correlation_id: event.correlation_id, request_id: randomUUID() }, () =>
      db().transaction(async (tx) => {
        const recorded: Transaction = {
          ...tx,
          query: (sql: string, params?: never) => {
            statements.push(sql);
            if (options.failAudit === true && /INSERT INTO platform\.audit_events/i.test(sql)) {
              return Promise.reject(new Error('audit write refused (test)'));
            }
            return tx.query(sql, params);
          },
        };
        const c = consumer();
        const run = consumeOnce(recorded, { consumer: c.name, event }, (inner) =>
          c.handle(inner, event),
        );
        if (options.failAudit !== true) return run;
        return run.then(
          () => ({ outcome: 'not-failed' }) as const,
          (error: unknown) => ({ outcome: 'failed', error }) as const,
        );
      }),
    );
  };
  const actorId = systemActorId(SUPPLY_HELD_REPORT_CONSUMER, SYSTEM_ACTORS);
  const reportsOf = async (userId: string) =>
    (await readAuditEvents(db(), { actorId })).filter(
      (row) => row.action === ACCOUNT_ERASURE_HELD_ACTION && row.resource_id === userId,
    );
  const supplyTables = async (): Promise<string[]> =>
    (
      await db().transaction((tx) =>
        tx.query<{ table_name: string }>(
          "SELECT table_name FROM information_schema.tables WHERE table_schema = 'supply' ORDER BY table_name",
        ),
      )
    ).rows.map((r) => `supply.${r.table_name}`);
  const supplyFingerprint = async (): Promise<Record<string, unknown>> => {
    const out: Record<string, unknown> = {};
    for (const table of await supplyTables()) {
      out[table] = (
        await db().transaction((tx) =>
          tx.query(
            `SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), '')) AS h, count(*)::int AS n FROM ${table} t`,
          ),
        )
      ).rows[0];
    }
    return out;
  };

  test('the consumer is declared for version 1 under its own registered consumer actor (version 30)', () => {
    const c = consumer();
    expect([c.name, c.eventType, c.versions]).toEqual([
      'marketplace-supply.erasure-held-report',
      'fixora.customer_identity.account_erasure_requested',
      [1],
    ]);
    expect(SYSTEM_ACTORS.entries.find((e) => e.key === c.name)).toMatchObject({
      kind: 'consumer',
      owner: 'marketplace-supply',
      since: 30,
    });
  });

  test('one delivery writes exactly one audit row of the shared shape and nothing else', async () => {
    // supply rows exist (a contractor, a licence credential and its detail), and stay as they are
    await seedCredential(db(), { kind: 'LICENSE', expiresAt: new Date(T0.getTime() + 90 * DAY) });
    const intentId = randomUUID();
    const userId = randomUUID();
    const event = erasureRequested(intentId, userId, 1);
    const before = await supplyFingerprint();
    expect(Object.values(before).some((v) => (v as { n: number }).n > 0)).toBe(true);
    statements.length = 0;
    expect(await deliver(event)).toEqual({ outcome: 'applied', result: 'applied' });
    const touched = [...new Set(statements.flatMap(tablesOf))].sort();
    // the two markers and the audit row: no supply statement, read or write, and no outbox row
    expect(touched).toEqual(['platform.audit_events', 'platform.idempotency_records']);
    expect(statements.filter((sql) => /\bsupply\./i.test(sql))).toEqual([]);
    expect(await supplyFingerprint()).toEqual(before);
    const rows = await reportsOf(userId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actor_type: 'system',
      actor_id: actorId,
      action: 'account-erasure.held',
      resource_type: 'user',
      resource_id: userId,
      before_summary: null,
      reason: null,
      correlation_id: event.correlation_id,
    });
    expect(rows[0]?.after_summary).toEqual({
      report: 'account-erasure-held.v1',
      domain: 'marketplace-supply',
      intent_id: intentId,
      generation: 1,
      erased: 0,
      tables: JSON.parse(
        JSON.stringify(supplyHeldReport(RETENTION_CLASSES, { intentId, generation: 1 }).tables),
      ) as unknown,
    });
  });

  test('a redelivery writes nothing; another event id for the same intent and generation writes nothing; a higher generation writes a second report', async () => {
    const intentId = randomUUID();
    const userId = randomUUID();
    const first = erasureRequested(intentId, userId, 1);
    await deliver(first);
    expect(await deliver(first)).toEqual({ outcome: 'duplicate' });
    // the same pair under a fresh event id (a hand republish): the second claim refuses it
    expect(await deliver(erasureRequested(intentId, userId, 1))).toEqual({
      outcome: 'applied',
      result: 'skipped',
    });
    expect(await reportsOf(userId)).toHaveLength(1);
    // a re-opened intent (a released hold): a new report for generation 2
    expect(await deliver(erasureRequested(intentId, userId, 2))).toEqual({
      outcome: 'applied',
      result: 'applied',
    });
    const rows = await reportsOf(userId);
    expect(rows.map((r) => (r.after_summary as { generation: number }).generation).sort()).toEqual([
      1, 2,
    ]);
  });

  test('a failing audit write rolls back both claims and the retry writes the row', async () => {
    const userId = randomUUID();
    const event = erasureRequested(randomUUID(), userId, 1);
    // the failure is caught and the transaction commits: both markers must have been released, so
    // the retry applies (a kept event marker answers duplicate, a kept intent marker skipped)
    expect(await deliver(event, { failAudit: true })).toMatchObject({ outcome: 'failed' });
    expect(await reportsOf(userId)).toHaveLength(0);
    expect(await deliver(event)).toEqual({ outcome: 'applied', result: 'applied' });
    expect(await reportsOf(userId)).toHaveLength(1);
  });

  test('a malformed payload writes nothing and leaves no marker: the delivery retries', async () => {
    const userId = randomUUID();
    const event = erasureRequested(randomUUID(), userId, 1);
    const bad = { ...event, payload: { ...(event.payload as object), generation: 0 } };
    await expect(deliver(bad as EventEnvelope, { unchecked: true })).rejects.toThrow(TypeError);
    expect(await reportsOf(userId)).toHaveLength(0);
    // no marker was left: the same event id applies on the retry
    expect(await deliver(event)).toEqual({ outcome: 'applied', result: 'applied' });
  });

  test('the report lists every table of the supply schema, each exactly once (22 today)', async () => {
    const reported = supplyHeldReport(RETENTION_CLASSES, {
      intentId: randomUUID(),
      generation: 1,
    }).tables.map((t) => t.table);
    expect(new Set(reported).size).toBe(reported.length);
    expect([...reported].sort()).toEqual(await supplyTables());
    expect(reported).toHaveLength(22);
  });
});
