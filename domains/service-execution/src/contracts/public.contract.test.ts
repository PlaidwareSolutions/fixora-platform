import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import * as publicContract from './public.js';

const strip = (file: string): string =>
  readFileSync(fileURLToPath(new URL(file, import.meta.url)), 'utf8').replace(
    /\/\*[\s\S]*?\*\//g,
    '',
  );

describe('FIX-SVC-001 public contract surface (AC-3, AC-4)', () => {
  test('the runtime exports are the closed vocabularies and nothing else', () => {
    expect(Object.keys(publicContract).sort()).toEqual([
      'EVIDENCE_KINDS',
      'EVIDENCE_PROCESSING_STATUSES',
      'FINDING_SOURCE_TYPES',
      'SCOPE_CHANGE_STATUSES',
      'WORK_ORDER_STATES',
    ]);
  });

  test('the source names no repository, row, SQL, Transaction or infrastructure module', () => {
    expect(strip('./public.ts')).not.toMatch(
      /Repository|Transaction|infrastructure|\bRow\b|\.sql\b|platform-database/,
    );
  });

  test('the source exports no price, payment, object key or bucket name', () => {
    expect(strip('./public.ts')).not.toMatch(/Price|Payment|Amount|ObjectKey|Bucket/);
  });

  test('FIX-SVC-002 publishes the DTOs as types only: no runtime mapper leaves the package', () => {
    expect(strip('./public.ts')).toMatch(
      /export type \{[^}]*WorkOrderDto[^}]*\} from '\.\.\/domain\/aggregates\/dto\.js'/,
    );
    expect(strip('./public.ts')).not.toMatch(/\bto[A-Z][A-Za-z]*Dto\b/);
  });

  test('FIX-SVC-004: the events entry exports the fifteen identities of section 9, the producer, the aggregates and the two consumed types; constants only', async () => {
    const events = await import('./events.js');
    expect(events.SERVICE_EVENTS.map((e) => e.constant)).toEqual([
      'WORK_ORDER_CREATED',
      'WORK_ORDER_ACCEPTED',
      'TECHNICIAN_FINDING_RECORDED',
      'SCOPE_CONFIRMED',
      'SCOPE_CHANGE_REQUESTED',
      'SCOPE_CHANGE_APPROVED',
      'SCOPE_CHANGE_REJECTED',
      'WORK_STARTED',
      'WORK_TASK_COMPLETED',
      'PART_INSTALLED',
      'COMPLETION_EVIDENCE_ATTACHED',
      'WORK_COMPLETED',
      'CUSTOMER_SIGNED_OFF',
      'SERVICE_OUTCOME_RECORDED',
      'WORK_ORDER_CLOSED',
    ]);
    for (const e of events.SERVICE_EVENTS) {
      expect(e.eventType).toBe(`fixora.service_execution.${e.constant.toLowerCase()}`);
      expect(e.version).toBe(1);
    }
    expect(Object.keys(events).sort()).toEqual(
      [
        ...events.SERVICE_EVENTS.map((e) => e.constant),
        'SERVICE_EVENTS',
        'SERVICE_PRODUCER',
        'SERVICE_AGGREGATES',
        'TECHNICIAN_ASSIGNED_EVENT_TYPE',
        'TECHNICIAN_ARRIVED_EVENT_TYPE',
      ].sort(),
    );
    expect(events.SERVICE_PRODUCER).toBe('service-execution');
  });
});
