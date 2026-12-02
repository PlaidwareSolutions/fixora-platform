import { readFileSync } from 'node:fs';

import type { EventEnvelope } from '@fixora/event-types';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import * as testing from '@fixora/platform-database/testing';
import type { Transaction } from '@fixora/platform-database';
import {
  SYSTEM_ACTORS,
  findRepositoryRoot,
  loadEventContracts,
  validateEvent,
} from '@fixora/platform-events';
import { type EventConsumer, consumeOnce } from '@fixora/platform-idempotency';
import { runWithContext } from '@fixora/platform-observability';
import { RETENTION_CLASSES } from '@fixora/platform-retention';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { createOperationsWorker } from '../../contracts/application.js';
import { opsCaseRepository } from '../../infrastructure/repositories/ops-case-repository.js';
import { opsQueueRepository } from '../../infrastructure/repositories/queue-repository.js';
import { runbookReferenceRepository } from '../../infrastructure/repositories/runbook-reference-repository.js';
import { timelineRepository } from '../../infrastructure/repositories/timeline-repository.js';
import {
  createCase,
  freshKey,
  later,
  newId,
  proposeAction,
  refusal,
  useTestDatabase,
} from '../../infrastructure/repositories/operations.test-support.js';
import { createOperationsConsumers, operationsHeldReport } from './erasure-held-report.js';

/**
 * G-OPS-001-1 (reporting half; founder round 31) against a real PostgreSQL: one delivery of
 * ACCOUNT_ERASURE_REQUESTED writes exactly one account-erasure.held audit row in the shared shape,
 * through the platform marker as the worker's router runs it; a redelivery, or a new envelope for
 * the same intent and generation, writes nothing; a higher generation writes a second report; no
 * operations row is read or written; the report's table set equals the operations schema; the
 * DELETE guards still refuse.
 */
const ACTOR = SYSTEM_ACTORS.entries.find((e) => e.key === 'operations.erasure-held-report');
const OPERATIONS_TABLES = [
  'ops_queues',
  'ops_cases',
  'ops_assignments',
  'ops_escalations',
  'internal_notes',
  'manual_actions',
  'slas',
  'runbook_references',
  // FIX-OPS-004 Part A1 (migration 0104)
  'ops_case_signals',
  // FIX-OPS-004 Part A2 (migration 0122)
  'timeline_entries',
] as const;

/** The registered contracts and example, as the worker's router validates every delivery (ADR-0011 E1). */
const ROOT = findRepositoryRoot(process.cwd()) ?? '';
const contracts = loadEventContracts({ repositoryRoot: ROOT });
const [example] = JSON.parse(
  readFileSync(
    `${ROOT}/contracts/events/customer-identity/account_erasure_requested.v1.examples.json`,
    'utf8',
  ),
) as EventEnvelope[];
if (example === undefined) throw new Error('the registered example is missing');
const EXAMPLE: EventEnvelope = example;

/** A fresh envelope with the registered example's fixed values (aggregate, producer, actor). */
function envelope(payload: Record<string, unknown>): EventEnvelope {
  return {
    event_id: newId(),
    event_type: 'fixora.customer_identity.account_erasure_requested',
    event_version: 1,
    aggregate_type: EXAMPLE.aggregate_type,
    aggregate_id: String(payload.intent_id),
    occurred_at: '2026-11-29T12:00:00.000Z',
    recorded_at: '2026-11-29T12:00:00.100Z',
    actor_type: 'system',
    actor_id: EXAMPLE.actor_id,
    market_id: null,
    correlation_id: newId(),
    causation_id: newId(),
    payload,
    metadata: { ...EXAMPLE.metadata },
  };
}

const request = (intentId: string, userId: string, generation = 1) =>
  envelope({
    intent_id: intentId,
    generation,
    user_id: userId,
    trigger: 'ACCOUNT_DELETION',
    requested_at: '2026-11-29T12:00:00.000Z',
  });

describe('G-OPS-001-1: the Operations held report against PostgreSQL', () => {
  const { db, inTx } = useTestDatabase(testing, { beforeAll, afterAll });
  const [consumer] = createOperationsWorker().consumers;

  /** One delivery as the router runs it: the event's correlation, one transaction, the marker. */
  const deliver = (event: EventEnvelope, target: EventConsumer | undefined = consumer) => {
    if (target === undefined) throw new Error('no consumer');
    const checked = validateEvent(contracts, event);
    if (!checked.ok)
      throw new Error(
        `the fixture breaks the registered contract: ${JSON.stringify(checked.issues)}`,
      );
    return runWithContext(
      { correlation_id: event.correlation_id, request_id: `job-${newId()}` },
      () =>
        db().transaction((tx) =>
          consumeOnce(tx, { consumer: target.name, event }, (handlerTx) =>
            target.handle(handlerTx, event),
          ),
        ),
    );
  };
  const reportsFor = async (userId: string) => {
    if (ACTOR === undefined) throw new Error('the system actor is not registered');
    return (await readAuditEvents(db(), { actorId: ACTOR.actor_id })).filter(
      (row) => row.resource_id === userId,
    );
  };
  const counts = async (): Promise<Record<string, number>> => {
    const result: Record<string, number> = {};
    for (const table of OPERATIONS_TABLES) {
      const { rows } = await inTx((tx) =>
        tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM operations.${table}`),
      );
      result[table] = Number(rows[0]?.n ?? Number.NaN);
    }
    return result;
  };

  /** Rows in every writable operations table that name the user (slas refuses every row). */
  const seedRowsOf = (userId: string) =>
    inTx(async (tx: Transaction) => {
      const queue = await opsQueueRepository.createQueue(tx, { queueKey: freshKey('Q') });
      const created = await createCase(tx, { opsQueueId: queue.id, subjectId: userId });
      await opsCaseRepository.startAssignment(tx, created.id, created.version, {
        assigneeUserId: userId,
        assignedByUserId: userId,
        assignedAt: later(1),
      });
      await opsCaseRepository.recordEscalation(tx, created.id, created.version + 1, {
        escalatedByUserId: userId,
        reasonCode: 'NEEDS_LEAD',
        escalatedAt: later(2),
      });
      await opsCaseRepository.addNote(tx, created.id, created.version + 2, {
        authorUserId: userId,
        bodyText: 'Called the person.',
        writtenAt: later(3),
      });
      await opsCaseRepository.recordSignal(tx, created.id, created.version + 3, {
        eventId: newId(),
        eventType: 'fixora.engagement.notification_failed',
        effect: 'LINKED',
        occurredAt: later(4),
        receivedAt: later(4),
      });
      // FIX-OPS-004 Part A2: a timeline entry about the case's subject
      await timelineRepository.recordEntries(tx, [
        {
          eventId: newId(),
          eventType: 'fixora.marketplace_fulfillment.matching_started',
          eventVersion: 1,
          producer: 'marketplace-fulfillment',
          subjectType: 'SERVICE_REQUEST',
          subjectId: userId,
          occurredAt: later(5),
        },
      ]);
      await proposeAction(tx, { opsCaseId: created.id, proposedByUserId: userId });
      await runbookReferenceRepository.createRunbookReference(tx, {
        runbookKey: freshKey('R'),
        documentPath: 'docs/runbooks/account-erasure.md',
      });
      return created.id;
    });

  test('one delivery writes one audit row in the shared shape, and no operations row changes', async () => {
    const userId = newId();
    const intentId = newId();
    await seedRowsOf(userId);
    const before = await counts();
    for (const table of OPERATIONS_TABLES.filter((t) => t !== 'slas')) {
      expect(before[table], table).toBeGreaterThan(0);
    }
    const event = request(intentId, userId);
    const outcome = await deliver(event);
    expect(outcome).toEqual({ outcome: 'applied', result: 'applied' });
    const rows = await reportsFor(userId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actor_type: 'system',
      actor_id: ACTOR?.actor_id,
      action: 'account-erasure.held',
      resource_type: 'user',
      resource_id: userId,
      before_summary: null,
      reason: null,
      correlation_id: event.correlation_id,
    });
    expect(rows[0]?.after_summary).toEqual(
      JSON.parse(
        JSON.stringify(operationsHeldReport(RETENTION_CLASSES, { intentId, generation: 1 })),
      ),
    );
    expect(await counts()).toEqual(before);
  });

  test('a redelivery and a new envelope for the same intent and generation write nothing; a higher generation writes a second report', async () => {
    const userId = newId();
    const intentId = newId();
    const event = request(intentId, userId);
    await deliver(event);
    expect(await deliver(event)).toEqual({ outcome: 'duplicate' });
    // the same intent and generation republished under a new event id (plan R-4)
    expect(await deliver(request(intentId, userId))).toEqual({
      outcome: 'applied',
      result: 'skipped',
    });
    expect(await reportsFor(userId)).toHaveLength(1);
    // a re-opened intent is a new generation: a new report
    expect(await deliver(request(intentId, userId, 2))).toEqual({
      outcome: 'applied',
      result: 'applied',
    });
    const rows = await reportsFor(userId);
    expect(rows.map((r) => (r.after_summary as { generation: number }).generation)).toEqual([1, 2]);
  });

  test("the report's table set equals every table of the operations schema", async () => {
    const { rows } = await inTx((tx) =>
      tx.query<{ table_name: string }>(
        `SELECT table_name FROM information_schema.tables WHERE table_schema = 'operations'`,
      ),
    );
    const schema = rows.map((r) => `operations.${r.table_name}`).sort();
    const report = operationsHeldReport(RETENTION_CLASSES, { intentId: newId(), generation: 1 });
    expect(report.tables.map((t) => t.table).sort()).toEqual(schema);
    expect(schema).toHaveLength(OPERATIONS_TABLES.length);
  });

  test('a failed audit write rolls back both claims, so the retry writes the report', async () => {
    const userId = newId();
    const intentId = newId();
    const event = request(intentId, userId);
    const [failing] = createOperationsConsumers({
      audit: () => Promise.reject(new Error('audit write failed')),
      systemActors: SYSTEM_ACTORS,
      retention: RETENTION_CLASSES,
    });
    await expect(deliver(event, failing)).rejects.toThrow('audit write failed');
    expect(await reportsFor(userId)).toEqual([]);
    expect(await deliver(event)).toEqual({ outcome: 'applied', result: 'applied' });
    expect(await reportsFor(userId)).toHaveLength(1);
  });

  test('an injected system-actor registry reaches both the consumer and the audit writer', async () => {
    if (ACTOR === undefined) throw new Error('the system actor is not registered');
    // the same key under an actor id the platform registry does not hold: only an injected registry
    // that reaches recordAuditEvent lets the row be written under it
    const injected = { ...ACTOR, actor_id: newId() };
    const registry = {
      version: SYSTEM_ACTORS.version,
      entries: [...SYSTEM_ACTORS.entries.filter((e) => e.key !== ACTOR.key), injected],
    };
    const [withRegistry] = createOperationsWorker({ systemActors: registry }).consumers;
    const userId = newId();
    expect(await deliver(request(newId(), userId), withRegistry)).toEqual({
      outcome: 'applied',
      result: 'applied',
    });
    const rows = (await readAuditEvents(db(), { actorId: injected.actor_id })).filter(
      (row) => row.resource_id === userId,
    );
    expect(rows).toHaveLength(1);
    expect(await reportsFor(userId)).toEqual([]);
  });

  test('the DELETE guards of every operations table still refuse after a report', async () => {
    const userId = newId();
    await seedRowsOf(userId);
    await deliver(request(newId(), userId));
    // the guard that fires is named: <table>_no_delete, or <table>_append_only for the append-only tables
    const APPEND_ONLY = new Set(['ops_queues', 'ops_escalations', 'internal_notes']);
    // slas holds no row (OD-W8-05), so its row-level guard has nothing to fire on here; the schema
    // suite proves its TRUNCATE guard
    for (const table of OPERATIONS_TABLES.filter((t) => t !== 'slas')) {
      const refused = await refusal(inTx((tx) => tx.query(`DELETE FROM operations.${table}`)));
      expect(refused.constraint, table).toBe(
        APPEND_ONLY.has(table) ? `${table}_append_only` : `${table}_no_delete`,
      );
    }
  });
});
