# FIX-PLAT-008 - Implementation Record

**Requirement:** FIX-PLAT-008 - Provider adapter conventions
**Wave / Sequence:** 0 - Platform Foundation / 18 of 41
**Branch:** `req/FIX-PLAT-008` (created from `main` commit `7f1b45a9d9d51118ee16c0fcf6f1c3cc95064426`, equal to `origin/main`)
**Phase:** 1 (plan before code)
**Status:** PHASE 1 PLAN REVISED (revision 2), awaiting human review. The requirement record stays
READY; nothing is implemented, no test is added or changed, and the co-founder progress report is
untouched.

This record exists because the Repository & Workspace Specification section 11 places
implementation plans at `docs/implementation/<requirement-id>-plan.md`. It does not override
architecture authority. The Master Requirements Catalog is not modified. Section 1 is the Phase 1
plan; section 2 will hold the Phase 2 implementation record after approval. Unlike earlier
requirements, this Phase 1 plan is committed and pushed on its own so that it can be reviewed at a
pinned commit by the engineering control pilot (`engineering/control/README.md`); that review is
advisory and human approval remains the only gate to Phase 2.

**Revision history**

| Revision | Date       | Commit                                                         | Change                                                                                                                                                                                                                                                                                       |
| -------- | ---------- | -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1        | 2026-10-09 | `dbc0581c6aec1fe7a088aa7af2047d079ce946e8` (parent `7f1b45a`) | first Phase 1 plan; independently reviewed at this commit: `changes_requested`                                                                                                                                                                                                               |
| 2        | 2026-10-10 | not yet committed                                              | answers the nine review findings (section 1.23): file-level adapter registration, mutation evidence rule, no timeout ceiling, failure logging with service identity, server-only adapter entries and browser enforcement, external-import rule narrowed to backend deployables, exact fake contract, fixed cause category and branded pass-through; reviewer decisions added as D-16 to D-19 |

The review is untrusted, advisory feedback: each finding was checked against the authoritative
sources before it changed the plan, and no governance, approval gate or unresolved human decision
is changed by this revision.

## 1. Proposed Plan (Phase 1; consolidated revision 5, 2026-10-12 — human approval pending)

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
- **Secrets and server code stay out of the browser.** "Secrets never enter source control/browser
  bundles" (requirement invariant); `client -> secret` forbidden (Workspace Specification section
  6); the browser import gate of FIX-SEC-001 (`ARCH_BROWSER_SERVER_IMPORT`).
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
- **Failures must be diagnosable.** "Include structured failure information and
  service/environment/version context" and "Unrecoverable foundation failures must be
  observable/diagnosable" (requirement, Observability and Ops Fallback); "A capability logs through
  a `Logger` it is given" (`platform/README.md`, FIX-PLAT-002).
- **Values are not given.** No source defines a timeout, retry count, backoff or circuit-breaker
  value, minimum or maximum; "Default timeout" and "Provider endpoint" are configuration (Day-4
  section 37.1), and the provider vendors themselves are unresolved (Constitution section 33; Day-4
  section 69: "These MUST remain configurable and adapter-driven until approved").

FIX-PLAT-008 therefore delivers conventions plus the minimum mechanism that makes them checkable:
(1) a small, vendor-free, server-only package `@fixora/platform-adapters` with a provider failure
classification, a branded `ProviderFailure` error, a bounded `invokeProvider` call wrapper that has
no default timeout, never retries, never narrows an ambiguous mutation without evidence and writes
one sanitised failure line through the caller's `Logger`, and a deterministic fault-control helper
for fakes on a test-only entry; (2) architecture rules that confine each provider SDK to the
registered adapter files of one package, keep those files reachable only through a server-only
entry, reject any unallowlisted third-party module in the runtime source of the three backend
deployables (the "controller" boundary), and reject a test-only entry imported by runtime code; and
(3) the written convention. No vendor is selected, no concrete adapter or port for a business
capability is created, and nothing is configured or deployed.

### 1.2 Sources read

`CLAUDE.md`; Architecture Constitution (sections 3, 9 to 11, 14, 15, 20, 22, 23, 29, 30, 33);
Claude Build System Reference (sections 6, 12 to 14, 17, 18); Claude Engineering Operating Manual
(sections 3, 4, 6, 7, 10, 12, 16, 18, 19, 24); Repository & Workspace Specification (sections 2 to
6, 8, 11, 14, 15); Initial Deployment Specification (sections 4, 6, 10, 11, 15, 16, 18, 25 to 27,
29 to 33, 35, 40 to 46, 50, 51, 57, 58, 64 to 67, 69, 72, 73); Day-4 Target Architecture (sections
3.9, 3.10, 5, 7.12, 15.3, 18, 24, 28, 29, 33, 34, 37, 38, 40, 43, 44, 47, 55, 69, 71) and its
source of truth; Ecosystem Domain Specification (all sections; required reading); API & Contract
Specification (sections 6 to 8, 12, 18, 22, 23, 28, 30, 32); Data Architecture (sections 3, 5, 8,
9, 21, 28, 29, 31); Canonical Event Catalog (sections 8, 10, 11, 18, 20, 23, 27); Railway +
Cloudflare Deployment Manifest (sections 1, 3, 7 to 11, 17); Client & Experience Standard
(sections 5, 8, 19, 30); `docs/adr/README.md` (no ADR exists); the requirement, its prompt, the
execution sequence and manifest, the catalog rows for FIX-PLAT-008, FIX-API-005 and FIX-DATA-004;
the FIX-REPO-005, FIX-PLAT-004 and FIX-PLAT-007 implementation records; the progress report and its
Appendix C; `platform/README.md`; the sources and READMEs of `@fixora/platform-auth`,
`@fixora/platform-database` (`package.json`, `pg-driver.ts`, `driver.ts`), `@fixora/platform-errors`,
`@fixora/platform-observability`, `@fixora/platform-policy`, `@fixora/platform-feature-flags`;
`tests/architecture` (rules, `allowlist.ts`, `resolve.ts`, README, the FIX-SEC-001 browser walk);
`scripts/validate-workspace.mjs` and its package-list test; `engineering/control/*`. Revision 2
re-read the requirement, `platform/README.md`, `platform/observability/README.md`,
`tests/architecture/README.md`, `platform/database/package.json` and the header of
`platform/database/src/pg-driver.ts`.

### 1.3 Baseline verification (2026-10-09, revision 1)

| Check                                       | Result                                                                                                                                                                       |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `git checkout main && git pull --ff-only`   | fast-forwarded 19 commits (pull request #37, engineering control pilot tooling; no requirement change)                                                                       |
| `git rev-parse HEAD` / `origin/main`        | both `7f1b45a9d9d51118ee16c0fcf6f1c3cc95064426` (merge of pull request #37)                                                                                                  |
| working tree                                | clean; branch `req/FIX-PLAT-008` created                                                                                                                                     |
| `node scripts/progress-metrics.mjs`         | catalog 208; DONE 17, IN PROGRESS 0, NOT STARTED 191, BLOCKED 0; last completed FIX-PLAT-007; next FIX-PLAT-008                                                              |
| `node scripts/progress-metrics.mjs --check` | exit 1 with exactly the two inherited `PROGRESS_REPORT_STALE` findings (report cites `d64e9c1`, `main` is `7f1b45a`); the known reconciliation loop, not repaired on a branch |

These results were observed by the author of revision 1. Revision 2 was prepared without running
any command, so none of them is re-verified here and the reviewer could not verify them from the
supplied evidence; section 1.22 lists the verification a human performs before approval.

### 1.4 The authoritative requirement (`docs/requirements/wave-0/FIX-PLAT-008.md`)

| Field              | Value                                                                                                                                                                                                                                                                                    |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Status             | READY                                                                                                                                                                                                                                                                                    |
| Wave / sequence    | 0; 18 of 41; P0                                                                                                                                                                                                                                                                          |
| Owner              | `platform/adapters`                                                                                                                                                                                                                                                                      |
| Dependencies       | FIX-REPO-003 (requirement, sequence and manifest agree; DONE per the progress report, to be re-verified per section 1.22)                                                                                                                                                                |
| Required reading   | Architecture Constitution, Ecosystem Domain Specification                                                                                                                                                                                                                                |
| Business objective | "Define provider adapter conventions and test fakes."                                                                                                                                                                                                                                    |
| Rules              | "If a library/vendor is not fixed, prefer an interface and test fake"; "External dependency unavailable: surface explicit failure; never convert ambiguity to success"; "Infrastructure lifecycle states must be explicit when retry/failure exists"; "Vendor SDKs stay behind adapters" |
| Observability      | "Include structured failure information and service/environment/version context. Async work exposes backlog/retry/failure visibility."                                                                                                                                                 |
| Acceptance         | AC-01 a provider can be substituted without domain/controller SDK coupling; AC-02 Constitution satisfied; AC-03 a deliberate violation/failure is caught by automated validation/test; AC-04 applicable root checks green; AC-05 config/contracts/manifests/docs updated, no committed secret; AC-06 completion report |
| Definition of Done | acceptance criteria pass; applicable checks pass; contracts/manifests/environment examples current; security, observability and failure behaviour explicit; no hidden decision                                                                                                         |
| Out of scope       | Wave 1+ journeys; production Railway; thirteen microservices; unapproved infrastructure; final commercial/risk thresholds                                                                                                                                                                |

### 1.5 Discrepancy table

| #   | Topic                       | Source A                                                                                                                    | Source B                                                                                                                                                                                                  | Proposed interpretation                                                                                                                                                                                                                                                                     | Human approval          |
| --- | --------------------------- | --------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| 1   | Package location            | Requirement owner `platform/adapters`                                                                                       | Workspace Specification 2 and Initial Deployment Specification 4 list no `adapters/` directory; capabilities live in `platform/ai`, `payments`, `notifications`, ...                                      | a small shared package at `platform/adapters` for the cross-provider mechanism; every concrete port and adapter stays in its capability's package (AD-2)                                                                                                                                   | **yes (D-1, D-15)**     |
| 2   | Scope of the SDK ban        | Constitution 14.1: domain entities, aggregates, policy; 14.2 "SHOULD"                                                       | Day-4 3.9 "MUST be behind adapters"; Workspace 6 forbids `controller -> provider SDK`; Workspace 14 and Initial Deployment 35: "outside adapter(s)"                                                         | a provider SDK is imported only by the registered adapter files of one package; no other file of any package, including the rest of that package, imports it (AD-3)                                                                                                                       | **yes (D-10)**          |
| 3   | "Adapter package" undefined | Initial Deployment 35 "adapter packages"; Workspace 14 "adapters"                                                           | No source defines which packages or files are adapters                                                                                                                                                    | a governed registry maps each provider SDK to explicit adapter files in one package and to that package's server-only entries; `pg` -> `platform/database/src/pg-driver.ts` is the only entry today (AD-3)                                                                               | **yes (D-10, D-18)**    |
| 4   | Timeouts and retries        | Ecosystem 16, Initial Deployment 18: jobs define timeout, backoff, maximum attempts; Day-4 33.1 retry/circuit breaker SHOULD | No numeric value anywhere; Day-4 37.1: "Default timeout" is configuration; Initial Deployment 51 "Retries should be explicit"                                                                              | the wrapper takes a required timeout with no default and no policy maximum; it never retries; retry and backoff belong to the caller or job contract (FIX-DATA-005); no circuit breaker (AD-4, AD-5)                                                                                       | **yes (D-5, D-6)**      |
| 5   | Provider error codes        | API & Contract 6 and Initial Deployment 50: `PROVIDER_*` and `INTEGRATION_*` categories                                     | No source says which applies when; `platform/errors` README: provider codes are defined by "the requirements that own those behaviours"; a test fixture names `PROVIDER_TIMEOUT` owned by FIX-PLAT-008 | no `AppError` code; each capability translates a `ProviderFailure` into its own codes, as `AUTH_PROVIDER_UNAVAILABLE` already does (AD-6)                                                                                                                                                 | **yes (D-7)**           |
| 6   | Where fakes live            | Initial Deployment 33 and 73 require deterministic fakes                                                                    | No location or naming convention; `@fixora/test-utils` exists; precedent: `./testing` entry of the package that owns the port (auth, policy, flags); observability exports its memory sink from the root | fakes live on the `./testing` entry of the port's package, and runtime code may not import a `./testing` entry (AD-7)                                                                                                                                                                     | **yes (D-9, D-11)**     |
| 7   | Catalog metadata            | Catalog: owner `platform`, deps `-`                                                                                         | Requirement: `platform/adapters`, FIX-REPO-003                                                                                                                                                            | follow the requirement; the catalog rows are extended (AD-1)                                                                                                                                                                                                                              | no (precedent)          |
| 8   | Who records a failure       | Requirement Observability: structured failure information with service/environment/version context                         | Initial Deployment 45 provider latency and error metrics (FIX-OBS-002); `platform/README.md`: a capability logs through a `Logger` it is given                                                           | `invokeProvider` requires the caller's `Logger` and writes one sanitised line per failure; the logger supplies service, environment and version; metrics stay with FIX-OBS-002 (AD-11)                                                                                                    | **yes (D-16)**          |
| 9   | Reach of external-import governance | Workspace 6 forbids exactly `controller -> provider SDK`                                                            | Revision 1 proposed governing every third-party runtime import of all applications and platform packages                                                                                                 | govern third-party imports only in the runtime source of the three backend deployables, the controller boundary; web clients and platform packages are covered by the SDK registry and the browser rules, not by an allowlist (AD-12)                                                     | **yes (D-17)**          |

### 1.6 Current-state inventory

| Area                                    | State                                                                                                                                                                                                                                                                         |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `platform/adapters/`                    | does not exist; `platform/README.md` has no `adapters/` row; its `ai/`, `payments/`, `notifications/`, `realtime/`, `geospatial/` row reads "FIX-PLAT-008 conventions, then the owning requirements"                                                                        |
| Runtime third-party dependencies        | `next`, `react`, `react-dom` in the five web clients; `pg` in `platform/database`; tooling only in `packages/eslint-config` and `packages/test-utils`; `apps/api`, `apps/worker`, `apps/ai-worker`, domains and all other packages have none                               |
| Existing adapter                        | `platform/database/src/pg-driver.ts`, the only vendor adapter: behind the internal `Driver` seam, translates every vendor error into `DriverQueryError` with fixed text and the original on `cause`; its header states "Nothing else in the package imports `pg` (the test-only administration under `test-support/` excepted)"; the package extends the Node.js preset and exports only `.` |
| Existing ports                          | `AuthenticationProvider` (`verify` throws on operational failure; "owns its own expiry check, timeout and retry policy (adapter conventions: FIX-PLAT-008)"), `Authorizer`, `PolicySource`, `FlagSource`, `LogSink`                                                          |
| Existing fakes                          | `./testing` entries of auth, policy and feature-flags (deterministic, frozen, `setUnavailable`, call counts); observability `createMemorySink` on the root entry                                                                                                              |
| Logging                                 | `@fixora/platform-observability` (server-only, Node.js preset): every line carries `service_name`, `service_version`, `environment` from the process identity plus the ambient unit-of-work context; a log call never throws; it emits no metric                            |
| Architecture suite                      | 12 `ARCH_*` codes; only `ARCH_DOMAIN_EXTERNAL_IMPORT` inspects third-party imports, and only under `domains/*/src`; `ARCH_BROWSER_SERVER_IMPORT` walks the static graph from browser roots into workspace packages and judges server-only targets by evidence; the scan covers every source file including tests and tool configuration |
| Errors                                  | categories include `PROVIDER` and `INTEGRATION`; the only provider code is `AUTH_PROVIDER_UNAVAILABLE` (503, retryable)                                                                                                                                                      |
| Configuration and environment templates | no provider section or variable; Deployment Manifest 7 names `AUTH_PROVIDER_*`, `R2_*`, `PAYMENT_PROVIDER_*`, `AI_PROVIDER_*`, `EMAIL_PROVIDER_*`, `SMS_PROVIDER_*`, `MAPS_PROVIDER_*` and says "Exact variable names are defined in typed config during Wave 0"            |

### 1.7 Requirement dependency audit

| Kind             | Value                                                                                                                                                                                                                         | Status                                                     |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Declared         | FIX-REPO-003 (workspace package contract, presets, test utilities)                                                                                                                                                            | DONE per the progress report; re-verified per section 1.22 |
| Implied, tooling | FIX-REPO-005 architecture suite (extended here), FIX-SEC-001 browser rules (server-only target set extended, D-18)                                                                                                            | DONE per the progress report                               |
| Implied, runtime | FIX-PLAT-002 `@fixora/platform-observability`, for the `Logger` type the wrapper writes through (D-16); no other workspace package                                                                                            | DONE per the progress report                               |
| Downstream       | FIX-API-005 (inbound webhook framework) and FIX-DATA-004 (R2) declare FIX-PLAT-008; the AI, payment, notification and geospatial capabilities, FIX-OBS-002 (provider metrics) and the Ecosystem domain follow the convention; FIX-API-001 adds its HTTP framework to the backend allowlist (D-17) | not started                                                |

### 1.8 Ownership and architecture analysis

| Question                                | Answer                                                                                                                                                                                                                                                         |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Owning package                          | new `@fixora/platform-adapters` at `platform/adapters` (D-1)                                                                                                                                                                                                   |
| Who owns a port                         | the capability that needs the provider: `platform/storage`, `platform/ai`, `platform/payments`, `platform/notifications`, `platform/geospatial`, `platform/auth` (Initial Deployment Specification 6 and 41 to 44); never this package                         |
| Who owns an adapter                     | the same capability package; only its registered adapter files import the vendor SDK, and only its server-only entry exposes them (D-10, D-18)                                                                                                                |
| May import it                           | server-side code only: capability adapters and backend handlers or domain application layers that need `isProviderFailure` to branch on a failure                                                                                                            |
| It must not import                      | any domain, any vendor SDK, any platform package other than `@fixora/platform-observability` (no `platform-errors`, no `platform-config`)                                                                                                                     |
| Browser                                 | server-only (Node.js preset, D-2): no browser code calls a provider, so `ARCH_BROWSER_SERVER_IMPORT` rejects any browser-bound import of the package by existing evidence; it holds no secret and no vendor code                                            |
| Capability entry layout                 | `.` port, Fixora types and failure translation (no SDK, no adapter, no server configuration); `./testing` the fake; a server-only entry (the whole package when it extends the Node.js preset, otherwise a registered `./server` subpath) for the concrete adapter and its configuration section (D-18) |
| Speculative abstractions not introduced | a provider registry or discovery, a generic `Provider<T>` base class, retry/backoff helpers, a circuit breaker, health or degradation state, provider metrics, a webhook framework, any concrete port, any vendor adapter                                     |

### 1.9 Findings and hand-off audit

Inherited owners are copied verbatim from Appendix C of the progress report; nothing is reassigned
or resolved in Phase 1. New findings take no owner unless a source names one.

| ID    | Finding                                                                                                                                                                                                                                                                         | Current owner                                                                                                 | FIX-PLAT-008 responsibility                                                                                                       |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| AD-1  | Catalog: owner `platform`, deps `-` (extends the catalog rows)                                                                                                                                                                                                                  | Requirements governance                                                                                       | recorded                                                                                                                          |
| AD-2  | No approved layout contains `platform/adapters`; the requirement names it as the owner                                                                                                                                                                                          | none                                                                                                          | D-1, D-15                                                                                                                         |
| AD-3  | "Adapter package" is never defined, and the reach of the SDK ban differs across five documents                                                                                                                                                                                 | none                                                                                                          | D-10 (file-level registry), D-18 (server-only entries)                                                                            |
| AD-4  | No source defines a timeout, retry, backoff or circuit-breaker value, default or maximum                                                                                                                                                                                       | none                                                                                                          | no value is chosen; the wrapper requires a timeout from configuration and validates only the timer's representable range         |
| AD-5  | Integration health and degradation (`DEGRADED`, `PartnerHealthCheck`) belong to Ecosystem (Wave 10); no owner for platform-provider health or circuit breaking                                                                                                                | none                                                                                                          | not delivered                                                                                                                     |
| AD-6  | `PROVIDER_*` and `INTEGRATION_*` categories coexist with no rule for which applies                                                                                                                                                                                              | none                                                                                                          | no code defined (D-7)                                                                                                             |
| AD-7  | Fakes have no location or naming convention, and observability exports its memory sink from the root entry, unlike auth, policy and flags                                                                                                                                      | none                                                                                                          | convention written (D-9); observability not changed                                                                               |
| AD-8  | An Ecosystem partner adapter cannot live in the domain (no third-party imports) and a platform adapter cannot implement a domain port (no platform-to-domain import), so where partner-specific adapters live is unresolved                                                      | none                                                                                                          | recorded; the convention describes the platform-port route only                                                                   |
| AD-9  | AI interface names differ (Day-4 18: `VisionModel`, `AnalyzeRepairEvidence`; Initial Deployment 42: `VisionProvider`, `AnalyzeDiagnosticEvidence`)                                                                                                                               | none                                                                                                          | recorded; no AI port created                                                                                                      |
| AD-10 | Webhook routes differ (`/webhooks/payments/*` against `/webhooks/payments/{provider}`), and only `commerce.provider_events` stores provider events                                                                                                                             | none                                                                                                          | recorded for FIX-API-005                                                                                                          |
| AD-11 | Provider latency and error metrics (Initial Deployment 45) have no Wave 0 mechanism                                                                                                                                                                                             | none                                                                                                          | every failure is logged with service identity (D-16); no metric emitted; aggregation stays with FIX-OBS-002                        |
| AD-12 | An SDK that is not yet registered cannot be recognised by name, so an unregistered SDK imported by a non-adapter file of a platform package is invisible to the registry rule; only the backend deployables are allowlist-governed (D-17)                                       | none                                                                                                          | recorded; registration is part of the requirement that introduces an SDK; human review remains required                          |
| AD-13 | "Every vendor call goes through `invokeProvider`" and "a mutation is classified `not-applied` only on vendor-documented evidence" are conventions no static rule can prove                                                                                                     | none                                                                                                          | recorded; enforced by review and by each adapter's failure-path tests                                                             |
| A-9   | Once an authentication adapter throws, `@fixora/platform-auth` cannot distinguish an adapter programming failure from a genuine provider outage                                                                                                                                 | None assigned by FIX-PLAT-004                                                                                 | the `faulty` kind makes the distinction expressible; `platform/auth` is not changed, so the finding stays open                     |
| A-12  | No source defines a timeout or retry bound for a provider verification call                                                                                                                                                                                                    | None recorded by FIX-PLAT-004                                                                                 | not resolved (AD-4); the convention requires each adapter to take its timeout from configuration                                  |
| A-8   | No identity provider is selected, so no provider adapter and no authentication configuration exist                                                                                                                                                                             | Founders and the Architecture Decision Record process, as recorded by finding A-8; no owning requirement named | none; no vendor selected                                                                                                          |
| Z-9   | `authorize` cannot tell a programming failure from an outage once an `Authorizer` throws                                                                                                                                                                                       | None assigned by FIX-PLAT-005                                                                                 | not changed                                                                                                                       |
| R6    | Workspace Specification 6 names neither `platform -> packages` nor `platform -> platform`; `pg` is the first `platform -> third-party` edge, allowed as `platform adapter -> vendor SDK`                                                                                      | Specification governance                                                                                      | `pg` becomes the first registry entry; this package adds one `platform -> platform` edge (to observability), as `platform/database` already has |

### 1.10 Scope

**In scope**

- `@fixora/platform-adapters`: the `ProviderFailureKind` classification, the branded
  `ProviderFailure`, `isProviderFailure`, `invokeProvider` with its mutation evidence rule and
  failure logging, and the deterministic `createFakeProviderControl` on a test-only entry (AC-01,
  AC-03).
- Four architecture rules with fixtures, one extension of the server-only target set of
  `ARCH_BROWSER_SERVER_IMPORT`, the governed provider-SDK registry and the backend-deployable
  library allowlist, which starts empty (AC-01, AC-03).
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
- Third-party dependency governance for web clients, platform packages or shared packages (D-17).
- Changes to `platform/auth`, `platform/database`, `platform/observability` or any other package's
  behaviour.

### 1.11 Design: files

| Path                                                                                                                                                                                    | Action | Purpose                                                                                                                                                                                          |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `platform/adapters/package.json`, `tsconfig*.json`, `eslint.config.js`, `vitest.config.ts`, `README.md`                                                                                 | create | `@fixora/platform-adapters`, Node.js preset (D-2); entries `.` and `./testing`; one runtime dependency, `@fixora/platform-observability` (D-16)                                                  |
| `platform/adapters/src/failure.ts`                                                                                                                                                      | create | `ProviderFailureKind`, `ProviderFailure`, the module-private brand, `isProviderFailure`, label validation, cause categories                                                                       |
| `platform/adapters/src/invoke.ts`                                                                                                                                                       | create | `invokeProvider`, the mutation evidence rule, the failure line                                                                                                                                   |
| `platform/adapters/src/index.ts`, `src/testing.ts`                                                                                                                                      | create | root entry; test-only `createFakeProviderControl`                                                                                                                                                |
| `platform/adapters/src/*.test.ts`                                                                                                                                                       | create | section 1.15                                                                                                                                                                                     |
| `tests/architecture/src/lib/provider-sdks.ts`                                                                                                                                           | create | `PROVIDER_SDK_REGISTRY` (`pg` -> `platform/database`, adapter file `src/pg-driver.ts`, explicitly permitted test file `src/pg-driver.test.ts` and test helper `src/test-support/pg-test-admin.ts`; the database root retains its already-approved existing server-only treatment and does not migrate under FIX-PLAT-008) and narrowly scoped reviewed non-provider dependency classifications |
| `tests/architecture/src/lib/rules/provider-sdk-outside-adapter.ts`, `provider-adapter-exposed.ts`, `scoped-external-import.ts`, `testing-entry-in-runtime.ts` and their tests          | create | the four rules (D-10, D-11, D-17, D-18)                                                                                                                                                          |
| `tests/architecture/src/lib/rules/browser-server-import.ts` (or the module that holds the FIX-SEC-001 server-only target set) and its tests                                            | modify | registered server entries become server-only targets (D-18); no other change to the walk                                                                                                         |
| `tests/architecture/src/lib/violation.ts`, `rules/index.ts`, their tests                                                                                                                | modify | four new codes (12 to 16)                                                                                                                                                                        |
| `tests/architecture/README.md`                                                                                                                                                          | modify | rule rows; the browser target list; the "Not covered here" sentence that names FIX-PLAT-008 is corrected; "Adding to the allowlist" gains the registry and backend-allowlist procedure          |
| `scripts/validate-workspace.packages.test.mjs`                                                                                                                                          | modify | one line, `'platform/adapters'`, before `'platform/audit'` (D-12)                                                                                                                               |
| `pnpm-lock.yaml`                                                                                                                                                                        | modify | the new importer only                                                                                                                                                                            |
| `platform/README.md`, `README.md`                                                                                                                                                       | modify | the `adapters/` row and the rewritten "Adapters are the only place for vendor SDKs" contract bullet; the layout row                                                                             |
| `docs/requirements/wave-0/FIX-PLAT-008.md`, this record                                                                                                                                 | modify | lifecycle (D-14); the record                                                                                                                                                                     |

The exact file name of the FIX-SEC-001 browser rule is confirmed in Phase 2 by reading
`tests/architecture/src/lib/rules/`; only its server-only target set changes.

### 1.12 Design: public API

**`ProviderFailureKind`** (D-3)

| Kind              | Meaning                                                                                                                                                       | `retryable` | Source                                                                                |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------- |
| `unavailable`     | the provider could not answer now: timeout of a read, network failure, rate limit, provider-side outage; for a mutation, only with `not-applied` evidence    | true        | Initial Deployment 51 retryable examples                                              |
| `rejected`        | the provider answered and permanently refused the request; for a mutation, only with `not-applied` evidence                                                   | false       | Initial Deployment 51 "Permanent provider rejection"                                  |
| `outcome-unknown` | a mutation may or may not have taken effect; the default for every mutation failure without `not-applied` evidence                                            | false       | Constitution 23 "Ambiguous external outcomes MUST remain ambiguous until reconciled" |
| `faulty`          | the adapter or its configuration is wrong, or a read was answered outside the provider's contract (malformed output); for a mutation, only with `not-applied` evidence | false       | Constitution 11.9; Appendix C finding A-9                                             |

`retryable` is derived from the kind and is advice to the caller; nothing in the package retries.
`outcome-unknown` is not retryable because a blind retry can duplicate an effect: the caller
reconciles or retries only with an idempotency key (Constitution 10; FIX-EVT-004, FIX-API-003).

**Mutation evidence rule** (D-3, D-5). For `effect: 'mutation'`, every failure is
`outcome-unknown` unless the adapter supplies explicit evidence that the provider did not apply the
request: `notApplied: true` on a classification or on a `ProviderFailure`. The adapter may give that
evidence only from a signal the vendor documents as meaning "not applied": the connection was
refused or failed before the request was written, or the provider answered with a documented
refusal (a rate-limit or permanent-rejection answer). Timeout and caller abort of a mutation are
always `outcome-unknown`; the classifier is not consulted. For `effect: 'read'` the evidence is
irrelevant and ignored.

| Mutation case                                     | What the adapter supplies                               | Result            |
| ------------------------------------------------- | ------------------------------------------------------- | ----------------- |
| timeout                                           | nothing (classifier not consulted)                      | `outcome-unknown` |
| caller abort                                      | nothing (classifier not consulted)                      | `outcome-unknown` |
| disconnect before send (connection refused)      | `{ kind: 'unavailable', notApplied: true }`             | `unavailable`     |
| disconnect after send (connection reset)          | `{ kind: 'outcome-unknown' }`, or any kind without evidence | `outcome-unknown` |
| documented provider rejection                     | `{ kind: 'rejected', notApplied: true }`                | `rejected`        |
| rejection without evidence                        | `{ kind: 'rejected' }`                                  | `outcome-unknown` |
| malformed response                                | anything (a response was received after send)           | `outcome-unknown` |
| classifier throws, returns `undefined` or invalid | -                                                       | `outcome-unknown` |
| `ProviderFailure` thrown by `fn` without evidence | -                                                       | `outcome-unknown` |

A malformed response to a mutation cannot carry `not-applied` evidence, so the wrapper treats any
`faulty` classification of a mutation without evidence as `outcome-unknown`, and the convention
tells adapters to report malformed mutation responses that way.

**`ProviderFailure extends Error`** (D-4)

```ts
export type ProviderFailureKind = 'unavailable' | 'rejected' | 'outcome-unknown' | 'faulty';
export type ProviderCauseCategory =
  | 'timeout'
  | 'aborted'
  | 'thrown-error'
  | 'thrown-non-error'
  | 'classifier-failed'
  | 'invalid-response'
  | 'none';

export class ProviderFailure extends Error {
  constructor(init: {
    readonly provider: string;
    readonly operation: string;
    readonly kind: ProviderFailureKind;
    readonly notApplied?: true;
    readonly causeCategory?: ProviderCauseCategory;
  });
  readonly provider: string;
  readonly operation: string;
  readonly kind: ProviderFailureKind;
  readonly retryable: boolean;
  readonly notApplied: boolean;
  readonly causeCategory: ProviderCauseCategory;
}
export function isProviderFailure(value: unknown): value is ProviderFailure;
```

- Fields are frozen. `provider` and `operation` are short labels (lower-kebab or dotted tokens, at
  most 64 characters), validated with a `TypeError` for a programming mistake.
- `message` is fixed text built only from the labels and the kind, for example
  `provider "example" operation "quote.create" failed: outcome-unknown`.
- **No thrown value is retained.** The constructor accepts no `cause`; the failure records only a
  fixed `causeCategory` decided by the wrapper's own control flow (it timed out, it was aborted,
  the thrown value was an `Error` instance or not, the classifier failed). No class name,
  constructor name, message, payload, status body, credential or identifier of the thrown value
  enters the failure, because a custom constructor name is vendor- or attacker-controlled.
  `Error.cause` is left unset.
- **Brand.** Every instance built by the constructor is recorded in a module-private `WeakSet`.
  `isProviderFailure` checks the brand, never the shape, so a structurally similar object is an
  ordinary thrown value.
- **Re-creation on pass-through.** A genuine `ProviderFailure` thrown by `fn` is re-created by the
  wrapper from its validated fields only (labels, kind, `notApplied`, `causeCategory`), and then the
  mutation evidence rule applies; no extra own property, subclass prototype or getter survives.

**`invokeProvider(call, fn)`** (D-5, D-6, D-16)

```ts
import type { Logger } from '@fixora/platform-observability';

export type ProviderEffect = 'read' | 'mutation';
export type ProviderClassification =
  | { readonly kind: ProviderFailureKind; readonly notApplied?: true }
  | undefined;

export interface ProviderCall {
  readonly provider: string;
  readonly operation: string;
  readonly effect: ProviderEffect;
  readonly timeoutMs: number;
  readonly log: Logger;
  readonly signal?: AbortSignal;
  readonly classify?: (thrown: unknown) => ProviderClassification;
}

export function invokeProvider<T>(
  call: ProviderCall,
  fn: (signal: AbortSignal) => Promise<T>,
): Promise<T>;
```

- `timeoutMs` is required and **has no default**: the adapter takes it from its configuration
  section (Day-4 37.1). It must be a positive safe integer no greater than `2_147_483_647`, the
  largest delay the platform timer honours (Node.js fires a larger delay after 1 millisecond); that
  is a runtime representability limit of `setTimeout`, not an operational ceiling, and no policy
  maximum or minimum is introduced. Any operational maximum comes from approved typed
  configuration or a separately approved decision (D-5).
- `fn` receives an `AbortSignal` that aborts on timeout or on the caller's `signal`; an
  already-aborted caller signal fails before `fn` is called. An independent one-shot timeout/caller-abort gate settles the wrapper even if `fn` ignores the signal. The child abort is best-effort, both late fulfillment and rejection are observed without leaking unhandled rejections, and cleanup/logging run once. Mutation timeout/abort remains `outcome-unknown` without retry.
- A value resolved by `fn` is returned unchanged; validating the response shape is the adapter's
  job.
- A genuine `ProviderFailure` thrown by `fn` is re-created and then subject to the evidence rule.
- Any other thrown value goes to `classify(thrown)`; a throwing classifier or a result that is not
  a valid classification counts as `undefined` with `causeCategory: 'classifier-failed'`.
- Read: timeout or caller abort is `unavailable`; an unclassified failure is `faulty`.
- Mutation: the evidence rule above.
- **Failure line** (D-16). Before rethrowing, the wrapper writes exactly one line through
  `call.log`: fixed message `provider call failed`, level `warn` for `unavailable` and `rejected`
  and `error` for `outcome-unknown` and `faulty`, fields `provider`, `operation`,
  `provider_effect`, `provider_failure_kind`, `retryable`, `not_applied`, `cause_category` and
  `duration_ms`. The `Logger` adds `service_name`, `service_version`, `environment` and the
  ambient request or job context. No thrown value, vendor text or payload is passed to the logger.
  A logger that throws is contained and never replaces the failure. Success writes nothing.
- A `call` without a valid `log`, labels, effect or `timeoutMs` is a `TypeError` before `fn` runs.
- No retry, no backoff, no metric, no global state other than the brand; the timer and the abort
  listener are always removed.

**`@fixora/platform-adapters/testing`: `createFakeProviderControl()`** (D-9)

```ts
export interface FakeFault {
  readonly kind: ProviderFailureKind;
  readonly notApplied?: true;
}
export interface FakeProviderCallRecord {
  readonly index: number; // 0-based, in call order
  readonly operation: string;
}
export interface FakeProviderControl {
  failNext(fault: FakeFault): void; // queued, consumed by exactly one call, FIFO
  hangNext(): void; // queued, consumed by exactly one call
  failAlways(fault: FakeFault): void; // persistent mode
  hangAlways(): void; // persistent mode
  succeed(): void; // persistent mode back to success; the queue is kept
  reset(): void; // empties the queue, mode success, callCount 0, calls []
  run<T>(operation: string, signal: AbortSignal, produce: () => T | Promise<T>): Promise<T>;
  readonly callCount: number;
  readonly calls: readonly FakeProviderCallRecord[]; // a new frozen array of frozen records per read
}
export function createFakeProviderControl(init: { readonly provider: string }): FakeProviderControl;
```

State transitions of `run`:

1. The call is recorded (`callCount` + 1, a frozen record appended) before anything else.
2. If `signal` is already aborted, `run` rejects with `signal.reason` and consumes no queued
   outcome.
3. Otherwise the outcome is the head of the queue if any (removed), else the persistent mode.
4. Success: `produce` is called and its result returned; `produce` is never called for a fault or a
   hang.
5. Fault: rejects with `new ProviderFailure({ provider, operation, kind, notApplied })`.
6. Hang: the promise stays pending until `signal` aborts, then rejects once with `signal.reason`
   and removes its listener; an abort after settlement has no effect, and later calls are
   unaffected.

So a fake built on the control and called through `invokeProvider` receives the wrapper's signal,
and a hung call is turned into the wrapper's timeout or abort outcome with fake timers rather than
real waits. No network, clock, randomness, environment or persistence.

### 1.13 Design: the convention (written into the README)

1. **Port.** A capability that needs an external provider declares a port in its own package, named
   for the Fixora use case rather than the vendor, taking and returning Fixora types only. External
   provider identifiers are returned as integration metadata, never as internal identity
   (Constitution 14.3).
2. **Entries.** A new capability exposes ports and safe contracts on `.`, test helpers on `./testing`, and every concrete adapter and secret-bearing configuration **only** on a dedicated registered `./server` export, regardless of Node.js preset. No nonserver export reaches the adapter or SDK. Existing `platform/database` must be inventoried and handled by a separately approved migration or narrowly governed exception, not silently rewritten.
3. **Adapter.** The vendor SDK is imported only by the adapter files registered for it in
   `tests/architecture/src/lib/provider-sdks.ts`, and its test-only helpers only under the
   registered test roots; registering an SDK, its files and its server entry is part of the
   requirement that introduces it, with a comment naming that requirement. Every vendor call goes
   through `invokeProvider` with a timeout from configuration and the injected `Logger`, and every
   vendor failure leaves the adapter as a `ProviderFailure`.
4. **Mutations.** An adapter marks a mutation failure `notApplied` only on a vendor-documented
   "not applied" signal; everything else stays `outcome-unknown` until reconciled.
5. **Errors.** The capability translates a `ProviderFailure` into its own `AppError` codes in the
   `PROVIDER` or `INTEGRATION` category; raw vendor errors never cross the port.
6. **Observability.** The deployable's bootstrap gives the adapter its `Logger` (or a `child` with
   the capability's bindings); `invokeProvider` records each failure once with service,
   environment and version context. Callers do not log the raw thrown value; a caller that logs
   its translated `AppError` uses `describeError`.
7. **Configuration.** Provider endpoints, credentials and timeouts are a configuration section of
   the capability on its server-only entry, named for its category (Initial Deployment 30;
   Deployment Manifest 7), with credentials as secret fields; nothing is read from `process.env`
   directly and no value is committed.
8. **Composition.** The deployable's bootstrap creates one adapter and injects it; there is no
   registry, default instance or discovery.
9. **Fake.** Every port ships a deterministic fake on its package's `./testing` entry that can
   produce every failure kind, with and without `notApplied`; runtime code never imports a
   `./testing` entry.
10. **Retries, idempotency and webhooks** belong to the caller, job contract, idempotency platform
    and inbound webhook framework (FIX-DATA-005, FIX-EVT-004, FIX-API-003, FIX-API-005), never to
    the adapter.

### 1.14 Design: architecture rules (D-10, D-11, D-17, D-18)

**Registry** (`provider-sdks.ts`). Each entry names: the SDK module; the one owning package; its
adapter files (explicit runtime source paths, no globs); its test roots (directories whose test
files may import the SDK); its dedicated `./server` export subpaths for new concrete adapters regardless of Node.js preset; and the requirement that
added it. Today:
`pg` is already a dependency of `platform/database`, but **no valid registry entry or exception is selected yet**. Inventory actual imports, exports and test helpers before approving either a migration or a narrowly governed exception. Never implement a placeholder server entry as a registry value.
Before any Phase 2 approval, inventory every `pg` import in `platform/database`: a co-located test file that
imports `pg` is listed explicitly with a comment; if any runtime file other than `pg-driver.ts`
imports `pg`, Phase 2 stops and reports, because fixing it would change `platform/database`.

| Code                                | Rule                                                                                                                                                                                                                                                                                                                                                   |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ARCH_PROVIDER_SDK_OUTSIDE_ADAPTER` | a registered SDK module (matched by package name, scoped names and subpaths included; static, type-only, dynamic `import()` and `require`) is imported by any file other than the entry's adapter files and the test files under its test roots, in any package, including other files of the owning package, web clients, domains and tool configuration |
| `ARCH_PROVIDER_ADAPTER_EXPOSED`     | following the in-package static import graph (the FIX-SEC-001 walk, `.js` specifiers standing for `.ts` sources) from each exports target of the owning package that is not a registered server entry, the walk reaches an adapter file or the SDK module                                                                                            |
| `ARCH_SCOPED_EXTERNAL_IMPORT`       | backend deployable runtime source and precisely inventoried platform runtime source roots may import a third-party module only when it is a registered adapter-only SDK or a reviewed non-provider library; the exact roots/legacy treatment need approved ADR                                                                                                                                         |
| `ARCH_TESTING_ENTRY_IN_RUNTIME`     | non-test runtime source and public runtime export graphs cannot reach testing-only helpers via cross-package, self-reference, relative import or transitive re-export
| `ARCH_BROWSER_SERVER_IMPORT` (extended) | the server-only targets gain every registered `./server` subpath; the walk, roots, exemptions and existing targets are unchanged. `@fixora/platform-adapters` and `platform/database` are already targets by the Node.js-preset evidence                                                                                                         |

**Narrow dependency classification proposal** (D-17; scope and ADR remain pending): the three backend deployables plus inventoried runtime source roots in specifically named platform packages require each newly encountered third-party module to be either a registered adapter-file-only SDK or a reviewed non-provider library with owner, requirement and reason. Unknown modules fail closed. An existing-dependency inventory must precede an initial allowlist; an empty allowlist is not presumed valid. This is not a repository-wide policy and the exact roots and ADR treatment require human approval.

**Backend allowlist governance** (D-17). Owner: the requirement that needs the module, as for the
domain allowlist. Procedure: add an entry in that requirement with a comment naming it and stating
why the module is a library and not a provider SDK; provider SDKs go behind a registered adapter
instead. Matching: by package name, scoped names as `@scope/name`, every subpath included.
Imports: static, type-only, dynamic `import()` with a literal specifier and `require`; a
non-literal specifier is already `ARCH_SCAN_FAILED`. Transitive imports inside third-party packages
are not inspected (the suite's existing limit); a workspace package imported by an app is judged by
its own rules. Test files and tool configuration are out of scope. No exceptions mechanism beyond
the allowlist itself. Expected first entrant: FIX-API-001's HTTP framework.

Fail-closed: an unreadable registry, an entry naming a package, adapter file, test root or exports
subpath that does not exist, a server entry that does not exist in the exports map, or two entries
for one module are `ARCH_SCAN_FAILED`. The scoped external-import check makes
`controller -> provider SDK` detectable before a vendor is named: existing dependencies must first be inventoried, then any new provider SDK introduced into those roots is rejected until located behind a registered adapter. A web client importing an SDK directly is rejected by
`ARCH_PROVIDER_SDK_OUTSIDE_ADAPTER` once the SDK is registered, and by human review and
`pnpm bundles:check` before then (AD-12). Current state passes all rules (inventory in section
1.6), subject to the Phase 2 `pg` inventory.

### 1.15 Test matrix

| Evidence                       | Proves                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `substitution.test.ts`         | **AC-01**: a test-only port with two adapters over two stand-in vendor modules and the fake; the same consumer code produces the same Fixora result with each and the same `ProviderFailure` kinds on failure; the consumer imports neither stand-in module                                                                                                                                                                                                                                                                                                                           |
| `invoke.test.ts`               | **AC-03 failure paths**: read timeout and abort (`unavailable`); mutation timeout and abort (`outcome-unknown`, classifier not called); mutation disconnect before send with evidence (`unavailable`); disconnect after send (`outcome-unknown`); provider rejection with and without evidence; malformed response for a read (`faulty`) and a mutation (`outcome-unknown`); classifier throwing, returning `undefined` or an invalid shape; a `ProviderFailure` from `fn` with and without evidence; evidence ignored for reads; already-aborted caller signal; the timer and listener are removed; the abort signal reaches `fn`; no retry (one call); `timeoutMs` of 0, negative, fractional, `NaN`, above `2_147_483_647`, and `2_147_483_647` accepted; invalid labels, effect or `log` are `TypeError` |
| `invoke.log.test.ts`           | **Observability**: with `createLogger` of `@fixora/platform-observability` and its memory sink, each failure writes exactly one line at the specified level carrying `service_name`, `service_version`, `environment`, the ambient context and the eight fields; success writes none; a throwing logger does not replace the failure; credential-shaped vendor text assembled at runtime appears in no line                                                                                                                                                                         |
| `failure.test.ts`              | kinds, derived `retryable` and `notApplied`; frozen fields; fixed message; no `cause`; a thrown value with a custom constructor name, a hostile `name` or message, and credential-shaped text leaves only a fixed `causeCategory`; a structurally identical lookalike with extra sensitive fields fails `isProviderFailure` and is classified, not passed through; a subclass or extra own property of a genuine failure does not survive pass-through                                                                                                                              |
| `testing.test.ts`              | the fake control: queue before mode, FIFO; `failNext`/`hangNext` consumed once; `failAlways`/`hangAlways` persistent; `succeed` keeps the queue; `reset`; `produce` never called on fault or hang; hang rejects once with `signal.reason` on abort; already-aborted signal consumes nothing; separately test an SDK ignoring abort, late fulfillment/rejection, a single failure log, cleanup, and no unhandled rejection; `calls` frozen and a new array per read; every kind with and without `notApplied`                                                                                                                                                                                                      |
| `index.test.ts`                | exports; only runtime dependency `@fixora/platform-observability`; Node.js preset                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Architecture rule tests        | **AC-03 deliberate violations** by fixture: `pg` from a domain, an application, a web client and another platform package; `pg` from a non-adapter runtime file of the owning package; `pg` from an unlisted test file of the owning package; the registered adapter file and test root pass; a library-preset fixture capability whose `.` or `./testing` entry reaches its adapter file or the SDK fails, and its registered `./server` passes; a `'use client'` module importing that `./server`, or `@fixora/platform-adapters`, fails `ARCH_BROWSER_SERVER_IMPORT`; an unallowlisted module from `apps/api` source by static, type-only, dynamic and `require` import, scoped and subpath forms, fails, and an allowlisted one and a test file pass; cross-package, same-package, relative and transitive testing-helper imports in runtime source fail; registry errors are `ARCH_SCAN_FAILED` |
| `pnpm test:architecture`       | the augmented architecture suite must pass after implementation; neither rule count nor passing status is claimed here                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Integration, contract, E2E     | not applicable: no real infrastructure boundary, contract or deployable is introduced                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

AC/DoD mapping: AC-01 `substitution.test.ts` and the rules; AC-02 section 1.20 and the suite; AC-03
the failure tests, the rule fixtures and one removed live probe (a vendor-named module temporarily
imported in `apps/api` fails `pnpm test:architecture`); AC-04 the root checks; AC-05 the READMEs, no
configuration, contract or manifest affected, no secret; AC-06 section 2; DoD observability
`invoke.log.test.ts`.

### 1.16 Security, privacy, observability and failure analysis

| Risk                                         | Control                                                                                                                                                                                       |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Vendor SDK leaking into business code        | file-level registry, backend allowlist, fail-closed; other files of the owning package cannot import the SDK                                                                                 |
| Vendor SDK or secret in a browser bundle     | adapters only behind server-only entries (`ARCH_PROVIDER_ADAPTER_EXPOSED`); registered `./server` entries and this package are browser server-only targets; `pnpm bundles:check` as defence in depth |
| Provider failure read as success             | every failure is a `ProviderFailure`; malformed read output is `faulty`                                                                                                                       |
| Ambiguous mutation narrowed by a guess       | the mutation evidence rule: without explicit `notApplied` evidence every mutation failure is `outcome-unknown`; timeout and abort never consult the classifier                               |
| Duplicate effects through retries            | no retry in the wrapper; `outcome-unknown` is not retryable                                                                                                                                   |
| Vendor text, payload or credential in errors | fixed message; no `cause`; a fixed cause category chosen by the wrapper, never a class or constructor name; branded pass-through re-created from validated fields; tested with credential-shaped samples assembled at runtime (FIX-SEC-001) |
| Failure invisible to operators               | one structured line per failure through the injected `Logger`, carrying service, environment, version and the request or job context; no raw thrown value logged                            |
| Hung calls                                   | required timeout; the wrapper settles independently of cooperative cancellation, aborts the child signal best-effort, consumes late promise results/rejections, and clears timers/listeners                                                                                                                                   |
| Test fake in production                      | `ARCH_TESTING_ENTRY_IN_RUNTIME`                                                                                                                                                               |
| Secrets                                      | none introduced; credentials are configuration secrets of the capability that needs them, on its server-only entry                                                                           |

Why deferring provider metrics does not defer diagnostic visibility: the requirement asks for
structured failure information with service, environment and version context, which the failure
line delivers for every provider failure from the first adapter onward. Metrics (Initial
Deployment 45) aggregate that information into rates and latencies and need the metrics
abstraction FIX-OBS-002 owns; they add no fact the line does not carry. Async backlog and retry
visibility does not apply: the package starts no async work.

### 1.17 Change impact

New workspace package (lockfile importer, workspace snapshot line, one `platform -> platform`
dependency); four architecture rules and one extended browser target set; READMEs. No migration,
table, configuration section, environment variable, endpoint, event, job, Turbo change, CI change,
Railway or Cloudflare change, and no dependency added to the catalog. FIX-API-001 will need a
backend allowlist entry for its HTTP framework (D-17). Progress report untouched on the branch.

### 1.18 Expected untouched paths

Every other package's source and tests; `platform/auth/**`; `platform/database/**` (the `pg`
adapter is registered, not moved); `platform/observability/**`; `domains/**`; `contracts/**`;
`apps/**`; `turbo.json`; `pnpm-workspace.yaml`; root `package.json`; every `.env.example`;
`docs/progress/**`; `docs/06-build/**`; `docs/execution/**`; `docs/adr/**`; `engineering/**`;
`.github/**`.

### 1.19 Decision ledger: approved direction and pending decisions

| #    | Decision                                                                                                                                                                                                                                                                                                                                                       | Recommendation                                                                                                                                                                                                                              |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D-1  | **Location and ownership.** (a) new `platform/adapters` (`@fixora/platform-adapters`) for the cross-provider mechanism, every concrete port and adapter staying in its capability package; (b) no runtime package: conventions in documentation plus the architecture rules only; (c) put the mechanism in `packages/`                                       | (a): the requirement names it, and the mechanism needs one home that every capability can use; whether the layout addition needs an ADR is D-15                                                                                           |
| D-2  | **Preset.** (a) Node.js preset, server-only, one runtime dependency on `@fixora/platform-observability`; (b) library preset, browser-safe, no dependency (revision 1)                                                                                                                                                                                          | (a), changed in revision 2: no browser code calls a provider, server-only status makes the existing browser rule reject a browser import, and the failure line needs the server-only `Logger` (D-16)                                     |
| D-3  | Four failure kinds `unavailable`, `rejected`, `outcome-unknown`, `faulty`, with `retryable` derived (true only for `unavailable`), and the mutation evidence rule: a mutation failure is anything other than `outcome-unknown` only with explicit vendor-documented `notApplied` evidence                                                                         | approve; each kind maps to a quoted source, and the evidence rule keeps Constitution 23 ambiguity unless the adapter can prove no effect                                                                                                 |
| D-4  | `ProviderFailure` carries labels, kind, `notApplied` and a fixed cause category only; no `cause`; fixed message; brand-checked, re-created on pass-through                                                                                                                                                                                                      | approve (tightens the FIX-PLAT-004 precedent: no class name is kept)                                                                                                                                                                      |
| D-5  | `invokeProvider` requires `timeoutMs` with no default and **no operational ceiling**; validation limited to a positive safe integer within the timer's representable range (`2_147_483_647`); timeout, abort and unclassified outcomes map by effect as in section 1.12                                                                                      | approve: no value is invented; an operational maximum, if wanted, comes from approved typed configuration or a separate decision                                                                                                          |
| D-6  | No retry, backoff or circuit breaker anywhere in the package                                                                                                                                                                                                                                                                                                   | approve: retries are explicit and owned by callers and job contracts                                                                                                                                                                      |
| D-7  | No `AppError` code; capabilities translate a `ProviderFailure` into their own codes. Alternative: generic `PROVIDER_UNAVAILABLE`, `PROVIDER_REJECTED`, `PROVIDER_OUTCOME_UNKNOWN`, `PROVIDER_FAULTY` owned by FIX-PLAT-008                                                                                                                                    | no code: provider codes belong to "the requirements that own those behaviours" (`platform/errors` README); the test fixture named `PROVIDER_TIMEOUT` is unaffected                                                                         |
| D-8  | The convention of section 1.13 is written into the package and platform READMEs                                                                                                                                                                                                                                                                               | approve                                                                                                                                                                                                                                     |
| D-9  | Fakes on the `./testing` entry of the port's package; `createFakeProviderControl` with the exact contract of section 1.12 shipped to make fakes consistent. Alternative: document only, no helper                                                                                                                                                            | ship the helper; it is small and makes "every failure kind" testable                                                                                                                                                                      |
| D-10 | `ARCH_PROVIDER_SDK_OUTSIDE_ADAPTER` with a governed **file-level** registry (`pg` -> `platform/database/src/pg-driver.ts`, explicit test file `src/pg-driver.test.ts` and test helper `src/test-support/pg-test-admin.ts`); entries added only by the requirement that needs them, with a comment naming it                                                                                                                  | approve: the strictest reading of the SDK ban at the adapter-file boundary, fail-closed, and green today subject to the Phase 2 `pg` inventory                                                                                            |
| D-11 | `ARCH_TESTING_ENTRY_IN_RUNTIME`. Alternative: leave "test-only by contract"                                                                                                                                                                                                                                                                                    | approve: it turns an existing promise into a check                                                                                                                                                                                        |
| D-12 | Add `'platform/adapters'` to `scripts/validate-workspace.packages.test.mjs`                                                                                                                                                                                                                                                                                    | approve (precedent; the FIX-PLAT-004 lesson)                                                                                                                                                                                              |
| D-13 | No retrofit of `platform/auth`, `platform/database` or `platform/observability`; findings A-9, A-12 and Z-9 stay open                                                                                                                                                                                                                                         | approve: retrofits belong to the first concrete adapter                                                                                                                                                                                   |
| D-14 | Lifecycle: READY through Phases 1 to 3; DONE and the boxes only after Phase 4 approval, in the ID-first commit `FIX-PLAT-008 implement provider adapter conventions`; progress report untouched                                                                                                                                                              | approve (precedent)                                                                                                                                                                                                                         |
| D-15 | **ADR:** material platform runtime dependency classification and server-entry policies are proposed in a separate ADR; its status stays **Proposed** until explicitly reviewed and approved. | ADR disposition required before Phase 2; no architecture approval is inferred from planning direction. |
| D-16 | **Failure recording.** (a) `invokeProvider` requires the caller's `Logger` and writes one sanitised line per failure, levels as in section 1.12, service/environment/version supplied by the logger; (b) no logging in the package: the convention requires the capability to log each translated failure, tested per capability; (c) defer to FIX-OBS-002 | (a): it puts the requirement's diagnostic obligation in the one place every provider call passes, uses the existing observability abstraction, and is tested here; provider metrics stay with FIX-OBS-002                               |
| D-17 | **Scoped dependency classification proposal:** backend deployables and enumerated platform runtime roots; SDK usage permitted only in registered adapter files, with reviewed non-provider library classifications. Inventory existing dependencies before selecting actual roots and exemptions. | Narrow direction accepted for planning; exact scope, owner and ADR pending. |
| D-18 | **Dedicated `./server` entry for each new concrete provider adapter**, irrespective of Node.js preset; root and testing exports remain isolated. Existing `platform/database` is unchanged until an exception or migration is separately approved. | Direction accepted for planning, but legacy treatment and ADR remain pending. |
| D-19 | **Pre-approval verification.** The checks of section 1.22 are performed by a human before Phase 2 is authorised                                                                                                                                                                                                                                              | approve; Phase 2 does not start until they are recorded                                                                                                                                                                                   |

### 1.20 Architecture gate (prompt Phase 1 items)

| Item                    | Answer                                                                                                                                                                                                  |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Files/packages          | section 1.11                                                                                                                                                                                            |
| Owner/boundary          | `platform/adapters` for the mechanism; each capability owns its port, adapter, server entry, fake and codes                                                                                            |
| Data/migrations         | none                                                                                                                                                                                                    |
| HTTP/OpenAPI            | none                                                                                                                                                                                                    |
| Events/jobs             | none                                                                                                                                                                                                    |
| Auth/authz/policy       | none consumed or affected                                                                                                                                                                               |
| Idempotency/concurrency | the wrapper never retries; a mutation failure is `outcome-unknown` and not retryable unless the adapter proves no effect; idempotency keys stay with FIX-EVT-004 and FIX-API-003                      |
| Audit/observability     | no audit write; one structured failure line per provider failure through the injected `Logger`, with service/environment/version and request or job context; no metric (FIX-OBS-002)                  |
| Browser/server boundary | the package is server-only; adapters and provider configuration only behind server-only entries; browser rule extended (D-2, D-18)                                                                      |
| Failure behaviour       | section 1.12; never success on failure; ambiguity preserved for mutations; bounded by a required timeout                                                                                               |
| Tests                   | section 1.15                                                                                                                                                                                            |
| Environment/deployment  | none                                                                                                                                                                                                    |
| ADR/open decisions      | ADR determination pending for material changes (D-15/D-17/D-18); D-1 to D-19 require explicit human disposition                                                                                                                                                                              |
| Constitution check      | 3 and 30 (platform-owned, no domain import, architecture tests), 10 and 23 (no duplicate effects, ambiguity preserved), 11.6 and 11.9, 14 (vendor isolation), 20 (secrets, logging), 33 (no vendor chosen) |

### 1.21 Phase 1 validation

**Revision 1 (2026-10-09).** Only this record was created. Before commit: `git diff --check` was
empty; `pnpm exec prettier --check` passed on this file; the secret scanner's content patterns
found nothing in it; the requirement record stayed READY; the progress report was untouched. The
record was committed on `req/FIX-PLAT-008` as `FIX-PLAT-008 phase 1 plan` (`dbc0581`) and pushed
for pinned review; no pull request was opened and no implementation was begun.

**Revision 2 drafting note (2026-10-10; historical, superseded by 1.24).** Only this record was edited; no command was run while preparing it,
so none of the checks below has been run yet. Before revision 2 is committed and pushed for
re-review, the operator runs and records: `git diff --check` empty; `git diff --name-only` lists
only `docs/implementation/FIX-PLAT-008-plan.md`; `pnpm exec prettier --check` on this file (table
alignment in this revision was not formatter-checked and may need `prettier --write`); the secret
scanner on this file; the requirement record still READY; the progress report untouched.

### 1.22 Pre-approval verification (for the human approver, D-19)

The reviewer could not verify repository state from the supplied evidence, and revision 2 did not
run commands. Before Phase 2 is authorised, record the output of:

| Check                                                                                       | Expected                                                                                                       |
| ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `git rev-parse dbc0581^`                                                                    | `7f1b45a9d9d51118ee16c0fcf6f1c3cc95064426`                                                                     |
| `git diff --name-status 7f1b45a dbc0581`                                                    | only `A docs/implementation/FIX-PLAT-008-plan.md`                                                              |
| the same for the revision 2 commit against `dbc0581`                                        | only `M docs/implementation/FIX-PLAT-008-plan.md`                                                              |
| `git merge-base --is-ancestor 7f1b45a origin/main` and whether `main` has moved since       | ancestor; if `main` moved, the baseline of section 1.3 is re-run                                               |
| FIX-REPO-003 status in the progress report and its requirement record                       | DONE (merged to `main`), or its public contract explicitly frozen (requirement precondition)                  |
| `node scripts/progress-metrics.mjs --check`                                                 | only the two inherited `PROGRESS_REPORT_STALE` findings                                                        |

Command output is kept as review evidence with no secret, token or credential in it.

### 1.23 Revision 2: review findings and responses

| # | Severity | Finding (summarised)                                                     | Response in this plan                                                                                                                                                       |
| - | -------- | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | major    | SDK permission granted to a whole package, not adapter files             | registry names explicit adapter files and test roots; fixtures for a non-adapter file and an unlisted test file of the owning package (1.14, 1.15; D-10)                   |
| 2 | major    | a classifier can narrow an ambiguous mutation to retryable               | mutation evidence rule with `notApplied`; timeout and abort never consult the classifier; the reviewer's six cases plus pass-through tested (1.12, 1.15; D-3)               |
| 3 | major    | an unsupported upper timeout bound                                       | removed; only the timer's representable range is validated (1.12; D-5)                                                                                                      |
| 4 | major    | service/environment/version context unassigned                          | `invokeProvider` writes one sanitised line through the required `Logger`, which supplies the identity; tested with the observability memory sink; metrics rationale (1.12, 1.16; D-16) |
| 5 | major    | no server-only adapter entries or browser enforcement                    | entry layout `.`/`./testing`/server-only; `ARCH_PROVIDER_ADAPTER_EXPOSED`; browser target set extended; package made server-only (1.8, 1.13, 1.14; D-2, D-18)             |
| 6 | major    | repository-wide third-party allowlist exceeds the minimum                | narrowed to the three backend deployables, empty allowlist, governance specified; repository-wide option kept only as an alternative needing an architecture decision (1.14; D-17) |
| 7 | minor    | fake contract underspecified                                             | exact signatures and state transitions, signal propagation, queue versus mode, reset, immutability, post-abort behaviour (1.12, 1.15)                                       |
| 8 | minor    | class names and structural guards may leak                               | fixed cause category, no `cause`; brand check; re-creation on pass-through; lookalike and custom-constructor tests (1.12, 1.15; D-4)                                        |
| 9 | minor    | reviewed commit, base, diff and prerequisite unverifiable                | revision history records `dbc0581` over `7f1b45a`; section 1.22 lists the verification; revision 2 states that no command was run (1.3, 1.21, 1.22; D-19)                   |


### 1.24 Review history (2026-10-10)

Revision 3 at `3faf7a223c58147d369dd473cc8bb48832ee97d8` received a `blocked` advisory independent review in GitHub Actions run `38069355430`. Its overlapping alternative design has been consolidated into sections 1.11–1.20, not approved as an implementation instruction. GitHub commit metadata verifies parentage `3faf7a2 <- 3f0fbd6 <- dbc0581 <- 7f1b45a` and plan-only file changes; it does not verify clean local trees, current merge base, test results, or compatibility. The FIX-REPO-003 requirement and progress report on `main` mark the prerequisite DONE (PR #2). No Phase 2 work occurred.

### 1.25 Consolidated Phase 1 decision boundary (2026-10-10)

**Approved direction for planning only:** retain `@fixora/platform-adapters`; avoid repository-wide dependency governance; use file-level SDK restrictions and narrowly defined backend/platform runtime dependency classification; require dedicated `./server` entries for *new* concrete adapters; leave existing `platform/database` unchanged pending separately approved exception or migration. The blocked review must not be sent into the automated Claude loop. This approval does **not** authorize Phase 2, approve an ADR, or dispose of D-1 through D-19.

**Pending explicit human decisions:** exact platform scan roots, existing dependency inventory and classification ownership; ADR requirement for material changes; how to handle `platform/database` and its current `pg` imports/exports; remaining D-1 through D-19; and verification of the pinned diff and CI evidence. No fabricated approval or unsupported pass claim is permitted.

**One proposed contract:** sections 1.11–1.16 express the implementation candidate; section 1.19 is a decision ledger, not a second source of implementation instructions. Historical options (whole-package SDK permission, root-as-server exports, broad or empty unconditional allowlists, cooperative-abort-only timeout, and subpath-only testing isolation) are not selected. The independent review recommendation remains advisory even if later `ready_for_human_review`.

**Validation status:** this record update has not executed local format, architecture, security, progress or build checks. A new review must pin the new commit SHA externally in its dispatch/artifact; a file cannot safely contain its own future commit SHA.

### 1.26 Source-verified dependency and existing database evidence (2026-10-12)

This is **Phase 1 evidence**, not implementation authorization. The proposed architecture decision is recorded separately as **Proposed** in PR #45, `docs/adr/ADR-PROPOSED-FIX-PLAT-008-provider-boundaries.md`, and must not be presented as approved.

- Inspected `main` manifests for `platform/{audit,auth,config,database,errors,feature-flags,observability,policy}`: the only declared non-workspace runtime dependency among those eight is `pg` in `platform/database`. Tooling/dev dependencies do not count as runtime imports. The three backend deployable entry files contain only `export {}` skeletons, without imports. This does not substitute for a source-wide import audit.
- Existing `platform/database` has **only a package root export**. `src/index.ts` re-exports `createDatabase` from `database.ts`, which imports `createPgDriver` from `pg-driver.ts`, which directly imports `pg`. Confirmed additional direct `pg` imports are in `pg-driver.test.ts` and `test-support/pg-test-admin.ts`. Thus strict root/adapter separation is incompatible with today's database root; no automatic change or registry placeholder is authorized. The user approved retaining the existing package under its current server-only safeguards for this requirement on 2026-10-12; complete inventory is still required to specify how new scanner rules will honor that narrow baseline without weakening existing checks.
- Candidate precise scan roots for human evaluation: non-test `src/**` in `apps/{api,worker,ai-worker}` and eight named `platform/*` packages above, with the proposed `platform/adapters` root only after package approval; outside these new rule roots the existing domain, browser and security enforcement remains authoritative. The exception/test exclusions and import-resolution gaps are documented in the proposed ADR; they are **not yet approved**.
- Current scanner components `imports.ts`, `resolve.ts`, `workspace.ts`, `source-files.ts`, `server-only.ts` offer import extraction, external/workspace classification, export-map discovery, recursive file traversal and server-only classification. They do not, without additional graph resolution, prove every required self-import, relative, `.js`-to-`.ts` or transitive fake reachability case. Add fixtures before claiming coverage.

**Before further independent review:** attach a fully reproducible per-file dependency scan and actual check results, resolve the pending D-15/D-17/D-18 ownership and scoped-enforcement details through human ADR review (the narrow existing-database treatment was approved for planning on 2026-10-12), then pin the plan SHA. The original blocked result remains outside the automatic Claude loop. No Phase 2 work is authorized.

### 1.27 Human decision recorded: existing database treatment (2026-10-12)

The user **approved keeping existing `platform/database` under the current server-only architecture rules for FIX-PLAT-008**. This requirement must not automatically migrate its package-root export to `./server`, retrofit the `pg` adapter, or change its public API. Any stricter migration requires separate documented justification, scope and express human approval. Continue to enforce existing browser/server rules. The exact treatment in proposed new SDK/import scanning still requires a complete baseline inventory and technical specification; no catch-all exception is authorized. This approves **only the legacy database treatment**, not the broader proposed ADR, D-1 through D-19 as a whole, a merge, or Phase 2 implementation. The local Claude review LaunchAgent stays stopped; the earlier blocked review must not be automatically recycled.

### 1.28 Pinned source import inventory and precise candidate enforcement (2026-10-12)

The evidence in proposed ADR PR #45 is recorded in `docs/adr/FIX-PLAT-008-source-import-inventory.md`, pinned to `main` commit `de8292010eeb003f5c446c702cd220c02ba2a430`. GitHub's recursive tree was complete (not truncated). All **164** tracked TS/JS source blobs in the proposed backend/platform scope were examined with text-based literal-import extraction: **82** non-test runtime candidates, **three** test-only `src/testing.ts` exports, **76** unit/integration test files and **three** `src/test-support` helpers. Only direct third-party runtime package import observed: `pg` at `platform/database/src/pg-driver.ts:1`. The other direct `pg` imports are `src/pg-driver.test.ts:1` and `src/test-support/pg-test-admin.ts:1`. Other observed non-workspace imports are `vitest` in tests and Node.js built-ins. The three backend entrypoints contain no imports. This is not a local compiler/AST or passing-CI result; unresolved loader forms and other limitations require validation before implementation.

**Candidate exact new rule scope (subject to broader ADR approval):** non-test, non-`./testing`-export sources under `apps/{api,worker,ai-worker}/src/**` and `platform/{audit,auth,config,database,errors,feature-flags,observability,policy}/src/**`, plus `platform/adapters/src/**` when approved and created. New unknown external imports require registry ownership as SDK adapter files or explicit reviewed non-provider classification. Do not introduce a global third-party allowlist. Exact co-located `pg` test file and test helper are listed, not permission to import `pg` from arbitrary database package files.

**Legacy database representation (narrow human decision already given):** the existing `@fixora/platform-database` root `.` remains server-only, including its pinned `src/index.ts → database.ts → pg-driver.ts → pg` dependency chain, and its API remains unchanged. Any proposed root-is-safe reachability rule must grandfather only this exact existing root-to-driver path; any additional SDK import, expanded exports or browser reachability remains forbidden. Do not implement a placeholder `serverEntries` string or broad wildcard bypass. Separate approval is needed for any future migration or broader exception.

**Next evidence gate:** On a checkout pinned to the reviewed SHA, run the actual AST architecture tests, workspace validation, formatting and security scans; preserve command outputs and verify the reviewed plan commit, exact parent and file diff. The existing GitHub blob scan does not assert any of those results. The proposed ADR remains unapproved and no Phase 2 implementation is authorized. The blocked review is not to be fed to the local Claude automation.

### 1.29 Approved scanner-policy direction and validated existing baseline (2026-10-12)

**Human architectural direction, explicitly approved 2026-10-12:** the user approved the narrowly scoped scanner policy documented in proposed ADR PR #45: coverage of the three backend deployables and the eight named existing platform packages (plus the proposed adapters package when created), exact file-level SDK permissions, reviewed non-provider library classifications, mandatory dedicated `./server` entries for **new** concrete adapters, and preservation of the existing `platform/database` root under current server-only rules. The precise proposed source inventory is in `docs/adr/FIX-PLAT-008-source-import-inventory.md` on the PR #45 branch, pinned to `main` SHA `de8292010eeb003f5c446c702cd220c02ba2a430`. This policy approval does not approve coding, merging the ADR PR, or Phase 2.

**User-provided reproducible baseline evidence:** on `main` at the pinned SHA `de8292010eeb003f5c446c702cd220c02ba2a430`, `pnpm test:architecture` passed the existing **13 architecture suite tests** (8 successful Turbo tasks; 7 build tasks from cache), `pnpm run workspace:validate` returned `FIX-REPO-001 OK` (34 rules, 41 packages, Node v24.21.0), and `pnpm run secrets:scan` returned `FIX-SEC-001 OK` (789 indexed tracked files, 11 patterns, 0 matches, 0 binary skipped). The initial `git status --short` showed one **untracked local Python cache** at `scripts/review-worker/__pycache__/`; no tracked modification was shown. This is evidence supplied by the user, not an independently generated CI artifact. The proposed new import/classification, `./server` exposure, and transitive testing-isolation rules **do not yet exist**; the baseline tests cannot validate them.

**Remaining gate:** proposed ADR #45 remains open and should undergo final review and explicit merge authorization. The independent Phase 1 review must be re-run on this updated plan's exact pinned SHA, with its evidence and advisory recommendation inspected. No blocked review is fed directly to Claude; keep the local LaunchAgent stopped until a separate safety decision. **Phase 2 remains not authorized.**
