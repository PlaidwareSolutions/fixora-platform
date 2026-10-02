# FIX-PLAT-004 - Implementation Record

**Requirement:** FIX-PLAT-004 - Authentication provider abstraction and auth context
**Wave / Sequence:** 0 - Platform Foundation / 13 of 41
**Branch:** `req/FIX-PLAT-004` (created from `main` commit `337630a`, equal to `origin/main`)
**Plan approved:** 2026-10-02, Phase 1 human-reviewed with the binding amendments of section 1.24
**Status:** VERIFIED AND APPROVED; requirement record DONE, commit and merge pending. Implemented
and verified on the branch on 2026-10-02 with the requirement status IN_PROGRESS; Phase 4 human
review approved the completion report on 2026-10-02 after the documentation-consistency correction
of section 2.16, and the requirement record was then transitioned to DONE with all six
acceptance-criteria and all five Definition-of-Done boxes ticked (section 2.17), before the
ID-first implementation commit. The commit, the pull request and the merge to `main` are pending,
nothing is staged or pushed, and the co-founder progress report is untouched; it marks the
requirement DONE only after merge.

This record exists because the Repository & Workspace Specification section 11 places
implementation plans at `docs/implementation/<requirement-id>-plan.md`. It does not override
architecture authority. The Master Requirements Catalog is not modified. Section 1 is the Phase 1
plan as proposed, with the approved amendments in section 1.24 taking precedence where they
differ; section 2 is the Phase 2 implementation record.

## 1. Proposed Plan (Phase 1, 2026-10-02)

### 1.1 Understanding

Give the backend deployables one replaceable authentication-provider boundary and one normalised
authentication context: a request handler receives a `Principal` that says whether a verified
identity is present and, if so, which external identity it is, without any vendor type, SDK, claim
format or provider-specific behaviour reaching business code. The identity vendor is an explicitly
unresolved decision (Architecture Constitution section 33, "final identity provider"), so the
requirement delivers the port (`AuthenticationProvider`), the normalised model (`Principal`), the
function that turns an inbound credential into a principal through the port (`authenticate`), the
stable authentication errors, and a deterministic test provider, as the requirement's alternative
flow directs ("if a library/vendor is not fixed, prefer an interface and test fake"). It selects no
vendor, creates no HTTP surface, declares no configuration variable, creates no table and wires no
process: the HTTP server that calls `authenticate` is FIX-API-001's, the authorisation primitives
built on the principal are FIX-PLAT-005's, and the mapping of a provider subject to an internal
user is owned by the Customer & Identity domain (its specification, section 1 and entity
`AuthIdentityReference`) and arrives with FIX-ID-001.

### 1.2 Sources read

`CLAUDE.md`; Architecture Constitution (all sections; 3, 9, 13, 14, 16, 20, 21, 23, 29 to 34 in
particular); Claude Build System Reference (sections 5, 12 to 14, 17, 18, 20, 22); Claude
Engineering Operating Manual (sections 2 to 7, 10, 12 to 24); Repository & Workspace
Specification (sections 2 to 6, 8, 9, 11 to 15); Day-4 Target Architecture (the API/experience
layer diagram, sections 7.1, 34, 38, the vendor list and the unresolved technical decisions);
Initial Deployment Specification (sections 4, 5, 5A.4, 6, 10, 26 to 30, 46, 50, 51, 57 to 59, 67
to 69, 72, 73); API & Contract Specification (sections 4 to 7, 12, 24, 28 to 30, 33, 34);
Customer & Identity Domain Specification (all sections); Client & Experience Architecture
Standard (sections 3 to 8, 30); Data Architecture (sections 9, 11 to 14); Canonical Event Catalog
(section 3, the envelope's `actor`); Railway + Cloudflare Deployment Manifest (sections 7, 9, 10);
the Revised Roadmap platform skeleton; the requirement and its prompt (both identical to the
consolidated references apart from a trailing separator), the Wave 0 execution sequence and
manifest, the catalog entry (Markdown and YAML); the requirements that depend on this one
(FIX-PLAT-005, FIX-SEC-003, FIX-API-001); the FIX-REPO-003, FIX-PLAT-001, FIX-PLAT-002,
FIX-PLAT-003, FIX-DATA-001 to FIX-DATA-003 and FIX-SEC-001 implementation records; the co-founder
progress report and its Appendix C; the sources and READMEs of `@fixora/platform-config`,
`@fixora/platform-errors`, `@fixora/platform-observability`, `@fixora/platform-database`,
`@fixora/shared-types`, `@fixora/test-utils`, the `@fixora/auth-client` skeleton, the
`@fixora/domain-customer-identity` skeleton and manifest, `apps/api`, the architecture suite and
the workspace validator; `.env.example` and the eight application templates; `turbo.json`;
`pnpm-workspace.yaml`. No ADR exists. FIX-PLAT-001 and FIX-PLAT-003 are merged and their public
contracts are frozen.

### 1.3 Baseline verification (2026-10-02)

| Check                                        | Result                                                                                                                                                                                                                       |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `git checkout main && git pull --ff-only`    | already up to date                                                                                                                                                                                                           |
| `git rev-parse HEAD` / `origin/main`         | both `337630ae1a1ea36f646df788a002caac3339020e`                                                                                                                                                                              |
| working tree                                 | clean                                                                                                                                                                                                                        |
| `node scripts/progress-metrics.mjs`          | catalog 208; DONE 12, IN PROGRESS 0, NOT STARTED 196, BLOCKED 0; Wave 0 41/12/0/29/0; last completed FIX-SEC-001; next FIX-PLAT-004; awaiting merge none                                                                     |
| `node scripts/progress-metrics.mjs --check`  | exit 1 with exactly the two inherited `PROGRESS_REPORT_STALE` findings (report cites `f177b65`, `main` is `337630a`; header does not cite the main SHA). No other finding. Known recursive-SHA condition; not touched here |
| branch                                       | `req/FIX-PLAT-004` created; `git status --short` empty before this record was written                                                                                                                                       |

### 1.4 The authoritative requirement (`docs/requirements/wave-0/FIX-PLAT-004.md`)

| Field              | Value                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Title              | Authentication provider abstraction and auth context                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Status             | READY                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Wave / sequence    | 0 - Platform Foundation; 13 of 41; priority P0                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Owner              | `platform/auth`                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Dependencies       | FIX-PLAT-001, FIX-PLAT-003 (requirement file, execution sequence and execution manifest agree)                                                                                                                                                                                                                                                                                                                                                                             |
| Required reading   | Customer & Identity Domain Specification, API & Contract Specification                                                                                                                                                                                                                                                                                                                                                                                                    |
| Business objective | "Create replaceable authentication-provider abstraction and normalized auth context", reusable by later requirements without unapproved product, legal, commercial or distributed-systems decisions                                                                                                                                                                                                                                                                       |
| Primary flow       | read sources; pre-code plan; identify files/contracts/configuration/tests; smallest coherent foundation; automated validation plus a failure-path test; all applicable checks; update manifests/contracts/environment examples where affected; completion evidence and ADR/open-decision needs                                                                                                                                                                              |
| Alternative flows  | vendor not fixed: interface and test fake; a choice that materially constrains architecture: ADR                                                                                                                                                                                                                                                                                                                                                                          |
| Failure flows      | material conflict: stop the portion; destructive/unsafe: fail closed; dependency unavailable: explicit failure, never ambiguity as success                                                                                                                                                                                                                                                                                                                                 |
| Acceptance         | AC-01 handlers receive a normalized principal without vendor-specific business coupling; AC-02 Constitution satisfied; AC-03 a deliberate violation/failure is caught by automated validation/test; AC-04 applicable root checks green; AC-05 config/contracts/manifests/docs updated, no committed secret; AC-06 completion report records files, tests, config, security/observability, open decisions                                                                    |
| Definition of Done | acceptance criteria pass; applicable lint/typecheck/architecture/unit/integration/contract/migration/build checks pass; contracts/manifests/environment examples current; security, observability and failure behaviour explicit; no hidden architecture/commercial decision                                                                                                                                                                                              |
| Tests              | unit (validation/error/adapter behaviour); integration (real boundary where practical); contract (when affected); E2E (only for a deployable/cross-process foundation); failure (at least one negative path)                                                                                                                                                                                                                                                              |
| Named deliverables | none named beyond the objective; the prompt's Phase 4 template and the section headings (authorization deny by default, `/api/v1` and envelope if an endpoint is introduced, outbox for critical events, `platform` schema for platform tables, idempotency, audit, observability context, no tokens in logs) are conditional standards, not deliverables                                                                                                                      |
| Out of scope       | Wave 1+ journeys; production Railway project (FIX-DEP-003); thirteen microservices; unapproved infrastructure; final commercial/risk thresholds                                                                                                                                                                                                                                                                                                                             |

### 1.5 Governing sources and the constraint each imposes

| Source                                                                         | Applies | Constraint on FIX-PLAT-004                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------------------------------------------------------ | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Architecture Constitution 14.1 to 14.4, 14.6                                   | yes     | provider SDKs behind adapters; external provider identifiers are integration metadata, not internal identity; provider replacement must not rewrite core logic; secrets in runtime configuration only                                                                                                                                                                                                                  |
| Constitution 16, 20.1, 20.2, 20.5, 20.7                                        | yes     | authentication is not authorisation; provider may be specialised but Fixora owns authorisation; authorisation server-side; no secret in browser bundles; no sensitive content in logs                                                                                                                                                                                                                                  |
| Constitution 23                                                                | yes     | authentication fails closed; ambiguous outcomes stay ambiguous (a provider outage is never "authenticated" and never "anonymous")                                                                                                                                                                                                                                                                                      |
| Constitution 31, 33                                                            | yes     | final identity provider is unresolved: preserve replaceability; selecting one is a material security/auth change requiring an ADR, not this requirement                                                                                                                                                                                                                                                                 |
| Constitution 3, 30; Workspace Specification 6, 14                              | yes     | platform never imports a domain; a domain reaches platform abstractions only; the identity mapping stays with Customer & Identity                                                                                                                                                                                                                                                                                       |
| Constitution 32 / CLAUDE.md authority order                                    | yes     | lower-level notes (package READMEs written by FIX-REPO-003, template comments written by FIX-PLAT-001) never override the requirement or the specifications                                                                                                                                                                                                                                                              |
| Workspace Specification 2, 4, 11                                               | yes     | `platform/auth/` is the approved directory; `@fixora/` scope; plan at `docs/implementation/`                                                                                                                                                                                                                                                                                                                            |
| Initial Deployment Specification 6, 27, 69, 72, 73                             | yes     | `AuthPlatformModule` is a cross-cutting platform module; authentication may be delegated, Fixora owns identity mapping, roles, permissions and authorisation; "auth adapter interfaces" is the deliverable; "API has auth context" is the completion criterion                                                                                                                                                             |
| Initial Deployment Specification 26, 29, 30; Deployment Manifest 7, 9, 10      | partly  | `/api/v1/auth/*` is a recommended route namespace (no endpoint required here); `AUTH_PROVIDER_SECRET`, the `auth` configuration category, `AUTH_PROVIDER_*` and `PUBLIC_AUTH_CLIENT_CONFIG` exist as categories whose exact names "are defined in typed config during Wave 0" by the requirement that needs them; none is needed without a vendor (section 1.11)                                                          |
| Initial Deployment Specification 46, 50, 51, 57; Day-4 38                      | yes     | `actor_id` is the log vocabulary for an internal actor; `AUTH_*` and `PROVIDER_*` are categories; "missing authorization" is non-retryable, "temporary provider timeout" retryable; "authentication provider outage" is a named failure to make observable                                                                                                                                                              |
| API & Contract Specification 4, 6, 7, 12, 24, 30                               | yes     | `Authorization: Bearer/session mechanism`; the standard envelope and the 401/403/503 semantics; "auth provider verifies authentication; Fixora maps provider subject -> internal user"; OpenAPI and contract tests only when an endpoint exists                                                                                                                                                                         |
| Customer & Identity Domain Specification 1, 3, 6.1, 11, 17, 18                 | yes     | the domain owns the mapping to the external provider (`AuthIdentityReference`); internal user ID is canonical; "auth provider adapter for identity/session verification" is its synchronous dependency; fail closed; provider secrets never exposed                                                                                                                                                                      |
| Client & Experience Architecture Standard 5, 6, 30                             | partly  | client-side: common authentication adapter, no provider secret in browser code, explicit session expiration; applies to the client requirements and to `@fixora/auth-client`, not to the server abstraction (section 1.6, discrepancy 5)                                                                                                                                                                              |
| Data Architecture 9, 14; Canonical Event Catalog 3                             | yes     | credentials are RESTRICTED; audit and event envelopes carry `actor.type`/`actor.id` of an internal actor, which this requirement does not yet produce                                                                                                                                                                                                                                                                  |
| Operating Manual 3, 4, 5, 12 to 16, 20, 23, 24                                 | yes     | pre-code plan; architecture gate; ADR escalation for a material auth change; test classes by impact; checks before completion; commit subject ID-first; completion report with the `Progress report:` line; progress report rules                                                                                                                                                                                       |
| Build System Reference 12, 14, 17, 22                                          | yes     | "authentication adapter" is a Layer 1 capability; "auth context works" is a first-objective step                                                                                                                                                                                                                                                                                                                       |
| `platform/README.md` package contract; `packages/README.md`                    | yes     | `@fixora/platform-<dir>` naming; errors through `defineError`; logging through a given `Logger`; configuration through `defineSection`; browser-safe by default unless genuinely Node-only; compiled package layout; `test` script wherever tests exist                                                                                                                                                                 |
| `tests/architecture` rules (FIX-REPO-005, FIX-SEC-001)                         | yes     | the new package is discovered automatically; `ARCH_FOUNDATION_DOMAIN_IMPORT`, `ARCH_RELATIVE_IMPORT_ESCAPES_PACKAGE`, `ARCH_WORKSPACE_INVALID` apply; a package extending `@fixora/tsconfig/node.json` is server-only for `ARCH_BROWSER_SERVER_IMPORT`                                                                                                                                                              |
| FIX-PLAT-003 record (S-3, S-7) and `@fixora/platform-errors` README            | yes     | `AUTH_*` codes are "defined by FIX-PLAT-004 to FIX-PLAT-006"; category explicit, never inferred from the code text; definitions live in the owning package                                                                                                                                                                                                                                                                 |
| FIX-SEC-001 conventions (root README "Secrets and environment")                | yes     | a template holds names and comments only; credential-shaped test fixtures are assembled at run time; tokens never appear in logs, errors or bundles                                                                                                                                                                                                                                                                      |
| Event/outbox standards; observability metrics; CI; Railway; Cloudflare; migrations | no   | nothing here publishes an event, writes a row, emits a metric, runs in CI or deploys; see section 1.18                                                                                                                                                                                                                                                                                                                 |

### 1.6 Discrepancy table

| #  | Topic                                        | Source A                                                                                                           | Source B                                                                                                                         | Exact discrepancy                                                                                                                                                                             | Proposed interpretation                                                                                                                                                                                                      | Human approval |
| -- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| 1  | Dependencies metadata                        | Catalog (`.md` and `.yaml`): `deps: '-'`                                                                           | Requirement, execution sequence and manifest: FIX-PLAT-001, FIX-PLAT-003                                                         | catalog lists none                                                                                                                                                                            | follow the requirement; record as finding A-1 extending the existing Appendix C row; owner "requirements governance" unchanged                                                                                                | no (precedent) |
| 2  | Owner metadata                               | Catalog: `owner: platform`; `platform/README.md`: `auth/` owned by FIX-PLAT-004 and FIX-PLAT-005                   | Requirement: `platform/auth`; FIX-PLAT-005 requirement: `platform/authz`; Workspace Specification 2 lists `platform/auth/` only  | three spellings; no `authz/` directory is approved                                                                                                                                            | directory `platform/auth`, package `@fixora/platform-auth`; where FIX-PLAT-005 places its code is its decision; recorded in A-1                                                                                               | no             |
| 3  | Status metadata                              | Catalog: PLANNED                                                                                                   | Requirement: READY                                                                                                               | known: the catalog status column is unmaintained                                                                                                                                              | Appendix C row 1 already records it; nothing to add                                                                                                                                                                          | no             |
| 4  | Source-of-truth order                        | Constitution 32 and `CLAUDE.md`: the Constitution is rank 2                                                        | Build System Reference 20 omits the Constitution                                                                                 | the Reference's list skips the Constitution                                                                                                                                                   | the Constitution's own order governs; no effect on this requirement; noted (A-11)                                                                                                                                             | no             |
| 5  | Scope of `@fixora/auth-client`               | `packages/auth-client/README.md` and `packages/README.md` (FIX-REPO-003): "substantive API is owned by FIX-PLAT-004" with Client Standard 5 and 6 | Requirement: "handlers receive a normalized principal"; catalog `clients: '-'`; Client Standard 5 governs client applications; no client requirement, HTTP server or vendor exists | a FIX-REPO-003 note assigns a client package to a server-side requirement                                                                                                                      | FIX-PLAT-004 delivers the server-side abstraction only; `@fixora/auth-client` stays a skeleton; its README is amended to state that and to say the client API arrives with the first client requirement that authenticates a user (owner to be named by requirements governance); finding A-6 | **yes (D-2)**  |
| 6  | Environment template comment                 | `.env.example` (FIX-PLAT-001): "later requirements add their own variables (... auth FIX-PLAT-004 ...)"              | Constitution 33 (identity provider unresolved); Deployment Manifest 7 ("exact variable names are defined in typed config during Wave 0") | the template expects auth variables from this requirement; none can be declared without a vendor                                                                                               | declare no variable and no section; amend the one comment to say auth variables arrive with the first concrete provider adapter; finding A-7                                                                                 | **yes (D-4)**  |
| 7  | Credential transport                         | API & Contract Specification 4: "Authorization: Bearer/session mechanism"; Client Standard 30: "secure cookies/tokens" | API & Contract Specification 12 and Initial Deployment Specification 27 fix no mechanism                                          | bearer token and cookie session are both named; neither is specified                                                                                                                           | parse the `Authorization` header with the `Bearer` scheme only; a cookie or session mechanism is deferred to the requirement that selects the provider or the first client flow; finding A-13                                 | **yes (D-7)**  |
| 8  | Route namespace                              | Initial Deployment Specification 26: `/api/v1/auth/*` recommended                                                  | Requirement: "otherwise no business endpoint is required"; FIX-API-001 creates the server                                        | a namespace is named for a server that does not exist yet                                                                                                                                     | no endpoint, no OpenAPI change                                                                                                                                                                                               | no             |
| 9  | Error-code form                              | Specifications present categories as `AUTH_*` prefixes (FIX-PLAT-003 finding R1)                                   | Authoritative example codes carry no prefix; FIX-PLAT-003 S-3: category explicit                                                 | which spelling new codes take is undecided                                                                                                                                                    | the four codes here carry an `AUTH_` prefix as a naming choice while `category` stays explicit; R1 is not resolved (A-3)                                                                                                     | **yes (D-3)**  |
| 10 | Configuration category                       | Initial Deployment Specification 29, 30; Deployment Manifest 7, 9, 10: `AUTH_PROVIDER_SECRET`, `auth` category, `AUTH_PROVIDER_*`, `PUBLIC_AUTH_CLIENT_CONFIG` | Constitution 33; FIX-PLAT-001 README: each category is declared by the requirement that needs it                                 | categories exist without a vendor to give them keys                                                                                                                                           | declared by the requirement that adds the first concrete adapter, after the provider decision; `PUBLIC_AUTH_CLIENT_CONFIG` is likewise not declared (SEC-11, A-5)                                                            | **yes (D-4)**  |
| 11 | Completion report shape                      | Operating Manual 20 includes `Progress report:`                                                                    | The prompt's Phase 4 template omits it                                                                                           | one line                                                                                                                                                                                      | the Operating Manual's template is used (higher authority)                                                                                                                                                                   | no             |
| 12 | `platform -> platform` and `platform -> packages` edges | Workspace Specification 6 names neither                                                                            | `platform/README.md` and the existing packages exercise both                                                                     | existing finding R6/V5                                                                                                                                                                        | `@fixora/platform-auth` adds runtime edges to `@fixora/platform-errors` and `@fixora/shared-types`; finding extended, not resolved (A-2)                                                                                     | no             |
| 13 | Dependency not exercised in code             | Requirement: depends on FIX-PLAT-001                                                                               | The minimum design imports nothing from `@fixora/platform-config`                                                                | the formal dependency reflects the configuration convention a provider adapter will use; this requirement declares no variable                                                                | keep the metadata as it is; record in the dependency audit (section 1.8)                                                                                                                                                     | no             |
| 14 | FIX-PLAT-003 test fixture                    | `platform/errors/src/definition.test.ts` uses a fixture `AUTH_CHECK_UNAVAILABLE` with `owner: 'FIX-PLAT-004'`      | This plan names the outage code `AUTH_PROVIDER_UNAVAILABLE`                                                                      | a fixture, not a contract                                                                                                                                                                     | the fixture is not a definition and is not modified; no code is bound by it                                                                                                                                                  | no             |

### 1.7 Current-state inventory

| Area                                   | State                                                                                                                                                                                                                                                                                                                                                                                             |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `platform/auth/`                       | does not exist; `platform/README.md` lists it as "not yet created", owner FIX-PLAT-004, FIX-PLAT-005                                                                                                                                                                                                                                                                                              |
| `packages/auth-client`                 | skeleton (FIX-REPO-003): `export {}`, library preset, no `test` script, no dependencies beyond tooling; README says its API is FIX-PLAT-004's (discrepancy 5)                                                                                                                                                                                                                                       |
| `domains/customer-identity`            | skeleton (FIX-REPO-004): both contract entry points `export {}`; manifest transcribes `AuthIdentityReference`, `GetCurrentUserContext`, `ReconcileAuthIdentityReferences` and the synchronous dependency "auth provider adapter for identity/session verification"; no table, repository or command exists                                                                                           |
| `apps/api`                             | skeleton (FIX-REPO-002): `export {}`, no server, no start script; README lists everything that arrives with FIX-API-001 (bootstrap, request context, handler)                                                                                                                                                                                                                                      |
| `@fixora/platform-config` (FIX-PLAT-001) | `defineSection`, `field`, `SecretValue`, `loadServerConfig`, `runtimeSection`; `definePublicSection`/`loadPublicConfig` on `/public`; no `auth` section; `.env.example` comment anticipates one                                                                                                                                                                                                  |
| `@fixora/platform-errors` (FIX-PLAT-003) | `defineError`, `AppError`, `createErrorCatalog`, `toAppError`, `toErrorResponse`, `isErrorEnvelope`; twelve categories including `AUTH` and `PROVIDER`; statuses 401, 403, 503 available; only `INTERNAL_UNEXPECTED` defined; no `AUTH_*` code exists anywhere                                                                                                                                 |
| `@fixora/platform-observability` (FIX-PLAT-002) | `createLogger`, `runWithContext`, `extendContext` (scalar context values only), `createRequestContext`, `describeError` (never serialises `cause`); redacts `authorization`, `token`, `jwt`, `Bearer <value>` as defence in depth; `actor_id` is documented vocabulary with no producer yet                                                                                          |
| `@fixora/platform-database` (FIX-DATA-001 to 003) | `Database.transaction`, `Transaction`, `jsonParam`; `platform` schema holds only the migration ledger; no `identity` table; no auth table is called for by any source                                                                                                                                                                                                                  |
| `@fixora/shared-types`                 | `Brand`, `isRecord`, JSON types; browser-safe                                                                                                                                                                                                                                                                                                                                                      |
| `@fixora/test-utils`                   | `FakeClock`, `createDeferred`, Vitest preset                                                                                                                                                                                                                                                                                                                                                      |
| Architecture suite                     | twelve rules; a new `platform/*` package is discovered automatically; `ARCH_BROWSER_SERVER_IMPORT` treats a package extending `@fixora/tsconfig/node.json` as server-only by evidence                                                                                                                                                                                                              |
| Workspace validator                    | package contract (`REPO_PACKAGE_*`): private ES module, exports map, `workspace:*`/`catalog:` protocols, tooling in `devDependencies`, `tsconfig.json` extending a shared preset, scripts the root graph relies on; no rule specific to `platform/*`                                                                                                                                                 |
| Catalog of external dependencies       | `pnpm-workspace.yaml` catalog; `catalogMode: strict`; no authentication library present; none is proposed                                                                                                                                                                                                                                                                                         |
| Events                                 | no authentication or session event exists in the canonical registry; none is proposed                                                                                                                                                                                                                                                                                                             |
| Configuration / templates              | `.env.example` and `apps/api/.env.example` mention auth variables as future (comments only); no `AUTH_*` key anywhere                                                                                                                                                                                                                                                                              |
| ADRs                                   | none exist                                                                                                                                                                                                                                                                                                                                                                                        |
| Vendor decision                        | no source selects an identity provider; `docs/01-business/` and the Revised Roadmap name none; the progress report lists it among open technical vendor selections                                                                                                                                                                                                                                 |

### 1.8 Requirement dependency audit

| Kind                        | Value                                                                                                                                                                                                                                                                                                                                                                                                                          | Status                                   |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| Declared (requirement file) | FIX-PLAT-001, FIX-PLAT-003                                                                                                                                                                                                                                                                                                                                                                                                     | both DONE on `main`                      |
| Execution sequence/manifest | FIX-PLAT-001, FIX-PLAT-003 (sequence 13; `requirements/13_FIX-PLAT-004.md` path form is the known START_HERE/manifest path discrepancy)                                                                                                                                                                                                                                                                                       | consistent with the requirement          |
| Catalog                     | `-`                                                                                                                                                                                                                                                                                                                                                                                                                            | discrepancy 1 / finding A-1              |
| Governing specifications    | the Customer & Identity specification names the "auth provider adapter" as the domain's synchronous dependency, so FIX-ID-001 depends on this requirement, not the reverse                                                                                                                                                                                                                                                      | consistent                               |
| Implied technical, runtime  | `@fixora/platform-errors` (FIX-PLAT-003) for `defineError`/`AppError`; `@fixora/shared-types` (FIX-REPO-003) for `isRecord`                                                                                                                                                                                                                                                                                                      | DONE                                     |
| Implied technical, tooling  | `@fixora/tsconfig`, `@fixora/eslint-config`, `@fixora/test-utils` (FIX-REPO-003); the architecture suite (FIX-REPO-005) and its browser rule (FIX-SEC-001) as evidence for AC-02/AC-03                                                                                                                                                                                                                                         | DONE                                     |
| Declared but not imported   | FIX-PLAT-001: the minimum design declares no configuration section, so nothing is imported from `@fixora/platform-config`; the dependency stays correct as the convention a provider adapter will follow (discrepancy 13)                                                                                                                                                                                                      | DONE; no metadata change                 |
| Downstream consumers        | FIX-PLAT-005 (depends on this), FIX-SEC-003 (depends on this and FIX-DATA-003), FIX-API-001 (depends on this, FIX-PLAT-001 to 003); FIX-ID-001 (Wave 1) for the identity mapping                                                                                                                                                                                                                                                | not started; their public needs recorded |
| Verdict                     | every prerequisite is DONE and merged; no dependency metadata is changed in Phase 1                                                                                                                                                                                                                                                                                                                                             |                                          |

### 1.9 Ownership and architecture analysis

| Question                                  | Answer                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Owning package                            | a new workspace package `@fixora/platform-auth` at `platform/auth` (Workspace Specification 2; `platform/README.md` convention `@fixora/platform-<dir>`; Initial Deployment Specification 6 `AuthPlatformModule`)                                                                                                                                                                                                                                                                                                                      |
| Why no existing package suffices          | `@fixora/platform-errors` defines mechanism only and no concrete code (FIX-PLAT-003 S-7); `@fixora/platform-config` holds no behaviour; `@fixora/auth-client` is a browser package; `domains/customer-identity` owns the internal mapping, not the provider boundary, and a domain must not host a platform capability other domains and the API depend on                                                                                                                                                                             |
| Level                                     | platform-level cross-cutting capability; no business aggregate, entity, state machine or policy                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| May import it                             | `apps/api`, `apps/worker`, `apps/ai-worker` bootstraps and handlers; `platform/*` packages (FIX-PLAT-005 authorisation, FIX-SEC-003 audit); domain application layers (the `Principal` type and `requireAuthenticated`)                                                                                                                                                                                                                                                                                                                 |
| Must not import it                        | browser-bound code of the five web clients (fenced by `ARCH_BROWSER_SERVER_IMPORT` once the package extends the Node.js preset, D-1); `packages/*` browser packages                                                                                                                                                                                                                                                                                                                                                                      |
| It must not import                        | any domain (`ARCH_FOUNDATION_DOMAIN_IMPORT`); any vendor SDK (none exists in the catalog; a package-contract test asserts every runtime dependency is a `@fixora/*` workspace package); `@fixora/platform-database` (no persistence); `@fixora/platform-observability` (no logging here, D-8)                                                                                                                                                                                                                                              |
| Dependency direction                      | `platform-auth -> platform-errors -> shared-types`; `platform-auth -> shared-types`; no cycle; both edge kinds already exist in the repository (finding R6/V5, extended as A-2)                                                                                                                                                                                                                                                                                                                                                         |
| Browser-bound code                        | none touched; the package is server-only; its error codes reach browsers only through the API contract (FIX-API-002), as every other code does (finding R9, A-4)                                                                                                                                                                                                                                                                                                                                                                       |
| Server-only configuration                 | none read; no `process.env`; no section declared                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Database transactions                     | none; the package is stateless and pure apart from the asynchronous call into the provider port                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Outbox / audit / events                   | none produced; the audit envelope's `actor` and the event envelope's `actor` need an internal actor identity, which the identity mapping (FIX-ID-001) produces from the `Principal`; this requirement provides the principal only                                                                                                                                                                                                                                                                                                       |
| Framework-specific adapters               | none; `authenticate` takes the `Authorization` header value as a string, so any HTTP framework FIX-API-001 selects can call it; the only adapter in this requirement is the deterministic test provider                                                                                                                                                                                                                                                                                                                                 |
| Smallest architecture                     | one package, five source modules, one test-only subpath, four error definitions, no configuration, no table, no event, no endpoint, no logging, no caching, no retry                                                                                                                                                                                                                                                                                                                                                                   |
| Speculative abstractions deliberately not introduced | a system/service principal for background jobs; roles or permissions on the principal (FIX-PLAT-005); an internal `actor_id` (FIX-ID-001); session metadata such as `expires_at` or `issued_at`; a verification cache; a provider registry or multi-provider resolution; a cookie/session parser; a timeout or retry wrapper around the port; a client-side adapter                                                                                                                                                      |

### 1.10 Findings and hand-off audit

Inherited owners are copied verbatim from the baseline; nothing is reassigned and nothing is marked
resolved in Phase 1. No finding in any prior implementation record or in Appendix C of the progress
report names FIX-PLAT-004 as an owner. The candidates that mention, imply or could legitimately
touch this requirement:

| ID   | Finding (current wording, abbreviated)                                                                                                                          | Current owner                                                       | FIX-PLAT-004 responsibility                                                                                                                                                                                         | Can close | Evidence produced                                                                                     |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- | ----------------------------------------------------------------------------------------------------- |
| A-1  | Catalog lists no dependencies and owner `platform` for prior requirements (Appendix C rows restated as V4, D1, M3, T1, SEC-1)                                       | Requirements governance                                             | not responsible; FIX-PLAT-004 is a new instance (`deps: '-'`, owner `platform` vs `platform/auth`, status PLANNED); recorded, catalog untouched                                                                      | no        | this record                                                                                           |
| A-2  | Workspace Specification 6 names neither `platform -> packages` nor `platform -> platform` (R6, V5, extended by FIX-DATA-001)                                        | Specification governance                                            | not responsible; the new package adds two more such runtime edges; the architecture tests permit them without any change                                                                                           | no        | extension recorded                                                                                    |
| A-3  | Error categories presented as code prefixes while example codes carry none (R1)                                                                                | Specification governance                                            | not responsible; the four codes here use an `AUTH_` prefix as naming with an explicit category; nothing is parsed from the code text                                                                                | no        | definitions and tests                                                                                 |
| A-4  | The error body carries the code but not the category; how category meaning reaches clients is undecided (R9)                                                   | Specification governance; FIX-API-002                               | not responsible; the auth codes are exported from a server-only package and reach clients through the API contract                                                                                                 | no        | README statement                                                                                      |
| A-5  | Deployment Manifest 9 names four further `PUBLIC_*` keys that "their owning requirements declare" (SEC-11), `PUBLIC_AUTH_CLIENT_CONFIG` among them                 | "their owning requirements"                                         | nearest by name, but no vendor, no client flow and no consumer exist; declaring it now would be speculative configuration with no reader; proposed: not declared, wording of the owner unchanged                     | no        | this record; decision D-4                                                                             |
| A-6  | `packages/auth-client/README.md` and `packages/README.md` assign the client package's API to FIX-PLAT-004 (FIX-REPO-003 note)                                   | FIX-REPO-003 documentation                                          | the note is lower-level than the requirement (Constitution 32); proposed: amend the note, leave the package a skeleton, name no new owner by inference                                                               | partial   | README amendment, if D-2 is approved                                                                  |
| A-7  | `.env.example` comment names FIX-PLAT-004 as the source of auth variables (FIX-PLAT-001 note)                                                                   | FIX-PLAT-001 documentation                                          | the note anticipates a vendor that is not selected; proposed: amend the comment to "the first concrete provider adapter"                                                                                             | partial   | template comment amendment, if D-4 is approved; no key added                                          |
| A-8  | Identity provider selection open (Constitution 33; progress report sections 15 and 16, "open vendor selections")                                                | Founders/ADR process (as recorded in the progress report)           | not responsible; preserves replaceability; selection needs a founder decision and an ADR (Constitution 31)                                                                                                         | no        | port and test fake                                                                                    |
| A-9  | Inter-domain wiring / composition root undecided (FIX-REPO-004, FIX-REPO-005)                                                                                  | "An ADR through the owning work"                                    | not responsible; how a handler passes the principal into a domain command is FIX-API-001's and the wiring decision's                                                                                                | no        | none                                                                                                  |
| A-10 | Worker and AI-worker bootstrap unowned                                                                                                                         | Requirements process                                                | not responsible; the actor of a background job (a system principal) is not defined here; the gap is unchanged                                                                                                       | no        | none                                                                                                  |
| A-11 | Build System Reference 20 omits the Constitution from the source-of-truth order                                                                                 | none recorded                                                       | not responsible; noted for governance; no effect on this requirement                                                                                                                                                | no        | this record                                                                                           |
| A-12 | No source defines a timeout or retry bound for a provider verification call (the auth analogue of D11)                                                         | none                                                                | the port imposes none; an adapter owns its timeout; adapter conventions are FIX-PLAT-008                                                                                                                            | no        | README statement                                                                                      |
| A-13 | "Bearer/session mechanism" named without a specification of the session mechanism                                                                              | none                                                                | Bearer only here; the session/cookie mechanism is deferred (D-7)                                                                                                                                                    | no        | README statement                                                                                      |
| A-14 | No source defines the actor of a background job or an unauthenticated webhook for audit/event envelopes                                                        | none                                                                | not defined here; the `Principal` has two kinds (anonymous, authenticated); the requirement that first needs a system actor decides (FIX-SEC-003 or the worker bootstrap owner)                                        | no        | this record                                                                                           |

### 1.11 Scope

**In scope (tied to the acceptance criteria)**

- The package `@fixora/platform-auth` at `platform/auth` (AC-01, AC-02): the `Principal` model, the
  `AuthenticationProvider` port, `parseAuthorizationHeader`, `authenticate`,
  `requireAuthenticated`, four `AUTH` error definitions (AC-01, AC-03).
- A deterministic test provider on the `@fixora/platform-auth/testing` subpath (requirement
  alternative flow; Initial Deployment Specification 73.18) (AC-03).
- Unit, negative and structural tests beside the source; the existing architecture suite applied to
  the new package; one temporary, removed live probe proving the browser fence (AC-02, AC-03).
- Documentation: the package README; `platform/README.md` row and contract bullet;
  `apps/api/README.md` "not here" entry; the root README layout row; this record (AC-05, AC-06).
- Conditional on approval: the `@fixora/auth-client` README note (D-2); the `.env.example` comment
  (D-4).

**Out of scope (not architecturally adjacent inclusions)**

- Database schema or migration: no auth table is called for; the `identity` schema belongs to
  FIX-ID-001.
- Transactional outbox, domain events, audit persistence: nothing here changes authoritative state;
  audit is FIX-SEC-003; the event envelope's `actor` needs the identity mapping.
- HTTP/API wiring, request pipeline, `/api/v1/auth/*`, OpenAPI: FIX-API-001 and FIX-API-002.
- Worker wiring: unowned gap, unchanged.
- Authorisation, roles, permissions, policy: FIX-PLAT-005 and FIX-PLAT-006; "authentication does
  not equal authorization" (Constitution 16).
- Metrics, tracing, error tracking: FIX-OBS-002. Logging: none emitted here (D-8).
- Retries, caching of verification results, timeouts: deliberately unsupported (section 1.13).
- Idempotency: the function is a pure read; no mutation; no key.
- Deployment configuration, CI, Railway, Cloudflare: untouched (FIX-DEP-*).
- Frontend/browser code and `@fixora/auth-client` behaviour: no client requirement exists.
- Production or any other secret: none introduced, none referenced.
- ADR: none; selecting a provider later is the ADR trigger.

**Deferred / hand-off (recorded, not reassigned)**

- Vendor selection and the first concrete `AuthenticationProvider` adapter with its `auth`
  configuration section (`AUTH_PROVIDER_*`), after a founder decision and an ADR (A-8).
- `PUBLIC_AUTH_CLIENT_CONFIG` and the client-side adapter (A-5, A-6).
- Cookie/session transport (A-13); timeout and retry conventions for the port (A-12, FIX-PLAT-008).
- The internal actor (`actor_id`) on the principal and in the log context, through the identity
  mapping (FIX-ID-001); the audit/event `actor` (FIX-SEC-003, FIX-EVT-001); a system principal
  for jobs (A-14).

### 1.12 Design: files

| Path                                             | Action | Purpose                                                                                                                                                                                                                  | Visibility                       | Required by                       |
| ------------------------------------------------ | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------- | --------------------------------- |
| `platform/auth/package.json`                     | create | `@fixora/platform-auth`, private ES module, `exports` `.` and `./testing` to `dist/`, scripts `build`, `typecheck`, `lint`, `test`; runtime deps `@fixora/platform-errors`, `@fixora/shared-types`; tooling in `devDependencies` | package contract                 | AC-01, AC-04, AC-05               |
| `platform/auth/tsconfig.json`                    | create | `{ "extends": "@fixora/tsconfig/node.json" }` (D-1)                                                                                                                                                                      | package contract                 | AC-02 (browser fence)             |
| `platform/auth/tsconfig.build.json`              | create | extends `./tsconfig.json`, excludes tests                                                                                                                                                                                | package contract                 | AC-04                             |
| `platform/auth/eslint.config.js`                 | create | spreads the `node` preset of `@fixora/eslint-config`                                                                                                                                                                     | package contract                 | AC-04                             |
| `platform/auth/vitest.config.ts`                 | create | `defineFixoraTestConfig()`                                                                                                                                                                                               | package contract                 | AC-03, AC-04                      |
| `platform/auth/README.md`                        | create | purpose, authority, API, errors, boundaries, non-claims                                                                                                                                                                  | documentation                    | AC-05                             |
| `platform/auth/src/principal.ts`                 | create | `AuthIdentity`, `AnonymousPrincipal`, `AuthenticatedPrincipal`, `Principal`, `ANONYMOUS`, `authenticatedPrincipal`, `isPrincipal`, `isAuthenticatedPrincipal`, identity bounds                                             | public through `index.ts`        | AC-01                             |
| `platform/auth/src/credential.ts`                | create | `AuthCredential`, `ParsedAuthorization`, `MAX_AUTHORIZATION_HEADER_LENGTH`, `parseAuthorizationHeader`                                                                                                                   | public through `index.ts`        | AC-01, AC-03                      |
| `platform/auth/src/provider.ts`                  | create | `AuthenticationProvider` port, `VerificationResult`, `isVerificationResult`                                                                                                                                              | public through `index.ts`        | AC-01                             |
| `platform/auth/src/errors.ts`                    | create | `AUTH_REQUIRED`, `AUTH_CREDENTIAL_INVALID`, `AUTH_CREDENTIAL_EXPIRED`, `AUTH_PROVIDER_UNAVAILABLE`, `AUTH_ERRORS`                                                                                                        | public through `index.ts`        | AC-03                             |
| `platform/auth/src/authenticate.ts`              | create | `authenticate`, `requireAuthenticated`                                                                                                                                                                                   | public through `index.ts`        | AC-01, AC-03                      |
| `platform/auth/src/index.ts`                     | create | the server entry point; re-exports the above and nothing from `testing.ts`                                                                                                                                               | public                           | AC-01                             |
| `platform/auth/src/testing.ts`                   | create | `createFakeAuthenticationProvider`, `FakeAuthenticationProvider`, `FakeIdentityRecord`; the `./testing` entry point                                                                                                     | public, test-only by contract    | AC-03; alternative flow           |
| `platform/auth/src/*.test.ts` (six files)        | create | section 1.16                                                                                                                                                                                                             | private                          | AC-01 to AC-04                    |
| `platform/README.md`                             | modify | `auth/` row becomes implemented by FIX-PLAT-004 (FIX-PLAT-005 adds authorisation); one contract bullet "Authentication through `@fixora/platform-auth`"                                                                 | documentation                    | AC-05                             |
| `apps/api/README.md`                             | modify | "not here" entry: the abstraction exists; the bootstrap composes a provider and the handler calls `authenticate`, with FIX-API-001                                                                                       | documentation                    | AC-05                             |
| `README.md` (root)                               | modify | layout row for `platform/` adds FIX-PLAT-004 (authentication abstraction)                                                                                                                                                | documentation                    | AC-05                             |
| `packages/auth-client/README.md`, `packages/README.md` | modify | only if D-2 is approved: the status note of the skeleton                                                                                                                                                                 | documentation                    | AC-05 (discrepancy 5)             |
| `.env.example`                                   | modify | only if D-4 is approved: the one comment naming FIX-PLAT-004 as the source of auth variables; no key added                                                                                                               | template comment                 | AC-05 (discrepancy 6)             |
| `pnpm-lock.yaml`                                 | modify | the new workspace importer only; no catalog entry, no external dependency                                                                                                                                                | lockfile                         | consequence of a new package      |
| `docs/requirements/wave-0/FIX-PLAT-004.md`       | modify | Phase 2: status IN_PROGRESS; Phase 4 after approval: DONE and the boxes (D-9)                                                                                                                                             | lifecycle                        | lifecycle                         |
| `docs/implementation/FIX-PLAT-004-plan.md`       | modify | this record: approved decisions, then the completion record                                                                                                                                                              | documentation                    | AC-06                             |

### 1.13 Design: public API

**`Principal` (the normalised auth context)**

- `AuthIdentity { provider: string; subject: string }`: the verified external identity as
  integration metadata (Constitution 14.3). `provider` is the label the adapter declares (for the
  test provider, `fake`); `subject` is the provider's stable identifier for the authenticated
  party. Both non-blank, within an implementation safety bound (64 and 256 characters), frozen.
  Business code must not branch on `provider`; the field exists for the Customer & Identity
  mapping (`AuthIdentityReference`) and for diagnostics.
- `AnonymousPrincipal { kind: 'anonymous' }` and the frozen constant `ANONYMOUS`: no credential
  was presented. It is an explicit value, never `undefined`, so a handler cannot forget the case.
- `AuthenticatedPrincipal { kind: 'authenticated'; identity: AuthIdentity }`.
- `Principal = AnonymousPrincipal | AuthenticatedPrincipal`; `isPrincipal(value)`,
  `isAuthenticatedPrincipal(principal)`; `authenticatedPrincipal(identity)` constructs and
  validates (a `TypeError` on a blank or over-long field, a programming error).
- Deliberately absent: internal `actor_id`, roles, permissions, session expiry, claims, the token.

**`parseAuthorizationHeader(value: string | undefined): ParsedAuthorization`**

- Input: the raw `Authorization` header value, or `undefined` when absent.
- Output: `{ kind: 'absent' }` for `undefined`, empty or whitespace-only input;
  `{ kind: 'credential', credential: { scheme: 'bearer', token } }` for `Bearer <token68>` (scheme
  compared case-insensitively per RFC 7235, one or more spaces, `token68` characters only);
  `{ kind: 'malformed' }` for anything else, including another scheme, a missing or illegal token
  and a value longer than `MAX_AUTHORIZATION_HEADER_LENGTH` (8192 characters, an implementation
  safety bound, not policy).
- Never throws. Pure. Supports only the `Bearer` scheme (D-7).

**`AuthenticationProvider` (the port)**

- `{ readonly name: string; verify(credential: AuthCredential): Promise<VerificationResult> }`.
- `VerificationResult = { ok: true; subject: string } | { ok: false; reason: 'invalid' | 'expired' }`;
  `isVerificationResult(value)` guards a JavaScript or misbehaving adapter.
- An adapter signals unavailability (network, timeout, misconfiguration) by throwing; it must never
  return `ok: true` on an unverified credential, and must do its own expiry check.
- Lifecycle: created once by the process bootstrap (FIX-API-001), injected into `authenticate`.
  No registry, no default instance, no discovery.
- Deliberately unsupported: multiple providers per process, refresh, revocation lists, caching,
  timeouts or retries inside the port (adapters own them; FIX-PLAT-008 conventions, A-12).

**`authenticate(input: { authorization?: string }, deps: { provider: AuthenticationProvider }): Promise<Principal>`**

- `absent` -> `ANONYMOUS` (whether a route may be used anonymously is the handler's or
  FIX-PLAT-005's decision; `requireAuthenticated` exists for the common case).
- `malformed` -> throws `AppError(AUTH_CREDENTIAL_INVALID)`; the provider is not called.
- `credential` -> `provider.verify(credential)`: a thrown value -> `AppError(AUTH_PROVIDER_UNAVAILABLE, { cause })`;
  a result that is not a `VerificationResult`, or an `ok: true` result whose `subject` fails the
  identity bounds -> `AppError(AUTH_PROVIDER_UNAVAILABLE)` with a `TypeError` describing the shape
  as `cause` (fail closed on an adapter fault; never the result or the token itself);
  `{ ok: false, reason: 'expired' }` -> `AppError(AUTH_CREDENTIAL_EXPIRED)`;
  `{ ok: false, reason: 'invalid' }` -> `AppError(AUTH_CREDENTIAL_INVALID)`;
  `{ ok: true, subject }` -> `authenticatedPrincipal({ provider: provider.name, subject })`.
- A present credential never degrades to `ANONYMOUS` (Constitution 23). The token is never placed
  on the principal, on `details`, on `cause` or in any message.
- Concurrency: stateless; one call per request; concurrent calls share nothing.
- Deliberately unsupported: anonymous fallback on provider failure; multiple credentials; cookies.

**`requireAuthenticated(principal: Principal): AuthenticatedPrincipal`**

- Returns the narrowed principal, or throws `AppError(AUTH_REQUIRED)` for `ANONYMOUS`. A
  non-principal value is a programming error (`TypeError`).

**`createFakeAuthenticationProvider(options)` (`@fixora/platform-auth/testing`)**

- `options: { name?: string (default 'fake'); tokens: Record<string, { subject: string; expired?: boolean }> }`.
- `verify` resolves `{ ok: true, subject }` for a configured token, `{ ok: false, reason: 'expired' }`
  for a configured token marked expired, and `{ ok: false, reason: 'invalid' }` for every other
  token. It never accepts an unknown token, so a misuse outside tests is not fail-open.
- `setUnavailable(error: unknown | undefined)` makes the next calls throw `error`; `undefined`
  restores normal behaviour. Deterministic; no clock, no randomness.
- Test-only by contract: a separate subpath, not re-exported from `.`, documented as never to be
  composed into a deployable; the bootstrap that composes providers is FIX-API-001's.

### 1.14 Design: errors

All four are declared with `defineError` (`owner: 'FIX-PLAT-004'`), carry no per-occurrence
`details`, and are exported individually and as `AUTH_ERRORS` for catalog composition.

| Code                        | Category   | Status | Retryable | Public message                                        | Internal metadata                                                                                  |
| --------------------------- | ---------- | ------ | --------- | ----------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `AUTH_REQUIRED`             | `AUTH`     | 401    | no        | "Authentication is required."                         | none                                                                                               |
| `AUTH_CREDENTIAL_INVALID`   | `AUTH`     | 401    | no        | "The credential is not valid."                        | none; covers a malformed header and a provider rejection alike; no `cause` (nothing safe to keep) |
| `AUTH_CREDENTIAL_EXPIRED`   | `AUTH`     | 401    | no        | "The credential has expired."                         | none; distinct so a client can re-authenticate explicitly (Client Standard 5)                      |
| `AUTH_PROVIDER_UNAVAILABLE` | `PROVIDER` | 503    | yes       | "The identity provider is temporarily unavailable."   | `cause`: the adapter's thrown value or a shape `TypeError`; never serialised (FIX-PLAT-002 S-10)   |

No 403 is defined: "authenticated but unauthorized" is FIX-PLAT-005's. No rate-limit code (R2).

### 1.15 Design: logging and metrics

No new log event and no metric. The package does not take a `Logger`: the only facts worth
recording are the outcome (anonymous, authenticated, which error code) and the provider failure,
and both reach the request log line of FIX-API-001 through the returned principal and the thrown
`AppError` (`describeError` records the code, category, status and retryability and never the
`cause`). Keeping the credential path free of logging removes the one place a token could be
written by accident; the redaction of `authorization`, `token` and `Bearer <value>` in
`@fixora/platform-observability` remains defence in depth. The provider subject is treated as
personal data: it does not enter the log context here, and `actor_id` enters when the internal
mapping exists (FIX-ID-001). Metrics for authentication failures and provider latency belong to
FIX-OBS-002.

### 1.16 Test matrix

| Evidence                                   | Proves                                                                                                                                                                                                                                                                                                                                                                       | Infra | Normal suite | Probe                      |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ------------ | -------------------------- |
| `principal.test.ts`                        | guards; constructor validation (blank, over-long, non-string -> `TypeError`); results frozen; `ANONYMOUS` is the single anonymous value                                                                                                                                                                                                                                       | none  | yes          | no                         |
| `credential.test.ts`                       | absent (undefined, empty, whitespace); `Bearer`/`bearer`/`BEARER` accepted; extra spaces; `token68` grammar; another scheme, missing token, illegal characters, over-length -> malformed; never throws; output frozen                                                                                                                                                      | none  | yes          | no                         |
| `errors.test.ts`                           | four valid definitions with the declared category/status/retryability/owner; `createErrorCatalog([INTERNAL_UNEXPECTED, ...AUTH_ERRORS])` has no duplicate; none carries `details` by default                                                                                                                                                                                | none  | yes          | no                         |
| `authenticate.test.ts`                     | AC-01 mapping (`provider.name` and `subject` become the principal); anonymous on absent; `AUTH_CREDENTIAL_INVALID` on malformed without calling the provider, and on rejection; `AUTH_CREDENTIAL_EXPIRED`; `AUTH_PROVIDER_UNAVAILABLE` with `cause` on throw, on a malformed result and on a blank subject; **the token string appears nowhere** in the error's `message`, `toJSON()`, `details`, `String(cause)` or the principal; `requireAuthenticated` | none  | yes          | no                         |
| `testing.test.ts`                          | deterministic verdicts; unknown token rejected; expired flag; `setUnavailable` throws then restores                                                                                                                                                                                                                                                                           | none  | yes          | no                         |
| `index.test.ts`                            | exact export lists of `.` and `./testing` (structural, after `public.test.ts` of FIX-PLAT-001); the fake is not exported from `.`; every runtime dependency in `package.json` is a `@fixora/*` workspace package (no vendor SDK, AC-01)                                                                                                                                      | none  | yes          | no                         |
| `pnpm test:architecture`                   | the new package passes every rule; `ARCH_FOUNDATION_DOMAIN_IMPORT`, `ARCH_RELATIVE_IMPORT_ESCAPES_PACKAGE`, `ARCH_WORKSPACE_INVALID`                                                                                                                                                                                                                                       | none  | yes          | no                         |
| Live probe (D-10)                          | AC-03: a temporary `import '@fixora/platform-auth'` in a `'use client'` module of one real web client makes `ARCH_BROWSER_SERVER_IMPORT` fail with the package named; the import is removed and `git status`/`git diff` of that client prove removal (FIX-SEC-001 S-13 precedent)                                                                                              | none  | no           | yes, removed before commit |
| Integration (real infrastructure)          | **not applicable**: no database, network or vendor boundary exists in this requirement; the port is exercised through the deterministic fake; stated explicitly, no passing result claimed                                                                                                                                                                                  | n/a   | n/a          | n/a                        |
| Contract (OpenAPI/event/config)            | **not applicable**: no endpoint, event or configuration key; `pnpm test:contract`, `contracts:validate` and `events:validate` do not exist yet and are reported as such                                                                                                                                                                                                      | n/a   | n/a          | n/a                        |
| E2E                                        | **not applicable**: no deployable or cross-process foundation is created                                                                                                                                                                                                                                                                                                     | n/a   | n/a          | n/a                        |

AC and DoD mapping: AC-01 -> `authenticate.test.ts`, `index.test.ts`, README; AC-02 ->
`pnpm test:architecture`, the architecture gate table (section 1.22), the live probe; AC-03 ->
the negative tests in `authenticate.test.ts`, `testing.test.ts` and `credential.test.ts`, the live
probe; AC-04 -> section 1.20 commands; AC-05 -> the documentation rows of section 1.12, no key, no
secret, `pnpm secrets:scan` green; AC-06 -> section 2 of this record. DoD "checks pass" ->
section 1.20; "contracts/manifests/environment examples current" -> none affected except the
comment of D-4; "security, observability and failure behaviour explicit" -> sections 1.14, 1.15,
1.17 and the README; "no hidden decision" -> section 1.21.

### 1.17 Security, privacy and failure analysis

| Risk                                     | Applies | Control                                                                                                                                                                                                                     | Evidence                                                              |
| ---------------------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Token leakage through errors or logs     | yes     | no `details` on auth errors; the token is never placed on `cause`, the principal or a message; no logging in the package; observability redaction as defence in depth                                                        | no-token-leak tests; `describeError` never serialises `cause`         |
| Fake provider reaching production        | yes     | separate `./testing` subpath, never re-exported from `.`; refuses every unknown token, so it is not fail-open even if misused; the bootstrap that composes providers is FIX-API-001's and reviewed there                       | `index.test.ts`; `testing.test.ts`                                    |
| Fail-open on a missing credential        | yes     | absence yields the explicit `ANONYMOUS` value, never an authenticated principal; `requireAuthenticated` denies it with `AUTH_REQUIRED`                                                                                        | `authenticate.test.ts`                                                |
| Fail-open on provider failure            | yes     | a thrown value, a malformed verdict or a blank subject becomes `AUTH_PROVIDER_UNAVAILABLE` (503, retryable); never anonymous, never authenticated (Constitution 23, "never convert ambiguity to success")                       | `authenticate.test.ts`                                                |
| Degrading an invalid credential          | yes     | a present credential is verified or rejected; it never becomes anonymous                                                                                                                                                    | `authenticate.test.ts`                                                |
| Browser leakage of server code           | yes     | package extends the Node.js preset -> `ARCH_BROWSER_SERVER_IMPORT` fences it; no secret exists in the package                                                                                                               | architecture suite; live probe                                        |
| Secret in source or template             | yes     | no configuration variable, no vendor credential; test tokens are self-naming fixtures (`token-for-user-1`), not credential-shaped; `pnpm secrets:scan` runs with lint                                                      | `pnpm lint`                                                           |
| Cross-domain access                      | yes     | the package imports no domain; the identity mapping stays in `domains/customer-identity`                                                                                                                                    | `ARCH_FOUNDATION_DOMAIN_IMPORT`                                       |
| Malformed input                          | yes     | the parser never throws, bounds the header length and accepts only `token68`; the provider's result is guarded at runtime                                                                                                   | `credential.test.ts`; `authenticate.test.ts`                          |
| Information disclosure through codes     | minor   | `AUTH_CREDENTIAL_EXPIRED` is distinguishable from `AUTH_CREDENTIAL_INVALID`; expiry of a presented token is not a secret and the distinction is needed for explicit re-authentication; nothing else is disclosed             | README non-claims                                                     |
| Concurrency / duplicate processing       | no      | stateless, read-only; no shared state; no idempotency key needed                                                                                                                                                            | design                                                                |
| Stale state                              | yes     | no verification cache; every request verifies through the port, so a revoked credential is refused as soon as the provider refuses it                                                                                       | design; README                                                        |
| Retry hazards                            | yes     | only `AUTH_PROVIDER_UNAVAILABLE` is retryable; no retry is performed inside the package                                                                                                                                      | `errors.test.ts`                                                      |
| Unsafe defaults                          | yes     | no default provider; `authenticate` requires one; no permissive scheme; no environment read                                                                                                                                 | `authenticate.test.ts`                                                |
| Subject spoofing                         | yes     | the principal is constructed only from a verdict the injected provider produced; nothing in the package reads an identity from the request itself                                                                           | design; `authenticate.test.ts`                                        |
| Timing side channels                     | no      | the package compares no secret; the fake uses a map lookup and is test-only                                                                                                                                                 | README non-claims                                                     |
| Transaction ambiguity, partial failure   | no      | no persistence                                                                                                                                                                                                              | design                                                                |

### 1.18 Change impact

| Area                        | Changes | Why                                                                                                                       |
| --------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------- |
| Package dependencies        | yes     | new workspace package with two `workspace:*` runtime dependencies and the standard tooling `devDependencies`; no external |
| `pnpm-lock.yaml`            | yes     | the new importer entry only; no catalog change                                                                            |
| Workspace config            | no      | `platform/*` is already a workspace glob; no catalog entry                                                                |
| Turbo config                | no      | no new task, no environment variable                                                                                      |
| Environment templates       | comment only, if D-4 is approved | one comment in `.env.example`; no key                                                                                      |
| Runtime config              | no      | no section, no variable                                                                                                   |
| Database migrations         | no      |                                                                                                                           |
| PostgreSQL schemas          | no      |                                                                                                                           |
| CI                          | no      |                                                                                                                           |
| Railway                     | no      |                                                                                                                           |
| Cloudflare                  | no      |                                                                                                                           |
| Deployment manifests        | no      |                                                                                                                           |
| Frontend apps               | no      | a temporary probe import is removed before any commit                                                                     |
| Backend bootstrap           | no      | FIX-API-001                                                                                                               |
| API contracts               | no      | no endpoint; the codes enter OpenAPI with FIX-API-002                                                                     |
| Event contracts             | no      |                                                                                                                           |
| Progress reporting          | no      | untouched on the branch; reconciled after merge (Operating Manual 24)                                                     |
| Documentation               | yes     | section 1.12 rows                                                                                                         |

### 1.19 Expected changed and untouched paths

Changed in Phase 2 (if approved): `platform/auth/**` (new); `platform/README.md`;
`apps/api/README.md`; `README.md`; `pnpm-lock.yaml`; `docs/requirements/wave-0/FIX-PLAT-004.md`
(status, later boxes); this record; and, subject to D-2 and D-4, `packages/auth-client/README.md`,
`packages/README.md`, `.env.example`.

Untouched: every other package's source and tests (including `platform/errors/src/definition.test.ts`);
`package.json` (root); `pnpm-workspace.yaml`; `turbo.json`; `apps/*/.env.example`; `apps/*/src`;
`tests/architecture/**`; `scripts/**`; `domains/**`; `contracts/**`; `docs/06-build/**` (catalog,
manifests); `docs/execution/**`; `docs/progress/**`; `docs/adr/**`; any Railway, Cloudflare,
migration or CI file.

### 1.20 Validation commands planned for implementation

```text
pnpm install                       # lockfile importer for the new package
pnpm lint                          # workspace validation, secrets:scan, root eslint, turbo lint
pnpm format:check
pnpm typecheck
pnpm test                          # scripts tests, then every package's unit tests
pnpm test:architecture             # before and after the live probe; the probe must fail, the final run must pass
pnpm build
pnpm bundles:check                 # post-build, defence in depth; expected unchanged (no browser code changes)
pnpm db:validate                   # unaffected; run to prove no regression
pnpm test:integration              # requires DATABASE_URL; not applicable to this requirement, reported as not run if unavailable
pnpm test:contract                 # task exists in turbo.json but no package defines it; reported as such
pnpm contracts:validate            # does not exist yet (FIX-API-002); reported as such
pnpm events:validate               # does not exist yet (FIX-EVT-001); reported as such
node scripts/progress-metrics.mjs
node scripts/progress-metrics.mjs --check   # expected on the branch after IN_PROGRESS: the two inherited
                                            # PROGRESS_REPORT_STALE findings plus PROGRESS_STATUS_MISMATCH and
                                            # PROGRESS_NEXT_MISMATCH (FIX-SEC-001 S-12 precedent); nothing else
git diff --check
```

### 1.21 Open decisions requiring human approval

| #    | Decision                                                                                                                                                                                                                                                                                                                                       | Recommendation                                                                                                                                                                                              |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D-1  | Package `@fixora/platform-auth` at `platform/auth`, extending `@fixora/tsconfig/node.json` so the architecture suite treats it as server-only by evidence; alternative: `library.json` (browser-importable, nothing fences it)                                                                                                                 | node preset: authentication verification is a server responsibility and the fake must never ship to a browser; the alternative needs a new rule or accepts the exposure                                       |
| D-2  | `@fixora/auth-client` stays a skeleton; its README and the `packages/README.md` row are amended to say FIX-PLAT-004 delivered the server-side abstraction and the client API arrives with the first client requirement that authenticates a user, owner to be named by requirements governance; alternative: add browser-safe types to the client package now | amend; no vendor, no client flow and no consumer exist (discrepancy 5, A-6)                                                                                                                                |
| D-3  | Four codes with an `AUTH_` naming prefix and explicit categories: `AUTH_REQUIRED` 401, `AUTH_CREDENTIAL_INVALID` 401, `AUTH_CREDENTIAL_EXPIRED` 401 (all `AUTH`, non-retryable), `AUTH_PROVIDER_UNAVAILABLE` 503 `PROVIDER` retryable; no `details`; malformed and rejected share one code                                                      | approve as proposed; R1 stays open                                                                                                                                                                          |
| D-4  | No configuration section and no environment variable; amend the `.env.example` comment that names FIX-PLAT-004 as the source of auth variables; `PUBLIC_AUTH_CLIENT_CONFIG` not declared (SEC-11 wording unchanged); alternative: leave the comment as it is                                                                                      | amend the comment for accuracy; declare nothing                                                                                                                                                             |
| D-5  | Deterministic fake provider on the `./testing` subpath with the semantics of section 1.13; alternative: no fake exported (consumers write their own)                                                                                                                                                                                             | export it: the requirement's alternative flow asks for a test fake and three downstream requirements need one                                                                                               |
| D-6  | `Principal` shape: two kinds; `identity: { provider, subject }` as integration metadata; no `actor_id`, session metadata, roles or system principal; identity mapping handed to FIX-ID-001 by specification ownership                                                                                                                             | approve as proposed                                                                                                                                                                                         |
| D-7  | `Authorization: Bearer` only; cookie/session transport deferred to the provider selection or the first client flow                                                                                                                                                                                                                              | approve; the specifications fix no mechanism                                                                                                                                                                |
| D-8  | No logging inside the package; no new log event or metric                                                                                                                                                                                                                                                                                      | approve; the request log line and metrics have owners                                                                                                                                                       |
| D-9  | Lifecycle: READY through Phase 1; IN_PROGRESS at the start of Phase 2; boxes unticked until Phase 4 approval; DONE and boxes in the ID-first implementation commit `FIX-PLAT-004 implement authentication provider abstraction and auth context`; progress report untouched on the branch                                                            | approve (FIX-PLAT-003 S-13, FIX-SEC-001 S-12 precedent)                                                                                                                                                     |
| D-10 | One temporary live probe in one real web client to prove `ARCH_BROWSER_SERVER_IMPORT` fires for the new package; removal proven with git before any commit                                                                                                                                                                                       | approve (FIX-SEC-001 S-13 precedent)                                                                                                                                                                        |
| D-11 | Findings A-1 to A-14 recorded with inherited owners verbatim; none reassigned; none resolved                                                                                                                                                                                                                                                    | approve                                                                                                                                                                                                     |
| D-12 | No ADR: no vendor, technology, deployable, domain ownership or auth architecture is selected or changed; the abstraction implements what the Constitution (14, 20.1, 33), the Initial Deployment Specification (27, 69, 72, 73) and the identity specification already require; the later provider selection is the ADR trigger                | approve                                                                                                                                                                                                     |

### 1.22 Architecture gate (Operating Manual section 3; Build System Reference section 17)

| Gate item               | Answer                                                                                                                                                                                                                              |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Files/packages          | one new package under `platform/auth` (five modules, one test-only subpath, six test files, README); four READMEs and one template comment; lockfile importer; this record                                                           |
| Owner/boundary          | `platform/auth`; no domain, aggregate or business entity; the identity mapping stays with Customer & Identity                                                                                                                      |
| Aggregate / entity      | none                                                                                                                                                                                                                                |
| State transition        | none                                                                                                                                                                                                                                |
| API operation           | none; `authenticate` is called by the FIX-API-001 handler                                                                                                                                                                           |
| Data/migrations         | none                                                                                                                                                                                                                                |
| Events/jobs             | none                                                                                                                                                                                                                                |
| Auth/authz/policy       | authentication only; deny by default through `requireAuthenticated`; authorisation is FIX-PLAT-005; no threshold                                                                                                                      |
| Idempotency/concurrency | pure, stateless, read-only; frozen results                                                                                                                                                                                          |
| Audit/observability     | four stable codes; no log line; the provider failure keeps its `cause` for the server log through `describeError`'s public facts                                                                                                      |
| Failure behaviour       | fail closed: invalid and expired credentials are 401; an outage, a malformed verdict or a blank subject is 503 retryable; absence is an explicit anonymous value a handler must accept deliberately                                     |
| Client changes          | none                                                                                                                                                                                                                                |
| Tests                   | section 1.16                                                                                                                                                                                                                        |
| Environment/deployment  | none; no variable, no `turbo.json` change, no start script, no Railway or Cloudflare configuration                                                                                                                                 |
| ADR/open decisions      | no ADR; decisions D-1 to D-12                                                                                                                                                                                                       |
| Constitution check      | 3 and 30 (no domain import), 14 (no SDK, provider id as metadata), 16 (authn is not authz), 20.1/20.2/20.5/20.7 (server-side, no bundle exposure, no sensitive logging), 23 (fail closed), 31/33 (no vendor selected, replaceable) |

### 1.23 Phase 1 validation (2026-10-02)

Only this record was created. `git status --short` shows it as the single untracked file;
`git diff --name-only` and `git diff --check` are empty; `node scripts/progress-metrics.mjs`
reports the same counts as the baseline with next FIX-PLAT-004; `--check` reports exactly the two
inherited `PROGRESS_REPORT_STALE` findings. Nothing is staged, committed or pushed; no pull request.

### 1.24 Approved amendments (review of 2026-10-02)

The Phase 1 review approved the plan with these binding amendments. Where they differ from
sections 1.11 to 1.21, they govern.

| #    | Amendment                                                                                                                                                                                                                                                                                                       |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AM-1 | New server-only package `@fixora/platform-auth` at `platform/auth`: provider-, framework-, HTTP-, vendor-, database-, event- and configuration-neutral, dependency-injected; runtime dependencies limited to existing workspace packages the design needs; no external runtime dependency                      |
| AM-2 | `@fixora/auth-client` stays a skeleton; no browser authentication behaviour. Its documentation changes only where a statement becomes factually incorrect because of FIX-PLAT-004                                                                                                                              |
| AM-3 | Principal: an explicit anonymous/authenticated union; provider and subject are authentication integration metadata, never Fixora's business/user identity; the mapping to an internal actor belongs to future identity-domain work and is documented as such; no roles, permissions or policy                    |
| AM-4 | Provider port: a narrow verification port with a closed typed verdict distinguishing authenticated, invalid and expired; unavailability is not a verdict and uses the controlled provider-unavailable path; unknown, malformed or impossible results fail closed; no vendor object escapes; no adapter              |
| AM-5 | Transport: `Bearer` header parsing only, as a requirement-level boundary, not a permanent product decision; cookie/session deferred; the parser never throws, distinguishes absent, supported and malformed/unsupported material, and never folds the last into anonymous; the credential is never returned, logged or embedded |
| AM-6 | `authenticate` does only parse, verify and map; no HTTP response, framework type, middleware, request object, cookie, session, vendor object, lookup or identity persistence                                                                                                                                   |
| AM-7 | `requireAuthenticated` converts the anonymous state to the authentication-required error and performs no authorisation                                                                                                                                                                                          |
| AM-8 | Four errors (required, invalid, expired: authentication category, 401, non-retryable; provider unavailable: provider category, 503, retryable), named per the existing taxonomy conventions after verification; no credential, token, provider payload, raw exception, secret or sensitive detail                 |
| AM-9 | No authentication configuration of any kind; **environment-template comments are not modified** (supersedes D-4's comment amendment); FIX-PLAT-001 remains a convention dependency                                                                                                                              |
| AM-10 | Deterministic fake on `/testing`: explicit fixtures, unknown credentials fail closed, no network, environment or database, no realistic credential material, never on the root export surface                                                                                                                 |
| AM-11 | No logging or metrics in the package, deliberately                                                                                                                                                                                                                                                              |
| AM-12 | Lifecycle: READY to IN_PROGRESS at the start of Phase 2; no box ticked; progress report untouched; the two inherited stale findings and the status/next mismatches caused by IN_PROGRESS are expected                                                                                                            |
| AM-13 | Browser boundary: first decide whether the existing FIX-SEC-001 suite is sufficient; a temporary live probe only if needed, recorded, removed completely, re-checked clean                                                                                                                                       |
| AM-14 | Change control: an unexpected file that must change is stopped and explained before it is changed                                                                                                                                                                                                                |

## 2. Phase 2 Implementation Record (2026-10-02)

Implemented on `req/FIX-PLAT-004` from `main` `337630a`. Verification ran on macOS with pnpm
12.6.0; `pnpm run` scripts executed with the pinned Node v24.21.0.

### 2.1 Files created

| Path                                                                                                                      | Purpose                                                                                                                                                                                                                            |
| ------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `platform/auth/package.json`, `tsconfig.json`, `tsconfig.build.json`, `eslint.config.js`, `vitest.config.ts`, `README.md` | package `@fixora/platform-auth`: Node.js preset, `node` lint preset, entries `.` and `./testing`, scripts `build`, `typecheck`, `lint`, `test`; runtime dependencies `@fixora/platform-errors` and `@fixora/shared-types` only          |
| `src/principal.ts`                                                                                                        | `AuthIdentity`, `AnonymousPrincipal`, `AuthenticatedPrincipal`, `Principal`, `ANONYMOUS`, `authenticatedPrincipal`, `isPrincipal`, `isAuthenticatedPrincipal`, `isAuthIdentity`, the two identity bounds; internal `isProviderName`, `isSubject` |
| `src/credential.ts`                                                                                                       | `BearerCredential` (redacting), `AuthCredential`, `ParsedAuthorization`, `MAX_AUTHORIZATION_HEADER_LENGTH`, `parseAuthorizationHeader`                                                                                              |
| `src/provider.ts`                                                                                                         | `AuthenticationVerdict`, `AuthenticationProvider`, `isAuthenticationVerdict`; internal `readVerdict`                                                                                                                                |
| `src/errors.ts`                                                                                                           | `AUTH_REQUIRED`, `AUTH_CREDENTIAL_INVALID`, `AUTH_CREDENTIAL_EXPIRED`, `AUTH_PROVIDER_UNAVAILABLE`, `AUTH_ERRORS`                                                                                                                  |
| `src/authenticate.ts`                                                                                                     | `authenticate`, `requireAuthenticated`, `AuthenticateInput`, `AuthenticateDependencies`                                                                                                                                             |
| `src/index.ts`                                                                                                            | root entry: eighteen runtime exports and the types; nothing from `testing.ts`                                                                                                                                                       |
| `src/testing.ts`                                                                                                          | `./testing` entry: `createFakeAuthenticationProvider` and its option and provider types                                                                                                                                            |
| `src/*.test.ts` (seven files)                                                                                             | 44 tests (section 2.6)                                                                                                                                                                                                              |

### 2.2 Files modified

| Path                                       | Change                                                                                                                                                                                                                                                                  |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `docs/requirements/wave-0/FIX-PLAT-004.md` | status READY to IN_PROGRESS with a parenthetical; no box ticked; the status line carries no trailing whitespace (FIX-SEC-001 precedent; `git diff --check`)                                                                                                             |
| `pnpm-lock.yaml`                           | one new importer, `platform/auth`: two `link:` runtime entries and the standard tooling at the existing catalog versions; nothing else (+31 lines)                                                                                                                      |
| `platform/README.md`                       | the `auth/` row names the package and what FIX-PLAT-004 delivered, FIX-PLAT-005 kept as owner of authorisation; one contract bullet "Authentication through `@fixora/platform-auth`"                                                                                     |
| `apps/api/README.md`                       | one "not here" entry: the abstraction exists, the bootstrap and handler of FIX-API-001 compose and call it, no adapter exists                                                                                                                                           |
| `README.md`                                | the `platform/` layout row adds "FIX-PLAT-004 (authentication abstraction)"; Prettier realigned the table padding                                                                                                                                                      |
| `packages/auth-client/README.md`           | the status paragraph no longer says FIX-PLAT-004 owns the client API, which became factually incorrect (AM-2); it states the client API has no owning requirement yet and is assigned through requirements governance. No owner is invented                              |
| `packages/README.md`                       | the same correction in the `@fixora/auth-client` row: "not yet assigned; FIX-PLAT-004 delivered the server side only and kept this a skeleton"                                                                                                                           |
| this record                                | header, section 1.24 and section 2                                                                                                                                                                                                                                      |

### 2.3 Design as built

- **Principal.** `{ kind: 'anonymous' }` (the frozen `ANONYMOUS`) or
  `{ kind: 'authenticated', identity: { provider, subject } }`. Provider labels: letters, digits,
  `.`, `_`, `-`, at most 64 characters; subjects: non-blank, no control characters, at most 256.
  Bounds are implementation safety bounds, not policy. Construction copies and freezes and never
  repeats an offending value in its `TypeError`.
- **Credential.** `parseAuthorizationHeader(value: unknown)` returns `absent` (undefined, null,
  empty, blanks), `credential` (`Bearer` + RFC 7235 `token68`, scheme case-insensitive) or
  `malformed` (another scheme, `Bearer` alone, illegal characters, a second token, parameters, a
  non-string such as a repeated header, over 8192 characters); never throws. The token lives in a
  private field of `BearerCredential`, reachable only through `reveal()`; every implicit
  conversion prints `[REDACTED]`.
- **Port.** `AuthenticationProvider { name; verify(credential): Promise<AuthenticationVerdict> }`;
  `AuthenticationVerdict` is `authenticated` with a subject, `invalid` or `expired`. An adapter
  throws on operational failure.
- **Runtime verdict check.** `readVerdict` accepts only a plain object whose own keys are exactly
  `kind`, or `kind` and `subject`, reads each property once inside `try`, and returns a fresh
  frozen verdict; anything else, including a hostile value, is `undefined` and fails closed.
- **`authenticate`.** Validates its arguments (`TypeError` before any credential is read), then:
  absent to `ANONYMOUS` without consulting the provider; malformed to `AUTH_CREDENTIAL_INVALID`
  without consulting the provider; a throw or a non-verdict to `AUTH_PROVIDER_UNAVAILABLE`;
  `invalid` and `expired` to their codes; `authenticated` to a frozen principal with
  `provider.name` and the subject.
- **`requireAuthenticated`.** Returns the authenticated principal, throws `AUTH_REQUIRED` for the
  anonymous one, `TypeError` for a non-principal.
- **Errors.** As section 1.14, verified against the taxonomy before finalising (section 2.4).
- **Fake.** `createFakeAuthenticationProvider({ name?, credentials })`: configured tokens resolve to
  their subject or to `expired`; every other token resolves to `invalid`; `setUnavailable(error)` /
  `setAvailable()`; `verificationCount`; frozen; misconfiguration fails fast without repeating a
  token. Fixtures in tests are self-naming strings such as `fixture-token-alice`.

### 2.4 Error-taxonomy verification (AM-8)

`@fixora/platform-errors` validates a code only by syntax (`^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$`) and
never reads a category from it (FIX-PLAT-003 S-3). The established platform convention is a
capability prefix with an explicit category: `DATABASE_UNAVAILABLE` and the other `DATABASE_*`
codes are category `INTERNAL`. The `AUTH_` prefix therefore follows that convention and introduces
no new one. `AUTH` and `PROVIDER` are members of the closed category set; 401 and 503 are members
of the closed status set. All four definitions passed `defineError` at module load and compose
with `INTERNAL_UNEXPECTED` in `createErrorCatalog` without a duplicate. No discrepancy was found,
so no stop was needed.

### 2.5 Browser boundary evidence (AM-13)

**Decision: the existing FIX-SEC-001 suite is sufficient, and no in-repository probe was used.**
The permanent rule tests of `ARCH_BROWSER_SERVER_IMPORT` already prove that a browser-bound
module importing any package that extends the Node.js preset is rejected, directly and
transitively; `index.test.ts` proves this package extends that preset; the repository suite
discovers the package (38 packages) and passes. The one link not exercised by a permanent test is
the real `@fixora/platform-auth` inside the real rule, which was confirmed out of tree:

- The repository's sources (no `node_modules`, `.git` or build output) were copied to the session
  scratchpad. A scratch script imported the compiled architecture suite of the repository and ran
  `scanWorkspace` and `browserServerImportRule` against the copy.
- Clean copy (control): 0 scan failures, 38 packages, `platform/auth` discovered with `nodeOnly`
  true, both entries classified server-only, 0 violations.
- Copy with a `'use client'` module in `apps/homeowner` importing both entries: exactly two
  violations, `ARCH_BROWSER_SERVER_IMPORT [apps/homeowner/src/app/auth-probe.tsx:2]
  "@fixora/platform-auth"` and the same at line 3 for `"@fixora/platform-auth/testing"`, each
  naming the web client, the root and the reason.
- The copy was deleted. No file was ever written inside the repository; `git status` shows no
  change under `apps/`, and no probe file exists.

### 2.6 Tests

| File                   | Tests | Proves                                                                                                                                                                                                                                         |
| ---------------------- | ----: | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `principal.test.ts`    |     6 | anonymous principal; authenticated principal copied, frozen, nothing extra; closed union type; bounds; `TypeError` never repeating the value; guards                                                                                          |
| `credential.test.ts`   |     7 | absent; Bearer in every casing and spacing; token68 with padding; malformed or unsupported material, including a repeated header and a non-string; the length bound; never throws on hostile input; redaction in every conversion              |
| `provider.test.ts`     |     4 | closed verdict and port types; the three verdicts accepted as fresh frozen copies; everything else refused, including extra keys and inherited keys; hostile values; each property read once                                                   |
| `errors.test.ts`       |     4 | the four definitions exactly; catalog composition; only the outage retryable; no details or cause, public body only                                                                                                                             |
| `authenticate.test.ts` |    13 | anonymous without consulting the provider; authenticated mapping; invalid, expired; malformed without consulting the provider; provider throws; fake unavailable and recovery; impossible results fail closed; concurrency; programming errors; guard success and failure; **no credential in any error surface** (`message`, `JSON`, `details`, `cause`, `util.inspect`) |
| `testing.test.ts`      |     5 | deterministic verdicts; unknown credentials invalid; unavailable and recovery; custom label; misconfiguration fails fast without repeating a token                                                                                              |
| `index.test.ts`        |     5 | exact root export surface; the testing entry exposes only the fake and the root never does; exactly two exports-map entries; runtime dependencies are two workspace packages; the Node.js preset                                              |

No integration, contract or E2E test was written: the package has no infrastructure, contract or
cross-process boundary, and none was invented.

### 2.7 Commands executed and results

| Command                                        | Result                                                                                                                                                                         |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pnpm install`                                 | lockfile gains the `platform/auth` importer only; no download, no new external package                                                                                         |
| `pnpm --filter`-equivalent package test        | 7 files, 44 tests passed                                                                                                                                                       |
| `pnpm lint`                                    | passed: validator 34 rules / 38 packages / 0 findings; `secrets:scan` OK (694 indexed files); root ESLint; 43 turbo tasks                                                      |
| untracked-file secret check (scratch script)   | the governed FIX-SEC-001 patterns over the 28 untracked or modified files the index-based scanner cannot see on an unstaged branch (finding SEC-15): 0 findings                  |
| `pnpm format:check`                            | passed                                                                                                                                                                         |
| `pnpm typecheck`                               | passed, 41 tasks                                                                                                                                                               |
| `pnpm exec turbo run test --force`             | passed, 15 tasks, 688 package tests (644 before plus 44 new)                                                                                                                   |
| `pnpm test`                                    | **failed at its first step**, `pnpm workspace:test`: 254 of 255 tooling tests pass; the one failure is the package snapshot of P-1; the `&&` chain then skips the turbo step, which passes when run on its own (row above) |
| `pnpm test:architecture`                       | passed, 13 of 13 tests, 0 violations                                                                                                                                           |
| `pnpm exec turbo run build --force`            | passed, 36 tasks                                                                                                                                                               |
| `pnpm bundles:check`                           | passed: 5 web clients, 45 files                                                                                                                                                 |
| `pnpm db:validate`                             | passed: 1 migration                                                                                                                                                            |
| `pnpm test:contract`                           | no package defines the task; only dependency builds ran                                                                                                                        |
| `pnpm contracts:validate`, `pnpm events:validate` | do not exist yet (`ERR_PNPM_NO_SCRIPT`); owned by FIX-API-002 and FIX-EVT-001                                                                                               |
| `pnpm test:integration`                        | not run: not applicable (no infrastructure boundary) and no `DATABASE_URL`; no passing result is claimed                                                                       |
| `node scripts/progress-metrics.mjs`            | DONE 12, IN PROGRESS 1 (FIX-PLAT-004), NOT STARTED 195; next derived on the branch as FIX-PLAT-007                                                                             |
| `node scripts/progress-metrics.mjs --check`    | exit 1 with four findings: the two inherited `PROGRESS_REPORT_STALE`, `PROGRESS_STATUS_MISMATCH` (in progress: FIX-PLAT-004) and `PROGRESS_NEXT_MISMATCH` (FIX-PLAT-004 vs FIX-PLAT-007) |
| `git diff --check`                             | clean                                                                                                                                                                          |

The two mismatches are caused solely by the IN_PROGRESS transition (AM-12): with FIX-PLAT-004 in
progress, FIX-PLAT-005 and FIX-SEC-003 wait on it and FIX-PLAT-006 waits on FIX-SEC-003, so the
first not-started position with all dependencies done is FIX-PLAT-007 (dependency FIX-PLAT-001).
The progress report was not modified.

### 2.8 Deviations from the Phase 1 plan

| #   | Deviation                                                                                                                                                                                                                                                                                                                           | Reason                                                                                                                                                                   |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| D-A | The verdict is `{ kind: 'authenticated', subject } \| { kind: 'invalid' } \| { kind: 'expired' }` instead of `{ ok, subject } \| { ok: false, reason }`                                                                                                                                                                             | AM-4 asks for a closed typed verdict; one discriminant is simpler and matches the `Principal` style                                                                      |
| D-B | `AUTH_PROVIDER_UNAVAILABLE` does not keep the adapter's thrown value as `cause`; `cause` is a new `Error` naming the provider label and the thrown class name only                                                                                                                                                                  | AM-8: no raw exception or provider payload on an auth error; a vendor exception may echo the credential                                                                  |
| D-C | The runtime verdict check also refuses extra and inherited keys and reads each property once                                                                                                                                                                                                                                        | AM-4: unknown or malformed results fail closed and no vendor object escapes                                                                                              |
| D-D | `parseAuthorizationHeader` takes `unknown` rather than `string \| undefined`; a non-string (for example a repeated header) is `malformed`, `null` is `absent`                                                                                                                                                                       | framework neutrality: frameworks expose header values differently; AM-5 forbids folding presented material into anonymous                                               |
| D-E | `BearerCredential` is a redacting class with `reveal()` instead of a plain `{ scheme, token }` object                                                                                                                                                                                                                               | AM-5: the credential is never exposed; mirrors `SecretValue` of FIX-PLAT-001                                                                                             |
| D-F | The fake exposes `verificationCount` and `setAvailable()`, and its option is `credentials` rather than `tokens`                                                                                                                                                                                                                    | tests must prove when the provider is not consulted; explicit recovery is deterministic                                                                                  |
| D-G | Root exports add `isAuthIdentity`, `BearerCredential` and the two identity bounds to section 1.13's list                                                                                                                                                                                                                            | adapters need the credential type and the bounds; the guard serves JavaScript callers                                                                                    |
| D-H | No in-repository live probe; an out-of-tree check on a scratch copy instead (section 2.5)                                                                                                                                                                                                                                           | AM-13: the permanent suite was judged sufficient; the scratch check confirms the real package with zero repository artifacts                                             |
| D-I | `.env.example` is not touched                                                                                                                                                                                                                                                                                                       | AM-9 supersedes D-4's comment amendment                                                                                                                                  |
| D-J | The auth-client README and its `packages/README.md` row are corrected                                                                                                                                                                                                                                                               | AM-2 permits correcting statements that became factually incorrect; no owner is invented                                                                                 |

### 2.9 Untouched

Progress report and progress tooling; the catalog; the execution sequence and manifest;
`pnpm-workspace.yaml`; `turbo.json`; root `package.json`; every environment template; deployment
manifests; Railway; Cloudflare; CI; migrations; every domain package; `contracts/`; application
source under `apps/*/src`; the architecture suite; `scripts/`; the auth-client package's source.

### 2.10 Pending items and findings

- **P-1, needs a decision (AM-14).** `scripts/validate-workspace.packages.test.mjs` holds
  `CANONICAL_PACKAGES`, an exact list of every workspace package, asserted against the validator's
  discovery. Adding `platform/auth` makes that one assertion fail, so `pnpm test` cannot pass until
  `'platform/auth'` is inserted in sorted position (before `'platform/config'`). Every earlier
  package-creating requirement updated the list (FIX-PLAT-001, FIX-PLAT-003, FIX-PLAT-002,
  FIX-DATA-001). The file is repository tooling under `scripts/` and was not on the approved change
  list, and the Phase 1 plan omitted it, so it has not been changed. Proposed change: that one line.
- **P-2, documentation now inaccurate, not changed.** The auth-client entry point
  `packages/auth-client/src/index.ts` says "Its public API is defined by FIX-PLAT-004. Nothing is
  exported until that requirement lands." This is a source-file comment outside the approved list
  and is not needed for any check. Proposed change: reword it like the README (comment only).
- **P-3, documentation now inaccurate, not changed.** The five client application READMEs list
  "Authentication, session handling and authorization UI (FIX-PLAT-004, FIX-PLAT-005, client
  requirements)" under what is not there. FIX-PLAT-004 delivered no client behaviour. Application
  READMEs are outside the approved list; recorded only.
- **P-4, inherited, not changed (AM-9).** The `.env.example` comment still lists "auth
  FIX-PLAT-004" among later variable owners; no auth variable exists. Finding A-7 stays open with
  its owner unchanged.
- Findings A-1 to A-14 of section 1.10 stand as recorded; none was reassigned or resolved. A-12
  (no timeout bound for verification) and A-13 (session transport) are now documented in the
  package README as adapter and future-requirement concerns.
- **New: T-AUTH-1.** The index-based secret scanner does not see the 21 new untracked files on an
  unstaged branch (the SEC-15 limitation); the scratch check of section 2.7 supplied that evidence.
  They will be scanned by `pnpm lint` once staged.

### 2.11 Security, privacy and observability

No secret, credential, token or environment value exists in the change set; test fixtures are
self-naming strings (`fixture-token-alice`) that match no governed pattern. The credential is held
only inside the redacting `BearerCredential`; the tests prove it appears on no error message,
serialised body, `details`, `cause` or `util.inspect` output, and on no principal. Errors carry no
`details`. The package performs no I/O, logs nothing, emits no metric, reads no environment and
keeps no state between calls. Fail-closed paths: presented-but-unusable material is
`AUTH_CREDENTIAL_INVALID`, never anonymous; any adapter fault or non-verdict is
`AUTH_PROVIDER_UNAVAILABLE`, never anonymous or authenticated.

### 2.12 Lifecycle and git state

Requirement record IN_PROGRESS; 0 of 11 boxes ticked. Branch `req/FIX-PLAT-004` at `337630a`, no
commit. Modified: seven tracked files. Untracked: `platform/auth/` (20 files) and this record.
Nothing staged, committed or pushed; no pull request. No probe artifact exists.

### 2.13 Phase 2 review corrections (2026-10-02)

Phase 2 was approved with exactly two corrections, both applied and nothing else:

- **C-1 (resolves P-1).** `scripts/validate-workspace.packages.test.mjs`: one line,
  `'platform/auth'`, inserted before `'platform/config'` in `CANONICAL_PACKAGES`. The validator
  (`scripts/validate-workspace.mjs`) and its rules are unchanged. Proof: the snapshot parsed from
  the file and the package list `validateWorkspace` discovers are both 38 entries and identical in
  order; the diff adds that line only.
- **C-2 (resolves P-2).** `packages/auth-client/src/index.ts`: the doc comment no longer says
  FIX-PLAT-004 defines this package's API. It now says the package remains a browser-facing
  authentication-client skeleton and that FIX-PLAT-004 provides the server-side abstraction and
  does not define its browser API. Only comment lines changed; `export {};` is untouched; no owner
  is assigned.

P-3 (the five client application READMEs) and P-4 (the `.env.example` auth comment) remain open
findings by decision and were not touched: FIX-PLAT-004 implements no browser authentication UI
and defines no provider environment variable, and no replacement owner or configuration contract
is invented here.

### 2.14 Limitation and hand-off: provider throws are not classified

Once an adapter throws, `authenticate` cannot tell an adapter programming failure (a bug, a
misconfiguration, an unexpected vendor shape) from an operational provider failure (network,
timeout, outage). Both become `AUTH_PROVIDER_UNAVAILABLE` (503, retryable), as does a malformed or
impossible verdict. This is the approved fail-closed behaviour, not an omission: no new exception
taxonomy is introduced in this requirement, and the thrown value is deliberately discarded so that
no raw provider exception message, credential or provider payload can reach an auth error (the
`cause` names only the provider label and the thrown class name). Consequence: a persistent adapter
bug presents to clients as a retryable outage, and diagnosing it relies on the adapter recording
its own failure before throwing. Hand-off: a later requirement that defines adapter conventions
(FIX-PLAT-008) or the first concrete adapter may introduce a distinction; recorded here, no owner
reassigned.

### 2.15 Phase 3 verification (2026-10-02)

| Command                                | Result                                                                                         |
| -------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `pnpm install --frozen-lockfile`       | passed; lockfile up to date                                                                    |
| `pnpm lint`                            | passed: validator 34 rules / 38 packages / 0 findings; secret scan OK (694 indexed files); 43 tasks |
| `pnpm format:check`                    | passed                                                                                         |
| `pnpm exec turbo run typecheck --force`| passed, 41 tasks                                                                               |
| `pnpm test`                            | passed: 255 of 255 tooling tests, then 15 package tasks (688 tests, 44 in `@fixora/platform-auth`) |
| `pnpm test:architecture`               | passed, 13 of 13                                                                               |
| `pnpm secrets:scan`                    | passed, 694 indexed files                                                                      |
| untracked/modified scratch scan        | governed patterns over 30 untracked or modified files: 0 findings (SEC-15 limitation, T-AUTH-1) |
| `pnpm exec turbo run build --force`    | passed, 36 tasks                                                                               |
| `pnpm bundles:check`                   | passed, 5 web clients, 45 files                                                                |
| `pnpm db:validate`                     | passed, 1 migration; unaffected by this requirement                                            |
| `pnpm workspace:test`                  | passed, 255 of 255                                                                             |
| `git diff --check`                     | clean                                                                                          |
| `pnpm test:contract`, `pnpm test:e2e`  | no package defines either task; 0 tasks executed                                               |
| `pnpm contracts:validate`, `pnpm events:validate` | scripts do not exist yet (`ERR_PNPM_NO_SCRIPT`; FIX-API-002, FIX-EVT-001)            |
| `pnpm test:integration`                | not run: no database behaviour is exercised; no PostgreSQL evidence is claimed                 |
| `node scripts/progress-metrics.mjs`    | DONE 12, IN PROGRESS 1 (FIX-PLAT-004), NOT STARTED 195, BLOCKED 0; branch-local next FIX-PLAT-007 |
| `--check`                              | exactly four: two inherited `PROGRESS_REPORT_STALE`, `PROGRESS_STATUS_MISMATCH` (in progress FIX-PLAT-004), `PROGRESS_NEXT_MISMATCH` (FIX-PLAT-004 vs FIX-PLAT-007) |

The branch-local "next" of FIX-PLAT-007 is a mechanical consequence of FIX-PLAT-004 being
IN_PROGRESS, not a sequencing decision; the next requirement after merge is derived from the
merged `main` evidence during reconciliation.

Deliberate-failure evidence is section 2.6 (unit tests) and section 2.5 (the out-of-tree browser
check, with the permanent `ARCH_BROWSER_SERVER_IMPORT` rule tests exercising the rule itself). No
permanent probe was added.

Final scope: nine tracked files modified (the seven of section 2.2 plus C-1 and C-2) and two
untracked paths (`platform/auth/`, this record). Requirement IN_PROGRESS, 0 of 11 boxes ticked.

### 2.16 Phase 4 documentation-consistency correction (2026-10-02)

Phase 4 review approved the implementation except for six stale references, which had to be
corrected so that AC-05 ("config/contracts/manifests/docs are updated") is current when the
requirement is marked DONE. This closes P-3 and P-4 of section 2.10 as documentation consistency
only; every other finding stands, including the provider-throw limitation (section 2.14) and the
untracked-file secret-scan limitation (T-AUTH-1), which lasts until the files are staged.

| File                                                                                                                      | Before                                                                                      | After                                                                                                                                                                                                             |
| ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/homeowner/README.md`, `apps/technician/README.md`, `apps/operations/README.md`, `apps/contractor/README.md`, `apps/management/README.md` | "Authentication, session handling and authorization UI (FIX-PLAT-004, FIX-PLAT-005, client requirements)." | the same entry without FIX-PLAT-004, followed by: browser authentication integration is not delivered by FIX-PLAT-004, which provides only the server-side abstraction (`@fixora/platform-auth`); it remains deferred and no owner is assigned here |
| `.env.example`                                                                                                            | "Later requirements add their own variables (... auth FIX-PLAT-004 ...)"                   | the list without the auth entry, plus: FIX-PLAT-004 defines no auth-provider variable; provider-specific configuration is deferred until a real provider adapter or configuration requirement is approved   |

No owner was assigned or reassigned: the existing FIX-PLAT-005 and "client requirements"
attributions were kept verbatim, and no requirement ID was invented. No environment variable,
example value, issuer, audience, client identifier, secret, key-set URL, tenant or vendor name was
added; the template's assignment lines are unchanged. No executable line, application source or
behaviour changed. Requirement remains IN_PROGRESS with 0 of 11 boxes ticked. Final scope: 15
tracked files modified and two untracked paths (`platform/auth/`, this record).

### 2.17 Phase 4 approval and lifecycle finalization (2026-10-02)

- Phase 4 human review approved the implementation on 2026-10-02, after the six stale-reference
  corrections of section 2.16.
- Lifecycle finalization changed exactly two files: `docs/requirements/wave-0/FIX-PLAT-004.md`
  (status DONE; 6 of 6 acceptance-criteria and 5 of 5 Definition-of-Done boxes ticked) and this
  record. No implementation, test, package API, dependency or other documentation file changed.
- Box evidence: AC-01 `authenticate.test.ts`, `index.test.ts` and the README (normalised
  `Principal`, no vendor type or dependency); AC-02 the architecture gate (section 1.22) and
  `pnpm test:architecture` 13/13; AC-03 the negative tests of section 2.6 and the browser-boundary
  evidence of section 2.5; AC-04 the root checks of sections 2.15 and 2.16; AC-05 the
  documentation of sections 2.2, 2.13 and 2.16, no configuration or contract affected, no secret
  (`pnpm secrets:scan` plus the scratch scan); AC-06 this record. DoD "checks pass" covers the
  applicable checks only: lint, format, typecheck, unit, architecture, build, bundle, migration
  validation and workspace tests. No integration, contract, E2E or PostgreSQL evidence is claimed;
  those are not applicable to this package and no such task exists for it.
- Final approved scope: the `@fixora/platform-auth` package (20 files, 44 tests); 15 modified
  tracked files (lockfile importer, workspace snapshot line, auth-client comment, READMEs and the
  environment-template comment); this record.
- The provider-throw limitation (section 2.14) remains a documented hand-off; no owner is
  assigned for it. The untracked-file secret-scan gap (T-AUTH-1) lasts until the files are staged.
- Proof of unchanged implementation bytes: before the lifecycle edits, a SHA-256 fingerprint was
  taken of the combined tracked diff excluding the two lifecycle files and of each of the 34 other
  modified or untracked files; the same fingerprint taken after the edits matched in full.
- Expected progress-check findings on the branch after the DONE transition (a DONE record without
  a reachable ID-first commit is "awaiting merge"): `PROGRESS_REPORT_STALE` twice,
  `PROGRESS_STATUS_MISMATCH` and `PROGRESS_NEXT_MISMATCH`. The progress report was not modified.
- Remaining: commit as `FIX-PLAT-004 implement authentication provider abstraction and auth
  context`, open the pull request, merge, and run the post-merge reconciliation of Operating Manual
  section 24. Nothing is staged, committed or pushed; no pull request.
