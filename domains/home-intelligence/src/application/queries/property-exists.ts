import type { Database } from '@fixora/platform-database';

import { isUuid } from '../../domain/value-objects/identifiers.js';
import { readPropertyExists } from '../../infrastructure/repositories/property-existence.js';

/**
 * `PropertyExists` (facade only; FIX-RISK-005, amendment of 2027-01-02): whether a property has this
 * id, in any status. It tells nothing else of the home. An id that is not a uuid is no property; a
 * failed read rejects and is never read as "no" (ADR-0011 S6).
 */
export async function propertyExists(database: Database, propertyId: string): Promise<boolean> {
  if (!isUuid(propertyId)) return false;
  return database.transaction((tx) => readPropertyExists(tx, propertyId));
}
