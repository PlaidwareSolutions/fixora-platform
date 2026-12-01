/**
 * @fixora/platform-audit (FIX-SEC-003).
 *
 * Append-oriented audit records of privileged and material changes, written in the caller's
 * transaction to `platform.audit_events` (migration `0002` of `@fixora/platform-database`).
 * Server-only. Append-only: there is no update or delete function, and the database rejects every
 * mutation of a recorded row. Since FIX-PLAT-009 one read exists, `listAuditEventPage`: the staff
 * read of identifiers, actions and times, which never selects a reason or a summary (OD-W8-06 A).
 * Since FIX-MGMT-013 a second read exists, `revealAuditEventText`: one row's reason and summaries,
 * for the per-row reveal the founder chose (round 31, OD-PLAT-009-01 A), audited by its caller.
 * Nothing here decides what is audited or who may read, expires records, publishes an event,
 * authorises, or opens a transaction.
 */
export {
  INSERT_AUDIT_EVENT_SQL,
  MAX_AUDIT_ACTION_LENGTH,
  MAX_AUDIT_IDENTIFIER_LENGTH,
  MAX_AUDIT_REASON_LENGTH,
  MAX_AUDIT_SUMMARY_BYTES,
  MAX_AUDIT_TYPE_LENGTH,
  recordAuditEvent,
} from './record.js';
export type {
  AuditActor,
  AuditEventInput,
  AuditResource,
  RecordAuditEventOptions,
  RecordedAuditEvent,
} from './record.js';
export { AUDIT_READ_COLUMNS, PLATFORM_READ_PAGE_LIMIT, listAuditEventPage } from './read.js';
export type { AuditEventField, AuditEventPage, AuditEventQuery, AuditEventView } from './read.js';
export { REVEAL_AUDIT_TEXT_SQL, revealAuditEventText } from './reveal.js';
export type { RevealedAuditText } from './reveal.js';
