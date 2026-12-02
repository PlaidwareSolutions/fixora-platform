import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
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
import { METRIC_CATALOG } from '../../domain/value-objects/metric-catalog.js';
import { metricRepository } from '../../infrastructure/repositories/metric-repository.js';
import { projectionRepository } from '../../infrastructure/repositories/projection-repository.js';
import {
  deferred,
  newId,
  useTestDatabase,
} from '../../infrastructure/repositories/intelligence.test-support.js';
import {
  TEST_JOB_SETTINGS,
  type WorkerHarness,
  composeWorkerFor,
  consumerNamed,
  deliver,
  envelopeOf,
  jobContext,
  withContext,
} from './application.test-support.js';
import {
  type ExpectedValue,
  constantOf,
  expectedValues,
  sortValues,
} from './battery.test-support.js';
import { projectionConsumerName } from './projection-consumers.js';

/**
 * FIX-INT-005 plan D-7, D-8 (requirement step 3 and "a rebuild racing new events"; invariant 6;
 * AC "rebuild equality is tested") against a real PostgreSQL, over the composed worker with a
 * scripted canonical event source and the real outbox.
 *
 * - **Equality against an oracle.** The stored facts must equal the source's events, each once,
 *   and the stored values of every listed metric must equal `expectedValues`, which computes them
 *   from the events alone with other code than the jobs. So "the rebuild equals the original" is
 *   held twice: to the build before it and to the oracle.
 * - **Drop and rebuild.** The staff rebuild deletes every fact and value (new row ids prove it);
 *   the job replays the same events and ends with the same content, however often it is run and
 *   wherever a run is cut.
 * - **New events racing the rebuild.** Events recorded while a rebuild runs (ahead of the
 *   watermark, behind it, delivered by a consumer or only recorded at the source, and consumers
 *   running at the same instant as the job) end counted exactly once.
 * - **Failure and retry.** A source that refuses in the middle ends the run `partial`; the next run
 *   resumes from the stored watermark and ends equal.
 *
 * The clock is 2026-12-10 12:00 UTC and the settle margin one hour (test settings), so every UTC
 * day up to 9 December is closed and 10 December is open. The projection is one row, so the tests
 * are one story in order.
 */
const MARKET_A = newId();
const MARKET_B = newId();
const CONSTANTS = Object.keys(PROJECTED_EVENT_TYPES);
const at = (d: number, hour: number, minute = 0): Date =>
  new Date(Date.UTC(2026, 11, d, hour, minute));

describe('FIX-INT-005: rebuild equality and a rebuild racing new events', () => {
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
    run(async (tx) => projectionRepository.listFacts(tx, (await projection()).id, 1000));
  /** The stored facts as the source would list them, and their row ids. */
  const factContent = async () =>
    (await facts())
      .map((f) =>
        JSON.stringify([f.sourceEventId, f.factType, f.occurredAt.toISOString(), f.marketId]),
      )
      .sort();
  const sourceContent = () =>
    h.source.events
      .map((e) =>
        JSON.stringify([
          e.eventId,
          constantOf(e.eventType),
          e.occurredAt.toISOString(),
          e.marketId,
        ]),
      )
      .sort();
  /** Every stored value of every listed metric, in the oracle's shape, and the value row ids. */
  const stored = async (): Promise<{ values: ExpectedValue[]; ids: string[] }> => {
    const values: ExpectedValue[] = [];
    const ids: string[] = [];
    for (const entry of METRIC_CATALOG) {
      const definition = await run((tx) =>
        metricRepository.findMetricDefinition(tx, entry.metricKey, entry.definitionVersion),
      );
      if (definition === undefined) throw new Error(`not defined: ${entry.metricKey}`);
      const rows = await run((tx) => metricRepository.listMetricValues(tx, definition.id, 1000));
      for (const v of rows) {
        ids.push(v.id);
        values.push([
          entry.metricKey,
          v.periodStart.toISOString().slice(0, 10),
          v.marketId,
          v.numerator,
          v.denominator,
          [...v.sourceEventIds].sort(),
        ]);
      }
    }
    return { values: sortValues(values), ids };
  };
  const oracle = () =>
    expectedValues(h.source.events, { now: h.now, settleMs: TEST_JOB_SETTINGS.settleMs });
  /** The whole proof: facts equal the source, values equal the oracle, CURRENT at the head. */
  const expectFaithful = async () => {
    expect(await factContent()).toEqual(sourceContent());
    expect((await stored()).values).toEqual(oracle());
    const p = await projection();
    const head = await h.source.readNewest(undefined as never, {
      eventTypes: Object.values(PROJECTED_EVENT_TYPES),
    });
    expect([p.state, p.lastSourceEventId, p.lastSourceOccurredAt?.toISOString()]).toEqual([
      'CURRENT',
      head?.sourceEventId,
      head?.occurredAt.toISOString(),
    ]);
  };

  /** One canonical event: recorded at its source and, unless `sourceOnly`, delivered. */
  const make = (constant: string, occurredAt: Date, marketId: string | null) => {
    const eventType = PROJECTED_EVENT_TYPES[constant];
    if (eventType === undefined) throw new Error(`not projected: ${constant}`);
    return envelopeOf({ eventType, payload: {}, occurredAt, marketId });
  };
  const consume = (envelope: ReturnType<typeof envelopeOf>) =>
    deliver(
      db(),
      consumerNamed(
        h.worker.projectionConsumers,
        projectionConsumerName(constantOf(envelope.event_type)),
      ),
      envelope,
    );
  const event = async (
    constant: string,
    occurredAt: Date,
    marketId: string | null,
    options: { sourceOnly?: boolean } = {},
  ) => {
    const envelope = make(constant, occurredAt, marketId);
    h.source.add(envelope);
    if (options.sourceOnly !== true) await consume(envelope);
    return envelope;
  };
  const rebuildJob = (boundAfter?: number) => {
    let steps = 0;
    return withContext(() =>
      h.worker.rebuildProjectionJob.run({
        ...jobContext(),
        boundReached: () => boundAfter !== undefined && steps++ >= boundAfter,
      }),
    );
  };
  /** A run's summary counts (the scheduler's summary is a JSON value). */
  const tally = (result: { readonly summary: unknown }) =>
    result.summary as Record<
      'failed' | 'events_replayed' | 'marked_stale' | 'values_written' | 'completed',
      number
    >;
  const computeJob = () => withContext(() => h.worker.computeMetricsJob.run(jobContext()));
  const staffRebuild = async () => {
    const current = await projection();
    await run((tx) =>
      staff.commands.rebuildProjection(tx, {
        actor: { type: 'user', userId: newId() },
        projectionKey: OPERATIONAL_EVENT_COUNTS,
        expectedVersion: current.version,
        body: { expected_version: current.version, reason: 'rebuild proof' },
      }),
    );
  };
  const announced = async () =>
    (await readOutboxEvents(db(), { aggregateId: (await projection()).id })).filter(
      (e) => e.event_type === PROJECTION_REBUILT.eventType,
    ).length;

  test('the original: every event type over five closed days, an open day and three places, built and computed; it equals the oracle', async () => {
    for (const entry of METRIC_CATALOG) {
      await run((tx) =>
        staff.commands.defineMetric(tx, {
          actor: { type: 'user', userId: newId() },
          metricKey: entry.metricKey,
          body: { reason: 'reviewed list' },
        }),
      );
    }
    // 5 closed days x 8 types, spread over two markets and no market; day 10 is open
    let n = 0;
    const order: (() => Promise<unknown>)[] = [];
    for (const d of [5, 6, 7, 8, 9, 10]) {
      for (const constant of CONSTANTS) {
        n += 1;
        const market = n % 3 === 0 ? null : n % 3 === 1 ? MARKET_A : MARKET_B;
        const copies = constant === 'JOB_OFFERED' || constant === 'AI_ANALYSIS_COMPLETED' ? 2 : 1;
        for (let i = 0; i < copies; i += 1) {
          const envelope = make(constant, at(d, (n + i) % 24, i), market);
          h.source.add(envelope);
          order.push(() => consume(envelope));
        }
      }
    }
    // delivery order is not source order: the last first
    for (const deliverOne of order.reverse()) await deliverOne();
    expect(h.source.events).toHaveLength(60);

    expect(await rebuildJob()).toMatchObject({ outcome: 'succeeded', summary: { completed: 1 } });
    await expectFaithful();
    const values = (await stored()).values;
    // the oracle is not vacuous: every listed metric has values, none of the open day
    for (const entry of METRIC_CATALOG) {
      expect(
        values.some((v) => v[0] === entry.metricKey),
        entry.metricKey,
      ).toBe(true);
    }
    expect(values.some((v) => v[1] === '2026-12-10')).toBe(false);
    expect(values.some((v) => v[2] === null)).toBe(true);
    expect(values.some((v) => v[4] !== null)).toBe(true);
    expect(await announced()).toBe(0);
  });

  test('step 3: drop and rebuild from the same events: every fact and value is deleted and written again, and the result equals the original', async () => {
    const before = { facts: await factContent(), ...(await stored()) };
    const factIdsBefore = (await facts()).map((f) => f.id).sort();

    await staffRebuild();
    // dropped: nothing derived is left, and nothing is served
    expect(await facts()).toEqual([]);
    expect((await stored()).values).toEqual([]);
    expect((await projection()).state).toBe('REBUILDING');

    expect(await rebuildJob()).toMatchObject({
      outcome: 'succeeded',
      summary: { events_replayed: 60, completed: 1, failed: 0 },
    });
    const after = { facts: await factContent(), ...(await stored()) };
    expect(after.facts).toEqual(before.facts);
    expect(after.values).toEqual(before.values);
    // written again, not kept: no row id survives
    const factIdsAfter = (await facts()).map((f) => f.id).sort();
    expect(factIdsAfter.filter((id) => factIdsBefore.includes(id))).toEqual([]);
    expect(after.ids.filter((id) => before.ids.includes(id))).toEqual([]);
    await expectFaithful();
    expect(await announced()).toBe(1);
    // stable: neither job has anything left to do, and the compute job does not call it stale
    expect(await computeJob()).toMatchObject({ summary: { values_written: 0, marked_stale: 0 } });
    expect((await projection()).state).toBe('CURRENT');
  });

  test('a rebuild cut after every step resumes from the stored watermark and ends equal; each rebuild is announced once', async () => {
    const before = await stored();
    await staffRebuild();
    let runs = 0;
    for (;;) {
      runs += 1;
      const result = await rebuildJob(1);
      expect(tally(result).failed).toBe(0);
      if ((await projection()).state === 'CURRENT') break;
      expect(result.outcome).toBe('interrupted');
      // while it rebuilds, the watermark only moves forward and the facts are a prefix
      expect((await facts()).length).toBe(Math.min(60, runs * TEST_JOB_SETTINGS.pageSize));
      // one step a run: the replay's pages, then the values, three a step
      if (runs > 20 + 200) throw new Error('the rebuild does not end');
    }
    expect(runs).toBeGreaterThan(20);
    expect((await stored()).values).toEqual(before.values);
    await expectFaithful();
    expect(await announced()).toBe(2);
  });

  test('new events racing the rebuild: ahead of the watermark, behind it, delivered or only recorded, each ends counted exactly once', async () => {
    await staffRebuild();
    expect(tally(await rebuildJob(2)).events_replayed).toBe(6);
    const watermark = (await projection()).lastSourceOccurredAt;
    if (watermark === null) throw new Error('no watermark');

    // behind the watermark, delivered while the rebuild runs: the replay has passed its place
    const behind = await event('SAFETY_ESCALATED', at(5, 0), MARKET_A);
    expect(new Date(behind.occurred_at).getTime()).toBeLessThan(watermark.getTime());
    // ahead of the watermark, delivered now: the replay meets a fact that already exists
    const ahead = await event('JOB_ACCEPTED', at(8, 13), MARKET_B);
    // ahead of the watermark, recorded at the source only: its delivery comes after the rebuild
    const recordedOnly = await event('SERVICE_REQUESTED', at(9, 14), null, { sourceOnly: true });
    // a second event of the same instant as one already replayed (the order falls to the event id)
    const first = h.source.events.find((e) => e.occurredAt.getTime() < watermark.getTime());
    if (first === undefined) throw new Error('no replayed event');
    await event(constantOf(first.eventType), first.occurredAt, first.marketId);

    expect(await rebuildJob(3)).toMatchObject({ outcome: 'interrupted' });
    // the job and five consumers at the same instant: the job's lock and theirs exclude each other
    const racing = [
      make('MANUAL_DISPATCH_REQUIRED', at(6, 3), MARKET_A),
      make('JOB_OFFERED', at(7, 4), MARKET_A),
      make('HUMAN_REVIEW_REQUESTED', at(9, 23, 59), MARKET_B),
      make('DIAGNOSTIC_RESULT_READY', at(5, 1), null),
      make('AI_ANALYSIS_COMPLETED', at(10, 2), MARKET_A),
    ];
    for (const envelope of racing) h.source.add(envelope);
    // the job's next step holds the projection FOR UPDATE while its source read waits on the gate;
    // the five consumers start meanwhile and queue behind that lock (review m-7: gated, not timed)
    const gate = deferred();
    const reached = deferred();
    const readAfter = h.source.readAfter.bind(h.source);
    let gated = false;
    h.source.readAfter = async (tx, input) => {
      if (!gated) {
        gated = true;
        reached.resolve();
        await gate.promise;
      }
      return readAfter(tx, input);
    };
    const running = rebuildJob();
    await reached.promise;
    let landed = 0;
    const consuming = racing.map((envelope) =>
      consume(envelope).then((outcome) => {
        landed += 1;
        return outcome;
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 300));
    // none lands while the step holds the lock
    expect(landed).toBe(0);
    gate.resolve();
    const [result, ...outcomes] = await Promise.all([running, ...consuming]);
    h.source.readAfter = readAfter;
    expect(tally(result).failed).toBe(0);
    expect(outcomes.map((o) => o.outcome)).toEqual(racing.map(() => 'applied'));
    // they committed between the job's steps, before any value was computed: the rebuild
    // completes with them counted and nothing is stale
    expect(tally(result).completed).toBe(1);
    expect((await projection()).state).toBe('CURRENT');
    await expectFaithful();
    expect(h.source.events).toHaveLength(69);
    for (const envelope of [behind, ahead, recordedOnly, ...racing]) {
      expect(
        (await facts()).filter((f) => f.sourceEventId === envelope.event_id),
        envelope.event_type,
      ).toHaveLength(1);
    }
    // the late delivery of an event the rebuild already replayed writes nothing more
    const late = await consume(recordedOnly);
    expect([late.outcome, late.outcome === 'applied' ? late.result : null]).toEqual([
      'applied',
      'skipped',
    ]);
    await expectFaithful();
    expect(await computeJob()).toMatchObject({ summary: { values_written: 0, marked_stale: 0 } });
    expect((await projection()).state).toBe('CURRENT');
  });

  test('an event delivered after its closed day was computed is never counted in place: the projection goes stale, and the rebuild counts it', async () => {
    const before = await stored();
    // a place and day whose value is already stored
    const counted = h.source.events.find(
      (e) =>
        e.eventType === PROJECTED_EVENT_TYPES.SAFETY_ESCALATED && e.occurredAt.getUTCDate() === 6,
    );
    if (counted === undefined) throw new Error('no counted event');
    await event('SAFETY_ESCALATED', at(6, 6), counted.marketId);
    expect(await computeJob()).toMatchObject({ summary: { marked_stale: 1, values_written: 0 } });
    // nothing recomputed in place: the stored values are the old ones, and they are not served
    expect((await stored()).values).toEqual(before.values);
    expect((await stored()).values).not.toEqual(oracle());
    const shown = await staff.queries.getDashboardProjection(OPERATIONAL_EVENT_COUNTS, {});
    expect(JSON.stringify(shown)).toContain('STALE');
    await staffRebuild();
    await rebuildJob();
    await expectFaithful();
  });

  test('failure and retry: a source that refuses mid-rebuild ends the run partial with nothing half-written; the next run resumes and ends equal', async () => {
    await staffRebuild();
    await rebuildJob(2);
    const cut = { facts: await factContent(), version: (await projection()).version };
    h.source.refuse = true;
    const logged = h.sink.records.length;
    const failed = await rebuildJob();
    expect(failed).toMatchObject({
      outcome: 'partial',
      summary: { events_replayed: 0, completed: 0, failed: 1, error_codes: ['INTERNAL'] },
    });
    expect(await factContent()).toEqual(cut.facts);
    expect(await projection()).toMatchObject({ state: 'REBUILDING', version: cut.version });
    // OD-W9-24 as built: the failure is the run's result (the scheduler's run record) and one
    // warning with the job and the code; no audit row, no event, no value of the failure
    const warnings = h.sink.records.slice(logged).filter((r) => r.level === 'warn');
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({
      message: 'intelligence job step failed',
      job: 'intelligence.rebuild-analytics-projection',
      error_code: 'INTERNAL',
    });
    expect(JSON.stringify(warnings[0])).not.toContain('the source refuses');
    // not served while it is not CURRENT
    expect(tally(await computeJob()).values_written).toBe(0);
    h.source.refuse = false;
    expect(await rebuildJob()).toMatchObject({ outcome: 'succeeded', summary: { completed: 1 } });
    await expectFaithful();
  });

  test("invariant 6: an event recorded between a step's last page and its head read is not completed past; the next step replays it", async () => {
    // a worker whose one step replays the whole source, computes and completes: the head read is
    // then the only thing between a short replay and CURRENT
    const whole = composeWorkerFor(db(), { jobs: { ...TEST_JOB_SETTINGS, pageSize: 500 } });
    whole.source.events = h.source.events;
    await staffRebuild();
    const readAfter = whole.source.readAfter.bind(whole.source);
    let injected: ReturnType<typeof envelopeOf> | undefined;
    whole.source.readAfter = async (tx, input) => {
      const page = await readAfter(tx, input);
      // the source records one more event after the page was read and before the head is
      if (injected === undefined) {
        injected = make('JOB_ACCEPTED', new Date(Date.UTC(2026, 11, 10, 23, 59, 59)), MARKET_A);
        whole.source.add(injected);
      }
      return page;
    };
    const result = await withContext(() => whole.worker.rebuildProjectionJob.run(jobContext()));
    expect(result).toMatchObject({
      outcome: 'succeeded',
      summary: { steps: 2, events_replayed: h.source.events.length, completed: 1 },
    });
    expect(injected).toBeDefined();
    expect((await facts()).filter((f) => f.sourceEventId === injected?.event_id)).toHaveLength(1);
    await expectFaithful();
  });

  test('an event recorded behind the watermark while the rebuild runs is not replayed (the replay reads forward only): its own delivery counts it, and a computed day goes stale', async () => {
    await staffRebuild();
    await rebuildJob(4);
    const watermark = (await projection()).lastSourceOccurredAt;
    if (watermark === null) throw new Error('no watermark');
    // its producer committed after the replay had passed its instant; not yet delivered
    const behind = await event('SAFETY_ESCALATED', at(5, 0, 30), MARKET_A, { sourceOnly: true });
    expect(new Date(behind.occurred_at).getTime()).toBeLessThan(watermark.getTime());
    expect(await rebuildJob()).toMatchObject({ outcome: 'succeeded', summary: { completed: 1 } });
    // G-INT-005-1: complete at the head, and one fact short of the source until the delivery
    expect((await projection()).state).toBe('CURRENT');
    expect((await facts()).filter((f) => f.sourceEventId === behind.event_id)).toEqual([]);
    expect((await stored()).values).not.toEqual(oracle());

    // the delivery every recorded event gets (the outbox dispatcher) lands the fact
    expect(await consume(behind)).toMatchObject({ outcome: 'applied', result: 'applied' });
    expect(await factContent()).toEqual(sourceContent());
    // its day was already computed without it: never patched in place, marked and rebuilt
    expect(await computeJob()).toMatchObject({ summary: { marked_stale: 1, values_written: 0 } });
    await staffRebuild();
    await rebuildJob();
    await expectFaithful();
  });

  test('two rebuild runs at once do the work of one: no fact twice, one completion, one announcement', async () => {
    const announcedBefore = await announced();
    await staffRebuild();
    const results = await Promise.all([rebuildJob(), rebuildJob(), rebuildJob()]);
    expect(results.reduce((n, r) => n + tally(r).completed, 0)).toBe(1);
    expect(results.reduce((n, r) => n + tally(r).events_replayed, 0)).toBe(h.source.events.length);
    await expectFaithful();
    expect(await announced()).toBe(announcedBefore + 1);
  });
});
