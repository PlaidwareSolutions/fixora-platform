import type { QueryRow, Transaction } from '@fixora/platform-database';
import { isRecord } from '@fixora/shared-types';

import {
  type NewRiskFinding,
  type RiskFindingAggregate,
  type RiskFindingStatus,
  RISK_QUEUE_STATUSES,
  isRiskFindingKind,
  isRiskFindingStatus,
  newRiskFinding,
} from '../../domain/aggregates/risk-finding.js';
import type {
  RecordedRiskFinding,
  RiskFindingRepository,
  SeverityCount,
} from '../../domain/aggregates/risk-finding-repository.js';
import {
  type RiskRepositoryOptions,
  assertTransaction,
  assertUuid,
  onlyRow,
  rejectedWrite,
  storedActor,
  systemActorsOf,
  write,
} from './sql.js';

/**
 * The Risk finding repository (FIX-RISK-006 decisions D-1 and D-3) over `risk.risk_findings`. See
 * `RiskFindingRepository`. Every statement binds its values and names the table schema-qualified;
 * nothing here deletes a row, logs, or reads a payload. A written actor is checked against the
 * system-actor registry the repository was built with (ADR-0012 R3 to R5).
 */

interface FindingRow extends QueryRow {
  readonly id: string;
  readonly subject_type: string;
  readonly subject_id: string;
  readonly kind: string;
  readonly severity: string;
  readonly policy_version_id: string | null;
  readonly source_event_id: string | null;
  readonly source_event_type: string | null;
  readonly cause_id: string | null;
  readonly operation_id: string;
  readonly status: string;
  readonly created_by_actor_type: string;
  readonly created_by_actor_id: string;
  readonly version: number;
  readonly created_at: Date;
  readonly updated_at: Date;
}

const FINDING_COLUMNS =
  'id, subject_type, subject_id, kind, severity, policy_version_id, source_event_id, source_event_type, cause_id, operation_id, status, created_by_actor_type, created_by_actor_id, version, created_at, updated_at';

export const INSERT_FINDING_SQL = `INSERT INTO risk.risk_findings (subject_type, subject_id, kind, severity, policy_version_id, source_event_id, source_event_type, cause_id, operation_id, created_by_actor_type, created_by_actor_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) ON CONFLICT DO NOTHING RETURNING ${FINDING_COLUMNS}`;
export const SELECT_FINDING_SQL = `SELECT ${FINDING_COLUMNS} FROM risk.risk_findings WHERE id = $1`;
export const SELECT_FINDING_BY_OPERATION_SQL = `SELECT ${FINDING_COLUMNS} FROM risk.risk_findings WHERE operation_id = $1`;
export const SELECT_FINDING_BY_CAUSE_SQL = `SELECT ${FINDING_COLUMNS} FROM risk.risk_findings WHERE kind = $1 AND subject_type = $2 AND subject_id = $3 AND cause_id = $4`;
export const SELECT_QUEUE_SQL = `SELECT ${FINDING_COLUMNS} FROM risk.risk_findings WHERE status = ANY($1::text[]) ORDER BY created_at, id LIMIT $2`;
export const COUNT_QUEUE_BY_SEVERITY_SQL =
  'SELECT severity, count(*)::int AS count FROM risk.risk_findings WHERE status = ANY($1::text[]) GROUP BY severity ORDER BY severity';
export const COUNT_BY_STATUS_SQL =
  'SELECT count(*)::int AS count FROM risk.risk_findings WHERE status = $1';

/** The constraint a refused operation id reuse is reported under. */
export const OPERATION_ID_CONSTRAINT = 'risk_findings_operation_id_key';

function toFinding(row: FindingRow): RiskFindingAggregate {
  if (!isRiskFindingKind(row.kind) || !isRiskFindingStatus(row.status)) {
    throw new Error('a risk.risk_findings row holds a kind or status outside its set');
  }
  const sourceEvent =
    row.source_event_id === null || row.source_event_type === null
      ? null
      : Object.freeze({ id: row.source_event_id, type: row.source_event_type });
  return Object.freeze({
    id: row.id,
    subject: Object.freeze({ type: row.subject_type, id: row.subject_id }),
    kind: row.kind,
    severity: row.severity,
    policyVersionId: row.policy_version_id,
    sourceEvent,
    causeId: row.cause_id,
    operationId: row.operation_id,
    status: row.status,
    createdBy: storedActor(row.created_by_actor_type, row.created_by_actor_id),
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}

/** Strict equality over plain strings, so the comparison stays valid when the kinds grow. */
function same(left: string | null | undefined, right: string | null | undefined): boolean {
  return left === right;
}

/** True when the stored finding is what `input` asks to record (an identical retry). */
function sameFinding(stored: RiskFindingAggregate, input: NewRiskFinding): boolean {
  return (
    stored.subject.type === input.subject.type &&
    stored.subject.id === input.subject.id &&
    same(stored.kind, input.kind) &&
    stored.severity === input.severity &&
    stored.policyVersionId === input.policyVersionId &&
    stored.sourceEvent?.id === input.sourceEvent?.id &&
    stored.sourceEvent?.type === input.sourceEvent?.type &&
    stored.causeId === input.causeId
  );
}

/** A Risk finding repository whose actors are checked against `options.systemActors`. */
export function createRiskFindingRepository(
  options?: RiskRepositoryOptions,
): RiskFindingRepository {
  const registry = systemActorsOf(options);
  return Object.freeze({
    async record(tx: Transaction, input: NewRiskFinding): Promise<RecordedRiskFinding> {
      const operation = 'record';
      assertTransaction(tx, operation);
      // the same checks as the aggregate factory, the system-actor registry included
      const checked = newRiskFinding(isRecord(input) ? input : {}, registry);
      const inserted = (
        await write<FindingRow>(tx, INSERT_FINDING_SQL, [
          checked.subject.type,
          checked.subject.id,
          checked.kind,
          checked.severity,
          checked.policyVersionId,
          checked.sourceEvent?.id ?? null,
          checked.sourceEvent?.type ?? null,
          checked.causeId,
          checked.operationId,
          checked.createdBy.type,
          checked.createdBy.id,
        ])
      ).rows[0];
      if (inserted !== undefined) {
        return Object.freeze({ finding: toFinding(inserted), replayed: false });
      }
      // a unique key held: the same operation id, or the same kind, subject and cause
      const byOperation = (
        await tx.query<FindingRow>(SELECT_FINDING_BY_OPERATION_SQL, [checked.operationId])
      ).rows[0];
      if (byOperation !== undefined) {
        const stored = toFinding(byOperation);
        if (!sameFinding(stored, checked)) throw rejectedWrite(OPERATION_ID_CONSTRAINT);
        return Object.freeze({ finding: stored, replayed: true });
      }
      if (checked.causeId !== null) {
        const byCause = (
          await tx.query<FindingRow>(SELECT_FINDING_BY_CAUSE_SQL, [
            checked.kind,
            checked.subject.type,
            checked.subject.id,
            checked.causeId,
          ])
        ).rows[0];
        if (byCause !== undefined) {
          return Object.freeze({ finding: toFinding(byCause), replayed: true });
        }
      }
      throw new Error(`${operation}: the finding conflicted with a key that no read finds`);
    },

    async load(tx: Transaction, id: string): Promise<RiskFindingAggregate | undefined> {
      const operation = 'load';
      assertTransaction(tx, operation);
      const row = (
        await tx.query<FindingRow>(SELECT_FINDING_SQL, [assertUuid(id, operation, 'id')])
      ).rows[0];
      return row === undefined ? undefined : toFinding(row);
    },

    async listQueue(tx: Transaction, limit: number): Promise<readonly RiskFindingAggregate[]> {
      const operation = 'listQueue';
      assertTransaction(tx, operation);
      if (!Number.isSafeInteger(limit) || limit < 1) {
        throw new TypeError(`${operation}: limit must be a positive integer`);
      }
      const rows = (await tx.query<FindingRow>(SELECT_QUEUE_SQL, [[...RISK_QUEUE_STATUSES], limit]))
        .rows;
      return Object.freeze(rows.map(toFinding));
    },

    async countQueueBySeverity(tx: Transaction): Promise<readonly SeverityCount[]> {
      assertTransaction(tx, 'countQueueBySeverity');
      const rows = (
        await tx.query<{ severity: string; count: number } & QueryRow>(
          COUNT_QUEUE_BY_SEVERITY_SQL,
          [[...RISK_QUEUE_STATUSES]],
        )
      ).rows;
      return Object.freeze(
        rows.map((row) => Object.freeze({ severity: row.severity, count: row.count })),
      );
    },

    async countByStatus(tx: Transaction, status: RiskFindingStatus): Promise<number> {
      assertTransaction(tx, 'countByStatus');
      if (!isRiskFindingStatus(status)) throw new TypeError('countByStatus: unknown status');
      return onlyRow(
        await tx.query<{ count: number } & QueryRow>(COUNT_BY_STATUS_SQL, [status]),
        'countByStatus',
      ).count;
    },
  });
}

/** The default repository (production actor registry). */
export const riskFindingRepository: RiskFindingRepository = createRiskFindingRepository();
