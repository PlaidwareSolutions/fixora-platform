import { createLogger, createMemorySink, createTelemetry } from '@fixora/platform-observability';
import { createMemoryExporter } from '@fixora/platform-observability/testing';
import type { OutboxHealth } from '@fixora/platform-outbox';
import type { QueueDepth } from '@fixora/platform-queues';
import { describe, expect, test, vi } from 'vitest';

import { singleFlightSampler, tickRecorder, workflowHealthSampler } from './telemetry.js';

describe('the worker dispatch instruments (FIX-OBS-002 D7)', () => {
  test('each tick records published, failed and parked counts with the worker identity', () => {
    const exporter = createMemoryExporter();
    const identity = {
      service_name: 'fixora-worker',
      service_version: 'build-3',
      environment: 'staging',
    } as const;
    const record = tickRecorder(createTelemetry({ identity, exporter }));
    record({ claimed: 5, published: 3, failed: 1, parked: 1, latenciesMs: [40, 0, 1_250] });
    record({ claimed: 0, published: 0, failed: 0, parked: 0, latenciesMs: [] }); // idle: nothing recorded
    expect(exporter.records.map((r) => (r.kind === 'metric' ? [r.name, r.value] : []))).toEqual([
      ['outbox.dispatch.published', 3],
      ['outbox.dispatch.failed', 1],
      ['outbox.dispatch.parked', 1],
      ['outbox.dispatch.latency', 40], // FIX-OBS-003 D3: one point per published event
      ['outbox.dispatch.latency', 0],
      ['outbox.dispatch.latency', 1_250],
    ]);
    expect(exporter.records.every((r) => r.resource.service_name === 'fixora-worker')).toBe(true);
  });
});

const identity = {
  service_name: 'fixora-worker',
  service_version: 'build-3',
  environment: 'staging',
} as const;
const HEALTH: OutboxHealth = {
  pending: 4,
  parked: 1,
  oldestPendingRecordedAt: new Date('2026-11-01T11:59:30.000Z'),
  openFailures: 2,
};
const DEPTH: readonly QueueDepth[] = [
  {
    queue: 'core-jobs',
    counts: { waiting: 3, prioritized: 0, 'waiting-children': 0, active: 1, delayed: 0, failed: 0 },
  },
];
const now = () => new Date('2026-11-01T12:00:00.000Z');

describe('the workflow health sampler (FIX-OBS-003 D5)', () => {
  test('records the outbox and queue gauges with the worker identity', async () => {
    const exporter = createMemoryExporter();
    const sampler = workflowHealthSampler({
      telemetry: createTelemetry({ identity, exporter }),
      readOutbox: () => Promise.resolve(HEALTH),
      readQueues: () => Promise.resolve(DEPTH),
      readTimeoutMs: 1_000,
      logger: createLogger({ identity, sink: createMemorySink() }),
      now,
    });
    sampler.sample();
    await sampler.drain();
    const points = exporter.records.map((r) =>
      r.kind === 'metric' ? [r.instrument, r.name, r.value, r.labels] : [],
    );
    expect(points).toEqual([
      ['gauge', 'outbox.backlog.pending', 4, {}],
      ['gauge', 'outbox.backlog.parked', 1, {}],
      ['gauge', 'outbox.backlog.oldest_age', 30_000, {}],
      ['gauge', 'jobs.failures.open', 2, {}],
      ['gauge', 'queue.jobs', 3, { queue: 'core-jobs', state: 'waiting' }],
      ['gauge', 'queue.jobs', 0, { queue: 'core-jobs', state: 'prioritized' }],
      ['gauge', 'queue.jobs', 0, { queue: 'core-jobs', state: 'waiting-children' }],
      ['gauge', 'queue.jobs', 1, { queue: 'core-jobs', state: 'active' }],
      ['gauge', 'queue.jobs', 0, { queue: 'core-jobs', state: 'delayed' }],
      ['gauge', 'queue.jobs', 0, { queue: 'core-jobs', state: 'failed' }],
    ]);
    expect(exporter.records.every((r) => r.resource.service_name === 'fixora-worker')).toBe(true);
  });

  test('no pending event is an age of 0; each read runs once at a time', async () => {
    const exporter = createMemoryExporter();
    let reads = 0;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const sampler = workflowHealthSampler({
      telemetry: createTelemetry({ identity, exporter }),
      readOutbox: async () => {
        reads += 1;
        await gate;
        return { ...HEALTH, oldestPendingRecordedAt: null };
      },
      readQueues: () => Promise.resolve([]),
      readTimeoutMs: 1_000,
      logger: createLogger({ identity, sink: createMemorySink() }),
      now,
    });
    sampler.sample();
    sampler.sample(); // still running: skipped
    release();
    await sampler.drain();
    expect(reads).toBe(1);
    const age = exporter.records.find(
      (r) => r.kind === 'metric' && r.name === 'outbox.backlog.oldest_age',
    );
    expect(age).toMatchObject({ value: 0 });
  });

  test('a failed read still records the other, is logged once by its code, and once on recovery', async () => {
    const exporter = createMemoryExporter();
    const sink = createMemorySink();
    let outboxUp = false;
    const sampler = workflowHealthSampler({
      telemetry: createTelemetry({ identity, exporter }),
      readOutbox: () =>
        outboxUp
          ? Promise.resolve(HEALTH)
          : Promise.reject(new Error('connect ECONNREFUSED 10.0.0.7:5432')),
      readQueues: () => Promise.resolve(DEPTH),
      readTimeoutMs: 1_000,
      logger: createLogger({ identity, sink }),
      now,
    });
    for (let i = 0; i < 3; i += 1) {
      sampler.sample();
      await sampler.drain();
    }
    outboxUp = true;
    sampler.sample();
    await sampler.drain();
    const queuePoints = exporter.records.filter(
      (r) => r.kind === 'metric' && r.name === 'queue.jobs',
    );
    expect(queuePoints).toHaveLength(24); // six states on each of the four samples
    expect(sink.records.map((r) => [r.level, r.message, r.read, r.error_code])).toEqual([
      ['warn', 'workflow health sample failed', 'outbox', 'INTERNAL_UNEXPECTED'],
      ['info', 'workflow health sample recovered', 'outbox', undefined],
    ]);
    expect(JSON.stringify(sink.records)).not.toContain('10.0.0.7');
  });

  test('a hung read is bounded: the other read still records, drain resolves, the failure is logged', async () => {
    vi.useFakeTimers();
    try {
      const exporter = createMemoryExporter();
      const sink = createMemorySink();
      let queueReads = 0;
      const sampler = workflowHealthSampler({
        telemetry: createTelemetry({ identity, exporter }),
        readOutbox: () => Promise.resolve(HEALTH),
        readQueues: () => {
          queueReads += 1;
          return new Promise<never>(() => undefined); // Redis gone: never settles
        },
        readTimeoutMs: 2_000,
        logger: createLogger({ identity, sink }),
        now,
      });
      sampler.sample();
      await vi.advanceTimersByTimeAsync(10);
      sampler.sample(); // the outbox read runs again; the hung queue read is not doubled
      await vi.advanceTimersByTimeAsync(10);
      expect(queueReads).toBe(1);
      expect(
        exporter.records.filter((r) => r.kind === 'metric' && r.name === 'outbox.backlog.pending'),
      ).toHaveLength(2);
      const drained = sampler.drain();
      await vi.advanceTimersByTimeAsync(2_000);
      await drained;
      expect(sink.records.map((r) => [r.message, r.read])).toEqual([
        ['workflow health sample failed', 'queues'],
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  test('a telemetry fault is not a read failure; a bad bound is refused', async () => {
    const sink = createMemorySink();
    const throwing = createTelemetry({ identity, exporter: createMemoryExporter() });
    const sampler = workflowHealthSampler({
      telemetry: {
        ...throwing,
        gauge: () => ({
          set: () => {
            throw new TypeError('bad label');
          },
        }),
      },
      readOutbox: () => Promise.resolve(HEALTH),
      readQueues: () => Promise.resolve(DEPTH),
      readTimeoutMs: 1_000,
      logger: createLogger({ identity, sink }),
    });
    sampler.sample();
    await sampler.drain();
    expect(sink.records).toEqual([]);
    for (const readTimeoutMs of [0, -1, 1.5, Number.NaN]) {
      expect(() =>
        workflowHealthSampler({
          telemetry: throwing,
          readOutbox: () => Promise.resolve(HEALTH),
          readQueues: () => Promise.resolve(DEPTH),
          readTimeoutMs,
          logger: createLogger({ identity, sink }),
        }),
      ).toThrow(TypeError);
    }
  });
});

describe('the single-flight sampler of the Trust & Risk placeholder gauge (FIX-RISK-002 D19)', () => {
  test('one run at a time; drain waits for it; a rejection or a synchronous throw is logged by its code', async () => {
    const sink = createMemorySink();
    const logger = createLogger({ identity, sink });
    let release: () => void = () => undefined;
    let runs = 0;
    const sampler = singleFlightSampler({
      name: 'policy-health',
      run: () => {
        runs += 1;
        return new Promise<void>((resolve) => {
          release = resolve;
        });
      },
      logger,
    });
    sampler.sample();
    sampler.sample(); // still in flight: not started again
    expect(runs).toBe(1);
    let drained = false;
    const draining = sampler.drain().then(() => {
      drained = true;
    });
    await Promise.resolve();
    expect(drained).toBe(false);
    release();
    await draining;
    expect(drained).toBe(true);
    sampler.sample();
    expect(runs).toBe(2);
    release();
    await sampler.drain();
    expect(sink.records).toEqual([]);

    const failing = singleFlightSampler({
      name: 'policy-health',
      run: () => Promise.reject(new TypeError('secret-free failure')),
      logger,
    });
    failing.sample();
    await failing.drain();
    const throwing = singleFlightSampler({
      name: 'policy-health',
      run: () => {
        throw new RangeError('thrown at once');
      },
      logger,
    });
    expect(() => {
      throwing.sample();
    }).not.toThrow();
    await throwing.drain();
    expect(sink.records.map((record) => [record.message, record.sample, record.level])).toEqual([
      ['fixora-worker sample failed', 'policy-health', 'error'],
      ['fixora-worker sample failed', 'policy-health', 'error'],
    ]);
  });
});
