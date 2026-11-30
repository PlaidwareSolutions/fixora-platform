import { randomUUID } from 'node:crypto';

import type { QueryRow, Transaction } from '@fixora/platform-database';

import type {
  RunbookReference,
  RunbookReferenceRepository,
} from '../../domain/aggregates/model.js';
import { OPERATIONS_RUNBOOK_REFERENCE_NOT_FOUND } from '../../domain/errors/operations-errors.js';
import {
  assertThat,
  isCode,
  isRecord,
  isRunbookPath,
  isUuid,
  isVersionNumber,
} from '../../domain/value-objects/checks.js';
import { assertTransaction, saveVersioned, writeOne } from './sql.js';

/**
 * The RunbookReference repository (FIX-OPS-001 decisions D-1, D-11, D-16). A reference names a
 * runbook in the repository (`docs/runbooks/<kebab-name>.md`, never a link) and optionally the queue
 * it serves. Its key is fixed; its document and queue move by compare-and-set.
 */

const COLUMNS = 'id, runbook_key, document_path, ops_queue_id, version, created_at, updated_at';

interface RunbookRow extends QueryRow {
  readonly id: string;
  readonly runbook_key: string;
  readonly document_path: string;
  readonly ops_queue_id: string | null;
  readonly version: number;
  readonly created_at: Date;
  readonly updated_at: Date;
}

const toRunbook = (row: RunbookRow): RunbookReference =>
  Object.freeze({
    id: row.id,
    runbookKey: row.runbook_key,
    documentPath: row.document_path,
    opsQueueId: row.ops_queue_id,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });

const SELECT_SQL = `SELECT ${COLUMNS} FROM operations.runbook_references WHERE id = $1`;
const SAVE_SQL = `UPDATE operations.runbook_references SET document_path = $2, ops_queue_id = $3,
  updated_at = now(), version = version + 1 WHERE id = $1 AND version = $4 RETURNING version`;
const SELECT_VERSION_SQL = 'SELECT version FROM operations.runbook_references WHERE id = $1';

export function createRunbookReferenceRepository(): RunbookReferenceRepository {
  return Object.freeze<RunbookReferenceRepository>({
    async createRunbookReference(tx: Transaction, input) {
      const operation = 'createRunbookReference';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      const opsQueueId = input.opsQueueId ?? null;
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isCode(input.runbookKey), operation, 'runbookKey', 'an upper-case code');
      assertThat(isRunbookPath(input.documentPath), operation, 'documentPath', 'a runbook path');
      assertThat(
        opsQueueId === null || isUuid(opsQueueId),
        operation,
        'opsQueueId',
        'a lowercase uuid or null',
      );
      const row = await writeOne<RunbookRow>(
        tx,
        operation,
        `INSERT INTO operations.runbook_references (id, runbook_key, document_path, ops_queue_id)
         VALUES ($1, $2, $3, $4) RETURNING ${COLUMNS}`,
        [id, input.runbookKey, input.documentPath, opsQueueId],
      );
      return toRunbook(row);
    },

    async loadRunbookReference(tx: Transaction, id) {
      assertTransaction(tx, 'loadRunbookReference');
      assertThat(isUuid(id), 'loadRunbookReference', 'id', 'a lowercase uuid');
      const row = (await tx.query<RunbookRow>(SELECT_SQL, [id])).rows[0];
      return row === undefined ? undefined : toRunbook(row);
    },

    async findRunbookReferenceByKey(tx: Transaction, runbookKey) {
      assertTransaction(tx, 'findRunbookReferenceByKey');
      assertThat(
        isCode(runbookKey),
        'findRunbookReferenceByKey',
        'runbookKey',
        'an upper-case code',
      );
      const row = (
        await tx.query<RunbookRow>(
          `SELECT ${COLUMNS} FROM operations.runbook_references WHERE runbook_key = $1`,
          [runbookKey],
        )
      ).rows[0];
      return row === undefined ? undefined : toRunbook(row);
    },

    async listRunbookReferencesForQueue(tx: Transaction, queueId) {
      assertTransaction(tx, 'listRunbookReferencesForQueue');
      assertThat(isUuid(queueId), 'listRunbookReferencesForQueue', 'queueId', 'a lowercase uuid');
      const { rows } = await tx.query<RunbookRow>(
        `SELECT ${COLUMNS} FROM operations.runbook_references
         WHERE ops_queue_id = $1 ORDER BY runbook_key`,
        [queueId],
      );
      return Object.freeze(rows.map(toRunbook));
    },

    async saveRunbookReference(tx: Transaction, change) {
      const operation = 'saveRunbookReference';
      assertTransaction(tx, operation);
      assertThat(isRecord(change), operation, 'change', 'an object');
      assertThat(isUuid(change.id), operation, 'id', 'a lowercase uuid');
      assertThat(isRunbookPath(change.documentPath), operation, 'documentPath', 'a runbook path');
      assertThat(
        change.opsQueueId === null || isUuid(change.opsQueueId),
        operation,
        'opsQueueId',
        'a lowercase uuid or null',
      );
      assertThat(isVersionNumber(change.version), operation, 'version', 'a positive integer');
      await saveVersioned(tx, {
        id: change.id,
        updateSql: SAVE_SQL,
        updateParams: [change.id, change.documentPath, change.opsQueueId, change.version],
        currentVersionSql: SELECT_VERSION_SQL,
        notFound: OPERATIONS_RUNBOOK_REFERENCE_NOT_FOUND,
      });
      const row = (await tx.query<RunbookRow>(SELECT_SQL, [change.id])).rows[0];
      if (row === undefined) throw new Error(`${operation}: the saved row cannot be read`);
      return toRunbook(row);
    },
  });
}

export const runbookReferenceRepository: RunbookReferenceRepository =
  createRunbookReferenceRepository();
