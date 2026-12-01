import {
  type QueryResult,
  type QueryRow,
  type Transaction,
  VERSION_CONFLICT,
  jsonParam,
} from '@fixora/platform-database';
import { AppError, isAppError } from '@fixora/platform-errors';

import { type FlagRule, readFlagRules } from '../state.js';
import { FEATURE_FLAG_ROLLOUT_ALREADY_PROPOSED } from './errors.js';

/**
 * The SQL of the flag store (FIX-PLAT-010 D-2, D-3, D-6) over `platform.feature_flags` and
 * `platform.feature_flag_rollouts`, private to this package: every statement takes the caller's
 * `Transaction`, binds every value and logs nothing. Writers of one flag serialise on a
 * transaction-level advisory lock of that flag (two-integer form, its own key space), so the checks
 * that precede a write (no open rollout, the current version) cannot race; the unique index, the
 * primary key and the guard triggers repeat them if anything else writes.
 */

export type RolloutKind = 'CHANGE' | 'ROLLBACK';
export type RolloutStatus = 'PROPOSED' | 'APPROVED' | 'DECLINED';

export interface FlagRollout {
  readonly id: string;
  readonly flag: string;
  readonly kind: RolloutKind;
  /** The flag version the proposer read: the expected version (0 when the flag had no state). */
  readonly baseVersion: number;
  readonly rules: readonly FlagRule[];
  readonly restoresVersion: number | null;
  readonly status: RolloutStatus;
  readonly proposedBy: string;
  readonly proposedAt: Date;
  readonly decidedBy: string | null;
  readonly decidedAt: Date | null;
  readonly appliedVersion: number | null;
  readonly version: number;
}

export interface StoredFlagState {
  readonly flag: string;
  readonly version: number;
  readonly rules: readonly FlagRule[];
  readonly rolloutId: string;
  readonly createdAt: Date;
}

interface RolloutRow extends QueryRow {
  readonly id: string;
  readonly flag: string;
  readonly kind: string;
  readonly base_version: number;
  readonly rules: unknown;
  readonly restores_version: number | null;
  readonly status: string;
  readonly proposed_by: string;
  readonly proposed_at: Date;
  readonly decided_by: string | null;
  readonly decided_at: Date | null;
  readonly applied_version: number | null;
  readonly version: number;
}

interface StateRow extends QueryRow {
  readonly flag: string;
  readonly version: number;
  readonly rules: unknown;
  readonly rollout_id: string;
  readonly created_at: Date;
}

const ROLLOUT_COLUMNS =
  'id, flag, kind, base_version, rules, restores_version, status, proposed_by, proposed_at, decided_by, decided_at, applied_version, version';
const STATE_COLUMNS = 'flag, version, rules, rollout_id, created_at';

export const LOCK_FLAG_SQL =
  "SELECT pg_advisory_xact_lock(hashtext('platform.feature_flags'), hashtext($1)) IS NULL AS locked";
export const CURRENT_STATE_SQL = `SELECT ${STATE_COLUMNS} FROM platform.feature_flags WHERE flag = $1 ORDER BY version DESC LIMIT 1`;
export const STATE_AT_SQL = `SELECT ${STATE_COLUMNS} FROM platform.feature_flags WHERE flag = $1 AND version = $2`;
export const CURRENT_STATES_SQL = `SELECT DISTINCT ON (flag) ${STATE_COLUMNS} FROM platform.feature_flags WHERE flag = ANY($1::text[]) ORDER BY flag, version DESC`;
export const OPEN_ROLLOUTS_SQL = `SELECT ${ROLLOUT_COLUMNS} FROM platform.feature_flag_rollouts WHERE flag = ANY($1::text[]) AND status = 'PROPOSED' ORDER BY flag`;
export const INSERT_ROLLOUT_SQL = `INSERT INTO platform.feature_flag_rollouts (flag, kind, base_version, rules, restores_version, proposed_by) VALUES ($1, $2, $3, $4::jsonb, $5, $6) RETURNING ${ROLLOUT_COLUMNS}`;
export const LOCK_ROLLOUT_SQL = `SELECT ${ROLLOUT_COLUMNS} FROM platform.feature_flag_rollouts WHERE id = $1 FOR UPDATE`;
export const DECIDE_ROLLOUT_SQL = `UPDATE platform.feature_flag_rollouts SET status = $2, decided_by = $3, decided_at = GREATEST(now(), proposed_at), applied_version = $4, version = version + 1, updated_at = now() WHERE id = $1 AND status = 'PROPOSED' RETURNING ${ROLLOUT_COLUMNS}`;
export const INSERT_STATE_SQL = `INSERT INTO platform.feature_flags (flag, version, rules, rollout_id) VALUES ($1, $2, $3::jsonb, $4) RETURNING ${STATE_COLUMNS}`;

/** A stored value outside the closed sets: the table was written around this package. */
function stateInvalid(what: string): never {
  throw new Error(`the flag store returned an invalid ${what}`);
}

function rulesOf(value: unknown): readonly FlagRule[] {
  return readFlagRules(value) ?? stateInvalid('rule list');
}

function toRollout(row: RolloutRow): FlagRollout {
  if (row.kind !== 'CHANGE' && row.kind !== 'ROLLBACK') stateInvalid('rollout kind');
  if (row.status !== 'PROPOSED' && row.status !== 'APPROVED' && row.status !== 'DECLINED') {
    stateInvalid('rollout status');
  }
  return Object.freeze({
    id: row.id,
    flag: row.flag,
    kind: row.kind,
    baseVersion: row.base_version,
    rules: rulesOf(row.rules),
    restoresVersion: row.restores_version,
    status: row.status,
    proposedBy: row.proposed_by,
    proposedAt: row.proposed_at,
    decidedBy: row.decided_by,
    decidedAt: row.decided_at,
    appliedVersion: row.applied_version,
    version: row.version,
  });
}

function toState(row: StateRow): StoredFlagState {
  return Object.freeze({
    flag: row.flag,
    version: row.version,
    rules: rulesOf(row.rules),
    rolloutId: row.rollout_id,
    createdAt: row.created_at,
  });
}

/** The constraint a failed statement names, through the `AppError` cause chain. */
export function violatedConstraint(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current instanceof Error; depth += 1) {
    const constraint: unknown = (current as { constraint?: unknown }).constraint;
    if (typeof constraint === 'string') return constraint;
    current = current.cause;
  }
  return undefined;
}

/**
 * A write the database refused for a rule this package also checks first: one open rollout per
 * flag (`ALREADY_PROPOSED`), and a version taken by another writer (`VERSION_CONFLICT`). Any other
 * failure is returned unchanged.
 */
export function translateWriteFailure(error: unknown): unknown {
  if (!isAppError(error)) return error;
  const constraint = violatedConstraint(error);
  if (constraint === 'feature_flag_rollouts_open_key') {
    return new AppError(FEATURE_FLAG_ROLLOUT_ALREADY_PROPOSED, { cause: error });
  }
  if (constraint === 'feature_flags_pkey' || constraint === 'feature_flags_version_sequence') {
    return new AppError(VERSION_CONFLICT, { cause: error });
  }
  return error;
}

async function write<Row extends QueryRow>(
  tx: Transaction,
  sql: string,
  params: Parameters<Transaction['query']>[1],
): Promise<QueryResult<Row>> {
  try {
    return await tx.query<Row>(sql, params);
  } catch (error) {
    throw translateWriteFailure(error);
  }
}

function onlyRow<Row extends QueryRow>(result: QueryResult<Row>, statement: string): Row {
  const row = result.rows[0];
  if (row === undefined || result.rows.length !== 1) {
    throw new Error(`${statement}: the statement did not return exactly one row`);
  }
  return row;
}

export interface NewRollout {
  readonly flag: string;
  readonly kind: RolloutKind;
  readonly baseVersion: number;
  readonly rules: readonly FlagRule[];
  readonly restoresVersion: number | null;
  readonly proposedBy: string;
}

export const flagStore = Object.freeze({
  /** Serialises the writers of one flag until the transaction ends. */
  async lockFlag(tx: Transaction, flag: string): Promise<void> {
    await tx.query(LOCK_FLAG_SQL, [flag]);
  },

  async currentState(tx: Transaction, flag: string): Promise<StoredFlagState | undefined> {
    const result = await tx.query<StateRow>(CURRENT_STATE_SQL, [flag]);
    const row = result.rows[0];
    return row === undefined ? undefined : toState(row);
  },

  async stateAt(
    tx: Transaction,
    flag: string,
    version: number,
  ): Promise<StoredFlagState | undefined> {
    const result = await tx.query<StateRow>(STATE_AT_SQL, [flag, version]);
    const row = result.rows[0];
    return row === undefined ? undefined : toState(row);
  },

  async currentStates(
    tx: Transaction,
    flags: readonly string[],
  ): Promise<ReadonlyMap<string, StoredFlagState>> {
    if (flags.length === 0) return new Map();
    const result = await tx.query<StateRow>(CURRENT_STATES_SQL, [[...flags]]);
    return new Map(result.rows.map((row) => [row.flag, toState(row)]));
  },

  async openRollouts(
    tx: Transaction,
    flags: readonly string[],
  ): Promise<ReadonlyMap<string, FlagRollout>> {
    if (flags.length === 0) return new Map();
    const result = await tx.query<RolloutRow>(OPEN_ROLLOUTS_SQL, [[...flags]]);
    return new Map(result.rows.map((row) => [row.flag, toRollout(row)]));
  },

  async insertRollout(tx: Transaction, input: NewRollout): Promise<FlagRollout> {
    const result = await write<RolloutRow>(tx, INSERT_ROLLOUT_SQL, [
      input.flag,
      input.kind,
      input.baseVersion,
      jsonParam(input.rules),
      input.restoresVersion,
      input.proposedBy,
    ]);
    return toRollout(onlyRow(result, 'InsertFlagRollout'));
  },

  async lockRollout(tx: Transaction, id: string): Promise<FlagRollout | undefined> {
    const result = await tx.query<RolloutRow>(LOCK_ROLLOUT_SQL, [id]);
    const row = result.rows[0];
    return row === undefined ? undefined : toRollout(row);
  },

  async decideRollout(
    tx: Transaction,
    input: {
      readonly id: string;
      readonly status: 'APPROVED' | 'DECLINED';
      readonly decidedBy: string;
      readonly appliedVersion: number | null;
    },
  ): Promise<FlagRollout> {
    const result = await write<RolloutRow>(tx, DECIDE_ROLLOUT_SQL, [
      input.id,
      input.status,
      input.decidedBy,
      input.appliedVersion,
    ]);
    return toRollout(onlyRow(result, 'DecideFlagRollout'));
  },

  async insertState(
    tx: Transaction,
    input: {
      readonly flag: string;
      readonly version: number;
      readonly rules: readonly FlagRule[];
      readonly rolloutId: string;
    },
  ): Promise<StoredFlagState> {
    const result = await write<StateRow>(tx, INSERT_STATE_SQL, [
      input.flag,
      input.version,
      jsonParam(input.rules),
      input.rolloutId,
    ]);
    return toState(onlyRow(result, 'InsertFlagState'));
  },
});
