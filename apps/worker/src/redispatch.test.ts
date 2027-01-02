import { AppError } from '@fixora/platform-errors';
import { consumerOperation, defineEventConsumer } from '@fixora/platform-idempotency';
import {
  NOOP_TELEMETRY,
  type Telemetry,
  createLogger,
  createMemorySink,
  createTelemetry,
} from '@fixora/platform-observability';
import { createMemoryExporter } from '@fixora/platform-observability/testing';
import { REDIS_UNAVAILABLE } from '@fixora/platform-queues';
import { describe, expect, test } from 'vitest';

import { MARKER_WINDOW_MS, redeliveryHorizonMs } from './event-consumer-config.js';
import { EVENT_REDISPATCH_SETTINGS, createRedispatchJob } from './redispatch.js';
import { REMOTE_DELIVERIES } from './remote-deliveries.js';

const NOW = new Date('2026-11-04T12:00:00.000Z');
const DAY = 86_400_000;
const TYPE = 'fixora.home_intelligence.property_created';
const idOf = (n: number): string => `0f6a9a3e-6c2b-4f0e-9b1a-${String(n).padStart(12, '0')}`;
const PROPERTY_CONSUMER = 'customer-identity.property-created';
const OTHER_CONSUMER = 'growth.welcome';
const consumer = (name: string, eventType = TYPE, versions: number[] = [1]) =>
  defineEventConsumer({ name, eventType, versions, handle: () => Promise.resolve('applied') });

interface RowSpec {
  readonly n: number;
  readonly ageMs?: number;
  /** How long ago it was recorded, when that is not when it was published (a restarted event). */
  readonly recordedAgeMs?: number;
  /** The dispatcher parked it before: its dispatch failure record exists, resolved by the restart. */
  readonly parkedBefore?: boolean;
  readonly type?: string;
  readonly version?: number;
}

/** Scripted PostgreSQL: the watched rows, the markers and the open failure rows; records every write. */
function script(rows: readonly RowSpec[], markers: string[] = [], openFailures: string[] = []) {
  const settled: string[] = [];
  const recorded: { jobType: string; jobId: string; code: string }[] = [];
  const reads: (readonly unknown[] | undefined)[] = [];
  const watched = rows.map((r) => ({
    id: idOf(r.n),
    event_type: r.type ?? TYPE,
    event_version: r.version ?? 1,
    aggregate_type: 'Property',
    aggregate_id: idOf(r.n + 5000),
    payload_json: { secret: 'payload-value' },
    metadata_json: {},
    occurred_at: NOW,
    recorded_at: new Date(NOW.getTime() - (r.recordedAgeMs ?? r.ageMs ?? 60_000)),
    correlation_id: `corr-${String(r.n)}`,
    causation_id: null,
    market_id: null,
    actor_type: 'user',
    actor_id: 'u1',
    attempt_count: 0,
    last_error: null,
    next_attempt_at: null,
    published_at: new Date(NOW.getTime() - (r.ageMs ?? 60_000)),
  }));
  const tx = {
    query(sql: string, params: readonly unknown[] = []) {
      if (sql.includes('FROM platform.outbox_events WHERE published_at IS NOT NULL')) {
        reads.push(params);
        const [afterAt, afterId, limit] = params as [string, string, number];
        const after = Date.parse(afterAt);
        const page = [...watched]
          .sort(
            (a, b) =>
              a.published_at.getTime() - b.published_at.getTime() || a.id.localeCompare(b.id),
          )
          .filter(
            (w) =>
              w.published_at.getTime() > after ||
              (w.published_at.getTime() === after && w.id > afterId),
          )
          .filter((w) => !settled.includes(w.id))
          .slice(0, limit);
        return Promise.resolve({ rows: page, rowCount: page.length });
      }
      if (sql.includes('FROM platform.idempotency_records')) {
        const found = markers.map((m) => {
          const [name, id] = m.split('|') as [string, string];
          return { operation: consumerOperation(name), idempotency_key: id };
        });
        return Promise.resolve({ rows: found, rowCount: found.length });
      }
      if (sql.includes('FROM platform.job_failures WHERE job_type = $1 ')) {
        const [jobType, ids] = params as [string, string[]];
        const found = rows.filter((r) => r.parkedBefore === true && ids.includes(idOf(r.n)));
        return Promise.resolve({
          rows: jobType === 'outbox-dispatch' ? found.map((r) => ({ job_id: idOf(r.n) })) : [],
          rowCount: found.length,
        });
      }
      if (sql.includes('FROM platform.job_failures')) {
        const found = openFailures.map((f) => {
          const [type, id] = f.split('|') as [string, string];
          return { job_type: type, job_id: id };
        });
        return Promise.resolve({ rows: found, rowCount: found.length });
      }
      if (sql.includes('INSERT INTO platform.job_failures')) {
        recorded.push({
          jobType: params[0] as string,
          jobId: params[1] as string,
          code: params[4] as string,
        });
        return Promise.resolve({ rows: [], rowCount: 1 });
      }
      if (sql.includes('SET redispatch_settled_at')) {
        const ids = params[0] as string[];
        settled.push(...ids);
        return Promise.resolve({ rows: [], rowCount: ids.length });
      }
      return Promise.reject(new Error(`unexpected statement ${sql}`));
    },
  };
  const database = { transaction: <T>(fn: (t: never) => Promise<T>) => fn(tx as never) };
  return { database, settled, recorded, reads };
}

function publisherFake(
  options: {
    present?: string[];
    available?: boolean;
    hasJobError?: Error;
    /** `queue|eventId` of the jobs that ended as failed, and how long ago. */
    failed?: Record<string, { agoMs: number; stalled?: boolean }>;
  } = {},
) {
  const sent: string[] = [];
  const sentTo: string[] = [];
  const asked: string[] = [];
  return {
    sent,
    sentTo,
    asked,
    publisher: {
      isAvailable: () => options.available ?? true,
      hasJob: (e: { event_id: string }, queue: string) => {
        asked.push(e.event_id);
        if (options.hasJobError !== undefined) return Promise.reject(options.hasJobError);
        return Promise.resolve(
          (options.present ?? []).some((p) => p === e.event_id || p === `${queue}|${e.event_id}`),
        );
      },
      findFailedJob: (e: { event_id: string }, queue: string) => {
        const found = options.failed?.[`${queue}|${e.event_id}`];
        return Promise.resolve(
          found && {
            attempts: 5,
            stalled: found.stalled ?? true,
            failedAt: new Date(NOW.getTime() - found.agoMs),
          },
        );
      },
      publish: (e: { event_id: string }, queue?: string) => {
        sent.push(e.event_id);
        sentTo.push(`${String(queue)}|${e.event_id}`);
        return Promise.resolve();
      },
    },
  };
}

const MAX_AGE = MARKER_WINDOW_MS - 2 * DAY;
function build(
  db: ReturnType<typeof script>,
  pub: ReturnType<typeof publisherFake>,
  extra: {
    consumers?: ReturnType<typeof consumer>[];
    pageSize?: number;
    telemetry?: Telemetry;
    keepOutBefore?: { consumers: ReadonlySet<string>; recordedBefore: Date };
  } = {},
) {
  const sink = createMemorySink();
  const logger = createLogger({
    identity: { service_name: 'fixora-worker', service_version: 't', environment: 'development' },
    sink,
    level: 'debug',
  });
  const job = createRedispatchJob({
    database: db.database,
    publisher: pub.publisher,
    consumers: extra.consumers ?? [consumer(PROPERTY_CONSUMER)],
    remoteDeliveries: REMOTE_DELIVERIES,
    logger,
    telemetry: extra.telemetry ?? NOOP_TELEMETRY,
    settings: { ...EVENT_REDISPATCH_SETTINGS, pageSize: extra.pageSize ?? 50 },
    maxAgeMs: MAX_AGE,
    clock: () => NOW,
    ...(extra.keepOutBefore === undefined ? {} : { keepOutBefore: extra.keepOutBefore }),
  });
  const context = {
    signal: new AbortController().signal,
    correlationId: 'run',
    runBoundMs: 30_000,
    boundReached: () => false,
  };
  return { job, context, sink };
}

describe('the detection rule', () => {
  test('a row owed to a consumer whose job is gone is published again, one log line per owed consumer, ids only', async () => {
    const db = script([{ n: 1 }]);
    const pub = publisherFake();
    const { job, context, sink } = build(db, pub, {
      consumers: [consumer(PROPERTY_CONSUMER), consumer(OTHER_CONSUMER)],
    });
    const result = await job.run(context);
    expect(result.outcome).toBe('succeeded');
    expect(pub.sent).toEqual([idOf(1)]);
    expect(db.settled).toEqual([]); // not settled until the markers exist
    const lines = sink.records.filter((r) => r.message === 'event redispatched');
    expect(lines.map((l) => l.consumer)).toEqual([PROPERTY_CONSUMER, OTHER_CONSUMER]);
    expect(lines[0]).toMatchObject({
      event_id: idOf(1),
      correlation_id: 'corr-1',
      event_type: TYPE,
    });
    expect(JSON.stringify(sink.records)).not.toContain('payload-value');
    expect(result.summary).toMatchObject({ scanned: 1, redispatched: 2, settled: 0 });
  });

  test('a job still in Redis is left alone and counted in flight', async () => {
    const db = script([{ n: 1 }]);
    const pub = publisherFake({ present: [idOf(1)] });
    const { job, context } = build(db, pub);
    const result = await job.run(context);
    expect(pub.sent).toEqual([]);
    expect(result.summary).toMatchObject({ in_flight: 1, redispatched: 0 });
  });

  test('a row with a marker from every consumer, or an open failure row, or a version nobody reads, or no consumer, is settled and never sent', async () => {
    const db = script(
      [{ n: 1 }, { n: 2 }, { n: 3, version: 2 }, { n: 4, type: 'fixora.other.thing' }, { n: 5 }],
      [`${PROPERTY_CONSUMER}|${idOf(1)}`],
      [`${consumerOperation(PROPERTY_CONSUMER)}|${idOf(2)}`],
    );
    const pub = publisherFake();
    const { job, context } = build(db, pub);
    const result = await job.run(context);
    expect(db.settled.sort()).toEqual([idOf(1), idOf(2), idOf(3), idOf(4)].sort());
    expect(pub.asked).toEqual([idOf(5)]);
    expect(pub.sent).toEqual([idOf(5)]);
    expect(result.summary).toMatchObject({ scanned: 5, settled: 4, redispatched: 1 });
  });

  test('G-PROD-006-2: a row published late (parked, then restarted) is judged by when it was recorded, so an expired marker never brings a second delivery', async () => {
    const db = script([
      { n: 1, ageMs: 60_000, recordedAgeMs: MAX_AGE + 1, parkedBefore: true },
      { n: 2, ageMs: 60_000, recordedAgeMs: MAX_AGE - 1, parkedBefore: true },
    ]);
    const pub = publisherFake();
    const { job, context } = build(db, pub);
    await job.run(context);
    expect(pub.sent).toEqual([idOf(2)]);
    expect(db.recorded.map((r) => [r.jobType, r.jobId, r.code])).toEqual([
      ['event-redispatch', idOf(1), 'EVENT_REDISPATCH_EXPIRED'],
    ]);
  });

  test('G-PROD-006-2 (review M-1): an event never parked, published after a 31-day outage, keeps the old rule: left alone while Redis holds its job, sent again when Redis lost it', async () => {
    const late = { ageMs: 60_000, recordedAgeMs: 31 * DAY };
    const db = script([
      { n: 1, ...late },
      { n: 2, ...late },
    ]);
    const pub = publisherFake({ present: [idOf(1)] });
    const { job, context } = build(db, pub);
    const result = await job.run(context);
    expect(result.summary).toMatchObject({ in_flight: 1, redispatched: 1, expired: 0, settled: 0 });
    expect(pub.sent).toEqual([idOf(2)]);
    expect(db.recorded).toEqual([]);
  });

  test('only the consumers still owed are named: one has a marker, the other does not', async () => {
    const db = script([{ n: 1 }], [`${PROPERTY_CONSUMER}|${idOf(1)}`]);
    const pub = publisherFake();
    const { job, context, sink } = build(db, pub, {
      consumers: [consumer(PROPERTY_CONSUMER), consumer(OTHER_CONSUMER)],
    });
    await job.run(context);
    expect(
      sink.records.filter((r) => r.message === 'event redispatched').map((l) => l.consumer),
    ).toEqual([OTHER_CONSUMER]);
  });
});

describe('a job that ended as failed, with no record', () => {
  const id = idOf(1);
  const failed = (key: string, agoMs: number, stalled = true) =>
    publisherFake({ present: [id], failed: { [key]: { agoMs, stalled } } });

  test('is recorded once for each consumer still owed the event, and never sent', async () => {
    const db = script([{ n: 1 }], [`${OTHER_CONSUMER}|${id}`]);
    const pub = failed(`core-jobs|${id}`, 60_000);
    const { job, context, sink } = build(db, pub, {
      consumers: [consumer(PROPERTY_CONSUMER), consumer(OTHER_CONSUMER), consumer('a.third')],
    });
    const result = await job.run(context);
    expect(result).toMatchObject({
      outcome: 'succeeded',
      summary: { set_aside: 1, in_flight: 0, redispatched: 0, settled: 0 },
    });
    expect(db.recorded).toEqual([
      { jobType: `event-consumer:${PROPERTY_CONSUMER}`, jobId: id, code: 'EVENT_JOB_STALLED' },
      { jobType: 'event-consumer:a.third', jobId: id, code: 'EVENT_JOB_STALLED' },
    ]);
    expect(pub.sent).toEqual([]);
    expect(JSON.stringify(sink.records)).not.toContain('payload-value');
  });

  test('its own worker has a minute to write the record; a failure of another kind is UNKNOWN', async () => {
    const db = script([{ n: 1 }]);
    const early = build(db, failed(`core-jobs|${id}`, 59_999));
    expect((await early.job.run(early.context)).summary).toMatchObject({
      set_aside: 0,
      in_flight: 1,
    });
    expect(db.recorded).toEqual([]);
    const late = build(db, failed(`core-jobs|${id}`, 60_000, false));
    await late.job.run(late.context);
    expect(db.recorded.map((r) => r.code)).toEqual(['UNKNOWN']);
  });

  test('with an open record it is settled, as before', async () => {
    const db = script([{ n: 1 }], [], [`event-consumer:${PROPERTY_CONSUMER}|${id}`]);
    const { job, context } = build(db, failed(`core-jobs|${id}`, 60_000));
    await job.run(context);
    expect(db.recorded).toEqual([]);
    expect(db.settled).toEqual([id]);
  });

  test.each([
    ['fixora.diagnosis_ai.media_uploaded', 'ai-media:ValidateMedia'],
    ['fixora.diagnosis_ai.diagnostic_case_submitted', 'ai-media:RunOrchestrator'],
  ])('of the AI worker: %s is recorded as %s', async (type, jobType) => {
    const db = script([{ n: 1, type }]);
    const { job, context } = build(db, failed(`ai-media|${id}`, 60_000));
    await job.run(context);
    expect(db.recorded).toEqual([{ jobType, jobId: id, code: 'EVENT_JOB_STALLED' }]);
  });
});

describe('FIX-PLAT-011 V-5: the fixture watermark', () => {
  const WATERMARK = new Date(NOW.getTime() - DAY);
  const keepOut = { consumers: new Set([OTHER_CONSUMER]), recordedBefore: WATERMARK };

  test('a published, unsettled row older than the watermark is not handed to a held-back consumer; a newer one is', async () => {
    const db = script([
      { n: 1, ageMs: 3 * DAY },
      { n: 2, ageMs: 60_000 },
    ]);
    const pub = publisherFake();
    const { job, context, sink } = build(db, pub, {
      consumers: [consumer(OTHER_CONSUMER)],
      keepOutBefore: keepOut,
    });
    const result = await job.run(context);
    // the old row is owed to nobody: settled, never sent
    expect(db.settled).toEqual([idOf(1)]);
    expect(pub.sent).toEqual([idOf(2)]);
    expect(result.summary).toMatchObject({ scanned: 2, settled: 1, redispatched: 1, expired: 0 });
    expect(
      sink.records.filter((r) => r.message === 'event redispatched').map((l) => l.consumer),
    ).toEqual([OTHER_CONSUMER]);
  });

  test('another consumer is still owed the old row: only the held-back one is left out', async () => {
    const db = script([{ n: 1, ageMs: 3 * DAY }]);
    const pub = publisherFake();
    const { job, context, sink } = build(db, pub, {
      consumers: [consumer(PROPERTY_CONSUMER), consumer(OTHER_CONSUMER)],
      keepOutBefore: keepOut,
    });
    await job.run(context);
    expect(pub.sent).toEqual([idOf(1)]);
    expect(
      sink.records.filter((r) => r.message === 'event redispatched').map((l) => l.consumer),
    ).toEqual([PROPERTY_CONSUMER]);
  });

  test('without the option (every deployment but a fixture run) the old row is redispatched as before', async () => {
    const db = script([{ n: 1, ageMs: 3 * DAY }]);
    const pub = publisherFake();
    const { job, context } = build(db, pub, { consumers: [consumer(OTHER_CONSUMER)] });
    await job.run(context);
    expect(pub.sent).toEqual([idOf(1)]);
  });
});

describe('the window arithmetic', () => {
  test('the cutoff is the marker window less the redelivery horizon of the same settings', () => {
    const horizon = redeliveryHorizonMs(
      { maxAttempts: 5, backoffMaxMs: 60_000, publishTimeoutMs: 10_000 },
      {
        concurrency: 1,
        maxAttempts: 5,
        backoffBaseMs: 1_000,
        backoffMaxMs: 60_000,
        jobTimeoutMs: 30_000,
        jobRetentionMs: 60_000,
      },
    );
    expect(MARKER_WINDOW_MS - horizon).toBeGreaterThan(0);
    expect(MARKER_WINDOW_MS - horizon).toBeLessThan(MARKER_WINDOW_MS);
  });

  test('a row just inside the cutoff is redispatched; just past it is recorded for an operator, settled and never sent', async () => {
    const db = script([
      { n: 1, ageMs: MAX_AGE - 1_000 },
      { n: 2, ageMs: MAX_AGE + 1_000 },
      { n: 3, ageMs: MARKER_WINDOW_MS + DAY },
    ]);
    const pub = publisherFake();
    const { job, context, sink } = build(db, pub);
    // oldest first: rows 3 and 2 are past the cutoff
    const result = await job.run(context);
    expect(pub.sent).toEqual([idOf(1)]);
    expect(db.recorded).toEqual([
      { jobType: 'event-redispatch', jobId: idOf(3), code: 'EVENT_REDISPATCH_EXPIRED' },
      { jobType: 'event-redispatch', jobId: idOf(2), code: 'EVENT_REDISPATCH_EXPIRED' },
    ]);
    expect(db.settled.sort()).toEqual([idOf(2), idOf(3)].sort());
    expect(result.summary).toMatchObject({ expired: 2, redispatched: 1 });
    expect(sink.records.some((r) => r.error_code === 'EVENT_REDISPATCH_EXPIRED')).toBe(true);
  });

  test('a past-cutoff row nothing is owed is just settled, not recorded', async () => {
    const db = script([{ n: 1, ageMs: MAX_AGE + 1_000 }], [`${PROPERTY_CONSUMER}|${idOf(1)}`]);
    const { job, context } = build(db, publisherFake());
    await job.run(context);
    expect(db.recorded).toEqual([]);
    expect(db.settled).toEqual([idOf(1)]);
  });
});

describe('the counters', () => {
  test('events.redispatch.expired counts a row recorded for an operator and events.redispatch.redispatched counts each consumer sent again', async () => {
    const exporter = createMemoryExporter();
    const telemetry = createTelemetry({
      identity: { service_name: 'fixora-worker', service_version: 't', environment: 'development' },
      exporter,
    });
    const db = script([
      { n: 1, ageMs: MAX_AGE + 1_000 },
      { n: 2, ageMs: MAX_AGE + 2_000 },
      { n: 3 },
    ]);
    const { job, context } = build(db, publisherFake(), {
      consumers: [consumer(PROPERTY_CONSUMER), consumer(OTHER_CONSUMER)],
      telemetry,
    });
    await job.run(context);
    const total = (name: string): number =>
      exporter.records
        .filter((r) => r.kind === 'metric' && r.name === name)
        .reduce((sum, r) => sum + (r.kind === 'metric' ? r.value : 0), 0);
    expect(total('events.redispatch.expired')).toBe(2);
    expect(total('events.redispatch.redispatched')).toBe(2); // row 3, two consumers
  });
});

describe('failures', () => {
  test('Redis down: nothing is read, sent or marked and the run reports failed', async () => {
    const db = script([{ n: 1 }]);
    const pub = publisherFake({ available: false });
    const { job, context } = build(db, pub);
    const result = await job.run(context);
    expect(result.outcome).toBe('failed');
    expect(db.reads).toEqual([]);
    expect(pub.sent).toEqual([]);
    expect(db.settled).toEqual([]);
  });

  test('a lookup that fails mid-run stops the run with the stable code; the unsent row is not marked', async () => {
    const db = script([{ n: 1 }]);
    const pub = publisherFake({ hasJobError: new AppError(REDIS_UNAVAILABLE) });
    const { job, context } = build(db, pub);
    const result = await job.run(context);
    expect(result).toMatchObject({ outcome: 'failed', summary: { stopped: 'REDIS_UNAVAILABLE' } });
    expect(pub.sent).toEqual([]);
    expect(db.settled).toEqual([]);
  });

  test('pages are walked by keyset until a short page, and a stopped run reports interrupted', async () => {
    const db = script(
      [
        { n: 1, ageMs: 3000 },
        { n: 2, ageMs: 2000 },
        { n: 3, ageMs: 1000 },
      ],
      [
        `${PROPERTY_CONSUMER}|${idOf(1)}`,
        `${PROPERTY_CONSUMER}|${idOf(2)}`,
        `${PROPERTY_CONSUMER}|${idOf(3)}`,
      ],
    );
    const { job, context } = build(db, publisherFake(), { pageSize: 2 });
    await job.run(context);
    expect(db.reads.length).toBeGreaterThanOrEqual(2);
    expect(db.settled.sort()).toEqual([idOf(1), idOf(2), idOf(3)].sort());
    const stopped = await build(script([{ n: 1 }]), publisherFake()).job.run({
      ...context,
      boundReached: () => true,
    });
    expect(stopped.outcome).toBe('interrupted');
  });
});

describe('construction', () => {
  test('is a scheduler job named event-redispatch with the engineering constants, and refuses bad settings', () => {
    const { job } = build(script([]), publisherFake());
    expect(job).toMatchObject({ name: 'event-redispatch', intervalMs: 60_000, runBoundMs: 30_000 });
    expect(EVENT_REDISPATCH_SETTINGS.runBoundMs).toBeLessThan(EVENT_REDISPATCH_SETTINGS.intervalMs);
    const base = {
      database: script([]).database as never,
      publisher: publisherFake().publisher as never,
      consumers: [],
      remoteDeliveries: [],
      logger: build(script([]), publisherFake()).sink as never,
      telemetry: NOOP_TELEMETRY,
      maxAgeMs: 1,
    };
    expect(() =>
      createRedispatchJob({ ...base, settings: { intervalMs: 10, runBoundMs: 10, pageSize: 5 } }),
    ).toThrow(TypeError);
    expect(() =>
      createRedispatchJob({ ...base, settings: { intervalMs: 10, runBoundMs: 5, pageSize: 0 } }),
    ).toThrow(TypeError);
  });
});

describe('G-OPS-004-7: each queue of a Diagnosis event is judged alone', () => {
  const SUBMITTED = 'fixora.diagnosis_ai.diagnostic_case_submitted';
  const UPLOADED = 'fixora.diagnosis_ai.media_uploaded';
  const TIMELINE = 'ops-timeline.diagnosis_ai.diagnostic_case_submitted';
  const CASE_DONE = 'diagnosis.ai-case-finished';
  const consumers = [consumer(TIMELINE, SUBMITTED)];
  const row = [{ n: 1, type: SUBMITTED }];

  const sweep = async (
    markers: string[],
    failures: string[],
    present: string[],
    rows: RowSpec[] = row,
  ) => {
    const db = script(rows, markers, failures);
    const pub = publisherFake({ present });
    const { job, context, sink } = build(db, pub, { consumers });
    const { summary } = await job.run(context);
    return { settled: db.settled, sentTo: pub.sentTo, recorded: db.recorded, summary, sink };
  };

  test('both jobs lost: both queues get the event again', async () => {
    const result = await sweep([], [], []);
    expect(result.sentTo).toEqual([`core-jobs|${idOf(1)}`, `ai-media|${idOf(1)}`]);
    expect(result.settled).toEqual([]);
    expect(
      result.sink.records
        .filter((r) => r.message === 'event redispatched')
        .map((r) => [r.consumer, r.queue]),
    ).toEqual([
      [TIMELINE, 'core-jobs'],
      [CASE_DONE, 'ai-media'],
    ]);
  });

  test('the timeline has it and the AI job is lost: only the AI queue gets it again', async () => {
    const result = await sweep([`${TIMELINE}|${idOf(1)}`], [], []);
    expect(result.sentTo).toEqual([`ai-media|${idOf(1)}`]);
    expect(result.settled).toEqual([]);
  });

  test('the AI work is finished and the timeline is owed: only core-jobs gets it, never the AI queue', async () => {
    const result = await sweep([`${CASE_DONE}|${idOf(1)}`], [], []);
    expect(result.sentTo).toEqual([`core-jobs|${idOf(1)}`]);
  });

  test('an AI job still held does not hide a lost timeline job (a deployment: the event was sent to ai-media alone)', async () => {
    const result = await sweep([], [], [`ai-media|${idOf(1)}`]);
    expect(result.sentTo).toEqual([`core-jobs|${idOf(1)}`]);
    expect(result.summary).toMatchObject({ in_flight: 1, redispatched: 1 });
  });

  test('settled only when both halves are finished', async () => {
    const both = await sweep([`${TIMELINE}|${idOf(1)}`, `${CASE_DONE}|${idOf(1)}`], [], []);
    expect(both).toMatchObject({ settled: [idOf(1)], sentTo: [] });
  });

  test.each(['ai-media:RunOrchestrator', 'ai-orchestrator-router', 'ai-media-router'])(
    'an open %s failure owns the AI half: a person has it, and it is not sent again',
    async (type) => {
      const result = await sweep([`${TIMELINE}|${idOf(1)}`], [`${type}|${idOf(1)}`], []);
      expect(result).toMatchObject({ settled: [idOf(1)], sentTo: [] });
    },
  );

  test('the admission of an upload is not its end: the AI half stays owed until the finished marker', async () => {
    const rows = [{ n: 1, type: UPLOADED }];
    const admitted = await sweep([`diagnosis.media-uploaded|${idOf(1)}`], [], [], rows);
    expect(admitted).toMatchObject({ settled: [], sentTo: [`ai-media|${idOf(1)}`] });
    const failed = await sweep([], [`ai-media:ExtractFrames|${idOf(1)}`], [], rows);
    expect(failed).toMatchObject({ settled: [idOf(1)], sentTo: [] });
    const finished = await sweep([`diagnosis.ai-media-finished|${idOf(1)}`], [], [], rows);
    expect(finished).toMatchObject({ settled: [idOf(1)], sentTo: [] });
  });

  test('past the cutoff with the AI half never done: one record for a person, sent nowhere', async () => {
    const rows = [{ n: 1, type: SUBMITTED, ageMs: MAX_AGE + DAY }];
    const result = await sweep([`${TIMELINE}|${idOf(1)}`], [], [], rows);
    expect(result.recorded).toEqual([
      { jobType: 'event-redispatch', jobId: idOf(1), code: 'EVENT_REDISPATCH_EXPIRED' },
    ]);
    expect(result).toMatchObject({ settled: [idOf(1)], sentTo: [] });
  });
});
