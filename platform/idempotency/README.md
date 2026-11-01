# @fixora/platform-idempotency

The consumer idempotency and dedupe foundation of the Fixora backend deployables. Created by
**FIX-EVT-004**; the twelfth package under `platform/`. Server-only: one function records a delivered
event as processed, inside the consumer's own transaction, and runs the consumer's effects only on a
first delivery, so a redelivered event creates no second effect. Nothing here dispatches, retries or
publishes (FIX-EVT-003); since **FIX-API-003** it also runs externally retried HTTP operations at most
once per caller and key, inside the transaction that carries their effects (see "HTTP idempotency").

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

## HTTP idempotency (FIX-API-003)

`runIdempotent(tx, { operationId, key, actor, fingerprint }, handle)` is the store protocol behind
the API's idempotent routes; `apps/api` wires it (the `Idempotency-Key` header, the route option, the
transaction, the replay header). In the caller's transaction it:

1. reads the record of `http:<operationId>` and `<actor scope>:<key>`: a completed record is answered
   at once, without any lock (the same fingerprint replays the stored result without running `handle`;
   another fingerprint is `IDEMPOTENCY_KEY_REUSED`, 409);
2. otherwise tries a transaction-scoped advisory lock on the key, never waiting: not acquired means the
   same key is executing now, `IDEMPOTENCY_REQUEST_IN_PROGRESS` (CONFLICT 409, retryable); acquired, it
   reads the record again and answers a completed one as in step 1;
3. otherwise inserts the record `in_progress`, runs `handle`, stores its success result `completed`
   in `response_snapshot_or_hash`; the caller commits the record and the effects together.

A `handle` that throws leaves the caller's transaction to roll back, the record with it, so only
committed successes are replayed (API & Contract Specification section 8). Keys follow
`IDEMPOTENCY_KEY_PATTERN` (8 to 128 of letters, digits, `.`, `_`, `:`, `-`); `requireIdempotencyKey`
answers `IDEMPOTENCY_KEY_REQUIRED` or `IDEMPOTENCY_KEY_INVALID` (400). The actor scope is the first 32
hexadecimal characters of SHA-256 over the verified identity; `requestFingerprint` is SHA-256 over
canonical JSON of the method, the operation id, the path parameters, the sorted query and the body.
`expires_at` stays null: the retention window is the owner's decision, kept unlimited for now
(2026-10-31). An effect outside the database is not covered; it needs the claim-then-complete protocol
with a lease that FIX-EVT-004 decision D4 recorded. A claim whose handler throws is released before the error
propagates, and a committed record that is not completed is stale (nothing holds its lock) and is
released, so a key can never be stuck in progress.

**Data kept.** A completed record stores the full success body so a retry can be answered with it,
and `actor_id` stores the verified identity. With retention unlimited for now, an idempotent route
that returns personal or sensitive data keeps a copy of it here beyond the owning domain's own
controls; such a route returns identifiers rather than personal data and takes none it does not need in
its body (the stored fingerprint is a plain SHA-256 of the request, which a reader of the table could
test guesses against for low-entropy values), or the retention window is decided before it ships (recorded in the FIX-API-003 implementation record).

## Webhook receipts (FIX-API-005)

`receiveOnce(tx, { source, eventId, fingerprint }, handle)` applies a verified provider delivery once
per source and provider event id; `apps/api` wires it on webhook routes. The source is
`<namespace>.<provider>` (`WEBHOOK_SOURCE_PATTERN`), the operation `webhook:<source>`, the key the
provider's own event id (1 to 255 visible ASCII characters; not a UUID, which is why `consumeOnce`
does not fit), and `request_hash` the SHA-256 of the raw body. In the caller's transaction it reads the receipt first: a committed one is a
`duplicate`, answered without any lock, with `sameBody` telling a resend from a re-signed changed
body (the provider's id decides). Otherwise it tries the same transaction-scoped advisory lock as an
HTTP key, never waiting: not acquired means another request is applying this event now,
`WEBHOOK_DELIVERY_IN_PROGRESS` (409, retryable), so a stalled handler can never make its retries wait
and hold connections. Acquired, it records the receipt `completed` and runs `handle` in the same
transaction, whose result is `applied`; the receipt and the owning domain's effects commit or roll back
together. A handler that throws has its receipt released, so the provider's retry applies; the
caller's transaction rolls back with it. A receipt keeps the id and the body hash, never the payload;
`expires_at` stays null, and its retention is raised with the owner (FIX-API-005 implementation record
section 1.6).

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
