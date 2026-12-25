import { AppError } from '@fixora/platform-errors';
import { consumerOperation, defineEventConsumer } from '@fixora/platform-idempotency';
import { NOOP_TELEMETRY, createLogger, createMemorySink } from '@fixora/platform-observability';
import {
  DATABASE_COMMIT_UNKNOWN,
  DATABASE_SERIALIZATION_FAILURE,
  DATABASE_STATEMENT_FAILED,
  DATABASE_UNAVAILABLE,
} from '@fixora/platform-database';
import { describe, expect, test } from 'vitest';

import type { RedeliveryResult } from './consumers.js';
import {
  EVENT_REDELIVERY_JOB_NAME,
  EVENT_REDELIVERY_SETTINGS,
  REDELIVERY_TRANSIENT_CODES,
  createRedeliveryJob,
  redeliverySettingsFor,
} from './redelivery.js';
import type { RemoteDelivery } from './redispatch.js';

/**
 * G-PLAT-EVT-REDELIVER-1 (plan D-4 to D-6) over a scripted PostgreSQL and a fake router: what the
 * job reads, decides and writes for each pending request. The real router, consumers and database
 * are `redelivery.integration.test.ts`.
 */

const NOW = new Date('2026-12-01T12:00:00.000Z');
const HOUR = 3_600_000;
const DAY = 86_400_000;
const TYPE = 'fixora.trust_risk.claim_closed';
const idOf = (n: number): string => `0f6a9a3e-6c2b-4f0e-9b1a-${String(n).padStart(12, '0')}`;
const READER = 'commerce.claim-closed';
const OTHER = 'operations.claim-closed';
const consumer = (name: string, versions: number[] = [1, 2]) =>
  defineEventConsumer({
    name,
    eventType: TYPE,
    versions,
    handle: () => Promise.resolve('applied' as const),
  });

interface RequestSpec {
  readonly n: number;
  readonly consumer?: string;
  /** Age of the event at NOW; `null`: no published row. */
  readonly ageMs?: number | null;
  /** How long before its publication the event was recorded (review M-1); 0 by default. */
  readonly recordedBeforeMs?: number;
  /** review m-1: the stored row is malformed (a payload that is not an object). */
  readonly malformed?: boolean;
  /** review m-1: reading this event fails with a database error, once. */
  readonly transient?: boolean;
}

function script(
  requests: readonly RequestSpec[],
  markers: string[] = [],
  /** re-review m-c: the expiry-record step's marker read fails with this, once. */
  markerReadFails?: Error,
) {
  let markerFailure = markerReadFails;
  const completed: { id: string; status: string; code: string | null }[] = [];
  const resolved: { jobType: string; jobId: string }[] = [];
  const pending = requests.map((r, i) => ({
    id: idOf(r.n),
    event_id: idOf(r.n + 1000),
    consumer: r.consumer ?? READER,
    requested_by_user_id: idOf(9),
    requested_at: new Date(NOW.getTime() - 60_000 + i),
    status: 'REQUESTED',
    outcome_code: null,
    completed_at: null,
  }));
  const ageOf = new Map(
    requests.map((r) => [idOf(r.n + 1000), r.ageMs === undefined ? HOUR : r.ageMs]),
  );
  const specOf = new Map(requests.map((r) => [idOf(r.n + 1000), r]));
  const failedOnce = new Set<string>();
  const tx = {
    query(sql: string, params: readonly unknown[] = []) {
      if (sql.includes("FROM platform.event_redeliveries WHERE status = 'REQUESTED'")) {
        const [afterAt, afterId, limit] = params as [string, string, number];
        const page = pending
          .filter((p) => !completed.some((c) => c.id === p.id))
          .filter(
            (p) =>
              p.requested_at.getTime() > Date.parse(afterAt) ||
              (p.requested_at.getTime() === Date.parse(afterAt) && p.id > afterId),
          )
          .slice(0, limit);
        return Promise.resolve({ rows: page, rowCount: page.length });
      }
      if (sql.includes('FROM platform.outbox_events WHERE id = $1 AND published_at IS NOT NULL')) {
        const id = params[0] as string;
        const age = ageOf.get(id);
        if (age === null || age === undefined) return Promise.resolve({ rows: [], rowCount: 0 });
        const spec = specOf.get(id);
        if (spec?.transient === true && !failedOnce.has(id)) {
          failedOnce.add(id);
          return Promise.reject(new AppError(DATABASE_UNAVAILABLE));
        }
        const publishedAt = new Date(NOW.getTime() - age);
        const row = {
          id,
          event_type: TYPE,
          event_version: 2,
          aggregate_type: 'Claim',
          aggregate_id: idOf(7),
          payload_json: spec?.malformed === true ? 'not-an-object' : { secret: 'payload-value' },
          metadata_json: {},
          occurred_at: NOW,
          recorded_at: new Date(publishedAt.getTime() - (spec?.recordedBeforeMs ?? 0)),
          correlation_id: idOf(8),
          causation_id: null,
          market_id: null,
          actor_type: 'user',
          actor_id: idOf(6),
          attempt_count: 0,
          last_error: null,
          next_attempt_at: null,
          published_at: publishedAt,
        };
        return Promise.resolve({ rows: [row], rowCount: 1 });
      }
      if (sql.startsWith('UPDATE platform.event_redeliveries')) {
        completed.push({
          id: params[0] as string,
          status: params[1] as string,
          code: params[2] as string | null,
        });
        return Promise.resolve({ rows: [], rowCount: 1 });
      }
      if (sql.includes('FROM platform.idempotency_records')) {
        if (markerFailure !== undefined) {
          const failure = markerFailure;
          markerFailure = undefined;
          return Promise.reject(failure);
        }
        const found = markers.map((m) => {
          const [name, id] = m.split('|') as [string, string];
          return { operation: consumerOperation(name), idempotency_key: id };
        });
        return Promise.resolve({ rows: found, rowCount: found.length });
      }
      if (sql.startsWith('UPDATE platform.job_failures')) {
        resolved.push({ jobType: params[0] as string, jobId: params[1] as string });
        return Promise.resolve({ rows: [], rowCount: 1 });
      }
      return Promise.reject(new Error(`unexpected statement ${sql}`));
    },
  };
  const database = { transaction: <T>(fn: (t: never) => Promise<T>) => fn(tx as never) };
  return { database, completed, resolved };
}

function build(
  scripted: ReturnType<typeof script>,
  answer: (consumer: string) => Promise<RedeliveryResult>,
  options: {
    markerWindow?: { years: number; days: number } | null;
    pageSize?: number;
    consumers?: ReturnType<typeof consumer>[];
    remoteDeliveries?: readonly RemoteDelivery[];
  } = {},
) {
  const sink = createMemorySink();
  const delivered: { eventId: string; consumer: string }[] = [];
  const job = createRedeliveryJob({
    database: scripted.database,
    router: {
      redeliver: (event, name) => {
        delivered.push({ eventId: event.event_id, consumer: name });
        return answer(name);
      },
    },
    remoteDeliveries: options.remoteDeliveries ?? [],
    consumers: options.consumers ?? [
      consumer(READER),
      consumer(OTHER),
      consumer('growth.old-reader', [1]),
    ],
    logger: createLogger({
      identity: { service_name: 'fixora-worker', service_version: 't', environment: 'development' },
      sink,
    }),
    telemetry: NOOP_TELEMETRY,
    settings: { ...EVENT_REDELIVERY_SETTINGS, pageSize: options.pageSize ?? 20 },
    markerWindow:
      options.markerWindow === undefined ? { years: 0, days: 30 } : options.markerWindow,
    clock: () => NOW,
  });
  return { job, sink, delivered };
}

const context = {
  signal: new AbortController().signal,
  correlationId: idOf(99),
  runBoundMs: 10_000,
  boundReached: () => false,
};
const delivered = (): Promise<RedeliveryResult> => Promise.resolve({ status: 'DELIVERED' });

describe('G-PLAT-EVT-REDELIVER-1 the event-redelivery job', () => {
  test('D-4: each pending request is delivered to its own consumer only and its outcome written; the log holds ids and codes, never the payload', async () => {
    const scripted = script([{ n: 1 }, { n: 2, consumer: OTHER }]);
    const {
      job,
      sink,
      delivered: calls,
    } = build(scripted, (name) =>
      Promise.resolve<RedeliveryResult>(
        name === READER
          ? { status: 'DELIVERED' }
          : { status: 'FAILED', code: 'DATABASE_UNAVAILABLE' },
      ),
    );
    const result = await job.run(context);
    expect(result).toEqual({
      outcome: 'succeeded',
      summary: {
        requests: 2,
        delivered: 1,
        already_applied: 0,
        failed: 1,
        refused: 0,
        errors: 0,
      },
    });
    expect(calls).toEqual([
      { eventId: idOf(1001), consumer: READER },
      { eventId: idOf(1002), consumer: OTHER },
    ]);
    expect(scripted.completed).toEqual([
      { id: idOf(1), status: 'DELIVERED', code: null },
      { id: idOf(2), status: 'FAILED', code: 'DATABASE_UNAVAILABLE' },
    ]);
    const lines = sink.records.filter((r) => r.message === 'event redelivery');
    expect(lines[0]).toMatchObject({
      redelivery_id: idOf(1),
      event_id: idOf(1001),
      consumer: READER,
      correlation_id: idOf(8),
      outcome: 'DELIVERED',
    });
    expect(lines[1]).toMatchObject({ outcome: 'FAILED', error_code: 'DATABASE_UNAVAILABLE' });
    expect(JSON.stringify(sink.records)).not.toContain('payload-value');
  });

  test('D-6: an event at or past the marker window less one hour is refused without delivery; no limit while the window is deferred', async () => {
    const edge = 30 * DAY - HOUR;
    const scripted = script([
      { n: 1, ageMs: edge },
      { n: 2, ageMs: edge - 1 },
    ]);
    const { job, delivered: calls } = build(scripted, delivered);
    await job.run(context);
    expect(scripted.completed).toEqual([
      { id: idOf(1), status: 'REFUSED', code: 'EVENT_REDELIVERY_EXPIRED' },
      { id: idOf(2), status: 'DELIVERED', code: null },
    ]);
    expect(calls.map((c) => c.eventId)).toEqual([idOf(1002)]);

    const deferred = script([{ n: 3, ageMs: 400 * DAY }]);
    await build(deferred, delivered, { markerWindow: null }).job.run(context);
    expect(deferred.completed).toEqual([{ id: idOf(3), status: 'DELIVERED', code: null }]);
  });

  test('review M-1: the age counts from when the event was recorded, however late it was published', async () => {
    const edge = 30 * DAY - HOUR;
    // published one hour ago, recorded a window earlier: past the deadline
    const scripted = script([
      { n: 1, ageMs: HOUR, recordedBeforeMs: edge - HOUR },
      { n: 2, ageMs: HOUR, recordedBeforeMs: edge - HOUR - 1 },
    ]);
    const { job, delivered: calls } = build(scripted, delivered);
    await job.run(context);
    expect(scripted.completed).toEqual([
      { id: idOf(1), status: 'REFUSED', code: 'EVENT_REDELIVERY_EXPIRED' },
      { id: idOf(2), status: 'DELIVERED', code: null },
    ]);
    expect(calls.map((c) => c.eventId)).toEqual([idOf(1002)]);
  });

  test('an event row that is gone is refused as not found', async () => {
    const scripted = script([{ n: 1, ageMs: null }]);
    const { job, delivered: calls } = build(scripted, delivered);
    await job.run(context);
    expect(scripted.completed).toEqual([
      { id: idOf(1), status: 'REFUSED', code: 'EVENT_REDELIVERY_EVENT_NOT_FOUND' },
    ]);
    expect(calls).toEqual([]);
  });

  test('G-OPS-004-7: an expiry record that also stands for the AI worker’s half stays open until that half is finished', async () => {
    const remoteDeliveries: RemoteDelivery[] = [
      { name: 'diagnosis.ai-half', eventType: TYPE, queue: 'ai-media', failureJobTypes: ['x'] },
      { name: 'diagnosis.other', eventType: 'x', queue: 'ai-media', failureJobTypes: ['x'] },
    ];
    const markers = [`${READER}|${idOf(1001)}`, `${OTHER}|${idOf(1001)}`];
    const waiting = script([{ n: 1 }], markers);
    await build(waiting, delivered, { remoteDeliveries }).job.run(context);
    expect(waiting.resolved).toEqual([]);
    const finished = script([{ n: 1 }], [...markers, `diagnosis.ai-half|${idOf(1001)}`]);
    await build(finished, delivered, { remoteDeliveries }).job.run(context);
    expect(finished.resolved).toEqual([{ jobType: 'event-redispatch', jobId: idOf(1001) }]);
  });

  test('D-5: the expiry record is resolved only when every reader of the version has a marker', async () => {
    const partly = script([{ n: 1 }], [`${READER}|${idOf(1001)}`]);
    await build(partly, delivered).job.run(context);
    expect(partly.resolved).toEqual([]);
    // growth.old-reader reads only version 1, so it is not owed this version-2 event
    const all = script([{ n: 1 }], [`${READER}|${idOf(1001)}`, `${OTHER}|${idOf(1001)}`]);
    await build(all, () => Promise.resolve({ status: 'ALREADY_APPLIED' })).job.run(context);
    expect(all.resolved).toEqual([{ jobType: 'event-redispatch', jobId: idOf(1001) }]);
    // a refused or failed request resolves nothing
    const failed = script([{ n: 1 }], [`${READER}|${idOf(1001)}`, `${OTHER}|${idOf(1001)}`]);
    await build(failed, () =>
      Promise.resolve({ status: 'REFUSED', code: 'EVENT_CONTRACT_VIOLATION' }),
    ).job.run(context);
    expect(failed.resolved).toEqual([]);
  });

  test('pages through the pending requests', async () => {
    const scripted = script([{ n: 1 }, { n: 2 }, { n: 3 }]);
    await build(scripted, delivered, { pageSize: 2 }).job.run(context);
    expect(scripted.completed.map((c) => c.id)).toEqual([idOf(1), idOf(2), idOf(3)]);
  });

  test('review m-1: a database failure on one request leaves it REQUESTED and the run goes on to the next; the run reports failed', async () => {
    const broken = script([{ n: 1 }, { n: 2 }, { n: 3 }]);
    let calls = 0;
    const { job, sink } = build(broken, () => {
      calls += 1;
      return calls === 2
        ? Promise.reject(new AppError(DATABASE_UNAVAILABLE))
        : Promise.resolve<RedeliveryResult>({ status: 'DELIVERED' });
    });
    const result = await job.run(context);
    expect(result).toMatchObject({
      outcome: 'failed',
      summary: { requests: 2, delivered: 2, errors: 1, stopped: 'request_errors' },
    });
    expect(broken.completed).toEqual([
      { id: idOf(1), status: 'DELIVERED', code: null },
      { id: idOf(3), status: 'DELIVERED', code: null },
    ]);
    expect(sink.records.find((r) => r.message === 'event redelivery request failed')).toMatchObject(
      { redelivery_id: idOf(2) },
    );
  });

  test('review m-1: a transient read failure leaves the head request pending and does not starve the next one', async () => {
    const scripted = script([{ n: 1, transient: true }, { n: 2 }]);
    const first = await build(scripted, delivered).job.run(context);
    expect(first.outcome).toBe('failed');
    expect(scripted.completed).toEqual([{ id: idOf(2), status: 'DELIVERED', code: null }]);
    // the next run takes the head request again
    await build(scripted, delivered).job.run(context);
    expect(scripted.completed.map((c) => c.id)).toEqual([idOf(2), idOf(1)]);
  });

  test('review m-1: a poisoned head request (a malformed stored row) is finished REFUSED and does not starve the next one', async () => {
    const scripted = script([{ n: 1, malformed: true }, { n: 2 }]);
    const { job, sink, delivered: calls } = build(scripted, delivered);
    const result = await job.run(context);
    expect(result).toMatchObject({
      outcome: 'succeeded',
      summary: { requests: 2, delivered: 1, refused: 1, errors: 0 },
    });
    expect(scripted.completed).toEqual([
      { id: idOf(1), status: 'REFUSED', code: 'EVENT_REDELIVERY_UNREADABLE' },
      { id: idOf(2), status: 'DELIVERED', code: null },
    ]);
    expect(calls.map((c) => c.eventId)).toEqual([idOf(1002)]);
    expect(JSON.stringify(sink.records)).not.toContain('not-an-object');
  });

  test('re-review m-a: only the transient database codes leave a request pending; a deterministic AppError finishes it FAILED with its code', () => {
    expect([...REDELIVERY_TRANSIENT_CODES].sort()).toEqual(
      [
        DATABASE_COMMIT_UNKNOWN.code,
        DATABASE_SERIALIZATION_FAILURE.code,
        DATABASE_UNAVAILABLE.code,
      ].sort(),
    );
  });

  test('re-review m-a: a deterministic database error before delivery finishes the request FAILED with its code, so the pair is not blocked', async () => {
    const scripted = script([{ n: 1 }, { n: 2 }]);
    let calls = 0;
    const result = await build(scripted, () => {
      calls += 1;
      return calls === 1
        ? Promise.reject(new AppError(DATABASE_STATEMENT_FAILED))
        : Promise.resolve<RedeliveryResult>({ status: 'DELIVERED' });
    }).job.run(context);
    expect(result).toMatchObject({
      outcome: 'succeeded',
      summary: { requests: 2, failed: 1, delivered: 1, errors: 0 },
    });
    expect(scripted.completed).toEqual([
      { id: idOf(1), status: 'FAILED', code: 'DATABASE_STATEMENT_FAILED' },
      { id: idOf(2), status: 'DELIVERED', code: null },
    ]);
    // each transient code leaves it REQUESTED
    for (const definition of [
      DATABASE_UNAVAILABLE,
      DATABASE_SERIALIZATION_FAILURE,
      DATABASE_COMMIT_UNKNOWN,
    ]) {
      const transient = script([{ n: 3 }]);
      await build(transient, () => Promise.reject(new AppError(definition))).job.run(context);
      expect(transient.completed).toEqual([]);
    }
  });

  test('re-review m-b: an ALREADY_APPLIED from a consumer that does not read the version never resolves the expiry record', async () => {
    // growth.old-reader reads only version 1; every reader of version 2 has a marker, but the
    // request was not for one of them
    const scripted = script(
      [{ n: 1, consumer: 'growth.old-reader' }],
      [`${READER}|${idOf(1001)}`, `${OTHER}|${idOf(1001)}`],
    );
    await build(scripted, () => Promise.resolve({ status: 'ALREADY_APPLIED' })).job.run(context);
    expect(scripted.completed).toEqual([{ id: idOf(1), status: 'ALREADY_APPLIED', code: null }]);
    expect(scripted.resolved).toEqual([]);
    // no registered consumer reads version 2 at all: `readers` is empty, nothing is resolved
    const none = script([{ n: 2, consumer: 'growth.old-reader' }]);
    await build(none, () => Promise.resolve({ status: 'ALREADY_APPLIED' }), {
      consumers: [consumer('growth.old-reader', [1])],
    }).job.run(context);
    expect(none.completed).toEqual([{ id: idOf(2), status: 'ALREADY_APPLIED', code: null }]);
    expect(none.resolved).toEqual([]);
  });

  test('re-review m-c: an error after the delivery keeps its outcome; only a transient one leaves the request pending', async () => {
    const markers = [`${READER}|${idOf(1001)}`, `${OTHER}|${idOf(1001)}`];
    const typeError = script([{ n: 1 }], markers, new TypeError('a bad marker row'));
    const first = await build(typeError, delivered).job.run(context);
    expect(first.outcome).toBe('succeeded');
    expect(typeError.completed).toEqual([{ id: idOf(1), status: 'DELIVERED', code: null }]);
    expect(typeError.resolved).toEqual([]);

    const deterministic = script([{ n: 1 }], markers, new AppError(DATABASE_STATEMENT_FAILED));
    await build(deterministic, delivered).job.run(context);
    expect(deterministic.completed).toEqual([{ id: idOf(1), status: 'DELIVERED', code: null }]);

    const transient = script([{ n: 1 }], markers, new AppError(DATABASE_UNAVAILABLE));
    expect((await build(transient, delivered).job.run(context)).outcome).toBe('failed');
    expect(transient.completed).toEqual([]);
    // the next run repeats it: the consumer answers ALREADY_APPLIED and the step runs again
    await build(transient, () => Promise.resolve({ status: 'ALREADY_APPLIED' })).job.run(context);
    expect(transient.completed).toEqual([{ id: idOf(1), status: 'ALREADY_APPLIED', code: null }]);
    expect(transient.resolved).toEqual([{ jobType: 'event-redispatch', jobId: idOf(1001) }]);
  });

  test('a failure reading the page fails the run and writes nothing', async () => {
    const database = {
      transaction: () => Promise.reject(new AppError(DATABASE_UNAVAILABLE)),
    };
    const result = await build({ ...script([{ n: 1 }]), database }, delivered).job.run(context);
    expect(result).toMatchObject({
      outcome: 'failed',
      summary: { stopped: 'DATABASE_UNAVAILABLE' },
    });
  });

  test('stops at the run bound', async () => {
    const scripted = script([{ n: 1 }]);
    const stopped = await build(scripted, delivered).job.run({
      ...context,
      boundReached: () => true,
    });
    expect(stopped.outcome).toBe('interrupted');
    expect(scripted.completed).toEqual([]);
  });
});

describe('construction', () => {
  test('is a scheduler job named event-redelivery with the D-4 constants, and refuses bad settings', () => {
    const { job } = build(script([]), delivered);
    expect(EVENT_REDELIVERY_JOB_NAME).toBe('event-redelivery');
    expect(job).toMatchObject({ name: 'event-redelivery', intervalMs: 15_000, runBoundMs: 10_000 });
    expect(EVENT_REDELIVERY_SETTINGS.pageSize).toBe(20);
    const base = {
      database: script([]).database as never,
      router: { redeliver: delivered },
      consumers: [],
      remoteDeliveries: [],
      logger: createLogger({
        identity: { service_name: 'w', service_version: 't', environment: 'development' },
        sink: createMemorySink(),
      }),
      telemetry: NOOP_TELEMETRY,
      markerWindow: null,
    };
    expect(() =>
      createRedeliveryJob({ ...base, settings: { intervalMs: 10, runBoundMs: 10, pageSize: 5 } }),
    ).toThrow(TypeError);
    expect(() =>
      createRedeliveryJob({ ...base, settings: { intervalMs: 10, runBoundMs: 5, pageSize: 0 } }),
    ).toThrow(TypeError);
  });
});

describe('review M-2: redeliverySettingsFor', () => {
  test('the run bound covers two consumer timeouts, so a run that ends with one hung delivery stays inside the lease (2 x the bound)', () => {
    expect(redeliverySettingsFor(1_000)).toEqual(EVENT_REDELIVERY_SETTINGS);
    expect(redeliverySettingsFor(30_000)).toEqual({
      intervalMs: 65_000,
      runBoundMs: 60_000,
      pageSize: 20,
    });
    for (const timeout of [1_000, 5_000, 30_000, 600_000]) {
      const settings = redeliverySettingsFor(timeout);
      expect(settings.runBoundMs + timeout).toBeLessThan(2 * settings.runBoundMs);
      expect(settings.runBoundMs).toBeLessThan(settings.intervalMs);
    }
    expect(() => redeliverySettingsFor(0)).toThrow(TypeError);
    expect(() => redeliverySettingsFor(1.5)).toThrow(TypeError);
  });
});
