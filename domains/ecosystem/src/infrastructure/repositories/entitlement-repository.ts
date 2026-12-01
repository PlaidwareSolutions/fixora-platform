import { randomUUID } from 'node:crypto';

import type { QueryRow, Transaction } from '@fixora/platform-database';

import type { EntitlementRepository, PartnerEntitlement } from '../../domain/aggregates/model.js';
import { ECOSYSTEM_PARTNER_ENTITLEMENT_NOT_FOUND } from '../../domain/errors/ecosystem-errors.js';
import {
  assertThat,
  isCode,
  isDate,
  isRecord,
  isUuid,
  isVersionNumber,
} from '../../domain/value-objects/checks.js';
import { type EntitlementKey, isEntitlementKey } from '../../domain/value-objects/vocabulary.js';
import { assertTransaction, insertOne, saveVersioned } from './sql.js';

/**
 * The PartnerEntitlement repository (FIX-ECO-001 decisions D-1, D-10; OD-W10-12 A: a closed list of
 * keys, deny by default; OD-W10-04 A: Ecosystem's own events only). No entitlement is seeded; at
 * most one unrevoked entitlement exists per partner and key (a second grant is
 * `ECOSYSTEM_WRITE_CONFLICT`); a revocation is a compare-and-set save written once. A re-grant
 * after a revocation is a new entitlement.
 */

const COLUMNS = `id, partner_id, entitlement_key, granted_by_user_id, grant_reason_code, granted_at,
  revoked_by_user_id, revoke_reason_code, revoked_at, version, created_at, updated_at`;

interface EntitlementRow extends QueryRow {
  readonly id: string;
  readonly partner_id: string;
  readonly entitlement_key: EntitlementKey;
  readonly granted_by_user_id: string;
  readonly grant_reason_code: string;
  readonly granted_at: Date;
  readonly revoked_by_user_id: string | null;
  readonly revoke_reason_code: string | null;
  readonly revoked_at: Date | null;
  readonly version: number;
  readonly created_at: Date;
  readonly updated_at: Date;
}

const toEntitlement = (row: EntitlementRow): PartnerEntitlement =>
  Object.freeze({
    id: row.id,
    partnerId: row.partner_id,
    entitlementKey: row.entitlement_key,
    grantedByUserId: row.granted_by_user_id,
    grantReasonCode: row.grant_reason_code,
    grantedAt: row.granted_at,
    revokedByUserId: row.revoked_by_user_id,
    revokeReasonCode: row.revoke_reason_code,
    revokedAt: row.revoked_at,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });

const SELECT_SQL = `SELECT ${COLUMNS} FROM ecosystem.partner_entitlements WHERE id = $1`;
const REVOKE_SQL = `UPDATE ecosystem.partner_entitlements SET
  revoked_by_user_id = $2, revoke_reason_code = $3, revoked_at = $4,
  updated_at = now(), version = version + 1
  WHERE id = $1 AND version = $5 RETURNING version`;
const SELECT_VERSION_SQL = 'SELECT version FROM ecosystem.partner_entitlements WHERE id = $1';

export function createEntitlementRepository(): EntitlementRepository {
  return Object.freeze<EntitlementRepository>({
    async grantEntitlement(tx: Transaction, input) {
      const operation = 'grantEntitlement';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isUuid(input.partnerId), operation, 'partnerId', 'a lowercase uuid');
      assertThat(
        isEntitlementKey(input.entitlementKey),
        operation,
        'entitlementKey',
        'an Ecosystem event type',
      );
      assertThat(isUuid(input.grantedByUserId), operation, 'grantedByUserId', 'a lowercase uuid');
      assertThat(isCode(input.grantReasonCode), operation, 'grantReasonCode', 'a code');
      assertThat(isDate(input.grantedAt), operation, 'grantedAt', 'a valid Date');
      const row = await insertOne<EntitlementRow>(
        tx,
        operation,
        `INSERT INTO ecosystem.partner_entitlements
           (id, partner_id, entitlement_key, granted_by_user_id, grant_reason_code, granted_at)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${COLUMNS}`,
        [
          id,
          input.partnerId,
          input.entitlementKey,
          input.grantedByUserId,
          input.grantReasonCode,
          input.grantedAt,
        ],
      );
      return toEntitlement(row);
    },

    async loadEntitlement(tx: Transaction, id) {
      assertTransaction(tx, 'loadEntitlement');
      assertThat(isUuid(id), 'loadEntitlement', 'id', 'a lowercase uuid');
      const row = (await tx.query<EntitlementRow>(SELECT_SQL, [id])).rows[0];
      return row === undefined ? undefined : toEntitlement(row);
    },

    async findCurrentEntitlement(tx: Transaction, partnerId, entitlementKey, options) {
      const operation = 'findCurrentEntitlement';
      assertTransaction(tx, operation);
      assertThat(isUuid(partnerId), operation, 'partnerId', 'a lowercase uuid');
      assertThat(
        isEntitlementKey(entitlementKey),
        operation,
        'entitlementKey',
        'an Ecosystem event type',
      );
      assertThat(
        options === undefined || (isRecord(options) && [undefined, 'share'].includes(options.lock)),
        operation,
        'options',
        "absent, or { lock: 'share' }",
      );
      // FIX-ECO-004 plan D-8: FOR SHARE makes a concurrent revocation wait for the caller's commit
      const lock = options?.lock === 'share' ? ' FOR SHARE' : '';
      const row = (
        await tx.query<EntitlementRow>(
          `SELECT ${COLUMNS} FROM ecosystem.partner_entitlements
           WHERE partner_id = $1 AND entitlement_key = $2 AND revoked_at IS NULL${lock}`,
          [partnerId, entitlementKey],
        )
      ).rows[0];
      return row === undefined ? undefined : toEntitlement(row);
    },

    async listEntitlements(tx: Transaction, partnerId) {
      assertTransaction(tx, 'listEntitlements');
      assertThat(isUuid(partnerId), 'listEntitlements', 'partnerId', 'a lowercase uuid');
      const { rows } = await tx.query<EntitlementRow>(
        `SELECT ${COLUMNS} FROM ecosystem.partner_entitlements
         WHERE partner_id = $1 ORDER BY granted_at, id`,
        [partnerId],
      );
      return Object.freeze(rows.map(toEntitlement));
    },

    async revokeEntitlement(tx: Transaction, revocation) {
      const operation = 'revokeEntitlement';
      assertTransaction(tx, operation);
      assertThat(isRecord(revocation), operation, 'revocation', 'an object');
      assertThat(isUuid(revocation.id), operation, 'id', 'a lowercase uuid');
      assertThat(isVersionNumber(revocation.version), operation, 'version', 'a positive integer');
      assertThat(
        isUuid(revocation.revokedByUserId),
        operation,
        'revokedByUserId',
        'a lowercase uuid',
      );
      assertThat(isCode(revocation.revokeReasonCode), operation, 'revokeReasonCode', 'a code');
      assertThat(isDate(revocation.revokedAt), operation, 'revokedAt', 'a valid Date');
      await saveVersioned(tx, {
        id: revocation.id,
        updateSql: REVOKE_SQL,
        updateParams: [
          revocation.id,
          revocation.revokedByUserId,
          revocation.revokeReasonCode,
          revocation.revokedAt,
          revocation.version,
        ],
        currentVersionSql: SELECT_VERSION_SQL,
        notFound: ECOSYSTEM_PARTNER_ENTITLEMENT_NOT_FOUND,
      });
      const row = (await tx.query<EntitlementRow>(SELECT_SQL, [revocation.id])).rows[0];
      if (row === undefined) throw new Error(`${operation}: the saved row cannot be read`);
      return toEntitlement(row);
    },
  });
}

export const entitlementRepository: EntitlementRepository = createEntitlementRepository();
