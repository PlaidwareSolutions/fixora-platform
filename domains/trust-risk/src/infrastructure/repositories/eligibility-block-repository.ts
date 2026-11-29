import type { QueryRow, Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { isRecord } from '@fixora/shared-types';

import {
  type EligibilityBlockAggregate,
  type EligibilityBlockClearInput,
  type EligibilityBlockSubject,
  MANUAL_BLOCK_REASON_CODE,
  type NewEligibilityBlock,
  eligibilityBlockClear,
  eligibilityBlockSubject,
  isClearReasonAllowed,
  isEligibilityBlockClearReasonCode,
  isEligibilityBlockReasonCode,
  isEligibilityBlockStatus,
  isEligibilityBlockSubjectType,
  newEligibilityBlock,
} from '../../domain/aggregates/eligibility-block.js';
import type {
  EligibilityBlockRepository,
  StoredEligibilityBlock,
} from '../../domain/aggregates/eligibility-block-repository.js';
import {
  ELIGIBILITY_BLOCK_ALREADY_ACTIVE,
  ELIGIBILITY_BLOCK_CLEAR_REASON_MISMATCH,
  ELIGIBILITY_BLOCK_NOT_FOUND,
  ELIGIBILITY_BLOCK_TRANSITION_INVALID,
} from '../../domain/errors/risk-errors.js';
import {
  type RiskRepositoryOptions,
  assertTransaction,
  assertUuid,
  rejectedWrite,
  storedActor,
  systemActorsOf,
  write,
} from './sql.js';

/**
 * The Eligibility block repository (FIX-RISK-010 decisions D-1 and D-3) over
 * `risk.eligibility_blocks`. See `EligibilityBlockRepository`. Every statement binds its values and
 * names the table schema-qualified; nothing here deletes a row, logs, or reads a payload. A written
 * actor is checked against the system-actor registry the repository was built with (ADR-0012 R3 to
 * R5).
 */

interface BlockRow extends QueryRow {
  readonly id: string;
  readonly subject_type: string;
  readonly subject_id: string;
  readonly reason_code: string;
  readonly source_event_id: string | null;
  readonly source_event_type: string | null;
  readonly cause_id: string | null;
  readonly operation_id: string;
  readonly status: string;
  readonly created_by_actor_type: string;
  readonly created_by_actor_id: string;
  readonly clear_reason_code: string | null;
  readonly clear_operation_id: string | null;
  readonly cleared_by_actor_type: string | null;
  readonly cleared_by_actor_id: string | null;
  readonly cleared_at: Date | null;
  readonly version: number;
  readonly created_at: Date;
  readonly updated_at: Date;
}

const BLOCK_COLUMNS =
  'id, subject_type, subject_id, reason_code, source_event_id, source_event_type, cause_id, operation_id, status, created_by_actor_type, created_by_actor_id, clear_reason_code, clear_operation_id, cleared_by_actor_type, cleared_by_actor_id, cleared_at, version, created_at, updated_at';

export const INSERT_BLOCK_SQL = `INSERT INTO risk.eligibility_blocks (subject_type, subject_id, reason_code, source_event_id, source_event_type, cause_id, operation_id, created_by_actor_type, created_by_actor_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT DO NOTHING RETURNING ${BLOCK_COLUMNS}`;
export const SELECT_BLOCK_SQL = `SELECT ${BLOCK_COLUMNS} FROM risk.eligibility_blocks WHERE id = $1`;
export const SELECT_BLOCK_FOR_UPDATE_SQL = `${SELECT_BLOCK_SQL} FOR UPDATE`;
export const SELECT_BLOCK_BY_OPERATION_SQL = `SELECT ${BLOCK_COLUMNS} FROM risk.eligibility_blocks WHERE operation_id = $1`;
/** FIX-RISK-014 review item 2: the ACTIVE manual staff block of one subject, if any. */
export const SELECT_ACTIVE_MANUAL_SQL = `SELECT ${BLOCK_COLUMNS} FROM risk.eligibility_blocks WHERE status = 'ACTIVE' AND subject_type = $1 AND subject_id = $2 AND reason_code = 'MANUAL_STAFF_BLOCK'`;
export const SELECT_ACTIVE_BY_CAUSE_SQL = `SELECT ${BLOCK_COLUMNS} FROM risk.eligibility_blocks WHERE status = 'ACTIVE' AND subject_type = $1 AND subject_id = $2 AND reason_code = $3 AND cause_id = $4`;
export const CLEAR_BLOCK_SQL = `UPDATE risk.eligibility_blocks SET status = 'CLEARED', clear_reason_code = $2, clear_operation_id = $3, cleared_by_actor_type = $4, cleared_by_actor_id = $5, cleared_at = $6, version = version + 1, updated_at = now() WHERE id = $1 AND status = 'ACTIVE' RETURNING ${BLOCK_COLUMNS}`;
export const SELECT_SUBJECT_BLOCKS_SQL = `SELECT ${BLOCK_COLUMNS} FROM risk.eligibility_blocks WHERE subject_type = $1 AND subject_id = $2 ORDER BY created_at DESC, id LIMIT $3`;
export const SELECT_ACTIVE_REASONS_SQL =
  "SELECT DISTINCT reason_code FROM risk.eligibility_blocks WHERE status = 'ACTIVE' AND (subject_type, subject_id) IN (SELECT t, i::uuid FROM unnest($1::text[], $2::text[]) AS s(t, i)) ORDER BY reason_code";

/** The constraint a refused operation id reuse is reported under. */
export const OPERATION_ID_CONSTRAINT = 'eligibility_blocks_operation_id_key';

function toBlock(row: BlockRow): EligibilityBlockAggregate {
  if (
    !isEligibilityBlockSubjectType(row.subject_type) ||
    !isEligibilityBlockReasonCode(row.reason_code) ||
    !isEligibilityBlockStatus(row.status)
  ) {
    throw new Error('a risk.eligibility_blocks row holds a value outside its closed set');
  }
  const sourceEvent =
    row.source_event_id === null || row.source_event_type === null
      ? null
      : Object.freeze({ id: row.source_event_id, type: row.source_event_type });
  let clear: EligibilityBlockAggregate['clear'] = null;
  if (row.status === 'CLEARED') {
    if (
      !isEligibilityBlockClearReasonCode(row.clear_reason_code) ||
      row.clear_operation_id === null ||
      row.cleared_by_actor_type === null ||
      row.cleared_by_actor_id === null ||
      row.cleared_at === null
    ) {
      throw new Error('a CLEARED risk.eligibility_blocks row lacks its clear columns');
    }
    clear = Object.freeze({
      reasonCode: row.clear_reason_code,
      operationId: row.clear_operation_id,
      by: storedActor(row.cleared_by_actor_type, row.cleared_by_actor_id),
      at: row.cleared_at,
    });
  }
  return Object.freeze({
    id: row.id,
    subject: Object.freeze({ type: row.subject_type, id: row.subject_id }),
    reasonCode: row.reason_code,
    sourceEvent,
    causeId: row.cause_id,
    operationId: row.operation_id,
    status: row.status,
    createdBy: storedActor(row.created_by_actor_type, row.created_by_actor_id),
    clear,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}

/** True when the stored block is what `input` asks to create (an identical retry). */
function sameBlock(stored: EligibilityBlockAggregate, input: NewEligibilityBlock): boolean {
  return (
    stored.subject.type === input.subject.type &&
    stored.subject.id === input.subject.id &&
    stored.reasonCode === input.reasonCode &&
    stored.sourceEvent?.id === input.sourceEvent?.id &&
    stored.sourceEvent?.type === input.sourceEvent?.type &&
    stored.causeId === input.causeId &&
    // FIX-RISK-014 D-5: an operation id stored by another actor is not a replay
    stored.createdBy.type === input.createdBy.type &&
    stored.createdBy.id === input.createdBy.id
  );
}

/** The most subjects one block-state read may name: a technician and its contractor, with room. */
export const MAX_STATE_SUBJECTS = 4;

/** An Eligibility block repository whose actors are checked against `options.systemActors`. */
export function createEligibilityBlockRepository(
  options?: RiskRepositoryOptions,
): EligibilityBlockRepository {
  const registry = systemActorsOf(options);
  return Object.freeze({
    async create(tx: Transaction, input: NewEligibilityBlock): Promise<StoredEligibilityBlock> {
      const operation = 'create';
      assertTransaction(tx, operation);
      const checked = newEligibilityBlock(isRecord(input) ? input : {}, registry);
      const inserted = (
        await write<BlockRow>(tx, INSERT_BLOCK_SQL, [
          checked.subject.type,
          checked.subject.id,
          checked.reasonCode,
          checked.sourceEvent?.id ?? null,
          checked.sourceEvent?.type ?? null,
          checked.causeId,
          checked.operationId,
          checked.createdBy.type,
          checked.createdBy.id,
        ])
      ).rows[0];
      if (inserted !== undefined) {
        return Object.freeze({ block: toBlock(inserted), replayed: false });
      }
      // a unique key held: the same operation id, or the same live subject, reason code and cause
      const byOperation = (
        await tx.query<BlockRow>(SELECT_BLOCK_BY_OPERATION_SQL, [checked.operationId])
      ).rows[0];
      if (byOperation !== undefined) {
        const stored = toBlock(byOperation);
        if (!sameBlock(stored, checked)) throw rejectedWrite(OPERATION_ID_CONSTRAINT);
        return Object.freeze({ block: stored, replayed: true });
      }
      if (checked.causeId !== null) {
        const byCause = (
          await tx.query<BlockRow>(SELECT_ACTIVE_BY_CAUSE_SQL, [
            checked.subject.type,
            checked.subject.id,
            checked.reasonCode,
            checked.causeId,
          ])
        ).rows[0];
        if (byCause !== undefined) {
          return Object.freeze({ block: toBlock(byCause), replayed: true });
        }
      }
      // FIX-RISK-014 review item 2: the partial unique index `eligibility_blocks_active_manual_key`
      // (migration 0101) held: the subject already has an ACTIVE manual staff block. The insert is
      // the check; this read only names the refusal
      if (checked.reasonCode === MANUAL_BLOCK_REASON_CODE) {
        const active = (
          await tx.query<BlockRow>(SELECT_ACTIVE_MANUAL_SQL, [
            checked.subject.type,
            checked.subject.id,
          ])
        ).rows[0];
        if (active !== undefined) throw new AppError(ELIGIBILITY_BLOCK_ALREADY_ACTIVE);
      }
      throw new Error(`${operation}: the block conflicted with a key that no read finds`);
    },

    async clear(
      tx: Transaction,
      input: EligibilityBlockClearInput,
    ): Promise<StoredEligibilityBlock> {
      const operation = 'clear';
      assertTransaction(tx, operation);
      const checked = eligibilityBlockClear(isRecord(input) ? input : {}, registry);
      const locked = (await tx.query<BlockRow>(SELECT_BLOCK_FOR_UPDATE_SQL, [checked.blockId]))
        .rows[0];
      if (locked === undefined) throw new AppError(ELIGIBILITY_BLOCK_NOT_FOUND);
      const stored = toBlock(locked);
      if (stored.status !== 'ACTIVE') {
        if (
          stored.status === 'CLEARED' &&
          stored.clear?.operationId === checked.operationId &&
          stored.clear.reasonCode === checked.reasonCode
        ) {
          return Object.freeze({ block: stored, replayed: true });
        }
        throw new AppError(ELIGIBILITY_BLOCK_TRANSITION_INVALID, {
          details: { from: stored.status, operation },
        });
      }
      // FIX-RISK-012 D-3: the clear reason must fit the block's reason, checked under the row lock
      if (!isClearReasonAllowed(stored.reasonCode, checked.reasonCode)) {
        throw new AppError(ELIGIBILITY_BLOCK_CLEAR_REASON_MISMATCH, {
          details: { block_reason_code: stored.reasonCode, clear_reason_code: checked.reasonCode },
        });
      }
      const updated = (
        await write<BlockRow>(tx, CLEAR_BLOCK_SQL, [
          checked.blockId,
          checked.reasonCode,
          checked.operationId,
          checked.clearedBy.type,
          checked.clearedBy.id,
          checked.at,
        ])
      ).rows[0];
      if (updated === undefined) {
        throw new Error(`${operation}: the locked ACTIVE block was not updated`);
      }
      return Object.freeze({ block: toBlock(updated), replayed: false });
    },

    async load(tx: Transaction, id: string): Promise<EligibilityBlockAggregate | undefined> {
      const operation = 'load';
      assertTransaction(tx, operation);
      const row = (await tx.query<BlockRow>(SELECT_BLOCK_SQL, [assertUuid(id, operation, 'id')]))
        .rows[0];
      return row === undefined ? undefined : toBlock(row);
    },

    async listForSubject(
      tx: Transaction,
      subject: EligibilityBlockSubject,
      limit: number,
    ): Promise<readonly EligibilityBlockAggregate[]> {
      const operation = 'listForSubject';
      assertTransaction(tx, operation);
      const checked = eligibilityBlockSubject(subject, `${operation}: subject`);
      if (!Number.isSafeInteger(limit) || limit < 1) {
        throw new TypeError(`${operation}: limit must be a positive integer`);
      }
      const rows = (
        await tx.query<BlockRow>(SELECT_SUBJECT_BLOCKS_SQL, [checked.type, checked.id, limit])
      ).rows;
      return Object.freeze(rows.map(toBlock));
    },

    async activeReasonCodes(
      tx: Transaction,
      subjects: readonly EligibilityBlockSubject[],
    ): Promise<readonly string[]> {
      const operation = 'activeReasonCodes';
      assertTransaction(tx, operation);
      if (!Array.isArray(subjects) || subjects.length < 1 || subjects.length > MAX_STATE_SUBJECTS) {
        throw new TypeError(
          `${operation}: subjects must hold one to ${String(MAX_STATE_SUBJECTS)} references`,
        );
      }
      const checked = subjects.map((subject) =>
        eligibilityBlockSubject(subject, `${operation}: subject`),
      );
      const rows = (
        await tx.query<{ reason_code: string } & QueryRow>(SELECT_ACTIVE_REASONS_SQL, [
          checked.map((subject) => subject.type),
          checked.map((subject) => subject.id),
        ])
      ).rows;
      return Object.freeze(rows.map((row) => row.reason_code));
    },
  });
}

/** The default repository (production actor registry). */
export const eligibilityBlockRepository: EligibilityBlockRepository =
  createEligibilityBlockRepository();
