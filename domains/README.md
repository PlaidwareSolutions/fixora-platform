# domains/

The thirteen logical business domains. They are ownership boundaries inside the initial modular
monolith, **not** thirteen microservices (Architecture Constitution section 4). Created by
**FIX-REPO-004** as buildable skeletons with manifests; boundary enforcement at the import level
is the architecture suite of **FIX-REPO-005** (`pnpm test:architecture`, `tests/architecture`). `scripts/validate-workspace.mjs` holds the approved list as
`APPROVED_DOMAINS` and fails `pnpm lint` when `domains/` departs from it. Adding, renaming or
re-owning a domain is a material architecture change that requires an ADR (Constitution section
31).

| Directory                  | Package                                  | Domain                        | Owning schema  | Specification                                   |
| -------------------------- | ---------------------------------------- | ----------------------------- | -------------- | ----------------------------------------------- |
| `customer-identity/`       | `@fixora/domain-customer-identity`       | Customer & Identity           | `identity`     | `docs/04-domains/01-customer-identity.md`       |
| `home-intelligence/`       | `@fixora/domain-home-intelligence`       | Home Intelligence             | `home`         | `docs/04-domains/02-home-intelligence.md`       |
| `diagnosis-ai/`            | `@fixora/domain-diagnosis-ai`            | Diagnosis & AI                | `diagnosis`    | `docs/04-domains/03-diagnosis-ai.md`            |
| `marketplace-supply/`      | `@fixora/domain-marketplace-supply`      | Marketplace Supply            | `supply`       | `docs/04-domains/04-marketplace-supply.md`      |
| `marketplace-fulfillment/` | `@fixora/domain-marketplace-fulfillment` | Marketplace Fulfillment       | `fulfillment`  | `docs/04-domains/05-marketplace-fulfillment.md` |
| `service-execution/`       | `@fixora/domain-service-execution`       | Service Execution             | `service`      | `docs/04-domains/06-service-execution.md`       |
| `commerce/`                | `@fixora/domain-commerce`                | Commerce                      | `commerce`     | `docs/04-domains/07-commerce.md`                |
| `trust-risk/`              | `@fixora/domain-trust-risk`              | Trust & Risk                  | `risk`         | `docs/04-domains/08-trust-risk.md`              |
| `engagement/`              | `@fixora/domain-engagement`              | Engagement                    | `engagement`   | `docs/04-domains/09-engagement.md`              |
| `growth/`                  | `@fixora/domain-growth`                  | Growth & Demand Orchestration | `growth`       | `docs/04-domains/10-growth.md`                  |
| `operations/`              | `@fixora/domain-operations`              | Operations                    | `operations`   | `docs/04-domains/11-operations.md`              |
| `intelligence/`            | `@fixora/domain-intelligence`            | Intelligence Platform         | `intelligence` | `docs/04-domains/12-intelligence.md`            |
| `ecosystem/`               | `@fixora/domain-ecosystem`               | Ecosystem Platform            | `ecosystem`    | `docs/04-domains/13-ecosystem.md`               |

The schemas themselves are created by FIX-DATA-001; a manifest declares ownership, it does not
create anything.

## Domain package contract

Every domain satisfies the workspace package contract of FIX-REPO-003 plus these rules. Validator
codes are in parentheses; `scripts/README.md` lists them.

- **Approved identity.** Directory, package name `@fixora/domain-<dir>` and owning schema come
  from the table above (`REPO_DOMAIN_UNAPPROVED`, `REPO_DOMAIN_MISSING`, `REPO_DOMAIN_NAME`,
  `REPO_DOMAIN_MANIFEST_IDENTITY`).
- **Closed public boundary.** The exports map exposes exactly `.` (compiled
  `src/contracts/public.ts`) and `./events` (compiled `src/contracts/events.ts`), and optionally
  `./application` (compiled `src/contracts/application.ts`; FIX-ID-002 decision D5, owner-visible
  as OD-ID-002-04). `.` is the cross-domain facade, which never takes or joins a caller's
  `Transaction` (ADR-0011 T2, `ARCH_FACADE_TRANSACTION`) and exports no role key
  (`ARCH_FACADE_ROLE_KEY`). `./application` is the composition-root entry: its commands run in the
  request transaction the API pipeline opens, so only a deployable's `src/` under `apps/` imports it
  (`ARCH_DOMAIN_APPLICATION_IMPORT`), and no module there reaches two domains' application entries
  through its imports, except the composition modules `src/main.ts`, `src/bootstrap.ts` and
  `src/routes/index.ts` and test code (`ARCH_ROUTE_SINGLE_APPLICATION`). The `domain/`, `application/` and `infrastructure/` layers are
  internal: an import of them from another package fails module resolution, typecheck, the shared
  lint rule (`REPO_DOMAIN_EXPORTS`) and the architecture suite (`ARCH_DOMAIN_INTERNAL_IMPORT`).
- **Layer layout under `src/`** (Repository & Workspace Specification section 5). A file inside a
  layer sits in one of that layer's leaf directories; leaves are created by the first requirement
  that needs them (`REPO_DOMAIN_LAYOUT`):

```text
domains/<domain>/
├── manifest.yaml
├── README.md
├── package.json, tsconfig.json, tsconfig.build.json, eslint.config.js
└── src/
    ├── domain/          aggregates/ entities/ value-objects/ state-machines/ errors/
    ├── application/     commands/ queries/ ports/
    ├── infrastructure/  repositories/ projections/
    ├── contracts/       public.ts  events.ts
    └── policies/        (optional) flat code policy modules, ADR-0010 PE-17
```

- **Code policies** (FIX-RISK-002 D15 to D17). A domain that declares a code policy puts its
  `definePolicy` module, with its exported `contextSchema`, directly in `src/policies/` (flat `.ts`
  files; `REPO_DOMAIN_LAYOUT`). Those modules are pure (`ARCH_POLICY_PURITY`) and frozen once merged
  (`ARCH_POLICY_DEFINITION_SNAPSHOT` and the snapshot history check); see
  `domains/trust-risk/README.md`. The Repository & Workspace Specification sentence is open
  decision OD-RISK-002-02.

- **Library preset.** `tsconfig.json` extends `@fixora/tsconfig/library.json`, so domain logic
  carries no Node.js globals; `node.json` is allowed once a requirement adds Node-dependent
  infrastructure (`REPO_DOMAIN_TSCONFIG_PRESET`). `customer-identity` switched to `node.json` with
  its repositories (FIX-ID-001), `home-intelligence` with its repository (FIX-HOME-001),
  `trust-risk` with its domain model (FIX-RISK-001), and `marketplace-supply` with its repositories
  (FIX-SUP-001).
- **Tests beside the source.** A test sits in the leaf directory of the code it tests, as
  `*.test.ts` (unit, hermetic) or `*.integration.test.ts` (real PostgreSQL, see "Repository
  tests"); a shared test helper is a `*.test-support.ts` file in the same leaf. `tsconfig.build.json`
  excludes `src/**/*.test.ts` and `src/**/*.test-support.ts`, so neither reaches `dist/`. A
  `*.test.ts` file may import the test runner `vitest` and nothing else third-party
  (`ARCH_DOMAIN_EXTERNAL_IMPORT`, FIX-ID-001); a test-support file imports no third-party module and
  no `/testing` entry, so it passes the production lint and architecture rules.
- **No package-level dependency between domain packages** (`REPO_DOMAIN_DEPENDENCY`). See
  "Cross-domain dependencies" below.
- **Manifest.** `manifest.yaml` is present, readable and consistent with the approved table and the
  canonical event registry (`REPO_DOMAIN_MANIFEST_MISSING`, `REPO_DOMAIN_MANIFEST_INVALID`,
  `REPO_DOMAIN_MANIFEST_IDENTITY`, `REPO_DOMAIN_MANIFEST_EVENT`, `REPO_DOMAIN_MANIFEST_DEPENDENCY`,
  `REPO_DOMAIN_EVENT_REGISTRY`).
- **Tests beside source.** `src/**/*.test.ts` with the shared Vitest preset and a `test` script as
  soon as a domain gains behaviour. A skeleton has neither; the validator requires the script
  wherever test files exist.

A skeleton compiles, typechecks and lints, and both contract entry points export nothing. The
domain's foundation requirements (Build System Reference section 14, Layer 2) define its entities,
state machines, commands, queries, repositories, events and tests; nothing is added ahead of them.

## Manifests

`manifest.yaml` is the machine-readable domain manifest required by Day-4 Target Architecture
section 57 and the Repository & Workspace Specification section 5; Claude consults it before
changing domain dependencies. It is a **transcription** of the domain architecture specification
named in its `spec` field, never a source of business truth: change the specification first, then
the manifest. Its keys are the Day-4 section 57 fields plus `spec` and `consumes_statement`; the
validator rejects any other key. Comments in each manifest name the specification section every
field comes from.

| Field                                                                                        | Content                                                                                      | Source                                                     |
| -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `domain`, `spec`, `owns.schema`                                                              | approved identity; must equal `APPROVED_DOMAINS`                                             | Constitution section 4, Data Architecture section 3        |
| `version`                                                                                    | manifest format version, currently 1                                                         | FIX-REPO-004                                               |
| `purpose`                                                                                    | mission statement, verbatim                                                                  | specification section 1                                    |
| `owns.entities`                                                                              | owned entity names                                                                           | specification section 3                                    |
| `operations.commands`, `.queries`, `.jobs`                                                   | command, query and background job names                                                      | specification sections 7, 8, 16                            |
| `publishes`                                                                                  | canonical events this domain owns; must equal the registry's events for this owner           | specification section 9, canonical event registry          |
| `consumes`, `consumes_statement`                                                             | registered events consumed; the verbatim statement when the specification consumes by policy | specification section 10                                   |
| `sync_dependencies`                                                                          | verbatim synchronous dependency statements; not resolved to package names                    | specification section 11                                   |
| `allowed_dependencies`, `forbidden_dependencies`                                             | fixed vocabulary, identical for every domain                                                 | Workspace Specification section 6, Constitution section 14 |
| `consistency`, `failure_mode`, `data_classification`, `manual_fallback`, `future_extraction` | verbatim statements; no classification level is assigned                                     | specification sections 4 and 9, 17, 18, 20, 23             |
| `observability.domain`                                                                       | log context label                                                                            | specification section 19                                   |

Manifests are written in the block-style YAML subset read by `scripts/manifest-yaml.mjs`. The
registry they are checked against is `docs/05-platform/canonical-event-registry.yaml`. Since
FIX-EVT-001 the machine-readable mirror `contracts/events/registry.json`, which adds a registration
status and the payload schema and examples of every registered event, must agree with it; the
tooling test `scripts/event-registry-mirror.test.mjs` fails on any drift.

## Cross-domain dependencies

Specification section 6: a domain may import its own internals, another domain's public interface
only, and `platform/` abstractions. A domain never imports another domain's repository or
infrastructure and never writes another domain's tables.

FIX-REPO-004 creates no package-level dependency between domain packages, and the validator rejects
one. The specifications' synchronous dependencies (manifest `sync_dependencies`) name mutual pairs:
Service Execution and Marketplace Fulfillment, Service Execution and Commerce, Customer & Identity
and Trust & Risk; the generic statements of Trust & Risk ("relevant owning domain") and Operations
("owning domains through explicit operations") widen the graph further. The Constitution section 30
and the Initial Deployment Specification section 7 prohibit circular domain dependencies, and
Turborepo cannot build a cyclic package graph. How public-interface calls between modules are wired
without package cycles is an open design consideration recorded by FIX-REPO-004, not resolved by
it; ports under `application/ports/` resolved by a composition root in `apps/api` is one candidate,
not an approved decision. FIX-REPO-005 does not decide it either: its architecture suite permits an
import of another domain's public entry points, as section 6 does, counts every such import and
every package.json dependency as an edge, and fails on any cycle (`ARCH_DOMAIN_CYCLE`), while the
validator's package-level ban above stays in force. Inter-domain wiring remains an unresolved
architecture decision outside FIX-REPO-005; no ADR was created by that requirement, and if resolving
the wiring model meets the Constitution's ADR criteria it must be handled through that process by
the owning work. Forward note (Wave 1 plan, PR #146): ADR-0011 (proposed on PR #147) settles the
wiring, and FIX-ID-005 builds the Customer & Identity implementation of the `platform/auth` `Authorizer` port.
Since FIX-ID-002 the suite enforces ADR-0011 S2: no file under a domain's `src/` imports another
`@fixora/domain-*` package through any entry point, `.` and `./events` included
(`ARCH_DOMAIN_CROSS_IMPORT`); a domain reaches another through a port under
`src/application/ports/` that a composition-root adapter implements with the provider's facade.

The suite also rejects a third-party module anywhere under a domain's `src/`
(`ARCH_DOMAIN_EXTERNAL_IMPORT`; the governed allowlist in `tests/architecture/src/lib/allowlist.ts`
is empty, and provider SDKs are never added to it), any import of a domain from `platform/*` or
`packages/*`, public entry points included (`ARCH_FOUNDATION_DOMAIN_IMPORT`), and, since
FIX-DATA-003, a recognisable literal SQL reference in a domain's `src/` to a schema other than its
own, `platform` included (`ARCH_DOMAIN_FOREIGN_SCHEMA_REFERENCE`; a static guard that reads the
domain's schema from `owns.schema` of its manifest, not complete runtime enforcement). The guard
scans test files too, so a domain's test names no `platform` table either: it reads what a platform
package wrote through that package's `/testing` entry (`readAuditEvents` of
`@fixora/platform-audit/testing`). See `tests/architecture/README.md`.

## Data access

Repositories are domain-private (Data Architecture section 29; every domain specification's
section 12) and are implemented by each domain's foundation requirements, FIX-ID-001 first. The
transaction foundation they run on is `@fixora/platform-database` (FIX-DATA-003), and the
convention is:

- a repository lives under `src/infrastructure/repositories/`, is organised around a
  transactional aggregate rather than one repository per table, and is never imported by another
  domain;
- an application command runs as one `database.transaction(async (tx) => ...)` and passes the
  `Transaction` to the repositories it uses; a repository receives a `Transaction` per operation
  and holds no `Database`;
- a repository names every table with its own schema (`identity.users`, never an unqualified
  name, which fails inside a transaction) and never another domain's or the `platform` schema;
  outbox, audit, idempotency and flag rows are written by the platform packages that own them,
  which take the same `Transaction` (FIX-EVT-002, FIX-SEC-003, FIX-API-003, FIX-PLAT-007);
- a domain's public contract (`contracts/public.ts`) never accepts or returns a `Transaction`: a
  transaction stays inside one domain plus the platform rows (Data Architecture section 11), and
  another domain is reached through its public interface or a canonical event;
- parameters are always bound (`$1`), JSON through `jsonParam(...)`; the `Row` type given to
  `tx.query<Row>` is a compile-time assertion, not runtime validation;
- a malformed argument is the caller's `TypeError` before any statement, and its message names the
  rule, never the value;
- an expected duplicate is an outcome, never a caught error: the write runs `INSERT ... ON
CONFLICT (<columns>) [WHERE <partial predicate>] DO NOTHING RETURNING id`, and with no row the
  repository reads the existing row and returns `already-active` or `already-linked` with its id. A
  unique violation cannot be caught and handled, because the failed statement has already aborted
  the transaction (FIX-ID-001 D9, D11; the FIX-API-003 and FIX-EVT-004 precedent);
- an unexpected refusal (a `CHECK`, `NOT NULL` or foreign key) is translated into the domain's own
  code with the FIX-DATA-003 error kept on `cause`, so no raw `DATABASE_*` code of a rejected write
  leaves the domain and its constraint name stays available to server-side diagnosis
  (`IDENTITY_WRITE_REJECTED` in Customer & Identity); a version conflict is the domain's own
  `CONFLICT` definition passed to `versionedUpdate` (FIX-API-004);
- a repository logs nothing; the `database.transaction` line of FIX-DATA-003 is the record, and no
  SQL, parameter, row, e-mail address, phone number or provider subject reaches a log line.

No base repository class or generic repository interface exists; the domain foundations define
their own aggregate repository interfaces against their specifications. FIX-ID-001 defined the
first: five aggregate types and repository interfaces under `customer-identity/src/domain/aggregates/`,
implemented under `src/infrastructure/repositories/` (see that package's README).

## Migrations

A domain's tables are created by migrations in **`platform/database/migrations/`**, the one
directory, one sequence and one ledger of every schema (FIX-ID-001 D1, finding M2 of FIX-DATA-002;
owner decision OD-ID-001-03 (a) of 2026-11-02). A domain package ships no SQL. The rules, in
`platform/database/README.md` ("Domain migrations" and "Static validation"):

- a domain file is `NNNN_<schema>-<slug>.sql` (`0006_identity-foundation.sql`) and declares
  `-- owner: <domain directory>` among its leading comments (`-- owner: customer-identity`);
- `pnpm db:validate` and the runner make the owner's schema the only one the file may name: every
  target in it, no reference to another approved schema, `platform` included (no cross-schema
  foreign key, no call to a `platform` function), and no `CREATE SCHEMA`
  (`MIGRATION_TARGET_FOREIGN_SCHEMA`, `MIGRATION_FOREIGN_SCHEMA_REFERENCE`);
- a migration owned by a domain is that domain's change wherever it sits, and is reviewed as one:
  only `-- owner: customer-identity` files write the role catalog (ADR-0012 R11), so a requirement
  that declares permissions adds them as such a file;
- a version is claimed at merge: before a pull request that adds a migration merges, it merges
  current `main` and renumbers its own file if the version is taken; a migration is never renamed
  or edited once any ledger outside a test database has applied it (D3);
- only SQL valid on PostgreSQL 16 (CI) and 18 (Railway); expand-only, no destructive statement;
- a migration that adds a table or function also adds it to `BUNDLED_MIGRATION_TABLES` or
  `BUNDLED_MIGRATION_FUNCTIONS` of `@fixora/platform-database/testing`, in drop order; the
  migration-gate suite fails until it does.

## Repository tests

The repository test pattern of FIX-ID-001 (D14, finding T9 of FIX-DATA-003). Repositories are
tested against a real PostgreSQL only; no in-memory `Transaction` double exists, because what a
repository must prove is PostgreSQL's own behaviour (constraints, triggers, `ON CONFLICT`, locks).

- **Where.** `*.integration.test.ts` beside the repository, run by the package's
  `vitest.integration.config.ts` (`defineFixoraIntegrationConfig` of `@fixora/test-utils/vitest`:
  `fileParallelism: false`) through its `test:integration` script, so the CI step
  `pnpm test:integration --concurrency=4` runs it against the package's own database
  (`<base>__<package>`, created empty by the global setup on the server `DATABASE_URL` names and
  dropped afterwards; since 2026-11, `docs/implementation/ci-run-time-2026-11.md`). The suite fails
  closed without the variable.
- **Lifecycle, per suite.** `beforeAll` creates the handle (`createDatabase`) and
  `createDatabaseTestAdmin(database, { applyBundledMigrations: true, tables:
BUNDLED_MIGRATION_TABLES, functions: BUNDLED_MIGRATION_FUNCTIONS })`, then runs
  `assertDedicated()`, `tearDown()` (an interrupted run's leftovers, under the marker guard) and
  `setUp()`, so every suite starts from freshly applied migrations and reference rows; `afterAll`
  runs `tearDown()` and closes the handle.
- **Tracked ids.** A test writes its rows under fresh uuids (and fresh keys) and asserts only over
  the rows it created. Nothing is cleaned per test: append-only tables cannot be.
- **Exact sets in a read-only suite.** An assertion over a whole table of reference data ("exactly
  these roles") lives in a suite that writes nothing and checks that every statement it sent was a
  `SELECT` (`customer-identity`'s `seeds.integration.test.ts`).
- **Concurrency behind a barrier.** A race is two transactions on one row: the first runs and holds
  its locks uncommitted, the second sends its contested statement, then the first commits
  (`contend` in `customer-identity`'s `identity.test-support.ts`). The outcome is the same whether
  the statement reached the server before or after the commit, so the test is deterministic.
- **Platform rows.** A domain test reads what a platform package wrote through that package's
  `/testing` entry, never by naming a `platform` table.

## Actors

Every audit row and event names an ADR-0012 actor: `user` with the internal `identity` User id,
never a provider subject, e-mail address or phone number (R3); `system` with the id of an entry of
the system-actor registry `contracts/schemas/system-actors.json` (R4); `anonymous` with the
registry's single anonymous entry (R5). A role name is never an actor type (R6).
`recordAuditEvent` and `outbox.append` refuse anything else before any statement (FIX-ID-001).
A requirement that adds a job, consumer, webhook or automation that writes as a system actor
appends its entry to the registry in its own pull request; entries are never removed (R7), and
`@fixora/platform-events` (`systemActorId(key)`) is how code reads an id.

## Unresolved findings

- The Marketplace Fulfillment specification (section 10) consumes `SERVICE_REQUEST_CANCELLED`,
  which no domain specification publishes and the canonical event registry does not contain. It is
  not transcribed into `consumes` and not added to the registry; the manifest carries no field for
  it because Day-4 section 57 defines none. Recorded in `docs/implementation/FIX-REPO-004-plan.md`.
  Reconciliation belongs to the specification and registry owners. FIX-FUL-004's review ruling
  (2026-11-14): exactly fourteen events, the entry is marked reserved with no producer in
  section 10, nothing consumes it; any future trigger is a request-to-cancel event owned by the
  requesting domain.
