import { RECONCILIATION_EXCEPTION_CREATED } from '@fixora/domain-commerce/events';
import {
  createEquipmentFactConsumer,
  createServiceHistoryConsumers,
} from '@fixora/domain-home-intelligence/application';
import { createOperationsTimeline } from '@fixora/domain-operations/application';
import { SERVICE_EVENTS } from '@fixora/domain-service-execution/events';
import { CLAIM_CLOSED, CLAIM_OPENED } from '@fixora/domain-trust-risk/events';
import type { Database } from '@fixora/platform-database';
import { findRepositoryRoot, loadEventContracts, validateEvent } from '@fixora/platform-events';
import { NOOP_TELEMETRY, createLogger, createMemorySink } from '@fixora/platform-observability';
import { describe, expect, test } from 'vitest';

import { createCommerceWorker } from './commerce-worker.js';

/**
 * FIX-SVC-008 D-5: a consumer composed by `fixora-worker` lists the version its producer publishes,
 * in the same change, because the router records any unlisted version as a contract failure and
 * never applies it (`consumers.ts`). Held here for every Home Intelligence consumer of a Service
 * Execution event: when Service Execution moves an event to a new version, this fails until Home
 * lists it. Both `PART_INSTALLED` consumers also still read version 1 (delivered before the deploy).
 */
const logger = createLogger({
  identity: { service_name: 'fixora-worker', service_version: 'test', environment: 'development' },
  sink: createMemorySink(),
});
const consumers = [
  ...createServiceHistoryConsumers(),
  createEquipmentFactConsumer({
    outbox: { append: () => Promise.reject(new Error('never appended here')) },
    logger,
    telemetry: NOOP_TELEMETRY,
  }),
];

describe('FIX-SVC-008 D-5: Home lists the version Service Execution publishes', () => {
  test('every Home consumer of a Service Execution event lists its published version', () => {
    let checked = 0;
    for (const consumer of consumers) {
      const published = SERVICE_EVENTS.find((event) => event.eventType === consumer.eventType);
      if (published === undefined) continue;
      checked += 1;
      expect(consumer.versions, consumer.name).toContain(published.version);
    }
    // TECHNICIAN_FINDING_RECORDED, WORK_COMPLETED, SERVICE_OUTCOME_RECORDED and two of PART_INSTALLED
    expect(checked).toBe(5);
  });

  test('PART_INSTALLED is published at version 2 and both its consumers read versions 1 and 2', () => {
    const published = SERVICE_EVENTS.find((event) => event.constant === 'PART_INSTALLED');
    expect(published?.version).toBe(2);
    const partConsumers = consumers.filter(
      (consumer) => consumer.eventType === published?.eventType,
    );
    expect(partConsumers.map((consumer) => consumer.name).sort()).toEqual([
      'home-intelligence.part-installed',
      'home-intelligence.part-installed-equipment-facts',
    ]);
    for (const consumer of partConsumers) {
      expect([...consumer.versions].sort(), consumer.name).toEqual([1, 2]);
    }
  });
});

/**
 * FIX-RISK-009 withdrawal plan, Part A (founder round 31, OD-RISK-009-05 option A): Commerce's
 * claim consumers list the version Trust & Risk publishes, and `commerce.claim-closed` reads both
 * versions of `CLAIM_CLOSED` before the producer moves to version 2 (Part B), so a worker deployed
 * with Part A applies either. The consumers are composed as the worker composes them (the versions
 * the router and the redispatch sweep read) and are only listed here.
 */
describe('FIX-RISK-009 withdrawal: Commerce lists the CLAIM_CLOSED versions', () => {
  // composed as fixora-worker composes it; nothing here opens a connection or appends an event
  const commerce = createCommerceWorker({
    database: {} as Database,
    logger,
    telemetry: NOOP_TELEMETRY,
    outbox: { append: () => Promise.reject(new Error('never appended here')) },
  }).consumers;
  const consumerOf = (eventType: string) => commerce.filter((c) => c.eventType === eventType);

  test('each claim consumer lists the version Trust & Risk publishes', () => {
    for (const published of [CLAIM_OPENED, CLAIM_CLOSED]) {
      const [consumer, ...more] = consumerOf(published.eventType);
      expect(more).toEqual([]);
      expect(consumer?.versions, published.constant).toContain(published.version);
    }
  });

  test('commerce.claim-closed reads versions 1 and 2, before and after the producer moves', () => {
    const [consumer] = consumerOf(CLAIM_CLOSED.eventType);
    expect(consumer?.name).toBe('commerce.claim-closed');
    expect([...(consumer?.versions ?? [])].sort()).toEqual([1, 2]);
  });
});

/**
 * G-COM-004-9: the Operations timeline reads both versions of the reconciliation exception before
 * Commerce publishes version 2 (`docs/implementation/G-COM-004-9-plan.md` section 6).
 */
describe('G-COM-004-9: Operations lists the RECONCILIATION_EXCEPTION_CREATED versions', () => {
  test('its one consumer reads versions 1 and 2, and so the version Commerce publishes', () => {
    const readers = createOperationsTimeline().consumers.filter(
      (c) => c.eventType === RECONCILIATION_EXCEPTION_CREATED.eventType,
    );
    expect(readers.map((c) => c.name)).toEqual([
      'ops-timeline.commerce.reconciliation_exception_created',
    ]);
    expect([...(readers[0]?.versions ?? [])]).toEqual([1, 2]);
    expect(readers[0]?.versions).toContain(RECONCILIATION_EXCEPTION_CREATED.version);
  });

  const contracts = loadEventContracts({ repositoryRoot: findRepositoryRoot(process.cwd()) ?? '' });
  const version2 = contracts.byType
    .get(RECONCILIATION_EXCEPTION_CREATED.eventType)
    ?.versions.get(2);
  const example = version2?.examples[0] as Record<string, unknown>;
  const { payment_id: paymentId, ...withoutPayment } = example.payload as Record<string, unknown>;
  const valid = (payload: Record<string, unknown>) =>
    validateEvent(contracts, { ...example, payload }).ok;

  test('version 2: an unmatched report never names a payment; any other kind may name one or none', () => {
    const matched = ['PROVIDER_OUTCOME_UNKNOWN', 'PROVIDER_ANSWER_CONFLICT', 'DISPUTE_OPENED'];
    const subjects = ['AUTHORIZATION', 'CAPTURE', 'REFUND', 'DISPUTE', 'PAYOUT'];
    for (const kind of [...matched, ...subjects.map((s) => `UNMATCHED_${s}`)]) {
      expect(valid({ ...withoutPayment, kind, payment_id: null }), kind).toBe(true);
      expect(valid({ ...withoutPayment, kind, payment_id: paymentId }), kind).toBe(
        matched.includes(kind),
      );
    }
  });

  test('version 2 carries a difference of either sign, and has an example of a negative one', () => {
    const minors = (version2?.examples ?? []).map(
      (e) =>
        (e as { payload: { difference: { amount_minor: number } } }).payload.difference
          .amount_minor,
    );
    expect(Math.min(...minors)).toBeLessThan(0);
    for (const minor of [-2_500, 0, 2_500]) {
      const difference = { amount_minor: minor, currency: 'USD' };
      expect(valid({ ...withoutPayment, payment_id: null, difference }), String(minor)).toBe(true);
    }
  });

  test('version 2 states the payment, as an identifier or null, and lets nothing else in', () => {
    expect(valid(withoutPayment)).toBe(false);
    expect(valid({ ...withoutPayment, payment_id: 'pi_123' })).toBe(false);
    expect(valid({ ...withoutPayment, payment_id: null, kind: 'SOMETHING_ELSE' })).toBe(false);
    expect(valid({ ...withoutPayment, payment_id: null, provider_reference: 're_1' })).toBe(false);
  });
});
