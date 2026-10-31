# FIX-EVT-002 - Implementation Record

**Requirement:** `docs/requirements/wave-0/FIX-EVT-002.md` (Transactional outbox; Wave 0, sequence 20 of 41, P0; owner `events`; dependencies FIX-DATA-003 and FIX-EVT-001, both DONE).
**Branch and PR:** `req/FIX-EVT-002-transactional-outbox`, from `main` `6395eea046ae5221493cf2e2d23f3acd37541ace` (after the FIX-EVT-001 reconciliation, PR #71).
**History:** a Phase 1 plan and an unverified implementation snapshot existed before the 2026-10-31 rollback (branch `handoff/FIX-EVT-002-snapshot-2026-10-24`, never merged). They are reference material only; this plan is written afresh against the FIX-EVT-001 contracts as merged.

## 1. Phase 1 plan (2026-10-31)

### 1.1 Understanding

A critical business change and the event announcing it must be saved together or not at all (Constitution sections 5.7 and 6.5; Day-4 section 13.5; Catalog section 7; Data Architecture section 11). The transaction foundation of FIX-DATA-003 gives every operation one all-or-nothing unit of work, and FIX-EVT-001 gives every event a validated envelope and contract. What is missing is the table the Data Architecture mandates, `platform.outbox_events` (section 12; Initial Deployment Specification section 13), and the one function a domain operation calls inside its transaction to append a validated event to it. Dispatching rows to queues and consumers, retries, back-off and failure visibility are FIX-EVT-003; consumer dedupe is FIX-EVT-004. This requirement writes rows and lets an operator see the backlog; it reads nothing for delivery and runs no worker.

Sources read: Constitution sections 5, 6, 7, 10, 22, 23, 30, 31; Day-4 sections 13.4 and 13.5; Catalog sections 2, 3, 7, 9, 10 and 29; Data Architecture sections 5, 10, 11 and 12; Initial Deployment Specification sections 13 and 46; Repository and Workspace Specification sections 2 and 6; `platform/README.md`; the FIX-DATA-002, FIX-DATA-003, FIX-SEC-003 and FIX-EVT-001 implementation records; `platform/audit` as the precedent for a platform table written inside the caller's transaction.

### 1.2 Decisions

| ID | Decision | Recommendation |
| --- | --- | --- |
| D1 | Placement | New Node-only package `platform/outbox` (`@fixora/platform-outbox`), the `outbox/` row `platform/README.md` already reserves for FIX-EVT-002 and FIX-EVT-003; runtime dependencies `@fixora/platform-database` (`Transaction`, `jsonParam`), `@fixora/platform-events` (`validateEvent`, `assertValidEvent`, `EventContracts`), `@fixora/platform-observability` (`getContext`), `@fixora/event-types`, `@fixora/shared-types`; no driver import, no external dependency |
| D2 | Table | Migration `0003_outbox-events.sql`: the fifteen Data Architecture section 12 columns by name plus `actor_type` and `actor_id`, which envelope v1 (FIX-EVT-001, D5) requires and the column list predates; `uuid` for identifiers, `timestamptz` for times, `jsonb` for payload and metadata; `id` is the envelope's `event_id`, supplied by the writer, no database default, so only a fully validated event can be inserted; the four indexes section 12 names (unpublished by recorded time as a partial index, aggregate, type and time, correlation); `CHECK` constraints for `event_version >= 1` and `attempt_count >= 0`; no foreign key (aggregates live in domain schemas, Data Architecture section 10). Statements limited to the forms `db:validate` recognises |
| D3 | Immutability | A trigger rejects an `UPDATE` that changes any event column (`id`, type, version, aggregate, payload, metadata, times, correlation, causation, market, actor); `published_at`, `attempt_count` and `last_error` stay writable for FIX-EVT-003. An event states a fact (Catalog sections 2 and 5): the dispatcher may mark delivery, never rewrite what is delivered. `DELETE` and `TRUNCATE` are not guarded here: retention and clean-up are a later decision (Initial Deployment Specification lists "outbox cleanup/monitoring" as a scheduled job) and `db:validate` already refuses destructive migrations |
| D4 | Writer API | `createOutbox({ contracts, now?, generateId? }).append(tx, input)`: the owning operation passes its `Transaction` and an input of exactly `event_type`, `event_version`, `producer`, `aggregate_type`, `aggregate_id`, `occurred_at` (Date), `actor_type`, `actor_id`, `market_id` (uuid or null), `causation_id` (uuid or null), `payload`. The outbox mints `event_id` (`randomUUID`) and `recorded_at` (`now()`), takes `correlation_id` from the current unit-of-work context and refuses to run outside one (an event always belongs to a journey; the outbox never mints a correlation), builds `metadata` as `{ producer, schema }`, validates the whole envelope with `assertValidEvent` (so a pending type, an unsupported version, a wrong producer or an invalid payload throws `EVENT_CONTRACT_VIOLATION` before any statement), then sends one parameterised `INSERT` through `tx.query` and returns the frozen validated `EventEnvelope`. A `TypeError` or contract violation inside the caller's callback rolls the whole transaction back (FIX-DATA-003 protocol): AC-01 |
| D5 | Backlog visibility | `readOutboxBacklog(tx)` returns `{ unpublished, oldestUnpublishedRecordedAt }` from one fixed statement over the partial index; read-only, no threshold, metric or alert (those are FIX-OBS-003 and FIX-EVT-003). It answers "is there a backlog?" for the only asynchronous state this requirement creates (Constitution section 22; Operating Manual section 17) |
| D6 | Errors and logging | No new error code: programming errors are `TypeError`s before any statement; contract failures are FIX-EVT-001's `EVENT_CONTRACT_VIOLATION`; database failures keep the FIX-DATA-003 codes (a duplicate `event_id` is `DATABASE_CONSTRAINT_VIOLATION`, a trigger rejection `DATABASE_STATEMENT_FAILED`). No log line: the transaction writes its own, carrying the correlation; the row carries the event identity. No payload value ever appears in an error |

None of these is a Constitution section 31 trigger: the table is the one the Data Architecture mandates in the existing PostgreSQL, in the `platform` schema the migration framework already owns; the event-delivery model is unchanged (delivery itself is FIX-EVT-003). The owner records the decisions on the pull request before implementation begins.

### 1.3 Scope

**In:** `platform/outbox` package (writer, backlog read, errors wiring, `./testing` with an in-memory `Transaction` recorder for producer tests); migration `0003_outbox-events.sql` in `platform/database/migrations`; unit tests over a fake transaction; integration tests against the real PostgreSQL named by `DATABASE_URL` under the shared marker guard (AC-01: the row and a probe state change commit together and roll back together; AC-03: an invalid event, a duplicate id and a forbidden update are refused); READMEs (`platform/README.md` row and contract bullet, `platform/database/README.md` migration list, `tests/README.md`); the workspace validator's package list; this record; requirement status in the implementation commit.

**Out:** the dispatcher, queues, BullMQ, retries, back-off, `published_at` updates, dead letters (FIX-EVT-003); consumer dedupe and the idempotency table (FIX-EVT-004, FIX-API-003); any domain call site; retention or clean-up of outbox rows; metrics (FIX-OBS-003); any change to FIX-EVT-001's contracts beyond consuming them.

### 1.4 Design: the one statement

```sql
INSERT INTO platform.outbox_events (id, event_type, event_version, aggregate_type, aggregate_id, payload_json, metadata_json,
  occurred_at, recorded_at, correlation_id, causation_id, market_id, actor_type, actor_id)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
```

`published_at`, `attempt_count` (default 0) and `last_error` take their defaults. Timestamps are stored from the validated envelope's RFC 3339 strings; identifiers are stored as `uuid`. The row-to-envelope mapping is fixed here (column of the same name; `event_id` is `id`; `payload` and `metadata` are the two `jsonb` columns) so FIX-EVT-003's reader reconstructs exactly the envelope that was validated.

### 1.5 Tests

Unit (fake `Transaction` recording statements and parameters): input shape and type refusals before any statement; missing unit-of-work context refused; the exact statement and parameter order; `event_id` and `recorded_at` minted once; the returned envelope frozen and equal to what was inserted; contract violations propagated unchanged; `readOutboxBacklog` parsing (bigint count as text, `null` oldest). Integration (real PostgreSQL, marker guard, migration 0003 applied by the admin helper, everything removed afterwards): a probe table change and the outbox row commit together; a thrown contract violation rolls both back; a database failure rolls both back; a duplicate `event_id` is `DATABASE_CONSTRAINT_VIOLATION`; an `UPDATE` to an event column is rejected by the trigger while `published_at` can be set; the backlog query reflects inserted and published rows; `db:validate` accepts migration 0003 (the static suite). Contract: none beyond FIX-EVT-001's. The integration suite shares the test database and runs one task at a time (CI already does).

### 1.6 Size and risks

Target under about 1,500 lines including the migration, the admin helper and tests. Risks: the migration must stay within the forms `db:validate` recognises (checked locally and in CI); the integration suite must leave the shared database as the other suites expect (the audit package's admin pattern is reused); `occurred_at` is supplied by the caller and could be far from `recorded_at` (no bound is set here; FIX-EVT-003 and FIX-OBS-003 observe lag).

## 2. Phase 2 implementation record

Appended after the owner records D1 to D6 and the implementation is verified.
