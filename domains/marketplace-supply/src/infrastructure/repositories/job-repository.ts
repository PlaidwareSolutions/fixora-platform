import type { QueryRow, Transaction } from '@fixora/platform-database';
import { MAX_RETENTION_BATCH_SIZE } from '@fixora/platform-retention';

import { assertThat, isDate, isRecord, isUuid } from '../../domain/value-objects/checks.js';
import type { CredentialKind } from '../../domain/value-objects/vocabulary.js';
import { assertLimit, assertTransaction, write } from './sql.js';

/** An expiry batch is bounded by the retention package, not by the list limit of 1000. */
function batchSizeOf(value: unknown, operation: string): number {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value > MAX_RETENTION_BATCH_SIZE
  ) {
    throw new TypeError(
      `${operation}: batchSize must be an integer from 1 to ${String(MAX_RETENTION_BATCH_SIZE)}`,
    );
  }
  return value;
}

/**
 * What the scheduled jobs and the consumers of FIX-SUP-004 read and write: the credentials that are
 * due for the expiration scans, the recalculation requests and decisions of migration `0033`, and the
 * retention of `supply.aggregate_operations` (FD-14 statement 8). Every statement names `supply.*`
 * only, binds every value and takes the caller's transaction. Domain-private; not exported by the
 * public contract.
 */

export type RecalculationReason =
  'POLICY_VERSION_ACTIVATED' | 'ELIGIBILITY_BLOCK_CREATED' | 'ELIGIBILITY_BLOCK_CLEARED';

export interface DueCredential {
  readonly id: string;
  readonly status: 'VERIFIED' | 'EXPIRING';
  readonly version: number;
  readonly expiresAt: Date;
}

export interface DueCredentialQuery {
  readonly kinds: readonly CredentialKind[];
  readonly statuses: readonly ('VERIFIED' | 'EXPIRING')[];
  /** Credentials whose `expires_at` is at or before this instant. */
  readonly dueBy: Date;
  /** Keyset: the last credential of the previous page. */
  readonly after?: { readonly expiresAt: Date; readonly id: string } | undefined;
  readonly limit: number;
}

export interface RecalculationRequest {
  readonly id: string;
  readonly reason: RecalculationReason;
  readonly requestedAt: Date;
}

export interface EligibilityDecisionRow {
  readonly eligible: boolean;
  readonly reasonCodes: readonly string[];
  readonly policyName: string | null;
  readonly policyVersion: number | null;
}

export interface NewEligibilityDecision extends EligibilityDecisionRow {
  readonly technicianId: string;
  readonly evaluatedAt: Date;
}

export interface JobRepository {
  listDueCredentials(tx: Transaction, query: DueCredentialQuery): Promise<readonly DueCredential[]>;
  /** `recorded: false` when the event already has a request (a redelivery). */
  recordRecalculationRequest(
    tx: Transaction,
    input: { readonly reason: RecalculationReason; readonly triggerEventId: string },
  ): Promise<{ readonly recorded: boolean }>;
  listPendingRequests(tx: Transaction, limit: number): Promise<readonly RecalculationRequest[]>;
  markRequestsDone(tx: Transaction, ids: readonly string[], at: Date): Promise<number>;
  /** `ACTIVE` technician ids after a keyset, ordered by id. */
  listActiveTechnicianIds(
    tx: Transaction,
    after: string | undefined,
    limit: number,
  ): Promise<readonly string[]>;
  latestDecision(
    tx: Transaction,
    technicianId: string,
  ): Promise<EligibilityDecisionRow | undefined>;
  recordDecision(tx: Transaction, input: NewEligibilityDecision): Promise<void>;
  /** The retention operation of `supply.aggregate_operations`: deletes rows recorded at or before `cutoff`. */
  expireOperations(tx: Transaction, cutoff: Date, batchSize: number): Promise<number>;
  oldestOverdueOperation(tx: Transaction, cutoff: Date): Promise<Date | null>;
}

const DUE_SQL = `SELECT id, status, version, expires_at FROM supply.credentials
  WHERE kind = ANY($1::text[]) AND status = ANY($2::text[]) AND expires_at IS NOT NULL
    AND expires_at <= $3
    AND ($4::timestamptz IS NULL OR (expires_at, id) > ($4::timestamptz, $5::uuid))
  ORDER BY expires_at, id LIMIT $6`;

const REASONS: readonly string[] = [
  'POLICY_VERSION_ACTIVATED',
  'ELIGIBILITY_BLOCK_CREATED',
  'ELIGIBILITY_BLOCK_CLEARED',
];

interface DueRow extends QueryRow {
  readonly id: string;
  readonly status: 'VERIFIED' | 'EXPIRING';
  readonly version: number;
  readonly expires_at: Date;
}

export function createJobRepository(): JobRepository {
  return Object.freeze<JobRepository>({
    async listDueCredentials(tx, query) {
      const operation = 'listDueCredentials';
      assertTransaction(tx, operation);
      assertThat(isRecord(query), operation, 'query', 'an object');
      assertThat(isDate(query.dueBy), operation, 'dueBy', 'a Date');
      const limit = assertLimit(query.limit, operation);
      const { rows } = await tx.query<DueRow>(DUE_SQL, [
        [...query.kinds],
        [...query.statuses],
        query.dueBy,
        query.after?.expiresAt ?? null,
        query.after?.id ?? '00000000-0000-0000-0000-000000000000',
        limit,
      ]);
      return rows.map((row) =>
        Object.freeze({
          id: row.id,
          status: row.status,
          version: row.version,
          expiresAt: row.expires_at,
        }),
      );
    },

    async recordRecalculationRequest(tx, input) {
      const operation = 'recordRecalculationRequest';
      assertTransaction(tx, operation);
      assertThat(REASONS.includes(input.reason), operation, 'reason', 'a known reason');
      assertThat(isUuid(input.triggerEventId), operation, 'triggerEventId', 'a lowercase uuid');
      const result = await write(
        tx,
        `INSERT INTO supply.eligibility_recalculation_requests (reason, trigger_event_id)
         VALUES ($1, $2) ON CONFLICT (trigger_event_id) DO NOTHING`,
        [input.reason, input.triggerEventId],
      );
      return Object.freeze({ recorded: result.rowCount === 1 });
    },

    async listPendingRequests(tx, limit) {
      const operation = 'listPendingRequests';
      assertTransaction(tx, operation);
      const { rows } = await tx.query<
        QueryRow & { id: string; reason: RecalculationReason; requested_at: Date }
      >(
        `SELECT id, reason, requested_at FROM supply.eligibility_recalculation_requests
         WHERE status = 'PENDING' ORDER BY requested_at, id LIMIT $1`,
        [assertLimit(limit, operation)],
      );
      return rows.map((row) =>
        Object.freeze({ id: row.id, reason: row.reason, requestedAt: row.requested_at }),
      );
    },

    async markRequestsDone(tx, ids, at) {
      const operation = 'markRequestsDone';
      assertTransaction(tx, operation);
      assertThat(ids.every(isUuid), operation, 'ids', 'lowercase uuids');
      assertThat(isDate(at), operation, 'at', 'a Date');
      if (ids.length === 0) return 0;
      const result = await write(
        tx,
        `UPDATE supply.eligibility_recalculation_requests SET status = 'DONE', processed_at = $2
         WHERE id = ANY($1::uuid[]) AND status = 'PENDING'`,
        [[...ids], at],
      );
      return result.rowCount;
    },

    async listActiveTechnicianIds(tx, after, limit) {
      const operation = 'listActiveTechnicianIds';
      assertTransaction(tx, operation);
      assertThat(after === undefined || isUuid(after), operation, 'after', 'a lowercase uuid');
      const { rows } = await tx.query<QueryRow & { id: string }>(
        `SELECT id FROM supply.technicians WHERE status = 'ACTIVE'
           AND ($1::uuid IS NULL OR id > $1::uuid) ORDER BY id LIMIT $2`,
        [after ?? null, assertLimit(limit, operation)],
      );
      return rows.map((row) => row.id);
    },

    async latestDecision(tx, technicianId) {
      const operation = 'latestDecision';
      assertTransaction(tx, operation);
      assertThat(isUuid(technicianId), operation, 'technicianId', 'a lowercase uuid');
      const { rows } = await tx.query<
        QueryRow & {
          eligible: boolean;
          reason_codes: string[];
          policy_name: string | null;
          policy_version: number | null;
        }
      >(
        `SELECT eligible, reason_codes, policy_name, policy_version FROM supply.eligibility_decisions
         WHERE technician_id = $1 ORDER BY evaluated_at DESC, created_at DESC, id DESC LIMIT 1`,
        [technicianId],
      );
      const row = rows[0];
      return row === undefined
        ? undefined
        : Object.freeze({
            eligible: row.eligible,
            reasonCodes: Object.freeze([...row.reason_codes]),
            policyName: row.policy_name,
            policyVersion: row.policy_version,
          });
    },

    async recordDecision(tx, input) {
      const operation = 'recordDecision';
      assertTransaction(tx, operation);
      assertThat(isUuid(input.technicianId), operation, 'technicianId', 'a lowercase uuid');
      assertThat(isDate(input.evaluatedAt), operation, 'evaluatedAt', 'a Date');
      await write(
        tx,
        `INSERT INTO supply.eligibility_decisions
           (technician_id, eligible, reason_codes, policy_name, policy_version, evaluated_at)
         VALUES ($1, $2, $3::text[], $4, $5, $6)`,
        [
          input.technicianId,
          input.eligible,
          [...input.reasonCodes],
          input.policyName,
          input.policyVersion,
          input.evaluatedAt,
        ],
      );
    },

    async expireOperations(tx, cutoff, batchSize) {
      const operation = 'expireOperations';
      assertTransaction(tx, operation);
      assertThat(isDate(cutoff), operation, 'cutoff', 'a Date');
      const result = await write(
        tx,
        `DELETE FROM supply.aggregate_operations
         WHERE (aggregate_type, aggregate_id, operation_id) IN (
           SELECT aggregate_type, aggregate_id, operation_id FROM supply.aggregate_operations
           WHERE recorded_at <= $1 ORDER BY recorded_at LIMIT $2 FOR UPDATE SKIP LOCKED)`,
        [cutoff, batchSizeOf(batchSize, operation)],
      );
      return result.rowCount;
    },

    async oldestOverdueOperation(tx, cutoff) {
      const operation = 'oldestOverdueOperation';
      assertTransaction(tx, operation);
      assertThat(isDate(cutoff), operation, 'cutoff', 'a Date');
      const { rows } = await tx.query<QueryRow & { oldest: Date | null }>(
        `SELECT min(recorded_at) AS oldest FROM supply.aggregate_operations WHERE recorded_at <= $1`,
        [cutoff],
      );
      return rows[0]?.oldest ?? null;
    },
  });
}

export const jobRepository: JobRepository = createJobRepository();
