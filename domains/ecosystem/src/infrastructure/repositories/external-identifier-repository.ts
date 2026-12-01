import { randomUUID } from 'node:crypto';

import type { QueryRow, Transaction } from '@fixora/platform-database';

import type {
  ExternalIdentifier,
  ExternalIdentifierRepository,
} from '../../domain/aggregates/model.js';
import {
  assertThat,
  isDate,
  isExternalToken,
  isLabel,
  isRecord,
  isUuid,
} from '../../domain/value-objects/checks.js';
import {
  type ExternalSubjectType,
  isExternalSubjectType,
} from '../../domain/value-objects/vocabulary.js';
import { assertTransaction, insertOne, write } from './sql.js';

/**
 * The ExternalIdentifier repository (FIX-ECO-001 decisions D-1, D-11; invariant 2; OD-W10-04 A).
 * A partner system's id for one of Ecosystem's own records (the partner, or one of its
 * organizations), kept with its source, source version and sync time. An external id maps once per
 * partner and source (`ECOSYSTEM_WRITE_CONFLICT` otherwise). No record of another domain can be
 * mapped: there is no column for it. A re-sync moves the source version only with a strictly later
 * sync time; an equal or older one is reported `applied: false` and writes nothing.
 */

const COLUMNS = `id, partner_id, external_source, external_id, source_version, last_synced_at,
  subject_type, partner_organization_id, created_at, updated_at`;

interface IdentifierRow extends QueryRow {
  readonly id: string;
  readonly partner_id: string;
  readonly external_source: string;
  readonly external_id: string;
  readonly source_version: string;
  readonly last_synced_at: Date;
  readonly subject_type: ExternalSubjectType;
  readonly partner_organization_id: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
}

const toIdentifier = (row: IdentifierRow): ExternalIdentifier =>
  Object.freeze({
    id: row.id,
    partnerId: row.partner_id,
    externalSource: row.external_source,
    externalId: row.external_id,
    sourceVersion: row.source_version,
    lastSyncedAt: row.last_synced_at,
    subjectType: row.subject_type,
    partnerOrganizationId: row.partner_organization_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });

const SELECT_SQL = `SELECT ${COLUMNS} FROM ecosystem.external_identifiers WHERE id = $1`;

export function createExternalIdentifierRepository(): ExternalIdentifierRepository {
  return Object.freeze<ExternalIdentifierRepository>({
    async mapExternalIdentifier(tx: Transaction, input) {
      const operation = 'mapExternalIdentifier';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isUuid(input.partnerId), operation, 'partnerId', 'a lowercase uuid');
      assertThat(isLabel(input.externalSource), operation, 'externalSource', 'a provider label');
      assertThat(isExternalToken(input.externalId), operation, 'externalId', 'an external token');
      assertThat(
        isExternalToken(input.sourceVersion),
        operation,
        'sourceVersion',
        'an external token',
      );
      assertThat(isDate(input.lastSyncedAt), operation, 'lastSyncedAt', 'a valid Date');
      assertThat(
        isExternalSubjectType(input.subjectType),
        operation,
        'subjectType',
        'PARTNER or PARTNER_ORGANIZATION',
      );
      assertThat(
        input.subjectType === 'PARTNER_ORGANIZATION'
          ? isUuid(input.partnerOrganizationId)
          : input.partnerOrganizationId === null,
        operation,
        'partnerOrganizationId',
        'a lowercase uuid exactly for PARTNER_ORGANIZATION',
      );
      const row = await insertOne<IdentifierRow>(
        tx,
        operation,
        `INSERT INTO ecosystem.external_identifiers
           (id, partner_id, external_source, external_id, source_version, last_synced_at,
            subject_type, partner_organization_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${COLUMNS}`,
        [
          id,
          input.partnerId,
          input.externalSource,
          input.externalId,
          input.sourceVersion,
          input.lastSyncedAt,
          input.subjectType,
          input.partnerOrganizationId,
        ],
      );
      return toIdentifier(row);
    },

    async listDuplicateMappings(tx: Transaction, query) {
      const operation = 'listDuplicateMappings';
      assertTransaction(tx, operation);
      assertThat(isRecord(query), operation, 'query', 'an object');
      assertThat(
        typeof query.limit === 'number' && Number.isSafeInteger(query.limit) && query.limit >= 1,
        operation,
        'limit',
        'a positive integer',
      );
      // FIX-ECO-004 plan D-16: one Fixora subject claimed by two external ids of one source
      const { rows } = await tx.query<{ id: string; partner_id: string }>(
        `SELECT id, partner_id FROM (
           SELECT id, partner_id, created_at, count(*) OVER (
             PARTITION BY partner_id, external_source, subject_type, partner_organization_id
           ) AS claims
           FROM ecosystem.external_identifiers
         ) mapped
         WHERE claims > 1 ORDER BY created_at, id LIMIT $1`,
        [query.limit],
      );
      return Object.freeze(
        rows.map((row) => Object.freeze({ identifierId: row.id, partnerId: row.partner_id })),
      );
    },

    async resolveExternalIdentifier(tx: Transaction, partnerId, externalSource, externalId) {
      const operation = 'resolveExternalIdentifier';
      assertTransaction(tx, operation);
      assertThat(isUuid(partnerId), operation, 'partnerId', 'a lowercase uuid');
      assertThat(isLabel(externalSource), operation, 'externalSource', 'a provider label');
      assertThat(isExternalToken(externalId), operation, 'externalId', 'an external token');
      const row = (
        await tx.query<IdentifierRow>(
          `SELECT ${COLUMNS} FROM ecosystem.external_identifiers
           WHERE partner_id = $1 AND external_source = $2 AND external_id = $3`,
          [partnerId, externalSource, externalId],
        )
      ).rows[0];
      return row === undefined ? undefined : toIdentifier(row);
    },

    async loadExternalIdentifier(tx: Transaction, id) {
      assertTransaction(tx, 'loadExternalIdentifier');
      assertThat(isUuid(id), 'loadExternalIdentifier', 'id', 'a lowercase uuid');
      const row = (
        await tx.query<IdentifierRow>(
          `SELECT ${COLUMNS} FROM ecosystem.external_identifiers WHERE id = $1`,
          [id],
        )
      ).rows[0];
      return row === undefined ? undefined : toIdentifier(row);
    },

    async recordIdentifierSync(tx: Transaction, sync) {
      const operation = 'recordIdentifierSync';
      assertTransaction(tx, operation);
      assertThat(isRecord(sync), operation, 'sync', 'an object');
      assertThat(isUuid(sync.id), operation, 'id', 'a lowercase uuid');
      assertThat(
        isExternalToken(sync.sourceVersion),
        operation,
        'sourceVersion',
        'an external token',
      );
      assertThat(isDate(sync.lastSyncedAt), operation, 'lastSyncedAt', 'a valid Date');
      const updated = (
        await write<IdentifierRow>(
          tx,
          `UPDATE ecosystem.external_identifiers
           SET source_version = $2, last_synced_at = $3, updated_at = now()
           WHERE id = $1 AND last_synced_at < $3 RETURNING ${COLUMNS}`,
          [sync.id, sync.sourceVersion, sync.lastSyncedAt],
        )
      ).rows[0];
      if (updated !== undefined)
        return Object.freeze({ applied: true, value: toIdentifier(updated) });
      const stored = (await tx.query<IdentifierRow>(SELECT_SQL, [sync.id])).rows[0];
      return stored === undefined
        ? undefined
        : Object.freeze({ applied: false, value: toIdentifier(stored) });
    },
  });
}

export const externalIdentifierRepository: ExternalIdentifierRepository =
  createExternalIdentifierRepository();
