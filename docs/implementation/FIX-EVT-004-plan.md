# FIX-EVT-004 - Implementation Record

**Requirement:** `docs/requirements/wave-0/FIX-EVT-004.md` (Consumer idempotency/dedupe foundation; Wave 0, sequence 21 of 41, P0; owner `events`; dependencies FIX-DATA-003 and FIX-EVT-001, both DONE).
**Branch and PR:** `req/FIX-EVT-004-consumer-dedupe`, from `main` `08c1cdad93ce2526aea039de46c0f32b4ddc0bce` (after the FIX-EVT-002 reconciliation, PR #73).
**Decision rule:** on 2026-10-31 the owner removed the per-requirement plan approval (operating model section 2 step 3, recorded on PR #74). The recommended option of every decision in section 1.2 is adopted by the engineering lead and implementation follows at once on this branch; the owner may object or redirect on this pull request at any time.

## 1. Phase 1 plan (2026-10-31)

### 1.1 Understanding

Event delivery is at least once (Constitution section 6 items 6 and 7; Catalog section 6), so a consumer may receive the same event twice, and "duplicate delivery MUST NOT create duplicate business effects" (Constitution section 10 item 7). Catalog section 8 asks consumers to persist the processed event identifier or use an equivalent idempotency mechanism, and notes that external side effects need stronger dedupe. The Data Architecture names the one platform table for idempotency, `platform.idempotency_records` (section 13), keyed by an operation namespace and an idempotency key; the Initial Deployment Specification lists it among the platform tables (section 10), reserves `platform/idempotency` for it (section 4) and describes its use for externally retried operations (section 40, the FIX-API-003 middleware). This requirement delivers the consumer side: a helper that records the processed event in that table **inside the consumer's own transaction**, together with the consumer's effects, so marker and effects commit or roll back together, and a redelivery finds the marker and applies nothing. Nothing here dispatches events (FIX-EVT-003) or handles HTTP idempotency (FIX-API-003).

Sources read: Constitution sections 5, 6, 10, 22, 23, 30 and 31; Catalog sections 6, 7, 8, 9, 29, 30 and 31; Data Architecture sections 5, 6, 11, 12, 13, 27 and 29; Initial Deployment Specification sections 4, 10, 13 and 40; Repository and Workspace Specification section 2; the FIX-DATA-003, FIX-EVT-001 and FIX-EVT-002 implementation records; `platform/database`, `platform/outbox` and `platform/audit` as merged; the FIX-EVT-004 Claude prompt. No historical branch or snapshot exists for this requirement.

### 1.2 Decisions

| ID | Decision | Recommended option, adopted 2026-10-31 under the delegated rule |
| --- | --- | --- |
| D1 | Placement | New Node-only package `platform/idempotency` (`@fixora/platform-idempotency`), the `idempotency/` row `platform/README.md` reserves for FIX-EVT-004 and FIX-API-003; runtime dependencies `@fixora/platform-database` (`Transaction`), `@fixora/shared-types`, `@fixora/event-types` (the envelope type); no driver import, no external dependency. FIX-API-003 adds the HTTP middleware and store to the same package later |
| D2 | Table | Migration `0004_idempotency-records.sql`: `platform.idempotency_records` with the nine Data Architecture section 13 columns, `PRIMARY KEY (operation, idempotency_key)` (the operation namespace section 13 asks for), `status text` constrained to `in_progress`, `completed` or `failed`, `actor_id text` (as the audit table: an actor may be an external identity), `request_hash`, `result_reference` and `response_snapshot_or_hash` as nullable `text`, `created_at timestamptz NOT NULL DEFAULT now()`, `expires_at timestamptz` nullable (no retention period is invented here), a partial index on `expires_at` for a future clean-up job; no foreign key, no trigger (FIX-API-003 must move a record from `in_progress` to `completed` or `failed`); `DELETE` and `TRUNCATE` unguarded, as for the outbox (retention is a later decision; `db:validate` refuses destructive migrations). Statements limited to the forms `db:validate` recognises. FIX-API-003 extends the table by an expand migration if it needs more |
| D3 | Consumer API | `consumeOnce(tx, { consumer, event }, handle)`: `consumer` is a stable name of the form `<domain>.<handler>` (`^[a-z][a-z0-9_-]*(?:\.[a-z0-9_-]+)*$`, at most 100 characters), `event` anything carrying the envelope's `event_id` (a uuid, lower-cased), `handle(tx)` the consumer's effects in the same transaction. One statement: `INSERT INTO platform.idempotency_records (operation, idempotency_key, status) VALUES ('event-consumer:<consumer>', <event_id>, 'completed') ON CONFLICT (operation, idempotency_key) DO NOTHING`. One row affected: first delivery, `handle(tx)` runs and `{ outcome: 'applied', result }` is returned; no row affected: `{ outcome: 'duplicate' }` and the handler never runs. A failure in the handler propagates and rolls the marker back with the effects, so a redelivery retries (at-least-once preserved). Two concurrent deliveries: the second insert waits on the first transaction's uncommitted row and then sees the conflict, or proceeds if the first rolled back; exactly one effect either way. `status` is `completed` because the row becomes visible only when the transaction, effects included, commits |
| D4 | Bounds | In-transaction effects only. An external side effect (a message sent, a vendor called) needs a claim-then-complete protocol with a lease for crashed consumers, a distributed-systems decision the requirement forbids inventing; recorded for the first requirement with such a consumer. No HTTP idempotency (FIX-API-003), no retention or expiry, no ordering guarantee, no dispatcher (FIX-EVT-003) |
| D5 | Test support | `@fixora/platform-database/testing`, a new test-only entry: `createDatabaseTestAdmin(database, { migrations, probeTables, tables, functions })` generalises the marker-guarded administration the audit and outbox suites each copied (approved schemas only, marker asserted before every drop, never `CASCADE`, drops only what it created), plus `migrationSql(fileName)` for the migration files the package owns. The idempotency suite uses it; the audit and outbox suites migrate to it in a follow-up (the FIX-EVT-002 reviewers' finding). The recording fake transaction stays in `@fixora/platform-outbox/testing` and is used here as a development dependency |
| D6 | Errors and logging | No new error code: programming errors (bad transaction, bad consumer name, non-uuid event id, handler not a function) are `TypeError`s before any statement; database failures keep the FIX-DATA-003 codes; the handler's own errors pass through unchanged. No log line: the transaction logs its outcome with the correlation. The `duplicate` outcome is what the dispatcher counts (Catalog section 29, "duplicate count"; FIX-OBS-003) |

Boundary check: none of these selects a vendor, invents a founder, legal or commercial threshold, meets a Constitution section 31 trigger, or changes sequence, ownership, deployables, infrastructure, spend or a security control. The table is the one the Data Architecture names, in the `platform` schema, through the existing migration framework.

### 1.3 Scope

Created: `platform/database/migrations/0004_idempotency-records.sql`; `platform/idempotency/` (`package.json`, `tsconfig.json`, `tsconfig.build.json`, `eslint.config.js`, `vitest.config.ts`, `vitest.integration.config.ts`, `turbo.json`, `README.md`, `src/sql.ts`, `src/consume.ts`, `src/index.ts`, unit tests, `src/consume.integration.test.ts`); `platform/database/src/testing.ts` with its unit test. Modified: `platform/database/package.json` (the `./testing` entry), `platform/database/README.md` (migration 0004, the testing entry), `platform/database/src/cli.test.ts` and `src/migrations/baseline.test.ts` (four migrations), `platform/README.md`, `tests/README.md`, root `README.md`, `scripts/validate-workspace.packages.test.mjs`, `.github/workflows/ci.yml` (comment), `pnpm-lock.yaml`, the requirement record, the progress report (own rows), this record. Untouched: every domain, every deployable, `@fixora/platform-outbox` and `@fixora/platform-events` source, every environment template; no configuration key.

### 1.4 Design: the one statement

```text
consumer transaction (FIX-DATA-003)
  INSERT INTO platform.idempotency_records (operation, idempotency_key, status)
       VALUES ('event-consumer:<consumer>', <event_id>, 'completed')
       ON CONFLICT (operation, idempotency_key) DO NOTHING
  rowCount 1 -> handle(tx): the consumer's effects          -> { outcome: 'applied', result }
  rowCount 0 -> nothing                                     -> { outcome: 'duplicate' }
COMMIT: marker and effects together; a thrown handler rolls both back
```

### 1.5 Tests

Unit (recording fake transaction): the exact statement and parameters; the handler runs with the caller's transaction on a first delivery and its result is returned; a duplicate runs no handler; a thrown handler propagates unchanged; `TypeError`s before any statement (bad transaction, bad or too long consumer name, non-uuid or missing event id, handler not a function); the frozen outcome; an unexpected row count is a defect. Static: migration 0004 columns, primary key, check, index, no destructive statement, `platform` only. Database testing helper: with a fake `Database`, the admin refuses an unmarked schema, drops nothing outside its list, and issues the expected statements in order. Integration (real PostgreSQL, the shared marker guard, migration 0004 applied, everything removed afterwards): AC-01 a first delivery applies one probe effect and a redelivery applies nothing and reports `duplicate`; a handler failure rolls the marker and the effect back and the next delivery applies exactly once; two concurrent deliveries of one event produce exactly one effect; two consumers of the same event each apply once (the namespace); `db:validate` accepts migration 0004 (the static gate). Contract: none beyond FIX-EVT-001's.

### 1.6 Size and risks

Target under about 1,300 lines including the migration, the shared test administration and tests. Risks: a concurrent duplicate waits on the first transaction's lock until it finishes (correct, documented); the new testing entry of `@fixora/platform-database` is a public test-only surface, kept small and refused outside test files by the shared lint preset; the migration must stay within the forms `db:validate` recognises (checked locally and in CI).

## 2. Phase 2 implementation record

Appended after the implementation is verified.
