import { randomUUID } from 'node:crypto';

import type { QueryRow, Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import type {
  JobOffer,
  JobOfferChange,
  JobOfferRepository,
  NewJobOffer,
} from '../../domain/aggregates/model.js';
import {
  FULFILLMENT_JOB_OFFER_NOT_FOUND,
  FULFILLMENT_MATCH_CANDIDATE_NOT_FOUND,
} from '../../domain/errors/fulfillment-errors.js';
import {
  assertThat,
  isDate,
  isRecord,
  isUuid,
  isVersionNumber,
} from '../../domain/value-objects/checks.js';
import { type JobOfferState, isJobOfferState } from '../../domain/value-objects/vocabulary.js';
import { FULFILLMENT_ADMISSION_WITHDRAWN } from '../../domain/errors/fulfillment-rule-errors.js';
import { assertLimit, assertTransaction, saveVersioned, write } from './sql.js';

/**
 * The JobOffer repository (FIX-FUL-001 decisions D-1, D-3, D-16), saved by compare-and-set. An offer
 * can only be created for a technician already admitted as a candidate of the request: the
 * database's composite foreign key refuses any other, so hard eligibility has run first (invariant
 * 1). Whether an offer may move from one state to another is FIX-FUL-003's.
 */

const COLUMNS = `id, match_candidate_id, service_request_id, technician_id, state, state_changed_at, offered_at,
  expires_at, responded_at, version, created_at, updated_at`;

interface OfferRow extends QueryRow {
  readonly id: string;
  readonly match_candidate_id: string;
  readonly service_request_id: string;
  readonly technician_id: string;
  readonly state: JobOfferState;
  readonly state_changed_at: Date;
  readonly offered_at: Date | null;
  readonly expires_at: Date | null;
  readonly responded_at: Date | null;
  readonly version: number;
  readonly created_at: Date;
  readonly updated_at: Date;
}

const toOffer = (row: OfferRow): JobOffer =>
  Object.freeze({
    id: row.id,
    matchCandidateId: row.match_candidate_id,
    serviceRequestId: row.service_request_id,
    technicianId: row.technician_id,
    state: row.state,
    stateChangedAt: row.state_changed_at,
    offeredAt: row.offered_at,
    expiresAt: row.expires_at,
    respondedAt: row.responded_at,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });

const SELECT_SQL = `SELECT ${COLUMNS} FROM fulfillment.job_offers WHERE id = $1`;
// A time left out keeps the stored one; the database refuses a change to a time once set.
const UPDATE_SQL = `UPDATE fulfillment.job_offers SET
  state_changed_at = CASE WHEN state IS DISTINCT FROM $2 THEN now() ELSE state_changed_at END,
  state = $2, offered_at = COALESCE($3, offered_at), expires_at = COALESCE($4, expires_at),
  responded_at = COALESCE($5, responded_at), updated_at = now(), version = version + 1
  WHERE id = $1 AND version = $6 RETURNING version`;
const SELECT_VERSION_SQL = 'SELECT version FROM fulfillment.job_offers WHERE id = $1';

const optionalDate = (value: Date | null | undefined): boolean =>
  value === undefined || value === null || isDate(value);

export function createJobOfferRepository(): JobOfferRepository {
  return Object.freeze<JobOfferRepository>({
    async createJobOffer(tx: Transaction, input: NewJobOffer) {
      const operation = 'createJobOffer';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isUuid(input.matchCandidateId), operation, 'matchCandidateId', 'a lowercase uuid');
      // request and technician are copied from the admission; the composite foreign key holds them equal
      const { rows } = await write<OfferRow>(
        tx,
        `INSERT INTO fulfillment.job_offers (id, match_candidate_id, service_request_id, technician_id)
         SELECT $1::uuid, c.id, c.service_request_id, c.technician_id
         FROM fulfillment.match_candidates c
         WHERE c.id = $2::uuid AND c.withdrawn_at IS NULL FOR SHARE OF c
         RETURNING ${COLUMNS}`,
        [id, input.matchCandidateId],
      );
      const row = rows[0];
      if (row === undefined) {
        // FIX-FUL-003 F-2: the write-time backstop. A withdrawn admission yields no row; say which.
        const known = await tx.query(
          'SELECT 1 FROM fulfillment.match_candidates WHERE id = $1::uuid',
          [input.matchCandidateId],
        );
        throw new AppError(
          known.rows.length > 0
            ? FULFILLMENT_ADMISSION_WITHDRAWN
            : FULFILLMENT_MATCH_CANDIDATE_NOT_FOUND,
        );
      }
      return toOffer(row);
    },

    async loadJobOffer(tx: Transaction, id) {
      assertTransaction(tx, 'loadJobOffer');
      assertThat(isUuid(id), 'loadJobOffer', 'id', 'a lowercase uuid');
      const row = (await tx.query<OfferRow>(SELECT_SQL, [id])).rows[0];
      return row === undefined ? undefined : toOffer(row);
    },

    async saveJobOffer(tx: Transaction, next: JobOfferChange) {
      const operation = 'saveJobOffer';
      assertTransaction(tx, operation);
      assertThat(isRecord(next), operation, 'next', 'an object');
      assertThat(isUuid(next.id), operation, 'id', 'a lowercase uuid');
      assertThat(isVersionNumber(next.version), operation, 'version', 'a positive integer');
      assertThat(isJobOfferState(next.state), operation, 'state', 'a known state');
      assertThat(optionalDate(next.offeredAt), operation, 'offeredAt', 'a valid Date or null');
      assertThat(optionalDate(next.expiresAt), operation, 'expiresAt', 'a valid Date or null');
      assertThat(optionalDate(next.respondedAt), operation, 'respondedAt', 'a valid Date or null');
      await saveVersioned(tx, {
        id: next.id,
        updateSql: UPDATE_SQL,
        updateParams: [
          next.id,
          next.state,
          next.offeredAt ?? null,
          next.expiresAt ?? null,
          next.respondedAt ?? null,
          next.version,
        ],
        currentVersionSql: SELECT_VERSION_SQL,
        notFound: FULFILLMENT_JOB_OFFER_NOT_FOUND,
      });
      const row = (await tx.query<OfferRow>(SELECT_SQL, [next.id])).rows[0];
      if (row === undefined) throw new Error(`${operation}: the saved row cannot be read`);
      return toOffer(row);
    },

    async listOffersForRequest(tx: Transaction, serviceRequestId) {
      assertTransaction(tx, 'listOffersForRequest');
      assertThat(
        isUuid(serviceRequestId),
        'listOffersForRequest',
        'serviceRequestId',
        'a lowercase uuid',
      );
      const { rows } = await tx.query<OfferRow>(
        `SELECT ${COLUMNS} FROM fulfillment.job_offers WHERE service_request_id = $1
         ORDER BY created_at, id`,
        [serviceRequestId],
      );
      return Object.freeze(rows.map(toOffer));
    },

    async lastOfferedAt(tx: Transaction, technicianIds) {
      const operation = 'lastOfferedAt';
      assertTransaction(tx, operation);
      assertThat(
        Array.isArray(technicianIds) && technicianIds.every(isUuid),
        operation,
        'technicianIds',
        'an array of lowercase uuids',
      );
      if (technicianIds.length === 0) return new Map<string, Date>();
      const { rows } = await tx.query<{ technician_id: string; last_offered_at: Date }>(
        `SELECT technician_id, max(offered_at) AS last_offered_at FROM fulfillment.job_offers
         WHERE technician_id = ANY($1::uuid[]) AND offered_at IS NOT NULL GROUP BY technician_id`,
        [[...technicianIds]],
      );
      return new Map(rows.map((row) => [row.technician_id, row.last_offered_at]));
    },

    async listOffersForTechnician(tx: Transaction, technicianIds, states, limit, liveAt) {
      const operation = 'listOffersForTechnician';
      assertTransaction(tx, operation);
      assertThat(
        Array.isArray(technicianIds) && technicianIds.length > 0 && technicianIds.every(isUuid),
        operation,
        'technicianIds',
        'a non-empty array of lowercase uuids',
      );
      assertThat(liveAt === undefined || isDate(liveAt), operation, 'liveAt', 'a valid Date');
      assertThat(
        Array.isArray(states) && states.length > 0 && states.every(isJobOfferState),
        operation,
        'states',
        'a non-empty array of known states',
      );
      const bounded = assertLimit(limit, operation);
      const { rows } = await tx.query<OfferRow>(
        `SELECT ${COLUMNS} FROM fulfillment.job_offers
         WHERE technician_id = ANY($1::uuid[]) AND state = ANY($2::text[])
           AND ($4::timestamptz IS NULL OR expires_at IS NULL OR expires_at > $4::timestamptz)
         ORDER BY expires_at NULLS LAST, created_at, id LIMIT $3`,
        [[...technicianIds], [...states], bounded, liveAt ?? null],
      );
      return Object.freeze(rows.map(toOffer));
    },
  });
}

export const jobOfferRepository: JobOfferRepository = createJobOfferRepository();
