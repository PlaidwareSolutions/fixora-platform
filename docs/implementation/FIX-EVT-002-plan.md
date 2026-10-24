# FIX-EVT-002 - Implementation Record

**Requirement:** FIX-EVT-002 - Transactional outbox
**Wave / Sequence:** 0 - Platform Foundation / 20 of 41
**Branch:** `req/FIX-EVT-002` (worktree at `691c232`, "Merge pull request #56 from
PlaidwareSolutions/req/FIX-EVT-001"; the controller records the full trusted-main SHA)
**Status:** PHASE 2 IMPLEMENTED (plan revision 1 approved as git blob
`3e1dd0be7bc81c0de066cb6c47a05adf86a04917`, commit `4316a7e2666f`), awaiting independent review and
Phase 3 verification by the controller. The requirement record stays READY and the co-founder
progress report is untouched.

This record exists because the Repository & Workspace Specification section 11 places
implementation plans at `docs/implementation/<requirement-id>-plan.md`. It does not override
architecture authority. The Master Requirements Catalog is not modified. Section 1 is the Phase 1
plan. Section 2 will hold the Phase 2 implementation record, and section 3 the Phase 3
verification and completion report.

## Revision history

| Revision | Date | Change |
| --- | --- | --- |
| 1 | 2026-10-23 | Initial Phase 1 plan |
| - | 2026-10-23 | Phase 2 implementation record (section 2); correction round 1 (section 2.7) |

## 1. Proposed Plan (Phase 1, 2026-10-23, revision 1)

### 1.0 Risk classification, founder decisions and open items

#### 1.0.1 Founder decisions applied

This prompt lists no founder decision specific to FIX-EVT-002. The plan applies, without
reopening them, the binding decisions already on `main` that govern it:

| Decision | Effect on FIX-EVT-002 |
| --- | --- |
| FIX-EVT-001 D3 (envelope v1, two-level registry, naming) | The outbox stores and later dispatches envelope v1 exactly: flat `actor_type`/`actor_id`, UUID `correlation_id`, UUID-or-`null` `causation_id` and `market_id`, closed `metadata {producer, schema}`. Only REGISTERED `(event_type, event_version)` identities can be appended; PENDING ones are not publishable (Catalog 24) |
| FIX-EVT-001 D4 (Ajv 8.20.0 for `@fixora/platform-events` only) | The outbox validates through `@fixora/platform-events` and never imports Ajv itself; no new third-party dependency |
| FIX-EVT-001 D3 / FD-14 placeholder | No retention, purge or cleanup of outbox rows is implemented; FD-14 stays OPEN |
| Automation Risk Policy (2026-10-21) | Risk classification below; DONE and merge follow that policy, never this record |

#### 1.0.2 Risk classification (engineer's assessment, for Codex and the controller)

**LOW RISK**, within the established architecture and approved requirement scope (Automation Risk
Policy section 3):

- the table is mandated and specified (`platform.outbox_events`, "mandatory", Initial Deployment
  Specification section 13; "minimum" column set, Data Architecture section 12); the directory
  (`platform/outbox/`, Workspace Specification section 2, `platform/README.md` row "FIX-EVT-002,
  FIX-EVT-003") and the module (`OutboxPlatformModule`, Initial Deployment Specification section 6)
  are approved;
- the two columns added beyond the documented minimum (`actor_type`, `actor_id`) carry fields that
  founder decision D3 already makes mandatory in envelope v1, and the FIX-EVT-001 record hands
  exactly this storage decision to FIX-EVT-002 (finding F-4, hand-off H-2). "Minimum" permits
  additional columns. No envelope field, event or registry entry changes;
- no new dependency, technology, deployable, queue, endpoint, environment variable, CI, governance
  or architecture-document change; the migration is additive (`CREATE` only); no authorization,
  secret or security control changes; no architecture-test classification or exception.

The reviewer must confirm one point specifically: that the actor columns, `id` holding the
envelope `event_id`, and the event-immutability trigger (section 1.13) apply D3 and H-2 rather than
create a new architecture contract. If Codex or the controller disagrees, that is an unresolved
disagreement for the founder (Automation Risk Policy section 4), not an engineer decision.

Phase 2 escalation triggers (stop the affected step and escalate instead of deciding): a need for
any third-party dependency; any change to envelope v1, the registry or a payload schema; a
destructive or non-transactional migration statement; any HTTP surface, environment variable,
CI, deployment or governance change; any retry count, backoff, retention or other threshold.

#### 1.0.3 Open items

**No open founder decision.** Non-blocking open items carried for their owners are in section 1.24.

### 1.1 Understanding

Give every owning domain one way to record a canonical event in the same PostgreSQL transaction as
the state change it announces, so the state change and the event intent commit together or not at
all (Constitution 6.5; Day-4 13.5; Catalog 7; Data Architecture 11; AC-01). Dispatch is later and
not here.

FIX-EVT-002 delivers:

- migration `0003_outbox-events.sql`: the `platform.outbox_events` table with the Data
  Architecture section 12 columns plus `actor_type` and `actor_id`, its four specified indexes, and
  a trigger that keeps a recorded event's content immutable while leaving the three dispatch
  columns writable for FIX-EVT-003;
- a new server-only package `@fixora/platform-outbox` (`platform/outbox/`) whose
  `createOutbox({ validator }).append(tx, input)` builds envelope v1 from the caller's input and the
  current unit-of-work context, validates it against the registered contracts (fail closed with
  `EVENT_CONTRACT_VIOLATION` before any statement is sent), and inserts one row through the
  caller's `Transaction`; plus `readOutboxBacklog(tx)` for the backlog visibility the requirement's
  Observability section asks for;
- unit, contract and real-PostgreSQL tests, including the AC-01 commit/rollback proof in both
  directions and deliberate violations (AC-03);
- the minimum documentation updates.

It does not dispatch, claim, retry, back off, mark published, delete, expire, emit metrics, add a
job, wire a bootstrap, or register an event.

### 1.2 Sources read

`CLAUDE.md` (authority order, process); Architecture Constitution (all; 3, 5, 6, 7, 10, 20 to 23,
29 to 34 drive decisions); Claude Engineering Operating Manual (2 to 9, 12 to 18, 20, 22 to 24);
Automation Risk Policy (1 to 9); Claude Build System Reference (3, 14, 17, 18, 22);
`engineering/control/review-policy.md`; the requirement's required reading: Canonical Event
Architecture & Catalog (all, especially 3, 5 to 10, 24 to 31) and Data Architecture Specification
(all, especially 3 to 6, 9 to 12, 25, 27, 29, 32, 33); Day-4 Target Architecture 10.1 and 13.1
to 13.5; Initial Deployment Specification sections 2 (layout), 6, 10, 12, 13, 14, 16 and the Wave 0
exit list; Repository & Workspace Specification sections 2 and 15; Revised Roadmap 4.4 and the
suggested ADR list; `docs/adr/README.md` (no outbox ADR exists; the FIX-PLAT-008 ADR is unrelated);
the requirement and its prompt; FIX-EVT-003 (dependent, sequence 23); the Wave 0 execution
sequence; the master catalog row; the FIX-EVT-001, FIX-DATA-003 and FIX-SEC-003 implementation
records (the latter is the closest precedent: a platform table written in the caller's
transaction); the progress report (FIX-DATA-001 to FIX-DATA-003 entries, Appendix C T10).

Code inspected: `platform/events` (`index.ts`, `validate.ts`, `load.ts`, `testing.ts`,
`package.json`); `contracts/events` (registry, envelope, `CONSENT_GRANTED` v1 schema and examples);
`platform/database` (`README.md` migration, scanner and testing sections,
`src/migrations/baseline.test.ts`, the migration integration suite's scratch-directory use,
`migrations/0002_audit-events.sql`); `platform/audit` (`record.ts`, `index.ts`, `package.json`,
the integration suite, its guarded test administration and Vitest configuration);
`platform/observability/src/context.ts` (`getContext`, `LogContext`, `continueCorrelation`);
`platform/README.md`; `domains/README.md` (data-access convention); root `README.md`;
`tests/README.md`; `turbo.json`; `.github/workflows/provider-boundary-checks.yml`;
`scripts/validate-workspace.packages.test.mjs`.

### 1.3 Baseline

The worktree is `req/FIX-EVT-002` at `691c232`, clean. FIX-DATA-003 and FIX-EVT-001 have
`**Status:** DONE` on `main`, and FIX-SEC-003's migration `0002` is merged. This session has no
shell: no command was run and no result is claimed. Baseline command results are the
controller's.

### 1.4 The authoritative requirement (`docs/requirements/wave-0/FIX-EVT-002.md`)

| Field | Value |
| --- | --- |
| Status | READY |
| Wave / sequence | 0; 20 of 41; P0 |
| Owner | `events` |
| Dependencies | FIX-DATA-003, FIX-EVT-001 (both DONE) |
| Required reading | Canonical Event Architecture & Catalog, Data Architecture Specification |
| Business objective | "Implement transactional outbox persistence" |
| Rules | "Critical state-change events use the transactional outbox. Consumers are idempotent under at-least-once delivery"; "Platform tables belong in `platform`"; "Infrastructure lifecycle states must be explicit when retry/failure exists"; "Async work exposes backlog/retry/failure visibility"; do not invent thresholds |
| Acceptance | AC-01 state and outbox commit/rollback together; AC-02 Constitution satisfied; AC-03 a deliberate violation/failure is caught; AC-04 root checks green; AC-05 config/contracts/manifests/docs updated, no secret; AC-06 completion report |
| Out of scope | Wave 1+ journeys; production Railway (FIX-DEP-003); thirteen microservices; unapproved infrastructure; final commercial/risk thresholds |

### 1.5 Governing sources and the constraint each imposes

| Source | Constraint |
| --- | --- |
| Constitution 6.5; Day-4 13.5; Catalog 7; IDS 13 | state change and outbox insert in one transaction; the worker dispatches later |
| Data Architecture 11; FIX-DATA-003 record; `domains/README.md` | one transaction spans one domain plus the platform rows; outbox rows are written by the owning platform package, which takes the caller's `Transaction` and never holds a `Database` |
| Data Architecture 12; IDS 13 | the column minimum and the four indexes |
| Day-4 13.1; Catalog 3; FIX-EVT-001 D3; `envelope.v1.schema.json` | the stored event must be exactly reconstructible as envelope v1 (14 fields) |
| Catalog 24, 25; Constitution 30 | only REGISTERED events; PENDING not publishable; unknown versions never reinterpreted |
| Catalog 6; Constitution 6.6 to 6.10; Day-4 13.3, 13.4 | at least once; no global order or exactly-once; a stable `event_id` lets consumers dedupe |
| Catalog 9; FIX-EVT-001 hand-off H-2 | copy `correlation_id` from the unit of work, never mint a replacement; `causation_id` is the direct cause's UUID or `null` |
| Catalog 10, 28; Constitution 20.7, 20.8 | payload is facts, not a row dump; logs carry identifiers, never payloads; classification follows the registry |
| Catalog 27 | "Do not delete failed events to clear a queue"; dispatch failure handling is FIX-EVT-003's |
| Constitution 5.7, 7.9; Catalog 2, 5 | a recorded fact is not silently overwritten |
| FIX-DATA-002 scanner; `platform/database/README.md` | the table arrives as the next migration (`0003`) in the one ordered directory, using recognised statement forms only |
| Constitution 23; Operating Manual 18 | fail closed; ambiguity (`DATABASE_COMMIT_UNKNOWN`) stays ambiguous |
| Constitution 13.5, 33; Operating Manual 6 | no retry count, backoff, retention or other threshold |

### 1.6 Discrepancy table

| # | Topic | Source A | Source B | Resolution |
| --- | --- | --- | --- | --- |
| 1 | Catalog metadata | Master catalog: owner `platform`, deps `-` | Requirement: owner `events`, deps FIX-DATA-003, FIX-EVT-001 | follow the requirement (established precedent); recorded as OB-1, catalog untouched |
| 2 | Actor fields in storage | Data Architecture 12 "minimum" and IDS 13 "recommended": no actor columns | Envelope v1 (Day-4 13.1, D3): `actor_type`, `actor_id` required | add the two columns; the minimum is kept in full (OB-2; H-2) |
| 3 | Identifier name | Data Architecture 12 / IDS 13: `id` | Envelope: `event_id` | the `id` column holds the envelope's `event_id`; one identity across storage, dispatch and consumer dedupe (OB-3) |
| 4 | Runtime validation | FIX-EVT-001 record and `platform/events/README.md`: "Whether the outbox validates at runtime ... is FIX-EVT-002's" | Catalog 25 requires producer tests; Catalog 24 says PENDING is not publishable | the outbox always validates before inserting, failing closed: this is what makes "not publishable" enforceable at runtime |
| 5 | Contract location at runtime | FIX-EVT-001 F-10: "FIX-EVT-002; the loader takes both paths as arguments" | no bootstrap exists (FIX-API-001; worker bootstrap unowned); image layout is deployment work | resolved for this package by injection: `createOutbox` takes an `EventValidator`; where a deployable reads the contract files from is handed to the bootstrap and deployment owners (OB-7) |
| 6 | "event type/time" index | Data Architecture 12 names no time column | the table has `occurred_at` and `recorded_at` | `(event_type, recorded_at)`: the operational time the unpublished index also uses; `occurred_at` is producer-supplied and may be backdated (OB-4) |

No material architecture conflict was found.

### 1.7 Current-state inventory

| Area | State |
| --- | --- |
| `platform/outbox/` | does not exist; `platform/README.md` row "not yet created", owner FIX-EVT-002, FIX-EVT-003 |
| `platform/database/migrations/` | `0001_approved-schema-baseline.sql`, `0002_audit-events.sql`; `baseline.test.ts` pins this list |
| `@fixora/platform-database` | `Transaction.query(sql, params)`, `jsonParam`, `JsonValue`, the FIX-DATA-003 protocol (a failed statement is remembered and the transaction is rolled back even if the callback swallows it) |
| `@fixora/platform-events` | `loadEventContracts`, `eventContractPaths`, `createEventValidator`, `assertValidEvent` (`EVENT_CONTRACT_VIOLATION`, issues on `cause`); `./testing` `createFixtureEventContracts` |
| `contracts/events` | one REGISTERED event, `CONSENT_GRANTED` v1 (`CONFIDENTIAL`), two canonical examples; 160 PENDING identities |
| `@fixora/platform-observability` | `getContext()`: `correlation_id` (non-blank string up to 256 characters, not necessarily a UUID), optional `causation_id`, `request_id` |
| `@fixora/event-types` | `EventEnvelope`, `EventMetadata` types |
| Integration tests | `pnpm test:integration` (Turbo, `passThroughEnv: DATABASE_URL`); the PR workflow `provider-boundary-checks.yml` job `verify` runs it on `ubuntu-latest` with a `postgres:17` service and `--concurrency=1`; the database and audit suites share one marker-guarded test database |
| `test:contract` | Turbo task exists, `cache: false`; `platform/events` is its only user |

### 1.8 Dependency audit

| Kind | Value | Status |
| --- | --- | --- |
| Declared | FIX-DATA-003, FIX-EVT-001 | DONE |
| Implied, runtime | `@fixora/platform-database` (`Transaction`, `jsonParam`), `@fixora/platform-events` (`EventValidator`, `assertValidEvent`), `@fixora/platform-observability` (`getContext`), `@fixora/event-types`, `@fixora/shared-types` (`isRecord`); FIX-DATA-002 migration framework | DONE |
| Implied, test only | `@fixora/platform-events/testing`, `@fixora/platform-config`, `@fixora/platform-errors`, `@fixora/test-utils`; the FIX-SEC-003 guarded test-administration pattern | DONE |
| Downstream | FIX-EVT-003 (dispatcher, sequence 23), FIX-EVT-004 (consumer dedupe on `event_id`), FIX-OBS-003 (metrics), FIX-API-001 and the worker bootstrap, the thirteen `FIX-*-004` domain event requirements | not started |

### 1.9 Ownership and architecture analysis

| Question | Answer |
| --- | --- |
| Owning capability | platform `events` (requirement owner), in the approved `platform/outbox/` as `@fixora/platform-outbox` (Node.js preset, server-only); the table's migration in `platform/database/migrations/` (one ordered ledger) |
| Who owns an outbox row's meaning | the producing domain owns the event (registry `owner`); the platform owns the row's storage and dispatch state |
| May import it | domain application layers and backend handlers, inside their own transaction |
| Must not import it | browser-bound code (`ARCH_BROWSER_SERVER_IMPORT` via the Node.js preset) |
| It must not import | any domain; `pg`; Ajv; any vendor SDK; `@fixora/platform-events/testing` at runtime (`ARCH_TESTING_ENTRY_IN_RUNTIME`) |
| Dependency direction | `platform-outbox -> platform-database, platform-events, platform-observability, event-types, shared-types`; no cycle (none of them imports the outbox) |
| Cross-domain writes | none: domains cannot name `platform` tables in SQL (`ARCH_DOMAIN_FOREIGN_SCHEMA_REFERENCE`); they reach the outbox only through this package |
| Not introduced | dispatcher, claim or lock, retry, backoff, failure or dead-letter state, delete or purge, reader API, metrics, job, queue, endpoint, configuration, a `Database` handle, a transaction of its own |

### 1.10 Findings and hand-offs

| ID | Finding | Disposition |
| --- | --- | --- |
| OB-1 | Master catalog metadata (owner `platform`, deps `-`) disagrees with the requirement | recorded; the requirement is followed (precedent); catalog untouched |
| OB-2 | The documented column minimum lacks `actor_type`/`actor_id` that envelope v1 requires (FIX-EVT-001 F-4) | two `NOT NULL` columns added (section 1.13); resolves H-2's storage question |
| OB-3 | `id` vs `event_id` | `id` holds `event_id`; stable across redelivery, so FIX-EVT-004 dedupes on it |
| OB-4 | No source fixes types, nullability, constraints or the time column of the "event type/time" index | implementation choices of section 1.13, recorded as such; they decide nothing for other tables |
| OB-5 | Only "unpublished" (`published_at IS NULL`) and "published" exist in the minimum; claim/lock, next-attempt time, terminal failure and dead-letter states do not | FIX-EVT-003 adds what it needs by forward migration; this requirement introduces no retry, so no further lifecycle state |
| OB-6 | Deleting or cleaning up outbox rows (IDS "outbox cleanup/monitoring" job; Catalog 27 "do not delete failed events to clear a queue"; retention FD-14) | no delete API and no delete guard here; FIX-EVT-003 and the FD-14 decision own it |
| OB-7 | Where `fixora-api` and `fixora-worker` read `contracts/events`, the catalog and `domains/` at runtime (FIX-EVT-001 F-10); `loadEventContracts` currently needs the domain directories for its owner check | the outbox takes an injected `EventValidator`; the bootstrap (FIX-API-001, the unowned worker bootstrap) and deployment packaging decide the location; whether a deployed image needs the domain manifests is for the `platform/events` owner with them |
| OB-8 | No system actor identity (FIX-EVT-001 O-2): `actor_id` is a required UUID | unchanged; an event without a human actor cannot be appended until O-2 is decided; no current producer needs one |
| OB-9 | No per-aggregate sequence is stored (Constitution 6.10 SHOULD; Catalog 6 MAY) | not added; owning domains carry an aggregate version in the payload where ordering matters, or a later forward migration adds a column |
| OB-10 | Restricting access to sensitive event categories (Catalog 28) needs database roles | stays with D4, M8, T7 (FIX-SEC-001, FIX-DEP-001); rows keep the registry classification implicitly through `event_type` |
| OB-11 | PostgreSQL `jsonb` cannot store U+0000 in strings: such a payload passes its schema but the insert fails | fails closed (`DATABASE_STATEMENT_FAILED`, transaction rolled back); documented for payload-schema owners |
| OB-12 | UUID values are stored in canonical lower case; a log context carrying a supplied upper-case correlation identifier differs from the row only by case | documented; inbound identifier policy is FIX-API-001's (H-1) |
| OB-13 | `metadata.producer` is declared by the caller; the registry-owner check catches mistakes, not a deliberately misbehaving domain | documented; code review and manifest `publishes` remain the guard |
| OB-14 | The integration suites share one test database; an interrupted outbox run would leave `platform.outbox_events` and block the other suites' `DROP SCHEMA` (extends S-11, T11) | the outbox suite drops its own leftovers, guarded, before and after it runs |
| OB-15 | The Revised Roadmap's suggested ADR list names "ADR-003 Transactional outbox"; none exists | not required (section 1.23); not created |
| OB-16 | `EVENT_CONTRACT_VIOLATION` keeps its issues on `cause`, which `describeError` never logs, so the transaction's log line shows only the code | documented; how much of a cause a server log may carry is the existing FIX-PLAT-002 finding |
| OB-17 | `platform/database/README.md` says "No CI pipeline exists yet" although the PR workflow now runs the integration suites | stale, unrelated; recorded, not corrected here |

Hand-offs:

| ID | To | Hand-off |
| --- | --- | --- |
| H-O1 | FIX-EVT-003 | claim and lock, dispatch, `published_at`/`attempt_count`/`last_error` writes (value-free error codes only in `last_error`), backoff, terminal failure and Ops visibility, the job `outbox.dispatch`, the row-to-envelope reader (mapping fixed in section 1.13.3), any further lifecycle columns (OB-5), cleanup with FD-14 (OB-6) |
| H-O2 | FIX-EVT-004 | dedupe on `event_id`, which equals the outbox `id` on every redelivery |
| H-O3 | FIX-API-001 and the worker bootstrap owner | at startup: `loadEventContracts`, `createEventValidator`, `createOutbox` once per process; run each command or job under `runWithContext` with a UUID `correlation_id` (H-1); the contract-file location (OB-7) |
| H-O4 | FIX-OBS-003 | outbox unpublished count and oldest unpublished age (Catalog 29) from `readOutboxBacklog` |
| H-O5 | FIX-ID-004 and the other `FIX-*-004` requirements | register their events, then append them through this package inside their command transaction; producer tests validate against the registered schema |

### 1.11 Scope

**In scope:** migration `0003_outbox-events.sql`; `@fixora/platform-outbox` with `createOutbox`,
`append`, `readOutboxBacklog`; unit, contract and integration tests; the database package's
migration-list test and README; the workspace package snapshot line; the lockfile importer;
documentation (package README, `platform/README.md`, `platform/events/README.md`,
`domains/README.md`, root `README.md`, `tests/README.md`); this record.

**Out of scope:** dispatch, claiming, locking, retry, backoff, publication marking, failure and
dead-letter states (FIX-EVT-003); consumer inbox and dedupe (FIX-EVT-004); metrics and alerts
(FIX-OBS-003); a reader API; deletion, retention, archiving, partitioning (FD-14); queues and Redis
(FIX-DATA-005); any bootstrap, job, endpoint, OpenAPI, environment variable or configuration; any
new canonical event, payload schema, registry or envelope change; database roles and grants;
system actor identity (O-2); per-aggregate sequence (OB-9); CI, Turbo, Railway, Cloudflare and
deployment changes; any architecture or governance document; the requirement record and the
progress report.

### 1.12 Design: files (complete path set)

A file outside this set needs a recorded deviation in section 2.

| Path | Action | Purpose |
| --- | --- | --- |
| `platform/database/migrations/0003_outbox-events.sql` | create | section 1.13; header `-- 0003_outbox-events.sql (FIX-EVT-002)` / `-- owner: platform` |
| `platform/database/src/migrations/baseline.test.ts` | modify | the pinned migration list gains `[3, '0003_outbox-events.sql']`; comment line |
| `platform/database/README.md` | modify | "The third migration" paragraph; the boundaries line "outbox FIX-EVT-002 (delivered as `0003`) and FIX-EVT-003"; the testing paragraph names the outbox suite beside the audit suite |
| `platform/outbox/package.json` | create | `@fixora/platform-outbox`, private ESM, entry `.` only; scripts `build`, `typecheck`, `lint`, `test`, `test:contract`, `test:integration`; dependencies `@fixora/event-types`, `@fixora/platform-database`, `@fixora/platform-events`, `@fixora/platform-observability`, `@fixora/shared-types` (all `workspace:*`); devDependencies `@fixora/eslint-config`, `@fixora/platform-config`, `@fixora/platform-errors`, `@fixora/test-utils`, `@fixora/tsconfig` (`workspace:*`), `@types/node`, `eslint`, `typescript`, `vitest` (`catalog:`). No third-party runtime dependency |
| `platform/outbox/tsconfig.json`, `tsconfig.build.json`, `eslint.config.js`, `vitest.config.ts`, `vitest.contract.config.ts`, `vitest.integration.config.ts` | create | as `platform/audit` and `platform/events`: Node.js preset; unit config excludes `*.integration.test.ts` and `src/contract/**`; integration config `fileParallelism: false` |
| `platform/outbox/README.md` | create | purpose, table, API, validation and failure semantics, lifecycle, security, testing, boundaries and hand-offs |
| `platform/outbox/src/append.ts` | create | `createOutbox`, `OutboxOptions`, `Outbox`, `OutboxEventInput`, `INSERT_OUTBOX_EVENT_SQL` (section 1.14) |
| `platform/outbox/src/backlog.ts` | create | `readOutboxBacklog`, `OutboxBacklog`, `OUTBOX_BACKLOG_SQL` (section 1.15) |
| `platform/outbox/src/index.ts` | create | the root entry (exports of sections 1.14 and 1.15 only) |
| `platform/outbox/src/append.test.ts`, `backlog.test.ts`, `migration.test.ts`, `index.test.ts` | create | unit tests (section 1.20) |
| `platform/outbox/src/contract/outbox.contract.test.ts` | create | the real contracts tree (section 1.20) |
| `platform/outbox/src/outbox.integration.test.ts`, `src/test-support/outbox-test-admin.ts` | create | the real-PostgreSQL suite and its guarded administration (section 1.20) |
| `scripts/validate-workspace.packages.test.mjs` | modify | canonical package list gains `'platform/outbox'` between `'platform/observability'` and `'platform/policy'` |
| `pnpm-lock.yaml` | modify | the new importer only; no new package resolution |
| `platform/README.md` | modify | the `outbox/` row (package name, "implemented by FIX-EVT-002 (persistence); FIX-EVT-003 adds dispatch") and one package-contract bullet "Outbox through `@fixora/platform-outbox`" |
| `platform/events/README.md` | modify | lines 79 to 81: runtime validation is decided (the outbox validates every append); the contract-file location is the bootstrap's (OB-7) |
| `domains/README.md` | modify | lines 154 to 155: name `@fixora/platform-outbox` and `outbox.append(tx, ...)` for outbox rows |
| `README.md` | modify | the `platform/` layout row gains "FIX-EVT-001 (event contracts), FIX-EVT-002 (transactional outbox)" |
| `tests/README.md` | modify | the `integration/` row names the audit and outbox suites beside the database suites |
| `docs/implementation/FIX-EVT-002-plan.md` | modify | Phase 2 and Phase 3 records |

### 1.13 Design: migration `0003_outbox-events.sql`

#### 1.13.1 Table, indexes and comment

All forms are recognised by the FIX-DATA-002 scanner (`CREATE TABLE`, `CREATE INDEX ... ON`,
`CREATE FUNCTION`, `CREATE TRIGGER ... ON`, `COMMENT ON`); no destructive, transaction-control or
`CONCURRENTLY` statement (the table is new and empty).

```sql
CREATE TABLE platform.outbox_events (
  id             uuid        PRIMARY KEY,                    -- the envelope event_id
  event_type     text        NOT NULL,
  event_version  integer     NOT NULL CHECK (event_version >= 1),
  aggregate_type text        NOT NULL,
  aggregate_id   uuid        NOT NULL,
  payload_json   jsonb       NOT NULL,
  metadata_json  jsonb       NOT NULL,
  occurred_at    timestamptz NOT NULL,
  recorded_at    timestamptz NOT NULL,
  published_at   timestamptz,                                -- written by FIX-EVT-003
  attempt_count  integer     NOT NULL DEFAULT 0 CHECK (attempt_count >= 0), -- FIX-EVT-003
  last_error     text,                                       -- written by FIX-EVT-003
  correlation_id uuid        NOT NULL,
  causation_id   uuid,
  market_id      uuid,
  actor_type     text        NOT NULL,                       -- envelope v1 (D3; OB-2)
  actor_id       uuid        NOT NULL                        -- envelope v1 (D3; OB-2)
);
CREATE INDEX outbox_events_unpublished_idx ON platform.outbox_events (recorded_at)
  WHERE published_at IS NULL;                                -- "unpublished/recorded time"
CREATE INDEX outbox_events_aggregate_idx ON platform.outbox_events (aggregate_id);
CREATE INDEX outbox_events_type_time_idx ON platform.outbox_events (event_type, recorded_at);
CREATE INDEX outbox_events_correlation_idx ON platform.outbox_events (correlation_id);
```

Implementation choices (OB-4): the fifteen Data Architecture section 12 columns keep their names;
UUID-valued fields use `uuid` (Data Architecture 5), times `timestamptz`, JSON `jsonb`; no
database default for `id` or `recorded_at`, so only a fully built, validated event can be inserted;
the two `CHECK`s state type integrity, not policy. No foreign key (the aggregate lives in a domain
schema; Data Architecture 10).

#### 1.13.2 Event immutability

`platform.outbox_events_event_immutable()` (plpgsql) raises when an `UPDATE` changes any of `id`,
`event_type`, `event_version`, `aggregate_type`, `aggregate_id`, `payload_json`, `metadata_json`,
`occurred_at`, `recorded_at`, `correlation_id`, `causation_id`, `market_id`, `actor_type`,
`actor_id` (`ROW(NEW.…) IS DISTINCT FROM ROW(OLD.…)`), with a fixed message naming the table and
no value. `CREATE TRIGGER outbox_events_reject_event_change BEFORE UPDATE ON
platform.outbox_events FOR EACH ROW EXECUTE FUNCTION platform.outbox_events_event_immutable()`.
`published_at`, `attempt_count` and `last_error` stay writable for FIX-EVT-003. Reason: an event
states a fact that already happened and is never repurposed (Catalog 2, 5; Constitution 5.7), so
the dispatcher can mark delivery but never rewrite what is delivered. `DELETE` and `TRUNCATE` are
not guarded (OB-6). Alternative considered: API-only immutability (no `UPDATE` function exists in
the package); rejected because FIX-EVT-003 will write to the table and the guard makes the
invariant testable (AC-03). Table and column comments name FIX-EVT-002, the writers and the
immutable columns.

#### 1.13.3 Row-to-envelope mapping (fixed here; the reader is FIX-EVT-003's)

`event_id` = `id`; `occurred_at`, `recorded_at` = the stored instant as `Date.toISOString()`;
`payload` = `payload_json`; `metadata` = `metadata_json`; every other envelope field = the
column of the same name. Because `append` normalises envelope timestamps to `toISOString()`
(UTC, millisecond precision) and UUIDs to lower case before validation (section 1.14), the
reconstructed envelope equals the one `append` validated and returned; `migration.test.ts` and the
integration suite pin this.

### 1.14 Design: `createOutbox` and `append`

```ts
interface OutboxOptions {
  readonly validator: EventValidator;          // from createEventValidator(loadEventContracts(...))
  readonly now?: () => Date;                   // recorded_at; default () => new Date()
  readonly generateId?: () => string;          // event_id; default node:crypto randomUUID
}
interface OutboxEventInput {
  readonly event_type: string;
  readonly event_version: number;
  readonly producer: string;                   // the producing domain; must equal the registry owner
  readonly aggregate_type: string;
  readonly aggregate_id: string;
  readonly occurred_at: Date;
  readonly actor_type: string;
  readonly actor_id: string;
  readonly market_id: string | null;
  readonly causation_id: string | null;        // the direct cause's UUID, or null (Catalog 9)
  readonly payload: Readonly<Record<string, unknown>>;
}
interface Outbox {
  append(tx: Transaction, input: OutboxEventInput): Promise<EventEnvelope>;
}
function createOutbox(options: OutboxOptions): Outbox;   // frozen; TypeError on bad options
```

`append`, in order; nothing is sent before step 6:

1. `tx` must be a `Transaction` (an object with a `query` function); `input` a plain object with
   exactly the eleven keys above (an unknown key, for example `metadata` or `actor`, is refused so
   nothing is silently dropped); `occurred_at` a valid `Date`. Otherwise `TypeError`.
2. `getContext()` must return a unit-of-work context; otherwise `TypeError` ("an outbox event needs
   the correlation of the request or job that caused it"). The outbox never mints a correlation
   (H-2).
3. Build the candidate envelope: `event_id` = `generateId()`; `recorded_at` = `now()` (must be a
   valid `Date`, else `TypeError`) as `toISOString()`; `occurred_at` as `toISOString()`;
   `correlation_id` = the context's; `metadata` = `{ producer, schema: <event_type>.v<event_version> }`;
   the rest from `input`. String values of `event_id`, `aggregate_id`, `actor_id`, `market_id`,
   `correlation_id` and `causation_id` are lower-cased (canonical UUID text, RFC 9562; upper-case
   input is accepted, never rejected, because envelope v1 accepts it; OB-12).
4. `assertValidEvent(validator, candidate)`: envelope v1, REGISTERED identity, supported version,
   producer equals the registry owner, payload schema. Any failure throws `EVENT_CONTRACT_VIOLATION`
   (FIX-EVT-001; issue codes and pointers on `cause`, never values). A non-UUID context
   correlation, a PENDING or unregistered type, an unknown version, a wrong producer and an invalid
   payload all end here.
5. The validated event is a frozen deep copy; nothing after this point reads `input`.
6. One statement through `tx.query`: `INSERT_OUTBOX_EVENT_SQL`, a fixed parameterised `INSERT
   INTO platform.outbox_events (id, event_type, event_version, aggregate_type, aggregate_id,
   payload_json, metadata_json, occurred_at, recorded_at, correlation_id, causation_id, market_id,
   actor_type, actor_id) VALUES ($1, …, $14)`, with the validated values, `jsonParam(payload)` and
   `jsonParam(metadata)`. `published_at`, `attempt_count`, `last_error` take their defaults.
7. `rowCount` must be 1, else an `Error` (defensive; cannot happen for a successful single-row
   insert). Return the validated, frozen `EventEnvelope`.

A thrown `TypeError` or `EVENT_CONTRACT_VIOLATION` inside the caller's transaction callback rolls
the whole transaction back, state change included. A database failure keeps its FIX-DATA-003 code
and, by the FIX-DATA-003 protocol, rolls the transaction back even if the caller catches it. The
package never opens, commits or rolls back a transaction and holds no `Database`. No log line:
the transaction writes its own, carrying the correlation; the row carries the event identity.

### 1.15 Design: backlog visibility (`readOutboxBacklog`)

`readOutboxBacklog(tx: Transaction): Promise<OutboxBacklog>` with
`OutboxBacklog = { readonly unpublished: number; readonly oldestUnpublishedRecordedAt: Date | null }`,
one fixed statement `OUTBOX_BACKLOG_SQL`: `SELECT count(*) AS unpublished, min(recorded_at) AS
oldest FROM platform.outbox_events WHERE published_at IS NULL` (served by the partial index). The
`bigint` count arrives as text (T8) and is converted with a safe-integer check; `min` arrives as a
`Date` or `null`. Read-only; no threshold, alert or metric (Catalog 29 metrics: FIX-OBS-003; retry
and failure visibility: FIX-EVT-003). This answers "is there a backlog?" (Operating Manual 17;
Constitution 22) for the only async state this requirement creates.

### 1.16 Errors

No new error code. Programming errors (bad `tx`, input shape, `Date`, missing context, bad
options) are `TypeError`s thrown before any statement (FIX-SEC-003 D-10 precedent). Contract
failures are `EVENT_CONTRACT_VIOLATION` (FIX-EVT-001). Database failures keep the FIX-DATA-003
codes: a duplicate `id` is `DATABASE_CONSTRAINT_VIOLATION`, a trigger rejection or a U+0000 payload
string is `DATABASE_STATEMENT_FAILED`, an ambiguous commit is `DATABASE_COMMIT_UNKNOWN`.

### 1.17 Observability, security and privacy

| Concern | Design |
| --- | --- |
| Did it happen / how long / what failed | the caller's transaction log line (FIX-DATA-003): result, duration, statement count, `error_code`; the row exists if and only if the transaction committed |
| Correlation client -> API -> transaction -> outbox -> worker | `correlation_id` copied from the unit of work into the row; `causation_id` explicit; the dispatcher continues the journey (FIX-EVT-003) |
| Backlog | `readOutboxBacklog` (section 1.15); metrics FIX-OBS-003 |
| Logs | nothing logged by the package; never a payload (Catalog 28); `EVENT_CONTRACT_VIOLATION` carries codes and pointers only |
| Sensitive data | payloads are governed by their registered schema and classification (`CONSENT_GRANTED` is `CONFIDENTIAL`); no secrets in events (Catalog 10); `jsonParam` refuses a `SecretValue`; access restriction by database role is OB-10 |
| Injection | two fixed parameterised statements; no dynamic SQL |
| Input trust | the actor, aggregate and causation come from the caller's server-side state; the correlation from the server's unit-of-work context; nothing is read from a request here |
| Secrets, configuration | none introduced; no environment variable |

### 1.18 Idempotency, concurrency and failure behaviour

| Situation | Behaviour |
| --- | --- |
| Command retried after a rollback | the previous event never existed; the retry appends a fresh event |
| Command retried after success | command-level idempotency is the caller's (FIX-API-003); the outbox adds no dedupe, so a deduplicated command appends nothing twice |
| `DATABASE_COMMIT_UNKNOWN` | state and event exist together or not at all; the caller reconciles the state before any retry (FIX-DATA-003); never retried here |
| Redelivery | `event_id` = `id` is stable, so consumers dedupe (Catalog 6; FIX-EVT-004) |
| Concurrent transactions | each append inserts its own row with its own `id`; no shared row, lock or counter; a rolled-back transaction leaves no row while a concurrent one commits |
| Ordering | no global order is promised; `recorded_at` is the recording instant, not a sequence (OB-9) |
| Contract violation | fail closed before any statement; the whole transaction rolls back |
| Outbox insert failure | the whole transaction rolls back, state included, even if the callback swallows the error |
| Attempt to rewrite a recorded event | rejected by the database (section 1.13.2) |
| Ops fallback | none needed for persistence; dispatch failures and their Ops path are FIX-EVT-003's; no direct-database bypass is provided |

### 1.19 Architecture gate (Operating Manual 3 and 4; prompt Phase 1 items)

| Item | Answer |
| --- | --- |
| Requirement | FIX-EVT-002, transactional outbox persistence |
| Owner domain | platform `events`; no business domain |
| Aggregate / entity | no business aggregate; the platform record `OutboxEvent` (`platform.outbox_events`) |
| State transition | no business transition; row lifecycle: inserted unpublished (`published_at IS NULL`, `attempt_count = 0`) -> published (FIX-EVT-003); further states OB-5 |
| Files / packages | section 1.12 |
| API operation / HTTP / OpenAPI | none |
| Database migration | `0003_outbox-events.sql`: one table, four indexes, one function, one trigger, comments; additive only |
| Events | none published or consumed by this requirement; registered events are appended through it; no catalog or registry change |
| Jobs | none (`outbox.dispatch` is FIX-EVT-003's) |
| Authorization | no HTTP or privileged surface; the calling command authorises before its transaction (FIX-PLAT-005) |
| Policy | none; no threshold |
| Idempotency / concurrency | section 1.18 |
| Audit | appending an event is not a privileged action and writes no audit row; no material configuration change |
| Observability | section 1.17 |
| Failure / Ops fallback | section 1.18 |
| Client changes | none |
| Tests | section 1.20 |
| Environment / deployment | none; `0003` is applied by the existing `pnpm db:migrate` step; the contract-file location is handed off (OB-7) |
| ADR / open decisions | section 1.23 and 1.24 |
| Gate (Operating Manual 4) | one owner per entity (yes); no cross-domain table write (domains reach `platform` only through the package); no cross-domain repository import; state changes through commands (the outbox participates in the caller's command transaction); critical event uses outbox (this is the mechanism); consumer idempotency (H-O2); policy (none); vendor SDK (none); sensitive media (none); client authority (none) |
| Constitution check | 3 (no domain import, platform-owned table), 6.4 to 6.11 (versioned registered events, atomic outbox, at least once, stable ids, no global order, correlation and causation), 7.1 and 7.6 (PostgreSQL, source-controlled migration), 7.9 and 5.7 (recorded events immutable), 14 (no vendor), 20.7 (no payload in logs), 23 (fail closed), 30 (unregistered and PENDING events refused), 31 (no delivery-model change), 33 (no retention) |

### 1.20 Tests and AC/DoD mapping

| Evidence | Proves | Infrastructure |
| --- | --- | --- |
| `append.test.ts` (fixture contracts from `@fixora/platform-events/testing` with a REGISTERED `fixora.fixture.thing_happened` v1 and a PENDING fixture identity; a recording fake `Transaction`) | the exact SQL and the fourteen parameters in order; `jsonParam` for payload and metadata; `event_id` from `generateId`, `recorded_at` from `now`, correlation from `runWithContext`, `metadata` derived; UUID lower-casing and timestamp normalisation; the returned envelope is frozen and equals what was inserted; **zero statements** for every refusal: missing context, bad `tx`, unknown or missing input key, invalid `Date`, invalid `now()`, PENDING type, unregistered type, unknown version, producer not the owner, invalid payload, non-UUID context correlation, non-UUID causation; contract failures are `EVENT_CONTRACT_VIOLATION` and a planted secret-like payload marker never appears in the serialised error; a rejected `tx.query` propagates unchanged; `rowCount !== 1` is an error; `createOutbox` rejects bad options | none |
| `backlog.test.ts` | exact SQL; count conversion including the unsafe-integer refusal; empty table maps to `0` and `null` | none |
| `migration.test.ts` | reads `0003_outbox-events.sql` and `contracts/events/envelope.v1.schema.json`: every envelope key maps to exactly one column by the section 1.13.3 mapping, plus exactly the three dispatch columns; `INSERT_OUTBOX_EVENT_SQL` names exactly the mapped columns; the trigger's immutable list equals the mapped columns; the header names FIX-EVT-002 and `owner: platform` (a drift guard against a future envelope or table change) | none |
| `index.test.ts` | exact export surface; runtime dependencies exactly the five of section 1.12 (no `pg`, no `ajv`, no domain); Node.js preset; no import of `@fixora/platform-events/testing` or `createDatabase` from runtime source | none |
| `contract/outbox.contract.test.ts` (`pnpm test:contract`) | **the real tree**: `loadEventContracts(eventContractPaths(<repo>))`; each canonical example of every REGISTERED event (today the two `CONSENT_GRANTED` v1 examples) is turned into an `OutboxEventInput` and appended through a recording fake with its identifiers, clock and context; the result validates and equals the example after the documented normalisation (instants compared as instants); `CONSENT_WITHDRAWN` (PENDING) and `event_version: 2` are refused with zero statements | none |
| `outbox.integration.test.ts` (`pnpm test:integration`) | see the rows below; real PostgreSQL named by `DATABASE_URL`; fails closed without it; guarded setup applies migration `0003` and creates the test-only probe table `identity.evt002_probe_state` in a marked schema; contracts are the real repository tree | PostgreSQL |
| | **AC-01 commit**: inside `runWithContext` with a UUID correlation, one `database.transaction` inserts a probe row and appends a `CONSENT_GRANTED` v1 event; after commit both rows exist; the stored row reconstructs (section 1.13.3) to exactly the returned envelope, which passes `validateEvent`; `published_at` `NULL`, `attempt_count` 0, `last_error` `NULL` | |
| | **AC-01 rollback, state side**: the callback throws after the append; a probe statement fails after the append (duplicate probe key) and the callback swallows it: in both, neither row exists | |
| | **AC-01 rollback, outbox side**: an append whose injected `generateId` repeats a committed `id` fails with `DATABASE_CONSTRAINT_VIOLATION`; the probe change of that transaction is rolled back, also when the callback swallows the error | |
| | **AC-03**: a PENDING `CONSENT_WITHDRAWN`, an invalid payload and a non-UUID context correlation are `EVENT_CONTRACT_VIOLATION` and roll the probe change back with no outbox row; `UPDATE` of `payload_json`, `event_type` or `correlation_id` is rejected by the trigger (`DATABASE_STATEMENT_FAILED`) and the row is unchanged; `UPDATE` of `published_at`, `attempt_count` and `last_error` succeeds | |
| | **Concurrency**: two concurrent transactions append; one commits and one rolls back: exactly the committed row exists; two that both commit yield two distinct rows | |
| | **Backlog**: `readOutboxBacklog` counts unpublished rows and reports the oldest `recorded_at`; a row given a `published_at` is excluded | |
| | **No leak**: no captured log line contains a planted payload marker | |
| | **Cleanup**: guarded teardown drops the probe table, `platform.outbox_events` (its trigger goes with it), the function, a leftover ledger and the marked schemas, never `CASCADE`; leftovers of an interrupted outbox run are dropped the same guarded way before setup (OB-14) | |
| `baseline.test.ts` (database package) | the package migration set is `0001`, `0002`, `0003` and passes static validation | none |
| `pnpm db:validate` | `0003` passes the scanner (3 migrations, `0001..0003`) | none |
| `pnpm test:architecture` | the new package passes every rule (foundation-domain import, browser fence, testing entry, provider boundaries, event contracts) | none |
| `scripts/validate-workspace.packages.test.mjs` | the canonical package list includes `platform/outbox` | none |
| Fail-open probes (Phase 2, each edit restored and proven byte-identical by SHA-256) | (1) remove the `assertValidEvent` call; (2) send the insert before validating; (3) derive `producer` from the registry instead of the input; (4) mint a correlation when the context is absent; (5) drop `payload_json` from the trigger's immutable list. Each must fail at least one test | as applicable |
| E2E | not applicable: no deployable or cross-process flow (dispatch is FIX-EVT-003) | n/a |

**Integration evidence.** AC-01 is a real-database claim. Its evidence is the integration suite
passing in the PR workflow `provider-boundary-checks.yml`, job `verify` (`ubuntu-latest`,
`postgres:17` service, step "Integration tests against disposable database",
`pnpm test:integration --concurrency=1`), recorded by the controller with run ID and tested commit;
and, where the controller has one, a local run against a dedicated test database. Unit-level proof
alone does not satisfy AC-01. If no controller-recorded integration run passes, AC-01 and the DoD
are unmet and the evidence is incomplete (Automation Risk Policy section 4).

| Criterion | Demonstrated by |
| --- | --- |
| AC-01 | `outbox.integration.test.ts` commit and both rollback directions in CI (above); `append.test.ts` (one statement, only through the caller's `tx`, nothing before validation); `index.test.ts` (no `Database`, no transaction of its own) |
| AC-02 | section 1.19; `pnpm test:architecture`; dependency assertions in `index.test.ts` |
| AC-03 | the refusals in `append.test.ts` and `contract/outbox.contract.test.ts`; the integration AC-03 rows (contract violation rolls state back; trigger rejection); `migration.test.ts` drift guard; the five fail-open probes |
| AC-04 | Phase 3 root checks (section 1.21), recorded as run by the controller |
| AC-05 | migration `0003` and its documentation; package, `platform`, `events`, `domains`, root and `tests` READMEs; workspace package list; no configuration, environment template, OpenAPI, event contract or manifest is affected; `pnpm secrets:scan` and a scan of the new files |
| AC-06 | section 3 completion report |
| DoD: acceptance criteria pass | the rows above |
| DoD: applicable checks pass | lint, format, typecheck, architecture, unit, integration, contract, migration validation, events validation, build |
| DoD: contracts/manifests/environment examples current | none affected; the migration is the schema contract |
| DoD: security, observability, failure explicit | sections 1.16 to 1.18 and the package README |
| DoD: no hidden decision | sections 1.0, 1.6, 1.10 and 1.24 |

### 1.21 Repository checks (Phase 3, run by the controller)

`pnpm install --frozen-lockfile` (after the Phase 2 `pnpm install` that adds the importer);
`pnpm lint` (workspace validator, `secrets:scan`); `pnpm format:check`; `pnpm typecheck`;
`pnpm test`; `pnpm test:architecture`; `pnpm test:integration` (needs `DATABASE_URL` naming a
dedicated test database; CI provides one); `pnpm test:contract`; `pnpm db:validate` (expects
`3 migrations (0001..0003)`); `pnpm events:validate` (unchanged contracts; must stay clean);
`pnpm contracts:validate` (does not exist; owned by FIX-API-002; reported as such, never as a
pass); `pnpm build`; `pnpm bundles:check`; `pnpm workspace:test`; `git diff --check`;
`node scripts/progress-metrics.mjs` and `--check` (branch-local mismatch expected and not
"fixed" on this branch). Optional supporting evidence: `pnpm db:migrate` against a throwaway
database proving the runner applies `0001` to `0003`. A command that does not exist or did not run
is reported as such; no result is assumed.

### 1.22 Security, privacy and failure analysis

| Risk | Control |
| --- | --- |
| State committed without its event, or an event without its state | one caller transaction; every outbox failure throws and rolls back; the package cannot commit |
| Publishing an unregistered, PENDING or wrong-version event | runtime validation before any statement; fail closed |
| One domain emitting another domain's event | producer must equal the registry owner (catches mistakes; OB-13) |
| Event rewritten after recording | database trigger on the fourteen event columns |
| Broken journey correlation | correlation copied from the context, never minted; refused outside a unit of work; non-UUID refused |
| Sensitive payload in logs or errors | no logging; issues without values; `SecretValue` refused by `jsonParam` |
| SQL injection | fixed parameterised statements |
| Test database damage | marker guard, own objects only, never `CASCADE`, no database created or dropped |
| Supply chain | no new third-party package; lockfile gains an importer only |

### 1.23 ADR assessment

**No ADR proposed.** The transactional outbox is mandated by Constitution 6.5 and Day-4 13.5 and
specified by Data Architecture 12 and Initial Deployment Specification 13; the directory and module
are approved; PostgreSQL is the approved store; no new technology, deployable, queue, ownership or
delivery-model change (Constitution 31; Operating Manual 5). The Revised Roadmap's suggested
"ADR-003 Transactional outbox" would record a decision those higher sources already make; writing
it is optional documentation governance, not a precondition, and is not created here (OB-15). If
the reviewer disagrees, it is an unresolved disagreement for the founder.

### 1.24 Open decisions and open items

**Open founder decisions:** none.

**Non-blocking open items (not decided here):**

| # | Item | Owner |
| --- | --- | --- |
| O-2 | System actor identity for jobs and workers (OB-8) | FIX-ID requirements / founder if the envelope must change |
| FD-14 | Retention and cleanup of outbox rows (OB-6) | founder register; FIX-EVT-003 for the mechanism |
| OB-7 | Runtime location of the contract files | FIX-API-001, the worker bootstrap owner, deployment requirements |
| OB-9 | Per-aggregate sequence | owning domains; a later forward migration if needed |
| OB-10 | Database roles restricting sensitive event access | FIX-SEC-001, FIX-DEP-001 (D4, M8, T7) |
| O-3 | Per-event market scope enforcement (FIX-EVT-001) | unchanged |

Lifecycle: the requirement stays READY through Phases 1 to 3; the controller sets DONE and ticks the
boxes only after DONE is authorised, in the ID-first commit (for example `FIX-EVT-002 implement
transactional outbox`); the progress report is reconciled after merge (Operating Manual 24).

### 1.25 Expected untouched paths

`contracts/**`; `docs/05-platform/**` (catalog, registry YAML, data architecture); every other
architecture and governance document; `docs/adr/**`; the requirement record; `docs/progress/**`;
`domains/*/src/**` and every manifest; `platform/events/src/**`; `platform/database/src/**` other
than `migrations/baseline.test.ts`; `platform/database/migrations/0001*`, `0002*`; every other
platform and shared package's source; `apps/**`; every `.env.example`; `turbo.json`;
`pnpm-workspace.yaml`; root `package.json`; `tests/architecture/**`; `.github/**`.

### 1.26 Phase 1 validation

Only this record was created. No shell was available in this session, so no command was run; the
facts in sections 1.3 and 1.7 come from read-only file inspection. The controller records
`git status`, `pnpm format:check` (`docs/` is Prettier-ignored), `pnpm secrets:scan` and the
progress metrics. Nothing was staged, committed or pushed.

## 2. Phase 2 - implementation record

Implemented 2026-10-23 on `req/FIX-EVT-002`, following the approved plan (section 1) in the
sequence contracts/types -> data -> domain -> application -> adapters -> API -> jobs/events ->
client -> tests -> docs. Of those layers only data (migration `0003`), the platform package, tests
and docs apply: there is no domain, API, job, client, contract or manifest change. Nothing was
staged, committed or pushed; the controller does all git work. The command results below are the
engineer's local runs and are not evidence; the controller re-runs every check.

### 2.1 What was implemented

| Path | What |
| --- | --- |
| `platform/database/migrations/0003_outbox-events.sql` | exactly section 1.13: `platform.outbox_events` (the fifteen Data Architecture 12 columns plus `actor_type`, `actor_id`; `uuid`/`timestamptz`/`jsonb`; no default for `id` or `recorded_at`; the two type-integrity `CHECK`s), the four indexes (`outbox_events_unpublished_idx` partial on `recorded_at WHERE published_at IS NULL`, `_aggregate_idx`, `_type_time_idx (event_type, recorded_at)`, `_correlation_idx`), `platform.outbox_events_event_immutable()` and the `BEFORE UPDATE` trigger `outbox_events_reject_event_change` over the fourteen event columns (fixed message, no value), a table comment and comments on `id` and the three dispatch columns. `CREATE`/`COMMENT` only; `db:validate` accepts it |
| `platform/outbox/` (`@fixora/platform-outbox`) | package scaffolding as `platform/audit` and `platform/events` (Node.js preset; unit, contract and integration Vitest configs; scripts `build`, `typecheck`, `lint`, `test`, `test:contract`, `test:integration`); runtime dependencies exactly the five of section 1.12; no third-party runtime dependency |
| `src/append.ts` | `createOutbox({ validator, now?, generateId? })` (frozen, `TypeError` on bad options) and `append(tx, input)` in the section 1.14 order: `tx` and an exact eleven-key plain-object input (unknown and missing keys named, never silently dropped), valid `occurred_at`; the unit-of-work context (refused without one, never minted); `now()` must be a valid `Date`; the candidate envelope with lower-cased identifiers and `toISOString()` instants; `assertValidEvent` (fail closed, `EVENT_CONTRACT_VIOLATION`); one `INSERT_OUTBOX_EVENT_SQL` statement of the validated frozen copy (`jsonParam` for payload and metadata); `rowCount` must be 1 |
| `src/backlog.ts` | `readOutboxBacklog(tx)` and `OUTBOX_BACKLOG_SQL` (section 1.15): `bigint` count text converted with a safe-integer check, `min(recorded_at)` as `Date` or `null`, read-only |
| `src/index.ts` | the root entry: `createOutbox`, `INSERT_OUTBOX_EVENT_SQL`, `readOutboxBacklog`, `OUTBOX_BACKLOG_SQL` and the types `Outbox`, `OutboxEventInput`, `OutboxOptions`, `OutboxBacklog` |
| `src/append.test.ts`, `backlog.test.ts`, `migration.test.ts`, `index.test.ts` | unit tests of section 1.20 (23 tests) |
| `src/contract/outbox.contract.test.ts` | the real-tree contract test of section 1.20 (3 tests): both `CONSENT_GRANTED` v1 canonical examples appended and equal after normalisation; PENDING `CONSENT_WITHDRAWN`, `event_version: 2` and a wrong producer refused with zero statements |
| `src/outbox.integration.test.ts`, `src/test-support/outbox-test-admin.ts` | the real-PostgreSQL suite of section 1.20 (9 tests) and its marker-guarded administration (FIX-SEC-003 pattern; probe table `identity.evt002_probe_state`; leftovers dropped before setup and after the run; never `CASCADE`) |
| `platform/database/src/migrations/baseline.test.ts` | pinned migration list gains `[3, '0003_outbox-events.sql']` |
| `scripts/validate-workspace.packages.test.mjs` | canonical package list gains `'platform/outbox'` |
| `pnpm-lock.yaml` | the `platform/outbox` importer only (all `link:` workspace packages and existing catalog versions; no new resolution) |
| `platform/outbox/README.md`, `platform/README.md`, `platform/database/README.md`, `platform/events/README.md`, `domains/README.md`, `README.md`, `tests/README.md` | the documentation updates of section 1.12 |

### 2.2 Deviations from the plan

| # | Deviation | Reason |
| --- | --- | --- |
| P2-1 | `platform/database/src/cli.test.ts` modified (outside the section 1.12 path set): the test "validate on the package's own directory passes" now expects `3 migrations (0001..0003)` | it pins the package's own migration range and fails with any new migration; a one-line consequence of `0003`, same nature as the planned `baseline.test.ts` change |
| P2-2 | `tests/README.md`: the `contract/` row also names the outbox contract suite, besides the planned `integration/` row | the row said the events suite was the only contract suite, which `src/contract/outbox.contract.test.ts` makes stale |
| P2-3 | `platform/database/README.md`: the usage example `outbox.record(tx, event)` now reads `outbox.append(tx, event)` | matches the implemented API; same file as planned |
| P2-4 | `migration.test.ts` normalises CRLF to LF before reading `0003` | Windows checkouts with `core.autocrlf=true` (this worktree) hold CRLF working copies; the drift guard must read the same text on every platform. Git stores LF |
| P2-5 | Additional negative cases beyond the section 1.20 list: a missing `payload` key, a non-plain input (an array; an object whose keys are only inherited), a non-integer version, a blank `actor_type`, a non-UUID `market_id`/`generateId()`, a `Date` inside the payload; in the integration suite also an unknown version, a wrong producer, a missing context and an `UPDATE` of `id` | stronger AC-03 coverage of the same planned behaviour; no behaviour was added |

No other deviation. No escalation trigger of section 1.0.2 occurred: no dependency, envelope,
registry, payload-schema, HTTP, environment, CI, deployment, governance or threshold change, and
no destructive or non-transactional statement.

### 2.3 Engineer's local validation (not evidence; Windows worktree, Node.js, pnpm 12.6.0)

| Command | Local result |
| --- | --- |
| `pnpm install` | importer added; `Already up to date`, nothing downloaded |
| `pnpm --filter @fixora/platform-outbox test` | 4 files, 23 tests passed |
| `pnpm --filter @fixora/platform-outbox test:contract` | 1 file, 3 tests passed |
| `pnpm --filter @fixora/platform-outbox typecheck`, `lint`, `build` | clean |
| `pnpm --filter @fixora/platform-outbox test:integration` | **not run against a database**: no `DATABASE_URL` in this session; the suite failed closed with its explicit `DATABASE_URL must name the dedicated integration-test database` error, as designed. AC-01 evidence must come from the controller's CI run (section 1.20, "Integration evidence") |
| `pnpm db:validate` | `db:validate OK: 3 migrations (0001..0003) in migrations` |
| `pnpm test:architecture` | 19 tests passed |
| `pnpm lint` (workspace validator, `secrets:scan`, root and all package lint) | 53 tasks successful |
| `pnpm events:validate` | successful (contracts unchanged) |
| `pnpm typecheck`, `pnpm build` | 51 and 42 tasks successful |
| `node --test scripts/validate-workspace.packages.test.mjs` | 15 tests passed |
| `prettier --check` on every changed and new file; `git diff --check` | clean |
| `pnpm --filter @fixora/platform-database test` | initially 338 passed, 2 failed on this CRLF worktree (`baseline.test.ts` `0001` header; `schemas.test.ts` manifest pattern). The controller's checks run on the same worktree, so these were fixed in correction round 1 (section 2.7), not left as pre-existing |
| `pnpm workspace:test` | initially the `scripts/progress-site` report tests failed for the same CRLF reason (`SITE_CLAIMS_BLOCK_MISSING`); fixed in correction round 1 (section 2.7) |
| `pnpm test:integration`, `pnpm format:check` (whole tree), `pnpm bundles:check`, `node scripts/progress-metrics.mjs` | not run by the engineer; the controller's (section 1.21) |
| `pnpm contracts:validate` | does not exist (FIX-API-002); not run, not a pass |

### 2.4 Fail-open probes (section 1.20)

Each probe edited one file, ran `pnpm --filter @fixora/platform-outbox test`, and restored the file
from its original bytes; the SHA-256 after restoring equalled the SHA-256 before.

| Probe | Mutation | Unit suite | Restored SHA-256 |
| --- | --- | --- | --- |
| 1 | `assertValidEvent` call replaced by the unvalidated candidate | failed (caught) | `append.ts` `69f0ab09d685e73b515cf4f406c6cae556b23ff6158d9a8b3a51ea671bf54f22` |
| 2 | a statement sent before validation | failed (caught) | same, byte-identical |
| 3 | `producer` fixed to the fixture owner instead of the input | failed (caught) | same, byte-identical |
| 4 | a correlation minted when the context is absent | failed (caught) | same, byte-identical |
| 5 | `payload_json` removed from the trigger's immutable list (`NEW` row) | failed (caught) | `0003_outbox-events.sql` `b188161d9cc5f13e175430a02946657d6ea6ed7016a940827b097deea763d201` |

The SHA-256 values are of this Windows worktree's working files after Prettier; the controller's
LF checkout may hash differently. The probe script lived outside the repository and was not added.

### 2.5 Acceptance criteria to evidence

| Criterion | Implemented evidence (verification is Phase 3) |
| --- | --- |
| AC-01 | `outbox.integration.test.ts`: commit together; rollback when the state side fails after the append (thrown and swallowed); rollback when the outbox insert fails (duplicate `id`, thrown and swallowed); concurrency. Unit: one statement through the caller's `tx`, none before validation; no `Database` or transaction of its own (`index.test.ts`). **Needs the controller-recorded CI integration run** |
| AC-02 | architecture suite green locally; `index.test.ts` dependency and source assertions; section 1.19 unchanged |
| AC-03 | `append.test.ts` refusals (zero statements, `EVENT_CONTRACT_VIOLATION` without values); contract-suite refusals; `migration.test.ts` drift guard; integration contract-violation rollback and trigger rejection; the five probes |
| AC-04 | Phase 3, controller |
| AC-05 | migration `0003`, package and six README updates, workspace package list, lockfile importer; no configuration, environment template, OpenAPI, event contract or manifest affected; `secrets:scan` clean in `pnpm lint` |
| AC-06 | section 3, after verification |

### 2.6 Open decisions after Phase 2

None new. The non-blocking open items of section 1.24 are unchanged.

### 2.7 Correction round 1 (2026-10-23)

The controller's required checks `affected lint/typecheck/test` (`@fixora/platform-database#test`,
2 failures) and `workspace:test` (5 `scripts/progress-site` failures) failed; no review finding
was supplied for this round. Cause: the worktree has `core.autocrlf=true`, so 820 tracked files
are checked out as CRLF (`git ls-files --eol`: `i/lf w/crlf`), and four tests read tracked files
and match `\n`-only patterns. The production code already normalises (`checksumOf` in
`platform/database/src/migrations/files.ts`, `normalizeNewlines` in
`scripts/progress-site/build.mjs`); only the tests did not. `platform-database#test` entered the
affected set because this requirement touches the package.

| # | File | Fix |
| --- | --- | --- |
| C1-1 | `platform/database/src/migrations/baseline.test.ts` | the `0001` header assertion normalises `\r\n` to `\n` first, as `checksumOf` does |
| C1-2 | `platform/database/src/schemas.test.ts` | each `domains/*/manifest.yaml` is normalised before the `owns.schema` pattern |
| C1-3 | `scripts/progress-site/report-model.test.mjs`, `scripts/progress-site/build.test.mjs` | the report is normalised (`/\r\n?/g`, the idiom already used in `build.test.mjs`) before `parseReport`, as `build.mjs` does |

Test-only, newline-only changes: no assertion was weakened, no production code, contract,
migration or dependency changed. `migration.test.ts` of this package already normalised (P2-4).
Re-run locally after the fix: `pnpm exec turbo run lint typecheck test --filter=...[4316a7e]`
24 of 24 tasks successful; `pnpm run workspace:test` 292 tests, 0 failed.

Open item (non-blocking, not decided here): a repository `.gitattributes` (`* text=auto eol=lf`)
would remove the CRLF class of local failures at the source; it is a repository-wide change
outside FIX-EVT-002 and is left for a separate decision.

## 3. Phase 3 - verification and completion report

Pending.
