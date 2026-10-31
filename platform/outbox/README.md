# @fixora/platform-outbox

The transactional outbox of the Fixora backend deployables. Created by **FIX-EVT-002**; the
eleventh package under `platform/`. Server-only: one function appends a validated canonical event
to `platform.outbox_events` inside the caller's transaction, so a business change and the event
announcing it commit or roll back together; one function reads the unpublished backlog. Nothing
here dispatches, retries, publishes or consumes (FIX-EVT-003, FIX-EVT-004), opens a transaction or
holds a database handle.

| Item         | Value                                                                                                                                                                                                                                                                       |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Directory    | `platform/outbox` (Repository & Workspace Specification section 2)                                                                                                                                                                                                          |
| Entry points | `@fixora/platform-outbox` (`createOutbox`, `readOutboxBacklog`, `OUTBOX_TABLE`; the statements are internal, so a row enters the table only through `append`) and `@fixora/platform-outbox/testing` (a recording fake transaction, test-only)                               |
| Preset       | `@fixora/tsconfig/node.json`: server-only, so the architecture suite rejects any import from browser-bound code (`ARCH_BROWSER_SERVER_IMPORT`)                                                                                                                              |
| Table        | `platform.outbox_events`, created by migration `0003_outbox-events.sql` of `@fixora/platform-database`                                                                                                                                                                      |
| Dependencies | `@fixora/platform-database` (`Transaction`, `jsonParam`), `@fixora/platform-events` (the contracts and `assertValidEvent`), `@fixora/platform-observability` (`getContext`), `@fixora/event-types`, `@fixora/shared-types`; no driver import, no external dependency        |
| Authority    | Architecture Constitution sections 5.7, 6, 10, 22 and 23; Day-4 section 13.5; Canonical Event Catalog sections 2, 3, 5, 7 and 9; Data Architecture Specification sections 10, 11 and 12; Initial Deployment Specification section 13; the FIX-EVT-002 implementation record |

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
    actor_type: 'technician',
    actor_id: technicianId,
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
| A pending or unregistered type, an unsupported version, a producer that is not the owner, an invalid payload, a non-uuid correlation                                                                                                                                                             | `EVENT_CONTRACT_VIOLATION` (FIX-EVT-001), before any statement; issue codes and pointers only                                             |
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

## The table

`platform.outbox_events`: the fifteen columns of Data Architecture section 12 plus `actor_type` and
`actor_id` (envelope v1), four indexes (unpublished rows by recorded time, aggregate, type and
time, correlation), and a trigger that rejects any change to an event column. `id` has no database
default: only a fully validated event can be inserted. No foreign key: aggregates live in domain
schemas. Retention and clean-up are a later decision.

## Tests

`pnpm --filter @fixora/platform-outbox test` runs the unit suite over the recording fake
transaction and the static migration checks; every integration test creates its own rows under
its own correlation, so none depends on another's order. `DATABASE_URL=postgres://... pnpm --filter
@fixora/platform-outbox test:integration` runs the real-database proof against the dedicated test
database shared with the database and audit suites, under the same marker guard; CI runs it with
the other integration suites one task at a time.

## Bounds

No dispatcher, queue, worker, retry, back-off, dead letter, consumer dedupe, idempotency table,
domain call site, retention rule, metric or configuration setting. The row-to-envelope mapping is
fixed here (`event_id` is `id`; `payload` and `metadata` are the two `jsonb` columns; every other
field is the column of the same name) so FIX-EVT-003's reader reconstructs exactly the envelope
that was validated.
