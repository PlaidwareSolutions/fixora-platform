# platform/

Cross-cutting platform capabilities shared by all domains and apps (Repository & Workspace
Specification section 2). Each capability is a workspace package one level deep, named
`@fixora/platform-<dir>` (the convention set by the first one, FIX-PLAT-001), and is populated by
its owning Wave 0 requirement. Nothing in this directory is created by FIX-REPO-001.

| Directory                              | Package                          | Status                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Owner                                                                          |
| -------------------------------------- | -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `config/`                              | `@fixora/platform-config`        | implemented by **FIX-PLAT-001**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | typed configuration                                                            |
| `errors/`                              | `@fixora/platform-errors`        | implemented by **FIX-PLAT-003**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | application errors and API error envelope                                      |
| `observability/`                       | `@fixora/platform-observability` | implemented by **FIX-PLAT-002** (logging, correlation); FIX-OBS-002 adds metrics, tracing and error tracking                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | structured logging and correlation context                                     |
| `database/`                            | `@fixora/platform-database`      | implemented by **FIX-DATA-001** (connection, the fourteen-schema baseline), **FIX-DATA-002** (source-controlled migrations, `db:migrate`, `db:validate`, the `platform.schema_versions` ledger) and **FIX-DATA-003** (the transaction foundation: `Database.transaction`, plain parameterised SQL, `jsonParam`, statement error normalisation); repositories live inside their domains                                                                                                                                                                                                                                                                          | PostgreSQL system of record                                                    |
| `auth/`                                | `@fixora/platform-auth`          | implemented by **FIX-PLAT-004** (the authentication provider port, the normalised `Principal`, `Bearer` parsing, the four `AUTH_*` errors, a test provider) and **FIX-PLAT-005** (deny-by-default authorisation: `definePermission`, the `Authorizer` port, `DENY_ALL_AUTHORIZER`, `authorize`, `AUTH_FORBIDDEN` and `AUTH_AUTHORIZER_UNAVAILABLE`, a test authoriser)                                                                                                                                                                                                                                                                                          | authentication provider abstraction, auth context and authorisation primitives |
| `auth-stytch/`                         | `@fixora/platform-auth-stytch`   | implemented by **FIX-HO-001** (the Stytch adapter of the `AuthenticationProvider` port over Stytch's `sessions/authenticate` HTTPS API on an injected `fetch`, no SDK; the `stytch` configuration section with `AUTH_PROVIDER`; unverified against a live project until the owner creates one, OD-HO-001-03)                                                                                                                                                                                                                                                                                                                                                    | FIX-HO-001                                                                     |
| `audit/`                               | `@fixora/platform-audit`         | implemented by **FIX-SEC-003** (write-only `recordAuditEvent` in the caller's transaction; the `platform.audit_events` table and its append-only triggers are migration `0002` of `@fixora/platform-database`)                                                                                                                                                                                                                                                                                                                                                                                                                                                  | FIX-SEC-003                                                                    |
| `policy/`                              | `@fixora/platform-policy`        | implemented by **FIX-PLAT-006** (the policy evaluation mechanism: `definePolicy`, governed placeholders, the `PolicySource` port, `evaluatePolicy`, the decision record, four `POLICY` errors; the policy data is Trust & Risk's, in `risk`)                                                                                                                                                                                                                                                                                                                                                                                                                    | FIX-PLAT-006                                                                   |
| `feature-flags/`                       | `@fixora/platform-feature-flags` | implemented by **FIX-PLAT-007** (the release-control resolution mechanism: `defineFlag`, the `FlagSource` port, `resolveFlag` with environment, market, trade, cohort and stable percentage targeting, off by default with an explicit reason; no flag store yet)                                                                                                                                                                                                                                                                                                                                                                                               | FIX-PLAT-007                                                                   |
| `adapters/`                            | `@fixora/platform-adapters`      | implemented by **FIX-PLAT-008** (the provider adapter conventions: the `ProviderCallContext` every port receives, the four `PROVIDER` failure codes with their outcome, `providerFailure`, and the scripted fake on `./testing`; no vendor, adapter or SDK)                                                                                                                                                                                                                                                                                                                                                                                                     | provider adapter conventions                                                   |
| `api-contract/`                        | `@fixora/platform-api-contract`  | implemented by **FIX-API-002** (the OpenAPI contract pipeline: loads `contracts/api/openapi.yaml`, validates it against the API & Contract Specification section 24 rules, generates the artefacts under `contracts/generated/api` and fails when they are stale, compares the document with the last accepted contract for breaking changes; `pnpm contracts:validate` and `pnpm contracts:generate`)                                                                                                                                                                                                                                                          |
| `events/`                              | `@fixora/platform-events`        | implemented by **FIX-EVT-001** (the canonical event contracts: loads `contracts/events`, the registry mirror of the 161 catalogued identities with their registration status, the envelope v1 schema and every registered payload schema and example; `validateEvent`, `assertValidEvent`, the `events:validate` command and the contract suite; publishes nothing)                                                                                                                                                                                                                                                                                             | FIX-EVT-001                                                                    |
| `outbox/`                              | `@fixora/platform-outbox`        | implemented by **FIX-EVT-002** (the transactional outbox: `createOutbox(...).append(tx, input)` validates a canonical event through the FIX-EVT-001 contracts and inserts it into `platform.outbox_events`, migration `0003`, inside the caller's transaction; `readOutboxBacklog`) and **FIX-EVT-003** (the dispatcher: `createOutboxDispatcher` claims due rows, publishes them through an `EventPublisher`, marks them published or records the failure with back-off, parks a row at the maximum attempts into `platform.job_failures`, migration `0005`; `retryParked`, `readDispatchFailures`, `readOpenJobFailures`)                                     | FIX-EVT-002, FIX-EVT-003                                                       |
| `idempotency/`                         | `@fixora/platform-idempotency`   | implemented by **FIX-EVT-004** (consumer idempotency: `consumeOnce(tx, { consumer, event }, handle)` records a processed event in `platform.idempotency_records`, migration `0004`, inside the consumer's transaction and runs the effects on a first delivery only); the HTTP idempotency middleware and store are FIX-API-003                                                                                                                                                                                                                                                                                                                                 | FIX-EVT-004, FIX-API-003                                                       |
| `queues/`                              | `@fixora/platform-queues`        | implemented by **FIX-DATA-005** as the Redis foundation (the `fixora:{environment}:{purpose}:{entity}:{id}` namespace with its purposes, owners and TTL rules, the `RedisStore` port with cache and lease-lock primitives, the `REDIS_URL` section and the ioredis adapter behind the port) and **FIX-EVT-003** as the BullMQ topology (the four queue names, the `fixora:{environment}:queue` prefix, the connection BullMQ requires and the event publisher the outbox dispatcher uses); the consumer runner arrives with the first registered consumer                                                                                                       | FIX-DATA-005, FIX-EVT-003                                                      |
| `webhooks/`                            | `@fixora/platform-webhooks`      | implemented by **FIX-API-005** (the inbound webhook foundation: the `WebhookVerifier` port a provider adapter implements, the normalised `VerifiedWebhook`, `WEBHOOK_SIGNATURE_INVALID` and `WEBHOOK_PAYLOAD_INVALID`, the four webhook namespaces, `signaturesEqual`, `hmacSha256`, `bodyFingerprint`, and a test-only HMAC verifier on `./testing`; vendor-neutral, no provider selected)                                                                                                                                                                                                                                                                     |
| `realtime/`                            | `@fixora/platform-realtime`      | implemented by **FIX-API-006** (the status-stream foundation: the thin `StatusNotice`, the `sync` and `changed` event names, the SSE wire formatting and the `StatusNotifier` port with a process-local implementation; browser-safe, non-authoritative, no Redis)                                                                                                                                                                                                                                                                                                                                                                                              |
| `storage/`                             | `@fixora/platform-storage`       | implemented by **FIX-DATA-004** (private object storage: the `ObjectStore` port, the object metadata contract the owning domains store, scoped keys, short-lived signed upload and read links by AWS Signature Version 4 on `node:crypto`, `verifyUpload`, the Cloudflare R2 adapter and the `storage` configuration section; no SDK, no table, no bucket)                                                                                                                                                                                                                                                                                                      |
| `security/`                            | `@fixora/platform-security`      | implemented by **FIX-SEC-002** (server-side security controls: the fixed-window rate limiter over the `RedisStore` port, keyed by a SHA-256 digest of the authenticated identity and failing closed, `RATE_LIMITED` and `RATE_LIMIT_UNAVAILABLE`, the vendor-neutral `HumanChallengeVerifier` port with a Cloudflare Turnstile siteverify adapter on an injected `fetch` and a scripted test verifier; no SDK, no route bound, no variable, key or threshold); FIX-SEC-001 delivered its secret and environment conventions and leakage guardrails as repository tooling (`pnpm secrets:scan`, the browser rules of `tests/architecture`, `pnpm bundles:check`) | FIX-SEC-001 (conventions and guardrails, delivered as tooling), FIX-SEC-002    |
| `retention/`                           | `@fixora/platform-retention`     | implemented by **FIX-DATA-007** (the retention registry: `RETENTION_CLASSES` with each data class's owner, window, deciding source (FD-14 statement 8), classification, status and the export name of the owner's expiry operation; its validation with codes only; the UTC window reading `windowParams` and `readRetentionCutoff`; the `RetentionOperation` contract each owning package implements; the scheduled expiry job `retention-expiry` with its audited, budgeted batches, the `retention_expiry` configuration section and the retention metrics; deletes no row itself)                                                                           | FIX-DATA-007                                                                   |
| `scheduler/`                           | `@fixora/platform-scheduler`     | implemented by **FIX-DATA-007** (the minimal job scheduler of the worker deployables: the `ScheduledJob` contract, the run-state row and PostgreSQL row lease on `platform.scheduled_jobs`, a loop that runs each job at start and an interval after its previous run ended without overlap, a fresh correlation per run, and the `scheduler.*` metrics; no cron framework, queue or Redis)                                                                                                                                                                                                                                                                     | FIX-DATA-007                                                                   |
| `payments/`                            | `@fixora/platform-payments`      | implemented by **FIX-COM-006 Part 1** (the `PaymentGateway` and `MarketplacePayoutProvider` ports with the payment entry on the provider's own page or fields, strict answer validation, the provider-call record of ADR-0019 (Accepted 2026-11-25) with its claim, dispatch, completion and resolution in the caller's transaction, provider facts only this package mints, payment webhook normalisation, and a scripted fake on `./testing`; no provider, SDK, key or configuration until OD-W6-17 and Part 2)                                                                                                                                               | FIX-COM-006                                                                    |
| `integrations/`                        | `@fixora/platform-integrations`  | implemented by **FIX-ECO-006** (the `PartnerPort`, the scripted fake partner on `./scripted` refused in Production, the signed `fixora-v1` webhook scheme both ways with a two-secret rotation overlap, integration secrets by `INTEGRATION_SECRET_*` variable name, and the outbound transport with its destination guard: HTTPS on 443 only, refused ranges after resolution, the checked address pinned, TLS verified, no proxy, no redirect, capped bodies; no partner SDK)                                                                                                                                                                                 | FIX-ECO-006                                                                    |
| `ai/`, `notifications/`, `geospatial/` |                                  | not yet created                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | the owning requirements, following the FIX-PLAT-008 adapter conventions        |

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
  envelope and the translation of thrown values are FIX-PLAT-003's; the API request pipeline of
  FIX-API-001 (`apps/api/src/http`) applies them to every request.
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
- **Providers through `@fixora/platform-adapters`.** A capability that integrates an external
  provider declares a port with capability-named methods, Fixora-shaped inputs and outputs and the
  `ProviderCallContext`; its concrete adapter is the only module that imports the vendor SDK and
  translates every vendor exception or unusable response into `providerFailure(...)` with one of
  the four `PROVIDER` codes, whose code carries the outcome (`not-applied` or `unknown`; an unknown
  outcome is never success and never retried blindly). The bootstrap composes one adapter and
  injects it; business logic depends on the port. Tests script `@fixora/platform-adapters/testing`
  or a stub behind the same port; that entry is test-only and `@fixora/eslint-config` refuses it
  elsewhere (FIX-PLAT-008).
- **Events through `@fixora/platform-outbox`.** An owning operation that makes a critical state
  change appends the canonical event announcing it with `outbox.append(tx, input)` in the same
  transaction, inside the request's or job's unit of work, so the change and its event commit or
  roll back together (Constitution sections 5.7 and 6.5). The outbox validates the event through
  the FIX-EVT-001 contracts before any statement, mints the event identity and recorded time, takes
  the correlation from the unit of work and writes one row; a stored row's event columns are
  immutable. Publishing the row is the dispatcher's (FIX-EVT-003); recognising a redelivered event
  is the consumer's (FIX-EVT-004) (FIX-EVT-002). `fixora-worker` runs the outbox dispatcher
  (FIX-EVT-003): it claims due rows, publishes each as a BullMQ job with the event id as the job id,
  marks it published or records the failure with back-off, and parks a row that exhausts its
  attempts into `platform.job_failures`, visible and retryable, never deleted.
- **Consumers through `@fixora/platform-idempotency`.** A consumer applies a delivered event with
  `consumeOnce(tx, { consumer, event }, handle)`: the processed-event marker and the consumer's
  effects are written in one transaction, so a redelivered event finds the marker and applies
  nothing, and a failed handler rolls both back for the next delivery (Constitution sections 6 and
  10; Catalog sections 6 and 8). In-transaction effects only; an external side effect needs a
  protocol a later requirement decides (FIX-EVT-004).
- **Provider webhooks through `@fixora/platform-webhooks`.** A provider's callback enters
  `fixora-api` at `/webhooks/<namespace>/<provider>`, is verified by that provider's adapter
  (`WebhookVerifier`) before anything is recorded, and is applied once per provider event id by
  `receiveOnce` of `@fixora/platform-idempotency` in one transaction with the owning domain's handler,
  which records its own provider event and appends its own events through the outbox (FIX-API-005).
- **Status streams through `@fixora/platform-realtime`.** A stream is a convenience projection: an
  authorised `GET /api/v1/<resource>/{id}/events` of `fixora-api` starts every connection with `sync`
  and sends only `changed` notices, which the owning domain publishes through the `StatusNotifier`
  after its transaction commits; the client always refetches the authoritative resource (FIX-API-006).
- **Files through `@fixora/platform-storage`.** An owning domain authorises the caller on its own
  metadata row, signs a short-lived scoped upload or read link to its private R2 bucket, and marks the
  row verified only after `verifyUpload` has checked the stored object (FIX-DATA-004).
- **Redis through `@fixora/platform-queues`.** Every key is `fixora:{environment}:{purpose}:{entity}:{id}`
  with a purpose from a closed, owned set; every write through the `RedisStore` port carries a TTL;
  the cache primitive holds derived copies and the lease lock coordinates a step without ever being
  a correctness mechanism (Constitution sections 7 and 10; Data Architecture sections 19 and 20).
  Redis is reconstructible: loss of it is recovered from PostgreSQL, R2 and provider state. The
  client is hidden behind the port; the queue topology is a later requirement (FIX-DATA-005).
- **Release control through `@fixora/platform-feature-flags`.** A code path that is being rolled
  out declares its flag once with `defineFlag` (key, owner, description; never a default) and
  branches on `resolveFlag` with the request's environment and, where they apply, market, trade,
  cohort and a rollout subject. A flag only selects between code paths: it never authorises,
  records consent, establishes safety or replaces business policy, and the package depends on
  neither the authorisation nor the policy package. Missing, invalid or unreachable state and an
  unmatched rule all resolve off with an explicit reason. No flag store, write command, client
  delivery, event, audit, cache, log or error code exists here; the store and its ownership are
  open (FIX-PLAT-007).
