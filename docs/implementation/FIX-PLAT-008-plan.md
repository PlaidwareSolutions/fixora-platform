# FIX-PLAT-008 - Implementation Record

**Requirement:** FIX-PLAT-008 - Provider adapter conventions
**Wave / Sequence:** 0 - Platform Foundation / 18 of 41
**Branch:** `req/FIX-PLAT-008` (created from `main` commit `7f1b45a9d9d51118ee16c0fcf6f1c3cc95064426`, equal to `origin/main`)
**Phase:** 1 (plan before code)
**Status:** PHASE 1 PLAN PROPOSED, awaiting human review. The requirement record stays READY;
nothing is implemented, no test is added or changed, and the co-founder progress report is
untouched.

This record exists because the Repository & Workspace Specification section 11 places
implementation plans at `docs/implementation/<requirement-id>-plan.md`. It does not override
architecture authority. The Master Requirements Catalog is not modified. Section 1 is the Phase 1
plan; section 2 will hold the Phase 2 implementation record after approval. Unlike earlier
requirements, this Phase 1 plan is committed and pushed on its own so that it can be reviewed at a
pinned commit by the engineering control pilot (`engineering/control/README.md`); that review is
advisory and human approval remains the only gate to Phase 2.

## 1. Proposed Plan (Phase 1, 2026-10-09)

### 1.1 Understanding

Give Fixora one convention for putting every external provider (identity, storage, payments, AI,
messaging, maps, partners) behind a Fixora-owned port, so that business code never depends on a
vendor SDK, a provider can be replaced or faked without rewriting callers, and a provider failure
is never mistaken for success. The sources agree on the principles and leave the mechanics open:

- **Vendor SDKs only in adapters.** "Provider SDKs MUST NOT be imported into domain entities,
  aggregates, or domain policy"; "Provider calls SHOULD be made through adapters/ports"; "Provider
  replacement SHOULD NOT require rewriting core domain logic" (Architecture Constitution section
  14); "Provider-specific integrations MUST be behind adapters"; "Fixora business logic MUST depend
  on Fixora interfaces, not vendor SDKs" (Day-4 Target Architecture section 3.9); allowed
  `platform adapter -> vendor SDK`, forbidden `controller -> provider SDK` (Repository & Workspace
  Specification section 6); "Claude must not put provider SDK calls directly inside controller or
  domain classes" (Initial Deployment Specification section 42).
- **It must be enforced automatically.** CI must reject "Vendor SDK imports outside adapters"
  (Workspace Specification section 14); "No direct provider SDK use outside adapter packages"
  (Initial Deployment Specification section 35); "no provider SDKs in domain/application layers
  where prohibited" (Constitution section 30). Today only domains are covered
  (`ARCH_DOMAIN_EXTERNAL_IMPORT`); `tests/architecture/README.md` lists "provider SDKs in
  applications and controllers" as not covered, with FIX-PLAT-008 named.
- **Deterministic fakes are required.** "External providers should have sandbox/fake adapters. The
  system should support deterministic fake providers for: AI, payments, messaging, maps/routing,
  identity events" (Initial Deployment Specification section 33); "Provider adapters have
  deterministic test implementations" and "No production business feature depends on direct vendor
  SDK code" (section 73, items 18 and 19).
- **Failure is never success.** "Ambiguous external outcomes MUST remain ambiguous until
  reconciled" (Constitution section 23); "Fixora MUST NOT silently convert provider timeout or
  malformed output into a valid AI result" (section 11.9); "Retries should be explicit", with
  retryable examples "Temporary provider timeout / Rate limit / Network failure" and non-retryable
  "Invalid payload ... Permanent provider rejection" (Initial Deployment Specification section 51);
  "Provider/network ambiguity never becomes assumed success" (Ecosystem Domain Specification
  section 17).
- **Values are not given.** No source defines a timeout, retry count, backoff or circuit-breaker
  value; "Default timeout" and "Provider endpoint" are configuration (Day-4 section 37.1), and the
  provider vendors themselves are unresolved (Constitution section 33; Day-4 section 69: "These
  MUST remain configurable and adapter-driven until approved").

FIX-PLAT-008 therefore delivers conventions plus the minimum mechanism that makes them checkable:
(1) a small, vendor-free package `@fixora/platform-adapters` with a provider failure
classification, a `ProviderFailure` error, a bounded `invokeProvider` call wrapper that has no
default timeout and never retries, and a deterministic fault-control helper for fakes on a
test-only entry; (2) architecture rules that reject a provider SDK outside its registered adapter
package, any ungoverned third-party module in runtime source of applications and platform
packages, and a test-only entry imported by runtime code; and (3) the written convention. No vendor
is selected, no concrete adapter or port for a business capability is created, and nothing is
configured or deployed.

### 1.2 Sources read

`CLAUDE.md`; Architecture Constitution (sections 3, 9 to 11, 14, 15, 20, 22, 23, 29, 30, 33);
Claude Build System Reference (sections 6, 12 to 14, 17, 18); Claude Engineering Operating Manual
(sections 3, 4, 6, 7, 10, 12, 16, 18, 19, 24); Repository & Workspace Specification (sections 2 to
6, 8, 11, 14, 15); Initial Deployment Specification (sections 4, 6, 10, 11, 15, 16, 18, 25 to 27,
29 to 33, 35, 40 to 45, 50, 51, 57, 58, 64 to 67, 69, 72, 73); Day-4 Target Architecture (sections
3.9, 3.10, 5, 7.12, 15.3, 18, 24, 28, 29, 33, 34, 37, 40, 43, 44, 47, 55, 69, 71) and its source of
truth; Ecosystem Domain Specification (all sections; required reading); API & Contract
Specification (sections 6 to 8, 12, 18, 22, 23, 28, 30, 32); Data Architecture (sections 3, 5, 8,
9, 21, 28, 29, 31); Canonical Event Catalog (sections 8, 10, 11, 18, 20, 23, 27); Railway +
Cloudflare Deployment Manifest (sections 1, 3, 7 to 11, 17); Client & Experience Standard
(sections 5, 8, 19, 30); `docs/adr/README.md` (no ADR exists); the requirement, its prompt, the
execution sequence and manifest, the catalog rows for FIX-PLAT-008, FIX-API-005 and FIX-DATA-004;
the FIX-REPO-005, FIX-PLAT-004 and FIX-PLAT-007 implementation records; the progress report and its
Appendix C; `platform/README.md`; the sources and READMEs of `@fixora/platform-auth`,
`@fixora/platform-database` (`pg-driver.ts`, `driver.ts`), `@fixora/platform-errors`,
`@fixora/platform-observability`, `@fixora/platform-policy`, `@fixora/platform-feature-flags`;
`tests/architecture` (rules, `allowlist.ts`, `resolve.ts`, README); `scripts/validate-workspace.mjs`
and its package-list test; `engineering/control/*`.

### 1.3 Baseline verification (2026-10-09)

| Check                                       | Result                                                                                                                                                                       |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `git checkout main && git pull --ff-only`   | fast-forwarded 19 commits (pull request #37, engineering control pilot tooling; no requirement change)                                                                       |
| `git rev-parse HEAD` / `origin/main`        | both `7f1b45a9d9d51118ee16c0fcf6f1c3cc95064426` (merge of pull request #37)                                                                                                  |
| working tree                                | clean; branch `req/FIX-PLAT-008` created                                                                                                                                     |
| `node scripts/progress-metrics.mjs`         | catalog 208; DONE 17, IN PROGRESS 0, NOT STARTED 191, BLOCKED 0; last completed FIX-PLAT-007; next FIX-PLAT-008                                                              |
| `node scripts/progress-metrics.mjs --check` | exit 1 with exactly the two inherited `PROGRESS_REPORT_STALE` findings (report cites `d64e9c1`, `main` is `7f1b45a`); the known reconciliation loop, not repaired on a branch |

### 1.4 The authoritative requirement (`docs/requirements/wave-0/FIX-PLAT-008.md`)

| Field              | Value                                                                                                                                                                                                                         |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Status             | READY                                                                                                                                                                                                                         |
| Wave / sequence    | 0; 18 of 41; P0                                                                                                                                                                                                               |
| Owner              | `platform/adapters`                                                                                                                                                                                                           |
| Dependencies       | FIX-REPO-003 (requirement, sequence and manifest agree; DONE)                                                                                                                                                                 |
| Required reading   | Architecture Constitution, Ecosystem Domain Specification                                                                                                                                                                     |
| Business objective | "Define provider adapter conventions and test fakes."                                                                                                                                                                         |
| Rules              | "If a library/vendor is not fixed, prefer an interface and test fake"; "External dependency unavailable: surface explicit failure; never convert ambiguity to success"; "Infrastructure lifecycle states must be explicit when retry/failure exists"; "Vendor SDKs stay behind adapters" |
| Acceptance         | AC-01 a provider can be substituted without domain/controller SDK coupling; AC-02 Constitution satisfied; AC-03 a deliberate violation/failure is caught by automated validation/test; AC-04 applicable root checks green; AC-05 config/contracts/manifests/docs updated, no committed secret; AC-06 completion report |
| Definition of Done | acceptance criteria pass; applicable checks pass; contracts/manifests/environment examples current; security, observability and failure behaviour explicit; no hidden decision                                           |
| Out of scope       | Wave 1+ journeys; production Railway; thirteen microservices; unapproved infrastructure; final commercial/risk thresholds                                                                                                     |

### 1.5 Discrepancy table

| #   | Topic                       | Source A                                                                                                         | Source B                                                                                                                                                                  | Proposed interpretation                                                                                                                                                                         | Human approval |
| --- | --------------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| 1   | Package location            | Requirement owner `platform/adapters`                                                                            | Workspace Specification 2 and Initial Deployment Specification 4 list no `adapters/` directory; capabilities live in `platform/ai`, `payments`, `notifications`, ...      | a small shared package at `platform/adapters` for the cross-provider mechanism; every concrete port and adapter stays in its capability's package (AD-2)                                       | **yes (D-1)**  |
| 2   | Scope of the SDK ban        | Constitution 14.1: domain entities, aggregates, policy; 14.2 "SHOULD"                                            | Day-4 3.9 "MUST be behind adapters"; Workspace 6 forbids `controller -> provider SDK`; Workspace 14 and Initial Deployment 35: "outside adapter(s)"                         | the strictest reading: a provider SDK is imported only by its registered adapter package; domains, applications and other platform packages never import one (AD-3)                            | **yes (D-10)** |
| 3   | "Adapter package" undefined | Initial Deployment 35 "adapter packages"; Workspace 14 "adapters"                                                | No source defines which packages are adapters                                                                                                                              | a governed registry maps each provider SDK to the one platform package allowed to import it; `pg` -> `platform/database` is the only entry today (AD-3)                                          | **yes (D-10)** |
| 4   | Timeouts and retries        | Ecosystem 16, Initial Deployment 18: jobs define timeout, backoff, maximum attempts; Day-4 33.1 retry/circuit breaker SHOULD | No numeric value anywhere; Day-4 37.1: "Default timeout" is configuration; Initial Deployment 51 "Retries should be explicit"                                               | the wrapper takes a required timeout and has no default; it never retries; retry and backoff belong to the caller or job contract (FIX-DATA-005); no circuit breaker (AD-4, AD-5)             | **yes (D-5, D-6)** |
| 5   | Provider error codes        | API & Contract 6 and Initial Deployment 50: `PROVIDER_*` and `INTEGRATION_*` categories                          | No source says which applies when; `platform/errors` README: provider codes are defined by "the requirements that own those behaviours"; a test fixture names `PROVIDER_TIMEOUT` owned by FIX-PLAT-008 | no `AppError` code; each capability translates a `ProviderFailure` into its own codes, as `AUTH_PROVIDER_UNAVAILABLE` already does (AD-6)                                                     | **yes (D-7)**  |
| 6   | Where fakes live            | Initial Deployment 33 and 73 require deterministic fakes                                                          | No location or naming convention; `@fixora/test-utils` exists; precedent: `./testing` entry of the package that owns the port (auth, policy, flags); observability exports its memory sink from the root | fakes live on the `./testing` entry of the port's package, and runtime code may not import a `./testing` entry (AD-7)                                                                         | **yes (D-9, D-11)** |
| 7   | Catalog metadata            | Catalog: owner `platform`, deps `-`                                                                              | Requirement: `platform/adapters`, FIX-REPO-003                                                                                                                            | follow the requirement; the catalog rows are extended (AD-1)                                                                                                                                   | no (precedent) |

### 1.6 Current-state inventory

| Area                                    | State                                                                                                                                                                                                                               |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `platform/adapters/`                    | does not exist; `platform/README.md` has no `adapters/` row; its `ai/`, `payments/`, `notifications/`, `realtime/`, `geospatial/` row reads "FIX-PLAT-008 conventions, then the owning requirements"                              |
| Runtime third-party dependencies        | `next`, `react`, `react-dom` in the five web clients; `pg` in `platform/database`; tooling only in `packages/eslint-config` and `packages/test-utils`; `apps/api`, `apps/worker`, `apps/ai-worker`, domains and all other packages have none |
| Existing adapter                        | `platform/database/src/pg-driver.ts`, the only vendor adapter: behind the internal `Driver` seam, translates every vendor error into `DriverQueryError` with fixed text and the original on `cause`; fake in `src/test-support/` |
| Existing ports                          | `AuthenticationProvider` (`verify` throws on operational failure; "owns its own expiry check, timeout and retry policy (adapter conventions: FIX-PLAT-008)"), `Authorizer`, `PolicySource`, `FlagSource`, `LogSink`               |
| Existing fakes                          | `./testing` entries of auth, policy and feature-flags (deterministic, frozen, `setUnavailable`, call counts); observability `createMemorySink` on the root entry                                                                   |
| Architecture suite                      | 12 `ARCH_*` codes; only `ARCH_DOMAIN_EXTERNAL_IMPORT` inspects third-party imports, and only under `domains/*/src`; the scan covers every source file including tests and tool configuration                                       |
| Errors                                  | categories include `PROVIDER` and `INTEGRATION`; the only provider code is `AUTH_PROVIDER_UNAVAILABLE` (503, retryable)                                                                                                           |
| Configuration and environment templates | no provider section or variable; Deployment Manifest 7 names `AUTH_PROVIDER_*`, `R2_*`, `PAYMENT_PROVIDER_*`, `AI_PROVIDER_*`, `EMAIL_PROVIDER_*`, `SMS_PROVIDER_*`, `MAPS_PROVIDER_*` and says "Exact variable names are defined in typed config during Wave 0" |

### 1.7 Requirement dependency audit

| Kind             | Value                                                                                                                                                                                        | Status      |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| Declared         | FIX-REPO-003 (workspace package contract, presets, test utilities)                                                                                                                           | DONE        |
| Implied, tooling | FIX-REPO-005 architecture suite (extended here), FIX-SEC-001 browser rules (unchanged)                                                                                                       | DONE        |
| Implied, runtime | none: the package depends on no other workspace package (D-2, D-7)                                                                                                                          | -           |
| Downstream       | FIX-API-005 (inbound webhook framework) and FIX-DATA-004 (R2) declare FIX-PLAT-008; the AI, payment, notification and geospatial capabilities, FIX-OBS-002 (provider metrics) and the Ecosystem domain follow the convention | not started |

### 1.8 Ownership and architecture analysis

| Question                                | Answer                                                                                                                                                                                                                            |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Owning package                          | new `@fixora/platform-adapters` at `platform/adapters` (D-1)                                                                                                                                                                      |
| Who owns a port                         | the capability that needs the provider: `platform/storage`, `platform/ai`, `platform/payments`, `platform/notifications`, `platform/geospatial`, `platform/auth` (Initial Deployment Specification 6 and 41 to 44); never this package |
| Who owns an adapter                     | the same capability package, as the only importer of its vendor SDK, registered in the architecture suite (D-10)                                                                                                                 |
| May import it                           | platform capability packages and their adapters; domain application layers and backend handlers that need `isProviderFailure` to branch on a failure                                                                            |
| It must not import                      | any domain, any vendor SDK, any other platform package (no `platform-errors`, `platform-config`, `platform-observability` dependency)                                                                                           |
| Browser                                 | pure TypeScript with no Node.js API, library preset (D-2); it holds no secret and no vendor code                                                                                                                                 |
| Speculative abstractions not introduced | a provider registry or discovery, a generic `Provider<T>` base class, retry/backoff helpers, a circuit breaker, health or degradation state, provider metrics, a webhook framework, any concrete port, any vendor adapter          |

### 1.9 Findings and hand-off audit

Inherited owners are copied verbatim from Appendix C of the progress report; nothing is reassigned
or resolved in Phase 1. New findings take no owner unless a source names one.

| ID    | Finding                                                                                                                                                                                                                                          | Current owner                                                                                                 | FIX-PLAT-008 responsibility                                                                                                  |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| AD-1  | Catalog: owner `platform`, deps `-` (extends the catalog rows)                                                                                                                                                                                   | Requirements governance                                                                                       | recorded                                                                                                                     |
| AD-2  | No approved layout contains `platform/adapters`; the requirement names it as the owner                                                                                                                                                           | none                                                                                                          | D-1                                                                                                                          |
| AD-3  | "Adapter package" is never defined, and the reach of the SDK ban differs across five documents                                                                                                                                                  | none                                                                                                          | D-10 (strictest reading, governed registry)                                                                                  |
| AD-4  | No source defines a timeout, retry, backoff or circuit-breaker value or default                                                                                                                                                                  | none                                                                                                          | no value is chosen; the wrapper requires a timeout from configuration                                                       |
| AD-5  | Integration health and degradation (`DEGRADED`, `PartnerHealthCheck`) belong to Ecosystem (Wave 10); no owner for platform-provider health or circuit breaking                                                                                 | none                                                                                                          | not delivered                                                                                                                |
| AD-6  | `PROVIDER_*` and `INTEGRATION_*` categories coexist with no rule for which applies                                                                                                                                                               | none                                                                                                          | no code defined (D-7)                                                                                                        |
| AD-7  | Fakes have no location or naming convention, and observability exports its memory sink from the root entry, unlike auth, policy and flags                                                                                                       | none                                                                                                          | convention written (D-9); observability not changed                                                                          |
| AD-8  | An Ecosystem partner adapter cannot live in the domain (no third-party imports) and a platform adapter cannot implement a domain port (no platform-to-domain import), so where partner-specific adapters live is unresolved                       | none                                                                                                          | recorded; the convention describes the platform-port route only                                                              |
| AD-9  | AI interface names differ (Day-4 18: `VisionModel`, `AnalyzeRepairEvidence`; Initial Deployment 42: `VisionProvider`, `AnalyzeDiagnosticEvidence`)                                                                                                | none                                                                                                          | recorded; no AI port created                                                                                                 |
| AD-10 | Webhook routes differ (`/webhooks/payments/*` against `/webhooks/payments/{provider}`), and only `commerce.provider_events` stores provider events                                                                                              | none                                                                                                          | recorded for FIX-API-005                                                                                                     |
| AD-11 | Provider latency and error metrics (Initial Deployment 45) have no Wave 0 mechanism                                                                                                                                                              | none                                                                                                          | `ProviderFailure` carries provider, operation and kind for a later metric; no metric emitted                                |
| A-9   | Once an authentication adapter throws, `@fixora/platform-auth` cannot distinguish an adapter programming failure from a genuine provider outage                                                                                                  | None assigned by FIX-PLAT-004                                                                                 | the `faulty` kind makes the distinction expressible; `platform/auth` is not changed, so the finding stays open                |
| A-12  | No source defines a timeout or retry bound for a provider verification call                                                                                                                                                                     | None recorded by FIX-PLAT-004                                                                                 | not resolved (AD-4); the convention requires each adapter to take its timeout from configuration                             |
| A-8   | No identity provider is selected, so no provider adapter and no authentication configuration exist                                                                                                                                              | Founders and the Architecture Decision Record process, as recorded by finding A-8; no owning requirement named | none; no vendor selected                                                                                                     |
| Z-9   | `authorize` cannot tell a programming failure from an outage once an `Authorizer` throws                                                                                                                                                        | None assigned by FIX-PLAT-005                                                                                 | not changed                                                                                                                  |
| R6    | Workspace Specification 6 names neither `platform -> packages` nor `platform -> platform`; `pg` is the first `platform -> third-party` edge, allowed as `platform adapter -> vendor SDK`                                                       | Specification governance                                                                                      | `pg` becomes the first registry entry; no edge added by this package                                                         |

### 1.10 Scope

**In scope**

- `@fixora/platform-adapters`: the `ProviderFailureKind` classification, `ProviderFailure`,
  `isProviderFailure`, `invokeProvider`, and the deterministic `createFakeProviderControl` on a
  test-only entry (AC-01, AC-03).
- Three architecture rules with fixtures and the governed provider-SDK registry and runtime-library
  allowlist (AC-01, AC-03).
- The written convention: the package README, `platform/README.md`, `tests/architecture/README.md`
  and the root README row (AC-05).
- An AC-01 substitution test: a test-only port with two adapters over two stand-in "vendor" modules,
  consumer code unchanged, plus the fake.
- The workspace snapshot line and the lockfile importer.

**Out of scope**

- Any concrete port (storage, AI, payments, notifications, geospatial, realtime) or vendor adapter,
  and any vendor selection.
- Configuration sections or environment variables; retries, backoff, circuit breakers, health,
  degradation, metrics; the inbound webhook framework (FIX-API-005); partner integration (Ecosystem).
- Changes to `platform/auth`, `platform/database`, `platform/observability` or any other package's
  behaviour.

### 1.11 Design: files

| Path                                                                                                   | Action | Purpose                                                                                                                       |
| ------------------------------------------------------------------------------------------------------ | ------ | ----------------------------------------------------------------------------------------------------------------------------- |
| `platform/adapters/package.json`, `tsconfig*.json`, `eslint.config.js`, `vitest.config.ts`, `README.md` | create | `@fixora/platform-adapters`, library preset; entries `.` and `./testing`; no runtime dependency                               |
| `platform/adapters/src/failure.ts`                                                                     | create | `ProviderFailureKind`, `ProviderFailure`, `isProviderFailure`, label validation                                               |
| `platform/adapters/src/invoke.ts`                                                                      | create | `invokeProvider`                                                                                                              |
| `platform/adapters/src/index.ts`, `src/testing.ts`                                                     | create | root entry; test-only `createFakeProviderControl`                                                                             |
| `platform/adapters/src/*.test.ts`                                                                      | create | section 1.15                                                                                                                  |
| `tests/architecture/src/lib/provider-sdks.ts`                                                          | create | `PROVIDER_SDK_REGISTRY` (`pg` -> `platform/database`) and `RUNTIME_LIBRARY_ALLOWLIST` (`next`, `react`, `react-dom` for web clients) |
| `tests/architecture/src/lib/rules/provider-sdk-outside-adapter.ts`, `ungoverned-external-import.ts`, `testing-entry-in-runtime.ts` and their tests | create | the three rules (D-10, D-11)                                                                       |
| `tests/architecture/src/lib/violation.ts`, `rules/index.ts`, their tests                               | modify | three new codes (12 to 15)                                                                                                    |
| `tests/architecture/README.md`                                                                         | modify | rule rows; the "Not covered here" sentence that names FIX-PLAT-008 is corrected                                              |
| `scripts/validate-workspace.packages.test.mjs`                                                         | modify | one line, `'platform/adapters'`, before `'platform/audit'` (D-12)                                                            |
| `pnpm-lock.yaml`                                                                                       | modify | the new importer only                                                                                                         |
| `platform/README.md`, `README.md`                                                                      | modify | the `adapters/` row and the rewritten "Adapters are the only place for vendor SDKs" contract bullet; the layout row         |
| `docs/requirements/wave-0/FIX-PLAT-008.md`, this record                                                | modify | lifecycle (D-14); the record                                                                                                  |

### 1.12 Design: public API

**`ProviderFailureKind`** (D-3)

| Kind              | Meaning                                                                                                    | `retryable` | Source                                                     |
| ----------------- | ---------------------------------------------------------------------------------------------------------- | ----------- | ---------------------------------------------------------- |
| `unavailable`     | the provider could not answer now: timeout of a read, network failure, rate limit, provider-side outage    | true        | Initial Deployment 51 retryable examples                   |
| `rejected`        | the provider answered and permanently refused the request                                                  | false       | Initial Deployment 51 "Permanent provider rejection"       |
| `outcome-unknown` | a mutation may or may not have taken effect (timeout or unrecognised failure after the request was sent)    | false       | Constitution 23 "Ambiguous external outcomes MUST remain ambiguous until reconciled" |
| `faulty`          | the adapter or its configuration is wrong, or the provider answered outside its contract (malformed output) | false       | Constitution 11.9; Appendix C finding A-9                  |

`retryable` is derived from the kind and is advice to the caller; nothing in the package retries.
`outcome-unknown` is not retryable because a blind retry can duplicate an effect: the caller
reconciles or retries only with an idempotency key (Constitution 10; FIX-EVT-004, FIX-API-003).

**`ProviderFailure extends Error`** (D-4)

- `new ProviderFailure({ provider, operation, kind, cause? })`; frozen fields `provider`,
  `operation`, `kind`, `retryable`. `provider` and `operation` are short labels (lower-kebab or
  dotted tokens, at most 64 characters), validated with a `TypeError` for a programming mistake.
- `message` is fixed text built only from the labels and the kind, for example
  `provider "example" operation "quote.create" failed: outcome-unknown`. No vendor message, payload,
  status body, credential or identifier enters the failure; `cause`, when given, is replaced by an
  `Error` naming only the thrown value's class name (the FIX-PLAT-004 precedent).
- `isProviderFailure(value)` is a structural guard.

**`invokeProvider(call, fn)`** (D-5, D-6)

- `call = { provider, operation, effect: 'read' | 'mutation', timeoutMs, signal?, classify? }`.
  `timeoutMs` is required, a positive integer with an upper safety bound only (for example one
  hour), and **has no default**: the adapter takes it from its configuration section (Day-4 37.1).
- `fn(signal: AbortSignal) => Promise<T>` performs the vendor call; the signal aborts on timeout or
  on the caller's `signal`.
- A value resolved by `fn` is returned unchanged; validating the response shape is the adapter's
  job, and a malformed response is thrown as `faulty`.
- A `ProviderFailure` thrown by `fn` passes through unchanged.
- Any other thrown value goes to `classify(thrown)`, which returns a kind or `undefined`; a throwing
  or invalid `classify` counts as `undefined`.
- Timeout or caller abort: `unavailable` for a read, `outcome-unknown` for a mutation.
- Unclassified failure: `faulty` for a read, `outcome-unknown` for a mutation, so a mutation's
  ambiguity is never narrowed by a guess.
- No retry, no backoff, no logging, no metric, no global state; the timer is always cleared.

**`@fixora/platform-adapters/testing`: `createFakeProviderControl()`** (D-9)

- A deterministic control that a capability's fake uses to script outcomes: `succeed()`,
  `failNext(kind)`, `failAlways(kind)`, `hang()` (never settles until aborted, so timeouts are
  tested with fake timers rather than real waits), `run(operation, produce)`, `callCount`, and
  `calls` (operation labels only). No network, clock, randomness, environment or persistence.

### 1.13 Design: the convention (written into the README)

1. **Port.** A capability that needs an external provider declares a port in its own package, named
   for the Fixora use case rather than the vendor, taking and returning Fixora types only. External
   provider identifiers are returned as integration metadata, never as internal identity
   (Constitution 14.3).
2. **Adapter.** The vendor SDK is imported only by the adapter files of the capability package
   registered for that SDK in `tests/architecture/src/lib/provider-sdks.ts`; registering an SDK is
   part of the requirement that introduces it. Every vendor call goes through `invokeProvider` with
   a timeout from configuration, and every vendor failure leaves the adapter as a `ProviderFailure`.
3. **Errors.** The capability translates a `ProviderFailure` into its own `AppError` codes in the
   `PROVIDER` or `INTEGRATION` category; raw vendor errors never cross the port.
4. **Configuration.** Provider endpoints, credentials and timeouts are a configuration section of
   the capability, named for its category (Initial Deployment 30; Deployment Manifest 7), with
   credentials as secret fields; nothing is read from `process.env` directly and no value is
   committed.
5. **Composition.** The deployable's bootstrap creates one adapter and injects it; there is no
   registry, default instance or discovery.
6. **Fake.** Every port ships a deterministic fake on its package's `./testing` entry that can
   produce every failure kind; runtime code never imports a `./testing` entry.
7. **Retries, idempotency and webhooks** belong to the caller, job contract, idempotency platform
   and inbound webhook framework (FIX-DATA-005, FIX-EVT-004, FIX-API-003, FIX-API-005), never to
   the adapter.

### 1.14 Design: architecture rules (D-10, D-11)

| Code                                   | Rule                                                                                                                                                                                                                                                 |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ARCH_PROVIDER_SDK_OUTSIDE_ADAPTER`    | a module in `PROVIDER_SDK_REGISTRY` (matched by package name, subpaths included) is imported by any file outside the one package registered for it                                                                                                    |
| `ARCH_UNGOVERNED_EXTERNAL_IMPORT`      | runtime source (non-test files under `src/`) of an application or platform package imports a third-party module that is neither a registered provider SDK of that package nor on `RUNTIME_LIBRARY_ALLOWLIST` for that package kind; domains stay covered by `ARCH_DOMAIN_EXTERNAL_IMPORT`; tooling packages and test files are out of scope |
| `ARCH_TESTING_ENTRY_IN_RUNTIME`        | runtime source of any workspace package imports another package's `./testing` subpath                                                                                                                                                                 |

Fail-closed: an unreadable registry or an entry naming a package that does not exist is
`ARCH_SCAN_FAILED`. The second rule is what makes `controller -> provider SDK` detectable before a
vendor is ever named: today `apps/api`, `apps/worker` and `apps/ai-worker` import no third-party
module, so any vendor SDK added to a controller is rejected until it moves behind a registered
adapter. Current state passes all three rules (inventory in section 1.6).

### 1.15 Test matrix

| Evidence                       | Proves                                                                                                                                                                                                                                                         |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `substitution.test.ts`         | **AC-01**: a test-only port with two adapters over two stand-in vendor modules and the fake; the same consumer code produces the same Fixora result with each and the same `ProviderFailure` kinds on failure; the consumer imports neither stand-in module |
| `invoke.test.ts`               | **AC-03 failure paths**: timeout and caller abort per effect; unclassified and mis-classifying failures; pass-through; the timer is cleared; the abort signal reaches `fn`; no retry (one call); invalid `timeoutMs` or labels are `TypeError`               |
| `failure.test.ts`              | kinds and derived `retryable`; frozen fields; fixed message; no vendor text, payload or credential-shaped value survives in `message`, `cause` or serialisation                                                                                               |
| `testing.test.ts`              | the fake control is deterministic and produces every kind; `hang` settles only on abort                                                                                                                                                                        |
| `index.test.ts`                | exports; no runtime dependency; library preset                                                                                                                                                                                                                 |
| Architecture rule tests        | **AC-03 deliberate violations** by fixture: `pg` imported from a domain, an application and another platform package; an unregistered module in `apps/api` source; a `./testing` import in runtime source; the registered adapter and test files pass          |
| `pnpm test:architecture`       | the real repository passes all fifteen rules                                                                                                                                                                                                                   |
| Integration, contract, E2E     | not applicable: no real infrastructure boundary, contract or deployable is introduced                                                                                                                                                                          |

AC/DoD mapping: AC-01 `substitution.test.ts` and the rules; AC-02 section 1.20 and the suite; AC-03
the failure tests, the rule fixtures and one removed live probe (a vendor-named module temporarily
imported in `apps/api` fails `pnpm test:architecture`); AC-04 the root checks; AC-05 the READMEs, no
configuration, contract or manifest affected, no secret; AC-06 section 2.

### 1.16 Security, privacy and failure analysis

| Risk                                         | Control                                                                                                                   |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Vendor SDK leaking into business code        | three architecture rules, fail-closed registry and allowlist                                                              |
| Provider failure read as success             | every failure is a `ProviderFailure`; a mutation's ambiguity stays `outcome-unknown`; malformed output is `faulty`        |
| Duplicate effects through retries            | no retry in the wrapper; `outcome-unknown` is not retryable                                                               |
| Vendor text, payload or credential in errors | fixed message; cause reduced to a class name; tested with credential-shaped samples assembled at runtime (FIX-SEC-001)    |
| Hung calls                                   | required timeout; the call is aborted and the timer cleared                                                               |
| Test fake in production                      | `ARCH_TESTING_ENTRY_IN_RUNTIME`                                                                                           |
| Secrets                                      | none introduced; credentials are configuration secrets of the capability that needs them                                 |

### 1.17 Change impact

New workspace package (lockfile importer, workspace snapshot line); three architecture rules;
READMEs. No migration, table, configuration section, environment variable, endpoint, event, job,
Turbo change, CI change, Railway or Cloudflare change, and no dependency added to the catalog.
Progress report untouched on the branch.

### 1.18 Expected untouched paths

Every other package's source and tests; `platform/auth/**`; `platform/database/**` (the `pg`
adapter is registered, not moved); `platform/observability/**`; `domains/**`; `contracts/**`;
`apps/**`; `turbo.json`; `pnpm-workspace.yaml`; root `package.json`; every `.env.example`;
`docs/progress/**`; `docs/06-build/**`; `docs/execution/**`; `docs/adr/**`; `engineering/**`;
`.github/**`.

### 1.19 Open decisions requiring human approval

| #    | Decision                                                                                                                                                                                                                                                                                    | Recommendation                                                                                                                                       |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| D-1  | **Location.** (a) new `platform/adapters` (`@fixora/platform-adapters`) for the cross-provider mechanism, every concrete port and adapter staying in its capability package; (b) no runtime package: conventions in documentation plus the architecture rules only; (c) put the mechanism in `packages/` | (a): the requirement names it, and the mechanism needs one home that every capability can use; an additive library package is not a deployable, ownership or technology change, so no ADR, but the layout addition is recorded (AD-2) |
| D-2  | Library preset (browser-safe, no Node.js API) and no runtime dependency                                                                                                                                                                                                                     | approve (`platform/README.md` "Browser-safe by default")                                                                                             |
| D-3  | Four failure kinds `unavailable`, `rejected`, `outcome-unknown`, `faulty`, with `retryable` derived (true only for `unavailable`)                                                                                                                                                          | approve; each kind maps to a quoted source                                                                                                           |
| D-4  | `ProviderFailure` carries labels and kind only; fixed message; cause reduced to the thrown class name                                                                                                                                                                                      | approve (FIX-PLAT-004 precedent)                                                                                                                     |
| D-5  | `invokeProvider` requires `timeoutMs` with no default; timeout and unclassified outcomes map by effect as in section 1.12                                                                                                                                                                   | approve: no value is invented                                                                                                                        |
| D-6  | No retry, backoff or circuit breaker anywhere in the package                                                                                                                                                                                                                                | approve: retries are explicit and owned by callers and job contracts                                                                                 |
| D-7  | No `AppError` code; capabilities translate a `ProviderFailure` into their own codes. Alternative: generic `PROVIDER_UNAVAILABLE`, `PROVIDER_REJECTED`, `PROVIDER_OUTCOME_UNKNOWN`, `PROVIDER_FAULTY` owned by FIX-PLAT-008                                                                   | no code: provider codes belong to "the requirements that own those behaviours" (`platform/errors` README); the test fixture named `PROVIDER_TIMEOUT` is unaffected |
| D-8  | The convention of section 1.13 is written into the package and platform READMEs                                                                                                                                                                                                            | approve                                                                                                                                              |
| D-9  | Fakes on the `./testing` entry of the port's package; `createFakeProviderControl` shipped to make fakes consistent. Alternative: document only, no helper                                                                                                                                   | ship the helper; it is small and makes "every failure kind" testable                                                                                 |
| D-10 | `ARCH_PROVIDER_SDK_OUTSIDE_ADAPTER` and `ARCH_UNGOVERNED_EXTERNAL_IMPORT` with a governed registry (`pg` -> `platform/database`) and a runtime-library allowlist (`next`, `react`, `react-dom` for web clients); entries added only by the requirement that needs them, with a comment naming it | approve: the strictest reading of the SDK ban, fail-closed, and green today                                                                          |
| D-11 | `ARCH_TESTING_ENTRY_IN_RUNTIME`. Alternative: leave "test-only by contract"                                                                                                                                                                                                                 | approve: it turns an existing promise into a check                                                                                                   |
| D-12 | Add `'platform/adapters'` to `scripts/validate-workspace.packages.test.mjs`                                                                                                                                                                                                                 | approve (precedent; the FIX-PLAT-004 lesson)                                                                                                         |
| D-13 | No retrofit of `platform/auth`, `platform/database` or `platform/observability`; findings A-9, A-12 and Z-9 stay open                                                                                                                                                                      | approve: retrofits belong to the first concrete adapter                                                                                              |
| D-14 | Lifecycle: READY through Phases 1 to 3; DONE and the boxes only after Phase 4 approval, in the ID-first commit `FIX-PLAT-008 implement provider adapter conventions`; progress report untouched                                                                                            | approve (precedent)                                                                                                                                  |
| D-15 | No ADR: no vendor, technology, deployable or ownership change                                                                                                                                                                                                                               | approve; if the reviewer regards the `platform/adapters` layout addition (D-1) as material, an ADR is proposed before Phase 2 and nothing else changes |

### 1.20 Architecture gate (prompt Phase 1 items)

| Item                    | Answer                                                                                                                                                                      |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Files/packages          | section 1.11                                                                                                                                                                |
| Owner/boundary          | `platform/adapters` for the mechanism; each capability owns its port, adapter, fake and codes                                                                               |
| Data/migrations         | none                                                                                                                                                                        |
| HTTP/OpenAPI            | none                                                                                                                                                                        |
| Events/jobs             | none                                                                                                                                                                        |
| Auth/authz/policy       | none consumed or affected                                                                                                                                                   |
| Idempotency/concurrency | the wrapper never retries; ambiguous mutations are `outcome-unknown` and not retryable; idempotency keys stay with FIX-EVT-004 and FIX-API-003                              |
| Audit/observability     | no audit write, log line or metric; the failure carries provider, operation and kind for a later metric (FIX-OBS-002)                                                       |
| Failure behaviour       | section 1.12; never success on failure; bounded by a required timeout                                                                                                       |
| Tests                   | section 1.15                                                                                                                                                                |
| Environment/deployment  | none                                                                                                                                                                        |
| ADR/open decisions      | no ADR (D-15); D-1 to D-15                                                                                                                                                  |
| Constitution check      | 3 and 30 (platform-owned, no domain import, architecture tests), 10 and 23 (no duplicate effects, ambiguity preserved), 11.6 and 11.9, 14 (vendor isolation), 20, 33 (no vendor chosen) |

### 1.21 Phase 1 validation (2026-10-09)

Only this record was created. Before commit: `git diff --check` is empty; `pnpm exec prettier
--check` passes on this file; the secret scanner's content patterns find nothing in it; the
requirement record stays READY; the progress report is untouched. The record is committed on
`req/FIX-PLAT-008` as `FIX-PLAT-008 phase 1 plan` and pushed for pinned review; no pull request is
opened and no implementation is begun.
