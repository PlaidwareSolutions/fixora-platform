/**
 * @fixora/platform-outbox (FIX-EVT-002, FIX-EVT-003).
 *
 * The transactional outbox: `createOutbox(...).append(tx, input)` validates a canonical event
 * through the FIX-EVT-001 contracts and inserts it into `platform.outbox_events` (migration `0003`
 * of `@fixora/platform-database`) inside the caller's transaction, so a business change and the
 * event announcing it commit or roll back together (Constitution sections 5.7 and 6.5; Data
 * Architecture sections 11 and 12). `readOutboxBacklog(tx)` reports the unpublished backlog.
 * Since FIX-EVT-003 the package also owns the dispatcher side of its rows: `createOutboxDispatcher`
 * claims due rows, publishes them through an `EventPublisher`, marks them published or records the
 * failure with back-off, parks a row at the maximum attempts and writes `platform.job_failures`
 * (migration `0005`); `retryParked` is the operator's retry; `readDispatchFailures` and
 * `readOpenJobFailures` are the visibility reads. Server-only. Nothing here consumes an event (the
 * consumer runner arrives with the first registered consumer) or holds a database handle beyond the
 * dispatcher it is given. The statements are internal. Test fakes live on
 * `@fixora/platform-outbox/testing`.
 */
export { readOutboxBacklog, readOutboxHealth } from './backlog.js';
export type { OutboxBacklog, OutboxHealth } from './backlog.js';
export { dispatchSettingsFrom, outboxDispatchSection } from './config.js';
export type { OutboxDispatchConfig } from './config.js';
export {
  claimDueEvents,
  markPublished,
  parkEvent,
  readDispatchFailures,
  recordDispatchFailure,
  retryParked,
} from './dispatch.js';
export type { ClaimedEvent, DispatchFailure } from './dispatch.js';
export {
  backoffDelayMs,
  createOutboxDispatcher,
  failureCode,
  withPublishTimeout,
} from './dispatcher.js';
export type {
  DispatchSettings,
  DispatcherOptions,
  EventPublisher,
  OutboxDispatcher,
  TickResult,
} from './dispatcher.js';
export { OUTBOX_PUBLISH_TIMEOUT } from './errors.js';
export {
  OUTBOX_DISPATCH_JOB_TYPE,
  readOpenJobFailures,
  recordJobFailure,
  resolveJobFailure,
} from './failures.js';
export type { JobFailureInput, JobFailureRecord } from './failures.js';
export { createOutbox } from './outbox.js';
export type { Outbox, OutboxEventInput, OutboxOptions } from './outbox.js';
export { OUTBOX_TABLE } from './sql.js';
