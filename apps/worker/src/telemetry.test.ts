import { createTelemetry } from '@fixora/platform-observability';
import { createMemoryExporter } from '@fixora/platform-observability/testing';
import { describe, expect, test } from 'vitest';

import { tickRecorder } from './telemetry.js';

describe('the worker dispatch instruments (FIX-OBS-002 D7)', () => {
  test('each tick records published, failed and parked counts with the worker identity', () => {
    const exporter = createMemoryExporter();
    const identity = {
      service_name: 'fixora-worker',
      service_version: 'build-3',
      environment: 'staging',
    } as const;
    const record = tickRecorder(createTelemetry({ identity, exporter }));
    record({ claimed: 5, published: 3, failed: 1, parked: 1 });
    record({ claimed: 0, published: 0, failed: 0, parked: 0 }); // idle: nothing recorded
    expect(exporter.records.map((r) => (r.kind === 'metric' ? [r.name, r.value] : []))).toEqual([
      ['outbox.dispatch.published', 3],
      ['outbox.dispatch.failed', 1],
      ['outbox.dispatch.parked', 1],
    ]);
    expect(exporter.records.every((r) => r.resource.service_name === 'fixora-worker')).toBe(true);
  });
});
