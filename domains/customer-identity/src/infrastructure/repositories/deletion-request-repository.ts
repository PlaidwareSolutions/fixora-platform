import type { QueryRow, Transaction } from '@fixora/platform-database';

import { assertTransaction, assertUuid, onlyRow, write } from './sql.js';

/**
 * The deletion-request repository (FIX-ID-006 Part A, plan D2 and D8) over
 * `identity.deletion_requests`. It names only that table and `identity.users`, binds every value and
 * logs nothing. The database guard (`deletion_requests_guard`) is the backstop of the state moves;
 * the callers decide the moves, this file only writes them. One open request per user is a unique
 * index, so a concurrent duplicate collapses onto the earlier row (`ON CONFLICT DO NOTHING` then a
 * read).
 */

export const DELETION_REQUEST_STATES = Object.freeze([
  'REQUESTED',
  'CANCELLED',
  'DUE',
  'HELD',
  'COMPLETED',
] as const);

export type DeletionRequestState = (typeof DELETION_REQUEST_STATES)[number];

export type DeletionRequestOrigin = 'REQUEST' | 'CLOSURE';

export interface DeletionRequest {
  readonly id: string;
  readonly origin: DeletionRequestOrigin;
  readonly userId: string;
  readonly state: DeletionRequestState;
  readonly requestedAt: Date;
  readonly cancelledAt: Date | null;
  readonly dueAt: Date | null;
  readonly completedAt: Date | null;
  readonly version: number;
}

interface RequestRow extends QueryRow {
  readonly id: string;
  readonly user_id: string;
  readonly origin: DeletionRequestOrigin;
  readonly state: DeletionRequestState;
  readonly requested_at: Date;
  readonly cancelled_at: Date | null;
  readonly due_at: Date | null;
  readonly completed_at: Date | null;
  readonly version: number;
}

const COLUMNS =
  'id, user_id, origin, state, requested_at, cancelled_at, due_at, completed_at, version';

export const INSERT_REQUEST_SQL = `INSERT INTO identity.deletion_requests (user_id, requested_at, origin) VALUES ($1, $2, $3) ON CONFLICT (user_id) WHERE state IN ('REQUESTED', 'DUE', 'HELD') DO NOTHING RETURNING ${COLUMNS}`;
export const SELECT_OPEN_SQL = `SELECT ${COLUMNS} FROM identity.deletion_requests WHERE user_id = $1 AND state IN ('REQUESTED', 'DUE', 'HELD')`;
export const SELECT_OPEN_FOR_UPDATE_SQL = `${SELECT_OPEN_SQL} FOR UPDATE`;
export const SELECT_LATEST_SQL = `SELECT ${COLUMNS} FROM identity.deletion_requests WHERE user_id = $1 ORDER BY requested_at DESC, id DESC LIMIT 1`;
export const CANCEL_SQL = `UPDATE identity.deletion_requests SET state = 'CANCELLED', cancelled_at = $2, version = version + 1, updated_at = now() WHERE id = $1 AND state = 'REQUESTED' RETURNING ${COLUMNS}`;
export const MARK_DUE_SQL = `UPDATE identity.deletion_requests SET state = 'DUE', due_at = $2, version = version + 1, updated_at = now() WHERE id = $1 AND state = 'REQUESTED' RETURNING ${COLUMNS}`;
/** The workflow's selection (plan D7): an open REQUESTED request of a CLOSED, not-erased user, both old enough. */
export const SELECT_DUE_SQL =
  "SELECT r.id, r.user_id FROM identity.deletion_requests r JOIN identity.users u ON u.id = r.user_id WHERE r.state = 'REQUESTED' AND r.requested_at <= $1 AND u.status = 'CLOSED' AND u.erased_at IS NULL AND u.status_changed_at <= $1 ORDER BY r.requested_at, r.id LIMIT $2";
export const HOLD_SQL = `UPDATE identity.deletion_requests SET state = 'HELD', version = version + 1, updated_at = now() WHERE id = $1 AND state = 'DUE' RETURNING ${COLUMNS}`;
export const RELEASE_SQL = `UPDATE identity.deletion_requests SET state = 'DUE', version = version + 1, updated_at = now() WHERE id = $1 AND state = 'HELD' RETURNING ${COLUMNS}`;
export const COMPLETE_SQL = `UPDATE identity.deletion_requests SET state = 'COMPLETED', completed_at = $2, version = version + 1, updated_at = now() WHERE id = $1 AND state IN ('DUE', 'HELD') RETURNING ${COLUMNS}`;
export const LOCK_USER_SQL =
  'SELECT erased_at IS NOT NULL AS erased FROM identity.users WHERE id = $1 FOR SHARE';

function toRequest(row: RequestRow): DeletionRequest {
  return Object.freeze({
    id: row.id,
    origin: row.origin,
    userId: row.user_id,
    state: row.state,
    requestedAt: row.requested_at,
    cancelledAt: row.cancelled_at,
    dueAt: row.due_at,
    completedAt: row.completed_at,
    version: row.version,
  });
}

function assertDate(value: unknown, operation: string, field: string): asserts value is Date {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
    throw new TypeError(`${operation}: ${field} must be a valid Date`);
  }
}

export interface RecordedRequest {
  readonly request: DeletionRequest;
  /** False when an open request already existed and is returned unchanged. */
  readonly created: boolean;
}

export const deletionRequestRepository = Object.freeze({
  /**
   * Records the user's request, or returns the open one (duplicate: plan D8). The caller has locked
   * the user row `FOR SHARE` so a racing erasure is refused first.
   */
  async record(
    tx: Transaction,
    input: {
      readonly userId: string;
      readonly requestedAt: Date;
      readonly origin?: DeletionRequestOrigin;
    },
  ): Promise<RecordedRequest> {
    const operation = 'recordDeletionRequest';
    assertTransaction(tx, operation);
    assertUuid(input.userId, operation, 'userId');
    assertDate(input.requestedAt, operation, 'requestedAt');
    const inserted = await write<RequestRow>(tx, INSERT_REQUEST_SQL, [
      input.userId,
      input.requestedAt.toISOString(),
      input.origin ?? 'REQUEST',
    ]);
    const row = inserted.rows[0];
    if (row !== undefined) return Object.freeze({ request: toRequest(row), created: true });
    const open = await tx.query<RequestRow>(SELECT_OPEN_SQL, [input.userId]);
    return Object.freeze({
      request: toRequest(onlyRow(open, operation)),
      created: false,
    });
  },

  async findOpen(
    tx: Transaction,
    userId: string,
    forUpdate = false,
  ): Promise<DeletionRequest | undefined> {
    const operation = 'findOpenDeletionRequest';
    assertTransaction(tx, operation);
    assertUuid(userId, operation, 'userId');
    const result = await tx.query<RequestRow>(
      forUpdate ? SELECT_OPEN_FOR_UPDATE_SQL : SELECT_OPEN_SQL,
      [userId],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : toRequest(row);
  },

  /** The user's most recent request of any state, for the status read. */
  async findLatest(tx: Transaction, userId: string): Promise<DeletionRequest | undefined> {
    const operation = 'findLatestDeletionRequest';
    assertTransaction(tx, operation);
    assertUuid(userId, operation, 'userId');
    const result = await tx.query<RequestRow>(SELECT_LATEST_SQL, [userId]);
    const row = result.rows[0];
    return row === undefined ? undefined : toRequest(row);
  },

  /** `REQUESTED -> CANCELLED`; `undefined` when the request is no longer `REQUESTED`. */
  async cancel(
    tx: Transaction,
    input: { readonly id: string; readonly cancelledAt: Date },
  ): Promise<DeletionRequest | undefined> {
    const operation = 'cancelDeletionRequest';
    assertTransaction(tx, operation);
    assertUuid(input.id, operation, 'id');
    assertDate(input.cancelledAt, operation, 'cancelledAt');
    const result = await write<RequestRow>(tx, CANCEL_SQL, [
      input.id,
      input.cancelledAt.toISOString(),
    ]);
    const row = result.rows[0];
    return row === undefined ? undefined : toRequest(row);
  },

  /** `REQUESTED -> DUE`, by the workflow; `undefined` when the request is no longer `REQUESTED`. */
  async markDue(
    tx: Transaction,
    input: { readonly id: string; readonly dueAt: Date },
  ): Promise<DeletionRequest | undefined> {
    const operation = 'markDeletionRequestDue';
    assertTransaction(tx, operation);
    assertUuid(input.id, operation, 'id');
    assertDate(input.dueAt, operation, 'dueAt');
    const result = await write<RequestRow>(tx, MARK_DUE_SQL, [input.id, input.dueAt.toISOString()]);
    const row = result.rows[0];
    return row === undefined ? undefined : toRequest(row);
  },

  /** `DUE -> HELD`: Trust & Risk vetoed the erasure (Part B). `undefined` when not `DUE`. */
  async hold(tx: Transaction, id: string): Promise<DeletionRequest | undefined> {
    assertTransaction(tx, 'holdDeletionRequest');
    assertUuid(id, 'holdDeletionRequest', 'id');
    const row = (await write<RequestRow>(tx, HOLD_SQL, [id])).rows[0];
    return row === undefined ? undefined : toRequest(row);
  },

  /** `HELD -> DUE`: the hold was released and the intent re-opened (Part B). */
  async release(tx: Transaction, id: string): Promise<DeletionRequest | undefined> {
    assertTransaction(tx, 'releaseDeletionRequest');
    assertUuid(id, 'releaseDeletionRequest', 'id');
    const row = (await write<RequestRow>(tx, RELEASE_SQL, [id])).rows[0];
    return row === undefined ? undefined : toRequest(row);
  },

  /** `DUE | HELD -> COMPLETED`: the erasure happened (Part B). */
  async complete(
    tx: Transaction,
    input: { readonly id: string; readonly completedAt: Date },
  ): Promise<DeletionRequest | undefined> {
    assertTransaction(tx, 'completeDeletionRequest');
    assertUuid(input.id, 'completeDeletionRequest', 'id');
    assertDate(input.completedAt, 'completeDeletionRequest', 'completedAt');
    const row = (
      await write<RequestRow>(tx, COMPLETE_SQL, [input.id, input.completedAt.toISOString()])
    ).rows[0];
    return row === undefined ? undefined : toRequest(row);
  },

  /** Every request of the user, oldest first (the export's identity section). */
  async listForUser(tx: Transaction, userId: string): Promise<readonly DeletionRequest[]> {
    const operation = 'listDeletionRequestsForUser';
    assertTransaction(tx, operation);
    assertUuid(userId, operation, 'userId');
    const result = await tx.query<RequestRow>(
      `SELECT ${COLUMNS} FROM identity.deletion_requests WHERE user_id = $1 ORDER BY requested_at, id`,
      [userId],
    );
    return Object.freeze(result.rows.map(toRequest));
  },

  /** The requests due for the workflow: see `SELECT_DUE_SQL`. */
  async listDue(
    tx: Transaction,
    before: Date,
    limit: number,
  ): Promise<readonly { readonly requestId: string; readonly userId: string }[]> {
    const operation = 'listDueDeletionRequests';
    assertTransaction(tx, operation);
    assertDate(before, operation, 'before');
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) {
      throw new TypeError(`${operation}: limit must be an integer from 1 to 1000`);
    }
    const result = await tx.query<{ id: string; user_id: string }>(SELECT_DUE_SQL, [
      before.toISOString(),
      limit,
    ]);
    return Object.freeze(
      result.rows.map((row) => Object.freeze({ requestId: row.id, userId: row.user_id })),
    );
  },

  /** The user's lock for a request: `FOR SHARE` conflicts with the erasure's `FOR UPDATE`. */
  async lockUser(tx: Transaction, userId: string): Promise<'ok' | 'erased' | 'not-found'> {
    const operation = 'lockUserForDeletionRequest';
    assertTransaction(tx, operation);
    assertUuid(userId, operation, 'userId');
    const row = (await tx.query<{ erased: boolean }>(LOCK_USER_SQL, [userId])).rows[0];
    if (row === undefined) return 'not-found';
    return row.erased ? 'erased' : 'ok';
  },
});

export type DeletionRequestRepository = typeof deletionRequestRepository;
