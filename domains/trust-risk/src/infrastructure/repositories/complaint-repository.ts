import type { QueryRow, Transaction } from '@fixora/platform-database';
import { isRecord } from '@fixora/shared-types';

import {
  type ComplaintAdvance,
  type ComplaintAggregate,
  type ComplaintTransition,
  type NewComplaint,
  complaintAdvance,
  isComplaintSubjectKind,
  isSameComplaintRequest,
  newComplaint,
} from '../../domain/aggregates/complaint.js';
import type {
  AdvancedComplaint,
  ComplaintRepository,
  OpenedComplaint,
} from '../../domain/aggregates/complaint-repository.js';
import { isComplaintStatus } from '../../domain/state-machines/complaint-state-machine.js';
import { assertTransaction, assertUuid, rejectedWrite, write } from './sql.js';

/**
 * The Complaint repository (FIX-RISK-008 decisions D-1 and D-2) over `risk.complaints` and
 * `risk.complaint_transitions`. See `ComplaintRepository`. Every statement binds its values and
 * names the table schema-qualified; nothing here deletes a row, logs, or reads another schema.
 */

interface ComplaintRow extends QueryRow {
  readonly id: string;
  readonly work_order_id: string;
  readonly service_request_id: string;
  readonly subject_kind: string;
  readonly category_code: string;
  readonly category_policy_version_id: string;
  readonly status: string;
  readonly opened_by_actor_type: string;
  readonly opened_by_actor_id: string;
  readonly operation_id: string;
  readonly version: number;
  readonly created_at: Date;
  readonly updated_at: Date;
}

interface TransitionRow extends QueryRow {
  readonly id: string;
  readonly complaint_id: string;
  readonly from_status: string;
  readonly to_status: string;
  readonly actor_type: string;
  readonly actor_id: string;
  readonly operation_id: string;
  readonly created_at: Date;
}

const COMPLAINT_COLUMNS =
  'id, work_order_id, service_request_id, subject_kind, category_code, category_policy_version_id, status, opened_by_actor_type, opened_by_actor_id, operation_id, version, created_at, updated_at';
const TRANSITION_COLUMNS =
  'id, complaint_id, from_status, to_status, actor_type, actor_id, operation_id, created_at';

export const INSERT_COMPLAINT_SQL = `INSERT INTO risk.complaints (work_order_id, service_request_id, subject_kind, category_code, category_policy_version_id, opened_by_actor_type, opened_by_actor_id, operation_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (operation_id) DO NOTHING RETURNING ${COMPLAINT_COLUMNS}`;
export const SELECT_COMPLAINT_SQL = `SELECT ${COMPLAINT_COLUMNS} FROM risk.complaints WHERE id = $1`;
export const SELECT_COMPLAINT_FOR_UPDATE_SQL = `${SELECT_COMPLAINT_SQL} FOR UPDATE`;
export const SELECT_COMPLAINT_BY_OPERATION_SQL = `SELECT ${COMPLAINT_COLUMNS} FROM risk.complaints WHERE operation_id = $1`;
export const SELECT_COMPLAINTS_BY_WORK_ORDER_SQL = `SELECT ${COMPLAINT_COLUMNS} FROM risk.complaints WHERE work_order_id = $1 ORDER BY created_at DESC, id DESC LIMIT $2`;
export const ADVANCE_COMPLAINT_SQL = `UPDATE risk.complaints SET status = $3, version = version + 1, updated_at = $5 WHERE id = $1 AND status = $2 AND version = $4 RETURNING ${COMPLAINT_COLUMNS}`;
export const INSERT_TRANSITION_SQL = `INSERT INTO risk.complaint_transitions (complaint_id, from_status, to_status, actor_type, actor_id, operation_id, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING ${TRANSITION_COLUMNS}`;
export const SELECT_TRANSITION_BY_OPERATION_SQL = `SELECT ${TRANSITION_COLUMNS} FROM risk.complaint_transitions WHERE operation_id = $1`;

/** The constraint a refused operation id reuse on open is reported under. */
export const COMPLAINT_OPERATION_ID_CONSTRAINT = 'complaints_operation_id_key';
/** The constraint a refused operation id reuse on a step is reported under. */
export const COMPLAINT_TRANSITION_OPERATION_ID_CONSTRAINT =
  'complaint_transitions_operation_id_key';
/** The guard a step that no longer matches the row is reported under. */
export const COMPLAINT_TRANSITION_CONSTRAINT = 'complaints_transition';

function toComplaint(row: ComplaintRow): ComplaintAggregate {
  if (
    !isComplaintStatus(row.status) ||
    !isComplaintSubjectKind(row.subject_kind) ||
    row.opened_by_actor_type !== 'user'
  ) {
    throw new Error('a risk.complaints row holds a status, subject kind or opener outside its set');
  }
  return Object.freeze({
    id: row.id,
    workOrderId: row.work_order_id,
    serviceRequestId: row.service_request_id,
    subjectKind: row.subject_kind,
    categoryCode: row.category_code,
    categoryPolicyVersionId: row.category_policy_version_id,
    status: row.status,
    openedBy: Object.freeze({ type: 'user' as const, id: row.opened_by_actor_id }),
    operationId: row.operation_id,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}

function toTransition(row: TransitionRow): ComplaintTransition {
  if (
    !isComplaintStatus(row.from_status) ||
    !isComplaintStatus(row.to_status) ||
    row.actor_type !== 'user'
  ) {
    throw new Error('a risk.complaint_transitions row holds a status or actor outside its set');
  }
  return Object.freeze({
    id: row.id,
    complaintId: row.complaint_id,
    fromStatus: row.from_status,
    toStatus: row.to_status,
    actor: Object.freeze({ type: 'user' as const, id: row.actor_id }),
    operationId: row.operation_id,
    createdAt: row.created_at,
  });
}

export function createComplaintRepository(): ComplaintRepository {
  async function loadWith(
    tx: Transaction,
    sql: string,
    id: string,
    operation: string,
  ): Promise<ComplaintAggregate | undefined> {
    assertTransaction(tx, operation);
    const row = (await tx.query<ComplaintRow>(sql, [assertUuid(id, operation, 'id')])).rows[0];
    return row === undefined ? undefined : toComplaint(row);
  }

  return Object.freeze({
    async open(tx: Transaction, input: NewComplaint): Promise<OpenedComplaint> {
      const operation = 'open';
      assertTransaction(tx, operation);
      // the same checks as the aggregate factory
      const checked = newComplaint(isRecord(input) ? input : {});
      const inserted = (
        await write<ComplaintRow>(tx, INSERT_COMPLAINT_SQL, [
          checked.workOrderId,
          checked.serviceRequestId,
          checked.subjectKind,
          checked.categoryCode,
          checked.categoryPolicyVersionId,
          checked.openedBy.type,
          checked.openedBy.id,
          checked.operationId,
        ])
      ).rows[0];
      if (inserted !== undefined) {
        return Object.freeze({ complaint: toComplaint(inserted), replayed: false });
      }
      const stored = (
        await tx.query<ComplaintRow>(SELECT_COMPLAINT_BY_OPERATION_SQL, [checked.operationId])
      ).rows[0];
      if (stored === undefined) {
        throw new Error(`${operation}: the complaint conflicted with a key that no read finds`);
      }
      const complaint = toComplaint(stored);
      if (!isSameComplaintRequest(complaint, checked)) {
        throw rejectedWrite(COMPLAINT_OPERATION_ID_CONSTRAINT);
      }
      return Object.freeze({ complaint, replayed: true });
    },

    async findByOperation(
      tx: Transaction,
      operationId: string,
    ): Promise<ComplaintAggregate | undefined> {
      return loadWith(tx, SELECT_COMPLAINT_BY_OPERATION_SQL, operationId, 'findByOperation');
    },

    async findTransitionByOperation(
      tx: Transaction,
      operationId: string,
    ): Promise<ComplaintTransition | undefined> {
      const operation = 'findTransitionByOperation';
      assertTransaction(tx, operation);
      const row = (
        await tx.query<TransitionRow>(SELECT_TRANSITION_BY_OPERATION_SQL, [
          assertUuid(operationId, operation, 'operationId'),
        ])
      ).rows[0];
      return row === undefined ? undefined : toTransition(row);
    },

    load(tx: Transaction, id: string): Promise<ComplaintAggregate | undefined> {
      return loadWith(tx, SELECT_COMPLAINT_SQL, id, 'load');
    },

    loadForUpdate(tx: Transaction, id: string): Promise<ComplaintAggregate | undefined> {
      return loadWith(tx, SELECT_COMPLAINT_FOR_UPDATE_SQL, id, 'loadForUpdate');
    },

    async advance(tx: Transaction, input: ComplaintAdvance): Promise<AdvancedComplaint> {
      const operation = 'advance';
      assertTransaction(tx, operation);
      const checked = complaintAdvance(isRecord(input) ? input : {});
      const at = checked.at;
      const updated = (
        await write<ComplaintRow>(tx, ADVANCE_COMPLAINT_SQL, [
          checked.complaintId,
          checked.from,
          checked.to,
          checked.expectedVersion,
          at,
        ])
      ).rows[0];
      // the caller checked state and version under the row lock: no row is a broken precondition
      if (updated === undefined) throw rejectedWrite(COMPLAINT_TRANSITION_CONSTRAINT);
      const transition = (
        await write<TransitionRow>(tx, INSERT_TRANSITION_SQL, [
          checked.complaintId,
          checked.from,
          checked.to,
          checked.actor.type,
          checked.actor.id,
          checked.operationId,
          at,
        ])
      ).rows[0];
      if (transition === undefined) throw new Error(`${operation}: the step row was not returned`);
      return Object.freeze({
        complaint: toComplaint(updated),
        transition: toTransition(transition),
      });
    },

    async listByWorkOrder(
      tx: Transaction,
      workOrderId: string,
      limit: number,
    ): Promise<readonly ComplaintAggregate[]> {
      const operation = 'listByWorkOrder';
      assertTransaction(tx, operation);
      if (!Number.isSafeInteger(limit) || limit < 1) {
        throw new TypeError(`${operation}: limit must be a positive integer`);
      }
      const rows = (
        await tx.query<ComplaintRow>(SELECT_COMPLAINTS_BY_WORK_ORDER_SQL, [
          assertUuid(workOrderId, operation, 'workOrderId'),
          limit,
        ])
      ).rows;
      return Object.freeze(rows.map(toComplaint));
    },
  });
}

/** The default repository. */
export const complaintRepository: ComplaintRepository = createComplaintRepository();
