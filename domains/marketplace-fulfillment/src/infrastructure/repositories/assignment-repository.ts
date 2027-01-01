import { randomUUID } from 'node:crypto';

import type { QueryRow, Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import type {
  Assignment,
  AssignmentRepository,
  NewAssignment,
} from '../../domain/aggregates/model.js';
import {
  FULFILLMENT_ASSIGNMENT_NOT_FOUND,
  FULFILLMENT_MATCH_CANDIDATE_NOT_FOUND,
} from '../../domain/errors/fulfillment-errors.js';
import {
  assertThat,
  isDate,
  isRecord,
  isUuid,
  isVersionNumber,
} from '../../domain/value-objects/checks.js';
import { FULFILLMENT_ADMISSION_WITHDRAWN } from '../../domain/errors/fulfillment-rule-errors.js';
import {
  ASSIGNMENT_END_REASONS,
  type AssignmentEndReason,
  RECORDABLE_END_REASONS,
  isAssignmentEndReason,
} from '../../domain/value-objects/vocabulary.js';
import { assertLimit, assertTransaction, saveVersioned, write } from './sql.js';

/**
 * The Assignment repository (FIX-FUL-001 decisions D-1, D-3, D-10). Exactly one active assignment
 * exists per request (invariant 2): the partial unique index refuses a second, and the repository
 * reports it as `FULFILLMENT_WRITE_CONFLICT`. A technician who is not an admitted candidate of the
 * request cannot be assigned (composite foreign key), and one offer yields at most one assignment
 * (unique offer), so a retried acceptance adds nothing (invariant 3).
 */

const COLUMNS = `id, match_candidate_id, service_request_id, technician_id, job_offer_id, assigned_at, ended_at, version,
  created_at, updated_at, end_reason`;

interface AssignmentRow extends QueryRow {
  readonly id: string;
  readonly match_candidate_id: string;
  readonly service_request_id: string;
  readonly technician_id: string;
  readonly job_offer_id: string | null;
  readonly assigned_at: Date;
  readonly ended_at: Date | null;
  readonly end_reason: string | null;
  readonly version: number;
  readonly created_at: Date;
  readonly updated_at: Date;
}

const toAssignment = (row: AssignmentRow): Assignment =>
  Object.freeze({
    id: row.id,
    matchCandidateId: row.match_candidate_id,
    serviceRequestId: row.service_request_id,
    technicianId: row.technician_id,
    jobOfferId: row.job_offer_id,
    assignedAt: row.assigned_at,
    endedAt: row.ended_at,
    endReason: isAssignmentEndReason(row.end_reason) ? row.end_reason : null,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });

/**
 * FIX-CON-009 review m3: the most technician rows one count names, an engineering bound on the input
 * like `assertLimit`'s 1,000 (not a product value). A longer list is refused, never truncated.
 */
export const MAX_COUNTED_TECHNICIANS = 1000;

const SELECT_SQL = `SELECT ${COLUMNS} FROM fulfillment.assignments WHERE id = $1`;
const UPDATE_SQL = `UPDATE fulfillment.assignments SET ended_at = $2, end_reason = $4, updated_at = now(),
  version = version + 1 WHERE id = $1 AND version = $3 RETURNING version`;
const SELECT_VERSION_SQL = 'SELECT version FROM fulfillment.assignments WHERE id = $1';

export function createAssignmentRepository(): AssignmentRepository {
  return Object.freeze<AssignmentRepository>({
    async createAssignment(tx: Transaction, input: NewAssignment) {
      const operation = 'createAssignment';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      const jobOfferId = input.jobOfferId ?? null;
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isUuid(input.matchCandidateId), operation, 'matchCandidateId', 'a lowercase uuid');
      assertThat(
        jobOfferId === null || isUuid(jobOfferId),
        operation,
        'jobOfferId',
        'a uuid or null',
      );
      assertThat(isDate(input.assignedAt), operation, 'assignedAt', 'a valid Date');
      const { rows } = await write<AssignmentRow>(
        tx,
        `INSERT INTO fulfillment.assignments
           (id, match_candidate_id, service_request_id, technician_id, job_offer_id, assigned_at)
         SELECT $1::uuid, c.id, c.service_request_id, c.technician_id, $3::uuid, $4
         FROM fulfillment.match_candidates c
         WHERE c.id = $2::uuid AND c.withdrawn_at IS NULL FOR SHARE OF c
         RETURNING ${COLUMNS}`,
        [id, input.matchCandidateId, jobOfferId, input.assignedAt],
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
      return toAssignment(row);
    },

    async loadAssignment(tx: Transaction, id) {
      assertTransaction(tx, 'loadAssignment');
      assertThat(isUuid(id), 'loadAssignment', 'id', 'a lowercase uuid');
      const row = (await tx.query<AssignmentRow>(SELECT_SQL, [id])).rows[0];
      return row === undefined ? undefined : toAssignment(row);
    },

    async loadActiveAssignment(tx: Transaction, serviceRequestId) {
      assertTransaction(tx, 'loadActiveAssignment');
      assertThat(
        isUuid(serviceRequestId),
        'loadActiveAssignment',
        'serviceRequestId',
        'a lowercase uuid',
      );
      const row = (
        await tx.query<AssignmentRow>(
          `SELECT ${COLUMNS} FROM fulfillment.assignments
           WHERE service_request_id = $1 AND ended_at IS NULL`,
          [serviceRequestId],
        )
      ).rows[0];
      return row === undefined ? undefined : toAssignment(row);
    },

    async listTechniciansTakenOff(tx: Transaction, serviceRequestId) {
      const operation = 'listTechniciansTakenOff';
      assertTransaction(tx, operation);
      assertThat(isUuid(serviceRequestId), operation, 'serviceRequestId', 'a lowercase uuid');
      // the live assignment first, then the last one that ended
      const { rows } = await tx.query<{ technician_id: string }>(
        `SELECT latest.technician_id FROM (
           SELECT DISTINCT ON (technician_id) technician_id, end_reason
           FROM fulfillment.assignments WHERE service_request_id = $1
           ORDER BY technician_id, ended_at DESC NULLS FIRST, assigned_at DESC, id DESC
         ) latest WHERE latest.end_reason = 'STAFF_TAKEOVER'`,
        [serviceRequestId],
      );
      return new Set(rows.map((row) => row.technician_id));
    },

    async loadAssignments(tx: Transaction, ids) {
      const operation = 'loadAssignments';
      assertTransaction(tx, operation);
      assertThat(Array.isArray(ids) && ids.every(isUuid), operation, 'ids', 'an array of uuids');
      if (ids.length === 0) return new Map();
      const { rows } = await tx.query<AssignmentRow>(
        `SELECT ${COLUMNS} FROM fulfillment.assignments WHERE id = ANY($1::uuid[])`,
        [[...ids]],
      );
      return new Map(rows.map((row) => [row.id, toAssignment(row)]));
    },

    async countAssignmentsOfTechnicians(tx: Transaction, technicianIds) {
      const operation = 'countAssignmentsOfTechnicians';
      assertTransaction(tx, operation);
      assertThat(
        Array.isArray(technicianIds) &&
          technicianIds.length <= MAX_COUNTED_TECHNICIANS &&
          technicianIds.every(isUuid),
        operation,
        'technicianIds',
        `an array of at most ${String(MAX_COUNTED_TECHNICIANS)} lowercase uuids`,
      );
      const ended = Object.fromEntries(ASSIGNMENT_END_REASONS.map((r) => [r, 0])) as Record<
        AssignmentEndReason,
        number
      >;
      let live = 0;
      if (technicianIds.length > 0) {
        // FIX-CON-009: one grouped statement; an ended row with no stored reason (the pre-deploy
        // window of 0061) is the vocabulary's UNRECORDED, never dropped
        const { rows } = await tx.query<{ reason: string | null; n: string }>(
          `SELECT CASE WHEN ended_at IS NULL THEN NULL ELSE coalesce(end_reason, 'UNRECORDED') END AS reason,
                  count(*)::text AS n
           FROM fulfillment.assignments WHERE technician_id = ANY($1::uuid[]) GROUP BY 1`,
          [[...new Set(technicianIds)]],
        );
        for (const row of rows) {
          if (row.reason === null) live = Number(row.n);
          else if (isAssignmentEndReason(row.reason)) ended[row.reason] = Number(row.n);
          else throw new TypeError(`${operation}: unknown end reason ${row.reason}`);
        }
      }
      return Object.freeze({ live, ended: Object.freeze(ended) });
    },

    async listLiveAssignmentsForTechnicians(tx: Transaction, technicianIds, limit, afterId) {
      const operation = 'listLiveAssignmentsForTechnicians';
      assertTransaction(tx, operation);
      assertThat(
        Array.isArray(technicianIds) && technicianIds.length > 0 && technicianIds.every(isUuid),
        operation,
        'technicianIds',
        'a non-empty array of lowercase uuids',
      );
      assertThat(
        afterId === undefined || isUuid(afterId),
        operation,
        'afterId',
        'a lowercase uuid',
      );
      const ids = [...technicianIds];
      const page = assertLimit(limit, operation);
      // keyset page (FIX-FUL-007 D-7): the cursor row is looked up among the same technician rows, so
      // another technician's assignment id as a cursor matches nothing and yields an empty page
      const { rows } = await tx.query<AssignmentRow>(
        afterId === undefined
          ? `SELECT ${COLUMNS} FROM fulfillment.assignments
             WHERE technician_id = ANY($1::uuid[]) AND ended_at IS NULL
             ORDER BY assigned_at, id LIMIT $2`
          : `SELECT ${COLUMNS} FROM fulfillment.assignments a
             WHERE a.technician_id = ANY($1::uuid[]) AND a.ended_at IS NULL
               AND (a.assigned_at, a.id) > (SELECT c.assigned_at, c.id FROM fulfillment.assignments c
                                            WHERE c.id = $3 AND c.technician_id = ANY($1::uuid[]))
             ORDER BY a.assigned_at, a.id LIMIT $2`,
        afterId === undefined ? [ids, page] : [ids, page, afterId],
      );
      return Object.freeze(rows.map(toAssignment));
    },

    async loadLastEndedAssignment(tx: Transaction, serviceRequestId) {
      const operation = 'loadLastEndedAssignment';
      assertTransaction(tx, operation);
      assertThat(isUuid(serviceRequestId), operation, 'serviceRequestId', 'a lowercase uuid');
      const row = (
        await tx.query<AssignmentRow>(
          `SELECT ${COLUMNS} FROM fulfillment.assignments
           WHERE service_request_id = $1 AND ended_at IS NOT NULL
           ORDER BY ended_at DESC, id DESC LIMIT 1`,
          [serviceRequestId],
        )
      ).rows[0];
      return row === undefined ? undefined : toAssignment(row);
    },

    async endAssignment(tx: Transaction, next) {
      const operation = 'endAssignment';
      assertTransaction(tx, operation);
      assertThat(isRecord(next), operation, 'next', 'an object');
      assertThat(isUuid(next.id), operation, 'id', 'a lowercase uuid');
      assertThat(isDate(next.endedAt), operation, 'endedAt', 'a valid Date');
      assertThat(isVersionNumber(next.version), operation, 'version', 'a positive integer');
      assertThat(
        (RECORDABLE_END_REASONS as readonly unknown[]).includes(next.reason),
        operation,
        'reason',
        'a recordable end reason',
      );
      await saveVersioned(tx, {
        id: next.id,
        updateSql: UPDATE_SQL,
        updateParams: [next.id, next.endedAt, next.version, next.reason],
        currentVersionSql: SELECT_VERSION_SQL,
        notFound: FULFILLMENT_ASSIGNMENT_NOT_FOUND,
      });
      const row = (await tx.query<AssignmentRow>(SELECT_SQL, [next.id])).rows[0];
      if (row === undefined) throw new Error(`${operation}: the saved row cannot be read`);
      return toAssignment(row);
    },
  });
}

export const assignmentRepository: AssignmentRepository = createAssignmentRepository();
