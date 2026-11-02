import type { ActorType } from '@fixora/event-types';
import type { Transaction } from '@fixora/platform-database';

/** The key of the only system actor an expiry operation accepts (ADR-0012 registry; FIX-DATA-007 D12). */
export const RETENTION_EXPIRY_ACTOR_KEY = 'retention-expiry';

/** The largest batch an expiry operation deletes in one call. */
export const MAX_RETENTION_BATCH_SIZE = 10_000;

/** An ADR-0012 actor; an expiry operation accepts only `system` with the `retention-expiry` id. */
export interface RetentionActor {
  readonly type: ActorType;
  readonly id: string;
}

export interface RetentionExpireInput {
  readonly actor: RetentionActor;
  /** The reference time the cutoff was read at (the database clock, once per batch transaction). */
  readonly asOf: Date;
  /**
   * `asOf` minus the class window, in UTC (decision D3). Read through a `Date`, it is at most one
   * millisecond earlier than the database's value, never later, so no row is deleted early.
   */
  readonly cutoff: Date;
  /** At most this many rows are deleted, 1 to `MAX_RETENTION_BATCH_SIZE`. */
  readonly batchSize: number;
}

export interface RetentionExpireResult {
  /** How many rows this call deleted; never an identifier. */
  readonly deleted: number;
}

export interface RetentionOverdueInput {
  readonly asOf: Date;
  readonly cutoff: Date;
}

/**
 * The expiry operation of one active class (decision D4), implemented by the package that owns the
 * table and bound to the class id by the deployable that runs the job. It never opens a transaction,
 * writes a log line or returns an identifier.
 *
 * - `expire` refuses any actor but `retention-expiry` with a `TypeError` before any statement, then
 *   deletes at most `batchSize` rows past the cutoff in the caller's transaction, through an index,
 *   skipping rows another transaction holds (`FOR UPDATE SKIP LOCKED`). Deleting twice with the same
 *   cutoff deletes nothing the second time.
 * - `oldestOverdue` returns when the oldest row still past the cutoff became due (its expiry time),
 *   or `null` when none is; the job reports `asOf` minus it as the overdue age.
 */
export interface RetentionOperation {
  expire(tx: Transaction, input: RetentionExpireInput): Promise<RetentionExpireResult>;
  oldestOverdue(tx: Transaction, input: RetentionOverdueInput): Promise<Date | null>;
}
