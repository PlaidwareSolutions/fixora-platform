import type { Transaction } from '@fixora/platform-database';

import { assertTransaction } from './calls.js';
import type { EventOrder } from './event-order.js';
import { READ_STARTED_SQL } from './sql.js';

export interface AskStart {
  /** The database's clock, for display and for time windows. */
  readonly startedAt: Date;
  /** What is numbered lower was known before the provider was asked. */
  readonly startedOrder: EventOrder;
}

/** The start of a check, taken in a transaction that ends before the provider is asked. */
export async function startAsking(tx: Transaction): Promise<AskStart> {
  assertTransaction(tx, 'startAsking');
  const row = (
    await tx.query<{ readonly started_at: string; readonly started_no: number }>(READ_STARTED_SQL)
  ).rows[0];
  if (row === undefined) throw new Error('startAsking: no database time');
  return Object.freeze({ startedAt: new Date(row.started_at), startedOrder: row.started_no });
}
