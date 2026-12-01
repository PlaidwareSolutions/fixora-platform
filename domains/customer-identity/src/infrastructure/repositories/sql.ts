import {
  DATABASE_CONSTRAINT_VIOLATION,
  DATABASE_STATEMENT_FAILED,
  type QueryParam,
  type QueryResult,
  type QueryRow,
  type Transaction,
} from '@fixora/platform-database';
import { AppError, type ErrorDefinition, isAppError } from '@fixora/platform-errors';
import { isRecord } from '@fixora/shared-types';

import {
  IDENTITY_HOUSEHOLD_OWNER_REQUIRED,
  IDENTITY_ORGANIZATION_ADMIN_REQUIRED,
  IDENTITY_ORGANIZATION_ALREADY_MEMBER,
  IDENTITY_ORGANIZATION_MEMBERSHIP_REQUIRED,
  IDENTITY_MARKETING_CONSENT_REQUIRED,
  IDENTITY_ROLE_CHANGE_ALREADY_PROPOSED,
  IDENTITY_ROLE_SCOPE_NOT_ALLOWED,
  IDENTITY_TRANSITION_NOT_ALLOWED,
  IDENTITY_USER_ERASED,
  IDENTITY_USER_NOT_FOUND,
  IDENTITY_WRITE_REJECTED,
} from '../../domain/errors/identity-errors.js';
import { isUuid } from '../../domain/value-objects/identifiers.js';

/**
 * What every Customer & Identity repository shares (FIX-ID-001, decisions D9 to D11): the
 * `Transaction` check, the uuid check, the translation of a rejected write and the user-row lock of
 * a personal-data write. Repositories name only `identity.*` tables, bind every value and log
 * nothing; the `database.transaction` summary line of FIX-DATA-003 is the record.
 */

/** A refused statement whose FIX-DATA-003 code becomes `IDENTITY_WRITE_REJECTED`. */
const REJECTED_WRITE_CODES: ReadonlySet<string> = new Set([
  DATABASE_CONSTRAINT_VIOLATION.code,
  DATABASE_STATEMENT_FAILED.code,
]);

export function assertTransaction(tx: unknown, operation: string): asserts tx is Transaction {
  if (!isRecord(tx) || typeof tx.query !== 'function') {
    throw new TypeError(`${operation}: tx must be a Transaction`);
  }
}

/** A `TypeError` naming the field and the rule, never the value. */
export function assertUuid(value: unknown, operation: string, field: string): string {
  if (!isUuid(value)) throw new TypeError(`${operation}: ${field} must be a lowercase uuid`);
  return value;
}

/**
 * The FIX-ID-003 backstop constraints of migration `0012`, and the `0006` scope check, with the
 * domain code each one means (decision D10). The names are stable: a test holds every `0012` name
 * here. Every other violation stays `IDENTITY_WRITE_REJECTED`.
 */
export const IDENTITY_CONSTRAINT_ERRORS: ReadonlyMap<string, ErrorDefinition> = new Map([
  ['users_status_transition_check', IDENTITY_TRANSITION_NOT_ALLOWED],
  ['household_invitations_status_transition_check', IDENTITY_TRANSITION_NOT_ALLOWED],
  ['household_invitations_timestamps_check', IDENTITY_TRANSITION_NOT_ALLOWED],
  ['household_members_lifecycle_check', IDENTITY_TRANSITION_NOT_ALLOWED],
  ['property_access_grants_lifecycle_check', IDENTITY_TRANSITION_NOT_ALLOWED],
  ['role_assignments_lifecycle_check', IDENTITY_TRANSITION_NOT_ALLOWED],
  ['household_members_transition_check', IDENTITY_TRANSITION_NOT_ALLOWED],
  ['household_members_owner_check', IDENTITY_HOUSEHOLD_OWNER_REQUIRED],
  ['communication_preferences_marketing_consent_check', IDENTITY_MARKETING_CONSENT_REQUIRED],
  ['role_assignments_scope_id_check', IDENTITY_ROLE_SCOPE_NOT_ALLOWED],
  // FIX-ID-007 (migration 0030)
  ['organization_invitations_status_transition_check', IDENTITY_TRANSITION_NOT_ALLOWED],
  ['organization_invitations_timestamps_check', IDENTITY_TRANSITION_NOT_ALLOWED],
  ['organization_memberships_lifecycle_check', IDENTITY_TRANSITION_NOT_ALLOWED],
  ['organization_memberships_assignment_check', IDENTITY_TRANSITION_NOT_ALLOWED],
  ['role_assignments_organization_membership_check', IDENTITY_ORGANIZATION_MEMBERSHIP_REQUIRED],
  ['organization_admin_last_check', IDENTITY_ORGANIZATION_ADMIN_REQUIRED],
  // the unique index of an active membership: a second acceptance by the same user (a race)
  ['organization_memberships_organization_id_user_id_key', IDENTITY_ORGANIZATION_ALREADY_MEMBER],
  // FIX-ID-009 (identity-role-change-requests): a second open proposal of the same change (a race).
  // role_change_requests_second_person_check is deliberately not mapped: the command refuses first,
  // so reaching the database rule is a defect and answers IDENTITY_WRITE_REJECTED
  ['role_change_requests_open_key', IDENTITY_ROLE_CHANGE_ALREADY_PROPOSED],
]);

/** The constraint PostgreSQL named, from the FIX-DATA-003 error's cause chain. */
export function violatedConstraint(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current instanceof Error; depth += 1) {
    const constraint: unknown = (current as { constraint?: unknown }).constraint;
    if (typeof constraint === 'string') return constraint;
    current = current.cause;
  }
  return undefined;
}

/** The domain code a failed write surfaces as: the D10 map's, or `IDENTITY_WRITE_REJECTED`. */
export function identityErrorForConstraint(constraint: string | undefined): ErrorDefinition {
  return (
    (constraint === undefined ? undefined : IDENTITY_CONSTRAINT_ERRORS.get(constraint)) ??
    IDENTITY_WRITE_REJECTED
  );
}

/**
 * The error a failed write surfaces as. A constraint violation or a refused statement becomes the
 * domain code of its constraint (FIX-ID-003 D10) or `IDENTITY_WRITE_REJECTED`, with the FIX-DATA-003
 * error as its `cause` and no details (the aborted transaction cannot read the current state), so
 * the constraint name stays available to server-side diagnosis and no raw `DATABASE_*` code of a
 * rejected write leaves the domain (FIX-ID-001 D11). Availability and serialization failures keep
 * their own codes: they concern the whole unit of work, not this write. Anything else, a domain
 * error included, is returned unchanged.
 */
export function translateWriteFailure(error: unknown): unknown {
  if (isAppError(error) && REJECTED_WRITE_CODES.has(error.code)) {
    return new AppError(identityErrorForConstraint(violatedConstraint(error)), { cause: error });
  }
  return error;
}

/**
 * Runs one write, translated by `translateWriteFailure`. The failed statement has aborted the
 * transaction, so the caller's unit of work rolls back with no partial row.
 */
export async function write<Row extends QueryRow = QueryRow>(
  tx: Transaction,
  sql: string,
  params: readonly QueryParam[],
): Promise<QueryResult<Row>> {
  try {
    return await tx.query<Row>(sql, params);
  } catch (error) {
    throw translateWriteFailure(error);
  }
}

export const LOCK_USER_FOR_PERSONAL_DATA_SQL =
  'SELECT erased_at IS NOT NULL AS erased FROM identity.users WHERE id = $1 FOR SHARE';

/**
 * The lock of every write that would attach personal data to a user (D10). `FOR SHARE` conflicts
 * with the `FOR UPDATE` of `erasePersonalData`, unlike the `FOR KEY SHARE` a foreign-key check
 * takes, so a writer racing an erase waits, re-reads the committed row under READ COMMITTED and is
 * refused. Writers do not block one another.
 */
export async function lockUserForPersonalData(tx: Transaction, userId: string): Promise<void> {
  const result = await tx.query<{ erased: boolean }>(LOCK_USER_FOR_PERSONAL_DATA_SQL, [userId]);
  const row = result.rows[0];
  if (row === undefined) throw new AppError(IDENTITY_USER_NOT_FOUND);
  if (row.erased) throw new AppError(IDENTITY_USER_ERASED);
}

/** The single row a statement must return, or a programming error. */
export function onlyRow<Row extends QueryRow>(result: QueryResult<Row>, operation: string): Row {
  const row = result.rows[0];
  if (row === undefined || result.rows.length !== 1) {
    throw new Error(`${operation}: the statement did not return exactly one row`);
  }
  return row;
}
