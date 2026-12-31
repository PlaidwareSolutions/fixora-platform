# @fixora/platform-idempotency

The consumer idempotency and dedupe foundation of the Fixora backend deployables. Created by
**FIX-EVT-004**; the twelfth package under `platform/`. Server-only: one function records a delivered
event as processed, inside the consumer's own transaction, and runs the consumer's effects only on a
first delivery, so a redelivered event creates no second effect. Nothing here dispatches, retries or
publishes (FIX-EVT-003); since **FIX-API-003** it also runs externally retried HTTP operations at most
once per caller and key, inside the transaction that carries their effects (see "HTTP idempotency").

| Item         | Value                                                                                                                                                                                                                                                                                                          |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Directory    | `platform/idempotency` (Repository & Workspace Specification section 2; reserved for FIX-EVT-004 and FIX-API-003)                                                                                                                                                                                              |
| Entry point  | `@fixora/platform-idempotency` (`consumeOnce`, `consumerOperation`, `isConsumerName`, the name grammar and the table name; `runIdempotent` and the HTTP helpers; `receiveOnce`; `HTTP_IDEMPOTENCY_RETENTION`; `forgetHttpRecordsOf`; the statements are internal). `./testing`: `readHttpRecordsOf`, test-only |
| Preset       | `@fixora/tsconfig/node.json`: server-only, so the architecture suite rejects any import from browser-bound code                                                                                                                                                                                                |
| Table        | `platform.idempotency_records`, created by migration `0004_idempotency-records.sql` of `@fixora/platform-database` (Data Architecture section 13)                                                                                                                                                              |
| Dependencies | `@fixora/platform-database` (`Transaction`), `@fixora/shared-types`, `@fixora/event-types` (the envelope type), `@fixora/platform-retention` (the HTTP window, FIX-DATA-007), `@fixora/platform-events` (the actor check of the expiry operation); no driver import, no external dependency                    |
| Authority    | Architecture Constitution sections 6, 10, 22 and 23; Canonical Event Catalog sections 6, 8, 29 and 30; Data Architecture Specification sections 11 and 13; Initial Deployment Specification sections 4, 10 and 40; the FIX-EVT-004 implementation record                                                       |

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
`expires_at`, no trigger. Migration `0011_platform-retention.sql` (FIX-DATA-007) adds the partial
index `idempotency_records_http_unexpired_idx (created_at)` over `http:` rows with a null `expires_at`
(records written before FIX-DATA-007), which the retention expiry uses and which empties itself after
30 days. This package writes `operation`, `idempotency_key` and `status` only; the other columns are
FIX-API-003's. Consumer markers carry no expiry: how long a marker must outlive the last possible
redelivery is the dispatcher's horizon (FIX-EVT-003), recorded as an open decision; the retention
registry of `@fixora/platform-retention` lists them as the deferred class `consumer-dedupe-marker`
(blocked by FIX-ID-004), so until then the table grows by one row per consumer and event, which is
the documented cost of this foundation.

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
A record is honoured for **30 days from its first use** (FD-14 statement 8, decided 2026-11-01,
which supersedes the owner's "unlimited for now" of 2026-10-31): the claim stamps `expires_at` 30 days
after `created_at`, computed in UTC on the database clock from the window of the registry class
`http-idempotency-key` (no window is written in this package's SQL). A record past its window is
treated as absent: the unlocked read never replays it, and under the advisory lock it is released and
the request runs as a first request, whatever its fingerprint, so a key reused after 30 days starts a
new operation instead of answering 409. A record written before FIX-DATA-007 (null `expires_at`)
expires 30 days after its `created_at` in the same UTC reading. While the registry marks
`http-idempotency-key` deferred (the requirement's Ops Fallback for stopping its expiry, a reviewed
registry change), the package still loads, a claim stamps a null `expires_at` and no record is
treated as expired, so keys are honoured without limit until the class is active again. An effect outside the database is not covered; it needs the claim-then-complete protocol
with a lease that FIX-EVT-004 decision D4 recorded. A claim whose handler throws is released before the error
propagates, and a committed record that is not completed is stale (nothing holds its lock) and is
released, so a key can never be stuck in progress.

**Data kept.** A completed record stores the full success body so a retry can be answered with it,
and `actor_id` stores the verified identity, for 30 days (FD-14 statement 8): the retention expiry
job of `fixora-worker` (FIX-DATA-007) deletes it afterwards through `HTTP_IDEMPOTENCY_RETENTION`
(below). Within those 30 days an idempotent route that returns personal or sensitive data keeps a copy
of it here beyond the owning domain's own controls; such a route still returns identifiers rather
than personal data and takes none it does not need in its body (the stored fingerprint is a plain
SHA-256 of the request, which a reader of the table could test guesses against for low-entropy
values).

## A key that does not replay (FIX-DIAG-013)

`runExclusive(database, { operationId, key, actor, leaseMs }, work)` runs `work` unless a request with
the same caller and key is running now (`IDEMPOTENCY_REQUEST_IN_PROGRESS`). It stores no fingerprint
and no answer, so a repeat runs again: for an operation that calls a provider and whose answer must
not be kept. The key is an `in_progress` row in the same `http:` namespace, taken and given back in two
short transactions, so no connection is held while `work` runs, and covered by the same erasure and
expiry. Only a process that stopped leaves a key behind; the next request takes it over when the lease
(at most `MAX_LEASE_MS`, 10 minutes) ends. Every other mutation uses `runIdempotent`.

## Retention expiry (FIX-DATA-007)

`HTTP_IDEMPOTENCY_RETENTION` is the expiry operation of the registry class `http-idempotency-key`
(`RetentionOperation` of `@fixora/platform-retention`, decision D4), bound to that class by
`fixora-worker` and called by the retention expiry job. `expire(tx, { actor, asOf, cutoff,
batchSize })` refuses any actor but the system actor `retention-expiry` (ADR-0012) with a `TypeError`
before any statement, then, in the caller's transaction, deletes at most `batchSize` (at most 10,000)
`http:` rows: first rows whose `expires_at` is at or before `asOf` (`idempotency_records_expires_idx`),
then, with what is left of the batch, rows with a null `expires_at` created at or before the cutoff
(`idempotency_records_http_unexpired_idx`), each with `FOR UPDATE SKIP LOCKED`, so a request holding
its record is never waited on. It returns the count only. `oldestOverdue` gives when the oldest such
row became due. Both carry `operation LIKE 'http:%'`, so consumer (`event-consumer:`) and webhook
(`webhook:`) markers are never deleted or counted, even if a later requirement stamps their
`expires_at`: those classes are deferred in the registry and become active only through a reviewed
registry change with their own operation. The cutoff passed as a `Date` is at most one millisecond
earlier than the database's value, never later, so nothing is deleted early.

## Erasure of a person's HTTP records (FIX-ID-008)

An HTTP record keeps the caller as `actor_id` (`provider:subject`, as the claim stores it) and an
unsalted SHA-256 fingerprint of the request, body included, for the 30-day window. A body can hold
personal data (the contact-address PUT of FIX-ID-008 holds an email address), so the account
erasure must not leave the records behind (G-ID-008-1). `forgetHttpRecordsOf(tx, actors)` deletes
every `http:` record whose `actor_id` is one of the given verified identities, in the caller's
transaction, and returns the count; an empty list sends no statement, a bad argument is a
`TypeError` before any statement, and consumer and webhook markers are never touched. Customer &
Identity's `EraseUserPersonalData` calls it with the person's identity references before it deletes
them. It is the platform's own operation on its own table: the domain never names the table. A
record that another transaction is still writing is not visible to the delete and survives it
until it expires (up to 30 days): erasure runs only for a `CLOSED` account, but a `CLOSED` account
may still request its data export (`POST /me/data-export`, idempotency required), so such a
record, with an empty body and no address, can outlive the erasure. Keying the fingerprint with a sealed secret
(HMAC) platform-wide remains possible later hardening.

`@fixora/platform-idempotency/testing` holds `readHttpRecordsOf(database, actor)`, a test-only
reader of one identity's HTTP records (operation and status only), for integration suites that may
not name a `platform` table.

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
A payment receipt (`webhook:payments.*`) expires 30 days after the claim (class
`webhook-receipt-marker`, G-COM-006-2): FD-14 statement 8 allows that only when the provider redelivers
for less, and Stripe's horizons are recorded. Receipts of other senders keep a null `expires_at` and
nothing deletes them (deferred class `other-webhook-receipt-marker`), because their horizons are not
recorded. After a marker is gone a replay runs `handle` again, so the owning domain must keep its own
record of the event, as Commerce does. A payment receipt also takes a number of the counter
`platform.event_order_seq` (`accepted_no`, migration `0200`); no other row of the table does.
`readLastWebhookReceipt(tx, source, recentMs)` gives the highest number that is kept for a payment source, and whether
one of its reports was accepted within `recentMs` (G-PROD-006-5).

## Tests

`pnpm --filter @fixora/platform-idempotency test` runs the unit suite over the recording fake
transaction of `@fixora/platform-outbox/testing` and the static migration checks.
`DATABASE_URL=postgres://... pnpm --filter @fixora/platform-idempotency test:integration` runs the
real-database proof through the shared test administration of `@fixora/platform-database/testing`
(marker guard, nothing left behind); CI runs it with the other integration suites one task at a time.

## Delivery and the step around it (G-PROD-004-1)

`deliverEvent(transaction, consumer, event)` is what the worker's runner calls: the consumer's one
transaction under `consumeOnce`. A consumer that writes a file may declare `around`, which runs outside
that transaction and must return what `apply()` answered; without it nothing changes. `fileAround` is the
step the privacy-export section writers share: read in a short transaction, write the file with none open,
`apply` (whose handler checks again that the file is still wanted), and remove the file when it is not. It
suits only a write that is safe to repeat, such as a file that is never overwritten. A step that fails after
the event was applied throws `EVENT_CONSUMER_FOLLOW_UP_FAILED`: the marker does not cover that work.

## Bounds

Otherwise in-transaction effects only. A consumer whose external effect is not safe to repeat (a message sent, a vendor called)
needs a claim-then-complete protocol with a lease for crashed consumers, which this foundation does
not define; the first requirement with such a consumer decides it. No expiry of consumer or webhook
markers (deferred classes), no ordering guarantee, no dispatcher, no metric; the retention expiry
job, its schedule and its metrics belong to `@fixora/platform-retention` and
`@fixora/platform-scheduler`.
