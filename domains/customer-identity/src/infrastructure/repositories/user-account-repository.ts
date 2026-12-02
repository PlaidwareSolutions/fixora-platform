import { type AuthIdentity, isAuthIdentity } from '@fixora/platform-auth';
import {
  type QueryRow,
  type Transaction,
  MAX_VERSION,
  versionedUpdate,
} from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { isRecord } from '@fixora/shared-types';

import type {
  AuthIdentityReference,
  CommunicationPreference,
  CommunicationPreferenceInput,
  EraseOutcome,
  IdentityLinkOutcome,
  IdentityLookup,
  LockedUser,
  NewUserAccount,
  User,
  UserAccount,
  UserAccountRepository,
  UserProfile,
  UserStatus,
} from '../../domain/aggregates/user-account.js';
import { MARKETING_TOPICS } from '../../domain/aggregates/user-account-invariants.js';
import { isUserStatus } from '../../domain/aggregates/user-account.js';
import {
  IDENTITY_ALREADY_MAPPED,
  IDENTITY_USER_ERASED,
  IDENTITY_USER_NOT_FOUND,
  IDENTITY_USER_VERSION_CONFLICT,
} from '../../domain/errors/identity-errors.js';
import { stateInvalid } from '../../domain/state-machines/transition.js';
import { isSnakeKey, isUuid } from '../../domain/value-objects/identifiers.js';
import {
  assertTransaction,
  assertUuid,
  lockUserForPersonalData,
  onlyRow,
  translateWriteFailure,
  write,
} from './sql.js';

/**
 * The User account repository (FIX-ID-001, decisions D7, D9, D10 and D11) over
 * `identity.users`, `identity.user_profiles`, `identity.auth_identity_references` and
 * `identity.communication_preferences`. See `UserAccountRepository` for the contract.
 */

export interface UserRow extends QueryRow {
  readonly id: string;
  readonly status: UserStatus;
  readonly status_changed_at: Date;
  readonly erased_at: Date | null;
  readonly version: number;
  readonly created_at: Date;
  readonly updated_at: Date;
}

interface ProfileRow extends QueryRow {
  readonly user_id: string;
  readonly created_at: Date;
  readonly updated_at: Date;
}

interface IdentityRow extends QueryRow {
  readonly id: string;
  readonly user_id: string;
  readonly provider: string;
  readonly subject: string;
  readonly created_at: Date;
}

interface PreferenceRow extends QueryRow {
  readonly id: string;
  readonly user_id: string;
  readonly channel: string;
  readonly topic: string;
  readonly enabled: boolean;
  readonly created_at: Date;
  readonly updated_at: Date;
}

const USER_COLUMNS = 'id, status, status_changed_at, erased_at, version, created_at, updated_at';
const PROFILE_COLUMNS = 'user_id, created_at, updated_at';
const IDENTITY_COLUMNS = 'id, user_id, provider, subject, created_at';
const PREFERENCE_COLUMNS = 'id, user_id, channel, topic, enabled, created_at, updated_at';

export const INSERT_USER_SQL = `INSERT INTO identity.users (id, status) VALUES (COALESCE($1::uuid, gen_random_uuid()), $2) RETURNING ${USER_COLUMNS}`;
export const INSERT_PROFILE_SQL = `INSERT INTO identity.user_profiles (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING`;
export const SELECT_USER_SQL = `SELECT ${USER_COLUMNS} FROM identity.users WHERE id = $1`;
export const SELECT_PROFILE_SQL = `SELECT ${PROFILE_COLUMNS} FROM identity.user_profiles WHERE user_id = $1`;
export const SELECT_IDENTITIES_SQL = `SELECT ${IDENTITY_COLUMNS} FROM identity.auth_identity_references WHERE user_id = $1 ORDER BY created_at, id`;
export const SELECT_PREFERENCES_SQL = `SELECT ${PREFERENCE_COLUMNS} FROM identity.communication_preferences WHERE user_id = $1 ORDER BY channel, topic`;
export const UPDATE_USER_SQL =
  'UPDATE identity.users SET status = $3, status_changed_at = CASE WHEN status = $3 THEN status_changed_at ELSE now() END, updated_at = now(), version = version + 1 WHERE id = $1 AND version = $2 AND erased_at IS NULL RETURNING version';
export const SELECT_USER_VERSION_SQL = 'SELECT version FROM identity.users WHERE id = $1';
export const SELECT_MAPPING_SQL =
  'SELECT id, user_id FROM identity.auth_identity_references WHERE provider = $1 AND subject = $2';
export const INSERT_IDENTITY_SQL =
  'INSERT INTO identity.auth_identity_references (user_id, provider, subject) VALUES ($1, $2, $3) ON CONFLICT (provider, subject) DO NOTHING RETURNING id';
export const UPSERT_PREFERENCE_SQL = `INSERT INTO identity.communication_preferences (user_id, channel, topic, enabled) VALUES ($1, $2, $3, $4) ON CONFLICT (user_id, channel, topic) DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = now() RETURNING ${PREFERENCE_COLUMNS}`;
export const SELECT_CLOSED_UNERASED_SQL =
  "SELECT id, status_changed_at FROM identity.users WHERE status = 'CLOSED' AND erased_at IS NULL AND status_changed_at <= $1 ORDER BY status_changed_at, id LIMIT $2";
export const LOCK_USER_FOR_ERASE_SQL =
  'SELECT erased_at IS NOT NULL AS erased FROM identity.users WHERE id = $1 FOR UPDATE';
const LOCK_USERS_COLUMNS =
  'id, status, erased_at IS NOT NULL AS erased, version FROM identity.users WHERE id = ANY($1::uuid[]) ORDER BY id';
export const LOCK_USERS_FOR_CHANGE_SQL = `SELECT ${LOCK_USERS_COLUMNS} FOR NO KEY UPDATE`;
export const LOCK_USERS_FOR_SHARE_SQL = `SELECT ${LOCK_USERS_COLUMNS} FOR SHARE`;
export const DISABLE_MARKETING_SQL = `UPDATE identity.communication_preferences SET enabled = false, updated_at = now() WHERE user_id = $1 AND enabled AND topic = ANY($2::text[]) RETURNING ${PREFERENCE_COLUMNS}`;
// FIX-ENG-007 H-4 item 3: only what the person had not changed after the opt-out instant
export const DISABLE_MARKETING_AS_OF_SQL = `UPDATE identity.communication_preferences SET enabled = false, updated_at = now() WHERE user_id = $1 AND enabled AND topic = ANY($2::text[]) AND updated_at <= $3 RETURNING ${PREFERENCE_COLUMNS}`;
export const ERASE_SQL = Object.freeze([
  'DELETE FROM identity.auth_identity_references WHERE user_id = $1',
  // FIX-ID-008 (plan D-8): the contact addresses go with the account, under the ADR-0017 pass
  'DELETE FROM identity.contact_addresses WHERE user_id = $1',
  'DELETE FROM identity.communication_preferences WHERE user_id = $1',
  'DELETE FROM identity.user_profiles WHERE user_id = $1',
  'UPDATE identity.users SET erased_at = now(), updated_at = now(), version = version + 1 WHERE id = $1',
]);

/** D10: an unknown loaded status fails closed with `IDENTITY_STATE_INVALID`. */
export function toUser(row: UserRow): User {
  return Object.freeze({
    id: row.id,
    status: isUserStatus(row.status) ? row.status : stateInvalid(),
    statusChangedAt: row.status_changed_at,
    erasedAt: row.erased_at,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}

interface LockedUserRow extends QueryRow {
  readonly id: string;
  readonly status: string;
  readonly erased: boolean;
  readonly version: number;
}

/** Locks the distinct users in ascending id order (D8 lock order); every id must exist. */
async function lockUsers(
  tx: Transaction,
  sql: string,
  userIds: readonly string[],
  operation: string,
): Promise<readonly LockedUser[]> {
  assertTransaction(tx, operation);
  if (!Array.isArray(userIds) || userIds.length === 0) {
    throw new TypeError(`${operation}: userIds must be a non-empty array of uuids`);
  }
  const ids = [...new Set(userIds.map((id) => assertUuid(id, operation, 'userIds[]')))];
  const rows = (await tx.query<LockedUserRow>(sql, [ids])).rows;
  if (rows.length !== ids.length) throw new AppError(IDENTITY_USER_NOT_FOUND);
  return Object.freeze(
    rows.map((row) =>
      Object.freeze({
        id: row.id,
        status: isUserStatus(row.status) ? row.status : stateInvalid(),
        erased: row.erased,
        version: row.version,
      }),
    ),
  );
}

function toProfile(row: ProfileRow): UserProfile {
  return Object.freeze({
    userId: row.user_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}

function toIdentity(row: IdentityRow): AuthIdentityReference {
  return Object.freeze({
    id: row.id,
    userId: row.user_id,
    provider: row.provider,
    subject: row.subject,
    createdAt: row.created_at,
  });
}

function toPreference(row: PreferenceRow): CommunicationPreference {
  return Object.freeze({
    id: row.id,
    userId: row.user_id,
    channel: row.channel,
    topic: row.topic,
    enabled: row.enabled,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}

/** A `TypeError` that never repeats the provider or the subject. */
function assertIdentity(value: unknown, operation: string): AuthIdentity {
  if (!isAuthIdentity(value)) {
    throw new TypeError(
      `${operation}: identity must be a verified { provider, subject } within the platform/auth bounds`,
    );
  }
  return value;
}

async function readAccount(tx: Transaction, userId: string): Promise<UserAccount | undefined> {
  const user = (await tx.query<UserRow>(SELECT_USER_SQL, [userId])).rows[0];
  if (user === undefined) return undefined;
  const profile = (await tx.query<ProfileRow>(SELECT_PROFILE_SQL, [userId])).rows[0];
  const identities = await tx.query<IdentityRow>(SELECT_IDENTITIES_SQL, [userId]);
  const preferences = await tx.query<PreferenceRow>(SELECT_PREFERENCES_SQL, [userId]);
  return Object.freeze({
    user: toUser(user),
    profile: profile === undefined ? null : toProfile(profile),
    identities: Object.freeze(identities.rows.map(toIdentity)),
    communicationPreferences: Object.freeze(preferences.rows.map(toPreference)),
  });
}

function assertUser(value: unknown, operation: string): User {
  if (
    !isRecord(value) ||
    !isUuid(value.id) ||
    !isUserStatus(value.status) ||
    typeof value.version !== 'number' ||
    !Number.isInteger(value.version) ||
    value.version < 1 ||
    value.version > MAX_VERSION ||
    !(value.erasedAt === null || value.erasedAt instanceof Date)
  ) {
    throw new TypeError(
      `${operation}: user must be a loaded User with a uuid id, a section 5 status, an integer version and erasedAt`,
    );
  }
  return value as unknown as User;
}

export const userAccountRepository: UserAccountRepository = Object.freeze({
  async createAccount(tx: Transaction, input: NewUserAccount): Promise<UserAccount> {
    const operation = 'createAccount';
    assertTransaction(tx, operation);
    if (!isRecord(input)) throw new TypeError(`${operation}: input must be an object`);
    const id = input.id === undefined ? null : assertUuid(input.id, operation, 'input.id');
    if (!isUserStatus(input.status)) {
      throw new TypeError(`${operation}: input.status must be a specification section 5 status`);
    }
    const user = onlyRow(await write<UserRow>(tx, INSERT_USER_SQL, [id, input.status]), operation);
    await write(tx, INSERT_PROFILE_SQL, [user.id]);
    const account = await readAccount(tx, user.id);
    if (account === undefined) throw new Error(`${operation}: the new user was not readable`);
    return account;
  },

  async loadAccount(tx: Transaction, userId: string): Promise<UserAccount | undefined> {
    assertTransaction(tx, 'loadAccount');
    return readAccount(tx, assertUuid(userId, 'loadAccount', 'userId'));
  },

  async saveAccount(tx: Transaction, user: User): Promise<number> {
    const operation = 'saveAccount';
    assertTransaction(tx, operation);
    const { id, status, version, erasedAt } = assertUser(user, operation);
    if (erasedAt !== null) throw new AppError(IDENTITY_USER_ERASED);
    let outcome;
    try {
      outcome = await versionedUpdate(tx, {
        update: { sql: UPDATE_USER_SQL, params: [id, version, status] },
        current: { sql: SELECT_USER_VERSION_SQL, params: [id] },
        conflict: IDENTITY_USER_VERSION_CONFLICT,
      });
    } catch (error) {
      throw translateWriteFailure(error);
    }
    if (outcome.outcome === 'updated') return outcome.version;
    if (outcome.outcome === 'not-found') throw new AppError(IDENTITY_USER_NOT_FOUND);
    // At the expected version yet not updated: the only other condition is erased_at IS NULL.
    throw new AppError(IDENTITY_USER_ERASED);
  },

  async findUserIdByIdentity(tx: Transaction, identity: AuthIdentity): Promise<IdentityLookup> {
    const operation = 'findUserIdByIdentity';
    assertTransaction(tx, operation);
    const { provider, subject } = assertIdentity(identity, operation);
    const row = (await tx.query<IdentityRow>(SELECT_MAPPING_SQL, [provider, subject])).rows[0];
    return Object.freeze(
      row === undefined
        ? { mapped: false as const }
        : { mapped: true as const, userId: row.user_id },
    );
  },

  async addIdentityReference(
    tx: Transaction,
    userId: string,
    identity: AuthIdentity,
  ): Promise<IdentityLinkOutcome> {
    const operation = 'addIdentityReference';
    assertTransaction(tx, operation);
    assertUuid(userId, operation, 'userId');
    const { provider, subject } = assertIdentity(identity, operation);
    await lockUserForPersonalData(tx, userId);
    // Twice at most: a conflicting link can disappear between the insert and the read only when an
    // erase of its own user committed in between, and the second insert then succeeds or conflicts anew.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const inserted = await write<{ id: string }>(tx, INSERT_IDENTITY_SQL, [
        userId,
        provider,
        subject,
      ]);
      const created = inserted.rows[0];
      if (created !== undefined) return Object.freeze({ outcome: 'linked', id: created.id });
      const existing = (await tx.query<IdentityRow>(SELECT_MAPPING_SQL, [provider, subject]))
        .rows[0];
      if (existing === undefined) continue;
      if (existing.user_id !== userId) throw new AppError(IDENTITY_ALREADY_MAPPED);
      return Object.freeze({ outcome: 'already-linked', id: existing.id });
    }
    throw new Error(`${operation}: the identity link neither inserted nor found`);
  },

  async ensureProfile(tx: Transaction, userId: string): Promise<UserProfile> {
    const operation = 'ensureProfile';
    assertTransaction(tx, operation);
    assertUuid(userId, operation, 'userId');
    await lockUserForPersonalData(tx, userId);
    await write(tx, INSERT_PROFILE_SQL, [userId]);
    return toProfile(onlyRow(await tx.query<ProfileRow>(SELECT_PROFILE_SQL, [userId]), operation));
  },

  async setCommunicationPreference(
    tx: Transaction,
    userId: string,
    input: CommunicationPreferenceInput,
  ): Promise<CommunicationPreference> {
    const operation = 'setCommunicationPreference';
    assertTransaction(tx, operation);
    assertUuid(userId, operation, 'userId');
    if (
      !isRecord(input) ||
      !isSnakeKey(input.channel) ||
      !isSnakeKey(input.topic) ||
      typeof input.enabled !== 'boolean'
    ) {
      throw new TypeError(
        `${operation}: input must be { channel, topic, enabled } with snake_case keys and a boolean`,
      );
    }
    await lockUserForPersonalData(tx, userId);
    const result = await write<PreferenceRow>(tx, UPSERT_PREFERENCE_SQL, [
      userId,
      input.channel,
      input.topic,
      input.enabled,
    ]);
    return toPreference(onlyRow(result, operation));
  },

  async listClosedUnerasedUsers(
    tx: Transaction,
    closedBefore: Date,
    limit: number,
  ): Promise<readonly { readonly userId: string; readonly closedAt: Date }[]> {
    const operation = 'listClosedUnerasedUsers';
    assertTransaction(tx, operation);
    if (!(closedBefore instanceof Date) || !Number.isFinite(closedBefore.getTime())) {
      throw new TypeError(`${operation}: closedBefore must be a valid Date`);
    }
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) {
      throw new TypeError(`${operation}: limit must be an integer from 1 to 1000`);
    }
    const result = await tx.query<{ id: string; status_changed_at: Date }>(
      SELECT_CLOSED_UNERASED_SQL,
      [closedBefore.toISOString(), limit],
    );
    return Object.freeze(
      result.rows.map((row) => Object.freeze({ userId: row.id, closedAt: row.status_changed_at })),
    );
  },

  async erasePersonalData(tx: Transaction, userId: string): Promise<EraseOutcome> {
    const operation = 'erasePersonalData';
    assertTransaction(tx, operation);
    assertUuid(userId, operation, 'userId');
    const locked = (await tx.query<{ erased: boolean }>(LOCK_USER_FOR_ERASE_SQL, [userId])).rows[0];
    if (locked === undefined) return 'not-found';
    if (locked.erased) return 'already-erased';
    for (const sql of ERASE_SQL) await write(tx, sql, [userId]);
    return 'erased';
  },

  lockUsersForChange(tx: Transaction, userIds: readonly string[]): Promise<readonly LockedUser[]> {
    return lockUsers(tx, LOCK_USERS_FOR_CHANGE_SQL, userIds, 'lockUsersForChange');
  },

  lockUsersForShare(tx: Transaction, userIds: readonly string[]): Promise<readonly LockedUser[]> {
    return lockUsers(tx, LOCK_USERS_FOR_SHARE_SQL, userIds, 'lockUsersForShare');
  },

  async disableMarketingPreferences(
    tx: Transaction,
    userId: string,
    asOf?: Date,
  ): Promise<readonly CommunicationPreference[]> {
    const operation = 'disableMarketingPreferences';
    assertTransaction(tx, operation);
    assertUuid(userId, operation, 'userId');
    if (asOf !== undefined && (!(asOf instanceof Date) || Number.isNaN(asOf.getTime()))) {
      throw new TypeError(`${operation}: asOf must be a valid Date when given`);
    }
    const result =
      asOf === undefined
        ? await write<PreferenceRow>(tx, DISABLE_MARKETING_SQL, [userId, MARKETING_TOPICS])
        : await write<PreferenceRow>(tx, DISABLE_MARKETING_AS_OF_SQL, [
            userId,
            MARKETING_TOPICS,
            asOf,
          ]);
    return Object.freeze(
      result.rows
        .map(toPreference)
        .sort((a, b) =>
          a.channel === b.channel
            ? a.topic < b.topic
              ? -1
              : a.topic > b.topic
                ? 1
                : 0
            : a.channel < b.channel
              ? -1
              : 1,
        ),
    );
  },
});
