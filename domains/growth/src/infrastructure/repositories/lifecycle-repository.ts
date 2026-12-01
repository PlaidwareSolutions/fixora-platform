import { randomUUID } from 'node:crypto';

import type { QueryRow, Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import type { LifecycleRepository, LifecycleState } from '../../domain/aggregates/model.js';
import {
  GROWTH_LIFECYCLE_STATE_NOT_FOUND,
  GROWTH_WRITE_CONFLICT,
} from '../../domain/errors/growth-errors.js';
import { assertThat, isRecord, isUuid } from '../../domain/value-objects/checks.js';
import {
  type LifecycleStateName,
  isLifecycleStateName,
} from '../../domain/value-objects/vocabulary.js';
import { assertTransaction, write } from './sql.js';

/**
 * The LifecycleState repository (FIX-GROW-001 decisions D-1, D-13; OD-W9-26 A). One row per person
 * (a Customer & Identity user by reference) holding one of the states derivable from registered
 * events, never a score. Created idempotently; a move is saved only while the person is in the
 * state the caller read. Which moves are legal and when they are recomputed is FIX-GROW-003 and
 * FIX-GROW-004's.
 */

const COLUMNS = 'id, user_id, state, state_changed_at, created_at, updated_at';

interface LifecycleRow extends QueryRow {
  readonly id: string;
  readonly user_id: string;
  readonly state: LifecycleStateName;
  readonly state_changed_at: Date;
  readonly created_at: Date;
  readonly updated_at: Date;
}

const toLifecycleState = (row: LifecycleRow): LifecycleState =>
  Object.freeze({
    id: row.id,
    userId: row.user_id,
    state: row.state,
    stateChangedAt: row.state_changed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });

const SELECT_SQL = `SELECT ${COLUMNS} FROM growth.lifecycle_states WHERE user_id = $1`;

export function createLifecycleRepository(): LifecycleRepository {
  return Object.freeze<LifecycleRepository>({
    async createLifecycleState(tx: Transaction, input) {
      const operation = 'createLifecycleState';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isUuid(input.userId), operation, 'userId', 'a lowercase uuid');
      assertThat(isLifecycleStateName(input.state), operation, 'state', 'a lifecycle state');
      const inserted = (
        await write<LifecycleRow>(
          tx,
          `INSERT INTO growth.lifecycle_states (id, user_id, state) VALUES ($1, $2, $3)
           ON CONFLICT ON CONSTRAINT lifecycle_states_user_key DO NOTHING
           RETURNING ${COLUMNS}`,
          [id, input.userId, input.state],
        )
      ).rows[0];
      if (inserted !== undefined)
        return Object.freeze({ lifecycleState: toLifecycleState(inserted), created: true });
      const existing = (await tx.query<LifecycleRow>(SELECT_SQL, [input.userId])).rows[0];
      if (existing === undefined) throw new Error(`${operation}: the existing row cannot be read`);
      return Object.freeze({ lifecycleState: toLifecycleState(existing), created: false });
    },

    async loadLifecycleState(tx: Transaction, userId) {
      assertTransaction(tx, 'loadLifecycleState');
      assertThat(isUuid(userId), 'loadLifecycleState', 'userId', 'a lowercase uuid');
      const row = (await tx.query<LifecycleRow>(SELECT_SQL, [userId])).rows[0];
      return row === undefined ? undefined : toLifecycleState(row);
    },

    async saveLifecycleState(tx: Transaction, change) {
      const operation = 'saveLifecycleState';
      assertTransaction(tx, operation);
      assertThat(isRecord(change), operation, 'change', 'an object');
      assertThat(isUuid(change.userId), operation, 'userId', 'a lowercase uuid');
      assertThat(
        isLifecycleStateName(change.expectedState),
        operation,
        'expectedState',
        'a lifecycle state',
      );
      assertThat(isLifecycleStateName(change.state), operation, 'state', 'a lifecycle state');
      assertThat(
        change.state !== change.expectedState,
        operation,
        'state',
        'a state other than expectedState',
      );
      const row = (
        await write<LifecycleRow>(
          tx,
          `UPDATE growth.lifecycle_states SET
             state_changed_at = now(), state = $3, updated_at = now()
           WHERE user_id = $1 AND state = $2 RETURNING ${COLUMNS}`,
          [change.userId, change.expectedState, change.state],
        )
      ).rows[0];
      if (row !== undefined) return toLifecycleState(row);
      const exists = await tx.query(SELECT_SQL, [change.userId]);
      throw new AppError(
        exists.rows.length === 0 ? GROWTH_LIFECYCLE_STATE_NOT_FOUND : GROWTH_WRITE_CONFLICT,
      );
    },
  });
}

export const lifecycleRepository: LifecycleRepository = createLifecycleRepository();
