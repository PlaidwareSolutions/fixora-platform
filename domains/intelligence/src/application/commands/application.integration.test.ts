import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { createLogger, createMemorySink, runWithContext } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type EvaluationConsentReader,
  type IntelligenceApplication,
  MINIMUM_GROUP_SIZE,
  composeIntelligenceApplication,
} from '../../contracts/application.js';
import type { EventProjection, MetricDefinition } from '../../domain/aggregates/model.js';
import { derivedFact, metricValueFor } from '../../domain/state-machines/invariant-rules.js';
import { smallestGroup } from '../../domain/value-objects/suppression.js';
import { metricRepository } from '../../infrastructure/repositories/metric-repository.js';
import { projectionRepository } from '../../infrastructure/repositories/projection-repository.js';
import { evaluationRepository } from '../../infrastructure/repositories/evaluation-repository.js';
import {
  NEEDLE_CASE,
  NEEDLE_USER,
  appRejection,
  at,
  deferred,
  later,
  newCode,
  newId,
  newPrediction,
  projectionIn,
  useTestDatabase,
} from '../../infrastructure/repositories/intelligence.test-support.js';
import { PREDICTION_ACTOR, testOutbox } from './application.test-support.js';

/**
 * FIX-INT-002 against a real PostgreSQL (plan section 5): the three commands and four queries over
 * the composed application, each command in one committed transaction as the route runs it, inside
 * a request context (the audit writer needs one). Every refusal is proved to write nothing. The
 * metric list is global, so each test uses its own metric key and the suite's database is fresh.
 */
const sink = createMemorySink();
const logger = createLogger({
  identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
  sink,
  level: 'debug',
});
const N = 5;

describe('FIX-INT-002: Intelligence commands and queries', () => {
  const { db, inTx } = useTestDatabase(testing, { beforeAll, afterAll });
  let main: IntelligenceApplication;
  let named: IntelligenceApplication;
  let consent: EvaluationConsentReader | undefined;
  const clockAt = new Date('2026-12-01T15:00:00.000Z');
  beforeAll(() => {
    main = composeIntelligenceApplication({
      database: db(),
      logger,
      minimumGroupSize: MINIMUM_GROUP_SIZE,
    });
    named = composeIntelligenceApplication({
      database: db(),
      logger,
      minimumGroupSize: N,
      eventCountMinimumGroupSize: N,
      clock: () => clockAt,
      evaluationConsent: (subject) =>
        consent === undefined ? Promise.reject(new Error('unset')) : consent(subject),
      // FIX-INT-004 D-15: a composition that records an evaluation announces it
      outbox: testOutbox(),
    });
  });

  const user = (userId = newId()) => ({ type: 'user' as const, userId });
  const ctx = <T>(fn: () => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: newId(), request_id: `request-${newId()}` }, fn);
  const run = <T>(work: (tx: Transaction) => Promise<T>) => ctx(() => inTx(work));
  const auditsOf = (userId: string) => readAuditEvents(db(), { actorId: userId });
  const versionsOf = (key: string) => run((tx) => metricRepository.listMetricVersions(tx, key));
  /** The first definition version of a key (the suite defines it first). */
  const firstVersion = async (key: string): Promise<MetricDefinition> => {
    const found = (await versionsOf(key))[0];
    if (found === undefined) throw new Error(`no version of ${key}`);
    return found;
  };

  const define = (
    app: IntelligenceApplication,
    actor: { type: 'user'; userId: string },
    metricKey: string,
    body: unknown,
  ) => run((tx) => app.commands.defineMetric(tx, { actor, metricKey, body }));

  /** A value of `definition` from `projection`, recorded through the invariant rules. */
  async function recordValue(
    definition: MetricDefinition,
    projection: EventProjection,
    input: {
      numerator: number;
      denominator?: number | null;
      minute: number;
      serviceRegionId?: string | null;
      marketId?: string | null;
    },
  ) {
    const sources = Array.from(
      { length: Math.max(input.numerator, input.denominator ?? 0) },
      newId,
    );
    return run((tx) =>
      metricRepository.recordMetricValue(
        tx,
        metricValueFor(
          definition,
          { metricKey: definition.metricKey, definitionVersion: definition.definitionVersion },
          {
            eventProjectionId: projection.id,
            periodStart: later(input.minute),
            periodEnd: later(input.minute + 1),
            marketId: input.marketId === undefined ? newId() : input.marketId,
            serviceRegionId: input.serviceRegionId ?? null,
            numerator: input.numerator,
            denominator: input.denominator ?? null,
            computedAt: later(input.minute + 2),
            sourceEventIds: sources,
          },
        ),
      ),
    );
  }

  describe('DefineMetric (plan D-3, D-4)', () => {
    test('defines version 1 of a listed metric with no expected version, audited with the actor, reason and version', async () => {
      const actor = user();
      const result = await define(main, actor, 'SAFETY_ESCALATIONS', { reason: 'first list' });
      expect(result.outcome).toBe('created');
      expect(result.data.metric_definition).toMatchObject({
        metric_key: 'SAFETY_ESCALATIONS',
        definition_version: 1,
        value_kind: 'COUNT',
        numerator_events: ['fixora.diagnosis_ai.safety_escalated'],
        denominator_events: null,
      });
      const audits = await auditsOf(actor.userId);
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({
        action: 'intelligence.metric.defined',
        resource_type: 'metric_definition',
        resource_id: result.aggregateId,
        reason: 'first list',
        before_summary: { metric_key: 'SAFETY_ESCALATIONS', definition_version: 0 },
        after_summary: {
          metric_key: 'SAFETY_ESCALATIONS',
          definition_version: 1,
          value_kind: 'COUNT',
        },
      });
    });

    test('refusals write nothing: up to date, stale or missing expected version, unlisted key, bad reason or body', async () => {
      const actor = user();
      const before = await versionsOf('SAFETY_ESCALATIONS');
      expect(before).toHaveLength(1);
      const cases: [unknown, string, unknown][] = [
        [{ expected_version: 1, reason: 'next' }, 'INTELLIGENCE_METRIC_UP_TO_DATE', undefined],
        [{ reason: 'again' }, 'VERSION_CONFLICT', { current_version: 1 }],
        [{ expected_version: 2, reason: 'ahead' }, 'VERSION_CONFLICT', { current_version: 1 }],
        [
          { expected_version: 1, reason: '  ' },
          'INTELLIGENCE_REQUEST_INVALID',
          { fields: ['reason'] },
        ],
        [{ expected_version: 1 }, 'INTELLIGENCE_REQUEST_INVALID', { fields: ['reason'] }],
        [
          { expected_version: 1, reason: 'x', target: 3 },
          'INTELLIGENCE_REQUEST_INVALID',
          { fields: ['target'] },
        ],
        [
          { expected_version: 0, reason: 'x' },
          'INTELLIGENCE_REQUEST_INVALID',
          { fields: ['expected_version'] },
        ],
      ];
      for (const [body, code, details] of cases) {
        const error = await appRejection(define(main, actor, 'SAFETY_ESCALATIONS', body));
        expect([error.code, error.details], JSON.stringify(body)).toEqual([code, details]);
      }
      const unlisted = await appRejection(define(main, actor, 'REPEAT_RATE', { reason: 'x' }));
      expect(unlisted.code).toBe('INTELLIGENCE_METRIC_NOT_IN_CATALOG');
      const malformed = await appRejection(define(main, actor, 'lower', { reason: 'x' }));
      expect(malformed.code).toBe('INTELLIGENCE_REQUEST_INVALID');
      expect(await versionsOf('SAFETY_ESCALATIONS')).toEqual(before);
      expect(await versionsOf('REPEAT_RATE')).toEqual([]);
      expect(await auditsOf(actor.userId)).toEqual([]);
    });

    test('two concurrent first definitions: one wins, the other is a write conflict and writes nothing', async () => {
      // the first holds its transaction open after its insert; the second reads no version, inserts
      // version 1 too, waits on the unique key and loses when the first commits
      const hold = deferred();
      const inserted = deferred();
      const loser = user();
      const first = run(async (tx) => {
        const result = await main.commands.defineMetric(tx, {
          actor: user(),
          metricKey: 'HUMAN_REVIEW_RATE',
          body: { reason: 'a' },
        });
        inserted.resolve();
        await hold.promise;
        return result;
      });
      await inserted.promise;
      // its refusal is awaited from the start: it may come before the first call has answered
      const refused = appRejection(define(main, loser, 'HUMAN_REVIEW_RATE', { reason: 'b' }));
      await new Promise((resolve) => setTimeout(resolve, 200));
      hold.resolve();
      expect((await first).data.metric_definition.definition_version).toBe(1);
      expect((await refused).code).toBe('INTELLIGENCE_WRITE_CONFLICT');
      expect((await versionsOf('HUMAN_REVIEW_RATE')).map((v) => v.definitionVersion)).toEqual([1]);
      expect(await auditsOf(loser.userId)).toEqual([]);
    });
  });

  describe('the reads: small groups withheld (plan D-6), not current never current (D-7)', () => {
    let count: MetricDefinition;
    let ratio: MetricDefinition;
    let current: EventProjection;
    let stale: EventProjection;
    const region = newId();
    beforeAll(async () => {
      await define(main, user(), 'MANUAL_DISPATCHES', { reason: 'list' });
      await define(main, user(), 'BOOKING_CONVERSION_RATE', { reason: 'list' });
      count = await firstVersion('MANUAL_DISPATCHES');
      ratio = await firstVersion('BOOKING_CONVERSION_RATE');
      current = await run((tx) => projectionIn(tx, 'CURRENT'));
      stale = await run((tx) => projectionIn(tx, 'STALE'));
      await recordValue(count, current, { numerator: N - 1, minute: 0 });
      await recordValue(count, current, { numerator: N, minute: 10, serviceRegionId: region });
      await recordValue(count, stale, { numerator: 50, minute: 20 });
      await recordValue(ratio, current, { numerator: N, denominator: 2 * N + 3, minute: 0 });
      await recordValue(ratio, current, { numerator: N - 1, denominator: 40, minute: 10 });
      await recordValue(ratio, current, { numerator: N, denominator: N - 1, minute: 20 });
    });

    test('a composition that states no minimum for event counts: GetMetric withholds every value, the largest included', async () => {
      const view = await ctx(() => main.queries.getMetric('MANUAL_DISPATCHES'));
      expect(view.minimum_group_size).toBeNull();
      expect(view.values).toHaveLength(3);
      for (const value of view.values) {
        expect(value.value.status).toBe('WITHHELD');
        expect(Object.keys(value.value).sort()).toEqual(['reason', 'status']);
      }
      expect(JSON.stringify(view)).not.toMatch(/"numerator":/);
      const density = await ctx(() => main.queries.getGeoDensity('MANUAL_DISPATCHES'));
      expect(density.regions.map((r) => r.value.status)).toEqual(['WITHHELD']);
      const board = await ctx(() => main.queries.getDashboardProjection(current.projectionKey));
      expect(board.values.length).toBeGreaterThan(0);
      for (const value of board.values) {
        expect(value.value).toEqual({ status: 'WITHHELD', reason: 'MINIMUM_GROUP_SIZE_UNDECIDED' });
      }
    });

    test('with a composed minimum: a count at N is shown, below N withheld, a rate rounded down to multiples of N; a stale projection never shown', async () => {
      const view = await ctx(() => named.queries.getMetric('MANUAL_DISPATCHES'));
      expect(view).toMatchObject({
        metric_key: 'MANUAL_DISPATCHES',
        definition_version: 1,
        value_kind: 'COUNT',
        minimum_group_size: N,
        has_more: false,
      });
      expect(view.versions).toEqual([
        expect.objectContaining({
          definition_version: 1,
          numerator_events: ['fixora.marketplace_fulfillment.manual_dispatch_required'],
        }),
      ]);
      // newest period first
      expect(view.values.map((v) => [v.projection_state, v.value])).toEqual([
        ['STALE', { status: 'WITHHELD', reason: 'PROJECTION_NOT_CURRENT' }],
        ['CURRENT', { status: 'SHOWN', numerator: N, denominator: null }],
        ['CURRENT', { status: 'WITHHELD', reason: 'BELOW_MINIMUM_GROUP_SIZE' }],
      ]);
      const rates = await ctx(() => named.queries.getMetric('BOOKING_CONVERSION_RATE'));
      expect(rates.values.map((v) => v.value)).toEqual([
        { status: 'WITHHELD', reason: 'BELOW_MINIMUM_GROUP_SIZE' },
        { status: 'WITHHELD', reason: 'BELOW_MINIMUM_GROUP_SIZE' },
        { status: 'SHOWN', numerator: N, denominator: 2 * N },
      ]);
    });

    test('OD-INT-002-02 A: a rate whose remainder is below N is withheld, and a market total is withheld while a service region of it is', async () => {
      // defined by an earlier test of this suite, or here
      for (const key of ['SAFETY_ESCALATIONS', 'HUMAN_REVIEW_RATE']) {
        if ((await versionsOf(key)).length === 0) {
          await define(main, user(), key, { reason: 'list' });
        }
      }
      const escalations = await firstVersion('SAFETY_ESCALATIONS');
      const reviews = await firstVersion('HUMAN_REVIEW_RATE');
      const other = await run((tx) => projectionIn(tx, 'CURRENT'));
      const market = newId();
      const below = { status: 'WITHHELD', reason: 'BELOW_MINIMUM_GROUP_SIZE' };
      // period 100: the market total beside a region below N and a region at N
      await recordValue(escalations, other, {
        numerator: 9 * N + 2,
        minute: 100,
        marketId: market,
      });
      await recordValue(escalations, other, {
        numerator: N - 1,
        minute: 100,
        marketId: market,
        serviceRegionId: newId(),
      });
      await recordValue(escalations, other, {
        numerator: 3 * N,
        minute: 100,
        marketId: market,
        serviceRegionId: newId(),
      });
      // period 110: every region of the total reaches N; another market's small region is no part of it
      await recordValue(escalations, other, {
        numerator: 9 * N + 2,
        minute: 110,
        marketId: market,
      });
      await recordValue(escalations, other, {
        numerator: N,
        minute: 110,
        marketId: market,
        serviceRegionId: newId(),
      });
      await recordValue(escalations, other, {
        numerator: 1,
        minute: 110,
        marketId: newId(),
        serviceRegionId: newId(),
      });
      const view = await ctx(() => named.queries.getMetric('SAFETY_ESCALATIONS'));
      const shown = (numerator: number) => ({ status: 'SHOWN', numerator, denominator: null });
      const of = (minute: number, regional: boolean) =>
        view.values
          .filter(
            (v) =>
              v.period_start === later(minute).toISOString() &&
              (v.service_region_id !== null) === regional &&
              v.market_id === market,
          )
          .map((v) => v.value);
      expect(of(100, false)).toEqual([below]);
      expect(of(100, true)).toEqual(expect.arrayContaining([below, shown(3 * N)]));
      expect(of(110, false)).toEqual([shown(9 * N)]);
      expect(of(110, true)).toEqual([shown(N)]);
      // the remainder of a rate: all but N - 1 sent to review is withheld, all but N is shown
      await recordValue(reviews, other, { numerator: 31, denominator: 30 + N, minute: 100 });
      await recordValue(reviews, other, { numerator: 30, denominator: 30 + N, minute: 110 });
      const rates = await ctx(() => named.queries.getMetric('HUMAN_REVIEW_RATE'));
      expect(
        rates.values.filter((v) => v.period_start >= later(100).toISOString()).map((v) => v.value),
      ).toEqual([{ status: 'SHOWN', numerator: 30, denominator: 35 }, below]);
      // the region rule reads a region's smallest group as the value rule does: a region rate with a
      // remainder of four withholds its market's total
      const second = newId();
      await recordValue(reviews, other, {
        numerator: 60,
        denominator: 90,
        minute: 120,
        marketId: second,
      });
      await recordValue(reviews, other, {
        numerator: 31,
        denominator: 35,
        minute: 120,
        marketId: second,
        serviceRegionId: newId(),
      });
      const again = await ctx(() => named.queries.getMetric('HUMAN_REVIEW_RATE'));
      expect(
        again.values.filter((v) => v.period_start === later(120).toISOString()).map((v) => v.value),
      ).toEqual([below, below]);
    });

    test('OD-INT-002-02 A: the repository reads the smallest group of the regions under a total as `smallestGroup` does, shape by shape; a region that names no market counts under every total; the dashboard read withholds the total too', async () => {
      const reviews = await firstVersion('HUMAN_REVIEW_RATE');
      // defined by the test above (the geo density test below counts MANUAL_DISPATCHES regions)
      const escalations = await firstVersion('SAFETY_ESCALATIONS');
      const board = await run((tx) => projectionIn(tx, 'CURRENT'));
      const shapes = [
        { numerator: 7, denominator: null },
        { numerator: 40, denominator: 40 },
        { numerator: 31, denominator: 35 },
        { numerator: 12, denominator: 50 },
        { numerator: 25, denominator: 12 },
        { numerator: 30, denominator: 60 },
      ];
      const totalOf = async (minute: number, marketId: string) => {
        const summaries = await run((tx) =>
          metricRepository.listValueSummaries(tx, { eventProjectionId: board.id }, 100),
        );
        return summaries.find(
          (v) =>
            v.serviceRegionId === null &&
            v.marketId === marketId &&
            v.periodStart.getTime() === later(minute).getTime(),
        );
      };
      let minute = 200;
      for (const shape of shapes) {
        const marketId = newId();
        // a ratio total for a ratio region; the count shape goes under the count metric
        const definition = shape.denominator === null ? escalations : reviews;
        await recordValue(definition, board, {
          numerator: 500,
          denominator: shape.denominator === null ? null : 900,
          minute,
          marketId,
        });
        expect((await totalOf(minute, marketId))?.smallestRegionGroup, JSON.stringify(shape)).toBe(
          null,
        );
        await recordValue(definition, board, {
          ...shape,
          minute,
          marketId,
          serviceRegionId: newId(),
        });
        expect((await totalOf(minute, marketId))?.smallestRegionGroup, JSON.stringify(shape)).toBe(
          smallestGroup(shape),
        );
        minute += 10;
      }
      // a region's own value never carries one
      const summaries = await run((tx) =>
        metricRepository.listValueSummaries(tx, { eventProjectionId: board.id }, 100),
      );
      for (const v of summaries.filter((x) => x.serviceRegionId !== null)) {
        expect(v.smallestRegionGroup).toBeNull();
      }
      // a region value that names no market withholds the total of any market in its period
      const marketId = newId();
      await recordValue(reviews, board, { numerator: 500, denominator: 900, minute, marketId });
      await recordValue(reviews, board, {
        numerator: 3,
        denominator: 40,
        minute,
        marketId: null,
        serviceRegionId: newId(),
      });
      expect((await totalOf(minute, marketId))?.smallestRegionGroup).toBe(3);
      // through the dashboard read: every total above with a region below N is withheld
      const view = await ctx(() => named.queries.getDashboardProjection(board.projectionKey));
      const totals = view.values.filter((v) => v.service_region_id === null);
      expect(totals.map((v) => v.value.status)).toEqual(
        [
          ...shapes.map((shape) => (smallestGroup(shape) < N ? 'WITHHELD' : 'SHOWN')),
          'WITHHELD',
        ].reverse(),
      );
    });

    test('GetGeoDensity lists service regions only, under the same rule', async () => {
      const density = await ctx(() => named.queries.getGeoDensity('MANUAL_DISPATCHES'));
      expect(density).toMatchObject({ level: 'SERVICE_REGION', minimum_group_size: N });
      expect(density.regions).toHaveLength(1);
      expect(density.regions[0]).toMatchObject({
        service_region_id: region,
        value: { status: 'SHOWN', numerator: N, denominator: null },
      });
    });

    test('GetDashboardProjection: values only while CURRENT; a stale one is shown as stale with none', async () => {
      const board = await ctx(() => named.queries.getDashboardProjection(current.projectionKey));
      expect(board).toMatchObject({ state: 'CURRENT', served_as_current: true });
      expect(board.values.map((v) => [v.metric_key, v.value.status]).sort()).toEqual(
        [
          ['BOOKING_CONVERSION_RATE', 'SHOWN'],
          ['BOOKING_CONVERSION_RATE', 'WITHHELD'],
          ['BOOKING_CONVERSION_RATE', 'WITHHELD'],
          ['MANUAL_DISPATCHES', 'SHOWN'],
          ['MANUAL_DISPATCHES', 'WITHHELD'],
        ].sort(),
      );
      const limited = await ctx(() =>
        named.queries.getDashboardProjection(current.projectionKey, { limit: 2 }),
      );
      expect([limited.values.length, limited.has_more]).toEqual([2, true]);
      const old = await ctx(() => named.queries.getDashboardProjection(stale.projectionKey));
      expect(old).toMatchObject({ state: 'STALE', served_as_current: false, values: [] });
    });

    test('ListAnalyticsCatalog: every metric of the list, recorded or not; the projection null until its row exists', async () => {
      const before = await ctx(() => main.queries.listAnalyticsCatalog());
      expect(before.minimum_group_size).toBeNull();
      expect((await ctx(() => named.queries.listAnalyticsCatalog())).minimum_group_size).toBe(N);
      expect(before.metrics.map((m) => [m.metric_key, m.versions.length])).toEqual([
        ['SAFETY_ESCALATIONS', 1],
        ['HUMAN_REVIEW_RATE', 1],
        ['MANUAL_DISPATCHES', 1],
        ['JOB_OFFER_ACCEPTANCE_RATE', 1],
        ['BOOKING_CONVERSION_RATE', 1],
      ]);
      for (const metric of before.metrics) {
        const recorded = await versionsOf(metric.metric_key);
        expect(
          metric.versions.map((v) => v.defined_at),
          metric.metric_key,
        ).toEqual([recorded[0] === undefined ? null : recorded[0].createdAt.toISOString()]);
      }
      // this suite defines MANUAL_DISPATCHES and never JOB_OFFER_ACCEPTANCE_RATE
      const dispatches = before.metrics.find((m) => m.metric_key === 'MANUAL_DISPATCHES');
      expect(dispatches).toMatchObject({
        source: 'INITIAL_DEPLOYMENT_SPECIFICATION_48',
        versions: [
          {
            definition_version: 1,
            value_kind: 'COUNT',
            numerator_events: ['fixora.marketplace_fulfillment.manual_dispatch_required'],
            denominator_events: null,
          },
        ],
      });
      expect(dispatches?.versions[0]?.defined_at).not.toBeNull();
      expect(
        before.metrics.find((m) => m.metric_key === 'JOB_OFFER_ACCEPTANCE_RATE')?.versions[0]
          ?.defined_at,
      ).toBeNull();
      expect(before.projections).toEqual([
        {
          projection_key: 'OPERATIONAL_EVENT_COUNTS',
          state: null,
          state_changed_at: null,
          version: null,
        },
      ]);
      const made = await run((tx) =>
        projectionRepository.ensureProjection(tx, 'OPERATIONAL_EVENT_COUNTS'),
      );
      const after = await ctx(() => main.queries.listAnalyticsCatalog());
      expect(after.projections).toEqual([
        {
          projection_key: 'OPERATIONAL_EVENT_COUNTS',
          state: 'PENDING',
          state_changed_at: made.stateChangedAt.toISOString(),
          version: made.version,
        },
      ]);
      expect(JSON.stringify(after)).not.toMatch(/"numerator":|"denominator":/);
    });

    test('read refusals: unlisted key, undefined version, unknown projection, bad limit', async () => {
      expect((await appRejection(ctx(() => main.queries.getMetric('REPEAT_RATE')))).code).toBe(
        'INTELLIGENCE_METRIC_NOT_IN_CATALOG',
      );
      expect(
        (
          await appRejection(
            ctx(() => main.queries.getMetric('MANUAL_DISPATCHES', { definitionVersion: 9 })),
          )
        ).code,
      ).toBe('INTELLIGENCE_METRIC_DEFINITION_NOT_FOUND');
      expect(
        (await appRejection(ctx(() => main.queries.getMetric('JOB_OFFER_ACCEPTANCE_RATE')))).code,
      ).toBe('INTELLIGENCE_METRIC_DEFINITION_NOT_FOUND');
      expect(
        (await appRejection(ctx(() => main.queries.getDashboardProjection(newCode('NONE'))))).code,
      ).toBe('INTELLIGENCE_EVENT_PROJECTION_NOT_FOUND');
      expect(
        (await appRejection(ctx(() => main.queries.getMetric('MANUAL_DISPATCHES', { limit: 101 }))))
          .details,
      ).toEqual({ fields: ['limit'] });
    });
  });

  describe('RebuildProjection (plan D-5)', () => {
    const rebuild = (actor: { type: 'user'; userId: string }, key: string, expected: number) =>
      run((tx) =>
        main.commands.rebuildProjection(tx, {
          actor,
          projectionKey: key,
          expectedVersion: expected,
          body: { expected_version: expected, reason: 'definition corrected' },
        }),
      );

    test('a CURRENT projection is marked stale, starts rebuilding and loses its derived rows; audited', async () => {
      const projection = await run((tx) => projectionIn(tx, 'CURRENT'));
      const definition = await firstVersion('MANUAL_DISPATCHES');
      await run((tx) =>
        projectionRepository.recordFact(
          tx,
          derivedFact({
            eventProjectionId: projection.id,
            factType: 'DISPATCH',
            sourceEventId: newId(),
            sourceEventType: 'MANUAL_DISPATCH_REQUIRED',
            occurredAt: at,
            marketId: newId(),
            serviceRegionId: null,
          }),
        ),
      );
      await recordValue(definition, projection, { numerator: 2, minute: 40 });
      const actor = user();
      const result = await rebuild(actor, projection.projectionKey, projection.version);
      expect(result.data.projection).toMatchObject({
        state: 'REBUILDING',
        version: projection.version + 2,
      });
      const after = await run(async (tx) => ({
        projection: await projectionRepository.loadProjection(tx, projection.id),
        facts: await projectionRepository.listFacts(tx, projection.id, 10),
        values: await metricRepository.listValueSummaries(
          tx,
          { eventProjectionId: projection.id },
          10,
        ),
      }));
      expect(after.projection).toMatchObject({ state: 'REBUILDING', lastSourceEventId: null });
      expect([after.facts, after.values]).toEqual([[], []]);
      const audits = await auditsOf(actor.userId);
      expect(audits.map((a) => [a.action, a.reason, a.before_summary, a.after_summary])).toEqual([
        [
          'intelligence.projection.rebuild-started',
          'definition corrected',
          {
            projection_key: projection.projectionKey,
            state: 'CURRENT',
            version: projection.version,
          },
          {
            projection_key: projection.projectionKey,
            state: 'REBUILDING',
            version: projection.version + 2,
            operations: ['markStale', 'startRebuild'],
          },
        ],
      ]);
      const board = await ctx(() => named.queries.getDashboardProjection(projection.projectionKey));
      expect(board).toMatchObject({ served_as_current: false, values: [] });
    });

    test('a STALE projection starts rebuilding in one move', async () => {
      const projection = await run((tx) => projectionIn(tx, 'STALE'));
      const result = await rebuild(user(), projection.projectionKey, projection.version);
      expect(result.data.projection).toMatchObject({
        state: 'REBUILDING',
        version: projection.version + 1,
      });
    });

    test('refusals write nothing: stale version, PENDING and REBUILDING by the machine, unknown key', async () => {
      const actor = user();
      const current = await run((tx) => projectionIn(tx, 'CURRENT'));
      const stale = await appRejection(rebuild(actor, current.projectionKey, current.version + 1));
      expect([stale.code, stale.details]).toEqual([
        'VERSION_CONFLICT',
        { current_version: current.version },
      ]);
      for (const state of ['PENDING', 'REBUILDING'] as const) {
        const p = await run((tx) => projectionIn(tx, state));
        const refused = await appRejection(rebuild(actor, p.projectionKey, p.version));
        expect(refused.code, state).toBe('INTELLIGENCE_INVALID_STATE_TRANSITION');
        expect(await run((tx) => projectionRepository.loadProjection(tx, p.id))).toEqual(p);
      }
      const unknown = await appRejection(rebuild(actor, newCode('NONE'), 1));
      expect(unknown.code).toBe('INTELLIGENCE_EVENT_PROJECTION_NOT_FOUND');
      expect(await run((tx) => projectionRepository.loadProjection(tx, current.id))).toEqual(
        current,
      );
      expect(await auditsOf(actor.userId)).toEqual([]);
    });
  });

  describe('RecordModelEvaluation (plan D-6; OD-W9-14) and GetModelEvaluation', () => {
    const record = (
      app: IntelligenceApplication,
      input: Parameters<IntelligenceApplication['commands']['recordModelEvaluation']>[1],
    ) => run((tx) => app.commands.recordModelEvaluation(tx, input));
    const prediction = () => {
      const p = newPrediction();
      return {
        actor: PREDICTION_ACTOR,
        stage: 'AI_PREDICTION' as const,
        diagnosticCaseId: p.diagnosticCaseId,
        subjectUserId: p.subjectUserId,
        prediction: p.prediction,
      };
    };
    const ofSubject = (subjectUserId: string) =>
      run((tx) =>
        tx.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM intelligence.model_evaluations WHERE subject_user_id = $1',
          [subjectUserId],
        ),
      ).then((r) => r.rows[0]?.n);

    test('no consent reader composed (main), a NOT_GRANTED answer or a failed read: refused, nothing written', async () => {
      const input = prediction();
      const unverified = await appRejection(record(main, input));
      expect([unverified.code, unverified.details]).toEqual([
        'INTELLIGENCE_EVALUATION_CONSENT_NOT_GRANTED',
        { reason: 'UNVERIFIED' },
      ]);
      consent = () => Promise.resolve('NOT_GRANTED');
      expect((await appRejection(record(named, input))).details).toEqual({ reason: 'NOT_GRANTED' });
      consent = () => Promise.reject(new Error('identity down'));
      expect((await appRejection(record(named, input))).details).toEqual({ reason: 'UNVERIFIED' });
      consent = () => Promise.resolve('MAYBE' as 'GRANTED');
      expect((await appRejection(record(named, input))).details).toEqual({ reason: 'UNVERIFIED' });
      expect(await ofSubject(input.subjectUserId)).toBe(0);
    });

    test('with consent: the prediction opens the record once; a later stage is written once; merged stages and a withdrawn consent refused', async () => {
      const input = prediction();
      const asked: string[] = [];
      consent = (subject) => {
        asked.push(subject);
        return Promise.resolve('GRANTED');
      };
      const opened = await record(named, input);
      expect(opened.data.written).toBe(true);
      expect(asked).toEqual([input.subjectUserId]);
      const again = await record(named, input);
      expect(again.data).toEqual({ evaluation_id: opened.data.evaluation_id, written: false });
      const review = {
        actor: PREDICTION_ACTOR,
        stage: 'HUMAN_REVIEW' as const,
        evaluationId: opened.data.evaluation_id,
        value: { code: 'CONFIRMED', sourceEventId: newId(), at: later(5) },
      };
      expect((await record(named, review)).data.written).toBe(true);
      expect((await record(named, review)).data.written).toBe(false);
      const merged = await appRejection(
        record(named, {
          actor: PREDICTION_ACTOR,
          stage: 'FINAL_OUTCOME',
          evaluationId: opened.data.evaluation_id,
          value: { code: 'RESOLVED', sourceEventId: input.prediction.sourceEventId, at: later(9) },
        }),
      );
      expect(merged.code).toBe('INTELLIGENCE_STAGES_MERGED');
      consent = () => Promise.resolve('NOT_GRANTED');
      const withdrawn = await appRejection(
        record(named, {
          actor: PREDICTION_ACTOR,
          stage: 'TECHNICIAN_CONFIRMATION',
          evaluationId: opened.data.evaluation_id,
          value: { code: 'IGNITER_REPLACED', sourceEventId: newId(), at: later(7) },
        }),
      );
      expect(withdrawn.details).toEqual({ reason: 'NOT_GRANTED' });
      const stored = await run((tx) =>
        evaluationRepository.loadEvaluation(tx, opened.data.evaluation_id),
      );
      expect(stored).toMatchObject({
        consentCheckedAt: clockAt,
        technicianConfirmation: null,
        finalOutcome: null,
      });
      expect(stored?.humanReview?.code).toBe('CONFIRMED');

      const viewer = user();
      const view = await ctx(() =>
        main.queries.getModelEvaluation(viewer, opened.data.evaluation_id),
      );
      expect(view).toMatchObject({
        id: opened.data.evaluation_id,
        consent_checked_at: clockAt.toISOString(),
        human_review: { code: 'CONFIRMED', recorded_at: later(5).toISOString() },
        technician_confirmation: null,
      });
      const text = JSON.stringify(view);
      expect(text).not.toContain(input.subjectUserId);
      expect(text).not.toContain(input.diagnosticCaseId);
      expect(view).not.toHaveProperty('diagnostic_case_id');
      expect(text).not.toContain(input.prediction.sourceEventId);
      expect(text).not.toContain(review.value.sourceEventId);
      const audits = await auditsOf(viewer.userId);
      expect(audits.map((a) => [a.action, a.resource_type, a.resource_id])).toEqual([
        ['intelligence.model-evaluation.read', 'model_evaluation', opened.data.evaluation_id],
      ]);
      const missing = await appRejection(
        ctx(() => main.queries.getModelEvaluation(viewer, newId())),
      );
      expect(missing.code).toBe('INTELLIGENCE_MODEL_EVALUATION_NOT_FOUND');
    });
  });

  test('no log line carries a user id, a subject, a case or a reason (specification section 19; review minor 3)', async () => {
    const NEEDLE_SUBJECT = '7e3a0c11-5d1f-4c6b-9a2e-0000005ab1ec';
    const NEEDLE_REASON = 'needle-reason-7e3a0c11';
    const actor = user(NEEDLE_USER);
    await appRejection(define(main, actor, 'SAFETY_ESCALATIONS', { reason: NEEDLE_REASON }));
    await define(main, actor, 'JOB_OFFER_ACCEPTANCE_RATE', { reason: NEEDLE_REASON });
    // RecordModelEvaluation, refused (no reader) and written (granted), then GetModelEvaluation
    const p = newPrediction({ diagnosticCaseId: NEEDLE_CASE, subjectUserId: NEEDLE_SUBJECT });
    const input = {
      actor: PREDICTION_ACTOR,
      stage: 'AI_PREDICTION' as const,
      diagnosticCaseId: p.diagnosticCaseId,
      subjectUserId: p.subjectUserId,
      prediction: p.prediction,
    };
    await appRejection(run((tx) => main.commands.recordModelEvaluation(tx, input)));
    consent = () => Promise.resolve('GRANTED');
    const opened = await run((tx) => named.commands.recordModelEvaluation(tx, input));
    consent = undefined;
    await ctx(() => main.queries.getModelEvaluation(actor, opened.data.evaluation_id));
    const lines = JSON.stringify(sink.records);
    expect(lines).toContain('intelligence operation');
    // the Intelligence aggregate id is the log context by design; nothing that names a person is
    expect(lines).toContain(opened.data.evaluation_id);
    for (const needle of [
      NEEDLE_USER,
      NEEDLE_SUBJECT,
      NEEDLE_CASE,
      NEEDLE_REASON,
      p.prediction.sourceEventId,
    ]) {
      expect(lines, needle).not.toContain(needle);
    }
  });
});
