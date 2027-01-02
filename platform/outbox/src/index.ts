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
export {
  EVENT_REDELIVERY_CONSUMER_UNKNOWN,
  EVENT_REDELIVERY_ERRORS,
  EVENT_REDELIVERY_EVENT_NOT_FOUND,
  EVENT_REDELIVERY_EXPIRED,
  EVENT_REDELIVERY_NOT_FOUND,
  EVENT_REDELIVERY_NOT_PUBLISHED,
  EVENT_REDELIVERY_PENDING,
  EVENT_REDELIVERY_REQUEST_INVALID,
  EVENT_REDELIVERY_UNREADABLE,
  EVENT_RESTART_ERRORS,
  EVENT_RESTART_EVENT_NOT_FOUND,
  EVENT_RESTART_EXPIRED,
  EVENT_RESTART_NOT_PARKED,
  EVENT_RESTART_REQUEST_INVALID,
  OUTBOX_PUBLISH_TIMEOUT,
} from './errors.js';
export {
  OUTBOX_DISPATCH_JOB_TYPE,
  readOpenJobFailures,
  resolveOtherJobFailures,
  recordJobFailure,
  isJobFailureOpenWith,
  resolveJobFailure,
  renewOpenJobFailure,
  resolveQuietJobFailure,
} from './failures.js';
export type { JobFailureInput, JobFailureRecord } from './failures.js';
// FIX-PLAT-009: the staff read of job failures (identifiers, codes, counts and times only)
export { JOB_FAILURE_PAGE_LIMIT, listJobFailurePage } from './failures-read.js';
export type {
  JobFailureField,
  JobFailurePage,
  JobFailureQuery,
  JobFailureView,
} from './failures-read.js';
export { readOpenJobFailureKeys, readWatchedEvents, settleRedispatch } from './redispatch.js';
export type { WatchedEvent, WatchedEventsPosition } from './redispatch.js';
// G-PLAT-EVT-REDELIVER-1: the operator's re-delivery of one published event to one named consumer
export {
  EVENT_REDELIVERY_MARGIN_MS,
  EVENT_REDELIVERY_STATUSES,
  completeEventRedelivery,
  isPastRedeliveryDeadline,
  isRedeliveryConsumerName,
  readEventRedelivery,
  readPendingEventRedeliveries,
  readPublishedEvent,
  redeliveryAnchor,
  redeliveryDeadline,
  requestEventRedelivery,
} from './redelivery.js';
export type {
  EventRedelivery,
  EventRedeliveryCompletion,
  EventRedeliveryOutcome,
  EventRedeliveryRequestInput,
  EventRedeliveryRequestResult,
  EventRedeliveryStatus,
  MarkerWindow,
  PendingRedeliveriesPosition,
  PublishedEvent,
} from './redelivery.js';
// what a consumer works with: the stored event a delivered job names
export { readMatchingEvent } from './stored-event.js';
// G-PROD-006-2: the operator's restart of one parked event
export { readEverParked, restartParkedEvent } from './restart.js';
export type { ParkedEventRestartInput, ParkedEventRestartResult } from './restart.js';
// FIX-INT-004 D-6: the replay read of recorded events (reference, type, instant and market only)
export {
  RECORDED_EVENT_TYPES_LIMIT,
  readNewestRecordedEventOfTypes,
  readRecordedEventsOfTypes,
} from './recorded-events.js';
export type { RecordedEvent, RecordedEventPosition } from './recorded-events.js';
export { createOutbox } from './outbox.js';
export type { Outbox, OutboxEventInput, OutboxOptions } from './outbox.js';
export { OUTBOX_TABLE } from './sql.js';
/*
 * Retention (FIX-DATA-007): delivered rows expire 30 days after delivery and resolved failure
 * records one year after resolution (FD-14 statement 8); the worker's expiry job calls these as the
 * system actor retention-expiry. Unpublished and parked rows and open failure records never expire.
 */
export { DELIVERED_OUTBOX_RETENTION, RESOLVED_JOB_FAILURE_RETENTION } from './retention.js';
export type { ExpiryActor, ExpiryInput, ExpiryOperation, ExpiryWindowInput } from './retention.js';
