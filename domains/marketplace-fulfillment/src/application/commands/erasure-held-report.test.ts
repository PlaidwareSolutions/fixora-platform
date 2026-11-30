import type { EventEnvelope } from '@fixora/event-types';
import { RETENTION_CLASSES, type RetentionRegistry } from '@fixora/platform-retention';
import { describe, expect, test } from 'vitest';

import {
  ACCOUNT_ERASURE_HELD_ACTION,
  ACCOUNT_ERASURE_HELD_REPORT,
  ERASURE_HELD_REPORT_CONSUMER,
  ERASURE_HELD_REPORT_INTENT_CLAIM,
  erasureRequestFactsOf,
  heldReportSummary,
  intentClaimKey,
  fulfillmentHeldTables,
} from './erasure-held-report.js';

/**
 * G-FUL-DEL-1 (reporting half; the G-SVC-DEL-1 plan section 2 shape, shared with Service Execution
 * and Operations): the report body is pinned whole, so a dropped table, an added key or a value taken
 * from elsewhere fails here; the list is the registry's; a malformed payload is refused.
 */
const RET_01 = 'OD-FUL-RET-01 period (founder with counsel; FD-14, OD-W5-11, G-FUL-DEL-1)';
const held = (table: string, retentionClass: string, blockedBy = RET_01) => ({
  table: `fulfillment.${table}`,
  retention_class: retentionClass,
  disposition: 'HELD',
  blocked_by: blockedBy,
});

const FACTS = Object.freeze({
  intentId: '6f4e3d3c-2e1a-4c91-8a4d-000000007001',
  generation: 2,
  userId: '4d2c1b1a-0c9e-4a7f-8e2b-000000004001',
});

const envelopeOf = (payload: unknown): EventEnvelope =>
  ({
    event_id: '0f6a9a3e-6c2b-4f0e-9b1a-000000004273',
    event_type: 'fixora.customer_identity.account_erasure_requested',
    event_version: 1,
    payload,
  }) as unknown as EventEnvelope;

const PAYLOAD = Object.freeze({
  intent_id: FACTS.intentId,
  generation: FACTS.generation,
  user_id: FACTS.userId,
  trigger: 'ACCOUNT_DELETION',
  requested_at: '2026-11-12T09:15:00Z',
});

describe('G-FUL-DEL-1: the Marketplace Fulfillment held report', () => {
  test('the report body is exactly the shared shape over the 12 registry tables, in registry order', () => {
    expect(heldReportSummary(FACTS)).toEqual({
      report: 'account-erasure-held.v1',
      domain: 'marketplace-fulfillment',
      intent_id: FACTS.intentId,
      generation: 2,
      erased: 0,
      tables: [
        {
          table: 'fulfillment.aggregate_operations',
          retention_class: 'fulfillment-aggregate-operation',
          disposition: 'EXPIRES',
          window: { days: 30 },
        },
        held('service_requests', 'fulfillment-service-request'),
        held('request_availability_windows', 'fulfillment-request-availability-window'),
        held('match_candidates', 'fulfillment-match-candidate'),
        held('job_offers', 'fulfillment-job-offer'),
        held('fulfillment_decisions', 'fulfillment-decision'),
        held('assignments', 'fulfillment-assignment'),
        held('dispatch_attempts', 'fulfillment-dispatch-attempt'),
        held('appointments', 'fulfillment-appointment'),
        held('appointment_reschedules', 'fulfillment-appointment-reschedule'),
        held(
          'eta_records',
          'fulfillment-eta-record',
          `OD-W4-06 (option A for the alpha, founder round 31: nothing is written) and ${RET_01}`,
        ),
        held(
          'technician_operational_locations',
          'fulfillment-technician-operational-location',
          `OD-W4-05 (option A for the alpha, founder round 31: nothing is written) and ${RET_01}`,
        ),
      ],
    });
  });

  test('the same inputs give the same body, and it holds no personal value beyond the ids it is given', () => {
    const body = JSON.stringify(heldReportSummary(FACTS));
    expect(JSON.stringify(heldReportSummary(FACTS))).toBe(body);
    expect(body).not.toContain(FACTS.userId);
    expect(body.length).toBeLessThan(16_384);
  });

  test('the list is the registry filtered by owner: values are copied verbatim, an active class reports its window', () => {
    const owned = RETENTION_CLASSES.filter(
      (c) => c.owner === '@fixora/domain-marketplace-fulfillment',
    );
    expect(fulfillmentHeldTables().map((t) => t.table)).toEqual(owned.map((c) => c.table));
    const fake: RetentionRegistry = [
      {
        id: 'fulfillment-fake-deferred',
        owner: '@fixora/domain-marketplace-fulfillment',
        table: 'fulfillment.fake_deferred',
        classification: 'INTERNAL',
        description: 'x',
        status: 'deferred',
        reason: 'r',
        blockedBy: 'SOME-DECISION text',
      },
      {
        id: 'fulfillment-fake-active',
        owner: '@fixora/domain-marketplace-fulfillment',
        table: 'fulfillment.fake_active',
        classification: 'INTERNAL',
        description: 'x',
        status: 'active',
        window: { years: 3 },
        source: 's',
        sourceText: 't',
        operation: 'O',
      },
      ...RETENTION_CLASSES.slice(0, 1),
    ];
    expect(fulfillmentHeldTables(fake)).toEqual([
      {
        table: 'fulfillment.fake_deferred',
        retention_class: 'fulfillment-fake-deferred',
        disposition: 'HELD',
        blocked_by: 'SOME-DECISION text',
      },
      {
        table: 'fulfillment.fake_active',
        retention_class: 'fulfillment-fake-active',
        disposition: 'EXPIRES',
        window: { years: 3 },
      },
    ]);
  });

  test('a registry with no Marketplace Fulfillment class is refused: a report never says nothing is held', () => {
    expect(() =>
      fulfillmentHeldTables(
        RETENTION_CLASSES.filter((c) => !c.owner.includes('marketplace-fulfillment')),
      ),
    ).toThrow(TypeError);
  });

  test('the payload facts are read and checked; a malformed one is a TypeError (the delivery retries)', () => {
    expect(erasureRequestFactsOf(envelopeOf(PAYLOAD))).toEqual(FACTS);
    expect(
      erasureRequestFactsOf(envelopeOf({ ...PAYLOAD, intent_id: FACTS.intentId.toUpperCase() }))
        .intentId,
    ).toBe(FACTS.intentId);
    for (const bad of [
      null,
      'text',
      { ...PAYLOAD, intent_id: 'nope' },
      { ...PAYLOAD, user_id: undefined },
      { ...PAYLOAD, generation: 0 },
      { ...PAYLOAD, generation: 1.5 },
      { ...PAYLOAD, generation: '1' },
    ]) {
      expect(() => erasureRequestFactsOf(envelopeOf(bad)), JSON.stringify(bad)).toThrow(TypeError);
    }
  });

  test('the names and the second claim key: stable per intent and generation, different across them', () => {
    expect(ERASURE_HELD_REPORT_CONSUMER).toBe('marketplace-fulfillment.erasure-held-report');
    expect(ERASURE_HELD_REPORT_INTENT_CLAIM).toBe(
      'marketplace-fulfillment.erasure-held-report.intent',
    );
    expect(ACCOUNT_ERASURE_HELD_ACTION).toBe('account-erasure.held');
    expect(ACCOUNT_ERASURE_HELD_REPORT).toBe('account-erasure-held.v1');
    expect(intentClaimKey(FACTS)).toBe(intentClaimKey({ ...FACTS }));
    expect(intentClaimKey(FACTS)).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    expect(intentClaimKey({ ...FACTS, generation: 3 })).not.toBe(intentClaimKey(FACTS));
    expect(intentClaimKey({ ...FACTS, intentId: FACTS.userId })).not.toBe(intentClaimKey(FACTS));
  });
});
