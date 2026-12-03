import { randomUUID } from 'node:crypto';

import type { QueryRow, Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import type {
  MetricDefinition,
  MetricRepository,
  MetricValue,
  MetricValueSummary,
} from '../../domain/aggregates/model.js';
import {
  INTELLIGENCE_EVENT_PROJECTION_NOT_FOUND,
  INTELLIGENCE_WRITE_CONFLICT,
} from '../../domain/errors/intelligence-errors.js';
import {
  assertThat,
  isCode,
  isCount,
  isDate,
  isPositiveLimit,
  isRecord,
  isUuid,
  isVersionNumber,
} from '../../domain/value-objects/checks.js';
import { type MetricValueKind, isMetricValueKind } from '../../domain/value-objects/vocabulary.js';
import {
  assertRebuilding,
  assertTransaction,
  deleteBySourceEvents,
  insertOne,
  write,
} from './sql.js';

/**
 * The MetricDefinition and MetricValue repository (FIX-INT-001 decisions D-1, D-7, D-8; invariants
 * 2, 3 and 6; OD-W9-13 A; OD-W9-15). A definition is an append-only numbered version of a metric
 * key: a changed meaning is a new version, never an edit, and no target, band, colour or threshold
 * exists. Nothing is seeded. A value is recorded once per definition version, period, market and
 * service region, together with the canonical events it counted, and is cleared only while its
 * projection is `REBUILDING`. No minimum group size is stored or applied here: whether a count may
 * be shown is FIX-INT-002's query, once the owner names the minimum (OD-W9-15).
 */

const DEFINITION_COLUMNS = 'id, metric_key, definition_version, value_kind, created_at';
const VALUE_COLUMNS =
  'id, metric_definition_id, event_projection_id, period_start, period_end, market_id, service_region_id, numerator, denominator, computed_at, created_at';

interface DefinitionRow extends QueryRow {
  readonly id: string;
  readonly metric_key: string;
  readonly definition_version: number;
  readonly value_kind: MetricValueKind;
  readonly created_at: Date;
}

interface ValueRow extends QueryRow {
  readonly id: string;
  readonly metric_definition_id: string;
  readonly event_projection_id: string;
  readonly period_start: Date;
  readonly period_end: Date;
  readonly market_id: string | null;
  readonly service_region_id: string | null;
  readonly numerator: number;
  readonly denominator: number | null;
  readonly computed_at: Date;
  readonly created_at: Date;
}

const toDefinition = (row: DefinitionRow): MetricDefinition =>
  Object.freeze({
    id: row.id,
    metricKey: row.metric_key,
    definitionVersion: row.definition_version,
    valueKind: row.value_kind,
    createdAt: row.created_at,
  });

const toValue = (row: ValueRow, sourceEventIds: readonly string[]): MetricValue =>
  Object.freeze({
    id: row.id,
    metricDefinitionId: row.metric_definition_id,
    eventProjectionId: row.event_projection_id,
    periodStart: row.period_start,
    periodEnd: row.period_end,
    marketId: row.market_id,
    serviceRegionId: row.service_region_id,
    numerator: row.numerator,
    denominator: row.denominator,
    computedAt: row.computed_at,
    sourceEventIds: Object.freeze([...sourceEventIds]),
    createdAt: row.created_at,
  });

const toSummary = (
  row: ValueRow & { readonly smallest_region_group: number | null },
): MetricValueSummary =>
  Object.freeze({
    id: row.id,
    metricDefinitionId: row.metric_definition_id,
    eventProjectionId: row.event_projection_id,
    periodStart: row.period_start,
    periodEnd: row.period_end,
    marketId: row.market_id,
    serviceRegionId: row.service_region_id,
    numerator: row.numerator,
    denominator: row.denominator,
    computedAt: row.computed_at,
    createdAt: row.created_at,
    smallestRegionGroup: row.smallest_region_group,
  });

async function sourcesOf(tx: Transaction, metricValueId: string): Promise<readonly string[]> {
  const { rows } = await tx.query<QueryRow & { readonly source_event_id: string }>(
    `SELECT source_event_id FROM intelligence.metric_value_sources
     WHERE metric_value_id = $1 ORDER BY source_event_id`,
    [metricValueId],
  );
  return rows.map((row) => row.source_event_id);
}

const isOptionalUuid = (value: unknown): boolean => value === null || isUuid(value);

export function createMetricRepository(): MetricRepository {
  return Object.freeze<MetricRepository>({
    async defineMetricVersion(tx: Transaction, input) {
      const operation = 'defineMetricVersion';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isCode(input.metricKey), operation, 'metricKey', 'an upper-case code');
      assertThat(isMetricValueKind(input.valueKind), operation, 'valueKind', 'a value kind');
      return toDefinition(
        await insertOne<DefinitionRow>(
          tx,
          operation,
          `INSERT INTO intelligence.metric_definitions (id, metric_key, definition_version, value_kind)
           SELECT $1, $2, coalesce(max(definition_version), 0) + 1, $3
           FROM intelligence.metric_definitions WHERE metric_key = $2
           RETURNING ${DEFINITION_COLUMNS}`,
          [id, input.metricKey, input.valueKind],
        ),
      );
    },

    async loadMetricDefinition(tx: Transaction, id) {
      assertTransaction(tx, 'loadMetricDefinition');
      assertThat(isUuid(id), 'loadMetricDefinition', 'id', 'a lowercase uuid');
      const row = (
        await tx.query<DefinitionRow>(
          `SELECT ${DEFINITION_COLUMNS} FROM intelligence.metric_definitions WHERE id = $1`,
          [id],
        )
      ).rows[0];
      return row === undefined ? undefined : toDefinition(row);
    },

    async findMetricDefinition(tx: Transaction, metricKey, definitionVersion) {
      const operation = 'findMetricDefinition';
      assertTransaction(tx, operation);
      assertThat(isCode(metricKey), operation, 'metricKey', 'an upper-case code');
      assertThat(
        isVersionNumber(definitionVersion),
        operation,
        'definitionVersion',
        'a positive integer',
      );
      const row = (
        await tx.query<DefinitionRow>(
          `SELECT ${DEFINITION_COLUMNS} FROM intelligence.metric_definitions
           WHERE metric_key = $1 AND definition_version = $2`,
          [metricKey, definitionVersion],
        )
      ).rows[0];
      return row === undefined ? undefined : toDefinition(row);
    },

    async listMetricVersions(tx: Transaction, metricKey) {
      assertTransaction(tx, 'listMetricVersions');
      assertThat(isCode(metricKey), 'listMetricVersions', 'metricKey', 'an upper-case code');
      const { rows } = await tx.query<DefinitionRow>(
        `SELECT ${DEFINITION_COLUMNS} FROM intelligence.metric_definitions
         WHERE metric_key = $1 ORDER BY definition_version`,
        [metricKey],
      );
      return Object.freeze(rows.map(toDefinition));
    },

    async recordMetricValue(tx: Transaction, input) {
      const operation = 'recordMetricValue';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(
        isUuid(input.metricDefinitionId),
        operation,
        'metricDefinitionId',
        'a lowercase uuid',
      );
      assertThat(
        isUuid(input.eventProjectionId),
        operation,
        'eventProjectionId',
        'a lowercase uuid',
      );
      assertThat(isDate(input.periodStart), operation, 'periodStart', 'a valid Date');
      assertThat(isDate(input.periodEnd), operation, 'periodEnd', 'a valid Date');
      assertThat(
        input.periodEnd.getTime() > input.periodStart.getTime(),
        operation,
        'periodEnd',
        'after periodStart',
      );
      assertThat(isOptionalUuid(input.marketId), operation, 'marketId', 'a lowercase uuid or null');
      assertThat(
        isOptionalUuid(input.serviceRegionId),
        operation,
        'serviceRegionId',
        'a lowercase uuid or null',
      );
      assertThat(isCount(input.numerator), operation, 'numerator', 'a count');
      assertThat(
        input.denominator === null || (isCount(input.denominator) && input.denominator >= 1),
        operation,
        'denominator',
        'a positive count or null',
      );
      assertThat(isDate(input.computedAt), operation, 'computedAt', 'a valid Date');
      const sources = input.sourceEventIds;
      assertThat(
        Array.isArray(sources) && sources.every(isUuid) && new Set(sources).size === sources.length,
        operation,
        'sourceEventIds',
        'distinct lowercase uuids',
      );
      // review m-1: a counted event leaves its reference (invariant 2); a zero count has none
      assertThat(
        input.numerator === 0 || sources.length > 0,
        operation,
        'sourceEventIds',
        'at least one source event for a non-zero numerator',
      );
      const inserted = (
        await write<ValueRow>(
          tx,
          `INSERT INTO intelligence.metric_values
             (id, metric_definition_id, event_projection_id, period_start, period_end, market_id,
              service_region_id, numerator, denominator, computed_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           ON CONFLICT ON CONSTRAINT metric_values_period_key DO NOTHING
           RETURNING ${VALUE_COLUMNS}`,
          [
            id,
            input.metricDefinitionId,
            input.eventProjectionId,
            input.periodStart,
            input.periodEnd,
            input.marketId,
            input.serviceRegionId,
            input.numerator,
            input.denominator,
            input.computedAt,
          ],
        )
      ).rows[0];
      if (inserted !== undefined) {
        if (sources.length > 0) {
          await write(
            tx,
            `INSERT INTO intelligence.metric_value_sources (metric_value_id, source_event_id)
             SELECT $1, unnest($2::uuid[])`,
            [inserted.id, [...sources]],
          );
        }
        return Object.freeze({
          metricValue: toValue(inserted, [...sources].sort()),
          created: true,
        });
      }
      const existing = (
        await tx.query<ValueRow>(
          `SELECT ${VALUE_COLUMNS} FROM intelligence.metric_values
           WHERE metric_definition_id = $1 AND period_start = $2 AND period_end = $3
             AND market_id IS NOT DISTINCT FROM $4::uuid
             AND service_region_id IS NOT DISTINCT FROM $5::uuid`,
          [
            input.metricDefinitionId,
            input.periodStart,
            input.periodEnd,
            input.marketId,
            input.serviceRegionId,
          ],
        )
      ).rows[0];
      if (existing === undefined) throw new Error(`${operation}: the existing row cannot be read`);
      // review m-4: another projection's value is not this one's redelivery
      if (existing.event_projection_id !== input.eventProjectionId) {
        throw new AppError(INTELLIGENCE_WRITE_CONFLICT);
      }
      return Object.freeze({
        metricValue: toValue(existing, await sourcesOf(tx, existing.id)),
        created: false,
      });
    },

    async loadMetricValue(tx: Transaction, id) {
      assertTransaction(tx, 'loadMetricValue');
      assertThat(isUuid(id), 'loadMetricValue', 'id', 'a lowercase uuid');
      const row = (
        await tx.query<ValueRow>(
          `SELECT ${VALUE_COLUMNS} FROM intelligence.metric_values WHERE id = $1`,
          [id],
        )
      ).rows[0];
      return row === undefined ? undefined : toValue(row, await sourcesOf(tx, row.id));
    },

    async listMetricValues(tx: Transaction, metricDefinitionId, limit) {
      const operation = 'listMetricValues';
      assertTransaction(tx, operation);
      assertThat(isUuid(metricDefinitionId), operation, 'metricDefinitionId', 'a lowercase uuid');
      assertThat(isPositiveLimit(limit), operation, 'limit', 'an integer from 1 to 1000');
      const { rows } = await tx.query<ValueRow>(
        `SELECT ${VALUE_COLUMNS} FROM intelligence.metric_values
         WHERE metric_definition_id = $1 ORDER BY period_start, id LIMIT $2`,
        [metricDefinitionId, limit],
      );
      const values: MetricValue[] = [];
      for (const row of rows) values.push(toValue(row, await sourcesOf(tx, row.id)));
      return Object.freeze(values);
    },

    async listValueSummaries(tx: Transaction, filter, limit) {
      const operation = 'listValueSummaries';
      assertTransaction(tx, operation);
      assertThat(isRecord(filter), operation, 'filter', 'an object');
      // read untyped: a caller outside the type system may pass both or neither
      const given = filter as {
        readonly metricDefinitionId?: unknown;
        readonly eventProjectionId?: unknown;
      };
      const byDefinition = given.metricDefinitionId !== undefined;
      const id = byDefinition ? given.metricDefinitionId : given.eventProjectionId;
      if (!isUuid(id) || (byDefinition && given.eventProjectionId !== undefined)) {
        throw new TypeError(
          `${operation}: filter must be exactly one of metricDefinitionId or eventProjectionId, a lowercase uuid`,
        );
      }
      assertThat(
        filter.serviceRegionOnly === undefined || typeof filter.serviceRegionOnly === 'boolean',
        operation,
        'filter.serviceRegionOnly',
        'a boolean',
      );
      assertThat(isPositiveLimit(limit), operation, 'limit', 'an integer from 1 to 1000');
      const column = byDefinition ? 'metric_definition_id' : 'event_projection_id';
      const region = filter.serviceRegionOnly === true ? ' AND service_region_id IS NOT NULL' : '';
      // smallest_region_group mirrors `smallestGroup` of suppression.ts, over the region values
      // under a market total (OD-INT-002-02 A). A region value that names no market is counted
      // under every total of its period: it could belong to any of them (fail closed)
      const { rows } = await tx.query<ValueRow & { readonly smallest_region_group: number | null }>(
        `SELECT ${VALUE_COLUMNS},
                CASE WHEN v.service_region_id IS NULL THEN (
                  SELECT min(LEAST(r.numerator, COALESCE(r.denominator, r.numerator),
                                   CASE WHEN r.denominator >= r.numerator
                                        THEN r.denominator - r.numerator ELSE r.numerator END))
                    FROM intelligence.metric_values r
                   WHERE r.metric_definition_id = v.metric_definition_id
                     AND r.period_start = v.period_start AND r.period_end = v.period_end
                     AND (r.market_id = v.market_id OR r.market_id IS NULL)
                     AND r.service_region_id IS NOT NULL
                ) END AS smallest_region_group
           FROM intelligence.metric_values v
         WHERE ${column} = $1${region} ORDER BY period_start DESC, id LIMIT $2`,
        [id, limit],
      );
      return Object.freeze(rows.map(toSummary));
    },

    async clearMetricValues(tx: Transaction, eventProjectionId) {
      const operation = 'clearMetricValues';
      assertTransaction(tx, operation);
      assertThat(isUuid(eventProjectionId), operation, 'eventProjectionId', 'a lowercase uuid');
      await assertRebuilding(tx, eventProjectionId, INTELLIGENCE_EVENT_PROJECTION_NOT_FOUND);
      const result = await write(
        tx,
        'DELETE FROM intelligence.metric_values WHERE event_projection_id = $1',
        [eventProjectionId],
      );
      return Object.freeze({ deleted: result.rowCount });
    },

    async deleteBySourceEvents(tx: Transaction, sourceEventIds) {
      return deleteBySourceEvents(tx, 'deleteBySourceEvents', 'metricValueSources', sourceEventIds);
    },

    async listUncomputedPeriods(tx: Transaction, input) {
      const operation = 'listUncomputedPeriods';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(
        isUuid(input.eventProjectionId),
        operation,
        'eventProjectionId',
        'a lowercase uuid',
      );
      assertThat(
        isUuid(input.metricDefinitionId),
        operation,
        'metricDefinitionId',
        'a lowercase uuid',
      );
      assertThat(
        Array.isArray(input.periodFactTypes) &&
          input.periodFactTypes.length > 0 &&
          input.periodFactTypes.every(isCode),
        operation,
        'periodFactTypes',
        'upper-case codes',
      );
      assertThat(isDate(input.closedBefore), operation, 'closedBefore', 'a valid Date');
      assertThat(isPositiveLimit(input.limit), operation, 'limit', 'an integer from 1 to 1000');
      const { rows } = await tx.query<
        QueryRow & { readonly period_start: Date; readonly market_id: string | null }
      >(
        `SELECT DISTINCT p.period_start, f.market_id
           FROM intelligence.analytics_facts f
           CROSS JOIN LATERAL (SELECT date_trunc('day', f.occurred_at, 'UTC') AS period_start) p
          WHERE f.event_projection_id = $1 AND f.fact_type = ANY($3::text[])
            AND p.period_start + interval '24 hours' <= $4
            AND NOT EXISTS (
              SELECT 1 FROM intelligence.metric_values v
               WHERE v.metric_definition_id = $2 AND v.period_start = p.period_start
                 AND (v.market_id = f.market_id OR (v.market_id IS NULL AND f.market_id IS NULL))
                 AND v.service_region_id IS NULL)
          ORDER BY p.period_start, f.market_id LIMIT $5`,
        [
          input.eventProjectionId,
          input.metricDefinitionId,
          [...input.periodFactTypes],
          input.closedBefore,
          input.limit,
        ],
      );
      return Object.freeze(
        rows.map((row) =>
          Object.freeze({ periodStart: row.period_start, marketId: row.market_id }),
        ),
      );
    },

    async hasUncountedFact(tx: Transaction, input) {
      const operation = 'hasUncountedFact';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(
        isUuid(input.eventProjectionId),
        operation,
        'eventProjectionId',
        'a lowercase uuid',
      );
      assertThat(
        isUuid(input.metricDefinitionId),
        operation,
        'metricDefinitionId',
        'a lowercase uuid',
      );
      assertThat(
        Array.isArray(input.factTypes) &&
          input.factTypes.length > 0 &&
          input.factTypes.every(isCode),
        operation,
        'factTypes',
        'upper-case codes',
      );
      const { rows } = await tx.query(
        `SELECT 1 AS found
           FROM intelligence.metric_values v
           JOIN intelligence.analytics_facts f
             ON f.event_projection_id = v.event_projection_id
            AND f.occurred_at >= v.period_start AND f.occurred_at < v.period_end
            AND (f.market_id = v.market_id OR (f.market_id IS NULL AND v.market_id IS NULL))
          WHERE v.metric_definition_id = $2 AND v.event_projection_id = $1
            AND v.service_region_id IS NULL AND f.fact_type = ANY($3::text[])
            AND NOT EXISTS (
              SELECT 1 FROM intelligence.metric_value_sources s
               WHERE s.metric_value_id = v.id AND s.source_event_id = f.source_event_id)
          LIMIT 1`,
        [input.eventProjectionId, input.metricDefinitionId, [...input.factTypes]],
      );
      return rows.length > 0;
    },
  });
}

export const metricRepository: MetricRepository = createMetricRepository();
