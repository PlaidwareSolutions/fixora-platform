import { randomUUID } from 'node:crypto';

import type { QueryRow, Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import type {
  AnalyticsFact,
  EventProjection,
  ProjectionRepository,
} from '../../domain/aggregates/model.js';
import {
  INTELLIGENCE_EVENT_PROJECTION_NOT_FOUND,
  INTELLIGENCE_WRITE_CONFLICT,
} from '../../domain/errors/intelligence-errors.js';
import { isMintedChange } from '../../domain/state-machines/changes.js';
import {
  assertThat,
  isCode,
  isDate,
  isPositiveLimit,
  isRecord,
  isUuid,
  isVersionNumber,
} from '../../domain/value-objects/checks.js';
import {
  CLEARABLE_PROJECTION_STATE,
  type ProjectionState,
  isProjectionState,
} from '../../domain/value-objects/vocabulary.js';
import {
  assertRebuilding,
  assertTransaction,
  deleteBySourceEvents,
  insertOne,
  saveVersioned,
  write,
} from './sql.js';

/**
 * The EventProjection repository (FIX-INT-001 decisions D-1, D-5, D-6; invariants 2 and 6). The
 * projection is the versioned root, saved by compare-and-set; its analytics facts are derived rows
 * recorded idempotently against their source event and cleared only while the projection is
 * `REBUILDING`, so a rebuild can re-derive them. A state is saved only from a change a FIX-INT-003
 * operation minted (its decision D-2): which moves are legal is the machine's. Which events are
 * projected is FIX-INT-004's.
 */

const PROJECTION_COLUMNS =
  'id, projection_key, state, state_changed_at, last_source_event_id, last_source_occurred_at, version, created_at, updated_at';
const FACT_COLUMNS =
  'id, event_projection_id, fact_type, source_event_id, source_event_type, occurred_at, market_id, service_region_id, created_at';

interface ProjectionRow extends QueryRow {
  readonly id: string;
  readonly projection_key: string;
  readonly state: ProjectionState;
  readonly state_changed_at: Date;
  readonly last_source_event_id: string | null;
  readonly last_source_occurred_at: Date | null;
  readonly version: number;
  readonly created_at: Date;
  readonly updated_at: Date;
}

interface FactRow extends QueryRow {
  readonly id: string;
  readonly event_projection_id: string;
  readonly fact_type: string;
  readonly source_event_id: string;
  readonly source_event_type: string;
  readonly occurred_at: Date;
  readonly market_id: string | null;
  readonly service_region_id: string | null;
  readonly created_at: Date;
}

const toProjection = (row: ProjectionRow): EventProjection =>
  Object.freeze({
    id: row.id,
    projectionKey: row.projection_key,
    state: row.state,
    stateChangedAt: row.state_changed_at,
    lastSourceEventId: row.last_source_event_id,
    lastSourceOccurredAt: row.last_source_occurred_at,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });

const toFact = (row: FactRow): AnalyticsFact =>
  Object.freeze({
    id: row.id,
    eventProjectionId: row.event_projection_id,
    factType: row.fact_type,
    sourceEventId: row.source_event_id,
    sourceEventType: row.source_event_type,
    occurredAt: row.occurred_at,
    marketId: row.market_id,
    serviceRegionId: row.service_region_id,
    createdAt: row.created_at,
  });

const SELECT_SQL = `SELECT ${PROJECTION_COLUMNS} FROM intelligence.event_projections WHERE id = $1`;
const SELECT_VERSION_SQL = 'SELECT version FROM intelligence.event_projections WHERE id = $1';

async function reload(tx: Transaction, operation: string, id: string): Promise<EventProjection> {
  const row = (await tx.query<ProjectionRow>(SELECT_SQL, [id])).rows[0];
  if (row === undefined) throw new Error(`${operation}: the saved row cannot be read`);
  return toProjection(row);
}

const isOptionalUuid = (value: unknown): boolean => value === null || isUuid(value);

export function createProjectionRepository(): ProjectionRepository {
  return Object.freeze<ProjectionRepository>({
    async createProjection(tx: Transaction, input) {
      const operation = 'createProjection';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isCode(input.projectionKey), operation, 'projectionKey', 'an upper-case code');
      return toProjection(
        await insertOne<ProjectionRow>(
          tx,
          operation,
          `INSERT INTO intelligence.event_projections (id, projection_key) VALUES ($1, $2)
           RETURNING ${PROJECTION_COLUMNS}`,
          [id, input.projectionKey],
        ),
      );
    },

    async loadProjection(tx: Transaction, id) {
      assertTransaction(tx, 'loadProjection');
      assertThat(isUuid(id), 'loadProjection', 'id', 'a lowercase uuid');
      const row = (await tx.query<ProjectionRow>(SELECT_SQL, [id])).rows[0];
      return row === undefined ? undefined : toProjection(row);
    },

    async findProjection(tx: Transaction, projectionKey) {
      assertTransaction(tx, 'findProjection');
      assertThat(isCode(projectionKey), 'findProjection', 'projectionKey', 'an upper-case code');
      const row = (
        await tx.query<ProjectionRow>(
          `SELECT ${PROJECTION_COLUMNS} FROM intelligence.event_projections WHERE projection_key = $1`,
          [projectionKey],
        )
      ).rows[0];
      return row === undefined ? undefined : toProjection(row);
    },

    async saveProjectionState(tx: Transaction, change) {
      const operation = 'saveProjectionState';
      assertTransaction(tx, operation);
      assertThat(isRecord(change), operation, 'change', 'an object');
      // FIX-INT-003 D-2: only a change a state-machine operation returned, unchanged
      assertThat(
        isMintedChange(change),
        operation,
        'change',
        'a change minted by a projection operation',
      );
      assertThat(isUuid(change.id), operation, 'id', 'a lowercase uuid');
      assertThat(
        isVersionNumber(change.expectedVersion),
        operation,
        'expectedVersion',
        'a positive integer',
      );
      assertThat(
        isProjectionState(change.expectedState),
        operation,
        'expectedState',
        'a projection state',
      );
      assertThat(isProjectionState(change.state), operation, 'state', 'a projection state');
      const current = (await tx.query<ProjectionRow>(SELECT_SQL, [change.id])).rows[0];
      if (current === undefined) throw new AppError(INTELLIGENCE_EVENT_PROJECTION_NOT_FOUND);
      // the FIX-GROW-001 review m-3 lesson: a move to the state already held is no move
      assertThat(
        current.version !== change.expectedVersion || current.state !== change.state,
        operation,
        'state',
        'a state other than the current one',
      );
      // invariant 6: entering REBUILDING clears the watermark with the derived rows
      const clears = change.state === CLEARABLE_PROJECTION_STATE;
      await saveVersioned(tx, {
        id: change.id,
        updateSql: `UPDATE intelligence.event_projections SET state = $2, state_changed_at = now(),
          last_source_event_id = CASE WHEN $4 THEN NULL ELSE last_source_event_id END,
          last_source_occurred_at = CASE WHEN $4 THEN NULL ELSE last_source_occurred_at END,
          updated_at = now(), version = version + 1
          WHERE id = $1 AND version = $3 AND state = $5 RETURNING version`,
        updateParams: [
          change.id,
          change.state,
          change.expectedVersion,
          clears,
          change.expectedState,
        ],
        currentVersionSql: SELECT_VERSION_SQL,
        notFound: INTELLIGENCE_EVENT_PROJECTION_NOT_FOUND,
        // FIX-INT-003 D-2: at the version read but no longer in the state read
        notApplied: INTELLIGENCE_WRITE_CONFLICT,
      });
      return reload(tx, operation, change.id);
    },

    async advanceWatermark(tx: Transaction, change) {
      const operation = 'advanceWatermark';
      assertTransaction(tx, operation);
      assertThat(isRecord(change), operation, 'change', 'an object');
      assertThat(isUuid(change.id), operation, 'id', 'a lowercase uuid');
      assertThat(
        isVersionNumber(change.expectedVersion),
        operation,
        'expectedVersion',
        'a positive integer',
      );
      assertThat(isUuid(change.sourceEventId), operation, 'sourceEventId', 'a lowercase uuid');
      assertThat(isDate(change.occurredAt), operation, 'occurredAt', 'a valid Date');
      await saveVersioned(tx, {
        id: change.id,
        updateSql: `UPDATE intelligence.event_projections SET last_source_event_id = $2,
          last_source_occurred_at = $3, updated_at = now(), version = version + 1
          WHERE id = $1 AND version = $4 RETURNING version`,
        updateParams: [change.id, change.sourceEventId, change.occurredAt, change.expectedVersion],
        currentVersionSql: SELECT_VERSION_SQL,
        notFound: INTELLIGENCE_EVENT_PROJECTION_NOT_FOUND,
      });
      return reload(tx, operation, change.id);
    },

    async recordFact(tx: Transaction, input) {
      const operation = 'recordFact';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(
        isUuid(input.eventProjectionId),
        operation,
        'eventProjectionId',
        'a lowercase uuid',
      );
      assertThat(isCode(input.factType), operation, 'factType', 'an upper-case code');
      assertThat(isUuid(input.sourceEventId), operation, 'sourceEventId', 'a lowercase uuid');
      assertThat(
        isCode(input.sourceEventType),
        operation,
        'sourceEventType',
        'an upper-case event type',
      );
      assertThat(isDate(input.occurredAt), operation, 'occurredAt', 'a valid Date');
      assertThat(isOptionalUuid(input.marketId), operation, 'marketId', 'a lowercase uuid or null');
      assertThat(
        isOptionalUuid(input.serviceRegionId),
        operation,
        'serviceRegionId',
        'a lowercase uuid or null',
      );
      const inserted = (
        await write<FactRow>(
          tx,
          `INSERT INTO intelligence.analytics_facts
             (id, event_projection_id, fact_type, source_event_id, source_event_type, occurred_at,
              market_id, service_region_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           ON CONFLICT ON CONSTRAINT analytics_facts_source_key DO NOTHING
           RETURNING ${FACT_COLUMNS}`,
          [
            id,
            input.eventProjectionId,
            input.factType,
            input.sourceEventId,
            input.sourceEventType,
            input.occurredAt,
            input.marketId,
            input.serviceRegionId,
          ],
        )
      ).rows[0];
      if (inserted !== undefined) return Object.freeze({ fact: toFact(inserted), created: true });
      const existing = (
        await tx.query<FactRow>(
          `SELECT ${FACT_COLUMNS} FROM intelligence.analytics_facts
           WHERE event_projection_id = $1 AND fact_type = $2 AND source_event_id = $3`,
          [input.eventProjectionId, input.factType, input.sourceEventId],
        )
      ).rows[0];
      if (existing === undefined) throw new Error(`${operation}: the existing row cannot be read`);
      return Object.freeze({ fact: toFact(existing), created: false });
    },

    async listFacts(tx: Transaction, eventProjectionId, limit) {
      const operation = 'listFacts';
      assertTransaction(tx, operation);
      assertThat(isUuid(eventProjectionId), operation, 'eventProjectionId', 'a lowercase uuid');
      assertThat(isPositiveLimit(limit), operation, 'limit', 'an integer from 1 to 1000');
      const { rows } = await tx.query<FactRow>(
        `SELECT ${FACT_COLUMNS} FROM intelligence.analytics_facts
         WHERE event_projection_id = $1 ORDER BY occurred_at, id LIMIT $2`,
        [eventProjectionId, limit],
      );
      return Object.freeze(rows.map(toFact));
    },

    async clearFacts(tx: Transaction, eventProjectionId) {
      const operation = 'clearFacts';
      assertTransaction(tx, operation);
      assertThat(isUuid(eventProjectionId), operation, 'eventProjectionId', 'a lowercase uuid');
      await assertRebuilding(tx, eventProjectionId, INTELLIGENCE_EVENT_PROJECTION_NOT_FOUND);
      const result = await write(
        tx,
        'DELETE FROM intelligence.analytics_facts WHERE event_projection_id = $1',
        [eventProjectionId],
      );
      return Object.freeze({ deleted: result.rowCount });
    },

    async deleteBySourceEvents(tx: Transaction, sourceEventIds) {
      return deleteBySourceEvents(tx, 'deleteBySourceEvents', 'analyticsFacts', sourceEventIds);
    },

    async ensureProjection(tx: Transaction, projectionKey) {
      const operation = 'ensureProjection';
      assertTransaction(tx, operation);
      assertThat(isCode(projectionKey), operation, 'projectionKey', 'an upper-case code');
      // the key constraint makes a concurrent create insert nothing; the transaction stays usable
      await write(
        tx,
        `INSERT INTO intelligence.event_projections (id, projection_key) VALUES ($1, $2)
         ON CONFLICT ON CONSTRAINT event_projections_projection_key_key DO NOTHING`,
        [randomUUID(), projectionKey],
      );
      const row = (
        await tx.query<ProjectionRow>(
          `SELECT ${PROJECTION_COLUMNS} FROM intelligence.event_projections WHERE projection_key = $1`,
          [projectionKey],
        )
      ).rows[0];
      if (row === undefined) throw new Error(`${operation}: the projection cannot be read`);
      return toProjection(row);
    },

    async lockProjection(tx: Transaction, id, mode) {
      const operation = 'lockProjection';
      assertTransaction(tx, operation);
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      const asked: unknown = mode;
      assertThat(asked === 'SHARE' || asked === 'UPDATE', operation, 'mode', 'SHARE or UPDATE');
      const row = (
        await tx.query<ProjectionRow>(
          `${SELECT_SQL} ${mode === 'SHARE' ? 'FOR SHARE' : 'FOR UPDATE'}`,
          [id],
        )
      ).rows[0];
      return row === undefined ? undefined : toProjection(row);
    },

    async newestFact(tx: Transaction, eventProjectionId) {
      const operation = 'newestFact';
      assertTransaction(tx, operation);
      assertThat(isUuid(eventProjectionId), operation, 'eventProjectionId', 'a lowercase uuid');
      const row = (
        await tx.query<QueryRow & { readonly source_event_id: string; readonly occurred_at: Date }>(
          `SELECT source_event_id, date_trunc('milliseconds', occurred_at) AS occurred_at
             FROM intelligence.analytics_facts WHERE event_projection_id = $1
            ORDER BY date_trunc('milliseconds', occurred_at) DESC, source_event_id DESC LIMIT 1`,
          [eventProjectionId],
        )
      ).rows[0];
      return row === undefined
        ? undefined
        : Object.freeze({ sourceEventId: row.source_event_id, occurredAt: row.occurred_at });
    },

    async listFactsInPeriod(tx: Transaction, input) {
      const operation = 'listFactsInPeriod';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(
        isUuid(input.eventProjectionId),
        operation,
        'eventProjectionId',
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
      assertThat(isDate(input.periodStart), operation, 'periodStart', 'a valid Date');
      assertThat(isDate(input.periodEnd), operation, 'periodEnd', 'a valid Date');
      assertThat(isOptionalUuid(input.marketId), operation, 'marketId', 'a lowercase uuid or null');
      const { rows } = await tx.query<
        QueryRow & { readonly fact_type: string; readonly source_event_id: string }
      >(
        `SELECT fact_type, source_event_id FROM intelligence.analytics_facts
          WHERE event_projection_id = $1 AND fact_type = ANY($2::text[])
            AND occurred_at >= $3 AND occurred_at < $4 AND market_id IS NOT DISTINCT FROM $5::uuid
          ORDER BY source_event_id, fact_type`,
        [
          input.eventProjectionId,
          [...input.factTypes],
          input.periodStart,
          input.periodEnd,
          input.marketId,
        ],
      );
      return Object.freeze(
        rows.map((row) =>
          Object.freeze({ factType: row.fact_type, sourceEventId: row.source_event_id }),
        ),
      );
    },
  });
}

export const projectionRepository: ProjectionRepository = createProjectionRepository();
