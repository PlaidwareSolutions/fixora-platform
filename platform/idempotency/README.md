# @fixora/platform-idempotency

The consumer idempotency and dedupe foundation of the Fixora backend deployables. Created by
**FIX-EVT-004**; the twelfth package under `platform/`. Server-only: one function records a delivered
event as processed, inside the consumer's own transaction, and runs the consumer's effects only on a
first delivery, so a redelivered event creates no second effect. Nothing here dispatches, retries or
publishes (FIX-EVT-003); HTTP idempotency for externally retried operations is FIX-API-003, which
adds its middleware and store to this package later.

| Item         | Value                                                                                                                                                                                                                                                    |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Directory    | `platform/idempotency` (Repository & Workspace Specification section 2; reserved for FIX-EVT-004 and FIX-API-003)                                                                                                                                        |
| Entry point  | `@fixora/platform-idempotency` (`consumeOnce`, `consumerOperation`, `isConsumerName`, the name grammar and the table name; the statement is internal)                                                                                                    |
| Preset       | `@fixora/tsconfig/node.json`: server-only, so the architecture suite rejects any import from browser-bound code                                                                                                                                          |
| Table        | `platform.idempotency_records`, created by migration `0004_idempotency-records.sql` of `@fixora/platform-database` (Data Architecture section 13)                                                                                                        |
| Dependencies | `@fixora/platform-database` (`Transaction`), `@fixora/shared-types`, `@fixora/event-types` (the envelope type); no driver import, no external dependency                                                                                                 |
| Authority    | Architecture Constitution sections 6, 10, 22 and 23; Canonical Event Catalog sections 6, 8, 29 and 30; Data Architecture Specification sections 11 and 13; Initial Deployment Specification sections 4, 10 and 40; the FIX-EVT-004 implementation record |

## Usage

```ts
import { consumeOnce } from '@fixora/platform-idempotency';

// In the consumer, for every delivered event, inside the request's or job's unit of work:
const outcome = await database.transaction((tx) =>
  consumeOnce(tx, { consumer: 'growth.consent_metrics', event }, async (tx) => {
    await metricsRepository.recordConsent(tx, event.payload); // the consumer's effects
    return 'recorded';
  }),
);
// outcome: { outcome: 'applied', result: 'recorded' } on a first delivery,
//          { outcome: 'duplicate' } on a redelivery (the handler did not run)
```

`consumer` is the consumer's stable name, `<domain>.<handler>` in lower case: at least two
dot-separated segments, each starting with a letter and continuing with letters, digits, `_` or
`-`, at most 100 characters (a single segment is refused so two domains' handlers can never share a
namespace by accident). Its processed events are stored under the operation
`event-consumer:<consumer>`, so two consumers of one event each apply it once, and the markers of
HTTP operations (FIX-API-003) can never collide with them. `event` is anything carrying the
envelope's `event_id`: the envelope itself, or a dispatcher's row.

## How it works

One statement in the caller's transaction:

```sql
INSERT INTO platform.idempotency_records (operation, idempotency_key, status)
VALUES ('event-consumer:<consumer>', '<event_id>', 'completed')
ON CONFLICT (operation, idempotency_key) DO NOTHING
```

One row affected: a first delivery; the handler runs with the same transaction and its result is
returned as `applied`. No row affected: a duplicate; nothing runs. Because the marker and the
effects are in one transaction, they commit or roll back together, and the row becomes visible, as
`completed`, only when the effects are committed. A handler that throws has its marker released
again before the error propagates, so even a consumer loop that catches the error and still commits
stores no false `completed` and the event is retried on its next delivery; after a failed statement
the transaction is aborted and cannot be committed at all (FIX-DATA-003). The caller still owes the
all-or-nothing unit of work: effects a handler wrote before throwing are the caller's to roll back. Two concurrent deliveries of one
event serialise on the row: the second insert waits for the first transaction to finish, then sees
the marker (duplicate) or, if the first rolled back, proceeds (applied). Exactly one effect either
way (AC-01), proven against a real PostgreSQL. This assumes the READ COMMITTED isolation the
database foundation runs with (it sets no isolation level); under a stricter level the waiting
insert would fail with a serialization error instead, which is still safe: that delivery fails and
is retried.

## Failure behaviour

| Cause                                                                                                  | Effect                                                                                                                                                    |
| ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bad transaction, bad or too long consumer name, missing or non-uuid `event_id`, handler not a function | `TypeError` before any statement                                                                                                                          |
| The handler throws                                                                                     | the marker is released, then the error passes through unchanged; thrown in the caller's transaction callback it rolls the effects back too                |
| Any database failure                                                                                   | the FIX-DATA-003 code, unchanged (a second marker for the same key is impossible by construction; a raw insert of one is `DATABASE_CONSTRAINT_VIOLATION`) |

No new error code is defined and no log line is written: the transaction logs its own outcome with
the correlation. The `duplicate` outcome is what a dispatcher counts (Catalog section 29, "duplicate
count"; FIX-OBS-003 owns the metric).

## The table

`platform.idempotency_records`: the nine columns of Data Architecture section 13 (`operation`,
`idempotency_key`, `actor_id`, `request_hash`, `status`, `result_reference`,
`response_snapshot_or_hash`, `created_at`, `expires_at`), primary key `(operation,
idempotency_key)`, `status` constrained to `in_progress`, `completed` or `failed`, a partial index on
`expires_at` for a future clean-up job, no trigger. This package writes `operation`,
`idempotency_key` and `status` only; the other columns are FIX-API-003's. Consumer markers carry no
expiry: how long a marker must outlive the last possible redelivery is the dispatcher's horizon
(FIX-EVT-003), recorded as an open decision; until then the table grows by one row per consumer and
event, which is the documented cost of this foundation.

## Tests

`pnpm --filter @fixora/platform-idempotency test` runs the unit suite over the recording fake
transaction of `@fixora/platform-outbox/testing` and the static migration checks.
`DATABASE_URL=postgres://... pnpm --filter @fixora/platform-idempotency test:integration` runs the
real-database proof through the shared test administration of `@fixora/platform-database/testing`
(marker guard, nothing left behind); CI runs it with the other integration suites one task at a time.

## Bounds

In-transaction effects only. A consumer whose effect is external (a message sent, a vendor called)
needs a claim-then-complete protocol with a lease for crashed consumers, which this foundation does
not define; the first requirement with such a consumer decides it. No HTTP idempotency, no
retention or expiry, no ordering guarantee, no dispatcher, no metric.
