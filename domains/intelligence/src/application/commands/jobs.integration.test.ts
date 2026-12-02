import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { systemActorId } from '@fixora/platform-events';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type IntelligenceApplication,
  composeIntelligenceApplication,
} from '../../contracts/application.js';
import {
  OPERATIONAL_EVENT_COUNTS,
  PROJECTED_EVENT_TYPES,
  PROJECTION_REBUILT,
} from '../../contracts/events.js';
import type { EventProjection } from '../../domain/aggregates/model.js';
import { metricRepository } from '../../infrastructure/repositories/metric-repository.js';
import { projectionRepository } from '../../infrastructure/repositories/projection-repository.js';
import {
  newId,
  useTestDatabase,
} from '../../infrastructure/repositories/intelligence.test-support.js';
import {
  type WorkerHarness,
  composeWorkerFor,
  consumerNamed,
  deliver,
  envelopeOf,
  jobContext,
  withContext,
} from './application.test-support.js';
import {
  COMPUTE_METRICS_JOB,
  COMPUTE_METRICS_JOB_NAME,
  REBUILD_PROJECTION_JOB,
  REBUILD_PROJECTION_JOB_NAME,
} from './jobs.js';
import { projectionConsumerName } from './projection-consumers.js';

/**
 * FIX-INT-004 against a real PostgreSQL (plan D-1 to D-6, section 6): the eight projection
 * consumers and the two scheduled jobs over the composed worker, with a scripted canonical event
 * source and the real outbox. The projection is one row, so the tests are one story in order: the
 * first build, the values of closed periods, a late event marking the projection stale, the staff
 * rebuild and its announcement, then each way a run ends without completing.
 *
 * The clock is 2026-12-10 12:00 UTC and the settle margin one hour (test settings), so every UTC
 * day up to 9 December is closed and 10 December is open.
 */
const MARKET_A = newId();
const MARKET_B = newId();
const day = (d: number, hour = 9): Date =>
  new Date(`2026-12-${String(d).padStart(2, '0')}T${String(hour).padStart(2, '0')}:00:00.000Z`);

describe('FIX-INT-004: ProjectCanonicalEvents, ComputeMetrics and RebuildAnalyticsProjection', () => {
  const { db, inTx } = useTestDatabase(testing, { beforeAll, afterAll });
  let h: WorkerHarness;
  let staff: IntelligenceApplication;
  beforeAll(() => {
    h = composeWorkerFor(db());
    staff = composeIntelligenceApplication({
      database: db(),
      logger: h.logger,
      minimumGroupSize: null,
    });
  });

  const run = <T>(work: (tx: Transaction) => Promise<T>) => withContext(() => inTx(work));
  const projection = async (): Promise<EventProjection> => {
    const found = await run((tx) =>
      projectionRepository.findProjection(tx, OPERATIONAL_EVENT_COUNTS),
    );
    if (found === undefined) throw new Error('no projection');
    return found;
  };
  const facts = async () =>
    run(async (tx) => projectionRepository.listFacts(tx, (await projection()).id, 100));
  /** The stored values of a metric key, as `[day, market, numerator, denominator, sources]`. */
  const valuesOf = async (metricKey: string) => {
    const definition = await run((tx) => metricRepository.findMetricDefinition(tx, metricKey, 1));
    if (definition === undefined) return [];
    const values = await run((tx) => metricRepository.listMetricValues(tx, definition.id, 100));
    return values
      .map((v) => [
        v.periodStart.toISOString().slice(0, 10),
        v.marketId,
        v.numerator,
        v.denominator,
        v.sourceEventIds.length,
      ])
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  };
  /** One canonical event: recorded at its source and, unless `sourceOnly`, delivered. */
  const event = async (
    constant: string,
    occurredAt: Date,
    marketId: string | null,
    options: { sourceOnly?: boolean } = {},
  ) => {
    const eventType = PROJECTED_EVENT_TYPES[constant];
    if (eventType === undefined) throw new Error(`not projected: ${constant}`);
    const envelope = envelopeOf({ eventType, payload: {}, occurredAt, marketId });
    h.source.add(envelope);
    if (options.sourceOnly !== true) {
      await deliver(
        db(),
        consumerNamed(h.worker.projectionConsumers, projectionConsumerName(constant)),
        envelope,
      );
    }
    return envelope;
  };
  const rebuildJob = (bound = false) =>
    withContext(() => h.worker.rebuildProjectionJob.run(jobContext(bound)));
  const computeJob = (bound = false) =>
    withContext(() => h.worker.computeMetricsJob.run(jobContext(bound)));
  const auditsOf = async (key: string) =>
    (await readAuditEvents(db(), { actorId: systemActorId(key) })).map((a) => [
      a.action,
      (a.before_summary as { state: string }).state,
      a.after_summary,
    ]);
  const define = (metricKey: string) =>
    run((tx) =>
      staff.commands.defineMetric(tx, {
        actor: { type: 'user', userId: newId() },
        metricKey,
        body: { reason: 'reviewed list' },
      }),
    );
  const staffRebuild = async () => {
    const current = await projection();
    await run((tx) =>
      staff.commands.rebuildProjection(tx, {
        actor: { type: 'user', userId: newId() },
        projectionKey: OPERATIONAL_EVENT_COUNTS,
        expectedVersion: current.version,
        body: { expected_version: current.version, reason: 'a late event' },
      }),
    );
  };

  test('the jobs are scheduled jobs with the composed settings and their registered names', () => {
    expect(h.worker.computeMetricsJob).toMatchObject({
      name: COMPUTE_METRICS_JOB_NAME,
      intervalMs: 1_000,
      runBoundMs: 30_000,
    });
    expect(h.worker.rebuildProjectionJob).toMatchObject({
      name: REBUILD_PROJECTION_JOB_NAME,
      intervalMs: 1_000,
      runBoundMs: 30_000,
    });
    expect(h.worker.projectionConsumers.map((c) => [c.name, c.eventType])).toEqual(
      Object.entries(PROJECTED_EVENT_TYPES).map(([constant, eventType]) => [
        projectionConsumerName(constant),
        eventType,
      ]),
    );
  });

  test('a consumer records one fact per event: its reference, constant, instant and market, nothing of the payload; twice is once', async () => {
    const eventType = PROJECTED_EVENT_TYPES.SAFETY_ESCALATED ?? '';
    const envelope = envelopeOf({
      eventType,
      payload: { diagnostic_case_id: newId(), severity: 'NEEDLE_SEVERITY' },
      occurredAt: day(8),
      marketId: MARKET_A,
    });
    h.source.add(envelope);
    const consumer = consumerNamed(
      h.worker.projectionConsumers,
      projectionConsumerName('SAFETY_ESCALATED'),
    );
    expect(await deliver(db(), consumer, envelope)).toEqual({
      outcome: 'applied',
      result: 'applied',
    });
    expect(await deliver(db(), consumer, envelope)).toEqual({ outcome: 'duplicate' });
    // past the marker (a replay, a marker that expired): the fact's own key
    expect(await run((tx) => consumer.handle(tx, envelope))).toBe('skipped');
    const stored = await facts();
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      factType: 'SAFETY_ESCALATED',
      sourceEventType: 'SAFETY_ESCALATED',
      sourceEventId: envelope.event_id,
      occurredAt: day(8),
      marketId: MARKET_A,
      serviceRegionId: null,
    });
    expect(JSON.stringify(stored)).not.toContain('NEEDLE_SEVERITY');
    // the consumer never moves the watermark or the state (D-3)
    expect(await projection()).toMatchObject({ state: 'PENDING', lastSourceEventId: null });
    // a malformed envelope is the producer's fault and writes nothing
    await expect(
      deliver(db(), consumer, { ...envelopeOf({ eventType, payload: {} }), event_id: 'nope' }),
    ).rejects.toThrow(TypeError);
    expect(await facts()).toHaveLength(1);
  });

  test('ComputeMetrics leaves a projection that is not CURRENT alone', async () => {
    const result = await computeJob();
    expect(result).toMatchObject({
      outcome: 'succeeded',
      summary: { steps: 1, values_written: 0, marked_stale: 0 },
    });
    expect(await projection()).toMatchObject({ state: 'PENDING', lastSourceEventId: null });
  });

  test('the first build replays the source in pages, each fact once, and completes only at the head: built, audited, not announced', async () => {
    // one delivered already; six the consumers never saw (recorded before this domain consumed)
    await event('SAFETY_ESCALATED', day(8, 10), MARKET_A, { sourceOnly: true });
    await event('SAFETY_ESCALATED', day(8, 11), null, { sourceOnly: true });
    await event('HUMAN_REVIEW_REQUESTED', day(8, 12), MARKET_A, { sourceOnly: true });
    await event('AI_ANALYSIS_COMPLETED', day(8, 13), MARKET_A, { sourceOnly: true });
    await event('AI_ANALYSIS_COMPLETED', day(8, 14), MARKET_A, { sourceOnly: true });
    // a review requested where no analysis completed: a ratio with nothing below it
    const last = await event('HUMAN_REVIEW_REQUESTED', day(9), MARKET_B, { sourceOnly: true });

    // stopped before its first step: nothing happens
    expect(await rebuildJob(true)).toMatchObject({ outcome: 'interrupted', summary: { steps: 0 } });
    expect(await facts()).toHaveLength(1);

    const result = await rebuildJob();
    expect(result).toEqual({
      outcome: 'succeeded',
      summary: {
        steps: 3,
        values_written: 0,
        events_replayed: 7,
        marked_stale: 0,
        completed: 1,
        failed: 0,
        error_codes: [],
      },
    });
    expect(await facts()).toHaveLength(7);
    const built = await projection();
    expect(built).toMatchObject({
      state: 'CURRENT',
      lastSourceEventId: last.event_id,
      lastSourceOccurredAt: day(9),
    });
    expect(await auditsOf(REBUILD_PROJECTION_JOB)).toEqual([
      [
        'intelligence.projection.built',
        'PENDING',
        {
          projection_key: OPERATIONAL_EVENT_COUNTS,
          state: 'CURRENT',
          version: built.version,
          operations: ['completeBuild'],
        },
      ],
    ]);
    // a first build is not a rebuild: PROJECTION_REBUILT is not written
    expect(await readOutboxEvents(db(), { aggregateId: built.id })).toEqual([]);
    // a CURRENT projection is not the rebuild job's
    expect(await rebuildJob()).toMatchObject({
      outcome: 'succeeded',
      summary: { steps: 1, events_replayed: 0, completed: 0 },
    });
  });

  test('ComputeMetrics writes one value per stored definition, closed UTC day and market, with its sources; an open day and an empty denominator have none', async () => {
    // no definition is stored yet: nothing to compute
    expect(await computeJob()).toMatchObject({ summary: { values_written: 0 } });
    await define('SAFETY_ESCALATIONS');
    await define('HUMAN_REVIEW_RATE');
    // today (10 December) is not closed
    const open = await event('SAFETY_ESCALATED', day(10, 8), MARKET_A);

    const result = await computeJob();
    expect(result).toMatchObject({
      outcome: 'succeeded',
      summary: { values_written: 3, marked_stale: 0, failed: 0, error_codes: [] },
    });
    expect(await valuesOf('SAFETY_ESCALATIONS')).toEqual([
      ['2026-12-08', MARKET_A, 2, null, 2],
      ['2026-12-08', null, 1, null, 1],
    ]);
    // one review requested over two analyses completed, each of the three events a source
    expect(await valuesOf('HUMAN_REVIEW_RATE')).toEqual([['2026-12-08', MARKET_A, 1, 2, 3]]);
    // a metric of the list that staff have not defined has no value
    expect(await valuesOf('MANUAL_DISPATCHES')).toEqual([]);
    // the watermark is the newest fact applied
    expect(await projection()).toMatchObject({
      state: 'CURRENT',
      lastSourceEventId: open.event_id,
      lastSourceOccurredAt: day(10, 8),
    });

    // a second run writes nothing: a value is written once
    expect(await computeJob()).toMatchObject({
      outcome: 'succeeded',
      summary: { values_written: 0, marked_stale: 0 },
    });
    // a new period (a market with no value yet) is not a late event: it is computed
    await event('SAFETY_ESCALATED', day(8, 15), MARKET_B);
    expect(await computeJob()).toMatchObject({ summary: { values_written: 1, marked_stale: 0 } });
    expect(await valuesOf('SAFETY_ESCALATIONS')).toHaveLength(3);
  });

  test('the page size bounds one step: the values of many periods take several steps', async () => {
    for (const d of [1, 2, 3, 4]) await event('SAFETY_ESCALATED', day(d), MARKET_A);
    const result = await computeJob();
    expect(result).toMatchObject({ outcome: 'succeeded', summary: { values_written: 4 } });
    expect((result.summary as { steps: number }).steps).toBeGreaterThan(1);
    expect(await computeJob()).toMatchObject({ summary: { values_written: 0, marked_stale: 0 } });
  });

  test('a late event marks the projection STALE (audited); nothing is recomputed in place and nothing more is computed', async () => {
    const before = await valuesOf('SAFETY_ESCALATIONS');
    // an event of a period and market whose value is already written
    await event('SAFETY_ESCALATED', day(8, 16), MARKET_A);
    const current = await projection();
    const result = await computeJob();
    expect(result).toMatchObject({
      outcome: 'succeeded',
      summary: { steps: 1, values_written: 0, marked_stale: 1, failed: 0 },
    });
    const stale = await projection();
    expect(stale).toMatchObject({ state: 'STALE', version: current.version + 1 });
    expect(await valuesOf('SAFETY_ESCALATIONS')).toEqual(before);
    expect((await auditsOf(COMPUTE_METRICS_JOB)).at(-1)).toEqual([
      'intelligence.projection.marked-stale',
      'CURRENT',
      {
        projection_key: OPERATIONAL_EVENT_COUNTS,
        state: 'STALE',
        version: stale.version,
        operations: ['markStale'],
      },
    ]);
    // a stale projection waits for staff: neither job touches it
    expect(await computeJob()).toMatchObject({ summary: { marked_stale: 0, values_written: 0 } });
    expect(await rebuildJob()).toMatchObject({ summary: { events_replayed: 0, completed: 0 } });
    expect(await projection()).toMatchObject({ state: 'STALE', version: stale.version });
    expect((await auditsOf(COMPUTE_METRICS_JOB)).length).toBe(1);
  });

  test('a rebuild that cannot read its source, or reads a malformed or disordered page, ends partial with a code and writes nothing', async () => {
    await staffRebuild();
    expect(await projection()).toMatchObject({ state: 'REBUILDING', lastSourceEventId: null });
    expect(await facts()).toEqual([]);

    h.source.refuse = true;
    expect(await rebuildJob()).toMatchObject({
      outcome: 'partial',
      summary: { steps: 0, events_replayed: 0, completed: 0, failed: 1, error_codes: ['INTERNAL'] },
    });
    h.source.refuse = false;

    const readAfter = h.source.readAfter.bind(h.source);
    const answers: ((page: readonly unknown[]) => unknown)[] = [
      (page) => [...page].reverse(),
      (page) => page.map((e) => ({ ...(e as object), eventId: 'nope' })),
      (page) => page.map((e) => ({ ...(e as object), eventType: 'fixora.growth.other' })),
      () => 'nothing',
    ];
    for (const answer of answers) {
      h.source.readAfter = async (tx, input) =>
        answer(await readAfter(tx, input)) as ReturnType<typeof readAfter>;
      expect(await rebuildJob()).toMatchObject({
        outcome: 'partial',
        summary: { events_replayed: 0, completed: 0, failed: 1, error_codes: ['CONTRACT_FAULT'] },
      });
      // the step's transaction rolled back: no fact of the page, no watermark
      expect(await facts()).toEqual([]);
      expect(await projection()).toMatchObject({ state: 'REBUILDING', lastSourceEventId: null });
    }

    // a source that has a head but answers no event after the watermark: never completed as current
    h.source.readAfter = () => Promise.resolve([]);
    expect(await rebuildJob()).toMatchObject({
      outcome: 'partial',
      summary: { steps: 1, completed: 0, failed: 1, error_codes: ['WATERMARK_NOT_AT_HEAD'] },
    });
    expect(await projection()).toMatchObject({ state: 'REBUILDING' });
    h.source.readAfter = readAfter;

    const warned = h.sink.records.filter((e) => e.message === 'intelligence job step failed');
    expect(warned.length).toBe(5);
    expect(warned.every((e) => e.level === 'warn')).toBe(true);
  });

  test('the rebuild replays every recorded event, recomputes the values, returns to CURRENT and announces PROJECTION_REBUILT once', async () => {
    const total = h.source.events.length;
    // a run stopped by its bound is resumed from the stored watermark by the next
    let steps = 0;
    const first = await withContext(() =>
      h.worker.rebuildProjectionJob.run({ ...jobContext(), boundReached: () => steps++ >= 1 }),
    );
    expect(first).toMatchObject({
      outcome: 'interrupted',
      summary: { steps: 1, events_replayed: 3, completed: 0 },
    });
    expect(await facts()).toHaveLength(3);
    expect(await projection()).toMatchObject({ state: 'REBUILDING' });

    const result = await rebuildJob();
    expect(result).toMatchObject({
      outcome: 'succeeded',
      summary: { events_replayed: total - 3, completed: 1, failed: 0, error_codes: [] },
    });
    expect(await facts()).toHaveLength(total);
    const rebuilt = await projection();
    expect(rebuilt.state).toBe('CURRENT');
    // the late event is counted now; the open day still has no value
    expect(await valuesOf('SAFETY_ESCALATIONS')).toEqual(
      [
        ['2026-12-01', MARKET_A, 1, null, 1],
        ['2026-12-02', MARKET_A, 1, null, 1],
        ['2026-12-03', MARKET_A, 1, null, 1],
        ['2026-12-04', MARKET_A, 1, null, 1],
        ['2026-12-08', MARKET_A, 3, null, 3],
        ['2026-12-08', MARKET_B, 1, null, 1],
        ['2026-12-08', null, 1, null, 1],
      ].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
    );
    expect(await valuesOf('HUMAN_REVIEW_RATE')).toEqual([['2026-12-08', MARKET_A, 1, 2, 3]]);

    expect((await auditsOf(REBUILD_PROJECTION_JOB)).at(-1)).toEqual([
      'intelligence.projection.rebuilt',
      'REBUILDING',
      {
        projection_key: OPERATIONAL_EVENT_COUNTS,
        state: 'CURRENT',
        version: rebuilt.version,
        operations: ['completeRebuild'],
      },
    ]);
    const announced = await readOutboxEvents(db(), { aggregateId: rebuilt.id });
    expect(announced).toHaveLength(1);
    expect(announced[0]).toMatchObject({
      event_type: PROJECTION_REBUILT.eventType,
      event_version: 1,
      aggregate_type: 'EventProjection',
      actor_type: 'system',
      actor_id: systemActorId(REBUILD_PROJECTION_JOB),
      market_id: null,
      payload_json: {
        event_projection_id: rebuilt.id,
        projection_key: OPERATIONAL_EVENT_COUNTS,
        rebuilt_at: rebuilt.stateChangedAt.toISOString(),
      },
    });
    // served again, and stable: neither job has anything left to do
    expect(await computeJob()).toMatchObject({ summary: { values_written: 0, marked_stale: 0 } });
    expect(await rebuildJob()).toMatchObject({ summary: { events_replayed: 0, completed: 0 } });
    expect(await readOutboxEvents(db(), { aggregateId: rebuilt.id })).toHaveLength(1);
  });

  test('no log line of a run carries an event id or a market', () => {
    const text = JSON.stringify(h.sink.records);
    for (const e of h.source.events) expect(text).not.toContain(e.eventId);
    expect(text).not.toContain(MARKET_A);
    expect(text).not.toContain(MARKET_B);
  });
});
