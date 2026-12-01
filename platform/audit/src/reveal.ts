import type { QueryRow, Transaction } from '@fixora/platform-database';
import { type JsonValue, isRecord } from '@fixora/shared-types';

import { isUuid } from './read.js';

/**
 * The per-row reveal of an audit row's free text (FIX-MGMT-013 D-4; founder round 31,
 * OD-PLAT-009-01 option A: "A `platform_admin` reveals one row's reason and summaries; every reveal
 * is itself audited"). One SELECT of one row by its id, in the caller's transaction, with a bind
 * parameter only. It returns the row's reason and its before and after summaries as stored, and
 * nothing else: the identifiers stay with the list read and its field rules. It neither authorises
 * nor writes the reveal's own audit row: the caller does both, in the same transaction, so a reveal
 * whose record cannot be written returns nothing.
 */

export interface RevealedAuditText {
  readonly auditId: string;
  readonly reason: string | null;
  readonly beforeSummary: JsonValue | null;
  readonly afterSummary: JsonValue | null;
}

interface StoredRevealRow extends QueryRow {
  readonly audit_id: string;
  readonly reason: string | null;
  readonly before_summary: JsonValue | null;
  readonly after_summary: JsonValue | null;
}

export const REVEAL_AUDIT_TEXT_SQL =
  'SELECT audit_id, reason, before_summary, after_summary FROM platform.audit_events WHERE audit_id = $1::uuid';

/** The free text of one audit row, or null when no row has that id. */
export async function revealAuditEventText(
  tx: Transaction,
  auditId: string,
): Promise<RevealedAuditText | null> {
  if (!isRecord(tx) || typeof tx.query !== 'function') {
    throw new TypeError('revealAuditEventText: tx must be a Transaction');
  }
  if (!isUuid(auditId)) throw new TypeError('revealAuditEventText: auditId must be a uuid');
  const result = await tx.query<StoredRevealRow>(REVEAL_AUDIT_TEXT_SQL, [auditId.toLowerCase()]);
  const row = result.rows[0];
  if (row === undefined) return null;
  return Object.freeze({
    auditId: row.audit_id,
    reason: row.reason,
    beforeSummary: row.before_summary,
    afterSummary: row.after_summary,
  });
}
