import { randomUUID } from 'node:crypto';

import type { EventEnvelope } from '@fixora/event-types';
import type { AuditEventInput } from '@fixora/platform-audit';
import type { Transaction } from '@fixora/platform-database';
import { SYSTEM_ACTORS } from '@fixora/platform-events';
import { RETENTION_CLASSES, type RetentionRegistry } from '@fixora/platform-retention';
import { describe, expect, test } from 'vitest';

import {
  ACCOUNT_ERASURE_HELD_ACTION,
  SUPPLY_HELD_REPORT_CONSUMER,
  createSupplyHeldReportConsumer,
  heldReportRequestOf,
  intentClaimKey,
  supplyHeldReport,
} from './erasure-held-report.js';

/**
 * G-SUP-DEL-1 (reporting half): the held report's builder and consumer definition, hermetic. The
 * integration suite proves the row it writes and that no supply row is touched.
 */
const DOCUMENTS = 'OD-W3-09 periods (founder with counsel; counsel annex A-4; FD-14 follow-up F-4)';
const RECORDS =
  'OD-SUP-RET-01 (founder with counsel; FD-14 follow-up F-4; answered together with OD-W3-09, which covers the documents and also names deletion rules for technicians)';
const held = (table: string, retention_class: string, blocked_by: string) => ({
  table: `supply.${table}`,
  retention_class,
  disposition: 'HELD',
  blocked_by,
});
/** Every Supply table in registry order: the key class first (FIX-SUP-004 D-12), then G-SUP-DEL-1's. */
const SUPPLY_TABLES = [
  {
    table: 'supply.aggregate_operations',
    retention_class: 'supply-aggregate-operation',
    disposition: 'EXPIRES',
    window: { days: 30 },
  },
  held('trades', 'supply-trade', RECORDS),
  held('skills', 'supply-skill', RECORDS),
  held('contractors', 'supply-contractor', RECORDS),
  held('technicians', 'supply-technician', RECORDS),
  held('service_profiles', 'supply-service-profile', RECORDS),
  held('technician_skills', 'supply-technician-skill', RECORDS),
  held('equipment_expertise', 'supply-equipment-expertise', RECORDS),
  held('job_preferences', 'supply-job-preference', RECORDS),
  held('minimum_tickets', 'supply-minimum-ticket', RECORDS),
  held('availability', 'supply-availability', RECORDS),
  held('background_checks', 'supply-background-check', DOCUMENTS),
  held('training_records', 'supply-training-record', RECORDS),
  held('service_zones', 'supply-service-zone', RECORDS),
  held('credentials', 'supply-credential', DOCUMENTS),
  held('licenses', 'supply-license', DOCUMENTS),
  held('insurance_policies', 'supply-insurance-policy', DOCUMENTS),
  held('evidence_objects', 'supply-evidence-object', DOCUMENTS),
  held('manual_confirmations', 'supply-manual-confirmation', RECORDS),
  held('eligibility_recalculation_requests', 'supply-eligibility-recalculation-request', RECORDS),
  held('eligibility_decisions', 'supply-eligibility-decision', RECORDS),
  held('contractor_agreement_acceptances', 'supply-contractor-agreement-acceptance', RECORDS),
];

const intentId = randomUUID();
const userId = randomUUID();
const OWNER = '@fixora/domain-marketplace-supply';

describe('G-SUP-DEL-1: the Marketplace Supply held report builder', () => {
  test('the report is exactly the shared shape: every Supply class in registry order, HELD with its blocker or EXPIRES with its window, verbatim', () => {
    expect(supplyHeldReport(RETENTION_CLASSES, { intentId, generation: 2 })).toEqual({
      report: 'account-erasure-held.v1',
      domain: 'marketplace-supply',
      intent_id: intentId,
      generation: 2,
      erased: 0,
      tables: SUPPLY_TABLES,
    });
    expect(SUPPLY_TABLES).toHaveLength(22);
  });

  test('the table list is derived from the registry, not a literal: another owner is never listed', () => {
    const foreign = RETENTION_CLASSES.filter((entry) => entry.owner !== OWNER);
    expect(foreign.length).toBeGreaterThan(0);
    const report = supplyHeldReport(RETENTION_CLASSES, { intentId, generation: 1 });
    for (const entry of foreign) {
      expect(report.tables.map((t) => t.retention_class)).not.toContain(entry.id);
    }
    const [first] = RETENTION_CLASSES.filter((e) => e.owner === OWNER);
    if (first === undefined) throw new Error('no supply class');
    expect(
      supplyHeldReport([first], { intentId, generation: 1 }).tables.map((t) => t.table),
    ).toEqual([first.table]);
  });

  test('a deferred class is HELD with its blocker verbatim (a later registry change needs no code change)', () => {
    const registry: RetentionRegistry = [
      {
        id: 'supply-fixture',
        owner: OWNER,
        table: 'supply.fixture',
        classification: 'INTERNAL',
        description: 'A fixture.',
        status: 'deferred',
        reason: 'fixture',
        blockedBy: 'FIXTURE-BLOCKER',
      },
    ];
    expect(supplyHeldReport(registry, { intentId, generation: 1 }).tables).toEqual([
      {
        table: 'supply.fixture',
        retention_class: 'supply-fixture',
        disposition: 'HELD',
        blocked_by: 'FIXTURE-BLOCKER',
      },
    ]);
  });

  test('no personal or row-level field anywhere: ids and registry codes only', () => {
    const report = supplyHeldReport(RETENTION_CLASSES, { intentId, generation: 1 });
    expect(JSON.stringify(report)).not.toContain(userId);
    expect(Object.keys(report).sort()).toEqual(
      ['domain', 'erased', 'generation', 'intent_id', 'report', 'tables'].sort(),
    );
    for (const entry of report.tables) {
      expect(Object.keys(entry).sort()).toEqual(
        (entry.disposition === 'HELD'
          ? ['blocked_by', 'disposition', 'retention_class', 'table']
          : ['disposition', 'retention_class', 'table', 'window']
        ).sort(),
      );
    }
  });

  test('an empty Supply class set is refused: a report never states that nothing is held', () => {
    const others = RETENTION_CLASSES.filter((e) => e.owner !== OWNER);
    expect(() => supplyHeldReport(others, { intentId, generation: 1 })).toThrow(TypeError);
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

describe('G-SUP-DEL-1: the consumer definition', () => {
  const writes: AuditEventInput[] = [];
  const consumer = createSupplyHeldReportConsumer({
    audit: (_tx, input) => {
      writes.push(input);
      return Promise.resolve();
    },
    systemActors: SYSTEM_ACTORS,
    retention: RETENTION_CLASSES,
  });

  test('one consumer of ACCOUNT_ERASURE_REQUESTED v1 under its registered actor (version 30)', () => {
    expect([consumer.name, consumer.eventType, consumer.versions]).toEqual([
      'marketplace-supply.erasure-held-report',
      'fixora.customer_identity.account_erasure_requested',
      [1],
    ]);
    expect(SYSTEM_ACTORS.entries.find((e) => e.key === SUPPLY_HELD_REPORT_CONSUMER)).toMatchObject({
      kind: 'consumer',
      owner: 'marketplace-supply',
      since: 30,
    });
  });

  test('a malformed payload throws before any statement', async () => {
    const queries: string[] = [];
    const tx = {
      query: (sql: string) => {
        queries.push(sql);
        return Promise.resolve({ rows: [], rowCount: 1 });
      },
    } as unknown as Transaction;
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
    const actor = SYSTEM_ACTORS.entries.find((e) => e.key === SUPPLY_HELD_REPORT_CONSUMER);
    expect(writes).toEqual([
      {
        actor: { type: 'system', id: actor?.actor_id },
        action: ACCOUNT_ERASURE_HELD_ACTION,
        resource: { type: 'user', id: userId },
        after: supplyHeldReport(RETENTION_CLASSES, { intentId, generation: 1 }),
      },
    ]);
    expect(Object.keys(writes[0] ?? {}).sort()).toEqual(['action', 'actor', 'after', 'resource']);
  });
});
