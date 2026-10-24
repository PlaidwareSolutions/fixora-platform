# @fixora/platform-outbox

Transactional outbox persistence for the Fixora backend deployables. Created by **FIX-EVT-002**.
Server-only. An owning domain records a canonical event in the same PostgreSQL transaction as the
state change it announces, so the state change and the event commit together or not at all
(Architecture Constitution section 6.5; Day-4 Target Architecture section 13.5). Dispatch comes
later and is not here (FIX-EVT-003).

| Item         | Value                                                                                                                                                                                                                              |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Directory    | `platform/outbox` (Repository & Workspace Specification section 2)                                                                                                                                                                 |
| Entry point  | `@fixora/platform-outbox`                                                                                                                                                                                                          |
| Preset       | `@fixora/tsconfig/node.json`: server-only, so the architecture suite rejects any import from browser-bound code (`ARCH_BROWSER_SERVER_IMPORT`)                                                                                     |
| Table        | `platform.outbox_events`, created by migration `0003_outbox-events.sql` of `@fixora/platform-database`                                                                                                                             |
| Dependencies | `@fixora/platform-database` (`Transaction`, `jsonParam`), `@fixora/platform-events` (`EventValidator`, `assertValidEvent`), `@fixora/platform-observability` (`getContext`), `@fixora/event-types`, `@fixora/shared-types`         |
| Authority    | Architecture Constitution section 6; Canonical Event Architecture & Catalog sections 3 to 10 and 24 to 29; Data Architecture Specification sections 11 and 12; Initial Deployment Specification section 13; the FIX-EVT-002 record |

## Usage

```ts
import { createEventValidator, loadEventContracts } from '@fixora/platform-events';
import { createOutbox } from '@fixora/platform-outbox';

// Once per process, in the bootstrap (FIX-API-001 and the worker bootstrap):
const outbox = createOutbox({
  validator: createEventValidator(await loadEventContracts(contractPaths)),
});

// Inside the owning command, in the request or job context, in the transaction that changes state:
await database.transaction(async (tx) => {
  await repository.grantConsent(tx, consent); // the state change
  await outbox.append(tx, {
    event_type: 'fixora.customer_identity.consent_granted',
    event_version: 1,
    producer: 'customer-identity', // the producing domain; must equal the registry owner
    aggregate_type: 'Consent',
    aggregate_id: consent.id,
    occurred_at: consent.grantedAt,
    actor_type: actorType, // from server-side state, never from the request
    actor_id: actorId,
    market_id: marketId, // or null without market context
    causation_id: commandId, // the direct cause's UUID, or null
    payload: { user_id, consent_type, scope, status: 'GRANTED', effective_at },
  });
});
```

`append` returns the recorded envelope v1 event, frozen. Every input key is required, an unknown key
is refused, and nothing is defaulted.

## The record

| Column                                                | From                                                              |
| ----------------------------------------------------- | ----------------------------------------------------------------- |
| `id`                                                  | the envelope `event_id`, generated per append (`randomUUID`)      |
| `event_type`, `event_version`                         | the input; must be a REGISTERED identity                          |
| `aggregate_type`, `aggregate_id`                      | the input                                                         |
| `payload_json`                                        | `payload`, validated against the registered payload schema        |
| `metadata_json`                                       | `{ producer, schema: '<event_type>.v<event_version>' }`           |
| `occurred_at`                                         | the input `Date`                                                  |
| `recorded_at`                                         | the outbox clock at append time                                   |
| `correlation_id`                                      | the current unit of work (`getContext()`), never minted here      |
| `causation_id`, `market_id`, `actor_type`, `actor_id` | the input                                                         |
| `published_at`, `attempt_count`, `last_error`         | `NULL`, `0`, `NULL`; written only by the dispatcher (FIX-EVT-003) |

Identifiers are stored and returned in canonical lower case and instants as `toISOString()` (UTC,
millisecond precision), so a stored row maps back to exactly the returned envelope: `event_id` is
`id`, `payload` is `payload_json`, `metadata` is `metadata_json`, times are the stored instants as
`toISOString()`, and every other field is the column of the same name.

## Validation and failure behaviour

Nothing is sent before the event is valid. In order:

| Situation                                                                                                                                                       | Result                                                                                      |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `tx` not a `Transaction`; input not a plain object with exactly the eleven keys; invalid `occurred_at`                                                          | `TypeError`, no statement                                                                   |
| no unit-of-work context                                                                                                                                         | `TypeError`, no statement; the outbox never mints a correlation                             |
| PENDING, unregistered or unknown-version event; producer not the registry owner; invalid payload; non-UUID identifier, including a non-UUID context correlation | `EVENT_CONTRACT_VIOLATION`, no statement; issue codes and pointers on `cause`, never values |
| duplicate `id`                                                                                                                                                  | `DATABASE_CONSTRAINT_VIOLATION`                                                             |
| any other database failure, including a payload string containing U+0000, which `jsonb` cannot store                                                            | its FIX-DATA-003 code (`DATABASE_*`), unchanged                                             |
| `UPDATE` of an event column of a recorded row                                                                                                                   | rejected by the database trigger (`DATABASE_STATEMENT_FAILED`)                              |

Every failure throws. Inside the caller's transaction callback it rolls the whole transaction back,
state change included, and by the FIX-DATA-003 protocol a failed insert rolls the transaction back
even if the callback swallows the error. An ambiguous commit (`DATABASE_COMMIT_UNKNOWN`) leaves the
state change and the event together, both present or both absent; the caller reconciles before any
retry. No error code is defined here, and the package never opens, commits or rolls back a
transaction or holds a `Database`.

## Lifecycle, idempotency and ordering

A row is inserted unpublished (`published_at IS NULL`, `attempt_count = 0`) and becomes published
when the dispatcher marks it (FIX-EVT-003). No other lifecycle state exists yet: claiming, locking,
next-attempt time, terminal failure and dead-letter states arrive with the dispatcher by forward
migration. Delivery is at least once; `event_id` is stable across redelivery, so consumers
deduplicate on it (FIX-EVT-004). No global order is promised and no per-aggregate sequence is
stored. Command-level idempotency is the caller's (FIX-API-003): a deduplicated command appends
nothing twice. Event columns are immutable once recorded; `DELETE` is not guarded here and no
cleanup exists, because retention is open (FD-14).

## Backlog visibility

`readOutboxBacklog(tx)` returns `{ unpublished, oldestUnpublishedRecordedAt }` from one fixed read
served by the partial unpublished index. No threshold, alert or metric is decided here: metrics are
FIX-OBS-003's, retry and failure visibility FIX-EVT-003's.

## Security and observability

Nothing is logged here: the caller's transaction writes its own log line with result, duration,
statement count, error code and correlation, and the row exists if and only if that transaction
committed. Payloads are never logged; their content is governed by the registered schema and
classification. A `SecretValue` is refused by `jsonParam`. Both statements are fixed and
parameterised. `metadata.producer` is declared by the caller; the registry-owner check catches
mistakes, and code review and the manifest's `publishes` list remain the guard. Restricting access
to sensitive event categories by database role is open (FIX-SEC-001, FIX-DEP-001).

## Testing

```text
pnpm --filter @fixora/platform-outbox test                                   # unit, hermetic
pnpm --filter @fixora/platform-outbox test:contract                          # the real contracts tree
DATABASE_URL=postgres://... pnpm --filter @fixora/platform-outbox test:integration
```

The unit suite drives `append` against a recording fake transaction with fixture contracts (one
REGISTERED and one PENDING fixture identity), proves every refusal sends no statement, and guards
the envelope-to-column mapping, the insert statement and the trigger's immutable column list against
drift. The contract suite appends every canonical example of every REGISTERED event in
`contracts/events`. The integration suite runs against the dedicated test database of
`@fixora/platform-database` under the same marker guard, using only that package's public API and
the real contracts tree: it applies migration `0003` and a probe table standing in for domain state,
and proves that state and event commit together, that a failure on either side rolls both back
(also when the callback swallows the error), that contract violations and a missing context fail
closed, that recorded events cannot be rewritten while the dispatch columns can be written, that
concurrent transactions stay independent, the backlog read, and that no log line carries a payload
value. It fails closed without `DATABASE_URL`, removes everything it created (and the leftovers of an
interrupted run before it starts), and runs on its own rather than concurrently with the database
and audit suites.

## Boundaries

Not here, deliberately: dispatch, claiming, locking, retry, backoff, publication marking, failure and
dead-letter states and the `outbox.dispatch` job (FIX-EVT-003); consumer inbox and deduplication
(FIX-EVT-004); metrics and alerts (FIX-OBS-003); a reader API; deletion, retention, archiving and
partitioning (FD-14); queues and Redis (FIX-DATA-005); a bootstrap, endpoint, environment variable
or configuration; where the deployables read the contract files at runtime (FIX-API-001, the worker
bootstrap owner, deployment packaging); a system actor identity for jobs (FIX-EVT-001 open item
O-2); database roles and grants; registering events, which each owning domain does.
