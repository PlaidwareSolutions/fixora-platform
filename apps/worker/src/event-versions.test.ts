import {
  createEquipmentFactConsumer,
  createServiceHistoryConsumers,
} from '@fixora/domain-home-intelligence/application';
import { SERVICE_EVENTS } from '@fixora/domain-service-execution/events';
import { NOOP_TELEMETRY, createLogger, createMemorySink } from '@fixora/platform-observability';
import { describe, expect, test } from 'vitest';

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
