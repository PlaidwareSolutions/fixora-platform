import { randomUUID } from 'node:crypto';

import type { QueryRow, Transaction } from '@fixora/platform-database';

import type { ManualAction, ManualActionRepository } from '../../domain/aggregates/model.js';
import { OPERATIONS_MANUAL_ACTION_NOT_FOUND } from '../../domain/errors/operations-errors.js';
import {
  assertThat,
  isCode,
  isDate,
  isRecord,
  isUuid,
  isVersionNumber,
} from '../../domain/value-objects/checks.js';
import {
  type ManualActionState,
  isManualActionState,
} from '../../domain/value-objects/vocabulary.js';
import { assertTransaction, saveVersioned, writeOne } from './sql.js';

/**
 * The ManualAction repository (FIX-OPS-001 decisions D-1, D-8, D-16; invariants 2 and 3; OD-W8-04,
 * OD-W8-17). A proposal records what is proposed, on which record of which owning domain, why (a
 * code) and by whom. Every later step (authorization, execution with its operation id, the result)
 * is a column written once: the schema refuses any update that changes or clears a step already
 * written, and refuses a state whose steps are missing (an execution needs an authorization). The
 * save is a compare-and-set and writes the state and steps the command decided; which moves are
 * legal, and whether the authorizer must differ from the proposer, are FIX-OPS-003's.
 */

const COLUMNS = `id, ops_case_id, action_kind, target_type, target_id, reason_code, recorded_input,
  proposed_by_user_id, proposed_at, state, state_changed_at, authorized_by_user_id, authorized_at,
  execution_operation_id, execution_started_at, outcome_code, finished_at, version, created_at,
  updated_at`;

interface ActionRow extends QueryRow {
  readonly id: string;
  readonly ops_case_id: string | null;
  readonly action_kind: string;
  readonly target_type: string;
  readonly target_id: string;
  readonly reason_code: string;
  readonly recorded_input: Readonly<Record<string, string | number>>;
  readonly proposed_by_user_id: string;
  readonly proposed_at: Date;
  readonly state: ManualActionState;
  readonly state_changed_at: Date;
  readonly authorized_by_user_id: string | null;
  readonly authorized_at: Date | null;
  readonly execution_operation_id: string | null;
  readonly execution_started_at: Date | null;
  readonly outcome_code: string | null;
  readonly finished_at: Date | null;
  readonly version: number;
  readonly created_at: Date;
  readonly updated_at: Date;
}

const toAction = (row: ActionRow): ManualAction =>
  Object.freeze({
    id: row.id,
    opsCaseId: row.ops_case_id,
    actionKind: row.action_kind,
    targetType: row.target_type,
    targetId: row.target_id,
    reasonCode: row.reason_code,
    recordedInput: Object.freeze({ ...row.recorded_input }),
    proposedByUserId: row.proposed_by_user_id,
    proposedAt: row.proposed_at,
    state: row.state,
    stateChangedAt: row.state_changed_at,
    authorizedByUserId: row.authorized_by_user_id,
    authorizedAt: row.authorized_at,
    executionOperationId: row.execution_operation_id,
    executionStartedAt: row.execution_started_at,
    outcomeCode: row.outcome_code,
    finishedAt: row.finished_at,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });

const SELECT_SQL = `SELECT ${COLUMNS} FROM operations.manual_actions WHERE id = $1`;
const SAVE_SQL = `UPDATE operations.manual_actions SET
  state_changed_at = CASE WHEN state IS DISTINCT FROM $2 THEN now() ELSE state_changed_at END,
  state = $2, authorized_by_user_id = $3, authorized_at = $4, execution_operation_id = $5,
  execution_started_at = $6, outcome_code = $7, finished_at = $8, updated_at = now(),
  version = version + 1
  WHERE id = $1 AND version = $9 RETURNING version`;
const SELECT_VERSION_SQL = 'SELECT version FROM operations.manual_actions WHERE id = $1';

const uuidOrNull = (value: unknown): boolean => value === null || isUuid(value);
const dateOrNull = (value: unknown): boolean => value === null || isDate(value);
const codeOrNull = (value: unknown): boolean => value === null || isCode(value);

export function createManualActionRepository(): ManualActionRepository {
  return Object.freeze<ManualActionRepository>({
    async proposeAction(tx: Transaction, input) {
      const operation = 'proposeAction';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      const opsCaseId = input.opsCaseId ?? null;
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(uuidOrNull(opsCaseId), operation, 'opsCaseId', 'a lowercase uuid or null');
      assertThat(isCode(input.actionKind), operation, 'actionKind', 'an upper-case code');
      assertThat(isCode(input.targetType), operation, 'targetType', 'an upper-case code');
      assertThat(isUuid(input.targetId), operation, 'targetId', 'a lowercase uuid');
      assertThat(isCode(input.reasonCode), operation, 'reasonCode', 'an upper-case code');
      const recordedInput = input.recordedInput ?? {};
      assertThat(isRecord(recordedInput), operation, 'recordedInput', 'an object');
      assertThat(isUuid(input.proposedByUserId), operation, 'proposedByUserId', 'a lowercase uuid');
      assertThat(isDate(input.proposedAt), operation, 'proposedAt', 'a valid Date');
      const row = await writeOne<ActionRow>(
        tx,
        operation,
        `INSERT INTO operations.manual_actions (id, ops_case_id, action_kind, target_type,
           target_id, reason_code, proposed_by_user_id, proposed_at, recorded_input)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb) RETURNING ${COLUMNS}`,
        [
          id,
          opsCaseId,
          input.actionKind,
          input.targetType,
          input.targetId,
          input.reasonCode,
          input.proposedByUserId,
          input.proposedAt,
          JSON.stringify(recordedInput),
        ],
      );
      return toAction(row);
    },

    async loadAction(tx: Transaction, id) {
      assertTransaction(tx, 'loadAction');
      assertThat(isUuid(id), 'loadAction', 'id', 'a lowercase uuid');
      const row = (await tx.query<ActionRow>(SELECT_SQL, [id])).rows[0];
      return row === undefined ? undefined : toAction(row);
    },

    async findActionByExecutionOperation(tx: Transaction, executionOperationId) {
      const operation = 'findActionByExecutionOperation';
      assertTransaction(tx, operation);
      assertThat(
        isUuid(executionOperationId),
        operation,
        'executionOperationId',
        'a lowercase uuid',
      );
      const row = (
        await tx.query<ActionRow>(
          `SELECT ${COLUMNS} FROM operations.manual_actions WHERE execution_operation_id = $1`,
          [executionOperationId],
        )
      ).rows[0];
      return row === undefined ? undefined : toAction(row);
    },

    async listActionsForCase(tx: Transaction, caseId) {
      assertTransaction(tx, 'listActionsForCase');
      assertThat(isUuid(caseId), 'listActionsForCase', 'caseId', 'a lowercase uuid');
      const { rows } = await tx.query<ActionRow>(
        `SELECT ${COLUMNS} FROM operations.manual_actions
         WHERE ops_case_id = $1 ORDER BY proposed_at, id`,
        [caseId],
      );
      return Object.freeze(rows.map(toAction));
    },

    async listActionsForTarget(tx: Transaction, targetType, targetId) {
      const operation = 'listActionsForTarget';
      assertTransaction(tx, operation);
      assertThat(isCode(targetType), operation, 'targetType', 'an upper-case code');
      assertThat(isUuid(targetId), operation, 'targetId', 'a lowercase uuid');
      const { rows } = await tx.query<ActionRow>(
        `SELECT ${COLUMNS} FROM operations.manual_actions
         WHERE target_type = $1 AND target_id = $2 ORDER BY proposed_at, id`,
        [targetType, targetId],
      );
      return Object.freeze(rows.map(toAction));
    },

    async saveAction(tx: Transaction, change) {
      const operation = 'saveAction';
      assertTransaction(tx, operation);
      assertThat(isRecord(change), operation, 'change', 'an object');
      assertThat(isUuid(change.id), operation, 'id', 'a lowercase uuid');
      assertThat(isManualActionState(change.state), operation, 'state', 'a manual-action state');
      assertThat(
        uuidOrNull(change.authorizedByUserId),
        operation,
        'authorizedByUserId',
        'a lowercase uuid or null',
      );
      assertThat(
        dateOrNull(change.authorizedAt),
        operation,
        'authorizedAt',
        'a valid Date or null',
      );
      assertThat(
        uuidOrNull(change.executionOperationId),
        operation,
        'executionOperationId',
        'a lowercase uuid or null',
      );
      assertThat(
        dateOrNull(change.executionStartedAt),
        operation,
        'executionStartedAt',
        'a valid Date or null',
      );
      assertThat(
        codeOrNull(change.outcomeCode),
        operation,
        'outcomeCode',
        'an upper-case code or null',
      );
      assertThat(dateOrNull(change.finishedAt), operation, 'finishedAt', 'a valid Date or null');
      assertThat(isVersionNumber(change.version), operation, 'version', 'a positive integer');
      await saveVersioned(tx, {
        id: change.id,
        updateSql: SAVE_SQL,
        updateParams: [
          change.id,
          change.state,
          change.authorizedByUserId,
          change.authorizedAt,
          change.executionOperationId,
          change.executionStartedAt,
          change.outcomeCode,
          change.finishedAt,
          change.version,
        ],
        currentVersionSql: SELECT_VERSION_SQL,
        notFound: OPERATIONS_MANUAL_ACTION_NOT_FOUND,
      });
      const row = (await tx.query<ActionRow>(SELECT_SQL, [change.id])).rows[0];
      if (row === undefined) throw new Error(`${operation}: the saved row cannot be read`);
      return toAction(row);
    },
  });
}

export const manualActionRepository: ManualActionRepository = createManualActionRepository();
