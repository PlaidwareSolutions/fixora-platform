import { randomUUID } from 'node:crypto';

import type { EventEnvelope } from '@fixora/event-types';
import type { AuditEventInput } from '@fixora/platform-audit';
import type { Transaction } from '@fixora/platform-database';
import { SYSTEM_ACTORS } from '@fixora/platform-events';
import { RETENTION_CLASSES, type RetentionRegistry } from '@fixora/platform-retention';
import { describe, expect, test } from 'vitest';

import {
  ACCOUNT_ERASURE_HELD_ACTION,
  OPERATIONS_HELD_REPORT_CONSUMER,
  createOperationsConsumers,
  heldReportRequestOf,
  intentClaimKey,
  operationsHeldReport,
} from './erasure-held-report.js';

/**
 * G-OPS-001-1 (reporting half; founder round 31): the held report's builder and consumer
 * definition, hermetic. The integration suite proves the row it writes and that no operations row
 * is touched.
 */
const BLOCKER = 'OD-W8-12 period (founder with counsel; FD-14 follow-up F-4)';
const OPERATIONS_TABLES = [
  ['operations.ops_queues', 'operations-queue'],
  ['operations.ops_cases', 'operations-case'],
  ['operations.ops_assignments', 'operations-assignment'],
  ['operations.ops_escalations', 'operations-escalation'],
  ['operations.internal_notes', 'operations-internal-note'],
  ['operations.manual_actions', 'operations-manual-action'],
  ['operations.slas', 'operations-sla'],
  ['operations.runbook_references', 'operations-runbook-reference'],
  // FIX-OPS-004 Part A1 (migration 0104)
  ['operations.ops_case_signals', 'operations-case-signal'],
  // FIX-OPS-004 Part A2 (migration 0122)
  ['operations.timeline_entries', 'operations-timeline-entry'],
] as const;

const intentId = randomUUID();
const userId = randomUUID();

describe('G-OPS-001-1: the Operations held report builder', () => {
  test('the report is exactly the shared shape: every Operations class in registry order, HELD with its blocker verbatim', () => {
    expect(operationsHeldReport(RETENTION_CLASSES, { intentId, generation: 2 })).toEqual({
      report: 'account-erasure-held.v1',
      domain: 'operations',
      intent_id: intentId,
      generation: 2,
      erased: 0,
      tables: OPERATIONS_TABLES.map(([table, retention_class]) => ({
        table,
        retention_class,
        disposition: 'HELD',
        blocked_by: BLOCKER,
      })),
    });
  });

  test('the table list is derived from the registry, not a literal: another owner is never listed', () => {
    const foreign = RETENTION_CLASSES.filter(
      (entry) => entry.owner !== '@fixora/domain-operations',
    );
    expect(foreign.length).toBeGreaterThan(0);
    const report = operationsHeldReport(RETENTION_CLASSES, { intentId, generation: 1 });
    for (const entry of foreign) {
      expect(report.tables.map((t) => t.retention_class)).not.toContain(entry.id);
    }
    // a registry with one Operations class only reports that one
    const [first] = RETENTION_CLASSES.filter((e) => e.owner === '@fixora/domain-operations');
    if (first === undefined) throw new Error('no operations class');
    expect(
      operationsHeldReport([first], { intentId, generation: 1 }).tables.map((t) => t.table),
    ).toEqual([first.table]);
  });

  test('an active class is EXPIRES with its window verbatim and no blocker (a later registry change needs no code change)', () => {
    const registry: RetentionRegistry = [
      {
        id: 'operations-fixture',
        owner: '@fixora/domain-operations',
        table: 'operations.fixture',
        classification: 'INTERNAL',
        description: 'A fixture.',
        status: 'active',
        window: { days: 7 },
        source: 'fixture',
        sourceText: 'fixture',
        operation: 'expireFixture',
      },
    ];
    expect(operationsHeldReport(registry, { intentId, generation: 1 }).tables).toEqual([
      {
        table: 'operations.fixture',
        retention_class: 'operations-fixture',
        disposition: 'EXPIRES',
        window: { days: 7 },
      },
    ]);
  });

  test('no personal or row-level field anywhere: ids and registry codes only', () => {
    const report = operationsHeldReport(RETENTION_CLASSES, { intentId, generation: 1 });
    expect(JSON.stringify(report)).not.toContain(userId);
    expect(Object.keys(report).sort()).toEqual(
      ['domain', 'erased', 'generation', 'intent_id', 'report', 'tables'].sort(),
    );
    for (const entry of report.tables) {
      expect(Object.keys(entry).sort()).toEqual(
        ['blocked_by', 'disposition', 'retention_class', 'table'].sort(),
      );
    }
  });

  test('an empty Operations class set is refused: a report never states that nothing is held', () => {
    const others = RETENTION_CLASSES.filter((e) => e.owner !== '@fixora/domain-operations');
    expect(() => operationsHeldReport(others, { intentId, generation: 1 })).toThrow(TypeError);
  });

  test('the payload is read strictly: malformed ids or generation are a TypeError', () => {
    const valid = {
      intent_id: intentId,
      generation: 1,
      user_id: userId,
      trigger: 'ACCOUNT_DELETION',
      requested_at: '2026-11-29T12:00:00.000Z',
    };
    expect(heldReportRequestOf(valid)).toEqual({ intentId, generation: 1, userId });
    expect(heldReportRequestOf({ ...valid, intent_id: intentId.toUpperCase() }).intentId).toBe(
      intentId,
    );
    for (const bad of [
      null,
      'x',
      { ...valid, intent_id: 'not-a-uuid' },
      { ...valid, user_id: 42 },
      { ...valid, generation: 0 },
      { ...valid, generation: 1.5 },
      { ...valid, generation: '1' },
    ]) {
      expect(() => heldReportRequestOf(bad), JSON.stringify(bad)).toThrow(TypeError);
    }
  });

  test('the intent claim key is a pure uuid of intent and generation', () => {
    const key = intentClaimKey(intentId, 1);
    expect(key).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(intentClaimKey(intentId, 1)).toBe(key);
    expect(intentClaimKey(intentId, 2)).not.toBe(key);
    expect(intentClaimKey(randomUUID(), 1)).not.toBe(key);
  });
});

describe('G-OPS-001-1: the consumer definition', () => {
  const writes: AuditEventInput[] = [];
  const consumers = createOperationsConsumers({
    audit: (_tx, input) => {
      writes.push(input);
      return Promise.resolve();
    },
    systemActors: SYSTEM_ACTORS,
    retention: RETENTION_CLASSES,
  });

  test('one consumer of ACCOUNT_ERASURE_REQUESTED v1 under its registered actor', () => {
    expect(consumers.map((c) => [c.name, c.eventType, c.versions])).toEqual([
      ['operations.erasure-held-report', 'fixora.customer_identity.account_erasure_requested', [1]],
    ]);
    expect(
      SYSTEM_ACTORS.entries.find((e) => e.key === OPERATIONS_HELD_REPORT_CONSUMER),
    ).toMatchObject({ kind: 'consumer', owner: 'FIX-OPS-001' });
  });

  test('a malformed payload throws before any statement', async () => {
    const queries: string[] = [];
    const tx = {
      query: (sql: string) => {
        queries.push(sql);
        return Promise.resolve({ rows: [], rowCount: 1 });
      },
    } as unknown as Transaction;
    const [consumer] = consumers;
    if (consumer === undefined) throw new Error('no consumer');
    await expect(
      consumer.handle(tx, { payload: { intent_id: 'x' } } as unknown as EventEnvelope),
    ).rejects.toThrow(TypeError);
    expect(queries).toEqual([]);
    expect(writes).toEqual([]);
  });

  test('the audit input is the shared record: system actor, action, resource user, the report as after', async () => {
    const tx = {
      query: () => Promise.resolve({ rows: [], rowCount: 1 }),
    } as unknown as Transaction;
    const [consumer] = consumers;
    if (consumer === undefined) throw new Error('no consumer');
    const effect = await consumer.handle(tx, {
      payload: {
        intent_id: intentId,
        generation: 1,
        user_id: userId,
        trigger: 'ACCOUNT_DELETION',
        requested_at: '2026-11-29T12:00:00.000Z',
      },
    } as unknown as EventEnvelope);
    expect(effect).toBe('applied');
    const actor = SYSTEM_ACTORS.entries.find((e) => e.key === OPERATIONS_HELD_REPORT_CONSUMER);
    expect(writes).toEqual([
      {
        actor: { type: 'system', id: actor?.actor_id },
        action: ACCOUNT_ERASURE_HELD_ACTION,
        resource: { type: 'user', id: userId },
        after: operationsHeldReport(RETENTION_CLASSES, { intentId, generation: 1 }),
      },
    ]);
    expect(Object.keys(writes[0] ?? {}).sort()).toEqual(['action', 'actor', 'after', 'resource']);
  });

  test('an upper-case user id is written lower-case as the audit resource id', async () => {
    writes.length = 0;
    const tx = {
      query: () => Promise.resolve({ rows: [], rowCount: 1 }),
    } as unknown as Transaction;
    const [consumer] = consumers;
    if (consumer === undefined) throw new Error('no consumer');
    await consumer.handle(tx, {
      payload: {
        intent_id: intentId.toUpperCase(),
        generation: 1,
        user_id: userId.toUpperCase(),
        trigger: 'ACCOUNT_DELETION',
        requested_at: '2026-11-29T12:00:00.000Z',
      },
    } as unknown as EventEnvelope);
    expect(writes.map((w) => w.resource)).toEqual([{ type: 'user', id: userId }]);
    expect((writes[0]?.after as { intent_id?: string } | undefined)?.intent_id).toBe(intentId);
  });
});
