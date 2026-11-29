import {
  createEquipmentFactConsumer,
  createServiceHistoryConsumers,
} from '@fixora/domain-home-intelligence/application';
import { SERVICE_EVENTS } from '@fixora/domain-service-execution/events';
import { CLAIM_CLOSED, CLAIM_OPENED } from '@fixora/domain-trust-risk/events';
import type { Database } from '@fixora/platform-database';
import { NOOP_TELEMETRY, createLogger, createMemorySink } from '@fixora/platform-observability';
import type { Outbox } from '@fixora/platform-outbox';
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
    outbox: { append: () => Promise.reject(new Error('never appended here')) } as Outbox,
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
