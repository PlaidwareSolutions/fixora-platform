# FIX-SEC-003 - Implementation Record

**Requirement:** FIX-SEC-003 - Audit event foundation
**Wave / Sequence:** 0 - Platform Foundation / 15 of 41
**Branch:** `req/FIX-SEC-003` (created from `main` commit `19d8f48`, equal to `origin/main`)
**Plan approved:** 2026-10-03, Phase 1 human-reviewed with the binding amendments of section 1.24
**Status:** VERIFIED AND APPROVED; requirement record DONE, merge pending. Implemented on
2026-10-03 and verified in Phase 3 against a throwaway PostgreSQL 16 container with the requirement
status kept READY; Phase 4 human review approved the completion report on 2026-10-03 and the
requirement record was then transitioned to DONE with all six acceptance-criteria and all five
Definition-of-Done boxes ticked (section 2.8), in the ID-first implementation commit. The pull
request and the merge to `main` are pending, and the co-founder progress report is untouched; it
marks the requirement DONE only after merge.

This record exists because the Repository & Workspace Specification section 11 places
implementation plans at `docs/implementation/<requirement-id>-plan.md`. It does not override
architecture authority. The Master Requirements Catalog is not modified. Section 1 is the Phase 1
plan; section 2 will hold the Phase 2 implementation record after approval.

## 1. Proposed Plan (Phase 1, 2026-10-03)

### 1.1 Understanding

Give the backend one append-oriented audit record for privileged and material changes, written in
the same database transaction as the change it records, so that a privileged action and its audit
entry are saved together or not at all. The documents agree on the essentials:

- **The platform owns the audit store.** `platform.audit_events` is a `platform` schema table (Data
  Architecture section 14; Initial Deployment Specification sections 10 and 61), `platform/audit/`
  is the approved directory (Repository & Workspace Specification section 2) and
  `AuditPlatformModule` the module (Initial Deployment Specification section 6). Domains and the
  Operations workflows produce audit records through the platform primitive; no domain claims an
  audit table (Operations specification section 2: "Generate audit records for
  sensitive/manual/high-impact actions").
- **Same transaction.** "Transactions normally remain within one domain plus
  `platform.outbox_events` and approved audit/idempotency rows" (Data Architecture section 11); the
  FIX-DATA-003 record and `platform/database/README.md` state that audit rows "are written by the
  platform packages that own them, which take the same `Transaction`".
- **Append-oriented.** "Audit records MUST be append-oriented and MUST NOT be casually mutable"
  (Constitution section 21).
- **Minimal content.** "Audit data should not include excessive sensitive content" (Initial
  Deployment Specification section 61); "Audit payloads summarize change without copying
  unnecessary sensitive content" (Operations specification section 15).

So FIX-SEC-003 delivers the `platform.audit_events` table as migration `0002`, a small server-only
package `@fixora/platform-audit` whose one write operation takes the caller's `Transaction` and
records one audit event with the correlation identifiers of the current unit of work, a
database-level guard against update, delete and truncate, and the AC-01 evidence: a test-only
privileged sample action that authenticates, authorises and changes a probe row in one
transaction with its audit record, proven against a real PostgreSQL. It adds no read API, no
endpoint, no retention, no event and no business audit call site.

### 1.2 Sources read

`CLAUDE.md`; Architecture Constitution (all sections; 2, 5.6, 5.7, 7.9, 12.5, 12.6, 17.3, 19, 20.7
to 20.9, 21, 22, 23, 29 to 34 in particular); Claude Build System Reference (sections 11 to 14, 17,
18, 20, 22); Claude Engineering Operating Manual (sections 3 to 7, 12 to 16, 19 to 24); Repository
& Workspace Specification (sections 2, 4, 6, 11, 14); Data Architecture (sections 7, 9, 11, 13,
14, 25, 26, 32, 33); Initial Deployment Specification (sections 2, 5.3, 5.5, 6, 10, 11, 12, 46, 58
to 61, 68, 69, 71 to 73); Day-4 Target Architecture (sections 3.3, 8.5, 13.1, 25.3, 35, 36, 38,
69); API & Contract Specification (sections 4, 17, 18, 28, 29); Canonical Event Catalog (sections
3, 7, 10, 21, 24, 28) and registry; Operations Domain Specification (all sections); the audit
sections of every domain specification and manifest; the Customer & Identity and Trust & Risk
specifications; the operations and management application specifications and the Client &
Experience Standard section 13; Master Business Plan sections 2, 8.1, 8.13, 10 to 13 and the
Founder Decision Register; Holistic Business Capabilities; the requirement and its prompt, the Wave
0 execution sequence and manifest, the catalog entry; the FIX-DATA-001 to FIX-DATA-003, FIX-PLAT-002,
FIX-PLAT-004 and FIX-PLAT-005 implementation records; the progress report and its Appendix C; the
sources, tests and READMEs of `@fixora/platform-database` (migration scanner, transaction, test
support), `@fixora/platform-observability`, `@fixora/platform-auth`, `@fixora/platform-errors`,
`platform/README.md`, `domains/README.md`, `turbo.json` and `scripts/validate-workspace.packages.test.mjs`.
No ADR exists. FIX-DATA-003 and FIX-PLAT-004 are merged and their contracts frozen; FIX-PLAT-005
is merged.

### 1.3 Baseline verification (2026-10-03)

| Check                                       | Result                                                                                                                                                                         |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `git checkout main && git pull --ff-only`   | already up to date                                                                                                                                                             |
| `git rev-parse HEAD` / `origin/main`        | both `19d8f48028616ea2a356ded3ef14fe933b97ab0d` (merge of pull request #30, the FIX-PLAT-005 reconciliation)                                                                  |
| working tree                                | clean; branch `req/FIX-SEC-003` created                                                                                                                                        |
| `node scripts/progress-metrics.mjs`         | catalog 208; DONE 14, IN PROGRESS 0, NOT STARTED 194, BLOCKED 0; last completed FIX-PLAT-005; next FIX-SEC-003                                                                 |
| `node scripts/progress-metrics.mjs --check` | exit 1 with exactly the two inherited `PROGRESS_REPORT_STALE` findings (report cites `b7510f4`, `main` is `19d8f48`); the known reconciliation loop                           |
| Test database                               | `DATABASE_URL` is not set; Docker CLI present but its daemon is not running; a PostgreSQL 18 service runs locally with no credentials available to this session (decision D-12) |

### 1.4 The authoritative requirement (`docs/requirements/wave-0/FIX-SEC-003.md`)

| Field              | Value                                                                                                                                                                                                                                                                                          |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Status             | READY                                                                                                                                                                                                                                                                                          |
| Wave / sequence    | 0; 15 of 41; P0                                                                                                                                                                                                                                                                                |
| Owner              | `audit`                                                                                                                                                                                                                                                                                        |
| Dependencies       | FIX-DATA-003, FIX-PLAT-004 (requirement, sequence and manifest agree; both DONE)                                                                                                                                                                                                              |
| Required reading   | Data Architecture Specification, Operations Domain Specification                                                                                                                                                                                                                              |
| Business objective | "Implement append-oriented audit records for privileged/material changes"                                                                                                                                                                                                                     |
| Audit requirements | "Privileged/security/material configuration changes are auditable. Telemetry does not replace audit."                                                                                                                                                                                         |
| Data changes       | "Platform tables belong in `platform`"; source-controlled; expand/migrate/contract                                                                                                                                                                                                             |
| Acceptance         | AC-01 a privileged sample action records actor/reason/correlation; AC-02 Constitution satisfied; AC-03 a deliberate violation/failure is caught by automated validation/test; AC-04 applicable root checks green; AC-05 config/contracts/manifests/docs updated, no committed secret; AC-06 completion report |
| Definition of Done | acceptance criteria pass; applicable lint/typecheck/architecture/unit/integration/contract/migration/build checks pass; contracts/manifests/environment examples current; security, observability and failure behaviour explicit; no hidden decision                                         |
| Out of scope       | Wave 1+ journeys; production Railway (FIX-DEP-003); thirteen microservices; unapproved infrastructure; final commercial/risk thresholds                                                                                                                                                        |

### 1.5 Governing sources and the constraint each imposes

| Source                                                              | Constraint on FIX-SEC-003                                                                                                                                                                       |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Constitution 21; Day-4 36                                           | record actor type/id, request/correlation, action, target, reason where applicable, before/after or version references; append-oriented, not casually mutable                                  |
| Data Architecture 14; Initial Deployment Specification 61           | the `platform.audit_events` column set (twelve named columns plus an unnamed network/device context "where appropriate"); no types, nullability or indexes given                               |
| Data Architecture 11; FIX-DATA-003 record; `platform/database` README | the audit row is written in the caller's `Transaction`; a platform package takes the transaction as a parameter and never holds a `Database`                                                   |
| FIX-DATA-002 scanner and README                                     | the table arrives as migration `0002` in `platform/database/migrations/`; recognised forms only (table, index, function, trigger, comment); `GRANT`/`REVOKE` are unclassified and fail closed |
| Initial Deployment Specification 46, 61; Operations 15; Catalog 10  | summaries, not snapshots; never secrets, credentials, credential documents, raw media or unnecessary personal data                                                                            |
| Constitution 22; FIX-PLAT-002                                       | correlation travels from request through transaction; read through `getContext()` of `@fixora/platform-observability`                                                                         |
| Operations 17; Constitution 23                                      | privileged mutations fail closed: if the audit write fails, the change must not commit                                                                                                         |
| Data Architecture 25; Initial Deployment Specification 60; FD-14    | retention durations are open legal/policy decisions; de-identification may later be needed; nothing is purged or expired here                                                                  |
| Workspace Specification 6; `ARCH_DOMAIN_FOREIGN_SCHEMA_REFERENCE`   | domains may not name the `platform` schema in SQL; they reach audit through the platform package                                                                                               |
| Constitution 31, 33; Operating Manual 5                             | no material architecture change without an ADR; no invented thresholds                                                                                                                          |

### 1.6 Discrepancy table

| #   | Topic                      | Source A                                                                                           | Source B                                                                                                   | Proposed interpretation                                                                                                                                         | Human approval |
| --- | -------------------------- | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| 1   | Catalog metadata           | Catalog: owner `platform`, deps `-`                                                                | Requirement: owner `audit`, deps FIX-DATA-003, FIX-PLAT-004                                                | follow the requirement; extend the Appendix C catalog rows (S-1)                                                                                               | no (precedent) |
| 2   | Audit ownership            | Data Architecture 14, Initial Deployment Specification 10/61: `platform.audit_events`              | Master Business Plan 10 lists `AuditEvent` under Identity; management application "Health/audit \| Platform/Operations" | the platform table governs (higher authority); recorded (S-2)                                                                                                  | no             |
| 3   | Column set beyond the table | Constitution 21, 12.5; Day-4 25.3; Operations 6; Trust & Risk 6.4: authority, policy/version, source service, result, related policy | Data Architecture 14 / IDS 61: twelve columns, none of these                                               | create the twelve specified columns only; the rest recorded (S-3) and decision D-4                                                                             | **yes (D-4)**  |
| 4   | The thirteenth column      | Data Architecture: `network/device_context_if_appropriate`                                         | IDS: "ip/device context where appropriate"                                                                 | not created: no name is fixed, "where appropriate" is undefined, and data minimisation applies; recorded (S-3)                                                 | **yes (D-4)**  |
| 5   | Actor shape                | Catalog 3: nested `actor { type, id }`                                                             | Day-4 13.1 and both table specs: flat `actor_type`, `actor_id`                                             | flat columns in the table; recorded (S-5)                                                                                                                      | no             |
| 6   | Append-only strength       | Constitution 21: MUST                                                                              | Day-4 36: SHOULD; mechanism unspecified                                                                    | a database trigger rejects update, delete and truncate (D-5)                                                                                                    | **yes (D-5)**  |
| 7   | Transaction examples       | Data Architecture 11 includes the audit insert                                                     | IDS 12, Catalog 7 and the domain command pipelines omit it                                                 | follow Data Architecture 11; recorded (S-10)                                                                                                                    | no             |

### 1.7 Current-state inventory

| Area                          | State                                                                                                                                                                                         |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `platform/audit/`             | does not exist; `platform/README.md` row "not yet created, FIX-SEC-003"                                                                                                                       |
| `platform/database/migrations` | only `0001_approved-schema-baseline.sql` (fourteen `CREATE SCHEMA`); the `platform` schema holds only the ledger `platform.schema_versions`; the README reserves `0002` onwards for the platform tables, naming "audit FIX-SEC-003" |
| `@fixora/platform-database`   | `Transaction.query(sql, params)`, `jsonParam`, `QueryParam` (string, number, bigint, boolean, null, Date, Uint8Array, JSON); empty search path; four transaction error codes; `test-support` is internal |
| `@fixora/platform-observability` | `getContext(): LogContext \| undefined` with `correlation_id`, optional `causation_id`, `request_id`                                                                                         |
| `@fixora/platform-auth`       | `Principal`, `AuthorizedAction`, `authorize`, fakes on `./testing`                                                                                                                            |
| Database package tests        | `baseline.test.ts` asserts the baseline is the only migration; `cli.test.ts` expects `1 migration (0001..0001)`; both change when `0002` exists                                              |
| Integration database          | one guarded, shared test database (`DATABASE_URL`) used sequentially by the three database suites, which drop the schemas they own without `CASCADE`                                          |
| Events                        | no `AUDIT_*` event exists; none is proposed                                                                                                                                                   |

### 1.8 Requirement dependency audit

| Kind                       | Value                                                                                                                                                                    | Status      |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------- |
| Declared                   | FIX-DATA-003, FIX-PLAT-004                                                                                                                                               | DONE        |
| Catalog                    | `-`                                                                                                                                                                      | S-1         |
| Implied, runtime           | `@fixora/platform-database` (Transaction, jsonParam), `@fixora/platform-observability` (getContext), `@fixora/shared-types`; migrations framework (FIX-DATA-002)        | DONE        |
| Implied, test only         | `@fixora/platform-auth` and its fakes (FIX-PLAT-004, FIX-PLAT-005) for the AC-01 sample action; `pg` for the integration suite's guarded setup                          | DONE        |
| Downstream                 | FIX-PLAT-006 (depends on this); every domain's audit duty from Wave 1; `GET /api/v1/manage/audit` (owner not named)                                                   | not started |

### 1.9 Ownership and architecture analysis

| Question                | Answer                                                                                                                                                                                                                                                                          |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Owning package          | new `@fixora/platform-audit` at the approved `platform/audit` (D-1); the table's migration in `platform/database/migrations` (the one ordered ledger)                                                                                                                         |
| Level                   | platform cross-cutting capability; no aggregate, no business action                                                                                                                                                                                                             |
| May import it           | domain application layers and backend handlers that record an audited change inside their transaction                                                                                                                                                                         |
| Must not import it      | browser-bound code (server-only preset; `ARCH_BROWSER_SERVER_IMPORT`)                                                                                                                                                                                                          |
| It must not import      | any domain; `pg` at runtime (only the transaction handle); any vendor SDK                                                                                                                                                                                                      |
| Dependency direction    | `platform-audit -> platform-database`, `-> platform-observability`, `-> shared-types`, `-> platform-errors` if a code is needed; test-only `-> platform-auth`; no cycle                                                                                                        |
| Data                    | one table in `platform`; written only through the package; never updated or deleted                                                                                                                                                                                            |
| Who decides what is audited | each owning domain or requirement; this package records what it is given                                                                                                                                                                                                    |
| Speculative abstractions not introduced | a read or search API, an audit endpoint, a retention or purge job, partitioning, a hash chain, an outbox event, an actor vocabulary, a system principal, a redaction engine, a generic diff of before/after |

### 1.10 Findings and hand-off audit

Inherited owners are copied verbatim from Appendix C; nothing is reassigned or resolved in Phase 1.

| ID    | Finding                                                                                                                                                                   | Current owner                                           | FIX-SEC-003 responsibility                                                                                                               |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| S-1   | Catalog: owner `platform`, deps `-` (extends the V4/D1/M3/T1/SEC-1/A-1/Z-1 rows)                                                                                           | Requirements governance                                 | recorded; catalog untouched                                                                                                              |
| S-2   | Master Business Plan 10 lists `AuditEvent` under Identity; management application names "Platform/Operations" for audit                                                   | none                                                    | recorded; the platform table is created                                                                                                  |
| S-3   | The table specs omit fields other sources ask for (authority, policy/version, source service, result, causation, market) and name the device-context column differently | none                                                    | decided for this requirement by D-4; recorded                                                                                             |
| S-4   | No source fixes the audit table's types, nullability, indexes or data classification                                                                                       | none                                                    | implementation choices of section 1.13, recorded as such; no classification invented                                                     |
| S-5   | No actor-type vocabulary; nested versus flat actor shape; no internal actor identifier (inherits Z-3) and no system actor (inherits A-14)                                 | Z-3: future identity-domain work; A-14: none recorded   | the caller supplies the actor (D-6); A-14 is not decided here because no system actor is needed for AC-01; both remain open             |
| S-6   | Append-only is MUST in the Constitution and SHOULD in Day-4; a future de-identification path (Data Architecture 25) is unspecified                                        | none                                                    | D-5; a later governed path is a later migration                                                                                          |
| S-7   | Audit retention is undecided (FD-14 open; Data Architecture 25)                                                                                                            | none recorded; FD-14 is open in the Founder Decision Register | nothing purged or expired                                                                                                                |
| S-8   | Who may read audit, and whether reads are audited, is unspecified; `GET /api/v1/manage/audit` has no named owner                                                          | none                                                    | no read API                                                                                                                              |
| S-9   | Linkage between audit records and manual-action events (Catalog 21) is unspecified                                                                                         | none                                                    | no event                                                                                                                                 |
| S-10  | Several transaction examples omit the audit insert that Data Architecture 11 includes                                                                                     | none                                                    | follows Data Architecture 11                                                                                                             |
| S-11  | A second package's integration suite would share the one guarded test database with the database package's suites, which run concurrently under Turbo and drop schemas without `CASCADE` (extends D8, M9) | Specification governance; FIX-DEP-006 for the CI database (D8, unchanged) | own guarded setup and full cleanup; suites run separately (D-11)                                                                        |
| S-12  | The migration scanner does not recognise `GRANT`/`REVOKE`, so database-role immutability cannot be expressed without extending it (relates D4, M8, T7, SEC-6)            | as recorded for D4/M8/T7                                | not extended; immutability by trigger (D-5)                                                                                              |
| S-13  | `occurred_at` defaults to the transaction's start time, the one clock the database offers inside a transaction                                                            | none                                                    | documented                                                                                                                               |
| M11, T8 | Timestamp and JSON types decided only for the ledger; inherited driver parsing                                                                                           | as recorded                                             | restated: `timestamptz` and `jsonb` for the audit table only, deciding nothing for business tables                                        |
| M10   | `platform.configuration_values` and `platform.job_failures` unowned                                                                                                        | Requirements process                                    | unchanged                                                                                                                                |

### 1.11 Scope

**In scope**

- Migration `0002_audit-events.sql`: the table, the append-only function and triggers, comments
  (AC-01, AC-03).
- `@fixora/platform-audit`: `recordAuditEvent(tx, input)`, input validation and bounds, the
  correlation read from the current unit of work, the stable package surface (AC-01).
- Unit tests against a recording fake transaction; integration tests against a real PostgreSQL,
  including the AC-01 privileged sample action and the deliberate violations (AC-01, AC-03).
- The two database-package tests that assume one migration (D-8); the workspace snapshot line
  (D-9); the lockfile importer.
- Documentation: the package README, `platform/README.md`, `platform/database/README.md`,
  `domains/README.md` if a line changes, the root README layout row, this record (AC-05, AC-06).

**Out of scope**

- Any business audit call site, Operations `ManualAction`, Trust & Risk `ManualOverride`, or any
  domain workflow.
- A read, search or export API; `GET /api/v1/manage/audit`; authorisation of audit reads; auditing
  of reads.
- Retention, purge, de-identification, legal hold, partitioning, archiving (FD-14).
- An outbox event or audit-to-event linkage (FIX-EVT-001, FIX-EVT-002).
- An actor vocabulary, the internal actor identifier (FIX-ID-001), a system principal (A-14).
- Policy/version context (FIX-PLAT-006), the authority, result, source-service, causation and
  market columns, the device-context column (unless D-4 decides otherwise).
- Database roles, `GRANT`/`REVOKE`, scanner extension; configuration, environment variables,
  HTTP, CI wiring; logging or metrics beyond what exists.

### 1.12 Design: files

| Path                                                    | Action | Purpose                                                                                                     |
| ------------------------------------------------------- | ------ | ----------------------------------------------------------------------------------------------------------- |
| `platform/database/migrations/0002_audit-events.sql`    | create | the table, `platform.audit_events_append_only()` and two triggers; header `-- owner: platform` (FIX-SEC-003) |
| `platform/database/src/migrations/baseline.test.ts`     | modify | the "only migration" assertion becomes "the baseline is the first migration" (D-8)                          |
| `platform/database/src/cli.test.ts`                     | modify | expects `2 migrations (0001..0002)` (D-8)                                                                    |
| `platform/database/README.md`                           | modify | the migration list and the "only table is the ledger" statements                                            |
| `platform/audit/package.json`, `tsconfig*.json`, `eslint.config.js`, `vitest.config.ts`, `vitest.integration.config.ts`, `README.md` | create | `@fixora/platform-audit`, Node.js preset, scripts `build`, `typecheck`, `lint`, `test`, `test:integration` |
| `platform/audit/src/record.ts`                          | create | `AuditEventInput`, `AuditActor`, `AuditResource`, `recordAuditEvent`, bounds                                |
| `platform/audit/src/index.ts`                           | create | the root entry                                                                                               |
| `platform/audit/src/*.test.ts`                          | create | unit tests (section 1.16)                                                                                    |
| `platform/audit/src/*.integration.test.ts` and `src/test-support/*` | create | the real-PostgreSQL suite with its own guarded setup and cleanup                                             |
| `scripts/validate-workspace.packages.test.mjs`          | modify | one line, `'platform/audit'`, before `'platform/auth'` (D-9)                                                  |
| `pnpm-lock.yaml`                                        | modify | the new importer only                                                                                        |
| `platform/README.md`, `README.md`                       | modify | the `audit/` row and a contract bullet; the layout row                                                       |
| `docs/requirements/wave-0/FIX-SEC-003.md`, this record  | modify | lifecycle (D-13); the record                                                                                 |

### 1.13 Design: table and API

**`0002_audit-events.sql`** (all forms recognised by the FIX-DATA-002 scanner)

```sql
CREATE TABLE platform.audit_events (
  audit_id        uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_type      text        NOT NULL,
  actor_id        text        NOT NULL,
  action          text        NOT NULL,
  resource_type   text,
  resource_id     text,
  before_summary  jsonb,
  after_summary   jsonb,
  reason          text,
  request_id      text,
  correlation_id  text        NOT NULL,
  occurred_at     timestamptz NOT NULL DEFAULT now()
);
-- platform.audit_events_append_only(): RAISE EXCEPTION on any attempt
-- BEFORE UPDATE OR DELETE ... FOR EACH ROW; BEFORE TRUNCATE ... FOR EACH STATEMENT
-- COMMENT ON TABLE platform.audit_events IS '... append-oriented (FIX-SEC-003) ...'
```

The twelve columns are exactly those of Data Architecture section 14 and Initial Deployment
Specification section 61 (D-4). Types and nullability are implementation choices (S-4): `uuid`
generated by the database with the built-in `gen_random_uuid()` (no extension), `text`, `jsonb`,
`timestamptz`. `occurred_at` is the transaction's time (S-13). No index beyond the primary key and
no `CHECK` constraint: the package validates its input, and query indexes belong to the first read
path (S-8).

**`recordAuditEvent(tx: Transaction, input: AuditEventInput): Promise<{ auditId: string }>`**

- `input`: `actor: { type, id }` (required, D-6); `action` (required); `resource?: { type, id }`;
  `reason?`; `before?`, `after?` (JSON summaries, passed with `jsonParam`).
- Bounds (implementation safety, not policy): `actor.type`, `action`, `resource.type` lowercase
  dotted or dashed identifiers of at most 64 or 128 characters; `actor.id`, `resource.id` non-blank
  without control characters, at most 256; `reason` non-blank, at most 1000; each summary at most
  16 KiB serialised. A violation is a programming error (`TypeError`) thrown before any statement,
  which rolls the caller's transaction back.
- Correlation: `correlation_id` and `request_id` come from `getContext()`; outside a unit of work
  the call throws a `TypeError` (D-7), so an audit row never lacks its correlation.
- One parameterised `INSERT INTO platform.audit_events ... RETURNING audit_id` through `tx.query`;
  database failures keep their FIX-DATA-003 codes and roll the whole transaction back, so the
  audited change cannot commit without its record (Operations 17).
- No update, delete, read or list function. No logging (the transaction already logs one line).

### 1.14 Design: errors

No new error code (D-10). Invalid input and a missing correlation context are programming errors
(`TypeError`); every database failure is already classified by FIX-DATA-003
(`DATABASE_STATEMENT_FAILED`, `DATABASE_CONSTRAINT_VIOLATION`, `DATABASE_SERIALIZATION_FAILURE`,
`DATABASE_COMMIT_UNKNOWN`, `DATABASE_UNAVAILABLE`). An attempted update, delete or truncate raises
from the trigger and surfaces as `DATABASE_STATEMENT_FAILED`.

### 1.15 Design: observability and security

No new log line or metric. The audit row carries `request_id` and `correlation_id`, so the audit
trail and the logs of FIX-PLAT-002 join on the same identifiers. The package documents that
summaries and reasons must never contain secrets, credentials, tokens, credential documents, raw
media or unnecessary personal data; `jsonParam` already refuses a `SecretValue`, and the size
bounds stop whole-aggregate snapshots. Telemetry does not replace audit and audit does not replace
the outbox.

### 1.16 Test matrix

| Evidence                                  | Proves                                                                                                                                                                                                                                                            | Infrastructure |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| `record.test.ts`                          | the exact SQL and parameters sent through a recording fake transaction; every input rule refused with a `TypeError` before any statement; correlation taken from `runWithContext`; missing context refused; summaries through `jsonParam`; `SecretValue` refused   | none           |
| `index.test.ts`                           | exact export surface; runtime dependencies; Node.js preset                                                                                                                                                                                                        | none           |
| `audit.integration.test.ts`               | **AC-01**: a test-only privileged sample action authenticates with the fake provider, authorises with the fake authoriser, changes a probe row and records its audit event in one transaction inside a request context; the committed row holds actor, reason, correlation and request identifiers | PostgreSQL     |
|                                           | **AC-03 / fail closed**: an invalid audit input, and a forced audit insert failure, roll the probe change back; a denied authorisation records nothing and changes nothing                                                                                          | PostgreSQL     |
|                                           | **AC-03 / append-only**: `UPDATE`, `DELETE` and `TRUNCATE` on `platform.audit_events` fail and leave the rows unchanged                                                                                                                                           | PostgreSQL     |
| `pnpm db:validate`                        | `0002` passes the static rules; a deliberate scratch copy with a `GRANT` is refused (scratch only, not committed)                                                                                                                                               | none           |
| database package tests                    | the two updated assertions; every other test unchanged                                                                                                                                                                                                             | none           |
| `pnpm test:architecture`                  | the new package passes every rule; browser fence                                                                                                                                                                                                                  | none           |
| Contract, E2E                             | not applicable: no HTTP, event or cross-process contract                                                                                                                                                                                                          | n/a            |

**Acceptance criteria and Definition of Done mapped to planned evidence**

| Item                                                     | Planned evidence                                                                                                                                                                       |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AC-01 privileged sample action records actor/reason/correlation | `audit.integration.test.ts` sample action against a real PostgreSQL (requires D-12); unit tests of the recorded columns                                                          |
| AC-02 Constitution satisfied                             | the gate of section 1.22; `pnpm test:architecture`; no domain import                                                                                                                  |
| AC-03 deliberate violation/failure caught                | invalid input and forced insert failure roll the change back; update/delete/truncate rejected; missing correlation refused; a scratch `GRANT` migration refused by `db:validate`      |
| AC-04 applicable root checks green                       | section 1.20, with pre-existing and inherited results stated separately                                                                                                               |
| AC-05 config/contracts/manifests/docs, no secret         | READMEs and the migration documented; no configuration, contract or manifest affected; `pnpm secrets:scan` and a scan of untracked files                                              |
| AC-06 completion report                                  | section 2 of this record                                                                                                                                                              |
| DoD acceptance criteria pass                             | the rows above                                                                                                                                                                         |
| DoD applicable checks pass                               | lint, typecheck, architecture, unit, integration (D-12), migration validation, build; contract not applicable                                                                         |
| DoD contracts/manifests/environment examples current     | none affected; the migration is the schema contract                                                                                                                                   |
| DoD security, observability, failure explicit            | sections 1.13 to 1.17 and the package README                                                                                                                                          |
| DoD no hidden decision                                   | decisions D-1 to D-14; findings S-1 to S-13                                                                                                                                           |

### 1.17 Security, privacy and failure analysis

| Risk                                 | Control                                                                                                                                  |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Change committed without its audit   | same transaction; any audit failure throws and rolls back                                                                              |
| Audit tampering                      | no update/delete API; database trigger rejects update, delete and truncate                                                             |
| Audit without correlation            | refused when no unit-of-work context exists                                                                                             |
| Sensitive content in audit           | summaries only, size-bounded, `SecretValue` refused, documented prohibitions; data minimisation is the caller's duty                   |
| Forged actor                         | the caller supplies the actor from server-side state; nothing reads it from the request; the package never trusts client input itself |
| SQL injection                        | one parameterised statement with a fixed text                                                                                           |
| Test database damage                 | the suite refuses to run without the marker guard and cleans up everything it creates                                                 |

### 1.18 Change impact

New workspace package (lockfile importer, workspace snapshot line); one migration; two database
tests; READMEs. No configuration, environment variable, Turbo task, endpoint, event, CI, Railway or
Cloudflare change. Progress report untouched on the branch.

### 1.19 Expected untouched paths

Every other package's source; `@fixora/platform-database` source (only its migration directory,
two tests and README change); `platform/auth`; `tests/architecture/**`; `domains/**`; `contracts/**`;
`turbo.json`; `pnpm-workspace.yaml`; root `package.json`; every `.env.example`; `docs/progress/**`;
`docs/06-build/**`; `docs/execution/**`; `docs/adr/**`.

### 1.20 Validation commands planned for implementation

`pnpm install`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck`, `pnpm test`,
`pnpm test:architecture`, `pnpm build`, `pnpm bundles:check`, `pnpm db:validate`,
`pnpm --filter @fixora/platform-audit test:integration` and
`pnpm --filter @fixora/platform-database test:integration` run separately against the dedicated
test database (D-11, D-12), `pnpm test:contract`, `pnpm contracts:validate`,
`pnpm events:validate`, `node scripts/progress-metrics.mjs` and `--check`, `git diff --check`.

### 1.21 Open decisions requiring human approval

| #    | Decision                                                                                                                                                                                                                                                             | Recommendation                                                                                                                                                                  |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D-1  | New server-only package `@fixora/platform-audit` at the approved `platform/audit`                                                                                                                                                                                    | approve: the approved directory and the README row already assign it                                                                                                            |
| D-2  | The table arrives as `platform/database/migrations/0002_audit-events.sql`, in the one ordered migration directory, owned by FIX-SEC-003                                                                                                                              | approve: the database README reserves `0002` onwards for the platform tables; one ledger means one sequence                                                                     |
| D-3  | Write-only API: `recordAuditEvent(tx, input)`; no read, update or delete function                                                                                                                                                                                    | approve                                                                                                                                                                         |
| D-4  | Columns: exactly the twelve of Data Architecture 14 / IDS 61; the unnamed device-context column and the authority, policy/version, source-service, result, causation and market fields are not created; alternative: add some as nullable columns                    | approve the twelve; a later requirement that needs a field adds it by migration (S-3)                                                                                           |
| D-5  | Append-only enforced in the database by a trigger rejecting update, delete and truncate, in addition to the write-only API; alternative: API-only                                                                                                                    | approve the trigger: it makes "not casually mutable" testable (AC-03); a governed de-identification path, if ever approved, is a later migration                              |
| D-6  | The caller supplies the actor `{ type, id }`; no actor vocabulary, no derivation from the provider subject, no system principal (A-14 and Z-3 stay open)                                                                                                            | approve: the internal actor identifier is FIX-ID-001's and no vocabulary is approved                                                                                             |
| D-7  | Correlation and request identifiers read from the current unit of work; outside one, recording is refused                                                                                                                                                           | approve                                                                                                                                                                         |
| D-8  | Update the two database-package tests that assume exactly one migration, and the database README                                                                                                                                                                     | approve: a mechanical consequence of `0002`                                                                                                                                     |
| D-9  | Add `'platform/audit'` to `scripts/validate-workspace.packages.test.mjs`                                                                                                                                                                                             | approve (FIX-PLAT-001 to FIX-PLAT-004 precedent)                                                                                                                                |
| D-10 | No new error code; `TypeError` for programming errors, FIX-DATA-003 codes for database failures                                                                                                                                                                       | approve                                                                                                                                                                         |
| D-11 | The audit integration suite has its own guarded setup (marker check, `pg` as a dev dependency), applies the migrations, cleans up everything it created, and runs separately from the database suites rather than concurrently under Turbo; no Turbo change            | approve; the shared-database limitation is recorded (S-11)                                                                                                                      |
| D-12 | **Integration evidence environment.** AC-01 requires a real PostgreSQL. Options: (a) you provide `DATABASE_URL` for a dedicated, empty test database; (b) you authorise starting the Docker daemon and a throwaway `postgres:16` container for Phase 3, removed afterwards; (c) you provide credentials to create a test database on the local PostgreSQL 18 service; (d) no integration evidence, AC-01 shown only at unit level, which would leave AC-01 and the DoD integration item unproven | (a) or (b); (d) is not recommended                                                                                                                                              |
| D-13 | Lifecycle: READY through Phases 1 to 3; DONE and the boxes only after Phase 4 approval, in the ID-first commit `FIX-SEC-003 implement audit event foundation`; progress report untouched on the branch                                                               | approve (FIX-PLAT-005 precedent)                                                                                                                                                |
| D-14 | No ADR: the table, directory and module are approved by the specifications; no vendor, engine, deployable or ownership change                                                                                                                                        | approve                                                                                                                                                                         |

### 1.22 Architecture gate (prompt Phase 1 items)

| Item                    | Answer                                                                                                                                                       |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Files/packages          | section 1.12                                                                                                                                                 |
| Owner/boundary          | `platform/audit` and the platform migration; domains produce records through it later                                                                       |
| Data/migrations         | migration `0002`: one table, one function, two triggers, comments; no destructive statement                                                                 |
| HTTP/OpenAPI            | none                                                                                                                                                         |
| Events/jobs             | none                                                                                                                                                         |
| Auth/authz/policy       | the sample action authorises with FIX-PLAT-005 before the change; no policy; no read surface to authorise                                                    |
| Idempotency/concurrency | one insert per call inside the caller's transaction; concurrent transactions insert independent rows                                                        |
| Audit/observability     | this requirement; rows join logs on correlation and request identifiers                                                                                     |
| Failure behaviour       | fail closed: an audit failure rolls the audited change back; mutation of audit rows is rejected by the database                                             |
| Tests                   | section 1.16                                                                                                                                                 |
| Environment/deployment  | none; the migration runs with the existing `db:migrate` step                                                                                                 |
| ADR/open decisions      | no ADR; D-1 to D-14                                                                                                                                          |
| Constitution check      | 3 and 30 (platform-owned table, no domain import), 7 (PostgreSQL authority), 10 and 11 (one transaction), 20.7 (minimal content), 21 (append-oriented), 23 (fail closed), 33 (no invented retention) |

### 1.23 Phase 1 validation (2026-10-03)

Only this record was created. `git status --short` shows it as the single untracked file;
`git diff --check` is empty; `pnpm format:check` passes; `pnpm secrets:scan` passes over 724
indexed files and the scanner's `scanContent` over this untracked record finds nothing (SEC-15);
`node scripts/progress-metrics.mjs` reports DONE 14, IN PROGRESS 0, NOT STARTED 194, BLOCKED 0,
next FIX-SEC-003; `--check` reports exactly the two inherited `PROGRESS_REPORT_STALE` findings.
The requirement record stays READY. Nothing is staged, committed or pushed; no pull request.

### 1.24 Approved amendments (review of 2026-10-03)

| #    | Amendment                                                                                                                                                                                                                                                                                                                                       |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AM-1 | D-4, D-5, D-6, D-7, D-8, D-9, D-10, D-11, D-13 and D-14 approved as proposed; D-1, D-2 and D-3 proceed as written                                                                                                                                                                                                                              |
| AM-2 | D-12 option (b): a throwaway `postgres:16` container for Phase 3 only, with a dedicated test database and credentials created for that container; the local PostgreSQL service is neither touched nor relied on; no repository configuration changes to accommodate it; the container and its data are removed after verification; no credential, connection string or environment file is committed; setup, teardown and results are recorded in the Phase 3 report |
| AM-3 | `recordAuditEvent(tx, input)` stays transaction-injected: the audit package never opens, commits or rolls back a transaction                                                                                                                                                                                                                    |
| AM-4 | The AC-01 integration evidence shows a business mutation and its audit insert committing together in one transaction, and a forced audit failure rolling both back; the denied-action case shows no mutation and no audit row, with authorisation done by the existing FIX-PLAT-005 primitive and never by the audit package                     |
| AM-5 | Requirement READY through Phase 3; progress report untouched; no commit; stop after Phase 2 with the implementation report before running Phase 3                                                                                                                                                                                              |

## 2. Phase 2 Implementation Record (2026-10-03)

Implemented on `req/FIX-SEC-003` from `main` `19d8f48` under section 1.24. Verification ran on
Windows with LF checkouts, pnpm 12.6.0 and Node v24.21.0. The real-PostgreSQL suite is written and
fails closed without `DATABASE_URL`; it runs in Phase 3 against the approved throwaway container.

### 2.1 Files created

| Path | Purpose |
| --- | --- |
| `platform/database/migrations/0002_audit-events.sql` | `platform.audit_events` with the twelve columns; `platform.audit_events_append_only()`; triggers rejecting `UPDATE`/`DELETE` (row) and `TRUNCATE` (statement); table comment |
| `platform/audit/package.json`, `tsconfig.json`, `tsconfig.build.json`, `eslint.config.js`, `vitest.config.ts`, `vitest.integration.config.ts`, `README.md` | `@fixora/platform-audit`: Node.js preset; scripts `build`, `typecheck`, `lint`, `test`, `test:integration`; runtime deps `@fixora/platform-database`, `@fixora/platform-observability`, `@fixora/shared-types` |
| `platform/audit/src/record.ts`, `src/index.ts` | `recordAuditEvent`, `AuditEventInput`, `AuditActor`, `AuditResource`, `RecordedAuditEvent`, `INSERT_AUDIT_EVENT_SQL`, five bounds |
| `platform/audit/src/record.test.ts`, `src/index.test.ts` | 12 unit tests against a recording fake transaction |
| `platform/audit/src/audit.integration.test.ts`, `src/test-support/audit-test-admin.ts` | 7 real-PostgreSQL tests and their guarded administration |

### 2.2 Files modified

| Path | Change |
| --- | --- |
| `platform/database/src/migrations/baseline.test.ts` | the migration list now `[0001, 0002]`; test renamed "is the first migration" (D-8) |
| `platform/database/src/cli.test.ts` | expects `2 migrations (0001..0002)` (D-8) |
| `platform/database/README.md` | "The second migration" subsection, the hand-off list and the testing paragraph |
| `scripts/validate-workspace.packages.test.mjs` | one line, `'platform/audit'`, before `'platform/auth'` (D-9) |
| `pnpm-lock.yaml` | the `platform/audit` importer only (+43 lines, no new external package) |
| `platform/README.md` | the `audit/` row and an "Audit through `@fixora/platform-audit`" contract bullet |
| `README.md` | the `platform/` layout row adds FIX-SEC-003 |

Untouched: every other package's source, `platform/database/src` outside the two tests, the
architecture suite, `turbo.json`, `pnpm-workspace.yaml`, root `package.json`, every environment
template, the requirement record (READY), the progress report and tooling.

### 2.3 Design as built

As section 1.13. `recordAuditEvent(tx, input)` validates the transaction handle and the input,
reads `correlation_id` and `request_id` from `getContext()` and refuses without a context, and
sends one fixed parameterised `INSERT ... RETURNING audit_id`; it returns a frozen `{ auditId }`.
It never opens, commits or rolls back a transaction (AM-3). Summaries go through `jsonParam`, which
refuses dates, bigints, cycles and a `SecretValue`, and are bounded to 16 KiB.

### 2.4 Deviations from the Phase 1 plan

| #   | Deviation | Reason |
| --- | --- | --- |
| D-A | The integration suite does not depend on `pg` (D-11 proposed it as a dev dependency); its guarded administration runs through the public `createDatabase` / `transaction` API of `@fixora/platform-database`, whose driver handles a multi-statement migration file | the workspace catalog records `pg` as "used only by `@fixora/platform-database`" and `platform/README.md` says the driver "is imported nowhere else"; the approved intent of D-11 is kept without breaking that rule |
| D-B | The suite applies migration `0002` by executing the file in one transaction after `provisionSchemas()`, rather than through the migration runner, which the database package does not export | `pnpm db:migrate` against the container in Phase 3 proves the runner path with `0001` and `0002` |
| D-C | `@fixora/platform-errors` is a dev dependency only (the suite asserts error codes); no error code is defined | D-10 |

### 2.5 Commands executed and results

| Command | Result |
| --- | --- |
| `pnpm install` | lockfile gains the `platform/audit` importer only |
| `pnpm lint` | passed: validator 34 rules / 39 packages / 0 findings; `secrets:scan` OK (724 indexed files); 46 tasks |
| untracked/modified secret check | `scanContent` over the 22 untracked or modified files: 0 findings |
| `pnpm format:check` | passed |
| `pnpm exec turbo run typecheck --force` | passed, 44 tasks |
| `pnpm workspace:test` | passed, 255 of 255 |
| `pnpm exec turbo run test --force --continue` | 737 package tests, 736 passing: `@fixora/platform-audit` 12 of 12, `@fixora/platform-database` 341 of 341 including the two updated tests; the one failure is the pre-existing Windows-only `resolve.test.ts` |
| `pnpm test:architecture` | passed, 13 of 13 |
| `pnpm exec turbo run build --force` | passed, 37 tasks |
| `pnpm bundles:check` | passed: 5 web clients, 45 files |
| `pnpm db:validate` | passed: `2 migrations (0001..0002)` |
| scratch `GRANT` migration (`validateMigrationSet` on a scratch copy, deleted) | refused: `MIGRATION_STATEMENT_UNCLASSIFIED` |
| `pnpm --filter @fixora/platform-audit test:integration` without `DATABASE_URL` | fails closed: 1 file, 7 tests skipped, explicit message |
| `git diff --check` | clean |
| `node scripts/progress-metrics.mjs` / `--check` | DONE 14, next FIX-SEC-003; exactly the two inherited `PROGRESS_REPORT_STALE` findings |

### 2.6 Lifecycle and git state

Requirement record READY; 0 of 11 boxes ticked. Branch `req/FIX-SEC-003` at `19d8f48`, no commit.
Modified: seven tracked files. Untracked: `platform/audit/` (13 files), the migration and this
record. Nothing staged, committed or pushed; no pull request. Stopped before Phase 3.

### 2.7 Phase 3 verification (2026-10-03)

Phase 2 was approved with deviation D-A. Integration evidence used the approved throwaway
environment (AM-2).

**Environment, setup and teardown.** Docker Desktop was started (engine 29.8.0); starting it also
auto-started two unrelated containers of other projects through their restart policies
(`gameforge-postgres` on `127.0.0.1:5432`, `gameforge-redis`), which were not touched. A container
`fixora-sec003-phase3` ran `postgres:16` (PostgreSQL 16.15) bound to `127.0.0.1:55433` only, with
a dedicated database and user and a random password generated into the session scratch directory,
outside the repository; the connection URL was passed through the environment and never printed,
and the `db:migrate` output contained neither the password nor a connection string. The local
PostgreSQL 18 service was neither used nor touched. Between steps the throwaway database was
recreated inside the container. At the end the container was removed with its anonymous volume
(`docker rm -f -v`), the credential file was deleted, no `fixora-sec003` container remains, port
55433 has no listener, and every remaining dangling volume predates this session. No repository
configuration, environment file or credential was written or committed.

| Step | Result |
| --- | --- |
| `pnpm db:migrate -- --plan` on an empty database | `pending 0001,0002`; nothing changed |
| `pnpm db:migrate` | applied `0001` and `0002`, each in its own transaction with its ledger row; result ok |
| `pnpm db:migrate` again | no-op |
| `pnpm db:migrate -- --plan` again | up-to-date |
| inspection | ledger rows 1 and 2; the fourteen schemas; `platform.audit_events` with exactly the twelve columns (`uuid`, `text`, `jsonb`, `timestamptz`; NOT NULL on `audit_id`, `actor_type`, `actor_id`, `action`, `correlation_id`, `occurred_at`); both triggers |
| direct `UPDATE`, `DELETE`, `TRUNCATE` as the table owner | each rejected by `platform.audit_events_append_only()`; the row unchanged |
| audit suite against the runner-migrated, unmarked database | refused to run (schemas without the test marker) and its cleanup refused to drop anything; data unchanged |
| audit suite on a fresh database | 7 of 7 passed (AC-01; forced audit failure rolls back; invalid input rolls back; no context rolls back; denied action changes and records nothing; update, delete and truncate rejected; concurrent correlation); afterwards only `public` remains, 0 relations |
| deliberate failure: `0002` without its triggers (temporary edit, restored byte-identical by SHA-256) | exactly the append-only test failed (1 failed, 6 passed); cleanup still complete |
| `@fixora/platform-database` integration suites, sequentially, after the audit suite | 41 of 41 passed (9 + 15 + 17); only `public` remains |
| audit suite again, after the database suites | 7 of 7 passed; 0 relations remain |

**Repository checks.**

| Command | Result |
| --- | --- |
| `pnpm install --frozen-lockfile` | passed |
| `pnpm lint` | passed: validator 34 rules / 39 packages / 0 findings; `secrets:scan` OK (724 indexed files); 46 tasks |
| untracked/modified secret check | `scanContent` over the 22 untracked or modified files: 0 findings |
| `pnpm format:check` | passed |
| `pnpm exec turbo run typecheck --force` | passed, 44 tasks |
| `pnpm workspace:test` | passed, 255 of 255 |
| `pnpm exec turbo run test --force --continue` | 737 package tests: `@fixora/platform-audit` 12 of 12, `@fixora/platform-database` 341 of 341, the rest as before; two failures unrelated to this change: the pre-existing Windows-only `tests/architecture` `resolve.test.ts`, and one `@fixora/eslint-config` test that exceeded its 5-second timeout while Docker was running and passes 5 of 5 on two isolated reruns (the package is unchanged) |
| `pnpm test:architecture` | passed, 13 of 13 |
| `pnpm exec turbo run build --force` | passed, 37 tasks |
| `pnpm bundles:check` | passed: 5 web clients, 45 files |
| `pnpm db:validate` | passed: `2 migrations (0001..0002)` |
| `pnpm test:integration` (root, no `DATABASE_URL` in the shell) | fails closed by design for both suites; the evidence is the container run above |
| `pnpm test:contract`, `pnpm test:e2e` | no package defines either task |
| `pnpm contracts:validate`, `pnpm events:validate` | do not exist yet (`Command not found`; FIX-API-002, FIX-EVT-001) |
| `git diff --check` | clean |
| `node scripts/progress-metrics.mjs` / `--check` | DONE 14, next FIX-SEC-003; exactly the two inherited `PROGRESS_REPORT_STALE` findings |

Acceptance-criteria evidence: AC-01 the container run of the audit suite; AC-02 the architecture
suite and the gate of section 1.22; AC-03 the forced failure, invalid input, missing context and
append-only tests, the trigger-removal probe, the scratch `GRANT` refusal and the suite's marker
guard; AC-04 the checks above with the unrelated failures stated; AC-05 the READMEs and the
migration, no configuration, contract, manifest or secret affected; AC-06 this record. Final scope
unchanged from section 2.6: seven tracked files modified (82 insertions, 16 deletions),
`platform/audit/` (13 files), the migration and this record. Requirement READY, 0 of 11 boxes.
Nothing staged, committed or pushed; no pull request.

### 2.8 Phase 4 approval and lifecycle finalization (2026-10-03)

- Phase 4 human review approved the implementation on 2026-10-03: AC-01 to AC-06 and the
  Definition of Done satisfied, including the real-PostgreSQL evidence of section 2.7; the
  pre-existing Windows-only `resolve.test.ts` failure, the `@fixora/eslint-config` timeout under
  load and the inherited progress-check findings preserved as documented.
- Workstation restored before finalization, as the review required: Docker Desktop was quit, which
  stopped the two unrelated containers its start had auto-started; the engine is unreachable as it
  was before Phase 3; no `fixora-sec003-phase3` container exists and nothing listens on port 55433;
  the local PostgreSQL 18 service is running as before; the repository inventory is unchanged.
- Lifecycle finalization changed exactly two files: `docs/requirements/wave-0/FIX-SEC-003.md`
  (status DONE, without trailing whitespace; 6 of 6 acceptance-criteria and 5 of 5
  Definition-of-Done boxes ticked) and this record. No implementation, test, migration, package
  API, dependency, tooling or other documentation file changed.
- Findings S-1 to S-13 stand as recorded; none was reassigned or resolved. A-14 (the background-job
  actor) and Z-3 (the internal actor identifier) remain open; S-11 (the shared integration database)
  and S-12 (no `GRANT`/`REVOKE` in the migration scanner) stay recorded.
- Commit: `FIX-SEC-003 implement audit event foundation`, ID-first per Operating Manual section 15.
  The progress report and progress tooling are untouched; the report is reconciled after merge
  (Operating Manual section 24).
