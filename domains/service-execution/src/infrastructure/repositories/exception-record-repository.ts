import type { QueryRow, Transaction } from '@fixora/platform-database';

import {
  COMPLETION_REFUSAL_BASES,
  type CompletionRefusalBasis,
  type ExceptionRecordRepository,
  type Listed,
  NEEDS_PERSON_KINDS,
  type NeedsPersonKind,
  type NeedsPersonRecord,
  type RefusedCompletion,
} from '../../domain/aggregates/exception-records.js';
import {
  assertThat,
  isCode,
  isDate,
  isPositiveInteger,
  isRecord,
  isUuid,
  isVersionNumber,
} from '../../domain/value-objects/checks.js';
import { type WorkOrderState, isWorkOrderState } from '../../domain/value-objects/vocabulary.js';
import { assertTransaction, write } from './sql.js';

/**
 * FIX-SVC-007 (plan D-2, D-4, D-8): the needs-person records and the refused completions. Each
 * write is one `INSERT ... ON CONFLICT DO NOTHING` on the record's derived id, so a redelivery or a
 * retried attempt writes nothing; each list is one statement, oldest first, keyset on
 * `(recorded_at, id)`, with the current state of the work order a row names (`service` only).
 */

const INSERT_NEEDS_PERSON_SQL = `INSERT INTO service.needs_person_records
  (id, kind, reason_code, service_request_id, assignment_id, work_order_id, source_event_id,
   recorded_at)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (id) DO NOTHING`;
const INSERT_REFUSED_SQL = `INSERT INTO service.refused_completions
  (id, work_order_id, service_request_id, technician_id, work_order_version, refusal_code, basis,
   policy_decision_id, attempted_at, recorded_at)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) ON CONFLICT (id) DO NOTHING`;

const LIST_NEEDS_PERSON_SQL = `SELECT r.id, r.kind, r.reason_code, r.service_request_id,
  r.assignment_id, r.work_order_id,
  r.source_event_id, r.recorded_at, w.state AS work_order_state
  FROM service.needs_person_records r
  LEFT JOIN service.work_orders w ON w.id = r.work_order_id
  WHERE ($2::uuid IS NULL OR (r.recorded_at, r.id) >
    (SELECT k.recorded_at, k.id FROM service.needs_person_records k WHERE k.id = $2::uuid))
  ORDER BY r.recorded_at, r.id LIMIT $1`;
const LIST_REFUSED_SQL = `SELECT r.id, r.work_order_id, r.service_request_id, r.technician_id,
  r.work_order_version, r.refusal_code, r.basis, r.policy_decision_id, r.attempted_at,
  r.recorded_at, w.state AS work_order_state
  FROM service.refused_completions r
  LEFT JOIN service.work_orders w ON w.id = r.work_order_id
  WHERE ($2::uuid IS NULL OR (r.recorded_at, r.id) >
    (SELECT k.recorded_at, k.id FROM service.refused_completions k WHERE k.id = $2::uuid))
  ORDER BY r.recorded_at, r.id LIMIT $1`;

interface NeedsPersonRow extends QueryRow {
  readonly id: string;
  readonly kind: string;
  readonly reason_code: string;
  readonly service_request_id: string;
  readonly assignment_id: string;
  readonly work_order_id: string | null;
  readonly source_event_id: string;
  readonly recorded_at: Date;
  readonly work_order_state: string | null;
}

interface RefusedRow extends QueryRow {
  readonly id: string;
  readonly work_order_id: string;
  readonly service_request_id: string;
  readonly technician_id: string;
  readonly work_order_version: number;
  readonly refusal_code: string;
  readonly basis: string;
  readonly policy_decision_id: string | null;
  readonly attempted_at: Date;
  readonly recorded_at: Date;
  readonly work_order_state: string | null;
}

const isKind = (value: unknown): value is NeedsPersonKind =>
  (NEEDS_PERSON_KINDS as readonly unknown[]).includes(value);
const isBasis = (value: unknown): value is CompletionRefusalBasis =>
  (COMPLETION_REFUSAL_BASES as readonly unknown[]).includes(value);

function stateOf(value: string | null, operation: string): WorkOrderState | null {
  if (value === null) return null;
  if (!isWorkOrderState(value)) throw new Error(`${operation}: an unknown work-order state`);
  return value;
}

function assertPage(limit: unknown, after: unknown, operation: string): void {
  assertThat(isPositiveInteger(limit), operation, 'limit', 'a positive integer');
  assertThat(after === undefined || isUuid(after), operation, 'after', 'a lowercase uuid');
}

export function createExceptionRecordRepository(): ExceptionRecordRepository {
  return Object.freeze<ExceptionRecordRepository>({
    async recordNeedsPerson(tx: Transaction, record) {
      const operation = 'recordNeedsPerson';
      assertTransaction(tx, operation);
      assertThat(isRecord(record), operation, 'record', 'an object');
      assertThat(isUuid(record.id), operation, 'id', 'a lowercase uuid');
      assertThat(isKind(record.kind), operation, 'kind', 'a needs-person kind');
      assertThat(isCode(record.reasonCode), operation, 'reasonCode', 'a code');
      assertThat(
        isUuid(record.serviceRequestId),
        operation,
        'serviceRequestId',
        'a lowercase uuid',
      );
      assertThat(isUuid(record.assignmentId), operation, 'assignmentId', 'a lowercase uuid');
      assertThat(
        record.kind === 'CREATION_NEEDS_PERSON'
          ? record.workOrderId === null
          : isUuid(record.workOrderId),
        operation,
        'workOrderId',
        'null for a creation record and a lowercase uuid otherwise',
      );
      assertThat(isUuid(record.sourceEventId), operation, 'sourceEventId', 'a lowercase uuid');
      assertThat(isDate(record.recordedAt), operation, 'recordedAt', 'a valid Date');
      const result = await write(tx, INSERT_NEEDS_PERSON_SQL, [
        record.id,
        record.kind,
        record.reasonCode,
        record.serviceRequestId,
        record.assignmentId,
        record.workOrderId,
        record.sourceEventId,
        record.recordedAt,
      ]);
      return Object.freeze({ recorded: result.rowCount === 1 });
    },

    async recordRefusedCompletion(tx: Transaction, record) {
      const operation = 'recordRefusedCompletion';
      assertTransaction(tx, operation);
      assertThat(isRecord(record), operation, 'record', 'an object');
      for (const field of ['id', 'workOrderId', 'serviceRequestId', 'technicianId'] as const) {
        assertThat(isUuid(record[field]), operation, field, 'a lowercase uuid');
      }
      assertThat(
        isVersionNumber(record.workOrderVersion),
        operation,
        'workOrderVersion',
        'a version number',
      );
      assertThat(isCode(record.refusalCode), operation, 'refusalCode', 'a code');
      assertThat(isBasis(record.basis), operation, 'basis', 'a refusal basis');
      assertThat(
        record.policyDecisionId === null || isUuid(record.policyDecisionId),
        operation,
        'policyDecisionId',
        'null or a lowercase uuid',
      );
      assertThat(isDate(record.attemptedAt), operation, 'attemptedAt', 'a valid Date');
      assertThat(isDate(record.recordedAt), operation, 'recordedAt', 'a valid Date');
      const result = await write(tx, INSERT_REFUSED_SQL, [
        record.id,
        record.workOrderId,
        record.serviceRequestId,
        record.technicianId,
        record.workOrderVersion,
        record.refusalCode,
        record.basis,
        record.policyDecisionId,
        record.attemptedAt,
        record.recordedAt,
      ]);
      return Object.freeze({ recorded: result.rowCount === 1 });
    },

    async listNeedsPerson(tx: Transaction, limit, after) {
      const operation = 'listNeedsPerson';
      assertTransaction(tx, operation);
      assertPage(limit, after, operation);
      const { rows } = await tx.query<NeedsPersonRow>(LIST_NEEDS_PERSON_SQL, [
        limit,
        after ?? null,
      ]);
      return Object.freeze(
        rows.map((row): Listed<NeedsPersonRecord> => {
          if (!isKind(row.kind)) throw new Error(`${operation}: an unknown kind`);
          return Object.freeze({
            record: Object.freeze({
              id: row.id,
              kind: row.kind,
              reasonCode: row.reason_code,
              serviceRequestId: row.service_request_id,
              assignmentId: row.assignment_id,
              workOrderId: row.work_order_id,
              sourceEventId: row.source_event_id,
              recordedAt: row.recorded_at,
            }),
            workOrderState: stateOf(row.work_order_state, operation),
          });
        }),
      );
    },

    async listRefusedCompletions(tx: Transaction, limit, after) {
      const operation = 'listRefusedCompletions';
      assertTransaction(tx, operation);
      assertPage(limit, after, operation);
      const { rows } = await tx.query<RefusedRow>(LIST_REFUSED_SQL, [limit, after ?? null]);
      return Object.freeze(
        rows.map((row): Listed<RefusedCompletion> => {
          if (!isBasis(row.basis)) throw new Error(`${operation}: an unknown basis`);
          return Object.freeze({
            record: Object.freeze({
              id: row.id,
              workOrderId: row.work_order_id,
              serviceRequestId: row.service_request_id,
              technicianId: row.technician_id,
              workOrderVersion: row.work_order_version,
              refusalCode: row.refusal_code,
              basis: row.basis,
              policyDecisionId: row.policy_decision_id,
              attemptedAt: row.attempted_at,
              recordedAt: row.recorded_at,
            }),
            workOrderState: stateOf(row.work_order_state, operation),
          });
        }),
      );
    },
  });
}

export const exceptionRecordRepository: ExceptionRecordRepository =
  createExceptionRecordRepository();
