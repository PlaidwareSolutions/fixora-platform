import type { Transaction } from '@fixora/platform-database';
import { isRecord } from '@fixora/shared-types';

/** The caller's transaction handle: the frozen `{ query }` object a FIX-DATA-003 unit of work holds. */
export function isTransaction(value: unknown): value is Transaction {
  return isRecord(value) && typeof value.query === 'function';
}
