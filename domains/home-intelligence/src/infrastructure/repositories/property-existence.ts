import type { Transaction } from '@fixora/platform-database';

import { assertTransaction, assertUuid } from './sql.js';

export const SELECT_PROPERTY_EXISTS_SQL = 'SELECT 1 FROM home.properties WHERE id = $1';

/** Whether a property row has this id, in any status (FIX-RISK-005, amendment of 2027-01-02). */
export async function readPropertyExists(tx: Transaction, propertyId: string): Promise<boolean> {
  const operation = 'readPropertyExists';
  assertTransaction(tx, operation);
  assertUuid(propertyId, operation, 'propertyId');
  return (await tx.query(SELECT_PROPERTY_EXISTS_SQL, [propertyId])).rows.length > 0;
}
