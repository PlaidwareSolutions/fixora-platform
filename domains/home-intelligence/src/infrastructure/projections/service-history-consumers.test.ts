import type { EventEnvelope } from '@fixora/event-types';
import type { Transaction } from '@fixora/platform-database';
import { SYSTEM_ACTORS } from '@fixora/platform-events';
import { describe, expect, test } from 'vitest';

import {
  PART_INSTALLED_CONSUMER,
  SERVICE_OUTCOME_RECORDED_CONSUMER,
  SERVICE_REQUESTED_CONSUMER,
  TECHNICIAN_FINDING_RECORDED_CONSUMER,
  WORK_COMPLETED_CONSUMER,
  createServiceHistoryConsumers,
} from './service-history-consumers.js';

/**
 * FIX-HOME-008 plan D-5 and D-6 without a database: a payload that reached a handler malformed, an
 * id that is not a uuid, an anonymous or unregistered system actor, or a finding of another source
 * type throws before ANY statement (counted on a recording transaction), so nothing is written and
 * the runner retries and records the delivery for an operator. A valid delivery issues exactly one
 * insert into its own `home` table and names no other schema.
 */

const ID = '0b7f2a9e-3c41-4d6a-9e8f-1a2b3c4d5e6f';
const ANONYMOUS = SYSTEM_ACTORS.entries.find((entry) => entry.kind === 'anonymous')?.actor_id ?? '';
const REGISTERED = SYSTEM_ACTORS.entries.find((entry) => entry.kind === 'consumer')?.actor_id ?? '';

function recording(): { tx: Transaction; statements: string[] } {
  const statements: string[] = [];
  const tx = {
    query: (sql: string) => {
      statements.push(sql);
      return Promise.resolve({ rows: [{ id: ID }], rowCount: 1 });
    },
  } as unknown as Transaction;
  return { tx, statements };
}

const PAYLOADS: Record<string, Record<string, unknown>> = {
  [SERVICE_REQUESTED_CONSUMER]: {
    service_request_id: ID,
    requester_user_id: ID,
    property_id: ID,
    diagnostic_case_id: ID,
    trade_code: 'HVAC',
    service_region_id: null,
    state: 'CREATED',
    requested_at: '2026-11-27T10:00:00.000Z',
  },
  [WORK_COMPLETED_CONSUMER]: {
    work_order_id: ID,
    service_request_id: ID,
    assignment_id: ID,
    technician_id: ID,
    technician_completion_id: ID,
    policy_decision_id: null,
    evidence_ids: [],
    completed_at: '2026-11-27T10:00:00.000Z',
  },
  [TECHNICIAN_FINDING_RECORDED_CONSUMER]: {
    finding_id: ID,
    work_order_id: ID,
    technician_id: ID,
    source_type: 'TECHNICIAN_CONFIRMED',
    observed_at: '2026-11-27T10:00:00.000Z',
    supersedes_finding_id: null,
  },
  [PART_INSTALLED_CONSUMER]: {
    installed_part_id: ID,
    work_order_id: ID,
    work_task_id: null,
    quantity: 1,
    technician_id: ID,
    installed_at: '2026-11-27T10:00:00.000Z',
    supersedes_installed_part_id: null,
  },
  [SERVICE_OUTCOME_RECORDED_CONSUMER]: {
    service_outcome_id: ID,
    work_order_id: ID,
    outcome_code: 'RESOLVED',
    supersedes_outcome_id: null,
    recorded_at: '2026-11-27T10:00:00.000Z',
  },
};

const TABLES: Record<string, string> = {
  [SERVICE_REQUESTED_CONSUMER]: 'home.service_request_links',
  [WORK_COMPLETED_CONSUMER]: 'home.service_history_entries',
  [TECHNICIAN_FINDING_RECORDED_CONSUMER]: 'home.service_history_findings',
  [PART_INSTALLED_CONSUMER]: 'home.installed_part_projections',
  [SERVICE_OUTCOME_RECORDED_CONSUMER]: 'home.service_history_outcomes',
};

function envelope(payload: unknown, actor: { type: string; id: string }): EventEnvelope {
  return {
    event_id: '7d1e0c2b-5a4f-4b3e-8c9d-0e1f2a3b4c5d',
    actor_type: actor.type,
    actor_id: actor.id,
    payload,
  } as unknown as EventEnvelope;
}

const USER = { type: 'user', id: '5f4e3d2c-1b0a-4987-8654-3210fedcba98' };
const consumers = createServiceHistoryConsumers();

describe.each(consumers.map((c) => [c.name, c] as const))('%s', (name, consumer) => {
  const valid = PAYLOADS[name] ?? {};

  test('a valid delivery issues one insert into its own table and nothing else', async () => {
    const { tx, statements } = recording();
    expect(await consumer.handle(tx, envelope(valid, USER))).toBe('applied');
    expect(statements).toHaveLength(1);
    expect(statements[0]).toMatch(new RegExp(`^INSERT INTO ${TABLES[name] ?? ''} \\(`));
    expect(statements[0]).not.toMatch(/\b(?:service|fulfillment|identity)\./);
  });

  test.each(
    Object.keys(valid).filter(
      (field) =>
        ![
          'requester_user_id',
          'diagnostic_case_id',
          'trade_code',
          'service_region_id',
          'state',
          'assignment_id',
          'technician_id',
          'policy_decision_id',
          'evidence_ids',
        ].includes(field),
    ),
  )('a payload without %s throws before any statement', async (field) => {
    const { tx, statements } = recording();
    const broken: Record<string, unknown> = { ...valid };
    // a field the consumer reads, missing or of the wrong shape
    broken[field] =
      field.startsWith('supersedes') || field === 'work_task_id' ? 'not-a-uuid' : undefined;
    await expect(consumer.handle(tx, envelope(broken, USER))).rejects.toThrow(TypeError);
    expect(statements).toEqual([]);
  });

  test('an anonymous, an unregistered system or a malformed actor throws before any statement', async () => {
    for (const actor of [
      { type: 'anonymous', id: ANONYMOUS },
      { type: 'system', id: USER.id },
      { type: 'system', id: ANONYMOUS },
      { type: 'user', id: REGISTERED },
      { type: 'user', id: 'not-a-uuid' },
    ]) {
      const { tx, statements } = recording();
      await expect(consumer.handle(tx, envelope(valid, actor))).rejects.toThrow(TypeError);
      expect(statements).toEqual([]);
    }
    const { tx } = recording();
    expect(await consumer.handle(tx, envelope(valid, { type: 'system', id: REGISTERED }))).toBe(
      'applied',
    );
  });
});

test('a finding of another source type and a non-code outcome are refused', async () => {
  const finding = consumers.find((c) => c.name === TECHNICIAN_FINDING_RECORDED_CONSUMER);
  const outcome = consumers.find((c) => c.name === SERVICE_OUTCOME_RECORDED_CONSUMER);
  const part = consumers.find((c) => c.name === PART_INSTALLED_CONSUMER);
  const { tx, statements } = recording();
  await expect(
    finding?.handle(
      tx,
      envelope(
        { ...PAYLOADS[TECHNICIAN_FINDING_RECORDED_CONSUMER], source_type: 'AI_INFERRED' },
        USER,
      ),
    ),
  ).rejects.toThrow(TypeError);
  await expect(
    outcome?.handle(
      tx,
      envelope({ ...PAYLOADS[SERVICE_OUTCOME_RECORDED_CONSUMER], outcome_code: 'fixed it' }, USER),
    ),
  ).rejects.toThrow(TypeError);
  await expect(
    part?.handle(tx, envelope({ ...PAYLOADS[PART_INSTALLED_CONSUMER], quantity: 0 }, USER)),
  ).rejects.toThrow(TypeError);
  expect(statements).toEqual([]);
});
