import type { QueryRow, Transaction } from '@fixora/platform-database';
import { isRecord } from '@fixora/shared-types';

import {
  type EligibilityBlockSubject,
  eligibilityBlockSubject,
  isEligibilityBlockClearReasonCode,
  isEligibilityBlockSubjectType,
} from '../../domain/aggregates/eligibility-block.js';
import {
  type ManualOverrideAggregate,
  type NewManualOverride,
  isManualOverrideKind,
  newManualOverride,
} from '../../domain/aggregates/manual-override.js';
import type {
  ManualOverrideRepository,
  StoredManualOverride,
} from '../../domain/aggregates/manual-override-repository.js';
import {
  type RiskRepositoryOptions,
  assertTransaction,
  frozenJson,
  rejectedWrite,
  storedActor,
  systemActorsOf,
  write,
} from './sql.js';
import type { JsonObject } from '@fixora/shared-types';

/**
 * The Manual override repository (FIX-RISK-012 decision D-1) over `risk.manual_overrides`. See
 * `ManualOverrideRepository`. Every statement binds its values and names the table schema-qualified;
 * nothing here updates or deletes a row, logs, or reads a payload. The written actor is checked
 * against the system-actor registry the repository was built with (ADR-0012 R3 to R5).
 */

interface OverrideRow extends QueryRow {
  readonly id: string;
  readonly kind: string;
  readonly subject_type: string;
  readonly subject_id: string;
  readonly contractor_id: string;
  readonly block_id: string | null;
  readonly clear_reason_code: string | null;
  readonly reason: string;
  readonly before_summary: unknown;
  readonly after_summary: unknown;
  readonly policy_name: string;
  readonly policy_version_label: string | null;
  readonly actor_type: string;
  readonly actor_id: string;
  readonly permission_key: string;
  readonly signed_in_at: Date;
  readonly operation_id: string;
  readonly created_at: Date;
}

const OVERRIDE_COLUMNS =
  'id, kind, subject_type, subject_id, contractor_id, block_id, clear_reason_code, reason, before_summary, after_summary, policy_name, policy_version_label, actor_type, actor_id, permission_key, signed_in_at, operation_id, created_at';

export const INSERT_OVERRIDE_SQL = `INSERT INTO risk.manual_overrides (kind, subject_type, subject_id, contractor_id, block_id, clear_reason_code, reason, before_summary, after_summary, policy_name, policy_version_label, actor_type, actor_id, permission_key, signed_in_at, operation_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10, $11, $12, $13, $14, $15, $16) ON CONFLICT DO NOTHING RETURNING ${OVERRIDE_COLUMNS}`;
export const SELECT_OVERRIDE_BY_OPERATION_SQL = `SELECT ${OVERRIDE_COLUMNS} FROM risk.manual_overrides WHERE operation_id = $1`;
export const SELECT_OVERRIDE_BY_BLOCK_SQL = `SELECT ${OVERRIDE_COLUMNS} FROM risk.manual_overrides WHERE block_id = $1`;
export const SELECT_SUBJECT_OVERRIDES_SQL = `SELECT ${OVERRIDE_COLUMNS} FROM risk.manual_overrides WHERE subject_type = $1 AND subject_id = $2 ORDER BY created_at DESC, id LIMIT $3`;

/** The constraint a refused operation id or block reuse is reported under. */
export const OPERATION_ID_CONSTRAINT = 'manual_overrides_operation_id_key';

function toOverride(row: OverrideRow): ManualOverrideAggregate {
  if (
    !isManualOverrideKind(row.kind) ||
    !isEligibilityBlockSubjectType(row.subject_type) ||
    (row.clear_reason_code !== null && !isEligibilityBlockClearReasonCode(row.clear_reason_code))
  ) {
    throw new Error('a risk.manual_overrides row holds a value outside its closed set');
  }
  return Object.freeze({
    id: row.id,
    kind: row.kind,
    subject: Object.freeze({ type: row.subject_type, id: row.subject_id }),
    contractorId: row.contractor_id,
    blockId: row.block_id,
    clearReasonCode: row.clear_reason_code,
    reason: row.reason,
    before: frozenJson(row.before_summary) as JsonObject,
    after: frozenJson(row.after_summary) as JsonObject,
    policyName: row.policy_name,
    policyVersionLabel: row.policy_version_label,
    actor: storedActor(row.actor_type, row.actor_id),
    permissionKey: row.permission_key,
    signedInAt: row.signed_in_at,
    operationId: row.operation_id,
    createdAt: row.created_at,
  });
}

/** True when the stored override is what `input` asks to record (an identical retry). */
function sameOverride(stored: ManualOverrideAggregate, input: NewManualOverride): boolean {
  return (
    stored.kind === input.kind &&
    stored.subject.type === input.subject.type &&
    stored.subject.id === input.subject.id &&
    stored.contractorId === input.contractorId &&
    stored.blockId === input.blockId &&
    stored.clearReasonCode === input.clearReasonCode &&
    stored.actor.id === input.actor.id
  );
}

/** A Manual override repository whose actors are checked against `options.systemActors`. */
export function createManualOverrideRepository(
  options?: RiskRepositoryOptions,
): ManualOverrideRepository {
  const registry = systemActorsOf(options);
  return Object.freeze({
    async create(tx: Transaction, input: NewManualOverride): Promise<StoredManualOverride> {
      const operation = 'create';
      assertTransaction(tx, operation);
      const checked = newManualOverride(isRecord(input) ? input : {}, registry);
      const inserted = (
        await write<OverrideRow>(tx, INSERT_OVERRIDE_SQL, [
          checked.kind,
          checked.subject.type,
          checked.subject.id,
          checked.contractorId,
          checked.blockId,
          checked.clearReasonCode,
          checked.reason,
          JSON.stringify(checked.before),
          JSON.stringify(checked.after),
          checked.policyName,
          checked.policyVersionLabel,
          checked.actor.type,
          checked.actor.id,
          checked.permissionKey,
          checked.signedInAt,
          checked.operationId,
        ])
      ).rows[0];
      if (inserted !== undefined) {
        return Object.freeze({ override: toOverride(inserted), replayed: false });
      }
      // a unique key held: the same operation id, or the block already has its override
      const byOperation = (
        await tx.query<OverrideRow>(SELECT_OVERRIDE_BY_OPERATION_SQL, [checked.operationId])
      ).rows[0];
      if (byOperation !== undefined) {
        const stored = toOverride(byOperation);
        if (!sameOverride(stored, checked)) throw rejectedWrite(OPERATION_ID_CONSTRAINT);
        return Object.freeze({ override: stored, replayed: true });
      }
      throw rejectedWrite('manual_overrides_block_key');
    },

    async listForSubject(
      tx: Transaction,
      subject: EligibilityBlockSubject,
      limit: number,
    ): Promise<readonly ManualOverrideAggregate[]> {
      const operation = 'listForSubject';
      assertTransaction(tx, operation);
      const checked = eligibilityBlockSubject(subject, `${operation}: subject`);
      if (!Number.isSafeInteger(limit) || limit < 1) {
        throw new TypeError(`${operation}: limit must be a positive integer`);
      }
      const rows = (
        await tx.query<OverrideRow>(SELECT_SUBJECT_OVERRIDES_SQL, [checked.type, checked.id, limit])
      ).rows;
      return Object.freeze(rows.map(toOverride));
    },
  });
}

/** The default repository (production actor registry). */
export const manualOverrideRepository: ManualOverrideRepository = createManualOverrideRepository();
