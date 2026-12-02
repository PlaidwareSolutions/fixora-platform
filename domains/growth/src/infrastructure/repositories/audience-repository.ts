import { randomUUID } from 'node:crypto';

import type { QueryRow, Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import type {
  AudienceDefinition,
  AudienceRepository,
  Segment,
} from '../../domain/aggregates/model.js';
import { GROWTH_AUDIENCE_DEFINITION_NOT_FOUND } from '../../domain/errors/growth-errors.js';
import {
  assertThat,
  isDisplayName,
  isRecord,
  isSegmentValue,
  isUuid,
} from '../../domain/value-objects/checks.js';
import {
  type SegmentAttribute,
  VALUELESS_SEGMENT_ATTRIBUTE,
  isSegmentAttribute,
} from '../../domain/value-objects/vocabulary.js';
import { assertTransaction, insertOne } from './sql.js';

/**
 * The AudienceDefinition repository (FIX-GROW-001 decisions D-1, D-7; OD-W9-07). A definition and
 * its segments are append only; a definition gains no segment once a campaign version names it
 * (`segments_definition_in_use`, a conflict). A segment's attribute must be on the founder's
 * allowlist; equipment type and past service stay refused by the schema's own named CHECK until
 * counsel answers (OD-W9-22), so this repository does not repeat the gate.
 */

const DEFINITION_COLUMNS = 'id, display_name, created_at';
const SEGMENT_COLUMNS = 'id, audience_definition_id, attribute, attribute_value, created_at';

interface DefinitionRow extends QueryRow {
  readonly id: string;
  readonly display_name: string;
  readonly created_at: Date;
}

interface SegmentRow extends QueryRow {
  readonly id: string;
  readonly audience_definition_id: string;
  readonly attribute: SegmentAttribute;
  readonly attribute_value: string | null;
  readonly created_at: Date;
}

const toDefinition = (row: DefinitionRow): AudienceDefinition =>
  Object.freeze({ id: row.id, displayName: row.display_name, createdAt: row.created_at });

const toSegment = (row: SegmentRow): Segment =>
  Object.freeze({
    id: row.id,
    audienceDefinitionId: row.audience_definition_id,
    attribute: row.attribute,
    attributeValue: row.attribute_value,
    createdAt: row.created_at,
  });

const SELECT_DEFINITION_SQL = `SELECT ${DEFINITION_COLUMNS} FROM growth.audience_definitions WHERE id = $1`;

export function createAudienceRepository(): AudienceRepository {
  return Object.freeze<AudienceRepository>({
    async createAudienceDefinition(tx: Transaction, input) {
      const operation = 'createAudienceDefinition';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isDisplayName(input.displayName), operation, 'displayName', 'a display name');
      const createdBy = input.createdByUserId ?? null;
      assertThat(createdBy === null || isUuid(createdBy), operation, 'createdByUserId', 'a uuid');
      const row = await insertOne<DefinitionRow>(
        tx,
        operation,
        `INSERT INTO growth.audience_definitions (id, display_name, created_by_user_id)
         VALUES ($1, $2, $3) RETURNING ${DEFINITION_COLUMNS}`,
        [id, input.displayName, createdBy],
      );
      return toDefinition(row);
    },

    async loadAudienceDefinition(tx: Transaction, id) {
      assertTransaction(tx, 'loadAudienceDefinition');
      assertThat(isUuid(id), 'loadAudienceDefinition', 'id', 'a lowercase uuid');
      const row = (await tx.query<DefinitionRow>(SELECT_DEFINITION_SQL, [id])).rows[0];
      return row === undefined ? undefined : toDefinition(row);
    },

    async addSegment(tx: Transaction, audienceDefinitionId, input) {
      const operation = 'addSegment';
      assertTransaction(tx, operation);
      assertThat(
        isUuid(audienceDefinitionId),
        operation,
        'audienceDefinitionId',
        'a lowercase uuid',
      );
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(
        isSegmentAttribute(input.attribute),
        operation,
        'attribute',
        'an allowlisted attribute',
      );
      assertThat(
        input.attribute === VALUELESS_SEGMENT_ATTRIBUTE
          ? input.attributeValue === null
          : isSegmentValue(input.attributeValue),
        operation,
        'attributeValue',
        'an upper-case code or a lowercase uuid, or null exactly for MARKETING_CONSENT',
      );
      const createdBy = input.createdByUserId ?? null;
      assertThat(createdBy === null || isUuid(createdBy), operation, 'createdByUserId', 'a uuid');
      const known = await tx.query(SELECT_DEFINITION_SQL, [audienceDefinitionId]);
      if (known.rows.length === 0) throw new AppError(GROWTH_AUDIENCE_DEFINITION_NOT_FOUND);
      const row = await insertOne<SegmentRow>(
        tx,
        operation,
        `INSERT INTO growth.segments
           (id, audience_definition_id, attribute, attribute_value, created_by_user_id)
         VALUES ($1, $2, $3, $4, $5) RETURNING ${SEGMENT_COLUMNS}`,
        [id, audienceDefinitionId, input.attribute, input.attributeValue, createdBy],
      );
      return toSegment(row);
    },

    async loadSegment(tx: Transaction, id) {
      assertTransaction(tx, 'loadSegment');
      assertThat(isUuid(id), 'loadSegment', 'id', 'a lowercase uuid');
      const row = (
        await tx.query<SegmentRow>(`SELECT ${SEGMENT_COLUMNS} FROM growth.segments WHERE id = $1`, [
          id,
        ])
      ).rows[0];
      return row === undefined ? undefined : toSegment(row);
    },

    async listSegments(tx: Transaction, audienceDefinitionId) {
      assertTransaction(tx, 'listSegments');
      assertThat(
        isUuid(audienceDefinitionId),
        'listSegments',
        'audienceDefinitionId',
        'a lowercase uuid',
      );
      const { rows } = await tx.query<SegmentRow>(
        `SELECT ${SEGMENT_COLUMNS} FROM growth.segments
         WHERE audience_definition_id = $1 ORDER BY created_at, id`,
        [audienceDefinitionId],
      );
      return Object.freeze(rows.map(toSegment));
    },

    async listAudienceDefinitions(tx: Transaction, limit, afterId) {
      const operation = 'listAudienceDefinitions';
      assertTransaction(tx, operation);
      assertThat(
        Number.isSafeInteger(limit) && limit >= 1 && limit <= 500,
        operation,
        'limit',
        'an integer from 1 to 500',
      );
      assertThat(
        afterId === undefined || isUuid(afterId),
        operation,
        'afterId',
        'a lowercase uuid',
      );
      const { rows } = await tx.query<DefinitionRow & { readonly in_use: boolean }>(
        `SELECT d.id, d.display_name, d.created_at,
                EXISTS (SELECT 1 FROM growth.campaign_versions v
                         WHERE v.audience_definition_id = d.id) AS in_use
           FROM growth.audience_definitions d
          WHERE $2::uuid IS NULL
             OR (d.created_at, d.id) <
                (SELECT created_at, id FROM growth.audience_definitions WHERE id = $2::uuid)
          ORDER BY d.created_at DESC, d.id DESC LIMIT $1`,
        [limit, afterId ?? null],
      );
      return Object.freeze(
        rows.map((row) => Object.freeze({ ...toDefinition(row), inUse: row.in_use })),
      );
    },
  });
}

export const audienceRepository: AudienceRepository = createAudienceRepository();
