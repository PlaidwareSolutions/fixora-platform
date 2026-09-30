# FIX-DATA-001 - Implementation Record

**Requirement:** FIX-DATA-001 - Provision PostgreSQL and logical schemas
**Wave / Sequence:** 0 - Platform Foundation / 09 of 41
**Branch:** `req/FIX-DATA-001` (created from `main` commit `5ceb665`)
**Plan approved:** 2026-09-29, with the decisions S-1 to S-13 as amended and the additional implementation decisions of section 1.3
**Status:** VERIFIED AND APPROVED; requirement record DONE, commit and merge pending. Implemented
on the branch on 2026-09-29 with the requirement status IN_PROGRESS; verified (Phase 3) on
2026-09-29 with the status IN_PROGRESS. The Phase 4 completion report was reviewed and approved by
the human reviewer on 2026-09-29, including the six documented deviations of section 2.8. Per S-13
the requirement record was then transitioned to DONE, with its eleven acceptance-criteria and
Definition-of-Done boxes ticked after verifying each against the evidence of section 2, after that
approval and before the ID-first implementation commit
`FIX-DATA-001 provision PostgreSQL and logical schemas`. At the moment this record was finalised
the implementation commit SHA was still pending, as were the pull request, the merge to `main`
and the post-merge progress reconciliation of Operating Manual section 24. The co-founder
progress report is untouched on this branch and counts this requirement only after merge.

This record exists because the Repository & Workspace Specification section 11 places implementation
plans at `docs/implementation/<requirement-id>-plan.md`. It does not override architecture
authority. The Master Requirements Catalog is not modified.

## 1. Approved Plan

### 1.1 Understanding

Create the approved PostgreSQL logical schemas as a reusable foundation: the connection to the
system of record named by `DATABASE_URL`, the registry of the fourteen approved schemas and their
owners, an idempotent and transactional provisioning of exactly those schemas, and a verification
that names any missing one. Nothing more: no table, migration framework, transaction API,
repository, endpoint, bootstrap or deployment change. Those belong to FIX-DATA-002, FIX-DATA-003,
FIX-OBS-001, FIX-API-001 and FIX-DEP-001.

### 1.2 Sources read

`CLAUDE.md`; Architecture Constitution (sections 3, 7, 14, 20, 22, 23, 29, 30, 31, 32, 33); Day-4
Target Architecture (sections 9, 10, 34, 37, 44, 45, 48, 55, 57, 58); Initial Deployment
Specification (sections 8 to 14, 24, 25, 29 to 37, 45 to 51, 55 to 57, 64, 67 to 70, 72 to 74 and
the 2026-09-27 amendment); Data Architecture Specification (whole); Repository & Workspace
Specification (whole); Claude Build System Reference (whole); Claude Engineering Operating Manual
(whole); Railway + Cloudflare Deployment Manifest (whole, md and yaml); API & Contract
Specification and Canonical Event Architecture (database-relevant sections); the thirteen domain
specifications (owning schema and entity tables); the Wave 0 execution sequence and manifest; the
catalog entry; the requirement and its prompt (identical to the consolidated references); the
requirements that depend on this one (FIX-DATA-002, FIX-OBS-001, FIX-DEP-001) and the adjacent
ones (FIX-DATA-003, FIX-DATA-006, FIX-SEC-001, FIX-SEC-003, FIX-EVT-002, FIX-EVT-004, FIX-API-003,
FIX-PLAT-006, FIX-DEP-006); the FIX-REPO-001 to FIX-REPO-005 and FIX-PLAT-001 to FIX-PLAT-003
implementation records; the merged sources of `@fixora/platform-config`,
`@fixora/platform-errors` and `@fixora/platform-observability`; the workspace validator and its
snapshot; the architecture suite (constants, rules, fixtures); the co-founder progress report.
No ADR exists. The Master Business Plan section 12.1 was read for finding D2 only.

### 1.3 Approved decisions and guardrails (review of 2026-09-29, as amended)

| #    | Decision                                                                                                                                                                                                                                                                                                                                 |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S-1  | `@fixora/platform-database` at `platform/database`, node preset, single public entry point; runtime dependencies on platform-config, platform-errors and platform-observability only where actually used                                                                                                                                  |
| S-2  | `pg` and `@types/pg` as the replaceable PostgreSQL **driver** behind `platform/database`, never described as the complete long-term query layer; no Prisma, Drizzle, Kysely, Knex, TypeORM, Sequelize, postgres.js, migration framework, ORM or query builder; versions resolved at install and recorded                                    |
| S-3  | The Master Business Plan's Prisma/NestJS/`packages/database` table is non-binding relative to the later authoritative sources; D2 recorded as a source discrepancy; the plan is not modified                                                                                                                                              |
| S-4  | No ADR: PostgreSQL is the approved technology and the driver is replaceable; the selection and reasoning are recorded here and in the package README                                                                                                                                                                                       |
| S-5  | A `database` section with exactly `DATABASE_URL`: required, secret, no default, structurally valid `postgres:` or `postgresql:` URLs only, invalid values through the existing platform-config failure path, never echoed; no `DB_*`, `DATABASE_POOL_SIZE`, `DATABASE_TIMEOUT`, `DATABASE_SSL` or similar; platform-config source untouched, no generic URL kind |
| S-6  | Narrow public API: `databaseSection`, `APPROVED_SCHEMAS`, `isApprovedSchema`, `createDatabase`, `Database`, `CreateDatabaseOptions`, `SchemaVerification`, the DATA-001 error definitions; types only where public signatures need them; no `Queryable`, fake, raw pool or client, generic `query()`, transaction, repository, migration runner or CLI |
| S-7  | Exactly the fourteen authoritative schemas, idempotent, transactional, all-or-nothing, `CREATE SCHEMA IF NOT EXISTS` only; no table, index, column, extension, role, grant, trigger, function, generated column or RLS policy; hand-off recorded as: FIX-DATA-002 owns the source-controlled migration baseline and decides how the baseline is represented and executed once the migration system exists |
| S-8  | Exactly `DATABASE_UNAVAILABLE` (INTERNAL, 503, retryable), `DATABASE_PROVISIONING_FAILED` (INTERNAL, 500, not retryable), `DATABASE_SCHEMA_MISSING` (INTERNAL, 503, not retryable), owner FIX-DATA-001; the last is this package's verification and readiness condition only; driver errors stay on `cause`, never serialised or logged as raw text; D6/R2 preserved; platform-errors untouched |
| S-9  | No Fixora default or environment variable for pool size, connection, statement or transaction timeout, SSL mode, retry count or backoff; driver defaults are not turned into policy                                                                                                                                                       |
| S-10 | No timeout abstraction and no injected timeout on `ping()` or `provisionSchemas()`; the absence of an authoritative readiness or operational bound is an open operational finding for a later owning requirement                                                                                                                          |
| S-11 | Real PostgreSQL integration testing against the dedicated test database named by `DATABASE_URL` only: no maintenance database, no `CREATE DATABASE`, no `DROP DATABASE`; fails closed without the variable; an explicit deterministic test-only guard before any destructive cleanup, nothing inferred from the database name, no production variable for it; the eight-step flow of the approval; only the fourteen approved schemas are ever touched |
| S-12 | `DATABASE_URL=` with safe comments in the root, `apps/api`, `apps/worker` and `apps/ai-worker` templates; no client template                                                                                                                                                                                                              |
| S-13 | Lifecycle: IN_PROGRESS from Phase 2 through Phase 4; DONE and the supported boxes only after explicit Phase 4 approval, in the ID-first implementation commit; the co-founder progress report untouched on this branch                                                                                                                    |

Additional implementation decisions of the approval: the driver seam and fake are internal only;
no "connection opened" log because pool construction is lazy; logging covers actual operations
(ping, provisioning, verification, close); `duration_ms` only when measured around an operation
and never part of the public API; `DATABASE_URL` stays a `SecretValue` until the driver boundary,
revealed only to configure `pg`, never in logs, messages, `details`, snapshots or output; never
log credentials, the URL, user-info, SQL parameters, row data or raw driver text; no retry loop;
no bootstrap, endpoint, Railway, CI, architecture-rule, catalog, specification or progress-report
change; existing findings and D1 to D8 preserved; the worker and AI-worker bootstrap gap
preserved; `db:migrate` and `db:validate` remain FIX-DATA-002's.

### 1.4 Architecture gate

| Gate item               | Answer                                                                                                                                                                                                                                                     |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Files/packages          | one workspace package under `platform/database`; catalog pins for `pg` and `@types/pg`; four environment templates; READMEs; validator snapshot; one Turborepo task option; this record                                                                     |
| Owner/boundary          | `platform/database`; the fourteen schemas keep their Data Architecture section 3 owners; no domain, aggregate, business entity or ownership change                                                                                                            |
| Data/migrations         | fourteen empty schemas, created idempotently in one transaction; no table, column, index or migration file; FIX-DATA-002 owns the migration baseline                                                                                                        |
| HTTP/OpenAPI            | none; the three `DATABASE_*` codes are definitions for a bootstrap's catalog, `DATABASE_SCHEMA_MISSING` is a verification condition, not an API response policy                                                                                                |
| Events/jobs             | none                                                                                                                                                                                                                                                       |
| Auth/authz/policy       | none; no role, grant or privilege model; least-privilege credentials remain a deployment matter (FIX-DEP-001, FIX-SEC-001)                                                                                                                                  |
| Idempotency/concurrency | `CREATE SCHEMA IF NOT EXISTS` in one transaction: repeatable, all or nothing; no lock beyond PostgreSQL's own; concurrent provisioning is serialised by the database                                                                                          |
| Audit/observability     | structured log lines per operation with `operation`, `result`, `duration_ms`, schema names and `error_code`; failures through `describeError`; nothing sensitive by construction and by test                                                                 |
| Failure behaviour       | fail closed and explicit: unreachable is `DATABASE_UNAVAILABLE`, a failed baseline rolls back and is `DATABASE_PROVISIONING_FAILED`, an absent schema is `DATABASE_SCHEMA_MISSING`; use after `close()` is a `TypeError`; no retry, no ambiguity turned into success |
| Tests                   | 40 unit tests over an internal fake driver; 9 integration tests against a real PostgreSQL 16 under the marker guard; live probes of the built output (section 2.7)                                                                                            |
| Environment/deployment  | `DATABASE_URL` named in four templates; `turbo.json` passes it through to the `test:integration` task; no Railway, Cloudflare or CI change                                                                                                                    |
| ADR/open decisions      | no ADR (S-4); findings D1 to D8 preserved and D9 to D11 added (section 2.10)                                                                                                                                                                                 |

## 2. Completion Record (2026-09-29)

Verification ran on macOS with system Node v26.4.0 and pnpm 12.6.0; `pnpm run` scripts executed
with the pinned Node v24.21.0. The real database was a throwaway PostgreSQL 16.14 cluster created
with `initdb` in the session scratchpad, started on `127.0.0.1:54329`, holding one dedicated
database `fixora_data001_test`; it was stopped and discarded after verification.

### 2.1 Files created

| Path                                                                                                                                                                   | Purpose                                                                                                                                                       |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `platform/database/package.json`, `tsconfig.json`, `tsconfig.build.json`, `eslint.config.js`, `vitest.config.ts`, `vitest.integration.config.ts`, `README.md`          | package `@fixora/platform-database`: node preset, single entry point, scripts `build`, `typecheck`, `lint`, `test`, `test:integration`; the build excludes tests and `src/test-support/` |
| `src/config.ts`                                                                                                                                                        | `databaseSection` with the `DATABASE_URL` field: a `ConfigField` of platform-config with a PostgreSQL-URL parser, required, secret, no default                    |
| `src/schemas.ts`                                                                                                                                                       | `APPROVED_SCHEMAS` (fourteen entries with owner and package, Data Architecture section 3 verbatim), `SCHEMA_NAMES` (internal), `isApprovedSchema`, `SchemaName` |
| `src/errors.ts`                                                                                                                                                        | the three `DATABASE_*` definitions and `DATABASE_ERRORS`                                                                                                        |
| `src/driver.ts`, `src/pg-driver.ts`                                                                                                                                    | the internal driver seam and its `pg` adapter (the only file importing `pg`); lazy pool; idle-error listener                                                    |
| `src/provision.ts`, `src/verify.ts`, `src/timing.ts`                                                                                                                   | the baseline statements and their transactional application; the catalog query, `SchemaVerification` and the assertion; direct duration measurement            |
| `src/database.ts`                                                                                                                                                      | `createDatabase`, `Database`, `CreateDatabaseOptions`; the frozen handle with `ping`, `provisionSchemas`, `verifySchemas`, `assertSchemas`, `close`             |
| `src/index.ts`                                                                                                                                                         | the public entry point (section 2.3)                                                                                                                            |
| `src/test-support/fake-driver.ts`, `src/test-support/pg-test-admin.ts`                                                                                                 | the in-memory driver fake with transaction semantics; the test-only administration with the marker guard (section 2.6); neither is built or exported             |
| `src/config.test.ts`, `schemas.test.ts`, `errors.test.ts`, `provision.test.ts`, `database.test.ts`, `index.test.ts`                                                    | 40 unit tests                                                                                                                                                   |
| `src/database.integration.test.ts`                                                                                                                                     | 9 integration tests against a real PostgreSQL                                                                                                                   |
| `docs/implementation/FIX-DATA-001-plan.md`                                                                                                                             | this record                                                                                                                                                     |

### 2.2 Files modified

| Path                                                                       | Change                                                                                                                                                                              |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm-workspace.yaml`, `pnpm-lock.yaml`                                    | catalog pins `pg: 8.23.0` and `'@types/pg': 8.23.1` with a comment; lockfile gains the package importer and fifteen resolved packages (`pg` with its six dependencies and their own, `@types/pg` with `pg-protocol` and `pg-types` typings); no install script needed approval |
| `turbo.json`                                                               | `test:integration` gains `"passThroughEnv": ["DATABASE_URL"]`; Turborepo strict environment mode otherwise withholds the variable from the task (deviation, section 2.8)             |
| `.env.example`, `apps/api/.env.example`, `apps/worker/.env.example`, `apps/ai-worker/.env.example` | a `database` block naming `DATABASE_URL=` with comments; header lines name FIX-DATA-001; the "added by owning requirements" sentences no longer list the database                    |
| `platform/README.md`                                                       | the `database/` row reads implemented; a "PostgreSQL through `@fixora/platform-database`" bullet in the package contract                                                             |
| `README.md`                                                                | the `platform/` layout row names FIX-DATA-001; `pnpm test:integration` reads implemented with its first suite and the `DATABASE_URL` condition                                          |
| `apps/api/README.md`, `apps/worker/README.md`, `apps/ai-worker/README.md`  | the "not here" bullet names the database handle, who composes it, and the owners of migrations, transactions and readiness                                                          |
| `tests/README.md`                                                          | the `integration/` row notes the first package-level integration suite                                                                                                                |
| `scripts/validate-workspace.packages.test.mjs`                             | canonical package snapshot grows from 36 to 37 (`platform/database`); no rule changed                                                                                                |
| `docs/requirements/wave-0/FIX-DATA-001.md`                                 | status IN_PROGRESS; implementation record                                                                                                                                             |

Not modified: `platform/config`, `platform/errors` and `platform/observability` sources;
`scripts/validate-workspace.mjs`; `tests/architecture/**` (rules, allowlist, constants, fixtures);
`domains/**`; `packages/**`; `apps/*` sources and manifests; the five client templates and
READMEs; the Master Requirements Catalog; the Master Business Plan; every architecture and
governance document; `docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md`. No ADR file. No Railway,
Cloudflare or CI artefact.

### 2.3 Public API

Entry `@fixora/platform-database`, exactly (asserted by `index.test.ts`):

- values: `databaseSection`, `APPROVED_SCHEMAS`, `isApprovedSchema`, `createDatabase`,
  `DATABASE_UNAVAILABLE`, `DATABASE_PROVISIONING_FAILED`, `DATABASE_SCHEMA_MISSING`,
  `DATABASE_ERRORS`;
- types: `DatabaseConfig`, `ApprovedSchema`, `SchemaName`, `CreateDatabaseOptions`, `Database`,
  `SchemaVerification`.

`Database` is `{ ping(), provisionSchemas(), verifySchemas(), assertSchemas(), close() }`, frozen,
serialising to `{}`. `SchemaName` is exported because `SchemaVerification.present` and `.missing`
and `ApprovedSchema.name` are typed with it; `ApprovedSchema` because `APPROVED_SCHEMAS` is an
array of it. Not exported: the driver seam, the fake, the pool, any client, a generic query, a
transaction, a repository, a migration runner, a CLI, `SCHEMA_NAMES`, `createDatabaseWithDriver`,
the statements or the catalog SQL.

### 2.4 Driver, registry, configuration, provisioning, verification

- **Driver.** `pg` 8.23.0 (published 2026-08-08) and `@types/pg` 8.23.1, pinned exactly in the
  catalog. `pg` ships an ESM wrapper (`esm/index.mjs`) so the named import `{ Pool }` resolves
  under `moduleResolution: nodenext`. It is the replaceable driver behind the boundary; the reasons
  are in the package README (compatibility with the widest range of later tooling, pure JavaScript,
  no install script). No ORM, query builder or migration framework.
- **Registry.** `identity` (Customer & Identity, `customer-identity`), `home` (Home Intelligence,
  `home-intelligence`), `diagnosis` (Diagnosis & AI, `diagnosis-ai`), `supply` (Marketplace
  Supply, `marketplace-supply`), `fulfillment` (Marketplace Fulfillment, `marketplace-fulfillment`),
  `service` (Service Execution, `service-execution`), `commerce` (Commerce, `commerce`), `risk`
  (Trust & Risk, `trust-risk`), `engagement` (Engagement, `engagement`), `growth` (Growth & Demand
  Orchestration, `growth`), `operations` (Operations, `operations`), `intelligence` (Intelligence
  Platform, `intelligence`), `ecosystem` (Ecosystem Platform, `ecosystem`), `platform` (Shared
  platform infrastructure, `platform/*`). A unit test holds the thirteen domain entries against
  the thirteen manifests' `owns.schema`.
- **Configuration.** Section `database`, key `DATABASE_URL`, required, secret, no default; accepted
  when it starts with `postgres://` or `postgresql://` (either case) and parses as a WHATWG URL
  with that scheme; kept verbatim for the driver (so `sslmode` and other parameters pass through).
  Rejections are `CONFIG_INVALID` with reasons "is empty or whitespace only", "does not start with
  postgres:// or postgresql://", "is not a structurally valid URL" or "does not use the postgres:
  or postgresql: scheme", never the value. `postgresql:///db` (socket form) and `postgres://` with
  an empty authority are structurally valid and accepted; an unusable URL fails later, explicitly,
  as `DATABASE_UNAVAILABLE`.
- **Provisioning.** On one checked-out connection: `BEGIN`, fourteen
  `CREATE SCHEMA IF NOT EXISTS "<name>"` in registry order, `COMMIT`. Any failure inside issues
  `ROLLBACK` (a failing rollback discards the connection) and throws
  `DATABASE_PROVISIONING_FAILED`; a failed `connect()` throws `DATABASE_UNAVAILABLE`. Identifiers
  are validated against `^[a-z_][a-z0-9_]*$` and double-quoted.
- **Verification.** `SELECT schema_name FROM information_schema.schemata WHERE schema_name =
  ANY($1::text[])` with the fourteen names bound as a parameter; the result is a frozen
  `{ complete, present, missing }` in registry order. `assertSchemas()` throws
  `DATABASE_SCHEMA_MISSING` with `details.missing`. `ping()` is `SELECT 1`.
- **Lifecycle.** Lazy: nothing connects at `createDatabase`. `close()` ends the pool once, logs
  once, is idempotent; any later operation rejects with a `TypeError`. `createDatabase` refuses
  with a `TypeError` a configuration whose `DATABASE_URL` is not a `SecretValue` or a logger that
  is not one.

### 2.5 Logging and the secret boundary

The handle logs through `logger.child({ component: 'platform-database' })`: provisioning success
at `info` (`schema_count`, `schemas`), verification at `info` (`result` complete or incomplete,
`schemas_present`, `schemas_missing`), ping success at `debug`, close at `info`, every failure at
`error` through `describeError` (`error_code` and the public facts of the definition), an idle
connection error at `warn` as `DATABASE_UNAVAILABLE`. `duration_ms` is measured with
`performance.now()` directly around ping, provisioning and verification and is absent from the
assertion and close lines. No line is written for constructing the handle.

`DATABASE_URL` is a `SecretValue` until `createDatabase` reveals it once into the `Pool` options;
the package keeps no copy, the handle exposes no property, and the pool lives in a closure. Unit
and integration tests assert that no `AppError` message, JSON, `details` or log record contains
the URL, its user-info, the fake driver's credential-like text, `127.0.0.1:1` or `ECONNREFUSED`.
Test values name themselves as not real.

### 2.6 Integration-test safety mechanism

The suite runs only against the database named by `DATABASE_URL`, validated through the section's
own parser; it never creates or drops a database and never touches a schema outside the fourteen.
The destructive guard is a PostgreSQL schema comment: after the suite creates the schemas it stamps
each with the constant marker `FIX-DATA-001 integration test schema: created by the
platform-database test suite; safe to drop`. `dropOwned()` drops a schema only when it is an
approved name **and** carries exactly that comment, and never with `CASCADE`, so a schema holding
any object cannot be dropped even if marked. Before anything else, `beforeAll` reads the state of
the fourteen names: any approved schema present without the marker stops the run with
`refusing to run against database "<name>": approved schema(s) ... exist without the FIX-DATA-001
test marker`. Nothing is inferred from the database name and no environment variable exists for
the purpose. The flow, as approved: guard; drop marked schemas from an earlier run; snapshot every
non-approved schema; provision; verify fourteen and stamp; rerun provisioning and prove the
comments survived (nothing recreated); drop one marked schema and prove `verifySchemas` and
`assertSchemas` name it; provision again and restamp it; prove the log carries no URL; prove an
unreachable server fails explicitly; drop all marked schemas and prove the set of non-approved
schemas is exactly the snapshot. Without `DATABASE_URL` the suite fails with `DATABASE_URL must
name the dedicated FIX-DATA-001 integration-test database ...; the integration suite fails closed
without it`.

The guard was exercised for real during Phase 2: the first integration run created the fourteen
schemas but could not stamp them (a PostgreSQL utility statement takes no bind parameter, since
fixed with an escaped literal), and the very next run refused to proceed, listing all fourteen
unmarked schemas and touching nothing. The scratch database was cleaned by hand.

### 2.7 Commands and results

| Command                                                                 | Result                                                                                                                                                                        |
| ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm install --frozen-lockfile`                                        | exit 0                                                                                                                                                                         |
| `pnpm lint`                                                             | exit 0: validator 34 rules, 37 workspace packages; 42 lint tasks                                                                                                              |
| `pnpm format:check`                                                     | exit 0                                                                                                                                                                         |
| `pnpm typecheck`                                                        | exit 0: 40 tasks                                                                                                                                                               |
| `pnpm test:architecture`                                                | exit 0: 9 suite tests, 0 violations, 37 packages; rules, allowlist and constants untouched                                                                                     |
| `pnpm test`                                                             | exit 0: 220 tooling tests; 295 package tests (8 tsconfig, 8 test-utils, 5 eslint-config, 7 shared-types, 59 architecture, 52 config, 47 errors, 69 observability, 40 database) |
| `pnpm build`                                                            | exit 0: 35 tasks                                                                                                                                                               |
| `pnpm workspace:test`                                                   | exit 0: 220                                                                                                                                                                    |
| `DATABASE_URL=... pnpm test:integration`                                | exit 0: 9 integration tests against PostgreSQL 16.14 (after the `passThroughEnv` fix; the first root run failed closed because strict environment mode withheld the variable) |
| `pnpm test:integration` without `DATABASE_URL`                          | exit 1, the fail-closed message above; 9 tests skipped, none passed                                                                                                          |
| `pnpm test:contract`, `pnpm test:e2e`                                   | exit 0 with 0 test tasks (an upstream build only): not yet applicable                                                                                                         |
| `pnpm db:validate`, `pnpm db:migrate`, `pnpm contracts:validate`, `pnpm events:validate` | not defined (`Command "..." not found`, exit 1): owned by FIX-DATA-002, FIX-API-002, FIX-EVT-001                                                                                |
| `git diff --check`                                                      | exit 0                                                                                                                                                                         |
| `node scripts/progress-metrics.mjs --check`                             | exit 1 with `PROGRESS_REPORT_STALE` (main `5ceb665` versus the report's `748f8b4`), `PROGRESS_STATUS_MISMATCH` (in progress: FIX-DATA-001) and `PROGRESS_NEXT_MISMATCH` (FIX-SEC-001): the expected branch-local condition; the report is not edited on this branch |

Supplementary evidence, run and removed:

- **Guard probe.** An unmarked `platform` schema holding a table was created by hand in the test
  database; `pnpm --filter @fixora/platform-database test:integration` exited 1 with
  `refusing to run against database "fixora_data001_test": approved schema(s) platform exist
  without the FIX-DATA-001 test marker`, 9 tests skipped; the schema and its table were intact
  afterwards and removed by hand.
- **Live probe of `dist/`** (a temporary script inside the package, deleted afterwards, verified
  with `git status`): the built section rejected `http://user:...@host/db` with `CONFIG_INVALID
  [database.DATABASE_URL]: does not start with postgres:// or postgresql://; ...` and loaded the
  good URL as a `SecretValue` printing `[REDACTED]`; the handle serialised to `{}`; against the
  real database `verifySchemas` reported fourteen missing, `assertSchemas` threw
  `DATABASE_SCHEMA_MISSING` with the fourteen names, two `provisionSchemas` calls succeeded,
  verification became complete, `close` twice was clean and a later `ping` rejected with
  `TypeError: the database has been closed`; the nine log lines carried the expected operations
  and no URL; an unreachable `127.0.0.1:1` rejected with `DATABASE_UNAVAILABLE` (retryable,
  cause kept, JSON `{"code":"DATABASE_UNAVAILABLE","message":"The database is not
  available.","retryable":true}`) and no log line contained the address or `ECONNREFUSED`. The
  fourteen schemas the probe created were removed by hand and the suite was run once more on the
  clean database: 9 passed, leaving only `information_schema`, `pg_catalog`, `pg_toast`, `public`.

### 2.8 Deviations from the amended plan

- **`turbo.json` changed.** The Phase 1 report expected no change. Turborepo 2 strict environment
  mode passes only declared variables to a task, so the root `pnpm test:integration` failed closed
  even with `DATABASE_URL` exported. The task now declares `"passThroughEnv": ["DATABASE_URL"]`
  (pass-through, not `env`, because the task is uncached and the value must not enter a hash).
  This is the first environment variable `turbo.json` names; the FIX-PLAT-001 follow-up on strict
  mode is thereby exercised for a test task, not a build task.
- **`assertSchemas()` on `Database`.** Not in the S-6 list; added as the only place the approved
  `DATABASE_SCHEMA_MISSING` is raised, so the definition is not dead and callers need not
  construct the package's error themselves. `verifySchemas()` stays non-throwing for a reachable
  database.
- **`SchemaName` and `ApprovedSchema` exported** because public signatures use them (S-6 allows
  exactly that). `SCHEMA_NAMES` was briefly exported and then withdrawn from the entry point.
- **Ping logs at `debug`** on success rather than `info`, since readiness probes repeat; failures
  are `error`.
- **`platform/README.md`** gained a package-contract bullet in addition to the table row, and
  `tests/README.md` was reworded, both foreseen as possible in Phase 1.
- **The integration test reads `process.env.DATABASE_URL` directly** (test code, not a runtime
  package), validating it with the section's own parser rather than composing the full runtime
  section, which would require the four identity variables for a test.
- **Status line trailing whitespace.** The requirement's status line lost the two trailing spaces
  the template carries, as FIX-REPO-005 and FIX-PLAT-001 did, so `git diff --check` stays clean.

### 2.9 Security, privacy and observability

No secret, token, credential or connection string exists in the change set; templates carry names
and comments only; test and probe values name themselves as not real. `DATABASE_URL` is a
`SecretValue` (RESTRICTED, Data Architecture section 9) revealed once at the driver boundary.
Nothing here reaches a client, browser bundle or API response: the package is server-only, the
`ARCH_CLIENT_DATABASE_IMPORT` rule is live and passes, and `DATABASE_SCHEMA_MISSING` is a
verification condition, not an API policy. Logs carry operation, result, duration, schema names
and error codes only. No role, grant or privilege is created; least-privilege database credentials
remain with FIX-DEP-001 and FIX-SEC-001. Failure semantics are explicit and closed; no retry.

### 2.10 Unresolved findings and follow-ups

Preserved, none resolved here: every Appendix C row of the progress report; the worker and
AI-worker bootstrap gap; `@fixora/validation`; R1, R2, R9; V1 to V11; the domain-cycle and
`SERVICE_REQUEST_CANCELLED` findings; the `platform -> packages` and `platform -> platform`
ambiguity (this package adds the first `platform -> third-party` runtime edge, which Workspace
Specification section 6 allows as `platform adapter -> vendor SDK`).

Recorded by Phase 1 and preserved:

- **D1, catalog metadata.** Owner `platform` and no dependency in the catalog versus `data` and
  FIX-PLAT-001 in the requirement. Catalog untouched.
- **D2, Master Business Plan section 12.1** names Prisma, NestJS and `/packages/database`; the
  Workspace Specification supersedes the layout and delegates the selection to Wave 0 (S-3).
- **D3, Workspace Specification section 3** assigns the "migration/query layer" selection to
  Wave 0 without naming a requirement; the driver half is decided here (S-2), the migration half
  belongs to FIX-DATA-002.
- **D4.** No source specifies SSL mode, connection or statement timeouts, pool size, time-zone
  handling, `timestamptz` versus `timestamp`, JSON versus JSONB, or per-schema database roles.
- **D5.** `platform.configuration_values` of Initial Deployment Specification section 10 has no
  owning Wave 0 requirement.
- **D6.** No error category covers infrastructure dependency failure; `INTERNAL` is used;
  extends R2.
- **D7.** Where package-level integration tests live is unspecified; this one sits beside its
  source and runs through the root command, while `tests/integration/` stays for cross-workspace
  suites.
- **D8.** No source names a test-database variable or states skip-versus-fail without a database;
  the suite reuses `DATABASE_URL` and fails closed (S-11).

New:

- **D9, Turborepo strict environment mode.** A task that reads an environment variable must
  declare it in `turbo.json`; `test:integration` now passes `DATABASE_URL` through. Later
  requirements whose tasks read variables must do the same.
- **D10, verification semantics.** `information_schema.schemata` lists the schemas the connecting
  role owns or has a privilege on, so "present" means "exists and is visible to this role". Adequate
  for the single-role Railway model; revisit if per-schema roles are ever introduced (D4).
- **D11, no readiness or operational bound** (S-10). The driver's connection acquisition is
  unbounded by default; no source defines a readiness timeout; this package imposes none. Owner:
  the requirement that defines readiness policy (FIX-OBS-001) or operational policy.

Follow-ups for owners:

- **FIX-DATA-002:** owns the source-controlled migration baseline, `pnpm db:migrate`,
  `pnpm db:validate`, ordering, locking and the `platform.schema_versions` ledger; decides how the
  fourteen-schema baseline is represented and executed once the migration system exists (it may
  call `provisionSchemas()` or supersede it; nothing here asserts a permanent pre-migration step);
  the internal driver seam is not a contract and may be reshaped.
- **FIX-DATA-003:** transactions, typed access, repositories, statement-level error normalisation
  and cross-domain table-access enforcement; no public query, pool or transaction surface exists
  to preserve.
- **FIX-OBS-001:** `ping()` and `assertSchemas()` are the readiness inputs; the timeout policy
  (D11) is its decision.
- **FIX-API-001 and the worker bootstrap owner:** compose `databaseSection`, create one handle
  with `createDatabase` from `config.database` and the root logger, close it on shutdown.
- **FIX-DEP-001:** inject `DATABASE_URL`; private networking and any `sslmode` parameter belong
  to the URL it provides. **FIX-DEP-006:** a PostgreSQL service and `DATABASE_URL` for
  `pnpm test:integration` in CI; the pass-through is already declared.
- **FIX-SEC-001:** secret conventions; **FIX-DATA-006:** backups and restore drills.
