import { randomUUID } from 'node:crypto';

import type { QueryRow, Transaction } from '@fixora/platform-database';

import type {
  PendingScopeChange,
  ScopeChange,
  ScopeChangeRepository,
} from '../../domain/aggregates/model.js';
import { SERVICE_SCOPE_CHANGE_NOT_FOUND } from '../../domain/errors/service-errors.js';
import {
  assertThat,
  isDate,
  isPositiveInteger,
  isRecord,
  isUuid,
  isVersionNumber,
} from '../../domain/value-objects/checks.js';
import {
  type ScopeChangeStatus,
  isScopeChangeDecision,
} from '../../domain/value-objects/vocabulary.js';
import { assertTransaction, insertOne, saveVersioned } from './sql.js';
import { WORK_ORDER_COLUMNS, type WorkOrderRow, toWorkOrder } from './work-order-rows.js';

/**
 * The ScopeChange repository (FIX-SVC-001 decisions D-1, D-8, D-17; invariants 3 and 4), saved by
 * compare-and-set: a stale decision is `VERSION_CONFLICT` and writes nothing, and the database keeps
 * a decided change as decided. OD-W5-06 option A (decided): one pending change per work order, so a
 * second request while one is pending is `SERVICE_SCOPE_CHANGE_PENDING` and writes nothing; there is
 * no expiry and no automatic outcome. Who may decide (OD-W5-05) is FIX-SVC-002's.
 */

const COLUMNS = `id, work_order_id, base_scope_version_id, proposed_scope_version_id,
  requested_by_technician_id, requested_at, status, status_changed_at, decided_by_user_id,
  decided_at, version, created_at, updated_at`;

export interface ScopeChangeRow extends QueryRow {
  readonly id: string;
  readonly work_order_id: string;
  readonly base_scope_version_id: string;
  readonly proposed_scope_version_id: string;
  readonly requested_by_technician_id: string;
  readonly requested_at: Date;
  readonly status: ScopeChangeStatus;
  readonly status_changed_at: Date;
  readonly decided_by_user_id: string | null;
  readonly decided_at: Date | null;
  readonly version: number;
  readonly created_at: Date;
  readonly updated_at: Date;
}

export const toScopeChange = (row: ScopeChangeRow): ScopeChange =>
  Object.freeze({
    id: row.id,
    workOrderId: row.work_order_id,
    baseScopeVersionId: row.base_scope_version_id,
    proposedScopeVersionId: row.proposed_scope_version_id,
    requestedByTechnicianId: row.requested_by_technician_id,
    requestedAt: row.requested_at,
    status: row.status,
    statusChangedAt: row.status_changed_at,
    decidedByUserId: row.decided_by_user_id,
    decidedAt: row.decided_at,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });

const SELECT_SQL = `SELECT ${COLUMNS} FROM service.scope_changes WHERE id = $1`;
const DECIDE_SQL = `UPDATE service.scope_changes SET
  status_changed_at = CASE WHEN status IS DISTINCT FROM $2 THEN now() ELSE status_changed_at END,
  status = $2, decided_by_user_id = $3, decided_at = $4, updated_at = now(), version = version + 1
  WHERE id = $1 AND version = $5 RETURNING version`;
const SELECT_VERSION_SQL = 'SELECT version FROM service.scope_changes WHERE id = $1';
// FIX-SVC-005 F-4: only PENDING rows are read (at most one per work order, the partial unique index)
// (the status is a bind parameter: no source outside the state machines spells a state literal)
// review m4: a keyset page after the change `$3` names (none: from the start; an unknown id: empty)
const SELECT_PENDING_SQL = `SELECT ${COLUMNS} FROM service.scope_changes WHERE status = $2
  AND ($3::uuid IS NULL OR (requested_at, id) >
    (SELECT c.requested_at, c.id FROM service.scope_changes c WHERE c.id = $3::uuid))
  ORDER BY requested_at, id LIMIT $1`;
const SELECT_WORK_ORDERS_SQL = `SELECT ${WORK_ORDER_COLUMNS} FROM service.work_orders
  WHERE id = ANY($1::uuid[])`;

export function createScopeChangeRepository(): ScopeChangeRepository {
  return Object.freeze<ScopeChangeRepository>({
    async createScopeChange(tx: Transaction, input) {
      const operation = 'createScopeChange';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isUuid(input.workOrderId), operation, 'workOrderId', 'a lowercase uuid');
      assertThat(isUuid(input.baseScopeVersionId), operation, 'baseScopeVersionId', 'a uuid');
      assertThat(
        isUuid(input.proposedScopeVersionId),
        operation,
        'proposedScopeVersionId',
        'a lowercase uuid',
      );
      assertThat(
        isUuid(input.requestedByTechnicianId),
        operation,
        'requestedByTechnicianId',
        'a lowercase uuid',
      );
      assertThat(isDate(input.requestedAt), operation, 'requestedAt', 'a valid Date');
      const row = await insertOne<ScopeChangeRow>(
        tx,
        operation,
        `INSERT INTO service.scope_changes
           (id, work_order_id, base_scope_version_id, proposed_scope_version_id,
            requested_by_technician_id, requested_at)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${COLUMNS}`,
        [
          id,
          input.workOrderId,
          input.baseScopeVersionId,
          input.proposedScopeVersionId,
          input.requestedByTechnicianId,
          input.requestedAt,
        ],
      );
      return toScopeChange(row);
    },

    async loadScopeChange(tx: Transaction, id) {
      assertTransaction(tx, 'loadScopeChange');
      assertThat(isUuid(id), 'loadScopeChange', 'id', 'a lowercase uuid');
      const row = (await tx.query<ScopeChangeRow>(SELECT_SQL, [id])).rows[0];
      return row === undefined ? undefined : toScopeChange(row);
    },

    async listScopeChanges(tx: Transaction, workOrderId) {
      assertTransaction(tx, 'listScopeChanges');
      assertThat(isUuid(workOrderId), 'listScopeChanges', 'workOrderId', 'a lowercase uuid');
      const { rows } = await tx.query<ScopeChangeRow>(
        `SELECT ${COLUMNS} FROM service.scope_changes WHERE work_order_id = $1
         ORDER BY requested_at, id`,
        [workOrderId],
      );
      return Object.freeze(rows.map(toScopeChange));
    },

    async decideScopeChange(tx: Transaction, input) {
      const operation = 'decideScopeChange';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isUuid(input.id), operation, 'id', 'a lowercase uuid');
      assertThat(isScopeChangeDecision(input.status), operation, 'status', 'APPROVED or REJECTED');
      assertThat(isUuid(input.decidedByUserId), operation, 'decidedByUserId', 'a lowercase uuid');
      assertThat(isDate(input.decidedAt), operation, 'decidedAt', 'a valid Date');
      assertThat(isVersionNumber(input.version), operation, 'version', 'a positive integer');
      await saveVersioned(tx, {
        id: input.id,
        updateSql: DECIDE_SQL,
        updateParams: [
          input.id,
          input.status,
          input.decidedByUserId,
          input.decidedAt,
          input.version,
        ],
        currentVersionSql: SELECT_VERSION_SQL,
        notFound: SERVICE_SCOPE_CHANGE_NOT_FOUND,
      });
      const row = (await tx.query<ScopeChangeRow>(SELECT_SQL, [input.id])).rows[0];
      if (row === undefined) throw new Error(`${operation}: the saved row cannot be read`);
      return toScopeChange(row);
    },

    async listPendingScopeChanges(tx: Transaction, limit, after) {
      const operation = 'listPendingScopeChanges';
      assertTransaction(tx, operation);
      assertThat(isPositiveInteger(limit), operation, 'limit', 'a positive integer');
      assertThat(after === undefined || isUuid(after), operation, 'after', 'a lowercase uuid');
      const changes = (
        await tx.query<ScopeChangeRow>(SELECT_PENDING_SQL, [limit, 'PENDING', after ?? null])
      ).rows.map(toScopeChange);
      if (changes.length === 0) return Object.freeze([]);
      const workOrders = new Map(
        (
          await tx.query<WorkOrderRow>(SELECT_WORK_ORDERS_SQL, [
            [...new Set(changes.map((c) => c.workOrderId))],
          ])
        ).rows.map((row) => [row.id, toWorkOrder(row)]),
      );
      return Object.freeze(
        changes.map((change): PendingScopeChange => {
          const workOrder = workOrders.get(change.workOrderId);
          // the foreign key holds every change to its work order: a miss is a broken read
          if (workOrder === undefined)
            throw new Error(`${operation}: a change without its work order`);
          return Object.freeze({ change, workOrder });
        }),
      );
    },
  });
}

export const scopeChangeRepository: ScopeChangeRepository = createScopeChangeRepository();
