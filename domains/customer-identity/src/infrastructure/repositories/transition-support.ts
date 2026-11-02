import { type Transaction, MAX_VERSION } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { isRecord } from '@fixora/shared-types';

import type { LockedUser } from '../../domain/aggregates/user-account.js';
import {
  IDENTITY_USER_ERASED,
  IDENTITY_USER_VERSION_CONFLICT,
} from '../../domain/errors/identity-errors.js';
import {
  type ActorOperation,
  type IdentityActor,
  type SubjectOperation,
  accountMayAct,
  subjectAccountAllows,
} from '../../domain/state-machines/account.js';
import type { Refused } from '../../domain/state-machines/transition.js';
import { isUuid } from '../../domain/value-objects/identifiers.js';
import { userAccountRepository } from './user-account-repository.js';

/**
 * What the FIX-ID-003 transition runners share (decision D8). A runner takes the caller's
 * `Transaction`, locks the user rows whose status its guards read (ascending id, before anything
 * else), loads, runs the pure transition and guards, and persists through the FIX-ID-001
 * repositories. It adds no audit, outbox, idempotency or authorisation: FIX-ID-002 wraps them.
 * A refusal is returned and nothing is written; a version conflict, an absence or a fired database
 * backstop is thrown as its domain code, and the caller's unit of work rolls back.
 */

export function assertActor(value: unknown, operation: string): IdentityActor {
  if (isRecord(value) && value.type === 'system') return { type: 'system' };
  if (isRecord(value) && value.type === 'user' && isUuid(value.userId)) {
    return { type: 'user', userId: value.userId };
  }
  throw new TypeError(
    `${operation}: actor must be { type: 'system' } or { type: 'user', userId } with a uuid`,
  );
}

/** The user rows a runner locks: the acting user, if any, and the subjects. */
export function involvedUsers(actor: IdentityActor, ...subjects: readonly string[]): string[] {
  return actor.type === 'user' ? [actor.userId, ...subjects] : [...subjects];
}

export function lockedUser(locked: readonly LockedUser[], userId: string): LockedUser {
  const row = locked.find((user) => user.id === userId);
  if (row === undefined) throw new Error(`a runner did not lock user ${userId}`);
  return row;
}

/**
 * The actor rule over the locked rows; a `system` actor has no account status. `subjectUserId` is
 * the user whose account, consent, terms or preference the operation writes, or `undefined` when it
 * writes no single user's account (a household, an invitation, a grant, an assignment): the
 * restricted-status exceptions apply only when it is the acting user.
 */
export function actorRefusal(
  locked: readonly LockedUser[],
  actor: IdentityActor,
  operation: ActorOperation,
  subjectUserId: string | undefined,
): Refused | undefined {
  if (actor.type === 'system') return undefined;
  return accountMayAct(
    lockedUser(locked, actor.userId).status,
    operation,
    subjectUserId === actor.userId,
  );
}

export function subjectRefusal(
  locked: readonly LockedUser[],
  userId: string,
  operation: SubjectOperation,
): Refused | undefined {
  return subjectAccountAllows(lockedUser(locked, userId).status, operation);
}

/** A personal-data write to an erased user is refused (FIX-ID-001 D10). */
export function assertNotErased(locked: readonly LockedUser[], userId: string): void {
  if (lockedUser(locked, userId).erased) throw new AppError(IDENTITY_USER_ERASED);
}

export function assertExpectedVersion(value: unknown, operation: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > MAX_VERSION) {
    throw new TypeError(`${operation}: expectedVersion must be an integer version`);
  }
  return value;
}

/** The version the caller read is not the current one: the FIX-API-004 conflict, with the current version. */
export function userVersionConflict(currentVersion: number): AppError {
  return new AppError(IDENTITY_USER_VERSION_CONFLICT, {
    details: { current_version: currentVersion },
  });
}

export const lockUsersForChange = (tx: Transaction, ids: readonly string[]) =>
  userAccountRepository.lockUsersForChange(tx, ids);

export const lockUsersForShare = (tx: Transaction, ids: readonly string[]) =>
  userAccountRepository.lockUsersForShare(tx, ids);
