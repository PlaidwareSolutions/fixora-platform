import { randomUUID } from 'node:crypto';

import type { QueryRow, Transaction } from '@fixora/platform-database';

import {
  EVALUATION_LINK_KINDS,
  type EvaluationLink,
  type EvaluationLinkKind,
  type EvaluationLinkRepository,
} from '../../domain/aggregates/model.js';
import { assertThat, isDate, isRecord, isUuid } from '../../domain/value-objects/checks.js';
import { assertTransaction, write } from './sql.js';

/**
 * The evaluation links (FIX-INT-004 plan D-8, D-9, D-12; OD-W9-14): for a person who granted the AI
 * training and evaluation consent, the diagnostic case they created and the service request and
 * work order that followed it, by reference. A link is recorded idempotently per kind and
 * reference, never updated, and deleted with everything else of the person on a withdrawal or an
 * erasure. `lockSubject` is the transaction lock every evaluation writer and both deletes take
 * first (the Operations and Customer & Identity advisory-lock precedent), so a write never lands
 * after the deletion that should have removed it. No statement logs anything.
 */

const COLUMNS =
  'id, link_kind, reference_id, diagnostic_case_id, subject_user_id, source_event_id, consent_checked_at, created_at';

interface LinkRow extends QueryRow {
  readonly id: string;
  readonly link_kind: EvaluationLinkKind;
  readonly reference_id: string;
  readonly diagnostic_case_id: string;
  readonly subject_user_id: string;
  readonly source_event_id: string;
  readonly consent_checked_at: Date;
  readonly created_at: Date;
}

const toLink = (row: LinkRow): EvaluationLink =>
  Object.freeze({
    id: row.id,
    linkKind: row.link_kind,
    referenceId: row.reference_id,
    diagnosticCaseId: row.diagnostic_case_id,
    subjectUserId: row.subject_user_id,
    sourceEventId: row.source_event_id,
    consentCheckedAt: row.consent_checked_at,
    createdAt: row.created_at,
  });

const isKind = (value: unknown): value is EvaluationLinkKind =>
  typeof value === 'string' && (EVALUATION_LINK_KINDS as readonly string[]).includes(value);

const LOCK_SUBJECT_SQL =
  "SELECT pg_advisory_xact_lock(hashtextextended('intelligence.evaluation-subject:' || $1::text, 0))";
const FIND_SQL = `SELECT ${COLUMNS} FROM intelligence.evaluation_links
  WHERE link_kind = $1 AND reference_id = $2`;

export function createEvaluationLinkRepository(): EvaluationLinkRepository {
  return Object.freeze<EvaluationLinkRepository>({
    async lockSubject(tx: Transaction, subjectUserId) {
      assertTransaction(tx, 'lockSubject');
      assertThat(isUuid(subjectUserId), 'lockSubject', 'subjectUserId', 'a lowercase uuid');
      await tx.query(LOCK_SUBJECT_SQL, [subjectUserId]);
    },

    async recordLink(tx: Transaction, input) {
      const operation = 'recordLink';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isKind(input.linkKind), operation, 'linkKind', 'an evaluation link kind');
      for (const field of [
        'referenceId',
        'diagnosticCaseId',
        'subjectUserId',
        'sourceEventId',
      ] as const) {
        assertThat(isUuid(input[field]), operation, field, 'a lowercase uuid');
      }
      assertThat(
        input.linkKind !== 'DIAGNOSTIC_CASE' || input.referenceId === input.diagnosticCaseId,
        operation,
        'referenceId',
        'the diagnostic case of a case link',
      );
      assertThat(isDate(input.consentCheckedAt), operation, 'consentCheckedAt', 'a valid Date');
      const inserted = (
        await write<LinkRow>(
          tx,
          `INSERT INTO intelligence.evaluation_links
             (id, link_kind, reference_id, diagnostic_case_id, subject_user_id, source_event_id,
              consent_checked_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT ON CONSTRAINT evaluation_links_reference_key DO NOTHING
           RETURNING ${COLUMNS}`,
          [
            randomUUID(),
            input.linkKind,
            input.referenceId,
            input.diagnosticCaseId,
            input.subjectUserId,
            input.sourceEventId,
            input.consentCheckedAt,
          ],
        )
      ).rows[0];
      if (inserted !== undefined) return Object.freeze({ link: toLink(inserted), created: true });
      const existing = (await tx.query<LinkRow>(FIND_SQL, [input.linkKind, input.referenceId]))
        .rows[0];
      if (existing === undefined) throw new Error(`${operation}: the existing row cannot be read`);
      return Object.freeze({ link: toLink(existing), created: false });
    },

    async findLink(tx: Transaction, linkKind, referenceId) {
      const operation = 'findLink';
      assertTransaction(tx, operation);
      assertThat(isKind(linkKind), operation, 'linkKind', 'an evaluation link kind');
      assertThat(isUuid(referenceId), operation, 'referenceId', 'a lowercase uuid');
      const row = (await tx.query<LinkRow>(FIND_SQL, [linkKind, referenceId])).rows[0];
      return row === undefined ? undefined : toLink(row);
    },

    async sourceEventsOfSubject(tx: Transaction, subjectUserId) {
      const operation = 'sourceEventsOfSubject';
      assertTransaction(tx, operation);
      assertThat(isUuid(subjectUserId), operation, 'subjectUserId', 'a lowercase uuid');
      const { rows } = await tx.query<QueryRow & { readonly source_event_id: string }>(
        `SELECT DISTINCT source_event_id FROM intelligence.evaluation_links
         WHERE subject_user_id = $1 ORDER BY source_event_id`,
        [subjectUserId],
      );
      return Object.freeze(rows.map((row) => row.source_event_id));
    },

    async deleteLinksOfSubject(tx: Transaction, subjectUserId) {
      const operation = 'deleteLinksOfSubject';
      assertTransaction(tx, operation);
      assertThat(isUuid(subjectUserId), operation, 'subjectUserId', 'a lowercase uuid');
      const result = await write(
        tx,
        'DELETE FROM intelligence.evaluation_links WHERE subject_user_id = $1',
        [subjectUserId],
      );
      return Object.freeze({ deleted: result.rowCount });
    },
  });
}

export const evaluationLinkRepository: EvaluationLinkRepository = createEvaluationLinkRepository();
