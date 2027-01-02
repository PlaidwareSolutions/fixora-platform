import type { Database } from '@fixora/platform-database';

import { isUuid } from '../../domain/value-objects/identifiers.js';
import { applicationRepository } from '../../infrastructure/repositories/application-repository.js';

/**
 * `UserExists` (facade only; FIX-RISK-005, amendment of 2027-01-02): whether an account has this id,
 * in any status, a closed one included. It tells nothing else of the person. An id that is not a uuid
 * is no account; a failed read rejects and is never read as "no" (ADR-0011 S6).
 */
export async function userExists(database: Database, userId: string): Promise<boolean> {
  if (!isUuid(userId)) return false;
  return database.transaction((tx) => applicationRepository.userExists(tx, userId));
}
