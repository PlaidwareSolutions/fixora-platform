import { randomUUID } from 'node:crypto';

import type { QueryRow, Transaction } from '@fixora/platform-database';

import type {
  CloseCandidate,
  PendingScopeChange,
  RejectionPathChoice,
  ScopeChange,
  ScopeChangeRepository,
  UnconfirmedRejectionPath,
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
  WORK_ORDER_STATES,
  type WorkOrderState,
  isScopeChangeDecision,
} from '../../domain/value-objects/vocabulary.js';
import { assertTransaction, insertOne, saveVersioned } from './sql.js';
import {
  REJECTION_PATH_COLUMNS,
  type RejectionPathRow,
  WORK_ORDER_COLUMNS,
  type WorkOrderRow,
  toRejectionPathChoice,
  toWorkOrder,
} from './work-order-rows.js';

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
// OD-SVC-003-05 option A (plan D-R6): a change of a work order in a state of `$4` (the terminal
// states, a bind parameter) awaits nobody and is not read; it stays PENDING in the table
const SELECT_PENDING_SQL = `SELECT ${COLUMNS} FROM service.scope_changes WHERE status = $2
  AND work_order_id NOT IN (SELECT w.id FROM service.work_orders w WHERE w.state = ANY($4::text[]))
  AND ($3::uuid IS NULL OR (requested_at, id) >
    (SELECT c.requested_at, c.id FROM service.scope_changes c WHERE c.id = $3::uuid))
  ORDER BY requested_at, id LIMIT $1`;
const SELECT_WORK_ORDERS_SQL = `SELECT ${WORK_ORDER_COLUMNS} FROM service.work_orders
  WHERE id = ANY($1::uuid[])`;
// G-TECH-009-1: the candidates, unconfirmed choices of work orders in the state `$2` (a bind
// parameter, as above), keyset after the choice of the change `$3` whatever its state now (so a row
// confirmed between two pages does not break the next); `chosen_at` and the change id are fixed
// after insert (migration 0057), so the order cannot move under a cursor
const CHOICE_COLUMNS = REJECTION_PATH_COLUMNS.split(',')
  .map((column) => `c.${column.trim()}`)
  .join(', ');
const SELECT_UNCONFIRMED_SQL = `SELECT ${CHOICE_COLUMNS} FROM service.rejection_path_choices c
  JOIN service.work_orders w ON w.id = c.work_order_id
  WHERE c.confirmed_at IS NULL AND w.state = $2
  AND ($3::uuid IS NULL OR (c.chosen_at, c.scope_change_id) >
    (SELECT k.chosen_at, k.scope_change_id FROM service.rejection_path_choices k
      WHERE k.scope_change_id = $3::uuid))
  ORDER BY c.chosen_at, c.scope_change_id LIMIT $1`;
const SELECT_CHANGES_OF_SQL = `SELECT ${COLUMNS} FROM service.scope_changes
  WHERE work_order_id = ANY($1::uuid[]) ORDER BY requested_at, id`;

// OD-SVC-003-02 D-8 (review MINOR-2), widened by OD-SVC-003-05 option A (plan D-R5): the work
// orders in one of the states `$2` (a bind parameter, as above), oldest entry into their current
// state first, keyset on (state_changed_at, id) after the work order `$3` (work_orders_state_changed_idx
// serves each state). A row changing state after a walk began sorts last, so the same walk still
// reaches it. A cursor row that has changed state since (closed) has a new state_changed_at, so the
// pages after it may end the walk early: each poll starts from the first page (runbook)
const SELECT_CLOSE_CANDIDATES_SQL = `SELECT ${WORK_ORDER_COLUMNS} FROM service.work_orders
  WHERE state = ANY($2::text[])
  AND ($3::uuid IS NULL OR (state_changed_at, id) >
    (SELECT k.state_changed_at, k.id FROM service.work_orders k WHERE k.id = $3::uuid))
  ORDER BY state_changed_at, id LIMIT $1`;
const SELECT_CHOICES_OF_SQL = `SELECT ${REJECTION_PATH_COLUMNS} FROM service.rejection_path_choices
  WHERE work_order_id = ANY($1::uuid[]) ORDER BY chosen_at, scope_change_id`;

/** A non-empty list of known work-order states (the bind parameter of a state set). */
const isStateList = (value: unknown): value is readonly WorkOrderState[] =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.every((v) => (WORK_ORDER_STATES as readonly unknown[]).includes(v));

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

    async listPendingScopeChanges(tx: Transaction, limit, closed, after) {
      const operation = 'listPendingScopeChanges';
      assertTransaction(tx, operation);
      assertThat(isPositiveInteger(limit), operation, 'limit', 'a positive integer');
      assertThat(isStateList(closed), operation, 'closed', 'a list of work-order states');
      assertThat(after === undefined || isUuid(after), operation, 'after', 'a lowercase uuid');
      const changes = (
        await tx.query<ScopeChangeRow>(SELECT_PENDING_SQL, [
          limit,
          'PENDING',
          after ?? null,
          [...closed],
        ])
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

    async listUnconfirmedRejectionPaths(tx: Transaction, limit, after) {
      const operation = 'listUnconfirmedRejectionPaths';
      assertTransaction(tx, operation);
      assertThat(isPositiveInteger(limit), operation, 'limit', 'a positive integer');
      assertThat(after === undefined || isUuid(after), operation, 'after', 'a lowercase uuid');
      const choices = (
        await tx.query<RejectionPathRow>(SELECT_UNCONFIRMED_SQL, [
          limit,
          'CUSTOMER_REJECTED',
          after ?? null,
        ])
      ).rows.map(toRejectionPathChoice);
      if (choices.length === 0) return Object.freeze([]);
      const ids = [...new Set(choices.map((c) => c.workOrderId))];
      const workOrders = new Map(
        (await tx.query<WorkOrderRow>(SELECT_WORK_ORDERS_SQL, [ids])).rows.map((row) => [
          row.id,
          toWorkOrder(row),
        ]),
      );
      const changes = new Map<string, ScopeChange[]>();
      for (const row of (await tx.query<ScopeChangeRow>(SELECT_CHANGES_OF_SQL, [ids])).rows) {
        const change = toScopeChange(row);
        const list = changes.get(change.workOrderId) ?? [];
        list.push(change);
        changes.set(change.workOrderId, list);
      }
      return Object.freeze(
        choices.map((choice): UnconfirmedRejectionPath => {
          const workOrder = workOrders.get(choice.workOrderId);
          // the foreign key holds every choice to its work order: a miss is a broken read
          if (workOrder === undefined)
            throw new Error(`${operation}: a choice without its work order`);
          return Object.freeze({
            choice,
            workOrder,
            changes: Object.freeze([...(changes.get(choice.workOrderId) ?? [])]),
          });
        }),
      );
    },

    async listCloseCandidates(tx: Transaction, limit, states, after) {
      const operation = 'listCloseCandidates';
      assertTransaction(tx, operation);
      assertThat(isPositiveInteger(limit), operation, 'limit', 'a positive integer');
      assertThat(isStateList(states), operation, 'states', 'a list of work-order states');
      assertThat(after === undefined || isUuid(after), operation, 'after', 'a lowercase uuid');
      const workOrders = (
        await tx.query<WorkOrderRow>(SELECT_CLOSE_CANDIDATES_SQL, [
          limit,
          [...states],
          after ?? null,
        ])
      ).rows.map(toWorkOrder);
      if (workOrders.length === 0) return Object.freeze([]);
      const ids = workOrders.map((w) => w.id);
      const changes = new Map<string, ScopeChange[]>();
      for (const row of (await tx.query<ScopeChangeRow>(SELECT_CHANGES_OF_SQL, [ids])).rows) {
        const change = toScopeChange(row);
        const list = changes.get(change.workOrderId) ?? [];
        list.push(change);
        changes.set(change.workOrderId, list);
      }
      const choices = new Map<string, RejectionPathChoice[]>();
      for (const row of (await tx.query<RejectionPathRow>(SELECT_CHOICES_OF_SQL, [ids])).rows) {
        const choice = toRejectionPathChoice(row);
        const list = choices.get(choice.workOrderId) ?? [];
        list.push(choice);
        choices.set(choice.workOrderId, list);
      }
      return Object.freeze(
        workOrders.map((workOrder): CloseCandidate =>
          Object.freeze({
            workOrder,
            changes: Object.freeze([...(changes.get(workOrder.id) ?? [])]),
            choices: Object.freeze([...(choices.get(workOrder.id) ?? [])]),
          }),
        ),
      );
    },
  });
}

export const scopeChangeRepository: ScopeChangeRepository = createScopeChangeRepository();
