# @fixora/platform-database

The PostgreSQL system of record for the Fixora backend deployables: the `database` configuration
section, the registry of the fourteen approved logical schemas, and a handle that provisions and
verifies that baseline over a replaceable driver. Created by **FIX-DATA-001**; the fourth package
under `platform/`. Server-only and framework-neutral: it wires nothing.

| Item         | Value                                                                                                                                                                                                                                                                  |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Directory    | `platform/database` (Repository & Workspace Specification section 2)                                                                                                                                                                                                   |
| Entry point  | `@fixora/platform-database`                                                                                                                                                                                                                                            |
| Preset       | `@fixora/tsconfig/node.json`: the driver runs on Node.js; never imported by a browser bundle (`ARCH_CLIENT_DATABASE_IMPORT`)                                                                                                                                           |
| Dependencies | `pg` (the PostgreSQL driver) at runtime; `@fixora/platform-config` (`defineSection`, `SecretValue`), `@fixora/platform-errors` (`defineError`, `AppError`), `@fixora/platform-observability` (`Logger`, `describeError`); `@types/pg` and tooling in `devDependencies` |
| Authority    | Architecture Constitution section 7; Day-4 section 10; Initial Deployment Specification sections 8 to 11, 25, 29, 30, 37 and 46; Data Architecture sections 3, 4, 29 and 32; Deployment Manifest sections 7, 8, 10 and 11                                              |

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
- **Provisions** that baseline: one `CREATE SCHEMA IF NOT EXISTS` per approved schema inside one
  transaction, so a fresh database ends with all fourteen or is left unchanged. Idempotent by
  construction. Nothing else is created: no table, index, column, extension, role, grant, trigger,
  function, generated column or row-level-security policy.
- **Verifies** the baseline: which approved schemas are present and which are missing, and an
  assertion that fails with `DATABASE_SCHEMA_MISSING` when any is absent.
- **Probes** the database with `ping()` (`SELECT 1`) for a readiness check to build on.
- **Closes** every connection.

It does not expose the pool or a client, a general query, a transaction, a repository, a migration
runner, a CLI or a timeout, and it wires no bootstrap, endpoint, Railway resource or CI step.

## Bootstrap usage

```ts
import { loadServerConfig } from '@fixora/platform-config';
import { createDatabase, databaseSection } from '@fixora/platform-database';

const { config } = loadServerConfig({ source: process.env, sections: [databaseSection] });
const database = createDatabase({ config: config.database, logger }); // no connection yet
await database.ping(); // DATABASE_UNAVAILABLE when the server cannot be reached
await database.provisionSchemas(); // the fourteen approved schemas, all or nothing
const { complete, missing } = await database.verifySchemas();
await database.assertSchemas(); // DATABASE_SCHEMA_MISSING when incomplete
await database.close(); // idempotent; any later operation is a TypeError
```

The bootstrap that owns the process writes this: FIX-API-001 for `fixora-api`; the worker and
AI-worker bootstraps remain the gap recorded by FIX-REPO-002. Nothing here is wired.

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

## The driver

`pg` (node-postgres) is the PostgreSQL **driver** selected by FIX-DATA-001 (approved decision
S-2): pure JavaScript, pooled, parameterised, and the driver the widest range of migration and
query tooling builds on, which keeps FIX-DATA-002's and FIX-DATA-003's choices open. It is a
replaceable driver behind the `platform/database` boundary, not Fixora's complete long-term query
layer; no ORM, query builder or migration framework was selected. Only `src/pg-driver.ts` imports
it, behind an internal seam that the unit tests replace with a fake. Domains can never import it:
the third-party allowlist of the architecture suite is empty. No ADR was needed: PostgreSQL is the
approved technology and the driver is replaceable (Constitution section 31).

Pool construction is lazy; nothing connects until the first operation. Pool size and the driver's
connection-acquisition and statement timeouts are `pg`'s defaults, which are unbounded for
acquisition: no authoritative source defines a readiness or operational bound, and this package
imposes none. That is an open operational finding for the requirement that defines the policy
(FIX-OBS-001 for readiness). No retry loop exists; every failure is explicit.

## Errors

| Code                           | Category   | Status | Retryable | Raised when                                                                          |
| ------------------------------ | ---------- | ------ | --------- | ------------------------------------------------------------------------------------ |
| `DATABASE_UNAVAILABLE`         | `INTERNAL` | 503    | yes       | a connection could not be obtained, a probe or catalog query failed, or close failed |
| `DATABASE_PROVISIONING_FAILED` | `INTERNAL` | 500    | no        | the baseline transaction failed; it was rolled back and the database is unchanged    |
| `DATABASE_SCHEMA_MISSING`      | `INTERNAL` | 503    | no        | `assertSchemas()` found an approved schema absent; `details.missing` names them      |

All three are owned by FIX-DATA-001 and exported together as `DATABASE_ERRORS` for a bootstrap's
catalog. `DATABASE_SCHEMA_MISSING` is this package's verification and readiness condition only, not
a general API response policy. The driver error stays on `AppError.cause` for the server-side log
path of FIX-PLAT-002, which by decision never serialises it; it never reaches a message, `details`,
a log line or a client. The taxonomy has no infrastructure category, so `INTERNAL` is used; that
extends the FIX-PLAT-003 finding R2 and is recorded, not resolved. Using the handle after
`close()`, or constructing it with something other than the loaded section and a `Logger`, is a
programming error and a `TypeError`.

## Logging

The package writes through a child of the injected logger bound with `component:
platform-database`, only for operations that actually ran: provisioning (`info` on success),
verification (`info`, with `schemas_present` and `schemas_missing`), ping (`debug` on success),
close (`info`, once) and every failure (`error`, through `describeError`). Fields are `operation`
(`database.provision`, `database.verify`, `database.ping`, `database.close`), `result`,
`duration_ms` measured directly around the operation, `schema_count`, schema names and
`error_code`. An idle connection that errors is logged at `warn` as `DATABASE_UNAVAILABLE`.
Nothing is logged for constructing the handle, because no connection exists then.

Never logged, by construction and by test: the connection URL or its user-info, credentials, SQL
parameters, row data and raw driver error text. `DATABASE_URL` stays a `SecretValue` until
`createDatabase` reveals it once to configure the pool; the package retains no copy, the handle is
frozen and serialises to `{}`.

## Testing

```text
pnpm --filter @fixora/platform-database test                         # unit, hermetic
DATABASE_URL=postgres://... pnpm --filter @fixora/platform-database test:integration
```

Unit tests replace the driver with an in-memory fake that understands exactly the statements this
package issues and keeps transaction semantics, so provisioning order, idempotency, rollback,
verification, the error definitions, the lifecycle and the absence of leaks are proven without a
server. The fake and the driver seam are internal, never exported.

The integration suite runs against **a dedicated test database** named by `DATABASE_URL` and
fails closed: no variable, an invalid URL or an unreachable server fails the suite, never skips
it. Its destructive steps are guarded explicitly: an approved schema may be dropped only when it
carries the suite's own marker as its PostgreSQL comment, which the suite writes after creating
it; any approved schema found without the marker stops the run before anything is touched.
Nothing is inferred from the database name, `DROP SCHEMA` is never `CASCADE`, no database is ever
created or dropped, and no schema outside the approved fourteen is touched. The flow: establish
the guard, clean marked schemas from an earlier run, provision, verify all fourteen, rerun
provisioning, drop one marked schema and prove verification names it, restore it, prove an
unreachable server fails explicitly, then remove only the marked schemas and prove every other
schema is exactly as it was. No CI pipeline exists yet; FIX-DEP-006 wires a PostgreSQL service
for `pnpm test:integration`.

## Boundaries and hand-offs

- Consumed only through its entry point; the workspace validator and the architecture suite
  enforce the package contract. It imports no domain (`ARCH_FOUNDATION_DOMAIN_IMPORT`) and no web
  client may import it (`ARCH_CLIENT_DATABASE_IMPORT`, live since this package exists).
- **FIX-DATA-002** owns the source-controlled migration baseline, `pnpm db:migrate`,
  `pnpm db:validate`, migration ordering, locking and the `platform.schema_versions` ledger, and
  decides how the fourteen-schema baseline is represented and executed once the migration system
  exists. Nothing here asserts that `provisionSchemas()` remains a permanent production
  pre-migration step.
- **FIX-DATA-003** owns transactions, typed access, repositories, statement-level error
  normalisation and cross-domain table-access enforcement; the internal driver seam is not a
  contract for it.
- Tables of the `platform` schema belong to their owners: outbox FIX-EVT-002 and FIX-EVT-003,
  idempotency FIX-API-003 and FIX-EVT-004, audit FIX-SEC-003, feature flags FIX-PLAT-007, policy
  decisions FIX-PLAT-006. Domain tables belong to the domain foundations. `configuration_values`
  of Initial Deployment Specification section 10 has no named Wave 0 owner (recorded).
- Readiness endpoints: FIX-OBS-001. Railway resources and private networking: FIX-DEP-001. The
  deploy-time migration step: FIX-DEP-007. Backups and restore drills: FIX-DATA-006. Secret
  conventions: FIX-SEC-001.
- Column conventions of Data Architecture sections 5 and 6 (UUID identifiers, `created_at`,
  `updated_at`, explicit business timestamps) apply to the requirement that creates the first
  table; nothing here creates a column, and time-zone, JSON and money representations are
  undecided by the sources.
