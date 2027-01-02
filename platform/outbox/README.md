# @fixora/platform-outbox

The transactional outbox of the Fixora backend deployables. Created by **FIX-EVT-002**, extended by
**FIX-EVT-003**; the eleventh package under `platform/`. Server-only: `append` writes a validated
canonical event to `platform.outbox_events` inside the caller's transaction, so a business change and
the event announcing it commit or roll back together; `readOutboxBacklog` reads the unpublished
backlog; the dispatcher claims due rows, publishes them through an `EventPublisher`, marks them
published or records the failure with back-off, parks a row that exhausts its attempts into
`platform.job_failures`, and lets an operator retry it. Nothing here consumes an event (the consumer
runner arrives with the first registered consumer). Producers in production: the worker's
policy effective-date job (FIX-RISK-004) and, since FIX-HOME-004, the Home Intelligence property
commands through the outbox `fixora-api` composes at start-up over the loaded contracts.

| Item         | Value                                                                                                                                                                                                                                                                                                                                 |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Directory    | `platform/outbox` (Repository & Workspace Specification section 2)                                                                                                                                                                                                                                                                    |
| Entry points | `@fixora/platform-outbox` (`createOutbox`, `readOutboxBacklog`, `OUTBOX_TABLE`; the statements are internal, so a row enters the table only through `append`) and `@fixora/platform-outbox/testing` (a recording fake transaction, the memory publisher and `readOutboxEvents`, a producer suite's read-back by aggregate; test-only) |
| Preset       | `@fixora/tsconfig/node.json`: server-only, so the architecture suite rejects any import from browser-bound code (`ARCH_BROWSER_SERVER_IMPORT`)                                                                                                                                                                                        |
| Table        | `platform.outbox_events`, created by migration `0003_outbox-events.sql` of `@fixora/platform-database`                                                                                                                                                                                                                                |
| Dependencies | `@fixora/platform-database` (`Transaction`, `jsonParam`), `@fixora/platform-events` (the contracts and `assertValidEvent`), `@fixora/platform-observability` (`getContext`), `@fixora/event-types`, `@fixora/shared-types`; no driver import, no external dependency                                                                  |
| Authority    | Architecture Constitution sections 5.7, 6, 10, 22 and 23; Day-4 section 13.5; Canonical Event Catalog sections 2, 3, 5, 7 and 9; Data Architecture Specification sections 10, 11 and 12; Initial Deployment Specification section 13; the FIX-EVT-002 implementation record                                                           |

## Usage

```ts
import { createOutbox } from '@fixora/platform-outbox';
import { loadEventContracts } from '@fixora/platform-events';

// Composed once by the deployable's bootstrap:
const outbox = createOutbox({ contracts: loadEventContracts({ repositoryRoot }) });

// Inside the owning operation, in the transaction that makes the change, within the request's or
// job's unit of work (runWithContext), after authorisation and policy:
await database.transaction(async (tx) => {
  await repository.completeWorkOrder(tx, workOrderId); // the business change
  await outbox.append(tx, {
    event_type: 'fixora.service_execution.work_completed',
    event_version: 1,
    producer: 'service-execution',
    aggregate_type: 'WorkOrder',
    aggregate_id: workOrderId,
    occurred_at: completedAt,
    actor_type: 'user', // ADR-0012: a person is `user`, never a role name
    actor_id: technicianUserId, // the technician's internal User id, never a provider subject
    market_id: marketId, // or null when the event has no market context
    causation_id: commandId, // or null when the direct cause is not known
    payload: { ... }, // the registered payload of the event
  });
});
```

`append` reads each input field once, mints `event_id` and `recorded_at`, takes `correlation_id`
from the current unit of work (and refuses to run outside one: an event always belongs to a journey,
and the outbox never mints a correlation), builds `metadata` from `producer`, validates the whole
envelope with the FIX-EVT-001 contracts, and sends one parameterised `INSERT`. It returns the
validated, frozen `EventEnvelope` exactly as stored: identifiers lower-cased, times as RFC 3339 UTC
with millisecond precision. `causation_id` is the caller's, except that when the unit of work names
a causation (`continueCorrelation` of `@fixora/platform-observability`) a `null` takes that value
and a different identifier is refused, so the row and the context never disagree.

The actor follows ADR-0012 (FIX-ID-001). `actor_type` is `user`, `system` or `anonymous` (envelope
v1), and `actor_id` must fit it: the internal User id for `user`, a registered system actor of
`contracts/schemas/system-actors.json` for `system`, the registry's single `anonymous` entry for
`anonymous`. A `system` id outside the registry or equal to the `anonymous` entry, `anonymous` with
another id, and `user` with a registry id are refused with `EVENT_CONTRACT_VIOLATION`
(`EVENT_ACTOR_INVALID`), before any statement. A role name is never an actor type.

## Correlation

The envelope requires a uuid `correlation_id`. The request context accepts any non-blank inbound
identifier (FIX-PLAT-002), so a boundary that forwards a client-chosen non-uuid correlation into the
unit of work makes every outbox-backed operation of that request fail with
`EVENT_CONTRACT_VIOLATION`, by design: the outbox never guesses or mints a correlation. The HTTP
boundary (FIX-API-001) must therefore mint a uuid correlation whenever the inbound one is not a
uuid; that rule is recorded as a follow-up in the FIX-EVT-002 implementation record. PostgreSQL
stores `uuid` columns in canonical lower-case form; the outbox applies the same form to the
envelope it returns, so the row and the envelope are equal. `platform.audit_events` (a `text`
column) and the logs keep the inbound text as supplied: compare correlations case-insensitively,
or mint them lower-case at the boundary.

## Failure behaviour

| Cause                                                                                                                                                                                                                                                                                            | Effect                                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Bad transaction, wrong input keys, a non-string type or non-number version, invalid `occurred_at`, a payload holding a non-JSON value (`undefined`, `Date`, `bigint`, a cycle), no unit of work, a `causation_id` that differs from the unit of work's, an id source that does not return a uuid | `TypeError` before any statement; thrown in the caller's callback it rolls the transaction back                                           |
| A pending or unregistered type, an unsupported version, a producer that is not the owner, an invalid payload, a non-uuid correlation, an actor ADR-0012 refuses                                                                                                                                  | `EVENT_CONTRACT_VIOLATION` (FIX-EVT-001), before any statement; issue codes and pointers only                                             |
| Duplicate `event_id`                                                                                                                                                                                                                                                                             | `DATABASE_CONSTRAINT_VIOLATION` (FIX-DATA-003); the transaction rolls back                                                                |
| An `UPDATE` to an event column of a stored row                                                                                                                                                                                                                                                   | `DATABASE_STATEMENT_FAILED`: the row's event columns are immutable; `published_at`, `attempt_count` and `last_error` are the dispatcher's |
| Any other database failure                                                                                                                                                                                                                                                                       | the FIX-DATA-003 code, unchanged; the transaction rolls back                                                                              |

No new error code is defined and no log line is written: the transaction logs its own outcome with
the correlation, and the row carries the event identity. No payload value ever appears in an error.

## Backlog

`readOutboxBacklog(tx)` returns `{ unpublished, oldestUnpublishedRecordedAt }` from one fixed
statement served by the partial index on unpublished rows. It is the answer to "is there a
backlog?" for the only asynchronous state this requirement creates; thresholds, metrics and
alerts belong to FIX-OBS-003 and FIX-EVT-003.

`readOutboxHealth(tx)` (FIX-OBS-003) returns `{ pending, parked, oldestPendingRecordedAt,
openFailures }` from one read-only statement over the partial indexes: rows due or retrying, rows
parked after their last attempt, the oldest pending `recorded_at`, and the open
`platform.job_failures` rows. Parked rows are counted apart, so a parked row never inflates the age of
the live backlog. Each tick result also carries `latenciesMs`, the time from `recorded_at` to
publication of every row the tick published. The worker records both as metrics; no threshold or
alert lives here.

## The table

`platform.outbox_events`: the fifteen columns of Data Architecture section 12 plus `actor_type` and
`actor_id` (envelope v1), four indexes (unpublished rows by recorded time, aggregate, type and
time, correlation), and a trigger that rejects any change to an event column. `id` has no database
default: only a fully validated event can be inserted. No foreign key: aggregates live in domain
schemas. Migration `0011_platform-retention.sql` (FIX-DATA-007) adds the partial index
`outbox_events_published_idx (published_at) WHERE published_at IS NOT NULL` for the retention expiry,
and `platform.job_failures.resolved_at` (backfilled to the migration time for rows already resolved)
with the partial index `job_failures_resolved_idx (resolved_at) WHERE status = 'resolved'`.

## Retention expiry (FIX-DATA-007)

FD-14 statement 8 (decided 2026-11-01) sets the windows of the two retention classes this package
owns; the retention registry of `@fixora/platform-retention` lists them, and the retention expiry job
of `fixora-worker` calls their operations:

| Class                    | Rows                                    | Kept                                        | Operation                        |
| ------------------------ | --------------------------------------- | ------------------------------------------- | -------------------------------- |
| `delivered-outbox-event` | `outbox_events` with `published_at` set | 30 days after delivery (`published_at`)     | `DELIVERED_OUTBOX_RETENTION`     |
| `resolved-job-failure`   | `job_failures` with `status = resolved` | one calendar year (UTC) after `resolved_at` | `RESOLVED_JOB_FAILURE_RETENTION` |

Unpublished, retrying and parked rows (`published_at` null) and open failure records never expire,
at any age. Resolving a failure (`resolveJobFailure`, and so `retryParked`) sets `resolved_at = now()`;
reopening it (`recordJobFailure` on a resolved row) clears it, so a reopened record never expires
while open. `renewOpenJobFailure` moves the last time of an open record and never opens one. `resolveQuietJobFailure` closes the record of something that fails and works by turns: only once
nothing failed for a stated time (G-PROD-006-5). Each operation (`ExpiryOperation`, the `RetentionOperation` contract restated
structurally, because `@fixora/platform-retention` depends on this package; the worker's bindings
test holds the two shapes and their 10,000-row batch limit together) refuses any actor but the system
actor `retention-expiry` (ADR-0012) with a `TypeError` before any statement, then deletes at most
`batchSize` rows at or before the cutoff in the caller's transaction, oldest first, through its
partial index, with `FOR UPDATE SKIP LOCKED`, so a dispatch tick or an operator retry is never waited
on; it returns the count only. `oldestOverdue` gives when the oldest such row became due. The outbox
immutability trigger is unchanged: it guards event columns, not deletion.

## Tests

`pnpm --filter @fixora/platform-outbox test` runs the unit suite over the recording fake
transaction and the static migration checks; every integration test creates its own rows under
its own correlation, so none depends on another's order. `DATABASE_URL=postgres://... pnpm --filter
@fixora/platform-outbox test:integration` runs the real-database proof against the dedicated test
database shared with the database and audit suites, under the same marker guard; CI runs it with
the other integration suites one task at a time.

## Redispatch support (FIX-EVT-003B)

`readWatchedEvents(tx, { after?, limit })` returns published rows the worker's redispatch sweep still
watches (`published_at` set, `redispatch_settled_at` null, oldest first, keyset on `(published_at, id)`)
with the stored envelope; `settleRedispatch(tx, eventIds, at)` sets `redispatch_settled_at` (never
`published_at`); `readOpenJobFailureKeys(tx, { jobTypes, jobIds })` answers which `(job type, job id)` pairs
have an open `platform.job_failures` row. The sweep itself is in `apps/worker`.

## Operator redelivery (G-PLAT-EVT-REDELIVER-1)

The package owns `platform.event_redeliveries` (migration `0109`): one row per request to
re-deliver ONE published event to ONE named consumer. `requestEventRedelivery(tx, { eventId, consumer,
requestedByUserId, now, markerWindow })` checks the outbox row (exists, published, published before the
marker window less `EVENT_REDELIVERY_MARGIN_MS`, see `redeliveryDeadline`) and inserts the request
unless one for the pair is pending, answering `requested`, `event-not-found`, `not-published`,
`expired` or `pending` (a refusal writes nothing). `readEventRedelivery`,
`readPendingEventRedeliveries` (oldest first, keyset), `completeEventRedelivery` (writes an outcome
once: `DELIVERED`, `ALREADY_APPLIED`, `FAILED` or `REFUSED` with its code) and `readPublishedEvent`
(the stored envelope of a published row) serve the API route and the worker's `event-redelivery`
job. The `EVENT_REDELIVERY_*` errors are defined here. Nothing here authorises, audits or knows the
consumers. Runbook: `docs/runbooks/event-redelivery.md`.

`readMatchingEvent(tx, delivered)` returns the stored envelope of the event a job names (same id, type,
version, aggregate and payload), or `undefined`. Both workers read every job through it and hand their
consumers the stored event, not the job's copy.

## Dispatch (FIX-EVT-003)

`createOutboxDispatcher({ database, publisher, logger, settings })` is what `fixora-worker` runs.
One tick is one transaction: it claims up to `batchSize` rows that are unpublished, not parked and
due (`next_attempt_at` null or past), oldest first, with `FOR UPDATE SKIP LOCKED` so concurrent
dispatchers never publish the same row; it publishes each envelope through the `EventPublisher`
(`@fixora/platform-queues` implements it over BullMQ with the event id as the job id, so a republish
after an interrupted tick is a no-op); it marks a published row with `published_at`, and records a
failed one with one more attempt, the failure's stable code in `last_error` and a due time
`min(backoffBaseMs * 2^(attempts - 1), backoffMaxMs)` later. At `maxAttempts` the row is parked
(`parked_at`, no due time) and one open `platform.job_failures` row records the job type
`outbox-dispatch`, the event id, the aggregate, the code, the attempt count, the failure times and
the correlation. The dispatcher never deletes a row; a published row is deleted 30 days after
delivery by the retention expiry (above). Every publish and its log lines run inside the event's own
correlation.

| State       | Columns                                     | Who moves it on                                  |
| ----------- | ------------------------------------------- | ------------------------------------------------ |
| `pending`   | `published_at` null, `attempt_count` 0      | the next tick                                    |
| `retrying`  | `attempt_count` > 0, `next_attempt_at` set  | the first tick after `next_attempt_at`           |
| `parked`    | `parked_at` set, an open `job_failures` row | an operator, through `restartParkedEvent(tx, …)` |
| `published` | `published_at` set                          | the retention expiry, 30 days after delivery     |

`restartParkedEvent(tx, { eventId, now, markerWindow })` (G-PROD-006-2) is the operator's command: it
locks the row, refuses an event that is missing, not parked, or recorded the marker window less one hour
ago or earlier, then calls `retryParked`. The dispatcher, given the same `markerWindow`, parks a
restarted event again (`EVENT_RESTART_EXPIRED`) when it passed that age before it could be published;
an event that was never parked is published at any age. The API route `POST /api/v1/manage/event-restarts`
authorises (`event.redeliver`) and audits.

Visibility (AC-01): `readDispatchFailures(tx, { limit })` lists unpublished rows that have failed at
least once with their attempts, code, due time and parked time; `readOpenJobFailures(tx, { limit })`
lists the open failure records; `readOutboxBacklog(tx)` still answers "is there a backlog?".
Since FIX-PLAT-009, `listJobFailurePage(tx, query)` is the staff read behind
`GET /api/v1/manage/job-failures`: one keyset page of 50 (`JOB_FAILURE_PAGE_LIMIT`), newest last
failure first, narrowed by status, job type, entity and a time window; an identifier is returned only
when it is a uuid and a code only in the writer's grammar, any other value null and named in
`withheld`. The route authorises (`job-failure.read`, `platform_admin` only) and audits each read.
`retryParked(tx, eventId)` makes a parked row due at once with a fresh set of attempts (its
`attempt_count` and `last_error` reset) and resolves its failure record (setting `resolved_at`), which
keeps the last cycle until the job fails again or the record expires one year after resolution. `run(signal, intervalMs)` ticks until the signal aborts; a failed tick is logged
and the loop continues. Settings come from the `outbox` configuration section
(`OUTBOX_DISPATCH_POLL_INTERVAL_MS`, `_BATCH_SIZE`, `_MAX_ATTEMPTS`, `_BACKOFF_BASE_MS`,
`_BACKOFF_MAX_MS`, `_PUBLISH_TIMEOUT_MS`), all required with no default, through
`dispatchSettingsFrom(config.outbox)`; `createOutboxDispatcher` validates their ranges. A publish is
bounded by `publishTimeoutMs`: a queue that does not answer is recorded as `OUTBOX_PUBLISH_TIMEOUT`
(QUEUE, 503, retryable) like any other failure, so an unreachable queue never holds a tick, its row
locks or the worker's shutdown; the late answer, if it comes, is a harmless republish. The claim is
served by the FIX-EVT-002 partial index on unpublished rows; publishes run one at a time inside the
tick's transaction, so the batch size bounds how long a tick holds its locks.
The failure code recorded is an `AppError`'s code or `UNKNOWN`, never a message. The in-memory
`createMemoryEventPublisher` on `./testing` records envelopes and fails on request.

## Bounds

No consumer runner, no Operations case, no metric (FIX-OBS-003 reads the counts), no domain call
site, and no schedule: the retention operations above run only when the retention expiry job of
`@fixora/platform-retention` calls them. The queue itself and its
connection live in `@fixora/platform-queues`; the dispatcher only knows the `EventPublisher` port. The row-to-envelope mapping is
fixed here (`event_id` is `id`; `payload` and `metadata` are the two `jsonb` columns; every other
field is the column of the same name) so FIX-EVT-003's reader reconstructs exactly the envelope
that was validated.
