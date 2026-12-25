import type { QueryRow, Transaction } from '@fixora/platform-database';
import { isRecord } from '@fixora/shared-types';

import {
  type ClaimAdvance,
  type ClaimAggregate,
  type ClaimEvidence,
  type ClaimTransition,
  type ClaimWithdrawal,
  type NewClaim,
  type NewClaimEvidence,
  claimAdvance,
  claimWithdrawal,
  isClaimEvidenceKind,
  isClaimStatus,
  isSameClaimRequest,
  newClaim,
  newClaimEvidence,
} from '../../domain/aggregates/claim.js';
import type { ClaimRepository, OpenedClaim } from '../../domain/aggregates/claim-repository.js';
import { assertTransaction, assertUuid, onlyRow, rejectedWrite, write } from './sql.js';

/**
 * The Claim repository (FIX-RISK-009 decisions D-1 and D-7) over `risk.claims`,
 * `risk.claim_evidence` and `risk.claim_transitions`. See `ClaimRepository`. Every statement binds
 * its values and names the table schema-qualified; nothing here deletes a row, logs, or reads
 * another schema.
 */

interface ClaimRow extends QueryRow {
  readonly id: string;
  readonly work_order_id: string;
  readonly service_request_id: string;
  readonly incident_id: string | null;
  readonly status: string;
  readonly outcome_code: string | null;
  readonly outcome_policy_version_id: string | null;
  readonly opened_by_actor_type: string;
  readonly opened_by_actor_id: string;
  readonly operation_id: string;
  readonly version: number;
  readonly created_at: Date;
  readonly updated_at: Date;
}

interface EvidenceRow extends QueryRow {
  readonly id: string;
  readonly claim_id: string;
  readonly kind: string;
  readonly reference_id: string;
  readonly recorded_by_actor_type: string;
  readonly recorded_by_actor_id: string;
  readonly operation_id: string;
  readonly created_at: Date;
}

interface TransitionRow extends QueryRow {
  readonly id: string;
  readonly claim_id: string;
  readonly from_status: string;
  readonly to_status: string;
  readonly actor_type: string;
  readonly actor_id: string;
  readonly operation_id: string;
  readonly occurred_at: Date;
}

const CLAIM_COLUMNS =
  'id, work_order_id, service_request_id, incident_id, status, outcome_code, outcome_policy_version_id, opened_by_actor_type, opened_by_actor_id, operation_id, version, created_at, updated_at';
const EVIDENCE_COLUMNS =
  'id, claim_id, kind, reference_id, recorded_by_actor_type, recorded_by_actor_id, operation_id, created_at';
const TRANSITION_COLUMNS =
  'id, claim_id, from_status, to_status, actor_type, actor_id, operation_id, occurred_at';

export const INSERT_CLAIM_SQL = `INSERT INTO risk.claims (work_order_id, service_request_id, incident_id, opened_by_actor_type, opened_by_actor_id, operation_id) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (operation_id) DO NOTHING RETURNING ${CLAIM_COLUMNS}`;
export const SELECT_CLAIM_SQL = `SELECT ${CLAIM_COLUMNS} FROM risk.claims WHERE id = $1`;
export const SELECT_CLAIM_FOR_UPDATE_SQL = `${SELECT_CLAIM_SQL} FOR UPDATE`;
export const SELECT_CLAIM_BY_OPERATION_SQL = `SELECT ${CLAIM_COLUMNS} FROM risk.claims WHERE operation_id = $1`;
export const SELECT_CLAIMS_BY_WORK_ORDER_SQL = `SELECT ${CLAIM_COLUMNS} FROM risk.claims WHERE work_order_id = $1 ORDER BY created_at, id LIMIT $2`;
/** `CLOSED` is the one state with no step out; served by `claims_work_order_idx`. */
export const SELECT_OPEN_CLAIM_EXISTS_SQL = `SELECT EXISTS (SELECT 1 FROM risk.claims WHERE work_order_id = $1 AND status <> 'CLOSED') AS found`;
export const SELECT_CLAIMS_BY_STATUS_SQL = `SELECT ${CLAIM_COLUMNS} FROM risk.claims WHERE status = $1 ORDER BY created_at, id LIMIT $2`;
export const ADVANCE_CLAIM_SQL = `UPDATE risk.claims SET status = $3, outcome_code = COALESCE($5, outcome_code), outcome_policy_version_id = COALESCE($6, outcome_policy_version_id), version = version + 1, updated_at = now() WHERE id = $1 AND status = $2 AND version = $4 RETURNING ${CLAIM_COLUMNS}`;
/** The withdrawal of a claim opened in error (migration 0099): to CLOSED, the outcome untouched. */
export const WITHDRAW_CLAIM_SQL = `UPDATE risk.claims SET status = 'CLOSED', version = version + 1, updated_at = now() WHERE id = $1 AND status = $2 AND version = $3 AND outcome_code IS NULL RETURNING ${CLAIM_COLUMNS}`;
export const INSERT_TRANSITION_SQL = `INSERT INTO risk.claim_transitions (claim_id, from_status, to_status, actor_type, actor_id, operation_id) VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${TRANSITION_COLUMNS}`;
export const SELECT_TRANSITION_BY_OPERATION_SQL = `SELECT ${TRANSITION_COLUMNS} FROM risk.claim_transitions WHERE operation_id = $1`;
export const SELECT_TRANSITIONS_SQL = `SELECT ${TRANSITION_COLUMNS} FROM risk.claim_transitions WHERE claim_id = $1 ORDER BY occurred_at, id`;
export const INSERT_EVIDENCE_SQL = `INSERT INTO risk.claim_evidence (claim_id, kind, reference_id, recorded_by_actor_type, recorded_by_actor_id, operation_id) VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${EVIDENCE_COLUMNS}`;
export const SELECT_EVIDENCE_BY_OPERATION_SQL = `SELECT ${EVIDENCE_COLUMNS} FROM risk.claim_evidence WHERE operation_id = $1`;
export const SELECT_EVIDENCE_SQL = `SELECT ${EVIDENCE_COLUMNS} FROM risk.claim_evidence WHERE claim_id = $1 ORDER BY created_at, id`;
export const SUMMARIZE_OPEN_CLAIMS_SQL = `SELECT status, count(*)::integer AS count, min(created_at) AS oldest_opened_at FROM risk.claims WHERE status <> 'CLOSED' GROUP BY status`;

/** The constraint a refused open operation id reuse is reported under. */
export const CLAIM_OPERATION_ID_CONSTRAINT = 'claims_operation_id_key';
/** The constraint a refused step operation id reuse is reported under. */
export const CLAIM_TRANSITION_OPERATION_ID_CONSTRAINT = 'claim_transitions_operation_id_key';
/** The constraint a refused evidence operation id reuse is reported under. */
export const CLAIM_EVIDENCE_OPERATION_ID_CONSTRAINT = 'claim_evidence_operation_id_key';

function toClaim(row: ClaimRow): ClaimAggregate {
  if (!isClaimStatus(row.status) || row.opened_by_actor_type !== 'user') {
    throw new Error('a risk.claims row holds a status or opener outside its set');
  }
  const outcome =
    row.outcome_code === null || row.outcome_policy_version_id === null
      ? null
      : Object.freeze({ code: row.outcome_code, policyVersionId: row.outcome_policy_version_id });
  return Object.freeze({
    id: row.id,
    workOrderId: row.work_order_id,
    serviceRequestId: row.service_request_id,
    incidentId: row.incident_id,
    status: row.status,
    outcome,
    openedBy: Object.freeze({ type: 'user' as const, id: row.opened_by_actor_id }),
    operationId: row.operation_id,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}

function toEvidence(row: EvidenceRow): ClaimEvidence {
  if (!isClaimEvidenceKind(row.kind) || row.recorded_by_actor_type !== 'user') {
    throw new Error('a risk.claim_evidence row holds a kind or recorder outside its set');
  }
  return Object.freeze({
    id: row.id,
    claimId: row.claim_id,
    kind: row.kind,
    referenceId: row.reference_id,
    recordedBy: Object.freeze({ type: 'user' as const, id: row.recorded_by_actor_id }),
    operationId: row.operation_id,
    recordedAt: row.created_at,
  });
}

function toTransition(row: TransitionRow): ClaimTransition {
  if (
    !isClaimStatus(row.from_status) ||
    !isClaimStatus(row.to_status) ||
    row.actor_type !== 'user'
  ) {
    throw new Error('a risk.claim_transitions row holds a status or actor outside its set');
  }
  return Object.freeze({
    id: row.id,
    claimId: row.claim_id,
    from: row.from_status,
    to: row.to_status,
    actor: Object.freeze({ type: 'user' as const, id: row.actor_id }),
    operationId: row.operation_id,
    occurredAt: row.occurred_at,
  });
}

function assertLimit(limit: number, operation: string): void {
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new TypeError(`${operation}: limit must be a positive integer`);
  }
}

interface SummaryRow extends QueryRow {
  readonly status: string;
  readonly count: number;
  readonly oldest_opened_at: Date;
}

export function createClaimRepository(): ClaimRepository {
  const repository: ClaimRepository = {
    async open(tx: Transaction, input: NewClaim): Promise<OpenedClaim> {
      const operation = 'open';
      assertTransaction(tx, operation);
      // the same checks as the aggregate factory
      const checked = newClaim(isRecord(input) ? input : {});
      const inserted = (
        await write<ClaimRow>(tx, INSERT_CLAIM_SQL, [
          checked.workOrderId,
          checked.serviceRequestId,
          checked.incidentId,
          checked.openedBy.type,
          checked.openedBy.id,
          checked.operationId,
        ])
      ).rows[0];
      if (inserted !== undefined) {
        return Object.freeze({ claim: toClaim(inserted), replayed: false });
      }
      const stored = (
        await tx.query<ClaimRow>(SELECT_CLAIM_BY_OPERATION_SQL, [checked.operationId])
      ).rows[0];
      if (stored === undefined) {
        throw new Error(`${operation}: the claim conflicted with a key that no read finds`);
      }
      const claim = toClaim(stored);
      if (!isSameClaimRequest(claim, checked)) throw rejectedWrite(CLAIM_OPERATION_ID_CONSTRAINT);
      return Object.freeze({ claim, replayed: true });
    },

    async findByOperation(tx, operationId) {
      const operation = 'findByOperation';
      assertTransaction(tx, operation);
      const row = (
        await tx.query<ClaimRow>(SELECT_CLAIM_BY_OPERATION_SQL, [
          assertUuid(operationId, operation, 'operationId'),
        ])
      ).rows[0];
      return row === undefined ? undefined : toClaim(row);
    },

    async load(tx, id) {
      const operation = 'load';
      assertTransaction(tx, operation);
      const row = (await tx.query<ClaimRow>(SELECT_CLAIM_SQL, [assertUuid(id, operation, 'id')]))
        .rows[0];
      return row === undefined ? undefined : toClaim(row);
    },

    async lock(tx, id) {
      const operation = 'lock';
      assertTransaction(tx, operation);
      const row = (
        await tx.query<ClaimRow>(SELECT_CLAIM_FOR_UPDATE_SQL, [assertUuid(id, operation, 'id')])
      ).rows[0];
      return row === undefined ? undefined : toClaim(row);
    },

    async listByWorkOrder(tx, workOrderId, limit) {
      const operation = 'listByWorkOrder';
      assertTransaction(tx, operation);
      assertLimit(limit, operation);
      const rows = (
        await tx.query<ClaimRow>(SELECT_CLAIMS_BY_WORK_ORDER_SQL, [
          assertUuid(workOrderId, operation, 'workOrderId'),
          limit,
        ])
      ).rows;
      return Object.freeze(rows.map(toClaim));
    },

    async hasOpenClaim(tx, workOrderId) {
      const operation = 'hasOpenClaim';
      assertTransaction(tx, operation);
      const result = await tx.query<QueryRow & { readonly found: boolean }>(
        SELECT_OPEN_CLAIM_EXISTS_SQL,
        [assertUuid(workOrderId, operation, 'workOrderId')],
      );
      return onlyRow(result, operation).found;
    },

    async listByStatus(tx, status, limit) {
      const operation = 'listByStatus';
      assertTransaction(tx, operation);
      assertLimit(limit, operation);
      if (!isClaimStatus(status))
        throw new TypeError(`${operation}: status must be a claim status`);
      const rows = (await tx.query<ClaimRow>(SELECT_CLAIMS_BY_STATUS_SQL, [status, limit])).rows;
      return Object.freeze(rows.map(toClaim));
    },

    async advance(tx, input: ClaimAdvance) {
      const operation = 'advance';
      assertTransaction(tx, operation);
      const checked = claimAdvance(isRecord(input) ? input : {});
      const updated = (
        await write<ClaimRow>(tx, ADVANCE_CLAIM_SQL, [
          checked.claimId,
          checked.from,
          checked.to,
          checked.expectedVersion,
          checked.outcome?.code ?? null,
          checked.outcome?.policyVersionId ?? null,
        ])
      ).rows[0];
      if (updated === undefined) return undefined;
      const step = onlyRow(
        await write<TransitionRow>(tx, INSERT_TRANSITION_SQL, [
          checked.claimId,
          checked.from,
          checked.to,
          checked.actor.type,
          checked.actor.id,
          checked.operationId,
        ]),
        operation,
      );
      return Object.freeze({ claim: toClaim(updated), transition: toTransition(step) });
    },

    async withdraw(tx, input: ClaimWithdrawal) {
      const operation = 'withdraw';
      assertTransaction(tx, operation);
      const checked = claimWithdrawal(isRecord(input) ? input : {});
      const updated = (
        await write<ClaimRow>(tx, WITHDRAW_CLAIM_SQL, [
          checked.claimId,
          checked.from,
          checked.expectedVersion,
        ])
      ).rows[0];
      if (updated === undefined) return undefined;
      const step = onlyRow(
        await write<TransitionRow>(tx, INSERT_TRANSITION_SQL, [
          checked.claimId,
          checked.from,
          'CLOSED',
          checked.actor.type,
          checked.actor.id,
          checked.operationId,
        ]),
        operation,
      );
      return Object.freeze({ claim: toClaim(updated), transition: toTransition(step) });
    },

    async findTransitionByOperation(tx, operationId) {
      const operation = 'findTransitionByOperation';
      assertTransaction(tx, operation);
      const row = (
        await tx.query<TransitionRow>(SELECT_TRANSITION_BY_OPERATION_SQL, [
          assertUuid(operationId, operation, 'operationId'),
        ])
      ).rows[0];
      return row === undefined ? undefined : toTransition(row);
    },

    async listTransitions(tx, claimId) {
      const operation = 'listTransitions';
      assertTransaction(tx, operation);
      const rows = (
        await tx.query<TransitionRow>(SELECT_TRANSITIONS_SQL, [
          assertUuid(claimId, operation, 'claimId'),
        ])
      ).rows;
      return Object.freeze(rows.map(toTransition));
    },

    async appendEvidence(tx, input: NewClaimEvidence) {
      const operation = 'appendEvidence';
      assertTransaction(tx, operation);
      const checked = newClaimEvidence(isRecord(input) ? input : {});
      const row = onlyRow(
        await write<EvidenceRow>(tx, INSERT_EVIDENCE_SQL, [
          checked.claimId,
          checked.kind,
          checked.referenceId,
          checked.recordedBy.type,
          checked.recordedBy.id,
          checked.operationId,
        ]),
        operation,
      );
      return toEvidence(row);
    },

    async findEvidenceByOperation(tx, operationId) {
      const operation = 'findEvidenceByOperation';
      assertTransaction(tx, operation);
      const row = (
        await tx.query<EvidenceRow>(SELECT_EVIDENCE_BY_OPERATION_SQL, [
          assertUuid(operationId, operation, 'operationId'),
        ])
      ).rows[0];
      return row === undefined ? undefined : toEvidence(row);
    },

    async listEvidence(tx, claimId) {
      const operation = 'listEvidence';
      assertTransaction(tx, operation);
      const rows = (
        await tx.query<EvidenceRow>(SELECT_EVIDENCE_SQL, [
          assertUuid(claimId, operation, 'claimId'),
        ])
      ).rows;
      return Object.freeze(rows.map(toEvidence));
    },

    async summarizeOpen(tx) {
      const operation = 'summarizeOpen';
      assertTransaction(tx, operation);
      const rows = (await tx.query<SummaryRow>(SUMMARIZE_OPEN_CLAIMS_SQL, [])).rows;
      return Object.freeze(
        rows.map((row) => {
          if (!isClaimStatus(row.status) || row.status === 'CLOSED') {
            throw new Error(`${operation}: a summary row holds a status outside its set`);
          }
          return Object.freeze({
            status: row.status,
            count: row.count,
            oldestOpenedAt: row.oldest_opened_at,
          });
        }),
      );
    },
  };
  return Object.freeze(repository);
}

/** The default repository. */
export const claimRepository: ClaimRepository = createClaimRepository();
