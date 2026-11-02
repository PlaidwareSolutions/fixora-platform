import {
  type QueryRow,
  type Transaction,
  MAX_VERSION,
  versionedUpdate,
} from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { isRecord } from '@fixora/shared-types';

import type {
  EndMembershipOutcome,
  Household,
  HouseholdAggregate,
  HouseholdInvitation,
  HouseholdInvitationState,
  HouseholdMember,
  HouseholdRepository,
  HouseholdRole,
  InvitationStatus,
  MembershipOutcome,
  NewHouseholdInvitation,
  NewHouseholdMember,
  PromotionCandidate,
} from '../../domain/aggregates/household.js';
import { isHouseholdRole, isInvitationStatus } from '../../domain/aggregates/household.js';
import {
  IDENTITY_HOUSEHOLD_NOT_FOUND,
  IDENTITY_HOUSEHOLD_VERSION_CONFLICT,
} from '../../domain/errors/identity-errors.js';
import { stateInvalid } from '../../domain/state-machines/transition.js';
import { isUuid } from '../../domain/value-objects/identifiers.js';
import { assertTransaction, assertUuid, onlyRow, translateWriteFailure, write } from './sql.js';

/**
 * The Household repository (FIX-ID-001, decisions D5, D6 and D11) over `identity.households`,
 * `identity.household_members` and `identity.household_invitations`. See `HouseholdRepository`.
 */

interface HouseholdRow extends QueryRow {
  readonly id: string;
  readonly version: number;
  readonly created_at: Date;
  readonly updated_at: Date;
}

export interface MemberRow extends QueryRow {
  readonly id: string;
  readonly household_id: string;
  readonly user_id: string;
  readonly household_role: HouseholdRole;
  readonly started_at: Date;
  readonly ended_at: Date | null;
  readonly created_at: Date;
  readonly updated_at: Date;
}

export interface InvitationRow extends QueryRow {
  readonly id: string;
  readonly household_id: string;
  readonly invited_by_user_id: string;
  readonly status: InvitationStatus;
  readonly expires_at: Date | null;
  readonly sent_at: Date | null;
  readonly accepted_at: Date | null;
  readonly accepted_by_user_id: string | null;
  readonly revoked_at: Date | null;
  readonly created_at: Date;
  readonly updated_at: Date;
}

const HOUSEHOLD_COLUMNS = 'id, version, created_at, updated_at';
const MEMBER_COLUMNS =
  'id, household_id, user_id, household_role, started_at, ended_at, created_at, updated_at';
const INVITATION_COLUMNS =
  'id, household_id, invited_by_user_id, status, expires_at, sent_at, accepted_at, accepted_by_user_id, revoked_at, created_at, updated_at';

export const INSERT_HOUSEHOLD_SQL = `INSERT INTO identity.households (id) VALUES (COALESCE($1::uuid, gen_random_uuid())) RETURNING ${HOUSEHOLD_COLUMNS}`;
export const SELECT_HOUSEHOLD_SQL = `SELECT ${HOUSEHOLD_COLUMNS} FROM identity.households WHERE id = $1`;
export const SELECT_MEMBERS_SQL = `SELECT ${MEMBER_COLUMNS} FROM identity.household_members WHERE household_id = $1 ORDER BY started_at, id`;
export const SELECT_INVITATIONS_SQL = `SELECT ${INVITATION_COLUMNS} FROM identity.household_invitations WHERE household_id = $1 ORDER BY created_at, id`;
export const UPDATE_HOUSEHOLD_SQL =
  'UPDATE identity.households SET updated_at = now(), version = version + 1 WHERE id = $1 AND version = $2 RETURNING version';
export const SELECT_HOUSEHOLD_VERSION_SQL = 'SELECT version FROM identity.households WHERE id = $1';
export const INSERT_MEMBER_SQL =
  'INSERT INTO identity.household_members (household_id, user_id, household_role) VALUES ($1, $2, $3) ON CONFLICT (household_id, user_id) WHERE ended_at IS NULL DO NOTHING RETURNING id';
export const SELECT_ACTIVE_MEMBER_SQL =
  'SELECT id FROM identity.household_members WHERE household_id = $1 AND user_id = $2 AND ended_at IS NULL';
// now() is the ending transaction's start, which can predate a membership another transaction
// committed since; GREATEST keeps household_members_ended_at_check true for that membership.
export const END_MEMBER_SQL =
  'UPDATE identity.household_members SET ended_at = GREATEST(now(), started_at), updated_at = now() WHERE id = $1 AND ended_at IS NULL RETURNING id';
export const SELECT_MEMBER_SQL = 'SELECT id FROM identity.household_members WHERE id = $1';
export const INSERT_INVITATION_SQL = `INSERT INTO identity.household_invitations (household_id, invited_by_user_id, status, expires_at) VALUES ($1, $2, 'CREATED', $3) RETURNING ${INVITATION_COLUMNS}`;
export const UPDATE_INVITATION_SQL = `UPDATE identity.household_invitations SET status = $2, expires_at = $3, sent_at = $4, accepted_at = $5, accepted_by_user_id = $6, revoked_at = $7, updated_at = now() WHERE id = $1 RETURNING ${INVITATION_COLUMNS}`;

export const PROMOTE_MEMBER_SQL =
  "UPDATE identity.household_members SET household_role = 'owner', updated_at = now() WHERE id = $1 AND ended_at IS NULL AND household_role = 'member' RETURNING id";
export const SELECT_ACTIVE_HOUSEHOLDS_OF_USER_SQL =
  'SELECT DISTINCT household_id FROM identity.household_members WHERE user_id = $1 AND ended_at IS NULL ORDER BY household_id';
// started_at as exact integer microseconds since the epoch: extract returns numeric (PostgreSQL 14+)
export const SELECT_PROMOTION_CANDIDATES_SQL =
  'SELECT id, user_id, household_role, (extract(epoch FROM started_at) * 1000000)::bigint::text AS started_at_micros FROM identity.household_members WHERE household_id = $1 AND ended_at IS NULL ORDER BY started_at, id';

interface CandidateRow extends QueryRow {
  readonly id: string;
  readonly user_id: string;
  readonly household_role: string;
  readonly started_at_micros: string;
}

function toHousehold(row: HouseholdRow): Household {
  return Object.freeze({
    id: row.id,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}

/** D10: an unknown loaded household role fails closed with `IDENTITY_STATE_INVALID`. */
export function toMember(row: MemberRow): HouseholdMember {
  return Object.freeze({
    id: row.id,
    householdId: row.household_id,
    userId: row.user_id,
    householdRole: isHouseholdRole(row.household_role) ? row.household_role : stateInvalid(),
    startedAt: row.started_at,
    endedAt: row.ended_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}

/** D10: an unknown loaded invitation status fails closed with `IDENTITY_STATE_INVALID`. */
export function toInvitation(row: InvitationRow): HouseholdInvitation {
  return Object.freeze({
    id: row.id,
    householdId: row.household_id,
    invitedByUserId: row.invited_by_user_id,
    status: isInvitationStatus(row.status) ? row.status : stateInvalid(),
    expiresAt: row.expires_at,
    sentAt: row.sent_at,
    acceptedAt: row.accepted_at,
    acceptedByUserId: row.accepted_by_user_id,
    revokedAt: row.revoked_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}

function isOptionalDate(value: unknown): value is Date | null {
  return value === null || (value instanceof Date && !Number.isNaN(value.getTime()));
}

function assertHousehold(value: unknown, operation: string): Household {
  if (
    !isRecord(value) ||
    !isUuid(value.id) ||
    typeof value.version !== 'number' ||
    !Number.isInteger(value.version) ||
    value.version < 1 ||
    value.version > MAX_VERSION
  ) {
    throw new TypeError(
      `${operation}: household must be a loaded Household with a uuid id and an integer version`,
    );
  }
  return value as unknown as Household;
}

function assertInvitationState(value: unknown, operation: string): HouseholdInvitationState {
  if (
    !isRecord(value) ||
    !isUuid(value.id) ||
    !isInvitationStatus(value.status) ||
    !isOptionalDate(value.expiresAt) ||
    !isOptionalDate(value.sentAt) ||
    !isOptionalDate(value.acceptedAt) ||
    !(value.acceptedByUserId === null || isUuid(value.acceptedByUserId)) ||
    !isOptionalDate(value.revokedAt)
  ) {
    throw new TypeError(
      `${operation}: state must carry a uuid id, a section 5 invitation status, nullable dates and a nullable uuid acceptedByUserId`,
    );
  }
  return value as unknown as HouseholdInvitationState;
}

export const householdRepository: HouseholdRepository = Object.freeze({
  async createHousehold(tx: Transaction, input: { readonly id?: string } = {}): Promise<Household> {
    const operation = 'createHousehold';
    assertTransaction(tx, operation);
    if (!isRecord(input)) throw new TypeError(`${operation}: input must be an object`);
    const id = input.id === undefined ? null : assertUuid(input.id, operation, 'input.id');
    return toHousehold(
      onlyRow(await write<HouseholdRow>(tx, INSERT_HOUSEHOLD_SQL, [id]), operation),
    );
  },

  async loadHousehold(
    tx: Transaction,
    householdId: string,
  ): Promise<HouseholdAggregate | undefined> {
    const operation = 'loadHousehold';
    assertTransaction(tx, operation);
    assertUuid(householdId, operation, 'householdId');
    const household = (await tx.query<HouseholdRow>(SELECT_HOUSEHOLD_SQL, [householdId])).rows[0];
    if (household === undefined) return undefined;
    const members = await tx.query<MemberRow>(SELECT_MEMBERS_SQL, [householdId]);
    const invitations = await tx.query<InvitationRow>(SELECT_INVITATIONS_SQL, [householdId]);
    return Object.freeze({
      household: toHousehold(household),
      members: Object.freeze(members.rows.map(toMember)),
      invitations: Object.freeze(invitations.rows.map(toInvitation)),
    });
  },

  async saveHousehold(tx: Transaction, household: Household): Promise<number> {
    const operation = 'saveHousehold';
    assertTransaction(tx, operation);
    const { id, version } = assertHousehold(household, operation);
    let outcome;
    try {
      outcome = await versionedUpdate(tx, {
        update: { sql: UPDATE_HOUSEHOLD_SQL, params: [id, version] },
        current: { sql: SELECT_HOUSEHOLD_VERSION_SQL, params: [id] },
        conflict: IDENTITY_HOUSEHOLD_VERSION_CONFLICT,
      });
    } catch (error) {
      throw translateWriteFailure(error);
    }
    if (outcome.outcome === 'updated') return outcome.version;
    if (outcome.outcome === 'not-found') throw new AppError(IDENTITY_HOUSEHOLD_NOT_FOUND);
    throw new Error(
      `${operation}: the update has no condition besides the version, yet did not apply`,
    );
  },

  async addMember(tx: Transaction, input: NewHouseholdMember): Promise<MembershipOutcome> {
    const operation = 'addMember';
    assertTransaction(tx, operation);
    if (!isRecord(input)) throw new TypeError(`${operation}: input must be an object`);
    const householdId = assertUuid(input.householdId, operation, 'input.householdId');
    const userId = assertUuid(input.userId, operation, 'input.userId');
    if (!isHouseholdRole(input.householdRole)) {
      throw new TypeError(
        `${operation}: input.householdRole must be an ADR-0012 R20 household role`,
      );
    }
    // Twice at most: the active membership the insert conflicted with can end before the read.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const inserted = await write<{ id: string }>(tx, INSERT_MEMBER_SQL, [
        householdId,
        userId,
        input.householdRole,
      ]);
      const created = inserted.rows[0];
      if (created !== undefined) return Object.freeze({ outcome: 'added', id: created.id });
      const active = (
        await tx.query<{ id: string }>(SELECT_ACTIVE_MEMBER_SQL, [householdId, userId])
      ).rows[0];
      if (active !== undefined) return Object.freeze({ outcome: 'already-active', id: active.id });
    }
    throw new Error(`${operation}: the membership neither inserted nor found`);
  },

  async endMembership(tx: Transaction, memberId: string): Promise<EndMembershipOutcome> {
    const operation = 'endMembership';
    assertTransaction(tx, operation);
    assertUuid(memberId, operation, 'memberId');
    if ((await write(tx, END_MEMBER_SQL, [memberId])).rowCount === 1) return 'ended';
    const exists = (await tx.query(SELECT_MEMBER_SQL, [memberId])).rows.length > 0;
    return exists ? 'already-ended' : 'not-found';
  },

  async addInvitation(
    tx: Transaction,
    input: NewHouseholdInvitation,
  ): Promise<HouseholdInvitation> {
    const operation = 'addInvitation';
    assertTransaction(tx, operation);
    if (!isRecord(input)) throw new TypeError(`${operation}: input must be an object`);
    const householdId = assertUuid(input.householdId, operation, 'input.householdId');
    const invitedBy = assertUuid(input.invitedByUserId, operation, 'input.invitedByUserId');
    const expiresAt = input.expiresAt ?? null;
    if (!isOptionalDate(expiresAt)) {
      throw new TypeError(`${operation}: input.expiresAt must be a valid Date when given`);
    }
    const result = await write<InvitationRow>(tx, INSERT_INVITATION_SQL, [
      householdId,
      invitedBy,
      expiresAt,
    ]);
    return toInvitation(onlyRow(result, operation));
  },

  async saveInvitation(
    tx: Transaction,
    state: HouseholdInvitationState,
  ): Promise<HouseholdInvitation | undefined> {
    const operation = 'saveInvitation';
    assertTransaction(tx, operation);
    const valid = assertInvitationState(state, operation);
    const result = await write<InvitationRow>(tx, UPDATE_INVITATION_SQL, [
      valid.id,
      valid.status,
      valid.expiresAt,
      valid.sentAt,
      valid.acceptedAt,
      valid.acceptedByUserId,
      valid.revokedAt,
    ]);
    const row = result.rows[0];
    return row === undefined ? undefined : toInvitation(row);
  },

  async promoteMemberToOwner(
    tx: Transaction,
    memberId: string,
  ): Promise<'promoted' | 'not-promotable'> {
    const operation = 'promoteMemberToOwner';
    assertTransaction(tx, operation);
    assertUuid(memberId, operation, 'memberId');
    const result = await write(tx, PROMOTE_MEMBER_SQL, [memberId]);
    return result.rowCount === 1 ? 'promoted' : 'not-promotable';
  },

  async listActiveHouseholdsOfUser(tx: Transaction, userId: string): Promise<readonly string[]> {
    const operation = 'listActiveHouseholdsOfUser';
    assertTransaction(tx, operation);
    assertUuid(userId, operation, 'userId');
    const result = await tx.query<{ household_id: string }>(SELECT_ACTIVE_HOUSEHOLDS_OF_USER_SQL, [
      userId,
    ]);
    return Object.freeze(result.rows.map((row) => row.household_id));
  },

  async listPromotionCandidates(
    tx: Transaction,
    householdId: string,
  ): Promise<readonly PromotionCandidate[]> {
    const operation = 'listPromotionCandidates';
    assertTransaction(tx, operation);
    assertUuid(householdId, operation, 'householdId');
    const result = await tx.query<CandidateRow>(SELECT_PROMOTION_CANDIDATES_SQL, [householdId]);
    return Object.freeze(
      result.rows.map((row) =>
        Object.freeze({
          id: row.id,
          userId: row.user_id,
          householdRole: isHouseholdRole(row.household_role) ? row.household_role : stateInvalid(),
          startedAtMicros: BigInt(row.started_at_micros),
        }),
      ),
    );
  },
});
