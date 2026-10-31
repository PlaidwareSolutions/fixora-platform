/**
 * @fixora/platform-outbox (FIX-EVT-002).
 *
 * The transactional outbox: `createOutbox(...).append(tx, input)` validates a canonical event
 * through the FIX-EVT-001 contracts and inserts it into `platform.outbox_events` (migration `0003`
 * of `@fixora/platform-database`) inside the caller's transaction, so a business change and the
 * event announcing it commit or roll back together (Constitution sections 5.7 and 6.5; Data
 * Architecture sections 11 and 12). `readOutboxBacklog(tx)` reports the unpublished backlog.
 * Server-only. Nothing here dispatches, retries, publishes, consumes, opens a transaction or holds a
 * database handle: the dispatcher is FIX-EVT-003 and consumer dedupe is FIX-EVT-004. The statements
 * are internal, so a row enters the table only through `append`. The recording fake transaction
 * for producer tests lives on `@fixora/platform-outbox/testing`.
 */
export { readOutboxBacklog } from './backlog.js';
export type { OutboxBacklog } from './backlog.js';
export { createOutbox } from './outbox.js';
export type { Outbox, OutboxEventInput, OutboxOptions } from './outbox.js';
export { OUTBOX_TABLE } from './sql.js';
