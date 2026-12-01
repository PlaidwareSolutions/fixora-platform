import type { QueryRow, Transaction } from '@fixora/platform-database';

import type { SyncCheckpoint, SyncCheckpointRepository } from '../../domain/aggregates/model.js';
import {
  assertThat,
  isDate,
  isExternalToken,
  isLabel,
  isRecord,
  isUuid,
} from '../../domain/value-objects/checks.js';
import { assertTransaction, write } from './sql.js';

/**
 * The SyncCheckpoint repository (FIX-ECO-001 decisions D-1, D-13). One checkpoint per integration
 * feed: an opaque partner position (null at the start) and the sync time. A record inserts the
 * checkpoint or moves it only when the sync is strictly later; an equal or older one writes nothing
 * and is reported `applied: false`. The jobs that use it are FIX-ECO-004's.
 */

const COLUMNS = 'id, integration_id, sync_key, cursor_position, synced_at, created_at, updated_at';

interface CheckpointRow extends QueryRow {
  readonly id: string;
  readonly integration_id: string;
  readonly sync_key: string;
  readonly cursor_position: string | null;
  readonly synced_at: Date;
  readonly created_at: Date;
  readonly updated_at: Date;
}

const toCheckpoint = (row: CheckpointRow): SyncCheckpoint =>
  Object.freeze({
    id: row.id,
    integrationId: row.integration_id,
    syncKey: row.sync_key,
    cursorPosition: row.cursor_position,
    syncedAt: row.synced_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });

const FIND_SQL = `SELECT ${COLUMNS} FROM ecosystem.sync_checkpoints
  WHERE integration_id = $1 AND sync_key = $2`;

export function createSyncCheckpointRepository(): SyncCheckpointRepository {
  return Object.freeze<SyncCheckpointRepository>({
    async recordCheckpoint(tx: Transaction, input) {
      const operation = 'recordCheckpoint';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isUuid(input.integrationId), operation, 'integrationId', 'a lowercase uuid');
      assertThat(isLabel(input.syncKey), operation, 'syncKey', 'a provider label');
      assertThat(
        input.cursorPosition === null || isExternalToken(input.cursorPosition),
        operation,
        'cursorPosition',
        'an external token or null',
      );
      assertThat(isDate(input.syncedAt), operation, 'syncedAt', 'a valid Date');
      const written = (
        await write<CheckpointRow>(
          tx,
          `INSERT INTO ecosystem.sync_checkpoints (integration_id, sync_key, cursor_position, synced_at)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT ON CONSTRAINT sync_checkpoints_feed_key DO UPDATE
             SET cursor_position = EXCLUDED.cursor_position, synced_at = EXCLUDED.synced_at,
                 updated_at = now()
             WHERE ecosystem.sync_checkpoints.synced_at < EXCLUDED.synced_at
           RETURNING ${COLUMNS}`,
          [input.integrationId, input.syncKey, input.cursorPosition, input.syncedAt],
        )
      ).rows[0];
      if (written !== undefined)
        return Object.freeze({ applied: true, value: toCheckpoint(written) });
      const stored = (await tx.query<CheckpointRow>(FIND_SQL, [input.integrationId, input.syncKey]))
        .rows[0];
      if (stored === undefined) throw new Error(`${operation}: the stored row cannot be read`);
      return Object.freeze({ applied: false, value: toCheckpoint(stored) });
    },

    async loadCheckpoint(tx: Transaction, integrationId, syncKey) {
      assertTransaction(tx, 'loadCheckpoint');
      assertThat(isUuid(integrationId), 'loadCheckpoint', 'integrationId', 'a lowercase uuid');
      assertThat(isLabel(syncKey), 'loadCheckpoint', 'syncKey', 'a provider label');
      const row = (await tx.query<CheckpointRow>(FIND_SQL, [integrationId, syncKey])).rows[0];
      return row === undefined ? undefined : toCheckpoint(row);
    },

    async listCheckpoints(tx: Transaction, integrationId) {
      assertTransaction(tx, 'listCheckpoints');
      assertThat(isUuid(integrationId), 'listCheckpoints', 'integrationId', 'a lowercase uuid');
      const { rows } = await tx.query<CheckpointRow>(
        `SELECT ${COLUMNS} FROM ecosystem.sync_checkpoints
         WHERE integration_id = $1 ORDER BY sync_key`,
        [integrationId],
      );
      return Object.freeze(rows.map(toCheckpoint));
    },
  });
}

export const syncCheckpointRepository: SyncCheckpointRepository = createSyncCheckpointRepository();
