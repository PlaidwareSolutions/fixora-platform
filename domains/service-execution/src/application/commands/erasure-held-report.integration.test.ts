import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { EventEnvelope } from '@fixora/event-types';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import {
  SYSTEM_ACTORS,
  findRepositoryRoot,
  loadEventContracts,
  systemActorId,
} from '@fixora/platform-events';
import { type EventConsumer, consumeOnce } from '@fixora/platform-idempotency';
import { runWithContext } from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  ACCOUNT_ERASURE_HELD_ACTION,
  ERASURE_HELD_REPORT_CONSUMER,
  serviceHeldTables,
} from '../../contracts/application.js';
import { useTestDatabase } from '../../infrastructure/repositories/service.test-support.js';
import { newWorld, workerFor } from './application.test-support.js';

/**
 * G-SVC-DEL-1 (founder round 31; plan sections 1 and 2) on real PostgreSQL: the held report of the
 * ADR-0017 account-deletion run. One delivery writes exactly one audit row of the shared shape and
 * nothing else (no `service` statement at all, read or write, and no outbox row); a redelivery
 * writes nothing; another event id for the same intent and generation writes nothing (the second
 * claim); a higher generation writes a second report; the report's tables are the `service` schema's.
 */
const root = findRepositoryRoot(dirname(fileURLToPath(import.meta.url)));
if (root === undefined) throw new Error('no repository root');
const outbox = createOutbox({ contracts: loadEventContracts({ repositoryRoot: root }) });

function erasureRequested(intentId: string, userId: string, generation: number): EventEnvelope {
  return {
    event_id: randomUUID(),
    event_type: 'fixora.customer_identity.account_erasure_requested',
    event_version: 1,
    aggregate_type: 'ErasureIntent',
    aggregate_id: intentId,
    occurred_at: '2026-11-29T12:00:00.000Z',
    recorded_at: '2026-11-29T12:00:00.100Z',
    actor_type: 'system',
    actor_id: randomUUID(),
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
    metadata: {
      producer: 'customer-identity',
      schema: 'fixora.customer_identity.account_erasure_requested.v1',
    },
  };
}

/** Every schema-qualified table a statement names after a SQL verb. */
const tablesOf = (sql: string): string[] =>
  [
    ...sql.matchAll(/\b(?:FROM|JOIN|INTO|UPDATE|TRUNCATE(?:\s+TABLE)?)\s+([a-z_]+)\.([a-z_]+)/gi),
  ].map((m) => `${m[1] ?? ''}.${m[2] ?? ''}`.toLowerCase());

describe('G-SVC-DEL-1: the Service Execution held report on ACCOUNT_ERASURE_REQUESTED', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const db = handle.db;
  const consumer = (): EventConsumer => {
    const world = newWorld(createMemoryObjectStore({ ttlSeconds: 900 }));
    const found = workerFor(world, outbox).consumers.find(
      (c) => c.name === ERASURE_HELD_REPORT_CONSUMER,
    );
    if (found === undefined) throw new Error('no held-report consumer');
    return found;
  };
  const statements: string[] = [];
  /**
   * A delivery as the router makes it, every statement of the transaction recorded. With
   * `failAudit`, the audit insert is refused before it reaches the database (the transaction stays
   * usable) and the error is caught inside the transaction, which then COMMITS: whatever the claims
   * left behind is kept, so only their own release can make the retry apply.
   */
  const deliver = (event: EventEnvelope, options: { readonly failAudit?: boolean } = {}) =>
    runWithContext({ correlation_id: event.correlation_id }, () =>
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
  const actorId = systemActorId(ERASURE_HELD_REPORT_CONSUMER, SYSTEM_ACTORS);
  const reportsOf = async (userId: string) =>
    (await readAuditEvents(db(), { actorId })).filter(
      (row) => row.action === ACCOUNT_ERASURE_HELD_ACTION && row.resource_id === userId,
    );
  const serviceTables = async (): Promise<string[]> =>
    (
      await db().transaction((tx) =>
        tx.query<{ table_name: string }>(
          "SELECT table_name FROM information_schema.tables WHERE table_schema = 'service' ORDER BY table_name",
        ),
      )
    ).rows.map((r) => `service.${r.table_name}`);
  const serviceRowCounts = async (): Promise<Record<string, number>> => {
    const counts: Record<string, number> = {};
    for (const table of await serviceTables()) {
      const result = await db().transaction((tx) =>
        tx.query<{ n: string }>(`SELECT count(*) AS n FROM ${table}`),
      );
      counts[table] = Number(result.rows[0]?.n);
    }
    return counts;
  };

  test('the consumer is declared for version 1 under its own registered consumer actor', () => {
    const c = consumer();
    expect([c.name, c.eventType, c.versions]).toEqual([
      'service-execution.erasure-held-report',
      'fixora.customer_identity.account_erasure_requested',
      [1],
    ]);
    expect(SYSTEM_ACTORS.entries.find((e) => e.key === c.name)).toMatchObject({
      kind: 'consumer',
      since: 28,
    });
  });

  test('one delivery writes exactly one audit row of the shared shape and nothing else', async () => {
    const intentId = randomUUID();
    const userId = randomUUID();
    const event = erasureRequested(intentId, userId, 1);
    const before = await serviceRowCounts();
    statements.length = 0;
    expect(await deliver(event)).toEqual({ outcome: 'applied', result: 'applied' });
    const touched = [...new Set(statements.flatMap(tablesOf))].sort();
    // the two markers and the audit row: no service statement, read or write, and no outbox row
    expect(touched).toEqual(['platform.audit_events', 'platform.idempotency_records']);
    expect(statements.filter((sql) => /\bservice\./i.test(sql))).toEqual([]);
    expect(await serviceRowCounts()).toEqual(before);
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
      domain: 'service-execution',
      intent_id: intentId,
      generation: 1,
      erased: 0,
      tables: JSON.parse(JSON.stringify(serviceHeldTables())) as unknown,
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
    // the failure is caught and the transaction commits: both markers must have been released
    expect(await deliver(event, { failAudit: true })).toMatchObject({ outcome: 'failed' });
    expect(await reportsOf(userId)).toHaveLength(0);
    expect(await deliver(event)).toEqual({ outcome: 'applied', result: 'applied' });
    expect(await reportsOf(userId)).toHaveLength(1);
  });

  test('a malformed payload writes nothing and leaves no marker: the delivery retries', async () => {
    const userId = randomUUID();
    const event = erasureRequested(randomUUID(), userId, 1);
    const bad = { ...event, payload: { ...(event.payload as object), generation: 0 } };
    await expect(deliver(bad as EventEnvelope)).rejects.toThrow(TypeError);
    expect(await reportsOf(userId)).toHaveLength(0);
    expect(await deliver(event)).toEqual({ outcome: 'applied', result: 'applied' });
  });

  test('the report lists every table of the service schema, each exactly once (18 today)', async () => {
    const reported = serviceHeldTables().map((t) => t.table);
    expect(new Set(reported).size).toBe(reported.length);
    expect([...reported].sort()).toEqual(await serviceTables());
    expect(reported).toHaveLength(18);
  });
});
