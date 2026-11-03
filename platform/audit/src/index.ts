/**
 * @fixora/platform-audit (FIX-SEC-003).
 *
 * Append-oriented audit records of privileged and material changes, written in the caller's
 * transaction to `platform.audit_events` (migration `0002` of `@fixora/platform-database`).
 * Server-only. Write-only: there is no read, update or delete function, and the database rejects
 * every mutation of a recorded row. Nothing here decides what is audited, reads audit records,
 * expires them, publishes an event, authorises, or opens a transaction.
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
