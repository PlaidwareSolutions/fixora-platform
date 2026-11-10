import { type QueryRow, type Transaction, versionedUpdate } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import type {
  MatchCandidate,
  MatchCandidateRepository,
  NewMatchCandidate,
} from '../../domain/aggregates/model.js';
import {
  FULFILLMENT_MATCH_CANDIDATE_NOT_FOUND,
  FULFILLMENT_SERVICE_REQUEST_NOT_FOUND,
} from '../../domain/errors/fulfillment-errors.js';
import {
  assertThat,
  isDate,
  isPositiveInteger,
  isRecord,
  isUuid,
  isVersionNumber,
} from '../../domain/value-objects/checks.js';
import {
  type EligibilityResult,
  isEligibilityResult,
} from '../../domain/value-objects/vocabulary.js';
import { assertTransaction, translateWriteFailure, write } from './sql.js';

/**
 * The MatchCandidate repository (FIX-FUL-001 decisions D-3, D-15). Candidates are append only in the
 * database. Adding them compares and bumps the request version, as the child writes of FIX-SUP-001
 * do, so two commands cannot silently both add. The stored eligibility result is the one the
 * candidate was admitted under; an ineligible technician has no value to be stored as (invariants 1
 * and 4), and no score or weight column exists.
 */

const COLUMNS = `id, service_request_id, technician_id, eligibility_result, eligibility_evaluated_at,
  override_id, rank, withdrawn_at, created_at`;

interface CandidateRow extends QueryRow {
  readonly id: string;
  readonly service_request_id: string;
  readonly technician_id: string;
  readonly eligibility_result: EligibilityResult;
  readonly eligibility_evaluated_at: Date;
  readonly override_id: string | null;
  readonly rank: number | null;
  readonly withdrawn_at: Date | null;
  readonly created_at: Date;
}

const toCandidate = (row: CandidateRow): MatchCandidate =>
  Object.freeze({
    id: row.id,
    serviceRequestId: row.service_request_id,
    technicianId: row.technician_id,
    eligibilityResult: row.eligibility_result,
    eligibilityEvaluatedAt: row.eligibility_evaluated_at,
    overrideId: row.override_id,
    rank: row.rank,
    withdrawnAt: row.withdrawn_at,
    createdAt: row.created_at,
  });

const BUMP_SQL = `UPDATE fulfillment.service_requests SET updated_at = now(), version = version + 1
  WHERE id = $1 AND version = $2 RETURNING version`;
const SELECT_VERSION_SQL = 'SELECT version FROM fulfillment.service_requests WHERE id = $1';

function assertCandidate(candidate: NewMatchCandidate, operation: string): void {
  assertThat(isRecord(candidate), operation, 'candidate', 'an object');
  assertThat(isUuid(candidate.technicianId), operation, 'technicianId', 'a lowercase uuid');
  assertThat(
    isEligibilityResult(candidate.eligibilityResult),
    operation,
    'eligibilityResult',
    'a known result',
  );
  assertThat(
    isDate(candidate.eligibilityEvaluatedAt),
    operation,
    'eligibilityEvaluatedAt',
    'a valid Date',
  );
  const overrideId = candidate.overrideId ?? null;
  assertThat(overrideId === null || isUuid(overrideId), operation, 'overrideId', 'a uuid or null');
  assertThat(
    (candidate.eligibilityResult === 'OVERRIDDEN') === (overrideId !== null),
    operation,
    'overrideId',
    'present exactly when the result is OVERRIDDEN',
  );
  const rank = candidate.rank ?? null;
  assertThat(
    rank === null || isPositiveInteger(rank),
    operation,
    'rank',
    'a positive integer or null',
  );
}

export function createMatchCandidateRepository(): MatchCandidateRepository {
  return Object.freeze<MatchCandidateRepository>({
    async addCandidates(tx: Transaction, serviceRequestId, expectedVersion, candidates) {
      const operation = 'addCandidates';
      assertTransaction(tx, operation);
      assertThat(isUuid(serviceRequestId), operation, 'serviceRequestId', 'a lowercase uuid');
      assertThat(
        isVersionNumber(expectedVersion),
        operation,
        'expectedVersion',
        'a positive integer',
      );
      assertThat(Array.isArray(candidates), operation, 'candidates', 'an array');
      for (const candidate of candidates) assertCandidate(candidate, operation);
      let outcome;
      try {
        outcome = await versionedUpdate(tx, {
          update: { sql: BUMP_SQL, params: [serviceRequestId, expectedVersion] },
          current: { sql: SELECT_VERSION_SQL, params: [serviceRequestId] },
        });
      } catch (error) {
        throw translateWriteFailure(error);
      }
      if (outcome.outcome === 'not-found')
        throw new AppError(FULFILLMENT_SERVICE_REQUEST_NOT_FOUND);
      for (const candidate of candidates) {
        await write(
          tx,
          `INSERT INTO fulfillment.match_candidates
             (service_request_id, technician_id, eligibility_result, eligibility_evaluated_at,
              override_id, rank)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [
            serviceRequestId,
            candidate.technicianId,
            candidate.eligibilityResult,
            candidate.eligibilityEvaluatedAt,
            candidate.overrideId ?? null,
            candidate.rank ?? null,
          ],
        );
      }
      return outcome.version;
    },

    async listCandidates(tx: Transaction, serviceRequestId) {
      assertTransaction(tx, 'listCandidates');
      assertThat(
        isUuid(serviceRequestId),
        'listCandidates',
        'serviceRequestId',
        'a lowercase uuid',
      );
      const { rows } = await tx.query<CandidateRow>(
        `SELECT ${COLUMNS} FROM fulfillment.match_candidates WHERE service_request_id = $1
         ORDER BY rank NULLS LAST, created_at, id`,
        [serviceRequestId],
      );
      return Object.freeze(rows.map(toCandidate));
    },

    async loadCandidate(tx: Transaction, id) {
      assertTransaction(tx, 'loadCandidate');
      assertThat(isUuid(id), 'loadCandidate', 'id', 'a lowercase uuid');
      const row = (
        await tx.query<CandidateRow>(
          `SELECT ${COLUMNS} FROM fulfillment.match_candidates WHERE id = $1`,
          [id],
        )
      ).rows[0];
      return row === undefined ? undefined : toCandidate(row);
    },

    async withdrawCandidate(tx: Transaction, id, withdrawnAt) {
      const operation = 'withdrawCandidate';
      assertTransaction(tx, operation);
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isDate(withdrawnAt), operation, 'withdrawnAt', 'a valid Date');
      assertThat(Number.isFinite(withdrawnAt.getTime()), operation, 'withdrawnAt', 'finite');
      // not before the admission: checked here for a clear TypeError, and by match_candidates_withdrawn_check
      const current = (
        await tx.query<CandidateRow>(
          `SELECT ${COLUMNS} FROM fulfillment.match_candidates WHERE id = $1`,
          [id],
        )
      ).rows[0];
      if (current === undefined) throw new AppError(FULFILLMENT_MATCH_CANDIDATE_NOT_FOUND);
      assertThat(
        withdrawnAt.getTime() >= current.eligibility_evaluated_at.getTime(),
        operation,
        'withdrawnAt',
        'not before the admission',
      );
      // the guard trigger allows only null to a value; a second withdrawal is refused by the database
      const { rows } = await write<CandidateRow>(
        tx,
        `UPDATE fulfillment.match_candidates SET withdrawn_at = $2 WHERE id = $1
         RETURNING ${COLUMNS}`,
        [id, withdrawnAt],
      );
      const row = rows[0];
      if (row === undefined) throw new AppError(FULFILLMENT_MATCH_CANDIDATE_NOT_FOUND);
      // FIX-FUL-003 F-2: the request version moves with the admission, so any command that read the
      // request (and the admission as current) before this commit fails its compare-and-set. The
      // admission row is locked first (above) and the request second: the order every writer uses.
      await write(
        tx,
        `UPDATE fulfillment.service_requests SET updated_at = now(), version = version + 1
         WHERE id = $1`,
        [row.service_request_id],
      );
      return toCandidate(row);
    },
  });
}

export const matchCandidateRepository: MatchCandidateRepository = createMatchCandidateRepository();
