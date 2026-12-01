import { randomUUID } from 'node:crypto';

import type { QueryRow, Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import type {
  Partner,
  PartnerOrganization,
  PartnerRepository,
} from '../../domain/aggregates/model.js';
import { ECOSYSTEM_PARTNER_NOT_FOUND } from '../../domain/errors/ecosystem-errors.js';
import {
  assertThat,
  isDisplayName,
  isLabel,
  isRecord,
  isUuid,
} from '../../domain/value-objects/checks.js';
import { assertListPage, assertTransaction, insertOne, keysetAfter } from './sql.js';

/**
 * The Partner repository (FIX-ECO-001 decisions D-1, D-2, D-4, D-5). A partner and its
 * organizations are created once and never changed (specification section 7 has only
 * `CreatePartner`; the schema refuses UPDATE, DELETE and TRUNCATE), so the aggregate has no version.
 * No person, contact, agreement or status is stored (OD-W10-03 A; outline G-15).
 */

const PARTNER_COLUMNS = 'id, partner_key, display_name, created_at';
const ORGANIZATION_COLUMNS = 'id, partner_id, display_name, created_at';

interface PartnerRow extends QueryRow {
  readonly id: string;
  readonly partner_key: string;
  readonly display_name: string;
  readonly created_at: Date;
}

interface OrganizationRow extends QueryRow {
  readonly id: string;
  readonly partner_id: string;
  readonly display_name: string;
  readonly created_at: Date;
}

const toPartner = (row: PartnerRow): Partner =>
  Object.freeze({
    id: row.id,
    partnerKey: row.partner_key,
    displayName: row.display_name,
    createdAt: row.created_at,
  });

const toOrganization = (row: OrganizationRow): PartnerOrganization =>
  Object.freeze({
    id: row.id,
    partnerId: row.partner_id,
    displayName: row.display_name,
    createdAt: row.created_at,
  });

export function createPartnerRepository(): PartnerRepository {
  return Object.freeze<PartnerRepository>({
    async createPartner(tx: Transaction, input) {
      const operation = 'createPartner';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isLabel(input.partnerKey), operation, 'partnerKey', 'a provider label');
      assertThat(isDisplayName(input.displayName), operation, 'displayName', 'a one-line name');
      const row = await insertOne<PartnerRow>(
        tx,
        operation,
        `INSERT INTO ecosystem.partners (id, partner_key, display_name) VALUES ($1, $2, $3)
         RETURNING ${PARTNER_COLUMNS}`,
        [id, input.partnerKey, input.displayName],
      );
      return toPartner(row);
    },

    async loadPartner(tx: Transaction, id) {
      assertTransaction(tx, 'loadPartner');
      assertThat(isUuid(id), 'loadPartner', 'id', 'a lowercase uuid');
      const row = (
        await tx.query<PartnerRow>(
          `SELECT ${PARTNER_COLUMNS} FROM ecosystem.partners WHERE id = $1`,
          [id],
        )
      ).rows[0];
      return row === undefined ? undefined : toPartner(row);
    },

    async findPartnerByKey(tx: Transaction, partnerKey) {
      assertTransaction(tx, 'findPartnerByKey');
      assertThat(isLabel(partnerKey), 'findPartnerByKey', 'partnerKey', 'a provider label');
      const row = (
        await tx.query<PartnerRow>(
          `SELECT ${PARTNER_COLUMNS} FROM ecosystem.partners WHERE partner_key = $1`,
          [partnerKey],
        )
      ).rows[0];
      return row === undefined ? undefined : toPartner(row);
    },

    async addOrganization(tx: Transaction, partnerId, input) {
      const operation = 'addOrganization';
      assertTransaction(tx, operation);
      assertThat(isUuid(partnerId), operation, 'partnerId', 'a lowercase uuid');
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isDisplayName(input.displayName), operation, 'displayName', 'a one-line name');
      // the partner row is locked so it is known to exist for the insert
      const partner = await tx.query('SELECT id FROM ecosystem.partners WHERE id = $1 FOR SHARE', [
        partnerId,
      ]);
      if (partner.rows.length === 0) throw new AppError(ECOSYSTEM_PARTNER_NOT_FOUND);
      const row = await insertOne<OrganizationRow>(
        tx,
        operation,
        `INSERT INTO ecosystem.partner_organizations (id, partner_id, display_name)
         VALUES ($1, $2, $3) RETURNING ${ORGANIZATION_COLUMNS}`,
        [id, partnerId, input.displayName],
      );
      return toOrganization(row);
    },

    async listPartners(tx: Transaction, page) {
      const operation = 'listPartners';
      assertTransaction(tx, operation);
      assertListPage(page, operation);
      const params: (string | number)[] = [page.limit];
      let where = '';
      if (page.after !== undefined) {
        const clause = await keysetAfter(tx, 'ecosystem.partners', page.after, params);
        if (clause === undefined) return undefined;
        where = `WHERE ${clause}`;
      }
      const { rows } = await tx.query<PartnerRow>(
        `SELECT ${PARTNER_COLUMNS} FROM ecosystem.partners ${where}
         ORDER BY created_at, id LIMIT $1`,
        params,
      );
      return Object.freeze(rows.map(toPartner));
    },

    async listOrganizations(tx: Transaction, partnerId) {
      assertTransaction(tx, 'listOrganizations');
      assertThat(isUuid(partnerId), 'listOrganizations', 'partnerId', 'a lowercase uuid');
      const { rows } = await tx.query<OrganizationRow>(
        `SELECT ${ORGANIZATION_COLUMNS} FROM ecosystem.partner_organizations
         WHERE partner_id = $1 ORDER BY created_at, id`,
        [partnerId],
      );
      return Object.freeze(rows.map(toOrganization));
    },
  });
}

export const partnerRepository: PartnerRepository = createPartnerRepository();
