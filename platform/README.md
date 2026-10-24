# platform/

Cross-cutting platform capabilities shared by all domains and apps (Repository & Workspace
Specification section 2). Each capability is a workspace package one level deep, named
`@fixora/platform-<dir>` (the convention set by the first one, FIX-PLAT-001), and is populated by
its owning Wave 0 requirement. Nothing in this directory is created by FIX-REPO-001.

| Directory                                                        | Package                          | Status                                                                                                                                                                                                                                                                                                                                                                                 | Owner                                                                          |
| ---------------------------------------------------------------- | -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `config/`                                                        | `@fixora/platform-config`        | implemented by **FIX-PLAT-001**                                                                                                                                                                                                                                                                                                                                                        | typed configuration                                                            |
| `errors/`                                                        | `@fixora/platform-errors`        | implemented by **FIX-PLAT-003**                                                                                                                                                                                                                                                                                                                                                        | application errors and API error envelope                                      |
| `observability/`                                                 | `@fixora/platform-observability` | implemented by **FIX-PLAT-002** (logging, correlation); FIX-OBS-002 adds metrics, tracing and error tracking                                                                                                                                                                                                                                                                           | structured logging and correlation context                                     |
| `database/`                                                      | `@fixora/platform-database`      | implemented by **FIX-DATA-001** (connection, the fourteen-schema baseline), **FIX-DATA-002** (source-controlled migrations, `db:migrate`, `db:validate`, the `platform.schema_versions` ledger) and **FIX-DATA-003** (the transaction foundation: `Database.transaction`, plain parameterised SQL, `jsonParam`, statement error normalisation); repositories live inside their domains | PostgreSQL system of record                                                    |
| `auth/`                                                          | `@fixora/platform-auth`          | implemented by **FIX-PLAT-004** (the authentication provider port, the normalised `Principal`, `Bearer` parsing, the four `AUTH_*` errors, a test provider) and **FIX-PLAT-005** (deny-by-default authorisation: `definePermission`, the `Authorizer` port, `DENY_ALL_AUTHORIZER`, `authorize`, `AUTH_FORBIDDEN` and `AUTH_AUTHORIZER_UNAVAILABLE`, a test authoriser)                 | authentication provider abstraction, auth context and authorisation primitives |
| `audit/`                                                         | `@fixora/platform-audit`         | implemented by **FIX-SEC-003** (write-only `recordAuditEvent` in the caller's transaction; the `platform.audit_events` table and its append-only triggers are migration `0002` of `@fixora/platform-database`)                                                                                                                                                                         | FIX-SEC-003                                                                    |
| `policy/`                                                        | `@fixora/platform-policy`        | implemented by **FIX-PLAT-006** (the policy evaluation mechanism: `definePolicy`, governed placeholders, the `PolicySource` port, `evaluatePolicy`, the decision record, four `POLICY` errors; the policy data is Trust & Risk's, in `risk`)                                                                                                                                           | FIX-PLAT-006                                                                   |
| `feature-flags/`                                                 | `@fixora/platform-feature-flags` | implemented by **FIX-PLAT-007** (the release-control resolution mechanism: `defineFlag`, the `FlagSource` port, `resolveFlag` with environment, market, trade, cohort and stable percentage targeting, off by default with an explicit reason; no flag store yet)                                                                                                                      | FIX-PLAT-007                                                                   |
| `events/`                                                        | `@fixora/platform-events`        | implemented by **FIX-EVT-001** (the two-level event registry: the documentation catalog and the schema-backed contracts registry in `contracts/events`; envelope v1; `loadEventContracts`, `createEventValidator`, `assertValidEvent`, `EVENT_CONTRACT_VIOLATION`; `pnpm events:validate`; Ajv 8.20.0 under founder decision D4; no outbox or dispatch)                                | FIX-EVT-001                                                                    |
| `outbox/`                                                        | `@fixora/platform-outbox`        | implemented by **FIX-EVT-002** (persistence: `createOutbox(...).append(tx, input)` validates a REGISTERED envelope v1 event and inserts it in the caller's transaction; `readOutboxBacklog`; the `platform.outbox_events` table and its event-immutability trigger are migration `0003` of `@fixora/platform-database`); FIX-EVT-003 adds dispatch                                     | FIX-EVT-002, FIX-EVT-003                                                       |
| `idempotency/`                                                   |                                  | not yet created                                                                                                                                                                                                                                                                                                                                                                        | FIX-EVT-004, FIX-API-003                                                       |
| `queues/`                                                        |                                  | not yet created                                                                                                                                                                                                                                                                                                                                                                        | FIX-DATA-005                                                                   |
| `storage/`                                                       |                                  | not yet created                                                                                                                                                                                                                                                                                                                                                                        | FIX-DATA-004                                                                   |
| `security/`                                                      |                                  | not created; FIX-SEC-001 delivered its secret and environment conventions and leakage guardrails as repository tooling (`pnpm secrets:scan`, the browser rules of `tests/architecture`, `pnpm bundles:check`), with no runtime package                                                                                                                                                 | FIX-SEC-001 (conventions and guardrails, delivered as tooling), FIX-SEC-002    |
| `ai/`, `payments/`, `notifications/`, `realtime/`, `geospatial/` |                                  | not yet created                                                                                                                                                                                                                                                                                                                                                                        | FIX-PLAT-008 conventions, then the owning requirements                         |

## Package contract

Every platform package satisfies the workspace package contract of FIX-REPO-003 (private ES
module, exports map, `workspace:*` and `catalog:` protocols, tooling in `devDependencies`, a
`tsconfig.json` extending a shared preset, the scripts the root task graph relies on) and these
rules:

- **Beneath the domains.** A platform package never imports a domain, public entry points included
  (`ARCH_FOUNDATION_DOMAIN_IMPORT`, FIX-REPO-005). Domains and apps depend on platform
  abstractions, never the other way round (Repository & Workspace Specification section 6).
- **Browser-safe by default.** Extend `@fixora/tsconfig/library.json` unless the package genuinely
  runs on Node.js only; a package that both server and browser code may import keeps Node.js types
  out and takes its inputs from the caller (`@fixora/platform-config` injects `process.env`).
- **Adapters are the only place for vendor SDKs** (Architecture Constitution section 14; adapter
  conventions FIX-PLAT-008). Platform state such as Redis, caches and queues is never authoritative
  business storage.
- **Configuration through `@fixora/platform-config`.** A capability that needs environment
  variables declares them as a section with `defineSection` in its own package, named for its
  category (Initial Deployment Specification section 30), and the deployable composes it at
  startup. No package reads `process.env` on its own.
- **Errors through `@fixora/platform-errors`.** A capability that can fail declares its stable
  codes with `defineError` in its own package, with an explicit category, status, retryability,
  message and owner, and throws `AppError`. Only the owning requirement defines a code. The
  envelope and the translation of thrown values are FIX-PLAT-003's; the handler that applies them
  to a request is FIX-API-001's.
- **Logging through `@fixora/platform-observability`.** A capability logs through a `Logger`
  it is given, or a `child` of it with its bindings, never through `console`; it establishes the
  context of a unit of work with `runWithContext` where a request or job begins and continues a
  journey into asynchronous work with `continueCorrelation`; a thrown value enters the log only
  through `describeError`. Logs carry identifiers and log-safe structured fields, never secrets,
  credentials, RESTRICTED data or raw payloads; the package's redaction is defence in depth, not
  permission. The bootstrap that owns the process creates the root logger and chooses the sink.
- **PostgreSQL through `@fixora/platform-database`.** The backend bootstrap composes
  `databaseSection` and creates one handle with `createDatabase` from the loaded section and the
  root logger, and asserts the baseline with `assertSchemas()`; it creates no structure. Structure
  is created only by source-controlled migrations under `platform/database/migrations/`, applied
  by `pnpm db:migrate` before a process starts (FIX-DATA-002): a capability that needs a table in
  the `platform` schema adds the next `NNNN_<slug>.sql` migration in its own requirement, under the
  file policy and the static validation of that package. Every read and write of authoritative
  state runs inside `database.transaction(fn)` (FIX-DATA-003): the `Transaction` handle is given
  to a domain's repositories by its application operation, is usable only inside the callback,
  names every table with its schema, and binds every parameter (JSON through `jsonParam`). No
  pool, client, connection, standalone query or repository leaves the package; the driver (`pg`)
  is imported nowhere else.
- **Authentication through `@fixora/platform-auth`.** A backend handler obtains the authentication
  state of a request with `authenticate` and the one `AuthenticationProvider` adapter its bootstrap
  composes, and receives a `Principal`: anonymous, or authenticated with the verified external
  identity as integration metadata, never as a Fixora user identifier. A capability that needs an
  identity calls `requireAuthenticated`. The identity vendor is unselected, no adapter exists, and
  the package is server-only (FIX-PLAT-004).
- **Authorisation through `@fixora/platform-auth`.** A privileged operation declares the
  permission it needs once with `definePermission` in its owning package, and its handler or
  application operation awaits `authorize` with the principal, that permission and, where the
  action targets one, the resource, before loading an aggregate or changing anything. `authorize`
  resolves only for an explicit `allow` from the one `Authorizer` the bootstrap composes
  (`DENY_ALL_AUTHORIZER` until the Customer & Identity domain provides one) and throws on every
  other path. Roles, permissions as data, memberships and access grants are Customer & Identity's;
  nothing here holds them, evaluates policy or guarantees that a handler calls `authorize`
  (FIX-PLAT-005).
- **Audit through `@fixora/platform-audit`.** An owning operation that makes a privileged or
  material change records it with `recordAuditEvent(tx, input)` in the same transaction as the
  change, inside the request or job context, so the change and its audit record commit together or
  not at all. The package is write-only and never opens a transaction; the database rejects every
  update, delete and truncate of `platform.audit_events`. Summaries, never snapshots, secrets or
  unnecessary personal data. What is audited, who may read audit records and how long they are kept
  are not decided here (FIX-SEC-003).
- **Policy through `@fixora/platform-policy`.** An owning domain declares its policy once with
  `definePolicy`: the logic is code and every threshold is a version parameter, never a constant.
  After authorisation, the operation calls `evaluatePolicy` with the `PolicySource` the bootstrap
  composes and receives a reproducible decision record; `assertPolicyAllows` refuses a `deny` or a
  `review`. A governed placeholder (`unresolved('FD-09')`) fails closed. Policy definitions,
  versions, scopes, conditions and decisions are Trust & Risk data in `risk`, which implements the
  source and persists decisions; nothing here persists, caches, resolves scope or manages a
  lifecycle (FIX-PLAT-006).
- **Release control through `@fixora/platform-feature-flags`.** A code path that is being rolled
  out declares its flag once with `defineFlag` (key, owner, description; never a default) and
  branches on `resolveFlag` with the request's environment and, where they apply, market, trade,
  cohort and a rollout subject. A flag only selects between code paths: it never authorises,
  records consent, establishes safety or replaces business policy, and the package depends on
  neither the authorisation nor the policy package. Missing, invalid or unreachable state and an
  unmatched rule all resolve off with an explicit reason. No flag store, write command, client
  delivery, event, audit, cache, log or error code exists here; the store and its ownership are
  open (FIX-PLAT-007).
- **Canonical events through `@fixora/platform-events`.** A producer emits only an event whose
  `(event_type, event_version)` is REGISTERED in `contracts/events/registry.yaml`, in envelope v1,
  and validates it with `createEventValidator` over contracts from `loadEventContracts`, or with
  `assertValidEvent`, which fails closed with `EVENT_CONTRACT_VIOLATION`. A cataloged identity
  without a payload schema is PENDING and fails validation. Producer tests validate emitted events
  against the registered schema (Catalog 25), with fixture trees from
  `@fixora/platform-events/testing`. Registering an event is the owning domain's work; the outbox,
  dispatch and consumers are FIX-EVT-002 to FIX-EVT-004 (FIX-EVT-001).
- **Outbox through `@fixora/platform-outbox`.** An owning command records each critical
  state-change event with `outbox.append(tx, input)` in the same transaction as the state change,
  inside the request or job context, so both commit or roll back together. The outbox takes the
  correlation from the context (never minting one), validates the event against the registered
  contracts before any statement and fails closed with `EVENT_CONTRACT_VIOLATION`; the database
  rejects any rewrite of a recorded event. The bootstrap creates one outbox per process from the
  loaded contracts. Dispatch, retry, publication marking and cleanup are FIX-EVT-003's; consumer
  deduplication on `event_id` is FIX-EVT-004's (FIX-EVT-002).

# External-service boundaries

`platform/adapters` supplies the vendor-neutral, server-only invocation/failure mechanism and
deterministic test controls. Capability-owned ports use Fixora types; new concrete adapters and
their secret configuration require dedicated `./server` exports, with fakes on `./testing`.
Exact SDK file/specifier registrations and human-reviewed library classifications are enforced
by the architecture suite. No provider, operational retry policy or new deployed service is chosen.
The existing database root is preserved under its exact legacy record, not migrated or retrofitted.
See `platform/adapters/README.md` and `tests/architecture/README.md` for the contracts and limitations.
