import type { QueryRow, Transaction } from '@fixora/platform-database';
import { isAppError } from '@fixora/platform-errors';

import type {
  AiRollout,
  AiRolloutRepository,
  NewAiRollout,
} from '../../domain/aggregates/ai-rollout.js';
import {
  AI_PURPOSES,
  AI_ROLLOUT_ENVIRONMENTS,
  AI_ROLLOUT_KINDS,
  type AiPurpose,
  type AiRolloutEnvironment,
  type AiRolloutKind,
  type AiRolloutStatus,
  isEvidenceReference,
} from '../../domain/value-objects/ai-rollout.js';
import { assertThat, isDate, isPositiveInt, isUuid } from '../../domain/value-objects/checks.js';
import { assertLimit, assertTransaction, write } from './sql.js';

/**
 * The AI rollout repository (FIX-DIAG-011 plan D-4 to D-8). Names only `diagnosis.ai_rollouts`,
 * binds every value and logs nothing. Malformed input is a `TypeError` before any statement. The
 * table's guard repeats the transitions, the second person, the stale base and the model-switch rule;
 * a violation surfaces as `DIAGNOSIS_WRITE_REJECTED` (the command checks each first with its own code).
 */

interface RolloutRow extends QueryRow {
  readonly id: string;
  readonly environment: AiRolloutEnvironment;
  readonly purpose: AiPurpose;
  readonly kind: AiRolloutKind;
  readonly model_version_id: string;
  readonly prompt_version_id: string;
  readonly rule_version_id: string;
  readonly base_rollout_id: string | null;
  readonly rollback_of_rollout_id: string | null;
  readonly evidence_reference: string;
  readonly status: AiRolloutStatus;
  readonly proposed_by: string;
  readonly proposed_at: Date;
  readonly decided_by: string | null;
  readonly decided_at: Date | null;
  readonly superseded_at: Date | null;
  readonly version: number;
  readonly created_at: Date;
}

const COLUMNS =
  'id, environment, purpose, kind, model_version_id, prompt_version_id, rule_version_id, base_rollout_id, ' +
  'rollback_of_rollout_id, evidence_reference, status, proposed_by, proposed_at, decided_by, ' +
  'decided_at, superseded_at, version, created_at';

const toRollout = (row: RolloutRow): AiRollout =>
  Object.freeze({
    id: row.id,
    environment: row.environment,
    purpose: row.purpose,
    kind: row.kind,
    modelVersionId: row.model_version_id,
    promptVersionId: row.prompt_version_id,
    ruleVersionId: row.rule_version_id,
    baseRolloutId: row.base_rollout_id,
    rollbackOfRolloutId: row.rollback_of_rollout_id,
    evidenceReference: row.evidence_reference,
    status: row.status,
    proposedBy: row.proposed_by,
    proposedAt: row.proposed_at,
    decidedBy: row.decided_by,
    decidedAt: row.decided_at,
    supersededAt: row.superseded_at,
    version: row.version,
    createdAt: row.created_at,
  });

const isEnvironment = (value: unknown): value is AiRolloutEnvironment =>
  typeof value === 'string' && (AI_ROLLOUT_ENVIRONMENTS as readonly string[]).includes(value);

const isPurpose = (value: unknown): value is AiPurpose =>
  typeof value === 'string' && (AI_PURPOSES as readonly string[]).includes(value);

/** The open-proposal index: a second proposal of one environment and purpose (a race) is a conflict. */
const ONE_PROPOSED = 'ai_rollouts_one_proposed_key';
/** The decisions a proposal can take (the table's `ai_rollouts_transition`). */
const DECISIONS = Object.freeze(['ACTIVE', 'DECLINED'] as const);

function constraintOf(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current instanceof Error; depth += 1) {
    const constraint: unknown = (current as { constraint?: unknown }).constraint;
    if (typeof constraint === 'string') return constraint;
    current = current.cause;
  }
  return undefined;
}

export function createAiRolloutRepository(): AiRolloutRepository {
  return Object.freeze<AiRolloutRepository>({
    async propose(tx: Transaction, input: NewAiRollout) {
      const operation = 'proposeAiRollout';
      assertTransaction(tx, operation);
      assertThat(isUuid(input.id), operation, 'id', 'a lowercase uuid');
      assertThat(isEnvironment(input.environment), operation, 'environment', 'an environment');
      assertThat(isPurpose(input.purpose), operation, 'purpose', 'a purpose');
      assertThat(
        (AI_ROLLOUT_KINDS as readonly string[]).includes(input.kind),
        operation,
        'kind',
        'a rollout kind',
      );
      for (const field of [
        'modelVersionId',
        'promptVersionId',
        'ruleVersionId',
        'proposedBy',
      ] as const) {
        assertThat(isUuid(input[field]), operation, field, 'a lowercase uuid');
      }
      for (const field of ['baseRolloutId', 'rollbackOfRolloutId'] as const) {
        const value = input[field];
        assertThat(value === null || isUuid(value), operation, field, 'a lowercase uuid or null');
      }
      assertThat(
        isEvidenceReference(input.evidenceReference),
        operation,
        'evidenceReference',
        'an opaque reference',
      );
      assertThat(isDate(input.proposedAt), operation, 'proposedAt', 'a Date');
      let rows: readonly RolloutRow[];
      try {
        rows = (
          await write<RolloutRow>(
            tx,
            `INSERT INTO diagnosis.ai_rollouts (id, environment, purpose, kind, model_version_id,
               prompt_version_id, rule_version_id, base_rollout_id, rollback_of_rollout_id,
               evidence_reference, proposed_by, proposed_at, created_at, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $12, $12)
             RETURNING ${COLUMNS}`,
            [
              input.id,
              input.environment,
              input.purpose,
              input.kind,
              input.modelVersionId,
              input.promptVersionId,
              input.ruleVersionId,
              input.baseRolloutId,
              input.rollbackOfRolloutId,
              input.evidenceReference,
              input.proposedBy,
              input.proposedAt,
            ],
          )
        ).rows;
      } catch (error) {
        if (isAppError(error) && constraintOf(error) === ONE_PROPOSED) {
          return Object.freeze({ refused: 'ALREADY_PROPOSED' as const });
        }
        throw error;
      }
      const row = rows[0];
      if (row === undefined) throw new Error(`${operation}: the proposal cannot be read`);
      return Object.freeze({ rollout: toRollout(row) });
    },

    async get(tx: Transaction, id: string, lock = false) {
      assertTransaction(tx, 'getAiRollout');
      assertThat(isUuid(id), 'getAiRollout', 'id', 'a lowercase uuid');
      const row = (
        await tx.query<RolloutRow>(
          `SELECT ${COLUMNS} FROM diagnosis.ai_rollouts WHERE id = $1${lock ? ' FOR UPDATE' : ''}`,
          [id],
        )
      ).rows[0];
      return row === undefined ? undefined : toRollout(row);
    },

    async getActive(
      tx: Transaction,
      environment: AiRolloutEnvironment,
      purpose: AiPurpose,
      lock = false,
    ) {
      const operation = 'getActiveAiRollout';
      assertTransaction(tx, operation);
      assertThat(isEnvironment(environment), operation, 'environment', 'an environment');
      assertThat(isPurpose(purpose), operation, 'purpose', 'a purpose');
      const row = (
        await tx.query<RolloutRow>(
          `SELECT ${COLUMNS} FROM diagnosis.ai_rollouts
           WHERE environment = $1 AND purpose = $2 AND status = 'ACTIVE'${lock ? ' FOR UPDATE' : ''}`,
          [environment, purpose],
        )
      ).rows[0];
      return row === undefined ? undefined : toRollout(row);
    },

    async decide(tx: Transaction, input) {
      const operation = 'decideAiRollout';
      assertTransaction(tx, operation);
      assertThat(isUuid(input.id), operation, 'id', 'a lowercase uuid');
      assertThat(isPositiveInt(input.expectedVersion), operation, 'expectedVersion', 'a version');
      assertThat(
        (DECISIONS as readonly unknown[]).includes(input.status),
        operation,
        'status',
        'ACTIVE or DECLINED',
      );
      assertThat(isUuid(input.decidedBy), operation, 'decidedBy', 'a lowercase uuid');
      assertThat(isDate(input.decidedAt), operation, 'decidedAt', 'a Date');
      const row = (
        await write<RolloutRow>(
          tx,
          `UPDATE diagnosis.ai_rollouts
           SET status = $3, decided_by = $4, decided_at = $5, version = version + 1, updated_at = $5
           WHERE id = $1 AND version = $2 AND status = 'PROPOSED'
           RETURNING ${COLUMNS}`,
          [input.id, input.expectedVersion, input.status, input.decidedBy, input.decidedAt],
        )
      ).rows[0];
      return row === undefined ? undefined : toRollout(row);
    },

    async supersede(tx: Transaction, input) {
      const operation = 'supersedeAiRollout';
      assertTransaction(tx, operation);
      assertThat(isUuid(input.id), operation, 'id', 'a lowercase uuid');
      assertThat(isPositiveInt(input.expectedVersion), operation, 'expectedVersion', 'a version');
      assertThat(isDate(input.at), operation, 'at', 'a Date');
      const row = (
        await write<RolloutRow>(
          tx,
          `UPDATE diagnosis.ai_rollouts
           SET status = 'SUPERSEDED', superseded_at = $3, version = version + 1, updated_at = $3
           WHERE id = $1 AND version = $2 AND status = 'ACTIVE'
           RETURNING ${COLUMNS}`,
          [input.id, input.expectedVersion, input.at],
        )
      ).rows[0];
      return row === undefined ? undefined : toRollout(row);
    },

    async list(tx: Transaction, input) {
      const operation = 'listAiRollouts';
      assertTransaction(tx, operation);
      assertThat(isEnvironment(input.environment), operation, 'environment', 'an environment');
      assertThat(isPurpose(input.purpose), operation, 'purpose', 'a purpose');
      const limit = assertLimit(input.limit, operation);
      assertThat(
        input.after === undefined || isUuid(input.after),
        operation,
        'after',
        'a lowercase uuid',
      );
      const rows = (
        await tx.query<RolloutRow>(
          input.after === undefined
            ? `SELECT ${COLUMNS} FROM diagnosis.ai_rollouts WHERE environment = $1 AND purpose = $2
               ORDER BY created_at DESC, id DESC LIMIT $3`
            : `SELECT ${COLUMNS} FROM diagnosis.ai_rollouts r
               WHERE r.environment = $1 AND r.purpose = $2
                 AND (r.created_at, r.id) < (SELECT a.created_at, a.id FROM diagnosis.ai_rollouts a
                                             WHERE a.id = $4 AND a.environment = $1
                                               AND a.purpose = $2)
               ORDER BY r.created_at DESC, r.id DESC LIMIT $3`,
          input.after === undefined
            ? [input.environment, input.purpose, limit]
            : [input.environment, input.purpose, limit, input.after],
        )
      ).rows;
      return Object.freeze(rows.map(toRollout));
    },
  });
}

export const aiRolloutRepository: AiRolloutRepository = createAiRolloutRepository();
