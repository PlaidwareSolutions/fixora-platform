import {
  type QueryRow,
  type Transaction,
  MAX_VERSION,
  versionedUpdate,
} from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { isRecord } from '@fixora/shared-types';

import {
  MAX_HOLD_REASON_LENGTH,
  type NewRetentionHold,
  type RetentionHoldAggregate,
  isRetentionHoldKind,
  isRetentionHoldState,
} from '../../domain/aggregates/retention-hold.js';
import type {
  RetentionHoldChanges,
  RetentionHoldRepository,
} from '../../domain/aggregates/retention-hold-repository.js';
import { RISK_WRITE_REJECTED } from '../../domain/errors/risk-errors.js';
import {
  type SubjectReference,
  isBoundedText,
  subjectReference,
} from '../../domain/value-objects/identifiers.js';
import {
  type RiskRepositoryOptions,
  actorColumns,
  assertDate,
  assertTransaction,
  assertUuid,
  onlyRow,
  storedActor,
  systemActorsOf,
  translateWriteFailure,
  write,
} from './sql.js';

/**
 * The Retention hold repository (FIX-RISK-001, decisions D9 and D11; FD-14 statement 5 and F-6)
 * over `risk.retention_holds`. See `RetentionHoldRepository`. `isHeld` and `listActiveBySubject`
 * read the partial index `retention_holds_active_subject_idx`. No statement here deletes or
 * expires a hold, and no error or log carries a reason. Every written actor is checked against the
 * system-actor registry the repository was built with (ADR-0012 R3 to R5). A placement with no
 * `placedAt` takes the database time at the millisecond, the precision the driver reads back, so a
 * release stamped with the stored placement satisfies `released_at >= placed_at`.
 */

interface HoldRow extends QueryRow {
  readonly id: string;
  readonly subject_type: string;
  readonly subject_id: string;
  readonly kind: string;
  readonly state: string;
  readonly reason: string;
  readonly placed_at: Date;
  readonly placed_by_actor_type: string;
  readonly placed_by_actor_id: string;
  readonly released_at: Date | null;
  readonly released_by_actor_type: string | null;
  readonly released_by_actor_id: string | null;
  readonly release_reason: string | null;
  readonly version: number;
  readonly created_at: Date;
  readonly updated_at: Date;
}

const HOLD_COLUMNS =
  'id, subject_type, subject_id, kind, state, reason, placed_at, placed_by_actor_type, placed_by_actor_id, released_at, released_by_actor_type, released_by_actor_id, release_reason, version, created_at, updated_at';

export const INSERT_HOLD_SQL = `INSERT INTO risk.retention_holds (id, subject_type, subject_id, kind, reason, placed_at, placed_by_actor_type, placed_by_actor_id) VALUES (COALESCE($1::uuid, gen_random_uuid()), $2, $3, $4, $5, COALESCE($6::timestamptz, date_trunc('milliseconds', now())), $7, $8) RETURNING ${HOLD_COLUMNS}`;
export const SELECT_HOLD_SQL = `SELECT ${HOLD_COLUMNS} FROM risk.retention_holds WHERE id = $1`;
export const SAVE_HOLD_SQL =
  'UPDATE risk.retention_holds SET state = $3, released_at = $4, released_by_actor_type = $5, released_by_actor_id = $6, release_reason = $7, updated_at = now(), version = version + 1 WHERE id = $1 AND version = $2 RETURNING version';
export const SELECT_HOLD_VERSION_SQL = 'SELECT version FROM risk.retention_holds WHERE id = $1';
export const IS_HELD_SQL =
  "SELECT EXISTS (SELECT 1 FROM risk.retention_holds WHERE subject_type = $1 AND subject_id = $2 AND state = 'ACTIVE') AS held";
export const SELECT_ACTIVE_HOLDS_SQL = `SELECT ${HOLD_COLUMNS} FROM risk.retention_holds WHERE subject_type = $1 AND subject_id = $2 AND state = 'ACTIVE' ORDER BY placed_at, id`;

function toHold(row: HoldRow): RetentionHoldAggregate {
  if (!isRetentionHoldKind(row.kind) || !isRetentionHoldState(row.state)) {
    throw new Error('a risk.retention_holds row holds a kind or state outside its set');
  }
  const release =
    row.released_at === null ||
    row.released_by_actor_type === null ||
    row.released_by_actor_id === null ||
    row.release_reason === null
      ? null
      : Object.freeze({
          releasedBy: storedActor(row.released_by_actor_type, row.released_by_actor_id),
          releasedAt: row.released_at,
          reason: row.release_reason,
        });
  return Object.freeze({
    id: row.id,
    subject: Object.freeze({ type: row.subject_type, id: row.subject_id }),
    kind: row.kind,
    state: row.state,
    reason: row.reason,
    placedBy: storedActor(row.placed_by_actor_type, row.placed_by_actor_id),
    placedAt: row.placed_at,
    release,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}

function holdReason(value: unknown, operation: string, field: string): string {
  if (!isBoundedText(value, MAX_HOLD_REASON_LENGTH)) {
    throw new TypeError(
      `${operation}: ${field} must be non-blank text of 1 to ${String(MAX_HOLD_REASON_LENGTH)} characters with no control character`,
    );
  }
  return value;
}

function subjectOf(value: unknown, operation: string): SubjectReference {
  return subjectReference(value, `${operation}: subject`);
}

async function loadHold(tx: Transaction, id: string): Promise<RetentionHoldAggregate | undefined> {
  const row = (await tx.query<HoldRow>(SELECT_HOLD_SQL, [id])).rows[0];
  return row === undefined ? undefined : toHold(row);
}

/** A Retention hold repository whose actors are checked against `options.systemActors`. */
export function createRetentionHoldRepository(
  options?: RiskRepositoryOptions,
): RetentionHoldRepository {
  const registry = systemActorsOf(options);
  return Object.freeze({
    async place(tx: Transaction, input: NewRetentionHold): Promise<RetentionHoldAggregate> {
      const operation = 'place';
      assertTransaction(tx, operation);
      if (!isRecord(input)) throw new TypeError(`${operation}: input must be an object`);
      // the same checks as newRetentionHold, the system-actor registry included (D10)
      const id = input.id === undefined ? null : assertUuid(input.id, operation, 'input.id');
      const subject = subjectOf(input.subject, operation);
      if (!isRetentionHoldKind(input.kind)) {
        throw new TypeError(`${operation}: input.kind must be legal or claim`);
      }
      const reason = holdReason(input.reason, operation, 'input.reason');
      const [actorType, actorId] = actorColumns(
        input.placedBy,
        operation,
        'input.placedBy',
        registry,
      );
      const placedAt =
        input.placedAt === undefined ? null : assertDate(input.placedAt, operation, 'placedAt');
      const row = onlyRow(
        await write<HoldRow>(tx, INSERT_HOLD_SQL, [
          id,
          subject.type,
          subject.id,
          input.kind,
          reason,
          placedAt,
          actorType,
          actorId,
        ]),
        operation,
      );
      return toHold(row);
    },

    async load(tx: Transaction, id: string): Promise<RetentionHoldAggregate | undefined> {
      const operation = 'load';
      assertTransaction(tx, operation);
      return loadHold(tx, assertUuid(id, operation, 'id'));
    },

    async save(tx: Transaction, changes: RetentionHoldChanges): Promise<RetentionHoldAggregate> {
      const operation = 'save';
      assertTransaction(tx, operation);
      if (
        !isRecord(changes) ||
        typeof changes.version !== 'number' ||
        !Number.isInteger(changes.version) ||
        changes.version < 1 ||
        changes.version > MAX_VERSION
      ) {
        throw new TypeError(
          `${operation}: changes must carry a uuid id and an integer version from 1 to ${String(MAX_VERSION)}`,
        );
      }
      const id = assertUuid(changes.id, operation, 'changes.id');
      if (!isRetentionHoldState(changes.state)) {
        throw new TypeError(`${operation}: changes.state must be ACTIVE or RELEASED`);
      }
      // whether the release matches the state is the database's retention_holds_release_check
      let release: readonly [Date | null, string | null, string | null, string | null] = [
        null,
        null,
        null,
        null,
      ];
      if (changes.release !== null) {
        if (!isRecord(changes.release)) {
          throw new TypeError(
            `${operation}: changes.release must be { releasedBy, releasedAt, reason } or null`,
          );
        }
        const [type, actorId] = actorColumns(
          changes.release.releasedBy,
          operation,
          'release.releasedBy',
          registry,
        );
        release = [
          assertDate(changes.release.releasedAt, operation, 'release.releasedAt'),
          type,
          actorId,
          holdReason(changes.release.reason, operation, 'release.reason'),
        ];
      }
      let outcome;
      try {
        outcome = await versionedUpdate(tx, {
          update: { sql: SAVE_HOLD_SQL, params: [id, changes.version, changes.state, ...release] },
          current: { sql: SELECT_HOLD_VERSION_SQL, params: [id] },
        });
      } catch (error) {
        throw translateWriteFailure(error);
      }
      // rows are never deleted, so only an id that was never stored is unknown; the not-found codes
      // are FIX-RISK-003's
      if (outcome.outcome === 'not-found') throw new AppError(RISK_WRITE_REJECTED);
      if (outcome.outcome === 'not-applied') {
        throw new Error(
          `${operation}: the update has no condition besides the version, yet did not apply`,
        );
      }
      const saved = await loadHold(tx, id);
      if (saved === undefined) throw new Error(`${operation}: the saved hold is not readable`);
      return saved;
    },

    async isHeld(tx: Transaction, subject: SubjectReference): Promise<boolean> {
      const operation = 'isHeld';
      assertTransaction(tx, operation);
      const { type, id } = subjectOf(subject, operation);
      const row = onlyRow(await tx.query<{ held: boolean }>(IS_HELD_SQL, [type, id]), operation);
      return row.held;
    },

    async listActiveBySubject(
      tx: Transaction,
      subject: SubjectReference,
    ): Promise<readonly RetentionHoldAggregate[]> {
      const operation = 'listActiveBySubject';
      assertTransaction(tx, operation);
      const { type, id } = subjectOf(subject, operation);
      const rows = (await tx.query<HoldRow>(SELECT_ACTIVE_HOLDS_SQL, [type, id])).rows;
      return Object.freeze(rows.map(toHold));
    },
  });
}

/** The Retention hold repository of production: actors checked against `SYSTEM_ACTORS`. */
export const retentionHoldRepository: RetentionHoldRepository = createRetentionHoldRepository();
