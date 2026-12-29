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
      'WORK_STARTS',
      // FIX-SVC-006 (review m2): the cross-domain facade
      // FIX-TECH-013: the completed work of named technician rows (Commerce's earnings read)
      'createServiceExecutionCompletedWork',
      'createServiceExecutionFacade',
      // FIX-COM-005 box 4: the photos and parts of one job (the staff decision about a kept hold)
      'createServiceExecutionJobRecords',
      // G-FUL-002-1: how far the work of a request is (the staff ending of a visit)
      'createServiceExecutionVisitWork',
      // FIX-CON-009: the work-order counts of the contractor job report
      'createServiceExecutionWorkOrderCounts',
    ]);
  });

  test('the source names no repository, row, SQL, Transaction or infrastructure module', () => {
    expect(strip('./public.ts')).not.toMatch(
      /Repository|Transaction|infrastructure|\bRow\b|\.sql\b|platform-database/,
    );
  });

  // FIX-SVC-006 (OD-W6-04 option A): the technician-confirmed price is the one money type the
  // facade exports, as the opaque ScopePrice; no payment, amount, object key or bucket
  test('the source exports no payment, amount, object key or bucket name; the price only as ScopePrice', () => {
    expect(strip('./public.ts')).not.toMatch(/Payment|Amount|ObjectKey|Bucket/);
    expect([...strip('./public.ts').matchAll(/\w*Price\w*/g)].map((m) => m[0]).sort()).toEqual([
      'ScopePrice',
      'ScopePriceLine',
    ]);
  });

  test('FIX-SVC-002 publishes the DTOs as types only: no runtime mapper leaves the package', () => {
    expect(strip('./public.ts')).toMatch(
      /export type \{[^}]*WorkOrderDto[^}]*\} from '\.\.\/domain\/aggregates\/dto\.js'/,
    );
    expect(strip('./public.ts')).not.toMatch(/\bto[A-Z][A-Za-z]*Dto\b/);
  });

  test('FIX-SVC-004: the events entry exports the eighteen identities of section 9, the producer, the aggregates and the consumed types; constants only', async () => {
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
      // G-COM-004-1 step 1 (owner decision 2026-12-24)
      'WORK_ORDER_CANCELLED',
      // G-FUL-002-1 step 3
      'WORK_STOPPED_UNFINISHED',
      'WORK_COMPLETED_IN_ENDED_VISIT',
    ]);
    // FIX-SVC-006 (W6-C4): the two scope events are published at version 2, version 1 retired;
    // FIX-SVC-008 (D-3): PART_INSTALLED too
    const priced = ['SCOPE_CONFIRMED', 'SCOPE_CHANGE_APPROVED', 'PART_INSTALLED'];
    for (const e of events.SERVICE_EVENTS) {
      expect(e.eventType).toBe(`fixora.service_execution.${e.constant.toLowerCase()}`);
      expect(e.version, e.constant).toBe(priced.includes(e.constant) ? 2 : 1);
    }
    expect(events.RETIRED_SERVICE_EVENTS.map((e) => [e.constant, e.version])).toEqual([
      ['SCOPE_CONFIRMED', 1],
      ['SCOPE_CHANGE_APPROVED', 1],
      ['PART_INSTALLED', 1],
    ]);
    expect(Object.keys(events).sort()).toEqual(
      [
        ...events.SERVICE_EVENTS.map((e) => e.constant),
        'SERVICE_EVENTS',
        'RETIRED_SERVICE_EVENTS',
        'SERVICE_PRODUCER',
        'SERVICE_AGGREGATES',
        'TECHNICIAN_ASSIGNED_EVENT_TYPE',
        'TECHNICIAN_ARRIVED_EVENT_TYPE',
        // G-FUL-002-1 step 3: work that stopped before it was completed
        'APPOINTMENT_CANCELLED_EVENT_TYPE',
        // G-SVC-DEL-1: the held report's trigger
        'ACCOUNT_ERASURE_REQUESTED_EVENT_TYPE',
      ].sort(),
    );
    expect(events.SERVICE_PRODUCER).toBe('service-execution');
  });
});
