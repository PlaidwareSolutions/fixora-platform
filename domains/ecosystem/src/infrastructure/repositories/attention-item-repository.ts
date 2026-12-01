import { randomUUID } from 'node:crypto';

import type { QueryRow, Transaction } from '@fixora/platform-database';

import type { AttentionItem, AttentionItemRepository } from '../../domain/aggregates/model.js';
import { assertThat, isCode, isDate, isRecord, isUuid } from '../../domain/value-objects/checks.js';
import { type AttentionKind, isAttentionKind } from '../../domain/value-objects/vocabulary.js';
import { assertListPage, assertTransaction, write } from './sql.js';

/**
 * The AttentionItem repository (FIX-ECO-004 plan D-14; OD-W10-14 A): an item needing a person, at
 * most one OPEN item per kind, subject and reason (`attention_items_open_key`, partial on
 * `resolved_at IS NULL` since FIX-ECO-005 migration 0122). `raiseAttentionItem` inserts with an
 * unnamed `ON CONFLICT DO NOTHING`, so a job that finds the same thing on every run raises it once
 * while it is open and its transaction stays usable; once resolved it can be raised again. The
 * conflict target is left unnamed on purpose: it matches the open key whether it is the full index
 * of 0121 or the partial index of 0122. Deploy order: 0122 runs before this code (the list and the
 * resolution read its columns); the FIX-ECO-004 code keeps working after 0122 because its target
 * is unnamed too. Closed kinds and reason codes, ids only: no address, no partner wording, no person
 * but the resolving staff user's id. The staff list and the one resolution write are FIX-ECO-005's
 * (plan D-3, D-7, D-8).
 */

const COLUMNS = `id, kind, partner_id, integration_id, subject_id, reason_code, raised_at, created_at,
  resolved_at, resolved_by, resolution_code`;

interface AttentionRow extends QueryRow {
  readonly id: string;
  readonly kind: AttentionKind;
  readonly partner_id: string;
  readonly integration_id: string | null;
  readonly subject_id: string;
  readonly reason_code: string;
  readonly raised_at: Date;
  readonly created_at: Date;
  readonly resolved_at: Date | null;
  readonly resolved_by: string | null;
  readonly resolution_code: string | null;
}

const toItem = (row: AttentionRow): AttentionItem =>
  Object.freeze({
    id: row.id,
    kind: row.kind,
    partnerId: row.partner_id,
    integrationId: row.integration_id,
    subjectId: row.subject_id,
    reasonCode: row.reason_code,
    raisedAt: row.raised_at,
    createdAt: row.created_at,
    resolvedAt: row.resolved_at,
    resolvedBy: row.resolved_by,
    resolutionCode: row.resolution_code,
  });

export function createAttentionItemRepository(): AttentionItemRepository {
  return Object.freeze<AttentionItemRepository>({
    async raiseAttentionItem(tx: Transaction, input) {
      const operation = 'raiseAttentionItem';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isAttentionKind(input.kind), operation, 'kind', 'an attention kind');
      assertThat(isUuid(input.partnerId), operation, 'partnerId', 'a lowercase uuid');
      assertThat(
        input.integrationId === null || isUuid(input.integrationId),
        operation,
        'integrationId',
        'a lowercase uuid or null',
      );
      assertThat(isUuid(input.subjectId), operation, 'subjectId', 'a lowercase uuid');
      assertThat(isCode(input.reasonCode), operation, 'reasonCode', 'an upper-case code');
      assertThat(isDate(input.raisedAt), operation, 'raisedAt', 'a valid Date');
      const inserted = (
        await write<AttentionRow>(
          tx,
          `INSERT INTO ecosystem.attention_items
             (id, kind, partner_id, integration_id, subject_id, reason_code, raised_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT DO NOTHING
           RETURNING ${COLUMNS}`,
          [
            randomUUID(),
            input.kind,
            input.partnerId,
            input.integrationId,
            input.subjectId,
            input.reasonCode,
            input.raisedAt,
          ],
        )
      ).rows[0];
      if (inserted !== undefined) return Object.freeze({ item: toItem(inserted), raised: true });
      const open = (
        await tx.query<AttentionRow>(
          `SELECT ${COLUMNS} FROM ecosystem.attention_items WHERE kind = $1 AND subject_id = $2 AND reason_code = $3
             AND resolved_at IS NULL`,
          [input.kind, input.subjectId, input.reasonCode],
        )
      ).rows[0];
      if (open === undefined) throw new Error(`${operation}: the open item cannot be read`);
      return Object.freeze({ item: toItem(open), raised: false });
    },

    async listAttentionItems(tx: Transaction, query) {
      const operation = 'listAttentionItems';
      assertTransaction(tx, operation);
      assertThat(isRecord(query), operation, 'query', 'an object');
      assertListPage({ limit: query.limit, after: query.after }, operation);
      assertThat(
        (['OPEN', 'RESOLVED'] as readonly unknown[]).includes(query.state),
        operation,
        'state',
        'OPEN or RESOLVED',
      );
      const params: (string | number)[] = [query.limit];
      const state = query.state === 'OPEN' ? 'resolved_at IS NULL' : 'resolved_at IS NOT NULL';
      let after = '';
      if (query.after !== undefined) {
        const found = await tx.query('SELECT 1 FROM ecosystem.attention_items WHERE id = $1', [
          query.after,
        ]);
        if (found.rows.length === 0) return undefined;
        params.push(query.after);
        after = `AND (created_at, id) > ((SELECT created_at FROM ecosystem.attention_items WHERE id = $2::uuid), $2::uuid)`;
      }
      const { rows } = await tx.query<AttentionRow>(
        `SELECT ${COLUMNS} FROM ecosystem.attention_items WHERE ${state} ${after}
         ORDER BY created_at, id LIMIT $1`,
        params,
      );
      return Object.freeze(rows.map(toItem));
    },

    async resolveAttentionItem(tx: Transaction, input) {
      const operation = 'resolveAttentionItem';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isUuid(input.id), operation, 'id', 'a lowercase uuid');
      assertThat(isUuid(input.resolvedBy), operation, 'resolvedBy', 'a lowercase uuid');
      assertThat(isCode(input.resolutionCode), operation, 'resolutionCode', 'an upper-case code');
      // compare-and-set: only an open item is resolved; a concurrent second resolution waits on the
      // row lock, re-reads it resolved and updates nothing (plan D-7)
      const resolved = (
        await write<AttentionRow>(
          tx,
          `UPDATE ecosystem.attention_items
              SET resolved_at = greatest(now(), created_at), resolved_by = $2, resolution_code = $3
            WHERE id = $1 AND resolved_at IS NULL
            RETURNING ${COLUMNS}`,
          [input.id, input.resolvedBy, input.resolutionCode],
        )
      ).rows[0];
      if (resolved !== undefined)
        return Object.freeze({ outcome: 'resolved', item: toItem(resolved) });
      const found = await tx.query('SELECT 1 FROM ecosystem.attention_items WHERE id = $1', [
        input.id,
      ]);
      return Object.freeze({ outcome: found.rows.length === 0 ? 'NOT_FOUND' : 'RESOLVED' });
    },
  });
}

export const attentionItemRepository: AttentionItemRepository = createAttentionItemRepository();
