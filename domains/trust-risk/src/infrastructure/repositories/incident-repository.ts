import type { QueryRow, Transaction } from '@fixora/platform-database';
import { isRecord } from '@fixora/shared-types';

import {
  type IncidentAggregate,
  type NewIncident,
  isIncidentStatus,
  newIncident,
} from '../../domain/aggregates/incident.js';
import type {
  IncidentRepository,
  OpenedIncident,
} from '../../domain/aggregates/incident-repository.js';
import { assertTransaction, assertUuid, rejectedWrite, write } from './sql.js';

/**
 * The Incident repository (FIX-RISK-007 decision D-1) over `risk.incidents`. See
 * `IncidentRepository`. Every statement binds its values and names the table schema-qualified;
 * nothing here updates or deletes a row, logs, or reads another schema.
 */

interface IncidentRow extends QueryRow {
  readonly id: string;
  readonly work_order_id: string;
  readonly service_request_id: string;
  readonly reason_code: string;
  readonly reason_policy_version_id: string;
  readonly occurred_at: Date;
  readonly status: string;
  readonly opened_by_actor_type: string;
  readonly opened_by_actor_id: string;
  readonly operation_id: string;
  readonly version: number;
  readonly created_at: Date;
  readonly updated_at: Date;
}

const INCIDENT_COLUMNS =
  'id, work_order_id, service_request_id, reason_code, reason_policy_version_id, occurred_at, status, opened_by_actor_type, opened_by_actor_id, operation_id, version, created_at, updated_at';

export const INSERT_INCIDENT_SQL = `INSERT INTO risk.incidents (work_order_id, service_request_id, reason_code, reason_policy_version_id, occurred_at, opened_by_actor_type, opened_by_actor_id, operation_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (operation_id) DO NOTHING RETURNING ${INCIDENT_COLUMNS}`;
export const SELECT_INCIDENT_SQL = `SELECT ${INCIDENT_COLUMNS} FROM risk.incidents WHERE id = $1`;
export const SELECT_INCIDENT_BY_OPERATION_SQL = `SELECT ${INCIDENT_COLUMNS} FROM risk.incidents WHERE operation_id = $1`;
export const SELECT_INCIDENTS_BY_WORK_ORDER_SQL = `SELECT ${INCIDENT_COLUMNS} FROM risk.incidents WHERE work_order_id = $1 ORDER BY created_at DESC, id DESC LIMIT $2`;

/** The constraint a refused operation id reuse is reported under. */
export const INCIDENT_OPERATION_ID_CONSTRAINT = 'incidents_operation_id_key';

function toIncident(row: IncidentRow): IncidentAggregate {
  if (!isIncidentStatus(row.status) || row.opened_by_actor_type !== 'user') {
    throw new Error('a risk.incidents row holds a status or opener outside its set');
  }
  return Object.freeze({
    id: row.id,
    workOrderId: row.work_order_id,
    serviceRequestId: row.service_request_id,
    reasonCode: row.reason_code,
    reasonPolicyVersionId: row.reason_policy_version_id,
    occurredAt: row.occurred_at,
    status: row.status,
    openedBy: Object.freeze({ type: 'user' as const, id: row.opened_by_actor_id }),
    operationId: row.operation_id,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}

/**
 * True when the stored incident is what `input` asks to open (an identical retry). The reason list
 * version is not compared: it is derived by the command, not requested, and a retry after a new list
 * came into force returns the incident as first stored.
 */
function sameIncident(stored: IncidentAggregate, input: NewIncident): boolean {
  return (
    stored.workOrderId === input.workOrderId &&
    stored.serviceRequestId === input.serviceRequestId &&
    stored.reasonCode === input.reasonCode &&
    stored.occurredAt.getTime() === input.occurredAt.getTime() &&
    stored.openedBy.id === input.openedBy.id
  );
}

export function createIncidentRepository(): IncidentRepository {
  return Object.freeze({
    async open(tx: Transaction, input: NewIncident): Promise<OpenedIncident> {
      const operation = 'open';
      assertTransaction(tx, operation);
      // the same checks as the aggregate factory
      const checked = newIncident(isRecord(input) ? input : {});
      const inserted = (
        await write<IncidentRow>(tx, INSERT_INCIDENT_SQL, [
          checked.workOrderId,
          checked.serviceRequestId,
          checked.reasonCode,
          checked.reasonPolicyVersionId,
          checked.occurredAt,
          checked.openedBy.type,
          checked.openedBy.id,
          checked.operationId,
        ])
      ).rows[0];
      if (inserted !== undefined) {
        return Object.freeze({ incident: toIncident(inserted), replayed: false });
      }
      const stored = (
        await tx.query<IncidentRow>(SELECT_INCIDENT_BY_OPERATION_SQL, [checked.operationId])
      ).rows[0];
      if (stored === undefined) {
        throw new Error(`${operation}: the incident conflicted with a key that no read finds`);
      }
      const incident = toIncident(stored);
      if (!sameIncident(incident, checked)) throw rejectedWrite(INCIDENT_OPERATION_ID_CONSTRAINT);
      return Object.freeze({ incident, replayed: true });
    },

    async load(tx: Transaction, id: string): Promise<IncidentAggregate | undefined> {
      const operation = 'load';
      assertTransaction(tx, operation);
      const row = (
        await tx.query<IncidentRow>(SELECT_INCIDENT_SQL, [assertUuid(id, operation, 'id')])
      ).rows[0];
      return row === undefined ? undefined : toIncident(row);
    },

    async listByWorkOrder(
      tx: Transaction,
      workOrderId: string,
      limit: number,
    ): Promise<readonly IncidentAggregate[]> {
      const operation = 'listByWorkOrder';
      assertTransaction(tx, operation);
      if (!Number.isSafeInteger(limit) || limit < 1) {
        throw new TypeError(`${operation}: limit must be a positive integer`);
      }
      const rows = (
        await tx.query<IncidentRow>(SELECT_INCIDENTS_BY_WORK_ORDER_SQL, [
          assertUuid(workOrderId, operation, 'workOrderId'),
          limit,
        ])
      ).rows;
      return Object.freeze(rows.map(toIncident));
    },
  });
}

/** The default repository. */
export const incidentRepository: IncidentRepository = createIncidentRepository();
