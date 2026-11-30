import { randomUUID } from 'node:crypto';

import type { QueryRow, Transaction } from '@fixora/platform-database';

import type {
  CatalogReferenceRepository,
  ExternalCatalogReference,
} from '../../domain/aggregates/model.js';
import {
  assertThat,
  isDate,
  isExternalToken,
  isLabel,
  isRecord,
  isUuid,
} from '../../domain/value-objects/checks.js';
import { assertTransaction, write } from './sql.js';

/**
 * The ExternalCatalogReference repository (FIX-ECO-001 decisions D-1, D-12; invariant 2;
 * OD-W10-05 A). A reference to an entry of a partner catalogue: source, id, version and sync time
 * only, never its content. A sync inserts the reference or moves the stored one only when it is
 * strictly later; an equal or older sync writes nothing and is reported `applied: false`.
 */

const COLUMNS = `id, partner_id, external_source, external_id, source_version, last_synced_at,
  created_at, updated_at`;

interface ReferenceRow extends QueryRow {
  readonly id: string;
  readonly partner_id: string;
  readonly external_source: string;
  readonly external_id: string;
  readonly source_version: string;
  readonly last_synced_at: Date;
  readonly created_at: Date;
  readonly updated_at: Date;
}

const toReference = (row: ReferenceRow): ExternalCatalogReference =>
  Object.freeze({
    id: row.id,
    partnerId: row.partner_id,
    externalSource: row.external_source,
    externalId: row.external_id,
    sourceVersion: row.source_version,
    lastSyncedAt: row.last_synced_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });

const FIND_SQL = `SELECT ${COLUMNS} FROM ecosystem.external_catalog_refs
  WHERE partner_id = $1 AND external_source = $2 AND external_id = $3`;

export function createCatalogReferenceRepository(): CatalogReferenceRepository {
  return Object.freeze<CatalogReferenceRepository>({
    async recordCatalogReference(tx: Transaction, input) {
      const operation = 'recordCatalogReference';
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
      const written = (
        await write<ReferenceRow>(
          tx,
          `INSERT INTO ecosystem.external_catalog_refs
             (id, partner_id, external_source, external_id, source_version, last_synced_at)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT ON CONSTRAINT external_catalog_refs_source_key DO UPDATE
             SET source_version = EXCLUDED.source_version,
                 last_synced_at = EXCLUDED.last_synced_at, updated_at = now()
             WHERE ecosystem.external_catalog_refs.last_synced_at < EXCLUDED.last_synced_at
           RETURNING ${COLUMNS}`,
          [
            id,
            input.partnerId,
            input.externalSource,
            input.externalId,
            input.sourceVersion,
            input.lastSyncedAt,
          ],
        )
      ).rows[0];
      if (written !== undefined)
        return Object.freeze({ applied: true, value: toReference(written) });
      const stored = (
        await tx.query<ReferenceRow>(FIND_SQL, [
          input.partnerId,
          input.externalSource,
          input.externalId,
        ])
      ).rows[0];
      if (stored === undefined) throw new Error(`${operation}: the stored row cannot be read`);
      return Object.freeze({ applied: false, value: toReference(stored) });
    },

    async loadCatalogReference(tx: Transaction, id) {
      assertTransaction(tx, 'loadCatalogReference');
      assertThat(isUuid(id), 'loadCatalogReference', 'id', 'a lowercase uuid');
      const row = (
        await tx.query<ReferenceRow>(
          `SELECT ${COLUMNS} FROM ecosystem.external_catalog_refs WHERE id = $1`,
          [id],
        )
      ).rows[0];
      return row === undefined ? undefined : toReference(row);
    },

    async findCatalogReference(tx: Transaction, partnerId, externalSource, externalId) {
      const operation = 'findCatalogReference';
      assertTransaction(tx, operation);
      assertThat(isUuid(partnerId), operation, 'partnerId', 'a lowercase uuid');
      assertThat(isLabel(externalSource), operation, 'externalSource', 'a provider label');
      assertThat(isExternalToken(externalId), operation, 'externalId', 'an external token');
      const row = (await tx.query<ReferenceRow>(FIND_SQL, [partnerId, externalSource, externalId]))
        .rows[0];
      return row === undefined ? undefined : toReference(row);
    },
  });
}

export const catalogReferenceRepository: CatalogReferenceRepository =
  createCatalogReferenceRepository();
