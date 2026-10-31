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

## 2. Phase 2 implementation record (2026-10-31)

The owner recorded "Approved D1-D6" on pull request #72 on 2026-10-31. Implemented on `req/FIX-EVT-002-transactional-outbox` from `main` `6395eea` (after the FIX-EVT-001 reconciliation, PR #71), in the same pull request as the plan. Verification ran on macOS with pnpm 12.6.0 and the pinned Node v24.21.0 against a local PostgreSQL 16 with a fresh, empty dedicated database `fixora_test`, and on GitHub by the CI gate.

### 2.1 Files created

| Path | Purpose |
| --- | --- |
| `platform/database/migrations/0003_outbox-events.sql` | D2 and D3: `platform.outbox_events` with the fifteen Data Architecture section 12 columns plus `actor_type` and `actor_id`; `id` without a default; `CHECK (event_version >= 1)` and `CHECK (attempt_count >= 0)`; the four indexes (unpublished by `recorded_at` as a partial index, aggregate, type and time, correlation); the `BEFORE UPDATE` trigger `outbox_events_reject_event_change` with `platform.outbox_events_event_immutable()`, which rejects a change to any of the fourteen event columns and leaves `published_at`, `attempt_count` and `last_error` writable; a table comment. Every statement is in a form `db:validate` recognises |
| `platform/outbox/package.json`, `tsconfig.json`, `tsconfig.build.json`, `eslint.config.js`, `vitest.config.ts`, `vitest.integration.config.ts`, `turbo.json` | `@fixora/platform-outbox` (D1), Node.js preset; entries `.` and `./testing`; runtime dependencies `@fixora/platform-database`, `@fixora/platform-events`, `@fixora/platform-observability`, `@fixora/event-types`, `@fixora/shared-types`; `@fixora/platform-errors` and `@fixora/platform-config` are development dependencies used only by tests (review finding); scripts `test` (unit, integration files excluded) and `test:integration` (one file at a time, 60 s timeout); the package-level `turbo.json` adds `../../contracts/events/**` and the 0003 migration to the `test` inputs so a contract-only or migration-only change can never replay a cached pass |
| `src/outbox.ts` | D4: `createOutbox({ contracts, now?, generateId? })` and `append(tx, input)`. Every input field is read exactly once into locals; a bad transaction, wrong keys, a non-string type or non-number version, an invalid `occurred_at`, a payload holding a non-JSON value (checked with `jsonParam` before validation so the error class never depends on the schema), no unit of work, a `causation_id` that differs from the unit of work's and an id source that does not return a uuid are `TypeError`s before any statement; `event_id` and `recorded_at` minted; times rendered from the instant (`new Date(getTime()).toISOString()`); the five identifier fields and `event_id` lower-cased before validation so the row equals the envelope; `assertValidEvent`; one fourteen-parameter `INSERT`; the affected-row count checked; the frozen validated envelope returned |
| `src/backlog.ts` | D5: `readOutboxBacklog(tx)` from one statement; the count is accepted only as decimal digits (`count(*)::text`), the oldest time as `Date`, string or `null`; anything else is a `TypeError` |
| `src/sql.ts`, `src/guards.ts` | the two statements, internal (not exported from the entry: a row enters the table only through `append`); the `Transaction` duck-type guard shared by the two modules |
| `src/index.ts` | root entry: `createOutbox`, `readOutboxBacklog`, `OUTBOX_TABLE` and the public types |
| `src/testing.ts` | `createRecordingTransaction` (records statements and parameters, answers with given rows or rejects with a given error) and `jsonParamText`; test-only by contract, refused outside test files by the shared lint preset |
| `src/test-support/outbox-test-admin.ts` | the marker-guarded administration of the dedicated test database after the FIX-SEC-003 pattern: `assertDedicated`, `setUp` (provision, mark, apply migration 0003, create the probe table `operations.evt002_probe_order`), `tearDown` (probe table, outbox table, trigger function, leftover ledger, then the schemas; the marker asserted before every drop; never `CASCADE`). Not exported |
| `src/outbox.test.ts`, `backlog.test.ts`, `migration.test.ts`, `index.test.ts` | 20 unit tests (section 2.4) |
| `src/outbox.integration.test.ts` | 7 tests against the real database (section 2.4) |
| `platform/outbox/README.md` | usage, failure behaviour, the correlation constraint, the backlog read, the table, tests, bounds and the fixed row-to-envelope mapping FIX-EVT-003 relies on |

### 2.2 Files modified

| Path | Change |
| --- | --- |
| `platform/database/src/cli.test.ts`, `src/migrations/baseline.test.ts` | the migration set is now three files (`0001..0003`); no source change in `@fixora/platform-database` |
| `platform/README.md` | the `outbox/` row and an "Events through `@fixora/platform-outbox`" bullet |
| `platform/database/README.md` | the migration 0003 paragraph and the platform-table note |
| `tests/README.md`, `README.md` | the integration-suite row names the outbox suite; the layout row names FIX-EVT-002 |
| `scripts/validate-workspace.packages.test.mjs` | one line, `'platform/outbox'` |
| `.github/workflows/ci.yml` | the comment on the serialised integration step names the outbox suite; no step changed |
| `pnpm-lock.yaml` | the `platform/outbox` importer (+46 lines); no external dependency |
| `docs/requirements/wave-0/FIX-EVT-002.md` | status DONE; six acceptance criteria and five Definition-of-Done boxes ticked, in the implementation commit |
| `docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md` | this requirement's own rows only: IN PROGRESS, implemented on this branch and awaiting merge (Operating Manual section 24 branch rule); the claims block's `awaiting_merge` |
| this record | section 2 |

Untouched: `@fixora/platform-database` source, `@fixora/platform-events`, `@fixora/platform-observability`, `contracts/events`, every domain, every deployable, every environment template; no configuration key, no new error code, no log line, no ADR.

### 2.3 Size

1,670 insertions and 39 deletions in 32 files: 381 lines of package source (writer 242, backlog 52, statements 14, guard 7, entry 18, testing entry 48), 139 of test administration, 770 of tests (467 unit, 303 integration), 65 of migration and 100 of package configuration, about 1,455 in all against the plan's target of about 1,500; the package README (113), the lockfile (46) and the documentation changes (56) add 215.

### 2.4 Tests

`@fixora/platform-outbox` unit suite: 4 files, 20 tests, all passing, over the recording fake transaction and the fixture contracts of `@fixora/platform-events/testing`.

- `outbox.test.ts` 11: misconfiguration refused and the writer frozen; exactly one parameterised insert with the fourteen parameters in order, JSON parameters equal to the payload and metadata, the returned envelope equal to the registered example and frozen; the correlation taken from the unit of work and refusal outside one with nothing sent; identifiers lower-cased so the row equals the envelope; programming errors (bad transaction, missing or extra key, `metadata` or `event_id` supplied, invalid or non-`Date` `occurred_at`, bad clock, `Symbol` type, string version, non-uuid id source) before any statement; six contract refusals (pending type, unregistered type, unsupported version, wrong producer, invalid payload, non-uuid aggregate) as `EVENT_CONTRACT_VIOLATION` with no payload value in the error and nothing sent; a non-uuid correlation in the unit of work refused with nothing sent; a database failure propagated unchanged and an unexpected row count treated as a defect; a payload holding `undefined`, a `Date` or a `bigint` refused as a `TypeError` naming the path, before validation; each input field read once and UTC instants stored whatever a `Date` subclass prints; a `null` causation taking the unit of work's, the same identifier accepted in any case, a different one refused before any statement, and the input the only source when the unit of work names none.
- `backlog.test.ts` 3: the one statement, count and oldest time, frozen result; empty backlog and a textual timestamp; refusals of a bad transaction, no row, a numeric (not text) count, a negative, `many`, `''`, `' 3 '`, `1e2`, `0x10`, `+4`, a numeric oldest and an unparsable oldest.
- `migration.test.ts` 4: the seventeen columns in order with `id` undefaulted; the four indexes, the trigger and the comment; no destructive or transaction-control statement outside comments and the function body, every target in the `platform` schema; the insert names exactly the fourteen writer columns and none of the dispatcher's.
- `index.test.ts` 2: the exact export surface of both entries.

`outbox.integration.test.ts` 7 (AC-01, AC-03), against the real PostgreSQL through the dedicated test database, each test under its own correlation with its own probe rows: the state change and the outbox row commit together and all seventeen columns of the row equal the returned envelope; a contract violation rolls the state change back with nothing stored; a failure after the append rolls the appended row back with the state change; a duplicate `event_id` is `DATABASE_CONSTRAINT_VIOLATION` and the second transaction rolls back; an `UPDATE` to `payload_json`, `event_type`, `occurred_at` or `causation_id` is `DATABASE_STATEMENT_FAILED` while `published_at`, `attempt_count` and `last_error` can be set; the backlog grows by the rows appended, reports an oldest time no later than the first, and shrinks back when those rows are published; outside a unit of work nothing is sent and nothing changes. `pnpm db:validate` accepts migration 0003 (the static gate); the independent reviewer additionally verified the trigger against every one of the fourteen event columns with a rolled-back `psql` probe.

### 2.5 Review

- `/code-review` (medium): ten findings. Applied: the insert statement removed from the public entry (a one-line bypass of validation); the backlog count accepted only as decimal digits; `@fixora/platform-errors` moved to the development dependencies; the backlog integration test made self-contained; `causation_id` defaulted from the unit of work when `null` and a different identifier refused (the observability package documents the context pair as "exactly the pair an outbox row stores"); non-JSON payload values refused before validation so the error class never depends on the schema. Recorded rather than changed here: a client-chosen non-uuid correlation forwarded by a boundary into the unit of work makes every outbox-backed operation of that request fail (the outbox never mints or guesses a correlation; the rule for the boundary is in the README's "Correlation" section and in 2.7); correlation case differs between the outbox's `uuid` column and the audit table's `text` column whatever this package does (documented); the marker-guard test admin is a third copy of the pattern and the `Transaction` guard a second (follow-ups in 2.7).
- Independent fresh-context reviewer (adversarial; re-ran every check; probed the trigger on all fourteen columns with `psql`; probed the built package with getters, proxies, prototype keys, `Symbol`, `-0`, non-JSON values and a Turborepo dry run): verdict approve, conditional on this record being written before the implementation commit. Low-severity items, all applied: `occurred_at` was read twice and its `toISOString` trusted (a `Date` whose method printed an offset form reached the row as an offset string); the lax count parser; the dependency placement; the order-coupled integration tests; the README failure table; the `ci.yml` comment. Nits applied: a `Symbol` type or a string version and a non-uuid id source are the package's own `TypeError`. Nits left as recorded: `-0` in a payload is stored as `0` (JSON) while the returned envelope keeps `-0`; the package `turbo.json` inputs for `test:integration` are redundant with the root's `cache: false`. Found sound: no statement for an unvalidated event; `hasExactKeys`; lower-casing before validation; `jsonParam` use; the trigger's coverage and message; the test admin's guard, `CASCADE`-free teardown and the database left with only `public` so the audit suite runs clean afterwards; the `/testing` import restriction; the Turborepo inputs; scope (nothing of FIX-EVT-003 or FIX-EVT-004); no payload value or `DETAIL` reaches an error or a log.

### 2.6 Commands executed and results

| Command | Result |
| --- | --- |
| `pnpm install --frozen-lockfile` | passed; the `platform/outbox` importer only |
| `pnpm exec turbo run typecheck lint test --filter=@fixora/platform-outbox` | passed; 20 of 20 in 4 files |
| `DATABASE_URL=... pnpm --filter @fixora/platform-outbox test:integration` | passed; 7 of 7 against PostgreSQL 16 |
| Root `pnpm lint`, `format:check`, `typecheck`, `test:architecture`, `test`, `build`, `bundles:check`, `db:validate`, `events:validate` | all nine passed on the final head: lint (validator 34 rules, 44 workspace packages; secret scan OK), format check, typecheck, architecture suite 13 of 13, every root tooling test and package suite (`@fixora/platform-database` 341 tests with the two updated expectations), build, bundle check, `db:validate OK: 3 migrations (0001..0003)`, `events:validate` OK |
| `DATABASE_URL=... pnpm test:integration --concurrency=1` | passed: database 3 files, outbox 1, audit 1, one task at a time as CI runs them |
| `node scripts/progress-metrics.mjs --check` | `PROGRESS_REPORT_STALE` and `PROGRESS_NEXT_MISMATCH` only, as on every requirement branch (the report cites the `main` of the branch point and this record is DONE in the working tree); both clear at the section 24 reconciliation after the merge |
| `pnpm exec prettier --check .`; `node scripts/scan-secrets.mjs` after staging; `pnpm progress-site:build`; `node scripts/engineering-control/check-planning-docs.mjs` | clean; OK; OK; Planning docs OK |
| GitHub Actions `CI` on pull request #72 | the run on the final head is linked from the pull request's checks and is a precondition of the merge under the delegated-merge rule |

### 2.7 Lifecycle, open decisions and follow-ups

- Requirement record: DONE with 11 of 11 boxes ticked in this commit; founder-facing DONE arrives at merge, followed by the section 24 reconciliation.
- ADR: none created or needed; no section 31 trigger (section 1.2).
- Open decisions for the owner: none. Deferred, recorded so nothing is silently decided: retention and clean-up of published rows (the Initial Deployment Specification lists outbox clean-up as a scheduled job; no retention period is set here); no bound between `occurred_at` and `recorded_at` (FIX-EVT-003 and FIX-OBS-003 observe lag).
- One tightening beyond the D4 wording, recorded: when the unit of work names a causation, a `null` input takes it and a different identifier is refused. It follows the observability package's own statement that the context pair is what an outbox row stores.
- Constraint for FIX-API-001 (the HTTP boundary): the unit of work's correlation must be a uuid, so the boundary must mint one (lower-case) whenever the inbound identifier is not a uuid; otherwise every outbox-backed operation of that request fails by design.
- Follow-ups: consolidate the three marker-guard test administrations (`platform/database`, `platform/audit`, `platform/outbox`) into one parameterised helper, proposed as a `./testing` entry of `@fixora/platform-database`, when the next integration suite arrives; export a `Transaction` guard from `@fixora/platform-database` and drop the two local copies; FIX-EVT-003 reads rows into envelopes with the mapping fixed in the README and owns `published_at`, `attempt_count` and `last_error`; FIX-EVT-004 owns consumer deduplication; FIX-OBS-003 turns `readOutboxBacklog` into a metric and alert; the first domain call site arrives with the first domain requirement that emits a registered event.
