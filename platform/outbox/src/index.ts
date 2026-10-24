/**
 * @fixora/platform-outbox (FIX-EVT-002).
 *
 * Transactional outbox persistence: an owning domain records a canonical event in the same
 * PostgreSQL transaction as the state change it announces (`platform.outbox_events`, migration
 * `0003` of `@fixora/platform-database`), so both commit or roll back together. Server-only. Every
 * event is validated against the registered contracts of `@fixora/platform-events` before any
 * statement is sent. Dispatch, claiming, retry, publication marking and cleanup are FIX-EVT-003's;
 * nothing here opens a transaction, logs, or wires a bootstrap.
 */
export {
  INSERT_OUTBOX_EVENT_SQL,
  type Outbox,
  type OutboxEventInput,
  type OutboxOptions,
  createOutbox,
} from './append.js';
export { OUTBOX_BACKLOG_SQL, type OutboxBacklog, readOutboxBacklog } from './backlog.js';
