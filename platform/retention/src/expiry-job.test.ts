import { AppError, INTERNAL_UNEXPECTED } from '@fixora/platform-errors';
import { systemActorId } from '@fixora/platform-events';
import {
  createLogger,
  createMemorySink,
  createTelemetry,
  runWithContext,
} from '@fixora/platform-observability';
import { createMemoryExporter } from '@fixora/platform-observability/testing';
import type { JobRunContext, JobRunResult } from '@fixora/platform-scheduler';
import { describe, expect, test } from 'vitest';

import type { RetentionExpirySettings } from './config.js';
import {
  RETENTION_EXPIRE_ACTION,
  RETENTION_EXPIRY_JOB_NAME,
  createRetentionExpiryJob,
} from './expiry-job.js';
import { RETENTION_INSTRUMENTS } from './metrics.js';
import type { RetentionExpireInput, RetentionOperation } from './operation.js';
import type { ActiveRetentionClass, RetentionRegistry } from './registry.js';
import { createFakeRetentionDatabase } from './test-support/fake-database.js';
import { RetentionRegistryError } from './validate.js';

/**
 * The expiry job's logic without a database (FIX-DATA-007 D9, D11, D16): start-up refusals, the
 * per-run batch budget and its fair shares, the stop rules, the outcomes, one audit insert per
 * non-empty batch in that batch's transaction, the failure record and its resolution, and the metric
 * labels. The same rules run against PostgreSQL in `expiry-job.integration.test.ts`.
 */

const identity = {
  service_name: 'fixora-worker',
  service_version: 'test',
  environment: 'development',
} as const;
const CORRELATION = '8c1f6a52-3d1e-4b7a-9f0c-2e4d6b8a0c11';
const ACTOR_ID = systemActorId('retention-expiry');

const probeClass = (id: string): ActiveRetentionClass => ({
  id,
  owner: 'test',
  table: `platform.${id.replaceAll('-', '_')}`,
  classification: 'INTERNAL',
  description: 'A test-only class.',
  status: 'active',
  window: { days: 30 },
  source: 'test source',
  sourceText: 'test words',
  operation: id.toUpperCase().replaceAll('-', '_'),
});

interface ProbeOperation extends RetentionOperation {
  backlog: number;
  readonly inputs: RetentionExpireInput[];
  fail: Error | undefined;
  result?: unknown;
}

function probe(backlog: number): ProbeOperation {
  const operation: ProbeOperation = {
    backlog,
    inputs: [],
    fail: undefined,
    expire(_tx, input) {
      operation.inputs.push(input);
      if (operation.fail !== undefined) return Promise.reject(operation.fail);
      if (operation.result !== undefined) return Promise.resolve(operation.result as never);
      const deleted = Math.min(operation.backlog, input.batchSize);
      operation.backlog -= deleted;
      return Promise.resolve({ deleted });
    },
    oldestOverdue(_tx, input) {
      return Promise.resolve(operation.backlog > 0 ? new Date(input.asOf.getTime() - 5_000) : null);
    },
  };
  return operation;
}

const settings = (overrides: Partial<RetentionExpirySettings> = {}): RetentionExpirySettings => ({
  intervalMs: 3_600_000,
  batchSize: 10,
  maxBatchesPerRun: 100,
  runBoundMs: 600_000,
  ...overrides,
});

function harness(
  operations: Record<string, ProbeOperation>,
  options: { settings?: Partial<RetentionExpirySettings>; registry?: RetentionRegistry } = {},
) {
  const database = createFakeRetentionDatabase();
  const sink = createMemorySink();
  const exporter = createMemoryExporter();
  const job = createRetentionExpiryJob({
    database,
    logger: createLogger({ identity, sink }),
    telemetry: createTelemetry({ identity, exporter }),
    settings: settings(options.settings),
    registry: options.registry ?? Object.keys(operations).map(probeClass),
    bindings: operations,
  });
  const run = (context: Partial<JobRunContext> = {}): Promise<JobRunResult> =>
    runWithContext({ correlation_id: CORRELATION }, () =>
      job.run({
        signal: new AbortController().signal,
        correlationId: CORRELATION,
        runBoundMs: 600_000,
        boundReached: () => false,
        ...context,
      }),
    );
  const audits = () =>
    database
      .committedStatements()
      .filter((s) => s.sql.startsWith('INSERT INTO platform.audit_events'));
  const metrics = (name: string) =>
    exporter.records.filter((r) => r.kind === 'metric' && r.name === name);
  return { database, sink, exporter, job, run, audits, metrics };
}

const classesOf = (result: JobRunResult) =>
  Object.fromEntries(
    (
      result.summary as {
        classes: { data_class: string; outcome: string; batches: number; deleted: number }[];
      }
    ).classes.map((entry) => [entry.data_class, entry]),
  );

describe('createRetentionExpiryJob refuses to start', () => {
  const base = {
    database: createFakeRetentionDatabase(),
    logger: createLogger({ identity, sink: createMemorySink() }),
    telemetry: createTelemetry({ identity, exporter: createMemoryExporter() }),
  };

  const refusal = (fn: () => unknown): RetentionRegistryError => {
    try {
      fn();
    } catch (error) {
      if (error instanceof RetentionRegistryError) return error;
      throw error;
    }
    throw new Error('expected a RetentionRegistryError');
  };

  test('AC-02: an invalid registry, with every finding and no value', () => {
    const duplicate = probeClass('probe-a');
    const error = refusal(() =>
      createRetentionExpiryJob({
        ...base,
        settings: settings(),
        registry: [duplicate, { ...duplicate, window: { days: 0 } }],
        bindings: { 'probe-a': probe(0) },
      }),
    );
    expect(error.findings.map((f) => f.code)).toEqual([
      'RETENTION_CLASS_DUPLICATE',
      'RETENTION_WINDOW_INVALID',
    ]);
    expect(error.message).toContain('RETENTION_CLASS_DUPLICATE [probe-a]');
  });

  test('AC-02: an active class without its operation, and a binding for no class', () => {
    const error = refusal(() =>
      createRetentionExpiryJob({
        ...base,
        settings: settings(),
        registry: [probeClass('probe-a')],
        bindings: { 'probe-b': probe(0) },
      }),
    );
    expect(error.findings).toEqual([
      { code: 'RETENTION_OPERATION_UNBOUND', classId: 'probe-a', index: 0 },
      { code: 'RETENTION_BINDING_UNKNOWN', classId: 'probe-b' },
    ]);
  });

  test('AC-10: a batch limit below the number of active classes (RETENTION_BATCH_LIMIT_BELOW_CLASSES)', () => {
    const error = refusal(() =>
      createRetentionExpiryJob({
        ...base,
        settings: settings({ maxBatchesPerRun: 2 }),
        registry: ['probe-a', 'probe-b', 'probe-c'].map(probeClass),
        bindings: { 'probe-a': probe(0), 'probe-b': probe(0), 'probe-c': probe(0) },
      }),
    );
    expect(error.findings).toEqual([{ code: 'RETENTION_BATCH_LIMIT_BELOW_CLASSES' }]);
    expect(error.message).not.toMatch(/\b2\b/);
  });

  test('the real registry without the worker bindings is refused for each active class', () => {
    const error = refusal(() =>
      createRetentionExpiryJob({ ...base, settings: settings(), bindings: {} }),
    );
    expect(error.findings.map((f) => `${f.code} ${f.classId ?? ''}`)).toEqual([
      'RETENTION_OPERATION_UNBOUND http-idempotency-key',
      'RETENTION_OPERATION_UNBOUND delivered-outbox-event',
      'RETENTION_OPERATION_UNBOUND resolved-job-failure',
      'RETENTION_OPERATION_UNBOUND consumer-dedupe-marker',
      'RETENTION_OPERATION_UNBOUND supply-aggregate-operation',
      'RETENTION_OPERATION_UNBOUND fulfillment-aggregate-operation',
      'RETENTION_OPERATION_UNBOUND webhook-receipt-marker', // G-COM-006-2
      'RETENTION_OPERATION_UNBOUND identity-privacy-export',
      // FIX-SVC-004 D-12
      'RETENTION_OPERATION_UNBOUND service-aggregate-operation',
      // FIX-COM-004 Part 4
      'RETENTION_OPERATION_UNBOUND commerce-aggregate-operation',
      // FIX-ENG-004 D-13
      'RETENTION_OPERATION_UNBOUND engagement-aggregate-operation',
      // FIX-ECO-002 D-16
      'RETENTION_OPERATION_UNBOUND ecosystem-aggregate-operation',
      // FIX-GROW-004 D-14
      'RETENTION_OPERATION_UNBOUND growth-aggregate-operation',
    ]);
  });

  test.each([
    ['a batch size above the operation contract', { batchSize: 10_001 }],
    ['a run bound not shorter than the interval', { runBoundMs: 3_600_000 }],
    ['a zero interval', { intervalMs: 0 }],
  ])('settings with %s', (_name, change) => {
    expect(() =>
      createRetentionExpiryJob({
        ...base,
        settings: settings(change),
        registry: [probeClass('probe-a')],
        bindings: { 'probe-a': probe(0) },
      }),
    ).toThrow(TypeError);
  });
});

describe('a run of the expiry job', () => {
  test('is the scheduled job retention-expiry with the configured interval and bound, and logs the classes at start-up', () => {
    const h = harness({ 'probe-a': probe(0) });
    expect(h.job).toMatchObject({
      name: RETENTION_EXPIRY_JOB_NAME,
      intervalMs: 3_600_000,
      runBoundMs: 600_000,
    });
    expect(h.sink.records[0]).toMatchObject({
      message: 'retention expiry job ready',
      active_classes: ['probe-a'],
      deferred_classes: [],
    });
  });

  test('AC-09: one audit insert per non-empty batch, in the batch transaction, as retention-expiry with counts only', async () => {
    const a = probe(25);
    const h = harness({ 'probe-a': a });
    const result = await h.run();
    expect(result.outcome).toBe('succeeded');
    expect(classesOf(result)['probe-a']).toMatchObject({
      outcome: 'completed',
      batches: 3,
      deleted: 25,
    });
    const audits = h.audits();
    expect(audits).toHaveLength(3);
    for (const audit of audits) {
      const [actorType, actorId, action, resourceType, resourceId, before, after] = audit.params;
      expect([actorType, actorId, action, resourceType, resourceId, before]).toEqual([
        'system',
        ACTOR_ID,
        RETENTION_EXPIRE_ACTION,
        'probe-a',
        CORRELATION,
        null,
      ]);
      const summary = JSON.parse((after as { text: string }).text) as Record<string, unknown>;
      expect(Object.keys(summary).sort()).toEqual(['cutoff', 'deleted', 'source', 'window']);
      expect(summary).toMatchObject({ window: '30 days', source: 'test source' });
      // the audit insert shares the transaction of the expire call that preceded it
      const cutoffRead = h.database.statements.find(
        (s) => s.transaction === audit.transaction && s.sql.includes('make_interval'),
      );
      expect(cutoffRead).toBeDefined();
    }
    expect(
      audits.map(
        (a) => (JSON.parse((a.params[6] as { text: string }).text) as { deleted: number }).deleted,
      ),
    ).toEqual([10, 10, 5]);
    expect(
      a.inputs.every((input) => input.actor.type === 'system' && input.actor.id === ACTOR_ID),
    ).toBe(true);
  });

  test('AC-09: a run over nothing writes no audit record', async () => {
    const h = harness({ 'probe-a': probe(0), 'probe-b': probe(0) });
    const result = await h.run();
    expect(result.outcome).toBe('succeeded');
    expect(h.audits()).toHaveLength(0);
  });

  test('AC-10: no batch above the batch size, no run above the limit; the next run deletes the rest', async () => {
    const a = probe(25);
    const h = harness({ 'probe-a': a }, { settings: { maxBatchesPerRun: 2 } });
    const first = await h.run();
    expect(classesOf(first)['probe-a']).toMatchObject({
      outcome: 'completed',
      batches: 2,
      deleted: 20,
      limited: true,
    });
    expect(first.outcome).toBe('succeeded');
    expect(a.inputs.every((input) => input.batchSize === 10)).toBe(true);
    expect(h.metrics('retention.overdue.oldest_age').at(-1)).toMatchObject({
      value: 5_000,
      labels: { data_class: 'probe-a' },
    });
    const second = await h.run();
    expect(classesOf(second)['probe-a']).toMatchObject({ batches: 1, deleted: 5, limited: false });
    expect(h.metrics('retention.overdue.oldest_age').at(-1)).toMatchObject({ value: 0 });
  });

  test('AC-10: three backlogged classes under a limit of 4 run 1, 1 and 2 batches', async () => {
    const ops = { 'probe-a': probe(1_000), 'probe-b': probe(1_000), 'probe-c': probe(1_000) };
    const h = harness(ops, { settings: { maxBatchesPerRun: 4 } });
    const result = await h.run();
    expect(Object.values(classesOf(result)).map((c) => c.batches)).toEqual([1, 1, 2]);
    expect((result.summary as { batches: number }).batches).toBe(4);
  });

  test('AC-10: a class that drains early passes its unused share to the classes after it', async () => {
    const ops = { 'probe-a': probe(5), 'probe-b': probe(1_000), 'probe-c': probe(1_000) };
    const h = harness(ops, { settings: { maxBatchesPerRun: 6 } });
    const result = await h.run();
    expect(Object.values(classesOf(result)).map((c) => c.batches)).toEqual([1, 2, 3]);
  });

  test('AC-12: a failing class rolls its batch back, is recorded, and does not stop the others; the run is partial', async () => {
    const bad = probe(5);
    bad.fail = new AppError(INTERNAL_UNEXPECTED);
    const good = probe(5);
    const h = harness({ 'probe-bad': bad, 'probe-good': good });
    const result = await h.run();
    expect(result.outcome).toBe('partial');
    expect(classesOf(result)).toMatchObject({
      'probe-bad': { outcome: 'failed', error_code: INTERNAL_UNEXPECTED.code },
      'probe-good': { outcome: 'completed', deleted: 5 },
    });
    const upsert = h.database
      .committedStatements()
      .find((s) => s.sql.startsWith('INSERT INTO platform.job_failures'));
    expect(upsert?.params.slice(0, 6)).toEqual([
      RETENTION_EXPIRY_JOB_NAME,
      'probe-bad',
      null,
      null,
      INTERNAL_UNEXPECTED.code,
      1,
    ]);
    expect(upsert?.params[7]).toBe(CORRELATION);
    expect(h.metrics('retention.class.failures')).toEqual([
      expect.objectContaining({
        value: 1,
        labels: { data_class: 'probe-bad', error_code: INTERNAL_UNEXPECTED.code },
      }),
    ]);
    expect(
      h.sink.records.find((r) => r.message.startsWith('retention class failed')),
    ).toMatchObject({
      level: 'warn',
      data_class: 'probe-bad',
      error_code: INTERNAL_UNEXPECTED.code,
    });
  });

  test('AC-12: consecutive failures count up in-process; a success resolves the record and resets the count', async () => {
    const bad = probe(5);
    bad.fail = new Error('boom');
    const h = harness({ 'probe-a': bad });
    expect((await h.run()).outcome).toBe('failed');
    expect((await h.run()).outcome).toBe('failed');
    const attempts = () =>
      h.database
        .committedStatements()
        .filter((s) => s.sql.startsWith('INSERT INTO platform.job_failures'))
        .map((s) => [s.params[4], s.params[5]]);
    expect(attempts()).toEqual([
      ['UNKNOWN', 1],
      ['UNKNOWN', 2],
    ]);
    bad.fail = undefined;
    expect((await h.run()).outcome).toBe('succeeded');
    expect(
      h.database
        .committedStatements()
        .filter((s) => s.sql.startsWith('UPDATE platform.job_failures SET status')),
    ).toHaveLength(1);
    bad.fail = new Error('again');
    await h.run();
    expect(attempts().at(-1)).toEqual(['UNKNOWN', 1]);
  });

  test('an operation that reports more than the batch size, or no count, fails its class and its audit rolls back', async () => {
    const liar = probe(0);
    liar.result = { deleted: 11 };
    const h = harness({ 'probe-a': liar });
    const result = await h.run();
    expect(result.outcome).toBe('failed');
    expect(h.audits()).toHaveLength(0);
  });

  test('the signal stops the run between batches: the current class is interrupted, the rest not run', async () => {
    const controller = new AbortController();
    const a = probe(1_000);
    const expire = a.expire.bind(a);
    a.expire = async (tx, input) => {
      const out = await expire(tx, input);
      if (a.inputs.length === 2) controller.abort();
      return out;
    };
    const h = harness({ 'probe-a': a, 'probe-b': probe(5) });
    const result = await h.run({ signal: controller.signal });
    expect(result.outcome).toBe('interrupted');
    expect(classesOf(result)).toMatchObject({
      'probe-a': { outcome: 'interrupted', batches: 2, deleted: 20 },
      'probe-b': { outcome: 'not_run', batches: 0 },
    });
    expect(h.audits()).toHaveLength(2);
    // an interrupted class resolves nothing: it did not complete
    expect(
      h.database.statements.some((s) => s.sql.startsWith('UPDATE platform.job_failures')),
    ).toBe(false);
  });

  test('the run bound stops the run between batches the same way', async () => {
    let reads = 0;
    const h = harness({ 'probe-a': probe(1_000) });
    // one read before the class, then one before each batch: the fifth read stops it after 3 batches
    const result = await h.run({ boundReached: () => (reads += 1) > 4 });
    expect(result.outcome).toBe('interrupted');
    expect(classesOf(result)['probe-a']).toMatchObject({ outcome: 'interrupted', batches: 3 });
  });

  test('AC-14: metrics carry only their declared labels', async () => {
    const h = harness({ 'probe-a': probe(12) });
    await h.run();
    expect(
      h.metrics('retention.rows.expired').map((r) => r.kind === 'metric' && [r.value, r.labels]),
    ).toEqual([
      [10, { data_class: 'probe-a' }],
      [2, { data_class: 'probe-a' }],
    ]);
    expect(
      RETENTION_INSTRUMENTS.map(({ kind, name, unit, labels }) => ({ kind, name, unit, labels })),
    ).toEqual([
      { kind: 'counter', name: 'retention.rows.expired', unit: '1', labels: ['data_class'] },
      {
        kind: 'counter',
        name: 'retention.class.failures',
        unit: '1',
        labels: ['data_class', 'error_code'],
      },
      { kind: 'gauge', name: 'retention.overdue.oldest_age', unit: 'ms', labels: ['data_class'] },
    ]);
    const telemetry = createTelemetry({ identity, exporter: createMemoryExporter() });
    const [rows] = RETENTION_INSTRUMENTS;
    if (rows === undefined) throw new Error('no instrument');
    expect(() => {
      telemetry.counter(rows).add(1, { data_class: 'probe-a', row_key: 'x' });
    }).toThrow(/not declared/);
  });
});
