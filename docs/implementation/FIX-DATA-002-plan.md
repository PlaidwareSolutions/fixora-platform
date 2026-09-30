# FIX-DATA-002 - Implementation Record

**Requirement:** FIX-DATA-002 - Migration framework and validation
**Wave / Sequence:** 0 - Platform Foundation / 10 of 41
**Branch:** `req/FIX-DATA-002` (created from `main` commit `2c7e4c7`)
**Plan approved:** 2026-09-29, with the decisions S-1 to S-20 as amended by the human reviewer and
the twelve additional implementation guardrails of the approval
**Status:** VERIFIED AND APPROVED; requirement record DONE; commit, push, pull request, merge and
reconciliation pending. Implemented on the branch on 2026-09-29 with the requirement status
IN_PROGRESS; verified (Phase 3) on 2026-09-29 with the status IN_PROGRESS. The Phase 4 completion
report was reviewed and approved by the human reviewer on 2026-09-30, including the nine
documented deviations of section 2.8, which are part of the approved implementation. Per S-19 the
requirement record was then transitioned to DONE, with its eleven acceptance-criteria and
Definition-of-Done boxes ticked after verifying each against the evidence of section 2, after
that approval and before the ID-first implementation commit `FIX-DATA-002 ...`. At the moment
this record was finalised the implementation commit SHA was still pending, as were the push, the
pull request, the merge to `main` and the post-merge progress reconciliation of Operating Manual
section 24. The lifecycle-only finalisation changed this record and the requirement record and
nothing else; the implementation, its behaviour and its public API are exactly as verified. The
co-founder progress report is untouched on this branch and counts this requirement only after
merge.

This record exists because the Repository & Workspace Specification section 11 places implementation
plans at `docs/implementation/<requirement-id>-plan.md`. It does not override architecture
authority. The Master Requirements Catalog is not modified.

## 1. Approved Plan

### 1.1 Understanding

Establish source-controlled PostgreSQL migrations and their validation as a reusable foundation
inside `@fixora/platform-database`: the migration file set and its policy, the runner behind
`pnpm db:migrate` (with `--plan` as the connected, non-mutating check), the static
`pnpm db:validate`, the `platform.schema_versions` ledger, one advisory lock, drift detection,
the four migration errors, structured logging, and the source-controlled baseline migration that
supersedes `provisionSchemas()` as the production path to the fourteen approved schemas. Nothing
more: no table beyond the ledger, no transaction or query API, no ORM, no CI, Railway or
release-step wiring, no application start-up change.

### 1.2 Sources read

`CLAUDE.md`; Architecture Constitution (sections 7, 20, 22, 23, 29, 30, 31, 32, 33); Day-4
Target Architecture (sections 9, 10 and the migration and extraction seams); Initial Deployment
Specification (sections 8 to 12, 24, 25, 29, 30, 33 to 37, 45 to 47, 50, 51, 55, 68 to 70, 72,
73); Data Architecture Specification (whole); Repository & Workspace Specification (whole);
Claude Build System Reference (whole); Claude Engineering Operating Manual (whole); Railway +
Cloudflare Deployment Manifest (whole, md and yaml); the source-of-truth YAMLs; API & Contract
Specification sections 6 and 7; the Wave 0 execution sequence and manifest; the catalog entry; the
requirement and its prompt; the requirements that depend on this one (FIX-DATA-003,
FIX-DATA-006) and the adjacent ones (FIX-DEP-006, FIX-DEP-007, FIX-OBS-001, FIX-SEC-001,
FIX-SEC-003, FIX-EVT-002, FIX-EVT-004, FIX-API-003, FIX-PLAT-006, FIX-PLAT-007, FIX-DEP-001,
FIX-DEP-002); the FIX-DATA-001, FIX-PLAT-001 to FIX-PLAT-003 and FIX-REPO-005 implementation
records; the merged sources of `@fixora/platform-database`, `@fixora/platform-config`,
`@fixora/platform-errors` and `@fixora/platform-observability`; the workspace validator, its
fixture and snapshot; the architecture suite (constants, allowlist, rules); the co-founder progress
report for current state only. No ADR exists. The Master Business Plan's Prisma table (D2) was
not reopened.

### 1.3 Approved decisions and guardrails (review of 2026-09-29, as amended)

| #    | Decision                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| S-1  | Extend `@fixora/platform-database`; no new workspace package                                                                                                                                                                                                                                                                                                                                                 |
| S-2  | Repository-owned plain-SQL migrations over the existing `pg` driver seam; no migration framework, ORM or query builder dependency                                                                                                                                                                                                                                                                             |
| S-3  | No ADR; the decision and reasoning recorded here and in the package README; the ADR trigger preserved for any later choice that couples migrations to a query or ORM architecture                                                                                                                                                                                                                             |
| S-4  | **Changed.** Pattern A: `0001_approved-schema-baseline.sql` is the production baseline and creates exactly the fourteen approved schemas with `IF NOT EXISTS`; production migration execution never depends on `provisionSchemas()`, which stays unchanged as an existing public FIX-DATA-001 capability, is not described as exclusively test-support and is not removed (removal deferred); a test proves the baseline and `APPROVED_SCHEMAS` stay aligned |
| S-5  | **Changed.** `platform/database/migrations/`, `NNNN_<slug>.sql`, four-digit contiguous sequence from `0001`, SQL only, up only, SHA-256 checksum, applied migrations immutable; no `-- schema:` metadata model and no one-schema-per-migration ownership model; the smallest metadata contract, which is none: the `-- owner: platform` line in `0001` is documentation                                          |
| S-6  | **Changed.** Ledger `platform.schema_versions` with exactly `version integer PRIMARY KEY`, `name text NOT NULL`, `checksum text NOT NULL`, `applied_at timestamptz NOT NULL DEFAULT now()`; no duration, service, environment, lock or success/dirty column; a successful row is inserted in the same transaction as its migration                                                                              |
| S-7  | One session-level advisory lock on the dedicated migration connection, `pg_try_advisory_lock(k1, k2)` with keys derived from SHA-256 of the documented namespace and pinned in tests; no magic number, wait loop, timeout or retry; released in `finally`; a session whose unlock cannot be confirmed is destroyed, never returned to the pool                                                                  |
| S-8  | **Changed.** One transaction per migration including its ledger insert; earlier commits stand; stop on first failure; the whole file is sent to PostgreSQL without splitting on semicolons; a conservative, tested forbidden-statement set; no claim that the scanner understands transaction compatibility exhaustively; rollback plus `DATABASE_MIGRATION_FAILED` is the safety boundary; comments and literals masked so keywords inside them are not false positives |
| S-9  | Applied files immutable; checksum mismatch, unknown applied and database-ahead fail closed as `DATABASE_MIGRATION_DRIFT`; M5 preserved                                                                                                                                                                                                                                                                         |
| S-10 | `db:validate` static and repository-only; `db:migrate --plan` the connected check; `db:migrate` applies; `db:validate` not overloaded with connectivity                                                                                                                                                                                                                                                       |
| S-11 | **Changed.** Existing runtime configuration plus `databaseSection` for connected runs; no new variable; the `.env.example` files untouched, usage documented in READMEs; Turborepo passes the existing required variables through                                                                                                                                                                              |
| S-12 | Exactly `DATABASE_MIGRATION_INVALID`, `DATABASE_MIGRATION_DRIFT`, `DATABASE_MIGRATION_LOCKED`, `DATABASE_MIGRATION_FAILED`; `DATABASE_UNAVAILABLE` and `CONFIG_INVALID` reused; `platform-errors` unchanged; D6/R2 preserved                                                                                                                                                                                  |
| S-13 | Existing structured observability; version, name, checksum, counts, result, duration and runtime identity as log fields; never SQL bodies, `DATABASE_URL`, user-info, parameters, row data or raw provider errors; no metrics, tracing or error-tracking work                                                                                                                                                  |
| S-14 | **Changed.** Fail closed on destructive SQL with no override header, flag, prompt or bypass; `DELETE` conservatively rejected and documented as a current limitation tied to M7, not a permanent prohibition of planned contract migrations                                                                                                                                                                    |
| S-15 | **Changed.** No general parser; static validation enforces file names, unique and contiguous versions, readable non-empty files, checksums, approved `CREATE SCHEMA` targets, no `public` target, known destructive and forbidden patterns, and conservative schema qualification of simple recognised forms; anything the scanner cannot classify for a fail-closed rule is a stable finding, never a pass; human review required; runtime cross-domain enforcement stays FIX-DATA-003's |
| S-16 | Root `db:migrate` and `db:validate` scripts, matching Turborepo tasks, the validator's required root-script set extended; no unrelated script                                                                                                                                                                                                                                                                  |
| S-17 | **Changed.** Unit and real-PostgreSQL coverage adjusted to the reduced ledger and validator contracts; the integration suite uses the dedicated `DATABASE_URL` database, never creates or drops a database, reuses the DATA-001 marker guard, touches no non-approved schema, refuses destructive cleanup of an unmarked approved schema, exercises fresh migration, no-op rerun, ordering, rollback on failure, locking and concurrency, drift, lock release and baseline verification, and fails explicitly without configuration; sequential file execution accepted |
| S-18 | Public API adds only the four definitions and `MIGRATION_ERRORS`; runner, ledger, lock, validator, discovery, driver seam, query, transaction, repository and CLI internals not exported; `Database` and `createDatabase` unchanged                                                                                                                                                                              |
| S-19 | IN_PROGRESS from Phase 2 through Phase 4; DONE only after explicit Phase 4 approval; the progress report untouched on the branch                                                                                                                                                                                                                                                                              |
| S-20 | **Changed.** D1 to D11, R1, R2, R9, V1 to V11 and inherited findings preserved; M1 to M13 recorded with the wording of section 2.10                                                                                                                                                                                                                                                                             |

Additional implementation guardrails of the approval, all honoured: no `pnpm-lock.yaml` change
(none was required) and no `pnpm-workspace.yaml` change; `platform/config`, `platform/errors`,
`platform/observability`, the architecture rules, allowlist and constants, the domain packages,
every specification, the Master Requirements Catalog, the Master Business Plan and the co-founder
progress report untouched; no table other than `platform.schema_versions`; `0001` holds only the
fourteen `CREATE SCHEMA IF NOT EXISTS` statements and the ledger bootstrap stays runner
infrastructure; no outbox, idempotency, audit, feature-flag, configuration-value, policy,
job-failure or business table; no role, grant, extension, row-level-security policy, index,
trigger, function or procedure; no timeout, SSL, pool-size, retry or backoff policy; no CI,
Railway, deployment or production wiring; the runner is not part of application start-up;
`provisionSchemas()` is not a prerequisite of `db:migrate`; migration SQL reviewable and
source-controlled.

### 1.4 Architecture gate

| Gate item               | Answer                                                                                                                                                                                                                                                                              |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Files/packages          | one existing package, `platform/database`: a `migrations/` directory with `0001`, a `src/migrations/` module set, `src/cli.ts`; root scripts, two Turborepo tasks, the validator's root-script contract; READMEs; this record                                                          |
| Owner/boundary          | `platform/database`; the fourteen schemas keep their Data Architecture section 3 owners; the ledger is platform infrastructure in the `platform` schema; no domain, aggregate or ownership change                                                                                     |
| Data/migrations         | one migration file (the baseline) and one runner-bootstrapped ledger table; no other table, column, index or object                                                                                                                                                                  |
| HTTP/OpenAPI            | none; the four `DATABASE_MIGRATION_*` definitions are for catalog composition, not API responses                                                                                                                                                                                     |
| Events/jobs             | none                                                                                                                                                                                                                                                                                |
| Auth/authz/policy       | none; the single `DATABASE_URL` role is used; a dedicated migration credential is unowned (M8)                                                                                                                                                                                       |
| Idempotency/concurrency | rerun is a no-op by ledger comparison; one session-level advisory try-lock serialises runners; `CREATE ... IF NOT EXISTS` bootstrap under the lock; per-migration transactions                                                                                                        |
| Audit/observability     | one structured line per applied migration and one summary line, every failure through `describeError`, one correlation context per run; nothing sensitive by construction and by test                                                                                                |
| Failure behaviour       | fail closed and explicit: invalid set, drift, held lock, failed migration, unreachable database, missing configuration; rollback per migration; no retry, wait or timeout                                                                                                            |
| Tests                   | 216 new unit tests over the extended fake driver and temporary directories; 15 real-PostgreSQL tests under the marker guard; CLI probes of the built output                                                                                                                          |
| Environment/deployment  | no new variable; `turbo.json` passes the five existing variables to `db:migrate`; no Railway, Cloudflare or CI change                                                                                                                                                                |
| ADR/open decisions      | no ADR (S-3); findings D1 to D11 preserved, M1 to M13 recorded (section 2.10)                                                                                                                                                                                                        |

## 2. Completion Record (2026-09-29)

Verification ran on macOS with system Node v26.4.0 and pnpm 12.6.0; `pnpm run` scripts executed
with the pinned Node v24.21.0. The real database was a throwaway PostgreSQL 16.14 cluster created
with `initdb` in the session scratchpad, started on `127.0.0.1:54329` (TCP only), holding one
dedicated database `fixora_data002_test`; it was stopped and deleted after verification, having
been checked to hold only `information_schema` and `public` again.

### 2.1 Files created

| Path                                                                                                                                                        | Purpose                                                                                                                                                                                             |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `platform/database/migrations/0001_approved-schema-baseline.sql`                                                                                            | the production baseline: a header comment and exactly the fourteen `CREATE SCHEMA IF NOT EXISTS` statements in registry order                                                                     |
| `platform/database/src/migrations/errors.ts`                                                                                                                | the four `DATABASE_MIGRATION_*` definitions and `MIGRATION_ERRORS`                                                                                                                                  |
| `platform/database/src/migrations/findings.ts`                                                                                                              | the seventeen `MIGRATION_*` finding codes, `MigrationFinding`, its JSON and text forms, `formatVersion`                                                                                              |
| `platform/database/src/migrations/files.ts`                                                                                                                 | `MIGRATION_FILE_NAME`, `defaultMigrationsDirectory`, `checksumOf`, `readMigrationDirectory`                                                                                                         |
| `platform/database/src/migrations/sql-scan.ts`                                                                                                              | the lexical scanner: `maskSql`, `splitStatements`, `statementsOf`, `nameParts`, `classifyStatement`, `scanMigrationSql`; the forbidden, destructive and recognised rule sets                       |
| `platform/database/src/migrations/validate.ts`                                                                                                              | `validateMigrationSet`: directory, version and SQL findings                                                                                                                                         |
| `platform/database/src/migrations/ledger.ts`                                                                                                                | the ledger DDL, existence probe, select and insert; `bootstrapLedger`, `readLedger`, `recordApplied`                                                                                                |
| `platform/database/src/migrations/lock.ts`                                                                                                                  | `MIGRATION_LOCK_NAMESPACE`, `advisoryLockKeys`, `LOCK_SQL`, `UNLOCK_SQL`                                                                                                                            |
| `platform/database/src/migrations/runner.ts`                                                                                                                | `runMigrations` (apply and plan), `driftFindings`                                                                                                                                                   |
| `platform/database/src/cli.ts`                                                                                                                              | `runCli` and the entry behind the package scripts: `validate`, `migrate [--plan]`; exit codes 0, 1, 2                                                                                                |
| `platform/database/src/migrations.integration.test.ts`                                                                                                      | 15 real-PostgreSQL tests                                                                                                                                                                            |
| `platform/database/src/cli.test.ts`, `src/migrations/{errors,lock,ledger,sql-scan,files,validate,baseline,runner}.test.ts`                                  | 216 unit tests                                                                                                                                                                                      |
| `docs/implementation/FIX-DATA-002-plan.md`                                                                                                                  | this record                                                                                                                                                                                         |

### 2.2 Files modified

| Path                                                                                     | Change                                                                                                                                                                                                                                             |
| ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `package.json`                                                                           | root scripts `db:migrate` and `db:validate` delegating to Turborepo                                                                                                                                                                                |
| `turbo.json`                                                                             | tasks `db:validate` (`dependsOn: ["build"]`, cached) and `db:migrate` (`dependsOn: ["build"]`, `cache: false`, `passThroughEnv` for `DATABASE_URL`, `APP_ENV`, `NODE_ENV`, `SERVICE_NAME`, `SERVICE_VERSION`)                                        |
| `scripts/validate-workspace.mjs`                                                         | `REQUIRED_ROOT_SCRIPTS` gains `db:migrate` and `db:validate`; comment updated; no rule added (34 rules unchanged)                                                                                                                                    |
| `platform/database/package.json`                                                         | scripts `db:migrate` and `db:validate`; `files` gains `migrations`; description names FIX-DATA-002                                                                                                                                                  |
| `platform/database/src/index.ts`                                                         | exports the four definitions and `MIGRATION_ERRORS`; header comment                                                                                                                                                                                 |
| `platform/database/src/index.test.ts`                                                    | the exact export list; more forbidden names                                                                                                                                                                                                         |
| `platform/database/src/pg-driver.ts`                                                     | a multi-statement simple query (a migration file) yields an array of results in `pg`; the seam now reports no rows for it instead of `undefined` (deviation, section 2.8)                                                                           |
| `platform/database/src/test-support/fake-driver.ts`                                      | understands the advisory lock, the ledger probe, bootstrap, select and insert, keeps ledger and applied-SQL state with transaction semantics, records any other statement as applied SQL instead of throwing; options `ledger`, `ledgerExists`, `lockHeld`, `unlockReportsFalse` |
| `platform/database/src/test-support/pg-test-admin.ts`                                    | guarded `ledgerRows`, `dropOwnedLedger`, `setLedgerChecksum`, `insertLedgerRow`, `deleteLedgerRow`, `sequenceIncrement`, `dropOwnedSequence`, `unmark`, `holdAdvisoryLock`, `releaseAdvisoryLock`, `advisoryLockHolders`; the marker guard extended to objects inside a marked schema |
| `platform/database/src/database.integration.test.ts`                                     | the FIX-DATA-001 suite drops a leftover ledger (guarded) before dropping marked schemas                                                                                                                                                              |
| `platform/database/vitest.integration.config.ts`                                         | `fileParallelism: false`: the two suites share one guarded database                                                                                                                                                                                  |
| `platform/database/README.md`                                                            | migrations, commands, file policy, ledger, lock, transactions, validation rules, drift, logging, errors, testing, boundaries; bootstrap example asserts instead of provisioning                                                                       |
| `platform/README.md`                                                                     | the `database/` row names FIX-DATA-002; the package-contract bullet states that structure arrives only through migrations                                                                                                                             |
| `README.md`                                                                              | the `platform/` row names FIX-DATA-002; `pnpm db:validate` and `pnpm db:migrate` rows read implemented                                                                                                                                                |
| `apps/api/README.md`, `apps/worker/README.md`, `apps/ai-worker/README.md`                | the database bullet: migrations exist, run before the process as a deployment step, never at start-up; the bootstrap asserts the baseline                                                                                                             |
| `tests/README.md`                                                                        | the `integration/` row names both suites, the shared guarded database and sequential execution                                                                                                                                                       |
| `docs/requirements/wave-0/FIX-DATA-002.md`                                               | status IN_PROGRESS; implementation record                                                                                                                                                                                                             |

Not modified: `pnpm-lock.yaml` (`pnpm install --frozen-lockfile` exit 0, working tree unchanged),
`pnpm-workspace.yaml`, every `.env.example`, `platform/config`, `platform/errors` and
`platform/observability` sources, `tests/architecture/**`, `domains/**`, `packages/**`, `apps/*`
sources, the Master Requirements Catalog, the Master Business Plan, every architecture and
governance document, `docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md`. No ADR file. No Railway,
Cloudflare or CI artefact. The canonical package snapshot stays at 37.

### 2.3 Public API

Entry `@fixora/platform-database`, exactly (asserted by `index.test.ts`): the FIX-DATA-001 values
`databaseSection`, `APPROVED_SCHEMAS`, `isApprovedSchema`, `createDatabase`,
`DATABASE_UNAVAILABLE`, `DATABASE_PROVISIONING_FAILED`, `DATABASE_SCHEMA_MISSING`,
`DATABASE_ERRORS` and types, plus the FIX-DATA-002 values `DATABASE_MIGRATION_INVALID`,
`DATABASE_MIGRATION_DRIFT`, `DATABASE_MIGRATION_LOCKED`, `DATABASE_MIGRATION_FAILED`,
`MIGRATION_ERRORS`. `Database` and `createDatabase` are unchanged. Not exported: the runner, the
ledger, the lock, the validator, discovery, the scanner, the driver seam, the fake, the test
administration, the CLI. The commands are package scripts `node dist/cli.js validate | migrate`.

### 2.4 Final migration architecture

- **Commands.** `pnpm db:validate` is static and needs nothing. `pnpm db:migrate` loads the
  runtime and `database` sections through `loadServerConfig`, builds the logger from the runtime
  identity over a standard-output JSON sink, reveals `DATABASE_URL` once to `createPgDriver`,
  runs inside one `createRequestContext` context, and exits 0 on success or no-op, 1 on failure,
  2 on usage. `pnpm db:migrate -- --plan` (pnpm and Turborepo forward the flag after `--`) is the
  connected check: it validates, connects, locks, reads the ledger, reports drift and pending
  versions, and applies nothing, never creating the ledger.
- **Run.** Static validation first (invalid set: `DATABASE_MIGRATION_INVALID`, no connection);
  one dedicated connection (`DATABASE_UNAVAILABLE` on failure); `pg_try_advisory_lock` with the
  derived keys (`DATABASE_MIGRATION_LOCKED` at once when held); ledger existence probe with
  `to_regclass`; on apply, bootstrap of `platform` and the ledger in one transaction when absent
  (`DATABASE_MIGRATION_FAILED` with `phase: ledger-bootstrap` on failure); ledger read
  (`DATABASE_UNAVAILABLE` on failure); drift comparison (`DATABASE_MIGRATION_DRIFT`, nothing
  applied); pending = file versions above the highest applied version, ascending; each migration as
  `BEGIN`, the whole file as one simple query, the ledger insert, `COMMIT`; on error `ROLLBACK` and
  `DATABASE_MIGRATION_FAILED` naming version and name, earlier commits standing; finally
  `pg_advisory_unlock`, and `release(true)` whenever the unlock cannot be confirmed or a rollback
  failed, so no pooled session returns holding the lock.
- **`0001`.** A header comment (`-- owner: platform` as documentation) followed by
  `CREATE SCHEMA IF NOT EXISTS "<name>"` for the fourteen approved schemas in registry order;
  checksum `36bc6e16...` (64 hex digits, recorded by the ledger at apply time). A unit test holds
  its statements equal to `provisioningStatements()` and to the registry, and asserts it is the
  package's only migration and passes validation.
- **Ledger.** `CREATE SCHEMA IF NOT EXISTS "platform"` then
  `CREATE TABLE IF NOT EXISTS "platform"."schema_versions" (version integer PRIMARY KEY, name text
  NOT NULL, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`; rows are
  successes only, inserted in the migration's transaction.
- **Lock.** Namespace `fixora.platform.schema_versions`; keys `[223420008, 1213066210]` = the
  first eight bytes of its SHA-256 digest (`0d511e68 484debe2 ...`) as two big-endian int32,
  pinned by `lock.test.ts` against an independent computation; session level; try-lock; unlock in
  `finally`.
- **File policy.** `platform/database/migrations/`; `NNNN_<slug>.sql` with exactly four digits
  and a lower-case letters-digits-hyphens slug; contiguous integers from `0001`; SQL only; up
  only; no metadata contract; SHA-256 of the LF-normalised content; applied files immutable;
  dot-files ignored, every other entry must be a migration.
- **Static validation.** The scanner masks `--` and nested `/* */` comments, `'...'` strings
  with `''`, `E'...'` strings with backslash escapes, and `$tag$...$tag$` bodies; keeps quoted
  identifiers; splits on `;` outside quoted identifiers; folds bare identifiers to lower case. Rule
  order per statement: forbidden, destructive, `ALTER TABLE` drop and `SET SCHEMA` checks,
  recognised forms with target qualification, otherwise unclassified. Findings: the twelve static
  codes and the four drift codes of section 2.6. Forbidden: transaction control (`BEGIN`, `START
  TRANSACTION`, `COMMIT`, `END`, `ROLLBACK`, `ABORT`, `SAVEPOINT`, `RELEASE`, `PREPARE
  TRANSACTION`), `VACUUM`, database and tablespace statements, `ALTER SYSTEM`, `REINDEX`,
  `CONCURRENTLY`, `COPY`, `SET`/`RESET` of `search_path`, `ROLE`, `SESSION AUTHORIZATION`, psql
  meta-command lines. Destructive: `DROP TABLE|SCHEMA|TYPE|DOMAIN|SEQUENCE`, `TRUNCATE`, `DELETE`,
  `ALTER TABLE ... DROP [COLUMN] <name>` (not `DROP CONSTRAINT|DEFAULT|NOT NULL|IDENTITY|
  EXPRESSION`). Recognised: the twenty-three forms listed in the README. Unclassified examples:
  `DO`, `SELECT`, `WITH`, `GRANT`, `REVOKE`, `CREATE EXTENSION|ROLE|DOMAIN|RULE|TEMP TABLE`,
  `DROP ROLE|OWNED|EXTENSION`, `ALTER SCHEMA|INDEX`, `CALL`, `LOCK`, `ANALYZE`, `CLUSTER`,
  `REFRESH MATERIALIZED VIEW`, `LISTEN`, `CREATE SCHEMA ... AUTHORIZATION`, `ALTER TABLE ... SET
  SCHEMA`.
- **Drift.** `MIGRATION_CHECKSUM_MISMATCH` (file edited after apply), `MIGRATION_DATABASE_AHEAD`
  (ledger version above the highest file), `MIGRATION_APPLIED_UNKNOWN` (ledger version within
  range with no file, reachable only for versions outside `0001..N` such as `0000` since a valid
  set is contiguous), `MIGRATION_LEDGER_GAP` (file below the highest applied version with no row).
- **Logging.** Component `platform-database`; operations `database.migrate.validate` (debug on
  success, error on failure with `finding_count`), `database.migrate.lock` (debug acquired and
  released, error `locked`, warn `discarded`), `database.migrate.plan` (info with `result`
  `pending` or `up-to-date`, `ledger_present`, `ledger_version`, `pending_count`,
  `pending_versions`, `duration_ms`), `database.migrate.apply` (info per migration with
  `migration_version`, `migration_name`, `checksum`, `duration_ms`; error with the same plus
  `applied_count`, `applied_versions`), `database.migrate.run` (info `ok` or `no-op` with
  `ledger_version`, `applied_count`, `pending_count`, `applied_versions`, `duration_ms`; error on
  connection, bootstrap, ledger or drift failure). Every line of a run carries the service
  identity and one `request_id` and `correlation_id`. Never logged, by construction and by test:
  the URL, its user-info, SQL bodies, parameters, row data, driver text; a finding quotes at most
  the leading three words of a statement.

### 2.5 Security, privacy and observability

No secret, token, credential or connection string exists in the change set; test and probe values
name themselves as not real. `DATABASE_URL` is a `SecretValue` revealed once at the driver
boundary by the CLI; a configuration failure prints the value-free `CONFIG_*` findings on standard
error before any logger or driver exists. Migration SQL is never logged; the runner binds only
the ledger row values; driver errors stay on `cause`. Destructive statements fail static
validation with no override; unsupported SQL that reaches PostgreSQL is rolled back per migration.
Nothing here reaches a client, browser bundle or API response; `ARCH_CLIENT_DATABASE_IMPORT` is
live and passes. The single `DATABASE_URL` role is used; no role, grant or privilege is created.
No retry, wait or timeout exists.

### 2.6 Real PostgreSQL test safety and coverage

The migration suite runs only against the database named by `DATABASE_URL`, validated through the
section's parser, and fails closed without it (`DATABASE_URL must name the dedicated
integration-test database (postgres://...); the integration suite fails closed without it`). Its
`beforeAll` refuses any approved schema present without the marker, drops a leftover ledger only
inside a marked `platform` schema, drops marked schemas, and snapshots every non-approved schema;
its migration set is a scratch copy of `0001` plus probe files written under `os.tmpdir()`; the
probes create and alter one sequence inside the marked `platform` schema and never a table. The
test administration touches the ledger, the sequence and the markers only when the enclosing
approved schema carries the marker; `DROP SCHEMA` is never `CASCADE`; no database is created or
dropped; the refusal paths are tested (an unmarked `ecosystem` cannot be dropped, an unmarked
`platform` refuses the ledger and sequence drops). The final test removes only the sequence, the
ledger and the marked schemas and proves the non-approved schemas are exactly the snapshot. The
two suites run one file at a time.

Coverage, 15 tests in order: fresh database (no ledger, fourteen missing); non-mutating plan
(pending `0001`, still no ledger); fresh apply (fourteen present, one ledger row with the file's
checksum); no-op rerun (row unchanged, timestamp included); `provisionSchemas()` afterwards
changes nothing; probe migrations `0002` and `0003` in order (increment 2, ledger 1..3); a broken
`0004` rolled back (increment still 2, no row 4, lock released); a held lock (`LOCKED` for apply
and plan, nothing changed, one holder during, none after); two concurrent runners (exactly one
applies `0004`, the other `LOCKED` or a no-op, increment 4, one row 4); an edited applied file
(`CHECKSUM_MISMATCH` for apply and plan, no apply); ledger ahead, corrupted checksum and ledger
gap (`DATABASE_AHEAD`, `CHECKSUM_MISMATCH`, `LEDGER_GAP`); an unreachable server
(`DATABASE_UNAVAILABLE`, no leak); no log record with the URL, user-info, SQL body or driver text;
refusal of unmarked cleanup; final cleanup leaving everything else untouched.

### 2.7 Commands and results

| Command                                                                     | Result                                                                                                                                                                                                         |
| --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm install --frozen-lockfile`                                            | exit 0; `pnpm-lock.yaml` unchanged                                                                                                                                                                             |
| `pnpm lint`                                                                 | exit 0: validator 34 rules, 37 workspace packages; 42 lint tasks                                                                                                                                              |
| `pnpm format:check`                                                         | exit 0                                                                                                                                                                                                         |
| `pnpm typecheck`                                                            | exit 0: 40 tasks                                                                                                                                                                                               |
| `pnpm test:architecture`                                                    | exit 0: 9 suite tests, 0 violations; rules, allowlist and constants untouched                                                                                                                                  |
| `pnpm test`                                                                 | exit 0: 220 tooling tests; 511 package tests (8 tsconfig, 5 eslint-config, 8 test-utils, 7 shared-types, 59 architecture, 52 config, 47 errors, 69 observability, 256 database of which 216 are new)          |
| `pnpm db:validate`                                                          | exit 0: `db:validate OK: 1 migration (0001..0001) in migrations`                                                                                                                                               |
| `pnpm build`                                                                | exit 0: 35 tasks                                                                                                                                                                                               |
| `pnpm workspace:test`                                                       | exit 0: 220                                                                                                                                                                                                    |
| `DATABASE_URL=... pnpm test:integration`                                    | exit 0: 2 files, 24 tests (9 FIX-DATA-001, 15 FIX-DATA-002) against PostgreSQL 16.14                                                                                                                           |
| `pnpm test:integration` without `DATABASE_URL`                              | exit 1, both suites fail closed with their message; 24 tests skipped, none passed                                                                                                                              |
| `pnpm test:contract`, `pnpm test:e2e`                                       | exit 0 with 0 test tasks (an upstream build only): not yet applicable                                                                                                                                          |
| `pnpm contracts:validate`, `pnpm events:validate`                           | not defined (`Command "..." not found`, exit 1): owned by FIX-API-002 and FIX-EVT-001                                                                                                                          |
| `git diff --check`                                                          | exit 0                                                                                                                                                                                                         |
| `node scripts/progress-metrics.mjs --check`                                 | exit 1 with `PROGRESS_REPORT_STALE` (main `2c7e4c7` versus the report's `2bfe2d6`, by design since the last reconciliation), `PROGRESS_STATUS_MISMATCH` (in progress: FIX-DATA-002) and `PROGRESS_NEXT_MISMATCH` (the branch-local IN_PROGRESS record moves the mechanical "next"): the expected branch-local condition; the report is not edited on this branch |

CLI probes of the built output against the scratch database, through the root commands with the
five variables exported: a fresh `pnpm db:migrate` applied `0001` (one ledger row, fourteen
schemas, exit 0); a second run logged `database migrations up to date` with `result: no-op` (exit
0); `pnpm db:migrate -- --plan` logged `database migration plan` with `result: up-to-date` (exit
0); `pnpm db:migrate` with the five variables unset printed `db:migrate: configuration invalid (5
findings)` naming the five keys and no value (exit 1); with a second `psql` session holding the
advisory lock (one holder in `pg_locks`) the run logged `database migration lock held by another
session` with `DATABASE_MIGRATION_LOCKED` and changed nothing (exit 1), and the holder count was 0
after the session ended; appending a comment to the applied `0001` made both `db:migrate` and
`db:migrate -- --plan` log `database migration drift detected; nothing applied` with
`DATABASE_MIGRATION_DRIFT` (exit 1), and after restoring the file byte-for-byte the run was a
no-op again; over a full run's output no line carried the URL's user, port, database name or a
SQL statement. The scratch database was then emptied by hand and the cluster deleted.

### 2.8 Deviations from the amended plan (all approved at the Phase 4 review of 2026-09-30)

- **`src/pg-driver.ts` changed.** Not in the Phase 1 file list. `pg` returns an array of results
  for a multi-statement simple query, so the seam's `rows` would have been `undefined` for a
  migration file; it now reports no rows for that case. Behaviour for single statements is
  unchanged; FIX-DATA-001 said the seam may be reshaped.
- **`--plan` never bootstraps the ledger.** Phase 1 placed the bootstrap right after the lock for
  both modes; the amendment's "non-mutating" made the plan skip it and treat an absent ledger as
  zero applied versions (proven by the integration test).
- **No metadata contract at all.** S-5 allowed an ownership marker if needed; none is needed for
  `0001`, so the `-- owner: platform` line is a plain comment the runner does not parse.
- **Closed allow-list of recognised forms.** S-15's "fail with a stable finding rather than
  certify" is implemented as `MIGRATION_STATEMENT_UNCLASSIFIED` for every statement outside the
  recognised, forbidden and destructive sets; `RESET` of the session settings is forbidden
  alongside `SET`; `CREATE TEMP TABLE`, `CREATE SCHEMA ... AUTHORIZATION` and `ALTER TABLE ... SET
  SCHEMA` are unclassified rather than certified.
- **The FIX-DATA-001 integration test gained one guarded call** (`dropOwnedLedger()` before
  dropping marked schemas), so an interrupted migration run cannot block the baseline suite.
- **The fake driver no longer throws on unknown statements**; it records them as applied SQL,
  which is what a migration file is to it. No FIX-DATA-001 unit test relied on the throw.
- **Probe migrations use a sequence, not a table**, keeping "no new table other than the ledger"
  literal even in tests.
- **`platform/database/package.json`** also gained `migrations` under `files` and a description
  naming both requirements.
- **Log levels.** Validation success, lock acquisition and lock release log at `debug`, below the
  default `info` level, so a normal run prints the apply lines and the summary only.

### 2.9 ADR

None became necessary. No new technology, service, ownership change, repository split, event
model, workflow engine, search technology, regional change, security change or contract-strategy
break was introduced; the migration set is plain SQL and the runner is repository-owned. The
trigger is recorded in the package README: a later choice that couples migrations to a query or
ORM architecture supersedes FIX-DATA-001 S-2 and this decision and needs an ADR.

### 2.10 Unresolved findings and follow-ups

Preserved, none resolved here: every Appendix C row of the progress report; D1 to D11 of
FIX-DATA-001; R1, R2, R9 of FIX-PLAT-003; V1 to V11 of FIX-PLAT-002; the worker and AI-worker
bootstrap gap; `@fixora/validation`; the domain-cycle and `SERVICE_REQUEST_CANCELLED` findings;
the `platform -> packages` and `platform -> platform` ambiguity.

Recorded by this requirement (wording per S-20):

- **M1, ledger and file contracts.** No source defines ledger columns, migration file format,
  naming, metadata or the lock mechanism. The approved shapes are the minimum ledger of S-6 (four
  columns), the file policy of S-5 with no metadata contract, and the derived advisory lock of
  S-7; they are recorded here and in the package README, not in a specification.
- **M2, domain migration layout.** Unresolved. Initial Deployment Specification section 9 and
  Data Architecture section 29 colocate repository code with the owning domain, while one ledger
  implies one sequence; every migration lives in `platform/database/migrations/` until the first
  domain-table requirement (FIX-ID-001) or FIX-DATA-003 decides.
- **M3, catalog metadata.** Owner `platform`, dependencies `-`, versus the requirement's owner
  `data` and dependency FIX-DATA-001 (extends D1). Catalog untouched.
- **M4, runtime identity of a non-deployable process.** An observability and runtime-identity
  question only: the migration CLI loads the runtime section so its log lines carry
  `service_name`, `service_version` and `environment`; it does not and must not drive persistent
  ledger columns (S-6).
- **M5, rollback interplay.** Deployment Manifest section 16 requires an application rollback to
  stay compatible, while a database ahead of the checkout fails closed as drift and would block a
  rollback deploy that re-runs the migration step. Owner FIX-DEP-008 with FIX-DEP-007.
- **M6, non-transactional DDL.** `CONCURRENTLY` and other statements that cannot run in a
  transaction block are forbidden; no source addresses non-transactional migrations. Owner: the
  requirement that first needs one.
- **M7, destructive and DML restrictions.** DATA-002 rejects `DROP TABLE|SCHEMA|TYPE|DOMAIN|
  SEQUENCE`, `TRUNCATE`, `DELETE` and column drops with no override. These are conservative
  current safeguards, not a permanent prohibition of future planned contract migrations under
  expand/migrate/contract; Constitution section 7.8's "explicit operational planning" artifact has
  no owner yet, and the requirement that owns it extends the rule set.
- **M8, migration credential.** The single `DATABASE_URL` role runs migrations; no dedicated
  migration credential or least-privilege split exists (extends D4). Owner FIX-DEP-001 and
  FIX-SEC-001.
- **M9, shared test database.** Vitest runs files in parallel by default; suites sharing one
  guarded database need sequential execution, now configured for this package (extends D7, D8).
- **M10, other platform tables.** Initial Deployment Specification section 10 lists
  `job_failures` and `configuration_values` under `platform` with no Wave 0 owner (extends D5).
- **M11, ledger timestamps.** `timestamptz` is used for the migration ledger only; it decides
  nothing for business tables, where D4 stays open.
- **M12, SQL formatting.** Open: no formatter or linter covers `.sql`; Prettier ignores the
  files.
- **M13, deployment ordering.** Open: Deployment Manifest section 14 orders "migration
  validation, migrations, services" while Initial Deployment Specification section 36 orders
  "deploy staging, migration check/apply, smoke"; FIX-DEP-007's to reconcile.

Follow-ups for owners:

- **FIX-DATA-003:** transactions, typed access, repositories, statement-level error normalisation
  and cross-domain table-write enforcement; the driver seam (now tolerant of multi-statement
  results) may be reshaped; no public query, pool or transaction surface exists to preserve.
- **FIX-EVT-002/003, FIX-API-003/EVT-004, FIX-SEC-003, FIX-PLAT-006, FIX-PLAT-007:** their
  `platform` tables as migrations `0002` onwards under this framework and its static rules; a form
  the scanner does not recognise is extended in the owning change.
- **FIX-ID-001 and the domain foundations:** domain tables and the domain migration layout (M2).
- **FIX-DEP-006:** `pnpm db:validate` on every pull request and a PostgreSQL service with
  `DATABASE_URL` for `pnpm test:integration`.
- **FIX-DEP-007:** `pnpm db:migrate -- --plan` then `pnpm db:migrate` as the pre-deploy step of
  the release, with the five variables on the service that runs it; M13.
- **FIX-DEP-008:** M5. **FIX-DEP-001/002, FIX-SEC-001:** credentials and M8.
- **FIX-OBS-001:** readiness may assert the ledger version; the timeout policy (D11).
- **FIX-OBS-002:** metrics for migration runs, if any.
- **FIX-DATA-006:** restore drills run `pnpm db:migrate` against the restored database.
- **The first requirement that finds no consumer of `provisionSchemas()`:** its removal (deferred
  by S-4).
