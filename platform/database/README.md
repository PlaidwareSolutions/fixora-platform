# @fixora/platform-database

The PostgreSQL system of record for the Fixora backend deployables: the `database` configuration
section, the registry of the fourteen approved logical schemas, a handle that provisions and
verifies that baseline over a replaceable driver, and the source-controlled migration set with
the runner behind `pnpm db:migrate` and `pnpm db:validate`, and the transaction foundation that
every repository runs on: one unit of work per `transaction()`, plain parameterised SQL, an
explicit JSON parameter, statement-level error normalisation and one summary log line. Created
by **FIX-DATA-001** (connection, baseline); migrations, ledger, lock and commands added by
**FIX-DATA-002**; transactions added by **FIX-DATA-003**; the fourth package under `platform/`.
Server-only and framework-neutral: it wires nothing.

| Item         | Value                                                                                                                                                                                                                                                                                                                                                |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Directory    | `platform/database` (Repository & Workspace Specification section 2); migrations in `platform/database/migrations/`                                                                                                                                                                                                                                  |
| Entry point  | `@fixora/platform-database`; the commands run through the package scripts `db:validate` and `db:migrate` (root `pnpm db:validate`, `pnpm db:migrate`), never through the entry point                                                                                                                                                                 |
| Preset       | `@fixora/tsconfig/node.json`: the driver runs on Node.js; never imported by a browser bundle (`ARCH_CLIENT_DATABASE_IMPORT`)                                                                                                                                                                                                                         |
| Dependencies | `pg` (the PostgreSQL driver) at runtime; `@fixora/platform-config` (`defineSection`, `SecretValue`, `loadServerConfig`), `@fixora/platform-errors` (`defineError`, `AppError`), `@fixora/platform-observability` (`Logger`, `describeError`, request context); Node.js `crypto`, `fs` and `util`; `@types/pg` and tooling in `devDependencies`       |
| Authority    | Architecture Constitution sections 3, 5, 6.5, 7, 23 and 29; Day-4 sections 10 and 13.5; Initial Deployment Specification sections 7, 8 to 13, 25, 29, 30, 34, 36, 37 and 46; Data Architecture sections 3, 4, 11, 27, 29 and 32; Deployment Manifest sections 7, 8, 10, 11, 14, 16 and 20; Repository & Workspace Specification sections 3, 9 and 14 |

## What it does

- **Declares** the `database` configuration section: exactly `DATABASE_URL`, required, secret, no
  default, accepted only as a structurally valid `postgres://` or `postgresql://` URL. A bad value
  fails the process start-up through the standard `CONFIG_INVALID` path of `@fixora/platform-config`
  and the finding never contains the value.
- **Names** the fourteen approved schemas and their owners (`APPROVED_SCHEMAS`), transcribed from
  Data Architecture section 3: `identity`, `home`, `diagnosis`, `supply`, `fulfillment`,
  `service`, `commerce`, `risk`, `engagement`, `growth`, `operations`, `intelligence`, `ecosystem`
  and `platform`. One physical cluster, strict logical ownership: a domain never writes another
  domain's schema.
- **Provisions** that baseline (`provisionSchemas()`, FIX-DATA-001): one
  `CREATE SCHEMA IF NOT EXISTS` per approved schema inside one transaction, idempotent. The same
  fourteen statements are the content of the first migration, and a unit test holds the two
  together. Since FIX-DATA-002 the production path to every piece of structure, this baseline
  included, is `pnpm db:migrate`; `provisionSchemas()` remains an existing public capability of
  the handle and is not a prerequisite of, or a step in, a migration run.
- **Verifies** the baseline: which approved schemas are present and which are missing, and an
  assertion that fails with `DATABASE_SCHEMA_MISSING` when any is absent.
- **Probes** the database with `ping()` (`SELECT 1`) for a readiness check to build on.
- **Gates** a process start on the migration ledger (`awaitMigrations()`, FIX-DEP-007): resolves
  once `platform.schema_versions` holds every migration bundled with the build, waits a bounded,
  abortable time while one is pending, then fails with `DATABASE_MIGRATION_PENDING`. Read-only:
  no lock, no write (see "The migration gate" below). With `refuseAhead` (the bootstraps set it when
  `APP_ENV=production`, FIX-DEP-008 D-3) a ledger holding a version the build does not carry fails
  with `DATABASE_MIGRATION_AHEAD` instead of a warning.
- **Splits the Production logins** (`db:roles`, FIX-DEP-008 D-2): prints, never runs, the statements
  that create a migration login owning the schemas and an application login with data privileges
  only (default privileges cover what the migration login creates later); `db:migrate` connects with
  `DATABASE_MIGRATION_URL` when it is set and, in Production, refuses to run without it or with the
  application login's URL. Proved against PostgreSQL by `src/least-privilege.integration.test.ts`.
- **Validates** the migration set statically (`db:validate`, FIX-DATA-002): file names, unique and
  contiguous versions, readable non-empty files, checksums, approved `CREATE SCHEMA` targets, no
  `public` target, the closed forbidden and destructive statement sets, and conservative schema
  qualification of the recognised SQL forms. No database and no variable are needed.
- **Applies** migrations (`db:migrate`): one dedicated connection, one session-level advisory lock,
  the `platform.schema_versions` ledger, drift detection, then every pending migration in its own
  transaction together with its ledger row; `--plan` performs the connected check and applies
  nothing.
- **Runs** one unit of work per transaction (`transaction()`, FIX-DATA-003): `BEGIN`, a
  transaction-local setting that makes every object name explicitly schema-qualified, the
  caller's statements through a callback-scoped `Transaction`, then `COMMIT` or `ROLLBACK`;
  every statement failure becomes a stable `AppError`; a failed statement can never be committed;
  a commit whose reply never arrived stays an ambiguous outcome.
- **Closes** every connection.

It does not expose the pool, a client or a connection, a standalone query outside a transaction,
a repository, a unit-of-work registry, a fake, the migration runner, the ledger, the lock, the
validator or the CLI internals, or a timeout, and it wires no bootstrap, endpoint, Railway
resource, CI job or release step.

## Bootstrap usage

```ts
import { loadServerConfig } from '@fixora/platform-config';
import { LOCK_WAIT_MS, createDatabase, databaseSection } from '@fixora/platform-database';

const { config } = loadServerConfig({ source: process.env, sections: [databaseSection] });
const database = createDatabase({
  config: config.database,
  logger,
  lockWaitMs: LOCK_WAIT_MS.API, // required; JOB in a worker, DECISION on a decision pool
}); // no connection yet
await database.ping(); // DATABASE_UNAVAILABLE when the server cannot be reached
await database.assertSchemas(); // DATABASE_SCHEMA_MISSING until `pnpm db:migrate` has run
// FIX-DEP-007: DATABASE_MIGRATION_PENDING while the ledger lacks a migration this build carries
await database.awaitMigrations({ waitMs: 240_000, intervalMs: 5_000, signal }); // a worker
await database.awaitMigrations({ waitMs: 0 }); // fixora-api: its own pre-deploy step must have run
const { complete, missing } = await database.verifySchemas();

// One unit of work (FIX-DATA-003): the application operation of a domain runs it and hands the
// Transaction to the domain's repositories; see "Transactions" below.
const version = await database.transaction(async (tx) => {
  const updated = await tx.query<{ version: number }>(
    'UPDATE service.work_orders SET state = $2, version = version + 1 WHERE id = $1 AND version = $3 RETURNING version',
    [workOrderId, 'SCHEDULED', expectedVersion],
  );
  if (updated.rowCount === 0) throw new AppError(WORK_ORDER_VERSION_CONFLICT); // rolls back
  await outbox.record(tx, event); // a platform package writes its own row in the same transaction
  return updated.rows[0]?.version;
});

await database.close(); // idempotent; any later operation is a TypeError
```

Structure is created by `pnpm db:migrate`, run against the environment's database before the
process starts as a separate deployment step: in Development and Staging the `fixora-api`
pre-deploy command `db:migrate --plan && db:migrate`, kept as the release step by the owner's
answer to OD-DEP-007-01 (FIX-DEP-007 D2); a bootstrap never runs migrations and never creates
structure, and since FIX-DEP-007 every backend bootstrap checks the ledger with
`awaitMigrations()` before it starts. The bootstrap that owns the process writes the code
above: FIX-API-001 for `fixora-api`; FIX-DEP-001 for the `fixora-ai-worker` placeholder
(`apps/ai-worker/src/bootstrap.ts`), whose AI and media processing has no owner yet; the worker
bootstrap remains the gap recorded by FIX-REPO-002. Nothing else here is wired.

## Configuration contract

| Section  | Key            | Type                                                | Presence | Secret | Where                                                                 |
| -------- | -------------- | --------------------------------------------------- | -------- | ------ | --------------------------------------------------------------------- |
| database | `DATABASE_URL` | `postgres://` or `postgresql://` URL, kept verbatim | required | yes    | `fixora-api`, `fixora-worker`, `fixora-ai-worker`; never a web client |

`DATABASE_URL` is the variable Railway injects (Deployment Manifest section 7) and a secret
category (Initial Deployment Specification section 29). No decomposed host, port, name, user or
password variable and no pool-size, timeout, SSL-mode, retry or backoff variable exists: no
authoritative source defines one, and the driver's own defaults are not turned into Fixora policy
(FIX-DATA-001 decisions S-5, S-9). Whatever the URL carries (for example `sslmode`) is passed to
the driver unchanged. The field is built on the `ConfigField` contract of `@fixora/platform-config`
with a PostgreSQL-URL parser; that package's source is unchanged and gained no generic URL kind.

`pnpm db:migrate` loads this section together with the runtime section of FIX-PLAT-001, so a
migration run needs `APP_ENV`, `NODE_ENV`, `SERVICE_NAME`, `SERVICE_VERSION` and `DATABASE_URL`
in its environment; it adds no variable of its own. `pnpm db:validate` needs none.

## The driver

`pg` (node-postgres) is the PostgreSQL **driver** selected by FIX-DATA-001 (approved decision
S-2): pure JavaScript, pooled, parameterised, and the driver the widest range of migration and
query tooling builds on, which keeps FIX-DATA-003's choices open. It is a replaceable driver
behind the `platform/database` boundary, not Fixora's complete long-term query layer; no ORM,
query builder or migration framework was selected, by FIX-DATA-001 or by FIX-DATA-002. Only
`src/pg-driver.ts` imports it, behind an internal seam that the unit tests replace with a fake.
Domains can never import it: the third-party allowlist of the architecture suite is empty. No ADR
was needed: PostgreSQL is the approved technology and the driver is replaceable (Constitution
section 31).

Pool construction is lazy; nothing connects until the first operation. Pool size and the driver's
connection-acquisition and statement timeouts are `pg`'s defaults, which are unbounded for
acquisition: no authoritative source defines a readiness or operational bound, and this package
imposes none. That is an open operational finding for the requirement that defines the policy
(FIX-OBS-001 for readiness). No retry loop exists; every failure is explicit.

A lost connection never ends the process. `pg` raises an `error` event on a client whose connection
is lost, and Node ends the process when nobody listens; the pool itself listens only while a client
is idle. The adapter listens on every client for its whole life. A connection lost while a
transaction holds it makes the running or next statement reject (`DATABASE_UNAVAILABLE`, or
`DATABASE_COMMIT_UNKNOWN` when it was the `COMMIT`), leaves the pool, and is logged at most once as
`database connection lost while in use`; one lost in the pool stays `database idle connection
failed`. One case has no `lost while in use` line: when PostgreSQL itself ends the session while the
`COMMIT` runs, the `COMMIT` receives the error and the log line is `database transaction outcome
unknown: reconcile before any retry`, with `connection_discarded: true`. Proof with real cut connections: `src/connection-loss.integration.test.ts`.

## Transactions (FIX-DATA-003)

### API

```ts
database.transaction<T>(fn: (tx: Transaction) => Promise<T>): Promise<T>;

interface Transaction {
  query<Row extends QueryRow = QueryRow>(sql: string, params?: readonly QueryParam[]): Promise<QueryResult<Row>>;
}
interface QueryResult<Row> {
  readonly rows: readonly Row[]; // frozen
  readonly rowCount: number; // rows affected or returned; 0 when the driver reports none
}
type QueryRow = Readonly<Record<string, unknown>>;
type QueryParam = string | number | bigint | boolean | null | Date | Uint8Array | JsonParam | readonly QueryParam[];
function jsonParam(value: JsonValue): JsonParam;
type JsonValue = string | number | boolean | null | readonly JsonValue[] | { readonly [key: string]: JsonValue };
```

`transaction()` is the only data-access entry: there is no standalone query, no pool, client,
connection, driver or fake on any public type, and no module-level singleton. The `Transaction`
exists only inside its callback; once the callback settles the handle is sealed, and any later
`query` rejects with a `TypeError` that touches no connection. The `Row` type parameter is a
compile-time assertion supplied by the caller over whatever PostgreSQL returned: it is not
runtime validation and does not prove the rows have that shape; there is no row decoder.

### Protocol

```text
connect                        DATABASE_UNAVAILABLE when no connection can be obtained
BEGIN
SET LOCAL search_path = ''     every object name must be schema-qualified; reverts at COMMIT/ROLLBACK
SET LOCAL lock_timeout = N     the longest wait for one lock (`lockWaitMs`, G-COM-005-62); reverts the same way
fn(tx)                         statements through tx.query, each a bound parameterised statement
COMMIT                         when fn resolved and every statement succeeded
ROLLBACK                       when fn rejected, or when a statement failed and fn returned anyway
release                        the connection returns to the pool; discarded when its state is unknown
```

Invariants, each proven by a test:

- every rejection of `tx.query` is an `AppError` of this package, never a raw driver error;
- the first failed statement is remembered: if the callback catches it and returns, the
  transaction is rolled back and that failure is thrown, because inside an aborted transaction
  PostgreSQL answers `COMMIT` with a rollback and that must never look like success; statements
  still running when the callback returns are awaited before the decision, and a `COMMIT` the
  server answers with `ROLLBACK` is reported as a failure as a last defence;
- a callback that throws rolls back and its thrown value propagates unchanged, so a domain's own
  error (a version conflict, a policy denial) surfaces as itself and a programming error reaches
  the HTTP boundary's `toAppError`;
- a `COMMIT` whose reply never arrived is `DATABASE_COMMIT_UNKNOWN`: the outcome is ambiguous,
  the transaction may or may not have committed, nothing here retries it, and the caller
  reconciles against the system of record before any business retry;
- no nesting, savepoint, isolation option, read-only option, timeout or retry exists; PostgreSQL's
  default isolation is inherited and not restated as policy; a transaction is passed explicitly
  and never crosses a domain's public contract.

### Explicit qualification

`SET LOCAL search_path = ''` runs right after `BEGIN`, so an unqualified table name fails
(`DATABASE_STATEMENT_FAILED`, undefined table) and nothing lands in or reads from `public` by
accident; `pg_catalog` stays implicitly searched, so built-in functions and types need no prefix.
`SET LOCAL` is transaction-local: the pooled connection carries nothing out, which the real
PostgreSQL suite proves on the same session. The setting establishes no role, grant or
row-level-security policy; database-level enforcement of schema ownership stays deferred with the
connection-policy findings (D4, M8).

### Parameters and JSON

Parameters are always bound (`$1`), never interpolated. The closed set is scalars, `bigint`,
`Date`, binary as `Uint8Array`, `null`, arrays of those (a PostgreSQL array, as in
`= ANY($1::text[])`), and JSON through `jsonParam(value)`: the one explicit JSON mechanism, which
checks the value is JSON-compatible (finite numbers, strings, booleans, `null`, arrays and plain
objects of those; no `undefined`, `bigint`, `Date`, class instance, function, symbol or cycle),
refuses a `SecretValue` at any depth, and serialises once, here. The text is bound as a
parameter and read as `json` or `jsonb` wherever the statement fixes the type (a `jsonb` column;
otherwise an explicit `$1::jsonb`). A plain object as a parameter, `undefined`, a `SecretValue`
and anything else outside the set are a `TypeError` that names the position and the kind of
value, never the value, and that touches no connection. The declaration names no Node-only type
(`Uint8Array`, not `Buffer`), so a domain on the browser-safe library preset can type-import it.
Rows arrive with the driver's default type parsing (finding T8).

### Errors

Every statement failure is normalised by failure kind and SQLSTATE, never by statement text:

| Condition                                                              | Code                                                                 |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------- |
| no connection; class 08; 57P01, 57P02, 57P03; 53300; transport failure | `DATABASE_UNAVAILABLE` (retryable)                                   |
| 40001 serialization failure, 40P01 deadlock                            | `DATABASE_SERIALIZATION_FAILURE` (retryable; the server rolled back) |
| class 23 (unique, foreign-key, not-null, check, exclusion)             | `DATABASE_CONSTRAINT_VIOLATION`                                      |
| any other rejected statement                                           | `DATABASE_STATEMENT_FAILED`                                          |
| `COMMIT` reply never received                                          | `DATABASE_COMMIT_UNKNOWN` (not retryable; reconcile)                 |

None of them carries `details`. PostgreSQL's SQLSTATE, constraint, schema and table names are
retained internally on the `cause` (a fixed-message `DriverQueryError` of the seam) for a
server-side diagnostic path no requirement owns yet; PostgreSQL's `detail` and `hint`, which can
carry key values, are not retained at all. The requirement that expects a conflict (an
idempotency key reused, an expected version missed) translates `DATABASE_CONSTRAINT_VIOLATION`
or `rowCount === 0` into its own domain-safe code; an untranslated `DATABASE_*` error reaching a
client is a server defect and presents as the fixed `INTERNAL` message.

### Logging

One summary line per transaction through the injected logger, operation `database.transaction`,
with `result` (`committed` at debug, `rolled-back` at info, `failed` and `commit-unknown` at
error), `duration_ms`, `statement_count`, the stable `error_code` and error block of
`describeError` for whatever ended it (any thrown value, normalised by that mechanism), and
`connection_discarded: true` when the connection was destroyed. The ambient correlation context
(`request_id`, `correlation_id`) is merged in by the logger. No per-statement line; statement
latency and slow-query metrics are FIX-OBS-002's. Never logged, by construction and by test: SQL,
parameters, rows, the URL or its user-info, provider messages, secrets. A logging failure never
changes the outcome of a transaction.

### Repositories

Repositories are domain-private and are not implemented here (Data Architecture section 29;
FIX-ID-001 first). The convention, documented in `domains/README.md`: a repository lives under
the domain's `infrastructure/repositories/`, is organised around a transactional aggregate,
receives a `Transaction` per operation from the domain's application command and holds no
`Database`, names only its own schema, and never appears in the domain's public contract; outbox,
audit, idempotency and flag rows are written by the platform packages that own them, which take
the same `Transaction`. No base class or generic repository interface exists.

### Architecture rule

`ARCH_DOMAIN_FOREIGN_SCHEMA_REFERENCE` (`tests/architecture`) is a static guard against
recognisable literal foreign-schema SQL references in `domains/*/src`: a SQL target keyword
followed by a schema-qualified name whose schema is an approved schema other than the domain's
own, `platform` included. It reads the domain's schema from `owns.schema` of its manifest and
fails closed when it cannot. It is not complete runtime cross-domain enforcement: dynamically
assembled SQL, a name consumed through a function such as `nextval`, and any indirect construct
evade it; human review of every repository remains required; database-level role enforcement
remains deferred.

## Optimistic concurrency (FIX-API-004)

The standard every domain applies to a concurrency-sensitive record (API & Contract Specification
section 9; Data Architecture sections 6 and 7):

- **The column.** `version integer NOT NULL DEFAULT 1 CHECK (version >= 1)`, incremented by exactly one
  on every successful update and never set by a client. An immutable version record (a scope or estimate
  version) is referenced by its id instead, with the domain's own conflict code.
- **The update.** `versionedUpdate(tx, { update, current, conflict? })` runs the domain's own statement in
  its transaction. The statement must set `version = version + 1`, compare `version = $n` in its `WHERE`
  clause, use no `OR` there and `RETURNING version`; any other statement is refused before it runs
  (`versionedUpdateProblems` names what is wrong). One row returns `{ outcome: 'updated', version }`.
  No row: the domain's `current` read decides. Absent is `{ outcome: 'not-found' }` and still at the
  expected version is `{ outcome: 'not-applied', version }` (another condition of the update, such as a
  status filter, refused it); the domain answers both with its own code. Any other version means the
  client's was stale: `VERSION_CONFLICT` (CONFLICT 409, or the domain's own `conflict`) with
  `details.current_version`, and nothing was written.
- **The command.** A command carries `expected_version`; `readExpectedVersion` refuses a missing one
  (`EXPECTED_VERSION_REQUIRED`) or one that is not an integer from 1 to `MAX_VERSION`, 2147483647, the `integer` column's limit (`EXPECTED_VERSION_INVALID`),
  both VALIDATION 400. The API reads it for routes declared `concurrency: 'expected-version'`.

The guard is textual: it proves the clauses are present, not that they address the right row; the
owning domain's review of its SQL remains required.

## Migrations (FIX-DATA-002)

### Commands

```text
pnpm db:validate                     # static; repository only; no database, no variable
pnpm db:migrate                      # validate, connect, lock, check drift, apply pending
pnpm db:migrate -- --plan            # validate, connect, lock, check drift, apply nothing
```

Exit codes: `0` success or no-op, `1` any failure (the last JSON log line, or for `db:validate`
the last line on standard error, carries the stable code), `2` usage error. `db:validate` prints
`CODE [file:statement]: message` findings on standard error and one summary line. `db:migrate`
writes JSON log lines on standard output through `@fixora/platform-observability`, every line
carrying the service identity and one `request_id` and `correlation_id` for the run. Both are
package scripts (`node dist/cli.js validate | migrate`) that the root commands reach through
Turborepo; `db:validate` is cached on its inputs, `db:migrate` never is and receives the five
variables above by pass-through.

Deciding when the commands run is not this package's: `db:validate` in continuous integration
belongs to FIX-DEP-006, `db:migrate -- --plan` then `db:migrate` as the pre-deploy step of a
release to FIX-DEP-007, and the interplay with an application rollback to FIX-DEP-008 (finding
M5). Nothing in application start-up runs a migration.

### Migration files

- One flat directory, `platform/database/migrations/`; every entry that is not a dot-file must be
  a migration.
- Name `NNNN_<slug>.sql`: exactly four digits, an underscore, a lower-case slug of letters, digits
  and hyphens, the `.sql` extension. Versions are integers, unique and contiguous from `0001`; a
  merge that produces two files with one version is caught by `db:validate` and renumbered before
  it lands.
- SQL only, up only. There is no down file: a change is reversed by a later forward migration
  under expand/migrate/contract (Constitution section 7.7; Deployment Manifest section 16).
- One metadata line: each file declares its owner among its leading comments, `-- owner:
<owner>`, where the owner is `platform` or the package of an approved domain schema
  (`APPROVED_SCHEMAS[].package`, for example `customer-identity`). `db:validate` and the runner
  enforce it (the owner rule below, FIX-ID-001 D2); nothing else in a comment is parsed.
- The checksum is the SHA-256 hex digest of the file's content with `\r\n` normalised to `\n`.
- An applied migration is immutable: its checksum is compared with the ledger on every connected
  run, and any difference is drift. Never edit, rename or delete a migration after it has merged
  to `main`; a migration that has not yet been applied anywhere may still change before it merges.
- A migration imports nothing and depends on no application code; the runner sends the file to
  PostgreSQL as one simple multi-statement query, without splitting on semicolons.

### Domain migrations (FIX-ID-001, finding M2)

**One directory, one sequence, one ledger** (FIX-ID-001 D1; owner decision OD-ID-001-03 (a) of
2026-11-02). Every migration of every schema, `platform` and the thirteen domain schemas alike,
lives in this directory as `NNNN_<slug>.sql`; the global version is the one deterministic apply
order, and a domain file's slug starts with its schema (`0006_identity-foundation.sql`). The
package ships the directory, so the API pre-deploy (`db:migrate --plan && db:migrate`), the
workers' gate (`awaitMigrations`) and the restore drill (`migrate --plan`) see platform and domain
files alike, with no change to the runner; a domain package ships no SQL. Repository code stays
in the domain (`domains/<domain>/src/infrastructure/repositories/`, Data Architecture section 29).

**Ownership is declared and enforced in the file.** A file's `-- owner:` line names who owns it,
and the owner rule of `db:validate` makes that owner's schema the only one the file may name (see
Static validation). A migration owned by `customer-identity` is a Customer & Identity migration,
wherever it sits on disk, and is reviewed as a Customer & Identity change: only such a file may
write `identity.roles`, `identity.permissions` or `identity.role_permissions` (ADR-0012 R11; a
requirement that declares permissions adds them as a `-- owner: customer-identity` file). The
package holds every domain's DDL but exposes no runtime write path for any domain, and each file
may touch only its owner's schema, so it is no backdoor for cross-domain writes (Data Architecture
section 29).

**Version claims across lanes** (FIX-ID-001 D3). A migration is never renamed or edited once any
ledger outside a test database has applied it. A version is claimed at merge: before a pull
request that adds a migration merges, it merges current `main` and renumbers its own file if the
version is taken. A duplicate that still reaches `main` fails CI there
(`MIGRATION_VERSION_DUPLICATE`); Railway deploys only commits whose checks pass
(`deploy/railway/development.json`, `checkSuites`), so that commit has been applied nowhere, and a
fix pull request renumbers the later-merged file. No GitHub setting is needed for this.

### Supply events and eligibility (FIX-SUP-004, migration `0033`)

`0033_supply-events-eligibility.sql` (owner `marketplace-supply`, expand only) adds
`supply.eligibility_recalculation_requests` (one row per consumed event, unique on the event id, so a
redelivery adds nothing) and `supply.eligibility_decisions` (an append-only record of an eligibility
evaluation that differs from the previous one: closed reason codes, policy name and version, time).
Neither table is the source of truth for eligibility, which is computed on every read. No column
holds a licence number, a policy number, a name or free text. `supply.aggregate_operations` (0029)
is registered with the retention job as class `supply-aggregate-operation` (30 days).

### Supply command layer (FIX-SUP-002, migrations `0031` and `0032`)

`0031_supply-manual-confirmations.sql` (owner `marketplace-supply`, expand only) adds
`supply.manual_confirmations`: the recorded manual confirmation (staff user, closed reason code,
time; one per technician and step, never updated) that satisfies `PAYMENT_PENDING` until Commerce
(founder round 8, W3-C5). `0032_identity-supply-permissions.sql` (owner `customer-identity`, expand
only) adds the 24 Marketplace Supply permission rows and their role links: ten staff decisions
(`platform_admin` only, no resource type), eleven organization-typed administrator keys
(`contractor_admin` and `platform_admin`, the technician also `contractor.read`) and three
organization-typed technician self keys.

### Organization membership (FIX-ID-007, migration `0030`)

`0030_identity-organization-membership.sql` (owner `customer-identity`, expand only) adds
`identity.organization_memberships` and `identity.organization_invitations` (the acceptance secret is
stored only as a hash; `expires_at` is `NOT NULL` with no default), seeds the partner roles
`technician` and `contractor_admin` and six permissions, drops
`role_assignments_scope_type_organization_check` of `0012` and holds the rule of ADR-0012 R8 with
triggers: an organization role needs an active membership, a membership ends after its roles, and,
until the founder decides the several-administrators question, an organization has at most one
active `contractor_admin`, never revoked while its holder's account is open.

### The first migration

`0001_approved-schema-baseline.sql` is the source-controlled production baseline: exactly the
fourteen `CREATE SCHEMA IF NOT EXISTS` statements of the registry, in registry order, and nothing
else. It is idempotent, so a database that `provisionSchemas()` already prepared is left unchanged
and the migration is simply recorded. The ledger is not created inside it.

### The second migration

`0002_audit-events.sql` (FIX-SEC-003) creates `platform.audit_events`, the append-oriented audit
store of Data Architecture Specification section 14, with exactly the twelve columns that section
and Initial Deployment Specification section 61 name, a function and two triggers that reject every
`UPDATE`, `DELETE` and `TRUNCATE` of an audit row, and a table comment. Rows are written only by
`@fixora/platform-audit` in the caller's transaction. Its column types decide nothing for any other
table. The unit test of the first migration also holds the package's migration list.

`0003_outbox-events.sql` (FIX-EVT-002) creates `platform.outbox_events`, the transactional outbox of
Data Architecture Specification section 12: the fifteen specified columns plus the envelope's
`actor_type` and `actor_id`, four indexes, and a trigger that rejects any change to an event
column while leaving `published_at`, `attempt_count` and `last_error` to the dispatcher
(FIX-EVT-003). Rows are written only by `@fixora/platform-outbox` inside the caller's transaction.

`0004_idempotency-records.sql` (FIX-EVT-004) creates `platform.idempotency_records`, the idempotency
table of Data Architecture Specification section 13: its nine columns, a primary key over the
operation namespace and the key, a `status` check and a partial index on `expires_at`; no trigger.
Event consumers write processed-event markers to it through `@fixora/platform-idempotency`; the
externally retried HTTP operations are FIX-API-003.

`0005_outbox-dispatch.sql` (FIX-EVT-003) adds the dispatcher's delivery columns `next_attempt_at` and
`parked_at` to `platform.outbox_events` (expand only; the fourteen event columns stay immutable and the
trigger is re-created with the delivery columns named in its message), a partial index for the
dispatcher's claim, and creates `platform.job_failures` (Initial Deployment Specification section 19):
one open row per failed job with a stable error code, the attempt count, the first and last failure
times and the correlation. Written by `@fixora/platform-outbox`.

`0006_identity-foundation.sql` (FIX-ID-001, owner `customer-identity`) creates the sixteen Wave 1
tables of the `identity` schema for the five Customer & Identity aggregates (User account,
Household, Property access, Consent ledger, Role catalog), their named `CHECK` and unique
constraints, indexes, foreign keys inside `identity` only, a table comment with each table's Data
Architecture section 9 class, and `identity.reject_append_only_change()` with the triggers that
reject every `UPDATE`, `DELETE` and `TRUNCATE` of `identity.consents` and
`identity.terms_acceptances`. `0007_identity-reference-data.sql` (owner `customer-identity`) adds
the reference rows as `INSERT ... ON CONFLICT DO NOTHING`: the roles `homeowner` and
`platform_admin` (ADR-0012 R12), the household roles `owner` and `member` (R20) and the five
consent types of FD-14; no permission row. Rows are written only by the Customer & Identity
repositories. Both use only SQL valid on PostgreSQL 16 and 18.

`0008_home-foundation.sql` (FIX-HOME-001, owner `home-intelligence`) creates the nine tables of the
`home` schema for the Property aggregate (properties, the current address, systems, equipment,
equipment identifiers, facts and their append-only provenance, and the two category tables), their
named constraints, composite same-property foreign keys, indexes and table classifications, and the
functions `home.reject_append_only_change()` and `home.facts_guard()` with the triggers that refuse
every `UPDATE`, `DELETE` and `TRUNCATE` of `home.fact_provenance` and `home.equipment_identifiers`,
every `DELETE` and `TRUNCATE` of `home.facts`, an update of a fact's assertion columns, and a
confirmed status from a machine or third-party source. `0009_home-reference-data.sql` (owner
`home-intelligence`) adds the 7 system and 24 equipment category keys as `INSERT ... ON CONFLICT DO
NOTHING`. Rows are written only by the Home Intelligence repository. Both use only SQL valid on
PostgreSQL 16 and 18.

`0010_risk-policy-foundation.sql` (FIX-RISK-001, owner `trust-risk`) creates the five Wave 1 tables
of the `risk` schema: `risk.policy_definitions` (one row per declared policy name, with the
per-policy version counter and the activation guard), `risk.policy_versions` (scope columns fixed at
creation, effective window, ADR-0010 PE-12 state, the number `version_number` with its generated
label `policy_version` = `v<n>`, and `version` for expected-version updates),
`risk.policy_conditions` (a version's parameter values, governed placeholders stored as themselves),
`risk.policy_decisions` (append-only decision records with a unique `operation_id` and a composite
foreign key to the one version they name) and `risk.retention_holds` (legal and claim holds on a
subject reference). It adds their named `CHECK` and unique constraints, the indexes the requirement
lists, foreign keys inside `risk` only, a table comment with each table's Data Architecture section
9 class, and `risk`'s own trigger functions: `reject_delete` (no `DELETE` or `TRUNCATE` on any of
the five tables), `guard_policy_version_update` (content fixed once a version leaves `DRAFT`, never
back to `DRAFT`, the approval written once, and after activation only a shortening of
`effective_to`), `guard_policy_condition_write` (values written only while their version is
`DRAFT`), `guard_policy_definition_update`, `reject_append_only_change` (decisions),
`guard_retention_hold_update` (placement fixed, and the release record fixed while a hold stays
`RELEASED`) and `guard_exclusive_active` (which leaves an `ACTIVE` row with no `effective_from` to
`policy_versions_active_check`).
Every guard raises SQLSTATE `23514` (`23P01` for the exclusive-activation guard) with a constraint
name of its own, so the transaction runner reports `DATABASE_CONSTRAINT_VIOLATION` with that name on
the internal cause. No policy definition, version, value or decision row is created by this or any
later migration or seed (ADR-0010 PE-21; the architecture rule `ARCH_POLICY_BACKDOOR_WRITE`). Rows
are written only by the Trust & Risk repositories.

**One extension, `btree_gist` (FIX-FUL-002 Part B, lead ruling 8).** `CREATE EXTENSION IF NOT EXISTS btree_gist` is the one extension form `db:validate` certifies, for the technician calendar's exclusion constraint (0047). Every other extension stays unclassified.

**No extension otherwise (FIX-RISK-001 D7).** "At most one `ACTIVE` version per policy and exact scope at any
instant" (ADR-0010 PE-7(a)) is a locked check in the trigger `risk.guard_exclusive_active()`, not an
exclusion constraint, so `0010` needs no `btree_gist` and no extension at all: `CREATE EXTENSION` is
unclassified in `db:validate`, an extension is database-wide and outside the owner model, and an
exclusion constraint with `=` treats null scope columns as distinct. The trigger first increments
`activation_guard` on the definition row, which serialises every activation of one policy, then
looks for another `ACTIVE` version whose five scope columns are `IS NOT DISTINCT FROM` the new row's
and whose half-open `tstzrange` overlaps. Under READ COMMITTED a second writer waits and its check
sees the committed first version; under REPEATABLE READ or SERIALIZABLE its update fails with
`40001`, the retryable `DATABASE_SERIALIZATION_FAILURE`. Every trigger function names its tables
schema-qualified and sets no `search_path`, because it runs inside the runner's empty
`search_path`. Only SQL valid on PostgreSQL 16 and 18 (core `tstzrange`, stored generated columns,
PL/pgSQL).

`0011_platform-retention.sql` (FIX-DATA-007, owner `platform`) is the storage side of the retention
registry and the scheduled expiry job; expand only, and it deletes no row. It adds three partial
indexes that bound every expiry scan: `idempotency_records_http_unexpired_idx` (`created_at` of
`http:` records with a null `expires_at`, the records written before FIX-DATA-007),
`outbox_events_published_idx` (`published_at` of delivered outbox rows; unpublished and parked rows
are outside it and never expire) and `job_failures_resolved_idx` (`resolved_at` of resolved failure
records). It adds `platform.job_failures.resolved_at`, set when a record is resolved and cleared
when the job fails again, and backfills it with the migration time for records already resolved, so
none of them expires before one year after the migration. Resolved failure records are then deleted
one year after `resolved_at` by the retention expiry job of `fixora-worker` (FD-14 statement 8;
irreversible). It creates `platform.scheduled_jobs`, one row per scheduled job of the worker (the run
lease and the last run's start, end, outcome, per-class summary and correlation), written only by
`@fixora/platform-scheduler` and overwritten on every run. The windows live only in the registry of
`@fixora/platform-retention`, never in SQL. It uses only SQL valid on PostgreSQL 16 and 18.

`0012_identity-invariants.sql` (FIX-ID-003, owner `customer-identity`) is the database backstop of
the Customer & Identity state machines and invariants; expand only, with no new table, column or
row. Trigger functions, each raising SQLSTATE `23514` with a constraint name of its own:
`identity.users_status_guard()` (`users_status_transition_check`: an account is inserted as
`PENDING_VERIFICATION` and changes status only along the FIX-ID-003 D1 pairs; a same-status update
passes), `identity.household_invitations_status_guard()`
(`household_invitations_status_transition_check`: inserted as `CREATED`, changed only along the D1
pairs), `identity.lifecycle_end_guard()` with the end column and the constraint as trigger
arguments (`household_members_lifecycle_check`, `property_access_grants_lifecycle_check`,
`role_assignments_lifecycle_check`: a row is inserted active, its end time, once set, never
changes, and `DELETE` and `TRUNCATE` are refused), `identity.household_members_transition_guard()`
(`household_members_transition_check`: a membership ends only once its account is `CLOSED`; the
household role moves only `member -> owner`, on an active row, never for a `CLOSED` account),
`identity.household_owner_check()` (`household_members_owner_check`, after each inserted or updated
membership and under the household-row lock: a household with active members keeps an active
owner, ADR-0012 R20),
`identity.marketing_consent_guard()` (`communication_preferences_marketing_consent_check`: a
marketing preference is enabled only while the user's account marketing consent is `GRANTED`) and
`identity.marketing_withdrawal_disable()` (after a `WITHDRAWN` marketing consent record, at any
scope, every enabled marketing preference of the user is disabled in the same transaction; no
backstop ever refuses a consent withdrawal); both marketing triggers lock the user row first, so
an enable and a withdrawal on any path serialise. `identity.is_marketing_topic(text)` is the one place
that says which preference topics are marketing channels. The status triggers let a value outside
the closed set pass, so the `0006` closed-set `CHECK`s still name it. It reuses
`identity.reject_append_only_change()` as a `BEFORE UPDATE` trigger on
`identity.auth_identity_references` (a verified mapping never moves) and adds two named `CHECK`s:
`role_assignments_scope_type_organization_check` (no `organization` assignment until
`OrganizationMembership` exists) and `household_invitations_timestamps_check` (`sent_at` set from
`SENT` on, `accepted_at` and `accepted_by_user_id` set exactly when `ACCEPTED`, `revoked_at`
exactly when `REVOKED`). It uses only SQL valid on PostgreSQL 16 and 18.

`0013_risk-lifecycle-guards.sql` (FIX-RISK-003, owner `trust-risk`) is the database side of the
Trust & Risk lifecycles; expand only, with no table, column or row.
`risk.guard_policy_version_transition()` (trigger `policy_versions_guard_edge`, `BEFORE UPDATE OF
state`) admits a changed state of
`risk.policy_versions` only along the ADR-0010 PE-12 pairs `DRAFT -> VALIDATED -> APPROVED ->
ACTIVE -> RETIRED` and the abandonment of a `DRAFT`, `VALIDATED` or `APPROVED` version to
`RETIRED`; any other change is refused with the constraint name `policy_versions_transition_check`,
so a `RETIRED` version is never reactivated. The trigger sorts between the `0010` content guard and
the exclusive-activation guard, so the content refusals are still the ones observed and an illegal
pair is refused before `activation_guard` is bumped. The named check
`policy_versions_approval_present_check` keeps an `APPROVED` or `ACTIVE` version from lacking its
approval (PE-19); no version row exists in any environment (PE-21), so it is validated at once.
`risk.guard_retention_hold_transition()` (trigger `retention_holds_released_terminal`) refuses any
state change of a `RELEASED` hold with the constraint name of the same name, so a release record is
never cleared. Both guards raise SQLSTATE `23514` and are the second refusal: the Trust & Risk
domain refuses an illegal transition first with its own code. It uses only SQL valid on PostgreSQL
16 and 18.

`0014_home-fact-lifecycle.sql` (FIX-HOME-003, owner `home-intelligence`) adds the fact status
`REPORTED`, the initial (source, status) pairs and the user-only confirmation check on
`home.fact_provenance`, the unique partial index `facts_one_current_key` (one current fact per
subject and attribute, `NULLS NOT DISTINCT`, replacing `facts_current_subject_attribute_idx`), the
append-only `home.fact_disputes`, a replaced `home.facts_guard()` (in-place moves only to `DISPUTED`
with its dispute row or to `SUPERSEDED`, a final `SUPERSEDED`, a successor of the same subject and
attribute never weaker than a confirmed predecessor), one successor per fact
(`fact_provenance_supersedes_fact_id_key`), two deferred constraint triggers checked at commit (a
fact moved to `SUPERSEDED` has its successor; a dispute row's fact has moved to `DISPUTED`) and `home.properties_guard()` (status changes
`DRAFT -> ACTIVE`, `DRAFT -> ARCHIVED`, `ACTIVE -> ARCHIVED` only), each refusal a named check
violation; forward only, SQL valid on PostgreSQL 16 and 18.

`0015_identity-application.sql` (FIX-ID-002, owner `customer-identity`; decision D12) is expand
only. It adds `identity.terms_acceptances.document_type` (which document a terms acceptance is
for, a key in the `0006` grammar, `terms_acceptances_document_type_check`), whose `DEFAULT
'terms_of_service'` only fills a row that may already exist and is dropped in the same file, so
every later acceptance names its document; and the index `(user_id, document_type, seq)`. It
inserts the twenty-three `identity.permissions` rows FIX-ID-002 declares (ADR-0012 R11), each with
its resource type (none, `household`, `property` or `user`), with `recovery_allowed` (R18) on
`account.close` and `consent.withdraw` only, and no `identity.role_permissions` row (FIX-ID-005
seeds the matrix). It adds no table or function, so the shared drop lists are unchanged, and uses
only SQL valid on PostgreSQL 16 and 18.

`0016_identity-home-permissions.sql` (FIX-HOME-002, owner `customer-identity`; decisions D2 and
D3) is expand only. It inserts the eight `identity.permissions` rows Home Intelligence declares
(ADR-0012 R11, R17: `property.list` with no resource type, `property.create` bound to `household`,
`property.read`, `property.update`, `property.activate`, `property.archive`, `equipment.write` and
`fact.dispute` bound to `property`; none with the R18 mark) and one `identity.role_permissions` row
linking `platform_admin` to each (R17 (b)). No other role is linked, and no household-role grant is
stored: FIX-ID-005 defines that storage (the plan's input I-1). It adds no table, function or index,
so the shared drop lists are unchanged, and uses only SQL valid on PostgreSQL 16 and 18.

`0017_home-geography.sql` (FIX-HOME-006, owner `home-intelligence`; decisions D1 to D3, D10 and
D13) adds `home.markets`, `home.service_regions`, `home.service_region_postal_codes` (the ZIP
coverage; a ZIP in at most one region), the append-only `home.service_region_coverage_versions`
(reusing `home.reject_append_only_change()`), `home.communities` and `home.waitlist_entries`, the
nullable `home.properties.market_id` with its index (no backfill), and seeds one placeholder market,
service region (closed, no coverage) and community under fixed ids. Every constraint is named and
the SQL is valid on PostgreSQL 16 and 18. The shared drop list gains the five new tables first and
`home.markets` after `home.properties`, which references it.

`0018_identity-home-geography-permissions.sql` (FIX-HOME-006, owner `customer-identity`; ADR-0012
R11) is expand only: seven `identity.permissions` rows with no resource type and their
`identity.role_permissions` links, `homeowner` to `serviceability.check`, `waitlist.join`,
`waitlist.leave` and `waitlist.read`, `platform_admin` to all seven.

`0019_identity-authorization-matrix.sql` (FIX-ID-005, owner `customer-identity`; ADR-0012 R11 to
R13, R16, R17) is expand only: the reference table `identity.household_role_permissions`
(`household_role` to `permission_id`, primary key on both, an index on `permission_id`; the storage
FIX-HOME-002 input I-1 waited for), and the seed links of the authorization matrix: `homeowner` to
the eleven FIX-ID-002 self-service keys and `property.list`, `platform_admin` to the seven
privileged identity keys, household role `owner` to eleven household and property keys and `member`
to six. `ON CONFLICT DO NOTHING` throughout. The shared drop list gains the table before
`identity.role_assignments`, ahead of the permissions and household roles it references. A parallel
lane that lands `0019` first renumbers this unapplied file at merge.

`0020_identity-risk-permissions.sql` (FIX-RISK-005, owner `customer-identity`; ADR-0012 R11, R12,
R17) is expand only: the ten Trust & Risk `identity.permissions` rows with their resource types
(`policy_version`, `policy_decision`, `retention_hold` or none) and their `identity.role_permissions`
links, `platform_admin` to all ten and no other role to any. The migration ledger is 20 after it.

`0022_outbox-redispatch.sql` (FIX-EVT-003B, owner `platform`) is expand only: the nullable delivery
column `platform.outbox_events.redispatch_settled_at` (set by the worker's redispatch sweep, see
`apps/worker/README.md`), a partial index over the published rows not yet settled, and a backfill that
settles rows already published with their own `published_at`. The immutability trigger names only the
fourteen event columns, so it is unchanged. No retention class of its own (the column lives with its
row, class `delivered-outbox-event`). The migration ledger is 22 after it.

### Connection pools (FIX-HOME-006 D7; ADR-0011 P1 to P3)

`createDatabase({ config, logger, pool })` takes an optional size and acquire bound
(`src/pools.ts`). `REQUEST_POOL_SETTINGS` (`max` 10, the `pg` default made explicit, no acquire bound:
the request deadline bounds a request) serves request and job transactions; `DECISION_POOL_SETTINGS`
(`max` 5, `acquireTimeoutMs` 2000) serves the cross-domain reads a caller makes while it holds a
request connection, so no code waits on the pool it holds (P1). A decision-pool acquire timeout
rejects with `DATABASE_UNAVAILABLE`, which the calling port maps to its own retryable code. The
rationale is in `src/pools.ts`; the values are constants, not environment variables.

### The ledger

`platform.schema_versions` (named and placed by Initial Deployment Specification section 10) is
bootstrapped by the runner, idempotently and under the lock, as `CREATE SCHEMA IF NOT EXISTS
"platform"` followed by:

```sql
CREATE TABLE IF NOT EXISTS "platform"."schema_versions" (
  version    integer     PRIMARY KEY,
  name       text        NOT NULL,
  checksum   text        NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT now()
);
```

Nothing else is persisted: duration and the runtime identity of a run belong to the log, not to
the migration-state ledger, and there is no success, dirty or lock column because a row is
inserted in the same transaction as its migration, so a failed migration leaves no row and no
dirty state can exist. The ledger records successes only. `--plan` never bootstraps it: on a
database without a ledger the plan simply lists every migration as pending.

### The lock

One session-level PostgreSQL advisory lock, `pg_try_advisory_lock(k1, k2)`, taken on the one
dedicated connection a run uses for everything and released with `pg_advisory_unlock` in a
`finally`; because it is session level, the server releases it by itself if the process dies, so a
crashed runner never leaves a stale lock and no timeout has to be invented. The keys are derived,
not chosen: the first eight bytes of the SHA-256 digest of the namespace
`fixora.platform.schema_versions`, read as two big-endian signed 32-bit integers
(`223420008`, `1213066210`); the derivation is pinned by a unit test. Try-lock, never wait: a
second runner fails at once with `DATABASE_MIGRATION_LOCKED` and the caller decides whether to run
again. A connection whose unlock cannot be confirmed is destroyed rather than returned to the
pool, so a pooled session can never come back holding the lock.

### Transactions and failure

Each migration runs as `BEGIN`, the whole file, the ledger `INSERT`, `COMMIT`. A failure issues
`ROLLBACK`, raises `DATABASE_MIGRATION_FAILED` naming the version and file, and stops the run:
migrations committed earlier in the same run stand, the failing one leaves no trace, and a rerun
after the unapplied file is fixed continues from the right version. When the connection is lost
during a `COMMIT`, the migration may or may not have been applied: the run stops with
`DATABASE_COMMIT_UNKNOWN`, exits 1 and never says it was rolled back. `pnpm db:migrate -- --plan`
then reads the ledger and shows whether it is still pending. While the server still holds the lost
session, the plan answers `DATABASE_MIGRATION_LOCKED`: wait and run it again. A rerun is safe, because
a migration and its ledger row commit together. If unsupported SQL reaches
PostgreSQL, this rollback is the safety boundary. No statement, transaction or lock timeout is set
and nothing retries.

### Static validation

The scanner is lexical and conservative, not a PostgreSQL parser. It blanks comments (nested
block comments included), string literals, escape strings and dollar-quoted bodies so a keyword
inside them can never be a false positive, keeps quoted identifiers, splits on `;` outside quoted
identifiers, and applies closed rule sets to the leading keywords of each statement. A statement
that matches no recognised form is `MIGRATION_STATEMENT_UNCLASSIFIED`: not certified, never
silently passed. Human review of every migration remains required; runtime cross-domain table
writes are FIX-DATA-003's to enforce.

| Rule                                 | Finding                              |
| ------------------------------------ | ------------------------------------ |
| entry not `NNNN_<slug>.sql`          | `MIGRATION_FILE_NAME_INVALID`        |
| unreadable, not a regular file       | `MIGRATION_FILE_UNREADABLE`          |
| no statement                         | `MIGRATION_FILE_EMPTY`               |
| two files with one version           | `MIGRATION_VERSION_DUPLICATE`        |
| versions not contiguous from `0001`  | `MIGRATION_VERSION_GAP`              |
| unterminated string, comment, quote  | `MIGRATION_SQL_UNTERMINATED`         |
| forbidden statement (below)          | `MIGRATION_STATEMENT_FORBIDDEN`      |
| destructive statement (below)        | `MIGRATION_STATEMENT_DESTRUCTIVE`    |
| unrecognised statement               | `MIGRATION_STATEMENT_UNCLASSIFIED`   |
| schema outside the approved fourteen | `MIGRATION_SCHEMA_UNAPPROVED`        |
| `public` as a target                 | `MIGRATION_TARGET_PUBLIC`            |
| recognised target not qualified      | `MIGRATION_TARGET_UNQUALIFIED`       |
| no `-- owner:` line                  | `MIGRATION_OWNER_MISSING`            |
| owner not `platform` or a domain     | `MIGRATION_OWNER_UNKNOWN`            |
| target outside the owner's schema    | `MIGRATION_TARGET_FOREIGN_SCHEMA`    |
| another approved schema named        | `MIGRATION_FOREIGN_SCHEMA_REFERENCE` |

Forbidden (the runner owns transactions; these cannot run in a transaction block or change the
session): `BEGIN`, `START TRANSACTION`, `COMMIT`, `END`, `ROLLBACK`, `ABORT`, `SAVEPOINT`,
`RELEASE`, `PREPARE TRANSACTION`; `VACUUM`; `CREATE`, `DROP` or `ALTER` `DATABASE` or
`TABLESPACE`; `ALTER SYSTEM`; `REINDEX`; anything `CONCURRENTLY`; `COPY`; `SET` or `RESET` of
`search_path`, `ROLE` or `SESSION AUTHORIZATION`; a psql meta-command line. Non-transactional
migrations are not supported (finding M6).

Destructive, failing closed with no override header, flag, prompt or bypass (Constitution section
7.8; finding M7): `DROP TABLE`, `DROP SCHEMA`, `DROP TYPE`, `DROP DOMAIN`, `DROP SEQUENCE`,
`TRUNCATE`, `DELETE`, and `ALTER TABLE ... DROP` of a column (`DROP CONSTRAINT`, `DROP DEFAULT`,
`DROP NOT NULL`, `DROP IDENTITY` and `DROP EXPRESSION` are data-preserving and pass). Rejecting
`DELETE` is a conservative current safeguard of FIX-DATA-002, not a permanent architecture rule: a
future requirement that owns the operational-planning artifact for a controlled contract step
extends the rule set.

Recognised forms, whose target must be `<approved schema>.<name>` (`CREATE SCHEMA` and
`COMMENT ON SCHEMA` take an approved schema name): `CREATE [UNLOGGED] TABLE`, `ALTER TABLE`
(except `SET SCHEMA`), `CREATE [UNIQUE] INDEX ... ON`, `DROP INDEX`, `CREATE [OR REPLACE] VIEW`,
`CREATE MATERIALIZED VIEW`, `DROP [MATERIALIZED] VIEW`, `CREATE SEQUENCE`, `ALTER SEQUENCE`,
`CREATE TYPE`, `ALTER TYPE`, `CREATE [OR REPLACE] FUNCTION | PROCEDURE`, `DROP FUNCTION |
PROCEDURE`, `CREATE [OR REPLACE] [CONSTRAINT] TRIGGER ... ON`, `DROP TRIGGER ... ON`, `CREATE |
ALTER | DROP POLICY ... ON`, `COMMENT ON` a table, column, index, view, sequence, type, function,
procedure, trigger or policy, `INSERT INTO`, `UPDATE`, and `SET` of any other setting. Bare
identifiers fold to lower case as PostgreSQL does; quoted identifiers are taken verbatim. The
owning requirement that first needs another form extends this list in its own change.

The owner rule (FIX-ID-001 D2) applies to every owner, `platform` included. A file without
exactly one `-- owner:` line among its leading comments is `MIGRATION_OWNER_MISSING` or
`MIGRATION_OWNER_UNKNOWN`, as is an owner that is neither `platform` nor an approved domain
package. Every recognised target must be in the owner's schema, and `CREATE SCHEMA` and `COMMENT
ON SCHEMA` are the `platform` baseline's alone (`MIGRATION_TARGET_FOREIGN_SCHEMA`); so a
`home-intelligence` file inserting into `identity.roles` is refused. A qualified name anywhere else
in a statement whose first part is another approved schema is
`MIGRATION_FOREIGN_SCHEMA_REFERENCE`, whether it follows `REFERENCES`, `EXECUTE FUNCTION`, `FROM`,
`JOIN` or `USING` or stands in a type position: a migration names nothing outside its owner's
schema (Data Architecture section 10; no cross-schema foreign key), which is stricter than the
keyword list of `ARCH_DOMAIN_FOREIGN_SCHEMA_REFERENCE` for domain code. So a domain's append-only
trigger calls its own function, never `platform.audit_events_append_only()`. The rule is lexical,
not a parser: dollar-quoted function and trigger bodies stay masked, so SQL inside them, and SQL
built at run time inside them, is covered by human review only.

### Drift

Before anything is applied, the ledger is compared with the files. Any of these is
`DATABASE_MIGRATION_DRIFT` and nothing is applied: an applied version whose file checksum differs
(`MIGRATION_CHECKSUM_MISMATCH`), a ledger version above the repository's highest version
(`MIGRATION_DATABASE_AHEAD`, the repository is behind the database), a ledger version within the
repository's range with no file (`MIGRATION_APPLIED_UNKNOWN`), and a file below the ledger's
highest version with no row (`MIGRATION_LEDGER_GAP`). Recovery is never an edit of an applied
file: it is a forward migration, or, for a database ahead of the checkout, deploying the
repository state that carries the applied migrations.

### Logging

Through a child of the injected logger bound with `component: platform-database`. Operations:
`database.migrate.validate`, `database.migrate.lock`, `database.migrate.plan`,
`database.migrate.apply` (one `info` line per applied migration with `migration_version`,
`migration_name`, `checksum`, `duration_ms`) and `database.migrate.run` (the summary with
`result` `ok` or `no-op`, `ledger_version`, `applied_count`, `pending_count`, `applied_versions`,
`duration_ms`). Every failure is an `error` line through `describeError` with `error_code`; the
plan is an `info` line with `pending_versions` and `ledger_present`. Never logged, by construction
and by test: the connection URL or its user-info, credentials, SQL bodies, SQL parameters, row
data and raw driver error text. A finding quotes at most the leading three words of a statement.

## The migration gate (FIX-DEP-007)

Railway starts `fixora-api`, `fixora-worker` and `fixora-ai-worker` in parallel when a commit
touches their shared paths, and only the API runs the pre-deploy migration step; a worker built for
migration `0006` could otherwise start before `0006` is applied (finding M13). The gate closes that
gap without a new deployable or credential (FIX-DEP-007 D4):

- `awaitMigrations({ waitMs, intervalMs?, signal? })` reads the migration files bundled in the
  build (`migrations/`, part of the package `files`) and the ledger (`readLedger`; no lock, no
  ledger bootstrap, no write; a missing ledger counts as every version pending). It resolves when
  every bundled version is in the ledger, and logs one `info` line `database migrations current`
  with `ledger_version` and `bundled_version` (`0005` style) and `waited_ms`.
- While any bundled version is pending it logs `database migrations pending; waiting for the
release step` once, re-reads every `intervalMs` (5 s by default) and, once `waitMs` has passed,
  makes one last read at the deadline and rejects with `DATABASE_MIGRATION_PENDING`;
  `details.pending_versions` lists the pending versions and nothing else. Aborting `signal` ends
  the wait at once with the same error and no further read. `waitMs: 0` reads once.
- A ledger **ahead** of the build (an older build after a migration) passes with one `warn` line
  naming `ahead_versions`; that tolerance holds for Development and Staging, and its acceptance for
  Production is FIX-DEP-008's (finding M5). Checksum drift stays the runner's
  (`DATABASE_MIGRATION_DRIFT`); an unreadable bundled set is `DATABASE_MIGRATION_INVALID` and an
  unreadable ledger `DATABASE_UNAVAILABLE`.
- Callers: `fixora-worker` and `fixora-ai-worker` after `assertSchemas()`, with `waitMs: 240_000`
  and `intervalMs: 5_000` (inside the worker's 300 s health-check window) and their stop signal
  (Railway's SIGTERM when a newer deployment replaces them); `fixora-api` with `waitMs: 0`, a
  fail-closed check that its own pre-deploy step ran. A refusal fails the process start, which is
  logged as `<service> failed to start` with the error code, and Railway restarts the process. The
  wait and the interval are engineering values, not founder thresholds.

## Errors

| Code                             | Category   | Status | Retryable | Raised when                                                                                                                                                         |
| -------------------------------- | ---------- | ------ | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_UNAVAILABLE`           | `INTERNAL` | 503    | yes       | a connection could not be obtained, a probe, catalog, lock or ledger query failed, or close failed (FIX-DATA-001)                                                   |
| `DATABASE_PROVISIONING_FAILED`   | `INTERNAL` | 500    | no        | the baseline transaction of `provisionSchemas()` failed and was rolled back (FIX-DATA-001)                                                                          |
| `DATABASE_SCHEMA_MISSING`        | `INTERNAL` | 503    | no        | `assertSchemas()` found an approved schema absent; `details.missing` names them (FIX-DATA-001)                                                                      |
| `DATABASE_MIGRATION_INVALID`     | `INTERNAL` | 500    | no        | static validation failed; `details.findings` lists the `MIGRATION_*` findings with file names (FIX-DATA-002)                                                        |
| `DATABASE_MIGRATION_DRIFT`       | `INTERNAL` | 500    | no        | the ledger and the files disagree; nothing was applied; `details.findings` lists the drift (FIX-DATA-002)                                                           |
| `DATABASE_MIGRATION_LOCKED`      | `INTERNAL` | 503    | yes       | another session holds the migration lock; nothing was changed (FIX-DATA-002)                                                                                        |
| `DATABASE_MIGRATION_FAILED`      | `INTERNAL` | 500    | no        | one migration's transaction, or the ledger bootstrap, failed and was rolled back; `details.version`, `details.name` (FIX-DATA-002)                                  |
| `DATABASE_MIGRATION_PENDING`     | `INTERNAL` | 503    | yes       | the migration gate found a bundled migration missing from the ledger after its wait, or its stop signal fired; `details.pending_versions` (FIX-DEP-007)             |
| `DATABASE_STATEMENT_FAILED`      | `INTERNAL` | 500    | no        | PostgreSQL rejected a statement inside a transaction and no more specific definition applies; no `details` (FIX-DATA-003)                                           |
| `DATABASE_CONSTRAINT_VIOLATION`  | `INTERNAL` | 500    | no        | a statement violated a constraint (SQLSTATE class 23); the owning requirement translates an expected conflict; no `details` (FIX-DATA-003)                          |
| `DATABASE_SERIALIZATION_FAILURE` | `INTERNAL` | 503    | yes       | PostgreSQL rolled the transaction back for a concurrency reason (40001, 40P01); the whole unit of work may be retried, nothing here retries (FIX-DATA-003)          |
| `DATABASE_COMMIT_UNKNOWN`        | `INTERNAL` | 500    | no        | the reply to `COMMIT` never arrived: an ambiguous outcome, neither a known rollback nor a known commit; never retried automatically; reconcile first (FIX-DATA-003) |

The FIX-DATA-001 definitions are exported together as `DATABASE_ERRORS`, the FIX-DATA-002 ones and
FIX-DEP-007's `DATABASE_MIGRATION_PENDING` as `MIGRATION_ERRORS` and the FIX-DATA-003 ones as `TRANSACTION_ERRORS`, for a bootstrap's or tool's
catalog. The driver error stays on
`AppError.cause` for the server-side log path of FIX-PLAT-002, which by decision never serialises
it; it never reaches a message, `details`, a log line or a client. The taxonomy has no
infrastructure category, so `INTERNAL` is used; that extends the FIX-PLAT-003 finding R2 and is
recorded, not resolved (D6). A missing or malformed configuration of a migration run is the
`CONFIG_*` failure of `@fixora/platform-config`, printed value-free on standard error. Using the
handle after `close()`, or constructing it with something other than the loaded section and a
`Logger`, is a programming error and a `TypeError`.

## Testing

```text
pnpm --filter @fixora/platform-database test                         # unit, hermetic
DATABASE_URL=postgres://... pnpm --filter @fixora/platform-database test:integration
```

Unit tests replace the driver with an in-memory fake that understands the statements this package
issues (the baseline, verification, ping, the advisory lock, the ledger, the transaction protocol)
and records any other statement as applied SQL, keeping transaction semantics and emulating
PostgreSQL's aborted-transaction and dead-session behaviour, so provisioning, migration ordering,
per-migration rollback, drift, locking, the scanner's rule sets, file discovery, checksums, the
CLI's exit codes, every transaction path (commit, rollback, the swallowed failure, the in-flight
statement, the sealed handle, every SQLSTATE mapping, the deterministic commit-unknown path, the
discard matrix) and the absence of leaks are proven without a server. The fake, the driver seam
and the test administration are internal, never exported.

The integration suites run against **a dedicated test database** named by `DATABASE_URL` and fail
closed: no variable, an invalid URL or an unreachable server fails a suite, never skips it. Their
destructive steps are guarded explicitly: an approved schema may be dropped only when it carries
the suites' own marker as its PostgreSQL comment, which a suite writes after creating it; the
migration ledger and the probe sequence the migration suite creates are dropped only inside a
marked `platform` schema; any approved schema found without the marker stops a run before anything
is touched; the refusals are themselves tested. Nothing is inferred from the database name,
`DROP SCHEMA` is never `CASCADE`, no database is ever created or dropped, and no schema outside the
approved fourteen is touched. The three suites share that one database, so the integration
configuration runs test files one at a time. The transaction suite (FIX-DATA-003) creates two
probe tables from a closed name set (`service.data003_probe_state`,
`platform.data003_probe_outbox`) through the guarded test administration, inside marked schemas
only and never through a migration, and drops them at the end (the other two suites drop a
leftover pair the same guarded way before they start); with them it proves: a domain row and a
platform row commit together and the callback's value returns; a throwing callback rolls both
back and the thrown value propagates unchanged; a unique violation is normalised with its
metadata kept internal and no key value anywhere; a swallowed violation is never committed; a
further statement after a failure hits the aborted transaction; an escaped handle is unusable and
the pool stays healthy; an unqualified name fails, a qualified one succeeds, and the setting is
gone from the same pooled session afterwards; `rowCount` answers an expected-version update; two
transactions contending with `FOR UPDATE` both commit in lock order; a deliberate deadlock yields
exactly one retryable `DATABASE_SERIALIZATION_FAILURE` and one commit; `jsonParam` round-trips
`jsonb` for a nested object, an array, a string and the JSON null; objects and a `SecretValue` are
refused before any statement is sent; an unreachable server, no leaks, the fail-closed guard for
probe tables, and a cleanup that leaves everything else untouched. The commit-unknown path is
exercised deterministically by the unit suite only. The migration suite proves: a fresh database, a
non-mutating plan, a fresh apply of `0001`, a no-op rerun with an unchanged ledger row,
`provisionSchemas()` changing nothing afterwards, ordered application of probe migrations, a
failing migration rolled back with no ledger row, a held lock refused with nothing changed, two
concurrent runners with exactly one applier, drift for an edited file, a ledger ahead, a corrupted
checksum and a ledger gap, an unreachable server, no leaks in any log line, and a cleanup that
removes only what the suite created. The audit suite of `@fixora/platform-audit` (FIX-SEC-003)
uses the same database and marker through this package's public API only, removes the audit
table, function and its probe table before dropping the marked schemas, and runs on its own rather
than concurrently with these suites. No CI pipeline exists yet; FIX-DEP-006 wires a PostgreSQL
service for `pnpm test:integration` and `pnpm db:validate` into it.

### The `./testing` entry (FIX-EVT-004)

`@fixora/platform-database/testing` is the one implementation of that guarded test administration
for every package whose integration suite needs the dedicated database, so no suite copies it
again: `createDatabaseTestAdmin(database, { migrations, probeTables, tables, functions })` returns
`assertDedicated`, `setUp` (provision the fourteen schemas, mark them, apply the given migration
SQL in order, create the declared probe tables), `tearDown` (drop the probe tables, the declared
tables and functions, a leftover ledger, then the marked schemas; the marker is asserted before
every drop, never `CASCADE`, only declared objects) and `rows`; `migrationSql(fileName)` reads a
migration this package owns. Names must be `<approved schema>.<name>` in lower case. The entry is
test-only by contract: the shared lint preset refuses it outside test files. It uses only this
package's public API, never the driver, except for `applyBundledMigrations: true` (FIX-DEP-007
D4): `setUp` then applies every bundled migration through this package's own runner on the
handle's pool (the runner itself stays unexported), so the ledger holds them and the migration
gate passes; it needs a handle from `createDatabase`, excludes `migrations`, and the suite still
declares the tables and functions the set creates for `tearDown`. Those are one shared pair of
constants, `BUNDLED_MIGRATION_TABLES` and `BUNDLED_MIGRATION_FUNCTIONS`, in drop order (a
referencing table before the table it references), so a migration that adds a table changes the
constants and no suite (FIX-ID-001 D14); the migration-gate suite holds them equal to the catalogue
after the bundled set is applied, and proves that `migrate --plan` then finds nothing pending and
no drift. The `fixora-api`,
`fixora-worker` and `fixora-ai-worker` bootstrap suites use it. The audit, outbox and idempotency suites all use it; `setUp` and `tearDown` refuse before
touching anything when an existing approved schema lacks the marker.

A function is named by its signature: `<schema>.<name>()`, or with its argument types, such as
`identity.is_marketing_topic(text)` (FIX-ID-003).

**One domain per transaction (ADR-0011 T1; FIX-ID-002 D15).** `recordTransactionWrites(database)`
returns the same `Database` whose `transaction` records the tables each committed transaction
wrote: it reads `pg_catalog.pg_stat_xact_user_tables` on that transaction before `fn` runs and
again after it resolves, before the commit, and keeps every table whose inserted, updated or
deleted tuples grew, rows written by triggers included (the start reading is needed because, since
PostgreSQL 15, the view also holds counts of earlier transactions on the connection that the
backend has not reported yet). A transaction that rolled back records nothing; `writes` lists one
entry per transaction, `clearWrites()` forgets them. `assertSingleDomainWrites(writes, { domain? })`
throws unless each transaction wrote at most one domain schema plus only `T1_PLATFORM_TABLES`
(`platform.audit_events`, `platform.idempotency_records`, `platform.outbox_events`; processed-event
markers live in the idempotency table). Every command and consumer integration test runs its unit
of work through the wrapper and asserts it; `src/testing.integration.test.ts` proves the helper on
PostgreSQL. The `apps/api` identity suites (FIX-ID-002) wrap the database the server runs on, so
the recorded transaction is the whole HTTP request: the command's rows, its audit row and the
FIX-API-003 idempotency record. `TRUNCATE` is not counted by the view and is never a command's write.

## Boundaries and hand-offs

- Consumed only through its entry point; the workspace validator and the architecture suite
  enforce the package contract. It imports no domain (`ARCH_FOUNDATION_DOMAIN_IMPORT`) and no web
  client may import it (`ARCH_CLIENT_DATABASE_IMPORT`).
- **Technology decision (FIX-DATA-001, FIX-DATA-002, FIX-DATA-003; no ADR).** `pg` is the
  replaceable driver; migrations are plain SQL files applied by this repository-owned runner over
  the `pg` seam; the query and transaction layer is plain parameterised SQL through a
  repository-owned transaction wrapper over that same seam. No migration framework, ORM or query
  builder was adopted, and the SQL files stay portable to any tool. An ADR becomes necessary the
  moment a later choice gives domains a query builder or ORM, or couples migrations to one,
  because that would supersede FIX-DATA-001 S-2, FIX-DATA-002 S-3 and FIX-DATA-003 S2.
- **FIX-DATA-003** delivered the transaction foundation, statement-level error normalisation, the
  repository convention and the static foreign-schema guard; concrete repositories are the
  domains' (FIX-ID-001 first), the outbox, audit, idempotency and policy tables and their
  migrations are FIX-EVT-002's, FIX-SEC-003's, FIX-API-003's and FIX-PLAT-006's, the
  expected-version convention is FIX-API-004's, and the internal driver seam (extended with a row
  count, a command tag and a driver-neutral statement error) is still not a public contract.
- Tables of the `platform` schema belong to their owners and arrive as migrations `0002` onwards
  under this framework: audit FIX-SEC-003 (delivered as `0002`, `platform.audit_events`), outbox FIX-EVT-002 (delivered as `0003`, `platform.outbox_events`), idempotency FIX-EVT-004 (delivered as `0004`, `platform.idempotency_records`), outbox dispatch FIX-EVT-003 (delivered as `0005`, the dispatch columns and `platform.job_failures`), retention FIX-DATA-007 (delivered as `0011`, `platform.scheduled_jobs`, `platform.job_failures.resolved_at` and the expiry indexes), the rest
  FIX-EVT-002 and FIX-EVT-003, idempotency FIX-API-003, feature flags
  FIX-PLAT-007. Policy definitions, versions, scopes, conditions and decisions are Trust & Risk
  tables in the `risk` schema (FIX-RISK-001), not `platform` tables; FIX-PLAT-006 provides the
  evaluation mechanism only.
  Domain tables belong to the domain foundations (FIX-ID-001 first). `configuration_values` and
  `job_failures` of Initial Deployment Specification section 10 have no named Wave 0 owner
  (findings D5, M10).
- Readiness endpoints: FIX-OBS-001. Railway resources, private networking and credentials:
  FIX-DEP-001 and FIX-DEP-002. CI wiring of `db:validate` and the integration suites: FIX-DEP-006.
  The pre-deploy `db:migrate -- --plan` and `db:migrate` step: FIX-DEP-007. Rollback interplay:
  FIX-DEP-008. Backups and restore drills: FIX-DATA-006, delivered as the restore drill
  `scripts/recovery/restore-drill.mjs` (it runs `migrate --plan`, never `migrate`, against its
  restored copy) and the runbooks `docs/runbooks/postgresql-restore.md` and
  `docs/runbooks/restore-drill.md`. Secret conventions and any dedicated
  migration credential: FIX-SEC-001 (finding M8).
- Column conventions of Data Architecture sections 5 and 6 (UUID identifiers, `created_at`,
  `updated_at`, explicit business timestamps) apply to the requirement that creates the first
  business table; the ledger's `timestamptz` decides nothing for business tables (finding M11).
  The transaction API inherits the driver's default type parsing: `int8` and `numeric` arrive as
  strings, `timestamptz` as a `Date` in the process time zone, `json` and `jsonb` parsed; no
  parser or time-zone policy exists (finding T8, extending D4).
