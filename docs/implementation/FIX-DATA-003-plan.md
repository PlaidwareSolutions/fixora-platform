# FIX-DATA-003 - Implementation Record

**Requirement:** FIX-DATA-003 - Repository transaction foundation
**Wave / Sequence:** 0 - Platform Foundation / 11 of 41
**Branch:** `req/FIX-DATA-003` (created from `main` commit `a559191`)
**Plan approved:** 2026-09-30, with the decisions S1 to S18 as amended by the human reviewer
(amendments A to P of the approval)
**Status:** VERIFIED AND APPROVED; requirement record DONE locally; commit, push, pull request,
merge and reconciliation pending. Implemented on the branch on 2026-09-30 with the requirement
status IN_PROGRESS; verified (Phase 3) on 2026-09-30 with the status IN_PROGRESS; the Phase 4
completion report was returned on 2026-09-30 with the status IN_PROGRESS. The human reviewer
approved that report on 2026-09-30, including the seven documented deviations of section 2.8,
which are part of the approved implementation. Per S18 the requirement record was then
transitioned to DONE, with its eleven acceptance-criteria and Definition-of-Done boxes ticked
after verifying each against the existing evidence of section 2, only after that approval and
before the ID-first implementation commit `FIX-DATA-003 implement repository transaction
foundation`. At the moment this record was finalised the implementation commit had not yet
occurred, and the push, the pull request, the merge to `main` and the post-merge progress
reconciliation of Operating Manual section 24 were pending. The lifecycle-only finalisation
changed this record and the requirement record and nothing else (section 2.11); the
implementation, its behaviour and its public API are exactly as verified. The co-founder progress
report is untouched on this branch and counts this requirement only after merge.

This record exists because the Repository & Workspace Specification section 11 places implementation
plans at `docs/implementation/<requirement-id>-plan.md`. It does not override architecture
authority. The Master Requirements Catalog is not modified.

## 1. Approved Plan

### 1.1 Understanding

Deliver the transaction foundation that every repository runs on, inside
`@fixora/platform-database`: one unit of work per `Database.transaction(fn)` on one pooled
connection, a callback-scoped `Transaction` with plain parameterised SQL, an explicit JSON
parameter, statement-level error normalisation into four owned definitions, one summary log line,
the convention that repositories are domain-private and receive the transaction, and one static
architecture guard against literal foreign-schema SQL in domain source. Nothing more: no
repository implementation, no table, no migration `0002`, no ORM or query builder, no bootstrap,
endpoint, CI, Railway or deployment change, no timeout, retry, SSL, pool, isolation or credential
policy, no ADR. The outbox, audit, idempotency and policy tables that AC-01 alludes to belong to
FIX-EVT-002, FIX-SEC-003, FIX-API-003 and FIX-PLAT-006; atomicity is proven here generically
across two approved schemas with test-only probe tables.

### 1.2 Sources read

`CLAUDE.md`; Architecture Constitution (whole; sections 3, 5, 6, 7, 10, 14, 20, 21, 22, 23, 29,
30, 31, 32, 33 drive decisions); Day-4 Target Architecture (sections 9, 10, 13.5, 14, 34 to 37,
44 to 48, 55 to 58); Initial Deployment Specification (sections 7 to 14, 33 to 37, 40, 45 to 47,
50, 51, 61, 68 to 70); Data Architecture Specification (whole); Repository & Workspace
Specification (whole); Claude Build System Reference (whole); Claude Engineering Operating Manual
(whole); API & Contract Specification sections 6 to 9; Canonical Event Catalog sections 7 to 9;
Deployment Manifest sections 7, 8, 16 and 20; the Service Execution specification sections 4, 12,
13 and 25 and the transaction statements of every domain specification; the Wave 0 execution
sequence and manifest; the catalog entries of FIX-DATA-003 and FIX-ID-001; the requirement and
its prompt; the requirements that depend on this one (FIX-SEC-003, FIX-PLAT-006, FIX-EVT-002,
FIX-EVT-004, FIX-API-003, FIX-API-004, FIX-API-005, FIX-EVT-003); the FIX-DATA-001, FIX-DATA-002,
FIX-REPO-004 and FIX-REPO-005 implementation records and the merged FIX-DATA-001 and FIX-DATA-002
requirement records; the merged sources and tests of `@fixora/platform-database`, the public
entry points of `@fixora/platform-config`, `@fixora/platform-errors` and
`@fixora/platform-observability`, the error taxonomy, definition, `AppError` and normalisation
sources, the observability context and logger sources; the architecture suite (constants, rules,
fixture, violation codes, suite test, README); the workspace validator's package rules; the
domain skeleton and manifest of Customer & Identity; `pg`'s parameter preparation and
`DatabaseError` fields; the co-founder progress report's Appendix C for current findings only. No
ADR exists. The Master Business Plan's Prisma table (D2) was not reopened.

### 1.3 Approved decisions and amendments (review of 2026-09-30)

| #   | Decision                                                                                                                                                                                                                                                                                                                                                                                       |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1  | Extend `@fixora/platform-database` in place; no new package; transaction foundation, statement error normalisation, repository convention and one architecture rule; no repository implementation, table, migration, bootstrap or endpoint                                                                                                                                                       |
| S2  | Plain parameterised SQL over the existing internal `pg` seam with a repository-owned transaction wrapper; no Kysely, Drizzle, Prisma, Knex, TypeORM or postgres.js; the query and transaction half of D3 decided here; no ADR                                                                                                                                                                  |
| S3  | **Amended (B).** `Database.transaction<T>(fn: (tx: Transaction) => Promise<T>): Promise<T>` as the only data-access entry; `Transaction.query<Row>(sql, params?)` returning `{ rows, rowCount }`; the handle unusable once its callback settles and never able to reach a returned pooled connection; no standalone `Database.query()`, pool, `pg` client, connection, driver, fake, generic repository, unit-of-work registry or module-level singleton; the `Row` generic documented as a caller-supplied compile-time assertion, not runtime validation; no row-decoder framework |
| S4  | **Amended (C).** Protocol: connect, `BEGIN`, the transaction-local qualification setting, the callback, `COMMIT` or `ROLLBACK`, release or discard; no nesting, savepoints, isolation option, read-only option, timeout or retry; a failed `tx.query` is remembered as a normalised failure, a callback that swallows it and returns is rolled back and that failure is thrown, a callback that throws is rolled back with its value preserved unchanged, and a connection whose state cannot be trusted is discarded |
| S5  | **Approved (D).** `SET LOCAL search_path = ''` immediately after `BEGIN`, to force explicit qualification, avoid accidental `public` access and stay transaction-local; tested for unqualified failure, qualified success and no leak through the pooled connection; no role, credential or RLS policy                                                                                            |
| S6  | **Amended (E).** `DATABASE_STATEMENT_FAILED`, `DATABASE_CONSTRAINT_VIOLATION`, `DATABASE_SERIALIZATION_FAILURE`, `DATABASE_COMMIT_UNKNOWN`, grouped as `TRANSACTION_ERRORS`; `DATABASE_UNAVAILABLE` reused; `INTERNAL` because D6 stays unresolved; serialization retryable with no retry loop; commit-unknown an ambiguous outcome that is never a known rollback, never retried automatically, and documented, tested and logged as requiring reconciliation; constraint violation `INTERNAL`/500 for owners to translate; SQLSTATE, constraint, schema and table NOT exposed through `AppError.details` |
| S7  | **Amended (E).** The seam retained and extended: `rowCount` and the command tag on the seam result; `DriverQueryError` retaining `kind`, `sqlstate`, `constraint`, `schema`, `table`, a fixed safe message with no provider text, and the original exception as `cause`; `pg` confined to `pg-driver.ts` and the test administration; never exposed or logged: raw driver message, SQL, parameters, rows, `DATABASE_URL`, PostgreSQL `detail` and `hint`, key values, cause or stack through client serialisation |
| S8  | **Amended (F).** Scalars, `bigint`, `Date`, binary as `Uint8Array`, `null` and arrays as the narrow public set; arbitrary objects and `SecretValue` rejected; no Node-only type on the public surface; ONE explicit typed JSON mechanism, `jsonParam(value)`, owned by the package: explicit intent, JSON-compatible values only, `SecretValue` and unsupported objects rejected, serialised safely before `pg`, no caller cast, small and framework-neutral; tests for a nested object, an array, the JSON null, an unsupported object, `SecretValue`, no secret leakage and a real `jsonb` round trip |
| S9  | **Approved (G).** Repository convention as documentation only: repositories inside the owning domain, organised by aggregate, receiving a `Transaction` per operation, holding no `Database`, using only their own schema, exposing no `Transaction` in public contracts; no base class, generic interface or concrete repository; platform packages later participate through their owned APIs |
| S10 | **Amended (H).** `ARCH_DOMAIN_FOREIGN_SCHEMA_REFERENCE`, described as a static guard against recognisable literal foreign-schema SQL references, not complete runtime enforcement; inspects string literals, no-substitution template literals and static template spans for SQL target forms; allows the domain's own schema, rejects another domain's, treats `platform` as foreign, skips module specifiers, avoids prose, fails closed when ownership cannot be determined; fixture tests and repository-wide verification; documented limits (dynamic SQL, indirect constructs, human review, deferred role enforcement); fixture manifests only where the harness genuinely needs them, minimal, explained; no rules for apps, platform or packages |
| S11 | **Amended (I).** One structured summary line per transaction through the existing observability API, with `operation`, `result`, `duration_ms`, `statement_count` and the safe normalised error code via `describeError` for any thrown value; no per-statement logging; logging never changes transaction behaviour; no SQL, parameters, rows, provider messages or secrets; metrics and slow-query instrumentation remain FIX-OBS-002                                                 |
| S12 | **Approved (J).** Test-only probe tables: dedicated test database only, closed name set, approved marked schemas only, created and dropped by the test administration, never `CREATE`/`DROP DATABASE`, never `CASCADE`, the marker guard not weakened, cleanup refused on an unmarked schema, cleaned after the suite; the production migration directory unchanged                                                                                                                      |
| S13 | Unit tests over the fake driver, the real-PostgreSQL suite, architecture fixtures and type-level assertions; existing safety rules unchanged                                                                                                                                                                                                                                                 |
| S14 | **Approved (K, L).** No migration `0002`, no production structure, no change under `platform/database/migrations/**`, `platform/database/src/migrations/**` or `src/cli.ts`; no new environment variable, `.env.example`, `turbo.json`, CI, Railway, deployment or bootstrap change; no new dependency; `pnpm-lock.yaml` and `pnpm-workspace.yaml` unchanged                                       |
| S15 | No ADR; the recorded trigger extended to a later domain query builder or ORM adoption                                                                                                                                                                                                                                                                                                      |
| S16 | Documentation: package README, `platform/README.md`, root README, `domains/README.md`, `tests/README.md`, `tests/architecture/README.md`, the three backend app READMEs, this record, the requirement record                                                                                                                                                                                |
| S17 | **Amended (M).** D1 to D11, M1 to M13, R1, R2, R9, V1 to V11 and inherited findings preserved; T1 to T11 recorded; D3 resolved only to the extent of the merged DATA-001 and DATA-002 decisions plus this query and transaction choice; M2 not claimed resolved; complete runtime cross-domain enforcement not claimed                                                                            |
| S18 | **Amended (N).** IN_PROGRESS from Phase 2 through the Phase 4 human-review checkpoint; every box unchecked; no DONE transition, commit, push or pull request before that review; the progress report untouched                                                                                                                                                                              |

### 1.4 Architecture gate

| Gate item               | Answer                                                                                                                                                                                                                                                                 |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Files/packages          | `platform/database` extended (a `src/transaction/` module set, the seam, the handle, the fake and the test administration); `tests/architecture` gains one rule; READMEs; this record                                                                                     |
| Owner/boundary          | `platform/database`; the fourteen schemas keep their Data Architecture section 3 owners; a transaction is a per-call handle, never ambient; repositories stay domain-private by convention and the static guard                                                           |
| Data/migrations         | none; no table, no `0002`; two probe tables exist only inside the marked test database and are dropped by the suite                                                                                                                                                      |
| HTTP/OpenAPI            | none; the four definitions are catalog definitions, not API responses                                                                                                                                                                                                 |
| Events/jobs             | none                                                                                                                                                                                                                                                                   |
| Auth/authz/policy       | none; the single `DATABASE_URL` role; no grant, role, RLS or isolation policy                                                                                                                                                                                           |
| Idempotency/concurrency | primitives only: `rowCount` for expected-version updates, plain `FOR UPDATE` and `ON CONFLICT`, deadlock and serialization failures mapped to one retryable code; no retry loop                                                                                           |
| Audit/observability     | one structured line per transaction; failures through `describeError`; correlation inherited from the ambient context; never SQL, parameters, rows, the URL or driver text                                                                                                |
| Failure behaviour       | fail closed and explicit: rollback on any thrown value; a failed statement is never committed; a `COMMIT` answered with `ROLLBACK` is a failure; a commit whose reply never arrived stays unknown and is never retried here                                                 |
| Tests                   | 85 new unit tests over the fake driver and `pg` translation, 17 real-PostgreSQL tests under the marker guard, 10 architecture fixture tests, type-level assertions, two live probes run and removed                                                                        |
| Environment/deployment  | none                                                                                                                                                                                                                                                                   |
| ADR/open decisions      | no ADR; T1 to T11 recorded; D3 partially closed; M2 untouched                                                                                                                                                                                                          |

## 2. Completion Record (2026-09-30)

Verification ran on macOS with system Node v26.4.0 and pnpm 12.6.0; `pnpm run` scripts executed
with the pinned Node v24.21.0. The real database was a throwaway PostgreSQL 16.14 cluster created
with `initdb` in the session scratchpad, started on `127.0.0.1:54329` (TCP only, no Unix socket),
holding one dedicated database `fixora_data003_test` that held only `information_schema`,
`pg_catalog`, `pg_toast` and `public` before and after every run; it was stopped and deleted after
verification.

### 2.1 Files created

| Path                                                                                                       | Purpose                                                                                                                                                  |
| ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `platform/database/src/transaction/errors.ts`                                                              | the four `DATABASE_*` transaction definitions and `TRANSACTION_ERRORS`                                                                                   |
| `platform/database/src/transaction/normalize.ts`                                                           | the closed SQLSTATE and failure-kind mapping; `normalizeStatementFailure`, `normalizeCommitFailure`                                                       |
| `platform/database/src/transaction/params.ts`                                                              | `QueryParam`, `JsonValue`, `JsonPrimitive`, `JsonParam`, `jsonParam`, `prepareParams`                                                                    |
| `platform/database/src/transaction/transaction.ts`                                                         | `Transaction`, `QueryResult`, `QueryRow`, `QUALIFICATION_SQL`, `runTransaction` (the protocol)                                                           |
| `platform/database/src/transaction/{errors,normalize,params,transaction}.test.ts`, `src/pg-driver.test.ts` | 85 unit tests                                                                                                                                            |
| `platform/database/src/transaction.integration.test.ts`                                                    | 17 real-PostgreSQL tests                                                                                                                                 |
| `tests/architecture/src/lib/rules/domain-foreign-schema-reference.ts`, `.test.ts`                          | the static guard and its 10 fixture tests                                                                                                                |
| `docs/implementation/FIX-DATA-003-plan.md`                                                                 | this record                                                                                                                                              |

### 2.2 Files modified

| Path                                                                                       | Change                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `platform/database/src/driver.ts`                                                          | the seam result gains an optional `rowCount` and `command`; `DriverQueryError`, `DriverFailureKind`, `isDriverQueryError`                                                                                                                              |
| `platform/database/src/pg-driver.ts`                                                       | every rejection of `client.query` translated into a `DriverQueryError` (`toDriverQueryError`, `isConnectionSqlstate`); `rowCount` and `command` reported; multi-statement results unchanged                                                              |
| `platform/database/src/database.ts`                                                        | `transaction()` on the handle; documentation                                                                                                                                                                                                           |
| `platform/database/src/index.ts`, `src/index.test.ts`                                      | the FIX-DATA-003 exports; the exact export list and the forbidden-name list (`Connection`, `Repository`, `UnitOfWork`, `runTransaction` added; `transaction` removed because the capability now exists)                                                 |
| `platform/database/src/database.test.ts`                                                   | the FIX-DATA-001 lifecycle test expects the `transaction` key on the frozen handle                                                                                                                                                                      |
| `platform/database/src/test-support/fake-driver.ts`                                        | `rowCount` and `command` on every result; `DriverQueryError`-aware failures; aborted-transaction (25P02, `COMMIT` answered with `ROLLBACK`) and dead-session emulation; the qualification setting recognised; `respond` and `commitReportsRollback` options |
| `platform/database/src/test-support/pg-test-admin.ts`                                      | the closed `PROBE_TABLES` set; guarded `createProbeTables`, `dropProbeTables`, `probeTableExists`, `probeRows`, `searchPath`                                                                                                                            |
| `platform/database/src/database.integration.test.ts`, `src/migrations.integration.test.ts` | one guarded `dropProbeTables()` call before the existing cleanup, so an interrupted transaction run cannot block the other suites                                                                                                                       |
| `platform/database/package.json`                                                           | description names FIX-DATA-003                                                                                                                                                                                                                         |
| `platform/database/README.md`                                                              | the transaction section (API, protocol, qualification, parameters and JSON, errors, logging, repositories, architecture rule), the error table, testing, boundaries and the ADR trigger wording                                                            |
| `tests/architecture/src/lib/violation.ts`, `src/lib/violation.test.ts`, `src/lib/rules/index.ts`, `README.md` | `ARCH_DOMAIN_FOREIGN_SCHEMA_REFERENCE` registered as the ninth code and the seventh import-level rule; the README's code table, boundaries and limits                                                                                              |
| `README.md`, `platform/README.md`, `domains/README.md`, `tests/README.md`, `apps/api/README.md`, `apps/worker/README.md`, `apps/ai-worker/README.md` | the platform row and architecture paragraph; the package-contract bullet; the data-access convention; the third integration suite; the database bullets of the three backend deployables                                                        |
| `docs/requirements/wave-0/FIX-DATA-003.md`                                                 | status IN_PROGRESS through Phases 2 to 4, DONE after the Phase 4 approval with every box ticked; implementation record                                                                                                                                  |

Not modified: `pnpm-lock.yaml` (`pnpm install --frozen-lockfile` exit 0, working tree unchanged),
`pnpm-workspace.yaml`, `turbo.json`, every `.env.example`, `scripts/**` (the validator, its
tests and the package snapshot stay at 34 rules and 37 packages), `platform/database/migrations/**`,
`platform/database/src/migrations/**`, `platform/database/src/cli.ts`, `platform/config`,
`platform/errors` and `platform/observability` sources, every `domains/*` package source and
manifest, every `apps/*` source, `packages/**`, `contracts/**`, the Master Requirements Catalog,
every architecture and governance document, `docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md`. No
ADR file. No Railway, Cloudflare or CI artefact.

### 2.3 Public API

Entry `@fixora/platform-database`, exactly (asserted by `index.test.ts`): the FIX-DATA-001 and
FIX-DATA-002 values and types unchanged, plus the FIX-DATA-003 values `jsonParam`,
`DATABASE_STATEMENT_FAILED`, `DATABASE_CONSTRAINT_VIOLATION`, `DATABASE_SERIALIZATION_FAILURE`,
`DATABASE_COMMIT_UNKNOWN`, `TRANSACTION_ERRORS`, and the types `Transaction`, `QueryResult`,
`QueryRow`, `QueryParam`, `JsonParam`, `JsonValue`, `JsonPrimitive`. `Database` gains
`transaction<T>(fn: (tx: Transaction) => Promise<T>): Promise<T>`. Not exported: the seam,
`DriverQueryError`, the fake, the test administration, `runTransaction`, `prepareParams`, the
normaliser, `QUALIFICATION_SQL`, any pool, client or connection, any repository or unit-of-work
registry.

```ts
interface Transaction {
  query<Row extends QueryRow = QueryRow>(sql: string, params?: readonly QueryParam[]): Promise<QueryResult<Row>>;
}
interface QueryResult<Row extends QueryRow = QueryRow> { readonly rows: readonly Row[]; readonly rowCount: number }
type QueryRow = Readonly<Record<string, unknown>>;
type QueryParam = string | number | bigint | boolean | null | Date | Uint8Array | JsonParam | readonly QueryParam[];
type JsonPrimitive = string | number | boolean | null;
type JsonValue = JsonPrimitive | readonly JsonValue[] | { readonly [key: string]: JsonValue };
function jsonParam(value: JsonValue): JsonParam; // JsonParam is a nominal type (a class exported as a type only)
```

The `Row` generic is a caller-supplied compile-time assertion over database output; it is not
runtime validation and does not prove PostgreSQL returned that shape. `rows` is a frozen array;
`rowCount` is the rows affected or returned, `0` when the driver reports none.

### 2.4 Final transaction architecture

- **Protocol.** `driver.connect()` (`DATABASE_UNAVAILABLE` on failure); `BEGIN`;
  `SET LOCAL search_path = ''` (a failure of either discards the connection, since `BEGIN` may
  have succeeded); the callback with a sealed-on-settle `Transaction`; after it settles, every
  statement still in flight is awaited; then: a rejected callback is rolled back and its value
  rethrown unchanged; a remembered statement failure is rolled back and thrown; otherwise `COMMIT`.
  A `ROLLBACK` that fails discards the connection and changes nothing else. A `COMMIT` that fails
  discards the connection: a connection-class failure is `DATABASE_COMMIT_UNKNOWN`, any other is
  mapped as a statement failure (the server rolled back). A `COMMIT` the server answers with the
  command tag `ROLLBACK` is `DATABASE_STATEMENT_FAILED`, the last defence of the never-commit
  invariant. The connection is released in `finally`, destroyed when `discard` is set. No nesting,
  savepoint, isolation option, read-only option, timeout or retry; PostgreSQL's default isolation is
  inherited and not restated as policy.
- **Handle.** `query` rejects with a `TypeError` that touches no connection when the handle is
  sealed, the SQL is blank, or a parameter is unsupported (such a rejection does not abort the
  transaction). The first failed statement is remembered. Each statement's promise is tracked so
  the drain can wait for it. The handle is frozen and exposes `query` only.
- **Explicit qualification.** With the empty search path, `SHOW search_path` inside a transaction
  reads `""`, an unqualified table name fails as `DATABASE_STATEMENT_FAILED` (SQLSTATE 42P01),
  a qualified name succeeds, and the same pooled session (same `pg_backend_pid()`) reports the
  server default afterwards, proven against the real server. `pg_catalog` stays implicitly
  searched. No role, grant or RLS policy.
- **Parameters.** `prepareParams` passes `string`, `number`, `bigint`, `boolean`, `null`, `Date`
  and `Uint8Array` unchanged (`pg` itself converts a typed array to a `Buffer`), converts arrays
  element by element, converts a `JsonParam` to its text, and throws a `TypeError` naming the
  position (`$2`, `$1[1]`) and the kind of value, never the value, for `undefined`, a function, a
  symbol, a `SecretValue`, a plain object or any other object. `jsonParam` checks JSON
  compatibility at every depth (finite numbers, strings, booleans, `null`, arrays, plain objects;
  no `undefined`, `bigint`, `Date`, class instance, `Map`, function, symbol, non-finite number or
  cycle; `SecretValue` refused with its own message), serialises once with `JSON.stringify`, and
  wraps the text in a class exported as a type only, so nothing else satisfies `JsonParam`. The
  JSON types are declared locally in the package (structurally the `JsonValue` of
  `@fixora/shared-types`, which is not a dependency of the package and could not be added without
  a lockfile change). The declaration names no Node-only type, which a unit test asserts on the
  source.
- **Errors and mapping.** By failure kind and SQLSTATE: `connection` kind (class 08, 57P01,
  57P02, 57P03, 53300, or a transport error without a SQLSTATE) is `DATABASE_UNAVAILABLE`
  (retryable); 40001 and 40P01 are `DATABASE_SERIALIZATION_FAILURE` (retryable, 503); class 23
  is `DATABASE_CONSTRAINT_VIOLATION` (500, not retryable); every other rejected statement,
  including a rejection that is not a seam error, is `DATABASE_STATEMENT_FAILED` (500, not
  retryable). During `COMMIT`, a `connection` kind is `DATABASE_COMMIT_UNKNOWN` (500, not
  retryable). No definition carries `details`; the `cause` is the `DriverQueryError`, which keeps
  `kind`, `sqlstate`, `constraint`, `schema`, `table` and the original exception for a server-side
  diagnostic path, and PostgreSQL's `detail` and `hint` are not retained at all. An `AppError`
  from this package serialises to its code, fixed message and retryability only.
- **Commit-unknown semantics.** `DATABASE_COMMIT_UNKNOWN` means the reply to `COMMIT` was never
  received: the transaction may or may not have committed. It is not a known rollback, it is
  never retried automatically (`retryable: false`), the connection is discarded, no `ROLLBACK` is
  attempted (nothing pretends to know), the log line reads "database transaction outcome unknown:
  reconcile before any retry" with `result: commit-unknown`, and the caller reconciles against the
  system of record before any business retry. The path is exercised deterministically by the unit
  suite over the fake (a connection-class failure on `COMMIT`); the real-PostgreSQL suite asserts
  it never occurs there.
- **Seam.** `DriverResult` gains optional `rowCount` and `command`; `DriverConnection.query` of
  the `pg` adapter rejects only with `DriverQueryError`: a `pg.DatabaseError` keeps its SQLSTATE
  and identifiers, classified by `isConnectionSqlstate`; anything else the driver throws is a
  transport failure of kind `connection`. The fixed messages are "the database rejected a
  statement" and "the database connection failed while a statement was running". The migration
  runner and provisioning paths are unchanged in behaviour; they now receive the fixed-message
  seam error as `cause` instead of the raw `pg` error.
- **Logging.** One line per transaction through the `platform-database` child logger: operation
  `database.transaction`; `result` `committed` (debug), `rolled-back` (info; the callback threw),
  `failed` (error; a swallowed statement failure, `BEGIN`, a known `COMMIT` failure, a `COMMIT`
  answered with `ROLLBACK`, or a connection failure before `BEGIN`), `commit-unknown` (error);
  `duration_ms`, `statement_count`, `connection_discarded: true` when discarded, and the
  `error_code` plus error block of `describeError` for whatever ended the transaction (a plain
  `Error` or `TypeError` from the callback logs as `INTERNAL_UNEXPECTED`). The ambient
  `request_id` and `correlation_id` are merged in by the logger. Every log call is wrapped so a
  throwing logger cannot change the outcome, proven by a test with a logger whose every method
  throws. Never logged, by construction and by test: SQL, parameters, rows, the URL, its
  user-info, provider messages, secrets.
- **Repository convention.** Documented in `domains/README.md` and the package README, not coded:
  repositories live under the domain's `infrastructure/repositories/`, are organised by
  aggregate, receive a `Transaction` per operation from the application command and hold no
  `Database`, name only their own schema, never appear in `contracts/public.ts`; outbox, audit,
  idempotency and flag rows are written by the platform packages that own them, which take the
  same `Transaction`. No base class, generic interface or concrete repository.
- **Architecture rule.** `ARCH_DOMAIN_FOREIGN_SCHEMA_REFERENCE`: for every domain package, the
  rule reads `owns.schema` from a block-style `manifest.yaml` (an `owns:` line followed by one
  indented `schema:` line; a missing, unreadable or ambiguous value fails closed as
  `ARCH_SCAN_FAILED` naming the manifest), forms the approved set from the thirteen schemas plus
  `platform`, re-parses the domain's `src/` files with the compiler API the suite already uses,
  and inspects string literals, no-substitution template literals and the static text spans of
  template expressions, skipping the module specifiers of import and export declarations,
  `import =`, `import()` types and `import()`/`require()` calls, for the form
  `(from|into|update|join|table|only|truncate|lock)\s+<schema>.<name>` with bare or double-quoted
  parts and no whitespace around the dot; bare names fold to lower case, quoted names are taken
  verbatim. A match whose schema is approved and not the domain's own is a violation naming the
  file, line and qualified name. Documented limits: SQL assembled from fragments or interpolated
  at runtime, a name consumed through `nextval` or another function, and any indirect construct
  evade it; human review of every repository remains required; database-level enforcement
  through per-schema roles remains deferred (D4, M8). It is not complete runtime cross-domain
  enforcement. Applications, platform and shared packages are not its subjects.

### 2.5 Security, privacy and observability

No secret, token, credential or connection string exists in the change set; test and probe values
name themselves as not real. `DATABASE_URL` stays a `SecretValue` revealed once at the driver
boundary; a `SecretValue` is refused as a parameter and inside `jsonParam` at any depth, with a
message that never carries the value. Nothing of a statement, its parameters, its rows, the URL,
PostgreSQL's message, `detail` or `hint`, or a key value reaches an `AppError` message, `details`,
a log line or a client: the seam error's message is fixed text, the definitions carry no
`details`, and `describeError` never serialises a cause. The handle serialises to `{}`. The
single `DATABASE_URL` role is used; no role, grant, RLS, isolation, timeout, pool, SSL or retry
policy exists. Failure semantics are explicit and closed, and the ambiguous commit outcome stays
ambiguous. One summary log line per transaction with correlation inherited from the ambient
context; metrics and slow-query instrumentation remain FIX-OBS-002's.

### 2.6 Real PostgreSQL test safety and coverage

The transaction suite runs only against the database named by `DATABASE_URL`, validated through
the section's parser, and fails closed without it. Its `beforeAll` refuses any approved schema
present without the marker, drops leftover probe tables (only inside a marked schema), the ledger
(same) and the marked schemas, snapshots every non-approved schema, provisions and marks the
fourteen schemas, and creates the two probe tables from the closed `PROBE_TABLES` set
(`service.data003_probe_state`, `platform.data003_probe_outbox`) through the guarded
administration: creation and dropping both require the enclosing schema to carry the marker,
`DROP TABLE` is never `CASCADE`, no database is created or dropped, no schema outside the fourteen
is touched, and the refusal of both operations on an unmarked schema is itself tested. The two
earlier suites drop a leftover probe pair the same guarded way before they start. The three suites
share one database and run one file at a time.

Coverage, 17 tests in order: a domain row and a platform row commit together and the callback's
value returns; a throwing callback rolls both back and the thrown value propagates unchanged; a
unique violation is `DATABASE_CONSTRAINT_VIOLATION` with no `details`, the SQLSTATE and constraint
name on the internal cause, and no key value in the serialised error; a swallowed violation is
never committed; a statement after a failure hits the aborted transaction (`DATABASE_STATEMENT_FAILED`)
and nothing commits; an escaped handle is a `TypeError` and the pool stays healthy; `SHOW
search_path` reads `""` inside, an unqualified insert fails with 42P01, a qualified insert
succeeds; the same pooled session reports the server default afterwards; `rowCount` is 0 for a
stale version and 1 for the current one; two transactions contending with `FOR UPDATE` both commit
in lock order (final version 4); a deliberate deadlock yields exactly one
`DATABASE_SERIALIZATION_FAILURE` (retryable, 40P01 on the cause) and one commit with both rows
carrying the winner; `jsonParam` round-trips `jsonb` for a nested object, an array, a string and
the JSON null, and `$1::jsonb` yields an object; an object and a `SecretValue` are refused before
any statement is sent and the transaction still commits; an unreachable server is
`DATABASE_UNAVAILABLE` with no leak; no log record carries the URL, user-info, a row value, SQL, a
PostgreSQL message or `commit-unknown`; the marker guard refuses probe creation and cleanup on an
unmarked schema; cleanup removes only the probe tables and the marked schemas and leaves the
non-approved schemas exactly as snapshotted.

### 2.7 Commands and results

| Command                                                                     | Result                                                                                                                                                                                                                 |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm install --frozen-lockfile`                                            | exit 0; `pnpm-lock.yaml` and `pnpm-workspace.yaml` unchanged                                                                                                                                                           |
| `pnpm lint`                                                                 | exit 0: validator 34 rules, 37 workspace packages; 42 lint tasks                                                                                                                                                      |
| `pnpm format:check`                                                         | exit 0                                                                                                                                                                                                                 |
| `pnpm typecheck`                                                            | exit 0: 40 tasks                                                                                                                                                                                                       |
| `pnpm test`                                                                 | exit 0: 220 tooling tests; 606 package tests (8 tsconfig, 5 eslint-config, 8 test-utils, 7 shared-types, 69 architecture of which 10 are new, 52 config, 47 errors, 69 observability, 341 database of which 85 are new) |
| `pnpm test:architecture`                                                    | exit 0: 10 suite tests, 0 violations                                                                                                                                                                                   |
| `pnpm db:validate`                                                          | exit 0: `db:validate OK: 1 migration (0001..0001) in migrations`                                                                                                                                                       |
| `pnpm build`                                                                | exit 0: 35 tasks                                                                                                                                                                                                       |
| `pnpm workspace:test`                                                       | exit 0: 220                                                                                                                                                                                                            |
| `DATABASE_URL=... pnpm test:integration`                                    | exit 0: 3 files, 41 tests (9 FIX-DATA-001, 15 FIX-DATA-002, 17 FIX-DATA-003) against PostgreSQL 16.14                                                                                                                 |
| `pnpm test:integration` without `DATABASE_URL`                              | exit 1, all three suites fail closed with their message; 41 tests skipped, none passed                                                                                                                                |
| `pnpm test:contract`, `pnpm test:e2e`                                       | exit 0 with 0 test tasks (the 5 tasks reported are upstream builds): not yet applicable                                                                                                                                 |
| `pnpm contracts:validate`, `pnpm events:validate`                           | not defined (`Command "..." not found`, exit 1): owned by FIX-API-002 and FIX-EVT-001                                                                                                                                  |
| `git diff --check`                                                          | exit 0                                                                                                                                                                                                                 |
| `node scripts/progress-metrics.mjs`                                         | `in progress: FIX-DATA-003`, `last completed: FIX-DATA-002 | next: FIX-SEC-001` (the branch-local IN_PROGRESS record moves the mechanical "next")                                                                       |
| `node scripts/progress-metrics.mjs --check`                                 | exit 1 with `PROGRESS_REPORT_STALE` (main `a559191` versus the report's `5d32e7e`, by design since the last reconciliation), `PROGRESS_STATUS_MISMATCH` (in progress: FIX-DATA-003) and `PROGRESS_NEXT_MISMATCH`: the expected branch-local condition; the report is not edited on this branch |

Supplementary evidence, run and removed, verified with `git status`:

- **Architecture live probe.** A file
  `domains/commerce/src/infrastructure/repositories/probe-foreign-schema.ts` holding
  `UPDATE service.work_orders ...`, `INSERT INTO commerce.payments ...` and
  `INSERT INTO "platform"."outbox_events" ...`. Root `pnpm test:architecture` exited 1 with the
  `ARCH_DOMAIN_FOREIGN_SCHEMA_REFERENCE` suite test failing on exactly the two foreign references
  (`service.work_orders` at line 1, `"platform"."outbox_events"` at line 3), the own-schema
  statement accepted, and the other nine tests passing. The file and the directory it created
  were removed; `git status` shows no probe.
- **Live probe of `dist/`** (a temporary script inside the package, deleted afterwards): the built
  entry exported the four definitions with the approved status and retryability; a transaction
  committed returning `{ search_path: '""', json: { a: [1, { b: null }] }, rowCount: 1 }` from
  `SHOW search_path` and `SELECT $1::jsonb` with `jsonParam`; a throwing callback rolled back with
  the plain `Error` propagated; an unqualified `SELECT * FROM schema_versions` was
  `DATABASE_STATEMENT_FAILED` serialising to code, message and retryability only, with
  `cause.sqlstate` 42P01 and the fixed cause message; a swallowed `SELECT 1/0` was thrown as
  `DATABASE_STATEMENT_FAILED` (22012 on the cause) instead of committing; an escaped handle, an
  object parameter, a `SecretValue` parameter and use after `close()` were `TypeError`s with the
  documented messages; the handle's keys were the six operations and it serialised to `{}`; an
  unreachable `127.0.0.1:1` was `DATABASE_UNAVAILABLE` (retryable); the ten log lines carried the
  results `committed, rolled-back, rolled-back, failed, committed, rolled-back, rolled-back,
  failed` and none contained the URL, its user-info, the secret-like value, `SELECT`,
  `schema_versions`, `127.0.0.1`, `ECONNREFUSED` or `division`. The scratch database held only
  its four default schemas afterwards.

### 2.8 Deviations from the approved plan

- **`rowCount` is optional on the seam result.** The plan made it required. A FIX-DATA-002 unit
  test under `src/migrations/` builds a seam result by hand, and amendment K forbids touching that
  directory, so the seam extension was made backward compatible instead: the `pg` adapter always
  reports the count, the transaction reads an absent count as `0`, and nothing under
  `src/migrations/` changed.
- **The seam result also carries the command tag**, and the transaction treats a `COMMIT` the
  server answers with `ROLLBACK` as a failure. Not in the Phase 1 protocol text; added as the last
  line of defence of the never-commit invariant, with a fake option (`commitReportsRollback`) and
  a unit test.
- **Statements still in flight when the callback settles are awaited** before the commit or
  rollback decision, so a fire-and-forget statement that fails cannot abort the transaction behind
  a `COMMIT`. Not in the Phase 1 text; additive safety, unit-tested.
- **The JSON types are declared locally** (`JsonValue`, `JsonPrimitive`) rather than imported from
  `@fixora/shared-types`, which is not a dependency of the package and could not become one without
  changing `pnpm-lock.yaml` (amendment L). They are structurally identical to that package's types.
  `JsonPrimitive` is exported alongside `JsonValue`.
- **Fixture manifests exist only in the new rule's tests**, added through the fixture's `files`
  overrides for the three fixture domains, because the rule reads `owns.schema` from the manifest
  in the repository and the base fixture carries no manifests; the base fixture and every other
  rule's tests are untouched. This is the "genuinely required, minimal" case of amendment H.
- **Three test files not in the Phase 1 file list changed or were added:** `src/pg-driver.test.ts`
  (server-free proof of the `pg` translation, for which `toDriverQueryError` and
  `isConnectionSqlstate` are exported from the internal adapter module), `src/database.test.ts`
  (the FIX-DATA-001 lifecycle test now expects the `transaction` key) and
  `tests/architecture/src/lib/violation.test.ts` (the approved code list gains the new code).
- **`SHOW search_path` reads `""` inside a transaction**, not an empty string, because PostgreSQL
  renders the empty list as a quoted empty identifier; recorded as a fact, not a decision.
- **`platform/README.md`** gained a rewritten package-contract bullet in addition to the row, as
  foreseen.

### 2.9 ADR

None became necessary. No new technology, service, ownership change, repository split, event
model, workflow engine, search technology, regional change, security change or contract-strategy
break was introduced; the query and transaction layer is plain parameterised SQL through a
repository-owned wrapper over the existing seam, and migrations stay plain SQL. The trigger
recorded in the package README now reads: a later choice that gives domains a query builder or
ORM, or couples migrations to one, supersedes FIX-DATA-001 S-2, FIX-DATA-002 S-3 and FIX-DATA-003
S2 and needs an ADR.

### 2.10 Unresolved findings and follow-ups

Preserved, none resolved here: every Appendix C row of the progress report; D1, D2, D4 to D11 of
FIX-DATA-001; M1, M3 to M13 of FIX-DATA-002; R1, R2, R9 of FIX-PLAT-003; V1 to V11 of
FIX-PLAT-002; the worker and AI-worker bootstrap gap; `@fixora/validation`; the domain-cycle and
`SERVICE_REQUEST_CANCELLED` findings; the `platform -> packages` and `platform -> platform`
ambiguity (no new edge kind is created). D3 is recorded as resolved only to this extent: the
driver half by FIX-DATA-001 (`pg`, replaceable), the migration half by FIX-DATA-002
(repository-owned plain-SQL runner) and the query and transaction half by this requirement (plain
parameterised SQL through a repository-owned transaction wrapper over the same seam); the
selection is recorded in implementation records and package documentation, not in a
specification, which remains specification governance's. M2 (the domain migration layout) is not
resolved: this requirement creates no table and no domain migration, so it declines the decision
and leaves it to FIX-ID-001 with the status quo of one sequence under
`platform/database/migrations/`.

Recorded by this requirement:

- **T1, catalog metadata.** Owner `platform` and no dependencies in the catalog versus owner
  `data` and dependencies FIX-DATA-002 and FIX-REPO-004 in the requirement (extends D1 and M3).
  Catalog untouched.
- **T2, enforcement timing.** The FIX-DATA-001 and FIX-DATA-002 records assign cross-domain
  table-access enforcement to FIX-DATA-003 while the architecture-suite README said "once
  repositories exist"; settled by S10 as a fixture-proven static guard added now, and the README
  reworded. The guard is not complete runtime enforcement.
- **T3, isolation level.** PostgreSQL's default is inherited and not restated; a `SERIALIZABLE`
  or `REPEATABLE READ` option and the retry discipline it implies belong to the first requirement
  that needs one (likely FIX-API-004 or a commerce requirement).
- **T4, nesting and savepoints.** No nesting detection and no savepoints; a transaction is passed
  explicitly. Owner: the first requirement that needs a partial rollback.
- **T5, non-transactional read.** No single-statement read outside a transaction exists; every
  read runs as a transaction. Owner: the first read-heavy query path, or FIX-OBS-001 if readiness
  wants one.
- **T6, SQL outside domains and transactions in contracts.** No rule yet forbids an application,
  platform or shared package from issuing SQL against a domain schema (Constitution sections 5.2
  and 19.3), nor a domain's public contract from accepting a `Transaction`; both are conventions
  here. Owners: FIX-API-001 and the inter-domain wiring decision.
- **T7, database-level enforcement.** Schema ownership is enforced statically and by convention,
  not by per-schema roles and `SET LOCAL ROLE`; stays with D4 and M8.
- **T8, inherited type parsing** (extends D4). `int8` and `numeric` arrive as strings,
  `timestamptz` as a `Date` in the process time zone, `json` and `jsonb` parsed, `Date` parameters
  sent with the process offset; no parser, `TZ` or representation policy exists. Owner: the
  owning data requirements and specification governance.
- **T9, test double.** No public fake or in-memory `Transaction` is exported; whether domain
  repositories are tested only against real PostgreSQL is FIX-ID-001's decision.
- **T10, statement metrics and hooks.** Per-statement latency and slow-query metrics go to
  FIX-OBS-002 (Initial Deployment Specification section 47); a post-commit notification for the
  dispatcher, if ever wanted, to FIX-EVT-003.
- **T11, leftover probe sequence.** The FIX-DATA-001 suite's `beforeAll` drops a leftover ledger
  and, since this requirement, leftover probe tables, but not the probe sequence of the
  FIX-DATA-002 suite, so an interrupted migration run can still block the baseline suite.
  Pre-existing; recorded, not fixed here.

Follow-ups for owners:

- **FIX-ID-001 and the domain foundations:** the first repositories on this foundation, the
  aggregate repository interfaces, M2, T9.
- **FIX-EVT-002, FIX-SEC-003, FIX-API-003, FIX-PLAT-006, FIX-EVT-004, FIX-PLAT-007:** their
  `platform` tables as migrations `0002` onwards, written through the same `Transaction` by their
  own APIs; FIX-API-003 and FIX-EVT-004 translate `DATABASE_CONSTRAINT_VIOLATION` or use
  `rowCount` with `ON CONFLICT`.
- **FIX-API-004:** the expected-version convention on `rowCount`; T3 if it needs an isolation
  level.
- **FIX-API-001 and the worker bootstrap owner:** open the handle, run each command or job as one
  `transaction()`, close on shutdown; T6.
- **FIX-OBS-002:** T10. **FIX-OBS-001:** readiness and D11. **FIX-DEP-006:** the three
  integration suites in CI. **FIX-SEC-001, FIX-DEP-001:** D4, M8, T7.

### 2.11 Lifecycle finalisation (2026-09-30)

After the human reviewer approved the Phase 4 completion report, the requirement record was
transitioned from IN_PROGRESS to DONE and its eleven boxes were ticked against the existing
evidence of sections 2.4 to 2.7; no new evidence was created, no implementation file was touched,
and no behaviour, test, decision, deviation or finding changed. A SHA-256 fingerprint of all 35
changed non-lifecycle files taken before the lifecycle edits compared equal to one taken after
them, so this step changed exactly two files: `docs/requirements/wave-0/FIX-DATA-003.md` and this
record. The normal verification set was re-run after the edits and stayed green: `pnpm lint` (34
rules, 37 packages, 42 tasks), `pnpm format:check`, `pnpm typecheck` (40 tasks), `pnpm test` (220
tooling, 606 package), `pnpm test:architecture` (10 tests, 0 violations), `pnpm db:validate` (1
migration), `pnpm build` (35 tasks), `pnpm workspace:test` (220) and `git diff --check`, all exit
0; the real PostgreSQL suites were not re-run because no non-lifecycle file changed.
`node scripts/progress-metrics.mjs` now reports `awaiting merge (branch-local): FIX-DATA-003`
with `in progress: none`, and `--check` fails with the expected branch-local
`PROGRESS_REPORT_STALE` (main `a559191` versus the report's `5d32e7e`),
`PROGRESS_STATUS_MISMATCH` (awaiting merge: FIX-DATA-003) and `PROGRESS_NEXT_MISMATCH`; the report
is not edited on this branch. Nothing was staged, committed, pushed or opened as a pull request;
the ID-first implementation commit, the push, the pull request, the merge and the post-merge
reconciliation remain pending.
