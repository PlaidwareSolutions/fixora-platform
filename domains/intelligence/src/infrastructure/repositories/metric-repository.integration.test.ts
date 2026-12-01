import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { MetricDefinition, NewMetricValue } from '../../domain/aggregates/model.js';
import {
  at,
  later,
  newCode,
  newId,
  projectionIn,
  refusal,
  useTestDatabase,
} from './intelligence.test-support.js';
import { metricRepository as metrics } from './metric-repository.js';
import { projectionRepository as projections } from './projection-repository.js';
import { testChange } from '../../domain/state-machines/minted.test-support.js';

/**
 * AC-2 of FIX-INT-001: the MetricDefinition and MetricValue aggregates against a real PostgreSQL
 * (decisions D-1, D-7, D-8; invariants 2, 3 and 6; OD-W9-13 A; OD-W9-15): definitions are
 * append-only numbered versions with no gap; a value names the exact version it was computed
 * under, has its definition's kind, is recorded once per version, period and place together with
 * the canonical events it counted, and is cleared, with its sources, only while its projection is
 * REBUILDING.
 */
describe('FIX-INT-001: the metric repository', () => {
  const { inTx } = useTestDatabase(testing, { beforeAll, afterAll });

  const valueOf = (
    definition: MetricDefinition,
    eventProjectionId: string,
    overrides: Partial<NewMetricValue> = {},
  ): NewMetricValue => ({
    metricDefinitionId: definition.id,
    eventProjectionId,
    periodStart: at,
    periodEnd: later(24 * 60),
    marketId: null,
    serviceRegionId: null,
    numerator: 3,
    denominator: definition.valueKind === 'RATIO' ? 4 : null,
    computedAt: later(24 * 60 + 5),
    sourceEventIds: [newId(), newId(), newId()],
    ...overrides,
  });

  test('invariant 3: a definition is an append-only numbered version; a new meaning is a new version', async () => {
    const key = newCode('OFFER_ACCEPTANCE');
    const first = await inTx((tx) =>
      metrics.defineMetricVersion(tx, { metricKey: key, valueKind: 'RATIO' }),
    );
    const second = await inTx((tx) =>
      metrics.defineMetricVersion(tx, { metricKey: key, valueKind: 'COUNT' }),
    );
    expect(first).toMatchObject({ metricKey: key, definitionVersion: 1, valueKind: 'RATIO' });
    expect(second).toMatchObject({ metricKey: key, definitionVersion: 2, valueKind: 'COUNT' });
    expect(await inTx((tx) => metrics.listMetricVersions(tx, key))).toEqual([first, second]);
    expect(await inTx((tx) => metrics.findMetricDefinition(tx, key, 2))).toEqual(second);
    expect(await inTx((tx) => metrics.loadMetricDefinition(tx, first.id))).toEqual(first);
    expect(await inTx((tx) => metrics.findMetricDefinition(tx, key, 3))).toBeUndefined();
    for (const sql of [
      "UPDATE intelligence.metric_definitions SET value_kind = 'COUNT' WHERE id = $1",
      'DELETE FROM intelligence.metric_definitions WHERE id = $1',
    ]) {
      expect((await refusal(inTx((tx) => tx.query(sql, [first.id])))).constraint, sql).toBe(
        'metric_definitions_append_only',
      );
    }
    const gap = await refusal(
      inTx((tx) =>
        tx.query(
          `INSERT INTO intelligence.metric_definitions (metric_key, definition_version, value_kind)
           VALUES ($1, 4, 'COUNT')`,
          [key],
        ),
      ),
    );
    expect(gap.constraint).toBe('metric_definitions_version_gap');
    const taken = await refusal(
      inTx((tx) =>
        tx.query(
          `INSERT INTO intelligence.metric_definitions (metric_key, definition_version, value_kind)
           VALUES ($1, 2, 'COUNT')`,
          [key],
        ),
      ),
    );
    expect(taken.constraint).toBe('metric_definitions_version_key');
    await expect(
      inTx((tx) =>
        metrics.defineMetricVersion(tx, { metricKey: 'offer acceptance', valueKind: 'RATIO' }),
      ),
    ).rejects.toThrow(/^defineMetricVersion: metricKey must be an upper-case code/);
    const kind = await refusal(
      inTx((tx) =>
        tx.query(
          `INSERT INTO intelligence.metric_definitions (metric_key, definition_version, value_kind)
           VALUES ($1, 1, 'PERCENT')`,
          [newCode('M')],
        ),
      ),
    );
    expect(kind.constraint).toBe('metric_definitions_value_kind_check');
  });

  test('a value is recorded once per version, period and place, with the canonical events it counted (invariant 2)', async () => {
    const projection = await inTx((tx) => projectionIn(tx, 'CURRENT'));
    const definition = await inTx((tx) =>
      metrics.defineMetricVersion(tx, { metricKey: newCode('ACCEPTANCE'), valueKind: 'RATIO' }),
    );
    const input = valueOf(definition, projection.id);
    const first = await inTx((tx) => metrics.recordMetricValue(tx, input));
    expect(first.created).toBe(true);
    expect(first.metricValue).toMatchObject({
      metricDefinitionId: definition.id,
      eventProjectionId: projection.id,
      numerator: 3,
      denominator: 4,
      marketId: null,
      serviceRegionId: null,
      sourceEventIds: [...input.sourceEventIds].sort(),
    });
    const again = await inTx((tx) =>
      metrics.recordMetricValue(tx, { ...input, numerator: 4, sourceEventIds: [newId()] }),
    );
    expect(again).toEqual({ metricValue: first.metricValue, created: false });
    expect(await inTx((tx) => metrics.loadMetricValue(tx, first.metricValue.id))).toEqual(
      first.metricValue,
    );
    // another market is another value; a zero count has no sources
    const market = await inTx((tx) =>
      metrics.recordMetricValue(
        tx,
        valueOf(definition, projection.id, { marketId: newId(), numerator: 0, sourceEventIds: [] }),
      ),
    );
    expect(market.created).toBe(true);
    expect(market.metricValue.sourceEventIds).toEqual([]);
    expect(await inTx((tx) => metrics.listMetricValues(tx, definition.id, 10))).toHaveLength(2);
    const updated = await refusal(
      inTx((tx) =>
        tx.query('UPDATE intelligence.metric_values SET numerator = 9 WHERE id = $1', [
          first.metricValue.id,
        ]),
      ),
    );
    expect(updated.constraint).toBe('metric_values_append_only');
    const sourceUpdate = await refusal(
      inTx((tx) =>
        tx.query(
          'UPDATE intelligence.metric_value_sources SET source_event_id = gen_random_uuid() WHERE metric_value_id = $1',
          [first.metricValue.id],
        ),
      ),
    );
    expect(sourceUpdate.constraint).toBe('metric_value_sources_append_only');
    const sourceDelete = await refusal(
      inTx((tx) =>
        tx.query('DELETE FROM intelligence.metric_value_sources WHERE metric_value_id = $1', [
          first.metricValue.id,
        ]),
      ),
    );
    expect(sourceDelete.constraint).toBe('metric_value_sources_value_present');
    await expect(
      inTx((tx) =>
        metrics.recordMetricValue(tx, {
          ...valueOf(definition, projection.id),
          sourceEventIds: [input.sourceEventIds[0] ?? '', input.sourceEventIds[0] ?? ''],
        }),
      ),
    ).rejects.toThrow(/^recordMetricValue: sourceEventIds must be distinct lowercase uuids/);
  });

  test('invariant 3: a value has the kind of the version it names; a period ends after it starts', async () => {
    const projection = await inTx((tx) => projectionIn(tx, 'CURRENT'));
    const count = await inTx((tx) =>
      metrics.defineMetricVersion(tx, { metricKey: newCode('REQUESTS'), valueKind: 'COUNT' }),
    );
    const ratio = await inTx((tx) =>
      metrics.defineMetricVersion(tx, { metricKey: newCode('ACCEPTANCE'), valueKind: 'RATIO' }),
    );
    for (const input of [
      valueOf(count, projection.id, { denominator: 5 }),
      valueOf(ratio, projection.id, { denominator: null }),
    ]) {
      expect(await refusal(inTx((tx) => metrics.recordMetricValue(tx, input)))).toEqual({
        code: 'INTELLIGENCE_WRITE_REJECTED',
        constraint: 'metric_values_kind_check',
      });
    }
    const unknown = await refusal(
      inTx((tx) =>
        metrics.recordMetricValue(tx, {
          ...valueOf(count, projection.id),
          metricDefinitionId: newId(),
        }),
      ),
    );
    expect(unknown.constraint).toBe('metric_values_kind_check');
    const period = await refusal(
      inTx((tx) =>
        tx.query(
          `INSERT INTO intelligence.metric_values
             (metric_definition_id, event_projection_id, period_start, period_end, numerator,
              computed_at)
           VALUES ($1, $2, now(), now() - interval '1 day', 1, now())`,
          [count.id, projection.id],
        ),
      ),
    );
    expect(period.constraint).toBe('metric_values_period_check');
    await expect(
      inTx((tx) => metrics.recordMetricValue(tx, valueOf(count, projection.id, { numerator: -1 }))),
    ).rejects.toThrow(/^recordMetricValue: numerator must be a count/);
  });

  test('invariant 6: values are cleared, with their sources, only while their projection is REBUILDING', async () => {
    const projection = await inTx((tx) => projectionIn(tx, 'CURRENT'));
    const definition = await inTx((tx) =>
      metrics.defineMetricVersion(tx, { metricKey: newCode('REQUESTS'), valueKind: 'COUNT' }),
    );
    const { metricValue } = await inTx((tx) =>
      metrics.recordMetricValue(tx, valueOf(definition, projection.id)),
    );
    const outside = await refusal(inTx((tx) => metrics.clearMetricValues(tx, projection.id)));
    expect(outside.code).toBe('INTELLIGENCE_PROJECTION_NOT_REBUILDING');
    const raw = await refusal(
      inTx((tx) =>
        tx.query('DELETE FROM intelligence.metric_values WHERE id = $1', [metricValue.id]),
      ),
    );
    expect(raw.constraint).toBe('metric_values_not_rebuilding');
    await inTx((tx) =>
      projections.saveProjectionState(
        tx,
        testChange({
          id: projection.id,
          expectedVersion: projection.version,
          expectedState: projection.state,
          state: 'REBUILDING',
        }),
      ),
    );
    expect(await inTx((tx) => metrics.clearMetricValues(tx, projection.id))).toEqual({
      deleted: 1,
    });
    expect(await inTx((tx) => metrics.loadMetricValue(tx, metricValue.id))).toBeUndefined();
    const sources = await inTx((tx) =>
      tx.query<{ n: string }>(
        'SELECT count(*)::text AS n FROM intelligence.metric_value_sources WHERE metric_value_id = $1',
        [metricValue.id],
      ),
    );
    expect(sources.rows[0]?.n).toBe('0');
    // the definition it named is untouched
    expect(await inTx((tx) => metrics.loadMetricDefinition(tx, definition.id))).toEqual(definition);
  });

  test('review M-1: the erasure path deletes the sources naming given events at any projection state; the value stays as a count', async () => {
    const projection = await inTx((tx) => projectionIn(tx, 'CURRENT'));
    const definition = await inTx((tx) =>
      metrics.defineMetricVersion(tx, { metricKey: newCode('REQUESTS'), valueKind: 'COUNT' }),
    );
    const [erased, kept] = [newId(), newId()];
    const { metricValue } = await inTx((tx) =>
      metrics.recordMetricValue(
        tx,
        valueOf(definition, projection.id, { numerator: 2, sourceEventIds: [erased, kept] }),
      ),
    );
    const other = await inTx((tx) =>
      metrics.recordMetricValue(
        tx,
        valueOf(definition, projection.id, {
          marketId: newId(),
          numerator: 1,
          sourceEventIds: [erased],
        }),
      ),
    );
    expect(await inTx((tx) => metrics.deleteBySourceEvents(tx, [erased]))).toEqual({ deleted: 2 });
    expect(await inTx((tx) => metrics.loadMetricValue(tx, metricValue.id))).toEqual({
      ...metricValue,
      sourceEventIds: [kept],
    });
    expect((await inTx((tx) => metrics.loadMetricValue(tx, other.metricValue.id)))?.numerator).toBe(
      1,
    );
    // the setting lasts one statement: a plain delete afterwards in the same transaction is refused
    const after = await refusal(
      inTx(async (tx) => {
        await metrics.deleteBySourceEvents(tx, [newId()]);
        await tx.query('DELETE FROM intelligence.metric_value_sources WHERE metric_value_id = $1', [
          metricValue.id,
        ]);
      }),
    );
    expect(after.constraint).toBe('metric_value_sources_value_present');
    await expect(inTx((tx) => metrics.deleteBySourceEvents(tx, []))).rejects.toThrow(
      /^deleteBySourceEvents: sourceEventIds must be 1 to 1000 distinct lowercase uuids/,
    );
  });

  test('review m-1: a committed value gains a source only while its projection is REBUILDING; a non-zero count needs a source', async () => {
    const projection = await inTx((tx) => projectionIn(tx, 'CURRENT'));
    const definition = await inTx((tx) =>
      metrics.defineMetricVersion(tx, { metricKey: newCode('REQUESTS'), valueKind: 'COUNT' }),
    );
    const { metricValue } = await inTx((tx) =>
      metrics.recordMetricValue(tx, valueOf(definition, projection.id)),
    );
    const add = (tx: Transaction) =>
      tx.query(
        'INSERT INTO intelligence.metric_value_sources (metric_value_id, source_event_id) VALUES ($1, $2)',
        [metricValue.id, newId()],
      );
    expect((await refusal(inTx(add))).constraint).toBe('metric_value_sources_value_closed');
    const isolation = await refusal(
      inTx(async (tx) => {
        await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
        await add(tx);
      }),
    );
    expect(isolation.constraint).toBe('metric_value_sources_read_committed');
    await inTx((tx) =>
      projections.saveProjectionState(
        tx,
        testChange({
          id: projection.id,
          expectedVersion: projection.version,
          expectedState: projection.state,
          state: 'REBUILDING',
        }),
      ),
    );
    await inTx(add);
    expect(
      (await inTx((tx) => metrics.loadMetricValue(tx, metricValue.id)))?.sourceEventIds,
    ).toHaveLength(4);
    await expect(
      inTx((tx) =>
        metrics.recordMetricValue(
          tx,
          valueOf(definition, projection.id, {
            marketId: newId(),
            numerator: 2,
            sourceEventIds: [],
          }),
        ),
      ),
    ).rejects.toThrow(
      /^recordMetricValue: sourceEventIds must be at least one source event for a non-zero numerator/,
    );
  });

  test('review m-4: a value of the same version, period and place from another projection is a conflict, never returned', async () => {
    const [first, second] = [
      await inTx((tx) => projectionIn(tx, 'CURRENT')),
      await inTx((tx) => projectionIn(tx, 'CURRENT')),
    ];
    const definition = await inTx((tx) =>
      metrics.defineMetricVersion(tx, { metricKey: newCode('REQUESTS'), valueKind: 'COUNT' }),
    );
    const stored = await inTx((tx) => metrics.recordMetricValue(tx, valueOf(definition, first.id)));
    expect(
      await refusal(inTx((tx) => metrics.recordMetricValue(tx, valueOf(definition, second.id)))),
    ).toEqual({ code: 'INTELLIGENCE_WRITE_CONFLICT', constraint: undefined });
    // the same projection's redelivery still returns the stored value
    expect(
      await inTx((tx) => metrics.recordMetricValue(tx, valueOf(definition, first.id))),
    ).toEqual({ metricValue: stored.metricValue, created: false });
  });
});
