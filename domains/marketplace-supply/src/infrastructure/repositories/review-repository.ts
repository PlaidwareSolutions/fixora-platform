import type { QueryRow, Transaction } from '@fixora/platform-database';

import type {
  CredentialKind,
  CredentialStatus,
  TechnicianStatus,
} from '../../domain/value-objects/vocabulary.js';
import { assertThat, isUuid } from '../../domain/value-objects/checks.js';
import { assertLimit, assertTransaction } from './sql.js';

/**
 * The reads of the technician activation review queue (FIX-SUP-007 plan D-4): the read model
 * `TechnicianActivationReviewProjection`, computed from Supply's own rows on each request. Reads only;
 * it decides nothing (Constitution section 25). Every column it selects is one the restricted views
 * already carry: no person, no name, no licence or policy number, no decider, no outcome code, no
 * object key.
 */

export interface ReviewQueueTechnician {
  readonly id: string;
  readonly contractorId: string;
  readonly status: TechnicianStatus;
  readonly statusChangedAt: Date;
  readonly createdAt: Date;
  readonly profileStartedAt: Date | null;
  readonly version: number;
  readonly serviceProfileApproved: boolean;
  readonly backgroundCheckRecorded: boolean;
}

export interface ReviewQueueCredential {
  readonly id: string;
  readonly contractorId: string;
  readonly technicianId: string | null;
  readonly kind: CredentialKind;
  readonly credentialCode: string;
  readonly status: CredentialStatus;
  readonly expiresAt: Date | null;
  readonly decisionReasonCode: string | null;
  readonly version: number;
  /** Confirmed, active evidence rows: the documents a reviewer could open. */
  readonly evidenceCount: number;
}

export interface ReviewRepository {
  /** One page of the technicians in `statuses`, oldest record first; `after` is a technician id. */
  listQueueTechnicians(
    tx: Transaction,
    input: {
      readonly statuses: readonly TechnicianStatus[];
      readonly limit: number;
      readonly after?: string;
    },
  ): Promise<readonly ReviewQueueTechnician[]>;
  /** The credentials the technicians hold themselves, oldest first, with their evidence counts. */
  listTechnicianCredentials(
    tx: Transaction,
    technicianIds: readonly string[],
  ): Promise<readonly ReviewQueueCredential[]>;
  /** Per company: how many of its own (company-held) credentials are `SUBMITTED` or `VERIFYING`. */
  countCompanyCredentialsUnderReview(
    tx: Transaction,
    contractorIds: readonly string[],
  ): Promise<ReadonlyMap<string, number>>;
}

interface TechnicianRow extends QueryRow {
  readonly id: string;
  readonly contractor_id: string;
  readonly status: TechnicianStatus;
  readonly status_changed_at: Date;
  readonly created_at: Date;
  readonly profile_started_at: Date | null;
  readonly version: number;
  readonly service_profile_approved: boolean;
  readonly background_check_recorded: boolean;
}

interface CredentialRow extends QueryRow {
  readonly id: string;
  readonly contractor_id: string;
  readonly technician_id: string | null;
  readonly kind: CredentialKind;
  readonly credential_code: string;
  readonly status: CredentialStatus;
  readonly expires_at: Date | null;
  readonly decision_reason_code: string | null;
  readonly version: number;
  readonly evidence_count: number;
}

interface CountRow extends QueryRow {
  readonly contractor_id: string;
  readonly n: number;
}

const QUEUE_COLUMNS = `t.id, t.contractor_id, t.status, t.status_changed_at, t.created_at, t.version,
  (SELECT p.created_at FROM supply.service_profiles p
    WHERE p.technician_id = t.id) AS profile_started_at,
  EXISTS (SELECT 1 FROM supply.service_profiles p
          WHERE p.technician_id = t.id AND p.approved_at IS NOT NULL) AS service_profile_approved,
  EXISTS (SELECT 1 FROM supply.background_checks b
          WHERE b.technician_id = t.id) AS background_check_recorded`;

function ids(values: readonly string[], operation: string): string[] {
  assertThat(Array.isArray(values), operation, 'ids', 'an array');
  for (const value of values) assertThat(isUuid(value), operation, 'ids', 'lowercase uuids');
  return [...new Set(values)];
}

export function createReviewRepository(): ReviewRepository {
  return Object.freeze<ReviewRepository>({
    async listQueueTechnicians(tx, input) {
      const operation = 'listQueueTechnicians';
      assertTransaction(tx, operation);
      assertThat(input.statuses.length > 0, operation, 'statuses', 'a non-empty list');
      assertThat(
        input.after === undefined || isUuid(input.after),
        operation,
        'after',
        'a lowercase uuid',
      );
      const limit = assertLimit(input.limit, operation);
      // keyset page on the stable creation order: the cursor row is found in any status, so a
      // technician that left the queue between two pages still positions the next one
      const { rows } = await tx.query<TechnicianRow>(
        input.after === undefined
          ? `SELECT ${QUEUE_COLUMNS} FROM supply.technicians t WHERE t.status = ANY($1::text[])
             ORDER BY t.created_at, t.id LIMIT $2`
          : `SELECT ${QUEUE_COLUMNS} FROM supply.technicians t WHERE t.status = ANY($1::text[])
             AND (t.created_at, t.id) > (SELECT c.created_at, c.id FROM supply.technicians c
                                         WHERE c.id = $3)
             ORDER BY t.created_at, t.id LIMIT $2`,
        input.after === undefined
          ? [[...input.statuses], limit]
          : [[...input.statuses], limit, input.after],
      );
      return Object.freeze(
        rows.map((row) =>
          Object.freeze({
            id: row.id,
            contractorId: row.contractor_id,
            status: row.status,
            statusChangedAt: row.status_changed_at,
            createdAt: row.created_at,
            profileStartedAt: row.profile_started_at,
            version: row.version,
            serviceProfileApproved: row.service_profile_approved,
            backgroundCheckRecorded: row.background_check_recorded,
          }),
        ),
      );
    },

    async listTechnicianCredentials(tx, technicianIds) {
      const operation = 'listTechnicianCredentials';
      assertTransaction(tx, operation);
      const unique = ids(technicianIds, operation);
      if (unique.length === 0) return Object.freeze([]);
      const { rows } = await tx.query<CredentialRow>(
        `SELECT c.id, c.contractor_id, c.technician_id, c.kind, c.credential_code, c.status,
                c.expires_at, c.decision_reason_code, c.version,
                (SELECT count(*) FROM supply.evidence_objects e
                  WHERE e.owner_entity_id = c.id AND e.processing_status = 'UPLOADED'
                    AND e.verified_at IS NOT NULL AND e.deletion_status = 'ACTIVE')::int AS evidence_count
           FROM supply.credentials c
          WHERE c.technician_id = ANY($1::uuid[])
          ORDER BY c.created_at, c.id`,
        [unique],
      );
      return Object.freeze(
        rows.map((row) =>
          Object.freeze({
            id: row.id,
            contractorId: row.contractor_id,
            technicianId: row.technician_id,
            kind: row.kind,
            credentialCode: row.credential_code,
            status: row.status,
            expiresAt: row.expires_at,
            decisionReasonCode: row.decision_reason_code,
            version: row.version,
            evidenceCount: row.evidence_count,
          }),
        ),
      );
    },

    async countCompanyCredentialsUnderReview(tx, contractorIds) {
      const operation = 'countCompanyCredentialsUnderReview';
      assertTransaction(tx, operation);
      const unique = ids(contractorIds, operation);
      if (unique.length === 0) return new Map();
      const { rows } = await tx.query<CountRow>(
        `SELECT contractor_id, count(*)::int AS n FROM supply.credentials
          WHERE contractor_id = ANY($1::uuid[]) AND technician_id IS NULL
            AND status IN ('SUBMITTED', 'VERIFYING')
          GROUP BY contractor_id`,
        [unique],
      );
      return new Map(rows.map((row) => [row.contractor_id, row.n]));
    },
  });
}

export const reviewRepository: ReviewRepository = createReviewRepository();
