# @fixora/platform-database

The PostgreSQL system of record for the Fixora backend deployables: the `database` configuration
section, the registry of the fourteen approved logical schemas, a handle that provisions and
verifies that baseline over a replaceable driver, and the source-controlled migration set with
the runner behind `pnpm db:migrate` and `pnpm db:validate`. Created by **FIX-DATA-001**
(connection, baseline); migrations, ledger, lock and commands added by **FIX-DATA-002**; the fourth
package under `platform/`. Server-only and framework-neutral: it wires nothing.

| Item         | Value                                                                                                                                                                                                                                                                                                                                          |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Directory    | `platform/database` (Repository & Workspace Specification section 2); migrations in `platform/database/migrations/`                                                                                                                                                                                                                            |
| Entry point  | `@fixora/platform-database`; the commands run through the package scripts `db:validate` and `db:migrate` (root `pnpm db:validate`, `pnpm db:migrate`), never through the entry point                                                                                                                                                           |
| Preset       | `@fixora/tsconfig/node.json`: the driver runs on Node.js; never imported by a browser bundle (`ARCH_CLIENT_DATABASE_IMPORT`)                                                                                                                                                                                                                   |
| Dependencies | `pg` (the PostgreSQL driver) at runtime; `@fixora/platform-config` (`defineSection`, `SecretValue`, `loadServerConfig`), `@fixora/platform-errors` (`defineError`, `AppError`), `@fixora/platform-observability` (`Logger`, `describeError`, request context); Node.js `crypto`, `fs` and `util`; `@types/pg` and tooling in `devDependencies` |
| Authority    | Architecture Constitution sections 7 and 29; Day-4 section 10; Initial Deployment Specification sections 8 to 11, 25, 29, 30, 34, 36, 37 and 46; Data Architecture sections 3, 4, 27, 29 and 32; Deployment Manifest sections 7, 8, 10, 11, 14, 16 and 20; Repository & Workspace Specification sections 3, 9 and 14                           |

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
- **Validates** the migration set statically (`db:validate`, FIX-DATA-002): file names, unique and
  contiguous versions, readable non-empty files, checksums, approved `CREATE SCHEMA` targets, no
  `public` target, the closed forbidden and destructive statement sets, and conservative schema
  qualification of the recognised SQL forms. No database and no variable are needed.
- **Applies** migrations (`db:migrate`): one dedicated connection, one session-level advisory lock,
  the `platform.schema_versions` ledger, drift detection, then every pending migration in its own
  transaction together with its ledger row; `--plan` performs the connected check and applies
  nothing.
- **Closes** every connection.

It does not expose the pool or a client, a general query, a transaction, a repository, the
migration runner, the ledger, the lock, the validator or the CLI internals, or a timeout, and it
wires no bootstrap, endpoint, Railway resource, CI job or release step.

## Bootstrap usage

```ts
import { loadServerConfig } from '@fixora/platform-config';
import { createDatabase, databaseSection } from '@fixora/platform-database';

const { config } = loadServerConfig({ source: process.env, sections: [databaseSection] });
const database = createDatabase({ config: config.database, logger }); // no connection yet
await database.ping(); // DATABASE_UNAVAILABLE when the server cannot be reached
await database.assertSchemas(); // DATABASE_SCHEMA_MISSING until `pnpm db:migrate` has run
const { complete, missing } = await database.verifySchemas();
await database.close(); // idempotent; any later operation is a TypeError
```

Structure is created by `pnpm db:migrate`, run against the environment's database before the
process starts as a separate deployment step (FIX-DEP-007 wires it); a bootstrap never runs
migrations and never creates structure. The bootstrap that owns the process writes the code
above: FIX-API-001 for `fixora-api`; the worker and AI-worker bootstraps remain the gap recorded by
FIX-REPO-002. Nothing here is wired.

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
- No metadata contract. A leading comment describing the migration and naming its owner
  (`-- owner: platform` in `0001`) is documentation, not something the runner parses.
- The checksum is the SHA-256 hex digest of the file's content with `\r\n` normalised to `\n`.
- An applied migration is immutable: its checksum is compared with the ledger on every connected
  run, and any difference is drift. Never edit, rename or delete a migration after it has merged
  to `main`; a migration that has not yet been applied anywhere may still change before it merges.
- A migration imports nothing and depends on no application code; the runner sends the file to
  PostgreSQL as one simple multi-statement query, without splitting on semicolons.
- Domain-owned tables and where their migrations live are not decided by FIX-DATA-002 (finding
  M2); until then every migration lives here.

### The first migration

`0001_approved-schema-baseline.sql` is the source-controlled production baseline: exactly the
fourteen `CREATE SCHEMA IF NOT EXISTS` statements of the registry, in registry order, and nothing
else. It is idempotent, so a database that `provisionSchemas()` already prepared is left unchanged
and the migration is simply recorded. The ledger is not created inside it.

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
after the unapplied file is fixed continues from the right version. If unsupported SQL reaches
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

| Rule                                 | Finding                            |
| ------------------------------------ | ---------------------------------- |
| entry not `NNNN_<slug>.sql`          | `MIGRATION_FILE_NAME_INVALID`      |
| unreadable, not a regular file       | `MIGRATION_FILE_UNREADABLE`        |
| no statement                         | `MIGRATION_FILE_EMPTY`             |
| two files with one version           | `MIGRATION_VERSION_DUPLICATE`      |
| versions not contiguous from `0001`  | `MIGRATION_VERSION_GAP`            |
| unterminated string, comment, quote  | `MIGRATION_SQL_UNTERMINATED`       |
| forbidden statement (below)          | `MIGRATION_STATEMENT_FORBIDDEN`    |
| destructive statement (below)        | `MIGRATION_STATEMENT_DESTRUCTIVE`  |
| unrecognised statement               | `MIGRATION_STATEMENT_UNCLASSIFIED` |
| schema outside the approved fourteen | `MIGRATION_SCHEMA_UNAPPROVED`      |
| `public` as a target                 | `MIGRATION_TARGET_PUBLIC`          |
| recognised target not qualified      | `MIGRATION_TARGET_UNQUALIFIED`     |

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

## Errors

| Code                           | Category   | Status | Retryable | Raised when                                                                                                                        |
| ------------------------------ | ---------- | ------ | --------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_UNAVAILABLE`         | `INTERNAL` | 503    | yes       | a connection could not be obtained, a probe, catalog, lock or ledger query failed, or close failed (FIX-DATA-001)                  |
| `DATABASE_PROVISIONING_FAILED` | `INTERNAL` | 500    | no        | the baseline transaction of `provisionSchemas()` failed and was rolled back (FIX-DATA-001)                                         |
| `DATABASE_SCHEMA_MISSING`      | `INTERNAL` | 503    | no        | `assertSchemas()` found an approved schema absent; `details.missing` names them (FIX-DATA-001)                                     |
| `DATABASE_MIGRATION_INVALID`   | `INTERNAL` | 500    | no        | static validation failed; `details.findings` lists the `MIGRATION_*` findings with file names (FIX-DATA-002)                       |
| `DATABASE_MIGRATION_DRIFT`     | `INTERNAL` | 500    | no        | the ledger and the files disagree; nothing was applied; `details.findings` lists the drift (FIX-DATA-002)                          |
| `DATABASE_MIGRATION_LOCKED`    | `INTERNAL` | 503    | yes       | another session holds the migration lock; nothing was changed (FIX-DATA-002)                                                       |
| `DATABASE_MIGRATION_FAILED`    | `INTERNAL` | 500    | no        | one migration's transaction, or the ledger bootstrap, failed and was rolled back; `details.version`, `details.name` (FIX-DATA-002) |

The FIX-DATA-001 definitions are exported together as `DATABASE_ERRORS`, the FIX-DATA-002 ones as
`MIGRATION_ERRORS`, for a bootstrap's or tool's catalog. The driver error stays on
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
issues (the baseline, verification, ping, the advisory lock, the ledger) and records any other
statement as applied migration SQL, keeping transaction semantics, so provisioning, migration
ordering, per-migration rollback, drift, locking, the scanner's rule sets, file discovery,
checksums, the CLI's exit codes and the absence of leaks are proven without a server. The fake, the
driver seam and the test administration are internal, never exported.

The integration suites run against **a dedicated test database** named by `DATABASE_URL` and fail
closed: no variable, an invalid URL or an unreachable server fails a suite, never skips it. Their
destructive steps are guarded explicitly: an approved schema may be dropped only when it carries
the suites' own marker as its PostgreSQL comment, which a suite writes after creating it; the
migration ledger and the probe sequence the migration suite creates are dropped only inside a
marked `platform` schema; any approved schema found without the marker stops a run before anything
is touched; the refusals are themselves tested. Nothing is inferred from the database name,
`DROP SCHEMA` is never `CASCADE`, no database is ever created or dropped, and no schema outside the
approved fourteen is touched. The two suites share that one database, so the integration
configuration runs test files one at a time. The migration suite proves: a fresh database, a
non-mutating plan, a fresh apply of `0001`, a no-op rerun with an unchanged ledger row,
`provisionSchemas()` changing nothing afterwards, ordered application of probe migrations, a
failing migration rolled back with no ledger row, a held lock refused with nothing changed, two
concurrent runners with exactly one applier, drift for an edited file, a ledger ahead, a corrupted
checksum and a ledger gap, an unreachable server, no leaks in any log line, and a cleanup that
removes only what the suite created. No CI pipeline exists yet; FIX-DEP-006 wires a PostgreSQL
service for `pnpm test:integration` and `pnpm db:validate` into it.

## Boundaries and hand-offs

- Consumed only through its entry point; the workspace validator and the architecture suite
  enforce the package contract. It imports no domain (`ARCH_FOUNDATION_DOMAIN_IMPORT`) and no web
  client may import it (`ARCH_CLIENT_DATABASE_IMPORT`).
- **Technology decision (FIX-DATA-002, no ADR).** Migrations are plain SQL files applied by this
  repository-owned runner over the `pg` seam; no migration framework, ORM or query builder was
  adopted, so nothing here constrains FIX-DATA-003's query-layer choice and the SQL files stay
  portable to any tool. An ADR becomes necessary the moment a later choice couples migrations to a
  query or ORM architecture, because that would supersede both FIX-DATA-001 S-2 and this decision.
- **FIX-DATA-003** owns transactions, typed access, repositories, statement-level error
  normalisation and cross-domain table-access enforcement; the internal driver seam is not a
  contract for it.
- Tables of the `platform` schema belong to their owners and arrive as migrations `0002` onwards
  under this framework: outbox FIX-EVT-002 and FIX-EVT-003, idempotency FIX-API-003 and
  FIX-EVT-004, audit FIX-SEC-003, feature flags FIX-PLAT-007, policy decisions FIX-PLAT-006.
  Domain tables belong to the domain foundations (FIX-ID-001 first). `configuration_values` and
  `job_failures` of Initial Deployment Specification section 10 have no named Wave 0 owner
  (findings D5, M10).
- Readiness endpoints: FIX-OBS-001. Railway resources, private networking and credentials:
  FIX-DEP-001 and FIX-DEP-002. CI wiring of `db:validate` and the integration suites: FIX-DEP-006.
  The pre-deploy `db:migrate -- --plan` and `db:migrate` step: FIX-DEP-007. Rollback interplay:
  FIX-DEP-008. Backups and restore drills: FIX-DATA-006. Secret conventions and any dedicated
  migration credential: FIX-SEC-001 (finding M8).
- Column conventions of Data Architecture sections 5 and 6 (UUID identifiers, `created_at`,
  `updated_at`, explicit business timestamps) apply to the requirement that creates the first
  business table; the ledger's `timestamptz` decides nothing for business tables (finding M11).
