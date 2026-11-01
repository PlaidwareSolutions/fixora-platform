import { AppError, defineError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import { runWithContext } from './async-context.js';
import { createLogger } from './logger.js';
import { createMemorySink } from './sinks.js';
import {
  NOOP_EXPORTER,
  createLogExporter,
  createTelemetry,
  defineCounter,
  defineGauge,
  defineHistogram,
} from './telemetry.js';
import { createMemoryExporter } from './testing.js';

const identity = {
  service_name: 'fixora-api',
  service_version: 'build-42',
  environment: 'staging',
} as const;
const REQUESTS = defineCounter({
  name: 'http.server.requests',
  unit: '1',
  description: 'Requests answered',
  labels: ['operation', 'method', 'status_class'],
});
const DURATION = defineHistogram({
  name: 'http.server.duration',
  unit: 'ms',
  description: 'Time to answer',
  labels: ['operation'],
});
const CONTEXT = {
  correlation_id: 'c0ffee00-0000-4000-8000-000000000001',
  request_id: 'c0ffee00-0000-4000-8000-000000000002',
};

describe('instrument definitions (D3)', () => {
  test('a dotted name, a known unit, a description and declared label keys; identifiers are refused as labels', () => {
    expect(REQUESTS).toMatchObject({ kind: 'counter', name: 'http.server.requests', unit: '1' });
    const bad = [
      { name: 'requests', unit: '1', description: 'x', labels: [] },
      { name: 'http.Requests', unit: '1', description: 'x', labels: [] },
      { name: 'http.requests', unit: 'seconds', description: 'x', labels: [] },
      { name: 'http.requests', unit: '1', description: ' ', labels: [] },
      { name: 'http.requests', unit: '1', description: 'x', labels: ['user_id'] },
      { name: 'http.requests', unit: '1', description: 'x', labels: ['id'] },
      { name: 'http.requests', unit: '1', description: 'x', labels: ['route', 'route'] },
    ];
    for (const input of bad)
      expect(() => defineCounter(input as never), JSON.stringify(input)).toThrow(TypeError);
  });
});

describe('records (AC-01, D2)', () => {
  test('the test exporter receives service, version and environment with the request correlation', async () => {
    const exporter = createMemoryExporter();
    const telemetry = createTelemetry({ identity, exporter });
    await runWithContext(CONTEXT, async () => {
      telemetry
        .counter(REQUESTS)
        .add(1, { operation: 'getApiRoot', method: 'GET', status_class: '2xx' });
      telemetry.histogram(DURATION).record(12.5, { operation: 'getApiRoot' });
      await Promise.resolve();
    });
    expect(exporter.records).toEqual([
      {
        kind: 'metric',
        instrument: 'counter',
        name: 'http.server.requests',
        unit: '1',
        value: 1,
        labels: { operation: 'getApiRoot', method: 'GET', status_class: '2xx' },
        resource: identity,
        ...CONTEXT,
      },
      {
        kind: 'metric',
        instrument: 'histogram',
        name: 'http.server.duration',
        unit: 'ms',
        value: 12.5,
        labels: { operation: 'getApiRoot' },
        resource: identity,
        ...CONTEXT,
      },
    ]);
  });

  test('an undeclared label, a value outside the grammar or a negative count is refused', () => {
    const telemetry = createTelemetry({ identity, exporter: NOOP_EXPORTER });
    const counter = telemetry.counter(REQUESTS);
    expect(() => {
      counter.add(1, { route: '/x' });
    }).toThrow(TypeError);
    expect(() => {
      counter.add(1, { method: 'GET /api/v1/users/42 with spaces' });
    }).toThrow(TypeError);
    expect(() => {
      counter.add(-1);
    }).toThrow(TypeError);
    expect(() => telemetry.histogram(REQUESTS)).toThrow(TypeError);
  });

  test('spans nest through the async context, time the work and record a failure by its code', async () => {
    const exporter = createMemoryExporter();
    let clock = 0;
    const telemetry = createTelemetry({ identity, exporter, now: () => clock });
    const failure = new AppError(
      defineError({
        code: 'TEST_BROKEN',
        category: 'INTERNAL',
        status: 500,
        retryable: false,
        message: 'Broken.',
        owner: 'TEST',
      }),
    );
    await runWithContext(CONTEXT, () =>
      telemetry.span('http.request', async () => {
        clock = 5;
        await telemetry.span('database.query', () => {
          clock = 8;
          return Promise.resolve();
        });
        await expect(telemetry.span('provider.call', () => Promise.reject(failure))).rejects.toBe(
          failure,
        );
        clock = 10;
      }),
    );
    const [inner, failed, outer] = exporter.records as unknown as Record<string, unknown>[];
    expect(outer).toMatchObject({
      kind: 'span',
      name: 'http.request',
      status: 'ok',
      duration_ms: 10,
      ...CONTEXT,
      resource: identity,
    });
    expect(outer?.parent_span_id).toBeUndefined();
    expect(inner).toMatchObject({
      name: 'database.query',
      parent_span_id: outer?.span_id,
      duration_ms: 3,
    });
    expect(failed).toMatchObject({
      name: 'provider.call',
      status: 'error',
      error_code: 'TEST_BROKEN',
      parent_span_id: outer?.span_id,
    });
  });

  test('an error report carries the taxonomy facts only: no message, cause or stack (D5)', () => {
    const exporter = createMemoryExporter();
    const telemetry = createTelemetry({ identity, exporter });
    telemetry.reportError(
      new Error('connect ECONNREFUSED 10.0.0.5 password=hunter2', { cause: 'secret cause' }),
      {
        operation: 'api.request',
      },
    );
    expect(exporter.records).toMatchObject([
      {
        kind: 'error',
        operation: 'api.request',
        error_code: 'INTERNAL_UNEXPECTED',
        category: 'INTERNAL',
        status: 500,
        retryable: false,
        resource: identity,
      },
    ]);
    const text = JSON.stringify(exporter.records);
    expect(() => {
      telemetry.reportError(new Error('x'), { operation: 'orders/123 for alice@example.com' });
    }).toThrow(TypeError);
    for (const secret of ['10.0.0.5', 'hunter2', 'secret cause', 'Error:'])
      expect(text).not.toContain(secret);
  });
});

describe('exporters (D6)', () => {
  test('an exporter that throws never fails the observed operation', async () => {
    const telemetry = createTelemetry({
      identity,
      exporter: {
        export: () => {
          throw new Error('vendor down');
        },
      },
    });
    expect(() => {
      telemetry.counter(REQUESTS).add();
    }).not.toThrow();
    expect(await telemetry.span('work', () => Promise.resolve(7))).toBe(7);
  });

  test('the log exporter writes each record as a debug line, without repeating the identity', () => {
    const sink = createMemorySink();
    const logger = createLogger({ identity, sink, level: 'debug' });
    const telemetry = createTelemetry({ identity, exporter: createLogExporter(logger) });
    telemetry.counter(REQUESTS).add(1, { method: 'GET' });
    expect(sink.records).toHaveLength(1);
    expect(sink.records[0]).toMatchObject({
      level: 'debug',
      message: 'telemetry metric',
      component: 'telemetry',
      name: 'http.server.requests',
      value: 1,
    });
    const quiet = createMemorySink();
    createTelemetry({
      identity,
      exporter: createLogExporter(createLogger({ identity, sink: quiet })),
    })
      .counter(REQUESTS)
      .add();
    expect(quiet.records).toEqual([]); // info level: nothing is written
  });
});

describe('gauges (FIX-OBS-003 D1)', () => {
  test('a level is set with its labels and the identity; the kind is checked', () => {
    const exporter = createMemoryExporter();
    const telemetry = createTelemetry({ identity, exporter });
    const BACKLOG = defineGauge({
      name: 'outbox.backlog.pending',
      unit: '1',
      description: 'Rows still due or retrying',
      labels: [],
    });
    telemetry.gauge(BACKLOG).set(7);
    telemetry.gauge(BACKLOG).set(0);
    expect(
      exporter.records.map((r) => (r.kind === 'metric' ? [r.instrument, r.value] : [])),
    ).toEqual([
      ['gauge', 7],
      ['gauge', 0],
    ]);
    expect(() => telemetry.gauge(REQUESTS)).toThrow(TypeError);
    expect(() => {
      telemetry.gauge(BACKLOG).set(Number.NaN);
    }).toThrow(TypeError);
    expect(() =>
      defineGauge({ name: 'x.y', unit: '1', description: 'x', labels: ['entity_id'] }),
    ).toThrow(TypeError);
  });
});
