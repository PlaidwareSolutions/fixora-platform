import type { QueryRow, Transaction } from '@fixora/platform-database';
import { isRecord } from '@fixora/shared-types';

import type {
  Grantee,
  GranteeType,
  GrantOutcome,
  NewPropertyAccessGrant,
  PropertyAccessGrant,
  PropertyAccessRepository,
  RevokeOutcome,
} from '../../domain/aggregates/property-access.js';
import { stateInvalid } from '../../domain/state-machines/transition.js';
import { isUuid } from '../../domain/value-objects/identifiers.js';
import { assertTransaction, assertUuid, write } from './sql.js';

/**
 * The Property access repository (FIX-ID-001, decisions D5, D6 and D11) over
 * `identity.property_access_grants`. See `PropertyAccessRepository`.
 */

export interface GrantRow extends QueryRow {
  readonly id: string;
  readonly property_id: string;
  readonly grantee_type: GranteeType;
  readonly household_id: string | null;
  readonly user_id: string | null;
  readonly granted_at: Date;
  readonly revoked_at: Date | null;
  readonly created_at: Date;
  readonly updated_at: Date;
}

const GRANT_COLUMNS =
  'id, property_id, grantee_type, household_id, user_id, granted_at, revoked_at, created_at, updated_at';

export const INSERT_GRANT_SQL =
  'INSERT INTO identity.property_access_grants (property_id, grantee_type, household_id, user_id) VALUES ($1, $2, $3, $4) ON CONFLICT (property_id, household_id, user_id) WHERE revoked_at IS NULL DO NOTHING RETURNING id';
export const SELECT_ACTIVE_GRANT_SQL =
  'SELECT id FROM identity.property_access_grants WHERE property_id = $1 AND household_id IS NOT DISTINCT FROM $2 AND user_id IS NOT DISTINCT FROM $3 AND revoked_at IS NULL';
export const SELECT_LATEST_GRANT_SQL =
  'SELECT id FROM identity.property_access_grants WHERE property_id = $1 AND household_id IS NOT DISTINCT FROM $2 AND user_id IS NOT DISTINCT FROM $3 ORDER BY (revoked_at IS NULL) DESC, granted_at DESC, id LIMIT 1';
/**
 * Every grant to a household takes this lock on the home and the household first, until its transaction
 * ends, so two of them are judged one after the other: the next one reads what the one before
 * committed (READ COMMITTED: each statement takes a fresh snapshot). Other homes do not wait.
 */
export const LOCK_HOME_GRANTS_SQL =
  "SELECT pg_advisory_xact_lock(hashtextextended('identity.property_access:' || $1 || ':' || $2, 0))";
// now() is the revoking transaction's start, which can predate a grant another transaction
// committed since; GREATEST keeps property_access_grants_revoked_at_check true for that grant.
export const REVOKE_GRANT_SQL =
  'UPDATE identity.property_access_grants SET revoked_at = GREATEST(now(), granted_at), updated_at = now() WHERE id = $1 AND revoked_at IS NULL RETURNING id';
export const SELECT_GRANT_SQL = `SELECT ${GRANT_COLUMNS} FROM identity.property_access_grants WHERE id = $1`;
export const SELECT_ACTIVE_GRANTS_SQL = `SELECT ${GRANT_COLUMNS} FROM identity.property_access_grants WHERE property_id = $1 AND revoked_at IS NULL ORDER BY granted_at, id`;

/**
 * D10: an unknown grantee type, or a row whose filled column is not its type's
 * (`property_access_grants_grantee_check`), fails closed with `IDENTITY_STATE_INVALID`.
 */
export function toGrant(row: GrantRow): PropertyAccessGrant {
  let grantee: Grantee;
  if (row.grantee_type === 'household' && row.household_id !== null) {
    grantee = { type: 'household', householdId: row.household_id };
  } else if (row.grantee_type === 'user' && row.user_id !== null) {
    grantee = { type: 'user', userId: row.user_id };
  } else {
    return stateInvalid();
  }
  return Object.freeze({
    id: row.id,
    propertyId: row.property_id,
    grantee: Object.freeze(grantee),
    grantedAt: row.granted_at,
    revokedAt: row.revoked_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}

/** The grantee columns: exactly one filled, as `property_access_grants_grantee_check` requires. */
function granteeColumns(
  value: unknown,
  operation: string,
): readonly [GranteeType, string | null, string | null] {
  if (isRecord(value) && value.type === 'household' && isUuid(value.householdId)) {
    return ['household', value.householdId, null];
  }
  if (isRecord(value) && value.type === 'user' && isUuid(value.userId)) {
    return ['user', null, value.userId];
  }
  throw new TypeError(
    `${operation}: input.grantee must be { type: 'household', householdId } or { type: 'user', userId } with a uuid`,
  );
}

async function latestGrantId(
  tx: Transaction,
  key: readonly [string, string | null, string | null],
): Promise<string | undefined> {
  return (await tx.query<{ id: string }>(SELECT_LATEST_GRANT_SQL, key)).rows[0]?.id;
}

export const propertyAccessRepository: PropertyAccessRepository = Object.freeze({
  async grantAccess(tx: Transaction, input: NewPropertyAccessGrant): Promise<GrantOutcome> {
    const operation = 'grantAccess';
    assertTransaction(tx, operation);
    if (!isRecord(input)) throw new TypeError(`${operation}: input must be an object`);
    const propertyId = assertUuid(input.propertyId, operation, 'input.propertyId');
    const [granteeType, householdId, userId] = granteeColumns(input.grantee, operation);
    if (householdId !== null) {
      await tx.query(LOCK_HOME_GRANTS_SQL, [propertyId, householdId]);
      if (input.onlyIfNeverDecided === true) {
        const decided = await latestGrantId(tx, [propertyId, householdId, null]);
        if (decided !== undefined)
          return Object.freeze({ outcome: 'already-decided', id: decided });
      }
    }
    // Twice at most: the active grant the insert conflicted with can be revoked before the read.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const inserted = await write<{ id: string }>(tx, INSERT_GRANT_SQL, [
        propertyId,
        granteeType,
        householdId,
        userId,
      ]);
      const created = inserted.rows[0];
      if (created !== undefined) return Object.freeze({ outcome: 'granted', id: created.id });
      const active = (
        await tx.query<{ id: string }>(SELECT_ACTIVE_GRANT_SQL, [propertyId, householdId, userId])
      ).rows[0];
      if (active !== undefined) return Object.freeze({ outcome: 'already-active', id: active.id });
    }
    throw new Error(`${operation}: the grant neither inserted nor found`);
  },

  async revokeAccess(tx: Transaction, grantId: string): Promise<RevokeOutcome> {
    const operation = 'revokeAccess';
    assertTransaction(tx, operation);
    assertUuid(grantId, operation, 'grantId');
    if ((await write(tx, REVOKE_GRANT_SQL, [grantId])).rowCount === 1) return 'revoked';
    const exists = (await tx.query(SELECT_GRANT_SQL, [grantId])).rows.length > 0;
    return exists ? 'already-revoked' : 'not-found';
  },

  async findLatestGrant(
    tx: Transaction,
    propertyId: string,
    grantee: Grantee,
  ): Promise<string | undefined> {
    const operation = 'findLatestGrant';
    assertTransaction(tx, operation);
    assertUuid(propertyId, operation, 'propertyId');
    const [, householdId, userId] = granteeColumns(grantee, operation);
    return latestGrantId(tx, [propertyId, householdId, userId]);
  },

  async loadGrant(tx: Transaction, grantId: string): Promise<PropertyAccessGrant | undefined> {
    assertTransaction(tx, 'loadGrant');
    assertUuid(grantId, 'loadGrant', 'grantId');
    const row = (await tx.query<GrantRow>(SELECT_GRANT_SQL, [grantId])).rows[0];
    return row === undefined ? undefined : toGrant(row);
  },

  async listActiveGrants(
    tx: Transaction,
    propertyId: string,
  ): Promise<readonly PropertyAccessGrant[]> {
    assertTransaction(tx, 'listActiveGrants');
    assertUuid(propertyId, 'listActiveGrants', 'propertyId');
    const result = await tx.query<GrantRow>(SELECT_ACTIVE_GRANTS_SQL, [propertyId]);
    return Object.freeze(result.rows.map(toGrant));
  },
});
